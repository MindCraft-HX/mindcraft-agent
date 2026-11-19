#!/usr/bin/env node
'use strict';

/**
 * CodeBuddy P1 主进程冒烟（门禁验证，无需真实 Electron 窗口）。
 *
 * 验证链路：
 *  1. CHECK_ENVIRONMENT —— CLI 探测 + 版本 + 能力（真实 PATH 上的 codebuddy）
 *  2. GET_API_CONFIG / SET_API_CONFIG —— 免登录环境变量渠道配置
 *  3. SCAN_SESSIONS —— ~/.codebuddy/projects 发现
 *  4. AGENT_QUERY —— 真实 CLI 一轮 -p 对话（官方免费模型，无需 key），
 *     收集 AGENT_MESSAGE / AGENT_METRICS / AGENT_DONE 推送验证流式协议
 *
 * 用法：node tests/e2e/smoke-codebuddy-p1.cjs
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

// ---- mock electron / electron-conf（主进程模块可被纯 Node 加载） ----

const handlers = new Map();
const ipcMainMock = {
  handle(channel, fn) { handlers.set(channel, fn); },
  on(channel, fn) { handlers.set(`on:${channel}`, fn); },
  removeHandler(channel) { handlers.delete(channel); },
};
const electronMock = { ipcMain: ipcMainMock, dialog: { async showOpenDialog() { return { canceled: true, filePaths: [] }; } } };

const electronConfMock = class Conf {
  constructor(options = {}) {
    this._name = options.name || 'conf';
    this._store = null;
  }
  get(key, fallback) {
    this._ensure();
    return key in this._store ? this._store[key] : fallback;
  }
  set(key, value) {
    this._ensure();
    this._store[key] = value;
  }
  _ensure() { if (!this._store) this._store = {}; }
};

for (const [id, exports] of [
  ['electron', electronMock],
  ['electron-conf', { Conf: electronConfMock }],
]) {
  const resolved = require.resolve(id);
  require.cache[resolved] = {
    id: resolved, filename: resolved, loaded: true, exports, path: resolved,
    children: [], parent: null, isPreloading: false,
  };
}

// ---- 加载被测模块 ----

const {
  setupCodebuddyCliHandlers,
  resetCodebuddyRuntime,
} = require('../../packages/agent/electron/codebuddyAgent');
const { CODEBUDDY_CHANNELS } = require('../../packages/agent/shared/ipcChannels');

const sender = {
  isDestroyed: () => false,
  send(channel, payload) { pushed.push({ channel, payload }); },
};

const pushed = [];
const invoke = async (channel, ...args) => {
  const fn = handlers.get(channel);
  if (!fn) throw new Error(`no handler for ${channel}`);
  return fn({ sender }, ...args);
};

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function main() {
  let failures = 0;
  const check = (label, ok, detail = '') => {
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail ? ' — ' + detail : ''}`);
    if (!ok) failures += 1;
  };

  setupCodebuddyCliHandlers();
  check('IPC registered', handlers.has(CODEBUDDY_CHANNELS.AGENT_QUERY)
    && handlers.has(CODEBUDDY_CHANNELS.CHECK_ENVIRONMENT)
    && handlers.has(CODEBUDDY_CHANNELS.SCAN_SESSIONS));

  // 1) 环境探测
  const envReport = await invoke(CODEBUDDY_CHANNELS.CHECK_ENVIRONMENT, false);
  console.log('  env:', JSON.stringify({
    node: envReport.node.version,
    npm: envReport.npm.version,
    codebuddy: { installed: envReport.codebuddy.installed, version: envReport.codebuddy.version, path: envReport.codebuddy.path },
    capabilities: envReport.codebuddy.capabilities,
    compatible: envReport.codebuddy.compatible,
  }));
  check('CLI detected & compatible', envReport.codebuddy.installed && envReport.codebuddy.compatible, `v${envReport.codebuddy.version}`);

  // 2) API config 通道（不回传 key 本体）
  await invoke(CODEBUDDY_CHANNELS.SET_API_CONFIG, { apiKey: '', baseUrl: '', model: 'hy4flash-free', permissionMode: 'auto' });
  const apiConfig = await invoke(CODEBUDDY_CHANNELS.GET_API_CONFIG);
  check('api config roundtrip', apiConfig.model === 'hy4flash-free' && apiConfig.permissionMode === 'auto' && apiConfig.hasApiKey === false);

  // 3) 会话发现
  const scan = await invoke(CODEBUDDY_CHANNELS.SCAN_SESSIONS, {});
  console.log(`  scan-sessions: ${scan.sessions.length} transcripts under ${scan.projectsDir}`);
  check('scan-sessions returns list', Array.isArray(scan.sessions));

  // 4) 真实一轮对话（官方免费模型，登录态由 CLI 自管；只读临时 cwd）
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-p1-smoke-'));
  fs.writeFileSync(path.join(workDir, 'smoke-note.txt'), 'codebuddy p1 smoke\n');
  pushed.length = 0;
  const query = await invoke(CODEBUDDY_CHANNELS.AGENT_QUERY, {
    prompt: '读取当前目录下 smoke-note.txt 的内容并原样告诉我是哪两个单词，格式：内容=<text>',
    cwd: workDir,
    sessionId: 'p1-smoke-1',
  });
  check('query accepted', query.accepted === true && Boolean(query.runId));

  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    if (pushed.some(p => p.channel === CODEBUDDY_CHANNELS.AGENT_DONE && p.payload.sessionId === 'p1-smoke-1')) break;
    await sleep(500);
  }
  const done = pushed.find(p => p.channel === CODEBUDDY_CHANNELS.AGENT_DONE && p.payload.sessionId === 'p1-smoke-1');
  check('AGENT_DONE received', Boolean(done), done ? `reason=${done.payload.reason} cliSessionId=${done.payload.cliSessionId.slice(-8)}` : 'timeout');

  const msgs = pushed.filter(p => p.channel === CODEBUDDY_CHANNELS.AGENT_MESSAGE).map(p => p.payload.msg);
  const init = msgs.find(m => m.type === 'system' && m.subtype === 'init');
  const assistantText = msgs.filter(m => m.type === 'assistant')
    .flatMap(m => m.message.content.map(b => b.text)).join('');
  const turnDone = msgs.find(m => m.type === 'turn.completed');
  const toolItems = msgs.filter(m => String(m.type).startsWith('item.') && m.item?.type !== 'reasoning' && m.item?.type !== 'error');
  const metrics = pushed.filter(p => p.channel === CODEBUDDY_CHANNELS.AGENT_METRICS);

  console.log('  stream summary:', JSON.stringify({
    pushedTotal: pushed.length,
    init: init ? { model: init.model, apiKeySource: init.apiKeySource } : null,
    assistantChars: assistantText.length,
    assistantPreview: assistantText.slice(0, 80),
    toolItems: toolItems.map(m => `${m.type}:${m.item.type}:${m.item.name || m.item.command || ''}`),
    metricsSamples: metrics.length,
    turn: turnDone ? { success: turnDone.success, subtype: turnDone.subtype } : null,
  }));
  check('init event forwarded (auth channel visible)', Boolean(init));
  check('assistant text streamed', assistantText.length > 0);
  check('turn.completed(success)', turnDone?.success === true);
  check('metrics streamed', metrics.length >= 1);

  // 5) abort 路径冒烟（第二 turn 立即中止）
  pushed.length = 0;
  await invoke(CODEBUDDY_CHANNELS.AGENT_QUERY, {
    prompt: '写一篇 3000 字的散文',
    cwd: workDir,
    sessionId: 'p1-smoke-2',
  });
  await sleep(4000);
  const abortResult = await invoke(CODEBUDDY_CHANNELS.AGENT_ABORT, 'p1-smoke-2');
  const abortDeadline = Date.now() + 30000;
  while (Date.now() < abortDeadline) {
    if (pushed.some(p => p.channel === CODEBUDDY_CHANNELS.AGENT_DONE && p.payload.sessionId === 'p1-smoke-2')) break;
    await sleep(300);
  }
  const abortDone = pushed.find(p => p.channel === CODEBUDDY_CHANNELS.AGENT_DONE && p.payload.sessionId === 'p1-smoke-2');
  const abortMsg = pushed.find(p => p.channel === CODEBUDDY_CHANNELS.AGENT_MESSAGE && p.payload.msg?.type === 'system' && p.payload.msg?.subtype === 'abort');
  check('abort: message + done(reason=aborted)', abortResult.ok === true && Boolean(abortMsg) && abortDone?.payload.reason === 'aborted');

  resetCodebuddyRuntime();
  console.log(failures === 0 ? '\nSMOKE OK' : `\nSMOKE FAILED (${failures} checks)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('SMOKE ERROR:', err);
  process.exit(1);
});
