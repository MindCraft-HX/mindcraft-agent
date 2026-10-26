'use strict';

/**
 * 一次性复现脚本（非测试套件）：文件链接行号定位全链路。
 *
 * 链路：openDocumentCandidate（rawText 带行号 / 显式 line 参数）
 *   → main extractCandidateLine/normalizeLineHint → openMdInMain(line)
 *   → mdRouting 白名单 → MD_CONTENT → mdViewer pendingLineReveals
 *   → 各 viewer revealLine（md 源行锚点 / CodeMirror / 只读虚拟滚动）。
 *
 * 用法：
 *   node tests/e2e/repro-doc-line-reveal.cjs                        （dev 源码）
 *   MINDCRAFT_E2E_BIN=<打包exe> node tests/e2e/repro-doc-line-reveal.cjs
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
  // 与 smoke-boot 同约定：MINDCRAFT_E2E_BIN 指向打包产物（win-unpacked exe）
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

function seedProject(projectDir) {
  const devDir = path.join(projectDir, 'docs', 'dev');
  fs.mkdirSync(devDir, { recursive: true });

  // target.js：200 行，每行带可检索标记
  const jsLines = [];
  for (let i = 1; i <= 200; i += 1) jsLines.push(`// LINE-${i} MARKER content of line ${i}`);
  fs.writeFileSync(path.join(devDir, 'target.js'), jsLines.join('\n') + '\n');

  // target.md：60 行，每 6 行一个块（标题+两段），行号→块可预测
  const mdLines = [];
  for (let block = 0; block < 10; block += 1) {
    mdLines.push(`## Section ${block}`);
    mdLines.push('');
    mdLines.push(`Paragraph ${block}a — markdown body line ${block * 6 + 3}.`);
    mdLines.push('');
    mdLines.push(`Paragraph ${block}b — markdown body line ${block * 6 + 5}.`);
    mdLines.push('');
  }
  fs.writeFileSync(path.join(devDir, 'target.md'), mdLines.join('\n') + '\n');

  // big.js：30000 行（>1MB）触发只读分支 + 虚拟滚动
  const bigLines = [];
  for (let i = 1; i <= 30000; i += 1) bigLines.push(`// BIG-${i} padding text to exceed the readonly size threshold ${i}`);
  fs.writeFileSync(path.join(devDir, 'big.js'), bigLines.join('\n') + '\n');
}

async function main() {
  const electronBin = findElectronBinary();
  const isPacked = Boolean(process.env.MINDCRAFT_E2E_BIN);

  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-line-'));
  seedProject(projectDir);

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

  console.log('[line-reveal] booted, driverPort =', readyData.driverPort);
  const winProxy = createWebContentsProxy(readyData.driverPort, 'win');
  const evalJs = (expr) => driver.evalInPage(winProxy, expr);

  const openCandidate = (rawText, extra = '') => evalJs(`(async () => {
    return await window.electronAPI?.openDocumentCandidate?.({
      rawText: ${JSON.stringify(rawText)},
      workspaceRoot: ${JSON.stringify(projectDir)},
      cwd: ${JSON.stringify(projectDir)},
      source: 'agent-message'${extra},
    })
  })()`);

  const activeTabName = () => evalJs(
    "(document.querySelector('.doc-tab[aria-selected=\"true\"] .doc-tab-text') || {}).textContent || ''");

  let failures = 0;
  const check = (label, ok, detail = '') => {
    console.log(`[line-reveal] ${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` (${detail})` : ''}`);
    if (!ok) failures += 1;
  };

  // ── 场景 1：md 预览源行定位（rawText 尾缀兜底提取 :40）──
  console.log('[line-reveal] scene1 md preview:', JSON.stringify(await openCandidate('docs/dev/target.md:40')));
  await driver.waitFor(
    () => evalJs("Boolean(document.querySelector('.doc-viewer'))"),
    { timeout: 15000, interval: 400, message: 'doc module mounts' },
  );
  const mdAnchored = await driver.waitFor(
    () => evalJs(`(() => {
      if (document.querySelector('.md-line-flash')) window.__seenFlash = true
      const body = document.querySelector('.doc-body')
      if (!body || !body.querySelector('[data-source-line]')) return false
      const anchors = [...body.querySelectorAll('[data-source-line]')]
        .map(el => ({ el, line: Number(el.getAttribute('data-source-line')) }))
      const target = anchors.filter(a => a.line <= 40).sort((a, b) => b.line - a.line)[0]
      if (!target) return false
      const br = body.getBoundingClientRect()
      const r = target.el.getBoundingClientRect()
      return r.top < br.bottom && r.bottom > br.top
    })()`),
    { timeout: 15000, interval: 300, message: 'md anchor for line 40 scrolls into view' },
  ).then(() => true, () => false);
  check('scene1 md preview anchored to line 40', mdAnchored, `tab=${await activeTabName()}`);
  const mdScrollTop = await evalJs("(document.querySelector('.doc-body') || { scrollTop: -1 }).scrollTop");
  const seenFlash = await evalJs('Boolean(window.__seenFlash)');
  console.log(`[line-reveal] scene1 scrollTop=${mdScrollTop} seenFlash=${seenFlash}`);

  // ── 场景 2：code 文件 CM 编辑分支（显式 line 参数 + rawText 兜底一致性）──
  console.log('[line-reveal] scene2 code CM branch:', JSON.stringify(await openCandidate('docs/dev/target.js:120')));
  const cmRevealed = await driver.waitFor(
    () => evalJs(`(() => {
      const scroller = document.querySelector('.cm-scroller')
      if (!scroller) return false
      const sr = scroller.getBoundingClientRect()
      for (const line of scroller.querySelectorAll('.cm-line')) {
        if (!line.textContent.includes('LINE-120 MARKER')) continue
        const lr = line.getBoundingClientRect()
        return lr.top >= sr.top - 2 && lr.bottom <= sr.bottom + 2
      }
      return false
    })()`),
    { timeout: 20000, interval: 400, message: 'CM viewport shows LINE-120' },
  ).then(() => true, () => false);
  check('scene2 CM editor centered on line 120', cmRevealed, `tab=${await activeTabName()}`);

  // ── 场景 3（核心）：同 tab 再点不同行 → 滚动跟随到 180 ──
  console.log('[line-reveal] scene3 same tab different line:', JSON.stringify(await openCandidate('docs/dev/target.js:180')));
  const cmRevealed180 = await driver.waitFor(
    () => evalJs(`(() => {
      const scroller = document.querySelector('.cm-scroller')
      if (!scroller) return false
      const sr = scroller.getBoundingClientRect()
      let has180 = false
      let has120 = false
      for (const line of scroller.querySelectorAll('.cm-line')) {
        const lr = line.getBoundingClientRect()
        const inView = lr.top >= sr.top - 2 && lr.bottom <= sr.bottom + 2
        if (line.textContent.includes('LINE-180 MARKER') && inView) has180 = true
        if (line.textContent.includes('LINE-120 MARKER') && inView) has120 = true
      }
      return has180 && !has120
    })()`),
    { timeout: 15000, interval: 400, message: 'CM viewport moved from LINE-120 to LINE-180' },
  ).then(() => true, () => false);
  check('scene3 same-tab reveal moves to line 180', cmRevealed180, `tab=${await activeTabName()}`);

  // ── 场景 4：大文件只读分支 + 虚拟滚动 + .is-focused 高亮 ──
  console.log('[line-reveal] scene4 readonly big file:', JSON.stringify(await openCandidate('docs/dev/big.js:15000')));
  const bigFocused = await driver.waitFor(
    () => evalJs(`(() => {
      const focused = document.querySelector('.code-line.is-focused')
      if (!focused) return false
      const numEl = focused.querySelector('.code-line-index')
      if (!numEl) return false
      return Number(numEl.textContent.trim()) === 15000
    })()`),
    { timeout: 20000, interval: 400, message: 'readonly viewer focuses line 15000' },
  ).then(() => true, () => false);
  check('scene4 readonly virtual scroll focuses line 15000', bigFocused, `tab=${await activeTabName()}`);

  // 控制台错误
  const errors = await evalJs('(window.__e2eConsoleErrors || []).slice(-10)');
  console.log('[line-reveal] console errors:', JSON.stringify(errors));

  cleanup();
  if (failures > 0) {
    console.error(`[line-reveal] FAILED: ${failures} scene(s) failed`);
    process.exit(1);
  }
  console.log('[line-reveal] all scenes passed');
  process.exit(0);
}

main().catch(err => { console.error('[line-reveal] FAILED:', err.message); process.exit(1); });
