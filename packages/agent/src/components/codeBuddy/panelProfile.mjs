import { createCliAgentPanelProfile } from '../agentCommon/components/cliAgentPanelProfile.mjs'
import { createStandardTaskSurface } from '../agentCommon/utils/taskPanelState.mjs'
import { isVisibleUserMessage } from '../agentCommon/utils/visibleUserMessages.mjs'
import { stripSystemContextTags } from '../agentCommon/utils/helpers.js'
import { normalizeSlashCommands } from '../agentCommon/utils/composerAssist.mjs'
import { useCodebuddyAgentStream } from './composables/useCodebuddyAgentStream.js'
import { useCodebuddyTabs } from './composables/useCodebuddyTabs.js'
import { useCodebuddyHistory } from './composables/useCodebuddyHistory.js'
import { codebuddyEventsToMessages } from './utils/codebuddyHistoryEvents.mjs'
import { resolveCodebuddySendRejection } from './utils/sendRejectionModel.mjs'
import { codebuddyMetricsAdapter } from './utils/codebuddyMetricsAdapter.mjs'
import { codebuddyChannelAdapter } from './utils/channelAdapter.mjs'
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

const CODEBUDDY_EFFORT_IDS = Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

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
    getApiConfig: 'codebuddyGetApiConfig',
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
    getProviders: 'codebuddyGetProviders',
    setProviders: 'codebuddySetProviders',
    activateProvider: 'codebuddyActivateProvider',
    probeChannel: 'codebuddyProbeChannel',
    queryQuota: 'codebuddyQueryQuota',
    getAuthMode: 'codebuddyGetAuthMode',
    setAuthMode: 'codebuddySetAuthMode',
    getLoginStatus: 'codebuddyLoginGetStatus',
    startLogin: 'codebuddyLoginStart',
    cancelLogin: 'codebuddyLoginCancel',
    onLoginState: 'onCodebuddyLoginState',
    openAuthWindow: 'codebuddyOpenAuthWindow',
  },
  query: {
    runModeField: 'permissionMode',
    effortField: 'effort',
    payloadLabel: 'codebuddyAgentQuery',
  },
  // AGENT_METRICS 载荷并进 tab.metrics 时进快照的附加键（阶段 3，K.3.1）：共用壳按这份声明做投影与等效判定。
  metrics: {
    adapter: codebuddyMetricsAdapter,
  },
  runModes: [
    { id: 'auto', semantic: 'auto', queryValue: 'auto' },
    { id: 'readonly', semantic: 'readOnly', queryValue: 'readonly' },
  ],
  defaultRunMode: 'auto',
  toolbar: {
    runMode: true,
    effort: true,
    sessionOptions: false,
  },
  slashPopup: {
    visible: 'always',
    loading: false,
  },
  // WB 的 CLI 报告里有 model / model:lite / model:reasoning 三条内置交互终端命令：
  // 菜单全部隐藏；/model 由公共本地命令接管开 ModelPalette；:lite / :reasoning 手输时本地提示暂不支持、绝不透传。
  commands: {
    local: [],
    hidden: ['model', 'model:lite', 'model:reasoning'],
    unsupported: [
      { cmd: '/model:lite', messageKey: 'agent.commandUnsupported' },
      { cmd: '/model:reasoning', messageKey: 'agent.commandUnsupported' },
    ],
  },
  statusBar: {
    modelDisplay: 'short',
    showModel: false,
    showDuration: true,
  },
  listPolicy: {
    onDeleteActive: 'none',
  },
  channelDefaults: {
    defaultAuthMode: 'account',
    model: '',
    models: [],
  },
  channelAdapter: codebuddyChannelAdapter,
  async loadDefaults({ invoke }) {
    const config = await invoke('getApiConfig') || {}
    return {
      ...config,
      runMode: config.permissionMode === 'readonly' ? 'readonly' : 'auto',
      effort: config.effort || '',
    }
  },
  // 账号模式的只读登录态（ui-contract §3.2）：主进程在公开配置里只看 local_storage 的登录标志条目
  // 在不在，不启动 CLI、不发起登录。只有明确返回已登录才算登录。
  async loadLoginState({ invoke }) {
    const config = await invoke('getApiConfig')
    return { loggedIn: config?.authMode === 'account' && config?.loggedIn === true }
  },
  // `/` 命令清单只来自 CLI 的报告：每一轮启动消息里的 slash_commands，保存在会话的内存字段里。
  // CLI 每轮才启动一次进程，所以新会话在第一条消息之前沿用本面板里其它会话已报告过的清单
  // （由共用壳子缓存）；一次都没报告过时不显示命令按钮。
  getSessionSlashCommands({ tab }) {
    return normalizeSlashCommands(tab?._slashCommands)
  },
  // 账号模式已登录时的模型候选：只来自 GET_API_CONFIG 带回的 CLI 本地账号目录真实模型
  //（当前 CLI v2.185.0 账号目录 18 个，官方 --model 帮助列出的也是同一份）。
  // 未登录 / API Key 模式 / 目录为空时返回空数组，绝不退回静态编造列表。
  getAccountModelOptions({ defaults } = {}) {
    if (!defaults || defaults.authMode !== 'account' || defaults.loggedIn !== true) return []
    const ids = Array.isArray(defaults.modelOptions) ? defaults.modelOptions : []
    if (!ids.length) return []
    const details = new Map(
      (Array.isArray(defaults.modelDetails) ? defaults.modelDetails : [])
        .map(item => [String(item?.id || ''), item]),
    )
    const options = []
    const seen = new Set()
    for (const raw of ids) {
      const id = String(typeof raw === 'string' || typeof raw === 'number' ? raw : raw?.id ?? '').trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      const detail = details.get(id)
      const option = { id }
      const name = String(detail?.name || '').trim()
      if (name && name !== id) option.name = name
      const credits = String(detail?.credits || '').trim()
      if (credits) option.desc = credits
      options.push(option)
    }
    return options
  },
  // 账号模式已登录后的思考强度候选：只来自 CLI 本地账号目录里所选模型的 reasoning.supportedEfforts
  // （原始英文值 minimal/low/medium/high/xhigh/max）；未登录 / API Key / 目录无该模型元数据一律空。
  getAccountEffortOptions({ defaults, selectedModel } = {}) {
    if (!defaults || defaults.authMode !== 'account' || defaults.loggedIn !== true) return []
    const details = Array.isArray(defaults.modelDetails) ? defaults.modelDetails : []
    const model = String(selectedModel || defaults.model || '').trim()
    const detail = details.find(item => String(item?.id || '') === model)
    const hasReasoningMeta = details.some(item => Array.isArray(item?.supportedEfforts))
    if (!hasReasoningMeta) {
      // 旧目录/无 per-model 元数据：有目录时按 CLI 全局支持的六档提供，没有目录则不编造。
      return details.length ? CODEBUDDY_EFFORT_IDS.map(id => ({ id, name: id })) : []
    }
    const supported = Array.isArray(detail?.supportedEfforts)
      ? detail.supportedEfforts.map(id => String(id || '').trim()).filter(Boolean)
      : []
    if (!supported.length) return []
    const allowed = new Set(supported)
    return CODEBUDDY_EFFORT_IDS.filter(id => allowed.has(id)).map(id => ({ id, name: id }))
  },
  // 未登录或配置读取失败时仍显示模型控件；空模型沿用 CLI 的真实默认选择。
  fallbackModelOptions: [{ id: '', labelKey: 'agent.cbModelDefault' }],
  // codebuddy CLI 2.185.0 accepts --effort with these six levels, but on a Chat Completions channel they never
  // reach the request: the channel's model is in none of the CLI's catalogs, so the CLI drops the thinking settings
  // altogether (migration-plan appendix I.4). On such a channel the composer and the channel form offer none of
  // them in API Key mode and say the model service decides (the value is an i18n key).
  // The six ids must stay identical to the levels the main process declares in the Responses model configuration
  // (codebuddy/cliTransport.js RESPONSES_SUPPORTED_EFFORTS); a contract test pins it.
  effort: {
    source: 'static',
    default: 'medium',
    options: [...CODEBUDDY_EFFORT_IDS].map(id => ({ id, name: id })),
    apiKeyModeNote: 'agent.effortDecidedByServer',
    // 账号模式下所选模型在 CLI 目录里没有声明任何支持的思考强度时，在模型面板如实说明。
    accountUnsupportedNote: 'agent.cbModelNoEffort',
  },
  // Channel form (settings): the API formats a channel may use. A channel set to OpenAI Responses gets a model
  // configuration that declares the levels above (the main process injects it; GET_API_CONFIG returns them as
  // effortOptions), so --effort reaches the request: the form and the composer offer the levels on that channel.
  channel: {
    apiFormats: ['openai-completions', 'openai-responses'],
  },
  capabilities: {
    images: true,
    topBar: true,
    sessionInstruction: false,
    thinking: false,
    compact: false,
    sessionModel: false,
    approvals: false,
    plan: false,
    thought: true,
    orchestration: true,
    defaultModel: true,
    git: true,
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
  taskSurface: createStandardTaskSurface(),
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
    usageMethod: {
      enabled: true,
      defaultAuthMode: 'account',
    },
    accountLogin: {
      enabled: true,
      ipc: {
        getStatus: 'codebuddyLoginGetStatus',
        start: 'codebuddyLoginStart',
        cancel: 'codebuddyLoginCancel',
        logout: 'codebuddyLogout',
        openAuthWindow: 'codebuddyOpenAuthWindow',
        onState: 'onCodebuddyLoginState',
      },
      i18n: {
        titleKey: 'agent.cbLoginTitle',
        hintKey: 'agent.cbLoginHint',
        urlHintKey: 'agent.cbLoginUrlHint',
        successKey: 'agent.cbLoginSuccess',
        labels: {
          start: 'agent.cbLoginStart',
          starting: 'agent.cbLoginStarting',
          cancel: 'agent.cbLoginCancel',
          accountInfo: 'agent.loginAccountInfo',
          logout: 'agent.loginLogout',
          loggingOut: 'agent.loginLoggingOut',
          switchAccount: 'agent.loginSwitchAccount',
        },
      },
      // 账号已登录状态卡上的官方积分/套餐入口（只跳转官方页面，不读取/伪造余额）。
      // 官方客户端充值动作与产品配置 creditPurchaseActions 均指向该页面。
      officialAction: {
        id: 'credits',
        labelKey: 'agent.cbCreditsAction',
        hintKey: 'agent.cbCreditsActionHint',
        url: 'https://www.codebuddy.cn/profile/plan',
        testId: 'account-login-credits-action',
      },
    },
    environment: {
      resultKey: 'codebuddy',
      cliName: 'CodeBuddy CLI',
      supportsInstall: true,
      supportsUpdates: true,
      showPathRow: true,
      showNpm: true,
      forceRefreshOnManual: true,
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
