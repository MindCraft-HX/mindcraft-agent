/**
 * Side-Ask (单独问 / UI-ized /btw) shared renderer bus & pure helpers.
 *
 * Responsibilities:
 * 1. Extract a bounded, clean project-session context snapshot (~12-16KB)
 *    stripping verbose raw tool outputs while keeping recent dialogue,
 *    touched file paths, and concise error snippets.
 * 2. Track per-chatKey linked lightweight chat threadId so follow-up
 *    side-asks continue in the same thread unless the user clicks "+ 新话题".
 * 3. Coordinate reliable delivery between CliAgentPanelShell and ChatView
 *    (which may be parked or cold-mounted) via an in-memory pending queue +
 *    window CustomEvents, plus the "填入项目" insert-back loop.
 * 4. Resolve the best available lightweight chat channel (preferring the
 *    originating project panel's API-key channel/model, falling back cleanly
 *    when the project panel is in account-only mode).
 *
 * Pure JS/ESM — safe to import in Node unit tests (guards window/crypto).
 */

export const SIDE_ASK_EVENT = 'mindcraft-side-ask'
export const FOCUS_CHAT_EVENT = 'mindcraft-focus-chat'
export const INSERT_TO_PROJECT_EVENT = 'mindcraft-insert-to-project'
export const JUMP_TO_SESSION_EVENT = 'mindcraft-jump-to-session'

export const DEFAULT_CONTEXT_MAX_CHARS = 14000
const MAX_SINGLE_TURN_CHARS = 1800
const MAX_ERROR_SNIPPET_CHARS = 320
const MAX_TOUCHED_FILES = 20
const MAX_ERROR_ITEMS = 4
const MAX_PENDING_QUEUE = 12

const AGENT_TO_PROVIDER_MAP = Object.freeze({
  claudeCode: 'claude',
  claude: 'claude',
  codeX: 'codex',
  codex: 'codex',
  codeBuddy: 'codebuddy',
  codebuddy: 'codebuddy',
  antigravity: 'antigravity',
})

function genId(prefix = 'sa') {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
  } catch (_) {}
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function folderNameFromPath(cwd) {
  const cleaned = String(cwd || '').replace(/[\\/]+$/, '')
  if (!cleaned) return ''
  const parts = cleaned.split(/[\\/]/)
  return parts[parts.length - 1] || cleaned
}

function stripSystemTagsLite(text) {
  return String(text || '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/<mindcraft-context>[\s\S]*?<\/mindcraft-context>/gi, '')
    .replace(/<ide_opened_file>[\s\S]*?<\/ide_opened_file>/gi, '')
    .replace(/<ide_selection>[\s\S]*?<\/ide_selection>/gi, '')
    .trim()
}

function extractMessageText(msg) {
  if (!msg || typeof msg !== 'object') return ''
  if (typeof msg.text === 'string' && msg.text.trim()) {
    return stripSystemTagsLite(msg.text)
  }
  if (typeof msg.content === 'string' && msg.content.trim()) {
    return stripSystemTagsLite(msg.content)
  }
  if (Array.isArray(msg.content)) {
    const joined = msg.content
      .filter(b => b && b.type === 'text' && typeof b.text === 'string')
      .map(b => b.text)
      .join('\n')
    return stripSystemTagsLite(joined)
  }
  return ''
}

function parseJsonSafe(raw) {
  if (!raw) return null
  if (typeof raw === 'object') return raw
  if (typeof raw !== 'string') return null
  try {
    return JSON.parse(raw)
  } catch (_) {
    return null
  }
}

function collectFilePathFromTool(msg) {
  const candidates = []
  const inputObj = parseJsonSafe(msg.toolInput) || parseJsonSafe(msg.input) || parseJsonSafe(msg.text)
  if (inputObj && typeof inputObj === 'object') {
    for (const key of ['file_path', 'filePath', 'path', 'target_file', 'TargetFile', 'AbsolutePath', 'filename']) {
      if (typeof inputObj[key] === 'string' && inputObj[key].trim()) {
        candidates.push(inputObj[key].trim())
      }
    }
    if (Array.isArray(inputObj.paths)) {
      for (const p of inputObj.paths) {
        if (typeof p === 'string' && p.trim()) candidates.push(p.trim())
      }
    }
  }
  if (typeof msg.filePath === 'string' && msg.filePath.trim()) {
    candidates.push(msg.filePath.trim())
  }
  return candidates
}

function truncateText(text, maxLen) {
  const s = String(text || '').trim()
  if (s.length <= maxLen) return s
  const head = Math.floor(maxLen * 0.72)
  const tail = Math.max(0, maxLen - head - 24)
  if (tail < 60) return `${s.slice(0, Math.max(0, maxLen - 16)).trimEnd()}\n…[已截断]`
  return `${s.slice(0, head).trimEnd()}\n…[中间省略 ${s.length - head - tail} 字]…\n${s.slice(s.length - tail).trimStart()}`
}

/**
 * Extract a bounded, high-signal context snapshot from a project session tab.
 * Strips verbose raw tool outputs, keeps touched file paths, recent error
 * snippets, and recent user/assistant conversation turns within `maxChars`.
 */
export function extractProjectContextSnapshot({
  agentKey = '',
  project = null,
  tab = null,
  maxChars = DEFAULT_CONTEXT_MAX_CHARS,
  now = Date.now(),
} = {}) {
  const cap = Math.max(1000, Number(maxChars) || DEFAULT_CONTEXT_MAX_CHARS)
  const cwd = String(project?.cwd || '').trim()
  const projectName = String(project?.name || project?.title || folderNameFromPath(cwd) || '').trim()
  const sessionTitle = String(tab?.title || tab?.name || '').trim()
  const chatId = String(tab?.id || '').trim()
  const chatKey = String(tab?.sessionId || tab?.id || '').trim()

  const sourceMeta = {
    agentKey: String(agentKey || '').trim(),
    projectId: String(project?.id || '').trim(),
    projectName,
    cwd,
    chatId,
    chatKey,
    sessionTitle,
    updatedAt: now,
  }

  const messages = Array.isArray(tab?.messages) ? tab.messages : []
  const touchedFiles = []
  const touchedSet = new Set()
  const errorSnippets = []
  const dialogueTurns = []

  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue
    const role = String(msg.role || '').toLowerCase()

    if (role === 'tool') {
      for (const fp of collectFilePathFromTool(msg)) {
        if (!touchedSet.has(fp) && touchedFiles.length < MAX_TOUCHED_FILES) {
          touchedSet.add(fp)
          touchedFiles.push(fp)
        }
      }
      if (msg.isError || msg.status === 'error' || msg.error) {
        const errRaw = String(msg.error || msg.toolResultContent || msg.output || '').trim()
        if (errRaw) {
          const toolLabel = String(msg.toolName || msg.name || 'tool')
          errorSnippets.push(`[${toolLabel}] ${truncateText(errRaw, MAX_ERROR_SNIPPET_CHARS)}`)
        }
      }
      continue
    }

    if (role === 'error') {
      const errText = extractMessageText(msg) || String(msg.error || '').trim()
      if (errText) errorSnippets.push(truncateText(errText, MAX_ERROR_SNIPPET_CHARS))
      continue
    }

    if (role === 'user' || role === 'assistant') {
      const text = extractMessageText(msg)
      if (!text) continue
      dialogueTurns.push({ role, text })
    }
  }

  const recentErrors = errorSnippets.slice(-MAX_ERROR_ITEMS)

  const headerLines = []
  if (projectName) headerLines.push(`- 项目：${projectName}`)
  if (cwd) headerLines.push(`- 目录：${cwd}`)
  if (sessionTitle) headerLines.push(`- 会话：${sessionTitle}`)
  if (sourceMeta.agentKey) headerLines.push(`- 智能体：${sourceMeta.agentKey}`)

  const prefixSections = []
  if (headerLines.length) prefixSections.push(`### 基本信息\n${headerLines.join('\n')}`)
  if (touchedFiles.length) {
    prefixSections.push(`### 近期涉及文件 (${touchedFiles.length})\n${touchedFiles.map(f => `- ${f}`).join('\n')}`)
  }
  if (recentErrors.length) {
    prefixSections.push(`### 近期报错摘要\n${recentErrors.map(e => `- ${e}`).join('\n')}`)
  }

  const prefixText = prefixSections.join('\n\n')
  const turnsHeader = '### 近期核心对话\n'
  const remainingBudget = Math.max(400, cap - prefixText.length - turnsHeader.length - 16)

  // Pack dialogue turns from newest to oldest within remainingBudget
  const selectedBlocks = []
  let usedChars = 0
  for (let i = dialogueTurns.length - 1; i >= 0; i -= 1) {
    const turn = dialogueTurns[i]
    const label = turn.role === 'user' ? '[用户]' : '[助手]'
    const perTurnCap = Math.min(MAX_SINGLE_TURN_CHARS, Math.max(240, remainingBudget - usedChars - 16))
    const formatted = `${label}\n${truncateText(turn.text, perTurnCap)}`
    if (selectedBlocks.length > 0 && usedChars + formatted.length + 2 > remainingBudget) {
      break
    }
    selectedBlocks.unshift(formatted)
    usedChars += formatted.length + 2
    if (usedChars >= remainingBudget) break
  }

  const finalSections = []
  if (prefixText) finalSections.push(prefixText)
  if (selectedBlocks.length) finalSections.push(`${turnsHeader}${selectedBlocks.join('\n\n')}`)

  let snapshotText = finalSections.join('\n\n')
  if (snapshotText.length > cap) {
    snapshotText = `${snapshotText.slice(0, Math.max(0, cap - 12)).trimEnd()}\n…[已截断]`
  }

  return {
    sourceMeta,
    snapshotText,
    summary: {
      turnCount: selectedBlocks.length,
      totalTurnCount: dialogueTurns.length,
      fileCount: touchedFiles.length,
      errorCount: recentErrors.length,
      charCount: snapshotText.length,
    },
  }
}

// ── Per-chatKey linked lightweight chat thread (same-session auto-continuation) ──

const linkedThreads = new Map()

export function getLinkedSideAskThread(chatKey) {
  const key = String(chatKey || '').trim()
  if (!key) return null
  const entry = linkedThreads.get(key)
  return entry ? { ...entry } : null
}

export function setLinkedSideAskThread(chatKey, entry = {}) {
  const key = String(chatKey || '').trim()
  const threadId = String(entry?.threadId || '').trim()
  if (!key || !threadId) return null
  const record = {
    threadId,
    title: String(entry?.title || '').trim(),
    updatedAt: Number(entry?.updatedAt) || Date.now(),
  }
  linkedThreads.set(key, record)
  return { ...record }
}

export function clearLinkedSideAskThread(chatKey) {
  const key = String(chatKey || '').trim()
  if (!key) return false
  return linkedThreads.delete(key)
}

export function resetLinkedSideAskThreads() {
  linkedThreads.clear()
}

// ── Pending side-ask delivery queue (handles parked / cold-mounted ChatView) ──

const pendingSideAsks = []

export function enqueuePendingSideAsk(req) {
  if (!req || !req.requestId) return null
  if (!pendingSideAsks.some(item => item.requestId === req.requestId)) {
    pendingSideAsks.push(req)
    while (pendingSideAsks.length > MAX_PENDING_QUEUE) pendingSideAsks.shift()
  }
  return req
}

export function peekPendingSideAsks() {
  return [...pendingSideAsks]
}

export function consumePendingSideAsk(threadId = '') {
  if (pendingSideAsks.length === 0) return null
  const tid = String(threadId || '').trim()
  if (tid) {
    const idx = pendingSideAsks.findIndex(item => item.threadId === tid)
    if (idx >= 0) return pendingSideAsks.splice(idx, 1)[0]
  }
  return null
}

export function consumeNextPendingSideAsk() {
  if (pendingSideAsks.length === 0) return null
  return pendingSideAsks.shift()
}

export function clearPendingSideAsks() {
  pendingSideAsks.length = 0
}

/**
 * Dispatch a side-ask request to lightweight Chat:
 * - Resolves / allocates threadId (reusing linked thread for same chatKey unless forceNewThread)
 * - Enqueues into pending queue (survives ChatView parking or cold mount)
 * - Fires `mindcraft-side-ask` + `mindcraft-focus-chat` (target: 'beside')
 */
export function dispatchSideAskRequest({
  chatKey = '',
  forceNewThread = false,
  question = '',
  quote = '',
  images = [],
  sourceMeta = null,
  contextSnapshot = '',
  preferredProviderId = '',
  preferredProvider = '',
  preferredModel = '',
} = {}) {
  const effectiveChatKey = String(chatKey || sourceMeta?.chatKey || '').trim()
  if (forceNewThread && effectiveChatKey) {
    clearLinkedSideAskThread(effectiveChatKey)
  }

  const existing = effectiveChatKey ? getLinkedSideAskThread(effectiveChatKey) : null
  const isNewThread = !existing || !existing.threadId
  const threadId = isNewThread ? genId('sideask') : existing.threadId

  const trimmedQuestion = String(question || '').trim()
  const trimmedQuote = String(quote || '').trim()
  const titleHint = (trimmedQuestion || trimmedQuote || sourceMeta?.sessionTitle || '').slice(0, 28)

  if (effectiveChatKey) {
    setLinkedSideAskThread(effectiveChatKey, {
      threadId,
      title: existing?.title || titleHint,
      updatedAt: Date.now(),
    })
  }

  const request = {
    requestId: genId('sa-req'),
    threadId,
    isNewThread,
    question: trimmedQuestion,
    quote: trimmedQuote,
    images: Array.isArray(images) ? images : [],
    sourceMeta: sourceMeta ? { ...sourceMeta } : null,
    contextSnapshot: String(contextSnapshot || ''),
    preferredProviderId: String(preferredProviderId || '').trim(),
    preferredProvider: String(preferredProvider || '').trim(),
    preferredModel: String(preferredModel || '').trim(),
    createdAt: Date.now(),
  }

  enqueuePendingSideAsk(request)

  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(SIDE_ASK_EVENT, { detail: request }))
    window.dispatchEvent(new CustomEvent(FOCUS_CHAT_EVENT, {
      detail: {
        sessionId: threadId,
        target: 'beside',
        source: 'side-ask',
      },
    }))
  }

  return request
}

// ── Insert-back-to-project bridge ("填入项目") ──

const pendingProjectInserts = []

export function enqueuePendingProjectInsert(req) {
  if (!req || !req.requestId) return null
  if (!pendingProjectInserts.some(item => item.requestId === req.requestId)) {
    pendingProjectInserts.push(req)
    while (pendingProjectInserts.length > MAX_PENDING_QUEUE) pendingProjectInserts.shift()
  }
  return req
}

export function peekPendingProjectInserts() {
  return [...pendingProjectInserts]
}

export function clearPendingProjectInserts() {
  pendingProjectInserts.length = 0
}

export function matchesProjectInsertTarget(sourceMeta, target = {}) {
  if (!sourceMeta || !target) return false
  const srcAgent = String(sourceMeta.agentKey || '').trim()
  const tgtAgent = String(target.agentKey || '').trim()
  if (srcAgent && tgtAgent && srcAgent !== tgtAgent) return false

  if (sourceMeta.chatKey && target.chatKey && sourceMeta.chatKey === target.chatKey) return true
  if (sourceMeta.chatId && target.chatId && sourceMeta.chatId === target.chatId) return true
  if (sourceMeta.projectId && target.projectId && sourceMeta.projectId === target.projectId) return true
  if (sourceMeta.cwd && target.cwd && sourceMeta.cwd === target.cwd) return true
  // Fallback: match agentKey when target panel is active for that agent
  return Boolean(srcAgent && tgtAgent && srcAgent === tgtAgent)
}

export function consumePendingProjectInsert(target = {}) {
  if (pendingProjectInserts.length === 0) return null
  const idx = pendingProjectInserts.findIndex(item => matchesProjectInsertTarget(item.sourceMeta, target))
  if (idx < 0) return null
  return pendingProjectInserts.splice(idx, 1)[0]
}

export function dispatchInsertToProject({ text = '', sourceMeta = null } = {}) {
  const cleanText = String(text || '').trim()
  if (!cleanText || !sourceMeta) return null

  const request = {
    requestId: genId('sa-ins'),
    text: cleanText,
    sourceMeta: { ...sourceMeta },
    createdAt: Date.now(),
  }

  enqueuePendingProjectInsert(request)

  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    if (sourceMeta.agentKey) {
      window.dispatchEvent(new CustomEvent(JUMP_TO_SESSION_EVENT, {
        detail: {
          agent: sourceMeta.agentKey,
          projectId: sourceMeta.projectId || '',
          cwd: sourceMeta.cwd || '',
          chatId: sourceMeta.chatId || '',
          chatKey: sourceMeta.chatKey || '',
        },
      }))
    }
    window.dispatchEvent(new CustomEvent(INSERT_TO_PROJECT_EVENT, { detail: request }))
  }

  return request
}

// ── Channel inheritance & fallback resolver ──

const BRIDGED_MODEL_SUFFIX_RE = /^(claude-(?:sonnet|opus)-5-5)(?:-(?:minimal|low|medium|high|xhigh|max|ultra))?$/i

export function normalizeProviderKey(agentOrProvider) {
  const raw = String(agentOrProvider || '').trim()
  return AGENT_TO_PROVIDER_MAP[raw] || raw.toLowerCase()
}

function normalizeModelForChannel(ch, rawModel) {
  const m = String(rawModel || '').trim()
  if (!m) return ''
  if (normalizeProviderKey(ch?.agentType) === 'antigravity') {
    const match = BRIDGED_MODEL_SUFFIX_RE.exec(m)
    if (match) return match[1].toLowerCase()
  }
  return m
}

function defaultModelOfChannel(ch) {
  return String(ch?.defaultModel || ch?.models?.[0] || '').trim()
}

function channelSupportsModel(ch, normalizedModel) {
  if (!normalizedModel) return false
  const models = Array.isArray(ch?.models) ? ch.models : []
  if (models.length === 0) return true
  return models.includes(normalizedModel)
}

/**
 * Resolve channel & model for a side-ask thread:
 * 1. Prefer exact providerId matching the project panel's active API-key channel,
 *    or the active API-key channel of the originating project's `provider`
 *    (`antigravity` / `claude` / `codex` / `codebuddy`) + originating session `model`.
 * 2. Next prefer any API-key channel of the same `provider` family.
 * 3. Otherwise fallback to the lightweight chat's current channel (if valid in `channels`),
 *    or any active/available configured API-key channel globally.
 * Pure function — operates only on masked channel descriptors (never API keys).
 */
export function resolveSideAskChannel(channels = [], {
  preferredProviderId = '',
  preferredProvider = '',
  preferredModel = '',
  currentProviderId = '',
  currentProvider = '',
  currentModel = '',
} = {}) {
  const list = Array.isArray(channels) ? channels.filter(Boolean) : []
  if (list.length === 0) {
    return {
      providerId: currentProviderId || '',
      provider: normalizeProviderKey(currentProvider || preferredProvider || 'claude') || 'claude',
      model: currentModel || preferredModel || '',
    }
  }

  // 1a. Exact providerId match from originating project panel
  if (preferredProviderId) {
    const exact = list.find(c => c.id === preferredProviderId)
    if (exact) {
      const cleanModel = normalizeModelForChannel(exact, preferredModel)
      return {
        providerId: exact.id,
        provider: exact.agentType || normalizeProviderKey(preferredProvider) || 'claude',
        model: cleanModel || defaultModelOfChannel(exact),
      }
    }
  }

  // 1b & 2. Active channel of originating provider first, then any channel of originating provider
  const normPref = normalizeProviderKey(preferredProvider)
  if (normPref) {
    const activeByType = list.find(c => normalizeProviderKey(c.agentType) === normPref && c.isActive)
    const anyByType = activeByType || list.find(c => normalizeProviderKey(c.agentType) === normPref)
    if (anyByType) {
      const cleanPrefModel = normalizeModelForChannel(anyByType, preferredModel)
      // If preferredProviderId was omitted (same-provider active/default inheritance) or the channel lists this model, keep it
      const usePrefModel = Boolean(
        cleanPrefModel && (!preferredProviderId || channelSupportsModel(anyByType, cleanPrefModel)),
      )
      return {
        providerId: anyByType.id,
        provider: anyByType.agentType || normPref,
        model: usePrefModel ? cleanPrefModel : defaultModelOfChannel(anyByType),
      }
    }
  }

  // 3a. Fallback: lightweight chat's currently selected channel (if still valid)
  if (currentProviderId) {
    const curr = list.find(c => c.id === currentProviderId)
    if (curr) {
      const cleanCurrModel = normalizeModelForChannel(curr, currentModel)
      return {
        providerId: curr.id,
        provider: curr.agentType || normalizeProviderKey(currentProvider) || 'claude',
        model: cleanCurrModel || defaultModelOfChannel(curr),
      }
    }
  }

  // 3b. Fallback: any active API-key channel globally, or first available API-key channel
  const fallback = list.find(c => c.isActive) || list[0]
  const cleanCurrOnFallback = normalizeModelForChannel(fallback, currentModel)
  const sameFallbackProvider = Boolean(
    currentProvider && normalizeProviderKey(currentProvider) === normalizeProviderKey(fallback.agentType),
  )
  const reuseCurrModel = Boolean(
    cleanCurrOnFallback && sameFallbackProvider && channelSupportsModel(fallback, cleanCurrOnFallback),
  )
  return {
    providerId: fallback.id || '',
    provider: fallback.agentType || 'claude',
    model: reuseCurrModel ? cleanCurrOnFallback : defaultModelOfChannel(fallback),
  }
}
