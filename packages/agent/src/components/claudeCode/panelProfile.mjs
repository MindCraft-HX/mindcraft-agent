import { createCliAgentPanelProfile } from '../agentCommon/components/cliAgentPanelProfile.mjs'
import { claudeChannelAdapter } from './utils/channelAdapter.mjs'
import { claudeShellMetricsAdapter } from './utils/claudeMetricsAdapter.mjs'
import { resolveClaudeSendRejection } from './utils/sendRejection.mjs'
import {
  applyClaudeMetrics,
  inheritClaudeUserTitles,
  isClaudeAbortPending,
  markClaudeAbortRequested,
  markClaudeIdle,
  markClaudeQueued,
  markClaudeTurnAccepted,
  markClaudeTurnStarting,
  mergeClaudeUpdatedAt,
  mergeScannedChatsPreservingRuntime,
  restoreClaudeActiveRuns,
  sanitizeClaudePersistedMetrics,
} from './utils/claudeRuntimeState.mjs'
import {
  capClaudeHistoryMessages,
  composeClaudeHistoryTail,
  composeClaudeHistoryWithPrefix,
  createHeldClaudeStream,
  isClaudeHistoryCropped,
  mergeOlderDiskHistory,
} from './utils/claudeHistoryHydration.mjs'
import { claudeEventsToMessages } from './utils/claudeHistoryMessages.mjs'
import { findFirstVisibleClaudeUserMessage, isClaudeMetaUserPromptMessage } from './utils/internalPromptFilter.mjs'
import { shouldDeferClaudeSessionMessageTitle } from './utils/pendingSessionBinding.mjs'
import { stripSystemContextTags } from '../agentCommon/utils/helpers.js'
import {
  dismissTaskBar,
  getTaskViewModel,
  readTaskState,
  toggleTaskBarCollapsed,
} from './composables/useClaudeTaskState.mjs'
import { CLAUDE_LOCAL_COMMANDS, dispatchClaudeCommand } from './utils/claudeCommands.mjs'
import { useClaudeShellHistory, useClaudeShellStream, useClaudeShellTabs } from './shellAdapters.mjs'
import {
  claudeRuntime,
  getActiveProject,
  getCachedClaudeSlashCommands,
  getClaudeModelOptionsRuntime,
  loadClaudeModelDefaults,
  loadClaudeSlashCommandsFor,
  nearestClaudeEffortId,
  normalizeClaudeEffort as normalizeEffort,
  persistClaudeTabMeta,
  refreshClaudeSlashCommands,
  resolveClaudeSupportedEffortIds,
} from './utils/claudePanelRuntime.mjs'

const EFFORT_OPTIONS = [
  { id: 'low', labelKey: 'slashCmd.effortLow' },
  { id: 'medium', labelKey: 'slashCmd.effortMedium' },
  { id: 'high', labelKey: 'slashCmd.effortHigh' },
  { id: 'xhigh', labelKey: 'slashCmd.effortXHigh' },
  { id: 'max', labelKey: 'slashCmd.effortMax' },
]
const CLAUDE_EFFORT_OPTIONS_BY_ID = new Map(EFFORT_OPTIONS.map(option => [option.id, option]))

const RUN_MODES = [
  { id: 'ask_before_edits', labelKey: 'agent.runModeAskBeforeEdits' },
  { id: 'edit_automatically', labelKey: 'agent.runModeEditAutomatically' },
  { id: 'plan_mode', labelKey: 'agent.runModePlanMode' },
]

function claudeFilterMessages(messages) {
  const list = Array.isArray(messages) ? messages : []
  const restored = list.filter(m => {
    if (m?.role === 'system' && typeof m?.text === 'string' && stripSystemContextTags(m.text).length === 0) return false
    if (isClaudeMetaUserPromptMessage(m)) return false
    if (m?.role === 'user' && typeof m?.text === 'string' && stripSystemContextTags(m.text).length === 0
      && !(Array.isArray(m?.content) && m.content.some(block => block && block.type !== 'text'))) {
      return false
    }
    return true
  })
  for (const m of restored) {
    if (m?.role === 'tool' && String(m.toolName || '').toLowerCase() === 'thinking') m.expanded = false
    if (m?.role === 'tool' && ['read', 'readfile'].includes(String(m.toolName || '').toLowerCase())) m.expanded = false
    if (m?.role === 'system' && (m.compactTitle || m.compactSummary) && !m._isCompact) {
      m._isCompact = true
      if (m.expanded === undefined) m.expanded = false
    }
  }
  return restored
}

function formatClaudeSessionTitle(session, ctx = {}) {
  if (!session) return ''
  const t = typeof ctx?.t === 'function' ? ctx.t : ((key) => key)
  const id = String(session.id || '')
  if (session.name && !session.name.includes('会话 ') && session.name !== `会话 ${id.slice(0, 8)}`) {
    return session.name.slice(0, 35)
  }
  const idPrefix = `会话 ${id.slice(0, 8)}`
  if (shouldDeferClaudeSessionMessageTitle(session)) {
    return session.name || t('chat.newChat')
  }
  if (session.messages && session.messages.length > 0) {
    const firstUserMsg = findFirstVisibleClaudeUserMessage(session.messages)
    if (firstUserMsg) {
      let content = ''
      if (typeof firstUserMsg.content === 'string') {
        content = firstUserMsg.content
      } else if (Array.isArray(firstUserMsg.content)) {
        content = firstUserMsg.content
          .filter(c => c.type === 'text' && c.text && !c.text.trim().startsWith('<ide_'))
          .map(c => c.text)
          .join('\n')
      } else if (typeof firstUserMsg.text === 'string') {
        content = firstUserMsg.text
      }
      if (content && content.trim()) {
        return content.slice(0, 25).trim() + (content.length > 25 ? '...' : '')
      }
    }
  }
  return idPrefix
}

function getTaskSurfaceView(tab) {
  if (!tab) return null
  const state = readTaskState(tab)
  const vm = getTaskViewModel(tab)
  const planItems = vm?.planItems || []
  const executionItems = vm?.executionItems || []
  const visible = Boolean(state && !state.dismissed && state.visible && (planItems.length > 0 || executionItems.length > 0))
  if (!visible) return { visible: false }
  const done = planItems.filter(item => String(item?.status || '').toLowerCase().startsWith('compl')).length
  return {
    visible: true,
    badge: planItems.length ? `${done}/${planItems.length}` : '',
    phase: state.phase || 'idle',
    planItems,
    executionItems,
    collapsed: Boolean(state.collapsed),
  }
}

async function runClaudeFirstUseCheck(ctx = {}) {
  const invoke = ctx.invoke
  const t = typeof ctx.t === 'function' ? ctx.t : ((key) => key)
  try {
    const [env, apiConfig] = await Promise.all([
      invoke?.('checkEnvironment'),
      invoke?.('getApiConfig'),
    ])
    const missing = []
    if (!env?.claude?.installed) missing.push(t('agent.claudeNotInstalled'))
    if (!apiConfig?.hasApiKey) missing.push(t('agent.apiKeyNotConfigured'))
    if (!missing.length) return
    const ok = await ctx.confirm?.({
      message: t('agent.missingItemsDialog', { items: missing.map(m => '• ' + m).join('\n') }),
      okText: t('settings.goToSettings'),
      cancelText: t('settings.later'),
    })
    if (ok && typeof claudeRuntime.openSettings === 'function') claudeRuntime.openSettings()
  } catch (_) {}
}

export const claudePanelProfile = createCliAgentPanelProfile({
  provider: 'claude',
  agentKey: 'claudeCode',
  title: 'Claude Code',
  placeholderName: 'Claude Code',
  sessionPrefix: 'session-',
  runtimeField: '_claudeRuntimeState',
  logTag: 'claude',
  iconClass: 'mindcraft-flow-win-iconfont icon-mindcraft-claude1',
  ipc: {
    agentQuery: 'claudeShellAgentQuery',
    agentAbort: 'claudeAgentAbort',
    selectDirectory: 'claudeSelectDirectory',
    getApiConfig: 'claudeGetApiConfig',
    getModel: 'claudeGetModel',
    getModels: 'claudeGetModels',
    getEffortLevel: 'claudeGetEffortLevel',
    getSelectedTier: 'claudeGetSelectedTier',
    getTierModels: 'claudeGetTierModels',
    getThinkingEnabled: 'claudeGetThinkingEnabled',
    setThinkingEnabled: 'claudeSetThinkingEnabled',
    getPermissionPolicy: 'claudeGetPermissionPolicy',
    getSupportedModels: 'claudeGetSupportedModels',
    getPublicProviders: 'claudeGetPublicProviders',
    setProviders: 'claudeSetProviders',
    activateProvider: 'claudeActivateProvider',
    probeChannel: 'claudeProbeChannel',
    scanSessions: 'claudeShellScanSessions',
    getSession: 'claudeShellGetSession',
    deleteSession: 'claudeShellDeleteSession',
    renameSession: 'claudeShellRenameSession',
    getActiveRuns: 'claudeGetActiveRuns',
    registerCliSessions: 'claudeRegisterCliSessions',
    onAgentMessage: 'onClaudeAgentMessage',
    onAgentDone: 'onClaudeAgentDone',
    onAgentMetrics: 'claudeShellOnAgentMetrics',
    onPermissionRequest: 'onClaudeAgentPermission',
    respondPermission: 'claudeShellRespondPermission',
    onOrchestrateEnsureSession: 'onClaudeOrchestrateEnsureSession',
    offAgentListeners: 'offClaudeAgentListeners',
    getSessionInstruction: 'getSessionInstruction',
    setSessionInstruction: 'setSessionInstruction',
    checkEnvironment: 'claudeCheckEnvironment',
  },
  query: {
    runModeField: 'runMode',
    effortField: 'effort',
    payloadLabel: 'claudeAgentQuery',
  },
  metrics: {
    adapter: claudeShellMetricsAdapter,
  },
  runModes: RUN_MODES,
  defaultRunMode: 'edit_automatically',
  toolbar: {
    runMode: true,
    effort: true,
    sessionOptions: true,
  },
  slashPopup: {
    visible: 'always',
    loading: true,
  },
  modelPalette: {
    titleKey: 'agent.modelPaletteTitle',
    showThinking: true,
  },
  capabilities: {
    images: true,
    topBar: true,
    sessionInstruction: true,
    thinking: true,
    compact: true,
    sessionModel: false,
    approvals: true,
    plan: true,
    thought: true,
    orchestration: true,
    defaultModel: true,
    git: true,
  },
  entries: {
    plugins: { apiPrefix: 'plugins' },
    skills: { apiPrefix: 'skills', cwdFromActive: true },
    sessionInstruction: { showToggle: true },
  },
  sessionControls: {
    titleKey: 'agent.sessionOptions',
    controls: [
      {
        id: 'permissionPolicy',
        kind: 'readonly',
        labelKey: 'settings.permissionPolicy',
        hintKey: 'agent.permissionPolicyFromChannel',
        get(ctx) {
          return ctx?.tab?._permissionPolicy
            || ctx?.defaults?.permissionPolicy
            || claudeRuntime.lastDefaults?.permissionPolicy
            || 'ask'
        },
        valueLabelKeys: {
          ask: 'settings.permAsk',
          allow_all: 'settings.permAllow',
          read_only: 'settings.permReadonly',
        },
      },
    ],
  },
  commands: {
    local: CLAUDE_LOCAL_COMMANDS,
    hidden: ['clear'],
    unsupported: [],
    dispatch: dispatchClaudeCommand,
  },
  effort: {
    source: 'static',
    default: 'medium',
    options: EFFORT_OPTIONS,
  },
  thinking: {
    get(ctx) {
      const defaults = ctx?.defaults || claudeRuntime.lastDefaults || {}
      return defaults.thinking !== false
    },
    async set(ctx, value) {
      const next = Boolean(value)
      try {
        await ctx?.invoke?.('setThinkingEnabled', next)
      } catch (_) {
        return false
      }
      if (claudeRuntime.lastDefaults) claudeRuntime.lastDefaults.thinking = next
      if (ctx?.defaults && typeof ctx.defaults === 'object') ctx.defaults.thinking = next
      return true
    },
  },
  async loadDefaults({ invoke } = {}) {
    return loadClaudeModelDefaults(invoke)
  },
  getModelRuntime({ tab } = {}) {
    return getClaudeModelOptionsRuntime({ tab })
  },
  getEffortRuntime({ tab, defaults } = {}) {
    const resolved = resolveClaudeSupportedEffortIds({
      tab,
      defaults: defaults || claudeRuntime.lastDefaults,
    })
    return {
      options: resolved.ids.map(id => CLAUDE_EFFORT_OPTIONS_BY_ID.get(id)).filter(Boolean),
      model: String(tab?.model || defaults?.model || claudeRuntime.lastDefaults?.model || '').trim(),
      tier: resolved.tier,
      source: resolved.source,
    }
  },
  onModelChange({ tab, model } = {}) {
    if (!tab) return
    tab.model = model || tab.model
    const tierModels = claudeRuntime.lastDefaults?.tierModels || {}
    let matchedTier = ''
    for (const tier of ['haiku', 'sonnet', 'opus', 'fable']) {
      if (tierModels[tier] && tierModels[tier] === model) {
        matchedTier = tier
        break
      }
    }
    tab.modelTier = matchedTier || null
    // Switching models can narrow the supported effort levels (e.g. haiku only low/medium). Clamp the
    // session's current level to a real level offered by the new model instead of sending an illegal value.
    const currentEffort = normalizeEffort(tab.effort)
    if (currentEffort) {
      const { ids } = resolveClaudeSupportedEffortIds({ tab, defaults: claudeRuntime.lastDefaults })
      if (!ids.includes(currentEffort)) {
        const next = nearestClaudeEffortId(currentEffort, ids, claudeRuntime.lastDefaults?.effort)
        if (next) tab.effort = next
      }
    }
    if (tab.metrics) tab.metrics = { ...tab.metrics, model: tab.model }
    persistClaudeTabMeta(tab)
  },
  onEffortChange({ tab, effort } = {}) {
    if (!tab) return
    let normalized = normalizeEffort(effort) || null
    if (normalized) {
      const { ids } = resolveClaudeSupportedEffortIds({ tab, defaults: claudeRuntime.lastDefaults })
      if (!ids.includes(normalized)) {
        normalized = nearestClaudeEffortId(normalized, ids, claudeRuntime.lastDefaults?.effort) || null
      }
    }
    tab.effort = normalized
    persistClaudeTabMeta(tab)
  },
  onRunModeChange({ tab, mode } = {}) {
    if (!tab) return
    tab.runMode = mode || tab.runMode
    const previous = tab._prevRunMode
    tab._prevRunMode = tab.runMode
    if (tab.sessionId && typeof claudeRuntime.tabs?.saveHistory === 'function') {
      const api = typeof window !== 'undefined' ? window.electronAPI : null
      Promise.resolve(api?.claudeAgentUpdateRunMode?.(tab.sessionId, tab.runMode)).catch(() => {
        if (previous) tab.runMode = previous
      })
    }
  },
  getSessionSlashCommands({ tab } = {}) {
    const cwd = tab?.cwd || getActiveProject()?.cwd || ''
    return cwd ? getCachedClaudeSlashCommands(cwd) : []
  },
  async loadSlashCommands({ cwd, tab, t } = {}) {
    return loadClaudeSlashCommandsFor({ cwd, tab, t })
  },
  async refreshSlashCommands(ctx = {}) {
    return refreshClaudeSlashCommands(ctx)
  },
  navigation: {
    jumpTargets: { codex: 'codex', antigravity: 'antigravity', codeBuddy: 'codeBuddy' },
  },
  projectSettings: false,
  taskSurface: {
    tabKey: 'task',
    labelKey: 'agent.topDockTabTask',
    getView(tab) {
      return getTaskSurfaceView(tab)
    },
    dismiss(tab) {
      if (!tab) return
      dismissTaskBar(tab, Date.now())
      claudeRuntime.history?.saveHistory?.({ immediate: true })
    },
    toggleCollapsed(tab, collapsed) {
      if (!tab) return
      toggleTaskBarCollapsed(tab, collapsed, Date.now())
      claudeRuntime.history?.saveHistory?.()
    },
  },
  statusBar: {
    modelDisplay: 'short',
    showModel: false,
    showDuration: true,
    backgroundTaskCount(ctx) {
      const tasks = ctx?.tab?._activeBackgroundTasks
      return Array.isArray(tasks) ? tasks.length : 0
    },
  },
  history: {
    eventsToMessages: claudeEventsToMessages,
    capMessages: capClaudeHistoryMessages,
    composeTail: composeClaudeHistoryTail,
    composeWithPrefix: composeClaudeHistoryWithPrefix,
    createHeldStream: createHeldClaudeStream,
    isCropped: isClaudeHistoryCropped,
    mergeOlder: mergeOlderDiskHistory,
    filterMessages: claudeFilterMessages,
    formatTitle: formatClaudeSessionTitle,
    notAcceptedField: '_claudeNotAccepted',
    croppedNoticeField: '_claudeHistoryCroppedNotice',
    maxMessages: 60,
    pageSize: 60,
  },
  firstUseCheck: {
    run: runClaudeFirstUseCheck,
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
    apiFormats: [],
  },
  channelAdapter: claudeChannelAdapter,
  composables: {
    stream: useClaudeShellStream,
    tabs: useClaudeShellTabs,
    history: useClaudeShellHistory,
  },
  runtime: {
    applyMetrics: applyClaudeMetrics,
    inheritUserTitles: inheritClaudeUserTitles,
    isTurnLocked: isClaudeAbortPending,
    markAbortRequested: markClaudeAbortRequested,
    markIdle: markClaudeIdle,
    markQueued: markClaudeQueued,
    markTurnAccepted: markClaudeTurnAccepted,
    markTurnStarting: markClaudeTurnStarting,
    mergeUpdatedAt: mergeClaudeUpdatedAt,
    mergeScannedChatsPreservingRuntime,
    restoreActiveRuns: restoreClaudeActiveRuns,
    sanitizePersistedMetrics: sanitizeClaudePersistedMetrics,
  },
  resolveSendRejection: resolveClaudeSendRejection,
  i18n: {
    sendPlaceholder: 'agent.sendMsgClaude',
    autoCompactDesc: 'agent.claudeAutoCompactDesc',
    autoCompacting: 'agent.compacting',
    historyTailOnly: 'agent.claudeHistoryTailOnly',
    historyLoadFailed: 'agent.claudeHistoryLoadFailed',
    persistFailed: 'agent.claudePersistFailed',
    deleteConfirm: 'agent.confirmDeleteChat',
    deleteFailed: 'agent.claudeDeleteFailed',
    queuedWithAttachments: 'agent.claudeQueuedWithAttachments',
    queued: 'agent.claudeQueued',
    busy: 'agent.claudeBusy',
    sendRejected: 'agent.claudeSendRejected',
    execError: 'agent.claudeExecError',
  },
  settings: {
    options: { enabled: true },
    channelRepair: {
      enabled: true,
      labelKey: 'settings.claudeRepairConfig',
      hintKey: 'settings.claudeRepairConfigHint',
    },
    environment: {
      resultKey: 'claude',
      cliName: 'Claude Code',
      supportsInstall: true,
      supportsUpdates: true,
      requiresNode: true,
      showPathRow: true,
      showNpm: true,
      forceRefreshOnManual: true,
      ipc: {
        checkEnvironment: 'claudeCheckEnvironment',
        getExecutablePath: 'claudeGetExecutablePath',
        setExecutablePath: 'claudeSetExecutablePath',
        browseExecutable: 'claudeBrowseExecutable',
        installCli: 'claudeInstallClaudeCode',
        checkLatestVersion: 'claudeCheckLatestVersion',
        openExternal: 'openExternalWindow',
      },
      i18n: {
        cliCheck: 'settings.claudeCheck',
        manualPath: 'settings.claudeManualPath',
        installSuccess: 'settings.claudeInstallSuccess',
        installSuccessRefresh: 'settings.claudeInstallSuccessRefresh',
        newVersionMessage: 'settings.claudeNewVersionMsg',
        updatedTo: 'settings.claudeUpdatedTo',
        updateCompleteRefresh: 'settings.claudeUpdateCompleteRefresh',
        installFirst: 'settings.claudeInstallFirst',
      },
    },
  },
})

export default claudePanelProfile
