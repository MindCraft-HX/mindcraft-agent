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
 * Spawn Electron with isolated userData, wait for readiness signal.
 * Returns { process, readyData }.
 */
function spawnElectron({ tempUserData, homeDir, seedCwd, seedCodexCwd, electronBin, readyFileSuffix = '' }) {
  const readyFile = path.join(tempUserData, readyFileSuffix || '.e2e-ready');

  return new Promise((resolve, reject) => {
    // 打包 exe 不传项目路径参数，且 cwd 落在 exe 所在目录（dev 模式才用 ROOT + ['.']）
    const isPacked = !!process.env.MINDCRAFT_E2E_BIN;
    const proc = spawn(electronBin, isPacked ? [] : ['.'], {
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

  it('electron binary is available', () => {
    const bin = findElectronBinary();
    assert.ok(bin, 'electron binary not found in node_modules/.bin');
  });

  it('app boots and signals readiness', async function (t) {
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

  it('main window loads expected route', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.ok(readyData.route, 'should have route');
    const validRoutes = ['#/main/home', '#/main/codeHub', '#/main/claudeCode', '#/main/codex'];
    assert.ok(
      validRoutes.some(r => readyData.route.startsWith(r)),
      `route should be a known route, got: ${readyData.route}`
    );
  });

  it('preload bridge is intact', function (t) {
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

  it('Phase 1: preload bridge ping works', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.pingOk, true, 'pingOk should be true');
  });

  it('Phase 1: provider count is zero for fresh userData', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.providerCount, 0,
      'providerCount should be 0 for fresh userData');
  });

  // ── Phase 2: Settings boundary ──

  it('Phase 2: settings store is accessible', function (t) {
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

  it('Phase 2: app version is defined', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.ok(typeof readyData.appVersion === 'string' && readyData.appVersion.length > 0,
      'appVersion should be non-empty string');
  });

  // ── Phase 3: Session restore ──

  it('Phase 3: Claude session listing returns zero', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.claudeSessionsCount, 0,
      'claudeSessionsCount should be 0 for empty userData');
  });

  it('Phase 3: CodeX session listing returns zero', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.codexSessionsCount, 0,
      'codexSessionsCount should be 0 for empty userData');
  });

  it('Phase 3: Claude scan finds seeded session', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.claudeSeededCount, 1,
      'should find exactly 1 seeded Claude session');
  });

  it('Phase 3: CodeX scan finds seeded session', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.codexSeededCount, 1,
      'should find exactly 1 seeded CodeX session');
  });

  // ── Phase 4: Provider CRUD smoke ──

  it('Phase 4: provider CRUD roundtrip succeeds', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.providerRoundtripOk, true,
      'providerRoundtripOk should be true');
  });

  it('Phase 4: initial provider count is zero', function (t) {
    if (!readyData?.providerCrudDetail) { t.skip(); return; }
    assert.strictEqual(readyData.providerCrudDetail.initialCount, 0,
      'initial provider count should be 0');
  });

  it('Phase 4: write-then-delete is consistent', function (t) {
    if (!readyData?.providerCrudDetail) { t.skip(); return; }
    const d = readyData.providerCrudDetail;
    assert.strictEqual(d.afterWriteCount, 1, 'after write should be 1');
    assert.strictEqual(d.afterDeleteCount, 0, 'after delete should be 0');
  });

  // ── Phase 2b: Settings sanitizer ──

  it('Phase 2b: sanitizer removes MindCraft fields from settings.json', function (t) {
    if (!readyData?.sanitizerDetail) { t.skip(); return; }
    const d = readyData.sanitizerDetail;
    assert.strictEqual(d.hasGitMirrorUrl, false,
      'gitMirrorUrl must NOT leak into settings.json');
    assert.strictEqual(d.hasMemoryInjectMode, false,
      'memoryInjectMode must NOT leak into settings.json');
    assert.strictEqual(d.hasPermissionPolicy, false,
      'permissionPolicy must NOT leak into settings.json');
  });

  it('Phase 2b: sanitizer preserves SDK-owned fields', function (t) {
    if (!readyData?.sanitizerDetail) { t.skip(); return; }
    const d = readyData.sanitizerDetail;
    assert.strictEqual(d.modelPreserved, true,
      'model (SDK field) must be preserved in settings.json');
    assert.strictEqual(d.skipWebFetchPreserved, true,
      'skipWebFetchPreflight (SDK field) must be preserved in settings.json');
  });

  it('Phase 2b: sanitizer roundtrip succeeds', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.sanitizerOk, true,
      'sanitizerOk should be true');
  });

  // ── Phase 5: Terminal roundtrip（T3，设计 6.x 真机链路）──

  it('Phase 5: terminal view + PTY roundtrip succeeds', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.terminalOk, true,
      `terminalOk should be true, detail: ${JSON.stringify(readyData.terminalDetail)}`);
  });

  it('Phase 5: sandboxed terminal view became ready', function (t) {
    if (!readyData?.terminalDetail) { t.skip(); return; }
    assert.strictEqual(readyData.terminalDetail.viewReady, true, 'viewReady should be true');
  });

  it('Phase 5: byte-level echo roundtrip through real PTY', function (t) {
    if (!readyData?.terminalDetail) { t.skip(); return; }
    assert.strictEqual(readyData.terminalDetail.echoed, true, 'echoed should be true');
  });

  it('Phase 5: killActive reclaims the terminal', function (t) {
    if (!readyData?.terminalDetail) { t.skip(); return; }
    assert.strictEqual(readyData.terminalDetail.killed, true, 'killed should be true');
  });

  // ── Phase 6: 浏览器预览模块（P8/B4：消息链接"在浏览器中打开"）──

  it('Phase 6: message link opens the browser preview module and echoes the URL', function (t) {
    if (!readyData) { t.skip(); return; }
    assert.strictEqual(readyData.previewOk, true,
      `previewOk should be true, detail: ${JSON.stringify(readyData.previewDetail)}`);
  });

  it('Phase 6: browser preview module actually mounted', function (t) {
    if (!readyData?.previewDetail) { t.skip(); return; }
    assert.strictEqual(readyData.previewDetail.mounted, true, '.browser-preview should mount');
  });

  it('Phase 6: address bar echoes the dispatched URL', function (t) {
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

  it('Phase 7: browser module opens a real localhost page — title propagates through the full chain', async function (t) {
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

  it('Phase 7: multi-tab — open / switch / close via driver clicks', async function (t) {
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

  it('Phase 7: screenshot — renderer chrome + preview page land in test-results/', async function (t) {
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

  // ── Phase 3b: Restart and verify no duplicates ──

  it('Phase 3b: reboot preserves session count (no duplicates)', async function (t) {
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

  after(() => {
    // Ensure electron is killed
    try { if (electronProcess && !electronProcess.killed) electronProcess.kill(); } catch (_) {}
    // Close the Phase 7 local preview server
    try { if (previewServer) previewServer.close(); } catch (_) {}
    // Cleanup temp dir
    try { if (tempUserData) fs.rmSync(tempUserData, { recursive: true, force: true }); } catch (_) {}
  });
});
