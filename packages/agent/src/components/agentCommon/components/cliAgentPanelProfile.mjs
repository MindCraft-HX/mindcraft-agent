const EFFORT_SOURCES = new Set(['none', 'static', 'cli-version', 'acp-runtime'])

function normalizeOptions(options = []) {
  return options.map(option => typeof option === 'string' ? { id: option } : option)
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

export function applyCliAgentDefaultSelections(chat, defaults = {}, {
  sessionModel = false,
  locked = false,
  clearModelWhenEmpty = false,
} = {}) {
  if (!chat || locked) return false
  const model = String(defaults.model || '').trim()
  if (!sessionModel || !chat._modelExplicit) {
    if (model || (!sessionModel && clearModelWhenEmpty)) {
      chat.model = model || null
      if (model && chat.metrics) chat.metrics = { ...chat.metrics, model }
    }
  }
  if (sessionModel && !chat._effortExplicit) {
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
