'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createConversationLog } = require('../packages/agent/electron/shared/conversationLog');
const { takeReadBytesForTest } = require('../packages/agent/electron/shared/jsonlScan');

function makeLog() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'conversation-log-'));
  return createConversationLog({ filePath: path.join(directory, 'nested', 'chat.jsonl') });
}

test('append serializes concurrent writes and tail read restores chronological events', async () => {
  const log = makeLog();
  await Promise.all([
    log.append([{ type: 'system', value: 1 }, { type: 'assistant', value: 2 }]),
    log.append({ type: 'result', value: 3 }),
  ]);
  const all = await log.readTail();
  assert.deepEqual(all.events.map(event => event.value), [1, 2, 3]);
  assert.equal(all.truncated, false);
  const tail = await log.readTail({ maxEvents: 2 });
  assert.deepEqual(tail.events.map(event => event.value), [2, 3]);
  assert.equal(tail.truncated, true);
  assert.ok(fs.readFileSync(log.filePath, 'utf8').endsWith('\n'));
});

test('tail reads stay within the byte window and ignore malformed lines', async () => {
  const log = makeLog();
  await log.append(Array.from({ length: 6000 }, (_, index) => ({ type: 'assistant', index, text: 'x'.repeat(30) })));
  fs.appendFileSync(log.filePath, '{not-json}\n');
  takeReadBytesForTest();
  const tail = await log.readTail({ maxEvents: 5, maxBytes: 1024 });
  assert.deepEqual(tail.events.map(event => event.index), [5995, 5996, 5997, 5998, 5999]);
  assert.equal(tail.truncated, true);
  assert.ok(tail.bytesScanned <= 300 * 1024, `bounded read was ${tail.bytesScanned} bytes`);
  assert.ok(tail.bytesScanned < fs.statSync(log.filePath).size, 'did not read the whole log');
});

test('truncate atomically retains only complete newest JSONL records within maxBytes', async () => {
  const log = makeLog();
  await log.append([
    { type: 'assistant', text: 'a'.repeat(80) },
    { type: 'assistant', text: 'b'.repeat(50) },
    { type: 'result', text: 'latest' },
  ]);
  const result = await log.truncate({ maxBytes: 120 });
  assert.equal(result.truncated, true);
  assert.ok(result.bytes <= 120);
  const raw = fs.readFileSync(log.filePath, 'utf8');
  assert.ok(raw.endsWith('\n'));
  const rows = raw.trim().split('\n').map(JSON.parse);
  assert.equal(rows.at(-1).text, 'latest');
  assert.ok(!rows.some(row => row.text === 'a'.repeat(80)));
  assert.deepEqual(fs.readdirSync(path.dirname(log.filePath)), ['chat.jsonl']);
  assert.equal((await log.readTail()).truncated, false);
});

test('missing logs read as empty and truncation is a no-op', async () => {
  const log = makeLog();
  assert.deepEqual(await log.readTail(), { events: [], truncated: false, bytesScanned: 0 });
  assert.deepEqual(await log.truncate({ maxBytes: 10 }), { truncated: false, bytes: 0 });
});
