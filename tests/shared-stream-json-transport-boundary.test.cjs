'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { StreamJsonCliClient } = require('../packages/agent/electron/shared/streamJsonTransport');

function makeFakeChild() {
  const child = new EventEmitter();
  child.pid = 1234;
  child.exitCode = null;
  child.killed = false;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  return child;
}

async function collect(events) {
  const seen = [];
  for await (const event of events) seen.push(event);
  return seen;
}

function makeClient(child, overrides = {}) {
  return new StreamJsonCliClient({
    executablePath: '/tools/example',
    displayName: 'Example CLI',
    env: {},
    spawnImpl: () => child,
    platform: 'linux',
    prepareInput: ({ input }) => ({ args: ['--json'], stdinPayload: input, env: {} }),
    ...overrides,
  });
}

test('terminal detection and protocol-versus-exit validation are provider parameters', async () => {
  const child = makeFakeChild();
  let validation = null;
  const client = makeClient(child, {
    isTerminalEvent: event => event.type === 'done',
    validateExit(context) {
      validation = context;
      if (context.terminalEvent.error) throw new Error('protocol rejected the turn');
    },
  });
  const consume = collect((await client.startThread().runStreamed('hello')).events);
  child.stdout.end('{"type":"done","error":true}\n');
  child.emit('exit', 0, null);
  await assert.rejects(consume, /protocol rejected the turn/);
  assert.equal(validation.result.code, 0);
  assert.equal(validation.sawTerminal, true);
});

test('terminal-close exit suppression is configurable instead of shared provider semantics', async () => {
  const child = makeFakeChild();
  const client = makeClient(child, {
    isTerminalEvent: event => event.type === 'done',
    terminalCloseSuppressesExitError: false,
  });
  const thread = client.startThread();
  const consume = collect((await thread.runStreamed('hello')).events);
  child.stdout.write('{"type":"done","error":false}\n');
  await new Promise(resolve => setImmediate(resolve));
  thread.terminalCloseForced = true;
  child.emit('exit', 7, null);
  await assert.rejects(consume, /Example CLI exited with code 7/);
});

test('EOF-driven providers can disable terminal stop and use their own session binder', async () => {
  const child = makeFakeChild();
  const client = makeClient(child, {
    stopOnTerminal: false,
    exitAfterEof: 'unbounded',
    onEvent(event, thread) {
      if (event.type === 'thread.started') thread.id = event.thread_id;
    },
  });
  const thread = client.startThread();
  const consume = collect((await thread.runStreamed('hello')).events);
  child.stdout.end('{"type":"thread.started","thread_id":"thread-1"}\n{"type":"turn.completed"}\n');
  child.emit('exit', 0, null);
  const events = await consume;
  assert.deepEqual(events.map(event => event.type), ['thread.started', 'turn.completed']);
  assert.equal(thread.id, 'thread-1');
});

test('shared transport masks malformed stdout before propagating it', async () => {
  const child = makeFakeChild();
  const client = makeClient(child, { secret: 'example-secret-123456' });
  const consume = collect((await client.startThread().runStreamed('hello')).events);
  child.stdout.end('debug api_key=example-secret-123456\n');
  await assert.rejects(consume, error => {
    assert.match(error.message, /Example CLI emitted non-JSON stdout/);
    assert.doesNotMatch(error.message, /example-secret-123456/);
    return true;
  });
});
