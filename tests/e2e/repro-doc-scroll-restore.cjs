'use strict';

/**
 * 一次性复现脚本：文档分页关闭再打开后滚动位置是否恢复。
 * 用户反馈："分页窗口再打开时，虽然 tab 还存在，但原来的位置就没了，直接置顶了"。
 *
 * 用法：
 *   node tests/e2e/repro-doc-scroll-restore.cjs
 *   MINDCRAFT_E2E_BIN=<打包exe> node tests/e2e/repro-doc-scroll-restore.cjs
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
  if (process.env.MINDCRAFT_E2E_BIN) {
    const packed = path.resolve(process.env.MINDCRAFT_E2E_BIN);
    if (fs.existsSync(packed)) return packed;
    throw new Error(`MINDCRAFT_E2E_BIN set but missing: ${packed}`);
  }
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const c = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron' + suffix);
  if (!fs.existsSync(c)) throw new Error('electron binary not found');
  return c;
}

async function main() {
  const electronBin = findElectronBinary();
  const isPacked = Boolean(process.env.MINDCRAFT_E2E_BIN);

  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-scroll-'));
  const devDir = path.join(projectDir, 'docs', 'dev');
  fs.mkdirSync(devDir, { recursive: true });
  const lines = [];
  for (let b = 0; b < 60; b += 1) {
    lines.push(`## Section ${b}`, '', `Para ${b}a body text.`, '', `Para ${b}b body text.`, '');
  }
  fs.writeFileSync(path.join(devDir, 'target.md'), lines.join('\n') + '\n');
  // code 文件：走 CM 编辑器分支（scrollOwner='code-viewer'）
  const jsLines = [];
  for (let i = 1; i <= 800; i += 1) jsLines.push(`// code line ${i} padding for editor scroll`);
  fs.writeFileSync(path.join(devDir, 'target.js'), jsLines.join('\n') + '\n');

  const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-e2e-'));
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-e2e-home-'));
  const readyFile = path.join(tempUserData, '.e2e-ready');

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
      USERPROFILE: homeDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  proc.stderr.on('data', d => { stderr += d.toString(); });

  const cleanup = () => {
    try { proc.kill(); } catch (_) {}
    for (const dir of [projectDir, tempUserData, homeDir]) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
  };
  process.on('exit', cleanup);

  const readyData = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`boot timeout\n${stderr.slice(-500)}`)), TIMEOUT);
    const poll = setInterval(() => {
      try {
        if (fs.existsSync(readyFile)) {
          clearInterval(poll); clearTimeout(timer);
          setTimeout(() => resolve(JSON.parse(fs.readFileSync(readyFile, 'utf8'))), 1500);
        }
      } catch (_) {}
    }, 400);
    proc.on('exit', code => { clearInterval(poll); clearTimeout(timer); reject(new Error(`exit ${code}\n${stderr.slice(-500)}`)); });
  });

  console.log('[scroll-restore] booted, driverPort =', readyData.driverPort);
  const winProxy = createWebContentsProxy(readyData.driverPort, 'win');
  const evalJs = (expr) => driver.evalInPage(winProxy, expr);

  const openCandidate = (rawText) => evalJs(`(async () => {
    return await window.electronAPI?.openDocumentCandidate?.({
      rawText: ${JSON.stringify(rawText)},
      workspaceRoot: ${JSON.stringify(projectDir)},
      cwd: ${JSON.stringify(projectDir)},
      source: 'agent-message',
    })
  })()`);

  // 打开文档
  console.log('[scroll-restore] open:', JSON.stringify((await openCandidate('docs/dev/target.md')).ok));
  await driver.waitFor(
    () => evalJs("Boolean(document.querySelector('.doc-body'))"),
    { timeout: 15000, interval: 400, message: 'doc body mounts' },
  );
  // 等渲染有足够内容
  await driver.waitFor(
    () => evalJs("(document.querySelector('.doc-body') || { scrollHeight: 0 }).scrollHeight > 600"),
    { timeout: 8000, interval: 300, message: 'doc has scrollable content' },
  );

  // 滚到中部
  await evalJs(`(() => {
    const body = document.querySelector('.doc-body')
    body.scrollTop = Math.floor(body.scrollHeight / 2)
    body.dispatchEvent(new Event('scroll'))
    return body.scrollTop
  })()`);
  await new Promise(r => setTimeout(r, 600));
  const beforeTop = await evalJs("(document.querySelector('.doc-body') || { scrollTop: -1 }).scrollTop");
  console.log('[scroll-restore] scrolled to:', beforeTop);

  // 关闭文档分页（document:home 的 wb-tab-close）
  // 诊断：关闭前先看持久化快照
  await new Promise(r => setTimeout(r, 800));
  const savedBefore = await evalJs(`(async () => {
    const s = await window.electronAPI?.getSetting?.('openDocTabs')
    return { scrollTops: s?.scrollTops, activeTabId: s?.activeTabId, tabs: (s?.tabs || []).map(t => ({ id: t.id, name: t.name })) }
  })()`);
  console.log('[scroll-restore] persisted before close:', JSON.stringify(savedBefore));
  const closed = await evalJs(`(() => {
    const tabs = [...document.querySelectorAll('.wb-tab')]
    const docTab = tabs.find(t => (t.title || '').includes('document:home'))
    if (!docTab) return 'no-doc-tab: ' + tabs.map(t => t.title).join(',')
    const btn = docTab.querySelector('.wb-tab-close')
    if (!btn) return 'no-close-btn'
    btn.click()
    return 'clicked'
  })()`);
  console.log('[scroll-restore] close doc paged tab:', closed);
  await new Promise(r => setTimeout(r, 1200));

  // 重开：再点同一文件（agent 链路重开文档模块）
  console.log('[scroll-restore] reopen:', JSON.stringify((await openCandidate('docs/dev/target.md')).ok));
  await driver.waitFor(
    () => evalJs("Boolean(document.querySelector('.doc-body'))"),
    { timeout: 15000, interval: 400, message: 'doc body remounts' },
  );
  await driver.waitFor(
    () => evalJs("(document.querySelector('.doc-body') || { scrollHeight: 0 }).scrollHeight > 600"),
    { timeout: 8000, interval: 300, message: 'doc content reloads' },
  );
  await new Promise(r => setTimeout(r, 1500));
  const savedAfter = await evalJs(`(async () => {
    const s = await window.electronAPI?.getSetting?.('openDocTabs')
    return { scrollTops: s?.scrollTops, activeTabId: s?.activeTabId }
  })()`);
  console.log('[scroll-restore] persisted after reopen:', JSON.stringify(savedAfter));
  const afterTop = await evalJs("(document.querySelector('.doc-body') || { scrollTop: -1 }).scrollTop");
  const activeTab = await evalJs("(document.querySelector('.doc-tab[aria-selected=\"true\"] .doc-tab-text') || {}).textContent || ''");
  console.log(`[scroll-restore] after reopen scrollTop=${afterTop} (before=${beforeTop}) activeTab=${JSON.stringify(activeTab)}`);
  const restored = typeof afterTop === 'number' && typeof beforeTop === 'number'
    && Math.abs(afterTop - beforeTop) < 80;
  console.log(`[scroll-restore] scene1(md) ${restored ? 'PASS' : 'FAIL'} scroll restored`);

  // ── 场景 2（探针）：code 文件 CM 编辑器滚动，隐藏分页重开后恢复 ──
  console.log('[scroll-restore] open js:', JSON.stringify((await openCandidate('docs/dev/target.js')).ok));
  await driver.waitFor(
    () => evalJs("Boolean(document.querySelector('.cm-scroller'))"),
    { timeout: 15000, interval: 400, message: 'CM editor mounts' },
  );
  await driver.waitFor(
    () => evalJs("(document.querySelector('.cm-scroller') || { scrollHeight: 0 }).scrollHeight > 600"),
    { timeout: 8000, interval: 300, message: 'CM has scrollable content' },
  );
  // 程序化滚动会触发原生 scroll 事件（滚动监听直接记录），不用合成事件——
  // 合成 scroll 会诱发 CM 光标锚定把宿主滚回顶，读数失真
  await evalJs(`(() => {
    const host = document.querySelector('.cm-editor-host')
    host.scrollTop = Math.floor(host.scrollHeight / 2)
    return true
  })()`);
  await new Promise(r => setTimeout(r, 800));
  const jsBeforeTop = await evalJs("(document.querySelector('.cm-editor-host') || { scrollTop: -1 }).scrollTop");
  const closed2 = await evalJs(`(() => {
    const tabs = [...document.querySelectorAll('.wb-tab')]
    const docTab = tabs.find(t => (t.title || '').includes('document:home'))
    const btn = docTab && docTab.querySelector('.wb-tab-close')
    if (!btn) return 'no-close-btn'
    btn.click()
    return 'clicked'
  })()`);
  console.log('[scroll-restore] close doc paged tab again:', closed2, 'jsBefore=', jsBeforeTop);
  await new Promise(r => setTimeout(r, 1200));
  console.log('[scroll-restore] reopen js:', JSON.stringify((await openCandidate('docs/dev/target.js')).ok));
  await driver.waitFor(
    () => evalJs("Boolean(document.querySelector('.cm-scroller'))"),
    { timeout: 15000, interval: 400, message: 'CM editor remounts' },
  );
  await new Promise(r => setTimeout(r, 1500));
  const jsAfterTop = await evalJs("(document.querySelector('.cm-editor-host') || { scrollTop: -1 }).scrollTop");
  // 真实滚动容器是 .cm-editor-host；同时验证 CM 视口跟着重渲染到滚动区域
  const jsViewport = await evalJs(`(() => {
    const host = document.querySelector('.cm-editor-host')
    if (!host) return { err: 'no host' }
    const lines = [...host.querySelectorAll('.cm-line')]
    const mid = lines.filter(l => /code line (4[0-9][0-9])/.test(l.textContent)).length
    return { rendered: lines.length, midRegionLines: mid, firstText: (lines[0] && lines[0].textContent || '').slice(0, 40) }
  })()`);
  console.log(`[scroll-restore] scene2(code) after reopen hostScrollTop=${jsAfterTop} (before=${jsBeforeTop}) viewport=${JSON.stringify(jsViewport)}`);
  const jsRestored = typeof jsAfterTop === 'number' && typeof jsBeforeTop === 'number' && jsBeforeTop > 200
    && Math.abs(jsAfterTop - jsBeforeTop) < 80
    && jsViewport && jsViewport.midRegionLines > 0;
  console.log(`[scroll-restore] scene2(code) ${jsRestored ? 'PASS' : 'FAIL'} scroll restored`);

  const errors = await evalJs('(window.__e2eConsoleErrors || []).slice(-10)');
  console.log('[scroll-restore] console errors:', JSON.stringify(errors));

  cleanup();
  process.exit(restored && jsRestored ? 0 : 1);
}

main().catch(err => { console.error('[scroll-restore] FAILED:', err.message); process.exit(1); });
