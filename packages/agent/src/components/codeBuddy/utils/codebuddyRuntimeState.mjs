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

export const sanitizeCodebuddyPersistedMetrics = sanitizeSessionPersistedMetrics

export function buildPersistableCodebuddyChat(chat = {}) {
  return lifecycle.buildPersistableChat(chat)
}
