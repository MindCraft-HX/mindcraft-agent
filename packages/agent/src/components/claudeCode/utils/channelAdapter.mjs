import { genericRead, genericWrite, validateChannelDraft } from '../../agentCommon/utils/channelFormDraft.mjs'

const CLAUDE_TIERS = ['haiku', 'sonnet', 'opus', 'fable']
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const TIER_ENV = {
  haiku: 'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  sonnet: 'ANTHROPIC_DEFAULT_SONNET_MODEL',
  opus: 'ANTHROPIC_DEFAULT_OPUS_MODEL',
  fable: 'ANTHROPIC_DEFAULT_FABLE_MODEL',
}
const MIND_CRAFT_APP_LOCALES = ['zh-CN', 'en-US']

function cloneJson(value) {
  if (value == null || typeof value !== 'object') return value
  try { return JSON.parse(JSON.stringify(value)) } catch (_) { return { ...value } }
}

function trim(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function nonTierModel(value) {
  const model = trim(value)
  if (!model) return ''
  const lower = model.toLowerCase()
  if (CLAUDE_TIERS.includes(lower) || lower === 'reasoning') return ''
  return model
}

function matchClaudeTierForModel(tierModels, model, preferredTier = '') {
  const target = trim(model)
  if (!target) return ''
  const preferred = normalizeTier(preferredTier)
  if (preferred && trim(tierModels?.[preferred]) === target) return preferred
  return CLAUDE_TIERS.find(tier => trim(tierModels?.[tier]) === target) || ''
}

/** 模型 ID 列表去重保序（兼容字符串与 { id } 条目）。 */
function uniqueModelIds(values) {
  const ids = []
  for (const value of Array.isArray(values) ? values : []) {
    const raw = value && typeof value === 'object' ? (value.id ?? value.model ?? value.value ?? '') : value
    const id = trim(String(raw || ''))
    if (id && !ids.includes(id)) ids.push(id)
  }
  return ids
}

/** 白名单槽位（reasoning 槽位迁移：保留旧值到 config env 的 reasoning 字段后由主进程处理，界面不再展示）。 */
export function normalizeClaudeTierModels(source = {}) {
  const stored = source?.tierModels && typeof source.tierModels === 'object' ? source.tierModels : {}
  const env = source?.config?.env && typeof source.config.env === 'object' ? source.config.env : {}
  const out = {}
  for (const tier of CLAUDE_TIERS) {
    out[tier] = trim(stored[tier] || env[TIER_ENV[tier]])
  }
  return out
}

function normalizeTier(value) {
  const tier = trim(value).toLowerCase()
  return CLAUDE_TIERS.includes(tier) ? tier : ''
}

function normalizeEffort(value) {
  const effort = trim(value).toLowerCase()
  return CLAUDE_EFFORTS.includes(effort) ? effort : ''
}

/** 已存渠道（公开形状或旧形状）→ 公共渠道表单草稿（旧版四档 + 主档位语义）。 */
export function readClaudeChannelProvider(provider = {}) {
  const source = provider && typeof provider === 'object' ? provider : {}
  const config = source.config && typeof source.config === 'object' && !Array.isArray(source.config)
    ? source.config
    : {}
  const env = config.env && typeof config.env === 'object' ? config.env : {}
  const draft = genericRead(source)
  const tierModels = normalizeClaudeTierModels(source)
  const explicitTier = normalizeTier(source.selectedTier)
    || normalizeTier(config.model)
    || normalizeTier(source.model)
  // 旧版主模型来自主档位槽位；旧渠道已有的档位映射一律保留，不因默认模型字段而改写。
  const declaredDefault = nonTierModel(source.model)
    || nonTierModel(config.model)
    || nonTierModel(env.ANTHROPIC_MODEL)
  let selectedTier = explicitTier || matchClaudeTierForModel(tierModels, declaredDefault) || 'sonnet'
  if (!trim(tierModels[selectedTier]) && declaredDefault) {
    const matchedTier = matchClaudeTierForModel(tierModels, declaredDefault)
    if (explicitTier && matchedTier) selectedTier = matchedTier
    else tierModels[selectedTier] = declaredDefault
  }
  const mainModel = trim(tierModels[selectedTier]) || ''
  draft.model = mainModel
  draft.models = mainModel ? [mainModel] : []
  delete draft.otherModels
  draft.key = String(source.key || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || config.key || '')
  draft.url = String(source.url || '')
  draft.website = String(source.website || '')
  draft.language = MIND_CRAFT_APP_LOCALES.includes(source.language) ? source.language : 'zh-CN'
  draft.effortLevel = normalizeEffort(source.effortLevel || source.config?.effortLevel) || 'medium'
  draft.permissionPolicy = ['ask', 'allow_all', 'read_only'].includes(source.permissionPolicy)
    ? source.permissionPolicy
    : 'ask'
  draft.selectedTier = selectedTier
  draft.tierModels = tierModels
  draft.config = cloneJson(config)
  delete draft.clearApiKey
  delete draft._configText
  delete draft._configError
  return draft
}

/** 去掉 App 自有/凭据字段，保留官方 settings.json 形状与未知字段。 */
export function sanitizeClaudeSettingsConfig(config = {}) {
  const parsed = config && typeof config === 'object' && !Array.isArray(config) ? cloneJson(config) : {}
  for (const key of [
    'reasoningEffort', 'apiFormat', 'key', 'url', 'apiKey', 'primaryApiKey',
    'baseURL', 'apiBaseUrl', 'permissionPolicy', 'theme', 'website', 'note',
  ]) delete parsed[key]
  if (MIND_CRAFT_APP_LOCALES.includes(parsed.language)) delete parsed.language
  for (const key of [
    'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL',
    'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL',
    'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL', 'ANTHROPIC_REASONING_MODEL',
  ]) delete parsed[key]
  if (parsed.env && typeof parsed.env === 'object') {
    const env = { ...parsed.env }
    for (const key of [
      'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL',
      'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL',
      'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL', 'ANTHROPIC_REASONING_MODEL',
    ]) delete env[key]
    if (Object.keys(env).length) parsed.env = env
    else delete parsed.env
  }
  return parsed
}

/** 按当前草稿把 env 映射写进 config（保留其它配置项）。 */
export function syncClaudeConfigFromDraft(draft = {}) {
  const config = sanitizeClaudeSettingsConfig(draft.config || {})
  const env = config.env && typeof config.env === 'object' ? { ...config.env } : {}
  const key = trim(draft.key)
  const url = trim(draft.url)
  if (key) env.ANTHROPIC_AUTH_TOKEN = key
  if (url) env.ANTHROPIC_BASE_URL = url
  const tiers = draft.tierModels && typeof draft.tierModels === 'object' ? draft.tierModels : {}
  for (const tier of CLAUDE_TIERS) {
    const value = trim(tiers[tier])
    if (value) env[TIER_ENV[tier]] = value
    else delete env[TIER_ENV[tier]]
  }
  delete env.ANTHROPIC_REASONING_MODEL
  const selectedTier = normalizeTier(draft.selectedTier) || 'sonnet'
  // 旧版/主档位语义：model 与 ANTHROPIC_MODEL 始终指向主档位槽位的真实模型 ID；
  // 槽位为空时删除而不是回落到陈旧的 tier 名（如 sonnet）。
  const primaryModel = trim(tiers[selectedTier]) || ''
  if (primaryModel) {
    env.ANTHROPIC_MODEL = primaryModel
    config.model = primaryModel
  } else {
    delete env.ANTHROPIC_MODEL
    delete config.model
  }
  if (Object.keys(env).length) config.env = env
  else delete config.env
  const effort = normalizeEffort(draft.effortLevel)
  if (effort) config.effortLevel = effort
  else delete config.effortLevel
  return config
}

/** 公共渠道表单草稿 → 主进程存储行（旧版四档 + 主档位；保留未知字段与已有档位映射）。 */
export function writeClaudeChannelProvider(draft = {}, ctx = {}) {
  const row = genericWrite(draft, ctx)
  delete row.otherModels
  delete row.extras
  delete row.clearApiKey
  delete row._configText
  delete row._configError
  row.name = String(draft.name ?? '').trim()
  row.note = String(draft.note ?? '').trim()
  row.url = String(draft.url ?? '').trim()
  row.key = String(draft.key ?? '')
  row.website = String(draft.website ?? '').trim()
  row.language = MIND_CRAFT_APP_LOCALES.includes(draft.language) ? draft.language : 'zh-CN'
  row.effortLevel = normalizeEffort(draft.effortLevel) || 'medium'
  delete row.effort
  row.permissionPolicy = ['ask', 'allow_all', 'read_only'].includes(draft.permissionPolicy)
    ? draft.permissionPolicy
    : 'ask'
  const tiers = draft.tierModels && typeof draft.tierModels === 'object'
    ? normalizeClaudeTierModels({ tierModels: draft.tierModels })
    : normalizeClaudeTierModels({ config: draft.config })
  const selectedTier = normalizeTier(draft.selectedTier)
    || normalizeTier(draft.config?.model)
    || normalizeTier(draft.model)
    || 'sonnet'
  if (!trim(tiers[selectedTier])) {
    const fallbackModel = nonTierModel(draft.model)
      || nonTierModel(draft.config?.model)
      || nonTierModel(draft.config?.env?.ANTHROPIC_MODEL)
    if (fallbackModel) tiers[selectedTier] = fallbackModel
  }
  const mainModel = trim(tiers[selectedTier]) || ''
  row.tierModels = tiers
  row.selectedTier = selectedTier
  const priorModels = Array.isArray(row.models) ? row.models : (Array.isArray(draft.models) ? draft.models : [])
  const declaredModels = uniqueModelIds([
    mainModel,
    ...CLAUDE_TIERS.map(tier => tiers[tier]),
    ...priorModels,
  ])
  row.model = mainModel
  row.models = declaredModels
  row.config = syncClaudeConfigFromDraft({ ...draft, tierModels: tiers, selectedTier, model: mainModel })
  return row
}

export function validateClaudeChannelDraft(draft = {}, ctx = {}) {
  const baseError = validateChannelDraft(draft, { hadApiKey: ctx.hadApiKey, requireUrl: false })
  if (baseError) return baseError
  if (draft._configError) return { key: 'settings.configJsonFormatError', params: {} }
  const key = String(draft.key ?? '').trim()
  const url = String(draft.url ?? '').trim()
  // 旧 ProviderForm 规则：非官方 Key 必须填写名称与 Base URL；官方 Key 也仍要求名称（公共规则已校验）。
  if (key) {
    const lower = key.toLowerCase()
    const isOfficial = lower.startsWith('sk-ant-') || lower.startsWith('sk-sy-')
    if (!isOfficial && !url) return { key: 'settings.pleaseSetBaseUrl', params: {} }
  }
  return null
}

/** 列表行/持久化前清理：去掉 UI 临时字段。 */
export function cleanClaudeChannelProvider(provider = {}) {
  const clone = cloneJson(provider) || {}
  delete clone.clearApiKey
  delete clone.otherModels
  delete clone.extras
  delete clone._configText
  delete clone._configError
  delete clone.effort
  return clone
}

export const claudeChannelAdapter = {
  read: readClaudeChannelProvider,
  write: writeClaudeChannelProvider,
  validate: validateClaudeChannelDraft,
  cleanProvider: cleanClaudeChannelProvider,
  clean: cleanClaudeChannelProvider,
}
