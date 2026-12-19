'use strict';

/**
 * Claude CLI `supportedModels()` 能力探测（分档映射“高级”的数据源）。
 *
 * 起一个短生命周期的 SDK query（空 prompt 生成器），只做 CLI 初始化握手拿
 * 模型目录，不发送任何模型请求；立即 close()/interrupt()，有超时与静态兜底。
 * 结果按系统 CLI 路径 + 版本做进程级缓存；安装/切换 CLI 后调用 invalidate。
 */

const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const {
  findSystemClaude,
  loadClaudeAgentSdk,
} = require('./environment');
const { getFullEnv } = require('../shared/shellPathHelper');

const DEFAULT_SUPPORTED_MODELS_TIMEOUT_MS = 4000;
const SUPPORTED_MODELS_SUCCESS_TTL_MS = 30 * 60 * 1000;
const SUPPORTED_MODELS_FAILURE_TTL_MS = 10 * 1000;
const CLI_VERSION_TTL_MS = 5 * 60 * 1000;
const ERROR_TEXT_LIMIT = 200;
const STATIC_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const STATIC_TIER_DEFS = [
  { value: 'haiku', displayName: 'Haiku' },
  { value: 'sonnet', displayName: 'Sonnet' },
  { value: 'opus', displayName: 'Opus' },
  { value: 'fable', displayName: 'Fable' },
];

const CREDENTIAL_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'CLAUDE_CODE_OAUTH_TOKEN',
];

function staticClaudeTiers() {
  return STATIC_TIER_DEFS.map(tier => ({
    value: tier.value,
    resolvedModel: '',
    displayName: tier.displayName,
    description: '',
    supportedEffortLevels: [...STATIC_EFFORT_LEVELS],
  }));
}

function mapSupportedModels(models) {
  const list = Array.isArray(models) ? models : [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const value = String(item.value || '').trim();
    if (!value) continue;
    out.push({
      value,
      resolvedModel: String(item.resolvedModel || '').trim(),
      displayName: String(item.displayName || item.name || '').trim(),
      description: String(item.description || '').trim(),
      supportedEffortLevels: Array.isArray(item.supportedEffortLevels)
        ? item.supportedEffortLevels.map(level => String(level || '').trim()).filter(Boolean)
        : [],
    });
  }
  return out;
}

function publicErrorText(error) {
  const message = error && typeof error === 'object'
    ? (error.message || String(error))
    : String(error || '');
  return String(message || '').replace(/\s+/g, ' ').trim().slice(0, ERROR_TEXT_LIMIT);
}

function normalizeCliVersion(output) {
  const raw = String(output || '').trim();
  if (!raw) return '';
  const parts = raw.split(/\s+/);
  const token = parts.find(part => /^v?\d/.test(part)) || parts[0] || '';
  return token.replace(/^v/, '').trim();
}

function readCliVersionDefault(cliPath) {
  return new Promise((resolve) => {
    const isCmdShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(String(cliPath || ''));
    const command = isCmdShim ? 'cmd.exe' : cliPath;
    const args = isCmdShim ? ['/c', cliPath, '--version'] : ['--version'];
    let env = process.env;
    try { env = getFullEnv(); } catch (_) { env = process.env; }
    try {
      execFile(command, args, {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
      }, (error, stdout) => {
        resolve(error ? '' : normalizeCliVersion(stdout));
      });
    } catch (_) {
      resolve('');
    }
  });
}

function buildProbeEnvDefault() {
  const base = (() => {
    try { return getFullEnv(); } catch (_) { return { ...process.env }; }
  })();
  const env = { ...base };
  for (const key of CREDENTIAL_ENV_KEYS) delete env[key];
  return env;
}

function createSupportedModelsService({
  findSystemClaudeImpl = findSystemClaude,
  loadSdkImpl = loadClaudeAgentSdk,
  queryImpl = null,
  readCliVersion = readCliVersionDefault,
  buildEnv = buildProbeEnvDefault,
  now = () => Date.now(),
  timeoutMs = DEFAULT_SUPPORTED_MODELS_TIMEOUT_MS,
  successTtlMs = SUPPORTED_MODELS_SUCCESS_TTL_MS,
  failureTtlMs = SUPPORTED_MODELS_FAILURE_TTL_MS,
  cwd = () => os.tmpdir(),
} = {}) {
  let cache = null;
  let inflight = null;
  let epoch = 0;
  const versionCache = new Map();

  async function getCliVersion(cliPath) {
    if (!cliPath) return '';
    const cached = versionCache.get(cliPath);
    if (cached && cached.expiresAt > now()) return cached.value;
    let value = '';
    try {
      value = normalizeCliVersion(await readCliVersion(cliPath));
    } catch (_) {
      value = '';
    }
    versionCache.set(cliPath, { value, expiresAt: now() + CLI_VERSION_TTL_MS });
    return value;
  }

  async function resolveTiers(cliPath, cliVersion) {
    let sdk = null;
    try {
      sdk = await loadSdkImpl();
    } catch (error) {
      return { ok: false, tiers: staticClaudeTiers(), source: 'static', cliVersion, error: `sdk_unavailable: ${publicErrorText(error)}` };
    }
    const queryFn = typeof queryImpl === 'function' ? queryImpl : sdk && sdk.query;
    if (typeof queryFn !== 'function') {
      return { ok: false, tiers: staticClaudeTiers(), source: 'static', cliVersion, error: 'sdk_unavailable' };
    }
    let q = null;
    let timer = null;
    const closeQuery = () => {
      if (!q) return;
      try {
        if (typeof q.close === 'function') {
          const pending = q.close();
          if (pending && typeof pending.catch === 'function') pending.catch(() => {});
        } else if (typeof q.interrupt === 'function') {
          const pending = q.interrupt();
          if (pending && typeof pending.catch === 'function') pending.catch(() => {});
        }
      } catch (_) {}
    };
    try {
      q = queryFn({
        prompt: (async function* emptyPrompt() {})(),
        options: {
          pathToClaudeCodeExecutable: cliPath,
          cwd: typeof cwd === 'function' ? cwd() : cwd,
          settingSources: [],
          persistSession: false,
          env: buildEnv(),
        },
      });
      const supportedPromise = Promise.resolve().then(() => q.supportedModels());
      // 超时后延迟拒绝不能被当成未处理拒绝；close 后 CLI 子进程会随之退出。
      void supportedPromise.catch(() => {});
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error('timeout');
          error.code = 'TIMEOUT';
          reject(error);
        }, timeoutMs);
      });
      const models = await Promise.race([supportedPromise, timeoutPromise]);
      const tiers = mapSupportedModels(models);
      if (!tiers.length) {
        return { ok: false, tiers: staticClaudeTiers(), source: 'static', cliVersion, error: 'empty_models' };
      }
      return { ok: true, tiers, source: 'cli', cliVersion };
    } catch (error) {
      const code = error && error.code === 'TIMEOUT' ? 'timeout' : publicErrorText(error);
      return { ok: false, tiers: staticClaudeTiers(), source: 'static', cliVersion, error: code || 'supported_models_failed' };
    } finally {
      if (timer) clearTimeout(timer);
      closeQuery();
    }
  }

  async function compute() {
    const startEpoch = epoch;
    let cliPath = null;
    try { cliPath = await findSystemClaudeImpl(); } catch (_) { cliPath = null; }
    const cliVersion = cliPath ? await getCliVersion(cliPath) : '';
    const cacheKey = `${cliPath || ''}::${cliVersion}`;
    if (cache && cache.key === cacheKey && cache.expiresAt > now()) {
      return cloneResult(cache.value);
    }
    let result;
    if (!cliPath) {
      result = { ok: false, tiers: staticClaudeTiers(), source: 'static', cliVersion: '', error: 'cli_not_found' };
    } else {
      result = await resolveTiers(cliPath, cliVersion);
    }
    if (startEpoch === epoch) {
      const ttl = result.ok ? successTtlMs : failureTtlMs;
      cache = { key: cacheKey, value: result, expiresAt: now() + ttl };
    }
    return cloneResult(result);
  }

  function getSupportedModels() {
    if (inflight) return inflight;
    const task = compute().finally(() => {
      if (inflight === task) inflight = null;
    });
    inflight = task;
    return task;
  }

  function invalidate() {
    epoch += 1;
    cache = null;
    inflight = null;
    versionCache.clear();
  }

  return { getSupportedModels, invalidate, _internals: { resolveTiers, getCliVersion } };
}

function cloneResult(result) {
  return {
    ...result,
    tiers: (Array.isArray(result.tiers) ? result.tiers : []).map(tier => ({
      ...tier,
      supportedEffortLevels: Array.isArray(tier.supportedEffortLevels) ? [...tier.supportedEffortLevels] : [],
    })),
  };
}

const defaultService = createSupportedModelsService();

module.exports = {
  DEFAULT_SUPPORTED_MODELS_TIMEOUT_MS,
  STATIC_EFFORT_LEVELS,
  buildProbeEnvDefault,
  createSupportedModelsService,
  getClaudeSupportedModels: () => defaultService.getSupportedModels(),
  invalidateClaudeSupportedModelsCache: () => defaultService.invalidate(),
  mapSupportedModels,
  normalizeCliVersion,
  publicErrorText,
  staticClaudeTiers,
};
