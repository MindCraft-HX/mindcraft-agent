const EFFORT_SOURCES = new Set(['none', 'static', 'cli-version', 'acp-runtime'])

function normalizeOptions(options = []) {
  return options.map(option => typeof option === 'string' ? { id: option } : option)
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

// no_active_channel（没有任何渠道被启用）也算配置问题：输入框下方要给出“去配置”入口。
const CONFIGURATION_REJECTION_RE = /not[_ ]ready|preflight|cli[_ ](?:not[_ ]found|incompatible|probe[_ ]failed)|api[_ -]?key|auth|login|logged[_ ]in|oauth|endpoint|config|channel/i

/** Show setup guidance for launch/readiness failures, not for arbitrary turn errors. */
export function isConfigurationSendRejection(rejection = {}) {
  if (rejection.busy) return false
  return CONFIGURATION_REJECTION_RE.test(`${rejection.reason || ''}\n${rejection.detail || ''}`)
}

function normalizeEffort(effort = {}) {
  const source = effort.source || (effort.options?.length ? 'static' : 'none')
  if (!EFFORT_SOURCES.has(source)) throw new Error(`Unknown effort source: ${source}`)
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

/**
 * Declare a CLI panel without giving the shared shell any provider defaults.
 * IPC values are preload bridge method names, not raw Electron channel names.
 */
export function createCliAgentPanelProfile(profile = {}) {
  for (const field of ['provider', 'agentKey', 'sessionPrefix', 'runtimeField', 'ipc']) {
    if (!profile[field]) throw new Error(`Panel profile requires ${field}`)
  }
  const runModes = normalizeOptions(profile.runModes)
  if (!runModes.length) throw new Error('Panel profile requires runModes')
  const defaultRunMode = profile.defaultRunMode || runModes[0].id
  if (!runModes.some(mode => mode.id === defaultRunMode)) {
    throw new Error(`Unknown default run mode: ${defaultRunMode}`)
  }
  return {
    ...profile,
    runModes,
    defaultRunMode,
    effort: normalizeEffort(profile.effort),
    capabilities: {
      images: true,
      approvals: false,
      plan: false,
      thought: true,
      orchestration: true,
      defaultModel: true,
      git: true,
      ...(profile.capabilities || {}),
    },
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
