'use strict';

/**
 * claude.exe 进程内存观测（beta.9 断流取证升级）。
 *
 * 背景：2026-10-15 GT-HMI 会话断流疑与"会话规模 → CLI 进程内存水位"相关
 * （断流当天上午系统曾打 RADAR_PRE_LEAK_64 内存泄漏嫌疑快照；18MB 会话的
 * 新进程一起跑即 300MB+），但应用侧无任何内存轨迹可证。
 *
 * 本模块在每次 run 结束后异步快照所有 claude.exe 进程
 * （PID / 工作集 MB / 命令行里的 --resume uuid），写入生命周期日志
 * claude:proc-observed。多次观测连起来即内存水位曲线；进程无声死亡时，
 * 最后一条观测 = 死前水位。纯观测，永不抛错，不阻塞任何主流程。
 */

const { execFile } = require('child_process');
const { logRunLifecycleEvent } = require('./agentRunLifecycleLog');

const PS_SCRIPT = [
  "Get-CimInstance Win32_Process -Filter \"Name='claude.exe'\"",
  '| Select-Object ProcessId,WorkingSetSize,CommandLine | ConvertTo-Json -Compress',
].join(' ');

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
let inflight = false; // 上一轮未完成则跳过：run 高频收尾时不堆积 PowerShell 进程

/** 从命令行提取 --resume 的会话 uuid（用于把进程归属到会话） */
function extractResumeUuid(cmdline) {
  const m = UUID_RE.exec(String(cmdline || ''));
  return m ? m[0] : '';
}

/** ConvertTo-Json 输出归一化：单对象/数组/空均可 */
function normalizeProcs(parsed) {
  const arr = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
  return arr
    .map(p => ({
      pid: Number(p && p.ProcessId),
      mb: Math.round(Number(p && p.WorkingSetSize || 0) / (1024 * 1024)),
      resume: extractResumeUuid(p && p.CommandLine),
    }))
    .filter(p => Number.isFinite(p.pid));
}

/**
 * 快照当前所有 claude.exe 进程并写日志；无可观测进程或失败时静默跳过。
 * exec 可注入（测试用），签名同 child_process.execFile。
 */
function observeClaudeProcesses({ exec = execFile } = {}) {
  if (inflight) return Promise.resolve(false);
  inflight = true;
  return new Promise((resolve) => {
    try {
      exec('powershell.exe', ['-NoProfile', '-Command', PS_SCRIPT], {
        timeout: 8000,
        windowsHide: true,
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
      }, (err, stdout) => {
        inflight = false;
        try {
          const text = String(stdout || '').trim();
          if (!text) { resolve(false); return }
          const procs = normalizeProcs(JSON.parse(text));
          if (!procs.length) { resolve(false); return }
          logRunLifecycleEvent('claude:proc-observed', { count: procs.length, procs });
          resolve(true);
        } catch (_) {
          resolve(false);
        }
      });
    } catch (_) {
      inflight = false;
      resolve(false);
    }
  });
}

module.exports = {
  observeClaudeProcesses,
  extractResumeUuid,
  normalizeProcs,
};
