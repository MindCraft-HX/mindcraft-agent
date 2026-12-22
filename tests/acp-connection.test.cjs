'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { PassThrough } = require('node:stream');
const {
  JsonRpcConnection,
  NdjsonSplitter,
  terminateProcessTree,
} = require('../packages/agent/electron/shared/acp/jsonRpcConnection');

const FAKE_SERVER = String.raw`
const scenario = process.argv[1] || 'normal';
let input = '';
let nextServerRequest = 1;
const agentAnswers = [];
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const update = (sessionId, update) => ({jsonrpc:'2.0',method:'session/update',params:{sessionId,update}});
const result = (id, value) => ({jsonrpc:'2.0',id,result:value});
const initialize = id => ({protocolVersion:1,agentCapabilities:{loadSession:true,promptCapabilities:{image:true}}});
function onRequest(message) {
  const {id, method, params} = message;
  if (method === 'initialize') {
    if (scenario === 'silent') return;
    if (scenario === 'invalid-json') {
      process.stdout.write('not-json token=server-secret-value\n');
      return;
    }
    if (scenario === 'crash') {
      process.stderr.write('verbose line\n'.repeat(200));
      process.stderr.write('api_key=super-secret-value Authorization: Bearer abcdefghijklmnop\n');
      process.exit(7);
      return;
    }
    const response = result(id, initialize(id));
    if (scenario === 'framing') {
      const text = JSON.stringify(response);
      process.stdout.write(text.slice(0, 37));
      setTimeout(() => process.stdout.write(text.slice(37) + '\n'), 15);
    } else {
      send(response);
    }
    if (scenario === 'agent-requests') {
      for (const methodName of ['client/work','client/fail','client/missing']) {
        send({jsonrpc:'2.0',id:'server-' + nextServerRequest++,method:methodName,params:{value:21}});
      }
    }
    return;
  }
  if (method === 'test/echo') { send(result(id, {echo:params})); return; }
  if (method === 'session/list') {
    if (scenario === 'timeout') {
      setTimeout(() => send(result(id, {sessions:[{sessionId:'late'}]})), 180);
      return;
    }
    send(result(id, {sessions:[]}));
    return;
  }
  if (method === 'session/new') {
    const response = result(id, {sessionId:'session-framing'});
    const notification = update('session-framing',{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'中文粘包'}});
    if (scenario === 'framing') {
      process.stdout.write(JSON.stringify(notification) + '\n' + JSON.stringify(response) + '\n');
    } else {
      send(response);
    }
    return;
  }
  send({jsonrpc:'2.0',id,error:{code:-32601,message:'Method not found'}});
}
process.stdin.on('data', chunk => {
  input += chunk;
  let index;
  while ((index = input.indexOf('\n')) >= 0) {
    const line = input.slice(0,index);
    input = input.slice(index + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method) onRequest(message);
    else if (String(message.id).startsWith('server-')) {
      agentAnswers.push(message);
      if (agentAnswers.length === 3) {
        send({jsonrpc:'2.0',method:'test/agentRequestResults',params:{answers:agentAnswers}});
      }
    }
  }
});
if (scenario !== 'ignore-eof') process.stdin.on('end', () => process.exit(0));
`;

function waitForEvent(emitter, name) {
  return new Promise(resolve => emitter.once(name, resolve));
}

function createConnection(scenario, options = {}) {
  return new JsonRpcConnection({
    command: process.execPath,
    args: ['-e', FAKE_SERVER, scenario],
    env: {},
    startupTimeoutMs: 5_000,
    requestTimeoutMs: 5_000,
    shutdownGraceMs: 100,
    killWaitMs: 300,
    ...options,
  });
}

test('ndjson splitter handles UTF-8 half lines, sticky frames and CRLF', () => {
  const splitter = new NdjsonSplitter();
  const source = Buffer.from('{"text":"中文"}\r\n{"id":2}\n{"tail":true}', 'utf8');
  const splitAt = source.indexOf(Buffer.from('中')) + 1;
  assert.deepEqual(splitter.push(source.subarray(0, splitAt)), []);
  assert.deepEqual(splitter.push(source.subarray(splitAt)), ['{"text":"中文"}', '{"id":2}']);
  assert.deepEqual(splitter.end(), ['{"tail":true}']);
});

test('connection decodes split initialize response and sticky notification/response', async t => {
  const connection = createConnection('framing');
  t.after(() => connection.close());
  const notifications = [];
  connection.onNotification('session/update', params => notifications.push(params));
  const initialized = await connection.request('initialize', {});
  assert.equal(initialized.protocolVersion, 1);
  const created = await connection.request('session/new', {});
  assert.equal(created.sessionId, 'session-framing');
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].update.content.text, '中文粘包');
});

test('agent requests run concurrently and unknown/failing handlers get JSON-RPC errors', async t => {
  const connection = createConnection('agent-requests');
  t.after(() => connection.close());
  let resolveWork;
  let markWorkStarted;
  const workStarted = new Promise(resolve => { markWorkStarted = resolve; });
  connection.onRequest('client/work', async params => {
    markWorkStarted();
    await new Promise(resolve => { resolveWork = resolve; });
    return { doubled: params.value * 2 };
  });
  connection.onRequest('client/fail', () => { throw new Error('handler exploded'); });
  const notificationPromise = once(connection, 'notification');
  const initializing = connection.request('initialize', {});
  await workStarted;
  // work 未完成时 fail 与 missing 已能独立应答；现在释放 work。
  resolveWork();
  await initializing;
  const [message] = await notificationPromise;
  assert.equal(message.method, 'test/agentRequestResults');
  const answers = message.params.answers;
  assert.deepEqual(answers.find(item => item.id === 'server-1').result, { doubled: 42 });
  assert.equal(answers.find(item => item.id === 'server-2').error.code, -32603);
  assert.match(answers.find(item => item.id === 'server-2').error.message, /handler exploded/);
  assert.equal(answers.find(item => item.id === 'server-3').error.code, -32601);
});

test('request timeout rejects only that request and late response is non-fatal', async t => {
  const connection = createConnection('timeout');
  t.after(() => connection.close());
  await connection.request('initialize', {});
  const unknownResponses = [];
  connection.on('unknownResponse', message => unknownResponses.push(message));
  await assert.rejects(
    connection.request('session/list', {}, { timeoutMs: 25 }),
    error => error.code === 'ACP_REQUEST_TIMEOUT' && error.method === 'session/list',
  );
  assert.deepEqual(await connection.request('test/echo', { ok: true }), { echo: { ok: true } });
  await new Promise(resolve => setTimeout(resolve, 220));
  assert.equal(unknownResponses.length, 1);
});

test('startup watchdog terminates a process that never produces stdout', async t => {
  const connection = createConnection('silent', { startupTimeoutMs: 40, killWaitMs: 100 });
  t.after(() => connection.close({ graceMs: 0, killWaitMs: 100 }));
  const error = await waitForEvent(connection, 'error');
  const closePromise = once(connection, 'close');
  assert.equal(error.code, 'ACP_STARTUP_TIMEOUT');
  await closePromise;
  assert.equal(connection.closed, true);
  await connection.close({ graceMs: 0, killWaitMs: 20 });
});

test('process crash rejects pending request with bounded, credential-masked stderr tail', async t => {
  const connection = createConnection('crash', {
    secrets: ['super-secret-value'],
    stderrTailChars: 500,
  });
  t.after(() => connection.close({ graceMs: 0, killWaitMs: 100 }));
  await assert.rejects(connection.request('initialize', {}), error => {
    assert.equal(error.code, 'ACP_CONNECTION_CLOSED');
    assert.equal(error.exitCode, 7);
    assert.ok(error.stderrTail.length <= 501);
    assert.match(error.stderrTail, /api_key=\*\*\*/);
    assert.match(error.stderrTail, /Authorization: \*\*\*/);
    assert.doesNotMatch(error.stderrTail, /super-secret-value|abcdefghijklmnop/);
    return true;
  });
  await connection.close();
});

test('invalid stdout fails the connection without leaking credential-shaped text', async t => {
  const connection = createConnection('invalid-json');
  t.after(() => connection.close({ graceMs: 0, killWaitMs: 100 }));
  const errorPromise = waitForEvent(connection, 'error');
  connection.request('initialize', {}).catch(() => {});
  const error = await errorPromise;
  assert.equal(error.code, 'ACP_INVALID_STDOUT');
  assert.match(error.message, /token=\*\*\*/);
  assert.doesNotMatch(error.message, /server-secret-value/);
  await connection.close({ graceMs: 0, killWaitMs: 100 });
});

test('close is bounded when child ignores stdin EOF and then needs termination', async t => {
  const connection = createConnection('ignore-eof', { shutdownGraceMs: 20, killWaitMs: 200 });
  t.after(() => connection.close({ graceMs: 0, killWaitMs: 200 }));
  await connection.request('initialize', {});
  const started = Date.now();
  const info = await connection.close();
  assert.ok(Date.now() - started < 1_000);
  assert.equal(connection.closed, true);
  assert.ok(info);
});

test('forced close releases stdio and child handle even when no exit event arrives', async t => {
  // close() 的宽限与强杀等待靠的是 unref 的定时器（settleWithin / #armForcedClose；产品有意为之，
  // 杀不掉的子进程不能拖住 Electron 主进程退出）。这里的 child 是假的，不会发 exit，本条的等待只有这些
  // unref 定时器在计时。事件循环里若没有别的 ref 句柄，它们不会被触发：进程在第一次 await 后就没有
  // 可做的事，node:test 于是报 “Promise resolution is still pending but the event loop has already
  // resolved”，把本条和后面还没轮到的用例都记为 cancelled（2026-12-19 整套运行里多次出现，单独跑该
  // 文件时不出现——那时前几条用例留下的 taskkill 进程恰好还活着，顺手撑住了事件循环）。
  // 这里挂一个 ref 的保活句柄，让本条的等待只取决于自己的定时器；产品模块的行为不变。
  const keepAlive = setInterval(() => {}, 1_000);
  t.after(() => clearInterval(keepAlive));
  const child = new EventEmitter();
  child.pid = 778;
  child.exitCode = null;
  child.killed = false;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  let unrefCalled = false;
  child.unref = () => { unrefCalled = true; };
  const connection = new JsonRpcConnection({
    command: 'fake-agent',
    env: {},
    platform: 'win32',
    spawnImpl() { return child; },
    execFileImpl() {},
    startupTimeoutMs: 0,
    shutdownGraceMs: 10,
    killWaitMs: 20,
  });
  const info = await connection.close();
  assert.equal(info.forced, true);
  assert.equal(unrefCalled, true);
  assert.equal(child.stdin.destroyed, true);
  assert.equal(child.stdout.destroyed, true);
  assert.equal(child.stderr.destroyed, true);
});

test('Windows process-tree termination uses taskkill /t /f', () => {
  const child = new EventEmitter();
  child.pid = 777;
  child.exitCode = null;
  child.killed = false;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const calls = [];
  assert.equal(terminateProcessTree(child, {
    platform: 'win32',
    execFileImpl(command, args) { calls.push({ command, args }); },
  }), true);
  assert.deepEqual(calls, [{ command: 'taskkill.exe', args: ['/pid', '777', '/t', '/f'] }]);
});
