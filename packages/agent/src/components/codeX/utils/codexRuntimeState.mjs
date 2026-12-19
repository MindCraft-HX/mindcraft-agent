export {
  CODEX_RUNTIME_STATES,
  applyCodexMetrics,
  buildPersistableCodexChat,
  claimCodexSessionForSend,
  isCodexTurnLocked,
  markCodexAborted,
  markCodexAbortRequested,
  markCodexDone,
  markCodexIdle,
  markCodexQueued,
  markCodexStreamActivity,
  markCodexTerminalErrorSeen,
  markCodexTerminalSeen,
  markCodexTurnAccepted,
  markCodexTurnStarting,
  mergeCodexUpdatedAt,
  mergeScannedCodexChats,
  mergeScannedChatsPreservingRuntime,
  restoreCodexActiveRuns,
  sanitizeCodexPersistedMetrics,
  shouldHydrateHistoryFromDisk,
  shouldSyncThinkingFromMetrics,
} from './sessionLifecycle.mjs'

/** 扫描重建 chat 时继承用户在面板里改过的标题（与其余三家同一规则）。 */
export function inheritCodexUserTitles(scannedChats = [], existingChats = []) {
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
