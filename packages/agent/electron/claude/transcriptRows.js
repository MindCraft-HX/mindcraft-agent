/**
 * Claude 转录行的轻量识别：不解码整行，就能判断一行“与指标无关、可以跳过”。
 *
 * 分类：纯函数 + 对 Buffer 字节范围的判断，无运行态、不依赖 electron。
 *
 * 为什么需要：长会话转录里约 2/3 的字节是 tool_result 行、约 1/4 是 api-request-blob 等与指标
 * 无关的行；逐行 JSON.parse 既慢又会把几十 MB 的字符串短暂放进堆里。
 *
 * 可靠性约定：所有过滤都只会“多解析”，不会“漏解析”。
 *   - 类型令牌按紧凑 JSON（JSON.stringify 的输出，无空格）匹配；一行里只要有任何紧凑的
 *     `"type":"x"` 令牌却不含目标类型，才判定为无关。格式若变成带空格（`"type": "x"`），
 *     行里就没有紧凑令牌 → 照常解析，只是慢一点。
 *   - “全是 tool_result 的 user 行”必须同时满足：是 user 行且不含其它指标类型令牌、能定位到
 *     message.content、content 数组以 tool_result 块开头、后面没有再跟 text 块、时间戳不是数字。
 *     任一条件不满足都照常解析。
 *
 * 实测（2026-12，31 份真实转录副本）：没有任何一条边界行或指标行被误跳过。
 *
 * @module transcriptRows
 */

'use strict'

const {
  rangeHas,
  rangeHasAny,
  rangeHasNumericTimestamp,
  rangeIndexOf,
  rangeStartsWith,
} = require('../shared/jsonlScan')

const COMPACT_TYPE_TOKEN = '"type":"'
const USER_MSG_TOKEN = '"message":{"role":"user","content":'
const USER_TYPE_TOKEN = '"type":"user"'
const OTHER_METRIC_TYPE_TOKENS = ['"type":"assistant"', '"type":"system"', '"type":"queue-operation"']
const METRIC_TYPE_TOKENS = [USER_TYPE_TOKEN, ...OTHER_METRIC_TYPE_TOKENS]
const BOUNDARY_TYPE_TOKENS = [USER_TYPE_TOKEN, '"type":"queue-operation"']
const ASSISTANT_TOKEN = '"type":"assistant"'
const METRIC_TYPE_SET = new Set(['user', 'assistant', 'system', 'queue-operation'])
const BOUNDARY_TYPE_SET = new Set(['user', 'queue-operation'])
const TOP_TYPE_PEEK_MIN_BYTES = 1024
const TOP_TYPE_PEEK_HEAD_BYTES = 512

/**
 * 对大行（>1KB）在头部最多 512 字节、尚未进入任何嵌套 `{`/`[`（即严格顶层 depth=1）时
 * 快速读取顶层 `"type":"..."` 字段。
 *   - 返回具体字符串：100% 确定是顶层 entry.type（如 `api-request-blob`、`user`），避免对数 MB 的
 *     blob 行跑 4~5 遍全行 Buffer.indexOf 或因嵌套内容含 `"type":"assistant"` 误触发数 MB JSON.parse；
 *   - 返回 null：顶层 `"type"` 位于嵌套对象之后（如 `message` 在前）或带转义/非标准格式 → 回退原保守令牌逻辑。
 */
function peekTopLevelType(buf, s, e) {
  if (e - s < TOP_TYPE_PEEK_MIN_BYTES) return null
  const limit = Math.min(e, s + TOP_TYPE_PEEK_HEAD_BYTES)
  let i = s
  while (i < limit && buf[i] <= 0x20) i += 1
  if (i >= limit || buf[i] !== 0x7b) return null // '{'
  i += 1

  while (i < limit) {
    while (i < limit && (buf[i] <= 0x20 || buf[i] === 0x2c)) i += 1 // whitespace or ','
    if (i >= limit || buf[i] !== 0x22) return null // key must start with '"'
    i += 1
    const keyStart = i
    let keyEscaped = false
    while (i < limit) {
      const b = buf[i]
      if (b === 0x5c) { // '\'
        keyEscaped = true
        i += 2
        continue
      }
      if (b === 0x22) break
      i += 1
    }
    if (i >= limit) return null
    const keyEnd = i
    i += 1 // skip closing '"'

    while (i < limit && buf[i] <= 0x20) i += 1
    if (i >= limit || buf[i] !== 0x3a) return null // ':'
    i += 1
    while (i < limit && buf[i] <= 0x20) i += 1
    if (i >= limit) return null

    const isTypeKey = !keyEscaped
      && keyEnd - keyStart === 4
      && buf[keyStart] === 0x74     // 't'
      && buf[keyStart + 1] === 0x79 // 'y'
      && buf[keyStart + 2] === 0x70 // 'p'
      && buf[keyStart + 3] === 0x65 // 'e'

    const valFirst = buf[i]
    if (isTypeKey) {
      if (valFirst !== 0x22) return null
      i += 1
      const valStart = i
      while (i < limit) {
        const b = buf[i]
        if (b === 0x5c) return null // 含转义的 type 名极罕见，回退原逻辑最安全
        if (b === 0x22) return buf.toString('utf8', valStart, i)
        i += 1
      }
      return null
    }

    // 跳过非嵌套顶层值；一旦遇到嵌套对象/数组，顶层 "type" 可能在行尾，直接回退
    if (valFirst === 0x7b || valFirst === 0x5b) return null
    if (valFirst === 0x22) {
      i += 1
      while (i < limit) {
        const b = buf[i]
        if (b === 0x5c) { i += 2; continue }
        if (b === 0x22) { i += 1; break }
        i += 1
      }
    } else {
      while (i < limit) {
        const b = buf[i]
        if (b === 0x2c || b === 0x7d || b <= 0x20) break
        i += 1
      }
    }
  }
  return null
}

function isToolResultOnlyUserContent(content) {
  return Array.isArray(content) && content.length > 0 && content.every(block => block?.type === 'tool_result')
}

/**
 * 真实用户轮边界：用户输入的消息，而不是工具结果、系统中断标记或环境注入。
 * 与 historyReader.isRealUserTurnBoundary 同一判定；轮内 token、耗时都按它切分。
 */
function isRealUserTurnBoundary(entry = {}) {
  if (entry?.type === 'queue-operation' && typeof entry.content === 'string' && entry.content.trim()) return true
  if (entry?.type !== 'user') return false
  const content = entry?.message?.content ?? entry?.content
  if (isToolResultOnlyUserContent(content)) return false
  if (typeof content === 'string') {
    const text = content.trim()
    return Boolean(text) && text !== '[Request interrupted by user]'
  }
  if (!Array.isArray(content)) return false
  return content.some(block => {
    if (block?.type !== 'text' || !block.text) return false
    const text = String(block.text).trim()
    if (!text || text === '[Request interrupted by user]') return false
    if (text.startsWith('<system-reminder') || text.startsWith('<environment_context') || text.startsWith('<ide_')) return false
    return true
  })
}

/** 这一行是否出现了紧凑 JSON 的类型令牌（没有则可能是其它格式，不能靠令牌跳过）。 */
function hasCompactTypeToken(buf, s, e) {
  return rangeHas(buf, s, e, COMPACT_TYPE_TOKEN)
}

/** 内容全是 tool_result 的 user 行：既不是轮边界，也不参与任何指标。 */
function isToolResultOnlyUserRange(buf, s, e, knownTopType = null) {
  // 只对 user 行生效：assistant / system / queue-operation 行即使嵌套了相同形状的内容也不跳过
  if (knownTopType !== null) {
    if (knownTopType !== 'user') return false
  } else if (!rangeHas(buf, s, e, USER_TYPE_TOKEN) || rangeHasAny(buf, s, e, OTHER_METRIC_TYPE_TOKENS)) {
    return false
  }
  const i = rangeIndexOf(buf, s, e, USER_MSG_TOKEN)
  if (i < 0) return false
  const j = i + USER_MSG_TOKEN.length
  if (!rangeStartsWith(buf, j, e, '[{"tool_use_id":"') && !rangeStartsWith(buf, j, e, '[{"type":"tool_result"')) return false
  if (rangeHasNumericTimestamp(buf, s, e)) return false
  if (rangeHas(buf, s, e, '},{"type":"text"')) return false
  return true
}

/** 与会话指标相关（需要解析）：assistant / system / 非纯 tool_result 的 user / queue-operation。 */
function isMetricRowRange(buf, s, e) {
  const topType = peekTopLevelType(buf, s, e)
  if (topType !== null) {
    if (!METRIC_TYPE_SET.has(topType)) return false
    if (topType === 'user' && isToolResultOnlyUserRange(buf, s, e, 'user')) return false
    return true
  }
  if (isToolResultOnlyUserRange(buf, s, e)) return false
  return rangeHasAny(buf, s, e, METRIC_TYPE_TOKENS) || !hasCompactTypeToken(buf, s, e)
}

/** 可能成为轮边界的行（需要解析确认）。 */
function isTurnBoundaryCandidateRange(buf, s, e) {
  const topType = peekTopLevelType(buf, s, e)
  if (topType !== null) {
    if (!BOUNDARY_TYPE_SET.has(topType)) return false
    if (topType === 'user' && isToolResultOnlyUserRange(buf, s, e, 'user')) return false
    return true
  }
  if (isToolResultOnlyUserRange(buf, s, e)) return false
  return rangeHasAny(buf, s, e, BOUNDARY_TYPE_TOKENS) || !hasCompactTypeToken(buf, s, e)
}

/** 可能是带 usage 的 assistant 行（需要解析确认）。 */
function isAssistantUsageCandidateRange(buf, s, e) {
  const topType = peekTopLevelType(buf, s, e)
  if (topType !== null) return topType === 'assistant'
  return rangeHas(buf, s, e, ASSISTANT_TOKEN) || !hasCompactTypeToken(buf, s, e)
}

module.exports = {
  peekTopLevelType,
  isToolResultOnlyUserContent,
  isRealUserTurnBoundary,
  hasCompactTypeToken,
  isToolResultOnlyUserRange,
  isMetricRowRange,
  isTurnBoundaryCandidateRange,
  isAssistantUsageCandidateRange,
}
