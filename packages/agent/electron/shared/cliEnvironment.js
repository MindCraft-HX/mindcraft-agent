'use strict';

/**
 * Provider-neutral external CLI discovery and health checks.
 *
 * A provider supplies candidate command names and its configured-path key;
 * this module owns PATH probing, Windows command shims, caching and install
 * state. Environment sources are injectable so consumers and tests do not
 * need to depend on a particular shell or npm installation layout.
 */

const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const {
  getEnvWithNodePath: defaultGetEnvWithNodePath,
  getFullEnv: defaultGetFullEnv,
  resolveLoginShellPath: defaultResolveLoginShellPath,
} = require('./shellPathHelper');

function resolveExecutableCommand(executablePath, args = [], platform = process.platform) {
  const isCmdShim = platform === 'win32' && /\.(cmd|bat)$/i.test(String(executablePath || ''));
  return {
    command: isCmdShim ? 'cmd.exe' : executablePath,
    args: isCmdShim ? ['/c', executablePath, ...args] : args,
    isCmdShim,
  };
}

function createCliEnvironment({
  candidateNames,
  configuredPathKey,
  versionArgs = ['--version'],
  platform = process.platform,
  processEnv = process.env,
  fsImpl = fs,
  execFileImpl = execFile,
  execFileSyncImpl = execFileSync,
  getFullEnv = defaultGetFullEnv,
  getEnvWithNodePath = defaultGetEnvWithNodePath,
  resolveLoginShellPath = defaultResolveLoginShellPath,
  onClearCache = null,
  healthTimeoutMs = 5000,
} = {}) {
  if (!candidateNames) throw new Error('CLI candidateNames are required');
  if (!configuredPathKey) throw new Error('CLI configuredPathKey is required');

  let installing = false;
  let confRef = null;
  // null = not found; undefined = discovery has not run yet.
  let globalPath;

  function getCandidateNames(targetPlatform = platform) {
    if (typeof candidateNames === 'function') return candidateNames(targetPlatform);
    if (Array.isArray(candidateNames)) return candidateNames;
    return targetPlatform === 'win32'
      ? (candidateNames.win32 || [])
      : (candidateNames.posix || []);
  }

  function healthOptions(env) {
    return {
      encoding: 'utf8',
      timeout: healthTimeoutMs,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: env || undefined,
    };
  }

  function isExecutableHealthy(exePath, env) {
    if (!exePath || !fsImpl.existsSync(exePath)) return false;
    try {
      const resolved = resolveExecutableCommand(exePath, versionArgs, platform);
      execFileSyncImpl(resolved.command, resolved.args, healthOptions(env));
      return true;
    } catch (_) {
      return false;
    }
  }

  function isExecutableHealthyAsync(exePath, env) {
    if (!exePath || !fsImpl.existsSync(exePath)) return Promise.resolve(false);
    const resolved = resolveExecutableCommand(exePath, versionArgs, platform);
    return new Promise((resolve) => {
      execFileImpl(resolved.command, resolved.args, healthOptions(env), (error) => resolve(!error));
    });
  }

  function getConfiguredPath() {
    if (!confRef) return '';
    try {
      return String(confRef.get(configuredPathKey, '') || '').trim();
    } catch (_) {
      return '';
    }
  }

  function findCommandInPath(env, targetPlatform = platform, isHealthy = isExecutableHealthy) {
    const rawPath = env?.Path || env?.PATH || '';
    const names = getCandidateNames(targetPlatform);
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

  async function findCommandInPathAsync(env, targetPlatform = platform) {
    const rawPath = env?.Path || env?.PATH || '';
    const names = getCandidateNames(targetPlatform);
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

  function candidateEnvironments() {
    const environments = [getFullEnv(), getEnvWithNodePath()];
    const loginPath = resolveLoginShellPath();
    if (loginPath) environments.push({ ...processEnv, PATH: loginPath, Path: loginPath });
    return environments;
  }

  function findGlobalPath() {
    if (globalPath !== undefined) return globalPath;
    if (confRef) {
      try {
        const custom = getConfiguredPath();
        if (custom && isExecutableHealthy(custom)) {
          globalPath = custom;
          return custom;
        }
      } catch (_) { /* fall through to PATH discovery */ }
    }
    for (const env of candidateEnvironments()) {
      const direct = findCommandInPath(env);
      if (direct) {
        globalPath = direct;
        return direct;
      }
    }
    globalPath = null;
    return null;
  }

  async function findGlobalPathAsync() {
    if (globalPath !== undefined) return globalPath;
    if (confRef) {
      try {
        const custom = getConfiguredPath();
        if (custom && await isExecutableHealthyAsync(custom)) {
          globalPath = custom;
          return custom;
        }
      } catch (_) { /* fall through to PATH discovery */ }
    }
    for (const env of candidateEnvironments()) {
      const direct = await findCommandInPathAsync(env);
      if (direct) {
        globalPath = direct;
        return direct;
      }
    }
    globalPath = null;
    return null;
  }

  function clearGlobalPathCache() {
    globalPath = undefined;
    if (typeof onClearCache === 'function') onClearCache();
    if (confRef) {
      try { confRef._store = null; } catch (_) { /* optional Conf internals */ }
    }
  }

  function setConfRef(ref) {
    confRef = ref;
  }

  function isInstalling() {
    return installing;
  }

  function setInstalling(value) {
    installing = Boolean(value);
  }

  return {
    findGlobalPath,
    findGlobalPathAsync,
    findCommandInPath,
    findCommandInPathAsync,
    getConfiguredPath,
    isExecutableHealthy,
    isExecutableHealthyAsync,
    clearGlobalPathCache,
    setConfRef,
    isInstalling,
    setInstalling,
    __test__: {
      getCandidateNames,
      resetState() {
        installing = false;
        confRef = null;
        globalPath = undefined;
      },
    },
  };
}

module.exports = { createCliEnvironment, resolveExecutableCommand };
