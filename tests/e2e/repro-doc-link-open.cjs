'use strict';

/**
 * 一次性复现脚本（非测试套件）：模拟"点击对话中的文件链接"全链路。
 *
 * 链路：renderer 调 openDocumentCandidate（与 render.js 点击处理器同一入参）
 *   → main resolveCandidatePath → openMdInMain → MD_CONTENT + OPEN_MD_VIEWER
 *   → Workbench 打开 document:home 分页 + mdViewer 内打开对应文档 tab。
 *
 * 用法：node tests/e2e/repro-doc-link-open.cjs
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

async function main() {
  const electronBin = findElectronBinary();
  if (!electronBin) throw new Error('electron binary not found');

  // 造一个带文档的临时"项目"目录
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-doclink-'));
  fs.mkdirSync(path.join(projectDir, 'docs', 'dev'), { recursive: true });
  const docName = 'test-link-target.md';
  fs.writeFileSync(path.join(projectDir, 'docs', 'dev', docName), '# E2E 链接打开目标\n\nhello\n');

  const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-e2e-'));
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-e2e-home-'));
  const readyFile = path.join(tempUserData, '.e2e-ready');

  const proc = spawn(electronBin, ['.'], {
    cwd: ROOT,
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

  // 等就绪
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

  console.log('[repro] booted, driverPort =', readyData.driverPort);
  const winProxy = createWebContentsProxy(readyData.driverPort, 'win');

  const evalJs = (expr) => driver.evalInPage(winProxy, expr);

  // 初始状态
  console.log('[repro] initial doc module present:',
    await evalJs("Boolean(document.querySelector('.doc-viewer'))"));

  // 模拟点击文件链接（与 render.js openPathCandidateFromElement 同一调用）
  const clickResult = await evalJs(`(async () => {
    return await window.electronAPI?.openDocumentCandidate?.({
      rawText: 'docs/dev/${docName}',
      workspaceRoot: ${JSON.stringify(projectDir)},
      cwd: ${JSON.stringify(projectDir)},
      source: 'agent-message',
    })
  })()`);
  console.log('[repro] openDocumentCandidate result:', JSON.stringify(clickResult));

  // 等待文档模块出现
  await driver.waitFor(
    () => evalJs("Boolean(document.querySelector('.doc-viewer'))"),
    { timeout: 15000, interval: 400, message: 'doc module mounts' },
  );
  console.log('[repro] doc module mounted: true');

  // 关键断言：对应文档 tab 是否出现并激活
  try {
    await driver.waitFor(
      () => evalJs(`[...document.querySelectorAll('.doc-tab .doc-tab-text')].map(el => el.textContent)`)
        .then(names => names.includes(docName)),
      { timeout: 8000, interval: 300, message: 'doc tab appears' },
    );
    console.log('[repro] doc tab appeared: true');
  } catch (e) {
    const names = await evalJs(`[...document.querySelectorAll('.doc-tab .doc-tab-text')].map(el => el.textContent)`);
    console.log('[repro] doc tab appeared: FALSE, tabs =', JSON.stringify(names));
  }

  const activeName = await evalJs(
    "(document.querySelector('.doc-tab[aria-selected=\"true\"] .doc-tab-text') || {}).textContent || ''");
  console.log('[repro] active doc tab:', JSON.stringify(activeName));

  // ── 场景 2（用户实测场景）：文档模块已打开、已有活动文档时再点第二个链接 ──
  const docName2 = 'second-link-target.md';
  fs.writeFileSync(path.join(projectDir, 'docs', 'dev', docName2), '# 第二个文档\n\nworld\n');
  const click2 = await evalJs(`(async () => {
    return await window.electronAPI?.openDocumentCandidate?.({
      rawText: 'docs/dev/${docName2}',
      workspaceRoot: ${JSON.stringify(projectDir)},
      cwd: ${JSON.stringify(projectDir)},
      source: 'agent-message',
    })
  })()`);
  console.log('[repro] second openDocumentCandidate result:', JSON.stringify(click2));

  try {
    await driver.waitFor(
      () => evalJs(`[...document.querySelectorAll('.doc-tab .doc-tab-text')].map(el => el.textContent)`)
        .then(names => names.includes(docName2)),
      { timeout: 8000, interval: 300, message: 'second doc tab appears' },
    );
    console.log('[repro] second doc tab appeared: true');
  } catch (e) {
    const names = await evalJs(`[...document.querySelectorAll('.doc-tab .doc-tab-text')].map(el => el.textContent)`);
    console.log('[repro] second doc tab appeared: FALSE, tabs =', JSON.stringify(names));
  }
  const activeName2 = await evalJs(
    "(document.querySelector('.doc-tab[aria-selected=\"true\"] .doc-tab-text') || {}).textContent || ''");
  console.log('[repro] active doc tab after second click:', JSON.stringify(activeName2));

  // 页面 console 里有没有报错
  const errors = await evalJs('(window.__e2eConsoleErrors || []).slice(-10)');
  console.log('[repro] console errors:', JSON.stringify(errors));

  // ── 场景 3：真实 DOM 点击链路（render.js 全局 click 委托 + isTrusted 守卫）──
  const docName3 = 'third-click-target.md';
  fs.writeFileSync(path.join(projectDir, 'docs', 'dev', docName3), '# 第三个文档\n\nclick\n');
  await evalJs(`(() => {
    const box = document.createElement('div')
    box.id = 'repro-click-box'
    box.setAttribute('data-path-context-cwd', ${JSON.stringify(projectDir)})
    box.setAttribute('data-path-context-workspace-root', ${JSON.stringify(projectDir)})
    box.setAttribute('data-path-context-source', 'agent-message')
    box.innerHTML = '<a id="repro-click-link" class="md-link md-file-link" href="#" data-path-candidate="docs/dev/${docName3}" style="position:fixed;left:8px;top:8px;z-index:99999;background:#222;color:#fff;padding:6px;">${docName3}</a>'
    document.body.appendChild(box)
    return true
  })()`);
  await driver.click(winProxy, '#repro-click-link', { coordinates: true });
  try {
    await driver.waitFor(
      () => evalJs(`[...document.querySelectorAll('.doc-tab .doc-tab-text')].map(el => el.textContent)`)
        .then(names => names.includes(docName3)),
      { timeout: 8000, interval: 300, message: 'third doc tab appears after real click' },
    );
    console.log('[repro] real-click doc tab appeared: true');
  } catch (e) {
    const names = await evalJs(`[...document.querySelectorAll('.doc-tab .doc-tab-text')].map(el => el.textContent)`);
    console.log('[repro] real-click doc tab appeared: FALSE, tabs =', JSON.stringify(names));
    // 诊断：点击后是否弹了 toast / 是否有 pathCandidateBound
    console.log('[repro] __mindcraftPathCandidateBound =', await evalJs('String(window.__mindcraftPathCandidateBound)'));
    const toast = await evalJs(`[...document.querySelectorAll('.el-message')].map(el => el.textContent).slice(-3)`);
    console.log('[repro] toasts:', JSON.stringify(toast));
  }
  const activeName3 = await evalJs(
    "(document.querySelector('.doc-tab[aria-selected=\"true\"] .doc-tab-text') || {}).textContent || ''");
  console.log('[repro] active doc tab after real click:', JSON.stringify(activeName3));
  await evalJs("document.getElementById('repro-click-box')?.remove(), true");

  cleanup();
  process.exit(0);
}

main().catch(err => { console.error('[repro] FAILED:', err.message); process.exit(1); });
