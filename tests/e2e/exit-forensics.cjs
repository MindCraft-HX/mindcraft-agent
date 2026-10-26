#!/usr/bin/env node
'use strict';

/**
 * E2E 场景 M（beta.10 主进程退出/电源取证）：
 *   M1. 打包产物 boot → 生命周期日志含 main:forensics-ready 且早于
 *       claude:handlers-ready（主进程钩子在 require 期最早落痕）；
 *   M2. 真实注入渲染进程崩溃（taskkill /F renderer 子进程）→
 *       main:render-process-gone 落盘，主进程存活（取证不放大故障）；
 *   M3. 第二实例（同 userData，单实例锁失败 → app.quit()）→ 优雅退出
 *       路径落痕 main:before-quit + main:will-quit；
 *   M4. taskkill /F 主进程（外部硬终止）→ 不产生任何 quit 事件
 *      （静默指纹 = 与真实"消失"案发现场一致的判别依据）。
 *
 * 用法：
 *   node tests/e2e/exit-forensics.cjs                      # dev（需 vite dev server，不推荐）
 *   node tests/e2e/exit-forensics.cjs --bin=<exe>          # 直接跑打包产物
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const BOOT_TIMEOUT = 120000;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

function ps(json) {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', json], { encoding: 'utf8' });
  return out.trim() ? JSON.parse(out) : null;
}

async function waitFile(file, timeoutMs, proc, label) {
  const t0 = Date.now();
  let stderr = '';
  if (proc && proc.stderr) proc.stderr.on('data', d => { stderr += d.toString(); });
  const exited = new Promise(resolve => { if (proc) proc.on('exit', c => resolve(c)); });
  while (Date.now() - t0 < timeoutMs) {
    if (fs.existsSync(file)) return true;
    if (proc && await Promise.race([exited, sleep(50).then(() => null)])) {
      throw new Error(`${label}: 进程提前退出\n${stderr.slice(-800)}`);
    }
    await sleep(400);
  }
  throw new Error(`${label}: 超时（${timeoutMs}ms）\n${stderr.slice(-800)}`);
}

async function waitExit(proc, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { process.kill(proc.pid, 0); } catch (_) { return true; } // 已退出
    await sleep(300);
  }
  throw new Error(`${label}: 等待退出超时`);
}

async function main() {
  let binOverride = '';
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--bin=')) {
      binOverride = path.resolve(arg.slice('--bin='.length));
      if (!fs.existsSync(binOverride)) throw new Error(`--bin not found: ${binOverride}`);
    }
  }
  const exe = binOverride || path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');

  const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-forensics-'));
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-forensics-home-'));
  const readyFile = path.join(tempUserData, '.e2e-ready');
  const logPath = path.join(tempUserData, 'logs', 'agent-run-lifecycle.log');
  const readLog = () => {
    try {
      return fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
    } catch (_) { return []; }
  };
  const events = () => readLog().map(e => e.event);
  const lastIdx = name => { const a = events(); return a.lastIndexOf(name); };

  const env = {
    ...process.env,
    MINDCRAFT_USER_DATA_DIR: tempUserData,
    MINDCRAFT_E2E_TEST: 'exit-forensics',
    MINDCRAFT_E2E_READY_FILE: readyFile,
    MINDCRAFT_E2E_NO_TRAY: '1',
    MINDCRAFT_E2E_NO_AUTO_UPDATE: '1',
    HOME: homeDir,
    USERPROFILE: homeDir,
  };

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    for (const d of [tempUserData, homeDir]) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {}
    }
  };
  process.on('exit', cleanup);

  // ── boot（第一实例）──
  const main1 = spawn(exe, [], { cwd: path.dirname(exe), env, stdio: ['ignore', 'pipe', 'pipe'] });
  main1.stdout.on('data', d => process.stdout.write(`[app] ${d}`));
  await waitFile(readyFile, BOOT_TIMEOUT, main1, 'boot');

  // M1 boot 取证钩子落盘
  let entries = readLog();
  record('M1a 打包产物 boot 后日志含 main:forensics-ready',
    entries.some(e => e.event === 'main:forensics-ready'),
    `pid=${(entries.find(e => e.event === 'main:forensics-ready') || {}).pid}`);
  record('M1b 日志含 claude:handlers-ready（既有钩子仍在）',
    entries.some(e => e.event === 'claude:handlers-ready'));
  record('M1c forensics-ready 早于 handlers-ready（require 期最先落痕）',
    lastIdx('main:forensics-ready') !== -1
      && lastIdx('main:forensics-ready') < lastIdx('claude:handlers-ready'));

  // ── M2 真实渲染进程崩溃注入 ──
  let rendererPid = null;
  try {
    const raw = ps(`Get-CimInstance Win32_Process -Filter "Name='MindCraft-Agent.exe' OR Name='electron.exe'" | Where-Object { $_.ParentProcessId -eq ${main1.pid} -and $_.CommandLine -like '*--type=renderer*' } | Select-Object ProcessId | ConvertTo-Json -Compress`);
    const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    rendererPid = list.length ? list[0].ProcessId : null;
  } catch (e) { console.error('[e2e] renderer 枚举失败:', e.message); }
  if (!rendererPid && !binOverride) {
    // dev 模式：electron.exe 主进程，渲染子进程同名
    record('M2 环境探测', false, '未找到 renderer 子进程');
  } else if (rendererPid) {
    execFileSync('taskkill', ['/F', '/PID', String(rendererPid)], { stdio: 'ignore' });
    await sleep(4500);
    entries = readLog();
    const rpg = entries.filter(e => e.event === 'main:render-process-gone');
    record('M2a 渲染进程被杀后落盘 main:render-process-gone', rpg.length >= 1,
      rpg.length ? `reason=${rpg[0].reason} exitCode=${rpg[0].exitCode}` : `events=${events().join(',')}`);
    let main1Alive = true;
    try { process.kill(main1.pid, 0); } catch (_) { main1Alive = false; }
    record('M2b 渲染进程死亡后主进程仍存活（取证不放大故障）', main1Alive, `main1 pid=${main1.pid}`);
  } else {
    record('M2 真实渲染进程崩溃注入', false, '--bin 模式下未找到 renderer 子进程');
  }

  // ── M3 第二实例：单实例锁 → app.quit() 优雅退出落痕 ──
  const quitEventsBefore = events().filter(e => e === 'main:before-quit' || e === 'main:will-quit').length;
  const main2 = spawn(exe, [], { cwd: path.dirname(exe), env, stdio: 'ignore' });
  let secondQuitOk = false;
  try {
    await waitExit(main2, 25000, '第二实例退出');
    await sleep(2000);
    const ev = events();
    const secondReady = ev.lastIndexOf('main:forensics-ready');
    const bq = ev.indexOf('main:before-quit', Math.max(secondReady, 0));
    const wq = ev.indexOf('main:will-quit', Math.max(secondReady, 0));
    secondQuitOk = secondReady !== -1 && bq !== -1 && wq !== -1 && bq > secondReady && wq > bq;
    record('M3 单实例锁失败 → before-quit + will-quit 优雅退出落痕', secondQuitOk,
      `第二实例 forensics-ready@${secondReady} before-quit@${bq} will-quit@${wq}`);
  } catch (e) {
    try { process.kill(main2.pid); } catch (_) {}
    record('M3 单实例锁失败 → 优雅退出落痕', false, e.message);
  }

  // ── M4 外部硬终止主进程：必须零退出事件（静默指纹）──
  const quitBefore = events().filter(e => e === 'main:will-quit' || e === 'main:before-quit').length;
  try { execFileSync('taskkill', ['/F', '/PID', String(main1.pid)], { stdio: 'ignore' }); } catch (_) {}
  await waitExit(main1, 15000, '主进程硬终止');
  await sleep(2500);
  entries = readLog();
  const quitAfter = entries.filter(e => e.event === 'main:will-quit' || e.event === 'main:before-quit').length;
  record('M4 外部硬终止（taskkill /F）不产生任何 quit 事件', quitAfter === quitBefore,
    `quit 事件硬杀前后 ${quitBefore} → ${quitAfter}（相等=判别器成立）`);
  const full = events();
  console.log('\n[e2e] 生命周期日志全量事件序列:');
  console.log(' ', full.join('\n  '));

  const failed = results.filter(r => !r.ok);
  console.log(`\n[e2e] ${results.length - failed.length}/${results.length} passed`);
  process.exitCode = failed.length ? 1 : 0;
}

main().catch(e => {
  console.error('[e2e] FATAL:', e.message);
  process.exitCode = 1;
});
