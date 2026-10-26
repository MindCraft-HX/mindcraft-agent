'use strict';

/**
 * Codex Provider 上下文窗口：真实设置 UI → SQLite/TOML → Codex 子进程 argv。
 * 全程使用隔离 HOME/userData 和假 CLI，不读取真实配置，也不访问模型 API。
 *
 * node tests/e2e/repro-codex-context-window.cjs
 * MINDCRAFT_E2E_BIN=<打包exe> node tests/e2e/repro-codex-context-window.cjs
 */

const { spawn, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const driver = require('./e2e-driver.cjs');
const { createWebContentsProxy } = require('./e2e-hook-client.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const TIMEOUT = 90000;

function findElectronBinary() {
  if (process.env.MINDCRAFT_E2E_BIN) {
    const packed = path.resolve(process.env.MINDCRAFT_E2E_BIN);
    if (fs.existsSync(packed)) return packed;
    throw new Error(`MINDCRAFT_E2E_BIN set but missing: ${packed}`);
  }
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const candidate = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron' + suffix);
  if (!fs.existsSync(candidate)) throw new Error('electron binary not found');
  return candidate;
}

function createFakeCodex(dir, argvFile) {
  const script = path.join(dir, 'fake-codex.cjs');
  const cmd = path.join(dir, 'codex.cmd');
  fs.writeFileSync(script, `
const fs = require('fs');
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('codex-cli 9.9.9-e2e');
  process.exit(0);
}
if (args[0] === 'exec' && args[1] === '--help') {
  console.log('Usage: codex exec [OPTIONS] [PROMPT]');
  console.log('  --json                 Run in JSONL mode');
  console.log('  --image PATH           Attach image');
  console.log('  --add-dir DIR          Add directory');
  console.log('  --skip-git-repo-check  Skip git repo check');
  console.log('  resume  THREAD_ID      Resume a thread');
  process.exit(0);
}
if (args[0] !== 'exec') process.exit(1);
fs.appendFileSync(${JSON.stringify(argvFile)}, JSON.stringify(args) + '\\n');
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { prompt += chunk; });
process.stdin.on('end', () => {
  const id = 'e2e-context-' + Date.now();
  console.log(JSON.stringify({ type: 'thread.started', thread_id: id }));
  console.log(JSON.stringify({ type: 'turn.started' }));
  const tokenInfo = {
    total_token_usage: { input_tokens: 20, output_tokens: 5 },
    last_token_usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 }
  };
  if (prompt.includes('event-window')) tokenInfo.model_context_window = 200000;
  console.log(JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: tokenInfo } }));
  setTimeout(() => {
    console.log(JSON.stringify({ type: 'item.completed', item: { id: 'msg-' + id, type: 'agent_message', text: 'E2E_CONTEXT_OK' } }));
    console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 20, output_tokens: 5 } }));
  }, 2000);
});
`, 'utf8');
  fs.writeFileSync(cmd, [
    '@echo off',
    `node "${script}" %*`,
    '',
  ].join('\r\n'), 'ascii');
  return cmd;
}

async function main() {
  const electronBin = findElectronBinary();
  const isPacked = Boolean(process.env.MINDCRAFT_E2E_BIN);
  const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-e2e-context-user-'));
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-e2e-context-home-'));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-e2e-context-cwd-'));
  const fakeBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-e2e-context-bin-'));
  const argvFile = path.join(fakeBinDir, 'argv.jsonl');
  const fakeCodex = createFakeCodex(fakeBinDir, argvFile);
  const codexDir = path.join(homeDir, '.codex');
  fs.mkdirSync(codexDir, { recursive: true });
  fs.writeFileSync(path.join(codexDir, 'config.toml'), [
    'model = "kimi-k3.1-pro"',
    'model_provider = "e2e"',
    'model_context_window = 524288',
    '',
    '[model_providers.e2e]',
    'name = "E2E"',
    'base_url = "https://e2e.invalid/v1"',
    'wire_api = "responses"',
    'experimental_bearer_token = "sk-e2e-not-a-secret"',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(tempUserData, 'mindcraft-codex.json'), JSON.stringify({
    codexExecutablePath: fakeCodex,
  }, null, 2));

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
  let stdout = '';
  proc.stderr.on('data', d => { stderr += d.toString(); });
  proc.stdout.on('data', d => { stdout += d.toString(); });
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (proc.exitCode === null) {
      if (process.platform === 'win32' && proc.pid) {
        spawnSync('taskkill.exe', ['/pid', String(proc.pid), '/t', '/f'], { windowsHide: true });
      } else {
        try { proc.kill(); } catch (_) {}
      }
    }
    for (const dir of [tempUserData, homeDir, workDir, fakeBinDir]) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
  };
  process.on('exit', cleanup);

  const readyData = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`boot timeout\n${stderr.slice(-1000)}`)), TIMEOUT);
    const poll = setInterval(() => {
      try {
        if (fs.existsSync(readyFile)) {
          clearInterval(poll); clearTimeout(timer);
          setTimeout(() => resolve(JSON.parse(fs.readFileSync(readyFile, 'utf8'))), 1500);
        }
      } catch (_) {}
    }, 300);
    proc.once('exit', code => {
      clearInterval(poll); clearTimeout(timer);
      reject(new Error(`app exited ${code}\n${stderr.slice(-1000)}`));
    });
  });

  const winProxy = createWebContentsProxy(readyData.driverPort, 'win');
  const evalJs = expr => driver.evalInPage(winProxy, expr);
  let failures = 0;
  const check = (label, ok, detail = '') => {
    console.log(`[codex-context] ${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` (${detail})` : ''}`);
    if (!ok) failures += 1;
  };
  const wait = (fn, message, timeout = 20000) => driver.waitFor(fn, { timeout, interval: 250, message });

  async function openCodexSettings() {
    await evalJs(`(() => {
      const item = [...document.querySelectorAll('.sidebar-item')].find(el => el.querySelector('.el-icon'))
      if (!item) return false
      item.click()
      return true
    })()`);
    await wait(() => evalJs(`Boolean(document.querySelector('.shared-settings-overlay'))`), 'shared settings opens');
    await evalJs(`(() => {
      const tab = [...document.querySelectorAll('.shared-settings-tab')].find(el => /codex/i.test(el.textContent))
      if (!tab) return false
      tab.click()
      return true
    })()`);
    await wait(() => evalJs(`/codex/i.test(document.querySelector('.shared-settings-tab.active')?.textContent || '')`), 'codex settings tab active');
    await wait(() => evalJs(`Boolean(document.querySelector('.context-window-input'))`), 'global context window input');
  }

  async function openProviderForm() {
    await openCodexSettings();
    await wait(() => evalJs(`Boolean(document.querySelector('.settings-panel .sp-item-btn.edit'))`), 'codex provider edit button');
    await evalJs(`document.querySelector('.settings-panel .sp-item-btn.edit').click()`);
    await wait(() => evalJs(`Boolean(document.querySelector('.pf-panel'))`), 'provider form opens');
  }

  async function closeSharedSettings() {
    await evalJs(`document.querySelector('.shared-settings-close')?.click()`);
  }

  async function setGlobalContextValue(value) {
    await evalJs(`(() => {
      const input = document.querySelector('.context-window-input')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, ${JSON.stringify(value)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return input.value
    })()`);
  }

  async function saveGlobalContextWindow() {
    await evalJs(`document.querySelector('.cw-save').click()`);
  }

  async function getContextWindowInfo() {
    return evalJs(`window.electronAPI.codexGetContextWindow()`);
  }

  async function setProviderApiFormat(format) {
    await openProviderForm();
    await evalJs(`(() => {
      const select = [...document.querySelectorAll('.pf-panel select')].at(-1)
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set
      setter.call(select, ${JSON.stringify(format)})
      select.dispatchEvent(new Event('change', { bubbles: true }))
      return select.value
    })()`);
    await evalJs(`document.querySelector('.pf-panel .pf-footer .settings-btn.primary').click()`);
    await wait(() => evalJs(`!document.querySelector('.pf-panel')`), 'provider save closes form');
    await closeSharedSettings();
  }

  function readRuns() {
    if (!fs.existsSync(argvFile)) return [];
    return fs.readFileSync(argvFile, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  }

  function configValues(args) {
    const values = [];
    for (let i = 0; i < args.length - 1; i += 1) {
      if (args[i] === '--config') values.push(args[i + 1]);
    }
    return values;
  }

  async function runQuery(sessionId, prompt, { waitForMetrics = false } = {}) {
    const before = readRuns().length;
    const stateKey = `__e2eContextQuery_${sessionId.replace(/[^A-Za-z0-9_]/g, '_')}`;
    if (waitForMetrics) {
      // UI 实时指标的真实数据源是 AGENT_METRICS 推送，先订阅再启动回合
      await evalJs(`(() => {
        window.__e2eMetrics = window.__e2eMetrics || [];
        window.electronAPI.onCodexAgentMetrics?.(d => { window.__e2eMetrics.push(d) });
        return true
      })()`);
    }
    await evalJs(`(() => {
      window.${stateKey} = { done: false, result: null };
      window.electronAPI.codexAgentQuery({
        prompt: ${JSON.stringify(prompt)}, cwd: ${JSON.stringify(workDir)}, sessionId: ${JSON.stringify(sessionId)}
      }).then(result => { window.${stateKey} = { done: true, result } })
        .catch(error => { window.${stateKey} = { done: true, result: { error: String(error && error.message || error) } } });
      return true
    })()`);
    await wait(() => readRuns().length > before, 'fake codex records invocation');
    let liveMetrics = null;
    if (waitForMetrics) {
      try {
        liveMetrics = await wait(() => evalJs(
          `(window.__e2eMetrics || []).find(m => m && m.sessionId === ${JSON.stringify(sessionId)} && (m.contextWindow || 0) > 0) || null`
        ), 'live Codex metrics push', 6000);
      } catch (_) { liveMetrics = null; }
    }
    await wait(() => evalJs(`window.${stateKey}?.done === true`), 'fake codex turn completes');
    const result = await evalJs(`window.${stateKey}.result`);
    return { result, liveMetrics, args: readRuns()[before] };
  }

  try {
    await openCodexSettings();
    // 场景1：渠道编辑表单不再有渠道级上下文窗口字段（进表单验证后关闭）
    await wait(() => evalJs(`Boolean(document.querySelector('.settings-panel .sp-item-btn.edit'))`), 'codex provider edit button');
    await evalJs(`document.querySelector('.settings-panel .sp-item-btn.edit').click()`);
    await wait(() => evalJs(`Boolean(document.querySelector('.pf-panel'))`), 'provider form opens');
    const formHasContextInput = await evalJs(`Boolean(document.querySelector('.pf-panel input[type="number"]'))`);
    check('provider form has no per-provider context window field', !formHasContextInput);
    await evalJs(`document.querySelector('.pf-panel .pf-footer .settings-btn.cancel').click()`);
    await wait(() => evalJs(`!document.querySelector('.pf-panel')`), 'provider form closes');

    // 场景2：TOML legacy 524288 兜底（saved=0 自动，effective=524288），输入框直接显示具体数值
    let info = await getContextWindowInfo();
    check('TOML root value surfaces as effective while saved stays automatic',
      info?.saved === 0 && info?.effective === 524288, JSON.stringify(info));
    const shownValue = await evalJs(`document.querySelector('.context-window-input').value`);
    check('input shows the concrete effective value directly', shownValue === '524288', shownValue);
    // 未修改时 blur/保存按钮不隐式写入显式值
    await evalJs(`document.querySelector('.context-window-input').blur()`);
    await saveGlobalContextWindow();
    await new Promise(r => setTimeout(r, 300));
    info = await getContextWindowInfo();
    check('pristine input never writes an explicit value', info?.saved === 0, JSON.stringify(info));

    // 场景3：非法/越界值拒绝保存
    for (const bad of ['1.5', '50000', '2000000']) {
      await setGlobalContextValue(bad);
      await saveGlobalContextWindow();
      await new Promise(r => setTimeout(r, 400));
      const after = await getContextWindowInfo();
      check(`invalid value ${bad} is rejected`, after?.saved === 0, JSON.stringify(after));
    }

    // 场景4：保存全局 1048576
    await setGlobalContextValue('1048576');
    await saveGlobalContextWindow();
    await new Promise(r => setTimeout(r, 400));
    info = await getContextWindowInfo();
    check('global value persists (saved=1048576, effective=1048576)',
      info?.saved === 1048576 && info?.effective === 1048576, JSON.stringify(info));
    await closeSharedSettings();

    // 场景5：Responses argv 注入
    const responsesRun = await runQuery('e2e-context-responses', 'responses-window', { waitForMetrics: true });
    check('Responses run passes numeric CLI override', configValues(responsesRun.args).includes('model_context_window=1048576'),
      JSON.stringify(configValues(responsesRun.args)));
    // 场景6：无事件时指标 fallback = 配置值
    check('metrics use configured fallback without context event', responsesRun.liveMetrics?.contextWindow === 1048576,
      JSON.stringify(responsesRun.liveMetrics && { contextWindow: responsesRun.liveMetrics.contextWindow }));

    // 场景7：事件窗口优先
    const eventRun = await runQuery('e2e-context-event', 'event-window', { waitForMetrics: true });
    check('Codex event window wins over configured fallback', eventRun.liveMetrics?.contextWindow === 200000,
      JSON.stringify(eventRun.liveMetrics && { contextWindow: eventRun.liveMetrics.contextWindow }));

    // 场景8：renderer reload 后 conf 持久化
    await evalJs(`location.reload()`);
    await new Promise(r => setTimeout(r, 2500));
    await wait(() => evalJs(`Boolean(window.electronAPI && document.querySelector('.sidebar-item'))`), 'renderer reload');
    info = await getContextWindowInfo();
    check('global value survives renderer reload', info?.saved === 1048576, JSON.stringify(info));

    // 场景9：全局跨渠道 —— 切 chat proxy 后 override 仍在且 proxy 配置保留
    await setProviderApiFormat('chat');
    const chatRun = await runQuery('e2e-context-chat', 'chat-window');
    const chatConfig = configValues(chatRun.args);
    check('global override reaches chat proxy without clobbering its config',
      chatConfig.includes('model_context_window=1048576') && chatConfig.some(v => v.startsWith('model_providers.')),
      JSON.stringify(chatConfig));

    // 场景10：清空全局 → TOML 524288 恢复兜底；删掉 TOML 根级 → 纯自动不注入
    await openCodexSettings();
    await setGlobalContextValue('');
    await saveGlobalContextWindow();
    await new Promise(r => setTimeout(r, 400));
    info = await getContextWindowInfo();
    check('blank restores automatic saved and TOML fallback effective',
      info?.saved === 0 && info?.effective === 524288, JSON.stringify(info));
    const afterBlankShown = await evalJs(`document.querySelector('.context-window-input').value`);
    check('input falls back to TOML value after clearing', afterBlankShown === '524288', afterBlankShown);
    await closeSharedSettings();
    let tomlRun = await runQuery('e2e-context-blank', 'blank-window');
    check('blank falls back to TOML root override in argv',
      configValues(tomlRun.args).includes('model_context_window=524288'),
      JSON.stringify(configValues(tomlRun.args)));

    fs.writeFileSync(path.join(codexDir, 'config.toml'), [
      'model = "kimi-k3.1-pro"',
      'model_provider = "e2e"',
      '',
      '[model_providers.e2e]',
      'name = "E2E"',
      'base_url = "https://e2e.invalid/v1"',
      'wire_api = "responses"',
      'experimental_bearer_token = "sk-e2e-not-a-secret"',
      '',
    ].join('\n'));
    const autoRun = await runQuery('e2e-context-automatic', 'automatic-window');
    check('automatic mode injects no model_context_window',
      !configValues(autoRun.args).some(v => v.startsWith('model_context_window=')),
      JSON.stringify(configValues(autoRun.args)));

    // 截图留档
    await openCodexSettings();
    await evalJs(`document.querySelector('.context-window-input').scrollIntoView({ block: 'center' })`);
    await new Promise(r => setTimeout(r, 2500));
    const screenshot = path.join(ROOT, 'test-results', 'codex-context-window-global.png');
    await driver.capturePage(winProxy, screenshot);
    console.log('[codex-context] screenshot:', screenshot);
  } catch (error) {
    failures += 1;
    console.error('[codex-context] ERROR:', error.stack || error.message);
    try {
      console.error('[codex-context] DOM:', JSON.stringify(await evalJs(`({
        activeTab: document.querySelector('.shared-settings-tab.active')?.textContent || '',
        providerForm: Boolean(document.querySelector('.pf-panel')),
        numberInputs: document.querySelectorAll('.pf-panel input[type="number"]').length,
        editButtons: document.querySelectorAll('.settings-panel .sp-item-btn.edit').length
      })`)));
      await driver.capturePage(winProxy, path.join(ROOT, 'test-results', 'codex-context-window-failure.png'));
    } catch (_) {}
    console.error('[codex-context] app stderr:', stderr.slice(-1200));
    console.error('[codex-context] app stdout:', stdout.slice(-1200));
  }

  cleanup();
  if (failures) {
    console.error(`[codex-context] FAILED: ${failures} check(s)`);
    process.exit(1);
  }
  console.log('[codex-context] all scenes passed');
  process.exit(0);
}

main().catch(error => {
  console.error('[codex-context] FAILED:', error.stack || error.message);
  process.exit(1);
});
