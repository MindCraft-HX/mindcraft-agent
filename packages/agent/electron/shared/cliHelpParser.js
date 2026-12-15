'use strict';

/** Shared CLI --help option parsing, version normalization and probe caching. */

const { execFile } = require('child_process');
const { resolveExecutableCommand } = require('./cliEnvironment');

const DEFAULT_INCOMPATIBLE_CACHE_TTL_MS = 30 * 1000;
const OPTION_CLUSTER_RE = /^(?:-{1,2}[A-Za-z][\w-]*(?:\[[^\]]*\])?[\s,]*)+/;
const OPTION_NAME_RE = /-{1,2}[A-Za-z][\w-]*/g;

function runExecutable(executablePath, args, { env, execFileImpl = execFile, platform = process.platform } = {}) {
  const resolved = resolveExecutableCommand(executablePath, args, platform);
  return new Promise((resolve, reject) => {
    execFileImpl(resolved.command, resolved.args, {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      env,
    }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stdout, stderr }));
      else resolve(String(stdout || ''));
    });
  });
}

function normalizeVersion(raw) {
  const parts = String(raw || '').trim().split(/\s+/);
  const token = parts.find(part => /^v?\d/.test(part)) || '';
  return token.replace(/^v/, '');
}

/** Return only option-definition clusters, never flags mentioned in descriptions. */
function helpOptionClusters(helpText = '') {
  const clusters = [];
  for (const rawLine of String(helpText || '').split(/\r?\n/)) {
    const cluster = OPTION_CLUSTER_RE.exec(rawLine.replace(/^[ \t]+/, ''));
    if (cluster) clusters.push(cluster[0].match(OPTION_NAME_RE) || []);
  }
  return clusters;
}

function clusterDefines(clusters, { long, short }) {
  return clusters.some(tokens => tokens.includes(long)
    || (tokens.includes(short) && !tokens.some(token => token.startsWith('--'))));
}

function createCliCapabilityProbe({
  displayName = 'CLI',
  parseCapabilities,
  requiredCapabilities = [],
  versionArgs = ['--version'],
  helpArgs = ['--help'],
  incompatibleCacheTtlMs = DEFAULT_INCOMPATIBLE_CACHE_TTL_MS,
} = {}) {
  if (typeof parseCapabilities !== 'function') throw new Error('CLI parseCapabilities is required');
  const cache = new Map();

  function missingRequiredCapabilities(capabilities = {}) {
    return requiredCapabilities
      .filter(([name]) => !capabilities[name])
      .map(([, flag]) => flag);
  }

  async function probeCapabilities(executablePath, options = {}) {
    const [versionText, helpText] = await Promise.all([
      runExecutable(executablePath, versionArgs, options),
      runExecutable(executablePath, helpArgs, options),
    ]);
    const capabilities = parseCapabilities(helpText);
    const missing = missingRequiredCapabilities(capabilities);
    return {
      executablePath,
      version: normalizeVersion(versionText),
      capabilities,
      missing,
      compatible: missing.length === 0,
    };
  }

  function getCapabilities(executablePath, options = {}) {
    const key = String(executablePath || '');
    if (!key) return Promise.reject(new Error(`${displayName} executable path is required`));
    const now = typeof options.now === 'function' ? options.now : Date.now;
    const cached = cache.get(key);
    if (!cached || (cached.expiresAt > 0 && cached.expiresAt <= now())) {
      const entry = { probe: null, expiresAt: 0 };
      entry.probe = probeCapabilities(executablePath, options);
      cache.set(key, entry);
      entry.probe.then(
        (result) => {
          if (cache.get(key) !== entry) return;
          if (!result.compatible) entry.expiresAt = now() + incompatibleCacheTtlMs;
        },
        () => {
          if (cache.get(key) === entry) cache.delete(key);
        },
      );
    }
    return cache.get(key).probe;
  }

  function clearCache() {
    cache.clear();
  }

  return { probeCapabilities, getCapabilities, missingRequiredCapabilities, clearCache };
}

module.exports = {
  DEFAULT_INCOMPATIBLE_CACHE_TTL_MS,
  runExecutable,
  normalizeVersion,
  helpOptionClusters,
  clusterDefines,
  createCliCapabilityProbe,
};
