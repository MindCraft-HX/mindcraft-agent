'use strict';

const { getProviders } = require('../../providers');

/**
 * CC Switch SQL export parser.
 *
 * Parses `INSERT INTO "providers" (...) VALUES (...)` statements from
 * CC Switch SQLite exports and normalises them into MindCraft provider records.
 * SQL/JSON parsing is shared; provider-specific field mapping lives in each
 * registration item's importExport.fromProviderRow hook.
 */

function splitSqlValues(valuesText) {
  const values = [];
  let current = '';
  let inString = false;
  let depth = 0;

  for (let i = 0; i < valuesText.length; i += 1) {
    const ch = valuesText[i];
    if (inString) {
      if (ch === '\'') {
        if (i + 1 < valuesText.length && valuesText[i + 1] === '\'') {
          current += '\'\'';
          i += 1;
          continue;
        }
        inString = false;
        current += ch;
        continue;
      }
      current += ch;
      continue;
    }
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
  if (current.trim()) values.push(current.trim());
  return values;
}

function unescapeSqlValue(raw) {
  const trimmed = raw.trim();
  if (trimmed === 'NULL' || trimmed === 'null') return null;
  if (trimmed.startsWith('\'') && trimmed.endsWith('\'')) {
    return trimmed.slice(1, -1).replace(/''/g, '\'');
  }
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

function parseInsertLine(line) {
  const match = line.match(
    /INSERT\s+INTO\s+"?(\w+)"?\s*(?:\(((?:[^()]|\((?:[^()]*)\))*)\))?\s*VALUES\s*\(([\s\S]*)\)\s*;?\s*$/i,
  );
  if (!match) return null;
  const columnsRaw = match[2] ? match[2].trim() : '';
  return {
    table: match[1],
    columns: columnsRaw ? columnsRaw.split(',').map((c) => c.trim().replace(/^"|"$/g, '')) : [],
    rawValues: splitSqlValues(match[3]),
  };
}

const LEGACY_COLUMN_ORDER = [
  'id',
  'app_type',
  'name',
  'settings_config',
  'meta',
  'is_current',
];

function findCcSwitchDefinition(appType) {
  const normalized = String(appType || '').trim().toLowerCase();
  return getProviders().find((provider) => {
    const hook = provider.importExport;
    if (!hook) return false;
    const aliases = [hook.ccSwitchType, hook.ccSwitchAliases]
      .flat()
      .filter(Boolean)
      .map((value) => String(value).trim().toLowerCase());
    return aliases.includes(normalized);
  }) || null;
}

/**
 * Map raw CC Switch row through the matching provider registration.
 * Unknown app_type values remain skipped; registering a ccSwitchType and a
 * fromProviderRow hook is sufficient to add a new provider.
 */
function mapCcSwitchRow(row, source) {
  const appType = String(row.app_type || '').trim().toLowerCase();
  const definition = findCcSwitchDefinition(appType);
  if (!definition) {
    return { __skipped: true, reason: `unsupported app_type: "${row.app_type}"`, raw: row };
  }
  if (String(row.category || '').trim().toLowerCase() === 'official') {
    return {
      __skipped: true,
      reason: `official account provider "${row.name || 'Unnamed'}" (${appType}) was skipped: managed account login cannot be imported as an API Key provider`,
      raw: row,
    };
  }

  let settings = {};
  try {
    const raw = row.settings_config;
    if (typeof raw === 'string') settings = JSON.parse(raw);
    else if (raw && typeof raw === 'object') settings = raw;
  } catch (_) {
    return { __skipped: true, reason: `invalid settings_config JSON for "${row.name}"`, raw: row };
  }

  let meta = {};
  try {
    const raw = row.meta;
    if (typeof raw === 'string') meta = JSON.parse(raw);
    else if (raw && typeof raw === 'object') meta = raw;
  } catch (_) { /* keep empty */ }

  const name = String(row.name || '').trim() || 'Unnamed';
  const isActive = row.is_current === 1 || row.is_current === '1' || row.is_current === true;
  const mapped = definition.importExport.fromProviderRow({
    row,
    settings,
    meta,
    name,
    isActive,
    source,
  });
  if (!mapped) {
    return { __skipped: true, reason: `unsupported provider mapping for "${row.name}"`, raw: row };
  }

  return {
    ...mapped,
    agentType: definition.id,
    name,
    metadata: {
      source: 'cc-switch',
      ccSwitch: {
        id: row.id || null,
        appType: row.app_type,
        rawMeta: meta,
        rawSettings: typeof row.settings_config === 'string'
          ? row.settings_config
          : JSON.stringify(row.settings_config || {}),
      },
      ...(mapped.metadata || {}),
    },
    isActive,
  };
}

function parseCcSwitchExport(sqlContent, { source = 'cc-switch' } = {}) {
  if (typeof sqlContent !== 'string' || !sqlContent.trim()) {
    return { providers: [], warnings: ['Empty input'], skipped: 0 };
  }
  const providers = [];
  const warnings = [];
  let skipped = 0;

  for (const stmt of splitSqlStatements(sqlContent)) {
    if (!/INSERT\s+INTO\s+"?providers"?/i.test(stmt)) continue;
    const parsed = parseInsertLine(stmt);
    if (!parsed) {
      warnings.push(`Could not parse INSERT: ${stmt.slice(0, 80)}...`);
      continue;
    }

    const { columns, rawValues } = parsed;
    const row = {};
    if (columns.length > 0) {
      for (let i = 0; i < columns.length; i += 1) {
        row[columns[i]] = i < rawValues.length ? unescapeSqlValue(rawValues[i]) : null;
      }
    } else {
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

function splitSqlStatements(sqlContent) {
  const lines = sqlContent.split('\n');
  const statements = [];
  let accumulating = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('--') || line.startsWith('#')) continue;
    if (/INSERT\s+INTO\s+"?providers"?/i.test(line)) {
      if (accumulating !== null) statements.push(accumulating);
      accumulating = line;
      if (/\bVALUES\b/i.test(line) && /\);?\s*$/.test(line)) {
        statements.push(accumulating);
        accumulating = null;
      }
      continue;
    }
    if (accumulating !== null) {
      accumulating += ' ' + line;
      if (/\);?\s*$/.test(line)) {
        statements.push(accumulating);
        accumulating = null;
      }
    }
  }
  if (accumulating !== null) statements.push(accumulating);
  return statements;
}

module.exports = {
  parseCcSwitchExport,
  splitSqlStatements,
  splitSqlValues,
  unescapeSqlValue,
  parseInsertLine,
  mapCcSwitchRow,
};
