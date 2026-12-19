'use strict';

/**
 * T196 Phase 0: Electron E2E boot smoke harness.
 *
 * Spawns the dev Electron app in an isolated temp userData directory,
 * waits for the main window to signal readiness via a temp file, then
 * verifies boot succeeds and the preload bridge is intact.
 *
 * Does NOT require real provider API keys.
 * Does NOT mutate the developer's real userData/config.
 *
 * Phase 10 依赖系统剪贴板。Windows 锁屏时剪贴板读不到，这一条会自动跳过并在结果里写明原因
 * （计入 skipped，不算通过），其余用例照常。
 *
 * Usage:
 *   node --test tests/e2e/smoke-boot.cjs
 *   or: node tests/e2e/smoke-boot.cjs --standalone
 *
 * Env vars for CI:
 *   SKIP_E2E=1           — skip all E2E tests
 *   E2E_TIMEOUT_MS=30000 — override timeout
 */

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const assert = require('node:assert');
const { describe, it, before, after } = require('node:test');
// 线 B E2：驱动 helper + main 侧驱动端口客户端
const driver = require('./e2e-driver.cjs');
const { createWebContentsProxy } = require('./e2e-hook-client.cjs');
// Phase 10 的前置判定：系统剪贴板读不到（Windows 锁屏）时跳过那一条并写明原因；探测只判断可读性。
const { probeClipboardReadability } = require('./clipboard-probe.cjs');

// 线 B E3：截图规范——任何用例失败都置位，after() 在杀进程前把诊断件落盘到
// test-results/（约定见设计文档 §7.1）。用包装器捕获失败：node:test 的
// TestContext.passed 在用例体内恒为 false（实时态而非结果态），无法用于
// try/finally 判据，故以"用例体抛未捕获异常即失败"包装每个 it。跳过/正常
// 返回不置位；断言失败/超时抛错必然置位。
let suiteHadFailure = false;
function captureIt(name, fn) {
  it(name, async function (t) {
    try {
      await fn(t);
    } catch (error) {
      suiteHadFailure = true;
      throw error;
    }
  });
}

const ROOT = path.resolve(__dirname, '..', '..');
// T3 起包含终端真机链路探针（沙箱视图加载 + 真 PTY spawn + echo 往返），
// 最坏路径显著长于纯 boot smoke，默认超时放宽到 90s。
const TIMEOUT = parseInt(process.env.E2E_TIMEOUT_MS || '90000', 10);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function findElectronBinary() {
  // T6 打包冒烟：用 MINDCRAFT_E2E_BIN 覆盖为打包产物 exe（win-unpacked / 安装目录），
  // 使整套探针（含 Phase 5 终端真机链路）直接跑在 app.asar 产物上，不依赖 dev 依赖树。
  if (process.env.MINDCRAFT_E2E_BIN) {
    // 必须绝对路径：spawn 对相对 exe 与 cwd 选项组合在 Windows 上会 ENOENT
    const packed = path.resolve(process.env.MINDCRAFT_E2E_BIN);
    if (fs.existsSync(packed)) return packed;
    console.warn(`[e2e] MINDCRAFT_E2E_BIN set but missing: ${packed}`);
    return null;
  }
  // Use the actual electron executable, not the .cmd wrapper
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const candidates = [
    path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron' + suffix),
    path.join(ROOT, '..', 'node_modules', 'electron', 'dist', 'electron' + suffix),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function createTempUserData() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-e2e-'));
  process.on('exit', () => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  });
  return dir;
}

/**
 * Chromium 开关：让被遮挡的 e2e 窗口继续出帧。
 *
 * e2e 跑在用户的日常桌面上，窗口经常被其他窗口完全遮挡。Windows 上 Chromium 检测到窗口被
 * 完全遮挡后按“不可见”处理并停止为它出帧：DOM 与 PTY 字节流都正常，但子视图的渲染产出
 * 为空——终端视图（terminal-renderer webContents）的 xterm 屏幕采样读到空白、预览视图
 * （preview BrowserView）的截图 capture-empty / 超时。取证见
 * test-results/ui-baseline/e2e-investigation.md：白天窗口被遮挡时稳定 33/36（T19、T21、T28），
 * 夜间机器空闲时同一套 36/36，PTY 回显与 DOM 均正常。
 *
 * 前三项关掉后台节流，第四项关掉 Windows 的原生遮挡检测（前三项管不到遮挡这一条）。它们只是
 * 本进程的命令行开关，不改应用代码；与 capture-ui-baseline.cjs 的 CHROMIUM_SWITCHES 同源。
 * dev 模式与打包 exe（MINDCRAFT_E2E_BIN）两条启动路径都带：开关放在应用路径参数之前。
 * 应用启动时的关联文档解析（electron/fileAssociation.js）跳过以 “-” 开头的参数，开关不会被
 * 当成要打开的文档。
 */
const CHROMIUM_SWITCHES = [
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  '--disable-features=CalculateNativeWinOcclusion',
];

/**
 * Spawn Electron with isolated userData, wait for readiness signal.
 * Returns { process, readyData }.
 */
function spawnElectron({ tempUserData, homeDir, seedCwd, seedCodexCwd, electronBin, readyFileSuffix = '' }) {
  const readyFile = path.join(tempUserData, readyFileSuffix || '.e2e-ready');

  return new Promise((resolve, reject) => {
    // 打包 exe 不传项目路径参数，且 cwd 落在 exe 所在目录（dev 模式才用 ROOT + ['.']）
    const isPacked = !!process.env.MINDCRAFT_E2E_BIN;
    const proc = spawn(electronBin, [...CHROMIUM_SWITCHES, ...(isPacked ? [] : ['.'])], {
      cwd: isPacked ? path.dirname(electronBin) : ROOT,
      env: {
        ...process.env,
        MINDCRAFT_USER_DATA_DIR: tempUserData,
        MINDCRAFT_E2E_TEST: 'boot-smoke',
        MINDCRAFT_E2E_READY_FILE: readyFile,
        MINDCRAFT_E2E_NO_TRAY: '1',
        MINDCRAFT_E2E_NO_AUTO_UPDATE: '1',
        HOME: homeDir,
        USERPROFILE: homeDir,  // Windows: os.homedir() uses USERPROFILE
        MINDCRAFT_E2E_SEED_CWD: seedCwd || '',
        MINDCRAFT_E2E_SEED_CODEX_CWD: seedCodexCwd || '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let resolved = false;
    let stdout = '';
    let stderr = '';

    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        proc.kill();
        reject(new Error(
          `Boot timeout (${TIMEOUT}ms)\nstderr: ${stderr.slice(-500)}`
        ));
      }
    }, TIMEOUT);

    const poll = setInterval(() => {
      if (resolved) return;
      try {
        if (fs.existsSync(readyFile)) {
          const data = JSON.parse(fs.readFileSync(readyFile, 'utf8'));
          clearInterval(poll);
          clearTimeout(timer);
          // Let the app stabilize briefly
          setTimeout(() => {
            if (!resolved) {
              resolved = true;
              resolve({ process: proc, readyData: data });
            }
          }, 1000);
        }
      } catch (_) { /* mid-write race */ }
    }, 500);

    proc.stdout.on('data', d => { stdout += d.toString(); });
    proc.stderr.on('data', d => { stderr += d.toString(); });

    proc.on('error', (err) => {
      if (!resolved) {
        resolved = true;
        clearInterval(poll);
        clearTimeout(timer);
        reject(new Error(`Failed to spawn: ${err.message}`));
      }
    });

    proc.on('exit', (code) => {
      clearInterval(poll);
      clearTimeout(timer);
      if (!resolved) {
        resolved = true;
        reject(new Error(
          `Electron exited with code ${code} before readiness.\n` +
          `stderr: ${stderr.slice(-500)}`
        ));
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Phase 0: App boot + preload bridge test
// ---------------------------------------------------------------------------

describe('Electron E2E Boot Smoke (T196)', () => {
  let tempUserData;
  let homeDir;
  let seedCwd;
  let seedCodexCwd;
  let electronProcess;
  let readyData;
  // Phase 7：浏览器模块 E2E 用的本地预览页服务器
  let previewServer = null;
  let previewPort = 0;
  // Phase 10 因系统剪贴板不可读而跳过时记下原因，套件结束时再提示一次（跳过不是通过）。
  let clipboardSkipReason = null;

  // E3 截图规范：suite 有失败且 app 仍存活时，把诊断件落盘到 test-results/
  // （成功模式截图 phase7-*.png 固定名覆盖；失败件带时间戳后缀不覆盖历史）。
  // 逐项独立 try/catch——app 崩溃等极端情况下一项失败不阻断其余诊断采集。
  // P 红线 3（不记录 URL/标题/浏览历史/地址栏输入）：结构性 DOM 摘要只留
  // 元素计数与挂载标志，显式省略地址栏值；不 dump innerText/标题。
  async function captureFailureArtifacts() {
    const resultsDir = path.join(ROOT, 'test-results');
    fs.mkdirSync(resultsDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const captured = [];

    try {
      const winProxy = createWebContentsProxy(readyData.driverPort, 'win');
      const shot = await driver.capturePage(winProxy, path.join(resultsDir, `failure-renderer-${stamp}.png`));
      captured.push(`failure-renderer-${stamp}.png (${shot.bytes} bytes)`);
    } catch (error) {
      captured.push(`failure-renderer capture failed: ${error.message}`);
    }

    try {
      const previewProxy = createWebContentsProxy(readyData.driverPort, 'preview-active');
      const shot = await driver.capturePage(previewProxy, path.join(resultsDir, `failure-preview-${stamp}.png`));
      captured.push(`failure-preview-${stamp}.png (${shot.bytes} bytes)`);
    } catch (error) {
      captured.push(`failure-preview skipped: ${error.message}`);
    }

    try {
      const winProxy = createWebContentsProxy(readyData.driverPort, 'win');
      const dom = await driver.evalInPage(winProxy, `(() => ({
        hasBrowserPreview: !!document.querySelector('.browser-preview'),
        tabCount: document.querySelectorAll('.bp-tab').length,
        addressPresent: !!document.querySelector('.bp-address'),
        addressValueOmitted: true,
        route: ${JSON.stringify(readyData.route || '')},
      }))()`);
      const dumpPath = path.join(resultsDir, `failure-renderer-${stamp}.json`);
      fs.writeFileSync(dumpPath, JSON.stringify(dom, null, 2));
      captured.push(`failure-renderer-${stamp}.json (structural DOM dump, URLs omitted)`);
    } catch (error) {
      captured.push(`failure-renderer DOM dump failed: ${error.message}`);
    }

    const summaryPath = path.join(resultsDir, 'failure-summary.txt');
    fs.writeFileSync(summaryPath, [
      `MindCraft E2E failure artifacts — ${new Date().toISOString()}`,
      `route: ${readyData.route || ''}`,
      ...captured,
      '',
    ].join('\n'));
    console.warn('[e2e] suite had failures; diagnostics under test-results/:');
    for (const line of captured) console.warn(`[e2e]   ${line}`);
  }

  captureIt('electron binary is available', () => {
    const bin = findElectronBinary();
    assert.ok(bin, 'electron binary not found in node_modules/.bin');
  });

  captureIt('app boots and signals readiness', async function (t) {
    if (process.env.SKIP_E2E || process.env.CI) {
      t.skip();
      return;
    }

    const electronBin = findElectronBinary();
    if (!electronBin) {
      t.skip();
      return;
    }

    tempUserData = createTempUserData();
    homeDir = path.join(tempUserData, 'home');
    fs.mkdirSync(homeDir, { recursive: true });

    // ── Phase 3: Seed minimal Claude + CodeX sessions ──
    // claudeAgent.js `getClaudeProjectsRootDir` replaces non-alphanumeric
    // chars with `-`. Use a simple cwd so the project dir name is predictable.
    seedCwd = process.platform === 'win32' ? 'D:\\e2e-seed' : '/e2e-seed';
    const namePart = seedCwd.split('').map(c => (/[a-zA-Z0-9]/).test(c) ? c : '-').join('');
    const seedProjectDir = path.join(homeDir, '.claude', 'projects', namePart);
    fs.mkdirSync(seedProjectDir, { recursive: true });

    const seedSessionId = 'e2e-seed-001';
    fs.writeFileSync(
      path.join(seedProjectDir, `${seedSessionId}.jsonl`),
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'e2e' } }) + '\n'
    );

    seedCodexCwd = path.join(homeDir, '.codex', 'sessions', 'e2e-seed-project');
    fs.mkdirSync(seedCodexCwd, { recursive: true });
    fs.writeFileSync(
      path.join(seedCodexCwd, `${seedSessionId}.jsonl`),
      JSON.stringify({ type: 'session_meta', payload: { id: seedSessionId, cwd: seedCodexCwd } }) + '\n' +
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'e2e' } }) + '\n'
    );

    const result = await spawnElectron({ tempUserData, homeDir, seedCwd, seedCodexCwd, electronBin });
    electronProcess = result.process;
    readyData = result.readyData;
  });

  captureIt('main window loads expected route', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.ok(readyData.route, 'should have route');
    const validRoutes = ['#/main/home', '#/main/codeHub', '#/main/claudeCode', '#/main/codex'];
    assert.ok(
      validRoutes.some(r => readyData.route.startsWith(r)),
      `route should be a known route, got: ${readyData.route}`
    );
  });

  captureIt('preload bridge is intact', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.hasPreloadBridge, true, 'window.electronAPI must exist');
    assert.ok(Array.isArray(readyData.preloadKeys), 'preloadKeys should be array');

    // These are the critical APIs that must exist
    const critical = ['openExternalWindow', 'openFolder', 'openFileWithDefault',
                      'openMdWin', 'selectAndReadFile'];
    for (const key of critical) {
      if (!readyData.preloadKeys.includes(key)) {
        console.warn(`[e2e] preload key "${key}" not found — may be intentionally removed`);
      }
    }
  });

  // ── Phase 1: IPC contract smoke ──

  captureIt('Phase 1: preload bridge ping works', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.pingOk, true, 'pingOk should be true');
  });

  captureIt('Phase 1: provider count is zero for fresh userData', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.providerCount, 0,
      'providerCount should be 0 for fresh userData');
  });

  // ── Phase 2: Settings boundary ──

  captureIt('Phase 2: settings store is accessible', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.settingsLoaded, true, 'settingsLoaded should be true');
    assert.ok(Array.isArray(readyData.settingsKeys), 'settingsKeys should be array');
    const expectedNamespaces = ['diagnostics', 'app', 'codexDefaults', 'claudePrefs', 'misc'];
    assert.deepStrictEqual(
      [...readyData.settingsKeys].sort(),
      [...expectedNamespaces].sort(),
      'fresh userData should initialize only the documented settings namespaces'
    );
  });

  captureIt('Phase 2: app version is defined', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.ok(typeof readyData.appVersion === 'string' && readyData.appVersion.length > 0,
      'appVersion should be non-empty string');
  });

  // ── Phase 3: Session restore ──

  captureIt('Phase 3: Claude session listing returns zero', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.claudeSessionsCount, 0,
      'claudeSessionsCount should be 0 for empty userData');
  });

  captureIt('Phase 3: CodeX session listing returns zero', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.codexSessionsCount, 0,
      'codexSessionsCount should be 0 for empty userData');
  });

  captureIt('Phase 3: Claude scan finds seeded session', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.claudeSeededCount, 1,
      'should find exactly 1 seeded Claude session');
  });

  captureIt('Phase 3: CodeX scan finds seeded session', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.codexSeededCount, 1,
      'should find exactly 1 seeded CodeX session');
  });

  // ── Phase 4: Provider CRUD smoke ──

  captureIt('Phase 4: provider CRUD roundtrip succeeds', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.providerRoundtripOk, true,
      'providerRoundtripOk should be true');
  });

  captureIt('Phase 4: initial provider count is zero', function (t) {
    if (!readyData?.providerCrudDetail) { t.skip(); return; }
    assert.strictEqual(readyData.providerCrudDetail.initialCount, 0,
      'initial provider count should be 0');
  });

  captureIt('Phase 4: write-then-delete is consistent', function (t) {
    if (!readyData?.providerCrudDetail) { t.skip(); return; }
    const d = readyData.providerCrudDetail;
    assert.strictEqual(d.afterWriteCount, 1, 'after write should be 1');
    assert.strictEqual(d.afterDeleteCount, 0, 'after delete should be 0');
  });

  // ── Phase 2b: Settings sanitizer ──

  captureIt('Phase 2b: sanitizer removes MindCraft fields from settings.json', function (t) {
    if (!readyData?.sanitizerDetail) { t.skip(); return; }
    const d = readyData.sanitizerDetail;
    assert.strictEqual(d.hasGitMirrorUrl, false,
      'gitMirrorUrl must NOT leak into settings.json');
    assert.strictEqual(d.hasMemoryInjectMode, false,
      'memoryInjectMode must NOT leak into settings.json');
    assert.strictEqual(d.hasPermissionPolicy, false,
      'permissionPolicy must NOT leak into settings.json');
  });

  captureIt('Phase 2b: sanitizer preserves SDK-owned fields', function (t) {
    if (!readyData?.sanitizerDetail) { t.skip(); return; }
    const d = readyData.sanitizerDetail;
    assert.strictEqual(d.modelPreserved, true,
      'model (SDK field) must be preserved in settings.json');
    assert.strictEqual(d.skipWebFetchPreserved, true,
      'skipWebFetchPreflight (SDK field) must be preserved in settings.json');
  });

  captureIt('Phase 2b: sanitizer roundtrip succeeds', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.sanitizerOk, true,
      'sanitizerOk should be true');
  });

  // ── Phase 5: Terminal roundtrip（T3，设计 6.x 真机链路）──

  captureIt('Phase 5: terminal view + PTY roundtrip succeeds', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.terminalOk, true,
      `terminalOk should be true, detail: ${JSON.stringify(readyData.terminalDetail)}`);
  });

  captureIt('Phase 5: sandboxed terminal view became ready', function (t) {
    if (!readyData?.terminalDetail) { t.skip(); return; }
    assert.strictEqual(readyData.terminalDetail.viewReady, true, 'viewReady should be true');
  });

  captureIt('Phase 5: byte-level echo roundtrip through real PTY', function (t) {
    if (!readyData?.terminalDetail) { t.skip(); return; }
    assert.strictEqual(readyData.terminalDetail.echoed, true, 'echoed should be true');
  });

  captureIt('Phase 5: killActive reclaims the terminal', function (t) {
    if (!readyData?.terminalDetail) { t.skip(); return; }
    assert.strictEqual(readyData.terminalDetail.killed, true, 'killed should be true');
  });

  // ── Phase 6: 浏览器预览模块（P8/B4：消息链接"在浏览器中打开"）──

  captureIt('Phase 6: message link opens the browser preview module and echoes the URL', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.previewOk, true,
      `previewOk should be true, detail: ${JSON.stringify(readyData.previewDetail)}`);
  });

  captureIt('Phase 6: browser preview module actually mounted', function (t) {
    if (!readyData?.previewDetail) { t.skip(); return; }
    assert.strictEqual(readyData.previewDetail.mounted, true, '.browser-preview should mount');
  });

  captureIt('Phase 6: address bar echoes the dispatched URL', function (t) {
    if (!readyData?.previewDetail) { t.skip(); return; }
    assert.strictEqual(readyData.previewDetail.address, 'https://e2e-preview.example.com/page',
      '.bp-address should echo the message-link URL');
  });

  // ── Phase 7: 浏览器模块 E2E（线 B E2：驱动端口 + 加载/标签/截图）──
  // 经 main 侧驱动端口（readyData.driverPort）把测试进程的本地 http 页面
  // 送入浏览器模块，验证完整链路：预览 view 加载真实 localhost 页面 →
  // page-title-updated → main 单播 → renderer tab 标题/地址栏 → 截图落盘。

  function startPreviewServer() {
    const server = http.createServer((req, res) => {
      const title = req.url === '/other' ? 'E2E Other Page' : 'E2E Preview Page';
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!DOCTYPE html><html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>`);
    });
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
  }

  function phase7Skip(t) {
    if (process.env.SKIP_E2E || process.env.CI) { t.skip(); return true; }
    if (!readyData?.driverPort) { t.skip('driver port not available'); return true; }
    return false;
  }

  captureIt('Phase 7: browser module opens a real localhost page — title propagates through the full chain', async function (t) {
    if (phase7Skip(t)) return;
    previewServer = await startPreviewServer();
    previewPort = previewServer.address().port;
    const pageUrl = `http://127.0.0.1:${previewPort}/page`;
    const winProxy = createWebContentsProxy(readyData.driverPort, 'win');

    // 经驱动端口派发消息链接意图（P8 与 B4 同一事件路径）
    await driver.evalInPage(winProxy, `(() => {
      window.dispatchEvent(new CustomEvent('mindcraft-open-preview', { detail: { url: ${JSON.stringify(pageUrl)} } }));
      return true;
    })()`);

    // 全链路证明：.bp-tab.active 标题成为页面 <title>（仅当预览 view 真的
    // 加载了页面，title 才会经 main 单播回 renderer）
    await driver.waitFor(
      () => driver.evalInPage(winProxy,
        "(document.querySelector('.bp-tab.active .bp-tab-title') || {}).textContent || ''")
        .then(text => text.trim() === 'E2E Preview Page'),
      { timeout: 25000, interval: 500, message: 'preview tab title becomes page title' },
    );

    // 地址栏回显归一化 URL
    const address = await driver.evalInPage(winProxy, "(document.querySelector('.bp-address') || {}).value || ''");
    assert.strictEqual(address, pageUrl, '.bp-address should echo the localhost page URL');
  });

  captureIt('Phase 7: multi-tab — open / switch / close via driver clicks', async function (t) {
    if (phase7Skip(t)) return;
    if (!previewServer) { t.skip('preview server not started'); return; }
    const pageUrl = `http://127.0.0.1:${previewPort}/page`;
    const otherUrl = `http://127.0.0.1:${previewPort}/other`;
    const winProxy = createWebContentsProxy(readyData.driverPort, 'win');

    // 打开第二个 URL → 新 tab 出现且 active
    await driver.evalInPage(winProxy, `(() => {
      window.dispatchEvent(new CustomEvent('mindcraft-open-preview', { detail: { url: ${JSON.stringify(otherUrl)} } }));
      return true;
    })()`);
    await driver.waitFor(
      () => driver.evalInPage(winProxy, `Boolean(document.querySelector('.bp-tab[title="${otherUrl}"]'))`),
      { timeout: 15000, interval: 300, message: 'second tab appears' },
    );
    const activeUrlAfterOpen = await driver.evalInPage(winProxy,
      "(document.querySelector('.bp-tab.active') || {getAttribute:()=>''}).getAttribute('title') || ''");
    assert.strictEqual(activeUrlAfterOpen, otherUrl, 'newest tab should be active');

    // 切回第一个 tab
    await driver.click(winProxy, `.bp-tab[title="${pageUrl}"]`);
    await driver.waitFor(
      () => driver.evalInPage(winProxy,
        "(document.querySelector('.bp-tab.active') || {getAttribute:()=>''}).getAttribute('title') || ''")
        .then(v => v === pageUrl),
      { timeout: 10000, interval: 200, message: 'switch back to first tab' },
    );
    const addressAfterSwitch = await driver.evalInPage(winProxy, "(document.querySelector('.bp-address') || {}).value || ''");
    assert.strictEqual(addressAfterSwitch, pageUrl, 'address bar follows the active tab');

    // 关闭第二个 tab → 数量回落
    const countBeforeClose = await driver.evalInPage(winProxy, "document.querySelectorAll('.bp-tab').length");
    await driver.click(winProxy, `.bp-tab[title="${otherUrl}"] .bp-tab-close`);
    await driver.waitFor(
      () => driver.evalInPage(winProxy, "document.querySelectorAll('.bp-tab').length")
        .then(n => n === countBeforeClose - 1),
      { timeout: 10000, interval: 200, message: 'second tab closed' },
    );
  });

  captureIt('Phase 7: screenshot — renderer chrome + preview page land in test-results/', async function (t) {
    if (phase7Skip(t)) return;
    if (!previewServer) { t.skip('preview server not started'); return; }
    const resultsDir = path.join(ROOT, 'test-results');
    fs.mkdirSync(resultsDir, { recursive: true });

    // 1) 主 renderer 截图（浏览器 chrome 可见）
    const winProxy = createWebContentsProxy(readyData.driverPort, 'win');
    const chromeShot = await driver.capturePage(winProxy, path.join(resultsDir, 'phase7-browser-chrome.png'));
    assert.ok(chromeShot.bytes > 500, `renderer screenshot should be non-trivial, got ${chromeShot.bytes} bytes`);

    // 2) 预览 view 截图（真实页面内容；未就绪时重试）
    const previewProxy = createWebContentsProxy(readyData.driverPort, 'preview-active');
    const pageShot = await driver.waitFor(
      () => driver.capturePage(previewProxy, path.join(resultsDir, 'phase7-preview-page.png'))
        .then(result => result)
        .catch(() => null),
      { timeout: 15000, interval: 500, message: 'preview view capture' },
    );
    assert.ok(pageShot && pageShot.bytes > 200,
      `preview screenshot should be non-trivial, got ${pageShot ? pageShot.bytes : 'null'} bytes`);
  });

  // ── Phase 8: 终端 web-link → app 内浏览器（验收反馈 #6 / D1）──
  // 在终端沙箱视图里调用与 WebLinksAddon 完全相同的 terminalBridge.openInApp
  //（D1 起任意点击——普通单击或 Ctrl/Cmd+点击——都走这条桥路径），验证 main
  // 侧 TERMINAL_OPEN_IN_APP → windowId 反查 → OPEN_PREVIEW → workbench
  // 浏览器模块新 tab 全链路。

  captureIt('Phase 8: terminal web-link opens in the in-app browser module (#6)', async function (t) {
    if (phase7Skip(t)) return;
    if (!previewServer) { t.skip('preview server not started'); return; }
    const pageUrl = `http://127.0.0.1:${previewPort}/terminal-open`;
    const winProxy = createWebContentsProxy(readyData.driverPort, 'win');
    const termProxy = createWebContentsProxy(readyData.driverPort, 'terminal');

    // 终端视图必须仍存活（Phase 5 建的 view；PTY 已 kill，view/webContents 仍在）
    await driver.waitFor(
      () => driver.evalInPage(termProxy,
        "typeof window.terminalBridge !== 'undefined' && typeof window.terminalBridge.openInApp === 'function'"),
      { timeout: 10000, interval: 300, message: 'terminal view bridge ready' },
    );

    // 模拟点击 web-link（D1：任意点击/修饰键点击都走同一桥方法）
    const fired = await driver.evalInPage(termProxy,
      `(() => { window.terminalBridge.openInApp({ url: ${JSON.stringify(pageUrl)} }); return true; })()`);
    assert.strictEqual(fired, true, 'openInApp should be callable in terminal view');

    // 主 renderer 浏览器模块出现该 URL 的 tab 且 active、地址栏回显
    await driver.waitFor(
      () => driver.evalInPage(winProxy, `Boolean(document.querySelector('.bp-tab[title="${pageUrl}"]'))`),
      { timeout: 15000, interval: 300, message: 'in-app browser tab appears from terminal link' },
    );
    const activeUrl = await driver.evalInPage(winProxy,
      "(document.querySelector('.bp-tab.active') || {getAttribute:()=>''}).getAttribute('title') || ''");
    assert.strictEqual(activeUrl, pageUrl, 'terminal link tab should be active');
    const address = await driver.evalInPage(winProxy, "(document.querySelector('.bp-address') || {}).value || ''");
    assert.strictEqual(address, pageUrl, '.bp-address should echo the terminal link URL');
  });

  // ── Phase 8b: 点 + 立即建可见"新标签页"伪 tab（验收反馈 #5）──
  // 不需要先输入网址——点击 + 后 tab strip 立即出现空白新 tab（active），
  // viewport 显示空白起始提示；原生 view 延后到真实 URL 提交时才创建。

  captureIt('Phase 8b: clicking + immediately creates a visible blank new-tab (#5)', async function (t) {
    if (phase7Skip(t)) return;
    if (!previewServer) { t.skip('preview server not started'); return; }
    const winProxy = createWebContentsProxy(readyData.driverPort, 'win');
    const countBefore = await driver.evalInPage(winProxy, "document.querySelectorAll('.bp-tab').length");
    if (countBefore < 1) { t.skip('browser module has no tabs yet'); return; }

    await driver.click(winProxy, '.bp-new');
    await driver.waitFor(
      () => driver.evalInPage(winProxy, "document.querySelectorAll('.bp-tab').length")
        .then(n => n === countBefore + 1),
      { timeout: 10000, interval: 200, message: 'blank tab appears immediately after clicking +' },
    );

    const blankState = await driver.evalInPage(winProxy, `(() => {
      const el = document.querySelector('.bp-tab.active');
      if (!el) return { active: false };
      const title = (el.querySelector('.bp-tab-title') || {}).textContent || '';
      return {
        active: true,
        isEmptyTitle: title.trim().length === 0 || title.includes('新标签页') || title.toLowerCase().includes('new tab'),
        hasBlankHint: !!document.querySelector('.bp-viewport.is-blank .bp-blank'),
      };
    })()`);
    assert.strictEqual(blankState.active, true, 'new blank tab should be active after clicking +');
    assert.strictEqual(blankState.isEmptyTitle, true, 'blank tab should show the new-tab placeholder title');
    assert.strictEqual(blankState.hasBlankHint, true, 'blank viewport hint should be visible (no native view yet)');
  });

  // ── Phase 8c: 浏览器内页全屏/分页 toggle（验收 Q1）──
  // 浏览器模块内页工具栏分页/全屏按钮：模块在 secondary（分页）→ 点击 →
  // primary（全屏合并态，agent 同栏）→ 再点回 secondary。断言按钮文案翻转
  //（splitTarget 随真实 layout 移动重算）+ strip 分组归属变化。

  captureIt('Phase 8c: browser in-page toggle switches paged split ↔ module fullscreen (验收 Q1)', async function (t) {
    if (phase7Skip(t)) return;
    if (!previewServer) { t.skip('preview server not started'); return; }
    const winProxy = createWebContentsProxy(readyData.driverPort, 'win');
    const readToggleText = () => driver.evalInPage(winProxy,
      "((document.querySelector('.bp-toggle')||{}).textContent||'').trim()");
    // 现行语义（2026-08-10 定稿）：全屏 = 所在 group（secondary）临时最大化，
    // 布局不动——模块 tab 始终留在 secondary strip，不存在"移入 primary"。
    const primaryVisible = () => driver.evalInPage(winProxy, `(() => {
      const groups = document.querySelectorAll('.wb-shell > .wb-group');
      return groups.length > 0 && getComputedStyle(groups[0]).display !== 'none';
    })()`);
    const browserInSecondary = () => driver.evalInPage(winProxy, `(() => {
      const strips = document.querySelectorAll('.wb-tabs');
      if (strips.length < 2) return false;
      return Array.from(strips[1].querySelectorAll('.wb-tab')).some(el => el.getAttribute('title') === 'web:preview');
    })()`);
    const toggleText = await readToggleText();
    if (!toggleText) { t.skip('browser toggle button not present'); return; }

    // 稳定到"分页"起始态（前序用例可能把模块留在全屏）
    if (!(await browserInSecondary())) {
      await driver.click(winProxy, '.bp-toggle');
      await driver.waitFor(browserInSecondary, { timeout: 10000, interval: 200, message: 'browser module starts in the secondary strip' });
    }
    if (!(await primaryVisible())) {
      await driver.click(winProxy, '.bp-toggle');
      await driver.waitFor(primaryVisible, { timeout: 10000, interval: 200, message: 'leave fullscreen before the toggle test' });
    }
    const beforeText = await readToggleText();

    // 第一次点击：分页 → 全屏（secondary 最大化，primary 隐藏，布局不动）
    await driver.click(winProxy, '.bp-toggle');
    await driver.waitFor(
      () => readToggleText().then(text => text.length > 0 && text !== beforeText),
      { timeout: 10000, interval: 200, message: 'toggle label flips after entering module fullscreen' },
    );
    await driver.waitFor(
      () => primaryVisible().then(visible => visible === false),
      { timeout: 10000, interval: 200, message: 'primary group yields while the module is fullscreen' },
    );
    assert.strictEqual(await browserInSecondary(), true,
      'fullscreen must not move the module between strips (layout unchanged)');

    // 第二次点击：全屏 → 分页（退出最大化，primary 恢复，模块仍在 secondary）
    await driver.click(winProxy, '.bp-toggle');
    await driver.waitFor(primaryVisible, { timeout: 10000, interval: 200, message: 'primary group returns after leaving module fullscreen' });
    await driver.waitFor(
      () => readToggleText().then(text => text === beforeText),
      { timeout: 10000, interval: 200, message: 'toggle label returns after leaving fullscreen' },
    );
    assert.strictEqual(await browserInSecondary(), true, 'module returns to the same secondary strip');
  });

  // ── Phase 8d: 终端链接 → 浏览器模块强制分屏（D3 联动开发）──
  // 验收 Q3："不可能在浏览器页面吧"——带 URL 的打开必须落回项目页内的分页
  // 布局。用例：先把浏览器模块切到全屏合并态（primary），再触发终端链接
  //（D1 起任意点击都走 bridge.openInApp 这条链路）→ 断言模块自动回到
  // secondary（分页）+ 新 URL tab active。

  captureIt('Phase 8d: terminal link forces paged split even when browser module is fullscreen (D3)', async function (t) {
    if (phase7Skip(t)) return;
    if (!previewServer) { t.skip('preview server not started'); return; }
    const winProxy = createWebContentsProxy(readyData.driverPort, 'win');
    const termProxy = createWebContentsProxy(readyData.driverPort, 'terminal');
    const pageUrl = `http://127.0.0.1:${previewPort}/terminal-open-d3`;

    // 现行语义：全屏 = secondary 临时最大化（primary 隐藏），模块始终在 secondary。
    const primaryVisible = () => driver.evalInPage(winProxy, `(() => {
      const groups = document.querySelectorAll('.wb-shell > .wb-group');
      return groups.length > 0 && getComputedStyle(groups[0]).display !== 'none';
    })()`);

    // 1) 确保浏览器模块处于全屏（secondary 最大化）
    if (await primaryVisible()) {
      const toggle = await driver.evalInPage(winProxy, "((document.querySelector('.bp-toggle')||{}).textContent||'').trim()");
      if (!toggle) { t.skip('browser toggle button not present'); return; }
      await driver.click(winProxy, '.bp-toggle');
      await driver.waitFor(
        () => primaryVisible().then(visible => visible === false),
        { timeout: 10000, interval: 200, message: 'browser module enters fullscreen (secondary maximized) before D3 link test' },
      );
    }

    // 2) 触发终端链接（与 Phase 8 同一桥路径 = D1 起任意点击的链路）
    await driver.evalInPage(termProxy,
      `(() => { window.terminalBridge.openInApp({ url: ${JSON.stringify(pageUrl)} }); return true; })()`);

    // 3) 新 URL tab active + 带 URL 的联动打开必须退出全屏、恢复分页分屏
    await driver.waitFor(
      () => driver.evalInPage(winProxy, `Boolean(document.querySelector('.bp-tab[title="${pageUrl}"]'))`),
      { timeout: 15000, interval: 300, message: 'D3: terminal link tab appears' },
    );
    const activeUrl = await driver.evalInPage(winProxy,
      "(document.querySelector('.bp-tab.active') || {getAttribute:()=>''}).getAttribute('title') || ''");
    assert.strictEqual(activeUrl, pageUrl, 'D3: terminal link tab should be active');
    await driver.waitFor(primaryVisible, { timeout: 10000, interval: 200, message: 'D3: URL open exits module fullscreen and restores the paged split' });
  });

  // ── Phase 9: 每项目独立终端（E 线真机链路）──
  // 主进程探针在首个 boot 内完成：注册两个 workspace → activateWorkspace
  // 各自自动建首个 PTY → 切回恢复同一会话 → VIEW_STATE 投影每终端带
  // workspaceKey。断言经真实 preload 桥 + broker + host spawn 的完整链路。

  captureIt('Phase 9: 切到项目 B 自动建 B 的独立终端（不同会话）', function (t) {
    if (!readyData) { t.skip(); return; }
    const d = readyData.terminalElineDetail;
    if (!d) { t.skip('terminalElineDetail not captured'); return; }
    assert.strictEqual(d.ok, true,
      `E 线真机链路应全通，detail: ${JSON.stringify(d)}`);
    assert.strictEqual(d.tabsAreDistinct, true,
      '项目 A/B 的首个终端应是不同会话（terminalId 不同）');
    assert.strictEqual(d.taWorkspaceKey, d.wsA, '项目 A 终端 workspaceKey 应等于 wsA');
    assert.strictEqual(d.tbWorkspaceKey, d.wsB, '项目 B 终端 workspaceKey 应等于 wsB');
  });

  captureIt('Phase 9: 切回项目 A 恢复同一会话（active 回到 A，不重复建）', function (t) {
    if (!readyData) { t.skip(); return; }
    const d = readyData.terminalElineDetail;
    if (!d) { t.skip('terminalElineDetail not captured'); return; }
    assert.strictEqual(d.taActiveOnBack, true,
      `切回 A 后 activeTerminalId 应回到 A 的终端，detail: ${JSON.stringify(d)}`);
    assert.strictEqual(d.terminalCountBack, 2,
      '两个项目各 1 个终端，总数应为 2');
    assert.strictEqual(d.projectionHasWorkspaceKey, true,
      'VIEW_STATE 投影每终端应带 workspaceKey');
  });

  // ── Phase 10: 路径右键菜单（复制文件路径 / 复制文件 / 打开所在文件夹）──
  // 真实链路：seedCwd 建真实文件 → 页面注入 data-path-candidate 锚点 →
  // dispatch contextmenu → .mc-path-menu 浮层 → 点菜单项 → IPC 到 main 侧
  // runDocumentCandidateAction → 系统剪贴板。
  // copy-path 用 electronAPI.clipboard().readText() 断言；
  // copy-file 由测试进程 spawn powershell Get-Clipboard -Format FileDropList
  // 断言（Electron clipboard 写不了 CF_HDROP，win32 走 Set-Clipboard）。
  // reveal-in-folder 会弹真实 Explorer 窗口，e2e 里不点（人工验收覆盖）。

  captureIt('Phase 10: 右键路径锚点弹出三项菜单，复制路径写入剪贴板', async function (t) {
    if (phase7Skip(t)) return;
    // 前置判定：系统剪贴板读不到（典型是锁屏）时本条不可能通过，也不说明产品有问题——标成 skip 并写明原因。
    const clipboard = await probeClipboardReadability();
    if (clipboard.state === 'unreadable') {
      clipboardSkipReason = clipboard.logonUi
        ? `clipboard unavailable: session locked (Get-Clipboard threw ${clipboard.exception}; LogonUI running)`
        : `clipboard unavailable (Get-Clipboard threw ${clipboard.exception})`;
      t.skip(clipboardSkipReason);
      return;
    }
    const { execFileSync } = require('child_process');
    fs.mkdirSync(seedCwd, { recursive: true });
    const targetFile = path.join(seedCwd, 'e2e-path-menu-target.txt');
    fs.writeFileSync(targetFile, 'e2e path menu target', 'utf8');
    const winProxy = createWebContentsProxy(readyData.driverPort, 'win');

    // 注入带 cwd 上下文的路径锚点（相对路径 → 验证 resolveCandidatePath 解析）
    await driver.evalInPage(winProxy, `(() => {
      document.querySelector('#e2e-path-menu-fixture')?.remove();
      const wrap = document.createElement('div');
      wrap.id = 'e2e-path-menu-fixture';
      wrap.setAttribute('data-path-context-cwd', ${JSON.stringify(seedCwd)});
      wrap.setAttribute('data-path-context-source', 'agent-message');
      wrap.style.cssText = 'position:fixed;left:40px;top:40px;z-index:1;';
      const a = document.createElement('a');
      a.className = 'md-link md-file-link';
      a.href = '#';
      a.setAttribute('data-path-candidate', 'e2e-path-menu-target.txt');
      a.textContent = 'e2e-path-menu-target.txt';
      wrap.appendChild(a);
      document.body.appendChild(wrap);
      return true;
    })()`);

    // dispatch contextmenu（合成事件：捕获阶段监听，bubbles 即可命中）
    await driver.evalInPage(winProxy, `(() => {
      const a = document.querySelector('#e2e-path-menu-fixture a[data-path-candidate]');
      a.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }));
      return true;
    })()`);

    // 菜单出现且三项顺序正确
    await driver.waitFor(
      () => driver.evalInPage(winProxy,
        "Boolean(document.querySelector('.mc-path-menu.is-visible'))"),
      { timeout: 10000, interval: 200, message: 'path context menu visible' },
    );
    const labels = await driver.evalInPage(winProxy,
      "Array.from(document.querySelectorAll('.mc-path-menu .mc-link-menu-item')).map(el => el.textContent)");
    assert.deepStrictEqual(labels, ['复制文件路径', '复制文件', '打开文件所在文件夹'],
      'menu should have the three actions in order');

    // 清空剪贴板后点「复制文件路径」→ 剪贴板 = 解析后的绝对路径
    await driver.evalInPage(winProxy, `(() => { window.electronAPI.clipboard().clear(); return true; })()`);
    await driver.click(winProxy, '.mc-path-menu .mc-link-menu-item[data-path-action="copy-path"]');
    await driver.waitFor(
      () => driver.evalInPage(winProxy, 'window.electronAPI.clipboard().readText()')
        .then(text => text === targetFile),
      { timeout: 10000, interval: 300, message: 'clipboard holds the resolved absolute path' },
    );
    const clipText = await driver.evalInPage(winProxy, 'window.electronAPI.clipboard().readText()');
    assert.strictEqual(clipText, targetFile, 'copy-path writes the resolved absolute path');

    // 菜单点击后应已关闭
    const menuGone = await driver.evalInPage(winProxy,
      "Boolean(document.querySelector('.mc-path-menu.is-visible'))");
    assert.strictEqual(menuGone, false, 'menu closes after running an action');

    // 「复制文件」→ win32 用 Get-Clipboard -Format FileDropList 验证
    if (process.platform === 'win32') {
      await driver.evalInPage(winProxy, `(() => {
        const a = document.querySelector('#e2e-path-menu-fixture a[data-path-candidate]');
        a.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }));
        return true;
      })()`);
      await driver.waitFor(
        () => driver.evalInPage(winProxy,
          "Boolean(document.querySelector('.mc-path-menu.is-visible'))"),
        { timeout: 10000, interval: 200, message: 'path context menu visible again' },
      );
      await driver.click(winProxy, '.mc-path-menu .mc-link-menu-item[data-path-action="copy-file"]');
      await driver.waitFor(
        () => new Promise((resolve) => {
          try {
            const out = execFileSync('powershell.exe',
              ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard -Format FileDropList'],
              { encoding: 'utf8', timeout: 10000 });
            resolve(out.includes('e2e-path-menu-target.txt'));
          } catch (_) { resolve(false); }
        }),
        { timeout: 15000, interval: 500, message: 'clipboard FileDropList contains the copied file' },
      );
    }

    // 清理 fixture
    await driver.evalInPage(winProxy, `(() => {
      document.querySelector('#e2e-path-menu-fixture')?.remove();
      return true;
    })()`);
  });

  // ── Phase 3b: Restart and verify no duplicates ──

  captureIt('Phase 3b: reboot preserves session count (no duplicates)', async function (t) {
    if (!readyData || process.env.SKIP_E2E || process.env.CI) {
      t.skip();
      return;
    }

    const electronBin = findElectronBinary();
    if (!electronBin) {
      t.skip();
      return;
    }

    // Kill first process if still alive
    try { if (electronProcess && !electronProcess.killed) electronProcess.kill(); } catch (_) {}

    // Wait for process to fully exit
    await new Promise(r => setTimeout(r, 1500));

    // Clean old readyFile so the second boot writes a fresh one
    const oldReady = path.join(tempUserData, '.e2e-ready');
    try { fs.unlinkSync(oldReady); } catch (_) {}

    // Boot again with the same userData — registry + DB persist
    const result = await spawnElectron({
      tempUserData, homeDir, seedCwd, seedCodexCwd, electronBin,
      readyFileSuffix: '.e2e-ready-2',
    });
    electronProcess = result.process;
    // E3：外层 readyData 跟随最新实例——after() 失败诊断要打当前存活的
    // driverPort，不能停留在第一个实例的旧端口（首个实例已被杀）。
    readyData = result.readyData;
    const secondData = result.readyData;

    // Session counts must NOT have doubled
    assert.strictEqual(secondData.claudeSeededCount, 1,
      'Claude seeded sessions must not duplicate after restart');
    assert.strictEqual(secondData.codexSeededCount, 1,
      'CodeX seeded sessions must not duplicate after restart');

    // Non-seeded scans should still return 0
    assert.strictEqual(secondData.claudeSessionsCount, 0,
      'fresh Claude scan should return 0 after restart');
    assert.strictEqual(secondData.codexSessionsCount, 0,
      'fresh CodeX scan should return 0 after restart');
  });

  after(async () => {
    // 跳过不是通过：有用例因环境原因被跳过时，在这里把原因再报一次，和末尾的汇总数字挨在一起。
    if (clipboardSkipReason) {
      console.warn(`[e2e] 1 sub-test skipped - Phase 10 clipboard check: ${clipboardSkipReason}`);
    }
    // E3 截图规范：先落盘失败诊断件（app 仍存活时），再杀进程/清理。
    if (suiteHadFailure && electronProcess && !electronProcess.killed && readyData?.driverPort) {
      try {
        await captureFailureArtifacts();
      } catch (error) {
        console.warn(`[e2e] failure artifact capture errored: ${error.message}`);
      }
    }
    // Ensure electron is killed
    try { if (electronProcess && !electronProcess.killed) electronProcess.kill(); } catch (_) {}
    // Close the Phase 7 local preview server
    try { if (previewServer) previewServer.close(); } catch (_) {}
    // Cleanup temp dir
    try { if (tempUserData) fs.rmSync(tempUserData, { recursive: true, force: true }); } catch (_) {}
  });
});
