import { sanitizePersistedMetrics } from './persistedMetrics.mjs'

function trimSessionText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeSessionPath(value) {
  return typeof value === 'string' ? value.replace(/\\/g, '/').trim().toLowerCase() : ''
}

function sessionTimeValue(value) {
  if (!value) return 0
  const time = new Date(value).getTime()
  return Number.isFinite(time) ? time : 0
}

/**
 * 同一会话 key 的形态变体：覆盖各 provider 会话前缀
 * （codex-session- / antigravity-session- / codebuddy-session- / session-）
 * 与编排 chatKey 前缀（session-orch-*）嵌套后的等价形态。
 */
export function getSessionKeyVariants(rawKey) {
  const variants = []
  let key = trimSessionText(rawKey)
  if (!key) return variants
  const add = (value) => { if (value && !variants.includes(value)) variants.push(value) }
  add(key)
  for (let guard = 0; guard < 8; guard++) {
    let next = ''
    if (key.startsWith('session-')) {
      next = key.slice('session-'.length)
    } else {
      const prefixed = key.match(/^[a-z0-9][a-z0-9_-]*?-session-(.+)$/i)
      if (prefixed) next = prefixed[1]
    }
    if (!next || next === key) break
    key = next
    add(key)
  }
  return variants
}

/**
 * 编排物化/扫描回退时 cliSessionId 可能暂时写成 chatKey（或生成的 session-orch-*），
 * 它不是真实 CLI 线程 ID。规范前缀 + 真实 CLI id（如 codex-session-<uuid>）不算占位。
 */
export function isPlaceholderSessionCliId(chat = {}) {
  const cli = trimSessionText(chat.cliSessionId)
  if (!cli) return true
  const sessionId = trimSessionText(chat.sessionId)
  if (!sessionId) return false
  if (cli === sessionId) return true
  const sessionVariants = getSessionKeyVariants(sessionId)
  const looksOrchestrated = sessionVariants.some(
    variant => variant.startsWith('session-orch-') || variant.startsWith('orch-'),
  )
  if (!looksOrchestrated) return false
  const cliVariants = getSessionKeyVariants(cli)
  return cliVariants.some(variant => sessionVariants.includes(variant))
}

/** 同一会话身份的合并键：sessionId/chatKey 形态变体、id 派生、真实 cliSessionId、transcript 路径。 */
export function getSessionChatIdentityKeys(chat = {}) {
  const keys = []
  const add = (key) => { if (key && !keys.includes(key)) keys.push(key) }
  const sessionId = trimSessionText(chat.sessionId)
  for (const variant of getSessionKeyVariants(sessionId)) add(`session:${variant}`)
  const chatKey = trimSessionText(chat.chatKey)
  for (const variant of getSessionKeyVariants(chatKey)) add(`session:${variant}`)
  const id = trimSessionText(chat.id)
  if (id) {
    add(`id:${id}`)
    if (id.startsWith('chat-')) {
      for (const variant of getSessionKeyVariants(id.slice('chat-'.length))) add(`session:${variant}`)
    }
  }
  const cliSessionId = trimSessionText(chat.cliSessionId)
  if (cliSessionId && !isPlaceholderSessionCliId(chat)) add(`sid:${cliSessionId}`)
  const expected = trimSessionText(chat._expectedCliSessionId)
  if (expected) add(`sid:${expected}`)
  const filePath = normalizeSessionPath(chat.filePath)
  if (filePath) add(`path:${filePath}`)
  return keys
}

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

  function hasActiveRuntimeState(chat = {}) {
    const state = chat?.[runtimeField]
    return Boolean(state) && state !== STATES.IDLE
  }

  function mergeChatMetadata(target, other) {
    if (!target || !other || target === other) return target
    if (isPlaceholderSessionCliId(target) && other.cliSessionId && !isPlaceholderSessionCliId(other)) {
      target.cliSessionId = other.cliSessionId
    } else if (!target.cliSessionId && other.cliSessionId) {
      target.cliSessionId = other.cliSessionId
    }
    if (!target.filePath && other.filePath) target.filePath = other.filePath
    if (!target.cwd && other.cwd) target.cwd = other.cwd
    if (!target.createdAt && other.createdAt) target.createdAt = other.createdAt
    if (!target.model && other.model) target.model = other.model
    if (!target.effort && other.effort) target.effort = other.effort
    if (!target.reasoningEffort && other.reasoningEffort) target.reasoningEffort = other.reasoningEffort
    if (!target.runMode && other.runMode) target.runMode = other.runMode
    if (target._resumeAllowed === undefined && other._resumeAllowed !== undefined) {
      target._resumeAllowed = other._resumeAllowed
    }
    target.updatedAt = mergeUpdatedAt(target.updatedAt, other.updatedAt)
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

  function copyChatRuntimeState(target, source) {
    if (!target || !source || target === source) return
    if (!target[runtimeField] && source[runtimeField]) target[runtimeField] = source[runtimeField]
    if (source.thinking && !target.thinking) {
      target.thinking = true
      target._awaitingDone = true
      if (target.metrics && source.metrics?.thinking) target.metrics.thinking = true
    }
    if (!target._thinkingStart && source._thinkingStart) target._thinkingStart = source._thinkingStart
    if (!target._awaitingDone && source._awaitingDone) target._awaitingDone = source._awaitingDone
    if (!target.currentAssistantId && source.currentAssistantId) target.currentAssistantId = source.currentAssistantId
    if ((!Array.isArray(target.messages) || target.messages.length === 0)
      && Array.isArray(source.messages) && source.messages.length > 0) {
      target.messages = source.messages
    }
    if (!target.metrics && source.metrics) target.metrics = source.metrics
    if (target._messagesLoaded === undefined && source._messagesLoaded !== undefined) {
      target._messagesLoaded = source._messagesLoaded
    }
    if (!target._sessionCapabilities && source._sessionCapabilities) {
      target._sessionCapabilities = source._sessionCapabilities
    }
    if ((!Array.isArray(target.inputHistory) || target.inputHistory.length === 0)
      && Array.isArray(source.inputHistory) && source.inputHistory.length > 0) {
      target.inputHistory = source.inputHistory
    }
  }

  function isOrchestratedSessionChat(chat = {}) {
    return getSessionKeyVariants(chat.sessionId).some(
      variant => variant.startsWith('session-orch-') || variant.startsWith('orch-'),
    )
  }

  function shouldPreferIncomingChat(current, incoming, activeChatId) {
    if (!current) return true
    if (!incoming || current === incoming) return false
    const currentActive = Boolean(activeChatId) && current.id === activeChatId
    const incomingActive = Boolean(activeChatId) && incoming.id === activeChatId
    if (incomingActive !== currentActive) return incomingActive
    const currentLocked = isTurnLocked(current)
    const incomingLocked = isTurnLocked(incoming)
    if (incomingLocked !== currentLocked) return incomingLocked
    const currentRuntime = hasActiveRuntimeState(current)
    const incomingRuntime = hasActiveRuntimeState(incoming)
    if (incomingRuntime !== currentRuntime) return incomingRuntime
    const currentMessages = Array.isArray(current.messages) ? current.messages.length : 0
    const incomingMessages = Array.isArray(incoming.messages) ? incoming.messages.length : 0
    if (incomingMessages !== currentMessages) return incomingMessages > currentMessages
    const currentRealBinding = Boolean(current.cliSessionId) && !isPlaceholderSessionCliId(current)
    const incomingRealBinding = Boolean(incoming.cliSessionId) && !isPlaceholderSessionCliId(incoming)
    if (incomingRealBinding !== currentRealBinding) return incomingRealBinding
    // 编排会话的 sessionId 是主进程 runtime/ensure 的 chatKey，刷新/重启后优先保留，
    // 避免扫描摘要（裸 cliSessionId）覆盖后编排再派发时找不到同一 chat。
    const currentOrchestrated = isOrchestratedSessionChat(current)
    const incomingOrchestrated = isOrchestratedSessionChat(incoming)
    if (incomingOrchestrated !== currentOrchestrated) return incomingOrchestrated
    const currentTime = sessionTimeValue(current.updatedAt)
    const incomingTime = sessionTimeValue(incoming.updatedAt)
    if (incomingTime !== currentTime) return incomingTime > currentTime
    // 同分时保留后处理项（refresh 路径里是既有运行态 chat 对象）。
    return true
  }

  function restoreActiveRuns(chats = [], activeRuns = []) {
    const tabsByKey = new Map()
    for (const tab of Array.isArray(chats) ? chats : []) {
      if (!tab) continue
      for (const key of getSessionChatIdentityKeys(tab)) {
        if (!key.startsWith('session:') && !key.startsWith('sid:')) continue
        if (!tabsByKey.has(key)) tabsByKey.set(key, tab)
      }
    }
    const findTab = (chatKey, runCliSessionId) => {
      const key = trimSessionText(chatKey)
      if (key) {
        for (const variant of getSessionKeyVariants(key)) {
          const tab = tabsByKey.get(`session:${variant}`)
          if (tab) return tab
        }
        const bySid = tabsByKey.get(`sid:${key}`)
        if (bySid) return bySid
      }
      const cli = trimSessionText(runCliSessionId)
      if (cli) {
        const byRunSid = tabsByKey.get(`sid:${cli}`)
        if (byRunSid) return byRunSid
        for (const variant of getSessionKeyVariants(cli)) {
          const tab = tabsByKey.get(`session:${variant}`)
          if (tab) return tab
        }
      }
      return null
    }
    let restored = 0
    for (const run of Array.isArray(activeRuns) ? activeRuns : []) {
      const tab = findTab(run?.chatKey, run?.cliSessionId)
      if (!tab) continue
      if (tab.thinking) {
        if (run.cliSessionId && isPlaceholderSessionCliId(tab)) tab.cliSessionId = run.cliSessionId
        restored += 1
        continue
      }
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

  function shouldKeepExistingChat(chat, { activeChatId = null } = {}) {
    if (!chat?.id) return false
    if (isTurnLocked(chat)) return true
    if (chat.id === activeChatId && !isBoundChat(chat)) return true
    if (chat._restoredFromPanelState && !isBoundChat(chat)) return true
    if (chat._restoredFromPanelState && chat._resumeAllowed === false) return true
    return false
  }

  /**
   * 扫描结果与已加载会话按“同一会话身份”合并（而非只按 id）：
   * - 同一会话（chatKey/sessionId 形态变体、真实 cliSessionId、transcript 路径）只保留一行；
   * - 保留运行中的 chat 对象（thinking / 消息 / 流式引用 / runtimeField），
   *   把扫描摘要的时间、大小、标题、路径与真实 cliSessionId 合并进去；
   * - 不再被扫描命中的会话按既有规则保留运行中 / 草稿 / 不可恢复的本地会话。
   */
  function mergeScannedChatsPreservingRuntime(existingChats = [], scannedChats = [], { activeChatId = null } = {}) {
    const output = []
    const indexByKey = new Map()
    const put = (chat) => {
      if (!chat?.id) return
      const keys = getSessionChatIdentityKeys(chat)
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
          const incomingWins = shouldPreferIncomingChat(current, chat, activeChatId)
          const winner = incomingWins ? chat : current
          const loser = incomingWins ? current : chat
          mergeChatMetadata(winner, loser)
          copyChatRuntimeState(winner, loser)
          output[index] = winner
          for (const key of [...getSessionChatIdentityKeys(winner), ...getSessionChatIdentityKeys(loser)]) {
            indexByKey.set(key, index)
          }
          return
        }
      }
      for (const key of keys) indexByKey.set(key, index)
    }
    for (const chat of Array.isArray(scannedChats) ? scannedChats : []) put(chat)
    for (const chat of Array.isArray(existingChats) ? existingChats : []) {
      if (!chat?.id) continue
      const matched = getSessionChatIdentityKeys(chat).some(key => indexByKey.has(key))
      if (matched) {
        put(chat)
        continue
      }
      if (shouldKeepExistingChat(chat, { activeChatId })) put(chat)
    }
    return output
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
