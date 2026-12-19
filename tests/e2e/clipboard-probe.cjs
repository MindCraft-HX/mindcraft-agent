'use strict';

/**
 * 系统剪贴板可读性探测（smoke-boot.cjs Phase 10 的前置判定）。
 *
 * Phase 10 依赖系统剪贴板（复制路径 → 剪贴板回读）。Windows 锁屏时剪贴板对用户会话不可用：
 * OpenClipboard 被拒（ERROR_ACCESS_DENIED），Get-Clipboard -Raw 抛 ExternalException（0x800401D0），
 * Electron 的 clipboard.clear() / writeText / readText 同样静默失败——子测试只能等到超时
 * （1.4.9-wb.6 打包时两遍都是 35 / 36，唯一失败就是它）。读不到时调用方把这一条标成 skip 并写明原因。
 *
 * 探测只判断“能不能读”：内容在 PowerShell 里直接丢弃，不输出、不回传、不落盘。
 * 探测本身没跑成（PowerShell 起不来、超时、输出不认识）时返回 state 'error'，调用方照常跑用例，
 * 不用 skip 掩盖；短暂被别的进程占着读不到时重试几次，全部读不到才判为不可用。
 */

const { execFile } = require('node:child_process');

const DEFAULT_ATTEMPTS = 3;
const DEFAULT_RETRY_MS = 1000;
const PROBE_TIMEOUT_MS = 15000;

// 只输出判定与异常类型名，不输出任何剪贴板内容。用 -EncodedCommand 传脚本，避免引号转义问题；
// try 与 catch 之间不能有分号（PowerShell 会把 try 语句提前结束）。
const PROBE_SCRIPT = [
  "try { $null = Get-Clipboard -Raw -ErrorAction Stop; Write-Output 'READABLE' }",
  "catch { Write-Output ('UNREADABLE:' + $_.Exception.GetType().Name) }",
  "Write-Output ('LOGONUI:' + [int][bool](Get-Process LogonUI -ErrorAction SilentlyContinue))",
].join('\n');
const PROBE_ENCODED = Buffer.from(PROBE_SCRIPT, 'utf16le').toString('base64');

/**
 * 一次探测。返回：
 *   { state: 'readable' }
 *   { state: 'unreadable', exception, logonUi }
 *   { state: 'error', note }
 */
function probeClipboardOnce(execFileImpl = execFile) {
  return new Promise(resolve => {
    execFileImpl('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', PROBE_ENCODED],
      { timeout: PROBE_TIMEOUT_MS, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
      (error, stdout) => {
        if (error) {
          resolve({ state: 'error', note: error.killed ? 'probe timed out' : `probe exited with ${error.code}` });
          return;
        }
        const lines = String(stdout).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        const verdict = lines.find(line => line === 'READABLE' || line.startsWith('UNREADABLE:'));
        const logonUi = lines.includes('LOGONUI:1');
        if (verdict === 'READABLE') {
          resolve({ state: 'readable' });
        } else if (verdict && verdict.startsWith('UNREADABLE:')) {
          resolve({ state: 'unreadable', exception: verdict.slice('UNREADABLE:'.length), logonUi });
        } else {
          resolve({ state: 'error', note: 'probe output not recognised' });
        }
      });
  });
}

/**
 * 探测系统剪贴板现在能不能读。非 Windows 平台没有这套机制，返回 { state: 'not-probed' }。
 */
async function probeClipboardReadability({
  execFileImpl = execFile,
  platform = process.platform,
  attempts = DEFAULT_ATTEMPTS,
  retryMs = DEFAULT_RETRY_MS,
} = {}) {
  if (platform !== 'win32') return { state: 'not-probed' };
  let last = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    last = await probeClipboardOnce(execFileImpl);
    if (last.state !== 'unreadable') return last;
    if (attempt < attempts) await new Promise(resolve => setTimeout(resolve, retryMs));
  }
  return last;
}

module.exports = { probeClipboardOnce, probeClipboardReadability, PROBE_SCRIPT };
