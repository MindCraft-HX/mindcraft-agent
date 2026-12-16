'use strict';

/**
 * System-level config export IPC handlers.
 *
 * These operate at the system level — reading both CodeX and Claude provider
 * state via the same deps as systemImportIpc, then delegating to pure SQL
 * generation in db/export/providerSql.js.
 *
 * Handlers:
 *  - config-export-preview  → read providers, return counts + risk info
 *  - config-export-save     → open save dialog, generate SQL, write file
 */

const fs = require('fs');
const { dialog } = require('electron');
const { CORE_CHANNELS } = require('../../../shared/ipcChannels');
const { buildProviderSqlExport } = require('./providerSql');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Read CodeX providers from repository (SQLite-authoritative, T174).
 * Falls back to legacy deps.readCodexProviders if DB unavailable.
 */
async function readCodexFromRepo(deps) {
  try {
    const { getProviders } = require('../providerStorage');
    if (deps.getDb) {
      const db = await deps.getDb({ userDataDir: deps.userDataDir });
      return getProviders(db, 'codex', deps.readCodexProviders);
    }
  } catch (_) { /* fall through to legacy */ }
  // Legacy fallback
  return deps.readCodexProviders ? deps.readCodexProviders() : null;
}

/**
 * Read Claude providers from repository (SQLite-authoritative, T174).
 * Falls back to legacy deps.claudeGetConfig if DB unavailable.
 */
async function readClaudeFromRepo(deps) {
  try {
    const { getProviders } = require('../providerStorage');
    if (deps.getDb) {
      const db = await deps.getDb({ userDataDir: deps.userDataDir });
      return getProviders(db, 'claude', () => {
        return deps.claudeGetConfig
          ? deps.claudeGetConfig('claudeProviders', { providers: [], activeIdx: -1 })
          : null;
      });
    }
  } catch (_) { /* fall through */ }
  return deps.claudeGetConfig
    ? deps.claudeGetConfig('claudeProviders', { providers: [], activeIdx: -1 })
    : null;
}

/**
 * Read CodeBuddy providers from repository（同级补全项 4）。
 * codebuddy 无 legacy 存储（P1 起即 SQLite），无 legacy fallback。
 * C6：SQLite 无 codebuddy 行时，从运行时 conf（聊天实际读取的渠道）合成一条，
 * 让导出备份到用户真正在用的配置；运行时也未配置（仅官方登录态）则不合成，
 * claude/codex 的导出结果与现在完全一致。
 */
async function readCodebuddyFromRepo(deps) {
  let payload = { providers: [], activeIdx: -1 };
  try {
    const { getProviders } = require('../providerStorage');
    if (deps.getDb) {
      const db = await deps.getDb({ userDataDir: deps.userDataDir });
      payload = getProviders(db, 'codebuddy');
    }
  } catch (_) { payload = { providers: [], activeIdx: -1 }; }
  if (payload?.providers?.length) return payload;
  const runtimeProvider = buildRuntimeCodebuddyProvider(deps.readCodebuddyRuntime);
  return runtimeProvider ? { providers: [runtimeProvider], activeIdx: 0 } : { providers: [], activeIdx: -1 };
}

async function readAntigravityFromRepo(deps) {
  let payload = { providers: [], activeIdx: -1 };
  try {
    const { getProviders } = require('../providerStorage');
    if (deps.getDb) {
      const db = await deps.getDb({ userDataDir: deps.userDataDir });
      payload = getProviders(db, 'antigravity');
    }
  } catch (_) { payload = { providers: [], activeIdx: -1 }; }
  if (payload?.providers?.length) return payload;
  const runtimeProvider = await buildRuntimeAntigravityProvider(deps.readAntigravityRuntime);
  return runtimeProvider ? { providers: [runtimeProvider], activeIdx: 0 } : { providers: [], activeIdx: -1 };
}

async function buildRuntimeAntigravityProvider(readRuntime) {
  if (typeof readRuntime !== 'function') return null;
  let runtime = null;
  try { runtime = await readRuntime(); } catch (_) { return null; }
  const key = String(runtime?.apiKey || '').trim();
  const url = String(runtime?.baseUrl || '').trim();
  if (!key && !url) return null;
  return {
    name: 'Antigravity',
    key,
    url,
    model: String(runtime?.model || '').trim(),
    thoughtLevel: String(runtime?.thoughtLevel || '').trim(),
    runMode: String(runtime?.runMode || 'default'),
    noProxy: runtime?.noProxy !== false,
    website: '',
    note: '',
  };
}

/**
 * 导出侧合成渠道的固定名称（运行时 conf 不带名称）。
 * 品牌更名后新写 'WorkBuddy'；更名前导出的文件里写的是 'CodeBuddy'，导入侧按
 * agentType 识别渠道、不按名称匹配，旧文件照常可用。
 */
const RUNTIME_CODEBUDDY_PROVIDER_NAME = 'WorkBuddy';

/**
 * 运行时 conf → legacy provider 形态（与 providerStorage.daoToLegacyProvider 的
 * codebuddy 分支同形）。key 与 url 都为空视为“未配置”（官方登录态），返回 null。
 * 密钥脱敏不在这里做：buildProviderSqlExport 按 includeSecrets 统一清空 key。
 */
function buildRuntimeCodebuddyProvider(readRuntime) {
  if (typeof readRuntime !== 'function') return null;
  let runtime = null;
  try { runtime = readRuntime(); } catch (_) { return null; }
  const key = String(runtime?.apiKey || '').trim();
  const url = String(runtime?.baseUrl || '').trim();
  if (!key && !url) return null;
  return {
    name: RUNTIME_CODEBUDDY_PROVIDER_NAME,
    key,
    url,
    model: String(runtime?.model || '').trim(),
    permissionMode: runtime?.permissionMode === 'auto' ? 'auto' : 'readonly',
    website: '',
    note: '',
  };
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

/**
 * Register system-level export IPC handlers.
 *
 * @param {import('electron').IpcMain} ipcMain
 * @param {object} deps
 * @param {function(): object|null} deps.readCodexProviders  — legacy fallback
 * @param {function(string, any): any} deps.claudeGetConfig
 * @param {function} deps.getDb — DB singleton accessor
 * @param {string} deps.userDataDir
 * @param {function(): {apiKey:string,baseUrl:string,model:string,permissionMode:string}} [deps.readCodebuddyRuntime] —
 *   codebuddy 运行时渠道；SQLite 无 codebuddy 行时据此合成导出行（C6）
 */
function registerSystemExportIpc(ipcMain, deps) {
  // ---- Preview ----
  ipcMain.handle(CORE_CHANNELS.CONFIG_EXPORT_PREVIEW, async () => {
    try {
      const codexPayload = await readCodexFromRepo(deps);
      const claudePayload = await readClaudeFromRepo(deps);
      const codebuddyPayload = await readCodebuddyFromRepo(deps);
      const antigravityPayload = await readAntigravityFromRepo(deps);
      const codexStored = codexPayload?.providers || [];
      const claudeStored = claudePayload?.providers || [];
      const codebuddyStored = codebuddyPayload?.providers || [];
      const antigravityStored = antigravityPayload?.providers || [];

      const codexActiveIdx = codexPayload?.activeIdx ?? -1;
      const claudeActiveIdx = claudePayload?.activeIdx ?? -1;
      const codebuddyActiveIdx = codebuddyPayload?.activeIdx ?? -1;
      const antigravityActiveIdx = antigravityPayload?.activeIdx ?? -1;

      // Check for providers missing critical fields
      const incompleteClaude = claudeStored.filter((p) => !p.key && (!p.config || !p.config.env));
      const incompleteCodex = codexStored.filter((p) => !p.key);
      const incompleteCodebuddy = codebuddyStored.filter((p) => !p.key && !p.url);
      const incompleteAntigravity = antigravityStored.filter((p) => !p.key && !p.url);

      return {
        ok: true,
        codexCount: codexStored.length,
        claudeCount: claudeStored.length,
        codebuddyCount: codebuddyStored.length,
        antigravityCount: antigravityStored.length,
        codexActiveIdx,
        claudeActiveIdx,
        codebuddyActiveIdx,
        antigravityActiveIdx,
        hasSecrets: claudeStored.some((p) => {
          if (p.key) return true;
          const env = p.config?.env || {};
          return (typeof env.ANTHROPIC_AUTH_TOKEN === 'string' && env.ANTHROPIC_AUTH_TOKEN.length > 0)
              || (typeof env.ANTHROPIC_API_KEY === 'string' && env.ANTHROPIC_API_KEY.length > 0);
        }) || codexStored.some((p) => p.key) || codebuddyStored.some((p) => p.key) || antigravityStored.some((p) => p.key),
        incompleteCount: incompleteClaude.length + incompleteCodex.length + incompleteCodebuddy.length + incompleteAntigravity.length,
        incompleteNames: [
          ...incompleteClaude.map((p) => p.name || '(unnamed)'),
          ...incompleteCodex.map((p) => p.name || '(unnamed)'),
          ...incompleteCodebuddy.map((p) => p.name || '(unnamed)'),
          ...incompleteAntigravity.map((p) => p.name || '(unnamed)'),
        ],
      };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  // ---- Save ----
  ipcMain.handle(CORE_CHANNELS.CONFIG_EXPORT_SAVE, async (_, payload) => {
    const { includeSecrets = true, includeActive = false } = payload || {};

    try {
      // Read providers: both from repository (T174)
      const codexPayload = await readCodexFromRepo(deps);
      const claudePayload = await readClaudeFromRepo(deps);
      const codebuddyPayload = await readCodebuddyFromRepo(deps);
      const antigravityPayload = await readAntigravityFromRepo(deps);
      const codexStored = codexPayload?.providers || [];
      const claudeStored = claudePayload?.providers || [];
      const codebuddyStored = codebuddyPayload?.providers || [];
      const antigravityStored = antigravityPayload?.providers || [];
      const codexActiveIdx = codexPayload?.activeIdx ?? -1;
      const claudeActiveIdx = claudePayload?.activeIdx ?? -1;
      const codebuddyActiveIdx = codebuddyPayload?.activeIdx ?? -1;
      const antigravityActiveIdx = antigravityPayload?.activeIdx ?? -1;

      if (claudeStored.length === 0 && codexStored.length === 0 && codebuddyStored.length === 0 && antigravityStored.length === 0) {
        return { ok: false, error: 'No providers to export' };
      }

      // Generate default filename
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const dateStr = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
      const timeStr = `${pad(now.getHours())}${pad(now.getMinutes())}`;
      const defaultName = `mindcraft-providers-${dateStr}-${timeStr}.sql`;

      // Show save dialog
      const result = await dialog.showSaveDialog({
        title: 'Export Provider Config',
        defaultPath: defaultName,
        filters: [
          { name: 'SQL Files', extensions: ['sql'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      });

      if (result.canceled || !result.filePath) {
        return { ok: false, canceled: true };
      }

      // Generate SQL
      const sql = buildProviderSqlExport({
        claudeProviders: claudeStored,
        claudeActiveIdx,
        codexProviders: codexStored,
        codexActiveIdx,
        codebuddyProviders: codebuddyStored,
        codebuddyActiveIdx,
        antigravityProviders: antigravityStored,
        antigravityActiveIdx,
        includeSecrets,
        includeActive,
      });

      // Write file
      fs.writeFileSync(result.filePath, sql, 'utf8');

      // Build summary (without sensitive data)
      const exported = claudeStored.length + codexStored.length + codebuddyStored.length + antigravityStored.length;
      const warnings = [];
      if (!includeSecrets) {
        warnings.push('Keys were redacted (hidden-key export)');
      }

      return {
        ok: true,
        filePath: result.filePath,
        exported,
        codexCount: codexStored.length,
        claudeCount: claudeStored.length,
        codebuddyCount: codebuddyStored.length,
        antigravityCount: antigravityStored.length,
        includeSecrets,
        warnings,
      };
    } catch (e) {
      // Do NOT include SQL text or key-related info in error
      return { ok: false, error: 'Export failed: ' + (e.message || 'unknown error') };
    }
  });
}

module.exports = { registerSystemExportIpc, buildRuntimeCodebuddyProvider, buildRuntimeAntigravityProvider };
