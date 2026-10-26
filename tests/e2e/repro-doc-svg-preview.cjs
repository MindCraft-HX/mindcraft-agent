'use strict';

/**
 * 一次性复现脚本（任务 #25）：SVG 文件图形预览。
 * 用户反馈："文档可以渲染 Html 但是貌似不能预览 SVG"。
 *
 * 链路：viewerRegistry 'svg' 独立类型 → SvgViewer
 *   预览 = img data URI（脚本免疫）；源码 = CodeMirror（xml 高亮）。
 *
 * 用法：
 *   node tests/e2e/repro-doc-svg-preview.cjs
 *   MINDCRAFT_E2E_BIN=<打包exe> node tests/e2e/repro-doc-svg-preview.cjs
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

const GOOD_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120" width="200" height="120">',
  '  <rect x="10" y="10" width="180" height="100" rx="12" fill="#2f6df6"/>',
  '  <circle cx="60" cy="60" r="28" fill="#ffffff" opacity="0.9"/>',
  '  <path d="M110 30 L170 90 M170 30 L110 90" stroke="#ffd75e" stroke-width="6" stroke-linecap="round"/>',
  '  <text x="100" y="112" font-size="10" fill="#fff" text-anchor="middle">E2E SVG MARKER</text>',
  '</svg>',
].join('\n');

async function main() {
  const electronBin = findElectronBinary();
  const isPacked = Boolean(process.env.MINDCRAFT_E2E_BIN);

  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-svg-'));
  const devDir = path.join(projectDir, 'docs', 'dev');
  fs.mkdirSync(devDir, { recursive: true });
  fs.writeFileSync(path.join(devDir, 'logo.svg'), GOOD_SVG + '\n');
  fs.writeFileSync(path.join(devDir, 'broken.svg'), 'this is definitely not an svg document\n');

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

  console.log('[svg-preview] booted, driverPort =', readyData.driverPort);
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

  let failures = 0;
  const check = (label, ok, detail = '') => {
    console.log(`[svg-preview] ${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` (${detail})` : ''}`);
    if (!ok) failures += 1;
  };

  // ── 场景 1：打开即图形预览（默认 preview-only，img data URI 渲染成功）──
  console.log('[svg-preview] open logo.svg:', JSON.stringify((await openCandidate('docs/dev/logo.svg')).ok));
  const rendered = await driver.waitFor(
    () => evalJs(`(() => {
      const img = document.querySelector('.viewer-svg .svg-image')
      if (!img) return false
      if (!String(img.src || '').startsWith('data:image/svg+xml')) return false
      return img.complete && img.naturalWidth > 0 && img.naturalHeight > 0
    })()`),
    { timeout: 15000, interval: 300, message: 'svg img renders from data URI' },
  ).then(() => true, () => false);
  const dims = await evalJs("(() => { const i = document.querySelector('.viewer-svg .svg-image'); return i ? { w: i.naturalWidth, h: i.naturalHeight } : null })()");
  check('scene1 opens as rendered svg image (data URI)', rendered, JSON.stringify(dims));

  // ── 场景 2：切源码模式（段按钮第二个 = 源码）→ CM 出现且内容是 SVG 源码 ──
  const switched = await evalJs(`(() => {
    const btns = [...document.querySelectorAll('.toolbar-segment .toolbar-segment-btn')]
    if (btns.length < 2) return 'segment-btns=' + btns.length
    btns[1].click()
    return 'clicked'
  })()`);
  const sourceMode = await driver.waitFor(
    () => evalJs(`(() => {
      const host = document.querySelector('.viewer-svg .cm-editor-host')
      if (!host) return false
      return host.textContent.includes('<svg') && host.textContent.includes('E2E SVG MARKER')
    })()`),
    { timeout: 12000, interval: 300, message: 'svg source mode shows CodeMirror with svg markup' },
  ).then(() => true, () => false);
  check('scene2 source mode via segment button', sourceMode, switched);

  // ── 场景 3：切回预览 → img 回来（data URI 与内容一致）──
  await evalJs(`(() => {
    const btns = [...document.querySelectorAll('.toolbar-segment .toolbar-segment-btn')]
    if (btns.length) btns[0].click()
    return true
  })()`);
  const backToPreview = await driver.waitFor(
    () => evalJs(`(() => {
      const img = document.querySelector('.viewer-svg .svg-image')
      return Boolean(img && img.complete && img.naturalWidth > 0
        && decodeURIComponent(img.src).includes('E2E SVG MARKER'))
    })()`),
    { timeout: 12000, interval: 300, message: 'back to preview renders img again' },
  ).then(() => true, () => false);
  check('scene3 back to preview mode', backToPreview);

  // ── 场景 4（探针）：非法 SVG 内容 → 渲染失败兜底提示（不白屏不崩）──
  console.log('[svg-preview] open broken.svg:', JSON.stringify((await openCandidate('docs/dev/broken.svg')).ok));
  const brokenHandled = await driver.waitFor(
    () => evalJs(`(() => {
      const viewer = document.querySelector('.viewer-svg')
      if (!viewer) return false
      return Boolean(viewer.querySelector('.svg-empty'))
    })()`),
    { timeout: 12000, interval: 300, message: 'broken svg shows fallback hint' },
  ).then(() => true, () => false);
  check('scene4 broken svg falls back to hint', brokenHandled);

  const errors = await evalJs('(window.__e2eConsoleErrors || []).slice(-10)');
  console.log('[svg-preview] console errors:', JSON.stringify(errors));

  cleanup();
  if (failures > 0) {
    console.error(`[svg-preview] FAILED: ${failures} scene(s) failed`);
    process.exit(1);
  }
  console.log('[svg-preview] all scenes passed');
  process.exit(0);
}

main().catch(err => { console.error('[svg-preview] FAILED:', err.message); process.exit(1); });
