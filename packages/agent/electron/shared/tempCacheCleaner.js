'use strict';

/**
 * 安全的本地临时缓存体积统计与一键清理模块。
 *
 * 硬性安全红线（白名单制）：
 *   仅允许统计与清理 Electron userData 根目录下明确的纯临时/历史遗留诊断产物：
 *     1. {userData}/codex-tmp-uploads/（粘贴/拖拽图片的临时中转上传目录）
 *     2. {userData}/diagnostics/（历史遗留的排查日志与报文快照目录）
 *     3. {userData}/token-metrics-diagnostics.log*（历史遗留的顶层采样日志文件）
 *
 *   严禁触碰：
 *     - mindcraft.db* / backups/（API 渠道、密钥与会话索引数据库）
 *     - *-panel-state.json / app-settings.json / theme.json / *-internal.json
 *     - session-registry/ / chat-sessions/ / conversations/（任何对话记录与草稿）
 *     - 任何 userData 之外的官方 CLI 目录（~/.claude、~/.codex、~/.gemini、~/.codebuddy 等）
 */

const fs = require('fs');
const path = require('path');
const { CORE_CHANNELS } = require('../../shared/ipcChannels');
const { getMindCraftUserDataDir } = require('../userDataPath');

const ALLOWED_TEMP_DIRS = Object.freeze([
  { name: 'codex-tmp-uploads', category: 'tempUploads' },
  { name: 'diagnostics', category: 'legacyDiagnostics' },
]);

const ALLOWED_TOP_LEVEL_LOG_RE = /^token-metrics-diagnostics\.log(?:\.\d+)?$/i;

const PROTECTED_NAMES = new Set([
  'mindcraft.db',
  'mindcraft.db-wal',
  'mindcraft.db-shm',
  'mindcraft.db-journal',
  'app-settings.json',
  'theme.json',
  'backups',
  'session-registry',
  'chat-sessions',
  'conversations',
]);

function isDirectChildOfRoot(rootDir, targetPath) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedTarget === resolvedRoot) return false;
  return path.dirname(resolvedTarget) === resolvedRoot;
}

function measureEntryRecursive(entryPath) {
  let bytes = 0;
  let files = 0;
  try {
    const stat = fs.lstatSync(entryPath);
    if (stat.isSymbolicLink()) {
      return { bytes: 0, files: 1 };
    }
    if (stat.isFile()) {
      return { bytes: stat.size || 0, files: 1 };
    }
    if (stat.isDirectory()) {
      const children = fs.readdirSync(entryPath);
      for (const child of children) {
        const sub = measureEntryRecursive(path.join(entryPath, child));
        bytes += sub.bytes;
        files += sub.files;
      }
    }
  } catch (_) {
    // 文件已被外部移除或无权限时静默忽略
  }
  return { bytes, files };
}

function collectAllowedTargets(userDataDir) {
  if (!userDataDir || typeof userDataDir !== 'string') return [];
  const rootDir = path.resolve(userDataDir);
  if (!fs.existsSync(rootDir)) return [];

  const targets = [];

  for (const { name, category } of ALLOWED_TEMP_DIRS) {
    if (PROTECTED_NAMES.has(name)) continue;
    const candidate = path.join(rootDir, name);
    if (!isDirectChildOfRoot(rootDir, candidate)) continue;
    if (!fs.existsSync(candidate)) continue;
    targets.push({ fullPath: candidate, name, category, isDir: true });
  }

  try {
    const entries = fs.readdirSync(rootDir, { withFileTypes: true });
    for (const entry of entries) {
      if (PROTECTED_NAMES.has(entry.name)) continue;
      if (!ALLOWED_TOP_LEVEL_LOG_RE.test(entry.name)) continue;
      const candidate = path.join(rootDir, entry.name);
      if (!isDirectChildOfRoot(rootDir, candidate)) continue;
      if (entry.isFile() || entry.isSymbolicLink()) {
        targets.push({ fullPath: candidate, name: entry.name, category: 'legacyDiagnostics', isDir: false });
      }
    }
  } catch (_) {}

  return targets;
}

/**
 * 统计可安全清理的临时缓存与历史旧诊断文件体积。
 */
function inspectTempCache(userDataDir = getMindCraftUserDataDir()) {
  const targets = collectAllowedTargets(userDataDir);
  let totalBytes = 0;
  let fileCount = 0;
  let tempUploadsBytes = 0;
  let legacyDiagnosticsBytes = 0;

  for (const item of targets) {
    const measured = measureEntryRecursive(item.fullPath);
    totalBytes += measured.bytes;
    fileCount += measured.files;
    if (item.category === 'tempUploads') tempUploadsBytes += measured.bytes;
    else legacyDiagnosticsBytes += measured.bytes;
  }

  return {
    ok: true,
    totalBytes,
    fileCount,
    breakdown: {
      tempUploadsBytes,
      legacyDiagnosticsBytes,
    },
  };
}

function removeAllowedEntrySafe(rootDir, item) {
  if (!isDirectChildOfRoot(rootDir, item.fullPath)) return false;
  if (PROTECTED_NAMES.has(item.name)) return false;
  try {
    const stat = fs.lstatSync(item.fullPath);
    if (stat.isSymbolicLink() || stat.isFile()) {
      fs.unlinkSync(item.fullPath);
      return true;
    }
    if (stat.isDirectory() && ALLOWED_TEMP_DIRS.some(d => d.name === item.name)) {
      fs.rmSync(item.fullPath, { recursive: true, force: true });
      return true;
    }
  } catch (_) {
    return false;
  }
  return false;
}

/**
 * 一键清理白名单内的临时上传图片与历史遗留诊断日志。
 */
function clearTempCache(userDataDir = getMindCraftUserDataDir()) {
  const rootDir = path.resolve(userDataDir);
  const before = inspectTempCache(rootDir);
  const targets = collectAllowedTargets(rootDir);
  let removedTargets = 0;

  for (const item of targets) {
    if (removeAllowedEntrySafe(rootDir, item)) {
      removedTargets += 1;
    }
  }

  const after = inspectTempCache(rootDir);
  const freedBytes = Math.max(0, before.totalBytes - after.totalBytes);

  return {
    ok: true,
    freedBytes,
    removedCount: before.fileCount - after.fileCount,
    removedTargets,
    remainingBytes: after.totalBytes,
  };
}

function registerSystemStorageIpc(ipcMain, { openPath } = {}) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') return;

  ipcMain.handle(CORE_CHANNELS.GET_TEMP_CACHE_STATS, () => {
    try {
      return inspectTempCache(getMindCraftUserDataDir());
    } catch (err) {
      return {
        ok: false,
        totalBytes: 0,
        fileCount: 0,
        breakdown: { tempUploadsBytes: 0, legacyDiagnosticsBytes: 0 },
        error: err?.message || String(err),
      };
    }
  });

  ipcMain.handle(CORE_CHANNELS.CLEAR_TEMP_CACHE, () => {
    try {
      return clearTempCache(getMindCraftUserDataDir());
    } catch (err) {
      return {
        ok: false,
        freedBytes: 0,
        removedCount: 0,
        remainingBytes: 0,
        error: err?.message || String(err),
      };
    }
  });

  ipcMain.handle(CORE_CHANNELS.OPEN_APP_DATA_DIR, async () => {
    try {
      const dir = getMindCraftUserDataDir();
      fs.mkdirSync(dir, { recursive: true });
      const opener = openPath || require('electron').shell.openPath;
      const errMsg = await opener(dir);
      return { ok: !errMsg, path: dir, error: errMsg || '' };
    } catch (err) {
      return { ok: false, path: '', error: err?.message || String(err) };
    }
  });
}

module.exports = {
  inspectTempCache,
  clearTempCache,
  registerSystemStorageIpc,
};
