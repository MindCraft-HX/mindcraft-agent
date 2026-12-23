'use strict'

/**
 * Antigravity 会话的型号清单按端点过滤，以及没有存档位时下发的默认档位。
 * 依据：AGY 默认型号查证报告 §2.5、§4.1、§4.2（test-results/agy-models/report.md，CLI 1.5.31，2026-12-18）。
 *
 * CLI 会话（API Key 模式）固定提供 8 个型号，是 CLI 内置目录，与端点无关。其中三个在 MindCraft 反代上
 * 不可用：gemini-4-argon、gemini-3.7-flash、gemini-3.6-flash 请求返回 400，而 CLI 把这个 400 当成一条普通的
 * 助手消息返回（stopReason 仍是 end_turn），应用拦不住。所以按渠道的基址把它们从交给渲染端的清单里隐藏：
 *   MindCraft 反代（api.mindcraft.com.cn/antigravity）       不列 argon、3.7-flash、3.6-flash
 *   Gemini 官方（generativelanguage.googleapis.com，基址留空也是它）  只不列 gemini-4-argon（官方已弃用，新项目不能调用）
 *   其他自定义端点                                              不过滤
 * 只隐藏清单，不改任何存着的值：已经在用这三个型号的旧渠道照旧把它们下发（CLI 认这些名字）。
 */

const { toGeminiRuntimeBaseUrl } = require('../shared/channelProbe')

const RELAY_HOST = 'api.mindcraft.com.cn'
const RELAY_PATH = '/antigravity'
const RELAY_PATHS = Object.freeze(['/antigravity', '/codingplan_v1'])
const OFFICIAL_HOST = 'generativelanguage.googleapis.com'
const RELAY_HIDDEN_MODELS = Object.freeze(['gemini-4-argon', 'gemini-3.7-flash', 'gemini-3.6-flash'])
const OFFICIAL_HIDDEN_MODELS = Object.freeze(['gemini-4-argon'])
const DEFAULT_EFFORT_SUFFIXES = Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
const MODEL_OPTION_ID = 'model'
const THOUGHT_OPTION_ID = 'thought_level'

const BRIDGED_CLAUDE_CARRIER_MODEL = 'gemini-4-carbon'
const BRIDGED_CLAUDE_EFFORTS = Object.freeze(['low', 'medium', 'high'])
const BRIDGED_CLAUDE_MODELS = Object.freeze([
  Object.freeze({ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', efforts: BRIDGED_CLAUDE_EFFORTS }),
  Object.freeze({ id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: BRIDGED_CLAUDE_EFFORTS }),
])
const BRIDGED_CLAUDE_DISPLAY_NAMES = Object.freeze({
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'claude-opus-5-5': 'Claude Opus 5.5',
})
const BRIDGED_CLAUDE_ID_RE = /^(claude-(?:sonnet|opus)-5-5)(?:-(minimal|low|medium|high|xhigh|max|ultra))?$/i

/**
 * 没有存档位时下发的默认档位。新会话 CLI 默认 gemini-3.1-pro · low，只换型号会停在 low；
 * high 是会话里 5 个可用型号都提供的档位（报告 §4.2 第 2 条）。
 */
const ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL = 'high'

function optionValue(option) {
  return String(option?.value ?? option?.id ?? option?.modelId ?? '')
}

/**
 * 解析桥接 Claude 型号（兼容旧后缀如 claude-sonnet-5-5-high → baseModel: claude-sonnet-5-5, suffixEffort: high）。
 * 非 claude-{sonnet,opus}-5-5 体系返回 null。
 */
function parseBridgedClaudeModel(modelId = '') {
  const trimmed = String(modelId || '').trim()
  const match = BRIDGED_CLAUDE_ID_RE.exec(trimmed)
  if (!match) return null
  const baseModel = match[1].toLowerCase()
  const suffixEffort = match[2] ? match[2].toLowerCase() : ''
  return {
    baseModel,
    suffixEffort,
    displayName: BRIDGED_CLAUDE_DISPLAY_NAMES[baseModel] || baseModel,
  }
}

function isBridgedClaudeModelId(modelId = '') {
  return Boolean(parseBridgedClaudeModel(modelId))
}

/**
 * 将桥接 Claude 的思考档位夹紧到网关支持的 ['low', 'medium', 'high']（xhigh/max/ultra → high，minimal → low）。
 */
function clampBridgedClaudeEffort(effort = '', fallback = ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL) {
  const raw = String(effort || '').trim().toLowerCase()
  if (!raw) return fallback
  if (BRIDGED_CLAUDE_EFFORTS.includes(raw)) return raw
  if (raw === 'minimal') return 'low'
  if (raw === 'xhigh' || raw === 'max' || raw === 'ultra') return 'high'
  return fallback || ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL
}

function resolveBridgedClaudeSelection({
  model = '',
  thoughtLevel = '',
  defaultThoughtLevel = ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL,
} = {}) {
  const parsed = parseBridgedClaudeModel(model)
  if (!parsed) return null
  const rawEffort = String(thoughtLevel || parsed.suffixEffort || defaultThoughtLevel || ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL).trim()
  const effort = clampBridgedClaudeEffort(rawEffort, ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL)
  return {
    baseModel: parsed.baseModel,
    displayName: parsed.displayName,
    suffixEffort: parsed.suffixEffort,
    effort,
    carrierModel: BRIDGED_CLAUDE_CARRIER_MODEL,
    targetModel: `${parsed.baseModel}-${effort}`,
  }
}

function normalizeBridgedClaudeModelList(models = []) {
  const seen = new Set()
  const normalized = []
  for (const raw of Array.isArray(models) ? models : []) {
    const id = String(typeof raw === 'string' ? raw : (raw?.id ?? raw?.value ?? raw?.modelId ?? '')).trim()
    if (!id) continue
    const parsed = parseBridgedClaudeModel(id)
    const cleanId = parsed ? parsed.baseModel : id
    if (seen.has(cleanId)) continue
    seen.add(cleanId)
    normalized.push(cleanId)
  }
  return normalized
}

function normalizeBridgedClaudeConfig({ model = '', thoughtLevel = '', models = [] } = {}) {
  const rawModel = String(model || '').trim()
  const rawThought = String(thoughtLevel || '').trim()
  const parsed = parseBridgedClaudeModel(rawModel)
  const nextModel = parsed ? parsed.baseModel : rawModel
  const nextThought = parsed
    ? (rawThought ? clampBridgedClaudeEffort(rawThought, '') : (parsed.suffixEffort ? clampBridgedClaudeEffort(parsed.suffixEffort, '') : ''))
    : rawThought
  const nextModels = normalizeBridgedClaudeModelList(Array.isArray(models) ? models : [])
  if (nextModel && !nextModels.includes(nextModel)) nextModels.unshift(nextModel)
  return {
    model: nextModel,
    thoughtLevel: nextThought,
    models: nextModels,
  }
}

/** 渠道基址属于哪一类端点：relay（MindCraft 反代，含 /antigravity 与 /codingplan_v1）/ official（Gemini 官方）/ custom（其它）。 */
function antigravityEndpointKind(baseUrl = '') {
  const text = String(baseUrl || '').trim().replace(/\/+$/, '').replace(/\/v1beta$/i, '')
  if (!text) return 'official'
  let parsed
  try {
    parsed = new URL(text)
  } catch (_) {
    return 'custom'
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'custom'
  const host = parsed.hostname.toLowerCase()
  const relayPath = parsed.pathname.replace(/\/+$/, '').toLowerCase()
  if (
    host === RELAY_HOST
    && RELAY_PATHS.some(prefix => relayPath === prefix || relayPath.startsWith(`${prefix}/`))
  ) {
    return 'relay'
  }
  if (host === OFFICIAL_HOST) return 'official'
  return 'custom'
}

/**
 * Antigravity 运行时 Gemini 基址解析：当渠道配置为 `api.mindcraft.com.cn/codingplan_v1`（含末尾斜杠或 `/v1`）时，
 * 自动重写为同 origin 的 `${origin}/antigravity`，避免 `agy.exe` 拼接 `/v1beta/models/...` 时产生 `/v1/v1beta` 404。
 */
function resolveAntigravityGeminiBaseUrl(baseUrl = '') {
  return toGeminiRuntimeBaseUrl(baseUrl)
}

function runtimeDeclaresBridgedClaude(runtime = {}) {
  if (!runtime || typeof runtime !== 'object') return false
  if (isBridgedClaudeModelId(runtime.model)) return true
  for (const list of [runtime.models, runtime.modelOptions]) {
    if (Array.isArray(list) && list.some(item => isBridgedClaudeModelId(typeof item === 'string' ? item : item?.id))) {
      return true
    }
  }
  return false
}

/**
 * 是否需要为当前 API Key 渠道启用本地 Claude 流式回环桥：
 * - MindCraft 反代（relay）默认启用；
 * - 自定义非官方网关且渠道配置了 claude-sonnet-5-5 / claude-opus-5-5（或显式 enableClaudeRelay）时启用；
 * - Google 官方直连端点与账号模式不启用。
 */
function shouldEnableClaudeRelayProxy(runtime = {}) {
  if (!runtime || typeof runtime !== 'object') return false
  if (runtime.authMode === 'account' || runtime.source === 'account') return false
  const baseUrl = String(runtime.baseUrl || '').trim()
  if (!baseUrl) return false
  if (runtime.enableClaudeRelay === true) return true
  const kind = antigravityEndpointKind(baseUrl)
  if (kind === 'official') return false
  return kind === 'relay' || runtimeDeclaresBridgedClaude(runtime)
}

/**
 * 反代端点 `/v1beta/models` 探测结果归一：将网关返回的 6 个 `claude-{sonnet,opus}-5-5-{low,medium,high}`
 * 自动归并为两个干净的基名选项 `claude-sonnet-5-5`（Claude Sonnet 5.5）与 `claude-opus-5-5`（Claude Opus 5.5）。
 */
function normalizeAntigravityEndpointModels(models = [], baseUrl = '') {
  const list = Array.isArray(models) ? models : []
  if (antigravityEndpointKind(baseUrl) === 'official') return list
  const seen = new Set()
  const normalized = []
  for (const entry of list) {
    const rawId = String(typeof entry === 'string' ? entry : (entry?.id ?? entry?.name ?? '')).trim()
    if (!rawId) continue
    const parsed = parseBridgedClaudeModel(rawId)
    if (parsed) {
      if (seen.has(parsed.baseModel)) continue
      seen.add(parsed.baseModel)
      normalized.push({ id: parsed.baseModel, name: parsed.displayName })
      continue
    }
    if (seen.has(rawId)) continue
    seen.add(rawId)
    normalized.push(typeof entry === 'object' && entry !== null ? { ...entry, id: rawId } : { id: rawId, name: '' })
  }
  return normalized
}

/** 这个端点上不列给用户的会话型号（基名）。 */
function hiddenSessionModels(baseUrl = '') {
  const kind = antigravityEndpointKind(baseUrl)
  if (kind === 'relay') return [...RELAY_HIDDEN_MODELS]
  if (kind === 'official') return [...OFFICIAL_HIDDEN_MODELS]
  return []
}

/** “基名-档位”去掉档位后缀（档位词表优先用会话自己报告的 thought_level 选项）。 */
function antigravityBaseModelName(modelId = '', effortSuffixes = []) {
  const id = String(modelId || '')
  const suffixes = [...new Set([...(Array.isArray(effortSuffixes) ? effortSuffixes : []), ...DEFAULT_EFFORT_SUFFIXES])]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  const suffix = suffixes.find(value => id.endsWith(`-${value}`) && id.length > value.length + 1)
  return suffix ? id.slice(0, -(suffix.length + 1)) : id
}

function thoughtLevelOptionIds(configOptions) {
  const option = (Array.isArray(configOptions) ? configOptions : []).find(item => item?.id === THOUGHT_OPTION_ID)
  return (Array.isArray(option?.options) ? option.options : []).map(optionValue).filter(Boolean)
}

function capabilitiesOfferCarrierModel(capabilities, levels = []) {
  const modelOption = (Array.isArray(capabilities?.configOptions) ? capabilities.configOptions : [])
    .find(item => item?.id === MODEL_OPTION_ID)
  if (Array.isArray(modelOption?.options) && modelOption.options.some(item => optionValue(item) === BRIDGED_CLAUDE_CARRIER_MODEL)) {
    return true
  }
  const available = capabilities?.models?.availableModels
  if (Array.isArray(available)) {
    return available.some(item => antigravityBaseModelName(optionValue(item) || String(item || ''), levels) === BRIDGED_CLAUDE_CARRIER_MODEL)
  }
  return false
}

/**
 * 把会话能力（ACP session/new 的结果、config_options 更新、set_* 的返回）里不能列的型号去掉，
 * 并在反代/允许桥接的会话上附带 `bridgedClaudeModels` 元数据；
 * 当当前会话处于桥接 Claude 模型态（`bridgedSelection`）时，将 CLI 回报的载体 `currentValue = 'gemini-4-carbon'`
 * 还原为真实选择的 `claude-sonnet-5-5` / `claude-opus-5-5`，防止载体名回写污染界面或状态栏。
 */
function filterSessionCapabilities(capabilities, baseUrl = '', options = {}) {
  if (!capabilities || typeof capabilities !== 'object') return capabilities
  const hidden = hiddenSessionModels(baseUrl)
  const levels = thoughtLevelOptionIds(capabilities.configOptions)
  const allowBridgedClaude = options?.allowBridgedClaude === true
    || (options?.allowBridgedClaude !== false && antigravityEndpointKind(baseUrl) === 'relay')
  const shouldAttachBridgedClaude = allowBridgedClaude && capabilitiesOfferCarrierModel(capabilities, levels)
  const bridgedBaseModel = String(options?.bridgedSelection?.baseModel || '').trim()
  const bridgedEffort = String(options?.bridgedSelection?.effort || '').trim()

  if (!hidden.length && !shouldAttachBridgedClaude && !bridgedBaseModel) return capabilities

  let changed = false
  const configOptions = Array.isArray(capabilities.configOptions)
    ? capabilities.configOptions.map(option => {
      if (option?.id === MODEL_OPTION_ID) {
        let nextOption = option
        if (Array.isArray(option.options) && hidden.length) {
          const filteredOptions = option.options.filter(item => !hidden.includes(optionValue(item)))
          if (filteredOptions.length !== option.options.length) {
            changed = true
            nextOption = { ...nextOption, options: filteredOptions }
          }
        }
        if (bridgedBaseModel && nextOption.currentValue !== bridgedBaseModel) {
          changed = true
          nextOption = { ...nextOption, currentValue: bridgedBaseModel }
        }
        return nextOption
      }
      if (option?.id === THOUGHT_OPTION_ID && bridgedBaseModel && bridgedEffort && option.currentValue !== bridgedEffort) {
        changed = true
        return { ...option, currentValue: bridgedEffort }
      }
      return option
    })
    : capabilities.configOptions

  const models = capabilities.models && typeof capabilities.models === 'object' && Array.isArray(capabilities.models.availableModels)
    ? (() => {
      if (!hidden.length) return capabilities.models
      const availableModels = capabilities.models.availableModels.filter(item => !hidden.includes(antigravityBaseModelName(item?.modelId ?? item?.id ?? item, levels)))
      if (availableModels.length === capabilities.models.availableModels.length) return capabilities.models
      changed = true
      return { ...capabilities.models, availableModels }
    })()
    : capabilities.models

  const extra = {}
  if (shouldAttachBridgedClaude) {
    changed = true
    extra.bridgedClaudeModels = BRIDGED_CLAUDE_MODELS.map(item => ({
      id: item.id,
      name: item.name,
      efforts: [...item.efforts],
    }))
  }
  if (bridgedBaseModel) {
    changed = true
    extra.bridgedModelId = bridgedBaseModel
  }

  return changed ? { ...capabilities, configOptions, models, ...extra } : capabilities
}

/** 会话更新（sessionUpdate 事件）里的 configOptions 同样过滤并防载体回写污染；不带 configOptions 的事件原样返回。 */
function filterSessionUpdate(event, baseUrl = '', options = {}) {
  const update = event?.update
  if (!update || !Array.isArray(update.configOptions)) return event
  const filtered = filterSessionCapabilities(
    { configOptions: update.configOptions },
    baseUrl,
    { allowBridgedClaude: false, bridgedSelection: options?.bridgedSelection || null },
  )
  return filtered.configOptions === update.configOptions ? event : { ...event, update: { ...update, configOptions: filtered.configOptions } }
}

module.exports = {
  ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL,
  BRIDGED_CLAUDE_CARRIER_MODEL,
  BRIDGED_CLAUDE_DISPLAY_NAMES,
  BRIDGED_CLAUDE_EFFORTS,
  BRIDGED_CLAUDE_MODELS,
  OFFICIAL_HIDDEN_MODELS,
  RELAY_HIDDEN_MODELS,
  antigravityBaseModelName,
  antigravityEndpointKind,
  clampBridgedClaudeEffort,
  filterSessionCapabilities,
  filterSessionUpdate,
  hiddenSessionModels,
  isBridgedClaudeModelId,
  normalizeAntigravityEndpointModels,
  normalizeBridgedClaudeConfig,
  normalizeBridgedClaudeModelList,
  parseBridgedClaudeModel,
  resolveAntigravityGeminiBaseUrl,
  resolveBridgedClaudeSelection,
  runtimeDeclaresBridgedClaude,
  shouldEnableClaudeRelayProxy,
}
