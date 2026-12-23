'use strict';

/**
 * T198 Settings Storage Facade — single authority for all app-owned settings.
 *
 * Backed by a single JSON file: {userData}/app-settings.json
 * Replaces the 5-backend-7-location fragmentation with namespaced sections:
 *
 *   diagnostics    — legacy namespace stub (kept for app-settings.json schema compatibility)
 *   app            — locale, theme, orchestrationEnabled
 *   codexDefaults  — sandboxMode, defaultNetworkAccess, defaultWebSearch
 *   claudePrefs    — permissionPolicy, language, model, executablePath, tierModels
 *   misc           — generic KV (isUpdateAvailable, openDocTabs, recentDocs, etc.)
 *
 * Migration is lazy, per-namespace, on init(). Old backends are read once and
 * their data merged into app-settings.json. Old backends are NOT deleted.
 */

const path = require('path');
const fs = require('fs');

// ---------------------------------------------------------------------------
// Internal state
// ---------------------------------------------------------------------------

/** @type {string|null} */
let _dataDir = null;

/** @type {object|null} — in-memory cache, flushed on every set */
let _cache = null;

/** Which namespaces have already been migrated from old backends */
const _migrated = new Set();

/** Debounce: avoid writing on every rapid setter call */
let _flushTimer = null;
const FLUSH_DELAY_MS = 50;

function _scheduleFlush() {
  if (_flushTimer) return; // already scheduled
  _flushTimer = setTimeout(() => {
    _flushTimer = null;
    _write(_cache);
  }, FLUSH_DELAY_MS);
}

// ---------------------------------------------------------------------------
// File I/O
// ---------------------------------------------------------------------------

function _filePath() {
  if (!_dataDir) throw new Error('settingsFacade not initialized — call init(userDataPath) first');
  return path.join(_dataDir, 'app-settings.json');
}

function _read() {
  try {
    const fp = _filePath();
    if (fs.existsSync(fp)) {
      const raw = fs.readFileSync(fp, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    }
  } catch (_) { /* corrupt JSON → rebuild */ }
  return {};
}

function _write(data) {
  const fp = _filePath();
  const dir = path.dirname(fp);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = fp + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, fp);
  } catch (_) {
    // rename failed (e.g. EXDEV cross-volume), fall back to copy + unlink
    try { fs.copyFileSync(tmp, fp); fs.unlinkSync(tmp); } catch (_) {}
  }
}

// ---------------------------------------------------------------------------
// Section helpers
// ---------------------------------------------------------------------------

function _ensureSection(name) {
  if (!_cache) _cache = _read();
  if (!_cache[name] || typeof _cache[name] !== 'object' || Array.isArray(_cache[name])) {
    _cache[name] = {};
  }
  return _cache[name];
}

function _getSection(name) {
  if (!_cache) _cache = _read();
  const s = _cache[name];
  if (s && typeof s === 'object' && !Array.isArray(s)) return s;
  return {};
}

// ---------------------------------------------------------------------------
// Migration — read from old backends
// ---------------------------------------------------------------------------

/**
 * Try to read a value from an electron-conf store.
 * Returns undefined if the store is unavailable or key is missing.
 */
function _tryConfGet(configName, key) {
  try {
    // electron-conf is an optional dependency; don't crash if unavailable
    const Conf = require('electron-conf');
    const c = new Conf({ configName });
    return c.get(key);
  } catch (_) { /* not available */ }
}

/**
 * Read old theme.json if it exists.
 */
function _tryOldTheme() {
  if (!_dataDir) return undefined;
  try {
    const p = path.join(_dataDir, 'theme.json');
    if (fs.existsSync(p)) {
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      return data?.theme;
    }
  } catch (_) {}
}

/**
 * Read old claude-internal conf (fallback JSON if electron-conf unavailable).
 */
function _tryClaudeInternalConf() {
  try {
    const Conf = require('electron-conf');
    const c = new Conf({ configName: 'claude-internal' });
    return {
      permissionPolicy: c.get('claudePermissionPolicy'),
      language: c.get('claudeLanguage'),
      model: c.get('claudeModel'),
      executablePath: c.get('claudeExecutablePath'),
      tierModels: c.get('tierModels'),
    };
  } catch (_) {}
  // Fallback: read claude-internal.json directly
  try {
    if (_dataDir) {
      const p = path.join(_dataDir, 'claude-internal.json');
      if (fs.existsSync(p)) {
        const data = JSON.parse(fs.readFileSync(p, 'utf8'));
        return {
          permissionPolicy: data?.claudePermissionPolicy,
          language: data?.claudeLanguage,
          model: data?.claudeModel,
          executablePath: data?.claudeExecutablePath,
          tierModels: data?.tierModels,
        };
      }
    }
  } catch (_) {}
  return {};
}

/**
 * Migrate flat KV keys from old settingsStore into the misc namespace.
 * Old app-settings.json (from settingsStore.js) stored keys like
 * `isUpdateAvailable`, `recentDocs`, `openDocTabs` at the top level.
 */
function _migrateFlatKeys(existing) {
  const knownNamespaces = new Set(['diagnostics', 'app', 'codexDefaults', 'claudePrefs', 'misc']);
  let changed = false;
  for (const key of Object.keys(existing)) {
    if (knownNamespaces.has(key)) continue;
    const value = existing[key];
    // Only migrate if it looks like a plain value (not a namespace object)
    if (value === undefined) continue;
    if (!existing.misc) existing.misc = {};
    existing.misc[key] = value;
    delete existing[key];
    changed = true;
  }
  return changed;
}

// ---------------------------------------------------------------------------
// Public: init
// ---------------------------------------------------------------------------

/**
 * Initialize the facade and run migration from old backends.
 * Must be called once during app startup, before any getters/setters.
 *
 * @param {string} userDataPath — app.getPath('userData')
 */
function init(userDataPath) {
  if (_dataDir) return; // already initialized
  if (!userDataPath || typeof userDataPath !== 'string') {
    throw new Error('settingsFacade.init: userDataPath is required');
  }
  _dataDir = userDataPath;

  // Read existing file (may already have data from old diagnosticsFileUtils or settingsStore)
  let data = _read();

  // Migrate flat KV keys from old settingsStore into misc
  if (_migrateFlatKeys(data)) {
    _write(data);
  }

  _cache = data;
  _migrated.clear();

  // Ensure all known sections exist with defaults
  const defaults = {
    diagnostics: {},
    app: {},
    codexDefaults: {},
    claudePrefs: {},
    misc: {},
  };

  let changed = false;
  for (const [name, def] of Object.entries(defaults)) {
    if (!data[name] || typeof data[name] !== 'object' || Array.isArray(data[name])) {
      data[name] = { ...def };
      changed = true;
    }
  }

  // Migrate diagnostics — may already exist from old diagnosticsFileUtils
  _migrateNamespace('diagnostics', () => ({}));

  // Migrate app settings
  _migrateNamespace('app', () => ({
    locale: _tryConfGet('app-config', 'locale') || undefined,
    theme: _tryOldTheme() || undefined,
  }));

  // Migrate CodeX defaults
  _migrateNamespace('codexDefaults', () => {
    const vals = {};
    const sm = _tryConfGet('mindcraft-codex', 'sandboxMode');
    if (sm !== undefined) vals.sandboxMode = sm;
    const na = _tryConfGet('mindcraft-codex', 'defaultNetworkAccess');
    if (na !== undefined) vals.defaultNetworkAccess = na;
    const ws = _tryConfGet('mindcraft-codex', 'defaultWebSearch');
    if (ws !== undefined) vals.defaultWebSearch = ws;
    return vals;
  });

  // Migrate Claude internal prefs
  _migrateNamespace('claudePrefs', () => {
    const old = _tryClaudeInternalConf();
    const vals = {};
    if (old.permissionPolicy !== undefined) vals.permissionPolicy = old.permissionPolicy;
    if (old.language !== undefined) vals.language = old.language;
    if (old.model !== undefined) vals.model = old.model;
    if (old.executablePath !== undefined) vals.executablePath = old.executablePath;
    if (old.tierModels !== undefined && typeof old.tierModels === 'object') {
      vals.tierModels = old.tierModels;
    }
    return vals;
  });

  if (changed) {
    _write(_cache);
  }
}

/**
 * Migrate one namespace from old backend if not already present.
 */
function _migrateNamespace(name, reader) {
  if (_migrated.has(name)) return;
  _migrated.add(name);

  const section = _ensureSection(name);
  const existing = Object.keys(section).length;

  // If section has data (either pre-existing or migrated), skip
  if (existing > 0) return;

  const oldValues = reader();
  if (!oldValues || Object.keys(oldValues).length === 0) return;

  let changed = false;
  for (const [k, v] of Object.entries(oldValues)) {
    if (v !== undefined && section[k] === undefined) {
      section[k] = v;
      changed = true;
    }
  }
  if (changed) _write(_cache);
}

// ---------------------------------------------------------------------------
// Public: App (locale, theme, orchestration)
// ---------------------------------------------------------------------------

/**
 * 会话编排总开关（beta.31）。默认开启：MindCraft 的核心能力之一，安装即用；
 * 关闭后双 provider 不注入编排 MCP、指挥控制台隐藏（面板分派 IPC 同步拒绝）。
 * 存 app.orchestrationEnabled，缺省 true（未写过设置的老用户不受影响）。
 */
function getOrchestrationEnabled() {
  const s = _getSection('app');
  return typeof s.orchestrationEnabled === 'boolean' ? s.orchestrationEnabled : true;
}

function setOrchestrationEnabled(enabled) {
  const s = _ensureSection('app');
  s.orchestrationEnabled = Boolean(enabled);
  _scheduleFlush();
}

/**
 * 编排指定模型与思考强度开关（1.5.0）。默认开启：允许指挥会话在 orchestrate_send 中
 * 按目标渠道已添加模型指定 model 与 effort；关闭后不暴露对应参数、忽略传入值、
 * list_sessions 不返回可选模型目录。存 app.orchestrationModelControlEnabled，缺省 true。
 */
function getOrchestrationModelControlEnabled() {
  const s = _getSection('app');
  return typeof s.orchestrationModelControlEnabled === 'boolean' ? s.orchestrationModelControlEnabled : true;
}

function setOrchestrationModelControlEnabled(enabled) {
  const s = _ensureSection('app');
  s.orchestrationModelControlEnabled = Boolean(enabled);
  _scheduleFlush();
}

function getLocale() {
  const s = _getSection('app');
  return s.locale || null;
}

function setLocale(loc) {
  const s = _ensureSection('app');
  s.locale = loc;
  _scheduleFlush();
}

function getTheme() {
  const s = _getSection('app');
  return s.theme || null;
}

function setTheme(name) {
  const s = _ensureSection('app');
  s.theme = name;
  _scheduleFlush();
}

// ---------------------------------------------------------------------------
// Public: CodeX defaults
// ---------------------------------------------------------------------------

/** @param {'sandboxMode'|'defaultNetworkAccess'|'defaultWebSearch'} key */
function getCodexDefault(key) {
  const s = _getSection('codexDefaults');
  return s[key];
}

/** @param {'sandboxMode'|'defaultNetworkAccess'|'defaultWebSearch'} key */
function setCodexDefault(key, value) {
  const s = _ensureSection('codexDefaults');
  s[key] = value;
  _scheduleFlush();
}

// ---------------------------------------------------------------------------
// Public: Claude internal prefs
// ---------------------------------------------------------------------------

/** @param {'permissionPolicy'|'language'|'model'|'executablePath'|'tierModels'|'selectedTier'|'effortLevel'} key */
function getClaudePref(key) {
  const s = _getSection('claudePrefs');
  return s[key];
}

/** @param {'permissionPolicy'|'language'|'model'|'executablePath'|'tierModels'|'selectedTier'|'effortLevel'} key */
function setClaudePref(key, value) {
  const s = _ensureSection('claudePrefs');
  s[key] = value;
  _scheduleFlush();
}

// ---------------------------------------------------------------------------
// Public: Voice input preferences (persisted in misc.uiPreferences / app)
// ---------------------------------------------------------------------------

const VOICE_SILENCE_TIMEOUT_OPTIONS = Object.freeze([3500, 5000, 8000, 0]);
const DEFAULT_VOICE_SETTINGS = Object.freeze({
  voiceSilenceTimeoutMs: 5000,
  voiceDeviceId: '',
  voiceIdleHibernate: true,
});

function _normalizeVoiceSilenceTimeoutMs(val) {
  if (val === '' || val === null || val === undefined || typeof val === 'boolean') {
    return DEFAULT_VOICE_SETTINGS.voiceSilenceTimeoutMs;
  }
  const n = Number(val);
  return VOICE_SILENCE_TIMEOUT_OPTIONS.includes(n)
    ? n
    : DEFAULT_VOICE_SETTINGS.voiceSilenceTimeoutMs;
}

function _readUiPrefsObj() {
  const misc = _getSection('misc');
  const ui = misc.uiPreferences;
  return ui && typeof ui === 'object' && !Array.isArray(ui) ? ui : {};
}

function _writeUiPrefsPatch(patch) {
  const misc = _ensureSection('misc');
  const prev = misc.uiPreferences && typeof misc.uiPreferences === 'object' && !Array.isArray(misc.uiPreferences)
    ? misc.uiPreferences
    : {};
  misc.uiPreferences = { ...prev, ...patch };
  _scheduleFlush();
}

function getVoiceSilenceTimeoutMs() {
  const ui = _readUiPrefsObj();
  if (ui.voiceSilenceTimeoutMs !== undefined) {
    return _normalizeVoiceSilenceTimeoutMs(ui.voiceSilenceTimeoutMs);
  }
  const appSec = _getSection('app');
  return _normalizeVoiceSilenceTimeoutMs(appSec.voiceSilenceTimeoutMs);
}

function setVoiceSilenceTimeoutMs(ms) {
  const normalized = _normalizeVoiceSilenceTimeoutMs(ms);
  _writeUiPrefsPatch({ voiceSilenceTimeoutMs: normalized });
  return normalized;
}

function getVoiceDeviceId() {
  const ui = _readUiPrefsObj();
  if (typeof ui.voiceDeviceId === 'string') return ui.voiceDeviceId.trim();
  const appSec = _getSection('app');
  return typeof appSec.voiceDeviceId === 'string' ? appSec.voiceDeviceId.trim() : DEFAULT_VOICE_SETTINGS.voiceDeviceId;
}

function setVoiceDeviceId(deviceId) {
  const normalized = typeof deviceId === 'string' ? deviceId.trim() : '';
  _writeUiPrefsPatch({ voiceDeviceId: normalized });
  return normalized;
}

function getVoiceIdleHibernate() {
  const ui = _readUiPrefsObj();
  if (typeof ui.voiceIdleHibernate === 'boolean') return ui.voiceIdleHibernate;
  const appSec = _getSection('app');
  return typeof appSec.voiceIdleHibernate === 'boolean'
    ? appSec.voiceIdleHibernate
    : DEFAULT_VOICE_SETTINGS.voiceIdleHibernate;
}

function setVoiceIdleHibernate(enabled) {
  const normalized = Boolean(enabled);
  _writeUiPrefsPatch({ voiceIdleHibernate: normalized });
  return normalized;
}

function getVoiceSettings() {
  return {
    voiceSilenceTimeoutMs: getVoiceSilenceTimeoutMs(),
    voiceDeviceId: getVoiceDeviceId(),
    voiceIdleHibernate: getVoiceIdleHibernate(),
  };
}

function setVoiceSettings(patch = {}) {
  if (!patch || typeof patch !== 'object') return getVoiceSettings();
  const updates = {};
  if ('voiceSilenceTimeoutMs' in patch) {
    updates.voiceSilenceTimeoutMs = _normalizeVoiceSilenceTimeoutMs(patch.voiceSilenceTimeoutMs);
  }
  if ('voiceDeviceId' in patch) {
    updates.voiceDeviceId = typeof patch.voiceDeviceId === 'string' ? patch.voiceDeviceId.trim() : '';
  }
  if ('voiceIdleHibernate' in patch) {
    updates.voiceIdleHibernate = Boolean(patch.voiceIdleHibernate);
  }
  if (Object.keys(updates).length > 0) {
    _writeUiPrefsPatch(updates);
  }
  return getVoiceSettings();
}

// ---------------------------------------------------------------------------
// Public: Misc KV (generic settings)
// ---------------------------------------------------------------------------

/**
 * Get a misc key. Returns defaultValue if key doesn't exist.
 */
function getMisc(key, defaultValue) {
  const s = _getSection('misc');
  const val = s[key];
  return val !== undefined ? val : defaultValue;
}

/**
 * Set a misc key.
 */
function setMisc(key, value) {
  const s = _ensureSection('misc');
  s[key] = value;
  _scheduleFlush();
}

// ---------------------------------------------------------------------------
// Public: Snapshot (for e2e smoke / full-settings clients)
// ---------------------------------------------------------------------------

function getAll() {
  if (!_cache) _cache = _read();
  return _cache || {};
}

// ---------------------------------------------------------------------------
// Public: Diagnostics internals (for test observation only)
// ---------------------------------------------------------------------------

/**
 * Return the raw in-memory cache. For tests only.
 */
function _getCache() {
  return _cache;
}

/**
 * Reset internal state. For tests only.
 */
function _reset() {
  _dataDir = null;
  _cache = null;
  _migrated.clear();
  if (_flushTimer) { clearTimeout(_flushTimer); _flushTimer = null; }
}

/**
 * Immediately flush pending writes to disk.
 * Call this on before-quit / prepareForUpdateInstall to avoid data loss.
 */
function flush() {
  if (_flushTimer) { clearTimeout(_flushTimer); _flushTimer = null; }
  if (_cache) _write(_cache);
}

module.exports = {
  init,
  getLocale,
  setLocale,
  getOrchestrationEnabled,
  setOrchestrationEnabled,
  getOrchestrationModelControlEnabled,
  setOrchestrationModelControlEnabled,
  getTheme,
  setTheme,
  getCodexDefault,
  setCodexDefault,
  getClaudePref,
  setClaudePref,
  VOICE_SILENCE_TIMEOUT_OPTIONS,
  DEFAULT_VOICE_SETTINGS,
  getVoiceSilenceTimeoutMs,
  setVoiceSilenceTimeoutMs,
  getVoiceDeviceId,
  setVoiceDeviceId,
  getVoiceIdleHibernate,
  setVoiceIdleHibernate,
  getVoiceSettings,
  setVoiceSettings,
  getMisc,
  setMisc,
  getAll,
  flush,
  // test helpers (aliases for backward compat)
  _getCache,
  _reset,
  _flush: flush,
};
