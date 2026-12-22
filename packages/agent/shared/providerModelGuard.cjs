// 双运行时共享模块：Node/Electron 主进程 require .cjs（本地 node 22.11 无
// require(esm)），vite renderer import .mjs 孪生（vite dev 不做 CJS 源码
// interop）。两文件正文必须逐字节一致（仅 exports 行不同），由
// tests/provider-model-guard.test.cjs 机械锁定——改一边必须同步另一边。
//
// Provider 模型归属校验（beta.51）
//
// 背景：切换 provider 时刻意不改写历史会话的模型（4a0e21c），但会话记录的模型名
// 属于切换前的 provider——带着它去请求新 provider 就是"模型不能调用"（切子会话后
// 指挥其他子会话报模型不可用即此因）。这里提供唯一一套"会话模型 → 当前激活
// provider 可用模型"的解析规则，两处使用：
//   - 主进程发送链路（claudeAgent.js / codexAgent.js）做权威校验：覆盖 UI 发送、
//     编排派发、排队重放、汇报推送等所有入口，不依赖会话是否在 UI 里打开过；
//   - 渲染端激活会话时用同一规则对齐显示（状态栏 / 模型面板 / 会话记录）。
//
// 规则与切 provider 时写给"当前会话 / 未发送草稿"的默认值同源
// （claudeProviderDefaults.mjs resolveClaudeProviderDefaults；CodeX 侧
// handleProviderActivated 写主模型）——历史会话在"被用到"的那一刻补上同一次切换：
//   - 会话记录的模型仍在当前 provider 的可用集合里 → 保留；
//   - 否则（属于切换前的 provider）→ 换成当前 provider 的默认档模型，会话档位
//     同步为默认档（会话在旧 provider 上选的档位不跨 provider 保留）；
//   - 无法判断（激活 provider 未配置任何模型）时保持原值，绝不凭空改写。

'use strict'

const CLAUDE_MODEL_TIERS = ['haiku', 'sonnet', 'opus', 'fable']
const LEGACY_CLAUDE_REASONING_TIER = 'reasoning'

// CodeX 模型选择器的兜底槽位（与 codeX/utils/modelSlots.mjs 共用同一常量）：
// 仅当激活 provider 的对应备选槽未配置时补位。
const CODEX_MODEL_SLOT_FALLBACKS = ['gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-5.6-luna']

function normalizeClaudeTierModels(tierModels) {
  const result = { haiku: '', sonnet: '', opus: '', fable: '' }
  if (!tierModels || typeof tierModels !== 'object') return result
  for (const tier of CLAUDE_MODEL_TIERS) {
    result[tier] = String(tierModels[tier] || '').trim()
  }
  return result
}

function normalizeClaudeTier(value) {
  const tier = String(value || '').trim().toLowerCase()
  return CLAUDE_MODEL_TIERS.includes(tier) ? tier : ''
}

// 旧数据里的 'reasoning' 档位统一归一为 'sonnet'（绝不把字面量 reasoning 当模型或档位）。
function normalizeRequestedClaudeTier(value) {
  const tier = String(value || '').trim().toLowerCase()
  if (CLAUDE_MODEL_TIERS.includes(tier)) return tier
  if (tier === LEGACY_CLAUDE_REASONING_TIER) return 'sonnet'
  return ''
}

// 模型在 provider 的 tier 表里对应的 tier（同模型占多个 tier 时取最低档）
function claudeTierOfModel(tierModels, model) {
  if (!model) return ''
  for (const tier of CLAUDE_MODEL_TIERS) {
    if (tierModels[tier] && tierModels[tier] === model) return tier
  }
  return ''
}

// 激活渠道声明的模型（默认模型 + 其他模型，字符串或 { id }）归一为去重后的真实模型 ID。
function normalizeClaudeDeclaredModels(values) {
  const result = []
  for (const value of Array.isArray(values) ? values : [values]) {
    const raw = value && typeof value === 'object' ? (value.id ?? value.model ?? value.value ?? '') : value
    const id = String(raw || '').trim()
    if (id && !result.includes(id)) result.push(id)
  }
  return result
}

/**
 * 解析 Claude 会话本次应使用的模型。
 *
 * @param {object} options
 * @param {string} [options.requestedModel] 会话记录 / UI 请求的模型名（可为空）
 * @param {string} [options.requestedTier]   会话记录的 tier（haiku|sonnet|opus|fable；旧 reasoning 归一为 sonnet）
 * @param {object} [options.activeTierModels] 激活 provider 的 tier 模型表
 * @param {string} [options.activeSelectedTier] 激活 provider 的默认 tier
 * @param {string} [options.fallbackModel]   激活 provider 的默认模型
 * @param {string} [options.activeModel]     激活渠道声明的默认模型（model）
 * @param {string[]} [options.activeModels]  激活渠道声明的其他模型（models）
 * @returns {{ model: string, tier: string, remapped: boolean, previousModel?: string }}
 */
function resolveClaudeSessionModel({
  requestedModel = '',
  requestedTier = '',
  activeTierModels = {},
  activeSelectedTier = '',
  fallbackModel = '',
  activeModel = '',
  activeModels = [],
} = {}) {
  let requested = String(requestedModel || '').trim()
  // 历史数据里模型字段可能存了旧档位字面量 'reasoning'：按“未指定模型/默认档”处理。
  if (requested.toLowerCase() === LEGACY_CLAUDE_REASONING_TIER) requested = ''
  const fallback = String(fallbackModel || '').trim()
  const tierModels = normalizeClaudeTierModels(activeTierModels)
  const tierKnown = CLAUDE_MODEL_TIERS.map(tier => tierModels[tier]).filter(Boolean)
  // 合法模型集合 = 已映射的档位模型 + 激活渠道声明的默认模型 / 其他模型
  const declaredKnown = normalizeClaudeDeclaredModels([
    fallback,
    activeModel,
    ...(Array.isArray(activeModels) ? activeModels : []),
  ])
  const known = []
  for (const model of [...tierKnown, ...declaredKnown]) {
    if (model && !known.includes(model)) known.push(model)
  }
  const recordedTier = normalizeRequestedClaudeTier(requestedTier)

  // 激活 provider 未声明任何模型（tier 表与渠道 model/models 都为空）：无从判断，保持原值
  if (known.length === 0) {
    return { model: requested || fallback, tier: recordedTier, remapped: false }
  }

  const aliasTier = normalizeClaudeTier(requested)
  // 模型属于当前激活 provider：保留，顺带补全缺失的 tier（tier 名仍走别名规则）
  if (known.includes(requested) && !aliasTier) {
    return { model: requested, tier: recordedTier || claudeTierOfModel(tierModels, requested), remapped: false }
  }

  // 默认档模型，取值顺序与 resolveClaudeProviderDefaults 的 model 一致：
  // 默认 tier 对应的模型 → 默认模型（claudeGetModel）→ 第一个已配置的档 / 声明的模型
  const defaultTier = normalizeRequestedClaudeTier(activeSelectedTier)
  const defaultModel = (defaultTier && tierModels[defaultTier]) || fallback || tierKnown[0] || declaredKnown[0]
  const defaultResolvedTier = claudeTierOfModel(tierModels, defaultModel)
    || (tierKnown.length ? defaultTier : '')
    || ''

  // 未指定模型 / tier 别名（历史数据里 model 可能存 tier 名）：别名档已配置则取
  // 别名档的模型，其余一律默认档。都不算改写（会话没有记具体模型）
  if (!requested || aliasTier) {
    if (aliasTier && tierModels[aliasTier]) {
      return { model: tierModels[aliasTier], tier: aliasTier, remapped: false }
    }
    return { model: defaultModel, tier: defaultResolvedTier, remapped: false }
  }

  // 失效模型（属于切换前的 provider）：换成当前 provider 的默认档，会话原档位不保留
  return {
    model: defaultModel,
    tier: defaultResolvedTier,
    remapped: true,
    previousModel: requested,
  }
}

/**
 * 激活 CodeX provider 的可用模型集合，镜像模型选择器与激活渠道声明：
 * 默认槽 = provider 主模型；备选槽 i = provider 备选 i，未配置则用兜底槽位 i；
 * 渠道 `models` / `activeModels` 中额外添加的模型一并纳入合法白名单，去重保序。
 */
function buildCodexActiveModelSet({ activeModel = '', activeModels = [], models: declaredModels = [], alternativeModels = [] } = {}) {
  const models = []
  const seen = new Set()
  const extractModelId = (value) => {
    const raw = value && typeof value === 'object' ? (value.id ?? value.model ?? value.value ?? '') : value
    return String(raw || '').trim()
  }
  // 与选择器同序：候选已出现过则顺延到下一个候选（备选 i 重复时由兜底槽位 i 补位）
  const pushFirst = (candidates) => {
    for (const candidate of candidates) {
      const model = extractModelId(candidate)
      if (model && !seen.has(model)) {
        models.push(model)
        seen.add(model)
        return
      }
    }
  }
  pushFirst([activeModel])
  const alts = Array.isArray(alternativeModels) ? alternativeModels : []
  for (let i = 0; i < CODEX_MODEL_SLOT_FALLBACKS.length; i++) {
    pushFirst([alts[i], CODEX_MODEL_SLOT_FALLBACKS[i]])
  }
  const extraDeclared = [
    ...(Array.isArray(activeModels) ? activeModels : []),
    ...(Array.isArray(declaredModels) ? declaredModels : []),
    ...alts.slice(CODEX_MODEL_SLOT_FALLBACKS.length),
  ]
  for (const item of extraDeclared) {
    const model = extractModelId(item)
    if (model && !seen.has(model)) {
      models.push(model)
      seen.add(model)
    }
  }
  return models
}

/**
 * 解析 CodeX 会话本次应使用的模型。
 *
 * @param {object} options
 * @param {string} [options.requestedModel]    会话记录 / UI 请求的模型名（可为空）
 * @param {string} [options.activeModel]       激活 provider 的主模型（为空视为无从判断）
 * @param {string[]} [options.activeModels]    激活 provider 渠道声明的模型列表（active.models）
 * @param {string[]} [options.models]          activeModels 别名（兼容调用方）
 * @param {string[]} [options.alternativeModels] 激活 provider 的备选模型
 * @param {string} [options.runtimeModel]      运行时默认模型（无激活 provider 时的回落）
 * @returns {{ model: string, remapped: boolean, previousModel?: string }}
 */
function resolveCodexSessionModel({
  requestedModel = '',
  activeModel = '',
  activeModels = [],
  models = [],
  alternativeModels = [],
  runtimeModel = '',
} = {}) {
  const requested = String(requestedModel || '').trim()
  const active = String(activeModel || '').trim()

  // 无激活 provider 模型：无从判断，保持原值（空则回落运行时默认）
  if (!active) {
    return { model: requested || String(runtimeModel || '').trim(), remapped: false }
  }

  const known = buildCodexActiveModelSet({ activeModel: active, activeModels, models, alternativeModels })
  if (!requested || known.includes(requested)) {
    return { model: requested || known[0], remapped: false }
  }
  return { model: known[0], remapped: true, previousModel: requested }
}

module.exports = {
  CLAUDE_MODEL_TIERS,
  LEGACY_CLAUDE_REASONING_TIER,
  CODEX_MODEL_SLOT_FALLBACKS,
  buildCodexActiveModelSet,
  resolveClaudeSessionModel,
  resolveCodexSessionModel,
}
