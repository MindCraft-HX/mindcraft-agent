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
  assert.equal(meta.lineCount, 10); // 含垃圾行；结尾换行不算一行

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

test('readCodebuddyHistorySync: a transcript within maxLines is not truncated', () => {
  const filePath = writeTempTranscript(makeTranscriptLines());
  const { events, meta } = readCodebuddyHistorySync(filePath);
  assert.equal(meta.truncated, false);
  assert.equal(meta.totalLines, 10);
  assert.equal(meta.lineCount, 10);
  assert.equal(meta.skippedLines, 0);
  assert.equal(events.length, 7);
});

// ---------------------------------------------------------------------------
// 上线前审查 E1：超限截断保留的是「最新」的一段
// ---------------------------------------------------------------------------

/**
 * n 轮长会话：每轮 user + reasoning + function_call + function_call_result + assistant 共 5 行。
 * @param {object} [opts]
 * @param {boolean} [opts.sessionMeta=true]  首行是否带 session-meta（sessionId 's-long'，contextWindow 128000）
 * @param {string}  [opts.rowSessionId='s-long']  普通行带的 sessionId（'' = 只有第一行带 's-backfill'）
 */
function makeLongTranscript(turns, { sessionMeta = true, rowSessionId = 's-long' } = {}) {
  const lines = [];
  if (sessionMeta) {
    lines.push(JSON.stringify({ type: 'session-meta', sessionId: 's-long', contextWindow: 128000 }));
  }
  for (let i = 1; i <= turns; i += 1) {
    const sid = rowSessionId || (i === 1 ? 's-backfill' : '');
    const base = sid ? { sessionId: sid } : {};
    lines.push(JSON.stringify({ type: 'message', role: 'user', content: [{ type: 'input_text', text: `问 ${i}` }], ...base }));
    lines.push(JSON.stringify({ type: 'reasoning', content: `思考 ${i}`, ...base }));
    lines.push(JSON.stringify({ type: 'function_call', callId: `c${i}`, name: 'bash', arguments: '{"command":"ls"}', ...base }));
    lines.push(JSON.stringify({ type: 'function_call_result', callId: `c${i}`, name: 'bash', status: 'completed', output: `out ${i}`, ...base }));
    lines.push(JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `答 ${i}` }], ...base }));
  }
  return lines.join('\n') + '\n';
}

const eventTexts = (events) => events
  .filter(e => e.type === 'user' || e.type === 'assistant')
  .map(e => e.message.content[0].text);

test('E1: maxLines keeps the NEWEST lines — the latest turns are the ones the user sees', () => {
  // 6 轮 = 1 行 session-meta + 30 行 = 31 行；上限 13 行 → 丢掉开头 18 行
  const filePath = writeTempTranscript(makeLongTranscript(6));
  const { events, meta } = readCodebuddyHistorySync(filePath, { maxLines: 13 });
  // 修复前：保留最早的 13 行 → 恢复出来的是第 1～3 轮，最近聊的完全看不到
  assert.deepEqual(eventTexts(events), ['问 5', '答 5', '问 6', '答 6']);
  assert.equal(events[0].type, 'user', '从一条完整的轮次开始');
  assert.equal(events[0].message.content[0].text, '问 5');

  // 尾窗开头是被切断的第 4 轮后半（调用行 + 结果行 + 回答）：整轮不显示，不留孤悬的工具卡
  assert.equal(events.some(e => e.item?.aggregated_output === 'out 4'), false);
  assert.equal(events.filter(e => e.item?.aggregated_output === 'out 5').length, 1);
  assert.equal(events.filter(e => e.item?.aggregated_output === 'out 6').length, 1);

  assert.equal(meta.truncated, true);
  assert.equal(meta.totalLines, 31);
  assert.equal(meta.skippedLines, 18 + 3, '丢掉的开头 18 行 + 第 4 轮剩下的 3 行');
  assert.equal(meta.lineCount, 10, '第 5、6 轮各 5 行');
  // session-meta 在被丢掉的头部里：元信息照样要拿到
  assert.equal(meta.sessionId, 's-long');
  assert.equal(meta.contextWindow, 128000);
});

test('E1: metadata comes from the dropped head even when the kept rows carry none', () => {
  // 4 轮 = 1 行 session-meta + 20 行 = 21 行；上限 6 行 → 丢掉开头 15 行，
  // 尾窗开头是第 3 轮的回答（对齐后一并跳过）；普通行都不带 sessionId
  const filePath = writeTempTranscript(makeLongTranscript(4, { rowSessionId: '' }));
  const { events, meta } = readCodebuddyHistorySync(filePath, { maxLines: 6 });
  assert.equal(meta.truncated, true);
  assert.equal(meta.totalLines, 21);
  assert.equal(meta.skippedLines, 15 + 1);
  assert.deepEqual(eventTexts(events), ['问 4', '答 4']);
  assert.equal(meta.sessionId, 's-long', '取自被丢掉的 session-meta 行');
  assert.equal(meta.contextWindow, 128000);
});

test('E1: without a session-meta row, sessionId is backfilled from the dropped head', () => {
  const filePath = writeTempTranscript(makeLongTranscript(4, { sessionMeta: false, rowSessionId: '' }));
  const { meta } = readCodebuddyHistorySync(filePath, { maxLines: 6 });
  assert.equal(meta.truncated, true);
  assert.equal(meta.contextWindow, 0);
  assert.equal(meta.sessionId, 's-backfill', '尾窗里的行都没带 sessionId，取头部第一行');
});

test('E1: a tail window without any user message still renders the rows it has (never emptied)', () => {
  // 单轮就有很多工具调用：窗口里一条 user 消息都没有 → 从窗口开头照常显示
  const lines = [JSON.stringify({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '只有一轮' }], sessionId: 's-one' })];
  for (let i = 1; i <= 6; i += 1) {
    lines.push(JSON.stringify({ type: 'function_call', callId: `c${i}`, name: 'bash', arguments: '{"command":"ls"}', sessionId: 's-one' }));
    lines.push(JSON.stringify({ type: 'function_call_result', callId: `c${i}`, name: 'bash', status: 'completed', output: `out ${i}`, sessionId: 's-one' }));
  }
  // 共 13 行；上限 5 行 → 丢掉开头 8 行，尾窗 = 第 4 个调用的结果行 + 第 5、6 个调用
  const filePath = writeTempTranscript(lines.join('\n') + '\n');
  const { events, meta } = readCodebuddyHistorySync(filePath, { maxLines: 5 });
  assert.deepEqual(events.map(e => e.type), ['item.completed', 'item.started', 'item.completed', 'item.started', 'item.completed']);
  assert.equal(events[events.length - 1].item.aggregated_output, 'out 6');
  assert.equal(meta.lineCount, 5);
  assert.equal(meta.totalLines, 13);
  assert.equal(meta.skippedLines, 8);
  assert.equal(meta.sessionId, 's-one');
});

test('E1: the small fixture cuts at the tail too', () => {
  const filePath = writeTempTranscript(makeTranscriptLines());
  const { events, meta } = readCodebuddyHistorySync(filePath, { maxLines: 3 });
  // 最后 3 行：assistant 回答 / file-history-snapshot / 垃圾行——窗口里没有 user 消息，照常从窗口开头显示
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'assistant');
  assert.equal(events[0].message.content[0].text, '完成');
  assert.equal(meta.lineCount, 3);
  assert.equal(meta.totalLines, 10);
  assert.equal(meta.skippedLines, 7);
  assert.equal(meta.truncated, true);
  assert.equal(meta.sessionId, 's-1', '元信息取自被丢掉的 session-meta 行');
  assert.equal(meta.contextWindow, 200000);
});

test('E1: readCodebuddyHistoryStream applies the same tail semantics as the sync reader', async () => {
  const filePath = writeTempTranscript(makeLongTranscript(6));
  const sync = readCodebuddyHistorySync(filePath, { maxLines: 13 });
  const seen = [];
  const streamed = await readCodebuddyHistoryStream(filePath, { maxLines: 13, onEvent: e => seen.push(e) });
  assert.deepEqual(streamed.events, sync.events);
  assert.deepEqual(streamed.meta, sync.meta);
  assert.deepEqual(seen, sync.events, '回调逐事件触发，顺序与返回的事件一致');

  // 读满之前就结束的文件：不截断，与同步版本一致
  const small = writeTempTranscript(makeTranscriptLines());
  const smallSync = readCodebuddyHistorySync(small, { maxLines: 50 });
  const smallStream = await readCodebuddyHistoryStream(small, { maxLines: 50 });
  assert.deepEqual(smallStream.events, smallSync.events);
  assert.deepEqual(smallStream.meta, smallSync.meta);
  assert.equal(smallStream.meta.truncated, false);
});

test('readCodebuddyHistoryStream: missing file returns empty meta', async () => {
  const { events, meta } = await readCodebuddyHistoryStream(path.join(os.tmpdir(), 'cb-missing-nope.jsonl'));
  assert.equal(events.length, 0);
  assert.equal(meta.truncated, false);
  assert.equal(meta.sessionId, '');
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

test('textFromContent: string, single text object, and block join are preserved', () => {
  assert.equal(textFromContent('plain'), 'plain');
  assert.equal(textFromContent({ type: 'text', text: 'single object output' }), 'single object output');
  assert.equal(textFromContent([{ text: 'a' }, { text: 'b' }]), 'ab');
  assert.equal(textFromContent({ type: 'image', data: 'not-text' }), '');
  assert.equal(textFromContent(null), '');
  assert.equal(textFromContent(42), '');
});

test('transcriptRowToEvent: Agent single-object output reaches aggregated_output', () => {
  const ev = transcriptRowToEvent({
    type: 'function_call_result',
    callId: 'agent-1',
    name: 'Agent',
    status: 'completed',
    output: { type: 'text', text: '## 子代理报告\n\n历史结果完整保留。' },
  });
  assert.equal(ev.type, 'item.completed');
  assert.equal(ev.item.name, 'Agent');
  assert.equal(ev.item.aggregated_output, '## 子代理报告\n\n历史结果完整保留。');
});
