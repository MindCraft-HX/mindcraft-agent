import { createCliAgentPanelProfile } from '../agentCommon/components/cliAgentPanelProfile.mjs'
import { isVisibleUserMessage } from '../agentCommon/utils/visibleUserMessages.mjs'
import { stripSystemContextTags } from '../agentCommon/utils/helpers.js'
import { useCodebuddyAgentStream } from './composables/useCodebuddyAgentStream.js'
import { useCodebuddyTabs } from './composables/useCodebuddyTabs.js'
import { useCodebuddyHistory } from './composables/useCodebuddyHistory.js'
import { codebuddyEventsToMessages } from './utils/codebuddyHistoryEvents.mjs'
import { resolveCodebuddySendRejection } from './utils/sendRejectionModel.mjs'
import {
  applyCodebuddyMetrics,
  inheritCodebuddyUserTitles,
  isCodebuddyTurnLocked,
  markCodebuddyAbortRequested,
  markCodebuddyIdle,
  markCodebuddyQueued,
  markCodebuddyTurnAccepted,
  markCodebuddyTurnStarting,
  mergeCodebuddyUpdatedAt,
  mergeScannedChatsPreservingRuntime,
  restoreCodebuddyActiveRuns,
  sanitizeCodebuddyPersistedMetrics,
} from './utils/codebuddyRuntimeState.mjs'
import {
  capCodebuddyHistoryMessages,
  composeCodebuddyHistoryTail,
  composeCodebuddyHistoryWithPrefix,
  createHeldCodebuddyStream,
  isCodebuddyHistoryCropped,
  mergeOlderDiskHistory,
} from './utils/codebuddyHistoryHydration.mjs'

function filterMessages(messages) {
  return (Array.isArray(messages) ? messages : []).filter(message => {
    if (message?.type === 'system' && message?.subtype === 'init') return false
    if (message?.role === 'system' || message?.type === 'system') {
      const text = typeof message?.text === 'string' ? message.text : ''
      if (!stripSystemContextTags(text)) return false
    }
    if (message?.role === 'user') {
      if (typeof message?.text === 'string' && message.text) {
        message.text = stripSystemContextTags(message.text)
      }
      const text = typeof message?.text === 'string' ? message.text.trim() : ''
      const hasAttachment = Array.isArray(message?.content) && message.content.some(block => (
        (block?.type === 'image' && block.source) || (block?.type === 'file' && block.source)
      ))
      if (!text && !hasAttachment) return false
      if (!isVisibleUserMessage(message)) return false
    }
    return true
  })
}

export const codeBuddyPanelProfile = createCliAgentPanelProfile({
  provider: 'codebuddy',
  agentKey: 'codeBuddy',
  title: 'WorkBuddy',
  sessionPrefix: 'codebuddy-session-',
  runtimeField: '_codebuddyRuntimeState',
  logTag: 'codebuddy',
  iconClass: 'agent-icon-workbuddy',
  ipc: {
    getModel: 'codebuddyGetModel',
    agentQuery: 'codebuddyAgentQuery',
    agentAbort: 'codebuddyAgentAbort',
    selectDirectory: 'codebuddySelectDirectory',
    scanSessions: 'codebuddyScanSessions',
    getSession: 'codebuddyGetSession',
    deleteSession: 'codebuddyDeleteSession',
    renameSession: 'codebuddyRenameSession',
    getActiveRuns: 'codebuddyGetActiveRuns',
    onAgentMessage: 'onCodebuddyAgentMessage',
    onAgentDone: 'onCodebuddyAgentDone',
    onAgentMetrics: 'onCodebuddyAgentMetrics',
    onOrchestrateEnsureSession: 'onCodebuddyOrchestrateEnsureSession',
    offAgentListeners: 'offCodebuddyAgentListeners',
  },
  query: {
    runModeField: 'permissionMode',
    payloadLabel: 'codebuddyAgentQuery',
  },
  runModes: [
    { id: 'readonly', labelKey: 'agent.runModeReadonly', queryValue: 'readonly' },
    { id: 'auto', labelKey: 'agent.runModeAuto', queryValue: 'auto' },
  ],
  defaultRunMode: 'readonly',
  // Verified against the current CLI transport: it exposes permission modes,
  // but no renderer-selectable reasoning/effort option.
  effort: { source: 'none', options: [] },
  capabilities: {
    images: true,
    approvals: false,
    plan: false,
    thought: true,
    orchestration: true,
    defaultModel: true,
    git: true,
    compact: false,
  },
  i18n: {
    sendPlaceholder: 'agent.sendMsgCodebuddy',
    autoCompactDesc: 'agent.codebuddyAutoCompactDesc',
    autoCompacting: 'agent.codebuddyAutoCompacting',
    historyTailOnly: 'agent.codebuddyHistoryTailOnly',
    historyLoadFailed: 'agent.codebuddyHistoryLoadFailed',
    persistFailed: 'agent.codebuddyPersistFailed',
    deleteConfirm: 'agent.codebuddyDeleteConfirm',
    deleteFailed: 'agent.codebuddyDeleteFailed',
    queuedWithAttachments: 'agent.codebuddyQueuedWithAttachments',
    queued: 'agent.codebuddyQueued',
    busy: 'agent.codebuddyBusy',
    sendRejected: 'agent.codebuddySendRejected',
    execError: 'agent.codebuddyExecError',
  },
  navigation: {
    jumpTargets: { claude: 'claudeCode', codex: 'codex' },
  },
  composables: {
    stream: useCodebuddyAgentStream,
    tabs: useCodebuddyTabs,
    history: useCodebuddyHistory,
  },
  runtime: {
    applyMetrics: applyCodebuddyMetrics,
    inheritUserTitles: inheritCodebuddyUserTitles,
    isTurnLocked: isCodebuddyTurnLocked,
    markAbortRequested: markCodebuddyAbortRequested,
    markIdle: markCodebuddyIdle,
    markQueued: markCodebuddyQueued,
    markTurnAccepted: markCodebuddyTurnAccepted,
    markTurnStarting: markCodebuddyTurnStarting,
    mergeUpdatedAt: mergeCodebuddyUpdatedAt,
    mergeScannedChatsPreservingRuntime,
    restoreActiveRuns: restoreCodebuddyActiveRuns,
    sanitizePersistedMetrics: sanitizeCodebuddyPersistedMetrics,
  },
  history: {
    eventsToMessages: codebuddyEventsToMessages,
    capMessages: capCodebuddyHistoryMessages,
    composeTail: composeCodebuddyHistoryTail,
    composeWithPrefix: composeCodebuddyHistoryWithPrefix,
    createHeldStream: createHeldCodebuddyStream,
    isCropped: isCodebuddyHistoryCropped,
    mergeOlder: mergeOlderDiskHistory,
    filterMessages,
    notAcceptedField: '_codebuddyNotAccepted',
    croppedNoticeField: '_codebuddyHistoryCroppedNotice',
    maxMessages: 60,
    pageSize: 60,
  },
  resolveSendRejection: resolveCodebuddySendRejection,
  settings: {
    environment: {
      resultKey: 'codebuddy',
      cliName: 'CodeBuddy CLI',
      supportsInstall: true,
      supportsUpdates: true,
      ipc: {
        checkEnvironment: 'codebuddyCheckEnvironment',
        getExecutablePath: 'codebuddyGetExecutablePath',
        setExecutablePath: 'codebuddySetExecutablePath',
        browseExecutable: 'codebuddyBrowseExecutable',
        installCli: 'codebuddyInstallCli',
        checkLatestVersion: 'codebuddyCheckLatestVersion',
        openExternal: 'openExternalWindow',
      },
      i18n: {
        cliCheck: 'settings.codebuddyCheck',
        manualPath: 'settings.codebuddyManualPath',
        note: 'agent.cbCliNameNote',
        installSuccess: 'settings.codebuddyInstallSuccess',
        installSuccessRefresh: 'settings.codebuddyInstallSuccessRefresh',
        newVersionMessage: 'settings.codebuddyNewVersionMsg',
        updatedTo: 'settings.codebuddyUpdatedTo',
        updateCompleteRefresh: 'settings.codebuddyUpdateCompleteRefresh',
        installFirst: 'agent.cbInstallFirst',
      },
    },
  },
})

export default codeBuddyPanelProfile
