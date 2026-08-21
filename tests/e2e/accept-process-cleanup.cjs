'use strict';

/**
 * 一次性验收脚本（非测试套件）：进程泄漏修复（ab82c39）真机验收。
 *
 * 用假 codex.cmd（PATH 前置 shadow 真实 CLI）模拟"挂死 turn"：
 *   假 CLI 通过 capabilities 探测（--version / exec --help），对 exec --json
 *   打印 thread.started 后启动 bash -c "sleep 300" 挂住——即 codex→bash→命令
 *   的进程树，无需真实模型/provider，确定性复现"长 turn"。
 *
 * 验证两条修复路径：
 *   Phase A（AGENT_ABORT）：turn 挂住 → codexAgentAbort → 断言进程树被
 *     taskkill /t 回收 + AGENT_QUERY Promise 正常 resolve（迭代器被释放）。
 *   Phase B（before-quit）：再挂一个 turn → 关窗走 before-quit → 断言
 *     resetCodexRuntime 把进程树杀掉、app 正常退出。
 *
 * 用法：node tests/e2e/accept-process-cleanup.cjs
 */

const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.resolve(__dirname, '..', '..');
const driver = require('./e2e-driver.cjs');
const { createWebContentsProxy } = require('./e2e-hook-client.cjs');

const TIMEOUT = 90000;
const REAL_USER_DATA = path.join(process.env.APPDATA || '', 'mindcraft-agent');
const SESSION_ID_A = 'e2e-proc-cleanup-a';
const SESSION_ID_B = 'e2e-proc-cleanup-b';

function findGitBash() {
  const candidates = [
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
    'D:\\Git\\bin\\bash.exe',
    'D:\\Git\\usr\\bin\\bash.exe',
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error('git bash not found in default locations');
}

function psJson(command) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
      { windowsHide: true, timeout: 20000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
        if (err) return reject(err);
        resolve(stdout);
      });
  });
}

/** rootPid 的子孙进程列表（不含 root）。 */
async function descendantsOf(rootPid) {
  const raw = await psJson(
    'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress');
  let list = [];
  try {
    const parsed = JSON.parse(raw || '[]');
    list = Array.isArray(parsed) ? parsed : [parsed];
  } catch (_) { return []; }
  const byParent = new Map();
  for (const p of list) {
    if (!byParent.has(p.ParentProcessId)) byParent.set(p.ParentProcessId, []);
    byParent.get(p.ParentProcessId).push(p);
  }
  const out = [];
  const queue = [rootPid];
  const seen = new Set();
  while (queue.length) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    for (const child of byParent.get(pid) || []) {
      out.push(child);
      queue.push(child.ProcessId);
    }
  }
  return out;
}

async function treeShellPids(rootPid) {
  const desc = await descendantsOf(rootPid);
  return desc.filter(p => /^(bash|sh|sleep)\.exe$/i.test(p.Name || '') || /^sleep$/i.test(p.Name || ''))
    .map(p => p.ProcessId);
}

async function treeNames(rootPid) {
  return (await descendantsOf(rootPid)).map(p => `${p.Name}(${p.ProcessId})`);
}

async function pidsAlive(pids) {
  if (!pids.length) return [];
  const raw = await psJson(
    'Get-CimInstance Win32_Process | Select-Object ProcessId | ConvertTo-Json -Compress');
  let alive = [];
  try {
    const parsed = JSON.parse(raw || '[]');
    alive = (Array.isArray(parsed) ? parsed : [parsed]).map(p => p.ProcessId);
  } catch (_) {}
  return pids.filter(pid => alive.includes(pid));
}

async function main() {
  const devBin = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  if (!fs.existsSync(devBin)) throw new Error(`electron dev bin missing: ${devBin}`);
  const bashPath = findGitBash();

  // 克隆 userData（codex runtime conf 单独存 mindcraft-codex.json）
  const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-e2e-proc-'));
  for (const name of ['app-settings.json', 'mindcraft.db', 'mindcraft-codex.json', 'workbench-layout.v1.json']) {
    const src = path.join(REAL_USER_DATA, name);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tempUserData, name));
  }
  const settingsPath = path.join(tempUserData, 'app-settings.json');
  // 假 codex.cmd：过 capabilities 探测；exec --json → thread.started 后挂 bash sleep
  const fakeBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-e2e-fakecodex-'));
  const fakeCodex = path.join(fakeBinDir, 'codex.cmd');
  const batch = [
    '@echo off',
    'if "%~1"=="--version" (',
    '  echo codex 9.9.9-e2e',
    '  exit /b 0',
    ')',
    'if "%~1"=="exec" if "%~2"=="--help" (',
    '  echo Usage: codex exec [OPTIONS] [PROMPT]',
    '  echo   --json                 Run in JSONL mode',
    '  echo   --image PATH           Attach image',
    '  echo   --add-dir DIR          Add directory',
    '  echo   --skip-git-repo-check  Skip git repo check',
    '  echo   resume  THREAD_ID      Resume a thread',
    '  exit /b 0',
    ')',
    'if "%~1"=="exec" (',
    '  echo {"type":"thread.started","thread_id":"e2e-fake-thread-00000000-0000-0000-0000-000000000001"}',
    `  "${bashPath}" -c "sleep 300"`,
    '  exit /b 0',
    ')',
    'exit /b 1',
    '',
  ].join('\r\n');
  fs.writeFileSync(fakeCodex, batch, 'ascii');

  // 让 findGlobalCodexPath 优先命中假 CLI：getConfiguredCodexPath（mindcraft-codex.json
  // 的 codexExecutablePath）优先于 PATH 探测，而 PATH 里 node/npm 目录会被
  // getEnvWithNodePath 排在我们 prepend 的目录之前。
  const codexConfPath = path.join(tempUserData, 'mindcraft-codex.json');
  let codexConf = {};
  try { codexConf = JSON.parse(fs.readFileSync(codexConfPath, 'utf8')); } catch (_) {}
  codexConf.codexExecutablePath = fakeCodex;
  fs.writeFileSync(codexConfPath, JSON.stringify(codexConf, null, 2));

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-e2e-cwd-'));
  const readyFile = path.join(tempUserData, '.e2e-ready');
  const envPath = fakeBinDir + path.delimiter + (process.env.PATH || process.env.Path || '');
  const proc = spawn(devBin, ['.'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PATH: envPath,
      Path: envPath,
      MINDCRAFT_USER_DATA_DIR: tempUserData,
      MINDCRAFT_E2E_TEST: 'boot-smoke',
      MINDCRAFT_E2E_READY_FILE: readyFile,
      MINDCRAFT_E2E_NO_TRAY: '1',
      MINDCRAFT_E2E_NO_AUTO_UPDATE: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '', stdout = '';
  proc.stderr.on('data', d => { stderr += d.toString(); });
  proc.stdout.on('data', d => { stdout += d.toString(); });

  const results = { phaseA: {}, phaseB: {} };
  const cleanup = () => {
    try { proc.kill(); } catch (_) {}
    for (const dir of [tempUserData, workDir, fakeBinDir]) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
  };
  process.on('exit', cleanup);

  const readyData = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`boot timeout\n${stderr.slice(-800)}`)), TIMEOUT);
    const poll = setInterval(() => {
      try {
        if (fs.existsSync(readyFile)) {
          clearInterval(poll); clearTimeout(timer);
          setTimeout(() => resolve(JSON.parse(fs.readFileSync(readyFile, 'utf8'))), 1500);
        }
      } catch (_) {}
    }, 400);
    proc.on('exit', code => { clearInterval(poll); clearTimeout(timer); reject(new Error(`exit ${code}\n${stderr.slice(-800)}`)); });
  });
  console.log('[accept] booted, driverPort =', readyData.driverPort, 'electron pid =', proc.pid);
  const winProxy = createWebContentsProxy(readyData.driverPort, 'win');
  const evalJs = (expr) => driver.evalInPage(winProxy, expr);
  console.log('[accept] tree before:', JSON.stringify(await treeNames(proc.pid)));

  async function fireQuery(sessionId) {
    return evalJs(`(async () => {
      window.__e2eQueryResult_${sessionId.replace(/-/g, '_')} = null;
      window.electronAPI.codexAgentQuery({
        prompt: 'e2e fake turn',
        cwd: ${JSON.stringify(workDir)},
        sessionId: ${JSON.stringify(sessionId)},
      })?.then(r => { window.__e2eQueryResult_${sessionId.replace(/-/g, '_')} = JSON.stringify(r) })
        .catch(e => { window.__e2eQueryResult_${sessionId.replace(/-/g, '_')} = 'ERROR:' + String(e && e.message || e) });
      return 'fired'
    })()`);
  }

  async function waitShellAppear(timeoutMs = 60000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const pids = await treeShellPids(proc.pid);
      if (pids.length) return pids;
      await new Promise(r => setTimeout(r, 1200));
    }
    return null;
  }

  async function waitGone(pids, timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const alive = await pidsAlive(pids);
      if (!alive.length) return true;
      await new Promise(r => setTimeout(r, 800));
    }
    return false;
  }

  // ── Phase A：AGENT_ABORT 路径 ──
  console.log('[accept] phase A: fire fake hung turn …');
  await fireQuery(SESSION_ID_A);
  const shellA = await waitShellAppear();
  if (!shellA) {
    const codexLogs = (stdout + '\n' + stderr).split('\n').filter(l => /\[codex/i.test(l)).slice(-25);
    results.phaseA = { ok: false, error: 'shell never appeared (fake codex not picked up?)', codexLogs };
  } else {
    console.log('[accept] phase A: shell tree appeared, pids =', JSON.stringify(shellA));
    await evalJs(`(async () => { await window.electronAPI.codexAgentAbort(${JSON.stringify(SESSION_ID_A)}); return 'aborted' })()`);
    const gone = await waitGone(shellA, 30000);
    // 迭代器释放证明：AGENT_QUERY Promise 应在 abort 后正常 settle
    let settled = '';
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && !settled) {
      settled = await evalJs('window.__e2eQueryResult_e2e_proc_cleanup_a || ""');
      if (!settled) await new Promise(r => setTimeout(r, 800));
    }
    results.phaseA = { ok: gone && Boolean(settled), shellPids: shellA, goneWithin30s: gone, querySettled: settled };
    console.log('[accept] phase A: shells gone =', gone, ', query settled =', JSON.stringify(settled));
  }

  // ── Phase B：before-quit 路径 ──
  console.log('[accept] phase B: fire second fake hung turn …');
  await fireQuery(SESSION_ID_B);
  const shellB = await waitShellAppear();
  if (!shellB) {
    const codexLogs = (stdout + '\n' + stderr).split('\n').filter(l => /\[codex/i.test(l)).slice(-25);
    results.phaseB = { ok: false, error: 'shell never appeared in phase B', codexLogs };
  } else {
    console.log('[accept] phase B: shell tree appeared, pids =', JSON.stringify(shellB));
    console.log('[accept] phase B: closing window to trigger before-quit …');
    await evalJs('window.close()').catch(() => {});
    let exited = false;
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) { exited = true; break; }
      await new Promise(r => setTimeout(r, 1000));
    }
    const aliveAfterQuit = exited ? await pidsAlive(shellB) : shellB;
    results.phaseB = { ok: exited && aliveAfterQuit.length === 0, exited, shellPids: shellB, aliveAfterQuit };
    console.log('[accept] phase B: app exited =', exited, ', shells alive after quit =', JSON.stringify(aliveAfterQuit));
  }

  console.log('[accept] RESULT:', JSON.stringify(results, null, 2));
  const allOk = results.phaseA.ok === true && results.phaseB.ok === true;
  console.log(allOk ? '[accept] PASS' : '[accept] FAIL/INCONCLUSIVE');
  cleanup();
  process.exit(allOk ? 0 : 1);
}

main().catch(err => { console.error('[accept] FAILED:', err.message); process.exit(1); });
