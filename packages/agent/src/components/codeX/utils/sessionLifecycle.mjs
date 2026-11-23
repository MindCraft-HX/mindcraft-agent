import {
  createSessionLifecycle,
  SESSION_RUNTIME_STATES,
  sanitizeSessionPersistedMetrics,
} from '../../agentCommon/utils/sessionRuntimeState.mjs'

/**
 * CodeX session 生命周期薄壳（P2 批次 B 起逻辑上提到
 * agentCommon/utils/sessionRuntimeState.mjs 通用工厂；本文件仅按
 * CodeX 的 RUNTIME_FIELD 命名实例化，导出签名与行为保持不变）。
 */

export const CODEX_RUNTIME_STATES = SESSION_RUNTIME_STATES

const RUNTIME_FIELD = '_codexRuntimeState'
const lifecycle = createSessionLifecycle({ runtimeField: RUNTIME_FIELD })

export const mergeCodexUpdatedAt = lifecycle.mergeUpdatedAt

export function isCodexTurnLocked(tab = {}) {
  return lifecycle.isTurnLocked(tab)
}

export const claimCodexSessionForSend = lifecycle.claimSessionForSend

export const shouldHydrateHistoryFromDisk = lifecycle.shouldHydrateHistoryFromDisk

export const shouldSyncThinkingFromMetrics = lifecycle.shouldSyncThinkingFromMetrics

export function markCodexTurnStarting(tab, now = Date.now()) {
  return lifecycle.markTurnStarting(tab, now)
}

export const restoreCodexActiveRuns = lifecycle.restoreActiveRuns

export function markCodexIdle(tab) {
  return lifecycle.markIdle(tab)
}

export function markCodexTurnAccepted(tab, metricsDefaults = {}) {
  return lifecycle.markTurnAccepted(tab, metricsDefaults)
}

export function markCodexQueued(tab, { messageId = null, text = null } = {}) {
  return lifecycle.markQueued(tab, { messageId, text })
}

export function markCodexStreamActivity(tab, msg = null, now = Date.now()) {
  return lifecycle.markStreamActivity(tab, msg, now)
}

export function markCodexTerminalSeen(tab) {
  return lifecycle.markTerminalSeen(tab)
}

export function markCodexDone(tab, { cliSessionId, filePath, reason = 'completed' } = {}) {
  return lifecycle.markDone(tab, { cliSessionId, filePath, reason })
}

export function markCodexTerminalErrorSeen(tab, error = null) {
  return lifecycle.markTerminalErrorSeen(tab, error)
}

export function markCodexAbortRequested(tab) {
  return lifecycle.markAbortRequested(tab)
}

export function markCodexAborted(tab) {
  return lifecycle.markAborted(tab)
}

export function applyCodexMetrics(tab, data = {}) {
  return lifecycle.applyMetrics(tab, data)
}

export const mergeScannedChatsPreservingRuntime = lifecycle.mergeScannedChatsPreservingRuntime

export const mergeScannedCodexChats = lifecycle.mergeScannedChatsPreservingRuntime

export const sanitizeCodexPersistedMetrics = sanitizeSessionPersistedMetrics

export function buildPersistableCodexChat(chat = {}) {
  return lifecycle.buildPersistableChat(chat)
}
