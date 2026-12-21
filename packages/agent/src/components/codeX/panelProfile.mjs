import { createCliAgentPanelProfile } from '../agentCommon/components/cliAgentPanelProfile.mjs'
import { migrateSandboxValue } from '../agentCommon/utils/sandboxHelpers.js'
import { codexChannelAdapter } from './utils/channelAdapter.mjs'
import { codexMetricsAdapter } from './utils/codexMetricsAdapter.mjs'
import { resolveCodexSendRejection } from './utils/sendRejectionModel.mjs'
import { normalizeCodexReasoningEffort, supportsCodexMaxUltraReasoningEffort } from './utils/normalizeReasoningEffort.mjs'
import {
  applyCodexMetrics,
  inheritCodexUserTitles,
  isCodexTurnLocked,
  markCodexAbortRequested,
  markCodexIdle,
  markCodexQueued,
  markCodexTurnAccepted,
  markCodexTurnStarting,
  mergeCodexUpdatedAt,
  mergeScannedChatsPreservingRuntime,
  restoreCodexActiveRuns,
  sanitizeCodexPersistedMetrics,
} from './utils/codexRuntimeState.mjs'
import {
  capCodexHistoryMessages,
  composeCodexHistoryTail,
  composeCodexHistoryWithPrefix,
  createHeldCodexStream,
  isCodexHistoryCropped,
  mergeOlderDiskHistory,
} from './utils/codexHistoryHydration.mjs'
import {
  codexEventsToMessages,
  codexFilterMessages,
  loadCodexChatMessages,
} from './utils/codexHistoryMessages.mjs'
import { findLatestActiveUpdatePlan } from './components/messages/tools/updatePlanOverview.mjs'
import { resolvePlanOverviewDismissedState, shouldRenderPlanOverviewForTurn } from './components/messages/tools/currentPlanOverviewState.mjs'
import { CODEX_LOCAL_COMMANDS, dispatchCodexCommand } from './utils/codexCommands.mjs'
import {
  codexRuntime,
  findChatById,
  getActiveProject,
  getActiveTab,
  getCachedCodexSlashCommands,
  loadCodexSlashCommandsFor,
} from './utils/codexPanelRuntime.mjs'
import {
  useCodexShellHistory,
  useCodexShellStream,
  useCodexShellTabs,
} from './shellAdapters.mjs'

const EFFORT_OPTIONS = [
  { id: 'minimal', labelKey: 'slashCmd.effortMinimal' },
  { id: 'low', labelKey: 'slashCmd.effortLow' },
  { id: 'medium', labelKey: 'slashCmd.effortMedium' },
  { id: 'high', labelKey: 'slashCmd.effortHigh' },
  { id: 'xhigh', labelKey: 'slashCmd.effortXHigh' },
]

const GATED_EFFORT_OPTIONS = [
  { id: 'max', labelKey: 'slashCmd.effortMax', minVersion: '0.162.0' },
  { id: 'ultra', labelKey: 'slashCmd.effortUltra', minVersion: '0.162.0' },
]

async function readCodexSafeMode() {
  try {
    if (typeof codexRuntime.loadSafeMode === 'function') {
      await codexRuntime.loadSafeMode()
      return codexRuntime.safeModeEnabled === true
    }
    const mod = await import('electron-conf/renderer')
    const conf = new mod.Conf()
    const value = await conf.get('codexSafeModeEnabled')
    codexRuntime.safeModeEnabled = value === true
  } catch (_) {
    codexRuntime.safeModeEnabled = false
  }
  return codexRuntime.safeModeEnabled
}

function normalizeConfigDefaults(config = {}) {
  return {
    defaultNetworkAccess: config.defaultNetworkAccess !== false,
    defaultWebSearch: ['disabled', 'cached', 'live'].includes(config.defaultWebSearch)
      ? config.defaultWebSearch
      : 'disabled',
    defaultSandboxMode: migrateSandboxValue(config.defaultSandboxMode) || 'danger-full-access',
  }
}

export const codexPanelProfile = createCliAgentPanelProfile({
  provider: 'codex',
  agentKey: 'codex',
  title: 'Codex',
  sessionPrefix: 'codex-session-',
  runtimeField: '_codexRuntimeState',
  logTag: 'codex',
  iconClass: 'mindcraft-flow-win-iconfont icon-mindcraft-codex1',
  ipc: {
    agentQuery: 'codexShellAgentQuery',
    agentAbort: 'codexAgentAbort',
    selectDirectory: 'codexSelectDirectory',
    getApiConfig: 'codexGetApiConfig',
    getCliCapabilities: 'codexGetCliCapabilities',
    getModel: 'codexGetModel',
    getReasoningEffort: 'codexGetReasoningEffort',
    scanSessions: 'codexShellScanSessions',
    getSession: 'codexShellGetSession',
    deleteSession: 'codexDeleteSession',
    renameSession: 'codexRenameSession',
    getActiveRuns: 'codexGetActiveRuns',
    onAgentMessage: 'onCodexAgentMessage',
    onAgentDone: 'onCodexAgentDone',
    onAgentMetrics: 'codexShellOnAgentMetrics',
    onOrchestrateEnsureSession: 'onCodexOrchestrateEnsureSession',
    offAgentListeners: 'offCodexAgentListeners',
    runGitDiff: 'codexRunGitDiff',
    claimCliSession: 'codexClaimCliSession',
    registerCliSessions: 'codexRegisterCliSessions',
    getProviders: 'codexGetPublicProviders',
    setProviders: 'codexSetProviders',
    activateProvider: 'codexActivateProvider',
    probeChannel: 'codexProbeChannel',
    getSessionInstruction: 'getSessionInstruction',
    setSessionInstruction: 'setSessionInstruction',
  },
  query: {
    runModeField: 'sandboxMode',
    effortField: 'effort',
    payloadLabel: 'codexAgentQuery',
  },
  metrics: {
    adapter: codexMetricsAdapter,
  },
  runModes: [],
  defaultRunMode: '',
  toolbar: {
    runMode: false,
    effort: true,
    sessionOptions: true,
  },
  slashPopup: {
    visible: 'always',
    loading: true,
  },
  capabilities: {
    images: true,
    topBar: true,
    sessionInstruction: true,
    thinking: false,
    compact: false,
    sessionModel: false,
    approvals: false,
    plan: true,
    thought: true,
    orchestration: true,
    defaultModel: true,
    git: true,
  },
  entries: {
    plugins: { apiPrefix: 'codexPlugins' },
    skills: { apiPrefix: 'codexSkills', cwdFromActive: true },
    sessionInstruction: { showToggle: true },
  },
  sessionControls: {
    titleKey: 'agent.sessionOptions',
    controls: [
      {
        id: 'networkAccess',
        kind: 'toggle',
        labelKey: 'agent.networkAccess',
        get(ctx) {
          return ctx?.tab?.networkAccessEnabled ?? ctx?.defaults?.defaultNetworkAccess ?? true
        },
        set(ctx, value) {
          if (ctx?.tab) ctx.tab.networkAccessEnabled = !!value
        },
      },
      {
        id: 'sandboxMode',
        kind: 'select',
        labelKey: 'agent.fileAccess',
        options: [
          { id: 'read-only', labelKey: 'settings.sandbox.readOnlyShort' },
          {
            id: 'workspace-write',
            labelKey: 'settings.sandbox.workspaceWriteShort',
            visible: (_ctx, current) => current === 'workspace-write',
          },
          { id: 'danger-full-access', labelKey: 'settings.sandbox.fullAccessShort' },
        ],
        get(ctx) {
          return ctx?.tab?.sandboxMode ?? ctx?.defaults?.defaultSandboxMode ?? 'danger-full-access'
        },
        set(ctx, value) {
          // workspace-write 因单向 stdin 架构无法处理审批，暂不可用
          if (value === 'workspace-write') return false
          if (!migrateSandboxValue(value)) return false
          if (ctx?.tab) ctx.tab.sandboxMode = value
        },
      },
      {
        id: 'webSearchMode',
        kind: 'select',
        labelKey: 'agent.webSearchMode',
        options: [
          { id: 'disabled', labelKey: 'settings.disable' },
          { id: 'cached', labelKey: 'settings.cacheSearch' },
          { id: 'live', labelKey: 'settings.liveSearch' },
        ],
        get(ctx) {
          return ctx?.tab?.webSearchMode ?? ctx?.defaults?.defaultWebSearch ?? 'disabled'
        },
        set(ctx, value) {
          if (!['disabled', 'cached', 'live'].includes(value)) return false
          if (ctx?.tab) ctx.tab.webSearchMode = value
        },
      },
    ],
  },
  commands: {
    local: CODEX_LOCAL_COMMANDS,
    hidden: ['clear'],
    unsupported: [],
    dispatch: dispatchCodexCommand,
  },
  effort: {
    source: 'cli-version',
    options: EFFORT_OPTIONS,
    gatedOptions: GATED_EFFORT_OPTIONS,
    supportsOption: (_option, cliVersion) => supportsCodexMaxUltraReasoningEffort(cliVersion),
    versionHintKey: 'agent.maxUltraVersionHint',
  },
  getEffortRuntime({ defaults } = {}) {
    const cliVersion = String(defaults?.cliVersion || codexRuntime.cliVersion || '')
    return {
      cliVersion,
      // 公共 resolveEffortOptions 的 cli-version 门控从 runtime 上取 supportsOption，
      // 因此这里把它随 cliVersion 一起提供给壳（与 effort.supportsOption 同一实现）。
      supportsOption: (_option, version) => supportsCodexMaxUltraReasoningEffort(version ?? cliVersion),
    }
  },
  async loadDefaults({ invoke } = {}) {
    let config = {}
    try { config = (await invoke?.('getApiConfig')) || {} } catch (_) { config = {} }
    let model = ''
    let effort = ''
    try { model = (await invoke?.('getModel')) || '' } catch (_) {}
    try { effort = (await invoke?.('getReasoningEffort')) || '' } catch (_) {}
    const cliVersion = String(Object.prototype.hasOwnProperty.call(config, 'cliVersion')
      ? (config.cliVersion || '')
      : (codexRuntime.cliVersion || ''))
    const configuredEffort = String(config.effort || config.reasoningEffort || effort || '')
    codexRuntime.cliVersion = cliVersion
    codexRuntime.configuredEffort = configuredEffort
    codexRuntime.configDefaults = normalizeConfigDefaults(config)
    await readCodexSafeMode()
    const normalizedEffort = normalizeCodexReasoningEffort(
      configuredEffort,
      { cliVersion },
    ) || ''
    const defaults = {
      ...config,
      model: String(config.model || model || '').trim(),
      models: Array.isArray(config.models) ? config.models : [],
      modelOptions: Array.isArray(config.modelOptions) ? config.modelOptions : [],
      effort: normalizedEffort,
      thoughtLevel: normalizedEffort,
      authMode: 'apiKey',
      cliVersion,
    }
    codexRuntime.lastDefaults = defaults
    return defaults
  },
  // 首屏 defaults 不等待 CLI 子进程；版本和能力后台返回后只更新门控字段，
  // 不重读或覆盖激活渠道、模型、sandbox 等配置。版本未知时 max/ultra 保守回退。
  async loadDeferredDefaults({ invoke } = {}) {
    let capability = null
    try { capability = (await invoke?.('getCliCapabilities')) || null } catch (_) { capability = null }
    const cliVersion = String(capability?.cliVersion || '')
    const current = codexRuntime.lastDefaults || {}
    const configuredEffort = String(codexRuntime.configuredEffort || current.effort || '')
    const normalizedEffort = normalizeCodexReasoningEffort(configuredEffort, { cliVersion }) || ''
    const deferred = {
      cliVersion,
      cliCapabilities: capability?.capabilities || null,
      cliCompatible: capability?.compatible === true,
      effort: normalizedEffort,
      thoughtLevel: normalizedEffort,
    }
    codexRuntime.cliVersion = cliVersion
    codexRuntime.lastDefaults = { ...current, ...deferred }
    return deferred
  },
  onModelChange({ tab, model } = {}) {
    if (!tab) return
    tab.model = model || tab.model
    // Older CLIs clamp max/ultra to xhigh in main; keep the session value honest when the version is known.
    const cliVersion = codexRuntime.lastDefaults?.cliVersion
    if (cliVersion !== undefined && tab.effort) {
      const gated = normalizeCodexReasoningEffort(tab.effort, { cliVersion }) || null
      if (gated && gated !== tab.effort) tab.effort = gated
      tab.reasoningEffort = gated
    }
    tab.metrics = { ...(tab.metrics || {}), model: tab.model }
  },
  onEffortChange({ tab, effort } = {}) {
    if (!tab) return
    const cliVersion = codexRuntime.lastDefaults?.cliVersion
    const normalized = normalizeCodexReasoningEffort(
      effort,
      cliVersion === undefined ? undefined : { cliVersion },
    ) || null
    tab.effort = normalized
    tab.reasoningEffort = normalized
  },
  getSessionSlashCommands({ tab } = {}) {
    const cwd = tab?.cwd || getActiveProject()?.cwd || ''
    return cwd ? getCachedCodexSlashCommands(cwd) : []
  },
  async loadSlashCommands({ cwd, tab, t } = {}) {
    return loadCodexSlashCommandsFor({ cwd, tab, t })
  },
  async refreshSlashCommands(ctx = {}) {
    const project = ctx.project || getActiveProject()
    const tab = ctx.tab || getActiveTab()
    const cwd = project?.cwd || tab?.cwd || ''
    if (!cwd) return []
    return loadCodexSlashCommandsFor({ cwd, tab, t: ctx.t || codexRuntime.t })
  },
  navigation: {
    jumpTargets: { claude: 'claudeCode' },
  },
  projectSettings: true,
  projectSettingsHooks: {
    async add(ctx = {}) {
      const project = ctx.project || getActiveProject()
      if (!project?.cwd) return
      const dir = await window.electronAPI?.codexSelectDirectory?.()
      if (!dir) return
      const dirs = [...(project.additionalDirectories || []), dir]
      project.additionalDirectories = dirs
      await window.electronAPI?.codexSetProjectSettings?.(project.cwd, { additionalDirectories: dirs })
    },
    async remove(ctx = {}, index) {
      const project = ctx.project || getActiveProject()
      if (!project?.cwd) return
      const dirs = [...(project.additionalDirectories || [])]
      dirs.splice(index, 1)
      project.additionalDirectories = dirs
      await window.electronAPI?.codexSetProjectSettings?.(project.cwd, { additionalDirectories: dirs })
    },
  },
  planOverview: {
    enabled: true,
    derive(tab) {
      const overview = findLatestActiveUpdatePlan(tab?.messages || [])
      const sourceMessageId = overview?.sourceMessageId ?? null
      if (sourceMessageId !== codexRuntime.lastPlanSourceMessageId) {
        codexRuntime.planDismissedSourceMessageId.value = resolvePlanOverviewDismissedState({
          previousDismissedSourceMessageId: codexRuntime.planDismissedSourceMessageId.value,
          nextSourceMessageId: sourceMessageId,
        })
        codexRuntime.lastPlanSourceMessageId = sourceMessageId
      }
      return shouldRenderPlanOverviewForTurn({
        overview,
        dismissedSourceMessageId: codexRuntime.planDismissedSourceMessageId.value,
        thinking: Boolean(tab?.thinking),
        awaitingDone: Boolean(tab?._awaitingDone),
      }) ? overview : null
    },
    dismiss(_tab, ctx = {}) {
      codexRuntime.planDismissedSourceMessageId.value = ctx.messageId ?? null
    },
  },
  statusBar: {
    modelDisplay: 'short',
    showModel: false,
    showDuration: true,
  },
  listPolicy: {
    onDeleteActive: 'activate-adjacent',
  },
  channelDefaults: {
    defaultAuthMode: 'apiKey',
    model: '',
    models: [],
  },
  channel: {
    apiFormats: ['responses', 'chat'],
  },
  channelAdapter: codexChannelAdapter,
  composables: {
    stream: useCodexShellStream,
    tabs: useCodexShellTabs,
    history: useCodexShellHistory,
  },
  runtime: {
    applyMetrics: applyCodexMetrics,
    inheritUserTitles: inheritCodexUserTitles,
    isTurnLocked: isCodexTurnLocked,
    markAbortRequested: markCodexAbortRequested,
    markIdle: markCodexIdle,
    markQueued: markCodexQueued,
    markTurnAccepted: markCodexTurnAccepted,
    markTurnStarting: markCodexTurnStarting,
    mergeUpdatedAt: mergeCodexUpdatedAt,
    mergeScannedChatsPreservingRuntime,
    restoreActiveRuns: restoreCodexActiveRuns,
    sanitizePersistedMetrics: sanitizeCodexPersistedMetrics,
  },
  history: {
    eventsToMessages: codexEventsToMessages,
    capMessages: capCodexHistoryMessages,
    composeTail: composeCodexHistoryTail,
    composeWithPrefix: composeCodexHistoryWithPrefix,
    createHeldStream: createHeldCodexStream,
    isCropped: isCodexHistoryCropped,
    mergeOlder: mergeOlderDiskHistory,
    filterMessages: codexFilterMessages,
    notAcceptedField: '_codexNotAccepted',
    croppedNoticeField: '_codexHistoryCroppedNotice',
    maxMessages: 60,
    pageSize: 60,
    deferred: {
      hintKey: 'agent.deferredHistoryHint',
      isDeferred(tab) {
        return Boolean(
          tab?._historyLoadDeferred
          && !tab?._historyLoadRequested
          && !(tab?.messages || []).length,
        )
      },
      async load(tab) {
        if (!tab) return
        tab._historyLoadRequested = true
        tab._historyLoadDeferred = false
        try {
          await loadCodexChatMessages(tab)
        } catch (_) {}
      },
    },
  },
  resolveSendRejection: resolveCodexSendRejection,
  i18n: {
    sendPlaceholder: 'agent.sendMsgCodex',
    autoCompactDesc: 'agent.codexAutoCompactDesc',
    autoCompacting: 'agent.codexAutoCompacting',
    historyTailOnly: 'agent.codexHistoryTailOnly',
    historyLoadFailed: 'agent.codexHistoryLoadFailed',
    persistFailed: 'agent.codexPersistFailed',
    deleteConfirm: 'agent.confirmDeleteChat',
    deleteFailed: 'agent.codexDeleteFailed',
    queuedWithAttachments: 'agent.codexQueuedWithAttachments',
    queued: 'agent.codexQueued',
    busy: 'agent.codexBusy',
    sendRejected: 'agent.codexSendRejected',
    execError: 'agent.codexExecError',
  },
  settings: {
    options: { enabled: true },
    channelRepair: {
      enabled: true,
      labelKey: 'settings.codexRepairConfig',
      hintKey: 'settings.codexRepairConfigHint',
    },
    environment: {
      resultKey: 'codex',
      cliName: 'Codex',
      supportsInstall: true,
      supportsUpdates: true,
      requiresNode: true,
      showPathRow: true,
      showNpm: true,
      forceRefreshOnManual: true,
      ipc: {
        checkEnvironment: 'codexCheckEnvironment',
        getExecutablePath: 'codexGetExecutablePath',
        setExecutablePath: 'codexSetExecutablePath',
        browseExecutable: 'codexBrowseExecutable',
        installCli: 'codexInstallCodex',
        checkLatestVersion: 'codexCheckLatestVersion',
        openExternal: 'openExternalWindow',
      },
      i18n: {
        cliCheck: 'settings.codexCheck',
        manualPath: 'settings.codexManualPath',
        installSuccess: 'settings.codexInstallSuccess',
        installSuccessRefresh: 'settings.codexInstallSuccessRefresh',
        newVersionMessage: 'settings.codexNewVersionMsg',
        updatedTo: 'settings.codexUpdatedTo',
        updateCompleteRefresh: 'settings.codexUpdateCompleteRefresh',
        installFirst: 'settings.codexInstallFirst',
      },
    },
  },
})

export default codexPanelProfile
