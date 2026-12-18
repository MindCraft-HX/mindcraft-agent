function optionValue(option) {
  return String(option?.value ?? option?.id ?? option?.modelId ?? '')
}

function optionName(option, fallback = '') {
  return String(option?.name || option?.label || fallback || optionValue(option))
}

export function normalizeAcpCapabilities(source = {}) {
  const value = source?.capabilities && typeof source.capabilities === 'object'
    ? { ...source, ...source.capabilities }
    : source
  return {
    models: value?.models || null,
    modes: value?.modes || null,
    configOptions: Array.isArray(value?.configOptions) ? value.configOptions : [],
    // CLI 报告的 `/` 命令清单（available_commands_update）；没有报告过就是空数组。
    availableCommands: Array.isArray(value?.availableCommands) ? value.availableCommands : [],
    agentCapabilities: value?.agentCapabilities || null,
    protocolVersion: value?.protocolVersion,
  }
}

export function getAcpConfigOption(capabilities, id) {
  return normalizeAcpCapabilities(capabilities).configOptions.find(option => option?.id === id) || null
}

function thoughtOptions(capabilities) {
  const option = getAcpConfigOption(capabilities, 'thought_level')
  return (Array.isArray(option?.options) ? option.options : [])
    .map(item => ({ id: optionValue(item), name: optionName(item) }))
    .filter(item => item.id)
}

function availableModels(capabilities) {
  const models = normalizeAcpCapabilities(capabilities).models?.availableModels
  return Array.isArray(models) ? models.filter(item => optionValue(item)) : []
}

function splitRuntimeModelId(modelId, levels) {
  const id = String(modelId || '')
  // 档位词表本身也来自 ACP，不在渲染端维护 low/high 等静态清单。
  const level = [...levels].sort((a, b) => b.length - a.length)
    .find(value => id.endsWith(`-${value}`) && id.length > value.length + 1)
  return level
    ? { base: id.slice(0, -(level.length + 1)), effort: level }
    : { base: id, effort: '' }
}

export function resolveAcpBaseModel(capabilities, selectedModel = '') {
  const cap = normalizeAcpCapabilities(capabilities)
  const modelOption = getAcpConfigOption(cap, 'model')
  const configValues = new Set((modelOption?.options || []).map(optionValue))
  const current = String(
    selectedModel
    || modelOption?.currentValue
    || cap.models?.currentModelId
    || '',
  )
  if (configValues.has(current)) return current
  const levels = thoughtOptions(cap).map(option => option.id)
  return splitRuntimeModelId(current, levels).base
}

export function deriveAcpModelOptions(capabilities) {
  const cap = normalizeAcpCapabilities(capabilities)
  const configured = getAcpConfigOption(cap, 'model')?.options
  if (Array.isArray(configured) && configured.length) {
    return configured.map(option => ({ id: optionValue(option), name: optionName(option) }))
      .filter(option => option.id)
  }

  // 兼容只返回 availableModels 的运行时：按运行时 thought_level 后缀归并「基名-档位」。
  const levels = thoughtOptions(cap).map(option => option.id)
  const groups = new Map()
  for (const model of availableModels(cap)) {
    const id = optionValue(model)
    const { base } = splitRuntimeModelId(id, levels)
    if (!base || groups.has(base)) continue
    groups.set(base, { id: base, name: base })
  }
  return [...groups.values()]
}

export function deriveAcpThoughtLevels(capabilities, selectedModel = '') {
  const cap = normalizeAcpCapabilities(capabilities)
  const declared = thoughtOptions(cap)
  if (!declared.length) return []
  const models = availableModels(cap)
  if (!models.length) return []

  const base = resolveAcpBaseModel(cap, selectedModel)
  const levels = thoughtOptions(cap).map(option => option.id)
  const supported = new Set()
  for (const model of models) {
    const parsed = splitRuntimeModelId(optionValue(model), levels)
    if (parsed.base === base && parsed.effort) supported.add(parsed.effort)
  }
  // 有模型清单时必须按当前基名过滤；没有对应项就留空，不猜测档位。
  return declared.filter(option => supported.has(option.id))
}

export function deriveAcpRunModes(capabilities) {
  const cap = normalizeAcpCapabilities(capabilities)
  const configured = getAcpConfigOption(cap, 'mode')?.options
  const source = Array.isArray(configured) && configured.length
    ? configured
    : (Array.isArray(cap.modes?.availableModes) ? cap.modes.availableModes : [])
  return source.map(option => ({
    id: optionValue(option),
    name: optionName(option),
    description: option?.description || '',
  })).filter(option => option.id && option.id !== 'auto')
}

export function getAcpRuntimeSelectors(capabilities, selectedModel = '') {
  const cap = normalizeAcpCapabilities(capabilities)
  const currentModel = resolveAcpBaseModel(
    cap,
    getAcpConfigOption(cap, 'model')?.currentValue || selectedModel,
  )
  const mode = getAcpConfigOption(cap, 'mode')
  return {
    model: {
      options: deriveAcpModelOptions(cap),
      currentValue: currentModel,
    },
    effort: {
      options: deriveAcpThoughtLevels(cap, currentModel),
      currentValue: String(getAcpConfigOption(cap, 'thought_level')?.currentValue || ''),
    },
    runMode: {
      options: deriveAcpRunModes(cap),
      currentValue: String(mode?.currentValue || cap.modes?.currentModeId || ''),
    },
  }
}

export function applyAcpRuntimeCapabilities(tab, source = {}) {
  if (!tab) return null
  tab._sessionCapabilities = normalizeAcpCapabilities(source)
  const selectors = getAcpRuntimeSelectors(tab._sessionCapabilities)
  if (selectors.model.currentValue) tab.model = selectors.model.currentValue
  if (selectors.runMode.currentValue && selectors.runMode.options.some(option => option.id === selectors.runMode.currentValue)) {
    tab.runMode = selectors.runMode.currentValue
  }
  if (selectors.effort.options.some(option => option.id === selectors.effort.currentValue)) {
    tab.effort = selectors.effort.currentValue
  } else if (selectors.effort.options.length && !selectors.effort.options.some(option => option.id === tab.effort)) {
    tab.effort = selectors.effort.currentValue || null
  }
  return selectors
}
