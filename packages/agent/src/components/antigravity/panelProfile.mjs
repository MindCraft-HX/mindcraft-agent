import { createCliAgentPanelProfile } from '../agentCommon/components/cliAgentPanelProfile.mjs'
import { isVisibleUserMessage } from '../agentCommon/utils/visibleUserMessages.mjs'
import { stripSystemContextTags } from '../agentCommon/utils/helpers.js'
import { normalizeSlashCommands } from '../agentCommon/utils/composerAssist.mjs'
import { useAntigravityAgentStream } from './composables/useAntigravityAgentStream.js'
import { useAntigravityTabs } from './composables/useAntigravityTabs.js'
import { useAntigravityHistory } from './composables/useAntigravityHistory.js'
import { antigravityEventsToMessages } from './utils/historyEvents.mjs'
import { applyAcpRuntimeCapabilities, getAcpRuntimeSelectors } from './utils/acpRuntime.mjs'
import { resolveAntigravitySendRejection } from './utils/sendRejectionModel.mjs'
import {
  applyAntigravityMetrics,
  inheritAntigravityUserTitles,
  isAntigravityTurnLocked,
  markAntigravityAbortRequested,
  markAntigravityIdle,
  markAntigravityQueued,
  markAntigravityTurnAccepted,
  markAntigravityTurnStarting,
  mergeAntigravityUpdatedAt,
  mergeScannedChatsPreservingRuntime,
  restoreAntigravityActiveRuns,
  sanitizeAntigravityPersistedMetrics,
} from './utils/runtimeState.mjs'
import {
  capAntigravityHistoryMessages,
  composeAntigravityHistoryTail,
  composeAntigravityHistoryWithPrefix,
  createHeldAntigravityStream,
  isAntigravityHistoryCropped,
  mergeOlderDiskHistory,
} from './utils/historyHydration.mjs'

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

function runtimeSelectors(tab) {
  return getAcpRuntimeSelectors(tab?._sessionCapabilities)
}

async function updateRuntimeSelection(request, tab) {
  try {
    const result = await request
    if (Array.isArray(result?.configOptions)) {
      applyAcpRuntimeCapabilities(tab, { ...tab?._sessionCapabilities, configOptions: result.configOptions })
    }
    if (result?.ok === false) console.warn('[antigravity] runtime selection rejected:', result.reason || 'unknown')
    return result
  } catch (error) {
    console.warn('[antigravity] runtime selection failed:', error?.message || error)
    return { ok: false, reason: error?.message || String(error) }
  }
}

export const antigravityPanelProfile = createCliAgentPanelProfile({
  provider: 'antigravity',
  agentKey: 'antigravity',
  title: 'Antigravity',
  sessionPrefix: 'antigravity-session-',
  runtimeField: '_antigravityRuntimeState',
  logTag: 'antigravity',
  iconClass: 'agent-icon-antigravity',
  ipc: {
    agentQuery: 'antigravityAgentQuery',
    agentAbort: 'antigravityAgentAbort',
    selectDirectory: 'antigravitySelectDirectory',
    getApiConfig: 'antigravityGetApiConfig',
    getLoginState: 'antigravityGetLoginStatus',
    scanSessions: 'antigravityScanSessions',
    getSession: 'antigravityGetSession',
    deleteSession: 'antigravityDeleteSession',
    getActiveRuns: 'antigravityAgentActiveRuns',
    getSessionCapabilities: 'antigravityGetSessionCapabilities',
    setMode: 'antigravitySetMode',
    setModel: 'antigravitySetModel',
    setConfigOption: 'antigravitySetConfigOption',
    onAgentMessage: 'onAntigravityAgentMessage',
    onAgentDone: 'onAntigravityAgentDone',
    onAgentMetrics: 'onAntigravityAgentMetrics',
    onPermissionRequest: 'onAntigravityPermissionRequest',
    respondPermission: 'antigravityRespondPermission',
    onOrchestrateEnsureSession: 'onAntigravityOrchestrateEnsureSession',
    offAgentListeners: 'offAntigravityAgentListeners',
  },
  query: {
    runModeField: 'runMode',
    effortField: 'thoughtLevel',
    payloadLabel: 'antigravityAgentQuery',
  },
  runModes: [
    { id: 'default', labelKey: 'agent.antigravityRunModeDefault' },
    { id: 'accept-edits', labelKey: 'agent.antigravityRunModeAcceptEdits' },
    { id: 'plan', labelKey: 'agent.antigravityRunModePlan' },
  ],
  defaultRunMode: 'default',
  fallbackModelOptions: [
    { id: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' },
  ],
  fallbackEffortOptions: [
    { id: 'low', labelKey: 'settings.reasoningLow' },
    { id: 'high', labelKey: 'settings.reasoningHigh' },
  ],
  effort: { source: 'acp-runtime', configOption: 'thought_level', modelsOption: 'availableModels' },
  getEffortRuntime({ tab }) {
    return runtimeSelectors(tab).effort
  },
  getModelRuntime({ tab }) {
    return runtimeSelectors(tab).model
  },
  getRunModeRuntime({ tab }) {
    return runtimeSelectors(tab).runMode
  },
  onRunModeChange({ tab, mode, invoke }) {
    return updateRuntimeSelection(invoke('setMode', { sessionId: tab.sessionId, modeId: mode }), tab)
  },
  onModelChange({ tab, model, invoke }) {
    // configOptions.model 使用基名；availableModels 的「基名-档位」只用于推导可用 effort。
    return updateRuntimeSelection(invoke('setConfigOption', {
      sessionId: tab.sessionId, configId: 'model', value: model,
    }), tab)
  },
  onEffortChange({ tab, effort, invoke }) {
    return updateRuntimeSelection(invoke('setConfigOption', {
      sessionId: tab.sessionId, configId: 'thought_level', value: effort,
    }), tab)
  },
  async loadDefaults({ invoke }) {
    return await invoke('getApiConfig') || {}
  },
  // 账号模式的只读登录态（ui-contract §3.2）：主进程用 `agy login --status` 读取，不发起登录。
  // 只有明确返回已登录才算登录；CLI 未安装、读取失败都按未登录。
  async loadLoginState({ invoke }) {
    const status = await invoke('getLoginState')
    return { loggedIn: status?.loggedIn === true }
  },
  // `/` 命令清单只来自 CLI 的报告（available_commands_update，保存在本会话的能力数据里）。
  getSessionSlashCommands({ tab }) {
    return normalizeSlashCommands(tab?._sessionCapabilities?.availableCommands)
  },
  // 新会话在第一条消息之前还没有能力数据：做一次只读探测（临时 ACP 会话，不发提示词）。
  // 是否允许探测（API 渠道模式才探测，账号模式不探测）由共用壳子决定。
  async loadSlashCommands({ cwd, tab, invoke }) {
    const result = await invoke('getSessionCapabilities', {
      cwd,
      sessionId: tab?.sessionId || '',
      cliSessionId: tab?.cliSessionId || '',
    })
    return result?.ok === false ? [] : normalizeSlashCommands(result?.availableCommands)
  },
  capabilities: {
    images: true,
    approvals: true,
    plan: true,
    thought: true,
    orchestration: true,
    defaultModel: true,
    sessionModel: true,
    git: true,
    compact: false,
  },
  i18n: {
    sendPlaceholder: 'agent.antigravitySendPlaceholder',
    autoCompactDesc: 'agent.antigravityAutoCompactDesc',
    autoCompacting: 'agent.antigravityAutoCompacting',
    historyTailOnly: 'agent.antigravityHistoryTailOnly',
    historyLoadFailed: 'agent.antigravityHistoryLoadFailed',
    persistFailed: 'agent.antigravityPersistFailed',
    deleteConfirm: 'agent.antigravityDeleteConfirm',
    deleteFailed: 'agent.antigravityDeleteFailed',
    queuedWithAttachments: 'agent.antigravityQueuedWithAttachments',
    queued: 'agent.antigravityQueued',
    busy: 'agent.antigravityBusy',
    sendRejected: 'agent.antigravitySendRejected',
    execError: 'agent.antigravityExecError',
  },
  navigation: { jumpTargets: { claude: 'claudeCode', codex: 'codex' } },
  composables: {
    stream: useAntigravityAgentStream,
    tabs: useAntigravityTabs,
    history: useAntigravityHistory,
  },
  runtime: {
    applyMetrics: applyAntigravityMetrics,
    inheritUserTitles: inheritAntigravityUserTitles,
    isTurnLocked: isAntigravityTurnLocked,
    markAbortRequested: markAntigravityAbortRequested,
    markIdle: markAntigravityIdle,
    markQueued: markAntigravityQueued,
    markTurnAccepted: markAntigravityTurnAccepted,
    markTurnStarting: markAntigravityTurnStarting,
    mergeUpdatedAt: mergeAntigravityUpdatedAt,
    mergeScannedChatsPreservingRuntime,
    restoreActiveRuns: restoreAntigravityActiveRuns,
    sanitizePersistedMetrics: sanitizeAntigravityPersistedMetrics,
  },
  history: {
    eventsToMessages: antigravityEventsToMessages,
    capMessages: capAntigravityHistoryMessages,
    composeTail: composeAntigravityHistoryTail,
    composeWithPrefix: composeAntigravityHistoryWithPrefix,
    createHeldStream: createHeldAntigravityStream,
    isCropped: isAntigravityHistoryCropped,
    mergeOlder: mergeOlderDiskHistory,
    filterMessages,
    notAcceptedField: '_antigravityNotAccepted',
    croppedNoticeField: '_antigravityHistoryCroppedNotice',
    maxMessages: 60,
    pageSize: 60,
  },
  resolveSendRejection: resolveAntigravitySendRejection,
  settings: {
    environment: {
      resultKey: 'antigravity',
      cliName: 'Antigravity CLI',
      supportsInstall: true,
      supportsUpdates: true,
      requiresNode: false,
      ipc: {
        checkEnvironment: 'antigravityCheckEnvironment',
        getExecutablePath: 'antigravityGetExecutablePath',
        setExecutablePath: 'antigravitySetExecutablePath',
        browseExecutable: 'antigravityBrowseExecutable',
        installCli: 'antigravityInstallCli',
        checkLatestVersion: 'antigravityCheckLatestVersion',
        openExternal: 'openExternalWindow',
      },
      i18n: {
        cliCheck: 'settings.antigravityCheck',
        manualPath: 'settings.antigravityManualPath',
        note: 'agent.antigravityCliNote',
        installSuccess: 'settings.antigravityInstallSuccess',
        installSuccessRefresh: 'settings.antigravityInstallSuccessRefresh',
        newVersionMessage: 'settings.antigravityNewVersionMsg',
        updatedTo: 'settings.antigravityUpdatedTo',
        updateCompleteRefresh: 'settings.antigravityUpdateCompleteRefresh',
        installFirst: 'agent.antigravityInstallFirst',
      },
    },
  },
})

export default antigravityPanelProfile
