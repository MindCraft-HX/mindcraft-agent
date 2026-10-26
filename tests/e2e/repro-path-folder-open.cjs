'use strict';

/**
 * 一次性 e2e 复现脚本（非测试套件）：聊天面板本地路径点击直达 —— 文件夹场景。
 *
 * 覆盖（对应用户实测反馈"点了还是显示未找到"）：
 *   A. IPC 层：`/docs/hmi-engine/widgets-basic`（前导斜杠）@ 真实临时工作区
 *      → 应 ok:true / workspace-relative / system-default（资源管理器打开）
 *   B. IPC 层：`docs/hmi-engine/widgets-basic` @ 目录只嵌在 app/docs/… 深处的工作区
 *      → 应 ok:true / rg-directory-fallback / system-default
 *   C. IPC 层：`/docs/hmi-engine/widgets-basic` @ 真实 mindcraft-agent 仓库根
 *      → 应 ok:false / not-found（用户点击时看到的正是这个 —— 该目录在仓库里不存在）
 *   G. IPC 层：`docs/hmi-engine/widgets-basic` @ .gitignore 忽略 app/ 的 git 仓库
 *      → 首轮 rg --files 落空后应经 --no-ignore 二次兜底推导打开
 *   D. 真实 DOM 点击（sendInputEvent 真鼠标事件 → render.js 委托 → IPC）@ 临时工作区
 *      → 无 toast，记录到的 IPC 结果 ok:true / system-default
 *   E. 真实 DOM 点击 @ 真实仓库根（用户的确切操作）
 *      → toast "未找到对应文件或文件夹，请确认路径是否正确"
 *   F. 回归：`docs/dev/x.md` 文件路径 → mdViewer（内置查看器）
 *   H. IPC 层：工作区外绝对路径（目录）@ agent-message（beta.6 被一刀切拦的
 *      场景：agent 写到 D:\tmp 的产出物）→ ok / absolute / system-default +
 *      OS 级 Explorer 窗口真实打开该工作区外目录
 *   I. IPC 层：工作区外 .exe → 拦截（blocked-executable-file，防"点击即执行"）
 *   J. IPC 层：UNC 网络路径 → 前置拦截（blocked-network-path，不碰文件系统）
 *   K. 真实 DOM 点击 UNC → 中文拦截 toast（验证 render.js 新 reason 映射）
 *   L. 断流取证：boot 后 <userData>/logs/agent-run-lifecycle.log 应已存在且
 *      末行 event=claude:handlers-ready（always-on 生命周期日志，随 handler
 *      注册即建文件 —— 下次"无声断流"就靠它事后判读）
 *
 * 用法：
 *   node tests/e2e/repro-path-folder-open.cjs            # dev electron + dist 渲染产物
 *   node tests/e2e/repro-path-folder-open.cjs --bin=<exe> # 直接跑打包产物（win-unpacked exe）
 */

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.resolve(__dirname, '..', '..');
const driver = require('./e2e-driver.cjs');
const { createWebContentsProxy } = require('./e2e-hook-client.cjs');

const TIMEOUT = 90000;

function findElectronBinary() {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const c = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron' + suffix);
  return fs.existsSync(c) ? c : null;
}

function parseBinArg(argv) {
  for (const arg of argv) {
    if (arg.startsWith('--bin=')) {
      const bin = path.resolve(arg.slice('--bin='.length));
      if (!fs.existsSync(bin)) throw new Error(`--bin not found: ${bin}`);
      return bin;
    }
  }
  return null;
}

const { execFileSync } = require('child_process');

function listExplorerWindows() {
  // 真实 shell.openPath 的 OS 级观测：枚举 Explorer 窗口的 LocationURL
  try {
    const ps = [
      `$shell = New-Object -ComObject Shell.Application`,
      `($shell.Windows() | ForEach-Object { $_.LocationURL }) -join "\n"`,
    ].join('; ');
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
      encoding: 'utf8', timeout: 10000, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return String(out || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  } catch (_) {
    return [];
  }
}

function closeExplorerWindowsAt(substring) {
  // 只关掉定位在临时目录的 Explorer 窗口（e2e 真实 shell.openPath 的副作用）
  try {
    const ps = [
      `$shell = New-Object -ComObject Shell.Application`,
      `$shell.Windows() | Where-Object { $_.LocationURL -like '*${substring}*' } | ForEach-Object { $_.Quit() }`,
    ].join('; ');
    execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
      encoding: 'utf8', timeout: 10000, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (_) { /* best effort */ }
}

async function main() {
  const binOverride = parseBinArg(process.argv.slice(2));
  const electronBin = binOverride || findElectronBinary();
  if (!electronBin) throw new Error('electron binary not found');

  // ── 工作区布置 ──
  // projA：docs 在根下（workspace-relative join 应直接命中）
  const projA = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-pathlinkA-'));
  fs.mkdirSync(path.join(projA, 'docs', 'hmi-engine', 'widgets-basic'), { recursive: true });
  fs.writeFileSync(path.join(projA, 'docs', 'hmi-engine', 'widgets-basic', 'index.md'), '# 基础控件\n');
  fs.mkdirSync(path.join(projA, 'docs', 'dev'), { recursive: true });
  fs.writeFileSync(path.join(projA, 'docs', 'dev', 'regression-target.md'), '# 回归\n');
  // projB：docs 只嵌在 app/docs/… 深处（rg-directory-fallback 推导）
  const projB = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-pathlinkB-'));
  fs.mkdirSync(path.join(projB, 'app', 'docs', 'hmi-engine', 'widgets-basic'), { recursive: true });
  fs.writeFileSync(path.join(projB, 'app', 'docs', 'hmi-engine', 'widgets-basic', 'page.mdx'), '# page\n');
  fs.writeFileSync(path.join(projB, 'README.md'), '# projB\n');
  // projD：git 仓库 + .gitignore 忽略 app/（生成物目录常见形态）——
  //     首轮 rg --files 看不见，应靠 --no-ignore 二次兜底推导打开
  const projD = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-pathlinkD-'));
  fs.mkdirSync(path.join(projD, 'app', 'docs', 'hmi-engine', 'widgets-basic'), { recursive: true });
  fs.writeFileSync(path.join(projD, 'app', 'docs', 'hmi-engine', 'widgets-basic', 'page.mdx'), '# generated\n');
  fs.writeFileSync(path.join(projD, 'README.md'), '# projD\n');
  fs.writeFileSync(path.join(projD, '.gitignore'), 'app/\n');
  try {
    require('child_process').execFileSync('git', ['init', '-q'], { cwd: projD, stdio: 'ignore' });
  } catch (_) { /* rg 以 .git 目录存在与否判断仓库，git 不可用时退化为普通目录（场景退化为 B） */ }
  // projC：真实 mindcraft-agent 仓库根（用户点击发生的工作区；该目录确实不存在）
  const projC = ROOT;

  const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-e2e-'));
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-e2e-home-'));
  const readyFile = path.join(tempUserData, '.e2e-ready');

  const isPacked = Boolean(binOverride);
  const proc = spawn(electronBin, isPacked ? [] : ['.'], {
    cwd: isPacked ? path.dirname(electronBin) : ROOT,
    env: {
      ...process.env,
      MINDCRAFT_USER_DATA_DIR: tempUserData,
      MINDCRAFT_E2E_TEST: 'path-folder-open',
      MINDCRAFT_E2E_READY_FILE: readyFile,
      MINDCRAFT_E2E_NO_TRAY: '1',
      MINDCRAFT_E2E_NO_AUTO_UPDATE: '1',
      HOME: homeDir,
      USERPROFILE: homeDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  proc.stderr.on('data', d => { stderr += d.toString(); });
  proc.stdout.on('data', d => { process.stdout.write(`[app] ${d}`); });

  const tempDirs = [projA, projB, projD, tempUserData, homeDir];
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    try { proc.kill(); } catch (_) {}
    closeExplorerWindowsAt('mindcraft-pathlink');
    // 注意：此函数会挂在 process 'exit'——只能用同步操作。之前用
    // setTimeout 延迟删除，process.exit 时定时器被直接丢弃，临时目录
    // 全部泄漏（%TEMP% 里堆了一批 mindcraft-pathlink*/mindcraft-e2e*）。
    for (const dir of tempDirs) {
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

  console.log(`[e2e] booted (${isPacked ? 'packed' : 'dev'}: ${electronBin}) driverPort =`, readyData.driverPort);
  const winProxy = createWebContentsProxy(readyData.driverPort, 'win');
  const evalJs = (expr) => driver.evalInPage(winProxy, expr);

  // 页面侧观测探针（纯监听，不改行为）：
  //  - __e2eToasts：监听 mindcraft-toast 事件（失败提示）
  //  - __e2eClickLog：capture 记录真实鼠标事件落点（证明点击送达锚点）
  //  注：不能包一层 window.electronAPI.openDocumentCandidate 来记录 ——
  //  contextBridge 暴露的对象属性不可覆写（赋值静默失败）。成功路径的
  //  观测走 OS 级：枚举 Explorer 窗口的 LocationURL。
  await evalJs(`(() => {
    if (!window.__e2eIpcHooked) {
      window.__e2eIpcHooked = true
      window.__e2eToasts = []
      window.addEventListener('mindcraft-toast', (e) => {
        window.__e2eToasts.push(e?.detail || {})
      })
    }
    if (!window.__e2eClickLog) {
      window.__e2eClickLog = []
      for (const type of ['mousedown', 'mouseup', 'click']) {
        document.addEventListener(type, (e) => {
          window.__e2eClickLog.push({
            type, x: e.clientX, y: e.clientY, trusted: e.isTrusted,
            tag: e.target?.tagName, id: e.target?.id || '',
            cand: Boolean(e.target?.closest?.('[data-path-candidate]')),
          })
        }, true)
      }
    }
    return typeof window.electronAPI?.openDocumentCandidate === 'function'
  })()`);

  const ipc = async (rawText, root) => {
    const r = await evalJs(`(async () => {
      return await window.electronAPI.openDocumentCandidate({
        rawText: ${JSON.stringify(rawText)},
        workspaceRoot: ${JSON.stringify(root)},
        cwd: ${JSON.stringify(root)},
        source: 'agent-message',
      })
    })()`);
    return r;
  };

  const results = [];
  const record = (name, pass, detail) => {
    results.push({ name, pass, detail });
    console.log(`[e2e] ${pass ? 'PASS' : 'FAIL'}  ${name}  ${detail || ''}`);
  };

  // ── A：前导斜杠 + 根下 docs → 直接命中文件夹 ──
  {
    const r = await ipc('/docs/hmi-engine/widgets-basic', projA);
    record('A workspace-relative 文件夹打开', r?.ok === true && r?.openMode === 'system-default' && r?.matchType === 'workspace-relative',
      JSON.stringify(r));
  }

  // ── B：无斜杠 + 深层嵌套目录 → rg-directory-fallback 推导 ──
  {
    const r = await ipc('docs/hmi-engine/widgets-basic', projB);
    record('B 深层嵌套目录推导打开', r?.ok === true && r?.openMode === 'system-default' && r?.matchType === 'rg-directory-fallback',
      JSON.stringify(r));
  }

  // ── C：真实 mindcraft-agent 仓库根 → not-found（用户看到的场景）──
  {
    const r = await ipc('/docs/hmi-engine/widgets-basic', projC);
    record('C 真实仓库根 not-found（用户场景）', r?.ok === false && r?.reason === 'not-found',
      JSON.stringify(r));
  }

  // ── G：gitignore 忽略的嵌套目录 → --no-ignore 二次兜底仍能推导打开 ──
  {
    const r = await ipc('docs/hmi-engine/widgets-basic', projD);
    record('G 被忽略目录经 no-ignore 兜底打开', r?.ok === true && r?.openMode === 'system-default'
      && r?.matchType === 'rg-directory-fallback',
      JSON.stringify(r));
  }

  // ── 真实 DOM 点击工具 ──
  // 注：锚点必须用 DOM API 构造 —— 候选串（尤其 UNC 的 \x 之类）直接拼进
  // innerHTML 模板会落进 JS 字符串字面量，`\x` 后非十六进制 → SyntaxError。
  const injectAnchor = async (id, candidate, root) => evalJs(`(() => {
    document.getElementById('${id}')?.closest('div')?.remove()
    const box = document.createElement('div')
    box.id = '${id}-box'
    box.setAttribute('data-path-context-cwd', ${JSON.stringify(root)})
    box.setAttribute('data-path-context-workspace-root', ${JSON.stringify(root)})
    box.setAttribute('data-path-context-source', 'agent-message')
    const a = document.createElement('a')
    a.id = '${id}'
    a.className = 'md-link md-file-link'
    a.href = '#'
    a.setAttribute('data-path-candidate', ${JSON.stringify(candidate)})
    a.style.cssText = 'position:fixed;left:8px;top:8px;z-index:99999;background:#222;color:#fff;padding:6px;'
    a.textContent = ${JSON.stringify(candidate)}
    box.appendChild(a)
    document.body.appendChild(box)
    return true
  })()`);

  const clickAndCollect = async (id) => {
    await evalJs('window.__e2eToasts.length = 0; window.__e2eClickLog.length = 0; true')
    const clickInfo = await driver.click(winProxy, `#${id}`, { coordinates: true })
    // 给 IPC 往返 + toast 派发留时间
    await new Promise(res => setTimeout(res, 800))
    return {
      clickInfo,
      clickLog: await evalJs('window.__e2eClickLog.slice(-4)'),
      toasts: await evalJs('window.__e2eToasts.slice()'),
    }
  };

  // ── D：真实点击 @ projA（成功路径：无 toast + 真实 Explorer 窗口打开目标目录）──
  {
    // 清掉 A/B 阶段 IPC 直调打开的 Explorer 窗口，保证观测干净
    closeExplorerWindowsAt('mindcraft-pathlink')
    await injectAnchor('e2e-click-ok', '/docs/hmi-engine/widgets-basic', projA)
    const { clickLog, toasts } = await clickAndCollect('e2e-click-ok')
    let explorerOpened = false
    try {
      await driver.waitFor(() => {
        explorerOpened = listExplorerWindows()
          .some(u => u.includes('mindcraft-pathlinkA') && u.includes('/docs/hmi-engine/widgets-basic'))
        return explorerOpened
      }, { timeout: 12000, interval: 600, message: 'Explorer window at widgets-basic' })
    } catch (_) { explorerOpened = false }
    const clickLanded = clickLog.some(l => l.type === 'click' && l.trusted && l.cand)
    record('D 真实点击打开文件夹（真实 Explorer 窗口 + 无 toast）',
      explorerOpened && toasts.length === 0 && clickLanded,
      `explorer=${explorerOpened} toasts=${JSON.stringify(toasts)} clicks=${clickLog.filter(c => c.type === 'click').length}`)
    await evalJs(`document.getElementById('e2e-click-ok-box')?.remove(), true`)
  }

  // ── E：真实点击 @ 真实仓库根（失败路径：应弹新版 toast —— 用户确切场景）──
  {
    await injectAnchor('e2e-click-miss', '/docs/hmi-engine/widgets-basic', projC)
    const { clickLog, toasts } = await clickAndCollect('e2e-click-miss')
    const toastMsg = toasts[0]?.message || ''
    const clickLanded = clickLog.some(l => l.type === 'click' && l.trusted && l.cand)
    record('E 真实点击 not-found toast（用户确切场景，含查找范围）',
      toastMsg.includes('未找到对应文件或文件夹') && toastMsg.includes(projC) && clickLanded,
      `toast=${JSON.stringify(toastMsg)} clicks=${clickLog.filter(c => c.type === 'click').length}`)
    await evalJs(`document.getElementById('e2e-click-miss-box')?.remove(), true`)
  }

  // ── F：文件路径回归 → mdViewer ──
  {
    const r = await ipc('docs/dev/regression-target.md', projA);
    record('F 文件路径仍走 mdViewer', r?.ok === true && r?.openMode === 'mdViewer', JSON.stringify(r));
  }

  // ── H：工作区外绝对路径（目录）@ agent-message —— beta.6 一刀切被拦的收窄回归 ──
  // outbox 模拟 agent 写到 D:\tmp 的产出目录；OS 级观测 Explorer 真实打开
  const outbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-pathlinkE-'));
  fs.writeFileSync(path.join(outbox, 'layout-v2.png'), 'png-bytes');
  fs.writeFileSync(path.join(outbox, 'demo.exe'), 'MZ');
  tempDirs.push(outbox);
  {
    closeExplorerWindowsAt('mindcraft-pathlink');
    const r = await ipc(outbox, projA); // workspaceRoot=projA，outbox 在其外
    let explorerOpened = false;
    try {
      await driver.waitFor(() => {
        explorerOpened = listExplorerWindows().some(u => u.includes('mindcraft-pathlinkE'));
        return explorerOpened;
      }, { timeout: 12000, interval: 600, message: 'Explorer window at outbox' });
    } catch (_) { explorerOpened = false }
    record('H 工作区外绝对路径目录打开（安全门收窄）',
      r?.ok === true && r?.matchType === 'absolute' && r?.openMode === 'system-default' && explorerOpened,
      `ipc=${JSON.stringify(r)} explorer=${explorerOpened}`);
  }

  // ── I：工作区外 .exe —— 仅"点击即执行"仍拦截 ──
  {
    const r = await ipc(path.join(outbox, 'demo.exe'), projA);
    record('I 工作区外可执行文件拦截', r?.ok === false && r?.reason === 'blocked-executable-file',
      JSON.stringify(r));
  }

  // ── J：UNC 网络路径 —— 前置拦截（不碰文件系统，无 NTLM 探测副作用）──
  {
    const r = await ipc('\\\\mindcraft-e2e-host\\share\\x.png', projA);
    record('J UNC 网络路径拦截', r?.ok === false && r?.reason === 'blocked-network-path',
      JSON.stringify(r));
  }

  // ── K：真实点击 UNC → 中文拦截 toast（render.js 新 reason 映射）──
  {
    await injectAnchor('e2e-click-unc', '\\\\mindcraft-e2e-host\\share\\x.png', projA);
    const { clickLog, toasts } = await clickAndCollect('e2e-click-unc');
    const toastMsg = toasts[0]?.message || '';
    const clickLanded = clickLog.some(l => l.type === 'click' && l.trusted && l.cand);
    record('K 真实点击 UNC 拦截 toast',
      toastMsg.includes('出于安全考虑') && toastMsg.includes('网络路径') && clickLanded,
      `toast=${JSON.stringify(toastMsg)} clicks=${clickLog.filter(c => c.type === 'click').length}`);
    await evalJs(`document.getElementById('e2e-click-unc-box')?.remove(), true`);
  }

  // ── L：断流取证 —— always-on 运行生命周期日志随 handler 注册即落盘 ──
  {
    const lifecycleLog = path.join(tempUserData, 'logs', 'agent-run-lifecycle.log');
    let entry = null;
    try {
      const lines = fs.readFileSync(lifecycleLog, 'utf8').split('\n').filter(Boolean);
      entry = lines.length ? JSON.parse(lines[lines.length - 1]) : null;
    } catch (_) { entry = null }
    record('L 生命周期日志 handlers-ready（断流取证设施）',
      entry?.event === 'claude:handlers-ready' && Number.isInteger(entry?.pid),
      entry ? JSON.stringify(entry) : `log missing: ${lifecycleLog}`);
  }

  const failed = results.filter(x => !x.pass);
  console.log(`\n[e2e] ===== ${results.length - failed.length}/${results.length} PASS =====`);
  if (failed.length) {
    console.log('[e2e] FAILED:', failed.map(x => x.name).join(' | '));
  }
  cleanup();
  process.exit(failed.length ? 1 : 0);
}

main().catch(err => {
  console.error('[e2e] FATAL:', err.message);
  process.exit(1);
});
