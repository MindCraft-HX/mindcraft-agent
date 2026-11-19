'use strict';

/**
 * CodeBuddy CLI 能力探测（参照 codex/cliCapabilities.js 模式）。
 *
 * 通过 `codebuddy --help` 输出判定 -p/--output-format stream-json/-r 等
 * 能力是否可用（P0 实测 v2.185.0 help 文案，正则以行为锚点避免误配）。
 * 结果按 executablePath 缓存；探测失败不缓存（下次重试）。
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
 * 从 `codebuddy --help` 文本解析能力集。
 * 锚定选项定义行（行首缩进 + `-x, --flag`），避免描述文本误匹配。
 */
function capabilitiesFromHelp(helpText = '') {
  const text = String(helpText || '');
  return {
    // 非交互单发（chat-send 的基础）
    printMode: /(^|\n)\s*-p, --print\b/m.test(text),
    // stream-json 流式输出（事件协议基础）
    streamJson: /(^|\n)\s*--output-format <format>/m.test(text),
    // 会话恢复（多轮上下文）
    resume: /(^|\n)\s*-r, --resume \[sessionId\]/m.test(text),
    // 跳过权限确认（run_mode=auto）
    skipPermissions: /(^|\n)\s*-y, --dangerously-skip-permissions\b/m.test(text),
    // 模型选择
    model: /(^|\n)\s*--model <model>/m.test(text),
    // 额外可访问目录
    additionalDirectories: /(^|\n)\s*--add-dir <directories\.\.\.>/m.test(text),
  };
}

async function probeCodebuddyCliCapabilities(executablePath, options = {}) {
  const [versionText, helpText] = await Promise.all([
    runExecutable(executablePath, ['--version'], options),
    runExecutable(executablePath, ['--help'], options),
  ]);
  const capabilities = capabilitiesFromHelp(helpText);
  return {
    executablePath,
    version: normalizeCodebuddyVersion(versionText),
    capabilities,
    // P1 闭环的最小能力集：-p + stream-json + resume
    compatible: capabilities.printMode && capabilities.streamJson && capabilities.resume,
  };
}

function getCodebuddyCliCapabilities(executablePath, options = {}) {
  const key = String(executablePath || '');
  if (!key) return Promise.reject(new Error('CodeBuddy CLI executable path is required'));
  if (!capabilityProbeCache.has(key)) {
    const probe = probeCodebuddyCliCapabilities(executablePath, options);
    capabilityProbeCache.set(key, probe);
    probe.catch(() => {
      // A transient PATH/process failure must be retried on the next run.
      if (capabilityProbeCache.get(key) === probe) capabilityProbeCache.delete(key);
    });
  }
  return capabilityProbeCache.get(key);
}

function clearCodebuddyCliCapabilitiesCache() {
  capabilityProbeCache.clear();
}

module.exports = {
  capabilitiesFromHelp,
  clearCodebuddyCliCapabilitiesCache,
  getCodebuddyCliCapabilities,
  normalizeCodebuddyVersion,
  probeCodebuddyCliCapabilities,
};
