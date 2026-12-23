import { createCliAgentPanelProfile } from '../agentCommon/components/cliAgentPanelProfile.mjs'
import { createStandardTaskSurface } from '../agentCommon/utils/taskPanelState.mjs'
import { isVisibleUserMessage } from '../agentCommon/utils/visibleUserMessages.mjs'
import { stripSystemContextTags } from '../agentCommon/utils/helpers.js'
import { normalizeSlashCommands } from '../agentCommon/utils/composerAssist.mjs'
import { useAntigravityAgentStream } from './composables/useAntigravityAgentStream.js'
import { useAntigravityTabs } from './composables/useAntigravityTabs.js'
import { useAntigravityHistory } from './composables/useAntigravityHistory.js'
import { antigravityEventsToMessages } from './utils/historyEvents.mjs'
import {
  ANTIGRAVITY_DEFAULT_API_KEY_THOUGHT_LEVEL,
  applyAcpRuntimeCapabilities,
  applyAcpCurrentMode,
  deriveAcpThoughtLevels,
  getAcpRuntimeSelectors,
  getChannelFilteredAcpSelectors,
  normalizeChannelModelIds,
  withBridgedClaudeCapabilities,
} from './utils/acpRuntime.mjs'
import {
  antigravityEndpointKind,
  clampBridgedClaudeEffort,
  isBridgedClaudeModelId,
  parseBridgedClaudeModelId,
} from './utils/modelHints.mjs'
import { resolveAntigravitySendRejection } from './utils/sendRejectionModel.mjs'
import { antigravityMetricsAdapter } from './utils/antigravityMetricsAdapter.mjs'
import { antigravityChannelAdapter } from './utils/channelAdapter.mjs'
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

function runtimeSelectors(tab, capabilities = null) {
  return getAcpRuntimeSelectors(tab?._sessionCapabilities || capabilities || null)
}

function defaultsAllowsBridgedClaude(defaults) {
  if (!defaults || typeof defaults !== 'object') return false
  if (defaults.authMode === 'account' || defaults.source === 'account') return false
  const baseUrl = String(defaults.baseUrl || defaults.url || '').trim()
  if (!baseUrl) return false
  const kind = antigravityEndpointKind(baseUrl)
  if (kind === 'official') return false
  if (kind === 'relay') return true
  const models = [
    defaults.model,
    ...(Array.isArray(defaults.models) ? defaults.models : []),
    ...(Array.isArray(defaults.modelOptions) ? defaults.modelOptions : []),
  ]
  return models.some(item => isBridgedClaudeModelId(typeof item === 'string' ? item : item?.id))
}

/** API Key 渠道声明的有序模型清单；账号模式 / 无声明时返回空数组，不筛选 ACP 运行时清单。 */
function channelModelsFromDefaults(defaults) {
  if (!defaults || typeof defaults !== 'object') return []
  if (defaults.authMode === 'account' || defaults.source === 'account') return []
  if (Array.isArray(defaults.modelOptions) && defaults.modelOptions.length) {
    return normalizeChannelModelIds(defaults.modelOptions)
  }
  const declared = normalizeChannelModelIds(Array.isArray(defaults.models) ? defaults.models : [])
  const defaultId = normalizeChannelModelIds([defaults.model])[0] || ''
  if (defaultId && !declared.includes(defaultId)) declared.unshift(defaultId)
  return declared
}

async function updateRuntimeSelection(request, tab, options = {}) {
  try {
    const result = await request
    if (Array.isArray(result?.configOptions) || result?.modes || Array.isArray(result?.bridgedClaudeModels)) {
      applyAcpRuntimeCapabilities(tab, {
        ...tab?._sessionCapabilities,
        ...(Array.isArray(result?.configOptions) ? { configOptions: result.configOptions } : {}),
        ...(result?.modes ? { modes: result.modes } : {}),
        ...(Array.isArray(result?.bridgedClaudeModels) ? { bridgedClaudeModels: result.bridgedClaudeModels } : {}),
        ...(result?.bridgedModelId ? { bridgedModelId: result.bridgedModelId } : {}),
      }, options)
      if (result?.modes?.currentModeId) applyAcpCurrentMode(tab, result.modes.currentModeId)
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
    getLoginStatus: 'antigravityGetLoginStatus',
    startLogin: 'antigravityLoginStart',
    cancelLogin: 'antigravityLoginCancel',
    submitLogin: 'antigravityLoginSubmit',
    onLoginState: 'onAntigravityLoginState',
    openAuthWindow: 'openExternalWindow',
    getProviders: 'antigravityGetProviders',
    setProviders: 'antigravitySetProviders',
    activateProvider: 'antigravityActivateProvider',
    probeChannel: 'antigravityProbeChannel',
    queryQuota: 'antigravityQueryQuota',
    getAuthMode: 'antigravityGetAuthMode',
    setAuthMode: 'antigravitySetAuthMode',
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
  // AGENT_METRICS 载荷并进 tab.metrics 时进快照的附加键与派生规则（阶段 3，K.3.1）：共用壳按这份声明做投影与等效判定。
  metrics: {
    adapter: antigravityMetricsAdapter,
  },
  runModes: [
    { id: 'auto', semantic: 'auto', descriptionKey: 'agent.antigravityRunModeAutoDesc' },
    { id: 'default', semantic: 'ask' },
    { id: 'plan', semantic: 'plan' },
  ],
  defaultRunMode: 'auto',
  // Suggestions for when the session capabilities are unavailable (AGY default-model verification report §4.1,
  // test-results/agy-models/report.md). Model ids are the base names the CLI session offers. Default gemini-4-carbon;
  // others gemini-4-neon, gemini-4-hydrogen, gemini-3.8-flash; gemini-3.1-pro is kept for compatibility only
  // (it is what a fresh session falls back to, at level `low`).
  fallbackModelOptions: [
    { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
    { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
    { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
    { id: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' },
  ],
  // low / medium / high are offered by all five usable models (neon and hydrogen also have xhigh).
  fallbackEffortOptions: [
    { id: 'low', labelKey: 'slashCmd.effortLow' },
    { id: 'medium', labelKey: 'slashCmd.effortMedium' },
    { id: 'high', labelKey: 'slashCmd.effortHigh' },
  ],
  // Channel form (settings): what a new channel starts with. The thought level is left empty on purpose — the main
  // process sends `high` when neither the channel nor the session stores one.
  channel: { apiFormats: [] },
  channelDefaults: {
    defaultAuthMode: 'apiKey',
    model: 'gemini-4-carbon',
    models: ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash'],
  },
  channelAdapter: antigravityChannelAdapter,
  listPolicy: { onDeleteActive: 'none' },
  toolbar: { runMode: true, effort: true, sessionOptions: false },
  commands: { local: [] },
  slashPopup: { visible: 'always' },
  taskSurface: createStandardTaskSurface(),
  statusBar: { modelDisplay: 'short', showModel: false, showDuration: true },
  effort: { source: 'acp-runtime', configOption: 'thought_level', modelsOption: 'availableModels' },
  getEffortRuntime({ tab, capabilities, defaults } = {}) {
    const cap = tab?._sessionCapabilities || capabilities || null
    const allowBridgedClaude = defaultsAllowsBridgedClaude(defaults)
    const selected = tab?._modelExplicit ? String(tab.model || '').trim() : ''
    const selectors = getChannelFilteredAcpSelectors(cap, channelModelsFromDefaults(defaults), {
      selectedModel: selected,
      defaultModel: String(defaults?.model || '').trim(),
      explicit: Boolean(tab?._modelExplicit),
      allowBridgedClaude,
    })
    return selectors.effort
  },
  getModelRuntime({ tab, capabilities, defaults } = {}) {
    const cap = tab?._sessionCapabilities || capabilities || null
    const allowBridgedClaude = defaultsAllowsBridgedClaude(defaults)
    const rawSelected = tab?._modelExplicit ? String(tab.model || '').trim() : ''
    const parsedSelected = parseBridgedClaudeModelId(rawSelected)
    const selected = (parsedSelected && (allowBridgedClaude || cap?.bridgedClaudeModels?.length))
      ? parsedSelected.baseModel
      : rawSelected
    const selectors = getChannelFilteredAcpSelectors(cap, channelModelsFromDefaults(defaults), {
      selectedModel: selected,
      defaultModel: String(defaults?.model || '').trim(),
      explicit: Boolean(tab?._modelExplicit),
      allowBridgedClaude,
    })
    const model = selectors.model
    // 用户显式选过且仍在可选清单里的型号优先（及时显示/发送所选，不等 setConfigOption 回包）；
    // 清单本身来自 ACP 会话运行时，并按当前渠道声明的模型范围筛选。
    if (selected && model.options.some(option => option.id === selected)) {
      return { ...model, currentValue: selected }
    }
    return model
  },
  getRunModeRuntime({ tab, capabilities } = {}) {
    const runtime = runtimeSelectors(tab, capabilities).runMode
    const options = !runtime.options.length || runtime.options.some(option => option.id === 'auto')
      ? runtime.options
      : [{
        id: 'auto', semantic: 'auto', descriptionKey: 'agent.antigravityRunModeAutoDesc',
      }, ...runtime.options]
    const liveCurrent = runtime.currentValue === 'accept-edits' ? 'auto' : runtime.currentValue
    return { ...runtime, options, currentValue: tab?.runMode === 'auto' ? 'auto' : liveCurrent }
  },
  // 面板级只读能力协商（第一条消息之前也能拿到 AGY 的 ACP 模型/档位/模式清单）；
  // 已有会话能力的 tab 以会话自己的数据为准。
  async loadRuntimeCapabilities({ cwd, invoke } = {}) {
    if (!cwd) return null
    try {
      const result = await invoke('getSessionCapabilities', { cwd })
      if (!result || result.ok === false) return null
      return result
    } catch (_) {
      return null
    }
  },
  applyRuntimeCapabilities(tab, capabilities, { preserveSelection = false, defaults = null } = {}) {
    if (!tab || !capabilities) return null
    const allowBridgedClaude = defaultsAllowsBridgedClaude(defaults)
    const enrichedCapabilities = withBridgedClaudeCapabilities(capabilities, { allowBridgedClaude })
    const hasBridgedClaude = enrichedCapabilities.bridgedClaudeModels.length > 0

    const rawExplicitModel = preserveSelection && tab._modelExplicit ? String(tab.model || '').trim() : ''
    const parsedExplicit = hasBridgedClaude ? parseBridgedClaudeModelId(rawExplicitModel) : null
    const explicitModel = parsedExplicit ? parsedExplicit.baseModel : rawExplicitModel

    const rawPriorEffort = preserveSelection ? String(tab.effort || '').trim() : ''
    const priorEffort = rawPriorEffort || (parsedExplicit?.suffixEffort || '')
    const explicitEffort = preserveSelection && tab._effortExplicit ? priorEffort : ''
    const accountMode = defaults?.authMode === 'account' || defaults?.source === 'account'
    const hasDefaults = Boolean(defaults && (
      defaults.source || defaults.authMode || defaults.model || defaults.providerId
      || defaults.thoughtLevel || defaults.effort
    ))
    // 只读探测会话通常从 CLI 内置 gemini-3.1-pro · low 启动。它不是本 tab 的真实会话，
    // 不得覆盖 API Key 渠道默认模型与默认思考强度（defaults 晚到时允许同源探测重放纠正）。
    const rawChannelDefaultModel = preserveSelection && !accountMode && !tab._modelExplicit
      ? String(defaults?.model || tab.model || '').trim()
      : ''
    const parsedChannelDefault = hasBridgedClaude ? parseBridgedClaudeModelId(rawChannelDefaultModel) : null
    const channelDefaultModel = parsedChannelDefault ? parsedChannelDefault.baseModel : rawChannelDefaultModel
    const configuredEffort = String(defaults?.thoughtLevel || defaults?.effort || parsedChannelDefault?.suffixEffort || '').trim()

    const rawRestoredRunMode = preserveSelection ? String(tab.runMode || '').trim() : ''
    const restoredRunMode = rawRestoredRunMode === 'accept-edits' ? 'auto' : rawRestoredRunMode
    const selectors = applyAcpRuntimeCapabilities(tab, enrichedCapabilities)
    if (channelDefaultModel) tab.model = channelDefaultModel
    if (explicitModel && selectors?.model?.options?.some(option => option.id === explicitModel)) {
      tab.model = explicitModel
    }
    if (preserveSelection) {
      const targetModel = String(tab.model || '').trim()
      const targetIsBridgedClaude = hasBridgedClaude && isBridgedClaudeModelId(targetModel)
      const offeredEfforts = targetModel
        ? deriveAcpThoughtLevels(tab._sessionCapabilities, targetModel)
        : (selectors?.effort?.options || [])
      const isEffortOffered = id => Boolean(id) && (!offeredEfforts.length || offeredEfforts.some(option => option.id === id))
      const fallbackOfferedEffort = (desired = '') => {
        if (targetIsBridgedClaude && desired) {
          const clamped = clampBridgedClaudeEffort(desired, ANTIGRAVITY_DEFAULT_API_KEY_THOUGHT_LEVEL)
          if (isEffortOffered(clamped)) return clamped
        }
        return (
          offeredEfforts.find(option => option.id === ANTIGRAVITY_DEFAULT_API_KEY_THOUGHT_LEVEL)?.id
          || offeredEfforts[offeredEfforts.length - 1]?.id
          || null
        )
      }
      if (tab._effortExplicit) {
        if (isEffortOffered(explicitEffort)) tab.effort = explicitEffort
        else if (offeredEfforts.length) tab.effort = fallbackOfferedEffort(explicitEffort)
      } else {
        // 账号登录与 API Key 模式均不被只读探测会话自带的 low 污染：未显式指定且无已绑定会话档位时统一默认 high（模型支持时）。
        const sessionEffort = ((!accountMode && !hasDefaults) || tab.cliSessionId) ? priorEffort : ''
        const desiredEffort = configuredEffort || sessionEffort || ANTIGRAVITY_DEFAULT_API_KEY_THOUGHT_LEVEL
        if (isEffortOffered(desiredEffort)) tab.effort = desiredEffort
        else if (offeredEfforts.length) tab.effort = fallbackOfferedEffort(desiredEffort)
      }
    }
    // 这里的数据可能来自只读的临时 ACP 探测会话（通常 default），不是本 tab 的真实会话。
    // 恢复 tab 时保留其持久化模式；真正 session/new/load 的 init 仍会以 ACP 当前 mode 为准。
    if (restoredRunMode && (restoredRunMode === 'auto' || selectors?.runMode?.options?.some(option => option.id === restoredRunMode))) {
      tab.runMode = restoredRunMode
    }
    return selectors
  },
  async onRunModeChange({ tab, mode, invoke }) {
    const nextMode = mode === 'accept-edits' ? 'auto' : mode
    // ACP 没有原生 auto；宿主 auto 只把底层会话置为 accept-edits，查询轮次再启用 autoApprove。
    const result = await updateRuntimeSelection(invoke('setMode', {
      sessionId: tab.sessionId, modeId: nextMode === 'auto' ? 'accept-edits' : nextMode,
    }), tab)
    if (nextMode === 'auto' && result?.ok !== false) tab.runMode = 'auto'
    return result
  },
  onModelChange({ tab, model, invoke }) {
    if (!tab) return
    const rawValue = String(model || '').trim()
    if (!rawValue) return
    const offered = runtimeSelectors(tab).model.options
    const parsedBridged = parseBridgedClaudeModelId(rawValue)
    const value = (parsedBridged && offered.some(option => option.id === parsedBridged.baseModel))
      ? parsedBridged.baseModel
      : rawValue
    if (offered.length && !offered.some(option => option.id === value)) {
      return { ok: false, reason: 'AGY_INVALID_SELECTION' }
    }
    // configOptions.model 使用基名；availableModels 的「基名-档位」只用于推导可用 effort。
    return updateRuntimeSelection(invoke('setConfigOption', {
      sessionId: tab.sessionId, configId: 'model', value,
    }), tab, { expectedModel: value })
  },
  onEffortChange({ tab, effort, invoke }) {
    if (!tab) return
    const rawValue = String(effort || '').trim()
    if (!rawValue) return
    const targetModel = String(tab.model || '').trim()
    const offered = targetModel
      ? deriveAcpThoughtLevels(tab._sessionCapabilities, targetModel)
      : runtimeSelectors(tab).effort.options
    const targetIsBridgedClaude = Array.isArray(tab._sessionCapabilities?.bridgedClaudeModels)
      && tab._sessionCapabilities.bridgedClaudeModels.some(entry => entry.id === targetModel)
    const value = (targetIsBridgedClaude && !offered.some(option => option.id === rawValue))
      ? clampBridgedClaudeEffort(rawValue, '')
      : rawValue
    if (offered.length && !offered.some(option => option.id === value)) {
      return { ok: false, reason: 'AGY_INVALID_SELECTION' }
    }
    if (value !== rawValue) tab.effort = value
    return updateRuntimeSelection(invoke('setConfigOption', {
      sessionId: tab.sessionId, configId: 'thought_level', value,
    }), tab, { expectedModel: targetModel })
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
    topBar: true,
    approvals: true,
    plan: true,
    thought: true,
    orchestration: true,
    defaultModel: true,
    sessionModel: true,
    git: true,
    compact: false,
    // AGY 的模型/档位来自 ACP 会话运行时：登录后允许面板做一次只读能力探测，
    // 使账号模式在第一条消息之前也能列出真实模型（仍由 ACP 会话数据提供，不用静态表）。
    accountRuntimeProbe: true,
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
    usageMethod: {
      enabled: true,
      defaultAuthMode: 'apiKey',
    },
    accountLogin: {
      enabled: true,
      ipc: {
        getStatus: 'antigravityGetLoginStatus',
        start: 'antigravityLoginStart',
        cancel: 'antigravityLoginCancel',
        submit: 'antigravityLoginSubmit',
        logout: 'antigravityLogout',
        openAuthWindow: 'antigravityOpenAuthWindow',
        onState: 'onAntigravityLoginState',
      },
      i18n: {
        titleKey: 'agent.antigravitySubscriptionLogin',
        hintKey: 'agent.antigravitySubscriptionHint',
        urlHintKey: 'agent.antigravityLoginUrlHint',
        pasteLabelKey: 'agent.antigravityLoginPasteHint',
        successKey: 'agent.antigravityLoginSuccess',
        labels: {
          start: 'agent.accountLogin',
          starting: 'agent.loginStarting',
          cancel: 'agent.cbLoginCancel',
          accountInfo: 'agent.loginAccountInfo',
          logout: 'agent.loginLogout',
          loggingOut: 'agent.loginLoggingOut',
          switchAccount: 'agent.loginSwitchAccount',
          submit: 'agent.antigravityLoginConfirm',
          openSystem: 'agent.cbLoginOpenSystem',
          copy: 'agent.cbLoginCopyUrl',
          open: 'agent.antigravityLoginOpenBrowser',
          copyOk: 'agent.cbLoginUrlCopied',
          copyFail: 'agent.cbLoginUrlCopyFailed',
          pasteSection: 'agent.antigravityLoginPasteSection',
        },
      },
    },
    environment: {
      resultKey: 'antigravity',
      cliName: 'Antigravity CLI',
      supportsInstall: true,
      supportsUpdates: true,
      requiresNode: false,
      showPathRow: true,
      showNpm: true,
      forceRefreshOnManual: true,
      ipc: {
        checkEnvironment: 'antigravityCheckEnvironment',
        getExecutablePath: 'antigravityGetExecutablePath',
        setExecutablePath: 'antigravitySetExecutablePath',
        browseExecutable: 'antigravityBrowseExecutable',
        installCli: 'antigravityInstallCli',
        // 安装是下载一个 310 MiB 的文件：主进程报进度（已下载 / 总字节），可以中途取消。
        installProgress: 'onAntigravityInstallProgress',
        cancelInstall: 'antigravityCancelInstall',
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
        // 安装失败的 reason（主进程 installFailureReason 的分类）→ 一句话文案。
        // 没登记的 reason 界面保留原始 message。
        installErrors: {
          firstByteTimeout: 'settings.antigravityInstallFirstByteTimeout',
          idleTimeout: 'settings.antigravityInstallIdleTimeout',
          tooLarge: 'settings.antigravityInstallTooLarge',
          httpStatus: 'settings.antigravityInstallHttpStatus',
          checksumMismatch: 'settings.antigravityInstallChecksumMismatch',
          connectionReset: 'settings.antigravityInstallConnectionReset',
        },
      },
    },
  },
})

export default antigravityPanelProfile
