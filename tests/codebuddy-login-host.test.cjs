'use strict';

/**
 * In-App Login 进程托管状态机单测（P2 批次 A）。
 * mock pty + mock 登录输出驱动（不依赖真实扫码与真实 pty）；
 * 登录文本形态来自 P0 fixtures（login-tty-clean.txt / A.6）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const {
  createCodebuddyLoginHost,
  probeCodebuddyLoginChannel,
  LOGIN_HOST_STATES,
} = require('../packages/agent/electron/codebuddy/loginHost');

function makeMockPty({ failSpawn = false } = {}) {
  const pty = {
    writes: [],
    killed: false,
    dataHandlers: [],
    exitHandlers: [],
    write(data) { this.writes.push(String(data)); },
    kill() { this.killed = true; },
    onData(cb) { this.dataHandlers.push(cb); },
    onExit(cb) { this.exitHandlers.push(cb); },
    emitData(text) { for (const cb of this.dataHandlers.slice()) cb(text); },
    emitExit() { for (const cb of this.exitHandlers.slice()) cb(); },
  };
  if (failSpawn) {
    return () => { throw new Error('spawn boom'); };
  }
  return () => pty;
}

/** 可手动 flush 的 delay：测试完全掌控时序推进（flush 后让 continuation 跑完） */
function makeManualClock() {
  const pending = [];
  return {
    delay: () => new Promise(resolve => { pending.push(resolve); }),
    async flush(count = 1) {
      const take = pending.splice(0, count);
      for (const r of take) r();
      await new Promise(resolve => setImmediate(resolve));
    },
    async flushAll() { await this.flush(pending.length); },
    pendingCount() { return pending.length; },
  };
}

const MENU_TEXT = '  Select login method:\r\n  ❯ Chinese Site\r\n    International Site';
const URL_TEXT = 'Browser didn\'t open? Use the url below to sign in:\r\nhttps://copilot.tencent.com/login?platform=CLI&state=0f1e2d3c-4b5a-4678-9abc-def012345678&version=2.185.0';

function createHarness({ checkLoginStorage = () => false } = {}) {
  const ptyFactory = makeMockPty();
  const clock = makeManualClock();
  const states = [];
  const host = createCodebuddyLoginHost({
    executablePath: 'C:/fake/codebuddy.cmd',
    cwd: 'D:/w',
    spawnPty: ptyFactory,
    checkLoginStorage,
    delay: clock.delay,
    timings: { storagePollIntervalMs: 5, storagePollTimeoutMs: 1000 },
    onState: (state, payload) => states.push({ state, payload }),
  });
  return { host, pty: ptyFactory(), clock, states };
}

test('happy path: trust → menu → URL ready → storage signal → logged-in', async () => {
  let storageFlag = false;
  const h = createHarness({ checkLoginStorage: () => storageFlag });
  await h.host.start();
  const pty = h.pty;
  await h.clock.flush(1); // trust settle → 写 '\r'
  assert.ok(pty.writes.includes('\r'));
  pty.emitData(MENU_TEXT); // METHOD_MENU → parser 自动 '\r'
  pty.emitData('Generating login URL...');
  pty.emitData('Waiting for auth... (Press ESC to cancel)');
  pty.emitData(URL_TEXT);

  assert.equal(h.host.state, LOGIN_HOST_STATES.URL_READY);
  assert.equal(h.host.authorizationUrl, 'https://copilot.tencent.com/login?platform=CLI&state=0f1e2d3c-4b5a-4678-9abc-def012345678&version=2.185.0');

  storageFlag = true;
  await new Promise(r => setTimeout(r, 40)); // storage 轮询命中
  assert.equal(h.host.state, LOGIN_HOST_STATES.EXITED);
  assert.ok(h.states.some(s => s.state === LOGIN_HOST_STATES.LOGGED_IN && s.payload.signal === 'local-storage'));
  assert.equal(pty.killed, true);
});

test('tui success text signal finishes login before storage polling hits', async () => {
  const h = createHarness();
  await h.host.start();
  const pty = h.pty;
  await h.clock.flush(1);
  pty.emitData(MENU_TEXT);
  pty.emitData('Generating login URL...');
  pty.emitData('Waiting for auth...');
  pty.emitData(URL_TEXT);
  assert.equal(h.host.state, LOGIN_HOST_STATES.URL_READY);
  pty.emitData('\x1b[32m  Login successful!  \x1b[0m');
  assert.equal(h.host.state, LOGIN_HOST_STATES.EXITED);
  assert.ok(h.states.some(s => s.state === LOGIN_HOST_STATES.LOGGED_IN && s.payload.signal === 'tui-text'));
  assert.equal(pty.killed, true);
});

test('already-logged-in banner (before any menu) finishes immediately', async () => {
  const h = createHarness();
  await h.host.start();
  const pty = h.pty;
  await h.clock.flush(1);
  pty.emitData('You are already logged in as user@example.com');
  assert.equal(h.host.state, LOGIN_HOST_STATES.EXITED);
  assert.ok(h.states.some(s => s.state === LOGIN_HOST_STATES.LOGGED_IN));
});

test('cancel from url-ready → cancelled + killed', async () => {
  const h = createHarness();
  await h.host.start();
  const pty = h.pty;
  await h.clock.flush(1);
  pty.emitData(MENU_TEXT);
  pty.emitData('Generating login URL...');
  pty.emitData('Waiting for auth...');
  pty.emitData(URL_TEXT);
  h.host.cancel();
  assert.equal(h.host.state, LOGIN_HOST_STATES.EXITED);
  assert.ok(h.states.some(s => s.state === LOGIN_HOST_STATES.CANCELLED));
  assert.equal(pty.killed, true);
  // 终态后 data 不再驱动状态机
  pty.emitData('Login successful');
  assert.equal(h.host.state, LOGIN_HOST_STATES.EXITED);
});

test('pty exit before login → failed(process-exited)', async () => {
  const h = createHarness();
  await h.host.start();
  const pty = h.pty;
  await h.clock.flush(1);
  pty.emitExit();
  assert.ok(h.states.some(s => s.state === LOGIN_HOST_STATES.FAILED && /process-exited/.test(s.payload.reason || '')));
});

test('login menu never appears → retries exhausted → failed', async () => {
  const h = createHarness();
  await h.host.start();
  const pty = h.pty;
  // 时序：trust(1) + 每轮 retry(2)：/login → half delay → \r → delay → check
  await h.clock.flush(1);
  for (let i = 0; i < 12; i += 1) await h.clock.flush(1);
  assert.ok(h.states.some(s => s.state === LOGIN_HOST_STATES.FAILED && /menu-not-detected/.test(s.payload.reason || '')));
  // /login 与 \r 分开发送（A.6 实证时序）
  assert.ok(pty.writes.includes('/login'));
  assert.ok(pty.writes.includes('\r'));
});

test('pty spawn failure → failed(pty-spawn-failed)', async () => {
  const states = [];
  const host = createCodebuddyLoginHost({
    executablePath: 'C:/nope/codebuddy.cmd',
    spawnPty: makeMockPty({ failSpawn: true }),
    delay: async () => {},
    onState: (state, payload) => states.push({ state, payload }),
  });
  await host.start();
  assert.ok(states.some(s => s.state === LOGIN_HOST_STATES.FAILED && s.payload.reason === 'pty-spawn-failed'));
});

test('start twice and cancel-before-start are guarded', async () => {
  const h = createHarness();
  const host2 = createCodebuddyLoginHost({
    executablePath: 'x',
    spawnPty: makeMockPty(),
    delay: async () => {},
  });
  await host2.start();
  await assert.rejects(() => host2.start(), /already started/);
  host2.cancel();
  assert.equal(host2.state, LOGIN_HOST_STATES.EXITED);

  const idle = createCodebuddyLoginHost({ executablePath: 'x', spawnPty: makeMockPty(), delay: async () => {} });
  idle.cancel(); // 未 start：no-op
  assert.equal(idle.state, LOGIN_HOST_STATES.IDLE);
  void h;
});

test('probeCodebuddyLoginChannel: init.apiKeySource decides official login', async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stdin = { end: data => { child.writtenStdin = data; } };
  child.kill = () => { child.killed = true; };
  const spawnCalls = [];
  const spawnImpl = (command, args, opts) => {
    spawnCalls.push({ command, args, env: opts.env });
    return child;
  };
  const promise = probeCodebuddyLoginChannel({
    executablePath: 'C:/fake/codebuddy.cmd',
    apiKey: 'TEST-KEY',
    env: { PATH: 'x' },
    spawnImpl,
    timeoutMs: 1000,
  });
  // cmd shim 形态 + 鉴权环境变量注入
  assert.equal(spawnCalls[0].command, 'cmd.exe');
  assert.deepEqual(spawnCalls[0].args, ['/c', 'C:/fake/codebuddy.cmd', '-p', '--output-format', 'stream-json']);
  assert.equal(spawnCalls[0].env.CODEBUDDY_API_KEY, 'TEST-KEY');
  assert.equal(child.writtenStdin, 'ping');
  child.stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', apiKeySource: 'copilot.tencent.com', model: 'hy4flash-free' })}\n`);
  const result = await promise;
  assert.deepEqual(
    { ok: result.ok, official: result.official, apiKeySource: result.apiKeySource, model: result.model },
    { ok: true, official: true, apiKeySource: 'copilot.tencent.com', model: 'hy4flash-free' },
  );
});

test('probeCodebuddyLoginChannel: exit before init → not ok', async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stdin = { end: () => {} };
  child.kill = () => {};
  const promise = probeCodebuddyLoginChannel({
    executablePath: '/usr/local/bin/codebuddy',
    spawnImpl: () => child,
    timeoutMs: 500,
  });
  child.emit('exit', 0);
  const result = await promise;
  assert.equal(result.ok, false);
});
