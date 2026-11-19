'use strict';

/**
 * CodeBuddy 环境模块：外部 CLI 路径探测。
 *
 * 参照 codex/environment.js 模式（P1）：
 * - PATH 扫描：win32 下 codebuddy.cmd / codebuddy.exe / codebuddy.bat /
 *   cbc.cmd / cbc.exe / cbc.bat（cbc 为官方短命令别名）
 * - 健康检查带 cmd shim 处理（cmd.exe /c <shim> --version）
 * - 用户可配置路径（codebuddyExecutablePath）优先
 * - 内部缓存 _globalCodebuddyPath + 安装态保护
 */

const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { getEnvWithNodePath, getFullEnv, resolveLoginShellPath } = require('../shared/shellPathHelper');
const { clearCodebuddyCliCapabilitiesCache } = require('./cliCapabilities');

// ---- 内部可变状态 ----

let installingCodebuddy = false;
let _codebuddyConfRef = null;

/** 缓存的全局 codebuddy 二进制路径（null=未找到，undefined=尚未探测） */
let _globalCodebuddyPath = undefined;

function isExecutableHealthy(exePath, env) {
  if (!exePath || !fs.existsSync(exePath)) return false;
  try {
    const isCmdShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exePath);
    const cmd = isCmdShim ? 'cmd.exe' : exePath;
    const args = isCmdShim ? ['/c', exePath, '--version'] : ['--version'];
    execFileSync(cmd, args, {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: env || undefined,
    });
    return true;
  } catch (_) {
    return false;
  }
}

function getConfiguredCodebuddyPath() {
  if (!_codebuddyConfRef) return '';
  try {
    return String(_codebuddyConfRef.get('codebuddyExecutablePath', '') || '').trim();
  } catch (_) {
    return '';
  }
}

/** 异步健康检查：供 IPC 检测路径使用，避免 execFileSync 冻结主进程事件循环 */
function isExecutableHealthyAsync(exePath, env) {
  if (!exePath || !fs.existsSync(exePath)) return Promise.resolve(false);
  const isCmdShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exePath);
  const cmd = isCmdShim ? 'cmd.exe' : exePath;
  const args = isCmdShim ? ['/c', exePath, '--version'] : ['--version'];
  return new Promise((resolve) => {
    execFile(cmd, args, {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: env || undefined,
    }, (err) => resolve(!err));
  });
}

function getCandidateNames(platform = process.platform) {
  return platform === 'win32'
    ? ['codebuddy.cmd', 'codebuddy.exe', 'codebuddy.bat', 'cbc.cmd', 'cbc.exe', 'cbc.bat']
    : ['codebuddy', 'cbc'];
}

function findCodebuddyCommandInPath(env, platform = process.platform, isHealthy = isExecutableHealthy) {
  const rawPath = env?.Path || env?.PATH || '';
  const names = getCandidateNames(platform);
  for (const directory of String(rawPath).split(path.delimiter)) {
    const base = directory.trim().replace(/^"|"$/g, '');
    if (!base) continue;
    for (const name of names) {
      const candidate = path.join(base, name);
      if (isHealthy(candidate, env)) return candidate;
    }
  }
  return null;
}

async function findCodebuddyCommandInPathAsync(env, platform = process.platform) {
  const rawPath = env?.Path || env?.PATH || '';
  const names = getCandidateNames(platform);
  for (const directory of String(rawPath).split(path.delimiter)) {
    const base = directory.trim().replace(/^"|"$/g, '');
    if (!base) continue;
    for (const name of names) {
      const candidate = path.join(base, name);
      if (await isExecutableHealthyAsync(candidate, env)) return candidate;
    }
  }
  return null;
}

// ---- 对外 API ----

/**
 * Find the externally installed CLI. npm is only one installation channel —
 * runtime discovery must not assume the npm global layout.
 */
function findGlobalCodebuddyPath() {
  if (_globalCodebuddyPath !== undefined) return _globalCodebuddyPath;

  if (_codebuddyConfRef) {
    try {
      const custom = getConfiguredCodebuddyPath();
      if (custom && isExecutableHealthy(custom)) {
        _globalCodebuddyPath = custom;
        return custom;
      }
    } catch (_) {}
  }

  const candidateEnvs = [getFullEnv(), getEnvWithNodePath()];
  const loginPath = resolveLoginShellPath();
  if (loginPath) candidateEnvs.push({ ...process.env, PATH: loginPath, Path: loginPath });

  for (const env of candidateEnvs) {
    const direct = findCodebuddyCommandInPath(env);
    if (direct) {
      _globalCodebuddyPath = direct;
      return direct;
    }
  }

  _globalCodebuddyPath = null;
  return null;
}

/** findGlobalCodebuddyPath 的异步版本：探测结果同样写入缓存 */
async function findGlobalCodebuddyPathAsync() {
  if (_globalCodebuddyPath !== undefined) return _globalCodebuddyPath;

  if (_codebuddyConfRef) {
    try {
      const custom = getConfiguredCodebuddyPath();
      if (custom && await isExecutableHealthyAsync(custom)) {
        _globalCodebuddyPath = custom;
        return custom;
      }
    } catch (_) {}
  }

  const candidateEnvs = [getFullEnv(), getEnvWithNodePath()];
  const loginPath = resolveLoginShellPath();
  if (loginPath) candidateEnvs.push({ ...process.env, PATH: loginPath, Path: loginPath });

  for (const env of candidateEnvs) {
    const direct = await findCodebuddyCommandInPathAsync(env);
    if (direct) {
      _globalCodebuddyPath = direct;
      return direct;
    }
  }

  _globalCodebuddyPath = null;
  return null;
}

/** 重置全局路径缓存（主要用于测试与安装后重探测） */
function clearGlobalCodebuddyPathCache() {
  _globalCodebuddyPath = undefined;
  clearCodebuddyCliCapabilitiesCache();
  // 同时清除 Conf 实例的内部缓存，确保下次 get() 从文件重新读取
  if (_codebuddyConfRef) {
    try { _codebuddyConfRef._store = null; } catch (_) {}
  }
}

function setCodebuddyConfRef(ref) {
  _codebuddyConfRef = ref;
}

// ---- 安装状态保护（与安装处理器共享） ----

function isInstallingCodebuddy() {
  return installingCodebuddy;
}

function setInstallingCodebuddy(v) {
  installingCodebuddy = Boolean(v);
}

// ---- 测试辅助 ----

const __test__ = {
  getCandidateNames,
  resetState() {
    installingCodebuddy = false;
    _codebuddyConfRef = null;
    _globalCodebuddyPath = undefined;
  },
};

module.exports = {
  findGlobalCodebuddyPath,
  findGlobalCodebuddyPathAsync,
  findCodebuddyCommandInPath,
  findCodebuddyCommandInPathAsync,
  getConfiguredCodebuddyPath,
  isExecutableHealthy,
  isExecutableHealthyAsync,
  clearGlobalCodebuddyPathCache,
  setCodebuddyConfRef,
  isInstallingCodebuddy,
  setInstallingCodebuddy,
  __test__,
};
