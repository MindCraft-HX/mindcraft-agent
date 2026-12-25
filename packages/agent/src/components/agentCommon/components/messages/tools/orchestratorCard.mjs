/**
 * Pure parser, normalizer, and session-jump helper for MindCraft multi-session
 * orchestration tool cards (`mindcraft-orchestrator` / `mindcraft-orchestrator-readonly`).
 *
 * Architectural boundaries:
 * - Provider metadata (display label, iconClass, iconStyle, agentKey) is derived
 *   exclusively from `AGENT_DEFINITIONS` in `agentRegistry.js` — zero hardcoded
 *   built-in provider names or `if (provider === ...)` branches.
 * - Pure ES module with no Vue or Electron runtime dependency so Node tests and
 *   SSR checks can import it directly.
 */

import { AGENT_DEFINITIONS } from '../../../../../registry/agentRegistry.js'
import { JUMP_TO_SESSION_EVENT } from '../../../utils/desktopNotification.mjs'
import { effortLabelKey, shortModelName } from '../../../utils/modelDisplay.mjs'

export const ORCHESTRATOR_SERVER_NAMES = Object.freeze([
  'mindcraft-orchestrator',
  'mindcraft-orchestrator-readonly',
  'mindcraft_orchestrator',
  'mindcraft_orchestrator_readonly',
])

const ORCHESTRATOR_SERVER_SET = new Set(ORCHESTRATOR_SERVER_NAMES)

export const ORCHESTRATOR_ACTIONS = Object.freeze({
  SEND: 'orchestrate_send',
  STATUS: 'orchestrate_status',
  LIST: 'orchestrate_list_sessions',
  RENAME: 'orchestrate_rename_session',
  DELETE: 'orchestrate_delete_session',
  STOP: 'orchestrate_stop',
})

const ACTION_KIND_MAP = Object.freeze({
  [ORCHESTRATOR_ACTIONS.SEND]: 'send',
  [ORCHESTRATOR_ACTIONS.STATUS]: 'status',
  [ORCHESTRATOR_ACTIONS.LIST]: 'list',
  [ORCHESTRATOR_ACTIONS.RENAME]: 'rename',
  [ORCHESTRATOR_ACTIONS.DELETE]: 'delete',
  [ORCHESTRATOR_ACTIONS.STOP]: 'stop',
})

const KNOWN_ACTION_SET = new Set(Object.values(ORCHESTRATOR_ACTIONS))

function tryParseObject(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) return null
  try {
    const parsed = JSON.parse(trimmed)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch (_) {
    return null
  }
}

function normalizeServerToken(server) {
  return String(server || '').trim().toLowerCase()
}

function normalizeToolToken(tool) {
  return String(tool || '').trim().toLowerCase()
}

function extractMcpWrapperFields(obj) {
  if (!obj || typeof obj !== 'object') return null
  const inner = (obj.input && typeof obj.input === 'object' && !Array.isArray(obj.input))
    ? obj.input
    : obj
  const server = String(
    inner.ServerName ?? inner.serverName ?? inner.server_name ?? inner.server ?? '',
  ).trim()
  const tool = String(
    inner.ToolName ?? inner.toolName ?? inner.tool_name ?? inner.tool ?? '',
  ).trim()
  if (!server && !tool) return null
  const rawArgs = inner.Arguments ?? inner.arguments ?? inner.args
  const parsedArgs = tryParseObject(rawArgs) ?? (rawArgs && typeof rawArgs === 'object' ? rawArgs : {})
  return { server, tool, args: parsedArgs }
}

function splitQualifiedToolName(rawName) {
  const trimmed = String(rawName || '').trim()
  if (!trimmed) return { server: '', tool: '' }
  const lower = trimmed.toLowerCase()

  if (lower.startsWith('mcp__')) {
    const parts = trimmed.split('__')
    const server = parts[1] || ''
    const tool = parts.slice(2).join('__')
    if (server && tool) return { server, tool }
  }

  const slashIdx = trimmed.indexOf('/')
  if (slashIdx > 0 && slashIdx < trimmed.length - 1) {
    const left = trimmed.slice(0, slashIdx).trim()
    const right = trimmed.slice(slashIdx + 1).trim()
    if (/^[A-Za-z0-9._-]+$/.test(left) && /^[A-Za-z0-9._:-]+$/.test(right)) {
      return { server: left, tool: right }
    }
  }

  const colonIdx = trimmed.indexOf(':')
  if (colonIdx > 0 && colonIdx < trimmed.length - 1) {
    const left = trimmed.slice(0, colonIdx).trim()
    const right = trimmed.slice(colonIdx + 1).trim()
    if (ORCHESTRATOR_SERVER_SET.has(left.toLowerCase()) && right) {
      return { server: left, tool: right }
    }
  }

  return { server: '', tool: trimmed }
}

/**
 * Identify whether a tool name or message represents a MindCraft Orchestrator MCP call.
 *
 * Supports:
 * - `mcp__mindcraft-orchestrator__orchestrate_send` (SDK / stream-json function_call)
 * - `{ serverName: 'mindcraft-orchestrator', mcpToolName: 'orchestrate_status' }` (mcp_tool_call)
 * - `{ toolName: 'call_mcp_tool', text: '{"ServerName":"mindcraft-orchestrator","ToolName":"..."}' }`
 * - `'mindcraft-orchestrator/orchestrate_delete_session'`
 * - Bare `'orchestrate_send'` when serverName is absent or matches orchestrator
 */
export function parseOrchestratorToolIdentity(input) {
  if (!input) {
    return { isOrchestrator: false, serverName: '', toolName: '', kind: '', readonlyServer: false }
  }

  if (typeof input === 'string') {
    const { server, tool } = splitQualifiedToolName(input)
    const serverNorm = normalizeServerToken(server)
    const toolNorm = normalizeToolToken(tool)
    const serverMatches = ORCHESTRATOR_SERVER_SET.has(serverNorm)
    const toolMatches = KNOWN_ACTION_SET.has(toolNorm)
    if (serverMatches || (!serverNorm && toolMatches)) {
      return {
        isOrchestrator: true,
        serverName: serverNorm || 'mindcraft-orchestrator',
        toolName: toolNorm,
        kind: ACTION_KIND_MAP[toolNorm] || 'unknown',
        readonlyServer: serverNorm.endsWith('readonly'),
      }
    }
    return { isOrchestrator: false, serverName: '', toolName: '', kind: '', readonlyServer: false }
  }

  if (typeof input !== 'object') {
    return { isOrchestrator: false, serverName: '', toolName: '', kind: '', readonlyServer: false }
  }

  let server = String(input.serverName || input.server || '').trim()
  let tool = String(input.mcpToolName || '').trim()

  if (!server || !tool) {
    const fromName = splitQualifiedToolName(input.toolName || input.name || '')
    if (!server && fromName.server) server = fromName.server
    if (!tool && fromName.tool) {
      const lowerCandidate = normalizeToolToken(fromName.tool)
      if (!['mcp_tool', 'mcp_tool_call', 'call_mcp_tool', 'tool'].includes(lowerCandidate)) {
        tool = fromName.tool
      }
    }
  }

  if (!server && !tool && input.rawType) {
    const fromType = splitQualifiedToolName(input.rawType)
    if (fromType.server) server = fromType.server
    if (KNOWN_ACTION_SET.has(normalizeToolToken(fromType.tool))) tool = fromType.tool
  }

  if (!server || !tool) {
    const parsedText = tryParseObject(input.text ?? input.input ?? input.arguments)
    const wrapped = extractMcpWrapperFields(parsedText)
    if (wrapped) {
      if (!server && wrapped.server) server = wrapped.server
      if (!tool && wrapped.tool) tool = wrapped.tool
    }
  }

  const serverNorm = normalizeServerToken(server)
  const toolNorm = normalizeToolToken(tool)
  const serverMatches = ORCHESTRATOR_SERVER_SET.has(serverNorm)
  const toolMatches = KNOWN_ACTION_SET.has(toolNorm)

  if (serverNorm && !serverMatches) {
    return { isOrchestrator: false, serverName: '', toolName: '', kind: '', readonlyServer: false }
  }

  if (serverMatches || (!serverNorm && toolMatches)) {
    return {
      isOrchestrator: true,
      serverName: serverNorm || 'mindcraft-orchestrator',
      toolName: toolNorm,
      kind: ACTION_KIND_MAP[toolNorm] || 'unknown',
      readonlyServer: serverNorm.endsWith('readonly'),
    }
  }

  return { isOrchestrator: false, serverName: '', toolName: '', kind: '', readonlyServer: false }
}

export function isOrchestratorToolMessage(msg) {
  return parseOrchestratorToolIdentity(msg).isOrchestrator
}

/**
 * Unwrap tool input arguments across all provider envelopes.
 */
export function unwrapOrchestratorArgs(msg = {}) {
  const rawObj = tryParseObject(msg?.text)
    || tryParseObject(msg?.input)
    || tryParseObject(msg?.arguments)
  if (!rawObj) return {}

  // Unwrap `{ ServerName, ToolName, Arguments }` or `{ input: { ServerName, ToolName, Arguments } }`
  const wrapped = extractMcpWrapperFields(rawObj)
  if (wrapped && (wrapped.server || wrapped.tool) && (
    'Arguments' in rawObj || 'arguments' in rawObj || 'args' in rawObj
    || (rawObj.input && typeof rawObj.input === 'object' && (
      'Arguments' in rawObj.input || 'arguments' in rawObj.input || 'args' in rawObj.input
      || 'ServerName' in rawObj.input || 'serverName' in rawObj.input
    ))
    || 'ServerName' in rawObj || 'serverName' in rawObj
  )) {
    return wrapped.args && typeof wrapped.args === 'object' ? wrapped.args : {}
  }

  // Unwrap `{ input: { session, prompt, ... } }`
  if (
    rawObj.input
    && typeof rawObj.input === 'object'
    && !Array.isArray(rawObj.input)
    && Object.keys(rawObj).every(k => ['input', 'status', 'summary'].includes(k))
  ) {
    return rawObj.input
  }

  return rawObj
}

function extractTextFromMcpContentBlocks(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .map(b => {
      if (typeof b === 'string') return b
      if (b && typeof b === 'object' && typeof b.text === 'string') return b.text
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

/**
 * Unwrap tool result across all provider envelopes:
 * - Direct JSON string: `'{"sent":true,...}'`
 * - MCP CallToolResult JSON: `'{"content":[{"type":"text","text":"{\\"sent\\":true}"}],"isError":false}'`
 * - Nested `{ Ok: { content: [...] } }` / `{ result: { content: [...] } }`
 * - Plain error text: `'未找到会话 "foo"'`
 */
export function unwrapOrchestratorResult(msg = {}) {
  const rawResult = typeof msg?.toolResultContent === 'string' && msg.toolResultContent.trim()
    ? msg.toolResultContent.trim()
    : ''
  const rawToolError = typeof msg?.toolError === 'string' && msg.toolError.trim()
    ? msg.toolError.trim()
    : ''

  const sourceText = rawResult || rawToolError
  if (!sourceText) {
    return { hasResult: false, data: null, rawText: '', mcpIsError: false }
  }

  let candidateText = sourceText
  let mcpIsError = false
  const outer = tryParseObject(sourceText)

  if (outer) {
    const envelope = (Array.isArray(outer.content) && outer)
      || (outer.Ok && typeof outer.Ok === 'object' && Array.isArray(outer.Ok.content) && outer.Ok)
      || (outer.result && typeof outer.result === 'object' && Array.isArray(outer.result.content) && outer.result)
      || null

    if (envelope) {
      if (envelope.isError === true || envelope.is_error === true || outer.isError === true || outer.is_error === true) {
        mcpIsError = true
      }
      if (envelope.structuredContent && typeof envelope.structuredContent === 'object' && !Array.isArray(envelope.structuredContent)) {
        return {
          hasResult: true,
          data: envelope.structuredContent,
          rawText: extractTextFromMcpContentBlocks(envelope.content) || JSON.stringify(envelope.structuredContent, null, 2),
          mcpIsError,
        }
      }
      const extracted = extractTextFromMcpContentBlocks(envelope.content).trim()
      candidateText = extracted
      const inner = tryParseObject(extracted)
      return {
        hasResult: true,
        data: inner,
        rawText: candidateText,
        mcpIsError,
      }
    }

    return {
      hasResult: true,
      data: outer,
      rawText: sourceText,
      mcpIsError: outer.isError === true || outer.is_error === true,
    }
  }

  return {
    hasResult: true,
    data: null,
    rawText: candidateText,
    mcpIsError: false,
  }
}

/**
 * Clean noisy MCP / SDK / transport prefixes from error messages while preserving
 * the meaningful human-readable reason.
 */
export function cleanOrchestratorErrorText(rawText) {
  let s = String(rawText || '').trim()
  if (!s) return ''
  // Strip common multi-layer MCP / RPC / tool prefixes repeatedly
  const prefixPatterns = [
    /^Error:\s*/i,
    /^MCP\s+error\s*(?:-?\d+)?\s*:\s*/i,
    /^Tool\s+(?:execution|call)\s+(?:failed|error)\s*:\s*/i,
    /^CallToolResult\s+error\s*:\s*/i,
    /^RPC\s+error\s*(?:-?\d+)?\s*:\s*/i,
  ]
  let changed = true
  while (changed) {
    changed = false
    for (const pattern of prefixPatterns) {
      const next = s.replace(pattern, '').trim()
      if (next !== s) {
        s = next
        changed = true
      }
    }
  }
  return s
}

/**
 * Resolve provider brand badge metadata dynamically from `AGENT_DEFINITIONS`
 * without hardcoding any built-in provider names.
 */
export function resolveOrchestratorProviderMeta(providerId, definitions = AGENT_DEFINITIONS) {
  const raw = String(providerId || '').trim()
  if (!raw) return null
  const lower = raw.toLowerCase()
  const list = Array.isArray(definitions) ? definitions : []
  const matched = list.find(def =>
    String(def?.runtime?.provider || '').toLowerCase() === lower
    || String(def?.key || '').toLowerCase() === lower
    || String(def?.routeAlias || '').toLowerCase() === lower
    || String(def?.orchestration?.shortName || '').toLowerCase() === lower,
  )

  if (!matched) {
    return {
      provider: raw,
      agentKey: '',
      label: raw,
      fullName: raw,
      iconClass: '',
      iconStyle: {},
      accentColor: '',
      known: false,
    }
  }

  const rawStyle = matched.iconStyle && typeof matched.iconStyle === 'object' ? matched.iconStyle : {}
  const cleanIconStyle = {}
  for (const [key, val] of Object.entries(rawStyle)) {
    if (key === 'fontSize') continue
    cleanIconStyle[key] = val
  }

  return {
    provider: matched.runtime?.provider || matched.key,
    agentKey: matched.key,
    label: matched.orchestration?.shortName || matched.name || raw,
    fullName: matched.name || matched.orchestration?.shortName || raw,
    iconClass: matched.iconClass || '',
    iconStyle: cleanIconStyle,
    accentColor: typeof rawStyle.color === 'string' ? rawStyle.color : '',
    known: true,
  }
}

/**
 * Normalize run_mode string into a provider-neutral semantic key for i18n display.
 */
export function normalizeOrchestratorRunModeSemantic(runMode) {
  const raw = String(runMode || '').trim()
  if (!raw) return null
  const lower = raw.toLowerCase()
  if (lower === 'auto') return { raw, labelKey: 'orchestratorCard.modeAuto' }
  if (lower === 'edit_automatically' || lower === 'accept-edits' || lower === 'accept_edits') {
    return { raw, labelKey: 'orchestratorCard.modeAutoEdit' }
  }
  if (lower === 'ask_before_edits' || lower === 'default' || lower === 'ask') {
    return { raw, labelKey: 'orchestratorCard.modeAsk' }
  }
  if (lower === 'readonly' || lower === 'read_only' || lower === 'read-only') {
    return { raw, labelKey: 'orchestratorCard.modeReadOnly' }
  }
  if (lower === 'plan' || lower === 'plan_mode') {
    return { raw, labelKey: 'orchestratorCard.modePlan' }
  }
  return { raw, labelKey: '' }
}

export function formatOrchestratorFileSize(bytes) {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n <= 0) return ''
  if (n < 1024) return `${Math.round(n)} B`
  const kb = n / 1024
  if (kb < 1024) {
    return kb >= 100 ? `${Math.round(kb)} KB` : `${kb.toFixed(1)} KB`
  }
  const mb = kb / 1024
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`
}

export function formatOrchestratorRelativeTime(updatedAt, nowMs = Date.now()) {
  const ts = typeof updatedAt === 'number' ? updatedAt : Date.parse(String(updatedAt || ''))
  if (!Number.isFinite(ts) || ts <= 0) return null
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000))
  if (diffSec < 60) return { kind: 'justNow', count: 0 }
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return { kind: 'minutesAgo', count: diffMin }
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) return { kind: 'hoursAgo', count: diffHours }
  const diffDays = Math.floor(diffHours / 24)
  if (diffDays <= 30) return { kind: 'daysAgo', count: diffDays }
  const d = new Date(ts)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return { kind: 'date', text: `${mm}-${dd}` }
}

/**
 * 将 Markdown 指令轻量清洗为卡片 Header / 控制台使用的单行纯文本。
 * 只扫描前 240 字符，逐字符处理，不运行 Markdown 解析器，也不构造 HTML。
 */
export function stripMarkdownForSingleLine(text) {
  const source = String(text || '').replace(/\r\n?/g, '\n').slice(0, 240)
  let out = ''
  let i = 0
  let atLineStart = true

  const appendSpace = () => {
    if (out && !out.endsWith(' ')) out += ' '
  }

  while (i < source.length) {
    if (atLineStart) {
      while (source[i] === ' ' || source[i] === '\t') i += 1
      // 行首块级标记可连续出现，例如 "> - item"。
      let strippedBlockMarker = true
      while (strippedBlockMarker && i < source.length) {
        strippedBlockMarker = false
        if (source[i] === '#') {
          let end = i
          while (source[end] === '#') end += 1
          if (end > i && (source[end] === ' ' || source[end] === '\t')) {
            i = end + 1
            strippedBlockMarker = true
          }
        } else if (source[i] === '>') {
          i += 1
          if (source[i] === ' ' || source[i] === '\t') i += 1
          strippedBlockMarker = true
        } else if (
          (source[i] === '-' || source[i] === '+' || source[i] === '*')
          && (source[i + 1] === ' ' || source[i + 1] === '\t')
        ) {
          i += 2
          strippedBlockMarker = true
        } else if (/\d/.test(source[i] || '')) {
          let end = i
          while (/\d/.test(source[end] || '')) end += 1
          if ((source[end] === '.' || source[end] === ')') && (source[end + 1] === ' ' || source[end + 1] === '\t')) {
            i = end + 2
            strippedBlockMarker = true
          }
        }
        while (source[i] === ' ' || source[i] === '\t') i += 1
      }
      atLineStart = false
      if (i >= source.length) break
    }

    const ch = source[i]
    if (ch === '\n') {
      appendSpace()
      i += 1
      atLineStart = true
      continue
    }
    if (ch === ' ' || ch === '\t') {
      appendSpace()
      i += 1
      continue
    }
    if (ch === '\\' && i + 1 < source.length) {
      out += source[i + 1]
      i += 2
      continue
    }
    // 图片与链接都只保留可读标签；链接目的地直接跳过（含嵌套括号路径）。
    if (ch === '!' && source[i + 1] === '[') i += 1
    if (source[i] === '[' || source[i] === ']') {
      if (source[i] === ']' && source[i + 1] === '(') {
        i += 2
        let depth = 1
        while (i < source.length && depth > 0) {
          if (source[i] === '\\') i += 2
          else {
            if (source[i] === '(') depth += 1
            if (source[i] === ')') depth -= 1
            i += 1
          }
        }
      } else {
        i += 1
      }
      continue
    }
    if (ch === '`' || ch === '*') {
      while (source[i] === ch) i += 1
      continue
    }
    if ((ch === '_' || ch === '~') && source[i + 1] === ch) {
      i += 2
      continue
    }
    out += ch
    i += 1
  }
  return out.trim()
}

export function buildOrchestratorPromptPreview(prompt, { maxLines = 5, maxChars = 340 } = {}) {
  const fullText = String(prompt || '').replace(/\r\n/g, '\n')
  if (!fullText) {
    return { fullText: '', previewText: '', totalLines: 0, truncated: false }
  }
  const lines = fullText.split('\n')
  const totalLines = lines.length
  const overLines = totalLines > maxLines
  const overChars = fullText.length > maxChars

  if (!overLines && !overChars) {
    return { fullText, previewText: fullText, totalLines, truncated: false }
  }

  let preview = overLines ? lines.slice(0, maxLines).join('\n') : fullText
  if (preview.length > maxChars) {
    preview = preview.slice(0, maxChars).trimEnd()
  } else {
    preview = preview.trimEnd()
  }
  return {
    fullText,
    previewText: preview,
    totalLines,
    truncated: preview.length < fullText.trimEnd().length,
  }
}

function looksLikeChatKeyTail(hint) {
  const s = String(hint || '').trim()
  return /^[a-z0-9]{6,12}$/i.test(s)
}

function buildTargetSummary({ resultTarget, sessionHint, providerMeta, chatKey = '', cwd = '' }) {
  const rawTitle = String(resultTarget?.title || '').trim()
  const rawTail = String(resultTarget?.chatKeyTail || (chatKey ? String(chatKey).slice(-8) : '')).trim()
  const hint = String(sessionHint || '').trim()

  let title = rawTitle
  let chatKeyTail = rawTail

  if (!title && !chatKeyTail && hint) {
    if (looksLikeChatKeyTail(hint)) {
      chatKeyTail = hint
    } else {
      title = hint
    }
  } else if (title && chatKeyTail && title.toLowerCase() === chatKeyTail.toLowerCase()) {
    title = ''
  }

  const hasTarget = Boolean(title || chatKeyTail || chatKey)
  return hasTarget
    ? {
        title,
        chatKeyTail,
        chatKey: String(chatKey || ''),
        cwd: String(cwd || ''),
        provider: providerMeta?.provider || '',
        agentKey: providerMeta?.agentKey || '',
      }
    : null
}

function normalizeRadarSessionRow(row = {}, fallbackProviderMeta = null, fallbackCwd = '', nowMs = Date.now()) {
  const rowProviderMeta = row.provider
    ? resolveOrchestratorProviderMeta(row.provider)
    : fallbackProviderMeta
  const chatKey = String(row.chatKey || '')
  const chatKeyTail = String(row.chatKeyTail || (chatKey ? chatKey.slice(-8) : ''))
  const title = String(row.title || '').trim() || '(未命名)'
  const running = Boolean(row.running)
  const model = String(row.state?.model || row.model || '').trim()
  const effort = String(row.state?.effort || row.effort || '').trim().toLowerCase()
  const fileSizeBytes = Number(row.fileSizeBytes ?? row.fileSize ?? 0) || 0
  const queuedDispatches = Number(row.queuedDispatches || 0) || 0
  const project = String(row.project || row.projectName || '').trim()
  const cwd = String(row.cwd || fallbackCwd || '').trim()

  return {
    title,
    chatKey,
    chatKeyTail,
    running,
    resumeAllowed: row.resumeAllowed !== false,
    model,
    shortModel: shortModelName(model),
    effort,
    effortLabelKey: effortLabelKey(effort),
    queuedDispatches,
    project,
    cwd,
    fileSizeBytes,
    sizeText: formatOrchestratorFileSize(fileSizeBytes),
    updatedAt: Number(row.updatedAt || 0) || 0,
    relativeTime: formatOrchestratorRelativeTime(row.updatedAt, nowMs),
    providerMeta: rowProviderMeta,
    provider: rowProviderMeta?.provider || '',
    agentKey: rowProviderMeta?.agentKey || '',
  }
}

function resolveSendModelInfo(args, result, data) {
  const argModel = String(args?.model ?? '').trim()
  const argEffort = String(args?.effort ?? '').trim().toLowerCase()
  const applied = data?.applied && typeof data.applied === 'object' ? data.applied : null

  if (applied) {
    const appliedModel = String(applied.model ?? '').trim()
    const appliedEffort = applied.effort === null ? '' : String(applied.effort ?? '').trim().toLowerCase()
    const appliedNote = String(applied.note ?? '').trim()
    if (appliedModel || appliedEffort) {
      return {
        model: appliedModel,
        shortModel: shortModelName(appliedModel),
        effort: appliedEffort,
        effortLabelKey: effortLabelKey(appliedEffort),
        note: appliedNote,
        ignored: false,
        source: 'applied',
      }
    }
    if (applied.effort === null && argEffort) {
      return {
        model: '',
        shortModel: '',
        effort: argEffort,
        effortLabelKey: effortLabelKey(argEffort),
        note: appliedNote,
        ignored: true,
        source: 'applied',
      }
    }
    return null
  }

  if (!argModel && !argEffort) return null

  const resultNote = String(data?.modelControlNote || data?.note || '').trim()
  const isDisabledNote = Boolean(
    result?.hasResult
    && resultNote
    && /(已关闭|已忽略|model\/effort|disabled|ignored)/i.test(resultNote),
  )

  return {
    model: argModel,
    shortModel: shortModelName(argModel),
    effort: argEffort,
    effortLabelKey: effortLabelKey(argEffort),
    note: isDisabledNote ? resultNote : '',
    ignored: isDisabledNote,
    source: 'args',
  }
}

function positiveIntOrNull(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null
}

/**
 * orchestrate_send 预期时间胶囊（轻量投影，不含秒级与校准内部）。
 * - 结果已返回且带 `eta`（主进程按 AI 先验 + 同模型近期实测融合）→ `~3-5m`
 * - 结果未返回（或排队中尚无 eta）但入参有 `estimated_minutes: 5` → 先给单点 `~5m`
 * - 两者皆无 → null（不渲染胶囊，绝不凭空编造预期）
 */
function resolveSendEtaInfo(args, result, data) {
  const resultEta = !result.mcpIsError && data?.eta && typeof data.eta === 'object' ? data.eta : null
  const minMinutes = positiveIntOrNull(resultEta?.minMinutes)
  const maxMinutes = positiveIntOrNull(resultEta?.maxMinutes) || minMinutes
  if (minMinutes) {
    const hi = Math.max(minMinutes, maxMinutes)
    return {
      minMinutes,
      maxMinutes: hi,
      label: hi > minMinutes ? `~${minMinutes}-${hi}m` : `~${minMinutes}m`,
      calibrated: resultEta.calibrated === true,
      source: 'result',
    }
  }
  const estimated = Number(args?.estimated_minutes)
  if (!Number.isFinite(estimated) || estimated <= 0) return null
  const minutes = Math.max(1, Math.round(Math.min(60, estimated)))
  return { minMinutes: minutes, maxMinutes: minutes, label: `~${minutes}m`, calibrated: false, source: 'args' }
}

function normalizeModelControlForCard(data) {
  const raw = data?.modelControl && typeof data.modelControl === 'object' ? data.modelControl : null
  const rawModels = Array.isArray(raw?.models) ? raw.models : []
  if (!rawModels.length) return null

  const defaultModel = String(raw.defaultModel || '').trim()
  const defaultLower = defaultModel.toLowerCase()
  const models = rawModels
    .map((item) => {
      const isObj = item && typeof item === 'object'
      const id = String(isObj ? (item.id ?? item.model ?? item.value ?? '') : (item ?? '')).trim()
      if (!id) return null
      const efforts = Array.isArray(isObj ? item.efforts : null)
        ? item.efforts.map(e => String(e || '').trim().toLowerCase()).filter(Boolean)
        : []
      return {
        id,
        shortName: shortModelName(id),
        isDefault: Boolean(defaultLower && id.toLowerCase() === defaultLower),
        efforts,
        effortKeys: efforts.map(e => ({ id: e, labelKey: effortLabelKey(e) })),
      }
    })
    .filter(Boolean)

  if (!models.length) return null
  return {
    defaultModel,
    dynamic: raw.dynamic === true,
    models,
  }
}

/**
 * Determine whether an orchestrator card should be expanded by default
 * when the user has not manually toggled its header.
 *
 * - `send`: expanded by default so the 5-line Task Briefing Box + status strip is visible
 * - `status` / `list` / `rename` / `delete` / `stop`: compact single-line collapsed by default
 * - Any error or pending permission approval: always expanded by default
 */
export function shouldExpandOrchestratorCardByDefault(card, msg = {}) {
  if (!card) return Boolean(msg?.expanded)
  if (msg?.status === 'pending' || msg?.status === 'error' || card.isError) return true
  return card.kind === 'send'
}

/**
 * Dispatch a window CustomEvent to jump directly to a target orchestrated session.
 * Reuses `JUMP_TO_SESSION_EVENT` (`'mindcraft-jump-to-session'`) handled by CodeHub / PanelShell.
 */
export function dispatchOrchestratorSessionJump(target, eventTarget = typeof window !== 'undefined' ? window : null) {
  if (!target || !eventTarget || typeof eventTarget.dispatchEvent !== 'function') return false
  const chatKey = String(target.chatKey || '').trim()
  const chatKeyTail = String(target.chatKeyTail || '').trim()
  const title = String(target.title || '').trim()
  const agentKey = String(target.agentKey || '').trim()
  const provider = String(target.provider || '').trim()
  const cwd = String(target.cwd || '').trim()

  if (!chatKey && !chatKeyTail && !title) return false

  const detail = {
    ...(agentKey ? { agentKey } : {}),
    ...(provider ? { provider } : {}),
    ...(chatKey ? { chatKey } : {}),
    ...(chatKeyTail ? { chatKeyTail } : {}),
    ...(title ? { title } : {}),
    ...(cwd ? { cwd } : {}),
  }

  const EventCtor = typeof CustomEvent === 'function'
    ? CustomEvent
    : class FallbackCustomEvent extends Event {
        constructor(type, init = {}) {
          super(type)
          this.detail = init.detail
        }
      }

  eventTarget.dispatchEvent(new EventCtor(JUMP_TO_SESSION_EVENT, { detail }))
  return true
}

/**
 * Build a complete, provider-neutral normalized view model for `ToolOrchestrator.vue`.
 * Returns `null` if `msg` is not an orchestrator tool call.
 */
// Owner: this module. WeakMap key: normalized message; values are read-only cards/null.
// Structured object identities avoid JSON.stringify in the hot path. Explicit nowMs remains
// exact for tests; the UI's default relative-time projection only changes once per minute.
const orchestratorCardCache = new WeakMap()
const orchestratorMemoObjectIds = new WeakMap()
let nextOrchestratorMemoObjectId = 1

function orchestratorMemoPart(value) {
  if (typeof value === 'string') {
    return `s:${value.length}:${value.slice(0, 48)}:${value.slice(-48)}`
  }
  if (value && typeof value === 'object') {
    let id = orchestratorMemoObjectIds.get(value)
    if (!id) {
      id = nextOrchestratorMemoObjectId++
      orchestratorMemoObjectIds.set(value, id)
    }
    return `o:${id}`
  }
  return `${typeof value}:${String(value ?? '')}`
}

function orchestratorCardSignature(msg) {
  return [
    msg?.toolName, msg?.rawType, msg?.name, msg?.mcpToolName, msg?.serverName,
    msg?.status, msg?.toolError, msg?.text, msg?.input, msg?.args, msg?.arguments,
    msg?.toolResultContent,
  ].map(orchestratorMemoPart).join('|')
}

function normalizeOrchestratorCardUncached(msg, {
  definitions = AGENT_DEFINITIONS,
  nowMs = Date.now(),
} = {}) {
  const identity = parseOrchestratorToolIdentity(msg)
  if (!identity.isOrchestrator) return null

  const args = unwrapOrchestratorArgs(msg)
  const result = unwrapOrchestratorResult(msg)
  const data = result.data
  const status = String(msg?.status || 'done')
  const isRunning = status === 'running' || status === 'pending'

  // Detect error across all 4 providers (including MCP `isError: true`, `{ error: '...' }`,
  // or non-JSON error text returned by `textResult('...', true)` when outer status is `'done'`)
  const hasDataError = Boolean(data && typeof data.error === 'string' && data.error.trim())
  const hasNonJsonDoneError = Boolean(
    !isRunning
    && result.hasResult
    && !data
    && result.rawText
    && KNOWN_ACTION_SET.has(identity.toolName),
  )
  const isError = Boolean(
    status === 'error'
    || status === 'denied'
    || result.mcpIsError
    || Boolean(msg?.toolError && String(msg.toolError).trim())
    || hasDataError
    || hasNonJsonDoneError,
  )

  const rawErrorReason = hasDataError
    ? data.error
    : (String(msg?.toolError || '').trim() || (isError ? result.rawText : ''))
  const errorMessage = isError ? cleanOrchestratorErrorText(rawErrorReason) : ''
  const errorHint = isError && data
    ? String(data.crossProviderHint || data.hint || '').trim()
    : ''
  const errorCandidates = isError && Array.isArray(data?.candidates)
    ? data.candidates.map(c => normalizeRadarSessionRow(
        c,
        resolveOrchestratorProviderMeta(data?.provider || args?.provider, definitions),
        '',
        nowMs,
      ))
    : []

  const resolvedProviderId = String(data?.provider || args?.provider || '').trim()
  const providerMeta = resolveOrchestratorProviderMeta(resolvedProviderId, definitions)

  const rawInputDebug = (() => {
    if (args && Object.keys(args).length > 0) return JSON.stringify(args, null, 2)
    return typeof msg?.text === 'string' ? msg.text.trim() : ''
  })()
  const rawOutputDebug = result.rawText || ''

  const base = {
    kind: identity.kind,
    toolName: identity.toolName,
    serverName: identity.serverName,
    readonlyServer: identity.readonlyServer,
    status,
    isRunning,
    isError,
    errorMessage,
    errorHint,
    errorCandidates,
    providerMeta,
    args,
    data,
    rawInputDebug,
    rawOutputDebug,
  }

  if (identity.kind === 'send') {
    const isCreated = Boolean(data?.created || args?.create === true)
    const isAutoCreated = Boolean(data?.autoCreated)
    const isQueued = Boolean(data?.queued || (!data && args?.when_busy === 'queue'))
    const isInterrupted = Boolean(data?.interrupted || (!data && args?.when_busy === 'interrupt'))
    const queuePosition = Number(data?.position || 0) || 0
    const waitRequested = Boolean(args?.wait === true || data?.wait)
    const autoNotify = args?.notify !== false && !waitRequested
    const imageCount = Array.isArray(args?.image_paths) ? args.image_paths.filter(Boolean).length : 0
    const runModeInfo = args?.run_mode !== undefined
      ? normalizeOrchestratorRunModeSemantic(args.run_mode)
      : null
    const modelInfo = resolveSendModelInfo(args, result, data)
    const etaInfo = isError ? null : resolveSendEtaInfo(args, result, data)

    let badgeKey = 'orchestratorCard.sendInjectBadge'
    if (isCreated) badgeKey = 'orchestratorCard.sendCreateBadge'
    else if (isQueued) badgeKey = 'orchestratorCard.sendQueueBadge'
    else if (isInterrupted) badgeKey = 'orchestratorCard.sendInterruptBadge'

    const target = buildTargetSummary({
      resultTarget: data?.target,
      sessionHint: args?.session,
      providerMeta,
    })

    const promptText = typeof args?.prompt === 'string' ? args.prompt : ''
    const promptPreview = buildOrchestratorPromptPreview(promptText)
    const singleLinePrompt = stripMarkdownForSingleLine(promptText).slice(0, 96)

    // Bottom status strip state
    let footerKind = 'dispatched'
    if (isRunning) {
      footerKind = waitRequested ? 'waiting' : 'sending'
    } else if (data?.wait && typeof data.wait === 'object') {
      if (data.wait.done && data.wait.reason === 'aborted') footerKind = 'waitAborted'
      else if (data.wait.done) footerKind = 'waitCompleted'
      else footerKind = 'waitTimeout'
    } else if (data?.queued) {
      footerKind = 'queued'
    } else if (data?.interrupted) {
      footerKind = 'interrupted'
    } else if (data?.created) {
      footerKind = 'createdAndSent'
    }

    return {
      ...base,
      badgeKey,
      target,
      isCreated,
      isAutoCreated,
      isQueued,
      queuePosition,
      isInterrupted,
      waitRequested,
      autoNotify,
      imageCount,
      runModeInfo,
      modelInfo,
      etaInfo,
      promptPreview,
      singleLinePrompt,
      footerKind,
      crossProviderNote: typeof data?.crossProvider === 'string' ? data.crossProvider : '',
    }
  }

  if (identity.kind === 'status' || identity.kind === 'list') {
    const isRecentScope = Boolean(identity.kind === 'list' && (args?.recent === true || data?.scope === 'recent-orchestrated'))
    const rawSessions = Array.isArray(data?.sessions) ? data.sessions : []
    const fallbackCwd = String(data?.cwd || '').trim()
    const sessions = rawSessions.map(s => {
      const rowMeta = s?.provider
        ? resolveOrchestratorProviderMeta(s.provider, definitions)
        : providerMeta
      return normalizeRadarSessionRow(s, rowMeta, fallbackCwd, nowMs)
    })
    const totalCount = typeof data?.count === 'number' ? data.count : sessions.length
    const runningCount = sessions.filter(s => s.running).length
    const isSingleSessionStatus = Boolean(
      identity.kind === 'status'
      && (sessions.length === 1 || (isRunning && args?.session)),
    )
    const singleSession = isSingleSessionStatus
      ? (sessions[0] || null)
      : null
    const pendingTarget = (!singleSession && args?.session)
      ? buildTargetSummary({ resultTarget: null, sessionHint: args.session, providerMeta })
      : null

    const badgeKey = identity.kind === 'status'
      ? 'orchestratorCard.statusBadge'
      : (isRecentScope ? 'orchestratorCard.listRecentBadge' : 'orchestratorCard.listBadge')
    const modelControl = normalizeModelControlForCard(data)

    return {
      ...base,
      badgeKey,
      isRecentScope,
      isSingleSessionStatus,
      singleSession,
      pendingTarget,
      sessions,
      totalCount,
      runningCount,
      modelControl,
    }
  }

  if (identity.kind === 'rename') {
    const newTitle = String(data?.target?.title || args?.title || '').trim()
    const previousTitle = String(
      data?.previousTitle
      || (!data?.target && args?.session ? args.session : '')
      || '',
    ).trim()
    const target = buildTargetSummary({
      resultTarget: data?.target ? { title: newTitle, chatKeyTail: data.target.chatKeyTail } : null,
      sessionHint: newTitle || args?.session,
      providerMeta,
    })

    return {
      ...base,
      badgeKey: 'orchestratorCard.renameBadge',
      previousTitle: previousTitle && previousTitle !== newTitle ? previousTitle : '',
      newTitle,
      target,
      degraded: data?.degraded === true,
      note: String(data?.note || '').trim(),
    }
  }

  if (identity.kind === 'delete') {
    const deletedTitle = String(data?.target?.title || args?.session || '').trim()
    const chatKeyTail = String(
      data?.target?.chatKeyTail
      || (!data?.target && looksLikeChatKeyTail(args?.session) ? args.session : '')
      || '',
    ).trim()
    const displayTitle = (deletedTitle && chatKeyTail && deletedTitle.toLowerCase() === chatKeyTail.toLowerCase())
      ? ''
      : deletedTitle

    return {
      ...base,
      badgeKey: 'orchestratorCard.deleteBadge',
      deleted: data?.deleted === true,
      deletedTitle: displayTitle,
      chatKeyTail,
      transcriptFileDeleted: data?.transcriptFileDeleted === true,
      registryRemoved: data?.registryRemoved === true,
      degraded: data?.degraded === true,
      note: String(data?.note || '').trim(),
    }
  }

  if (identity.kind === 'stop') {
    const target = buildTargetSummary({
      resultTarget: data?.target,
      sessionHint: args?.session,
      providerMeta,
    })
    const stopped = data?.stopped === true
    const stopReason = String(data?.reason || '').trim() // 'not-running' | 'abort-rejected' | ''
    const clearedQueue = Number(data?.clearedQueue || 0) || 0

    let stopVerdict = 'stopping'
    if (!isRunning) {
      if (stopped) stopVerdict = 'stopped'
      else if (stopReason === 'not-running') stopVerdict = 'notRunning'
      else if (stopReason === 'abort-rejected') stopVerdict = 'rejected'
      else stopVerdict = 'notRunning'
    }

    return {
      ...base,
      badgeKey: 'orchestratorCard.stopBadge',
      target,
      stopped,
      stopVerdict,
      clearedQueue,
    }
  }

  return {
    ...base,
    badgeKey: 'orchestratorCard.badge',
    target: buildTargetSummary({
      resultTarget: data?.target,
      sessionHint: args?.session,
      providerMeta,
    }),
  }
}

/** Build a provider-neutral card, reusing an identical reference until its message changes. */
export function normalizeOrchestratorCard(msg, options = {}) {
  const normalizedOptions = options || {}
  const definitions = normalizedOptions.definitions || AGENT_DEFINITIONS
  const nowMs = normalizedOptions.nowMs === undefined ? Date.now() : normalizedOptions.nowMs
  if (!msg || typeof msg !== 'object' || definitions !== AGENT_DEFINITIONS) {
    return normalizeOrchestratorCardUncached(msg, { ...normalizedOptions, definitions, nowMs })
  }
  const timeSignature = normalizedOptions.nowMs === undefined
    ? `minute:${Math.floor(nowMs / 60000)}`
    : `exact:${nowMs}`
  const sig = `${orchestratorCardSignature(msg)}|${timeSignature}`
  const cached = orchestratorCardCache.get(msg)
  if (cached?.sig === sig) return cached.value
  const value = normalizeOrchestratorCardUncached(msg, { ...normalizedOptions, definitions, nowMs })
  orchestratorCardCache.set(msg, { sig, value })
  return value
}
