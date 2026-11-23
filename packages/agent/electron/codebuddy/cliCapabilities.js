'use strict';

/**
 * CodeBuddy CLI 能力探测（参照 codex/cliCapabilities.js 模式）。
 *
 * 通过 `codebuddy --help` 输出判定 -p/--output-format stream-json/-r 等
 * 能力是否可用（P0 实测 v2.185.0 help 文案；只看选项定义行的选项簇，
 * 不绑定选项顺序 / 参数占位符 / 缩进形态）。
 * 结果按 executablePath 缓存；探测失败不缓存（下次重试），不兼容结果只缓存
 * INCOMPATIBLE_CACHE_TTL_MS（CLI 升级后无需重启应用）。
 */

const { execFile } = require('child_process');

const capabilityProbeCache = new Map();

function runExecutable(executablePath, args, { env, execFileImpl = execFile, platform = process.platform } = {}) {
  const shim = platform === 'win32' && /\.(cmd|bat)$/i.test(String(executablePath || ''));
  const command = shim ? 'cmd.exe' : executablePath;
  const commandArgs = shim ? ['/c', executablePath, ...args] : args;
  return new Promise((resolve, reject) => {
    execFileImpl(command, commandArgs, {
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

function normalizeCodebuddyVersion(raw) {
  // v2.185.0 输出为单行 "2.185.0"（fixture version.txt），保留健壮性处理
  const parts = String(raw || '').trim().split(/\s+/);
  const token = parts.find(part => /^v?\d/.test(part)) || '';
  return token.replace(/^v/, '');
}

/**
 * 选项定义行的「选项簇」：行首缩进之后、描述文字之前的那一组长短选项名。
 *   "  -p, --print <desc>"            → ['-p', '--print']
 *   "  --output-format <format> ..."  → ['--output-format']
 *   "  --resume=[sessionId]"          → ['--resume']
 * 顺序、逗号、参数占位符（<x> / [x] / =x）、缩进与换行风格都无关；
 * 描述文字里提到的其它选项（"use with --print"）不在簇里，不会被误认。
 */
const OPTION_CLUSTER_RE = /^(?:-{1,2}[A-Za-z][\w-]*(?:\[[^\]]*\])?[\s,]*)+/;
const OPTION_NAME_RE = /-{1,2}[A-Za-z][\w-]*/g;

function helpOptionClusters(helpText = '') {
  const clusters = [];
  for (const rawLine of String(helpText || '').split(/\r?\n/)) {
    const cluster = OPTION_CLUSTER_RE.exec(rawLine.replace(/^[ \t]+/, ''));
    if (cluster) clusters.push(cluster[0].match(OPTION_NAME_RE) || []);
  }
  return clusters;
}

function clusterDefines(clusters, { long, short }) {
  return clusters.some((tokens) => tokens.includes(long)
    // 只有短名、没有对应长名的选项簇：短名即该选项的全部标识
    || (tokens.includes(short) && !tokens.some(token => token.startsWith('--'))));
}

/** P1 闭环的最小能力集（cliTransport 实际下发的参数） */
const REQUIRED_CAPABILITIES = [
  ['printMode', '-p/--print'],
  ['streamJson', '--output-format'],
  ['resume', '-r/--resume'],
];

/**
 * 从 `codebuddy --help` 文本解析能力集。
 * 只看选项定义行的选项簇（行首缩进后直接是选项名），避免描述文本误匹配。
 */
function capabilitiesFromHelp(helpText = '') {
  const clusters = helpOptionClusters(helpText);
  return {
    // 非交互单发（chat-send 的基础）
    printMode: clusterDefines(clusters, { long: '--print', short: '-p' }),
    // stream-json 流式输出（事件协议基础）；`--output_format` / `--outputFormat` 同义
    streamJson: clusters.some(tokens => tokens.some(token => /^--output[-_]?format$/i.test(token))),
    // 会话恢复（多轮上下文）
    resume: clusterDefines(clusters, { long: '--resume', short: '-r' }),
    // 跳过权限确认（run_mode=auto）
    skipPermissions: clusters.some(tokens => tokens.includes('--dangerously-skip-permissions')),
    // 模型选择
    model: clusters.some(tokens => tokens.includes('--model')),
    // 额外可访问目录
    additionalDirectories: clusters.some(tokens => tokens.includes('--add-dir')),
  };
}

/** 缺失的最小能力（参数原文），用于不兼容提示 */
function missingRequiredCapabilities(capabilities = {}) {
  return REQUIRED_CAPABILITIES
    .filter(([name]) => !capabilities[name])
    .map(([, flag]) => flag);
}

async function probeCodebuddyCliCapabilities(executablePath, options = {}) {
  const [versionText, helpText] = await Promise.all([
    runExecutable(executablePath, ['--version'], options),
    runExecutable(executablePath, ['--help'], options),
  ]);
  const capabilities = capabilitiesFromHelp(helpText);
  const missing = missingRequiredCapabilities(capabilities);
  return {
    executablePath,
    version: normalizeCodebuddyVersion(versionText),
    capabilities,
    // 缺了哪些最小能力（参数原文），不兼容提示用
    missing,
    // P1 闭环的最小能力集：-p + stream-json + resume
    compatible: missing.length === 0,
  };
}

/** 不兼容结果的缓存时长：CLI 升级后不必重启应用，也不至于每次发送都重新探测 */
const INCOMPATIBLE_CACHE_TTL_MS = 30 * 1000;

function getCodebuddyCliCapabilities(executablePath, options = {}) {
  const key = String(executablePath || '');
  if (!key) return Promise.reject(new Error('CodeBuddy CLI executable path is required'));
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const cached = capabilityProbeCache.get(key);
  // 不兼容结果带 TTL（永久缓存会让「装好新版后仍报不兼容」）
  if (!cached || (cached.expiresAt > 0 && cached.expiresAt <= now())) {
    const entry = { probe: null, expiresAt: 0 };
    entry.probe = probeCodebuddyCliCapabilities(executablePath, options);
    capabilityProbeCache.set(key, entry);
    entry.probe.then(
      (result) => {
        if (capabilityProbeCache.get(key) !== entry) return;
        if (!result.compatible) entry.expiresAt = now() + INCOMPATIBLE_CACHE_TTL_MS;
      },
      () => {
        // A transient PATH/process failure must be retried on the next run.
        if (capabilityProbeCache.get(key) === entry) capabilityProbeCache.delete(key);
      },
    );
  }
  return capabilityProbeCache.get(key).probe;
}

function clearCodebuddyCliCapabilitiesCache() {
  capabilityProbeCache.clear();
}

module.exports = {
  capabilitiesFromHelp,
  clearCodebuddyCliCapabilitiesCache,
  getCodebuddyCliCapabilities,
  missingRequiredCapabilities,
  normalizeCodebuddyVersion,
  probeCodebuddyCliCapabilities,
  INCOMPATIBLE_CACHE_TTL_MS,
};
