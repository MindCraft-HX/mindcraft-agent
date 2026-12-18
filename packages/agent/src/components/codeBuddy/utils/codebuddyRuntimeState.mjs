import {
  createSessionLifecycle,
  SESSION_RUNTIME_STATES,
  sanitizeSessionPersistedMetrics,
} from '../../agentCommon/utils/sessionRuntimeState.mjs'

/**
 * CodeBuddy session 生命周期薄壳。
 *
 * 与 codeX sessionLifecycle.mjs 同构：turn 状态机逻辑在
 * agentCommon/utils/sessionRuntimeState.mjs（P2 批次 B 参数化上提），
 * 本文件仅按 CodeBuddy 的 RUNTIME_FIELD 命名实例化。
 */

export const CODEBUDDY_RUNTIME_STATES = SESSION_RUNTIME_STATES

const RUNTIME_FIELD = '_codebuddyRuntimeState'
const lifecycle = createSessionLifecycle({ runtimeField: RUNTIME_FIELD })

export const mergeCodebuddyUpdatedAt = lifecycle.mergeUpdatedAt

export function isCodebuddyTurnLocked(tab = {}) {
  return lifecycle.isTurnLocked(tab)
}

export const claimCodebuddySessionForSend = lifecycle.claimSessionForSend

export const shouldHydrateHistoryFromDisk = lifecycle.shouldHydrateHistoryFromDisk

export const shouldSyncThinkingFromMetrics = lifecycle.shouldSyncThinkingFromMetrics

export function markCodebuddyTurnStarting(tab, now = Date.now()) {
  return lifecycle.markTurnStarting(tab, now)
}

export const restoreCodebuddyActiveRuns = lifecycle.restoreActiveRuns

export function markCodebuddyIdle(tab) {
  return lifecycle.markIdle(tab)
}

export function markCodebuddyTurnAccepted(tab, metricsDefaults = {}) {
  return lifecycle.markTurnAccepted(tab, metricsDefaults)
}

export function markCodebuddyQueued(tab, { messageId = null, text = null } = {}) {
  return lifecycle.markQueued(tab, { messageId, text })
}

export function markCodebuddyStreamActivity(tab, msg = null, now = Date.now()) {
  return lifecycle.markStreamActivity(tab, msg, now)
}

export function markCodebuddyTerminalSeen(tab) {
  return lifecycle.markTerminalSeen(tab)
}

export function markCodebuddyDone(tab, { cliSessionId, filePath, reason = 'completed' } = {}) {
  return lifecycle.markDone(tab, { cliSessionId, filePath, reason })
}

export function markCodebuddyTerminalErrorSeen(tab, error = null) {
  return lifecycle.markTerminalErrorSeen(tab, error)
}

export function markCodebuddyAbortRequested(tab) {
  return lifecycle.markAbortRequested(tab)
}

export function markCodebuddyAborted(tab) {
  return lifecycle.markAborted(tab)
}

export function applyCodebuddyMetrics(tab, data = {}) {
  return lifecycle.applyMetrics(tab, data)
}

export const mergeScannedChatsPreservingRuntime = lifecycle.mergeScannedChatsPreservingRuntime

/**
 * 扫描重建侧栏时继承用户改名（上线前审查 C3）。
 *
 * codebuddy 会话通常没有登记表记录，RENAME_SESSION 查不到记录时名字只落在面板
 * 状态（chat.name / _userRenamed / titleSource）。refreshProjectSessionsInBackground
 * 复用既有 chat 对象所以天然保留；loadProjectChatsFromScan（选目录 / 控制台跳转）
 * 会用扫描结果重建 chat 对象——这里按 cliSessionId 把用户改名带到新对象上。
 * 返回新数组；命中的 chat 返回带用户标题的副本，其余保持原引用。
 */
export function inheritCodebuddyUserTitles(scannedChats = [], existingChats = []) {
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

export const sanitizeCodebuddyPersistedMetrics = sanitizeSessionPersistedMetrics

export function buildPersistableCodebuddyChat(chat = {}) {
  const persisted = {
    ...lifecycle.buildPersistableChat(chat),
    // CodeBuddy 懒加载进度：未接上的旧历史不能因重启就被误标为已加载
    _messagesLoaded: Boolean(chat._messagesLoaded),
  }
  // `/` 命令清单每次都从 CLI 启动消息重新读取，不落盘。
  delete persisted._slashCommands
  return persisted
}
