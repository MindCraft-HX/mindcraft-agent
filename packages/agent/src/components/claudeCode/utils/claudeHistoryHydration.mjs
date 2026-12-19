import { createHistoryHydration } from '../../agentCommon/utils/historyHydration.mjs'

const hydration = createHistoryHydration({
  notAcceptedField: '_claudeNotAccepted',
  croppedNoticeField: '_claudeHistoryCroppedNotice',
})

export const mergeOlderDiskHistory = hydration.mergeOlderDiskHistory
export const isClaudeHistoryCropped = hydration.isHistoryCropped
export const capClaudeHistoryMessages = hydration.capHistoryMessages
export const createHeldClaudeStream = hydration.createHeldStream
export const composeClaudeHistoryTail = hydration.composeHistoryTail
export const composeClaudeHistoryWithPrefix = hydration.composeHistoryWithPrefix
