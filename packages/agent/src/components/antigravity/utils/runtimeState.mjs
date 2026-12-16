import {
  createSessionLifecycle,
  sanitizeSessionPersistedMetrics,
} from '../../agentCommon/utils/sessionRuntimeState.mjs'

const lifecycle = createSessionLifecycle({ runtimeField: '_antigravityRuntimeState' })

export const mergeAntigravityUpdatedAt = lifecycle.mergeUpdatedAt
export const isAntigravityTurnLocked = lifecycle.isTurnLocked
export const restoreAntigravityActiveRuns = lifecycle.restoreActiveRuns
export const mergeScannedChatsPreservingRuntime = lifecycle.mergeScannedChatsPreservingRuntime
export const sanitizeAntigravityPersistedMetrics = sanitizeSessionPersistedMetrics

export function markAntigravityTurnStarting(tab, now = Date.now()) {
  return lifecycle.markTurnStarting(tab, now)
}
export function markAntigravityIdle(tab) { return lifecycle.markIdle(tab) }
export function markAntigravityTurnAccepted(tab, metrics = {}) {
  return lifecycle.markTurnAccepted(tab, metrics)
}
export function markAntigravityQueued(tab, value = {}) { return lifecycle.markQueued(tab, value) }
export function markAntigravityStreamActivity(tab, msg = null, now = Date.now()) {
  return lifecycle.markStreamActivity(tab, msg, now)
}
export function markAntigravityTerminalSeen(tab) { return lifecycle.markTerminalSeen(tab) }
export function markAntigravityDone(tab, binding = {}) { return lifecycle.markDone(tab, binding) }
export function markAntigravityTerminalErrorSeen(tab, error = null) {
  return lifecycle.markTerminalErrorSeen(tab, error)
}
export function markAntigravityAbortRequested(tab) { return lifecycle.markAbortRequested(tab) }
export function applyAntigravityMetrics(tab, data = {}) { return lifecycle.applyMetrics(tab, data) }

export function inheritAntigravityUserTitles(scannedChats = [], existingChats = []) {
  const titles = new Map()
  for (const chat of Array.isArray(existingChats) ? existingChats : []) {
    const id = String(chat?.cliSessionId || '')
    if (id && (chat?._userRenamed || chat?.titleSource === 'user') && chat?.name) {
      titles.set(id, chat.name)
    }
  }
  return (Array.isArray(scannedChats) ? scannedChats : []).map(chat => {
    const title = titles.get(String(chat?.cliSessionId || ''))
    if (!title || chat?._userRenamed || chat?.titleSource === 'user') return chat
    return { ...chat, name: title, _userRenamed: true, titleSource: 'user' }
  })
}

export function buildPersistableAntigravityChat(chat = {}) {
  const persisted = {
    ...lifecycle.buildPersistableChat(chat),
    _messagesLoaded: Boolean(chat._messagesLoaded),
  }
  // ACP 模型、模式和档位必须每次从 session/new / session/load 重新读取，不能恢复旧清单。
  delete persisted._sessionCapabilities
  return persisted
}
