'use strict';

/** System-level provider import IPC, driven by importExport registrations. */

const { dialog } = require('electron');
const { CORE_CHANNELS } = require('../../../shared/ipcChannels');
const { previewCcSwitchFile, previewLocalCliConfig, annotateConflicts, commitImport } = require('./index');
const { getDb, persistDb } = require('../index');
const { getProviders: readRepository } = require('../providerStorage');
const { getProviders } = require('../../providers');

function getImportDefinitions() {
  return getProviders()
    .filter((provider) => provider.importExport)
    .slice()
    .sort((left, right) => (left.importExport.order ?? 0) - (right.importExport.order ?? 0));
}

function resolveProviderDeps(definition, deps) {
  return deps.providers?.[definition.id]
    || definition.importExport.adaptLegacyDeps?.(deps)
    || {};
}

async function readProviderPayload(definition, providerDeps, deps) {
  try {
    if (deps.getDb) {
      const db = await deps.getDb({ userDataDir: deps.userDataDir });
      return readRepository(db, definition.id, providerDeps.readProviders);
    }
  } catch (_) { /* fall through to the legacy declaration */ }
  if (typeof providerDeps.readProviders === 'function') {
    return await providerDeps.readProviders() || { providers: [], activeIdx: -1 };
  }
  return { providers: [], activeIdx: -1 };
}

async function readStoredProviders(definitions, deps) {
  const stored = {};
  for (const definition of definitions) {
    const payload = await readProviderPayload(definition, resolveProviderDeps(definition, deps), deps);
    stored[definition.id] = payload?.providers || [];
  }
  return stored;
}

function pickImportedRuntimeChannel(decisions, previewMap, agentType) {
  const imported = [];
  for (const decision of decisions || []) {
    const preview = previewMap.get(decision?.tempId);
    if (preview?.agentType === agentType) imported.push(preview);
  }
  return imported.find((provider) => provider.isActive === true) || imported[0] || null;
}

function emptyResult() {
  return { ok: true, imported: 0, skipped: 0, providers: [], warnings: [], backupPath: '' };
}

function registerSystemImportIpc(ipcMain, deps) {
  const definitions = getImportDefinitions();
  const { userDataDir } = deps;

  ipcMain.handle(CORE_CHANNELS.CONFIG_IMPORT_PICK_FILE, async () => {
    try {
      const e2eImportFile = process.env.MINDCRAFT_E2E_TEST
        ? String(process.env.MINDCRAFT_E2E_IMPORT_FILE || '').trim()
        : '';
      if (e2eImportFile) return { ok: true, filePath: e2eImportFile };
      const result = await dialog.showOpenDialog({
        title: 'Import CC Switch Config',
        filters: [
          { name: 'SQL Files', extensions: ['sql'] },
          { name: 'All Files', extensions: ['*'] },
        ],
        properties: ['openFile'],
      });
      if (result.canceled || !result.filePaths?.length) return { ok: false, canceled: true };
      return { ok: true, filePath: result.filePaths[0] };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle(CORE_CHANNELS.CONFIG_IMPORT_PREVIEW, async (_, payload) => {
    const { source, filePath } = payload || {};
    try {
      if (source === 'cc-switch' && filePath) {
        const preview = previewCcSwitchFile(filePath);
        if (!preview.ok) return preview;
        const stored = await readStoredProviders(definitions, deps);
        const annotated = preview.providers.map((provider) => {
          const existingNames = new Set(
            (stored[provider.agentType] || []).map((item) => (item.name || '').toLowerCase()).filter(Boolean),
          );
          return {
            ...provider,
            conflict: existingNames.has((provider.name || '').toLowerCase()) ? 'name' : null,
          };
        });
        const summary = { skipped: 0 };
        for (const definition of definitions) {
          summary[definition.id] = annotated.filter((provider) => provider.agentType === definition.id).length;
        }
        summary.skipped = (preview.warnings || []).filter((warning) => warning.includes('unsupported app_type')).length;
        return {
          ok: true,
          source: 'cc-switch',
          summary,
          providers: annotated,
          skippedRows: (preview.warnings || [])
            .filter((warning) => warning.includes('unsupported app_type'))
            .map((warning) => ({ reason: warning, appType: '', name: '' })),
          warnings: (preview.warnings || []).filter((warning) => !warning.includes('unsupported app_type')),
        };
      }

      if (source === 'local-cli') {
        const { agentType } = payload || {};
        if (!agentType) return { ok: false, providers: [], warnings: ['agentType required for local-cli import'] };
        const definition = definitions.find((provider) => provider.id === agentType);
        const providerDeps = definition ? resolveProviderDeps(definition, deps) : {};
        if (!definition || typeof providerDeps.readLocalCliConfig !== 'function') {
          return { ok: false, providers: [], warnings: [`Unknown agentType for local-cli: ${agentType}`] };
        }
        const cliConfig = await providerDeps.readLocalCliConfig();
        const preview = previewLocalCliConfig({ agentType, cliConfig });
        if (!preview.ok) return preview;
        const stored = await readProviderPayload(definition, providerDeps, deps);
        preview.providers = annotateConflicts(preview.providers, stored.providers || []);
        return preview;
      }
      return { ok: false, providers: [], warnings: [`Unknown source: ${source}`] };
    } catch (error) {
      return { ok: false, providers: [], warnings: [error.message] };
    }
  });

  ipcMain.handle(CORE_CHANNELS.CONFIG_IMPORT_COMMIT, async (_, payload) => {
    const { source, providers: decisions, filePath } = payload || {};
    try {
      if (source !== 'cc-switch' || !filePath) {
        return { ok: false, imported: 0, skipped: 0, backupPath: '', warnings: ['Unsupported source for system import'] };
      }
      const preview = previewCcSwitchFile(filePath);
      if (!preview.ok) return preview;
      const previewProviders = preview.providers;
      const previewMap = new Map(previewProviders.map((provider) => [provider.tempId, provider]));
      const decisionsByType = Object.fromEntries(definitions.map((definition) => [definition.id, []]));
      let skipped = 0;

      for (const decision of decisions || []) {
        if (decision.action === 'skip') {
          skipped += 1;
          continue;
        }
        const previewProvider = previewMap.get(decision.tempId);
        if (!previewProvider || !decisionsByType[previewProvider.agentType]) {
          skipped += 1;
          continue;
        }
        decisionsByType[previewProvider.agentType].push(decision);
      }

      const db = await getDb({ userDataDir });
      const results = Object.fromEntries(definitions.map((definition) => [definition.id, emptyResult()]));
      for (const definition of definitions) {
        const providerDecisions = decisionsByType[definition.id];
        if (!providerDecisions.length) continue;
        const providerDeps = resolveProviderDeps(definition, deps);
        const payloadFromRepository = await readProviderPayload(definition, providerDeps, deps);
        const existing = payloadFromRepository?.providers || [];
        const activeIdx = payloadFromRepository?.activeIdx ?? -1;
        const toExistingConfig = definition.importExport.toExistingConfig
          || ((provider) => ({ key: provider.key || '', url: provider.url || '' }));
        const importedToActivate = activeIdx < 0
          ? pickImportedRuntimeChannel(providerDecisions, previewMap, definition.id)
          : null;
        results[definition.id] = commitImport(db, {
          providers: providerDecisions,
          previewProviders: previewProviders
            .filter((provider) => provider.agentType === definition.id)
            .map((provider) => ({
              ...provider,
              isActive: importedToActivate?.tempId === provider.tempId,
            })),
          existingProviders: existing.map((provider, index) => ({
            id: provider.id,
            name: provider.name,
            config: toExistingConfig(provider),
            isActive: index === activeIdx,
          })),
          agentType: definition.id,
          source,
          sourcePath: filePath || null,
          userDataDir,
        });
      }

      await persistDb();

      const runtimeApplied = {};
      for (const definition of definitions) {
        const hook = definition.importExport;
        const result = results[definition.id];
        if (typeof hook.toRuntime !== 'function') continue;
        runtimeApplied[definition.id] = false;
        const providerDeps = resolveProviderDeps(definition, deps);
        if (!result.ok || result.imported <= 0 || typeof providerDeps.writeRuntime !== 'function') continue;
        try {
          // Repository active state is authoritative after the import. Applying the
          // file's is_current row directly could overwrite a different active channel.
          const stored = await readProviderPayload(definition, providerDeps, deps);
          const active = stored?.providers?.[stored.activeIdx];
          const runtime = active ? hook.toRuntime(active) : null;
          if (runtime && !runtime.apiKey) {
            result.warnings.push(`Imported ${definition.displayName} channel has no API Key; enter a key before sending. The current runtime was left unchanged`);
          } else if (runtime) {
            await providerDeps.writeRuntime(runtime);
            runtimeApplied[definition.id] = true;
          }
        } catch (error) {
          result.warnings.push(`${definition.displayName} runtime channel was not applied: ` + (error?.message || 'unknown error'));
        }
      }

      const details = {};
      for (const definition of definitions) {
        const result = results[definition.id];
        details[definition.id] = {
          imported: result.imported || 0,
          skipped: result.skipped || 0,
          ...(Object.hasOwn(runtimeApplied, definition.id) ? { runtimeApplied: runtimeApplied[definition.id] } : {}),
        };
      }
      const allResults = definitions.map((definition) => results[definition.id]);
      return {
        ok: allResults.every((result) => result.ok),
        imported: allResults.reduce((total, result) => total + (result.imported || 0), 0),
        skipped: skipped + allResults.reduce((total, result) => total + (result.skipped || 0), 0),
        backupPath: allResults.find((result) => result.backupPath)?.backupPath || '',
        details,
        warnings: allResults.flatMap((result) => result.warnings || []),
      };
    } catch (error) {
      return { ok: false, imported: 0, skipped: 0, backupPath: '', warnings: [error.message] };
    }
  });
}

const api = { registerSystemImportIpc, pickImportedRuntimeChannel };
for (const definition of getImportDefinitions()) {
  if (typeof definition.importExport.toRuntime !== 'function') continue;
  const suffix = definition.id.charAt(0).toUpperCase() + definition.id.slice(1);
  api[`pickImported${suffix}Channel`] = (decisions, previewMap) =>
    pickImportedRuntimeChannel(decisions, previewMap, definition.id);
}

module.exports = api;
