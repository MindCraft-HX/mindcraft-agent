'use strict';

/** System-level provider export IPC, driven by importExport registrations. */

const fs = require('fs');
const { dialog } = require('electron');
const { CORE_CHANNELS } = require('../../../shared/ipcChannels');
const { buildProviderSqlExport } = require('./providerSql');
const { getProviders } = require('../../providers');

function getExportDefinitions() {
  return getProviders()
    .filter((provider) => provider.importExport)
    .slice()
    .sort((left, right) => (left.importExport.sqlOrder ?? 0) - (right.importExport.sqlOrder ?? 0));
}

function resolveProviderDeps(definition, deps) {
  return deps.providers?.[definition.id]
    || definition.importExport.adaptLegacyDeps?.(deps)
    || {};
}

async function readProviderPayload(definition, providerDeps, deps, { runtimeFallback = false } = {}) {
  let payload = null;
  try {
    if (deps.getDb) {
      const { getProviders: readRepository } = require('../providerStorage');
      const db = await deps.getDb({ userDataDir: deps.userDataDir });
      payload = readRepository(db, definition.id, providerDeps.readProviders);
    }
  } catch (_) { /* fall through to the legacy/runtime declaration */ }

  if (!payload && typeof providerDeps.readProviders === 'function') {
    payload = await providerDeps.readProviders();
  }
  if (!payload) payload = { providers: [], activeIdx: -1 };

  if (runtimeFallback && !payload.providers?.length && definition.importExport.buildRuntimeProvider) {
    const runtimeProvider = await definition.importExport.buildRuntimeProvider(providerDeps.readRuntime);
    if (runtimeProvider) return { providers: [runtimeProvider], activeIdx: 0 };
  }
  return payload;
}

async function readExportPayloads(definitions, deps) {
  const entries = [];
  for (const definition of definitions) {
    const providerDeps = resolveProviderDeps(definition, deps);
    const payload = await readProviderPayload(definition, providerDeps, deps, { runtimeFallback: true });
    entries.push({ definition, payload });
  }
  return entries;
}

function appendCounts(result, entries) {
  result.counts = result.counts || {};
  result.activeIndexes = result.activeIndexes || {};
  for (const { definition, payload } of entries) {
    const id = definition.id;
    const count = payload?.providers?.length || 0;
    const activeIdx = payload?.activeIdx ?? -1;
    result.counts[id] = count;
    result.activeIndexes[id] = activeIdx;
    result[`${id}Count`] = count;
    result[`${id}ActiveIdx`] = activeIdx;
  }
  return result;
}

function hasSecrets(entry) {
  const providers = entry.payload?.providers || [];
  const predicate = entry.definition.importExport.providerHasSecrets || ((provider) => Boolean(provider.key));
  return providers.some(predicate);
}

function incompleteProviders(entry) {
  const providers = entry.payload?.providers || [];
  const predicate = entry.definition.importExport.isIncomplete || ((provider) => !provider.key);
  return providers.filter(predicate);
}

function registerSystemExportIpc(ipcMain, deps) {
  const definitions = getExportDefinitions();

  ipcMain.handle(CORE_CHANNELS.CONFIG_EXPORT_PREVIEW, async () => {
    try {
      const entries = await readExportPayloads(definitions, deps);
      const incompleteNames = entries.flatMap((entry) =>
        incompleteProviders(entry).map((provider) => provider.name || '(unnamed)'));
      return appendCounts({
        ok: true,
        hasSecrets: entries.some(hasSecrets),
        incompleteCount: incompleteNames.length,
        incompleteNames,
      }, entries);
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle(CORE_CHANNELS.CONFIG_EXPORT_SAVE, async (_, payload) => {
    const { includeSecrets = true, includeActive = false } = payload || {};
    try {
      const entries = await readExportPayloads(definitions, deps);
      const exported = entries.reduce((total, entry) => total + (entry.payload?.providers?.length || 0), 0);
      if (exported === 0) return { ok: false, error: 'No providers to export' };

      const now = new Date();
      const pad = (value) => String(value).padStart(2, '0');
      const defaultName = `mindcraft-providers-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.sql`;
      const e2eExportFile = process.env.MINDCRAFT_E2E_TEST
        ? String(process.env.MINDCRAFT_E2E_EXPORT_FILE || '').trim()
        : '';
      const result = e2eExportFile
        ? { canceled: false, filePath: e2eExportFile }
        : await dialog.showSaveDialog({
        title: 'Export Provider Config',
        defaultPath: defaultName,
        filters: [
          { name: 'SQL Files', extensions: ['sql'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      });
      if (result.canceled || !result.filePath) return { ok: false, canceled: true };

      const providerPayloads = Object.fromEntries(entries.map((entry) => [entry.definition.id, entry.payload]));
      const sql = buildProviderSqlExport({ providerPayloads, includeSecrets, includeActive });
      fs.writeFileSync(result.filePath, sql, 'utf8');
      const warnings = [];
      if (!includeSecrets) warnings.push('Keys were redacted (hidden-key export)');
      return appendCounts({
        ok: true,
        filePath: result.filePath,
        exported,
        includeSecrets,
        warnings,
      }, entries);
    } catch (error) {
      return { ok: false, error: 'Export failed: ' + (error.message || 'unknown error') };
    }
  });
}

const api = { registerSystemExportIpc };
for (const definition of getExportDefinitions()) {
  if (!definition.importExport.buildRuntimeProvider) continue;
  const suffix = definition.id.charAt(0).toUpperCase() + definition.id.slice(1);
  api[`buildRuntime${suffix}Provider`] = definition.importExport.buildRuntimeProvider;
}

module.exports = api;
