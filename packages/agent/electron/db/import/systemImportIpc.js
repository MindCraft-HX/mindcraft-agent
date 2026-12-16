'use strict';

/**
 * System-level config import IPC handlers.
 *
 * Unlike the per-agent import handlers (codex-config-import-* / claude-config-import-*),
 * these operate at the system level and handle CC Switch .sql files which may contain
 * BOTH CodeX and Claude providers mixed together.
 *
 * Handlers:
 *  - config-import-pick-file     → file picker dialog for .sql files
 *  - config-import-preview       → parse .sql, group by agent type, detect conflicts
 *  - config-import-commit        → write to both CodeX and Claude storages
 */

const fs = require('fs');
const { dialog } = require('electron');
const { CORE_CHANNELS } = require('../../../shared/ipcChannels');
const { previewCcSwitchFile, previewLocalCliConfig, annotateConflicts, commitImport } = require('./index');
const { getDb, persistDb } = require('../index');
const { getProviders } = require('../providerStorage');
const { toCodebuddyRuntime } = require('../providerStorage/codebuddyShape');
const { toAntigravityRuntime } = require('../providerStorage/antigravityShape');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Read CodeX providers from repository (SQLite-authoritative, T174).
 * Falls back to legacy deps.readCodexProviders if DB unavailable.
 */
async function readCodexFromRepo(deps) {
  try {
    if (deps.getDb) {
      const db = await deps.getDb({ userDataDir: deps.userDataDir });
      return getProviders(db, 'codex', deps.readCodexProviders);
    }
  } catch (_) { /* fall through to legacy */ }
  return deps.readCodexProviders ? deps.readCodexProviders() : null;
}

/**
 * Read Claude providers from repository (SQLite-authoritative, T174).
 * Falls back to legacy deps.claudeGetConfig if DB unavailable.
 */
async function readClaudeFromRepo(deps) {
  try {
    if (deps.getDb) {
      const db = await deps.getDb({ userDataDir: deps.userDataDir });
      return getProviders(db, 'claude', () => {
        return deps.claudeGetConfig
          ? deps.claudeGetConfig('claudeProviders', { providers: [], activeIdx: -1 })
          : null;
      });
    }
  } catch (_) { /* fall through to legacy */ }
  return deps.claudeGetConfig
    ? deps.claudeGetConfig('claudeProviders', { providers: [], activeIdx: -1 })
    : null;
}

/**
 * Read CodeBuddy providers from repository（同级补全项 4）。
 * codebuddy 无 legacy 存储（P1 起即 SQLite），无 legacy fallback。
 */
async function readCodebuddyFromRepo(deps) {
  try {
    if (deps.getDb) {
      const db = await deps.getDb({ userDataDir: deps.userDataDir });
      return getProviders(db, 'codebuddy');
    }
  } catch (_) { /* fall through */ }
  return { providers: [], activeIdx: -1 };
}

async function readAntigravityFromRepo(deps) {
  try {
    if (deps.getDb) {
      const db = await deps.getDb({ userDataDir: deps.userDataDir });
      return getProviders(db, 'antigravity');
    }
  } catch (_) { /* fall through */ }
  return { providers: [], activeIdx: -1 };
}

function pickImportedAntigravityChannel(decisions, previewMap) {
  const imported = [];
  for (const d of (decisions || [])) {
    const preview = previewMap.get(d?.tempId);
    if (preview?.agentType === 'antigravity') imported.push(preview);
  }
  return imported.find((p) => p.isActive === true) || imported[0] || null;
}

/**
 * Pick the imported CodeBuddy channel to project into the runtime conf（C6）。
 * 决策顺序（UI 按预览顺序提交）里第一条被标记为当前渠道的优先，否则第一条。
 * 只在本次真正导入（add / overwrite / rename）的行里选。
 */
function pickImportedCodebuddyChannel(decisions, previewMap) {
  const imported = [];
  for (const d of (decisions || [])) {
    const preview = previewMap.get(d?.tempId);
    if (preview?.agentType === 'codebuddy') imported.push(preview);
  }
  return imported.find((p) => p.isActive === true) || imported[0] || null;
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

/**
 * Register system-level import IPC handlers.
 *
 * @param {import('electron').IpcMain} ipcMain
 * @param {object} deps
 * @param {function(): object|null} deps.readCodexProviders — returns { providers: [...], activeIdx } (read-only legacy fallback; writes go through SQLite)
 * @param {function(string, any): any} deps.claudeGetConfig — confGet from electron-conf (claude internalConf)
 * @param {function(string, any): void} deps.claudeSetConfig — confSet from electron-conf
 * @param {string} deps.userDataDir
 * @param {function(): string} [deps.readCodexConfigTomlRaw] — for local-cli CodeX import
 * @param {function(): object} [deps.readClaudeRuntimeConfig] — for local-cli Claude import
 * @param {function(): {apiKey:string,baseUrl:string,model:string,permissionMode:string}} [deps.readCodebuddyRuntime] — codebuddy 运行时渠道（C6）
 * @param {function({apiKey:string,baseUrl:string,model:string,permissionMode:string}): void} [deps.writeCodebuddyRuntime] — 导入成功后写 codebuddy 运行时渠道（C6）
 */
function registerSystemImportIpc(ipcMain, deps) {
  const {
    claudeSetConfig,
    userDataDir,
    readCodexConfigTomlRaw,
    readClaudeRuntimeConfig,
  } = deps;

  // ---- File picker ----
  ipcMain.handle(CORE_CHANNELS.CONFIG_IMPORT_PICK_FILE, async () => {
    try {
      const result = await dialog.showOpenDialog({
        title: 'Import CC Switch Config',
        filters: [
          { name: 'SQL Files', extensions: ['sql'] },
          { name: 'All Files', extensions: ['*'] },
        ],
        properties: ['openFile'],
      });
      if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
        return { ok: false, canceled: true };
      }
      return { ok: true, filePath: result.filePaths[0] };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  // ---- Preview ----
  ipcMain.handle(CORE_CHANNELS.CONFIG_IMPORT_PREVIEW, async (_, payload) => {
    const { source, filePath } = payload || {};

    try {
      if (source === 'cc-switch' && filePath) {
        const preview = previewCcSwitchFile(filePath);
        if (!preview.ok) return preview;

        // Annotate conflicts against BOTH storages
        const codexPayload = await readCodexFromRepo(deps);
        const codexStored = codexPayload?.providers || [];
        const claudePayload = await readClaudeFromRepo(deps);
        const claudeStored = claudePayload?.providers || [];
        const codebuddyPayload = await readCodebuddyFromRepo(deps);
        const codebuddyStored = codebuddyPayload?.providers || [];
        const antigravityPayload = await readAntigravityFromRepo(deps);
        const antigravityStored = antigravityPayload?.providers || [];

        // Annotate per agent type
        const annotated = preview.providers.map((p) => {
          const existing = p.agentType === 'codex'
            ? codexStored
            : p.agentType === 'codebuddy' ? codebuddyStored
              : p.agentType === 'antigravity' ? antigravityStored : claudeStored;
          const existingNames = new Set(
            existing.map((ep) => (ep.name || '').toLowerCase()).filter(Boolean),
          );
          const nameKey = (p.name || '').toLowerCase();
          return { ...p, conflict: existingNames.has(nameKey) ? 'name' : null };
        });

        return {
          ok: true,
          source: 'cc-switch',
          summary: {
            codex: annotated.filter((p) => p.agentType === 'codex').length,
            claude: annotated.filter((p) => p.agentType === 'claude').length,
            codebuddy: annotated.filter((p) => p.agentType === 'codebuddy').length,
            antigravity: annotated.filter((p) => p.agentType === 'antigravity').length,
            skipped: preview.warnings ? preview.warnings.filter((w) => w.includes('unsupported app_type')).length : 0,
          },
          providers: annotated,
          skippedRows: (preview.warnings || [])
            .filter((w) => w.includes('unsupported app_type'))
            .map((w) => ({ reason: w, appType: '', name: '' })),
          warnings: (preview.warnings || []).filter((w) => !w.includes('unsupported app_type')),
        };
      }

      if (source === 'local-cli') {
        // Local CLI import — per agent type
        const { agentType } = payload || {};
        if (!agentType) {
          return { ok: false, providers: [], warnings: ['agentType required for local-cli import'] };
        }

        if (agentType === 'codex') {
          const tomlRaw = readCodexConfigTomlRaw ? readCodexConfigTomlRaw() : '';
          let tomlConfig = {};
          if (tomlRaw) {
            try {
              const { parseSimpleTomlContent } = require('../../codex/configManager');
              tomlConfig = parseSimpleTomlContent(tomlRaw);
            } catch (_) { /* keep empty */ }
          }
          const preview = previewLocalCliConfig({ agentType: 'codex', cliConfig: tomlConfig });
          if (!preview.ok) return preview;

          const codexPayload = await readCodexFromRepo(deps);
          const existing = codexPayload?.providers || [];
          preview.providers = annotateConflicts(preview.providers, existing);
          return preview;
        }

        if (agentType === 'claude') {
          const fromFile = readClaudeRuntimeConfig ? readClaudeRuntimeConfig() : {};
          const cliConfig = {
            ANTHROPIC_AUTH_TOKEN: fromFile.apiKey || '',
            ANTHROPIC_BASE_URL: fromFile.baseURL || '',
          };
          const preview = previewLocalCliConfig({ agentType: 'claude', cliConfig });
          if (!preview.ok) return preview;

          const stored = await readClaudeFromRepo(deps) || { providers: [], activeIdx: -1 };
          preview.providers = annotateConflicts(preview.providers, stored.providers || []);
          return preview;
        }

        return { ok: false, providers: [], warnings: [`Unknown agentType for local-cli: ${agentType}`] };
      }

      return { ok: false, providers: [], warnings: [`Unknown source: ${source}`] };
    } catch (e) {
      return { ok: false, providers: [], warnings: [e.message] };
    }
  });

  // ---- Commit (global CC Switch) ----
  ipcMain.handle(CORE_CHANNELS.CONFIG_IMPORT_COMMIT, async (_, payload) => {
    const {
      source,
      providers: decisions,
      filePath,
    } = payload || {};

    try {
      // ---- Re-parse preview ----
      let previewProviders = [];

      if (source === 'cc-switch' && filePath) {
        const preview = previewCcSwitchFile(filePath);
        if (!preview.ok) return preview;
        previewProviders = preview.providers;
      } else {
        return { ok: false, imported: 0, skipped: 0, backupPath: '', warnings: ['Unsupported source for system import'] };
      }

      // ---- Split decisions by agent type ----
      const previewMap = new Map();
      for (const pp of previewProviders) {
        previewMap.set(pp.tempId, pp);
      }

      const codexDecisions = [];
      const claudeDecisions = [];
      const codebuddyDecisions = [];
      const antigravityDecisions = [];
      let skipped = 0;

      for (const d of (decisions || [])) {
        if (d.action === 'skip') {
          skipped += 1;
          continue;
        }
        const preview = previewMap.get(d.tempId);
        if (!preview) {
          skipped += 1;
          continue;
        }
        if (preview.agentType === 'codex') {
          codexDecisions.push(d);
        } else if (preview.agentType === 'claude') {
          claudeDecisions.push(d);
        } else if (preview.agentType === 'codebuddy') {
          codebuddyDecisions.push(d);
        } else if (preview.agentType === 'antigravity') {
          antigravityDecisions.push(d);
        } else {
          skipped += 1;
        }
      }

      // ---- Commit CodeX providers ----
      const db = await getDb({ userDataDir });
      const codexPayload = await readCodexFromRepo(deps);
      const codexExisting = codexPayload?.providers || [];
      const codexActiveIdx = codexPayload?.activeIdx ?? -1;

      let codexResult = { ok: true, imported: 0, skipped: 0, providers: [], warnings: [], backupPath: '' };
      if (codexDecisions.length > 0) {
        // Always clear CC Switch active flag — MindCraft manages its own active state
        const codexPreviewForCommit = previewProviders
          .filter((p) => p.agentType === 'codex')
          .map((p) => ({ ...p, isActive: false }));

        codexResult = commitImport(db, {
          providers: codexDecisions,
          previewProviders: codexPreviewForCommit,
          existingProviders: codexExisting.map((p, i) => ({
            id: p.id,  // real UUID from repository
            name: p.name,
            config: {
              key: p.key || '',
              url: p.url || '',
              model: p.model || '',
              reasoningEffort: p.reasoningEffort || '',
              contextWindow: p.contextWindow || 0,
              apiFormat: p.apiFormat || '',
              authJson: p.authJson || {},
              alternativeModels: Array.isArray(p.alternativeModels) ? p.alternativeModels : [],
              tomlText: p.tomlText || '',
            },
            isActive: i === codexActiveIdx,
          })),
          agentType: 'codex',
          source,
          sourcePath: filePath || null,
          userDataDir,
        });
      }

      // ---- Commit Claude providers ----
      let claudeResult = { ok: true, imported: 0, skipped: 0, providers: [], warnings: [], backupPath: '' };
      if (claudeDecisions.length > 0) {
        const claudePayload = await readClaudeFromRepo(deps);
        const claudeExisting = claudePayload?.providers || [];
        const claudeOrigActiveIdx = claudePayload?.activeIdx ?? -1;

        // Always clear CC Switch active flag — MindCraft manages its own active state
        const claudePreviewForCommit = previewProviders
          .filter((p) => p.agentType === 'claude')
          .map((p) => ({ ...p, isActive: false }));

        claudeResult = commitImport(db, {
          providers: claudeDecisions,
          previewProviders: claudePreviewForCommit,
          existingProviders: claudeExisting.map((p, i) => ({
            id: p.id,  // real UUID from repository
            name: p.name,
            config: { key: p.key || '', url: p.url || '', model: '', reasoningEffort: '', apiFormat: '' },
            isActive: i === claudeOrigActiveIdx,
          })),
          agentType: 'claude',
          source,
          sourcePath: filePath || null,
          userDataDir,
        });

        }

      // ---- Commit CodeBuddy providers（同级补全项 4）----
      let codebuddyResult = { ok: true, imported: 0, skipped: 0, providers: [], warnings: [], backupPath: '' };
      if (codebuddyDecisions.length > 0) {
        const codebuddyPayload = await readCodebuddyFromRepo(deps);
        const codebuddyExisting = codebuddyPayload?.providers || [];
        const codebuddyActiveIdx = codebuddyPayload?.activeIdx ?? -1;

        // Always clear CC Switch active flag — MindCraft manages its own active state
        const codebuddyPreviewForCommit = previewProviders
          .filter((p) => p.agentType === 'codebuddy')
          .map((p) => ({ ...p, isActive: false }));

        codebuddyResult = commitImport(db, {
          providers: codebuddyDecisions,
          previewProviders: codebuddyPreviewForCommit,
          existingProviders: codebuddyExisting.map((p, i) => ({
            id: p.id,  // real UUID from repository
            name: p.name,
            config: {
              key: p.key || '',
              url: p.url || '',
              model: p.model || '',
              permissionMode: p.permissionMode === 'auto' ? 'auto' : 'readonly',
            },
            isActive: i === codebuddyActiveIdx,
          })),
          agentType: 'codebuddy',
          source,
          sourcePath: filePath || null,
          userDataDir,
        });
      }

      // ---- Commit Antigravity providers ----
      let antigravityResult = { ok: true, imported: 0, skipped: 0, providers: [], warnings: [], backupPath: '' };
      if (antigravityDecisions.length > 0) {
        const antigravityPayload = await readAntigravityFromRepo(deps);
        const antigravityExisting = antigravityPayload?.providers || [];
        const antigravityActiveIdx = antigravityPayload?.activeIdx ?? -1;
        const antigravityPreviewForCommit = previewProviders
          .filter((p) => p.agentType === 'antigravity')
          .map((p) => ({ ...p, isActive: false }));
        antigravityResult = commitImport(db, {
          providers: antigravityDecisions,
          previewProviders: antigravityPreviewForCommit,
          existingProviders: antigravityExisting.map((p, i) => ({
            id: p.id,
            name: p.name,
            config: {
              key: p.key || '', url: p.url || '', model: p.model || '',
              thoughtLevel: p.thoughtLevel || '', runMode: p.runMode || 'default', noProxy: p.noProxy !== false,
            },
            isActive: i === antigravityActiveIdx,
          })),
          agentType: 'antigravity',
          source,
          sourcePath: filePath || null,
          userDataDir,
        });
      }

      // ---- Persist DB ----
      await persistDb();

      // ---- Project the imported CodeBuddy channel into the runtime conf（C6）----
      // codebuddy 聊天只读运行时 conf（SQLite 行对运行时不可见）：导入提交成功后把
      // 本次导入的激活渠道写进去，导入的配置才真正生效。CC Switch 文件标记的
      // 当前渠道优先，否则取本次导入的第一条。只动 codebuddy，claude/codex 不变。
      let codebuddyRuntimeApplied = false;
      if (codebuddyResult.ok && codebuddyResult.imported > 0 && typeof deps.writeCodebuddyRuntime === 'function') {
        try {
          const channel = pickImportedCodebuddyChannel(codebuddyDecisions, previewMap);
          const runtime = channel ? toCodebuddyRuntime(channel.config || {}) : null;
          const current = typeof deps.readCodebuddyRuntime === 'function' ? deps.readCodebuddyRuntime() : null;
          if (runtime && !runtime.apiKey && String(current?.apiKey || '').trim()) {
            // 脱敏导出（key 为空）不得清掉正在使用的 key：SQLite 照常落库，运行时不改
            codebuddyResult.warnings.push('Imported WorkBuddy channel has no API Key (redacted export); the runtime channel was left unchanged');
          } else if (runtime) {
            deps.writeCodebuddyRuntime(runtime);
            codebuddyRuntimeApplied = true;
          }
        } catch (e) {
          codebuddyResult.warnings.push('WorkBuddy runtime channel was not applied: ' + (e?.message || 'unknown error'));
        }
      }

      let antigravityRuntimeApplied = false;
      if (antigravityResult.ok && antigravityResult.imported > 0 && typeof deps.writeAntigravityRuntime === 'function') {
        try {
          const channel = pickImportedAntigravityChannel(antigravityDecisions, previewMap);
          const runtime = channel ? toAntigravityRuntime(channel.config || {}) : null;
          const current = typeof deps.readAntigravityRuntime === 'function' ? await deps.readAntigravityRuntime() : null;
          if (runtime && !runtime.apiKey && String(current?.apiKey || '').trim()) {
            antigravityResult.warnings.push('Imported Antigravity channel has no API Key (redacted export); the runtime channel was left unchanged');
          } else if (runtime) {
            await deps.writeAntigravityRuntime(runtime);
            antigravityRuntimeApplied = true;
          }
        } catch (e) {
          antigravityResult.warnings.push('Antigravity runtime channel was not applied: ' + (e?.message || 'unknown error'));
        }
      }

      return {
        ok: codexResult.ok && claudeResult.ok && codebuddyResult.ok && antigravityResult.ok,
        imported: (codexResult.imported || 0) + (claudeResult.imported || 0) + (codebuddyResult.imported || 0) + (antigravityResult.imported || 0),
        skipped: skipped + (codexResult.skipped || 0) + (claudeResult.skipped || 0) + (codebuddyResult.skipped || 0) + (antigravityResult.skipped || 0),
        backupPath: codexResult.backupPath || claudeResult.backupPath || codebuddyResult.backupPath || antigravityResult.backupPath || '',
        details: {
          codex: { imported: codexResult.imported || 0, skipped: codexResult.skipped || 0 },
          claude: { imported: claudeResult.imported || 0, skipped: claudeResult.skipped || 0 },
          codebuddy: {
            imported: codebuddyResult.imported || 0,
            skipped: codebuddyResult.skipped || 0,
            runtimeApplied: codebuddyRuntimeApplied,
          },
          antigravity: {
            imported: antigravityResult.imported || 0,
            skipped: antigravityResult.skipped || 0,
            runtimeApplied: antigravityRuntimeApplied,
          },
        },
        warnings: [
          ...(codexResult.warnings || []),
          ...(claudeResult.warnings || []),
          ...(codebuddyResult.warnings || []),
          ...(antigravityResult.warnings || []),
        ],
      };
    } catch (e) {
      return { ok: false, imported: 0, skipped: 0, backupPath: '', warnings: [e.message] };
    }
  });
}

module.exports = { registerSystemImportIpc, pickImportedCodebuddyChannel, pickImportedAntigravityChannel };
