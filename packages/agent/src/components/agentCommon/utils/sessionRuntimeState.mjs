import { sanitizePersistedMetrics } from './persistedMetrics.mjs'

/**
 * 通用 session 运行时状态机（P2 批次 B 自 codeX sessionLifecycle.mjs 参数化上提）。
 *
 * ClaudeCode / CodeX / CodeBuddy 的 turn 生命周期语义完全一致
 * （IDLE→STARTING→STREAMING→TERMINAL_SEEN→DONE/FAILED，含 ABORT 与 QUEUED），
 * 唯一的 provider 差异是运行时字段名（runtimeField）——各 agent 薄壳
 * （codexRuntimeState / codebuddyRuntimeState / sessionLifecycle）以自己的
 * RUNTIME_FIELD 实例化本工厂，函数签名与行为保持不变。
 *
 * Runtime states live on the chat object under `runtimeField` so that
 * buildPersistableChat can strip them before IPC serialization.
 */
export const SESSION_RUNTIME_STATES = Object.freeze({
  IDLE: 'idle',
  STARTING: 'starting',
  STREAMING: 'streaming',
  TERMINAL_SEEN: 'terminal_seen',
  TERMINAL_ERROR_SEEN: 'terminal_error_seen',
  DONE: 'done',
  FAILED: 'failed',
  ABORT_REQUESTED: 'abort_requested',
  ABORTED: 'aborted',
  QUEUED: 'queued',
})

/**
 * Create a provider-scoped session lifecycle.
 *
 * @param {object} opts
 * @param {string} opts.runtimeField - chat object field holding the runtime state
 *   (e.g. '_codexRuntimeState' / '_codebuddyRuntimeState')
 */
export function createSessionLifecycle({ runtimeField }) {
  const STATES = SESSION_RUNTIME_STATES

  function getRuntimeState(tab = {}) {
    return tab?.[runtimeField] || (tab?.thinking ? STATES.STREAMING : STATES.IDLE)
  }

  function setRuntimeState(tab, state) {
    if (!tab) return tab
    tab[runtimeField] = state
    return tab
  }

  function touchRuntimeUpdatedAt(tab, now = Date.now()) {
    if (!tab) return tab
    tab.updatedAt = now
    return tab
  }

  function toTime(value) {
    const time = new Date(value || 0).getTime()
    return Number.isFinite(time) ? time : 0
  }

  function mergeUpdatedAt(localValue, providerValue) {
    const localTime = toTime(localValue)
    const providerTime = toTime(providerValue)
    if (!localTime) return providerValue || null
    if (!providerTime) return localValue || null
    return providerTime > localTime ? providerValue : localValue
  }

  function isBoundChat(chat = {}) {
    return Boolean(chat?.cliSessionId || chat?.filePath)
  }

  function clearRuntimeState(tab) {
    if (!tab) return tab
    delete tab[runtimeField]
    return tab
  }

  function clearRuntimeFields(tab, { clearState = true } = {}) {
    if (!tab) return tab
    tab.thinking = false
    tab._awaitingDone = false
    tab._thinkingStart = null
    tab.currentAssistantId = null
    if (tab.metrics) tab.metrics.thinking = false
    if (clearState) clearRuntimeState(tab)
    return tab
  }

  function isTurnLocked(tab = {}) {
    return Boolean(tab?.thinking || tab?._awaitingDone)
  }

  async function claimSessionForSend(tab = {}, claimSession) {
    if (!tab?.cliSessionId || tab?._resumeAllowed !== false) return { ok: true, claimed: false }
    if (typeof claimSession !== 'function') return { ok: false, error: 'Session claim is unavailable' }
    try {
      const result = await claimSession({
        sessionId: tab.sessionId,
        cliSessionId: tab.cliSessionId,
        filePath: tab.filePath || '',
      })
      if (!result?.ok) return { ok: false, error: result?.error || 'Unable to continue this session' }
      tab._resumeAllowed = true
      tab._resumeClaimed = true
      return { ok: true, claimed: true }
    } catch (error) {
      return { ok: false, error: error?.message || String(error) }
    }
  }

  function shouldHydrateHistoryFromDisk(tab = {}) {
    return !isTurnLocked(tab)
  }

  function shouldSyncThinkingFromMetrics({
    currentThinking = false,
    awaitingDone = false,
    nextThinking,
    runtimeState = null,
  } = {}) {
    if (nextThinking === true) {
      return Boolean(currentThinking || awaitingDone)
        && ![
          STATES.TERMINAL_SEEN,
          STATES.TERMINAL_ERROR_SEEN,
          STATES.DONE,
          STATES.FAILED,
          STATES.ABORT_REQUESTED,
          STATES.ABORTED,
          STATES.IDLE,
        ].includes(runtimeState)
    }
    if (nextThinking !== false) return false
    return !awaitingDone
  }

  function markTurnStarting(tab, now = Date.now()) {
    if (!tab) return tab
    setRuntimeState(tab, STATES.STARTING)
    tab._awaitingDone = true
    tab.thinking = true
    tab._thinkingStart = now
    if (tab.metrics) tab.metrics.thinking = true
    return tab
  }

  function restoreActiveRuns(chats = [], activeRuns = []) {
    const tabsByChatKey = new Map((Array.isArray(chats) ? chats : [])
      .filter(tab => tab?.sessionId)
      .map(tab => [tab.sessionId, tab]))
    let restored = 0
    for (const run of Array.isArray(activeRuns) ? activeRuns : []) {
      const tab = tabsByChatKey.get(run?.chatKey)
      if (!tab) continue
      markTurnStarting(tab, Number(run.startedAt) || Date.now())
      if (run.cliSessionId) tab.cliSessionId = run.cliSessionId
      restored += 1
    }
    return restored
  }

  function markIdle(tab) {
    if (!tab) return tab
    setRuntimeState(tab, STATES.IDLE)
    clearRuntimeFields(tab)
    return tab
  }

  function markTurnAccepted(tab, metricsDefaults = {}) {
    if (!tab) return tab
    const state = getRuntimeState(tab)
    if ([
      STATES.TERMINAL_SEEN,
      STATES.TERMINAL_ERROR_SEEN,
      STATES.DONE,
      STATES.FAILED,
      STATES.ABORT_REQUESTED,
      STATES.ABORTED,
    ].includes(state)) {
      return tab
    }
    if (metricsDefaults && Object.keys(metricsDefaults).length) {
      tab.metrics = { ...(tab.metrics || {}), ...metricsDefaults, thinking: Boolean(tab.thinking) }
    }
    return tab
  }

  function markQueued(tab, { messageId = null, text = null } = {}) {
    if (!tab) return tab
    setRuntimeState(tab, STATES.QUEUED)
    if (typeof text === 'string') tab._queuedInput = text
    if (messageId != null) tab._queuedInputMessageId = messageId
    tab._awaitingDone = true
    tab.thinking = false
    if (tab.metrics) tab.metrics.thinking = false
    return tab
  }

  function markStreamActivity(tab, _msg = null, now = Date.now()) {
    if (!tab) return tab
    const state = getRuntimeState(tab)
    if ([
      STATES.TERMINAL_SEEN,
      STATES.TERMINAL_ERROR_SEEN,
      STATES.DONE,
      STATES.FAILED,
      STATES.ABORT_REQUESTED,
      STATES.ABORTED,
    ].includes(state)) {
      return tab
    }
    if (tab._awaitingDone || state === STATES.STARTING || state === STATES.QUEUED) {
      setRuntimeState(tab, STATES.STREAMING)
      tab.thinking = true
      tab._awaitingDone = true
      if (!tab._thinkingStart) tab._thinkingStart = now
      if (tab.metrics) tab.metrics.thinking = true
    }
    return tab
  }

  function markTerminalSeen(tab) {
    if (!tab) return tab
    setRuntimeState(tab, STATES.TERMINAL_SEEN)
    tab.thinking = false
    tab._awaitingDone = true
    tab._thinkingStart = null
    tab.currentAssistantId = null
    if (tab.metrics) tab.metrics.thinking = false
    return tab
  }

  function markDone(tab, { cliSessionId, filePath, reason = 'completed' } = {}) {
    if (!tab) return tab
    if (cliSessionId !== undefined) tab.cliSessionId = cliSessionId
    if (filePath !== undefined) tab.filePath = filePath
    setRuntimeState(tab, reason === 'completed' ? STATES.DONE : STATES.FAILED)
    touchRuntimeUpdatedAt(tab)
    clearRuntimeFields(tab)
    return tab
  }

  function markTerminalErrorSeen(tab, _error = null) {
    if (!tab) return tab
    setRuntimeState(tab, STATES.TERMINAL_ERROR_SEEN)
    tab.thinking = false
    tab._awaitingDone = true
    tab.currentAssistantId = null
    if (tab.metrics) tab.metrics.thinking = false
    return tab
  }

  function markAbortRequested(tab) {
    if (!tab) return tab
    setRuntimeState(tab, STATES.ABORT_REQUESTED)
    tab.thinking = false
    tab._awaitingDone = true
    tab._thinkingStart = null
    tab.currentAssistantId = null
    if (tab.metrics) tab.metrics.thinking = false
    return tab
  }

  function markAborted(tab) {
    if (!tab) return tab
    setRuntimeState(tab, STATES.ABORTED)
    clearRuntimeFields(tab)
    return tab
  }

  function applyMetrics(tab, data = {}) {
    if (!tab || !data || typeof data.thinking !== 'boolean') return tab
    const runtimeState = getRuntimeState(tab)
    const nextThinking = data.thinking
    if (shouldSyncThinkingFromMetrics({
      currentThinking: tab.thinking,
      awaitingDone: tab._awaitingDone,
      nextThinking,
      runtimeState,
    })) {
      tab.thinking = nextThinking
    }
    if (tab.metrics) tab.metrics.thinking = Boolean(tab.thinking)
    if (nextThinking && tab.thinking) {
      if (![STATES.TERMINAL_SEEN, STATES.TERMINAL_ERROR_SEEN, STATES.ABORT_REQUESTED].includes(runtimeState)) {
        setRuntimeState(tab, STATES.STREAMING)
        tab._awaitingDone = true
        if (!tab._thinkingStart) tab._thinkingStart = Date.now() - (data.durationMs || 0)
      }
    } else if (!tab.thinking) {
      tab._thinkingStart = null
    }
    return tab
  }

  function mergeScannedChatsPreservingRuntime(existingChats = [], scannedChats = [], { activeChatId = null } = {}) {
    const next = Array.isArray(scannedChats) ? [...scannedChats] : []
    const seen = new Set(next.map(chat => chat?.id).filter(Boolean))
    for (const chat of Array.isArray(existingChats) ? existingChats : []) {
      if (!chat?.id || seen.has(chat.id)) continue
      const isRuntimeLocked = isTurnLocked(chat)
      const isUnboundDraft = chat.id === activeChatId && !isBoundChat(chat)
      const isRestoredUnbound = Boolean(chat._restoredFromPanelState) && !isBoundChat(chat)
      const isRestoredNonResumable = Boolean(chat._restoredFromPanelState) && chat._resumeAllowed === false
      if (isRuntimeLocked || isUnboundDraft || isRestoredUnbound || isRestoredNonResumable) {
        next.push(chat)
        seen.add(chat.id)
      }
    }
    return next
  }

  function buildPersistableChat(chat = {}) {
    const c = { ...chat }
    delete c[runtimeField]
    delete c._restoredFromPanelState
    delete c._chunk
    delete c._messagesLoaded
    c._thinkingStart = c.filePath ? null : (c._thinkingStart || null)
    c._awaitingDone = c.filePath ? false : Boolean(c._awaitingDone)
    c._resumeClaimed = Boolean(c._resumeClaimed)
    c.thinking = false
    c.currentAssistantId = null
    c.draftText = ''
    c.inputHistory = Array.isArray(c.inputHistory) ? c.inputHistory.slice(0, 5) : []
    c.metrics = sanitizePersistedMetrics(c.metrics)
    return c
  }

  return {
    STATES,
    getRuntimeState,
    isTurnLocked,
    claimSessionForSend,
    shouldHydrateHistoryFromDisk,
    shouldSyncThinkingFromMetrics,
    mergeUpdatedAt,
    markTurnStarting,
    restoreActiveRuns,
    markIdle,
    markTurnAccepted,
    markQueued,
    markStreamActivity,
    markTerminalSeen,
    markDone,
    markTerminalErrorSeen,
    markAbortRequested,
    markAborted,
    applyMetrics,
    mergeScannedChatsPreservingRuntime,
    buildPersistableChat,
  }
}

export const sanitizeSessionPersistedMetrics = sanitizePersistedMetrics
