import { createHistoryHydration } from '../../agentCommon/utils/historyHydration.mjs'

const hydration = createHistoryHydration({
  notAcceptedField: '_codexNotAccepted',
  croppedNoticeField: '_codexHistoryCroppedNotice',
})

export const mergeOlderDiskHistory = hydration.mergeOlderDiskHistory
export const isCodexHistoryCropped = hydration.isHistoryCropped
export const capCodexHistoryMessages = hydration.capHistoryMessages
export const createHeldCodexStream = hydration.createHeldStream
export const composeCodexHistoryTail = hydration.composeHistoryTail
export const composeCodexHistoryWithPrefix = hydration.composeHistoryWithPrefix
