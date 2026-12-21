const ACP_RUN_MODE_SEMANTICS = Object.freeze({
  default: 'ask',
  plan: 'plan',
})

const EFFORT_ORDER = Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
export const ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL = 'high'
export const ANTIGRAVITY_DEFAULT_API_KEY_THOUGHT_LEVEL = ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL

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

function configuredBaseModels(capabilities) {
  const configured = getAcpConfigOption(capabilities, 'model')?.options
  const ids = (Array.isArray(configured) ? configured : [])
    .map(optionValue)
    .filter(Boolean)
  const baseSet = new Set(ids)
  const sortedBases = [...baseSet].sort((a, b) => b.length - a.length)
  return { baseSet, sortedBases }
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

export function resolveAcpBaseModel(capabilities, selectedModel = '') {
  const cap = normalizeAcpCapabilities(capabilities)
  const { baseSet, sortedBases } = configuredBaseModels(cap)
  const current = String(
    selectedModel
    || getAcpConfigOption(cap, 'model')?.currentValue
    || cap.models?.currentModelId
    || '',
  )
  if (baseSet.has(current)) return current
  const matchedBase = sortedBases.find(base => current.startsWith(`${base}-`) && current.length > base.length + 1)
  if (matchedBase) return matchedBase
  const levels = runtimeThoughtVocabulary(cap).map(option => option.id)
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

  const vocabulary = runtimeThoughtVocabulary(cap)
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
    const id = String(typeof raw === 'string' ? raw : (raw?.id ?? raw?.value ?? '')).trim()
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
 * 渠道声明的型号清单（默认模型在前）作为输入框可选模型的范围：
 *   - 声明了且当前 ACP 会话提供的型号：按声明顺序列出，可正常切换；
 *   - 声明了但 ACP 会话不提供的型号：保留真实模型 ID 并显示“当前会话不可切换”徽标，选项禁用；
 *   - 未声明的 ACP 型号（例如没勾选的 gemini-3.1-pro）：不进入列表；
 *   - 没声明清单（账号模式 / 未配置渠道 / 旧数据）时不筛选，完全沿用 ACP 运行时清单。
 */
export function getChannelFilteredAcpSelectors(capabilities, channelModels = [], { selectedModel = '', explicit = false } = {}) {
  const cap = normalizeAcpCapabilities(capabilities)
  const raw = getAcpRuntimeSelectors(cap, selectedModel)
  const declared = normalizeChannelModelIds(channelModels)
  if (!declared.length) {
    const picked = explicit ? String(selectedModel || '').trim() : ''
    if (!picked || !raw.model.options.some(option => option.id === picked)) return raw
    const effortOptions = deriveAcpThoughtLevels(cap, picked)
    const rawEffortCurrent = String(raw.effort.currentValue || '').trim()
    const effortCurrent = effortOptions.some(option => option.id === rawEffortCurrent)
      ? rawEffortCurrent
      : (effortOptions[0]?.id || '')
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
  const explicitOption = explicit ? options.find(option => option.id === String(selectedModel || '').trim()) : null
  // 未显式选择时按渠道声明的顺序取默认模型（声明清单默认模型排第一），而不是沿用 CLI 新会话自带的
  // gemini-3.1-pro 当前值——否则渠道默认模型与勾选范围形同虚设。
  const currentValue = explicitOption?.id
    || supported[0]?.id
    || options[0]?.id
    || ''

  const effortOptions = currentValue ? deriveAcpThoughtLevels(cap, currentValue) : []
  const rawEffortCurrent = String(raw.effort.currentValue || '').trim()
  const effortCurrent = effortOptions.some(option => option.id === rawEffortCurrent)
    ? rawEffortCurrent
    : (effortOptions[0]?.id || '')

  return {
    model: { options, currentValue },
    effort: { options: effortOptions, currentValue: effortCurrent },
    runMode: raw.runMode,
  }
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

export function applyAcpRuntimeCapabilities(tab, source = {}) {
  if (!tab) return null
  const explicitEffort = tab._effortExplicit ? String(tab.effort || '').trim() : ''
  tab._sessionCapabilities = normalizeAcpCapabilities(source)
  const selectors = getAcpRuntimeSelectors(tab._sessionCapabilities)
  if (selectors.model.currentValue) tab.model = selectors.model.currentValue
  if (selectors.runMode.currentValue === 'accept-edits') {
    tab.runMode = 'auto'
  } else if (selectors.runMode.currentValue && selectors.runMode.options.some(option => option.id === selectors.runMode.currentValue)) {
    tab.runMode = selectors.runMode.currentValue
  }
  if (explicitEffort && selectors.effort.options.some(option => option.id === explicitEffort)) {
    tab.effort = explicitEffort
  } else if (selectors.effort.options.some(option => option.id === selectors.effort.currentValue)) {
    tab.effort = selectors.effort.currentValue
  } else if (selectors.effort.options.length && !selectors.effort.options.some(option => option.id === tab.effort)) {
    tab.effort = selectors.effort.currentValue || null
  }
  return selectors
}
