'use strict';

const CLAUDE_TIER_KEYS = ['haiku', 'sonnet', 'opus', 'fable'];
// 旧数据里出现过的槽位/别名（reasoning 已移除，读入时迁移成普通模型 / 默认档）。
const LEGACY_TIER_ALIASES = ['haiku', 'sonnet', 'opus', 'fable', 'reasoning'];
const LEGACY_REASONING_TIER = 'reasoning';
const CLAUDE_TIER_ENV_KEYS = {
  haiku: 'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  sonnet: 'ANTHROPIC_DEFAULT_SONNET_MODEL',
  opus: 'ANTHROPIC_DEFAULT_OPUS_MODEL',
  fable: 'ANTHROPIC_DEFAULT_FABLE_MODEL',
};
const MINDCRAFT_APP_LOCALES = ['zh-CN', 'en-US'];

function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function isClaudeTier(value) {
  return CLAUDE_TIER_KEYS.includes(String(value || '').trim().toLowerCase());
}

function isLegacyTierAlias(value) {
  return LEGACY_TIER_ALIASES.includes(String(value || '').trim().toLowerCase());
}

function uniqueStrings(values) {
  const seen = new Set();
  const result = [];
  for (const value of Array.isArray(values) ? values : []) {
    const text = typeof value === 'string' ? value.trim() : trimString(value?.id || value?.value);
    if (text && !seen.has(text)) {
      seen.add(text);
      result.push(text);
    }
  }
  return result;
}

function normalizeSelectedTier(value) {
  const tier = trimString(value).toLowerCase();
  if (CLAUDE_TIER_KEYS.includes(tier)) return tier;
  // 旧 'reasoning' 与非白名单值统一归一为 'sonnet'（绝不把 reasoning 当档位交给 CLI）。
  if (tier) return 'sonnet';
  return '';
}

function normalizeClaudeTierData(config = {}, metadata = {}) {
  const env = config && typeof config.env === 'object' && config.env ? config.env : {};
  const rawTiers = metadata?.tierModels && typeof metadata.tierModels === 'object' ? metadata.tierModels : {};
  const legacyReasoning = trimString(rawTiers[LEGACY_REASONING_TIER] || env.ANTHROPIC_REASONING_MODEL);
  const tierModels = {
    haiku: trimString(rawTiers.haiku || env.ANTHROPIC_DEFAULT_HAIKU_MODEL),
    sonnet: trimString(rawTiers.sonnet || env.ANTHROPIC_DEFAULT_SONNET_MODEL),
    opus: trimString(rawTiers.opus || env.ANTHROPIC_DEFAULT_OPUS_MODEL),
    fable: trimString(rawTiers.fable || env.ANTHROPIC_DEFAULT_FABLE_MODEL),
  };

  const configModel = trimString(config?.model);
  const envModel = trimString(env.ANTHROPIC_MODEL);
  const metaModel = trimString(metadata?.model);
  const concreteModel = !isLegacyTierAlias(configModel)
    ? configModel
    : (!isLegacyTierAlias(envModel) ? envModel : '');

  let selectedTier = normalizeSelectedTier(metadata?.selectedTier);
  if (!selectedTier && isClaudeTier(configModel)) selectedTier = configModel.toLowerCase();
  if (!selectedTier && String(configModel).trim().toLowerCase() === LEGACY_REASONING_TIER) selectedTier = 'sonnet';
  if (!selectedTier && concreteModel) {
    selectedTier = CLAUDE_TIER_KEYS.find(tier => tierModels[tier] === concreteModel) || 'sonnet';
  }
  if (!selectedTier) selectedTier = 'sonnet';

  if (concreteModel && !tierModels[selectedTier]) {
    tierModels[selectedTier] = concreteModel;
  }

  const existingModels = Array.isArray(metadata?.models) ? metadata.models : [];
  // 旧版/主档位语义：主模型是主档位槽位映射的真实模型 ID；槽位为空时才回落到
  // 旧统一模型/具体模型/旧 reasoning，旧档位映射本身保持原样。
  let model = tierModels[selectedTier] || tierModels.sonnet || '';
  if (!model && !isLegacyTierAlias(metaModel)) model = metaModel;
  if (!model && concreteModel) model = concreteModel;
  // 旧 reasoning 槽位：并入普通模型集合；只有没有任何可用档位模型时才用它作默认模型。
  if (!model && legacyReasoning) model = legacyReasoning;

  const models = uniqueStrings([
    model,
    ...existingModels,
    ...(legacyReasoning ? [legacyReasoning] : []),
    ...CLAUDE_TIER_KEYS.map(key => tierModels[key]),
  ]);

  return { tierModels, selectedTier, model, models, legacyReasoningModel: legacyReasoning };
}

function normalizeClaudeStoredConfig(config = {}, tierDataOverride = null) {
  const source = config && typeof config === 'object' ? { ...config } : {};
  delete source.reasoningEffort;
  delete source.apiFormat;
  delete source.permissionPolicy;
  delete source.theme;
  delete source.website;
  delete source.note;
  if (MINDCRAFT_APP_LOCALES.includes(source.language)) delete source.language;

  const env = source.env && typeof source.env === 'object' ? { ...source.env } : {};
  const key = trimString(source.key || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY);
  const url = trimString(source.url || env.ANTHROPIC_BASE_URL);
  if (key) env.ANTHROPIC_AUTH_TOKEN = key;
  if (url) env.ANTHROPIC_BASE_URL = url;

  const tierData = tierDataOverride || normalizeClaudeTierData({ ...source, env }, {
    models: Array.isArray(source.models) ? source.models : [],
  });
  const { tierModels, selectedTier } = tierData;

  // 旧 ANTHROPIC_REASONING_MODEL 丢弃；新槽位（含 fable）按当前映射写入。
  delete env.ANTHROPIC_REASONING_MODEL;
  for (const tier of CLAUDE_TIER_KEYS) {
    const envKey = CLAUDE_TIER_ENV_KEYS[tier];
    if (tierModels[tier]) env[envKey] = tierModels[tier];
    else delete env[envKey];
  }
  const primary = tierModels[selectedTier] || tierData.model || '';
  if (primary && !isLegacyTierAlias(primary) && primary.toLowerCase() !== LEGACY_REASONING_TIER) {
    env.ANTHROPIC_MODEL = primary;
    source.model = primary;
  } else {
    if (isLegacyTierAlias(env.ANTHROPIC_MODEL) || String(env.ANTHROPIC_MODEL || '').trim().toLowerCase() === LEGACY_REASONING_TIER) {
      delete env.ANTHROPIC_MODEL;
    }
    delete source.model;
  }

  if (Object.keys(env).length) source.env = env;
  else delete source.env;

  delete source.models;
  source.key = key;
  source.url = url;
  return source;
}

function normalizeClaudeProviderStorageShape({ config = {}, metadata = {}, provider = {} } = {}) {
  const rawConfig = config && typeof config === 'object' ? config : {};
  const nextMetadata = metadata && typeof metadata === 'object' ? { ...metadata } : {};

  const providerLanguage = provider.language || rawConfig.appLanguage || rawConfig.language;
  if (!nextMetadata.appLanguage && MINDCRAFT_APP_LOCALES.includes(providerLanguage)) {
    nextMetadata.appLanguage = providerLanguage;
  }
  if (!nextMetadata.appLanguage && provider.language) {
    nextMetadata.appLanguage = provider.language;
  }

  const permissionPolicy = provider.permissionPolicy || rawConfig.permissionPolicy;
  if (!nextMetadata.permissionPolicy && permissionPolicy) {
    nextMetadata.permissionPolicy = permissionPolicy;
  }

  const website = provider.website || rawConfig.website;
  if (!nextMetadata.website && website) {
    nextMetadata.website = website;
  }

  const note = provider.note || rawConfig.note;
  if (!nextMetadata.note && note) {
    nextMetadata.note = note;
  }

  // 读入迁移：provider 行上的统一模型字段与旧 tierModels/selectedTier 一并归一，
  // 旧 reasoning 槽位并入普通模型集合，tierModels 只保留 CLAUDE_TIER_KEYS。
  const tierData = normalizeClaudeTierData(rawConfig, {
    tierModels: provider.tierModels || nextMetadata.tierModels,
    selectedTier: provider.selectedTier || nextMetadata.selectedTier,
    model: provider.model !== undefined ? provider.model : nextMetadata.model,
    models: provider.models !== undefined ? provider.models : nextMetadata.models,
  });

  const configWithProviderFields = {
    ...rawConfig,
    key: provider.key || rawConfig.key || '',
    url: provider.url || rawConfig.url || '',
    effortLevel: provider.effortLevel !== undefined ? provider.effortLevel : rawConfig.effortLevel,
  };
  // 用已归一的 tierData 驱动 config.env / config.model，保证存储行与 public shape /
  // claudeGetTierModels / claudeGetSelectedTier 读取到同一组模型与档位。
  const nextConfig = normalizeClaudeStoredConfig(configWithProviderFields, tierData);

  nextMetadata.tierModels = tierData.tierModels;
  nextMetadata.selectedTier = tierData.selectedTier;
  nextMetadata.model = tierData.model;
  nextMetadata.models = tierData.models;
  if (!nextMetadata.appLanguage) nextMetadata.appLanguage = 'zh-CN';
  if (!nextMetadata.permissionPolicy) nextMetadata.permissionPolicy = 'ask';
  if (!nextMetadata.website) nextMetadata.website = '';
  if (!nextMetadata.note) nextMetadata.note = '';

  return { config: nextConfig, metadata: nextMetadata };
}

module.exports = {
  CLAUDE_TIER_KEYS,
  CLAUDE_TIER_ENV_KEYS,
  LEGACY_REASONING_TIER,
  MINDCRAFT_APP_LOCALES,
  trimString,
  isClaudeTier,
  isLegacyTierAlias,
  normalizeClaudeTierData,
  normalizeClaudeStoredConfig,
  normalizeClaudeProviderStorageShape,
};
