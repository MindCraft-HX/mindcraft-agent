const CLAUDE_TIERS = ['haiku', 'sonnet', 'opus', 'fable']
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

function trim(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeTier(value) {
  const tier = trim(value).toLowerCase()
  return CLAUDE_TIERS.includes(tier) ? tier : ''
}

function normalizeEffort(value) {
  const effort = trim(value).toLowerCase()
  // sdk.d.ts EffortLevel / Options.effort 包含 max。当前 renderer 拿不到
  // supportedModels() 的 supportedEffortLevels，五档统一透传；SDK 会对
  // 当前模型不支持的档位自行降级，不能在 MindCraft 先削成 xhigh。
  return CLAUDE_EFFORTS.includes(effort) ? effort : ''
}

export function resolveClaudeProviderDefaults(provider = {}, fallback = {}) {
  const config = provider?.config && typeof provider.config === 'object' ? provider.config : {}
  const env = config?.env && typeof config.env === 'object' ? config.env : {}
  const storedModels = provider?.tierModels && typeof provider.tierModels === 'object'
    ? provider.tierModels
    : {}
  const tierModels = {
    haiku: trim(storedModels.haiku || env.ANTHROPIC_DEFAULT_HAIKU_MODEL),
    sonnet: trim(storedModels.sonnet || env.ANTHROPIC_DEFAULT_SONNET_MODEL),
    opus: trim(storedModels.opus || env.ANTHROPIC_DEFAULT_OPUS_MODEL),
    fable: trim(storedModels.fable || env.ANTHROPIC_DEFAULT_FABLE_MODEL || env.ANTHROPIC_REASONING_MODEL),
  }

  const legacyReasoning = trim(storedModels.reasoning || env.ANTHROPIC_REASONING_MODEL)
  let selectedTier = normalizeTier(provider?.selectedTier) || normalizeTier(config?.model)
  const concreteModel = !normalizeTier(config?.model)
    ? trim(config?.model || env.ANTHROPIC_MODEL)
    : trim(env.ANTHROPIC_MODEL)
  if (!selectedTier && concreteModel) {
    selectedTier = CLAUDE_TIERS.find(tier => tierModels[tier] === concreteModel) || ''
  }
  selectedTier = selectedTier || normalizeTier(fallback?.selectedTier) || 'sonnet'
  // 旧版/主档位语义：主档位槽位的模型即主模型；选中槽为空时用旧具体模型补入，避免丢失。
  if (!tierModels[selectedTier] && concreteModel) tierModels[selectedTier] = concreteModel

  const effortLevel = normalizeEffort(provider?.effortLevel)
    || normalizeEffort(config?.effortLevel)
    || normalizeEffort(fallback?.effortLevel)
    || 'medium'

  return {
    selectedTier,
    effortLevel,
    tierModels,
    model: tierModels[selectedTier] || concreteModel || '',
  }
}

export function shouldApplyClaudeProviderDefaultsToChat(chat = {}, activeChatId = '') {
  if (activeChatId && chat?.id === activeChatId) return true
  if (chat?.cliSessionId || chat?.filePath) return false
  return !(chat?.messages || []).some(message => message?.role === 'user' || message?.role === 'assistant')
}
