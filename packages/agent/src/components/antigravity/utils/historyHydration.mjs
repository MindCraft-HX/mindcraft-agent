import { createHistoryHydration } from '../../agentCommon/utils/historyHydration.mjs'

const hydration = createHistoryHydration({
  notAcceptedField: '_antigravityNotAccepted',
  croppedNoticeField: '_antigravityHistoryCroppedNotice',
})

export const mergeOlderDiskHistory = hydration.mergeOlderDiskHistory
export const isAntigravityHistoryCropped = hydration.isHistoryCropped
export const capAntigravityHistoryMessages = hydration.capHistoryMessages
export const createHeldAntigravityStream = hydration.createHeldStream
export const composeAntigravityHistoryTail = hydration.composeHistoryTail
export const composeAntigravityHistoryWithPrefix = hydration.composeHistoryWithPrefix
