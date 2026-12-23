import {
  BRIDGED_CLAUDE_CARRIER_MODEL,
  BRIDGED_CLAUDE_MODELS,
  antigravityEndpointKind,
  clampBridgedClaudeEffort,
  parseBridgedClaudeModelId,
} from './modelHints.mjs'

const ACP_RUN_MODE_SEMANTICS = Object.freeze({
  default: 'ask',
  plan: 'plan',
})

const EFFORT_ORDER = Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
const DEFAULT_EFFORT_DISPLAY_NAMES = Object.freeze({
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
  ultra: 'Ultra',
})
export const ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL = 'high'
export const ANTIGRAVITY_DEFAULT_API_KEY_THOUGHT_LEVEL = ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL

function optionValue(option) {
  return String(option?.value ?? option?.id ?? option?.modelId ?? '')
}

function optionName(option, fallback = '') {
  return String(option?.name || option?.label || fallback || optionValue(option))
}

function normalizeBridgedClaudeList(items) {
  if (!Array.isArray(items) || !items.length) return []
  const seen = new Set()
  const result = []
  for (const raw of items) {
    const id = String(typeof raw === 'string' ? raw : (raw?.id ?? raw?.value ?? '')).trim()
    const parsed = parseBridgedClaudeModelId(id)
    const baseId = parsed ? parsed.baseModel : id
    if (!baseId || seen.has(baseId)) continue
    seen.add(baseId)
    const efforts = Array.isArray(raw?.efforts) && raw.efforts.length
      ? raw.efforts.map(item => String(item || '').trim().toLowerCase()).filter(Boolean)
      : ['low', 'medium', 'high']
    result.push({
      id: baseId,
      name: String(raw?.name || parsed?.displayName || baseId),
      efforts,
    })
  }
  return result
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
    bridgedClaudeModels: normalizeBridgedClaudeList(value?.bridgedClaudeModels),
    bridgedModelId: String(value?.bridgedModelId || '').trim(),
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

function configuredBaseModels(capabilities) {
  const configured = getAcpConfigOption(capabilities, 'model')?.options
  const ids = (Array.isArray(configured) ? configured : [])
    .map(optionValue)
    .filter(Boolean)
  const baseSet = new Set(ids)
  const sortedBases = [...baseSet].sort((a, b) => b.length - a.length)
  return { baseSet, sortedBases }
}

function capabilitiesOfferCarrier(cap) {
  const { baseSet } = configuredBaseModels(cap)
  if (baseSet.has(BRIDGED_CLAUDE_CARRIER_MODEL)) return true
  const levels = thoughtOptions(cap).map(option => option.id)
  return availableModels(cap).some(entry => {
    const id = optionValue(entry)
    return id === BRIDGED_CLAUDE_CARRIER_MODEL || splitRuntimeModelId(id, levels).base === BRIDGED_CLAUDE_CARRIER_MODEL
  })
}

export function withBridgedClaudeCapabilities(capabilities, { allowBridgedClaude = false, url = '' } = {}) {
  const cap = normalizeAcpCapabilities(capabilities)
  if (cap.bridgedClaudeModels.length) return cap
  const shouldAllow = allowBridgedClaude === true || antigravityEndpointKind(url) === 'relay'
  if (!shouldAllow || !capabilitiesOfferCarrier(cap)) return cap
  return {
    ...cap,
    bridgedClaudeModels: BRIDGED_CLAUDE_MODELS.map(item => ({
      id: item.id,
      name: item.name,
      efforts: [...item.efforts],
    })),
  }
}

function findBridgedClaudeEntry(cap, modelId) {
  if (!cap?.bridgedClaudeModels?.length) return null
  const parsed = parseBridgedClaudeModelId(modelId)
  const targetId = parsed ? parsed.baseModel : String(modelId || '').trim()
  if (!targetId) return null
  return cap.bridgedClaudeModels.find(entry => entry.id === targetId) || null
}

function extractEffortDisplayName(rawName, fallback) {
  const match = String(rawName || '').match(/\(([^()]+)\)\s*$/)
  const extracted = match?.[1]?.trim()
  return extracted || fallback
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

function parseAvailableModelEntry(entry, { sortedBases = [], baseSet = new Set(), fallbackLevels = [] } = {}) {
  const id = optionValue(entry)
  if (!id) return { base: '', effort: '', effortName: '' }
  if (baseSet.has(id)) return { base: id, effort: '', effortName: '' }
  const matchedBase = sortedBases.find(base => id.startsWith(`${base}-`) && id.length > base.length + 1)
  if (matchedBase) {
    const effort = id.slice(matchedBase.length + 1)
    return {
      base: matchedBase,
      effort,
      effortName: extractEffortDisplayName(optionName(entry, ''), effort),
    }
  }
  const parsed = splitRuntimeModelId(id, fallbackLevels)
  return {
    base: parsed.base,
    effort: parsed.effort,
    effortName: extractEffortDisplayName(optionName(entry, ''), parsed.effort),
  }
}

function sortThoughtOptions(options) {
  const indexed = options.map((option, index) => ({
    option,
    index,
    rank: EFFORT_ORDER.indexOf(String(option?.id || '').toLowerCase()),
  }))
  indexed.sort((a, b) => {
    if (a.rank >= 0 && b.rank >= 0) return a.rank - b.rank
    if (a.rank >= 0) return -1
    if (b.rank >= 0) return 1
    return a.index - b.index
  })
  return indexed.map(entry => entry.option)
}

function clampEffortToOptions(effortOptions, desiredEffort) {
  if (!Array.isArray(effortOptions) || !effortOptions.length) return ''
  const raw = String(desiredEffort || '').trim().toLowerCase()
  if (!raw) return effortOptions[0]?.id || ''
  const exact = effortOptions.find(option => String(option?.id || '').toLowerCase() === raw)
  if (exact) return exact.id
  const targetRank = EFFORT_ORDER.indexOf(raw)
  if (targetRank >= 0) {
    let best = null
    let bestDistance = Infinity
    let bestRank = -1
    for (const option of effortOptions) {
      const rank = EFFORT_ORDER.indexOf(String(option?.id || '').toLowerCase())
      if (rank < 0) continue
      const distance = Math.abs(rank - targetRank)
      if (distance < bestDistance || (distance === bestDistance && rank > bestRank)) {
        best = option
        bestDistance = distance
        bestRank = rank
      }
    }
    if (best) return best.id
  }
  return effortOptions[0]?.id || ''
}

/**
 * ACP session/new（含只读能力探测）从内置 gemini-3.1-pro · low 启动时，configOptions[thought_level].options
 * 仅含当前初始模型的两档（low / high），而同一份返回里的 models.availableModels 已包含所有「基名-档位」组合。
 * 用 configOptions[model].options 的基名拆分 availableModels，补齐该会话实际提供的完整档位词表。
 */
function runtimeThoughtVocabulary(capabilities) {
  const cap = normalizeAcpCapabilities(capabilities)
  const declared = thoughtOptions(cap)
  if (!declared.length) return []
  const byId = new Map(declared.map(option => [option.id, option]))
  const { baseSet, sortedBases } = configuredBaseModels(cap)
  const fallbackLevels = declared.map(option => option.id)
  for (const model of availableModels(cap)) {
    const parsed = parseAvailableModelEntry(model, { sortedBases, baseSet, fallbackLevels })
    if (parsed.effort && !byId.has(parsed.effort)) {
      byId.set(parsed.effort, { id: parsed.effort, name: parsed.effortName || parsed.effort })
    }
  }
  return sortThoughtOptions([...byId.values()])
}

export function resolveAcpBaseModel(capabilities, selectedModel = '', options = {}) {
  const cap = withBridgedClaudeCapabilities(capabilities, options)
  const { baseSet, sortedBases } = configuredBaseModels(cap)
  const current = String(
    selectedModel
    || getAcpConfigOption(cap, 'model')?.currentValue
    || cap.bridgedModelId
    || cap.models?.currentModelId
    || '',
  )
  const bridged = findBridgedClaudeEntry(cap, current)
  if (bridged) return bridged.id
  if (baseSet.has(current)) return current
  const matchedBase = sortedBases.find(base => current.startsWith(`${base}-`) && current.length > base.length + 1)
  if (matchedBase) return matchedBase
  const levels = runtimeThoughtVocabulary(cap).map(option => option.id)
  return splitRuntimeModelId(current, levels).base
}

export function deriveAcpModelOptions(capabilities, options = {}) {
  const cap = withBridgedClaudeCapabilities(capabilities, options)
  const configured = getAcpConfigOption(cap, 'model')?.options
  let baseOptions = []
  if (Array.isArray(configured) && configured.length) {
    baseOptions = configured.map(option => ({ id: optionValue(option), name: optionName(option) }))
      .filter(option => option.id)
  } else {
    // 兼容只返回 availableModels 的运行时：按运行时 thought_level 后缀归并「基名-档位」。
    const levels = thoughtOptions(cap).map(option => option.id)
    const groups = new Map()
    for (const model of availableModels(cap)) {
      const id = optionValue(model)
      const { base } = splitRuntimeModelId(id, levels)
      if (!base || groups.has(base)) continue
      groups.set(base, { id: base, name: base })
    }
    baseOptions = [...groups.values()]
  }

  if (!baseOptions.length || !cap.bridgedClaudeModels.length) return baseOptions
  const existing = new Set(baseOptions.map(option => option.id))
  const merged = [...baseOptions]
  for (const bridged of cap.bridgedClaudeModels) {
    if (existing.has(bridged.id)) continue
    existing.add(bridged.id)
    merged.push({
      id: bridged.id,
      name: bridged.name,
      disabled: false,
      unsupported: false,
    })
  }
  return merged
}

export function deriveAcpThoughtLevels(capabilities, selectedModel = '', options = {}) {
  const cap = withBridgedClaudeCapabilities(capabilities, options)
  const declared = thoughtOptions(cap)
  if (!declared.length) return []
  const models = availableModels(cap)
  if (!models.length) return []

  const vocabulary = runtimeThoughtVocabulary(cap)
  const bridged = findBridgedClaudeEntry(cap, selectedModel || cap.bridgedModelId || getAcpConfigOption(cap, 'model')?.currentValue)
  if (bridged) {
    const byId = new Map(vocabulary.map(option => [option.id, option]))
    const bridgedOptions = bridged.efforts.map(effortId => (
      byId.get(effortId) || { id: effortId, name: DEFAULT_EFFORT_DISPLAY_NAMES[effortId] || effortId }
    ))
    return sortThoughtOptions(bridgedOptions)
  }

  const { baseSet, sortedBases } = configuredBaseModels(cap)
  const fallbackLevels = vocabulary.map(option => option.id)
  const base = resolveAcpBaseModel(cap, selectedModel)
  const supported = new Set()
  for (const model of models) {
    const parsed = parseAvailableModelEntry(model, { sortedBases, baseSet, fallbackLevels })
    if (parsed.base === base && parsed.effort) supported.add(parsed.effort)
  }
  // 有模型清单时必须按当前基名过滤；没有对应项就留空，不猜测档位。
  return vocabulary.filter(option => supported.has(option.id))
}

export function deriveAcpRunModes(capabilities) {
  const cap = normalizeAcpCapabilities(capabilities)
  const configured = getAcpConfigOption(cap, 'mode')?.options
  const source = Array.isArray(configured) && configured.length
    ? configured
    : (Array.isArray(cap.modes?.availableModes) ? cap.modes.availableModes : [])
  return source.map(option => ({
    id: optionValue(option),
    semantic: ACP_RUN_MODE_SEMANTICS[optionValue(option)],
    name: optionName(option),
    description: option?.description || '',
  })).filter(option => option.id && option.semantic)
}

export function normalizeChannelModelIds(channelModels) {
  const seen = new Set()
  const ids = []
  for (const raw of Array.isArray(channelModels) ? channelModels : []) {
    const rawId = String(typeof raw === 'string' ? raw : (raw?.id ?? raw?.value ?? '')).trim()
    if (!rawId) continue
    const parsed = parseBridgedClaudeModelId(rawId)
    const id = parsed ? parsed.baseModel : rawId
    if (id && !seen.has(id)) {
      seen.add(id)
      ids.push(id)
    }
  }
  return ids
}

const CHANNEL_UNSUPPORTED_MODEL_BADGE_KEY = 'agent.modelSessionSwitchUnavailable'
const CHANNEL_UNSUPPORTED_MODEL_TITLE_KEY = 'agent.antigravityModelSessionUnavailable'

/**
 * 渠道声明的型号清单（按用户排序）作为输入框可选模型的范围：
 *   - 声明了且当前 ACP 会话提供（含反代桥接的 claude-sonnet-5-5 / claude-opus-5-5）的型号：按声明顺序列出，可正常切换；
 *   - 声明了但会话不提供的型号：保留真实模型 ID 并显示“当前会话不可切换”徽标，选项禁用；
 *   - 未声明的 ACP 型号（例如没勾选的 gemini-3.1-pro）：不进入列表；
 *   - 没声明清单（账号模式 / 未配置渠道 / 旧数据）时不筛选，完全沿用 ACP 运行时清单；
 *   - 未显式选择会话模型时优先采用渠道标星的 `defaultModel`（即使它排在列表第 2、第 3 位），同时下拉顺序保持用户排序。
 */
export function getChannelFilteredAcpSelectors(
  capabilities,
  channelModels = [],
  { selectedModel = '', defaultModel = '', explicit = false, allowBridgedClaude = false, url = '' } = {},
) {
  const cap = withBridgedClaudeCapabilities(capabilities, { allowBridgedClaude, url })
  const parsedSelected = parseBridgedClaudeModelId(selectedModel)
  const cleanSelected = (parsedSelected && findBridgedClaudeEntry(cap, parsedSelected.baseModel))
    ? parsedSelected.baseModel
    : String(selectedModel || '').trim()
  const raw = getAcpRuntimeSelectors(cap, cleanSelected)
  const declared = normalizeChannelModelIds(channelModels)
  if (!declared.length) {
    const picked = explicit ? cleanSelected : ''
    if (!picked || !raw.model.options.some(option => option.id === picked)) return raw
    const effortOptions = deriveAcpThoughtLevels(cap, picked)
    const rawEffortCurrent = String(raw.effort.currentValue || '').trim()
    const effortCurrent = clampEffortToOptions(effortOptions, rawEffortCurrent)
    return {
      model: { ...raw.model, currentValue: picked },
      effort: { options: effortOptions, currentValue: effortCurrent },
      runMode: raw.runMode,
    }
  }
  // 拿不到 ACP 会话清单时不凭渠道声明编造可选项：保持空清单，由共用壳按“未配置/加载中”处理。
  if (!raw.model.options.length) return raw

  const available = new Map(raw.model.options.map(option => [String(option.id), option]))
  const options = []
  const seen = new Set()
  for (const id of declared) {
    if (seen.has(id)) continue
    seen.add(id)
    const option = available.get(id)
    options.push(option || {
      id,
      name: id,
      desc: id,
      unsupported: true,
      disabled: true,
      disabledLabelKey: CHANNEL_UNSUPPORTED_MODEL_BADGE_KEY,
      disabledTitleKey: CHANNEL_UNSUPPORTED_MODEL_TITLE_KEY,
    })
  }

  const supported = options.filter(option => !option.unsupported)
  const explicitOption = explicit ? options.find(option => option.id === cleanSelected) : null
  const parsedDefault = parseBridgedClaudeModelId(defaultModel)
  const cleanDefault = (parsedDefault && findBridgedClaudeEntry(cap, parsedDefault.baseModel))
    ? parsedDefault.baseModel
    : String(defaultModel || '').trim()
  const defaultOption = cleanDefault ? supported.find(option => option.id === cleanDefault) : null
  // 未显式选择时优先选用渠道标星的默认模型（即使它不在列表下标 0），其次回落到第一个受支持的已声明模型，
  // 不沿用 CLI 新会话自带的 gemini-3.1-pro 当前值；下拉选项顺序始终保持用户排好的 declared 顺序。
  const currentValue = explicitOption?.id
    || defaultOption?.id
    || supported[0]?.id
    || options[0]?.id
    || ''

  const effortOptions = currentValue ? deriveAcpThoughtLevels(cap, currentValue) : []
  const rawEffortCurrent = String(raw.effort.currentValue || '').trim()
  const effortCurrent = clampEffortToOptions(effortOptions, rawEffortCurrent)

  return {
    model: { options, currentValue },
    effort: { options: effortOptions, currentValue: effortCurrent },
    runMode: raw.runMode,
  }
}

export function getAcpRuntimeSelectors(capabilities, selectedModel = '', options = {}) {
  const cap = withBridgedClaudeCapabilities(capabilities, options)
  const currentModel = resolveAcpBaseModel(
    cap,
    getAcpConfigOption(cap, 'model')?.currentValue || cap.bridgedModelId || selectedModel,
  )
  const mode = getAcpConfigOption(cap, 'mode')
  const effortOptions = deriveAcpThoughtLevels(cap, currentModel)
  const rawEffortCurrent = String(getAcpConfigOption(cap, 'thought_level')?.currentValue || '')
  const effortCurrent = findBridgedClaudeEntry(cap, currentModel) && rawEffortCurrent
    ? clampBridgedClaudeEffort(rawEffortCurrent, '')
    : rawEffortCurrent
  return {
    model: {
      options: deriveAcpModelOptions(cap),
      currentValue: currentModel,
    },
    effort: {
      options: effortOptions,
      currentValue: effortCurrent,
    },
    runMode: {
      options: deriveAcpRunModes(cap),
      currentValue: String(mode?.currentValue || cap.modes?.currentModeId || ''),
    },
  }
}

export function applyAcpCurrentMode(tab, modeId) {
  if (!tab) return false
  const mode = String(modeId || '')
  if (!mode || mode === 'auto') return false
  // auto 是宿主权限策略，ACP 底层以 accept-edits 承载；真实 ACP 回报 accept-edits 在宿主会话层统一归一为 auto。
  tab.runMode = mode === 'accept-edits' ? 'auto' : mode
  const cap = normalizeAcpCapabilities(tab._sessionCapabilities)
  // modes 与 configOptions.mode 是同一份 ACP 状态的两个视图；只更新其中一个会让后续
  // config_options_update 把 tab.runMode 回写成旧值。
  tab._sessionCapabilities = {
    ...cap,
    modes: { ...cap.modes, currentModeId: mode },
    configOptions: cap.configOptions.map(option => (
      option?.id === 'mode' ? { ...option, currentValue: mode } : option
    )),
  }
  return true
}

export function applyAcpRuntimeCapabilities(tab, source = {}, { expectedModel = '' } = {}) {
  if (!tab) return null
  const prevCap = normalizeAcpCapabilities(tab._sessionCapabilities)
  let nextCap = normalizeAcpCapabilities(source)
  if (!nextCap.bridgedClaudeModels.length && prevCap.bridgedClaudeModels.length) {
    nextCap = { ...nextCap, bridgedClaudeModels: prevCap.bridgedClaudeModels }
  }

  // 兼容旧配置若 tab.model 存了 claude-sonnet-5-5-high，自动拆为基名 + 档位。
  const parsedTabModel = parseBridgedClaudeModelId(expectedModel || tab.model)
  if (parsedTabModel && findBridgedClaudeEntry(nextCap, parsedTabModel.baseModel)) {
    tab.model = parsedTabModel.baseModel
    if (!tab.effort && parsedTabModel.suffixEffort) {
      tab.effort = clampBridgedClaudeEffort(parsedTabModel.suffixEffort, '')
    }
  }

  // 防载体名回写污染：当会话当前处于桥接 Claude 模型态时，CLI 回报的载体 currentValue = 'gemini-4-carbon'
  // 绝不能把 tab.model 或 capabilities 里的当前模型覆盖回 gemini-4-carbon。
  const activeBridged = findBridgedClaudeEntry(nextCap, expectedModel || tab.model)
  const incomingModelValue = String(getAcpConfigOption(nextCap, 'model')?.currentValue || '').trim()
  if (activeBridged && incomingModelValue === BRIDGED_CLAUDE_CARRIER_MODEL && expectedModel !== BRIDGED_CLAUDE_CARRIER_MODEL) {
    nextCap = {
      ...nextCap,
      bridgedModelId: activeBridged.id,
      configOptions: nextCap.configOptions.map(option => (
        option?.id === 'model' ? { ...option, currentValue: activeBridged.id } : option
      )),
    }
  } else if (!activeBridged || expectedModel === BRIDGED_CLAUDE_CARRIER_MODEL) {
    nextCap = {
      ...nextCap,
      bridgedModelId: '',
    }
  }

  const explicitEffort = tab._effortExplicit ? String(tab.effort || '').trim() : ''
  tab._sessionCapabilities = nextCap
  const selectors = getAcpRuntimeSelectors(tab._sessionCapabilities)
  if (activeBridged && incomingModelValue === BRIDGED_CLAUDE_CARRIER_MODEL && expectedModel !== BRIDGED_CLAUDE_CARRIER_MODEL) {
    tab.model = activeBridged.id
  } else if (selectors.model.currentValue) {
    tab.model = selectors.model.currentValue
  }

  if (selectors.runMode.currentValue === 'accept-edits') {
    tab.runMode = 'auto'
  } else if (selectors.runMode.currentValue && selectors.runMode.options.some(option => option.id === selectors.runMode.currentValue)) {
    tab.runMode = selectors.runMode.currentValue
  }

  const effectiveExplicitEffort = (explicitEffort && findBridgedClaudeEntry(nextCap, tab.model))
    ? clampBridgedClaudeEffort(explicitEffort, '')
    : explicitEffort
  if (effectiveExplicitEffort && selectors.effort.options.some(option => option.id === effectiveExplicitEffort)) {
    tab.effort = effectiveExplicitEffort
  } else if (selectors.effort.options.some(option => option.id === selectors.effort.currentValue)) {
    tab.effort = selectors.effort.currentValue
  } else if (selectors.effort.options.length && !selectors.effort.options.some(option => option.id === tab.effort)) {
    tab.effort = clampEffortToOptions(selectors.effort.options, tab.effort || selectors.effort.currentValue) || null
  }
  return selectors
}
