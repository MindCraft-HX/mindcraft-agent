'use strict';

/**
 * MindCraft Provider SQL Export — CC Switch compatible format.
 *
 * This module is PURE — no I/O, no storage access, no electron-conf.
 * It receives provider data and options, and returns SQL strings.
 *
 * The caller (IPC handler) is responsible for reading providers from
 * the current runtime storage adapter and passing them in.
 */

const crypto = require('crypto');
const MINDCRAFT_APP_LOCALES = ['zh-CN', 'en-US'];

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Build a complete CC Switch compatible SQL dump.
 *
 * @param {object} opts
 * @param {Array<object>} opts.claudeProviders — MindCraft Claude provider list
 * @param {number}  [opts.claudeActiveIdx=-1]  — index of active Claude provider
 * @param {Array<object>} opts.codexProviders  — MindCraft CodeX provider list
 * @param {number}  [opts.codexActiveIdx=-1]   — index of active CodeX provider
 * @param {boolean} [opts.includeSecrets=true] — false to redact keys
 * @param {boolean} [opts.includeActive=false] — true to export is_current flag
 * @returns {string} complete SQL dump text
 */
function buildProviderSqlExport({
  claudeProviders = [],
  claudeActiveIdx = -1,
  codexProviders = [],
  codexActiveIdx = -1,
  codebuddyProviders = [],
  codebuddyActiveIdx = -1,
  antigravityProviders = [],
  antigravityActiveIdx = -1,
  includeSecrets = true,
  includeActive = false,
} = {}) {
  const lines = [];
  const now = new Date().toISOString();

  lines.push('-- MindCraft Provider SQL Export');
  lines.push(`-- Generated at: ${now}`);
  lines.push('PRAGMA foreign_keys=OFF;');
  lines.push('BEGIN TRANSACTION;');
  lines.push('');
  lines.push(buildProvidersTableDDL());
  lines.push('');

  let sort = 0;

  // Claude providers
  for (let i = 0; i < claudeProviders.length; i++) {
    const isActive = includeActive && (i === claudeActiveIdx);
    const insert = buildClaudeProviderInsert(claudeProviders[i], sort, { includeSecrets, isActive });
    lines.push(insert);
    lines.push('');
    sort += 1;
  }

  // CodeX providers
  for (let i = 0; i < codexProviders.length; i++) {
    const isActive = includeActive && (i === codexActiveIdx);
    const insert = buildCodexProviderInsert(codexProviders[i], sort, { includeSecrets, isActive });
    lines.push(insert);
    lines.push('');
    sort += 1;
  }

  // CodeBuddy providers（同级补全项 4：备份/迁移不丢 codebuddy 渠道）
  for (let i = 0; i < codebuddyProviders.length; i++) {
    const isActive = includeActive && (i === codebuddyActiveIdx);
    const insert = buildCodebuddyProviderInsert(codebuddyProviders[i], sort, { includeSecrets, isActive });
    lines.push(insert);
    lines.push('');
    sort += 1;
  }

  // Antigravity providers（ACP 运行时配置；模型与思考档位按用户选择导出）
  for (let i = 0; i < antigravityProviders.length; i++) {
    const isActive = includeActive && (i === antigravityActiveIdx);
    const insert = buildAntigravityProviderInsert(antigravityProviders[i], sort, { includeSecrets, isActive });
    lines.push(insert);
    lines.push('');
    sort += 1;
  }

  lines.push('COMMIT;');
  lines.push('PRAGMA foreign_keys=ON;');
  lines.push('');

  return lines.join('\n');
}

/**
 * Build a single INSERT for a Claude provider.
 *
 * @param {object} provider
 * @param {number} sortIndex
 * @param {object}  opts
 * @param {boolean} opts.includeSecrets
 * @param {boolean} opts.isActive
 * @returns {string} INSERT SQL
 */
function buildClaudeProviderInsert(provider, sortIndex, { includeSecrets = true, isActive = false } = {}) {
  const id = uuid();
  const name = provider.name || '';
  const website = provider.website || null;
  const note = provider.note || null;

  // Build settings_config — prefer existing config, rebuild from UI fields if missing
  const settingsConfig = buildClaudeSettingsConfig(provider, { includeSecrets });

  // Build meta
  const meta = buildClaudeMeta(provider);

  const nowSec = Math.floor(Date.now() / 1000);

  return buildInsertRow({
    id,
    app_type: 'claude',
    name,
    settings_config: JSON.stringify(settingsConfig),
    website_url: website,
    category: null,
    created_at: nowSec,
    sort_index: sortIndex,
    notes: note,
    icon: null,
    icon_color: null,
    meta: JSON.stringify(meta),
    is_current: isActive ? 1 : 0,
    in_failover_queue: 0,
    cost_multiplier: '1.0',
    limit_daily_usd: null,
    limit_monthly_usd: null,
    provider_type: null,
  });
}

/**
 * Build a single INSERT for a CodeX provider.
 *
 * @param {object} provider
 * @param {number} sortIndex
 * @param {object}  opts
 * @param {boolean} opts.includeSecrets
 * @param {boolean} opts.isActive
 * @returns {string} INSERT SQL
 */
function buildCodexProviderInsert(provider, sortIndex, { includeSecrets = true, isActive = false } = {}) {
  const id = uuid();
  const name = provider.name || '';
  const apiKey = includeSecrets ? (provider.key || '') : '';
  const model = provider.model || '';
  const reasoningEffort = provider.reasoningEffort || '';
  const rawContextWindow = Number(provider.contextWindow);
  const contextWindow = Number.isSafeInteger(rawContextWindow) && rawContextWindow > 0 ? rawContextWindow : 0;
  const apiFormat = provider.apiFormat || 'responses';

  // Build settings_config = { auth: {OPENAI_API_KEY}, config: "toml..." }
  const configToml = buildCodexToml({
    name,
    url: provider.url || '',
    model,
    reasoningEffort,
    contextWindow,
    apiFormat,
  });

  const settingsConfig = {
    auth: { OPENAI_API_KEY: apiKey },
    config: configToml,
  };

  // Build meta
  const meta = buildCodexMeta({ apiFormat, reasoningEffort });

  const nowSec = Math.floor(Date.now() / 1000);

  return buildInsertRow({
    id,
    app_type: 'codex',
    name,
    settings_config: JSON.stringify(settingsConfig),
    website_url: null,
    category: null,
    created_at: nowSec,
    sort_index: sortIndex,
    notes: null,
    icon: null,
    icon_color: null,
    meta: JSON.stringify(meta),
    is_current: isActive ? 1 : 0,
    in_failover_queue: 0,
    cost_multiplier: '1.0',
    limit_daily_usd: null,
    limit_monthly_usd: null,
    provider_type: null,
  });
}

/**
 * Build a single INSERT for a CodeBuddy provider.
 *
 * settings_config 平铺 { key, url, model, permissionMode }（与
 * providerStorage/codebuddyShape.js 的存储形态一致）；website/note 放
 * meta（daoToLegacyProvider 读 metadata.website/note）。密钥处理与
 * claude/codex 同规则：includeSecrets=false 时清空，不产生新的明文路径。
 *
 * @param {object} provider — legacy shape { name, key, url, model, permissionMode, website, note }
 * @param {number} sortIndex
 * @param {object}  opts
 * @param {boolean} opts.includeSecrets
 * @param {boolean} opts.isActive
 * @returns {string} INSERT SQL
 */
function buildCodebuddyProviderInsert(provider, sortIndex, { includeSecrets = true, isActive = false } = {}) {
  const id = uuid();
  const name = provider.name || '';
  const apiKey = includeSecrets ? (provider.key || '') : '';
  const model = provider.model || '';
  const permissionMode = provider.permissionMode === 'auto' ? 'auto' : 'readonly';

  const settingsConfig = {
    key: apiKey,
    url: provider.url || '',
    model,
    permissionMode,
  };

  const meta = {
    apiFormat: 'openai',
    source: 'mindcraft',
    website: provider.website || '',
    note: provider.note || '',
  };

  const nowSec = Math.floor(Date.now() / 1000);

  return buildInsertRow({
    id,
    app_type: 'codebuddy',
    name,
    settings_config: JSON.stringify(settingsConfig),
    website_url: null,
    category: null,
    created_at: nowSec,
    sort_index: sortIndex,
    notes: null,
    icon: null,
    icon_color: null,
    meta: JSON.stringify(meta),
    is_current: isActive ? 1 : 0,
    in_failover_queue: 0,
    cost_multiplier: '1.0',
    limit_daily_usd: null,
    limit_monthly_usd: null,
    provider_type: null,
  });
}

/**
 * Build a single INSERT for an Antigravity provider.
 * settings_config 与 providerStorage/antigravityShape.js 一致；可选档位不在导出时伪造。
 */
function buildAntigravityProviderInsert(provider, sortIndex, { includeSecrets = true, isActive = false } = {}) {
  const settingsConfig = {
    key: includeSecrets ? (provider.key || '') : '',
    url: provider.url || '',
    model: provider.model || '',
    thoughtLevel: provider.thoughtLevel || '',
    runMode: ['default', 'accept-edits', 'plan'].includes(provider.runMode) ? provider.runMode : 'default',
    noProxy: provider.noProxy !== false,
  };
  const meta = {
    apiFormat: 'gemini',
    source: 'mindcraft',
    website: provider.website || '',
    note: provider.note || '',
  };
  return buildInsertRow({
    id: uuid(),
    app_type: 'antigravity',
    name: provider.name || '',
    settings_config: JSON.stringify(settingsConfig),
    website_url: null,
    category: null,
    created_at: Math.floor(Date.now() / 1000),
    sort_index: sortIndex,
    notes: null,
    icon: null,
    icon_color: null,
    meta: JSON.stringify(meta),
    is_current: isActive ? 1 : 0,
    in_failover_queue: 0,
    cost_multiplier: '1.0',
    limit_daily_usd: null,
    limit_monthly_usd: null,
    provider_type: null,
  });
}

/**
 * Build CodeX TOML string from provider fields.
 *
 * @param {object} opts
 * @param {string} opts.name
 * @param {string} opts.url
 * @param {string} opts.model
 * @param {string} opts.reasoningEffort — may be empty
 * @param {string} opts.apiFormat — 'chat' | 'responses'
 * @returns {string} TOML config block
 */
function buildCodexToml({ name, url, model, reasoningEffort, contextWindow = 0, apiFormat }) {
  const wireApi = apiFormat === 'chat' ? 'chat' : 'responses';
  const lines = [];

  lines.push('model_provider = "custom"');
  if (model) lines.push(`model = "${escapeTomlValue(model)}"`);
  if (reasoningEffort) lines.push(`model_reasoning_effort = "${escapeTomlValue(reasoningEffort)}"`);
  if (contextWindow > 0) lines.push(`model_context_window = ${contextWindow}`);
  lines.push('');
  lines.push('[model_providers.custom]');
  lines.push(`name = "${escapeTomlValue(name)}"`);
  lines.push(`base_url = "${escapeTomlValue(url)}"`);
  // wire_api 是 provider 级键；写在根级会被 codex 忽略（--strict-config 下报错）
  lines.push(`wire_api = "${wireApi}"`);
  lines.push('requires_openai_auth = true');
  lines.push('');

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Claude helpers
// ---------------------------------------------------------------------------

/**
 * Build Claude settings_config from provider data.
 *
 * Strategy:
 *  1. If provider.config exists and has env keys, use it as the official
 *     settings-compatible base.
 *  2. Overlay runtime fields (key, url, tierModels, selectedTier, effortLevel)
 *     so that any drift between stored config and UI is reconciled.
 *     MindCraft app language and permissionPolicy are intentionally excluded.
 *  3. If provider.config is null/missing, build fresh from UI fields.
 *
 * @param {object} provider
 * @param {object} opts
 * @param {boolean} opts.includeSecrets
 * @returns {object} settings_config
 */
function buildClaudeSettingsConfig(provider, { includeSecrets }) {
  const existingConfig = provider.config || {};
  const existingEnv = existingConfig.env || {};

  const apiKey = includeSecrets ? (provider.key || '') : '';
  const baseUrl = provider.url || '';
  const selectedTier = provider.selectedTier || 'sonnet';
  const effortLevel = provider.effortLevel || '';
  const tierModels = provider.tierModels || {};

  // Start with existing env, overlay with current key/url
  const env = { ...existingEnv };

  // Determine which key field to use
  const hasApiKey = typeof env.ANTHROPIC_API_KEY === 'string' && env.ANTHROPIC_API_KEY.length > 0;
  if (hasApiKey || (apiKey && !env.ANTHROPIC_AUTH_TOKEN)) {
    // Provider uses ANTHROPIC_API_KEY variant — don't add ANTHROPIC_AUTH_TOKEN
    env.ANTHROPIC_API_KEY = apiKey || env.ANTHROPIC_API_KEY || '';
  }
  if (!hasApiKey) {
    env.ANTHROPIC_AUTH_TOKEN = apiKey || env.ANTHROPIC_AUTH_TOKEN || '';
  }
  if (baseUrl) env.ANTHROPIC_BASE_URL = baseUrl;

  // When redacting, blank every env key — not just the two known Anthropic fields.
  // The logic above spreads all of existingEnv into `env`, which could include
  // arbitrary custom keys (proxy tokens, vendor secrets, etc.).  Blanket redact
  // prevents those from leaking when includeSecrets is false.
  if (!includeSecrets) {
    for (const k of Object.keys(env)) {
      env[k] = '';
    }
  }

  // Tier model env vars — map from tierModels UI slots
  // CC Switch doesn't have a specific "reasoning" tier env var;
  // reasoning models go into the ANTHROPIC_MODEL top-level field when selected.
  const tierToEnvKey = {
    sonnet: 'ANTHROPIC_DEFAULT_SONNET_MODEL',
    opus: 'ANTHROPIC_DEFAULT_OPUS_MODEL',
    haiku: 'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  };

  for (const [tier, envKey] of Object.entries(tierToEnvKey)) {
    const modelId = tierModels[tier];
    if (modelId && typeof modelId === 'string' && modelId.trim()) {
      env[envKey] = modelId.trim();
    }
  }
  const primaryModel = tierModels[selectedTier];
  if (primaryModel && typeof primaryModel === 'string' && primaryModel.trim()) {
    env.ANTHROPIC_MODEL = primaryModel.trim();
  }

  const config = {};
  for (const [key, value] of Object.entries(existingConfig || {})) {
    if (key === 'env') continue;
    if (key === 'key' || key === 'url' || key === 'apiKey' || key === 'primaryApiKey') continue;
    if (key === 'baseURL' || key === 'apiBaseUrl') continue;
    // MindCraft permissionPolicy is not a Claude settings.json field.
    if (key === 'permissionPolicy') continue;
    // Preserve official response-language values (for example "Japanese"),
    // but never export MindCraft app locales as Claude response language.
    if (key === 'language' && MINDCRAFT_APP_LOCALES.includes(value)) continue;
    if (key === 'reasoningEffort' || key === 'apiFormat') continue;
    config[key] = value;
  }
  config.env = env;

  // Top-level model = selectedTier
  if (selectedTier) config.model = selectedTier;

  // Claude Code settings-level field. App locale (zh-CN/en-US) is not exported
  // as official response language.
  if (effortLevel) config.effortLevel = effortLevel;

  return config;
}

/**
 * Build meta JSON for Claude provider.
 */
function buildClaudeMeta(provider) {
  const existingConfig = provider.config || {};
  const existingEnv = existingConfig.env || {};

  // Detect apiKeyField
  const hasApiKey = typeof existingEnv.ANTHROPIC_API_KEY === 'string' && existingEnv.ANTHROPIC_API_KEY.length > 0;
  const apiKeyField = hasApiKey ? 'ANTHROPIC_API_KEY' : 'ANTHROPIC_AUTH_TOKEN';

  return {
    apiFormat: 'anthropic',
    apiKeyField,
    source: 'mindcraft',
  };
}

// ---------------------------------------------------------------------------
// CodeX meta helper
// ---------------------------------------------------------------------------

/**
 * Build meta JSON for CodeX provider.
 */
function buildCodexMeta({ apiFormat, reasoningEffort }) {
  // Map MindCraft apiFormat → CC Switch apiFormat
  const ccApiFormat = apiFormat === 'chat' ? 'openai_chat' : 'openai_responses';

  const meta = {
    apiFormat: ccApiFormat,
    source: 'mindcraft',
  };

  // Only include codexChatReasoning if reasoningEffort is set
  if (reasoningEffort) {
    meta.codexChatReasoning = {
      effort: reasoningEffort,
      summary: reasoningEffort,
    };
  }

  return meta;
}

// ---------------------------------------------------------------------------
// SQL helpers
// ---------------------------------------------------------------------------

const PROVIDERS_COLUMNS = [
  'id', 'app_type', 'name', 'settings_config', 'website_url', 'category',
  'created_at', 'sort_index', 'notes', 'icon', 'icon_color', 'meta',
  'is_current', 'in_failover_queue', 'cost_multiplier', 'limit_daily_usd',
  'limit_monthly_usd', 'provider_type',
];

function buildProvidersTableDDL() {
  return [
    'CREATE TABLE IF NOT EXISTS "providers" (',
    '  "id" TEXT PRIMARY KEY,',
    '  "app_type" TEXT NOT NULL,',
    '  "name" TEXT NOT NULL,',
    '  "settings_config" TEXT NOT NULL,',
    '  "website_url" TEXT,',
    '  "category" TEXT,',
    '  "created_at" INTEGER NOT NULL,',
    '  "sort_index" INTEGER NOT NULL,',
    '  "notes" TEXT,',
    '  "icon" TEXT,',
    '  "icon_color" TEXT,',
    '  "meta" TEXT,',
    '  "is_current" INTEGER NOT NULL DEFAULT 0,',
    '  "in_failover_queue" INTEGER NOT NULL DEFAULT 0,',
    '  "cost_multiplier" TEXT DEFAULT \'1.0\',',
    '  "limit_daily_usd" TEXT,',
    '  "limit_monthly_usd" TEXT,',
    '  "provider_type" TEXT',
    ');',
  ].join('\n');
}

/**
 * Build an INSERT INTO "providers" (...) VALUES (...) statement.
 *
 * @param {object} row — keys matching PROVIDERS_COLUMNS
 * @returns {string}
 */
function buildInsertRow(row) {
  const qCols = PROVIDERS_COLUMNS.map((c) => `"${c}"`).join(', ');
  const values = PROVIDERS_COLUMNS.map((col) => formatSqlValue(row[col])).join(', ');
  return `INSERT INTO "providers" (${qCols}) VALUES (${values});`;
}

/**
 * Format a JS value as an SQL literal.
 *
 * @param {*} value
 * @returns {string}
 */
function formatSqlValue(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return String(value);
    return 'NULL';
  }
  if (typeof value === 'boolean') return value ? '1' : '0';
  return escapeSqlLiteral(String(value));
}

/**
 * SQL string literal escaping.
 *
 * SQLite uses single-quote doubling for escaping inside string literals.
 * Backslashes are NOT escape characters in SQLite string literals, so we
 * must NOT double them — doing so would break roundtrip with unescapeSqlValue
 * in the import parser, which only handles '' unescaping.
 *
 * @param {string} str
 * @returns {string} quoted SQL literal e.g. 'it''s'
 */
function escapeSqlLiteral(str) {
  // Only escape single quotes via doubling — SQLite convention
  const escaped = String(str).replace(/'/g, "''");
  return `'${escaped}'`;
}

/**
 * Escape a value for use inside a TOML double-quoted string.
 */
function escapeTomlValue(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Generate a simple UUID v4.
 */
function uuid() {
  return crypto.randomUUID();
}

// ---------------------------------------------------------------------------

module.exports = {
  buildProviderSqlExport,
  buildClaudeProviderInsert,
  buildCodexProviderInsert,
  buildCodebuddyProviderInsert,
  buildAntigravityProviderInsert,
  buildCodexToml,
  buildClaudeSettingsConfig,
  escapeSqlLiteral,
};
