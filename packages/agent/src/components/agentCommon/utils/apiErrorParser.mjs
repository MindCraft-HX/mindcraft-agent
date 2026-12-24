/**
 * 公共 API / 执行器 / 上游网关错误结构化解析器（四家 Provider 共用底座）。
 *
 * 设计约束：
 * 1. 纯函数、零 Node 专属全局依赖，可在渲染端与单测环境直接运行。
 * 2. 严格区分「显式错误对象」（msg.type === 'error' / msg.isError === true 等）与
 *    「普通助手文本消息」：对普通助手消息仅在整条文本严格命中执行器/CLI/网关错误信封时才解析，
 *    绝不误伤包含 Markdown 代码块、标题、列表或正常讨论报错/JSON 示例的普通 AI 回复。
 * 3. 自动递归解包嵌套转义 JSON（含被网关截断的 last_upstream_error / (last error: {...})）与
 *    502/503/504 网关 HTML 页面，去重提炼核心原因、操作建议与元数据胶囊。
 * 4. 所有输出字段（尤其是 formattedRaw / summary / hint）强制经过密钥脱敏清洗。
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UPPER_ENUM_RE = /^[A-Z][A-Z0-9_]{5,}$/

const HTTP_STATUS_TEXT_MAP = Object.freeze({
  400: 'Bad Request',
  401: 'Unauthorized',
  402: 'Payment Required',
  403: 'Forbidden',
  404: 'Not Found',
  408: 'Request Timeout',
  409: 'Conflict',
  413: 'Payload Too Large',
  422: 'Unprocessable Entity',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
  520: 'Web Server Returned an Unknown Error',
  521: 'Web Server Is Down',
  522: 'Connection Timed Out',
  523: 'Origin Is Unreachable',
  524: 'A Timeout Occurred',
  529: 'Site Is Overloaded',
})

/**
 * 抹除文本中的潜在 API Key、Bearer/Basic 凭证、JWT、URL 查询密钥与高熵长令牌。
 * 遵循安全规范：不保留任何真实密钥前缀或长度信息。
 *
 * @param {string} raw
 * @returns {string}
 */
export function redactErrorSecrets(raw) {
  let text = String(raw ?? '')
  if (!text) return ''

  // 1. JSON / Header / 键值对中的显式密钥字段
  text = text.replace(
    /(["']?(?:x-api-key|x-goog-api-key|api[-_]?key|apikey|auth[-_]?token|access[-_]?token|refresh[-_]?token|client[-_]?secret|secret[-_]?key|private[-_]?key|password)["']?\s*[:=]\s*["']?)([^"'\s,;}\]\r\n]{4,})(["']?)/gi,
    '$1[REDACTED]$3',
  )

  // 2. Authorization: Bearer / Basic 或裸 Bearer 令牌
  text = text.replace(
    /(["']?authorization["']?\s*[:=]\s*["']?(?:Bearer|Basic)\s+)([^"'\s,;}\]\r\n]+)/gi,
    '$1[REDACTED]',
  )
  text = text.replace(
    /\b(Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{8,})/gi,
    '$1 [REDACTED]',
  )

  // 3. URL 查询参数中的 key / token / secret
  text = text.replace(
    /([?&](?:key|api_key|apikey|token|access_token|auth_token|client_secret|secret)=)([^&\s"'<>)\]]+)/gi,
    '$1[REDACTED]',
  )

  // 4. 常见平台标准前缀密钥（OpenAI / Anthropic / Relay sk-*, Gemini AIza*, GitHub, HF, Slack, AWS）
  text = text.replace(/\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]')
  text = text.replace(/\bAIza[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_KEY]')
  text = text.replace(/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{12,}\b/g, '[REDACTED_KEY]')
  text = text.replace(/\bhf_[A-Za-z0-9]{12,}\b/g, '[REDACTED_KEY]')
  text = text.replace(/\bxox[baprs]-[A-Za-z0-9-]{12,}\b/g, '[REDACTED_KEY]')
  text = text.replace(/\bAKIA[0-9A-Z]{12,}\b/g, '[REDACTED_KEY]')

  // 5. JWT 三段式令牌
  text = text.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    '[REDACTED_TOKEN]',
  )

  // 6. 独立高熵长令牌（>= 32 位，同时含大写、小写与数字，或 >= 40 位十六进制串；排除 UUID 与枚举常量）
  text = text.replace(/\b[A-Za-z0-9_-]{32,}\b/g, (token) => {
    if (UUID_RE.test(token) || UPPER_ENUM_RE.test(token)) return token
    if (/^[0-9a-f]{40,}$/i.test(token)) return '[REDACTED_TOKEN]'
    const hasUpper = /[A-Z]/.test(token)
    const hasLower = /[a-z]/.test(token)
    const hasDigit = /\d/.test(token)
    // 排除连字符分词的正常模型名/标识（如 claude-opus-5-5-high 全小写）
    if (hasUpper && hasLower && hasDigit) return '[REDACTED_TOKEN]'
    return token
  })

  return text
}

function formatSecondsToDuration(totalSeconds) {
  const sec = Math.round(Number(totalSeconds))
  if (!Number.isFinite(sec) || sec <= 0) return ''
  if (sec < 60) return `${sec}s`
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  if (h > 0) return `${h}h${m > 0 ? `${m}m` : ''}${s > 0 ? `${s}s` : ''}`
  return `${m}m${s > 0 ? `${s}s` : ''}`
}

function extractMessageText(msg) {
  if (typeof msg === 'string') return msg
  if (!msg || typeof msg !== 'object') return ''
  if (typeof msg.text === 'string' && msg.text.trim()) return msg.text
  if (typeof msg.message === 'string' && msg.message.trim()) return msg.message
  if (Array.isArray(msg.message?.content)) {
    const joined = msg.message.content
      .filter(block => block && typeof block.text === 'string')
      .map(block => block.text)
      .join('\n')
    if (joined.trim()) return joined
  }
  if (Array.isArray(msg.content)) {
    const joined = msg.content
      .filter(block => block && typeof block.text === 'string')
      .map(block => block.text)
      .join('\n')
    if (joined.trim()) return joined
  }
  if (typeof msg.error === 'string' && msg.error.trim()) return msg.error
  if (msg.error && typeof msg.error === 'object') {
    try { return JSON.stringify({ error: msg.error }) } catch (_) { return '' }
  }
  return ''
}

function isExplicitErrorObject(msg, options = {}) {
  if (options.explicitError === true) return true
  if (!msg || typeof msg !== 'object') return false
  if (
    msg.type === 'error'
    || msg.subtype === 'error'
    || msg.isError === true
    || msg.is_error === true
    || msg._isApiError === true
  ) {
    return true
  }
  if (msg.role === 'tool') {
    const toolType = String(msg.toolName || msg.rawType || '').trim().toLowerCase()
    return toolType === 'error'
  }
  return false
}

/**
 * 判断非显式错误消息（如普通 assistant 文本或 system 文本）是否整条严格匹配执行器/API/网关错误信封。
 * 严禁误伤含 Markdown 代码块、列表、标题或多段对话解释的正常 AI 回复。
 */
function matchesStrictErrorEnvelope(rawText, role = '') {
  const trimmed = String(rawText || '').trim()
  if (!trimmed) return false

  // 硬门禁：正常 AI 讨论报错几乎都会使用代码块围栏、Markdown 标题或条目列表；真实执行器错误从不使用代码块围栏
  if (/```|~~~/.test(trimmed)) return false

  // 1. 原始网关 HTML 错误页（整条响应就是 HTML 且带 4xx/5xx 标题）
  if (
    /^[⚠⚠️❌\s]*(?:<!DOCTYPE\s+html[^>]*>\s*)?<html\b[\s\S]*?<title>\s*(?:[^<]*?\b(?:40[01348]|429|50[0234]|52[0-6])\b[^<]*)<\/title>[\s\S]*?<\/html>\s*$/i.test(trimmed)
  ) {
    return true
  }

  // 非 HTML 场景下，拒绝含 Markdown 标题或列表的对话回复
  if (/(?:^|\n)#{1,6}\s+\S/.test(trimmed)) return false
  if (/(?:^|\n)\s*(?:[-*+]\s+\S|\d+\.\s+\S)/.test(trimmed)) return false

  // 2. AGY 执行器 / CLI 重试信封：⚠ agent executor error: ... / API error (attempt N): ...
  if (/^[⚠⚠️❌\s]*(?:agent executor error|API error\s*\(attempt\s*\d+\))\s*:\s*/i.test(trimmed)) {
    // 必须包含真实错误载荷特征（状态码、RPC 状态、JSON、回环桥或网络异常关键字等），且不含空行分段的长篇解释
    const hasErrorSignal = /\b(?:Error\s+\d+|Status:\s*(?:\d{3}|UNAVAILABLE|DEADLINE_EXCEEDED|RESOURCE_EXHAUSTED|INTERNAL|PERMISSION_DENIED|UNAUTHENTICATED)|doRequest:|wsarecv|ECONN|ETIMEDOUT|UND_ERR_|EPIPE|EAI_AGAIN|timeout|EOF|failed|unavailable|denied|unauthorized|forbidden)\b|MindCraft Antigravity relay proxy|\{"error"/i.test(trimmed)
    const hasProseParagraphs = /\n\s*\n(?![\s"{}[\]])/.test(trimmed)
    return hasErrorSignal && !hasProseParagraphs
  }

  // 3. Claude Code / Anthropic CLI 信封：API Error: 429 {...} / API Error: Cannot connect...
  const apiErrorMatch = /^[⚠⚠️❌\s]*API Error:\s*([\s\S]+)$/.exec(trimmed)
  if (apiErrorMatch) {
    const body = apiErrorMatch[1].trim()
    if (/^(?:HTTP\s+)?\d{3}\b[\s:,-]*(?:\{[\s\S]*\}|<(?:\!DOCTYPE\s+html|html)\b[\s\S]*<\/html>|[^\n]{1,360})$/i.test(body)) {
      return true
    }
    if (/^\{\s*"(?:type|error|message|detail)"[\s\S]*\}$/.test(body)) {
      return true
    }
    if (/^(?:Cannot\b|Unable to\b|Connection\b|Request timed out\b|Rate limit\b|Overloaded\b|fetch failed\b|ECONN|ETIMEDOUT|ENOTFOUND)[^\n]*(?:\n[^\n]{1,200})?$/i.test(body)) {
      return true
    }
    return false
  }

  // 4. Codex / WorkBuddy / 通用流式错误信封
  if (
    /^[⚠⚠️❌\s]*(?:Stream error|OpenAI API error|Anthropic API error|Upstream error|Gateway error|Execution error|Fatal error)\s*(?:\([^)]*\))?\s*:\s*(?:\{[\s\S]*\}|<(?:\!DOCTYPE\s+html|html)\b[\s\S]*<\/html>|(?:Error\s+|HTTP\s+)?\d{3}\b[^\n]*|[^\n]{3,360})$/i.test(trimmed)
  ) {
    return true
  }

  // 5. System 角色带 ⚠/❌ 前缀的结构化 JSON / HTTP 状态错误（排除普通单行轻提示如「⚠ 更早的对话没有显示」）
  if (role === 'system' && /^[⚠⚠️❌]/.test(trimmed)) {
    if (/\{\s*"error"\s*:/.test(trimmed) || /<html\b[\s\S]*<title>/i.test(trimmed)) return true
    if (/\b(?:HTTP|Error|Status)[:\s]+(?:40[01348]|429|50[0234]|52[0-6]|UNAVAILABLE|DEADLINE_EXCEEDED)\b/i.test(trimmed)) return true
    if (/MindCraft Antigravity relay proxy/i.test(trimmed)) return true
  }

  return false
}

/**
 * 扫描文本中所有括号平衡的顶层 JSON 对象片段。
 */
function extractBalancedJsonObjects(text) {
  const results = []
  const str = String(text || '')
  let depth = 0
  let start = -1
  let inString = false
  let escaped = false

  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '{') {
      if (depth === 0) start = i
      depth += 1
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1
        if (depth === 0 && start >= 0) {
          const rawSlice = str.slice(start, i + 1)
          try {
            const parsed = JSON.parse(rawSlice)
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              results.push({ start, end: i + 1, raw: rawSlice, parsed })
            }
          } catch (_) {}
          start = -1
        }
      }
    }
  }
  return results
}

function decodeJsonStringToken(rawToken) {
  try {
    return JSON.parse(`"${rawToken}"`)
  } catch (_) {
    return rawToken
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
  }
}

/**
 * 从被网关截断的 JSON 字符串（如以 `type.googl...` 结尾的 last_upstream_error）中安全提取已知错误字段。
 */
function parseTruncatedJsonFragment(raw) {
  const text = String(raw || '').trim()
  if (!text.startsWith('{')) return null

  const out = {}
  const stringKeys = ['code', 'status', 'type', 'message', 'detail', 'model', 'provider', 'reset_time', 'resetTime']
  for (const key of stringKeys) {
    const re = new RegExp(`"${key}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`)
    const m = re.exec(text)
    if (m && m[1] !== '') {
      out[key] = decodeJsonStringToken(m[1])
    }
  }

  const numKeys = ['code', 'status', 'reset_seconds', 'resetSeconds', 'retry_after', 'retryAfter']
  for (const key of numKeys) {
    if (out[key] !== undefined) continue
    const re = new RegExp(`"${key}"\\s*:\\s*(\\d+)\\b`)
    const m = re.exec(text)
    if (m) out[key] = Number(m[1])
  }

  if (!Object.keys(out).length) return null
  return {
    error: out,
    _truncated: true,
  }
}

/**
 * 清理字符串中内嵌的 `(last error: {\n ...})` 或 `(upstream error: {\n ...})` 重复块，
 * 返回清理后的主句与解包出的内嵌对象。
 */
function splitEmbeddedLastErrorFromMessage(messageText) {
  const text = String(messageText || '')
  const match = /\s*\((?:last[ _-]?error|upstream[ _-]?error|cause)\s*:\s*(\{[\s\S]*)$/i.exec(text)
  if (!match) return { cleanMessage: text.trim(), embeddedObject: null }

  const cleanMessage = text.slice(0, match.index).trim()
  let innerRaw = match[1].trim()
  if (innerRaw.endsWith(')')) innerRaw = innerRaw.slice(0, -1).trim()

  let embeddedObject = null
  try {
    embeddedObject = JSON.parse(innerRaw)
  } catch (_) {
    embeddedObject = parseTruncatedJsonFragment(innerRaw)
  }
  return { cleanMessage, embeddedObject }
}

/**
 * 递归解包对象中的嵌套 JSON 字符串（如 last_upstream_error、error.message 内嵌 JSON）。
 */
function deepUnwrapJson(value, depth = 0) {
  if (depth > 5 || value == null) return value
  if (Array.isArray(value)) {
    return value.map(item => deepUnwrapJson(item, depth + 1))
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed)
        return deepUnwrapJson(parsed, depth + 1)
      } catch (_) {
        const partial = parseTruncatedJsonFragment(trimmed)
        if (partial) return deepUnwrapJson(partial, depth + 1)
      }
    }
    return value
  }
  if (typeof value === 'object') {
    const out = {}
    const hasExplicitUpstreamField = Boolean(
      value.last_upstream_error || value.upstream_error || value.lastUpstreamError,
    )
    for (const [k, v] of Object.entries(value)) {
      if (k === 'message' && typeof v === 'string') {
        const trimmed = v.trim()
        if (trimmed.startsWith('{')) {
          out[k] = deepUnwrapJson(trimmed, depth + 1)
          continue
        }
        const { cleanMessage, embeddedObject } = splitEmbeddedLastErrorFromMessage(v)
        if (embeddedObject || cleanMessage !== v.trim()) {
          out[k] = cleanMessage || v
          if (embeddedObject && !hasExplicitUpstreamField && !out.last_error) {
            out.last_error = deepUnwrapJson(embeddedObject, depth + 1)
          }
          continue
        }
      }
      out[k] = deepUnwrapJson(v, depth + 1)
    }
    return out
  }
  return value
}

/**
 * 解析 AGY CLI (google.golang.org/genai Go SDK) 已将 JSON 解包成纯文本信封的形态：
 * 例如 `Error 502, Message: MindCraft Antigravity relay proxy upstream unavailable (ECONNRESET, retried 2x), Status: UNAVAILABLE, Details: []`
 * 或历史回环桥未带 code/status 时的 `Error 0, Message: MindCraft Antigravity relay proxy request failed, Status: , Details: []`。
 */
function parseGoSdkErrorEnvelope(rawText) {
  const stripped = String(rawText || '')
    .trim()
    .replace(/^[⚠⚠️❌\s]+/, '')
    .replace(/^(?:agent executor error:\s*(?:generating and executing:\s*)?|API error\s*\(attempt\s*\d+\):\s*)/i, '')
    .trim()
  const match = /^Error\s+(\d+)\s*,\s*Message:\s*([\s\S]+?)\s*,\s*Status:\s*([^,\r\n]*?)(?:\s*,\s*Details:\s*(\[[\s\S]*\]))?\s*$/i.exec(stripped)
  if (!match) return null

  const rawCode = Number(match[1])
  const message = match[2].trim()
  const rpcStatus = match[3].trim()
  if (!message) return null

  let statusCode = rawCode >= 400 && rawCode <= 599 ? rawCode : null
  if (!statusCode) {
    if (rpcStatus === 'DEADLINE_EXCEEDED' || /\bidle timeout\b/i.test(message)) {
      statusCode = 504
    } else if (rpcStatus === 'UNAVAILABLE' || /mindcraft antigravity relay proxy/i.test(message)) {
      statusCode = 502
    }
  }

  const reasonMatch = /\(([A-Z][A-Z0-9_]{2,39})\s*,\s*retried\s+\d+x\)/.exec(message)
  const transportCode = reasonMatch ? reasonMatch[1] : ''

  return {
    rawCode,
    statusCode,
    rpcStatus,
    transportCode,
    message,
  }
}

/**
 * 解析 HTML 网关错误页（如 Nginx / OpenResty / Cloudflare 502 / 503 / 504）。
 */
function parseHtmlGatewayError(rawText) {
  const text = String(rawText || '')
  if (!/<(?:!DOCTYPE\s+html|html|head|title|body|h1)\b/i.test(text)) return null

  const decodeEntities = s => String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()

  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text)
  const h1Match = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(text)
  const centerMatches = [...text.matchAll(/<center[^>]*>([\s\S]*?)<\/center>/gi)]
    .map(m => decodeEntities(m[1].replace(/<[^>]+>/g, ' ')))
    .filter(Boolean)

  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/<[^>]+>/g, ' ')) : ''
  const h1 = h1Match ? decodeEntities(h1Match[1].replace(/<[^>]+>/g, ' ')) : ''
  const headline = title || h1
  if (!headline) return null

  // 提取状态码（如 "502 Bad Gateway" 或 "example.com | 524: A timeout occurred"）
  let statusCode = null
  let statusText = ''
  const codeMatch = /\b(40[01348]|429|50[0234]|52[0-6]|529)\b(?:\s*[:|-]?\s*([A-Za-z][A-Za-z -]{2,48}))?/.exec(headline)
    || /\b(40[01348]|429|50[0234]|52[0-6]|529)\b/.exec(h1)
  if (codeMatch) {
    statusCode = Number(codeMatch[1])
    statusText = (codeMatch[2] || HTTP_STATUS_TEXT_MAP[statusCode] || '').trim()
  }

  // 识别网关软件标识（nginx/1.24.0, openresty, cloudflare 等）
  let gatewayServer = ''
  const serverCandidate = centerMatches.find(
    item => item !== title && item !== h1 && /\b(?:nginx|openresty|cloudflare|envoy|caddy|apache|kong|apisix)\b/i.test(item),
  )
  if (serverCandidate) {
    gatewayServer = serverCandidate
  } else if (/cloudflare/i.test(text)) {
    gatewayServer = 'cloudflare'
  } else {
    const srvMatch = /\b((?:nginx|openresty|envoy)(?:\/[\d.]+)?)\b/i.exec(text)
    if (srvMatch) gatewayServer = srvMatch[1]
  }

  const cleanHeadline = statusCode && statusText
    ? `${statusCode} ${statusText}`
    : headline

  const summary = gatewayServer
    ? `Upstream gateway returned ${cleanHeadline} (${gatewayServer}).`
    : `Upstream gateway returned ${cleanHeadline}.`

  return {
    statusCode,
    statusText,
    gatewayServer,
    headline: cleanHeadline,
    summary,
  }
}

/**
 * 递归收集解包后 JSON 树中的关键元数据与消息链（按外层 -> 内层顺序）。
 */
function collectErrorFactsFromObject(node, facts, visited = new Set()) {
  if (!node || typeof node !== 'object' || visited.has(node)) return
  visited.add(node)

  if (Array.isArray(node)) {
    for (const item of node) collectErrorFactsFromObject(item, facts, visited)
    return
  }

  // 状态码 / 错误码
  for (const key of ['status', 'statusCode', 'http_status', 'code']) {
    const val = node[key]
    if (typeof val === 'number' && val >= 400 && val <= 599) {
      if (!facts.statusCode) facts.statusCode = val
    } else if (typeof val === 'string' && val.trim()) {
      const trimmed = val.trim()
      if (/^[45]\d{2}$/.test(trimmed)) {
        if (!facts.statusCode) facts.statusCode = Number(trimmed)
      } else if (!['error', 'fail', 'failed'].includes(trimmed.toLowerCase())) {
        if (!facts.codes.includes(trimmed)) facts.codes.push(trimmed)
      }
    }
  }

  // 模型 / Provider / 重置时间
  if (typeof node.model === 'string' && node.model.trim() && !facts.model) {
    facts.model = node.model.trim()
  }
  if (typeof node.provider === 'string' && node.provider.trim() && !facts.provider) {
    facts.provider = node.provider.trim()
  }
  const rawResetTime = node.reset_time ?? node.resetTime
  if (typeof rawResetTime === 'string' && rawResetTime.trim() && !facts.resetTime) {
    facts.resetTime = rawResetTime.trim()
  }
  const rawResetSec = node.reset_seconds ?? node.resetSeconds ?? node.retry_after ?? node.retryAfter
  if ((typeof rawResetSec === 'number' || (typeof rawResetSec === 'string' && /^\d+$/.test(rawResetSec))) && facts.resetSeconds == null) {
    const sec = Number(rawResetSec)
    if (Number.isFinite(sec) && sec > 0) facts.resetSeconds = sec
  }

  // 消息内容
  for (const msgKey of ['message', 'detail', 'error_description']) {
    const val = node[msgKey]
    if (typeof val === 'string' && val.trim()) {
      const cleaned = val.trim()
      if (!facts.messages.includes(cleaned)) facts.messages.push(cleaned)
      const relayReasonMatch = /\(([A-Z][A-Z0-9_]{2,39})\s*,\s*retried\s+\d+x\)/.exec(cleaned)
      if (relayReasonMatch && !facts.codes.includes(relayReasonMatch[1])) {
        facts.codes.push(relayReasonMatch[1])
      }
    } else if (val && typeof val === 'object') {
      collectErrorFactsFromObject(val, facts, visited)
    }
  }

  if (typeof node.type === 'string' && node.type.trim()) {
    const t = node.type.trim()
    if (t.toLowerCase() !== 'error' && !t.startsWith('type.googl') && !facts.codes.includes(t)) {
      facts.codes.push(t)
    }
  }
  if (typeof node.error === 'string' && node.error.trim()) {
    const cleaned = node.error.trim()
    if (!facts.messages.includes(cleaned)) facts.messages.push(cleaned)
  }

  // 递归已知嵌套容器（先 error，再 upstream，保证主次顺序稳定）
  for (const childKey of ['error', 'last_upstream_error', 'upstream_error', 'lastUpstreamError', 'last_error', 'cause', 'response', 'body', 'data', 'details']) {
    if (node[childKey] && typeof node[childKey] === 'object') {
      collectErrorFactsFromObject(node[childKey], facts, visited)
    }
  }
}

/**
 * 将多条外层/内层错误消息去重，并分离出「核心原因 summary」与「可操作建议 hint」。
 */
function synthesizeSummaryAndHint(messages, { category, resetTime, model } = {}) {
  const hintParts = []
  const reasonParts = []

  const ACTION_SENTENCE_RE = /^(?:Switch to\b|Please switch\b|Please check\b|Please try again\b|Try again\b|Wait for\b|Check your\b|Verify your\b|Upgrade your\b|Contact support\b)/i
  const RESETS_SENTENCE_RE = /^Resets?\s+in\s+([0-9a-zA-Z.]+)\.?$/i

  for (const rawMsg of messages) {
    const normalized = String(rawMsg || '').replace(/\s+/g, ' ').trim()
    if (!normalized) continue

    // 按句切分，将明确的操作引导与倒计时提示归入 hint
    const sentences = normalized.match(/[^.!?。！？]+[.!?。！？]?/g) || [normalized]
    const keptSentences = []
    for (const rawSentence of sentences) {
      const s = rawSentence.trim()
      if (!s) continue
      const resetMatch = RESETS_SENTENCE_RE.exec(s)
      if (resetMatch) {
        const upstreamReset = resetMatch[1].replace(/\.$/, '')
        if (upstreamReset && upstreamReset !== resetTime) {
          const note = `Resets in ${upstreamReset}.`
          if (!hintParts.some(h => h.toLowerCase().includes(upstreamReset.toLowerCase()))) {
            hintParts.push(note)
          }
        }
        continue
      }
      if (ACTION_SENTENCE_RE.test(s)) {
        if (!hintParts.some(h => h.toLowerCase() === s.toLowerCase())) {
          hintParts.push(s)
        }
        continue
      }
      keptSentences.push(s)
    }

    const reason = keptSentences.join(' ').trim()
    if (!reason) continue
    const lowerReason = reason.toLowerCase().replace(/[.。]+$/, '')
    const isDuplicate = reasonParts.some((existing) => {
      const lowerExisting = existing.toLowerCase().replace(/[.。]+$/, '')
      return lowerExisting === lowerReason
        || lowerExisting.includes(lowerReason)
        || lowerReason.includes(lowerExisting)
    })
    if (!isDuplicate) reasonParts.push(reason)
  }

  let summary = ''
  if (reasonParts.length >= 2) {
    // 典型场景：外层为凭证池冷却说明，内层为上游具体配额限制原因 → 合并为干净的一句话
    const first = reasonParts[0].replace(/[.。]+$/, '')
    const second = reasonParts[1]
    summary = `${first} — ${second}`
  } else if (reasonParts.length === 1) {
    summary = reasonParts[0]
  }

  let hint = hintParts.join(' ').trim()
  if (!hint) {
    if (category === 'rate_limit' && (resetTime || model)) {
      hint = model
        ? `当前模型 ${model} 处于限流或冷却中，可切换其他模型或等待重置后重试。`
        : '当前请求触发频率或额度限制，请稍候重试或切换其他可用模型。'
    } else if (category === 'auth') {
      hint = '请检查当前渠道的 API Key、登录状态或令牌权限是否有效。'
    } else if (category === 'gateway') {
      const joinedReasons = reasonParts.join(' ')
      if (/mindcraft antigravity relay proxy[\s\S]*idle timeout/i.test(joinedReasons)) {
        hint = '上游反代网关长时间无流式响应触发空闲超时，请稍后重试以继续当前会话，或检查反代服务状态。'
      } else if (/mindcraft antigravity relay proxy/i.test(joinedReasons)) {
        hint = '本地回环桥连接上游反代网关瞬时中断（自动重试未恢复），请稍后重试以继续当前会话，或检查网络与反代服务状态。'
      } else {
        hint = '上游网关或模型服务暂时不可用，请稍后重试或检查反代服务状态。'
      }
    } else if (category === 'model_not_found') {
      hint = '当前渠道不支持所选模型，请在模型选择器或渠道设置中切换可用型号。'
    } else if (category === 'network') {
      hint = '请检查本机网络连接、代理设置或上游端点地址是否可达。'
    }
  }

  return { summary, hint }
}

/**
 * 根据 HTTP 状态码、错误码与文本特征归类为 6 类标准错误之一。
 */
function resolveErrorCategory({ statusCode, codes = [], text = '', isHtmlGateway = false } = {}) {
  const joinedCodes = codes.join(' ').toLowerCase()
  const lowerText = String(text || '').toLowerCase()
  const combined = `${joinedCodes} ${lowerText}`

  if (
    statusCode === 429
    || /\b(?:model_cooldown|resource_exhausted|rate_limit|rate_limit_error|rate_limit_exceeded|too_many_requests|insufficient_quota|quota_exceeded|usage limit|cooling down)\b/.test(combined)
  ) {
    return 'rate_limit'
  }

  if (
    statusCode === 401
    || statusCode === 403
    || /\b(?:invalid_api_key|authentication_error|permission_error|unauthenticated|permission_denied|unauthorized|forbidden|invalid_token|oauth_required)\b/.test(combined)
    || /api[ _-]?key[^.\n]{0,30}(?:invalid|not valid|expired|incorrect)|鉴权失败|身份验证失败|令牌状态不可用|未授权/.test(combined)
  ) {
    return 'auth'
  }

  if (
    (statusCode === 404 && /\bmodel\b|模型/.test(combined))
    || /\b(?:model_not_found|model_not_supported|unknown_model)\b/.test(combined)
    || /model\s+['"`]?[a-z0-9._-]+['"`]?\s+(?:does not exist|not found|is not supported)|no available channel for model/i.test(text)
  ) {
    return 'model_not_found'
  }

  if (
    isHtmlGateway
    || [500, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 529].includes(statusCode)
    || /\b(?:unavailable|deadline_exceeded)\b/.test(joinedCodes)
    || /\b(?:bad_gateway|service_unavailable|gateway_timeout|overloaded_error|upstream_error|internal_server_error)\b/.test(combined)
    || /\b(?:502 bad gateway|503 service|504 gateway)\b/.test(combined)
    || /mindcraft antigravity relay proxy/.test(combined)
  ) {
    return 'gateway'
  }

  if (
    /\b(?:econnrefused|econnreset|etimedout|enotfound|eai_again|und_err_connect_timeout|wsarecv|socket hang up|fetch failed|connection refused|connection reset|forcibly closed by the remote host|network error|turn_idle_timeout|idle timeout)\b/.test(combined)
  ) {
    return 'network'
  }

  return 'general'
}

/**
 * 解析一条消息对象或错误文本。若不属于 API/执行器/网关报错则返回 null。
 *
 * @param {object|string} input - 消息对象（含 role/type/isError/text 等）或原始字符串
 * @param {object} [options]
 * @param {boolean} [options.explicitError=false] - 调用方已确认该输入为错误载荷
 * @returns {object|null}
 */
export function parseApiError(input, options = {}) {
  if (input == null) return null

  if (typeof input === 'object') {
    if (input.role === 'user') return null
    if (input._isCompact || input.systemListBlock || input._isDiffBlock || input._interruptedNotice) {
      return null
    }
    if (input.role === 'tool') {
      const toolType = String(input.toolName || input.rawType || '').trim().toLowerCase()
      if (toolType !== 'error') return null
    }
  }

  const rawText = extractMessageText(input)
  const trimmed = String(rawText || '').trim()
  if (!trimmed) return null
  // Codex 0.162+ 会把多次压缩后的官方建议错误标成 item.type=error；
  // 它是非阻断提示，不是 API 异常。其它 Heads up 文本不在此宽泛豁免。
  if (/^Heads up:\s*Long threads and multiple compactions/i.test(trimmed)) return null

  const explicit = isExplicitErrorObject(input, options)
  const role = typeof input === 'object' && input ? String(input.role || '') : ''
  if (!explicit && !matchesStrictErrorEnvelope(trimmed, role)) {
    return null
  }

  const facts = {
    statusCode: null,
    statusText: '',
    codes: [],
    messages: [],
    model: '',
    provider: '',
    resetTime: '',
    resetSeconds: null,
  }

  if (typeof input === 'object' && input && typeof input.code === 'string' && input.code.trim()) {
    facts.codes.push(input.code.trim())
  }

  // 1. 提取信封上的 HTTP 状态码与状态描述（如 `Error 429`、`Status: 429 Too Many Requests`、`API Error: 502`）
  const statusWithTextMatch = /\bStatus:\s*([45]\d{2})\s+([A-Za-z][A-Za-z -]{1,40}?)(?=,|\n|$)/.exec(trimmed)
  if (statusWithTextMatch) {
    facts.statusCode = Number(statusWithTextMatch[1])
    facts.statusText = statusWithTextMatch[2].trim()
  }
  if (!facts.statusCode) {
    const prefixCodeMatch = /\b(?:API Error|Error|HTTP|status)[:\s]+([45]\d{2})\b/i.exec(trimmed)
    if (prefixCodeMatch) {
      facts.statusCode = Number(prefixCodeMatch[1])
    }
  }

  // 2. 检测 HTML 网关错误页
  const htmlInfo = parseHtmlGatewayError(trimmed)
  if (htmlInfo) {
    if (!facts.statusCode && htmlInfo.statusCode) facts.statusCode = htmlInfo.statusCode
    if (!facts.statusText && htmlInfo.statusText) facts.statusText = htmlInfo.statusText
    if (!facts.provider && htmlInfo.gatewayServer) facts.provider = htmlInfo.gatewayServer
  }

  // 3. 提取并递归解包 JSON 段（含完整平衡 JSON 与被截断的顶层 JSON 兜底）
  const jsonSegments = extractBalancedJsonObjects(trimmed)
  const unwrappedSegments = jsonSegments.map(seg => deepUnwrapJson(seg.parsed))
  if (!unwrappedSegments.length) {
    const braceIdx = trimmed.indexOf('{')
    if (braceIdx >= 0) {
      const partial = parseTruncatedJsonFragment(trimmed.slice(braceIdx))
      if (partial) unwrappedSegments.push(deepUnwrapJson(partial))
    }
  }

  for (const seg of unwrappedSegments) {
    collectErrorFactsFromObject(seg, facts)
  }

  // 3b. 当无顶层 JSON 段时，识别 AGY CLI Go SDK 解包后的 `Error <N>, Message: ..., Status: <RPC_STATUS>, Details: []` 信封，剥离 Error 0 / Status: / Details: [] 噪音
  const goEnvelope = unwrappedSegments.length === 0 ? parseGoSdkErrorEnvelope(trimmed) : null
  if (goEnvelope) {
    if (!facts.statusCode && goEnvelope.statusCode) {
      facts.statusCode = goEnvelope.statusCode
    }
    if (goEnvelope.rpcStatus && !facts.codes.includes(goEnvelope.rpcStatus)) {
      facts.codes.push(goEnvelope.rpcStatus)
    }
    if (goEnvelope.transportCode && !facts.codes.includes(goEnvelope.transportCode)) {
      facts.codes.push(goEnvelope.transportCode)
    }
    if (goEnvelope.message && !facts.messages.includes(goEnvelope.message)) {
      facts.messages.push(goEnvelope.message)
    }
  }

  if (facts.statusCode && !facts.statusText) {
    facts.statusText = HTTP_STATUS_TEXT_MAP[facts.statusCode] || ''
  }

  // 4. 补齐 resetTime（优先显式 reset_time，其次 reset_seconds 换算，最后从消息文本提取 `Resets in 8m17s`）
  if (!facts.resetTime && facts.resetSeconds) {
    facts.resetTime = formatSecondsToDuration(facts.resetSeconds)
  }
  if (!facts.resetTime) {
    const resetInText = /\b(?:resets?\s+in|retry\s+(?:in|after))\s+(\d+h(?:\d+m)?(?:\d+s)?|\d+m(?:\d+s)?|\d+(?:\.\d+)?s)\b/i.exec(trimmed)
    if (resetInText) facts.resetTime = resetInText[1]
  }

  // 5. 补齐文本中的模型名（当 JSON 未携带 model 字段时，如 `model 'claude-xxx' does not exist` 或 URL `models/gemini-4-carbon:`）
  if (!facts.model) {
    const urlModelMatch = /\/models\/([A-Za-z0-9._-]+)(?=:|\?|\/|"|$)/.exec(trimmed)
    const proseModelMatch = /\bmodel\s+['"`]([A-Za-z0-9._-]{3,64})['"`]/i.exec(trimmed)
    if (urlModelMatch) facts.model = urlModelMatch[1]
    else if (proseModelMatch) facts.model = proseModelMatch[1]
  }

  // 6. 归类错误类别
  const category = resolveErrorCategory({
    statusCode: facts.statusCode,
    codes: facts.codes,
    text: `${facts.messages.join(' ')} ${trimmed}`,
    isHtmlGateway: Boolean(htmlInfo),
  })

  // 7. 生成干净易读的 summary 与 hint
  let summary = ''
  let hint = ''
  if (facts.messages.length > 0) {
    const built = synthesizeSummaryAndHint(facts.messages, {
      category,
      resetTime: facts.resetTime,
      model: facts.model,
    })
    summary = built.summary
    hint = built.hint
  } else if (htmlInfo) {
    summary = htmlInfo.summary
    const built = synthesizeSummaryAndHint([], { category, resetTime: facts.resetTime, model: facts.model })
    hint = built.hint
  } else {
    // 纯文本错误（如网络断连、CLI 执行器文本报错）：剥除前导 ⚠ / agent executor error: 等冗余外壳
    const cleanedPlain = trimmed
      .replace(/^[⚠⚠️❌\s]+/, '')
      .replace(/^(?:agent executor error:\s*(?:generating and executing:\s*)?|API error\s*\(attempt\s*\d+\):\s*|API Error:\s*)/i, '')
      .trim()
    summary = cleanedPlain || trimmed
    const built = synthesizeSummaryAndHint([], { category, resetTime: facts.resetTime, model: facts.model })
    hint = built.hint
  }

  // 8. 构造美化且完整脱敏的 formattedRaw
  let formattedRaw = ''
  if (unwrappedSegments.length > 0) {
    const envelopePrefix = jsonSegments.length > 0
      ? trimmed.slice(0, jsonSegments[0].start).replace(/^[⚠⚠️❌\s]+/, '').replace(/[,\s]*Message:\s*$/i, '').replace(/\bError\s+0\b\s*$/i, '').replace(/:\s*$/, '').trim()
      : ''
    const payloadToFormat = unwrappedSegments.length === 1 ? unwrappedSegments[0] : unwrappedSegments
    if (envelopePrefix || facts.statusCode) {
      const envelopeObj = {
        ...(envelopePrefix ? { envelope: envelopePrefix } : {}),
        ...(facts.statusCode ? { status: facts.statusText ? `${facts.statusCode} ${facts.statusText}` : facts.statusCode } : {}),
        ...(typeof payloadToFormat === 'object' && !Array.isArray(payloadToFormat) ? payloadToFormat : { details: payloadToFormat }),
      }
      formattedRaw = JSON.stringify(envelopeObj, null, 2)
    } else {
      formattedRaw = JSON.stringify(payloadToFormat, null, 2)
    }
  } else if (goEnvelope) {
    const structuredGoRaw = {
      ...(facts.statusCode ? { status: facts.statusText ? `${facts.statusCode} ${facts.statusText}` : facts.statusCode } : {}),
      error: {
        ...(facts.statusCode ? { code: facts.statusCode } : {}),
        ...(goEnvelope.rpcStatus ? { status: goEnvelope.rpcStatus } : {}),
        ...(goEnvelope.transportCode ? { reason: goEnvelope.transportCode } : {}),
        message: goEnvelope.message,
      },
    }
    formattedRaw = JSON.stringify(structuredGoRaw, null, 2)
  } else {
    formattedRaw = trimmed.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n')
  }

  const errorCode = facts.codes[0] || ''
  const upstreamCode = facts.codes.find(c => c && c !== errorCode) || ''

  return {
    isApiError: true,
    category,
    statusCode: facts.statusCode,
    statusText: redactErrorSecrets(facts.statusText),
    errorCode: redactErrorSecrets(errorCode),
    upstreamCode: redactErrorSecrets(upstreamCode),
    summary: redactErrorSecrets(summary),
    hint: redactErrorSecrets(hint),
    model: redactErrorSecrets(facts.model),
    provider: redactErrorSecrets(facts.provider),
    resetTime: redactErrorSecrets(facts.resetTime),
    resetSeconds: facts.resetSeconds,
    formattedRaw: redactErrorSecrets(formattedRaw),
  }
}

export function isApiErrorMessage(input, options = {}) {
  return Boolean(parseApiError(input, options))
}
