import { sanitizePersistedMetrics } from '../../agentCommon/utils/persistedMetrics.mjs'
import { createSessionLifecycle } from '../../agentCommon/utils/sessionRuntimeState.mjs'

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

// beta.43 运行态对账：扫描重建/项目重开/启动恢复后，UI tab 的 thinking 是易失
// 内存态（populateProjectChatsFromScan 全量替换 chats），运行中会话的侧栏指示会
// 丢失且被 markClaudeStreamActivity 的 IDLE 守卫卡住无法自愈。这里按主进程
// agentSessions 权威列表（listActiveClaudeRuns）重新点亮：thinking 起点
// 回填 run.startedAt（不重置已在跑的计时），对齐 codex restoreCodexActiveRuns。
export function restoreClaudeActiveRuns(chats = [], activeRuns = []) {
  const tabsByChatKey = new Map((Array.isArray(chats) ? chats : [])
    .filter(tab => tab?.sessionId)
    .map(tab => [tab.sessionId, tab]))
  let restored = 0
  for (const run of Array.isArray(activeRuns) ? activeRuns : []) {
    const tab = tabsByChatKey.get(run?.chatKey)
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
export const mergeScannedChatsPreservingRuntime = sharedLifecycle.mergeScannedChatsPreservingRuntime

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
