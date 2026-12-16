'use strict';

const MINDCRAFT_APP_LOCALES = ['zh-CN', 'en-US'];

/**
 * CC Switch SQL export parser.
 *
 * Parses `INSERT INTO "providers" (...) VALUES (...)` statements from
 * CC Switch SQLite exports and normalises them into MindCraft provider records.
 *
 * Design:
 * - Does NOT use a real SQLite DB for parsing — text-only parser.
 * - Handles explicit-column INSERT and legacy column-positional INSERT.
 * - Resilient to column reordering, escaping, NULLs, and malformed JSON.
 * - Returns normalised records only; does not write to DB.
 */

// ---------------------------------------------------------------------------
// Value splitter — splits a SQL VALUES tuple while respecting quoting
// ---------------------------------------------------------------------------

/**
 * Split a SQL VALUES (...) content into individual column values.
 *
 * Handles:
 *  - SQLite single-quoted strings with '' escaping.
 *  - NULL literal.
 *  - Integers and floats.
 *  - Nested parentheses inside string literals.
 *  - Commas inside strings are NOT field separators.
 *
 * @param {string} valuesText — content between the outer parentheses of VALUES(...)
 * @returns {string[]}
 */
function splitSqlValues(valuesText) {
  const values = [];
  let current = '';
  let inString = false;
  let depth = 0; // parentheses depth (for edge cases)

  for (let i = 0; i < valuesText.length; i += 1) {
    const ch = valuesText[i];

    if (inString) {
      if (ch === '\'') {
        // Could be escaped quote '' or end of string
        if (i + 1 < valuesText.length && valuesText[i + 1] === '\'') {
          // Preserve raw '' for unescapeSqlValue to handle
          current += '\'\'';
          i += 1; // skip next quote
          continue;
        }
        inString = false;
        current += ch; // include closing quote
        continue;
      }
      current += ch;
      continue;
    }

    // Not in string
    if (ch === '\'') {
      inString = true;
      current += ch;
      continue;
    }
    if (ch === '(') { depth += 1; current += ch; continue; }
    if (ch === ')') { depth -= 1; current += ch; continue; }

    if (ch === ',' && depth === 0) {
      values.push(current.trim());
      current = '';
      continue;
    }

    current += ch;
  }

  if (current.trim()) {
    values.push(current.trim());
  }

  return values;
}

// ---------------------------------------------------------------------------
// Value unescaper
// ---------------------------------------------------------------------------

/**
 * Convert a SQL literal to its JS value.
 *
 *  - `'foo''bar'` -> `foo'bar`
 *  - `NULL` -> null
 *  - `123` -> 123
 *  - `'hello'` -> `hello`
 *
 * @param {string} raw — a single SQL value token
 * @returns {string|number|null}
 */
function unescapeSqlValue(raw) {
  const trimmed = raw.trim();
  if (trimmed === 'NULL' || trimmed === 'null') return null;
  if (trimmed.startsWith('\'') && trimmed.endsWith('\'')) {
    // Remove outer quotes, unescape ''
    const inner = trimmed.slice(1, -1);
    return inner.replace(/''/g, '\'');
  }
  // Try number
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  // Fallthrough: return as-is (shouldn't normally happen for well-formed SQL)
  return trimmed;
}

// ---------------------------------------------------------------------------
// INSERT parser
// ---------------------------------------------------------------------------

/**
 * Parse a single INSERT statement and return { table, columns, rawValues }.
 * Returns null if the line is not a valid INSERT.
 *
 * @param {string} line
 * @returns {{ table: string, columns: string[], rawValues: string[] } | null}
 */
function parseInsertLine(line) {
  // Use regex to extract components
  // Groups: 1=table, 3=columns, 4=values
  const match = line.match(
    /INSERT\s+INTO\s+"?(\w+)"?\s*(?:\(((?:[^()]|\((?:[^()]*)\))*)\))?\s*VALUES\s*\(([\s\S]*)\)\s*;?\s*$/i,
  );
  if (!match) return null;

  const table = match[1];
  const columnsRaw = match[2] ? match[2].trim() : '';
  const valuesRaw = match[3];

  // Parse columns if explicit
  const columns = columnsRaw
    ? columnsRaw.split(',').map((c) => c.trim().replace(/^"|"$/g, ''))
    : [];

  // Split values
  const rawValues = splitSqlValues(valuesRaw);

  return { table, columns, rawValues };
}

// ---------------------------------------------------------------------------
// CC Switch field mapping
// ---------------------------------------------------------------------------

/**
 * Known CC Switch provider columns (current generation).
 * Order here is for legacy positional fallback only.
 */
const LEGACY_COLUMN_ORDER = [
  'id',
  'app_type',
  'name',
  'settings_config',
  'meta',
  'is_current',
];

/**
 * Map raw CC Switch row to a normalised provider record.
 *
 * @param {object} row — { id, app_type, name, settings_config, meta, is_current, ... }
 * @param {string} source — CC Switch export source identifier
 * @returns {object | null} normalised provider, or null if skipped
 */
function mapCcSwitchRow(row, source) {
  const appType = String(row.app_type || '').trim().toLowerCase();

  // Filter: only support known agent types（同级补全项 4：+codebuddy）
  const supportedTypes = ['codex', 'claude', 'codebuddy', 'antigravity'];
  if (!supportedTypes.includes(appType)) {
    return { __skipped: true, reason: `unsupported app_type: "${row.app_type}"`, raw: row };
  }

  // Parse settings_config
  let settings = {};
  try {
    const raw = row.settings_config;
    if (typeof raw === 'string') {
      settings = JSON.parse(raw);
    } else if (raw && typeof raw === 'object') {
      settings = raw;
    }
  } catch (_) {
    return { __skipped: true, reason: `invalid settings_config JSON for "${row.name}"`, raw: row };
  }

  // Parse meta (separate column, not in settings_config)
  let meta = {};
  try {
    const raw = row.meta;
    if (typeof raw === 'string') {
      meta = JSON.parse(raw);
    } else if (raw && typeof raw === 'object') {
      meta = raw;
    }
  } catch (_) { /* keep empty */ }

  const name = String(row.name || '').trim() || 'Unnamed';
  const isActive = row.is_current === 1 || row.is_current === '1' || row.is_current === true;

  let apiKey = '';
  let baseUrl = '';
  let model = '';
  let reasoningEffort = '';
  let contextWindow = 0;
  let apiFormat = '';

  // Claude-specific UI/runtime fields
  let tierModels = null;
  let selectedTier = '';
  let claudeLanguage = '';
  let claudePermissionPolicy = '';
  let claudeEffortLevel = '';
  let website = '';
  let note = '';
  let runtimeConfig = null;

  if (appType === 'claude') {
    // CC Switch Claude settings_config:
    //   { env: { ANTHROPIC_AUTH_TOKEN (or ANTHROPIC_API_KEY), ANTHROPIC_BASE_URL, ... }, model: "opus"|"sonnet"|"haiku", ... }
    //   Some providers use ANTHROPIC_API_KEY instead of ANTHROPIC_AUTH_TOKEN (meta.apiKeyField indicates which).
    const env = settings.env || {};
    apiKey = env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || '';
    baseUrl = env.ANTHROPIC_BASE_URL || '';

    // Tier models used by MindCraft Claude ProviderForm
    tierModels = {
      haiku: env.ANTHROPIC_DEFAULT_HAIKU_MODEL || '',
      sonnet: env.ANTHROPIC_DEFAULT_SONNET_MODEL || '',
      opus: env.ANTHROPIC_DEFAULT_OPUS_MODEL || '',
      reasoning: env.ANTHROPIC_REASONING_MODEL || '',
    };

    // Resolve model from tier. CC Switch sometimes stores a concrete model
    // name in `model`; MindCraft's Claude UI stores concrete model names in
    // tier slots and keeps top-level `model` as the selected tier.
    const rawModel = String(settings.model || env.ANTHROPIC_MODEL || '').trim();
    const tier = rawModel.toLowerCase();
    selectedTier = ['haiku', 'sonnet', 'opus', 'reasoning'].includes(tier) ? tier : '';
    if (!selectedTier && rawModel) selectedTier = 'sonnet';
    if (selectedTier && rawModel && !['haiku', 'sonnet', 'opus', 'reasoning'].includes(tier) && !tierModels[selectedTier]) {
      tierModels[selectedTier] = rawModel;
    }
    model = selectedTier ? (tierModels[selectedTier] || rawModel) : rawModel;

    reasoningEffort = '';
    apiFormat = '';

    // Legacy MindCraft exports may contain app locale in settings.language.
    // Other language values are official Claude response-language settings and
    // stay in runtimeConfig, not in the MindCraft app-language provider field.
    claudeLanguage = MINDCRAFT_APP_LOCALES.includes(settings.language) ? settings.language : '';
    claudePermissionPolicy = settings.permissionPolicy || '';
    claudeEffortLevel = settings.effortLevel || '';
    website = String(row.website_url || '').trim();
    note = String(row.notes || '').trim();

    // Build runtime config for MindCraft Claude provider.config.
    // Start from the original CC Switch settings to preserve unsupported fields
    // (permissions, hooks, enabledPlugins, theme, etc.) and override/normalize
    // the fields MindCraft understands. Skip empty values so the JSON stays clean.
    runtimeConfig = {
      ...settings,
      env: {
        ...env,
        ANTHROPIC_AUTH_TOKEN: apiKey,
        ANTHROPIC_BASE_URL: baseUrl,
      },
    };

    if (selectedTier) runtimeConfig.model = selectedTier;
    delete runtimeConfig.permissionPolicy;
    if (MINDCRAFT_APP_LOCALES.includes(runtimeConfig.language)) delete runtimeConfig.language;
    if (claudeEffortLevel) runtimeConfig.effortLevel = claudeEffortLevel;

    // Only include ANTHROPIC_MODEL / tier defaults in env when we have values,
    // matching ProviderForm's buildJsonFromForm output.
    if (tierModels.haiku) runtimeConfig.env.ANTHROPIC_DEFAULT_HAIKU_MODEL = tierModels.haiku;
    if (tierModels.sonnet) runtimeConfig.env.ANTHROPIC_DEFAULT_SONNET_MODEL = tierModels.sonnet;
    if (tierModels.opus) runtimeConfig.env.ANTHROPIC_DEFAULT_OPUS_MODEL = tierModels.opus;
    if (tierModels.reasoning) runtimeConfig.env.ANTHROPIC_REASONING_MODEL = tierModels.reasoning;
    const primaryModel = (selectedTier && tierModels[selectedTier]) || env.ANTHROPIC_MODEL || '';
    if (primaryModel) runtimeConfig.env.ANTHROPIC_MODEL = primaryModel;
  } else if (appType === 'codex') {
    // CC Switch CodeX settings_config:
    //   { auth: { OPENAI_API_KEY, ... }, config: "toml-like string" }
    const auth = settings.auth || {};
    apiKey = auth.OPENAI_API_KEY || Object.values(auth).find((v) => typeof v === 'string' && v.length > 0) || '';

    // Parse TOML-like config string
    const configStr = settings.config || '';
    if (configStr) {
      // Simple line-by-line TOML parser
      const lines = configStr.split('\n');
      let modelProvider = '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;

        // [section]
        const sectionMatch = line.match(/^\[model_providers\.(\w+)\]/i);
        if (sectionMatch) {
          modelProvider = sectionMatch[1];
          continue;
        }
        // Leave a section via [features], [windows], etc.
        if (line.startsWith('[') && line.endsWith(']')) {
          modelProvider = '';
          continue;
        }

        // key = "value" or key = value
        const kv = line.match(/^(\w+)\s*=\s*"([^"]*)"$/);
        if (!kv) {
          const kv2 = line.match(/^(\w+)\s*=\s*(.+)$/);
          if (!kv2) continue;
          // Only extract global keys (outside model_providers section)
          if (modelProvider) continue;
          const k = kv2[1].trim();
          const v = kv2[2].trim().replace(/^"|"$/g, '');
          if (k === 'model') model = v || model;
          if (k === 'model_reasoning_effort') reasoningEffort = v || reasoningEffort;
          if (k === 'model_context_window') contextWindow = Number(v) || contextWindow;
          if (k === 'wire_api') apiFormat = v || apiFormat;
          continue;
        }
        if (modelProvider) {
          // Inside [model_providers.<name>], capture base_url and wire_api
          const k = kv[1];
          const v = kv[2];
          if (k === 'base_url') baseUrl = v || baseUrl;
          if (k === 'wire_api') apiFormat = v || apiFormat;
        } else {
          const k = kv[1];
          const v = kv[2];
          if (k === 'model') model = v || model;
          if (k === 'model_reasoning_effort') reasoningEffort = v || reasoningEffort;
          if (k === 'base_url') baseUrl = v || baseUrl;
          if (k === 'wire_api') apiFormat = v || apiFormat;
        }
      }
    }

    // Fallback: try flat settings_config keys
    if (!model) model = settings.model || '';
    if (!apiFormat) apiFormat = meta.apiFormat || settings.api_format || settings.apiFormat || 'openai';
  } else if (appType === 'codebuddy') {
    // MindCraft codebuddy 导出形态（providerSql.buildCodebuddyProviderInsert）：
    //   settings_config = { key, url, model, permissionMode }
    //   meta = { apiFormat: 'openai', source: 'mindcraft', website, note }
    // 外部 CC Switch 没有 codebuddy app_type，此分支只消费我们自己的导出
    apiKey = String(settings.key || '');
    baseUrl = String(settings.url || '');
    model = String(settings.model || '');
    apiFormat = 'openai';

    website = String(meta.website || row.website_url || '').trim();
    note = String(meta.note || row.notes || '').trim();
  } else if (appType === 'antigravity') {
    // MindCraft Antigravity 导出形态：Gemini 原生端点 + ACP 运行时选择。
    apiKey = String(settings.key || '');
    baseUrl = String(settings.url || '');
    model = String(settings.model || '');
    apiFormat = 'gemini';
    website = String(meta.website || row.website_url || '').trim();
    note = String(meta.note || row.notes || '').trim();
  }

  // Preserve unknown CC Switch fields in metadata
  const metadata = {
    source: 'cc-switch',
    ccSwitch: {
      id: row.id || null,
      appType: row.app_type,
      rawMeta: meta,
      rawSettings: typeof row.settings_config === 'string' ? row.settings_config : JSON.stringify(row.settings_config || {}),
    },
  };
  // codebuddy：website/note 从导出 meta 还原（daoToLegacyProvider 读
  // metadata.website/note），commitImport 原样落 metadata_json
  if (appType === 'codebuddy' || appType === 'antigravity') {
    metadata.website = website;
    metadata.note = note;
  }

  let config;
  if (appType === 'claude') {
    config = {
      ...(runtimeConfig || {}),
      key: apiKey,
      url: baseUrl,
    };
  } else if (appType === 'codebuddy') {
    // 与 providerStorage/codebuddyShape legacy 形态一致（permissionMode
    // 缺省由 normalizeCodebuddyProviderStorageShape 兜底 readonly）
    config = {
      key: apiKey,
      url: baseUrl,
      model,
      permissionMode: String(settings.permissionMode || 'readonly'),
    };
  } else if (appType === 'antigravity') {
    config = {
      key: apiKey,
      url: baseUrl,
      model,
      thoughtLevel: String(settings.thoughtLevel || ''),
      runMode: String(settings.runMode || 'default'),
      noProxy: settings.noProxy !== false,
    };
  } else {
    config = {
      key: apiKey,
      url: baseUrl,
      model,
      reasoningEffort,
      contextWindow,
      apiFormat,
    };
  }

  return {
    agentType: appType,
    name,
    config,
    metadata,
    isActive,
    // Claude-specific UI/runtime fields (preserved by commitImport)
    ...(appType === 'claude' ? {
      tierModels,
      selectedTier,
      language: claudeLanguage,
      permissionPolicy: claudePermissionPolicy,
      effortLevel: claudeEffortLevel,
      website,
      note,
      runtimeConfig,
    } : {}),
  };
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

/**
 * Parse a CC Switch SQL export string into normalised provider records.
 *
 * @param {string} sqlContent — full SQL export text
 * @param {object} [opts]
 * @param {string} [opts.source] — label for metadata (default: 'cc-switch')
 * @returns {{ providers: Array<object>, warnings: Array<string>, skipped: number }}
 */
function parseCcSwitchExport(sqlContent, { source = 'cc-switch' } = {}) {
  if (typeof sqlContent !== 'string' || !sqlContent.trim()) {
    return { providers: [], warnings: ['Empty input'], skipped: 0 };
  }

  const providers = [];
  const warnings = [];
  let skipped = 0;

  // Split into statements. An INSERT statement may span multiple lines.
  // Accumulate lines until we see the closing `);`.
  const statements = splitSqlStatements(sqlContent);

  for (const stmt of statements) {
    if (!/INSERT\s+INTO\s+"?providers"?/i.test(stmt)) continue;

    const parsed = parseInsertLine(stmt);
    if (!parsed) {
      warnings.push(`Could not parse INSERT: ${stmt.slice(0, 80)}...`);
      continue;
    }

    const { columns, rawValues } = parsed;

    // Build row object
    let row;
    if (columns.length > 0) {
      // Explicit columns: map by name
      row = {};
      for (let i = 0; i < columns.length; i += 1) {
        row[columns[i]] = i < rawValues.length ? unescapeSqlValue(rawValues[i]) : null;
      }
    } else {
      // Legacy positional
      row = {};
      for (let i = 0; i < LEGACY_COLUMN_ORDER.length; i += 1) {
        row[LEGACY_COLUMN_ORDER[i]] = i < rawValues.length ? unescapeSqlValue(rawValues[i]) : null;
      }
    }

    const mapped = mapCcSwitchRow(row, source);
    if (mapped.__skipped) {
      skipped += 1;
      warnings.push(mapped.reason);
    } else {
      providers.push(mapped);
    }
  }

  return { providers, warnings, skipped };
}

/**
 * Split SQL content into individual statements.
 * Handles multi-line INSERT statements by accumulating until `);`.
 *
 * @param {string} sqlContent
 * @returns {string[]}
 */
function splitSqlStatements(sqlContent) {
  const lines = sqlContent.split('\n');
  const statements = [];
  let accumulating = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('--') || line.startsWith('#')) continue;

    // Check if this line starts a new INSERT
    if (/INSERT\s+INTO\s+"?providers"?/i.test(line)) {
      // Save previous accumulation if any
      if (accumulating !== null) {
        statements.push(accumulating);
      }
      accumulating = line;
      // Single-line INSERT: has VALUES and ends with );
      if (/\bVALUES\b/i.test(line) && /\);?\s*$/.test(line)) {
        statements.push(accumulating);
        accumulating = null;
      }
      continue;
    }

    // Continuation of a multi-line INSERT
    if (accumulating !== null) {
      accumulating += ' ' + line;
      if (/\);?\s*$/.test(line)) {
        statements.push(accumulating);
        accumulating = null;
      }
    }
  }

  // Don't lose the last accumulated statement
  if (accumulating !== null) {
    statements.push(accumulating);
  }

  return statements;
}

module.exports = {
  parseCcSwitchExport,
  // Exported for testing
  splitSqlStatements,
  splitSqlValues,
  unescapeSqlValue,
  parseInsertLine,
  mapCcSwitchRow,
};
