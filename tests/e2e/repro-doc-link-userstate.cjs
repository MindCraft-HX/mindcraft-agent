'use strict';

/**
 * 一次性复现脚本（非测试套件）：用用户真实 userData 克隆 + 真实 1.4.3 打包二进制，
 * 复现"点击对话文件链接 → 文档分页在/开了，但对应文档未打开/未激活"。
 *
 * 与 tests/e2e/repro-doc-link-open.cjs 的差异：
 *   - userData 是 %APPDATA%/mindcraft-agent 的克隆（4 个已恢复 tab、gt-hmi-font 活动）
 *   - 布局手工补回 document:home（模拟点击时文档模块已打开的热状态）
 *   - 点击载荷用真实路径 docs/dev/designer-guest-access-plan.md（hmi-server-drf）
 *
 * 用法：node tests/e2e/repro-doc-link-userstate.cjs
 */

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.resolve(__dirname, '..', '..');
const driver = require('./e2e-driver.cjs');
const { createWebContentsProxy } = require('./e2e-hook-client.cjs');

const TIMEOUT = 90000;
const PACKAGED_EXE = path.join(ROOT, 'dist_electron', 'win-unpacked', 'MindCraft-Agent.exe');
const REAL_PROJECT = 'D:\\公司资料\\智匠MindCraft\\RD开发资料\\hmi-server-drf';
const REAL_RAWTEXT = 'docs/dev/designer-guest-access-plan.md';
const REAL_DOC_NAME = 'designer-guest-access-plan.md';
const REAL_USER_DATA = path.join(process.env.APPDATA || '', 'mindcraft-agent');

async function main() {
  // 启动方式：默认打包 1.4.3；传 --dev 用仓内 electron 跑源码（可插桩）
  const useDev = process.argv.includes('--dev');
  const devBin = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const exePath = useDev ? devBin : PACKAGED_EXE;
  const exeArgs = useDev ? ['.'] : [];
  if (!fs.existsSync(exePath)) throw new Error(`exe missing: ${exePath}`);
  if (!fs.existsSync(path.join(REAL_PROJECT, 'docs', 'dev', REAL_DOC_NAME))) {
    throw new Error(`real doc missing under ${REAL_PROJECT}`);
  }

  // 克隆 userData（只拷贝 JSON 状态文件，避开 Cache/GPU 等大目录）
  const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-e2e-clone-'));
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-e2e-home-'));
  for (const name of ['app-settings.json', 'workbench-layout.v1.json']) {
    const src = path.join(REAL_USER_DATA, name);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tempUserData, name));
  }

  // 布局补回 document:home 到 secondary group（模拟用户点击时文档模块已在右侧打开的热状态）
  const layoutPath = path.join(tempUserData, 'workbench-layout.v1.json');
  const layout = JSON.parse(fs.readFileSync(layoutPath, 'utf8'));
  const primary = layout.groups.find(g => g.id === 'group-primary') || layout.groups[0];
  primary.size = 0.5;
  layout.groups.push({ id: 'group-secondary', size: 0.5, activeItemId: 'document:home', itemIds: ['document:home'] });
  layout.items['document:home'] = { type: 'document-home', singleton: true };
  layout.activeGroupId = 'group-secondary';
  fs.writeFileSync(layoutPath, JSON.stringify(layout, null, 2));

  const readyFile = path.join(tempUserData, '.e2e-ready');
  const proc = spawn(exePath, exeArgs, {
    cwd: useDev ? ROOT : path.dirname(exePath),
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
  let stdout = '';
  proc.stderr.on('data', d => { stderr += d.toString(); });
  proc.stdout.on('data', d => { stdout += d.toString(); });

  const cleanup = () => {
    try { proc.kill(); } catch (_) {}
    for (const dir of [tempUserData, homeDir]) {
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

  console.log(`[repro] booted (${useDev ? 'dev electron' : 'packaged 1.4.3'}, cloned userData), driverPort =`, readyData.driverPort);
  const winProxy = createWebContentsProxy(readyData.driverPort, 'win');
  const evalJs = (expr) => driver.evalInPage(winProxy, expr);

  // 启动后状态：文档模块应挂载并恢复 4 个 tab
  await driver.waitFor(
    () => evalJs("Boolean(document.querySelector('.doc-viewer'))"),
    { timeout: 15000, interval: 400, message: 'doc module mounts from cloned layout' },
  );
  await new Promise(r => setTimeout(r, 2500)); // 等 restoreDocTabs + lazy load 稳定
  const restoredTabs = await evalJs(`[...document.querySelectorAll('.doc-tab .doc-tab-text')].map(el => el.textContent)`);
  const activeBefore = await evalJs("(document.querySelector('.doc-tab[aria-selected=\"true\"] .doc-tab-text') || {}).textContent || ''");
  console.log('[repro] restored tabs:', JSON.stringify(restoredTabs));
  console.log('[repro] active tab before click:', JSON.stringify(activeBefore));

  // 模拟真实点击的 IPC 调用（与 render.js openPathCandidateFromElement 同一入参形态）
  const clickResult = await evalJs(`(async () => {
    return await window.electronAPI?.openDocumentCandidate?.({
      rawText: ${JSON.stringify(REAL_RAWTEXT)},
      workspaceRoot: ${JSON.stringify(REAL_PROJECT)},
      cwd: ${JSON.stringify(REAL_PROJECT)},
      source: 'agent-message',
    })
  })()`);
  console.log('[repro] openDocumentCandidate result:', JSON.stringify(clickResult));

  // 关键断言：目标 tab 是否出现并激活
  try {
    await driver.waitFor(
      () => evalJs(`[...document.querySelectorAll('.doc-tab .doc-tab-text')].map(el => el.textContent)`)
        .then(names => names.includes(REAL_DOC_NAME)),
      { timeout: 8000, interval: 300, message: 'target doc tab appears' },
    );
    console.log('[repro] target doc tab appeared: TRUE');
  } catch (e) {
    const names = await evalJs(`[...document.querySelectorAll('.doc-tab .doc-tab-text')].map(el => el.textContent)`);
    console.log('[repro] target doc tab appeared: FALSE, tabs =', JSON.stringify(names));
  }
  const activeAfter = await evalJs("(document.querySelector('.doc-tab[aria-selected=\"true\"] .doc-tab-text') || {}).textContent || ''");
  console.log('[repro] active tab after click:', JSON.stringify(activeAfter));

  // 持久化是否写入
  const persisted = JSON.parse(fs.readFileSync(path.join(tempUserData, 'app-settings.json'), 'utf8'));
  const persistedNames = (persisted?.misc?.openDocTabs?.tabs || []).map(t => t.name);
  console.log('[repro] persisted openDocTabs:', JSON.stringify(persistedNames));

  // console 错误（页面内收集器，boot-smoke hook 注入）
  const errors = await evalJs('(window.__e2eConsoleErrors || []).slice(-10)');
  console.log('[repro] console errors:', JSON.stringify(errors));

  // 归因：队列里是否躺着没被消费的载荷（有 = 点击时 mdViewerReady=false 且无人再 drain）
  const pending = await evalJs(`(async () => await window.electronAPI?.getPendingMdContent?.())()`);
  console.log('[repro] pending queue drained manually:', JSON.stringify(
    (pending || []).map(p => ({ name: p.name, filePath: p.filePath, req: p.__mdRequestId }))));

  // 手动 drain 后 tab 是否补开（证明唯一缺口是 ready 标志/直投通道）
  await new Promise(r => setTimeout(r, 1200));
  const namesAfterDrain = await evalJs(`[...document.querySelectorAll('.doc-tab .doc-tab-text')].map(el => el.textContent)`);
  console.log('[repro] tabs after manual drain:', JSON.stringify(namesAfterDrain));

  // main 侧 stdout（插桩日志 + 页面加载事件 + renderer 重要日志）
  const mdLines = (stdout + '\n' + stderr).split('\n').filter(l =>
    /mdRouting|did-start|did-stop|Page (finished|load failed)|renderer gone|\[renderer\]/i.test(l));
  console.log('[repro] main-side logs:', JSON.stringify(mdLines, null, 1));

  cleanup();
  process.exit(0);
}

main().catch(err => { console.error('[repro] FAILED:', err.message); process.exit(1); });
