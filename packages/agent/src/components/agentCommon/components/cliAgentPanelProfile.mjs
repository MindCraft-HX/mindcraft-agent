import { autoRunMode, presentRunModes } from '../utils/runModePresentation.mjs'

const EFFORT_SOURCES = new Set(['none', 'static', 'cli-version', 'acp-runtime'])
const DEFAULT_KEY_APPLY_URL = 'https://www.mindcraft.com.cn/#/apiKeys'
const AUTH_MODES = new Set(['apiKey', 'account'])
const SLASH_POPUP_VISIBLE = new Set(['always', 'when-commands'])
const DELETE_ACTIVE_POLICIES = new Set(['activate-adjacent', 'none'])
const CONTROL_KINDS = new Set(['toggle', 'select', 'readonly'])
const CAPABILITY_FLAGS = ['images', 'compact', 'sessionModel', 'topBar', 'sessionInstruction', 'thinking']

function normalizeOptions(options = []) {
  return options.map(option => typeof option === 'string' ? { id: option } : option)
}

// no_active_channel（没有任何渠道被启用）也算配置问题：输入框下方要给出“去配置”入口。
const CONFIGURATION_REJECTION_RE = /not[_ ]ready|preflight|cli[_ ](?:not[_ ]found|incompatible|probe[_ ]failed)|api[_ -]?key|auth|login|logged[_ ]in|oauth|endpoint|config|channel/i

/** Show setup guidance for launch/readiness failures, not for arbitrary turn errors. */
export function isConfigurationSendRejection(rejection = {}) {
  if (rejection.busy) return false
  return CONFIGURATION_REJECTION_RE.test(`${rejection.reason || ''}\n${rejection.detail || ''}`)
}

function normalizeRunModes(raw) {
  if (raw == null) return []
  if (!Array.isArray(raw)) throw new Error('runModes must be an array')
  const seen = new Set()
  const modes = raw.map(rawMode => {
    const mode = typeof rawMode === 'string' ? { id: rawMode } : rawMode
    if (!mode || typeof mode !== 'object') throw new Error('Invalid run mode')
    const id = typeof mode.id === 'string' ? mode.id.trim() : ''
    if (!id) throw new Error('Run mode requires a non-empty id')
    if (seen.has(id)) throw new Error(`Duplicate run mode: ${id}`)
    seen.add(id)
    if (mode.queryValue != null && typeof mode.queryValue !== 'string') {
      throw new Error(`Run mode ${id} queryValue must be a string`)
    }
    return { ...mode, id }
  })
  return presentRunModes(modes, { requireLabel: true })
}

function normalizeCapabilities(raw = {}) {
  if (raw != null && (typeof raw !== 'object' || Array.isArray(raw))) {
    throw new Error('capabilities must be an object')
  }
  const capabilities = {
    images: true,
    approvals: false,
    plan: false,
    thought: true,
    orchestration: true,
    defaultModel: true,
    git: true,
    compact: false,
    sessionModel: false,
    topBar: false,
    sessionInstruction: false,
    thinking: false,
    ...(raw || {}),
  }
  for (const flag of CAPABILITY_FLAGS) {
    if (typeof capabilities[flag] !== 'boolean') {
      throw new Error(`capabilities.${flag} must be a boolean`)
    }
  }
  return capabilities
}

function normalizeEffort(effort = {}) {
  const source = effort.source || (effort.options?.length ? 'static' : 'none')
  if (!EFFORT_SOURCES.has(source)) throw new Error(`Unknown effort source: ${source}`)
  if (effort.supportsOption != null && typeof effort.supportsOption !== 'function') {
    throw new Error('effort.supportsOption must be a function')
  }
  const normalized = {
    ...effort,
    source,
    options: normalizeOptions(effort.options),
    gatedOptions: normalizeOptions(effort.gatedOptions),
  }
  if (source === 'none' && (normalized.options.length || normalized.gatedOptions.length)) {
    throw new Error('effort.source=none must not declare options')
  }
  if (source === 'static' && !normalized.options.length) {
    throw new Error('effort.source=static requires options')
  }
  if (source === 'acp-runtime' && (!normalized.configOption || !normalized.modelsOption)) {
    throw new Error('ACP runtime effort requires configOption and modelsOption')
  }
  // apiKeyModeNote: the static levels do not reach the request on an API Key channel, so the composer must not
  // offer them there. It only makes sense for static levels (runtime levels are real; source=none renders nothing).
  if (effort.apiKeyModeNote != null && (source !== 'static' || typeof effort.apiKeyModeNote !== 'string' || !effort.apiKeyModeNote.trim())) {
    throw new Error('effort.apiKeyModeNote requires source=static and a non-empty message key')
  }
  return normalized
}

function normalizeSessionControls(raw) {
  if (raw == null) raw = {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('sessionControls must be an object')
  const titleKey = raw.titleKey == null ? 'agent.sessionOptions' : raw.titleKey
  if (typeof titleKey !== 'string' || !titleKey.trim()) throw new Error('sessionControls.titleKey must be a non-empty string')
  const rawControls = raw.controls == null ? [] : raw.controls
  if (!Array.isArray(rawControls)) throw new Error('sessionControls.controls must be an array')
  const seen = new Set()
  const controls = rawControls.map(control => {
    if (!control || typeof control !== 'object') throw new Error('sessionControls.controls entries must be objects')
    const id = typeof control.id === 'string' ? control.id.trim() : ''
    if (!id) throw new Error('sessionControls.controls entries require an id')
    if (seen.has(id)) throw new Error(`Duplicate session control: ${id}`)
    seen.add(id)
    if (!CONTROL_KINDS.has(control.kind)) throw new Error(`Unknown session control kind: ${control.kind}`)
    if (typeof control.labelKey !== 'string' || !control.labelKey.trim()) {
      throw new Error(`Session control ${id} requires labelKey`)
    }
    if (typeof control.get !== 'function') throw new Error(`Session control ${id} requires get()`)
    if (control.kind === 'toggle' || control.kind === 'select') {
      if (typeof control.set !== 'function') throw new Error(`Session control ${id} requires set()`)
    }
    if (control.hintKey != null && typeof control.hintKey !== 'string') {
      throw new Error(`Session control ${id} hintKey must be a string`)
    }
    if (control.kind === 'select') {
      if (!Array.isArray(control.options) || !control.options.length) {
        throw new Error(`Select session control ${id} requires options`)
      }
      for (const option of control.options) {
        if (!option || typeof option !== 'object' || typeof option.id !== 'string' || !option.id) {
          throw new Error(`Select session control ${id} options require an id`)
        }
        if (typeof option.labelKey !== 'string' || !option.labelKey.trim()) {
          throw new Error(`Select session control ${id} options require labelKey`)
        }
        if (option.visible != null && typeof option.visible !== 'function') {
          throw new Error(`Select session control ${id} option.visible must be a function`)
        }
      }
    }
    return { ...control, id }
  })
  return { ...raw, titleKey, controls }
}

function normalizeCommandName(raw) {
  return String(raw ?? '').trim().replace(/^\/+/, '')
}

function normalizeCommands(raw) {
  if (raw == null) raw = {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('commands must be an object')
  const rawLocal = raw.local == null ? [] : raw.local
  if (!Array.isArray(rawLocal)) throw new Error('commands.local must be an array')
  const seen = new Set()
  const local = rawLocal.map(entry => {
    if (!entry || typeof entry !== 'object') throw new Error('commands.local entries must be objects')
    if (typeof entry.cmd !== 'string' || !entry.cmd.startsWith('/')) {
      throw new Error('commands.local[].cmd must start with /')
    }
    if (seen.has(entry.cmd)) throw new Error(`Duplicate local command: ${entry.cmd}`)
    seen.add(entry.cmd)
    return { ...entry }
  })
  if (raw.hidden != null && !Array.isArray(raw.hidden)) throw new Error('commands.hidden must be an array')
  const hidden = []
  for (const item of raw.hidden || []) {
    if (typeof item !== 'string') throw new Error('commands.hidden entries must be strings')
    const name = normalizeCommandName(item)
    if (name && !hidden.includes(name)) hidden.push(name)
  }
  if (raw.unsupported != null && !Array.isArray(raw.unsupported)) throw new Error('commands.unsupported must be an array')
  const unsupported = []
  for (const item of raw.unsupported || []) {
    const entry = typeof item === 'string' ? { cmd: item } : item
    if (!entry || typeof entry !== 'object') throw new Error('commands.unsupported entries must be objects')
    const name = normalizeCommandName(entry.cmd)
    if (!name) throw new Error('commands.unsupported[].cmd must not be empty')
    if (entry.messageKey != null && typeof entry.messageKey !== 'string') {
      throw new Error('commands.unsupported[].messageKey must be a string')
    }
    unsupported.push({ ...entry, cmd: name })
  }
  if (raw.dispatch != null && typeof raw.dispatch !== 'function') {
    throw new Error('commands.dispatch must be a function')
  }
  return {
    ...raw,
    local,
    hidden,
    unsupported,
    ...(raw.dispatch ? { dispatch: raw.dispatch } : {}),
  }
}

function normalizeEntries(raw, capabilities) {
  if (raw == null) raw = {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('entries must be an object')
  const entries = { ...raw }
  for (const key of ['plugins', 'skills']) {
    if (raw[key] == null) continue
    const entry = raw[key]
    if (typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`entries.${key} must be an object`)
    if (typeof entry.apiPrefix !== 'string' || !entry.apiPrefix.trim()) {
      throw new Error(`entries.${key}.apiPrefix must be a non-empty string`)
    }
    if (key === 'skills' && entry.cwdFromActive != null && typeof entry.cwdFromActive !== 'boolean') {
      throw new Error('entries.skills.cwdFromActive must be a boolean')
    }
    entries[key] = { ...entry }
  }
  if (raw.sessionInstruction != null) {
    if (!capabilities.sessionInstruction) {
      throw new Error('entries.sessionInstruction requires capabilities.sessionInstruction')
    }
    const entry = raw.sessionInstruction
    if (typeof entry !== 'object' || Array.isArray(entry)) throw new Error('entries.sessionInstruction must be an object')
    if (entry.showToggle != null && typeof entry.showToggle !== 'boolean') {
      throw new Error('entries.sessionInstruction.showToggle must be a boolean')
    }
    entries.sessionInstruction = { ...entry }
  }
  return entries
}

function normalizeToolbar(raw, { runModes, effort, sessionControls }) {
  if (raw != null && (typeof raw !== 'object' || Array.isArray(raw))) throw new Error('toolbar must be an object')
  const source = raw || {}
  for (const key of ['runMode', 'effort', 'sessionOptions']) {
    if (source[key] != null && typeof source[key] !== 'boolean') {
      throw new Error(`toolbar.${key} must be a boolean`)
    }
  }
  return {
    runMode: source.runMode ?? runModes.length > 0,
    effort: source.effort ?? effort.source !== 'none',
    sessionOptions: source.sessionOptions ?? sessionControls.controls.length > 0,
  }
}

function normalizeHistory(history) {
  if (!history || typeof history !== 'object') return history
  if (history.formatTitle != null && typeof history.formatTitle !== 'function') {
    throw new Error('history.formatTitle must be a function')
  }
  const next = { ...history }
  if (history.deferred != null) {
    if (typeof history.deferred !== 'object' || Array.isArray(history.deferred)) {
      throw new Error('history.deferred must be an object')
    }
    if (typeof history.deferred.isDeferred !== 'function') {
      throw new Error('history.deferred requires isDeferred(tab, ctx)')
    }
    if (typeof history.deferred.load !== 'function') {
      throw new Error('history.deferred requires load(tab, ctx)')
    }
    if (history.deferred.hintKey != null && typeof history.deferred.hintKey !== 'string') {
      throw new Error('history.deferred.hintKey must be a string')
    }
    next.deferred = { ...history.deferred }
  }
  return next
}

function normalizeTaskSurface(raw) {
  if (raw == null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('taskSurface must be an object')
  if (typeof raw.getView !== 'function') throw new Error('taskSurface requires getView(tab, ctx)')
  if (raw.dismiss != null && typeof raw.dismiss !== 'function') throw new Error('taskSurface.dismiss must be a function')
  if (raw.toggleCollapsed != null && typeof raw.toggleCollapsed !== 'function') {
    throw new Error('taskSurface.toggleCollapsed must be a function')
  }
  const tabKey = raw.tabKey == null ? 'task' : raw.tabKey
  const labelKey = raw.labelKey == null ? 'agent.topDockTabTask' : raw.labelKey
  if (typeof tabKey !== 'string' || !tabKey.trim()) throw new Error('taskSurface.tabKey must be a non-empty string')
  if (typeof labelKey !== 'string' || !labelKey.trim()) throw new Error('taskSurface.labelKey must be a non-empty string')
  return { ...raw, tabKey, labelKey }
}

function normalizeStatusBar(raw) {
  if (raw != null && (typeof raw !== 'object' || Array.isArray(raw))) throw new Error('statusBar must be an object')
  const source = raw || {}
  let modelDisplay = source.modelDisplay == null ? 'short' : source.modelDisplay
  // Legacy provider-prefixed short mode (e.g. `*-short`) maps onto the unified short display.
  if (typeof modelDisplay === 'string' && /^[a-z]+-short$/.test(modelDisplay)) modelDisplay = 'short'
  if (modelDisplay !== 'short' && modelDisplay !== 'full') {
    throw new Error(`Unknown statusBar.modelDisplay: ${modelDisplay}`)
  }
  if (source.showDuration != null && typeof source.showDuration !== 'boolean') {
    throw new Error('statusBar.showDuration must be a boolean')
  }
  if (source.showModel != null && typeof source.showModel !== 'boolean') {
    throw new Error('statusBar.showModel must be a boolean')
  }
  if (source.backgroundTaskCount != null && typeof source.backgroundTaskCount !== 'function') {
    throw new Error('statusBar.backgroundTaskCount must be a function')
  }
  return { ...source, modelDisplay, showDuration: source.showDuration ?? true }
}

function normalizeListPolicy(raw) {
  if (raw != null && (typeof raw !== 'object' || Array.isArray(raw))) throw new Error('listPolicy must be an object')
  const source = raw || {}
  const onDeleteActive = source.onDeleteActive == null ? 'none' : source.onDeleteActive
  if (!DELETE_ACTIVE_POLICIES.has(onDeleteActive)) {
    throw new Error(`Unknown listPolicy.onDeleteActive: ${onDeleteActive}`)
  }
  return { ...source, onDeleteActive }
}

function normalizeChannelDefaults(profile, settings) {
  const explicit = profile.channelDefaults
  if (explicit != null && (typeof explicit !== 'object' || Array.isArray(explicit))) {
    throw new Error('channelDefaults must be an object')
  }
  const source = explicit || {}
  const legacy = profile.channel?.defaults || {}
  const usageDefault = settings?.usageMethod?.defaultAuthMode
  const defaultAuthMode = source.defaultAuthMode ?? usageDefault ?? 'apiKey'
  if (!AUTH_MODES.has(defaultAuthMode)) {
    throw new Error(`Unknown channelDefaults.defaultAuthMode: ${defaultAuthMode}`)
  }
  const rawModel = source.model !== undefined ? source.model : (legacy.model ?? '')
  if (typeof rawModel !== 'string') throw new Error('channelDefaults.model must be a string')
  const model = rawModel.trim()
  const rawModels = source.models !== undefined ? source.models : (legacy.models ?? [])
  if (!Array.isArray(rawModels)) throw new Error('channelDefaults.models must be an array')
  const models = []
  for (const rawItem of rawModels) {
    if (typeof rawItem !== 'string') throw new Error('channelDefaults.models entries must be strings')
    const id = rawItem.trim()
    if (id && !models.includes(id)) models.push(id)
  }
  // Keep the default model first when it is also listed among the models.
  if (model && models.includes(model)) {
    models.splice(models.indexOf(model), 1)
    models.unshift(model)
  }
  return { defaultAuthMode, model, models }
}

function normalizeChannelAdapter(raw) {
  if (raw == null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('channelAdapter must be an object')
  for (const key of ['read', 'write', 'validate', 'clean', 'rowDetail', 'name']) {
    if (raw[key] != null && typeof raw[key] !== 'function') {
      throw new Error(`channelAdapter.${key} must be a function`)
    }
  }
  return { ...raw }
}

function normalizeKeyApplyUrl(raw) {
  const value = raw == null ? DEFAULT_KEY_APPLY_URL : raw
  if (typeof value !== 'string' || !value.trim()) throw new Error('keyApplyUrl must be an http(s) URL')
  let parsed
  try {
    parsed = new URL(value)
  } catch (_) {
    throw new Error('keyApplyUrl must be an http(s) URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('keyApplyUrl must be an http(s) URL')
  }
  return value
}

function normalizeAvatarLetter(raw) {
  if (raw == null) return undefined
  if (typeof raw !== 'string') throw new Error('avatarLetter must be a string')
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  return Array.from(trimmed)[0]
}

function normalizeProjectSettingsHooks(raw) {
  if (raw == null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('projectSettingsHooks must be an object')
  if (typeof raw.add !== 'function') throw new Error('projectSettingsHooks requires add(ctx)')
  if (typeof raw.remove !== 'function') throw new Error('projectSettingsHooks requires remove(ctx, index)')
  return { ...raw }
}

function normalizePlanOverview(raw) {
  if (raw != null && (typeof raw !== 'object' || Array.isArray(raw))) throw new Error('planOverview must be an object')
  const source = raw || {}
  if (source.enabled != null && typeof source.enabled !== 'boolean') throw new Error('planOverview.enabled must be a boolean')
  if (source.derive != null && typeof source.derive !== 'function') throw new Error('planOverview.derive must be a function')
  if (source.dismiss != null && typeof source.dismiss !== 'function') throw new Error('planOverview.dismiss must be a function')
  return { ...source, enabled: source.enabled ?? false }
}

function normalizeFirstUseCheck(raw) {
  if (raw == null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('firstUseCheck must be an object')
  if (typeof raw.run !== 'function') throw new Error('firstUseCheck requires run(ctx)')
  return { ...raw }
}

function normalizeSettings(rawSettings) {
  if (rawSettings != null && (typeof rawSettings !== 'object' || Array.isArray(rawSettings))) {
    throw new Error('settings must be an object')
  }
  const raw = rawSettings || {}
  const rawUsage = raw.usageMethod
  if (rawUsage != null && (typeof rawUsage !== 'object' || Array.isArray(rawUsage))) {
    throw new Error('settings.usageMethod must be an object')
  }
  const usageMethod = { enabled: false, defaultAuthMode: 'apiKey', ...(rawUsage || {}) }
  if (typeof usageMethod.enabled !== 'boolean') throw new Error('settings.usageMethod.enabled must be a boolean')
  if (!AUTH_MODES.has(usageMethod.defaultAuthMode)) {
    throw new Error(`Unknown settings.usageMethod.defaultAuthMode: ${usageMethod.defaultAuthMode}`)
  }
  const rawAccount = raw.accountLogin
  if (rawAccount != null && (typeof rawAccount !== 'object' || Array.isArray(rawAccount))) {
    throw new Error('settings.accountLogin must be an object')
  }
  const accountLogin = { enabled: false, ...(rawAccount || {}) }
  if (typeof accountLogin.enabled !== 'boolean') throw new Error('settings.accountLogin.enabled must be a boolean')
  if (accountLogin.enabled) {
    if (!usageMethod.enabled) {
      throw new Error('settings.accountLogin.enabled requires settings.usageMethod.enabled')
    }
    const ipc = accountLogin.ipc || {}
    for (const key of ['getStatus', 'start', 'cancel', 'onState']) {
      if (typeof ipc[key] !== 'string' || !ipc[key].trim()) {
        throw new Error(`settings.accountLogin.ipc.${key} must be a non-empty bridge name`)
      }
    }
  }
  const rawOptions = raw.options
  if (rawOptions != null && (typeof rawOptions !== 'object' || Array.isArray(rawOptions))) {
    throw new Error('settings.options must be an object')
  }
  const options = { enabled: false, ...(rawOptions || {}) }
  if (typeof options.enabled !== 'boolean') throw new Error('settings.options.enabled must be a boolean')
  let channelRepair = null
  if (raw.channelRepair != null) {
    if (typeof raw.channelRepair !== 'object' || Array.isArray(raw.channelRepair)) {
      throw new Error('settings.channelRepair must be an object')
    }
    const repair = { ...raw.channelRepair }
    if (repair.enabled != null && typeof repair.enabled !== 'boolean') {
      throw new Error('settings.channelRepair.enabled must be a boolean')
    }
    repair.enabled = repair.enabled === true
    if (repair.enabled && (typeof repair.labelKey !== 'string' || !repair.labelKey.trim())) {
      throw new Error('settings.channelRepair.labelKey is required when enabled')
    }
    if (repair.hintKey != null && typeof repair.hintKey !== 'string') {
      throw new Error('settings.channelRepair.hintKey must be a string')
    }
    channelRepair = repair
  }
  let environment = raw.environment
  if (environment != null) {
    if (typeof environment !== 'object' || Array.isArray(environment)) {
      throw new Error('settings.environment must be an object')
    }
    environment = { showPathRow: true, showNpm: true, forceRefreshOnManual: true, ...environment }
    for (const key of ['showPathRow', 'showNpm', 'forceRefreshOnManual']) {
      if (typeof environment[key] !== 'boolean') {
        throw new Error(`settings.environment.${key} must be a boolean`)
      }
    }
  }
  return {
    ...raw,
    usageMethod,
    accountLogin,
    options,
    channelRepair,
    ...(environment ? { environment } : {}),
  }
}

/**
 * Resolve composer choices without presenting configured/static fallbacks as runtime data.
 * A non-empty runtime list is authoritative. Only an empty runtime list uses the active
 * provider configuration followed by the panel's declared fallback options.
 *
 * `unavailable` marks the composer states in which nothing can be chosen yet (no channel
 * configured, account mode before sign-in): what a session reported itself is still offered,
 * but configured values and fallbacks never pose as choices (ui-contract 3.2).
 */
export function resolveComposerOptions({ runtime = [], configured = [], fallback = [], unavailable = false } = {}) {
  const append = (target, ids, options, allowEmpty) => {
    for (const raw of options || []) {
      const option = typeof raw === 'string' ? { id: raw } : raw
      if (!option || (typeof option.id !== 'string' && typeof option.id !== 'number')) continue
      const id = String(option.id).trim()
      if ((!id && !allowEmpty) || ids.has(id)) continue
      ids.add(id)
      target.push({ ...option, id })
    }
  }

  const runtimeOptions = []
  append(runtimeOptions, new Set(), runtime, false)
  if (runtimeOptions.length) return runtimeOptions
  if (unavailable) return []

  const fallbackOptions = []
  const ids = new Set()
  append(fallbackOptions, ids, configured, false)
  append(fallbackOptions, ids, fallback, true)
  return fallbackOptions
}

function normalizeIpc(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('ipc must be an object')
  }
  const ipc = {}
  for (const [key, value] of Object.entries(raw)) {
    if (value == null) continue
    if (typeof value !== 'string' && typeof value !== 'function') {
      throw new Error(`ipc.${key} must be a bridge method name or adapter function`)
    }
    if (typeof value === 'string' && !value.trim()) {
      throw new Error(`ipc.${key} must be a non-empty bridge method name`)
    }
    ipc[key] = value
  }
  return ipc
}

export function hasProfileIpc(ipc, name) {
  if (!ipc || typeof ipc !== 'object') return false
  const slot = ipc[name]
  return typeof slot === 'function' || (typeof slot === 'string' && slot.trim().length > 0)
}

export function resolveProfileIpc(ipc, name, api = (typeof window !== 'undefined' ? window.electronAPI : undefined)) {
  if (!ipc || typeof ipc !== 'object') return undefined
  const slot = ipc[name]
  if (typeof slot === 'function') return slot
  if (typeof slot === 'string' && slot.trim()) {
    const target = api?.[slot]
    return typeof target === 'function' ? (...args) => api[slot](...args) : undefined
  }
  return undefined
}

/**
 * Declare a CLI panel without giving the shared shell any provider defaults.
 * IPC values are preload bridge method names or adapter functions, not raw Electron channel names.
 */
export function createCliAgentPanelProfile(profile = {}) {
  for (const field of ['provider', 'agentKey', 'sessionPrefix', 'runtimeField', 'ipc']) {
    if (!profile[field]) throw new Error(`Panel profile requires ${field}`)
  }
  const ipc = normalizeIpc(profile.ipc)
  const capabilities = normalizeCapabilities(profile.capabilities)
  const runModes = normalizeRunModes(profile.runModes)
  const rawDefaultRunMode = profile.defaultRunMode
  let defaultRunMode
  if (!runModes.length) {
    if (rawDefaultRunMode != null && rawDefaultRunMode !== '') {
      throw new Error('defaultRunMode must be empty when runModes is empty')
    }
    defaultRunMode = ''
  } else {
    const automatic = autoRunMode(runModes)
    defaultRunMode = automatic?.id || rawDefaultRunMode || runModes[0].id
    if (!runModes.some(mode => mode.id === defaultRunMode)) {
      defaultRunMode = automatic?.id || runModes[0].id
    }
  }
  const effort = normalizeEffort(profile.effort)
  const sessionControls = normalizeSessionControls(profile.sessionControls)
  const commands = normalizeCommands(profile.commands)
  const entries = normalizeEntries(profile.entries, capabilities)
  const toolbar = normalizeToolbar(profile.toolbar, { runModes, effort, sessionControls })
  const rawSlashPopup = profile.slashPopup
  if (rawSlashPopup != null && (typeof rawSlashPopup !== 'object' || Array.isArray(rawSlashPopup))) {
    throw new Error('slashPopup must be an object')
  }
  const slashPopupVisible = rawSlashPopup?.visible ?? 'always'
  if (!SLASH_POPUP_VISIBLE.has(slashPopupVisible)) {
    throw new Error(`Unknown slashPopup.visible: ${slashPopupVisible}`)
  }
  if (rawSlashPopup?.loading != null && typeof rawSlashPopup.loading !== 'boolean') {
    throw new Error('slashPopup.loading must be a boolean')
  }
  const slashPopup = { ...(rawSlashPopup || {}), visible: slashPopupVisible, loading: rawSlashPopup?.loading ?? false }
  const rawModelPalette = profile.modelPalette
  if (rawModelPalette != null && (typeof rawModelPalette !== 'object' || Array.isArray(rawModelPalette))) {
    throw new Error('modelPalette must be an object')
  }
  const modelPaletteTitleKey = rawModelPalette?.titleKey == null ? 'agent.modelPaletteTitle' : rawModelPalette.titleKey
  if (typeof modelPaletteTitleKey !== 'string' || !modelPaletteTitleKey.trim()) {
    throw new Error('modelPalette.titleKey must be a non-empty string')
  }
  if (rawModelPalette?.showThinking != null && typeof rawModelPalette.showThinking !== 'boolean') {
    throw new Error('modelPalette.showThinking must be a boolean')
  }
  const modelPaletteShowThinking = rawModelPalette?.showThinking ?? false
  if (modelPaletteShowThinking !== capabilities.thinking) {
    throw new Error('modelPalette.showThinking must match capabilities.thinking')
  }
  const modelPalette = { ...(rawModelPalette || {}), titleKey: modelPaletteTitleKey, showThinking: modelPaletteShowThinking }
  if (profile.thinking != null) {
    if (!capabilities.thinking) throw new Error('thinking requires capabilities.thinking')
    if (typeof profile.thinking !== 'object' || typeof profile.thinking.get !== 'function' || typeof profile.thinking.set !== 'function') {
      throw new Error('thinking requires get(ctx) and set(ctx, value)')
    }
  }
  const taskSurface = normalizeTaskSurface(profile.taskSurface)
  const statusBar = normalizeStatusBar(profile.statusBar)
  const history = normalizeHistory(profile.history)
  if (profile.projectSettings != null && typeof profile.projectSettings !== 'boolean') {
    throw new Error('projectSettings must be a boolean')
  }
  const projectSettingsHooks = normalizeProjectSettingsHooks(profile.projectSettingsHooks)
  const planOverview = normalizePlanOverview(profile.planOverview)
  const firstUseCheck = normalizeFirstUseCheck(profile.firstUseCheck)
  const avatarLetter = normalizeAvatarLetter(profile.avatarLetter)
  const listPolicy = normalizeListPolicy(profile.listPolicy)
  const settings = normalizeSettings(profile.settings)
  const channelDefaults = normalizeChannelDefaults(profile, settings)
  const channelAdapter = normalizeChannelAdapter(profile.channelAdapter)
  const keyApplyUrl = normalizeKeyApplyUrl(profile.keyApplyUrl)
  if (profile.placeholderName != null && typeof profile.placeholderName !== 'string') {
    throw new Error('placeholderName must be a string')
  }
  if (profile.refreshSlashCommands != null && typeof profile.refreshSlashCommands !== 'function') {
    throw new Error('refreshSlashCommands must be a function')
  }
  if (
    profile.messageItemComponent != null
    && typeof profile.messageItemComponent !== 'object'
    && typeof profile.messageItemComponent !== 'function'
  ) {
    throw new Error('messageItemComponent must be a component')
  }
  const placeholderName = profile.placeholderName ?? profile.title ?? ''
  return {
    ...profile,
    ipc,
    runModes,
    defaultRunMode,
    effort,
    capabilities,
    toolbar,
    entries,
    sessionControls,
    commands,
    slashPopup,
    modelPalette,
    thinking: profile.thinking ?? null,
    taskSurface,
    statusBar,
    history,
    projectSettings: profile.projectSettings === true,
    projectSettingsHooks,
    planOverview,
    firstUseCheck,
    avatarLetter,
    listPolicy,
    channelDefaults,
    channelAdapter,
    keyApplyUrl,
    placeholderName,
    settings,
  }
}

/**
 * Resolve the model ids the active configuration offers right now: the default model, the
 * channel's other models (`models`) and the list the main process reports (`modelOptions`).
 * Items are ids or `{ id }` objects; blanks are skipped.
 */
export function resolveOfferedModels(defaults = {}) {
  const ids = new Set()
  const add = raw => {
    const id = String(typeof raw === 'string' || typeof raw === 'number' ? raw : raw?.id ?? '').trim()
    if (id) ids.add(id)
  }
  add(defaults.model)
  for (const list of [defaults.models, defaults.modelOptions]) {
    for (const raw of Array.isArray(list) ? list : []) add(raw)
  }
  return ids
}

/**
 * Bring a conversation's selections in line with the active configuration (ui-contract 3.2).
 *
 * `sessionModel` — the CLI keeps the model inside its session (ACP): a model picked for this
 * conversation stays, an unpicked one follows the default.
 *
 * Without `sessionModel` the model travels with every run (`--model`), so what matters is what the
 * configuration offers now. A model picked in the composer is kept — and used from the next send on —
 * while the active channel, or the account model list, still offers it. Once it is no longer offered
 * the conversation goes back to the default model and forgets the pick. A conversation that never
 * picked follows the default, as before.
 *
 * `clearModelWhenEmpty` (settings-change pass) lets an empty default clear the model. Before a send
 * it is false, and a picked model is then dropped only when the configuration is known to offer other
 * models: an empty list can also mean the configuration could not be read, which must not cost the pick.
 */
export function applyCliAgentDefaultSelections(chat, defaults = {}, {
  sessionModel = false,
  locked = false,
  clearModelWhenEmpty = false,
} = {}) {
  if (!chat || locked) return false
  const model = String(defaults.model || '').trim()
  const picked = !sessionModel && chat._modelExplicit ? String(chat.model || '').trim() : ''
  const offered = picked ? resolveOfferedModels(defaults) : null
  const followsDefault = sessionModel ? !chat._modelExplicit : !(picked && offered.has(picked))
  // A picked model that is gone from the list yields to the default even when the default is empty.
  const mayClear = clearModelWhenEmpty || Boolean(picked && offered.size)
  if (followsDefault && (model || (!sessionModel && mayClear))) {
    chat.model = model || null
    if (model && chat.metrics) chat.metrics = { ...chat.metrics, model }
    if (chat._modelExplicit) chat._modelExplicit = false
  }
  if (!chat._effortExplicit) {
    const effort = String(defaults.thoughtLevel || defaults.effort || '').trim()
    if (effort) chat.effort = effort
  }
  return true
}

export function resolveRunMode(profile, value) {
  return profile.runModes.find(mode => mode.id === value)
    || profile.runModes.find(mode => mode.id === profile.defaultRunMode)
    || profile.runModes[0]
}

/**
 * Resolve only the options supplied by the selected provider/runtime.
 * ACP data is deliberately opaque here: the provider adapter derives it from
 * thought_level + availableModels; missing runtime data never falls back to a
 * static list owned by another provider.
 */
export function resolveEffortOptions(profile, runtime = {}) {
  const effort = profile.effort || { source: 'none', options: [] }
  if (effort.source === 'none') return []
  if (effort.source === 'static') {
    return effort.options.filter(option => (
      !option.models || (runtime.model && option.models.includes(runtime.model))
    ))
  }
  if (effort.source === 'acp-runtime') return normalizeOptions(runtime.options)
  if (effort.source === 'cli-version') {
    const gated = effort.gatedOptions.filter(option => (
      runtime.supportedOptions?.includes(option.id)
      || runtime.supportsOption?.(option, runtime.cliVersion) === true
    ))
    return [...effort.options, ...gated]
  }
  return []
}

export function runModeQueryValue(profile, value) {
  const mode = resolveRunMode(profile, value)
  return mode.queryValue ?? mode.id
}
