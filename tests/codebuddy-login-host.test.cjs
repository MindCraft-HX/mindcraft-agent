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
  isLoginSuccessText,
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

/**
 * @param {object} [opts]
 * @param {() => string} [opts.readLoginStorageFingerprint] 登录标志 entry 的内容指纹（'' = 尚不存在）
 * @param {Function} [opts.spawnPty]
 */
function createHarness({ readLoginStorageFingerprint = () => '', spawnPty } = {}) {
  const ptyFactory = spawnPty || makeMockPty();
  const clock = makeManualClock();
  const states = [];
  const host = createCodebuddyLoginHost({
    executablePath: 'C:/fake/codebuddy.cmd',
    cwd: 'D:/w',
    spawnPty: ptyFactory,
    readLoginStorageFingerprint,
    delay: clock.delay,
    timings: { storagePollIntervalMs: 5, storagePollTimeoutMs: 1000 },
    onState: (state, payload) => states.push({ state, payload }),
  });
  return { host, pty: ptyFactory(), clock, states };
}

/** 登录菜单 → URL 就绪（信任对话框已确认之后） */
function emitUrlSequence(pty) {
  pty.emitData(MENU_TEXT); // METHOD_MENU → parser 自动 '\r'
  pty.emitData('Generating login URL...');
  pty.emitData('Waiting for auth... (Press ESC to cancel)');
  pty.emitData(URL_TEXT);
}

/** 信任对话框 → 登录菜单 → URL 就绪 */
async function driveToUrlReady(h) {
  await h.host.start();
  await h.clock.flush(1); // trust settle → 写 '\r'
  emitUrlSequence(h.pty);
  assert.equal(h.host.state, LOGIN_HOST_STATES.URL_READY);
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

test('happy path: trust → menu → URL ready → storage signal → logged-in', async () => {
  let fingerprint = ''; // 未登录机器：登录标志 entry 尚不存在
  const h = createHarness({ readLoginStorageFingerprint: () => fingerprint });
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

  fingerprint = 'fp-after-scan';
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

// ---------------------------------------------------------------------------
// 上线前审查 D3：② 信号必须有基线；① 信号排除否定形态
// ---------------------------------------------------------------------------

test('D3: a login entry that already existed is NOT a success signal by itself', async () => {
  // 修复前：entry 存在即 LOGGED_IN——已登录机器上 URL 就绪后的第一个轮询周期就判成功
  const h = createHarness({ readLoginStorageFingerprint: () => 'fp-existing' });
  await driveToUrlReady(h);
  await sleep(60); // 远超一个轮询周期（5ms）
  assert.equal(h.host.state, LOGIN_HOST_STATES.URL_READY, '指纹没变：仍在等用户扫码');
  assert.equal(h.states.some(s => s.state === LOGIN_HOST_STATES.LOGGED_IN), false);
  h.host.cancel();
  assert.equal(h.host.state, LOGIN_HOST_STATES.EXITED);
});

test('D3: the login entry appearing on a machine without one is a success signal', async () => {
  let fingerprint = '';
  const h = createHarness({ readLoginStorageFingerprint: () => fingerprint });
  await driveToUrlReady(h);
  await sleep(40);
  assert.equal(h.host.state, LOGIN_HOST_STATES.URL_READY);

  fingerprint = 'fp-new-login';
  await sleep(40);
  assert.equal(h.host.state, LOGIN_HOST_STATES.EXITED);
  assert.ok(h.states.some(s => s.state === LOGIN_HOST_STATES.LOGGED_IN && s.payload.signal === 'local-storage'));
  assert.equal(h.pty.killed, true);
});

test('D3: a content change of a pre-existing entry is a success signal (account switch / re-login)', async () => {
  let fingerprint = 'fp-old-account';
  const h = createHarness({ readLoginStorageFingerprint: () => fingerprint });
  await driveToUrlReady(h);
  await sleep(40);
  assert.equal(h.host.state, LOGIN_HOST_STATES.URL_READY);

  fingerprint = 'fp-new-account';
  await sleep(40);
  assert.equal(h.host.state, LOGIN_HOST_STATES.EXITED);
  assert.ok(h.states.some(s => s.state === LOGIN_HOST_STATES.LOGGED_IN && s.payload.signal === 'local-storage'));
});

test('D3: baseline is taken before the pty is spawned and refreshed when the URL is ready', async () => {
  const reads = [];
  let spawnCount = 0;
  let fingerprint = 'fp-existing';
  const ptyFactory = makeMockPty();
  const clock = makeManualClock();
  const states = [];
  const host = createCodebuddyLoginHost({
    executablePath: 'C:/fake/codebuddy.cmd',
    cwd: 'D:/w',
    spawnPty: (...args) => { spawnCount += 1; return ptyFactory(...args); },
    readLoginStorageFingerprint: () => { reads.push({ afterSpawn: spawnCount > 0 }); return fingerprint; },
    delay: clock.delay,
    timings: { storagePollIntervalMs: 5, storagePollTimeoutMs: 1000 },
    onState: (state, payload) => states.push({ state, payload }),
  });
  await host.start();
  assert.equal(reads.length, 1);
  assert.equal(reads[0].afterSpawn, false, '基线早于 pty 拉起');

  // CLI 启动期间的写入（spawn 之后、URL 就绪之前）：刷新后的基线已包含它
  fingerprint = 'fp-cli-startup-write';
  await clock.flush(1);
  emitUrlSequence(ptyFactory());
  assert.equal(host.state, LOGIN_HOST_STATES.URL_READY);
  assert.equal(reads.length, 2, 'URL 就绪时刷新基线');
  await sleep(60);
  assert.equal(host.state, LOGIN_HOST_STATES.URL_READY, '启动写入不算本次登录');

  // URL 就绪之后的指纹变化（用户扫码落盘）才算
  fingerprint = 'fp-login';
  await sleep(40);
  assert.equal(host.state, LOGIN_HOST_STATES.EXITED);
  assert.ok(states.some(s => s.state === LOGIN_HOST_STATES.LOGGED_IN && s.payload.signal === 'local-storage'));
});

test('D3: fingerprint reader failures never crash the login flow', async () => {
  let calls = 0;
  const h = createHarness({ readLoginStorageFingerprint: () => { calls += 1; throw new Error('EACCES'); } });
  await driveToUrlReady(h);
  await sleep(40);
  assert.equal(h.host.state, LOGIN_HOST_STATES.URL_READY);
  assert.ok(calls >= 2);
  h.host.cancel();
  assert.equal(h.host.state, LOGIN_HOST_STATES.EXITED);
});

test('D3: auth wait timeout without any storage change → failed(auth-wait-timeout)', async () => {
  // 已登录机器 + 指纹不变 + 没有扫码：不能再秒判成功，必须走到超时
  const ptyFactory = makeMockPty();
  const clock = makeManualClock();
  const states = [];
  const host = createCodebuddyLoginHost({
    executablePath: 'C:/fake/codebuddy.cmd',
    cwd: 'D:/w',
    spawnPty: ptyFactory,
    readLoginStorageFingerprint: () => 'fp-existing',
    delay: clock.delay,
    timings: { storagePollIntervalMs: 5, storagePollTimeoutMs: 30 },
    onState: (state, payload) => states.push({ state, payload }),
  });
  await host.start();
  await clock.flush(1);
  const pty = ptyFactory();
  emitUrlSequence(pty);
  assert.equal(host.state, LOGIN_HOST_STATES.URL_READY);
  await sleep(80);
  assert.ok(states.some(s => s.state === LOGIN_HOST_STATES.FAILED && s.payload.reason === 'auth-wait-timeout'));
  assert.equal(states.some(s => s.state === LOGIN_HOST_STATES.LOGGED_IN), false);
  assert.equal(host.state, LOGIN_HOST_STATES.EXITED);
});

test('D3: "not logged in" style hints are not success text', () => {
  for (const text of [
    'You are not logged in. Please run /login first.',
    'not logged in',
    'Never logged in on this machine',
    "You aren't logged in",
    "User hasn't been logged in yet",
    '\x1b[31m  not logged in  \x1b[0m',
  ]) {
    assert.equal(isLoginSuccessText(text), false, `not a success text: ${text}`);
  }
  for (const text of [
    'Login successful!',
    '\x1b[32m  Login successful!  \x1b[0m',
    'You are already logged in as user@example.com',
    'login was successful',
    '登录成功',
    'not logged in before — now Login successful',
  ]) {
    assert.equal(isLoginSuccessText(text), true, `success text: ${text}`);
  }
});

test('D3: a "not logged in" hint printed by the TUI does not finish the login', async () => {
  const h = createHarness({ readLoginStorageFingerprint: () => 'fp-existing' });
  await driveToUrlReady(h);
  h.pty.emitData('\x1b[33m You are not logged in. Run /login to authenticate.\x1b[0m');
  await sleep(40);
  assert.equal(h.host.state, LOGIN_HOST_STATES.URL_READY);
  assert.equal(h.states.some(s => s.state === LOGIN_HOST_STATES.LOGGED_IN), false);
  h.host.cancel();
});

test('D3: success text split across two pty chunks is still detected', async () => {
  const h = createHarness();
  await driveToUrlReady(h);
  h.pty.emitData('\x1b[32m  Login succ');
  assert.equal(h.host.state, LOGIN_HOST_STATES.URL_READY);
  h.pty.emitData('essful!  \x1b[0m');
  assert.equal(h.host.state, LOGIN_HOST_STATES.EXITED);
  assert.ok(h.states.some(s => s.state === LOGIN_HOST_STATES.LOGGED_IN && s.payload.signal === 'tui-text'));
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
    env: { PATH: 'x', codebuddy_api_key: 'old-lower', CodeBuddy_Base_Url: 'https://old.invalid' },
    spawnImpl,
    timeoutMs: 1000,
  });
  // cmd shim 形态 + 鉴权环境变量注入
  assert.equal(spawnCalls[0].command, 'cmd.exe');
  assert.deepEqual(spawnCalls[0].args, ['/c', 'C:/fake/codebuddy.cmd', '-p', '--output-format', 'stream-json']);
  assert.equal(spawnCalls[0].env.CODEBUDDY_API_KEY, 'TEST-KEY');
  for (const key of Object.keys(spawnCalls[0].env)) {
    if (key !== 'CODEBUDDY_API_KEY') assert.doesNotMatch(key, /^codebuddy_api_key$/i);
    assert.doesNotMatch(key, /^codebuddy_base_url$/i);
  }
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


// ── 本地登录态 / 账号模型目录 / 登出托管 ───────────────────────────────────────

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  createCodebuddyLogoutHost,
  LOGOUT_HOST_STATES,
} = require('../packages/agent/electron/codebuddy/loginHost')
const {
  readCodebuddyLoginState,
  readLoginStorageFingerprint,
  readLoginStateFingerprint,
  publicAccountInfo,
  maskAccountId,
} = require('../packages/agent/electron/codebuddy/loginStorage')

function seedAccountEntry(homeDir, overrides = {}) {
  const dir = path.join(homeDir, '.codebuddy', 'local_storage')
  fs.mkdirSync(dir, { recursive: true })
  const payload = [{
    userId: overrides.userId || 'user-fixture-abcd1234',
    ts: overrides.ts || 1700000000000,
    data: {
      nickname: overrides.nickname || '',
      agents: [{ name: 'cli', models: overrides.models || ['hy4flash', 'hy4flash-free', 'glm-5.3'] }],
      models: overrides.details || [
        { id: 'hy4flash', name: 'Hy4 Flash', credits: 'x1.00' },
        { id: 'hy4flash-free', name: 'Hy4 Flash Free', credits: 'x0.00' },
        { id: 'glm-5.3', name: 'GLM 5.3', credits: 'x2.00' },
      ],
    },
  }]
  const raw = JSON.stringify(payload).padEnd(4096, ' ')
  fs.writeFileSync(path.join(dir, 'entry_account.info'), raw)
  return raw
}

test('loginStorage: reads account catalog from local_storage with free default model and full account id', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-cb-home-'))
  try {
    seedAccountEntry(home)
    const state = readCodebuddyLoginState({ homeDir: home, platform: 'win32' })
    assert.equal(state.loggedIn, true, 'no extension data dir ⇒ legacy compatibility falls back to the login flag')
    assert.equal(state.hasStorage, true)
    assert.equal(state.credentialStatus, 'absent_dir')
    assert.equal(state.accountId, 'user-fixture-abcd1234', 'full userId is shown by default (no default truncation)')
    assert.equal(state.hasAccountId, true)
    assert.deepEqual(state.modelIds, ['hy4flash', 'hy4flash-free', 'glm-5.3'])
    assert.equal(state.defaultModel, 'hy4flash-free', 'free model preferred as account default')
    assert.deepEqual(state.freeModelIds, ['hy4flash-free'])
    assert.equal(state.modelDetails.length, 3)
    assert.equal(state.modelsUpdatedAt, 1700000000000)
    const pub = publicAccountInfo(state)
    assert.deepEqual(pub, { name: '', id: 'user-fixture-abcd1234' })
    assert.equal(maskAccountId('user-fixture-abcd1234'), '••••1234', 'masking remains available as an explicit helper')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('loginStorage: credential file, logout marker and missing credential decide loggedIn truthfully', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-cb-cred-'))
  try {
    seedAccountEntry(home)
    const authDir = path.join(home, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
    fs.mkdirSync(authDir, { recursive: true })
    let state = readCodebuddyLoginState({ homeDir: home, platform: 'win32' })
    assert.equal(state.loggedIn, false, 'extension auth dir exists but credential file is missing')
    assert.equal(state.credentialStatus, 'missing')
    const authFile = path.join(authDir, 'Tencent-Cloud.coding-copilot.info')
    fs.writeFileSync(authFile, 'fixture-credential-placeholder')
    state = readCodebuddyLoginState({ homeDir: home, platform: 'win32' })
    assert.equal(state.loggedIn, true)
    assert.equal(state.credentialStatus, 'active')
    fs.writeFileSync(`${authFile}.logged-out`, '')
    state = readCodebuddyLoginState({ homeDir: home, platform: 'win32' })
    assert.equal(state.loggedIn, false, 'CLI logout marker means signed out even if entries linger')
    assert.equal(state.credentialStatus, 'logged_out')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('loginStorage: small or userId-less entries and corrupt JSON never fabricate models', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-cb-bad-'))
  try {
    const dir = path.join(home, '.codebuddy', 'local_storage')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'entry_small.info'), JSON.stringify([{ userId: 'u', data: { agents: [{ models: ['fake'] }] } }]))
    assert.equal(readCodebuddyLoginState({ homeDir: home, platform: 'win32' }).loggedIn, false)
    fs.writeFileSync(path.join(dir, 'entry_bad.info'), 'not json'.padEnd(4096, ' '))
    const state = readCodebuddyLoginState({ homeDir: home, platform: 'win32' })
    assert.equal(state.modelIds.length, 0)
    assert.equal(state.defaultModel, '')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('logout host: drives CLI TUI /logout and resolves only after the read-only login state turns false', async () => {
  const ptyFactory = makeMockPty()
  const pty = ptyFactory()
  const states = []
  let loggedIn = true
  const host = createCodebuddyLogoutHost({
    executablePath: 'C:/fake/codebuddy.cmd',
    cwd: 'D:/w',
    spawnPty: () => pty,
    readLoggedInState: () => loggedIn,
    timings: { trustSettleDelayMs: 0, retryDelayMs: 1, pollIntervalMs: 1, timeoutMs: 1000 },
    onState: state => states.push(state),
  })
  const pending = host.start()
  const writeDeadline = Date.now() + 300
  while (!pty.writes.includes('\r') && Date.now() < writeDeadline) await new Promise(resolve => setTimeout(resolve, 2))
  assert.ok(pty.writes.includes('\r'), 'trust prompt is confirmed first')
  const waitStateDeadline = Date.now() + 300
  while (!states.includes(LOGOUT_HOST_STATES.WAITING) && Date.now() < waitStateDeadline) await new Promise(resolve => setTimeout(resolve, 2))
  assert.ok(states.includes(LOGOUT_HOST_STATES.WAITING), 'logout host reaches waiting state before the TUI result arrives')
  loggedIn = false
  pty.emitData('Logged out')
  const result = await pending
  assert.equal(result.ok, true)
  assert.equal(result.state, LOGOUT_HOST_STATES.DONE)
  assert.ok(states.includes(LOGOUT_HOST_STATES.WAITING))
  assert.equal(pty.killed, true)
})

test('logout host: spawn failure and cancel are reported as failures, never as success', async () => {
  const failed = createCodebuddyLogoutHost({
    executablePath: 'C:/fake/codebuddy.cmd',
    spawnPty: () => { throw new Error('spawn boom') },
    timings: { trustSettleDelayMs: 0, retryDelayMs: 1, timeoutMs: 50 },
  })
  const failure = await failed.start()
  assert.equal(failure.ok, false)
  assert.equal(failure.reason, 'pty-spawn-failed')
  assert.match(failure.error, /spawn boom/)

  const ptyFactory = makeMockPty()
  const pty = ptyFactory()
  const cancelled = createCodebuddyLogoutHost({
    executablePath: 'C:/fake/codebuddy.cmd',
    spawnPty: () => pty,
    readLoggedInState: () => true,
    timings: { trustSettleDelayMs: 50, retryDelayMs: 5, timeoutMs: 100 },
  })
  const pending = cancelled.start()
  cancelled.cancel()
  const result = await pending
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'user_cancelled')
})


// ── 真实登录完成信号：CLI 只写/替换凭据文件、local_storage 不变化 ─────────────────

test('credential write completes login even when the storage fingerprint is unchanged', async () => {
  const ptyFactory = makeMockPty()
  const clock = makeManualClock()
  const states = []
  let stateFingerprint = 'state-before-scan'
  let loggedIn = false
  const host = createCodebuddyLoginHost({
    executablePath: 'C:/fake/codebuddy.cmd',
    cwd: 'D:/w',
    spawnPty: ptyFactory,
    readLoginStorageFingerprint: () => 'storage-unchanged',
    readLoginStateFingerprint: () => stateFingerprint,
    readLoggedInState: () => loggedIn,
    delay: clock.delay,
    timings: { storagePollIntervalMs: 5, storagePollTimeoutMs: 1000 },
    onState: (state, payload) => states.push({ state, payload }),
  })
  await host.start()
  await clock.flush(1)
  emitUrlSequence(ptyFactory())
  assert.equal(host.state, LOGIN_HOST_STATES.URL_READY)
  await sleep(30)
  assert.equal(host.state, LOGIN_HOST_STATES.URL_READY, 'still waiting before credential lands')

  // 真实 CLI 形态：扫码完成后只写凭据文件（登录标志条目未变）
  stateFingerprint = 'state-after-credential'
  loggedIn = true
  await sleep(40)
  assert.equal(host.state, LOGIN_HOST_STATES.EXITED)
  assert.ok(states.some(s => s.state === LOGIN_HOST_STATES.LOGGED_IN && s.payload.signal === 'login-state'))
  assert.equal(ptyFactory().killed, true)
})

test('re-login on an already signed-in machine waits for a fingerprint change, then completes', async () => {
  const ptyFactory = makeMockPty()
  const clock = makeManualClock()
  const states = []
  let stateFingerprint = 'already-signed-in'
  const readLoggedInState = () => true
  const host = createCodebuddyLoginHost({
    executablePath: 'C:/fake/codebuddy.cmd',
    cwd: 'D:/w',
    spawnPty: ptyFactory,
    readLoginStorageFingerprint: () => 'storage',
    readLoginStateFingerprint: () => stateFingerprint,
    readLoggedInState,
    delay: clock.delay,
    timings: { storagePollIntervalMs: 5, storagePollTimeoutMs: 1000 },
    onState: (state, payload) => states.push({ state, payload }),
  })
  await host.start()
  await clock.flush(1)
  emitUrlSequence(ptyFactory())
  await sleep(30)
  assert.equal(host.state, LOGIN_HOST_STATES.URL_READY, 'being logged in before the flow must not auto-complete')
  stateFingerprint = 'new-account-after-login'
  await sleep(40)
  assert.equal(host.state, LOGIN_HOST_STATES.EXITED)
  assert.ok(states.some(s => s.state === LOGIN_HOST_STATES.LOGGED_IN && s.payload.signal === 'login-state'))
})

test('isolated real loginStorage: credential file appearing after URL-ready completes login without storage change', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-cb-realflow-'))
  try {
    // 模拟 CLI 启动后已写入账号目录，但凭据目录存在且凭据文件尚未出现（未登录）
    seedAccountEntry(home)
    const authDir = path.join(home, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
    fs.mkdirSync(authDir, { recursive: true })
    const authFile = path.join(authDir, 'Tencent-Cloud.coding-copilot.info')
    const opts = { homeDir: home, platform: 'win32' }
    assert.equal(readCodebuddyLoginState(opts).loggedIn, false, 'no credential yet')
    const storageBefore = readLoginStorageFingerprint(home)

    const ptyFactory = makeMockPty()
    const clock = makeManualClock()
    const states = []
    const host = createCodebuddyLoginHost({
      executablePath: 'C:/fake/codebuddy.cmd',
      cwd: 'D:/w',
      spawnPty: ptyFactory,
      readLoginStorageFingerprint: () => readLoginStorageFingerprint(home),
      readLoginStateFingerprint: () => readLoginStateFingerprint(opts),
      readLoggedInState: () => readCodebuddyLoginState(opts).loggedIn,
      delay: clock.delay,
      timings: { storagePollIntervalMs: 10, storagePollTimeoutMs: 1000 },
      onState: (state, payload) => states.push({ state, payload }),
    })
    await host.start()
    await clock.flush(1)
    emitUrlSequence(ptyFactory())
    assert.equal(host.state, LOGIN_HOST_STATES.URL_READY)
    await sleep(30)
    assert.equal(host.state, LOGIN_HOST_STATES.URL_READY)

    // 登录完成：仅新增凭据文件；local_storage 条目指纹保持不变（与真实 CLI 产物一致）
    fs.writeFileSync(authFile, 'fixture-credential-placeholder')
    assert.equal(readLoginStorageFingerprint(home), storageBefore, 'storage fingerprint unchanged')
    assert.equal(readCodebuddyLoginState(opts).loggedIn, true)
    const deadline = Date.now() + 500
    while (host.state !== LOGIN_HOST_STATES.EXITED && Date.now() < deadline) await sleep(10)
    assert.equal(host.state, LOGIN_HOST_STATES.EXITED)
    assert.ok(states.some(s => s.state === LOGIN_HOST_STATES.LOGGED_IN && s.payload.signal === 'login-state'))
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('process exit right after credential write counts as success, not process-exited failure', async () => {
  const ptyFactory = makeMockPty()
  const pty = ptyFactory()
  const states = []
  let loggedIn = false
  const host = createCodebuddyLoginHost({
    executablePath: 'C:/fake/codebuddy.cmd',
    cwd: 'D:/w',
    spawnPty: () => pty,
    readLoginStorageFingerprint: () => 'storage',
    readLoginStateFingerprint: () => (loggedIn ? 'after' : 'before'),
    readLoggedInState: () => loggedIn,
    delay: async () => {},
    timings: { storagePollIntervalMs: 500, storagePollTimeoutMs: 1000 },
    onState: (state, payload) => states.push({ state, payload }),
  })
  await host.start()
  pty.emitData(MENU_TEXT)
  pty.emitData('Generating login URL...')
  pty.emitData('Waiting for auth...')
  pty.emitData(URL_TEXT)
  assert.equal(host.state, LOGIN_HOST_STATES.URL_READY)
  loggedIn = true
  pty.emitExit()
  assert.ok(states.some(s => s.state === LOGIN_HOST_STATES.LOGGED_IN))
  assert.equal(states.some(s => s.payload?.reason === 'process-exited'), false)
})
