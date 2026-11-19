'use strict';

/**
 * CodeBuddy transcript 读取器单测（P2 批次 A）。
 * fixture 用 P0 实测的 Responses 风格行结构脱敏构造（A.3 第 9 条），
 * 断言输出与 streamTransform 归一事件同构（前端恢复与实时流共用渲染）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  readCodebuddyHistorySync,
  readCodebuddyHistoryStream,
  transcriptRowToEvent,
  textFromContent,
} = require('../packages/agent/electron/codebuddy/historyReader');

function makeTranscriptLines() {
  return [
    JSON.stringify({ type: 'session-meta', sessionId: 's-1', contextWindow: 200000, id: 'a1', parentId: '', timestamp: 1, cwd: 'D:/w', _meta: {} }),
    JSON.stringify({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '列出文件' }], id: 'a2', parentId: 'a1', timestamp: 2, sessionId: 's-1', cwd: 'D:/w', _meta: {} }),
    JSON.stringify({ type: 'reasoning', content: '思考中', rawContent: 'raw-think', id: 'a3', parentId: 'a2', timestamp: 3, sessionId: 's-1', cwd: 'D:/w', _meta: {} }),
    JSON.stringify({ type: 'function_call', callId: 'c1', name: 'bash', arguments: '{"command":"ls"}', id: 'a4', parentId: 'a3', timestamp: 4, sessionId: 's-1', cwd: 'D:/w', _meta: {} }),
    JSON.stringify({ type: 'function_call_result', callId: 'c1', name: 'bash', status: 'completed', output: 'file1\nfile2', id: 'a5', parentId: 'a4', timestamp: 5, sessionId: 's-1', cwd: 'D:/w', _meta: {} }),
    JSON.stringify({ type: 'function_call', callId: 'c2', name: 'read_file', arguments: '{"path":"a.md"}', id: 'a6', parentId: 'a5', timestamp: 6, sessionId: 's-1', cwd: 'D:/w', _meta: {} }),
    JSON.stringify({ type: 'function_call_result', callId: 'c2', name: 'read_file', status: 'failed', output: 'not found', id: 'a7', parentId: 'a6', timestamp: 7, sessionId: 's-1', cwd: 'D:/w', _meta: {} }),
    JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '完成' }], id: 'a8', parentId: 'a7', timestamp: 8, sessionId: 's-1', cwd: 'D:/w', _meta: {} }),
    JSON.stringify({ type: 'file-history-snapshot', files: [], id: 'a9', parentId: 'a8', timestamp: 9, sessionId: 's-1', cwd: 'D:/w', _meta: {} }),
    'not-json-garbage',
    '',
  ].join('\n');
}

function writeTempTranscript(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-hist-'));
  const filePath = path.join(dir, 's-1.jsonl');
  fs.writeFileSync(filePath, content, 'utf8');
  return filePath;
}

test('readCodebuddyHistorySync: full transcript maps to normalized events', () => {
  const filePath = writeTempTranscript(makeTranscriptLines());
  const { events, meta } = readCodebuddyHistorySync(filePath);

  assert.equal(meta.sessionId, 's-1');
  assert.equal(meta.contextWindow, 200000);
  assert.equal(meta.lineCount, 11); // 含垃圾行/空行计数

  const types = events.map(e => e.type);
  assert.deepEqual(types, [
    'user',
    'item.completed',
    'item.started',
    'item.completed',
    'item.started',
    'item.completed',
    'assistant',
  ]);

  assert.deepEqual(events[0].message.content, [{ type: 'text', text: '列出文件' }]);
  assert.equal(events[1].item.type, 'reasoning');
  assert.equal(events[1].item.text, '思考中');

  // shell 工具 → command_execution（command 从 arguments 解析）
  assert.equal(events[2].item.type, 'command_execution');
  assert.equal(events[2].item.command, 'ls');
  assert.equal(events[3].item.aggregated_output, 'file1\nfile2');
  assert.equal(events[3].item.exit_code, 0);

  // 非 shell 工具 → function_call（arguments JSON 透传）
  assert.equal(events[4].item.type, 'function_call');
  assert.equal(events[4].item.name, 'read_file');
  assert.equal(events[5].item.status, 'failed');

  assert.deepEqual(events[6].message.content, [{ type: 'text', text: '完成' }]);
});

test('readCodebuddyHistoryStream: same events, incremental callback', async () => {
  const filePath = writeTempTranscript(makeTranscriptLines());
  const seen = [];
  const { events, meta } = await readCodebuddyHistoryStream(filePath, {
    onEvent: e => seen.push(e.type),
  });
  assert.equal(events.length, 7);
  assert.deepEqual(seen, events.map(e => e.type));
  assert.equal(meta.sessionId, 's-1');
});

test('readCodebuddyHistorySync: maxLines truncates', () => {
  const filePath = writeTempTranscript(makeTranscriptLines());
  const { events, meta } = readCodebuddyHistorySync(filePath, { maxLines: 3 });
  assert.equal(meta.lineCount, 3);
  assert.equal(events.length, 2); // session-meta 跳过 + user + reasoning
});

test('readCodebuddyHistorySync: missing file returns empty', () => {
  const { events, meta } = readCodebuddyHistorySync(path.join(os.tmpdir(), 'cb-missing-nope.jsonl'));
  assert.equal(events.length, 0);
  assert.equal(meta.sessionId, '');
  assert.equal(readCodebuddyHistorySync('').events.length, 0);
});

test('transcriptRowToEvent: session-meta collected, snapshot skipped', () => {
  assert.equal(transcriptRowToEvent({ type: 'session-meta', sessionId: 'x', contextWindow: 1 }), null);
  assert.equal(transcriptRowToEvent({ type: 'file-history-snapshot', files: [] }), null);
  assert.equal(transcriptRowToEvent(null), null);
  assert.equal(transcriptRowToEvent({ type: 'message', role: 'system', content: [] }), null);
  // 空文本 message 不产事件
  assert.equal(transcriptRowToEvent({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '' }] }), null);
});

test('transcriptRowToEvent: function_call arguments object is stringified', () => {
  const ev = transcriptRowToEvent({ type: 'function_call', callId: 'c9', name: 'grep', arguments: { pattern: 'x' } });
  assert.equal(ev.item.type, 'function_call');
  assert.deepEqual(JSON.parse(ev.item.arguments), { pattern: 'x' });
});

test('readCodebuddyHistorySync: sessionId backfills from ordinary rows without session-meta', () => {
  const lines = [
    JSON.stringify({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }], sessionId: 's-backfill' }),
  ].join('\n');
  const filePath = writeTempTranscript(lines);
  const { meta } = readCodebuddyHistorySync(filePath);
  assert.equal(meta.sessionId, 's-backfill');
});

test('textFromContent: string passthrough and block join', () => {
  assert.equal(textFromContent('plain'), 'plain');
  assert.equal(textFromContent([{ text: 'a' }, { text: 'b' }]), 'ab');
  assert.equal(textFromContent(null), '');
  assert.equal(textFromContent(42), '');
});
