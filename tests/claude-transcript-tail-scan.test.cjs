'use strict'

/**
 * Claude 会话指标“尾部 + 增量”扫描的差分测试。
 *
 * 背景（2026-12）：主进程把长会话转录整份读入内存，V8 堆耗尽后所有会话同时断开。claudeMetrics
 * 改成只读“本轮起点之后 + 新增字节”（docs/token-metrics-contract.md §8）。这里用带种子的随机
 * 转录生成器造出各种真实形态的行（多种轮边界、大体积 tool_result、压缩边界 / 上下文样本、
 * 无关行、空行 / 坏行、ISO 与数字两种时间戳、跨块与多字节字符被切开），把新实现与“改动前的
 * 整份解析算法”（下面的 ref*，逐字搬自 git HEAD 的 claudeMetrics.js）逐项对比：
 *
 *   本轮（默认，状态栏恢复）      = 旧算法作用于 [回看的几行] + [本轮起点起的行]；与旧算法作用于
 *                                    整份文件相比，只有 compactBoundary* 三个字段可能不同
 *                                    （它们只被运行中的轮询使用，而运行中轮询走 tokenSinceMs 模式）
 *   运行中（tokenSinceMs）        = 旧算法作用于整份文件，逐字段相同
 *   整份（latestTurnOnly=false）  = 旧算法作用于整份文件，逐字段相同
 *   速度（本轮口径）              = 旧算法作用于 [本轮起点起的行]
 *
 * 运行中模式的前提与生产一致：起点消息由 CLI 在进程启动后写入，时间戳不早于 tokenSinceMs，
 * 所以本次运行的请求都在它之后；assistant 行时间戳随文件顺序单调递增。
 */

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const metrics = require('../packages/agent/electron/claudeMetrics')
const { normalizeClaudeUsage } = require('../packages/agent/electron/tokenMetrics/normalizer')
const scan = require('../packages/agent/electron/shared/jsonlScan')

const t = metrics.__test__
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-claude-tail-scan-'))
const REAL_HOMEDIR = os.homedir

// 隔离 HOME：contextWindow 的分母会读 ~/.claude/settings.json（autoCompactWindow）
const ISO_HOME = path.join(TMP_ROOT, 'home')
fs.mkdirSync(ISO_HOME)
os.homedir = () => ISO_HOME

const COMPACT_BOUNDARY_KEYS = ['compactBoundaryContextUsage', 'compactBoundaryContextWindow', 'compactBoundarySampleAt']

// ==================== 基准：改动前（git HEAD）的整份解析算法 ====================
// normalizeClaudeUsage / getContextWindowForModel / preferConfiguredContextWindow 不在本次
// 改动范围内，直接用模块里的同一份纯函数。

function refToSafe(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : 0
}

function refParseTs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    return Number.isNaN(parsed) ? null : parsed
  }
  return null
}

function refIsToolResultOnly(content) {
  return Array.isArray(content) && content.length > 0 && content.every(block => block?.type === 'tool_result')
}

function refIsBoundary(entry) {
  if (!entry || typeof entry !== 'object') return false
  if (entry.type === 'queue-operation' && typeof entry.content === 'string' && entry.content.trim()) return true
  if (entry.type !== 'user') return false
  const content = entry.message?.content ?? entry.content
  if (refIsToolResultOnly(content)) return false
  if (typeof content === 'string') {
    const text = content.trim()
    return Boolean(text && text !== '[Request interrupted by user]')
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

function refPickDuration(turnStartTs, turnEndTs, fallbackDurationMs = null) {
  if (typeof turnStartTs === 'number' && typeof turnEndTs === 'number' && turnEndTs >= turnStartTs) {
    return turnEndTs - turnStartTs
  }
  return typeof fallbackDurationMs === 'number' && fallbackDurationMs > 0 ? fallbackDurationMs : null
}

function refAddTotals(totals, normalized) {
  if (!normalized) return
  totals.inputTokens += refToSafe(normalized.inputTokens)
  totals.outputTokens += refToSafe(normalized.outputTokens)
  totals.cacheReadTokens += refToSafe(normalized.cacheReadTokens)
  totals.cacheCreationTokens += refToSafe(normalized.cacheCreationTokens)
}

function refSystemContextUsage(data) {
  return refToSafe(data?.input_tokens) + refToSafe(data?.cache_read_input_tokens) + refToSafe(data?.cache_creation_input_tokens)
}

function refCostUsd(inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens) {
  const perMillion = { input: 3.0, output: 15.0, cacheRead: 0.3, cacheCreation: 3.75 }
  const regularInputTokens = Math.max(0, inputTokens - cacheCreationTokens)
  return (regularInputTokens / 1e6 * perMillion.input) +
    (outputTokens / 1e6 * perMillion.output) +
    (cacheReadTokens / 1e6 * perMillion.cacheRead) +
    (cacheCreationTokens / 1e6 * perMillion.cacheCreation)
}

/** 旧 collectClaudeTokenMetricsFromLines：entries 是逐行 JSON.parse 的结果（坏行为 null）。 */
function refTokenMetrics(entries, options = {}) {
  if (entries.length === 0) return null
  const tokenSinceMs = Number.isFinite(options?.tokenSinceMs) ? Number(options.tokenSinceMs) : null
  const latestTurnOnly = tokenSinceMs === null && options?.latestTurnOnly !== false
  let latestTurnStartOrder = -1
  if (latestTurnOnly) {
    for (let i = 0; i < entries.length; i += 1) {
      if (refIsBoundary(entries[i])) latestTurnStartOrder = i
    }
  }

  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheCreationTokens = 0
  let contextUsage = 0
  let contextWindow = 0
  let lastUserTimestamp = null
  let lastAssistantTimestamp = null
  let lastTurnDurationMs = null
  let lastContextUsage = null
  let lastContextWindow = null
  let lastContextOrder = -1
  let lastContextSource = ''
  let lastContextSampleAt = 0
  let latestUsageContextUsage = 0
  let latestUsageContextWindow = 0
  let latestUsageContextOrder = -1
  let latestUsageContextSampleAt = 0
  let compactBoundaryContextUsage = 0
  let compactBoundaryContextWindow = 0
  let compactBoundarySampleAt = 0
  const turnUsageTotals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }

  for (let i = 0; i < entries.length; i += 1) {
    const parsed = entries[i]
    if (!parsed) continue
    const ts = refParseTs(parsed.timestamp)
    if (refIsBoundary(parsed) && typeof ts === 'number') lastUserTimestamp = ts

    if (parsed.type === 'assistant' && parsed.message?.usage) {
      if (typeof ts === 'number') lastAssistantTimestamp = ts
      const usage = parsed.message.usage
      const entryModel = parsed.model_name || parsed.model || parsed.message?.model || ''
      const normalized = normalizeClaudeUsage(usage, entryModel)
      if (tokenSinceMs !== null && (ts === null || ts < tokenSinceMs)) continue
      if (latestTurnOnly && latestTurnStartOrder >= 0 && i < latestTurnStartOrder) continue
      const usageContext = refToSafe(normalized.inputTokens) + refToSafe(normalized.cacheReadTokens) + refToSafe(normalized.outputTokens)
      if (usageContext > 0) {
        latestUsageContextUsage = usageContext
        latestUsageContextWindow = metrics.getContextWindowForModel(entryModel)
        latestUsageContextOrder = i
        latestUsageContextSampleAt = typeof ts === 'number' ? ts : 0
      }
      refAddTotals(turnUsageTotals, normalized)
      inputTokens = turnUsageTotals.inputTokens
      outputTokens = turnUsageTotals.outputTokens
      cacheReadTokens = turnUsageTotals.cacheReadTokens
      cacheCreationTokens = turnUsageTotals.cacheCreationTokens
      if (parsed.message.stop_reason) {
        lastTurnDurationMs = refPickDuration(lastUserTimestamp, ts, lastTurnDurationMs)
      }
    }

    if (parsed.type === 'system' && parsed.subtype === 'context_usage') {
      const data = parsed.data || {}
      if (data.usage) {
        contextUsage = data.usage.total || 0
        contextWindow = data.total_tokens || data.context_window_size || 0
        lastContextUsage = contextUsage
        lastContextWindow = contextWindow
        lastContextOrder = i
        lastContextSource = 'system-context'
        lastContextSampleAt = typeof ts === 'number' ? ts : 0
      }
      if (data.input_tokens && !data.usage) {
        contextUsage = refSystemContextUsage(data)
        contextWindow = data.context_window_size || 0
        lastContextUsage = contextUsage
        lastContextWindow = contextWindow
        lastContextOrder = i
        lastContextSource = 'system-context'
        lastContextSampleAt = typeof ts === 'number' ? ts : 0
      }
    }

    if (parsed.type === 'system' && parsed.subtype === 'compact_boundary') {
      const meta = parsed.compactMetadata || parsed.compact_metadata || {}
      const preTokens = refToSafe(meta.preTokens ?? meta.pre_tokens)
      const postTokens = refToSafe(meta.postTokens ?? meta.post_tokens)
      const compactTokens = postTokens || preTokens
      const compactIsInScope = tokenSinceMs === null || (typeof ts === 'number' && ts >= tokenSinceMs)
      if (compactTokens > 0 && compactIsInScope) {
        compactBoundaryContextUsage = compactTokens
        compactBoundaryContextWindow = metrics.getContextWindowForModel('')
        compactBoundarySampleAt = typeof ts === 'number' ? ts : 0
      }
      if (postTokens > 0 || preTokens > 0) {
        contextUsage = postTokens || preTokens
        contextWindow = metrics.getContextWindowForModel('')
        lastContextUsage = contextUsage
        lastContextWindow = contextWindow
        lastContextOrder = i
        lastContextSource = 'compact-boundary'
        lastContextSampleAt = typeof ts === 'number' ? ts : 0
      }
    }
  }

  // 本轮合计为 0：再扫一遍（旧实现的口径）
  if (turnUsageTotals.inputTokens === 0 && turnUsageTotals.outputTokens === 0) {
    for (let i = 0; i < entries.length; i += 1) {
      const parsed = entries[i]
      if (!parsed) continue
      if (parsed.type === 'assistant' && parsed.message?.usage) {
        const ts = refParseTs(parsed.timestamp)
        if (tokenSinceMs !== null && (ts === null || ts < tokenSinceMs)) continue
        if (latestTurnOnly && latestTurnStartOrder >= 0 && i < latestTurnStartOrder) continue
        const entryModel = parsed.model_name || parsed.model || parsed.message?.model || ''
        const normalized = normalizeClaudeUsage(parsed.message.usage, entryModel)
        refAddTotals(turnUsageTotals, normalized)
        inputTokens = turnUsageTotals.inputTokens
        outputTokens = turnUsageTotals.outputTokens
        cacheReadTokens = turnUsageTotals.cacheReadTokens
        cacheCreationTokens = turnUsageTotals.cacheCreationTokens
        lastTurnDurationMs = refPickDuration(lastUserTimestamp, ts, lastTurnDurationMs)
      }
    }
  }

  if (lastTurnDurationMs === null) {
    lastTurnDurationMs = refPickDuration(lastUserTimestamp, lastAssistantTimestamp, null)
  }

  if (latestUsageContextUsage > 0 && latestUsageContextOrder >= lastContextOrder) {
    contextUsage = latestUsageContextUsage
    contextWindow = latestUsageContextWindow || metrics.getContextWindowForModel('')
    lastContextSource = 'usage-estimate'
    lastContextSampleAt = latestUsageContextSampleAt
  } else if (lastContextUsage !== null) {
    contextUsage = lastContextUsage
    contextWindow = lastContextWindow || metrics.getContextWindowForModel('')
  } else {
    contextUsage = 0
    contextWindow = 0
  }
  if (!contextWindow && contextUsage > 0) contextWindow = metrics.getContextWindowForModel('')
  contextWindow = metrics.preferConfiguredContextWindow(contextWindow)

  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    contextUsage,
    contextWindow,
    contextSource: lastContextSource || (contextUsage > 0 ? 'usage-estimate' : ''),
    contextSampleAt: lastContextSampleAt || 0,
    compactBoundaryContextUsage,
    compactBoundaryContextWindow,
    compactBoundarySampleAt,
    costUsd: refCostUsd(inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens),
    durationMs: lastTurnDurationMs,
  }
}

/** 旧 getSpeedMetrics 的逐行逻辑。 */
function refSpeed(entries) {
  if (entries.length === 0) return null
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let totalDurationMs = 0
  let requestCount = 0
  let lastUserTimestamp = null
  for (const parsed of entries) {
    if (!parsed) continue
    if (parsed.type === 'user') {
      if (typeof parsed.timestamp === 'number') lastUserTimestamp = parsed.timestamp
    }
    if (parsed.type === 'assistant' && parsed.message?.usage && parsed.message.stop_reason) {
      const usage = parsed.message.usage
      const ts = parsed.timestamp
      totalInputTokens += usage.input_tokens || 0
      totalOutputTokens += usage.output_tokens || 0
      if (lastUserTimestamp !== null && typeof ts === 'number') {
        const intervalMs = ts - lastUserTimestamp
        if (intervalMs > 0) {
          totalDurationMs += intervalMs
          requestCount += 1
        }
      }
      lastUserTimestamp = null
    }
  }
  if (totalDurationMs <= 0) return null
  const totalDurationSec = totalDurationMs / 1000
  return {
    inputTokens: totalInputTokens,
    outputTokens: totalOutputTokens,
    totalTokens: totalInputTokens + totalOutputTokens,
    totalDurationMs,
    requestCount,
    inputTokensPerSec: Math.round(totalInputTokens / totalDurationSec),
    outputTokensPerSec: Math.round(totalOutputTokens / totalDurationSec),
    totalTokensPerSec: Math.round((totalInputTokens + totalOutputTokens) / totalDurationSec),
  }
}

/** 旧 getLatestSessionCwd：最后一条带 cwd 的行。 */
function refCwd(entries) {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const cwd = typeof entries[i]?.cwd === 'string' ? entries[i].cwd.trim() : ''
    if (cwd) return cwd
  }
  return ''
}

// ==================== 文件 → 旧实现看到的行 ====================

/** 旧实现：readFileSync + split('\n') + 去掉空白行；末尾写到一半的残行新实现不处理，这里同样去掉。 */
function readEntries(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8')
  const parts = raw.split('\n')
  if (raw.length > 0 && !raw.endsWith('\n')) parts.pop()
  return parts.filter(line => line.trim()).map(line => {
    try { return JSON.parse(line) } catch (_) { return null }
  })
}

function lastBoundaryIndex(entries) {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (refIsBoundary(entries[i])) return i
  }
  return -1
}

function refProvidesContextSample(parsed) {
  if (!parsed || parsed.type !== 'system') return false
  if (parsed.subtype === 'compact_boundary') {
    const meta = parsed.compactMetadata || parsed.compact_metadata || {}
    return refToSafe(meta.preTokens ?? meta.pre_tokens) > 0 || refToSafe(meta.postTokens ?? meta.post_tokens) > 0
  }
  if (parsed.subtype === 'context_usage') {
    const data = parsed.data || {}
    return Boolean(data.usage) || (Boolean(data.input_tokens) && !data.usage)
  }
  return false
}

function refIsAssistantWithTs(parsed) {
  return Boolean(parsed) && parsed.type === 'assistant' && Boolean(parsed.message?.usage) && typeof refParseTs(parsed.timestamp) === 'number'
}

/**
 * “尾部 + 回看”的基准视图：本轮起点起的行，前面按文件顺序补上新实现会回看的几行——
 * 本轮起点没有时间戳时更早的带时间戳边界、本轮没有上下文样本时上一条样本、本轮没有请求时上一条请求。
 */
function refTurnScopedView(entries) {
  const boundary = lastBoundaryIndex(entries)
  if (boundary < 0) return { view: entries, tail: entries }
  const tail = entries.slice(boundary)
  const prefix = []
  if (typeof refParseTs(entries[boundary].timestamp) !== 'number') {
    for (let i = boundary - 1; i >= 0; i -= 1) {
      if (refIsBoundary(entries[i]) && typeof refParseTs(entries[i].timestamp) === 'number') {
        prefix.push({ i, entry: entries[i] })
        break
      }
    }
  }
  if (!tail.some(refProvidesContextSample)) {
    for (let i = boundary - 1; i >= 0; i -= 1) {
      if (refProvidesContextSample(entries[i])) {
        prefix.push({ i, entry: entries[i] })
        break
      }
    }
  }
  if (!tail.some(refIsAssistantWithTs)) {
    for (let i = boundary - 1; i >= 0; i -= 1) {
      if (refIsAssistantWithTs(entries[i])) {
        prefix.push({ i, entry: entries[i] })
        break
      }
    }
  }
  prefix.sort((a, b) => a.i - b.i)
  return { view: [...prefix.map(item => item.entry), ...tail], tail }
}

/**
 * 与生产一致的 tokenSinceMs 取值：落在“轮起点消息的时间戳”与“它之后第一条请求的时间戳”之间，
 * 外加 0（全部在范围内）和“晚于所有请求”（本次运行还没有请求）。
 */
function productionRunStarts(entries) {
  const starts = [0]
  let pendingBoundaryTs = null
  let lastTs = null
  for (const parsed of entries) {
    if (!parsed) continue
    const ts = refParseTs(parsed.timestamp)
    if (refIsBoundary(parsed)) pendingBoundaryTs = typeof ts === 'number' ? ts : null
    if (parsed.type === 'assistant' && parsed.message?.usage && typeof ts === 'number') {
      if (pendingBoundaryTs !== null && ts > pendingBoundaryTs) {
        starts.push(pendingBoundaryTs, pendingBoundaryTs + Math.floor((ts - pendingBoundaryTs) / 2), ts)
      }
      pendingBoundaryTs = null
      lastTs = ts
    }
  }
  if (lastTs !== null) starts.push(lastTs + 12345)
  // 最多取 6 个，均匀抽样
  if (starts.length <= 6) return starts
  const picked = []
  for (let i = 0; i < 6; i += 1) picked.push(starts[Math.floor(i * (starts.length - 1) / 5)])
  return [...new Set(picked)]
}

function diffKeys(actual, expected) {
  const keys = new Set([...Object.keys(actual || {}), ...Object.keys(expected || {})])
  const diff = []
  for (const key of keys) {
    try {
      assert.deepStrictEqual(actual?.[key], expected?.[key])
    } catch (_) {
      diff.push(key)
    }
  }
  return diff
}

// ==================== 随机转录生成器 ====================

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const REF_MODELS = ['claude-opus-4-8', 'claude-sonnet-4-6-20250929', 'claude-haiku-4-5', 'deepseek-v4-pro', 'kimi-k2.5', '']
const REF_CWDS = ['D:\\work\\demo', 'D:\\work\\另一个项目', '/home/u/proj']
const REF_BASE_CLOCK = Date.UTC(2026, 10, 2, 1, 2, 3)
const FILLER = 'lorem ipsum dolor sit amet consectetur 0123456789 中文内容用于测试多字节字符被块边界切开的情况 ' +
  'the quick brown fox jumps over the lazy dog 😀😀 tab\tand "quotes" and \\ backslash /n newline\nend '

function smallOrBig(rand, int) {
  return rand() < 0.75 ? int(40, 1500) : int(6000, 20000)
}

/**
 * 生成一份转录。行形态对齐真实转录（2026-12 实测）：
 *   - user 行 / assistant 行的 message 在 type 之前；其它类型 type 在前
 *   - 约 2/3 的字节是 tool_result 行，约 1/4 是 api-request-blob 行
 *   - 时间戳是 ISO 字符串（numericTimestamps=true 时是数字）
 */
function createTranscript(seed, { numericTimestamps = false } = {}) {
  const rand = mulberry32(seed)
  const int = (min, max) => min + Math.floor(rand() * (max - min + 1))
  const pick = (list) => list[int(0, list.length - 1)]
  let clock = REF_BASE_CLOCK + int(0, 3600000)
  const next = (minSec, maxSec) => {
    clock += int(minSec, maxSec) * 1000 + int(0, 999)
    return clock
  }
  let counter = 0
  const id = (prefix) => `${prefix}_${seed}_${(counter += 1)}`
  let cwd = pick(REF_CWDS)
  const fileHasCwd = rand() < 0.9
  // 文件开头固定放几种“非内容”行：空行、空白行、写坏的行、无关类型、完全不是 JSON 的行
  const lines = [
    '',
    '    ',
    '{"type":"assistant","message":{"usage":{"input_tokens":12',
    '{"type":"summary","summary":"...","leafUuid":"..."}',
    'not json at all',
  ]
  let lastTurnAssistantTs = null
  let turnIndex = 0

  const filler = (size) => {
    const pieces = []
    let remaining = size
    while (remaining > 0) {
      pieces.push(FILLER.slice(0, Math.min(remaining, FILLER.length)))
      remaining -= FILLER.length
    }
    return pieces.join('')
  }

  const stamp = (ts, omit = false) => {
    if (omit) return ''
    const value = numericTimestamps ? String(ts) : `"${new Date(ts).toISOString()}"`
    return `"timestamp":${value},`
  }
  const cwdPart = () => (fileHasCwd && rand() < 0.95 ? `"cwd":${JSON.stringify(cwd)},` : '')
  // 公共字段的最后带逗号：调用方直接往后拼自己的字段
  const common = (ts, omitTs = false) =>
    `"parentUuid":"${id('p')}","isSidechain":false,${cwdPart()}${stamp(ts, omitTs)}"sessionId":"sess-${seed}","version":"2.1.306","gitBranch":"main",`

  const userRow = (ts, message, { omitTs = false, typeFirst = false, extra = '' } = {}) => (typeFirst
    ? `{"type":"user",${common(ts, omitTs)}${extra}"message":${JSON.stringify(message)},"uuid":"${id('u')}"}`
    : `{${common(ts, omitTs)}${extra}"message":${JSON.stringify(message)},"uuid":"${id('u')}","type":"user"}`)

  const boundaryMessages = [
    () => ({ role: 'user', content: `帮我看看第 ${counter} 个问题 😀` }),
    () => ({ role: 'user', content: [{ type: 'text', text: '继续 / implements "quotes" and \\ backslash' }] }),
    // tool_result 后面跟着一句用户补充：是轮边界
    () => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id('toolu'), content: '旧结果' }, { type: 'text', text: '顺便补充一句' }] }),
    () => ({ role: 'user', content: [{ type: 'text', text: '   ' }, { type: 'text', text: '<system-reminder>ignored</system-reminder>' }, { type: 'text', text: '真正的用户输入' }] }),
    () => ({ role: 'user', content: '  真实输入  ' }),
    // 顶层 content（没有 message.content）
    () => '直接放在顶层的内容',
  ]
  const nonBoundaryUserMessages = [
    () => ({ role: 'user', content: [{ type: 'text', text: '<system-reminder>system note</system-reminder>' }] }),
    () => ({ role: 'user', content: '[Request interrupted by user]' }),
    () => ({ role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }),
    () => ({ role: 'user', content: [{ type: 'text', text: '<environment_context>x</environment_context>' }] }),
    () => ({ role: 'user', content: [{ type: 'text', text: '<ide_selection>y</ide_selection>' }, { type: 'text', text: '   ' }] }),
    () => ({ role: 'user', content: '' }),
    () => ({ role: 'user', content: [{ type: 'text', text: '粘贴一段 JSON：{"type":"user","message":{"role":"user"}}' }] }),
  ]

  const toolResultRow = (ts, size, { typeFirst = false, numericTs = false, nested = false } = {}) => {
    const body = filler(size)
    const content = nested ? [{ type: 'text', text: body }] : body
    const block = typeFirst
      ? { type: 'tool_result', tool_use_id: id('toolu'), content, is_error: false }
      : { tool_use_id: id('toolu'), type: 'tool_result', content, is_error: false }
    const tsPart = numericTs ? `"timestamp":${ts},` : stamp(ts)
    return `{"parentUuid":"${id('p')}","isSidechain":false,${cwdPart()}${tsPart}"sessionId":"sess-${seed}","version":"2.1.306","message":${JSON.stringify({ role: 'user', content: [block] })},"uuid":"${id('u')}","type":"user"}`
  }

  const assistantRow = (ts, { usage = 'normal', typeFirst = false, omitTs = false } = {}) => {
    const model = pick(REF_MODELS)
    let usageObj
    if (usage === 'none') {
      usageObj = undefined
    } else if (usage === 'zero') {
      usageObj = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 }
    } else if (usage === 'cache-only') {
      usageObj = { input_tokens: 0, cache_creation_input_tokens: int(1, 5000), cache_read_input_tokens: int(1, 200000), output_tokens: 0 }
    } else if (usage === 'third-party') {
      usageObj = { input_tokens: int(1, 40000), cache_read_input_tokens: int(0, 50000), cache_creation_input_tokens: int(0, 400), output_tokens: int(1, 900) }
    } else {
      usageObj = {
        input_tokens: int(0, 3000),
        cache_creation_input_tokens: int(0, 9000),
        cache_read_input_tokens: int(0, 150000),
        output_tokens: int(0, 1200),
        service_tier: 'standard',
        cache_creation: { ephemeral_5m_input_tokens: int(0, 2000), ephemeral_1h_input_tokens: 0 },
        server_tool_use: null,
      }
    }
    const stopReason = rand() < 0.75 ? pick(['tool_use', 'end_turn', 'max_tokens', 'stop_sequence']) : null
    const blocks = []
    if (rand() < 0.6) blocks.push({ type: 'thinking', thinking: '...', signature: '...' })
    if (rand() < 0.6) blocks.push({ type: 'text', text: '说明文字' })
    if (stopReason === 'tool_use' || rand() < 0.5) {
      // 少数工具入参的形状恰好是“user 消息 + tool_result 数组”：过滤规则不能因此跳过这一行
      const input = rand() < 0.15
        ? { message: { role: 'user', content: [{ tool_use_id: id('toolu'), type: 'tool_result', content: 'x' }] } }
        : { command: 'echo "hi" && ls', file_path: 'D:\\\\a\\\\b.txt' }
      blocks.push({ type: 'tool_use', id: id('toolu'), name: pick(['Bash', 'Read', 'Edit']), input })
    }
    if (!blocks.length) blocks.push({ type: 'text', text: '' })
    const message = {
      id: id('msg'),
      type: 'message',
      role: 'assistant',
      model: model || 'claude-sonnet-4-6',
      content: blocks,
      stop_reason: stopReason,
      ...(usageObj ? { usage: usageObj } : {}),
    }
    return typeFirst
      ? `{"type":"assistant",${common(ts, omitTs)}"message":${JSON.stringify(message)},"uuid":"${id('u')}"}`
      : `{${common(ts, omitTs)}"message":${JSON.stringify(message)},"uuid":"${id('u')}","type":"assistant"}`
  }

  const blobRow = (ts) => `{"type":"api-request-blob",${common(ts)}"uuid":"${id('u')}","message":{"model":"claude-sonnet-4-6","options":{"systemPrompt":"You are…","mcpServers":[]},"metadata":{"userType":"external"}},"blobType":"api_request","request":{"messages":[{"role":"user","content":[{"type":"tool_result","tool_use_id":"${id('toolu')}","content":${JSON.stringify(filler(int(200, 12000)))}}]},{"role":"assistant","content":[{"type":"tool_use","id":"${id('toolu')}","name":"Bash","input":{"command":"ls"}}]},{"role":"user","content":"hi"}],"system":[{"type":"text","text":"You are a CLI agent"}],"tools":[],"max_tokens":32000}}`

  const compactRow = (ts) => pick([
    () => `{"type":"system","subtype":"compact_boundary",${common(ts)}"compactMetadata":{"trigger":"auto","preTokens":${int(10000, 190000)},"postTokens":${int(1000, 30000)}},"uuid":"${id('u')}","logicalParentUuid":"${id('p')}"}`,
    () => `{"type":"system","subtype":"compact_boundary",${common(ts)}"uuid":"${id('u')}","compact_metadata":{"trigger":"manual","pre_tokens":${int(1, 150000)}},"logicalParentUuid":null}`,
    // 不带 token 数：不提供样本
    () => `{"type":"system","subtype":"compact_boundary",${common(ts)}"uuid":"${id('u')}","compactMetadata":{"trigger":"auto"},"logicalParentUuid":null}`,
  ])()

  const contextUsageRow = (ts) => pick([
    () => `{"type":"system","subtype":"context_usage",${common(ts)}"data":{"usage":{"total":${int(1000, 190000)},"input_tokens":${int(0, 3000)},"cache_read_input_tokens":${int(0, 190000)},"output_tokens":${int(0, 500)}},"total_tokens":${pick([200000, 1000000])}},"uuid":"${id('u')}"}`,
    () => `{"type":"system","subtype":"context_usage",${common(ts)}"data":{"input_tokens":${int(0, 3000)},"cache_read_input_tokens":${int(0, 190000)},"cache_creation_input_tokens":${int(0, 9000)},"context_window_size":${pick([200000, 1000000])}},"uuid":"${id('u')}"}`,
    // usage 是空对象：样本为 0
    () => `{"type":"system","subtype":"context_usage",${common(ts)}"data":{"usage":{}},"uuid":"${id('u')}"}`,
    // 不提供样本
    () => `{"type":"system","subtype":"context_usage",${common(ts)}"data":{},"uuid":"${id('u')}"}`,
    () => `{"type":"system","subtype":"microcompact_boundary",${common(ts)}"uuid":"${id('u')}"}`,
  ])()

  const junkRows = [
    () => '',
    () => '    ',
    () => '\t',
    // 写坏了的行
    () => '{"parentUuid":"x","message":{"role":"assistant","content":[{"type":"text","text":"半截',
    () => 'not json at all',
    () => `{"type":"ai-title",${common(clock)}"aiTitle":"修复登录"}`,
    () => `{"type":"last-prompt",${common(clock)}"lastPrompt":"继续"}`,
    () => '{"type":"mode","mode":"acceptEdits"}',
    () => '{"type":"cost-state","costUSD":0.12,"durationMS":1000}',
    () => `{"type":"attachment",${common(clock)}"attachment":{"type":"queued_command","prompt":"${'p'.repeat(int(10, 400))}"}}`,
    () => '{"type":"summary","summary":"...","leafUuid":"..."}',
  ]

  const queueRow = (ts, { withContent = true } = {}) =>
    `{"type":"queue-operation","operation":"enqueue",${stamp(ts)}"sessionId":"sess-${seed}","uuid":"${id('u')}","content":${withContent ? JSON.stringify(`排队提示 ${counter}`) : '""'}}`

  /** 在当前轮里追加 n 条请求（assistant 行 + 可选的 tool_result / 无关行）。 */
  function continueLastTurn(count) {
    const added = []
    for (let r = 0; r < count; r += 1) {
      if (rand() < 0.12) added.push(pick(junkRows)())
      if (rand() < 0.5) added.push(blobRow(next(0, 2)))
      const kind = pick(['normal', 'normal', 'normal', 'third-party', 'cache-only', 'zero', 'none'])
      const ts = next(1, 40)
      added.push(assistantRow(ts, { usage: kind, typeFirst: rand() < 0.2, omitTs: rand() < 0.03 }))
      if (kind !== 'none') lastTurnAssistantTs = ts
      // 每轮第一条请求固定带一条 tool_result 行
      if (r === 0 || rand() < 0.7) {
        added.push(toolResultRow(next(0, 10), smallOrBig(rand, int), {
          typeFirst: rand() < 0.3,
          numericTs: !numericTimestamps && rand() < 0.1,
          nested: rand() < 0.2,
        }))
      }
    }
    lines.push(...added)
    return added
  }

  /** 新的一轮：轮起点 + 若干请求。 */
  function addTurn({ minRequests = 0, maxRequests = 6 } = {}) {
    const added = []
    if (rand() < 0.3) clock += int(1, 30) * 3600000 // 隔几小时再继续（可能跨天）
    if (rand() < 0.25) cwd = pick(REF_CWDS)
    const preCount = int(0, 2)
    for (let i = 0; i < preCount; i += 1) added.push(userRow(next(1, 20), pick(nonBoundaryUserMessages)(), { typeFirst: rand() < 0.5 }))
    let queueTs = null
    if (rand() < 0.22) {
      queueTs = next(1, 15)
      added.push(queueRow(queueTs, { withContent: rand() < 0.8 }))
    }
    if (queueTs === null || rand() < 0.88) {
      const omitTs = rand() < 0.06
      const message = pick(boundaryMessages)()
      if (typeof message === 'string') added.push(`{${common(next(1, 15), omitTs)}"content":${JSON.stringify(message)},"uuid":"${id('u')}","type":"user"}`)
      else added.push(userRow(next(1, 15), message, { omitTs, typeFirst: rand() < 0.5 }))
    }
    lastTurnAssistantTs = null
    // 偶数轮固定带一条 system 行（压缩边界 / 上下文样本），其余靠随机
    if (turnIndex % 2 === 1 || rand() < 0.15) added.push(rand() < 0.5 ? compactRow(next(0, 3)) : contextUsageRow(next(0, 3)))
    turnIndex += 1
    const requests = int(minRequests, maxRequests)
    for (let r = 0; r < requests; r += 1) {
      if (rand() < 0.1) added.push(rand() < 0.5 ? compactRow(next(0, 3)) : contextUsageRow(next(0, 3)))
      if (rand() < 0.3) added.push(pick(junkRows)())
      // 每轮第一条请求固定带一条 api-request-blob 行
      if (r === 0 || rand() < 0.5) added.push(blobRow(next(0, 2)))
      const kind = pick(['normal', 'normal', 'normal', 'third-party', 'cache-only', 'zero', 'none'])
      const ts = next(1, 40)
      added.push(assistantRow(ts, { usage: kind, typeFirst: rand() < 0.2, omitTs: rand() < 0.03 }))
      if (kind !== 'none') lastTurnAssistantTs = ts
      // 每轮第一条请求固定带一条 tool_result 行；奇数轮的这一条是大体积
      if (r === 0 || rand() < 0.7) {
        const size = r === 0 && turnIndex % 2 === 1 ? int(8000, 20000) : smallOrBig(rand, int)
        added.push(toolResultRow(next(0, 10), size, {
          typeFirst: rand() < 0.3,
          numericTs: !numericTimestamps && rand() < 0.1,
          nested: rand() < 0.2,
        }))
      }
      if (rand() < 0.12) added.push(userRow(next(0, 5), pick(nonBoundaryUserMessages)(), { typeFirst: rand() < 0.5 }))
    }
    lines.push(...added)
    return added
  }

  function render(eol = '\n') {
    return lines.length ? lines.join(eol) + eol : ''
  }

  return { lines, numericTimestamps, addTurn, continueLastTurn, render, lastTurnAssistantTs: () => lastTurnAssistantTs }
}

// ==================== 对比 ====================

async function checkFile(filePath, label) {
  const entries = readEntries(filePath)
  // 旧算法作用于整份文件：本轮口径（用来确认只有 compactBoundary* 可能不同）与整份合计
  const refTurnWholeFile = refTokenMetrics(entries)
  const expectedWhole = refTokenMetrics(entries, { latestTurnOnly: false })
  const { view, tail } = refTurnScopedView(entries)

  const actualTurn = await t.getTokenMetricsByFile(filePath)
  assert.deepStrictEqual(actualTurn, refTokenMetrics(view), `${label}: 本轮指标`)
  if (actualTurn) {
    // 与旧算法作用于整份文件相比，只有 compactBoundary* 可能不同（它们只被运行中的轮询使用）
    const others = diffKeys(actualTurn, refTurnWholeFile).filter(key => !COMPACT_BOUNDARY_KEYS.includes(key))
    assert.deepEqual(others, [], `${label}: 本轮指标与整份旧算法只允许 compactBoundary* 不同`)
  }

  assert.deepStrictEqual(await t.getTokenMetricsByFile(filePath, { latestTurnOnly: false }), expectedWhole, `${label}: 整份合计`)
  for (const sinceMs of productionRunStarts(entries)) {
    assert.deepStrictEqual(
      await t.getTokenMetricsByFile(filePath, { tokenSinceMs: sinceMs }),
      refTokenMetrics(entries, { tokenSinceMs: sinceMs }),
      `${label}: 运行中指标 tokenSinceMs=${sinceMs}`
    )
  }
  assert.deepStrictEqual(await t.getSpeedMetricsByFile(filePath), refSpeed(tail), `${label}: 本轮速度`)
  assert.strictEqual(await t.getLatestSessionCwdByFile(filePath), refCwd(entries), `${label}: cwd`)
  return entries
}

// ==================== 用例 ====================

/** 生成器自检：防止行形态写坏后差分对比空转（两边都只看到一堆坏行）。 */
function assertTranscriptIsMeaningful(transcript, label) {
  const entries = transcript.lines.map(line => {
    try { return JSON.parse(line) } catch (_) { return null }
  })
  const valid = entries.filter(Boolean)
  const requests = valid.filter(entry => entry.type === 'assistant' && entry.message?.usage)
  const boundaries = valid.filter(refIsBoundary)
  const toolResults = valid.filter(entry => entry.type === 'user' && refIsToolResultOnly(entry.message?.content))
  assert.ok(requests.length >= 8, `${label}: 至少 8 条有效请求行（实际 ${requests.length}）`)
  assert.ok(boundaries.length >= 3, `${label}: 至少 3 条轮边界（实际 ${boundaries.length}）`)
  assert.ok(toolResults.length >= 6, `${label}: 至少 6 条纯 tool_result 行（实际 ${toolResults.length}）`)
  assert.ok(toolResults.some(entry => Buffer.byteLength(JSON.stringify(entry)) >= 6000), `${label}: 有大体积 tool_result 行`)
  assert.ok(valid.some(entry => entry.type === 'system'), `${label}: 有 system 行`)
  assert.ok(valid.some(entry => entry.type === 'api-request-blob'), `${label}: 有 api-request-blob 行`)
  assert.ok(entries.some(entry => entry === null), `${label}: 有坏行 / 空行`)
}

async function runRandomTranscriptDifferentialTest() {
  const plans = [
    ...[1, 2, 3, 5, 8, 13, 21, 34].map(seed => ({ seed, chunkBytes: [null, 4096] })),
    ...[1, 2, 3].map(seed => ({ seed, chunkBytes: [700, 131, 29] })),
  ]
  for (const { seed, chunkBytes: chunkList } of plans) {
    for (const numericTimestamps of [false, true]) {
      const transcript = createTranscript(seed, { numericTimestamps })
      transcript.addTurn({ minRequests: 2, maxRequests: 4 })
      for (let i = 0; i < 3 + (seed % 5); i += 1) transcript.addTurn({ minRequests: 1, maxRequests: 6 })
      assertTranscriptIsMeaningful(transcript, `seed=${seed}`)
      const eol = seed % 3 === 0 ? '\r\n' : '\n'
      const file = path.join(TMP_ROOT, `diff-${seed}-${numericTimestamps ? 'num' : 'iso'}.jsonl`)
      fs.writeFileSync(file, transcript.render(eol))
      for (const chunkBytes of chunkList) {
        t.setScanChunkBytesForTest(chunkBytes)
        t.resetTranscriptScanStateForTest()
        await checkFile(file, `seed=${seed} numericTs=${numericTimestamps} chunk=${chunkBytes} eol=${JSON.stringify(eol)}`)
      }
    }
  }
  t.setScanChunkBytesForTest(null)
}

/** 手工构造的形态：不管随机数怎么落，这些边界情况都必须被覆盖到。 */
async function runHandWrittenShapesTest() {
  const file = path.join(TMP_ROOT, 'shapes.jsonl')
  const T0 = Date.UTC(2026, 11, 1, 8, 0, 0)
  const iso = (offsetSec) => new Date(T0 + offsetSec * 1000).toISOString()
  const usageRow = (sec, input, cacheRead, output, stop, extra = '') =>
    `{"parentUuid":"p","cwd":"D:\\\\shape","timestamp":"${iso(sec)}","message":{"model":"claude-opus-4-8","role":"assistant","content":[{"type":"text","text":"ok"}],"stop_reason":${JSON.stringify(stop)},"usage":{"input_tokens":${input},"cache_creation_input_tokens":0,"cache_read_input_tokens":${cacheRead},"output_tokens":${output}}},"uuid":"u${sec}","type":"assistant"${extra}}`
  const bigToolResult = (sec, size) =>
    `{"parentUuid":"p","cwd":"D:\\\\shape","timestamp":"${iso(sec)}","message":{"role":"user","content":[{"tool_use_id":"toolu_a","type":"tool_result","content":"${'x'.repeat(size)}"}]},"uuid":"t${sec}","type":"user"}`

  const turns = [
    // 第 1 轮：正常请求 + 压缩边界 + 上下文样本
    [
      `{"parentUuid":null,"cwd":"D:\\\\shape","timestamp":"${iso(0)}","message":{"role":"user","content":"第一轮"},"uuid":"u0","type":"user"}`,
      usageRow(10, 100, 1000, 50, 'end_turn'),
      `{"type":"system","subtype":"compact_boundary","timestamp":"${iso(20)}","compactMetadata":{"trigger":"auto","preTokens":150000,"postTokens":20000},"uuid":"c1"}`,
      `{"type":"system","subtype":"context_usage","timestamp":"${iso(21)}","data":{"usage":{"total":90000},"total_tokens":1000000},"uuid":"c2"}`,
      bigToolResult(30, 3000),
    ],
    // 第 2 轮：只有 cache、没有输入输出（本轮合计为 0 → 旧实现的第二遍口径），没有 stop_reason
    [
      `{"parentUuid":"p","cwd":"D:\\\\shape","timestamp":"${iso(40)}","message":{"role":"user","content":[{"type":"text","text":"第二轮"}]},"uuid":"u40","type":"user"}`,
      usageRow(50, 0, 5000, 0, null),
      usageRow(70, 0, 6000, 0, null),
      // 数字时间戳的 tool_result 行（过滤规则不跳过）
      `{"parentUuid":"p","cwd":"D:\\\\shape","timestamp":${T0 + 80 * 1000},"message":{"role":"user","content":[{"tool_use_id":"toolu_b","type":"tool_result","content":"ok"}]},"uuid":"t80","type":"user"}`,
    ],
    // 第 3 轮：轮起点没有时间戳 → 耗时回退用更早的带时间戳边界；本轮没有任何请求
    [
      `{"parentUuid":"p","cwd":"D:\\\\shape","message":{"role":"user","content":"第三轮"},"uuid":"u90","type":"user"}`,
    ],
    // 第 4 轮：queue-operation 作为最后一条边界，后面跟一条嵌套了 user 消息形状入参的 assistant 行
    [
      `{"type":"queue-operation","operation":"enqueue","timestamp":"${iso(100)}","sessionId":"s","uuid":"q1","content":"排队的提示"}`,
      `{"parentUuid":"p","cwd":"E:\\\\other","timestamp":"${iso(110)}","message":{"model":"deepseek-v4-pro","role":"assistant","content":[{"type":"tool_use","id":"toolu_z","name":"Bash","input":{"message":{"role":"user","content":[{"tool_use_id":"toolu_y","type":"tool_result","content":"nested"}]}}}],"stop_reason":"tool_use","usage":{"input_tokens":321,"cache_read_input_tokens":12345,"output_tokens":77}},"uuid":"u110","type":"assistant"}`,
    ],
    // 第 5 轮：tool_result + 用户补充 → 边界；没有请求、没有 cwd
    [
      `{"parentUuid":"p","timestamp":"${iso(130)}","message":{"role":"user","content":[{"tool_use_id":"toolu_c","type":"tool_result","content":"done"},{"type":"text","text":"继续"}]},"uuid":"u130","type":"user"}`,
      '',
      '   ',
      '{"type":"assistant","message":{"usage":{"input_tokens":5',
    ],
  ]
  fs.writeFileSync(file, turns.flat().join('\n') + '\n')
  for (const chunkBytes of [null, 64, 17]) {
    t.setScanChunkBytesForTest(chunkBytes)
    t.resetTranscriptScanStateForTest()
    const entries = await checkFile(file, `手工形态 chunk=${chunkBytes}`)
    // 确认这些形态确实存在（防止以后改坏生成器 / 用例后测试空转）
    assert.equal(lastBoundaryIndex(entries), entries.findIndex(entry => entry?.uuid === 'u130'), '最后一轮的起点是 tool_result + 文本那条')
    assert.ok(entries.some(entry => entry?.type === 'system' && entry.subtype === 'compact_boundary'), '有压缩边界')
    assert.ok(entries.some(entry => entry?.type === 'assistant' && typeof entry.timestamp === 'number' || entry?.type === 'user' && typeof entry.timestamp === 'number'), '有数字时间戳的行')
  }
  t.setScanChunkBytesForTest(null)

  // 最后一轮（起点 u130）没有任何请求：本轮指标全 0；上一轮的请求时间戳用于耗时回退（早于本轮起点 → null）
  const lastTurn = await t.getTokenMetricsByFile(file)
  assert.equal(lastTurn.inputTokens, 0)
  assert.equal(lastTurn.contextUsage, 90000, '本轮没有样本时用回看找到的上一条上下文样本')
  assert.equal(lastTurn.contextSource, 'system-context')
  assert.equal(lastTurn.durationMs, null)

  // 运行中：第 4 轮那条 assistant 行的时间戳正好等于 tokenSinceMs
  const run = await t.getTokenMetricsByFile(file, { tokenSinceMs: T0 + 110 * 1000 })
  assert.equal(run.inputTokens, 321)
  assert.equal(run.cacheReadTokens, 12345)
  assert.equal(run.outputTokens, 77)
}

async function runIncrementalAppendTest() {
  for (const [seed, chunkBytes] of [[5, null], [21, 4096], [88, 700]]) {
    for (const numericTimestamps of [false, true]) {
      const transcript = createTranscript(seed, { numericTimestamps })
      transcript.addTurn({ minRequests: 2, maxRequests: 3 })
      transcript.addTurn({ minRequests: 1, maxRequests: 2 })
      const file = path.join(TMP_ROOT, `grow-${seed}-${numericTimestamps ? 'num' : 'iso'}.jsonl`)
      fs.writeFileSync(file, transcript.render())
      t.setScanChunkBytesForTest(chunkBytes)
      t.resetTranscriptScanStateForTest()
      const label = `增量 seed=${seed} numericTs=${numericTimestamps}`
      await checkFile(file, `${label} 初始`)

      // 文件没变：一个字节都不读（运行中累加器按 tokenSinceMs 区分，这里用 checkFile 最后用过的那个取值）
      const currentSinceMs = productionRunStarts(readEntries(file)).at(-1)
      scan.takeReadBytesForTest()
      await t.getTokenMetricsByFile(file)
      await t.getTokenMetricsByFile(file, { tokenSinceMs: currentSinceMs })
      await t.getSpeedMetricsByFile(file)
      assert.equal(scan.takeReadBytesForTest(), 0, `${label}: 文件没变时不读盘`)

      for (let step = 0; step < 5; step += 1) {
        const added = step % 3 === 2
          ? transcript.addTurn({ minRequests: 0, maxRequests: 2 })
          : transcript.continueLastTurn(1 + (step % 2))
        for (const line of added) {
          if (line.length > 40 && line.length % 2 === 0) {
            // 先写半行：此时文件末尾是残行，结果必须等于“只算完整行”的旧算法
            fs.appendFileSync(file, line.slice(0, Math.floor(line.length / 3)))
            await checkFile(file, `${label} 第 ${step} 步写到一半`)
            fs.appendFileSync(file, `${line.slice(Math.floor(line.length / 3))}\n`)
          } else {
            fs.appendFileSync(file, `${line}\n`)
          }
        }
        await checkFile(file, `${label} 第 ${step} 步`)
      }
      assertTranscriptIsMeaningful(transcript, `增量 seed=${seed}`)
    }
  }
  t.setScanChunkBytesForTest(null)
}

async function runReplaceAndTruncateTest() {
  const file = path.join(TMP_ROOT, 'replace.jsonl')
  const first = createTranscript(71)
  first.addTurn({ minRequests: 3, maxRequests: 3 })
  first.addTurn({ minRequests: 2, maxRequests: 2 })
  fs.writeFileSync(file, first.render())
  t.resetTranscriptScanStateForTest()
  await checkFile(file, '替换前')

  // 文件变小（被截断）：丢弃状态重建
  const shorter = createTranscript(72)
  shorter.addTurn({ minRequests: 1, maxRequests: 1 })
  fs.writeFileSync(file, shorter.render())
  assert.ok(fs.statSync(file).size < Buffer.byteLength(first.render()))
  await checkFile(file, '截断后')

  // 大小不变、内容被换掉、mtime 变了：同样重建（每个 input_tokens 加减 1，数字位数不变）
  const before = fs.statSync(file)
  const raw = fs.readFileSync(file, 'utf8')
  fs.writeFileSync(file, raw.replace(/"input_tokens":(\d+)/g, (match, digits) => {
    const value = Number(digits)
    const next = value % 2 === 0 ? value + 1 : value - 1
    return `"input_tokens":${next}`
  }))
  assert.equal(fs.statSync(file).size, before.size, '用例前提：替换后大小不变')
  assert.notEqual(fs.readFileSync(file, 'utf8'), raw, '用例前提：内容确实变了')
  const future = new Date(before.mtimeMs + 5000)
  fs.utimesSync(file, future, future)
  assert.notEqual(fs.statSync(file).mtimeMs, before.mtimeMs, '用例前提：mtime 已变化')
  await checkFile(file, '同大小替换后')

  // 文件消失 → null；重新出现 → 恢复
  fs.rmSync(file)
  assert.equal(await t.getTokenMetricsByFile(file), null)
  assert.equal(await t.getSpeedMetricsByFile(file), null)
  fs.writeFileSync(file, first.render())
  await checkFile(file, '重新出现后')
}

async function runEmptyAndNoBoundaryTest() {
  const blank = path.join(TMP_ROOT, 'blank.jsonl')
  for (const content of ['', '\n', '\n\n   \n\t\n', '{"type":"assistant","message":{"usage":']) {
    fs.writeFileSync(blank, content)
    t.resetTranscriptScanStateForTest()
    const label = `空文件 ${JSON.stringify(content)}`
    assert.equal(await t.getTokenMetricsByFile(blank), null, `${label}: 与旧实现一样返回 null`)
    assert.equal(await t.getTokenMetricsByFile(blank, { latestTurnOnly: false }), null, `${label}: 整份模式`)
    assert.equal(await t.getSpeedMetricsByFile(blank), null, `${label}: 速度`)
    assert.equal(await t.getLatestSessionCwdByFile(blank), '', `${label}: cwd`)
  }
  // 有非空白行（哪怕是坏行）就不算空文件
  fs.writeFileSync(blank, '\n\n{"type":"x"}\n\n')
  t.resetTranscriptScanStateForTest()
  assert.deepStrictEqual(await t.getTokenMetricsByFile(blank), refTokenMetrics([null, { type: 'x' }]))

  // 没有任何用户消息：整份算一轮
  const noBoundary = path.join(TMP_ROOT, 'no-boundary.jsonl')
  const transcript = createTranscript(9)
  const rows = [
    transcript.continueLastTurn(3),
    transcript.addTurn({ minRequests: 2, maxRequests: 2 }),
  ]
  const keep = rows.flat().filter(line => {
    try {
      const parsed = JSON.parse(line)
      return !refIsBoundary(parsed)
    } catch (_) {
      return true
    }
  })
  fs.writeFileSync(noBoundary, `${keep.join('\n')}\n`)
  assert.ok(keep.some(line => line.includes('"type":"assistant"')), '用例前提：保留了一些 assistant 行')
  t.resetTranscriptScanStateForTest()
  const entries = await checkFile(noBoundary, '没有轮边界')
  assert.equal(lastBoundaryIndex(entries), -1)
}

async function runConcurrentCallsShareOneScanTest() {
  const file = path.join(TMP_ROOT, 'concurrent.jsonl')
  const transcript = createTranscript(55)
  transcript.addTurn({ minRequests: 3, maxRequests: 4 })
  transcript.addTurn({ minRequests: 3, maxRequests: 4 })
  fs.writeFileSync(file, transcript.render())
  const sinceMs = transcript.lastTurnAssistantTs() - 500
  const run = () => Promise.all([
    t.getTokenMetricsByFile(file),
    t.getTokenMetricsByFile(file),
    t.getTokenMetricsByFile(file, { tokenSinceMs: sinceMs }),
    t.getTokenMetricsByFile(file, { tokenSinceMs: sinceMs }),
    t.getTokenMetricsByFile(file, { tokenSinceMs: sinceMs }),
    t.getSpeedMetricsByFile(file),
  ])

  t.resetTranscriptScanStateForTest()
  scan.takeReadBytesForTest()
  const single = await run()
  const singleBytes = scan.takeReadBytesForTest()

  t.resetTranscriptScanStateForTest()
  scan.takeReadBytesForTest()
  const concurrent = await Promise.all(Array.from({ length: 12 }, () => run()))
  const concurrentBytes = scan.takeReadBytesForTest()
  assert.deepStrictEqual(concurrent, Array.from({ length: 12 }, () => single), '并发调用结果与单独调用相同')
  assert.ok(concurrentBytes <= singleBytes * 1.5 + 64 * 1024, `并发调用共用同一个扫描（单独 ${singleBytes} 字节，并发 ${concurrentBytes} 字节）`)

  const entries = readEntries(file)
  assert.deepStrictEqual(single[0], refTokenMetrics(refTurnScopedView(entries).view))
  assert.deepStrictEqual(single[2], refTokenMetrics(entries, { tokenSinceMs: sinceMs }))
}

async function runLookbackLimitsTest() {
  const file = path.join(TMP_ROOT, 'lookback.jsonl')
  const T0 = Date.UTC(2026, 11, 3, 9, 0, 0)
  const iso = (offsetSec) => new Date(T0 + offsetSec * 1000).toISOString()
  const padding = `"${'p'.repeat(4000)}"`
  const rows = [
    `{"type":"system","subtype":"compact_boundary","timestamp":"${iso(0)}","compactMetadata":{"preTokens":150000,"postTokens":20000}}`,
    `{"cwd":"D:\\\\early","timestamp":"${iso(1)}","message":{"role":"user","content":"第一轮"},"type":"user"}`,
    `{"cwd":"D:\\\\early","timestamp":"${iso(2)}","message":{"model":"claude-opus-4-8","role":"assistant","content":[],"stop_reason":"end_turn","usage":{"input_tokens":10,"cache_read_input_tokens":100,"output_tokens":5}},"type":"assistant"}`,
    // 几 KB 的工具输出把上一条样本 / 上一条请求 / 最后一个 cwd 推到回看范围之外
    `{"cwd":"D:\\\\early","timestamp":"${iso(3)}","message":{"role":"user","content":[{"tool_use_id":"a","type":"tool_result","content":${padding}}]},"type":"user"}`,
    `{"cwd":"D:\\\\early","timestamp":"${iso(4)}","message":{"role":"user","content":[{"tool_use_id":"b","type":"tool_result","content":${padding}}]},"type":"user"}`,
    // 最后一轮的起点消息没有时间戳：耗时回退 = 上一条请求 − 更早的带时间戳边界
    `{"timestamp":"${iso(5)}","message":{"role":"user","content":"第二轮"},"type":"user"}`.replace('"timestamp":"', '"x-timestamp":"'),
  ]
  fs.writeFileSync(file, `${rows.join('\n')}\n`)

  // 默认上限：都找得到
  t.setScanLimitsForTest({})
  t.resetTranscriptScanStateForTest()
  const found = await t.getTokenMetricsByFile(file)
  assert.equal(found.contextUsage, 20000, '回看找到上一条压缩边界')
  assert.equal(found.contextSource, 'compact-boundary')
  assert.equal(found.durationMs, 1000, '本轮没有请求：耗时回退 = 上一条请求 − 更早的带时间戳边界')
  assert.equal(t.getLatestSessionCwdByFile(file), 'D:\\early')

  // 回看上限调到 2 KB：按“找不到”处理
  t.setScanLimitsForTest({ contextLookbackBytes: 2048, cwdTailBytes: 512, cwdMaxBytes: 2048 })
  t.resetTranscriptScanStateForTest()
  const missing = await t.getTokenMetricsByFile(file)
  assert.equal(missing.contextUsage, 0)
  assert.equal(missing.contextSource, '')
  assert.equal(missing.durationMs, null, '上一条请求也在回看范围之外')
  assert.equal(t.getLatestSessionCwdByFile(file), '', '最后一个 cwd 在尾读范围之外')

  // 运行中模式：回放范围从上一条旧请求之后开始（T0 + 100s 之前 60 秒以上的请求算旧请求），
  // 上一条样本不在回放范围里，只能靠回看——回看不够时同样按 0 处理
  const runSinceMs = T0 + 100 * 1000
  const run = await t.getTokenMetricsByFile(file, { tokenSinceMs: runSinceMs })
  assert.equal(run.inputTokens, 0)
  assert.equal(run.contextUsage, 0, '运行中模式也只回看这么多')

  // 回看上限恢复默认：同一次运行能回看到上一条样本（与整份旧算法相同）
  t.setScanLimitsForTest({})
  t.resetTranscriptScanStateForTest()
  const runDefault = await t.getTokenMetricsByFile(file, { tokenSinceMs: runSinceMs })
  assert.equal(runDefault.contextUsage, 20000)
  assert.deepStrictEqual(runDefault, refTokenMetrics(readEntries(file), { tokenSinceMs: runSinceMs }), '运行中指标与整份旧算法一致')
}

async function runLargeFileReadsOnlyTailTest() {
  // 约 45 MB：前面是几十 MB 的工具输出，最后一轮约 4.5 MB（需要逐级放大读取窗口才能找到本轮起点）
  const file = path.join(TMP_ROOT, 'large.jsonl')
  const T0 = Date.UTC(2026, 11, 4, 9, 0, 0)
  const iso = (offsetSec) => new Date(T0 + offsetSec * 1000).toISOString()
  const toolResult = (sec, size) =>
    `{"cwd":"D:\\\\large","timestamp":"${iso(sec)}","message":{"role":"user","content":[{"tool_use_id":"t${sec}","type":"tool_result","content":"${'q'.repeat(size)}"}]},"type":"user"}`
  const assistant = (sec, input) =>
    `{"cwd":"D:\\\\large","timestamp":"${iso(sec)}","message":{"model":"claude-sonnet-4-6","role":"assistant","content":[{"type":"tool_use","id":"t${sec + 1}","name":"Bash","input":{"command":"ls"}}],"stop_reason":"tool_use","usage":{"input_tokens":${input},"cache_creation_input_tokens":0,"cache_read_input_tokens":50000,"output_tokens":20}},"type":"assistant"}`

  const fd = fs.openSync(file, 'w')
  let sec = 0
  fs.writeSync(fd, `{"cwd":"D:\\\\large","timestamp":"${iso(0)}","message":{"role":"user","content":"第一轮"},"type":"user"}\n`)
  fs.writeSync(fd, `{"type":"system","subtype":"compact_boundary","timestamp":"${iso(1)}","compactMetadata":{"preTokens":150000,"postTokens":20000}}\n`)
  sec = 2
  for (let i = 0; i < 170; i += 1) {
    fs.writeSync(fd, `${assistant(sec, 100 + i)}\n`)
    fs.writeSync(fd, `${toolResult(sec + 1, 240 * 1024)}\n`)
    sec += 2
  }
  const lastTurnStartTs = T0 + (sec + 1) * 1000
  // 上一条上下文样本在第二轮起点之前不远的地方（回看很快就能找到）
  fs.writeSync(fd, `{"type":"system","subtype":"compact_boundary","timestamp":"${iso(sec)}","compactMetadata":{"trigger":"auto","preTokens":180000,"postTokens":15000}}\n`)
  fs.writeSync(fd, `{"cwd":"D:\\\\large","timestamp":"${iso(sec + 1)}","message":{"role":"user","content":"第二轮"},"type":"user"}\n`)
  fs.writeSync(fd, `${assistant(sec + 2, 700)}\n`)
  fs.writeSync(fd, `${toolResult(sec + 3, 3 * 1024 * 1024)}\n`)
  fs.writeSync(fd, `${assistant(sec + 4, 800)}\n`)
  fs.writeSync(fd, `${toolResult(sec + 5, 1024 * 1024)}\n`)
  fs.writeSync(fd, `{"cwd":"D:\\\\large","timestamp":"${iso(sec + 6)}","message":{"model":"claude-sonnet-4-6","role":"assistant","content":[{"type":"text","text":"done"}],"stop_reason":"end_turn","usage":{"input_tokens":900,"cache_creation_input_tokens":0,"cache_read_input_tokens":60000,"output_tokens":30}},"type":"assistant"}\n`)
  fs.closeSync(fd)
  const size = fs.statSync(file).size
  assert.ok(size > 40 * 1024 * 1024, `用例前提：文件足够大（${size} 字节）`)

  t.setScanChunkBytesForTest(null)
  t.resetTranscriptScanStateForTest()
  const heapBefore = process.memoryUsage().heapUsed
  scan.takeReadBytesForTest()
  const started = Date.now()
  const turn = await t.getTokenMetricsByFile(file)
  const readBytes = scan.takeReadBytesForTest()
  const heapAfter = process.memoryUsage().heapUsed
  const elapsed = Date.now() - started

  const entries = readEntries(file)
  assert.deepStrictEqual(turn, refTokenMetrics(refTurnScopedView(entries).view), '大文件的本轮指标')
  assert.equal(turn.inputTokens, 2400)
  assert.equal(turn.outputTokens, 70)
  // 本轮约 4.5 MB：向前找到本轮起点（逐级放大的几个块）+ 从起点读到末尾 + 回看上一条样本，远小于整份文件
  assert.ok(readBytes < 16 * 1024 * 1024, `只读尾部（文件 ${Math.round(size / 1048576)} MB，读了 ${Math.round(readBytes / 1048576)} MB）`)
  assert.ok(heapAfter - heapBefore < 48 * 1024 * 1024, `堆内存增量有界（${Math.round((heapAfter - heapBefore) / 1048576)} MB）`)

  // 运行中：只回放本次运行的区域，不读前面的几十 MB
  scan.takeReadBytesForTest()
  const run = await t.getTokenMetricsByFile(file, { tokenSinceMs: lastTurnStartTs })
  const runReadBytes = scan.takeReadBytesForTest()
  assert.deepStrictEqual(run, refTokenMetrics(entries, { tokenSinceMs: lastTurnStartTs }))
  // 向前找到上一条旧请求（逐级放大的几个块）+ 回放本次运行的区域（约 4.5 MB），不读前面的几十 MB
  assert.ok(runReadBytes < 16 * 1024 * 1024, `运行中只回放本次运行的区域（读了 ${Math.round(runReadBytes / 1048576)} MB）`)

  // 新增几行：只读新增字节
  fs.appendFileSync(file, `${assistant(sec + 20, 950)}\n`)
  const appended = await t.getTokenMetricsByFile(file)
  assert.equal(appended.inputTokens, 3350)
  assert.ok(scan.takeReadBytesForTest() < 64 * 1024, '增量只读新增字节')

  console.log(`  大文件用例：${Math.round(size / 1048576)} MB，首次读 ${Math.round(readBytes / 1048576)} MB / ${elapsed} ms，堆增量 ${Math.round((heapAfter - heapBefore) / 1048576)} MB`)
}

async function runLinesEntryStillMatchesTest() {
  // 按行数组的入口（测试 / 既有调用方）与旧实现一致
  const transcript = createTranscript(64)
  transcript.addTurn({ minRequests: 2, maxRequests: 3 })
  transcript.addTurn({ minRequests: 2, maxRequests: 3 })
  const file = path.join(TMP_ROOT, 'lines.jsonl')
  fs.writeFileSync(file, transcript.render())
  const rawLines = fs.readFileSync(file, 'utf8').split('\n').filter(line => line.trim())
  const entries = readEntries(file)
  // 与生产一致的 tokenSinceMs（落在轮起点消息与它之后第一条请求之间）
  const sinceMs = productionRunStarts(entries)[2]

  assert.deepStrictEqual(t.collectClaudeTokenMetricsFromLines(rawLines), refTokenMetrics(entries))
  assert.deepStrictEqual(t.collectClaudeTokenMetricsFromLines(rawLines, { tokenSinceMs: sinceMs }), refTokenMetrics(entries, { tokenSinceMs: sinceMs }))
  assert.deepStrictEqual(t.collectClaudeTokenMetricsFromLines(rawLines, { latestTurnOnly: false }), refTokenMetrics(entries, { latestTurnOnly: false }))
  assert.equal(t.collectClaudeTokenMetricsFromLines([]), null)
  // 同一份文件走扫描入口，结果与行数组入口相同
  t.resetTranscriptScanStateForTest()
  assert.deepStrictEqual(await t.getTokenMetricsByFile(file), t.collectClaudeTokenMetricsFromLines(rawLines))
  assert.deepStrictEqual(await t.getTokenMetricsByFile(file, { tokenSinceMs: sinceMs }), t.collectClaudeTokenMetricsFromLines(rawLines, { tokenSinceMs: sinceMs }))
}

async function runStateLimitTest() {
  // 状态条目数超过上限后整体清空：之后再访问时从尾部重建，结果不变（上限调小，免得造几百个文件）
  t.setStateLimitForTest(4)
  const files = []
  for (let index = 0; index < 9; index += 1) {
    const transcript = createTranscript(9000 + index)
    transcript.addTurn({ minRequests: 2, maxRequests: 3 })
    const file = path.join(TMP_ROOT, `limit-${index}.jsonl`)
    fs.writeFileSync(file, transcript.render())
    files.push(file)
    await t.getTokenMetricsByFile(file)
  }
  for (const index of [0, 1, 4, 7, 8]) {
    await checkFile(files[index], `状态上限之后 #${index}`)
  }
  t.setStateLimitForTest(0)
}

async function run() {
  await runHandWrittenShapesTest()
  await runRandomTranscriptDifferentialTest()
  await runIncrementalAppendTest()
  await runReplaceAndTruncateTest()
  await runEmptyAndNoBoundaryTest()
  await runConcurrentCallsShareOneScanTest()
  await runLookbackLimitsTest()
  await runLinesEntryStillMatchesTest()
  await runStateLimitTest()
  await runLargeFileReadsOnlyTailTest()
  console.log('claude transcript tail scan tests passed')
}

run().then(() => {
  os.homedir = REAL_HOMEDIR
  fs.rmSync(TMP_ROOT, { recursive: true, force: true })
}).catch(async error => {
  console.error(error)
  process.exitCode = 1
  os.homedir = REAL_HOMEDIR
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }) } catch (_) {}
})
