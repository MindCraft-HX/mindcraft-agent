'use strict';

/**
 * MindCraft Provider SQL Export — CC Switch compatible format.
 *
 * This module is PURE apart from reading the provider registry. Provider row
 * construction is declared by importExport.toProviderSql; this file owns only
 * SQL literals, common columns and export ordering.
 */

const crypto = require('crypto');
const { getProviders } = require('../../providers');

function getSqlDefinitions() {
  return getProviders()
    .filter((provider) => typeof provider.importExport?.toProviderSql === 'function')
    .slice()
    .sort((left, right) => (left.importExport.sqlOrder ?? 0) - (right.importExport.sqlOrder ?? 0));
}

/**
 * Build a complete CC Switch compatible SQL dump.
 *
 * New callers may pass providerPayloads: { [providerId]: { providers, activeIdx } }.
 * The historical <providerId>Providers / <providerId>ActiveIdx options remain
 * supported and are resolved dynamically from the same registration ids.
 */
function buildProviderSqlExport(opts = {}) {
  const {
    includeSecrets = true,
    includeActive = false,
    providerPayloads = {},
  } = opts;
  const lines = [
    '-- MindCraft Provider SQL Export',
    `-- Generated at: ${new Date().toISOString()}`,
    'PRAGMA foreign_keys=OFF;',
    'BEGIN TRANSACTION;',
    '',
    buildProvidersTableDDL(),
    '',
  ];
  let sort = 0;

  for (const definition of getSqlDefinitions()) {
    const payload = providerPayloads[definition.id];
    const providers = payload?.providers || opts[`${definition.id}Providers`] || [];
    const activeIdx = payload?.activeIdx ?? opts[`${definition.id}ActiveIdx`] ?? -1;
    for (let i = 0; i < providers.length; i += 1) {
      const isActive = includeActive && i === activeIdx;
      lines.push(definition.importExport.toProviderSql(providers[i], sort, { includeSecrets, isActive }));
      lines.push('');
      sort += 1;
    }
  }

  lines.push('COMMIT;', 'PRAGMA foreign_keys=ON;', '');
  return lines.join('\n');
}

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

/** Build a provider INSERT with the common CC Switch column defaults. */
function buildProviderInsertRow({
  id = crypto.randomUUID(),
  appType,
  name,
  settingsConfig,
  meta,
  website = null,
  note = null,
  category = null,
  sortIndex,
  isActive = false,
}) {
  return buildInsertRow({
    id,
    app_type: appType,
    name,
    settings_config: JSON.stringify(settingsConfig),
    website_url: website,
    category,
    created_at: Math.floor(Date.now() / 1000),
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

function buildInsertRow(row) {
  const qCols = PROVIDERS_COLUMNS.map((column) => `"${column}"`).join(', ');
  const values = PROVIDERS_COLUMNS.map((column) => formatSqlValue(row[column])).join(', ');
  return `INSERT INTO "providers" (${qCols}) VALUES (${values});`;
}

function formatSqlValue(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (typeof value === 'boolean') return value ? '1' : '0';
  return escapeSqlLiteral(String(value));
}

/** SQLite escapes single quotes by doubling them; backslashes stay untouched. */
function escapeSqlLiteral(str) {
  return `'${String(str).replace(/'/g, "''")}'`;
}

function escapeTomlValue(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

const api = {
  buildProviderSqlExport,
  buildProviderInsertRow,
  buildInsertRow,
  escapeSqlLiteral,
  escapeTomlValue,
};

// Compatibility exports are derived too: existing callers keep their named
// functions, while a newly registered provider automatically receives the same
// build<Id>ProviderInsert entry point and any declared legacy SQL helpers.
for (const definition of getSqlDefinitions()) {
  const suffix = definition.id.charAt(0).toUpperCase() + definition.id.slice(1);
  api[`build${suffix}ProviderInsert`] = definition.importExport.toProviderSql;
  Object.assign(api, definition.importExport.sqlHelpers || {});
}

module.exports = api;
