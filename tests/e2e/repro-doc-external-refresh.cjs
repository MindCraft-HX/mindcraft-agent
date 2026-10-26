'use strict';

/**
 * 一次性复现脚本（任务 #24）：外部工具修改 md 文档后，文档页预览是否自动刷新。
 * 用户反馈："用 ai 或者第三方工具改完 md 文档之类的，在文档页不会自动刷新"。
 *
 * 链路：fs.watch（documentWatchManager）→ DOCUMENT_CHANGED → renderer
 *   handleDocumentChanged → controller.refreshForExternalChange
 *   → tabReloadRevisions++ → reloadRevision → viewer 重建。
 *
 * 用法：
 *   node tests/e2e/repro-doc-external-refresh.cjs
 *   MINDCRAFT_E2E_BIN=<打包exe> node tests/e2e/repro-doc-external-refresh.cjs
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

  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-refresh-'));
  const devDir = path.join(projectDir, 'docs', 'dev');
  fs.mkdirSync(devDir, { recursive: true });
  const mdPath = path.join(devDir, 'target.md');
  fs.writeFileSync(mdPath, '# Title\n\nMARKER-OLD-BEFORE-EDIT body paragraph.\n\nTail line.\n');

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

  console.log('[ext-refresh] booted, driverPort =', readyData.driverPort);
  const winProxy = createWebContentsProxy(readyData.driverPort, 'win');
  const evalJs = (expr) => driver.evalInPage(winProxy, expr);

  // 页面侧探针：记录 DOCUMENT_CHANGED 事件（preload onDocumentChanged 允许多订阅者）
  await evalJs(`(() => {
    window.__docChangedEvents = []
    try {
      window.electronAPI?.onDocumentChanged?.(payload => {
        (window.__docChangedEvents ||= []).push({
          key: payload?.canonicalDocumentKey || '',
          reason: payload?.reason || '',
          hasIdentity: Boolean(payload?.identity),
        })
      })
      return 'probe-installed'
    } catch (e) { return 'probe-failed: ' + e.message }
  })()`);

  const openCandidate = (rawText) => evalJs(`(async () => {
    return await window.electronAPI?.openDocumentCandidate?.({
      rawText: ${JSON.stringify(rawText)},
      workspaceRoot: ${JSON.stringify(projectDir)},
      cwd: ${JSON.stringify(projectDir)},
      source: 'agent-message',
    })
  })()`);

  // 打开文档，等预览渲染出旧标记
  console.log('[ext-refresh] open:', JSON.stringify((await openCandidate('docs/dev/target.md')).ok));
  await driver.waitFor(
    () => evalJs("(() => { const b = document.querySelector('.doc-body'); return Boolean(b && b.textContent.includes('MARKER-OLD-BEFORE-EDIT')) })()"),
    { timeout: 15000, interval: 400, message: 'md preview renders MARKER-OLD' },
  );
  console.log('[ext-refresh] preview rendered MARKER-OLD');

  // 场景 1：普通覆盖写（多数工具的保存方式）
  fs.writeFileSync(mdPath, '# Title\n\nMARKER-NEW-AFTER-DIRECT-WRITE body paragraph.\n\nTail line.\n');
  const directOk = await driver.waitFor(
    () => evalJs("(() => { const b = document.querySelector('.doc-body'); return Boolean(b && b.textContent.includes('MARKER-NEW-AFTER-DIRECT-WRITE')) })()"),
    { timeout: 6000, interval: 300, message: 'preview refreshes after direct write' },
  ).then(() => true, () => false);
  console.log(`[ext-refresh] scene1(direct-write) ${directOk ? 'PASS' : 'FAIL'} events=${JSON.stringify(await evalJs('(window.__docChangedEvents || []).slice(-3)'))}`);

  // 场景 2：原子替换写（temp + rename，VSCode/AI 工具常见保存方式——换 inode）
  const tmp = mdPath + '.tmp-write';
  fs.writeFileSync(tmp, '# Title\n\nMARKER-NEW-AFTER-RENAME body paragraph.\n\nTail line.\n');
  fs.renameSync(tmp, mdPath);
  const renameOk = await driver.waitFor(
    () => evalJs("(() => { const b = document.querySelector('.doc-body'); return Boolean(b && b.textContent.includes('MARKER-NEW-AFTER-RENAME')) })()"),
    { timeout: 6000, interval: 300, message: 'preview refreshes after rename write' },
  ).then(() => true, () => false);
  console.log(`[ext-refresh] scene2(rename-write) ${renameOk ? 'PASS' : 'FAIL'} events=${JSON.stringify(await evalJs('(window.__docChangedEvents || []).slice(-3)'))}`);

  // 场景 3（探针）：隐藏分页（v-show）期间外部修改，重开后是否是最新内容
  fs.writeFileSync(mdPath, '# Title\n\nMARKER-NEW-WHILE-HIDDEN body paragraph.\n\nTail line.\n');
  const closed = await evalJs(`(() => {
    const tabs = [...document.querySelectorAll('.wb-tab')]
    const docTab = tabs.find(t => (t.title || '').includes('document:home'))
    const btn = docTab && docTab.querySelector('.wb-tab-close')
    if (!btn) return 'no-close-btn'
    btn.click()
    return 'clicked'
  })()`);
  await new Promise(r => setTimeout(r, 2500));
  console.log('[ext-refresh] hidden module, edited file, reopen:', closed, JSON.stringify((await openCandidate('docs/dev/target.md')).ok));
  const hiddenOk = await driver.waitFor(
    () => evalJs("(() => { const b = document.querySelector('.doc-body'); return Boolean(b && b.textContent.includes('MARKER-NEW-WHILE-HIDDEN')) })()"),
    { timeout: 8000, interval: 400, message: 'preview shows latest after hidden-period edit' },
  ).then(() => true, () => false);
  console.log(`[ext-refresh] scene3(hidden-edit) ${hiddenOk ? 'PASS' : 'FAIL'} events=${JSON.stringify(await evalJs('(window.__docChangedEvents || []).slice(-3)'))}`);

  // 场景 4：工具栏手动刷新按钮（任务 #24 兜底入口）
  fs.writeFileSync(mdPath, '# Title\n\nMARKER-NEW-VIA-REFRESH-BUTTON body paragraph.\n\nTail line.\n');
  await evalJs(`(() => {
    const btn = document.querySelector('.doc-toolbar .toolbar-btn-refresh')
    if (!btn) return 'no-refresh-btn'
    btn.click()
    return 'clicked'
  })()`);
  const refreshBtnOk = await driver.waitFor(
    () => evalJs("(() => { const b = document.querySelector('.doc-body'); return Boolean(b && b.textContent.includes('MARKER-NEW-VIA-REFRESH-BUTTON')) })()"),
    { timeout: 6000, interval: 300, message: 'preview refreshes via toolbar button' },
  ).then(() => true, () => false);
  console.log(`[ext-refresh] scene4(refresh-button) ${refreshBtnOk ? 'PASS' : 'FAIL'}`);

  const errors = await evalJs('(window.__e2eConsoleErrors || []).slice(-10)');
  console.log('[ext-refresh] console errors:', JSON.stringify(errors));

  cleanup();
  const allOk = directOk && renameOk && hiddenOk && refreshBtnOk;
  console.log(`[ext-refresh] ${allOk ? 'ALL PASS' : 'FAILURES PRESENT'}`);
  process.exit(allOk ? 0 : 1);
}

main().catch(err => { console.error('[ext-refresh] FAILED:', err.message); process.exit(1); });
