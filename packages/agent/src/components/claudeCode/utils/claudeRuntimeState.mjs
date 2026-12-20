import { sanitizePersistedMetrics } from '../../agentCommon/utils/persistedMetrics.mjs'
import { createSessionLifecycle } from '../../agentCommon/utils/sessionRuntimeState.mjs'
import { isBoundClaudeChat } from './claudeSessionIdentity.mjs'

export const CLAUDE_RUNTIME_STATES = Object.freeze({
  IDLE: 'idle',
  STARTING: 'starting',
  STREAMING: 'streaming',
  TERMINAL_SEEN: 'terminal_seen',
  DONE: 'done',
  FAILED: 'failed',
  ABORT_REQUESTED: 'abort_requested',
  ABORTED: 'aborted',
})

const RUNTIME_FIELD = '_claudeRuntimeState'

function getRuntimeState(tab = {}) {
  return tab?.[RUNTIME_FIELD] || (tab?.thinking ? CLAUDE_RUNTIME_STATES.STREAMING : CLAUDE_RUNTIME_STATES.IDLE)
}

function setRuntimeState(tab, state) {
  if (!tab) return tab
  tab[RUNTIME_FIELD] = state
  return tab
}

function touchRuntimeUpdatedAt(tab, now = Date.now()) {
  if (!tab) return tab
  tab.updatedAt = now
  return tab
}

function clearRuntimeState(tab) {
  if (!tab) return tab
  delete tab[RUNTIME_FIELD]
  return tab
}

function clearRuntimeFields(tab, { clearState = true } = {}) {
  if (!tab) return tab
  tab.thinking = false
  tab._thinkingStart = null
  tab.currentAssistantId = null
  if (tab.metrics) tab.metrics.thinking = false
  if (clearState) clearRuntimeState(tab)
  return tab
}

export function isClaudeTurnLocked(tab = {}) {
  return Boolean(tab?.thinking || tab?.[RUNTIME_FIELD] === CLAUDE_RUNTIME_STATES.ABORT_REQUESTED)
}

export function isClaudeAbortPending(tab = {}) {
  return tab?.[RUNTIME_FIELD] === CLAUDE_RUNTIME_STATES.ABORT_REQUESTED
}

export function markClaudeTurnStarting(tab, now = Date.now()) {
  if (!tab) return tab
  if (!tab.cliSessionId && !tab.filePath) tab._pendingSessionBinding = true
  setRuntimeState(tab, CLAUDE_RUNTIME_STATES.STARTING)
  tab.thinking = true
  tab._thinkingStart = now
  if (tab.metrics) tab.metrics.thinking = true
  return tab
}

const CLAUDE_SESSION_PREFIX = 'session-'

function trimChatText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeChatFilePath(value) {
  return typeof value === 'string' ? value.replace(/\\/g, '/').trim().toLowerCase() : ''
}

function chatTimeValue(value) {
  if (!value) return 0
  const time = new Date(value).getTime()
  return Number.isFinite(time) ? time : 0
}

function sessionKeyVariants(rawKey) {
  const variants = []
  let key = trimChatText(rawKey)
  if (!key) return variants
  const add = (value) => { if (value && !variants.includes(value)) variants.push(value) }
  add(key)
  while (key.startsWith(CLAUDE_SESSION_PREFIX)) {
    key = key.slice(CLAUDE_SESSION_PREFIX.length)
    add(key)
  }
  return variants
}

/** 编排物化/扫描摘要回退时 cliSessionId 可能暂时写成 chatKey（等于 sessionId）；它不是真实 CLI 线程 ID。 */
function isPlaceholderCliSessionId(chat = {}) {
  const cli = trimChatText(chat.cliSessionId)
  if (!cli) return true
  const sessionId = trimChatText(chat.sessionId)
  if (!sessionId.startsWith(CLAUDE_SESSION_PREFIX)) return false
  if (cli === sessionId) return true
  if (sessionId === `${CLAUDE_SESSION_PREFIX}${cli}`) return true
  return sessionId.slice(CLAUDE_SESSION_PREFIX.length) === cli
}

/**
 * 同一 Claude 会话的合并键：同时覆盖 chatKey/sessionId 形态差异
 * （`session-orch-x` ↔ `orch-x`、id `chat-session-orch-x` ↔ `chat-orch-x`）、
 * 真实 cliSessionId、transcript 路径与 early-cli-session 预记 ID。
 */
function claudeChatMergeKeys(chat = {}) {
  const keys = []
  const add = (key) => { if (key && !keys.includes(key)) keys.push(key) }
  const sessionId = trimChatText(chat.sessionId)
  for (const variant of sessionKeyVariants(sessionId)) add(`session:${variant}`)
  const id = trimChatText(chat.id)
  if (id) {
    add(`id:${id}`)
    if (id.startsWith('chat-')) {
      for (const variant of sessionKeyVariants(id.slice('chat-'.length))) add(`session:${variant}`)
    }
  }
  const cliSessionId = trimChatText(chat.cliSessionId)
  if (cliSessionId && !isPlaceholderCliSessionId(chat)) add(`sid:${cliSessionId}`)
  const expected = trimChatText(chat._expectedCliSessionId)
  if (expected) add(`sid:${expected}`)
  const filePath = normalizeChatFilePath(chat.filePath)
  if (filePath) add(`path:${filePath}`)
  return keys
}

function mergeClaudeChatTime(a, b) {
  const aTime = chatTimeValue(a)
  const bTime = chatTimeValue(b)
  if (!aTime) return b || a || null
  if (!bTime) return a || null
  return bTime > aTime ? b : a
}

function mergeClaudeChatMetadata(target, other) {
  if (!target || !other || target === other) return target
  if (isPlaceholderCliSessionId(target) && other.cliSessionId && !isPlaceholderCliSessionId(other)) {
    target.cliSessionId = other.cliSessionId
  } else if (!target.cliSessionId && other.cliSessionId) {
    target.cliSessionId = other.cliSessionId
  }
  if (!target.filePath && other.filePath) target.filePath = other.filePath
  if (!target.cwd && other.cwd) target.cwd = other.cwd
  if (!target.createdAt && other.createdAt) target.createdAt = other.createdAt
  target.updatedAt = mergeClaudeChatTime(target.updatedAt, other.updatedAt)
  const targetSize = Number(target.fileSize) || 0
  const otherSize = Number(other.fileSize) || 0
  if (otherSize > targetSize) target.fileSize = other.fileSize
  const targetUserTitle = Boolean(target._userRenamed || target.titleSource === 'user')
  if (!targetUserTitle && other.name) {
    target.name = other.name
    if (other.titleSource) target.titleSource = other.titleSource
    if (other._userRenamed || other.titleSource === 'user') target._userRenamed = true
  }
  if (!target._expectedCliSessionId && other._expectedCliSessionId) {
    target._expectedCliSessionId = other._expectedCliSessionId
  }
  return target
}

function copyClaudeRuntimeState(target, source) {
  if (!target || !source || target === source) return
  if (!target._claudeRuntimeState && source._claudeRuntimeState) {
    target._claudeRuntimeState = source._claudeRuntimeState
  }
  if (source.thinking && !target.thinking) {
    target.thinking = true
    if (!target._thinkingStart && source._thinkingStart) target._thinkingStart = source._thinkingStart
    if (source._awaitingDone && !target._awaitingDone) target._awaitingDone = true
    if (target.metrics && source.metrics?.thinking) target.metrics.thinking = true
  }
  if (!target._thinkingStart && source._thinkingStart) target._thinkingStart = source._thinkingStart
  if (!target.currentAssistantId && source.currentAssistantId) target.currentAssistantId = source.currentAssistantId
  if ((!Array.isArray(target.messages) || target.messages.length === 0)
    && Array.isArray(source.messages) && source.messages.length > 0) {
    target.messages = source.messages
  }
  if (!target.metrics && source.metrics) target.metrics = source.metrics
  if (target._messagesLoaded === undefined && source._messagesLoaded !== undefined) {
    target._messagesLoaded = source._messagesLoaded
  }
}

function shouldPreferIncomingClaudeChat(current, incoming, activeChatId) {
  if (!current) return true
  if (!incoming || current === incoming) return false
  const currentActive = Boolean(activeChatId) && current.id === activeChatId
  const incomingActive = Boolean(activeChatId) && incoming.id === activeChatId
  if (incomingActive !== currentActive) return incomingActive
  const currentLocked = isClaudeTurnLocked(current)
  const incomingLocked = isClaudeTurnLocked(incoming)
  if (incomingLocked !== currentLocked) return incomingLocked
  const currentMessages = Array.isArray(current.messages) ? current.messages.length : 0
  const incomingMessages = Array.isArray(incoming.messages) ? incoming.messages.length : 0
  if (incomingMessages !== currentMessages) return incomingMessages > currentMessages
  const currentRealBinding = Boolean(current.cliSessionId) && !isPlaceholderCliSessionId(current)
  const incomingRealBinding = Boolean(incoming.cliSessionId) && !isPlaceholderCliSessionId(incoming)
  if (incomingRealBinding !== currentRealBinding) return incomingRealBinding
  const currentRuntime = Boolean(current._claudeRuntimeState)
    && current._claudeRuntimeState !== CLAUDE_RUNTIME_STATES.IDLE
  const incomingRuntime = Boolean(incoming._claudeRuntimeState)
    && incoming._claudeRuntimeState !== CLAUDE_RUNTIME_STATES.IDLE
  if (incomingRuntime !== currentRuntime) return incomingRuntime
  return false
}

function shouldKeepClaudeExistingChat(chat, { activeChatId = null } = {}) {
  if (!chat?.id) return false
  if (isClaudeTurnLocked(chat)) return true
  if (chat.id === activeChatId && !isBoundClaudeChat(chat)) return true
  if (chat._restoredFromPanelState && !isBoundClaudeChat(chat)) return true
  if (chat._restoredFromPanelState && chat._resumeAllowed === false) return true
  return false
}

/**
 * 扫描结果与已加载会话按“同一会话身份”合并（而非只按 id）：
 * - 同一 CLI sessionId / transcript / chatKey 映射只保留一行；
 * - 保留运行中的 chat 对象（thinking/消息/流式引用），把扫描摘要的时间、大小、
 *   标题、路径与真实 cliSessionId 合并进去；
 * - 不再被扫描命中的会话按既有规则保留运行中/草稿/不可恢复的本地会话。
 */
export function mergeScannedChatsPreservingRuntime(existingChats = [], scannedChats = [], { activeChatId = null } = {}) {
  const output = []
  const indexByKey = new Map()
  const put = (chat) => {
    if (!chat?.id) return
    const keys = claudeChatMergeKeys(chat)
    let index = null
    for (const key of keys) {
      if (indexByKey.has(key)) { index = indexByKey.get(key); break }
    }
    if (index == null) {
      index = output.length
      output.push(chat)
    } else {
      const current = output[index]
      if (current !== chat) {
        const incomingWins = shouldPreferIncomingClaudeChat(current, chat, activeChatId)
        const winner = incomingWins ? chat : current
        const loser = incomingWins ? current : chat
        mergeClaudeChatMetadata(winner, loser)
        copyClaudeRuntimeState(winner, loser)
        output[index] = winner
        for (const key of [...claudeChatMergeKeys(winner), ...claudeChatMergeKeys(loser)]) {
          indexByKey.set(key, index)
        }
        return
      }
    }
    for (const key of keys) indexByKey.set(key, index)
  }

  for (const chat of Array.isArray(scannedChats) ? scannedChats : []) put(chat)
  for (const chat of Array.isArray(existingChats) ? existingChats : []) {
    const matched = claudeChatMergeKeys(chat).some(key => indexByKey.has(key))
    if (matched) {
      put(chat)
      continue
    }
    if (shouldKeepClaudeExistingChat(chat, { activeChatId })) put(chat)
  }
  return output
}

// beta.43 运行态对账：扫描重建/项目重开/启动恢复后，UI tab 的 thinking 是易失
// 内存态（populateProjectChatsFromScan 全量替换 chats），运行中会话的侧栏指示会
// 丢失且被 markClaudeStreamActivity 的 IDLE 守卫卡住无法自愈。这里按主进程
// agentSessions 权威列表（listActiveClaudeRuns）重新点亮：thinking 起点
// 回填 run.startedAt（不重置已在跑的计时），对齐 codex restoreCodexActiveRuns。
export function restoreClaudeActiveRuns(chats = [], activeRuns = []) {
  const tabsByKey = new Map()
  for (const tab of Array.isArray(chats) ? chats : []) {
    if (!tab) continue
    for (const key of claudeChatMergeKeys(tab)) {
      if (!key.startsWith('session:') && !key.startsWith('sid:')) continue
      if (!tabsByKey.has(key)) tabsByKey.set(key, tab)
    }
  }
  const findTab = (chatKey) => {
    const key = trimChatText(chatKey)
    if (!key) return null
    for (const variant of sessionKeyVariants(key)) {
      const tab = tabsByKey.get(`session:${variant}`)
      if (tab) return tab
    }
    return tabsByKey.get(`sid:${key}`) || null
  }
  let restored = 0
  for (const run of Array.isArray(activeRuns) ? activeRuns : []) {
    const tab = findTab(run?.chatKey)
    if (!tab) continue
    if (tab.thinking) { restored += 1; continue }
    markClaudeTurnStarting(tab, Number(run.startedAt) || Date.now())
    restored += 1
  }
  return restored
}

export function markClaudeStreamActivity(tab, _msg = null, now = Date.now()) {
  if (!tab) return tab
  const state = getRuntimeState(tab)
  if ([
    CLAUDE_RUNTIME_STATES.IDLE,
    CLAUDE_RUNTIME_STATES.DONE,
    CLAUDE_RUNTIME_STATES.FAILED,
    CLAUDE_RUNTIME_STATES.ABORT_REQUESTED,
    CLAUDE_RUNTIME_STATES.ABORTED,
  ].includes(state)) {
    return tab
  }
  setRuntimeState(tab, CLAUDE_RUNTIME_STATES.STREAMING)
  tab.thinking = true
  if (!tab._thinkingStart) tab._thinkingStart = now
  if (tab.metrics) tab.metrics.thinking = true
  return tab
}

export function markClaudeDone(tab, { cliSessionId = '', filePath = '', reason = 'completed' } = {}) {
  if (!tab) return tab
  if (cliSessionId) tab.cliSessionId = cliSessionId
  if (filePath) tab.filePath = filePath
  setRuntimeState(tab, reason === 'completed'
    ? CLAUDE_RUNTIME_STATES.DONE
    : reason === 'aborted'
      ? CLAUDE_RUNTIME_STATES.ABORTED
      : CLAUDE_RUNTIME_STATES.FAILED)
  touchRuntimeUpdatedAt(tab)
  clearRuntimeFields(tab, { clearState: false })
  return tab
}

export function markClaudeFailed(tab, _error = null) {
  if (!tab) return tab
  setRuntimeState(tab, CLAUDE_RUNTIME_STATES.FAILED)
  clearRuntimeFields(tab, { clearState: false })
  return tab
}

export function markClaudeAbortRequested(tab) {
  if (!tab) return tab
  setRuntimeState(tab, CLAUDE_RUNTIME_STATES.ABORT_REQUESTED)
  tab.thinking = false
  tab._thinkingStart = null
  tab.currentAssistantId = null
  if (tab.metrics) tab.metrics.thinking = false
  return tab
}

export function markClaudeAborted(tab) {
  if (!tab) return tab
  setRuntimeState(tab, CLAUDE_RUNTIME_STATES.ABORTED)
  clearRuntimeFields(tab, { clearState: false })
  return tab
}

export function markClaudeIdle(tab) {
  if (!tab) return tab
  setRuntimeState(tab, CLAUDE_RUNTIME_STATES.IDLE)
  clearRuntimeFields(tab, { clearState: false })
  return tab
}

export function applyClaudeMetrics(tab, data = {}) {
  if (!tab || !data || typeof data.thinking !== 'boolean') return tab
  const state = getRuntimeState(tab)
  if (data.thinking && ![
    CLAUDE_RUNTIME_STATES.DONE,
    CLAUDE_RUNTIME_STATES.FAILED,
    CLAUDE_RUNTIME_STATES.ABORT_REQUESTED,
    CLAUDE_RUNTIME_STATES.ABORTED,
    CLAUDE_RUNTIME_STATES.IDLE,
  ].includes(state)) {
    if (!tab._thinkingStart) tab._thinkingStart = Date.now() - (data.durationMs || 0)
  } else if (!tab.thinking) {
    tab._thinkingStart = null
  }
  if (tab.metrics) tab.metrics.thinking = Boolean(tab.thinking)
  return tab
}

export function buildPersistableClaudeChat(chat = {}) {
  const c = { ...chat }
  delete c[RUNTIME_FIELD]
  delete c._chunk
  delete c._messagesLoaded
  c.thinking = false
  c._thinkingStart = null
  c.currentAssistantId = null
  c.draftText = ''
  c.inputHistory = Array.isArray(c.inputHistory) ? c.inputHistory.slice(0, 5) : []
  c.metrics = sanitizePersistedMetrics(c.metrics)
  return c
}

export const sanitizeClaudePersistedMetrics = sanitizePersistedMetrics


// ── 共用壳 runtime 接口补齐（合并/继承/接受/排队）─────────────────────────────
const sharedLifecycle = createSessionLifecycle({ runtimeField: RUNTIME_FIELD })

export const mergeClaudeUpdatedAt = sharedLifecycle.mergeUpdatedAt

/** 扫描重建 chat 时继承用户在面板里改过的标题（与其余三家同一规则）。 */
export function inheritClaudeUserTitles(scannedChats = [], existingChats = []) {
  const userTitles = new Map()
  for (const chat of Array.isArray(existingChats) ? existingChats : []) {
    const cliSessionId = String(chat?.cliSessionId || '').trim()
    if (!cliSessionId) continue
    if (chat._userRenamed || chat.titleSource === 'user') {
      if (chat.name) userTitles.set(cliSessionId, chat.name)
    }
  }
  if (!userTitles.size) return scannedChats
  return (Array.isArray(scannedChats) ? scannedChats : []).map(chat => {
    if (chat?._userRenamed || chat?.titleSource === 'user') return chat
    const userName = userTitles.get(String(chat?.cliSessionId || '').trim())
    if (!userName) return chat
    return { ...chat, name: userName, _userRenamed: true, titleSource: 'user' }
  })
}

export function markClaudeTurnAccepted(tab, metricsDefaults = {}) {
  if (!tab) return tab
  const state = getRuntimeState(tab)
  if ([
    CLAUDE_RUNTIME_STATES.DONE,
    CLAUDE_RUNTIME_STATES.FAILED,
    CLAUDE_RUNTIME_STATES.ABORT_REQUESTED,
    CLAUDE_RUNTIME_STATES.ABORTED,
  ].includes(state)) {
    return tab
  }
  if (metricsDefaults && Object.keys(metricsDefaults).length) {
    tab.metrics = { ...(tab.metrics || {}), ...metricsDefaults, thinking: Boolean(tab.thinking) }
  }
  return tab
}

export function markClaudeQueued(tab, { messageId = null, text = null } = {}) {
  if (!tab) return tab
  if (typeof text === 'string') tab._queuedInput = text
  if (messageId != null) tab._queuedInputMessageId = messageId
  markClaudeIdle(tab)
  return tab
}
