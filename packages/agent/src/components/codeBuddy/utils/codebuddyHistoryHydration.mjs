import { createHistoryHydration } from '../../agentCommon/utils/historyHydration.mjs'

// Compatibility adapter: retain the existing WorkBuddy export names and UI markers.
const hydration = createHistoryHydration({
  notAcceptedField: '_codebuddyNotAccepted',
  croppedNoticeField: '_codebuddyHistoryCroppedNotice',
})

export const mergeOlderDiskHistory = hydration.mergeOlderDiskHistory
export const isCodebuddyHistoryCropped = hydration.isHistoryCropped
export const isCodebuddyHistoryCroppedNotice = hydration.isHistoryCroppedNotice
export const capCodebuddyHistoryMessages = hydration.capHistoryMessages
export const createHeldCodebuddyStream = hydration.createHeldStream
export const composeCodebuddyHistoryTail = hydration.composeHistoryTail
export const composeCodebuddyHistoryWithPrefix = hydration.composeHistoryWithPrefix
