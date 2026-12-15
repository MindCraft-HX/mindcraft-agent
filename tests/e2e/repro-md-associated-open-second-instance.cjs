'use strict';

/**
 * 一次性复现/验收脚本（非测试套件）：真实二进制 + 隔离 userData/HOME，复现并归因
 * "打开 .md 文档链接打不开"。
 *
 * 三种触发方式（对应产品里的三条链路）：
 *   --mode second（默认）系统把 .md 交给 MindCraft：第二实例以文件路径为 argv 启动
 *                    → 拿不到单实例锁 → second-instance 转交主实例 → 主实例应打开文档；
 *                    同时验收第二实例"立即退出、不往共享 userData 写任何东西"
 *   --mode click        应用内点击绝对路径：OPEN_DOCUMENT_CANDIDATE（source=agent-message）
 *   --mode cold         应用未运行时带着文档冷启动（首开，不经单实例转交）
 *   --mode navigate     主窗口里的本地 Markdown 导航（把 .md 拖进窗口非放置区 / 原生
 *                       <a href="file:///…">）：渲染端对 <a href> 执行 click()
 *                       → 主进程 will-navigate 拦截 → 应在应用内打开，不交给系统
 *
 * --clone   把用户真实 userData 的状态文件（设置/布局/DB 等）复制进隔离目录，复现用户态
 * --exe     被测二进制（默认已安装的 MindCraft-Agent.exe）
 * --boot <script>  不直接跑 exe，而是让 --exe（node_modules 的 electron.exe）加载该启动壳，
 *                以打包模式从源码跑 electron/main.js（探针用；壳脚本不进仓库）
 * --md      被打开的文档（默认用户报告的 font-naming.md；只读打开，不修改）
 * --seq     second 模式下连续触发次数（默认 3，对应用户连点三次）
 * --pre-open <p1;p2;...> 触发前先走应用内链路（OPEN_DOCUMENT_CANDIDATE）依次打开这些文档，
 *                复现"文档模块已挂载且有标签页"的用户态（对应用户当天先打开了别的文档）
 * --arg-form path|fwd|file-url|file-url-encoded  second/navigate 模式下文档的参数/URL 形态
 *                （资源管理器双击为 path；file-url 模拟 shell.openExternal("file:///...")）
 *
 * 驱动方式：--remote-debugging-port + CDP（不注入 E2E smoke hook，避免其阶段动作改动布局）。
 * 不写真实 userData / HOME / 被测文档；临时目录退出时删除。
 *
 * 用法：node tests/e2e/repro-md-associated-open-second-instance.cjs
 *         [--mode second|click|navigate|cold] [--clone] [--exe <path>] [--boot <script>] [--md <path>]
 *         [--seq N] [--pre-open <p1;p2;...>] [--arg-form path|fwd|file-url|file-url-encoded]
 */

const { spawn } = require('child_process');
const net = require('net');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const BOOT_TIMEOUT = 90000;
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_EXE = 'C:\\Users\\hanso\\AppData\\Local\\Programs\\MindCraft-Agent\\MindCraft-Agent-Test\\MindCraft-Agent.exe';
const DEFAULT_MD = 'D:\\公司资料\\智匠MindCraft\\RD开发资料\\gt-font-factory\\docs\\font-naming.md';
const REAL_USER_DATA = path.join(process.env.APPDATA || '', 'mindcraft-agent');
const REAL_LIFECYCLE_LOG = path.join(REAL_USER_DATA, 'logs', 'agent-run-lifecycle.log');
// 复制进隔离目录的用户态文件（不含任何缓存目录）
const CLONE_FILES = [
  'app-settings.json',
  'workbench-layout.v1.json',
  'workbench-layout.v1.json.last-known-good',
  'mindcraft.db',
  'claude-internal.json',
  'mindcraft-codex.json',
  'config.json',
  'theme.json',
  'plugin-data.json',
  'plugin-registry.json',
];
// 快照时跳过的 Chromium 自有目录（与 MindCraft 状态归因无关）
const SKIP_TOP_DIRS = new Set([
  'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'Network',
  'Local Storage', 'Session Storage', 'IndexedDB', 'blob_storage', 'Shared Dictionary',
  'SharedStorage', 'Service Worker', 'WebStorage', 'DIPS', 'logs', 'Session',
]);
// 日志脱敏：任何疑似凭据片段一律丢弃整行
const SECRET_RE = /(sk-[A-Za-z0-9_-]{4,})|api[_-]?key|authorization|bearer|access[_-]?token/i;
// 只有"新起一个浏览器进程"才会写出的文件：第二实例是否白跑了一遍启动，看它们最准
const FRESH_PROCESS_WRITES = /^(Preferences|plugin-registry\.json|Session Storage\/|blob_storage\/)/;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const fmtTime = ms => {
  const d = new Date(ms);
  return d.toLocaleTimeString('zh-CN', { hour12: false }) + '.' + String(d.getMilliseconds()).padStart(3, '0');
};

function argValue(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1] && !process.argv[index + 1].startsWith('--')) {
    return process.argv[index + 1];
  }
  return fallback;
}
const hasFlag = name => process.argv.includes(`--${name}`);
const redact = text => (SECRET_RE.test(text) ? '[redacted line]' : text);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

/** 真实 userData 正被用户实例持续写入：连续两次读取哈希一致才认为源文件静止。 */
async function copyStable(src, dest) {
  let previous = null;
  let last = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    last = fs.readFileSync(src);
    const hash = crypto.createHash('sha1').update(last).digest('hex');
    const sqliteOk = !src.endsWith('.db') || last.subarray(0, 15).toString('latin1') === 'SQLite format 3';
    if (hash === previous && sqliteOk) {
      fs.writeFileSync(dest, last);
      return { size: last.length, stable: true };
    }
    previous = hash;
    await sleep(250);
  }
  fs.writeFileSync(dest, last);
  return { size: last.length, stable: false };
}

function snapshot(dir) {
  const out = new Map();
  const walk = (current, rel) => {
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!rel && SKIP_TOP_DIRS.has(entry.name)) continue;
        walk(full, relPath);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(full);
          const hash = crypto.createHash('sha1').update(fs.readFileSync(full)).digest('hex').slice(0, 12);
          out.set(relPath, { size: stat.size, mtimeMs: stat.mtimeMs, hash });
        } catch (_) {
          /* 文件正被替换，忽略 */
        }
      }
    }
  };
  walk(dir, '');
  return out;
}

function diffSnapshots(before, after) {
  const rows = [];
  for (const [name, value] of after) {
    const old = before.get(name);
    if (!old) {
      rows.push(`${name} +${value.size}B @${fmtTime(value.mtimeMs)}`);
    } else if (old.hash !== value.hash) {
      rows.push(`${name} ${old.size}B→${value.size}B @${fmtTime(value.mtimeMs)}`);
    }
  }
  for (const name of before.keys()) {
    if (!after.has(name)) rows.push(`${name} removed`);
  }
  return rows;
}

function readLayout(userDataDir) {
  try {
    const layout = JSON.parse(fs.readFileSync(path.join(userDataDir, 'workbench-layout.v1.json'), 'utf8'));
    return {
      revision: layout.revision,
      activeGroupId: layout.activeGroupId,
      maximizedGroupId: layout.maximizedGroupId || null,
      groups: (layout.groups || []).map(g => `${g.id}[${g.size}]:${(g.itemIds || []).join(',')} active=${g.activeItemId}`),
    };
  } catch (_) {
    return null;
  }
}

function readSettings(userDataDir) {
  try {
    const file = path.join(userDataDir, 'app-settings.json')
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    const misc = parsed?.misc || {}
    const recent = Array.isArray(misc.recentDocs) ? misc.recentDocs : []
    const tabs = misc.openDocTabs?.tabs || []
    return {
      size: fs.statSync(file).size,
      mtime: fmtTime(fs.statSync(file).mtimeMs),
      recentDocs: recent.map(d => `${d.name}@${d.openedAt}`),
      openDocTabs: tabs.map(t => `${t.name}${t.isLoadError ? '(load-error)' : ''}`),
      activeTabId: misc.openDocTabs?.activeTabId || '',
    }
  } catch (error) {
    return { error: error.message }
  }
}

/** 隔离 userData 里的主进程生命周期事件（单实例转交取证）。 */
function readMainLifecycleEvents(logFile, sinceMs = 0) {
  try {
    return fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean)
      .map(line => { try { return JSON.parse(line) } catch (_) { return null } })
      .filter(entry => entry && typeof entry.t === 'string' && Date.parse(entry.t) >= sinceMs)
      .filter(entry => /^main:(second-instance|navigate-local-markdown|open-external-failed|forensics-ready|before-quit|will-quit)/.test(entry.event))
      .map(entry => {
        const fields = { pid: entry.pid, argc: entry.argc, argKinds: entry.argKinds, doc: entry.doc, kind: entry.kind, message: entry.message };
        const text = Object.entries(fields).filter(([, value]) => value !== undefined && value !== '').map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ');
        return `${fmtTime(Date.parse(entry.t))} ${entry.event} ${redact(text)}`;
      });
  } catch (_) {
    return [];
  }
}

function tailLines(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  } catch (_) {
    return [];
  }
}

const PROBE = `(() => {
  const viewer = document.querySelector('.doc-viewer');
  const rect = viewer ? viewer.getBoundingClientRect() : null;
  return {
    hash: location.hash,
    docViewerMounted: Boolean(viewer),
    docViewerRect: rect ? { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) } : null,
    docViewerDisplay: viewer ? getComputedStyle(viewer).display : '',
    tabs: [...document.querySelectorAll('.doc-tab .doc-tab-text')].map(el => el.textContent.trim()),
    activeTab: ((document.querySelector('.doc-tab[aria-selected="true"] .doc-tab-text') || {}).textContent || '').trim(),
    viewerText: viewer ? viewer.innerText.replace(/\\s+/g, ' ').slice(0, 200) : '',
  };
})()`;

async function connectCdp(port, { timeout = 60000 } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = targets.find(t => t.type === 'page' && /index\.html/i.test(String(t.url || '')));
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
          ws.onopen = resolve;
          ws.onerror = () => reject(new Error('cdp websocket error'));
        });
        let nextId = 0;
        const pending = new Map();
        const consoleErrors = [];
        ws.onmessage = event => {
          let msg;
          try {
            msg = JSON.parse(event.data);
          } catch (_) {
            return;
          }
          if (msg.id && pending.has(msg.id)) {
            const { resolve, reject } = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) reject(new Error(msg.error.message || 'cdp error'));
            else resolve(msg.result);
          } else if (msg.method === 'Runtime.exceptionThrown') {
            const detail = msg.params?.exceptionDetails;
            consoleErrors.push(`[exception] ${redact(String(detail?.exception?.description || detail?.text || '').slice(0, 300))}`);
          } else if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params?.type)) {
            const text = (msg.params.args || []).map(a => String(a.value ?? a.description ?? '')).join(' ');
            consoleErrors.push(`[console.${msg.params.type}] ${redact(text.slice(0, 300))}`);
          }
        };
        const send = (method, params = {}) => new Promise((resolve, reject) => {
          const id = ++nextId;
          pending.set(id, { resolve, reject });
          ws.send(JSON.stringify({ id, method, params }));
        });
        await send('Runtime.enable');
        await send('Page.enable');
        return {
          consoleErrors,
          close: () => ws.close(),
          evaluate: async expression => {
            const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
            if (result.exceptionDetails) {
              throw new Error(`evaluate failed: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`);
            }
            return result.result.value;
          },
          screenshot: async filePath => {
            const shot = await send('Page.captureScreenshot', { format: 'png' });
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            fs.writeFileSync(filePath, Buffer.from(shot.data, 'base64'));
            return filePath;
          },
        };
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(300);
  }
  throw new Error(`CDP not reachable on ${port}: ${lastError?.message || 'no page target'}`);
}

function attachCollector(stream, sink) {
  let buffer = '';
  stream.on('data', chunk => {
    buffer += chunk.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const text = line.replace(/\r$/, '').slice(0, 400);
      if (text.trim()) sink.push(redact(text));
    }
  });
}

/** 文档参数形态：path = 资源管理器双击；file-url(-encoded) = 外壳/其他应用按 URL 转交。 */
function toArgForm(mdPath, form) {
  if (form === 'fwd') return mdPath.replace(/\\/g, '/')
  if (form === 'file-url') return `file:///${mdPath.replace(/\\/g, '/')}`
  if (form === 'file-url-encoded') return encodeURI(`file:///${mdPath.replace(/\\/g, '/')}`)
  return mdPath
}

async function main() {
  const mode = argValue('mode', 'second');
  const useClone = hasFlag('clone');
  const exePath = path.resolve(argValue('exe', DEFAULT_EXE));
  const bootScript = argValue('boot', '') ? path.resolve(argValue('boot', '')) : '';
  const mdPath = path.resolve(argValue('md', DEFAULT_MD));
  const seq = Math.max(1, Number(argValue('seq', '3')) || 1);
  const argForm = argValue('arg-form', 'path');
  const preOpen = String(argValue('pre-open', '')).split(';').map(s => s.trim()).filter(Boolean);
  if (!fs.existsSync(exePath)) throw new Error(`exe missing: ${exePath}`);
  if (bootScript && !fs.existsSync(bootScript)) throw new Error(`boot script missing: ${bootScript}`);
  if (!fs.existsSync(mdPath)) throw new Error(`md missing: ${mdPath}`);
  const mdName = path.basename(mdPath);
  const mdStatBefore = fs.statSync(mdPath);
  // 只读看守：用户真实实例的生命周期日志不应因本脚本多出任何进程启动/转交事件
  const realLogLinesBefore = tailLines(REAL_LIFECYCLE_LOG).length;
  const realMainBefore = readMainLifecycleEvents(REAL_LIFECYCLE_LOG).length;

  const launchArgs = extra => (bootScript ? [bootScript, ...extra] : extra);
  const launchCwd = bootScript ? REPO_ROOT : path.dirname(exePath);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-repro-md-'));
  const userDataDir = path.join(tmpRoot, 'userData');
  const homeDir = path.join(tmpRoot, 'home');
  fs.mkdirSync(userDataDir);
  fs.mkdirSync(homeDir);
  const shotDir = path.join(os.tmpdir(), `mindcraft-repro-md-shots-${Date.now()}`);
  const cloned = [];
  if (useClone) {
    for (const name of CLONE_FILES) {
      const src = path.join(REAL_USER_DATA, name);
      if (!fs.existsSync(src)) continue;
      const copied = await copyStable(src, path.join(userDataDir, name));
      cloned.push(`${name}(${copied.size}B${copied.stable ? '' : ',UNSTABLE'})`);
    }
  }

  const cdpPort = await freePort();
  const startedAt = Date.now();
  const baseEnv = {
    ...process.env,
    MINDCRAFT_USER_DATA_DIR: userDataDir,
    MINDCRAFT_E2E_NO_TRAY: '1',
    MINDCRAFT_E2E_NO_AUTO_UPDATE: '1',
    HOME: homeDir,
    USERPROFILE: homeDir,
    ...(bootScript ? { MINDCRAFT_PROBE_REPO: REPO_ROOT } : {}),
  };
  const mainOut = [];
  // --mode cold：应用未运行时直接带着文档启动（冷启动首开，不经单实例转交）
  const coldStartArg = mode === 'cold' ? [toArgForm(mdPath, argForm)] : [];
  const proc = spawn(exePath, launchArgs([`--remote-debugging-port=${cdpPort}`, ...coldStartArg]), {
    cwd: launchCwd,
    env: baseEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  attachCollector(proc.stdout, mainOut);
  attachCollector(proc.stderr, mainOut);
  let exited = null;
  proc.on('exit', (code, signal) => {
    exited = { code, signal };
  });

  const cleanup = () => {
    try {
      proc.kill();
    } catch (_) {
      /* already gone */
    }
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch (_) {
        /* 占用中的 Chromium 文件：重试后放弃 */
      }
      if (!fs.existsSync(tmpRoot)) return;
    }
  };
  process.on('exit', cleanup);

  let cdp = null;
  try {
    cdp = await connectCdp(cdpPort, { timeout: BOOT_TIMEOUT });
    if (exited) throw new Error(`primary exited early: ${JSON.stringify(exited)}`);
    await cdp.evaluate(`(async () => {
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline && !document.querySelector('.main-layout')) {
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      await new Promise(resolve => setTimeout(resolve, 3000));
      return true;
    })()`);
    const appVersion = await cdp.evaluate(`window.electronAPI?.getAppVersion?.()`);

    console.log('[repro] mode =', mode, '| target =', bootScript ? `electron from source via ${path.basename(bootScript)}` : exePath);
    console.log('[repro] state =', useClone ? cloned.join(' ') : '(fresh userData)', '| app version =', appVersion);
    console.log('[repro] layout at boot:', JSON.stringify(readLayout(userDataDir)));
    console.log('[repro] settings at boot:', JSON.stringify(readSettings(userDataDir)));
    console.log('[repro] probe before:', JSON.stringify(await cdp.evaluate(PROBE)));

    // 应用内链路预打开：让文档模块先挂载并带上标签页（用户态）
    for (const pre of preOpen) {
      if (!fs.existsSync(pre)) {
        console.log('[repro] pre-open skipped (missing):', pre);
        continue;
      }
      const preName = path.basename(pre);
      await cdp.evaluate(`(async () => {
        return await window.electronAPI?.openDocumentCandidate?.({
          rawText: ${JSON.stringify(pre)},
          workspaceRoot: '', cwd: '', source: 'agent-message',
        });
      })()`);
      let preProbe = null;
      for (let wait = 0; wait < 40; wait++) {
        preProbe = await cdp.evaluate(PROBE);
        if (preProbe.tabs.includes(preName)) break;
        await sleep(300);
      }
      await sleep(1500);
      console.log(`[repro] pre-open ${preName}: tabs=${JSON.stringify((await cdp.evaluate(PROBE)).tabs)} mounted=${preProbe.docViewerMounted} rect=${JSON.stringify(preProbe.docViewerRect)}`);
    }

    const verdicts = [];
    if (mode === 'cold') {
      let probeAfter = null;
      for (let wait = 0; wait < 40; wait++) {
        probeAfter = await cdp.evaluate(PROBE);
        if (probeAfter.tabs.includes(mdName)) break;
        await sleep(300);
      }
      await sleep(1500);
      await cdp.screenshot(path.join(shotDir, 'cold.png'));
      const opened = probeAfter.tabs.includes(mdName);
      verdicts.push({ trigger: `cold(${argForm})`, opened });
      console.log('[repro] probe after:', JSON.stringify(probeAfter));
      console.log('[repro] doc opened on cold start:', opened);
    } else if (mode === 'click') {
      const snapA = snapshot(userDataDir);
      const clickResult = await cdp.evaluate(`(async () => {
        return await window.electronAPI?.openDocumentCandidate?.({
          rawText: ${JSON.stringify(mdPath)},
          workspaceRoot: '',
          cwd: '',
          source: 'agent-message',
        });
      })()`);
      console.log('[repro] openDocumentCandidate result:', JSON.stringify(clickResult));
      let probeAfter = null;
      for (let wait = 0; wait < 30; wait++) {
        probeAfter = await cdp.evaluate(PROBE);
        if (probeAfter.tabs.includes(mdName)) break;
        await sleep(300);
      }
      const snapB = snapshot(userDataDir);
      console.log('[repro] probe after:', JSON.stringify(probeAfter));
      console.log('[repro] layout after:', JSON.stringify(readLayout(userDataDir)));
      console.log('[repro] userData changes:', JSON.stringify(diffSnapshots(snapA, snapB)));
      await cdp.screenshot(path.join(shotDir, 'click.png'));
      verdicts.push({ trigger: 'click', opened: probeAfter.tabs.includes(mdName) });
    } else if (mode === 'navigate') {
      // 主窗口里的原生 <a href="file:///…">：全局点击监听只认 http(s) 的 md-link，
      // 这类链接走浏览器默认行为 → will-navigate → 主进程拦截
      const navUrl = toArgForm(mdPath, argForm);
      const navResult = await cdp.evaluate(`(() => {
        const link = document.createElement('a');
        link.id = 'repro-nav-link';
        link.href = ${JSON.stringify(navUrl)};
        link.textContent = 'repro-nav';
        link.style.cssText = 'position:fixed;left:8px;top:8px;z-index:999999;opacity:0.01';
        document.body.appendChild(link);
        const before = location.href;
        link.click();
        return { before, href: link.href };
      })()`);
      let probeAfter = null;
      for (let wait = 0; wait < 30; wait++) {
        probeAfter = await cdp.evaluate(PROBE);
        if (probeAfter.tabs.includes(mdName)) break;
        await sleep(300);
      }
      await sleep(1500);
      await cdp.screenshot(path.join(shotDir, 'navigate.png'));
      // 导航若没被拦下，页面会跳去 file URL、应用路由（#/…）随之消失
      const stayedInApp = typeof probeAfter.hash === 'string' && probeAfter.hash.startsWith('#/');
      const opened = probeAfter.tabs.includes(mdName);
      verdicts.push({ trigger: `navigate(${argForm})`, opened, stayedInApp });
      console.log('[repro] anchor click:', JSON.stringify(navResult));
      console.log('[repro] probe after:', JSON.stringify(probeAfter));
      console.log('[repro] doc opened in-app:', opened, '| app still on its own page:', stayedInApp);
      console.log('[repro] settings after:', JSON.stringify(readSettings(userDataDir)));
    } else {
      for (let i = 1; i <= seq; i++) {
        const snapA = snapshot(userDataDir);
        const second = await runSecondInstance({
          exePath,
          launchArgs,
          launchCwd,
          mdPath,
          env: baseEnv,
          readyFile: path.join(tmpRoot, `second-ready-${i}.json`),
          argForm,
        });
        const snapB = snapshot(userDataDir);
        let probeAfter = null;
        for (let wait = 0; wait < 30; wait++) {
          probeAfter = await cdp.evaluate(PROBE);
          if (probeAfter.tabs.includes(mdName)) break;
          await sleep(300);
        }
        await sleep(1500);
        await cdp.screenshot(path.join(shotDir, `second-${i}.png`));
        const snapC = snapshot(userDataDir);
        const opened = probeAfter.tabs.includes(mdName);
        const duringSecond = diffSnapshots(snapA, snapB);
        verdicts.push({
          trigger: `second#${i}(${argForm})`,
          opened,
          exit: second.code ?? second.error ?? 'timeout',
          lifetimeMs: second.at - second.startedAt,
          bootedSecondWindow: second.rendererReachedReady || second.output.some(line => /Page finished loading|E2E mode active/.test(line)),
          freshProcessWrites: duringSecond.filter(row => FRESH_PROCESS_WRITES.test(row)),
        });
        console.log(`[repro] #${i} second instance: started ${fmtTime(second.startedAt)}, exited ${second.timeout ? 'TIMEOUT(killed)' : `code=${second.code}`} at ${fmtTime(second.at)} (lifetime ${second.at - second.startedAt} ms), rendererReachedReady=${second.rendererReachedReady}`);
        console.log(`[repro] #${i} second instance output:`, JSON.stringify(second.output.slice(0, 30)));
        console.log(`[repro] #${i} doc opened: ${opened} | tabs=${JSON.stringify(probeAfter.tabs)} active=${JSON.stringify(probeAfter.activeTab)} mounted=${probeAfter.docViewerMounted} rect=${JSON.stringify(probeAfter.docViewerRect)} hash=${probeAfter.hash}`);
        console.log(`[repro] #${i} userData changes during 2nd instance lifetime:`, JSON.stringify(duringSecond));
        console.log(`[repro] #${i} userData changes after (primary reaction):`, JSON.stringify(diffSnapshots(snapB, snapC)));
        const toasts = await cdp.evaluate(`[...document.querySelectorAll('.el-message, .el-message-box, .el-dialog')].map(el => el.innerText.replace(/\\s+/g, ' ').slice(0, 160))`);
        console.log(`[repro] #${i} visible messages/dialogs:`, JSON.stringify(toasts));
        if (opened) break;
      }
    }

    await sleep(2500);
    console.log('[repro] settings after flow:', JSON.stringify(readSettings(userDataDir)));
    let pending = [];
    try {
      pending = await cdp.evaluate(`(async () => await window.electronAPI?.getPendingMdContent?.())()`);
    } catch (_) {
      /* optional */
    }
    console.log('[repro] pending md payloads left in main (manual drain):', JSON.stringify((pending || []).map(p => ({ name: p.name, filePath: p.filePath }))));
    console.log('[repro] isolated main-process lifecycle events:', JSON.stringify(readMainLifecycleEvents(path.join(userDataDir, 'logs', 'agent-run-lifecycle.log'), startedAt - 1000), null, 1));
    const mainLogs = mainOut.filter(line => /\[main\]|mdRouting|second-instance|Page (finished|load failed)|renderer gone|uncaught|unhandled|openExternal/i.test(line));
    console.log('[repro] primary main-process log (filtered):', JSON.stringify(mainLogs.slice(-30), null, 1));
    console.log('[repro] renderer console errors:', JSON.stringify(cdp.consoleErrors.slice(-15)));
    const mdStatAfter = fs.statSync(mdPath);
    console.log('[repro] md file untouched:', mdStatBefore.mtimeMs === mdStatAfter.mtimeMs && mdStatBefore.size === mdStatAfter.size);
    const realMainAfter = readMainLifecycleEvents(REAL_LIFECYCLE_LOG).length;
    console.log('[repro] user\'s real instance untouched (no new forwarded launch / navigation reached it):', realMainAfter === realMainBefore, `| real lifecycle log lines ${realLogLinesBefore}→${tailLines(REAL_LIFECYCLE_LOG).length}`);
    console.log('[repro] VERDICT:', JSON.stringify(verdicts));
    console.log('[repro] screenshots:', shotDir);
  } finally {
    try {
      cdp?.close();
    } catch (_) {
      /* noop */
    }
    cleanup();
  }
  process.exit(0);
}

/** 启动第二实例（argv = 被打开的 .md），等它退出，返回退出信息与其自身输出。 */
async function runSecondInstance({ exePath, launchArgs, launchCwd, mdPath, env, readyFile, argForm = 'path' }) {
  const output = [];
  const startedAt = Date.now();
  const second = spawn(exePath, launchArgs([toArgForm(mdPath, argForm)]), {
    cwd: launchCwd,
    env: { ...env, MINDCRAFT_E2E_TEST: 'boot-smoke', MINDCRAFT_E2E_READY_FILE: readyFile },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  attachCollector(second.stdout, output);
  attachCollector(second.stderr, output);
  const exitInfo = await new Promise(resolve => {
    const timer = setTimeout(() => resolve({ timeout: true }), 15000);
    second.on('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, at: Date.now() });
    });
    second.on('error', error => {
      clearTimeout(timer);
      resolve({ error: error.message, at: Date.now() });
    });
  });
  if (exitInfo.timeout) {
    try {
      second.kill();
    } catch (_) {
      /* already gone */
    }
  }
  await sleep(50);
  return { ...exitInfo, startedAt, output, rendererReachedReady: fs.existsSync(readyFile) };
}

main().catch(error => {
  console.error('[repro] FAILED:', (error && error.stack) || error);
  process.exit(1);
});
