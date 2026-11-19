'use strict';

/**
 * CodeBuddy transcript 读取器（P2 独立实现，P0 附录 A.3 第 9 条）。
 *
 * transcript 位置：~/.codebuddy/projects/<cwd 连字符映射>/<sessionId>.jsonl
 * 行类型（Responses 风格，与 CC 完全不同——实测 v2.185.0）：
 *   message           role=user content[{type:'input_text',text}]
 *                     role=assistant content[{type:'output_text',text}]
 *   reasoning         {content,rawContent}（思考文本）
 *   function_call     {callId,name,arguments,providerData}
 *   function_call_result {callId,name,status,output}
 *   file-history-snapshot / session-meta（元信息，跳过）
 *
 * 输出与 streamTransform 相同的归一事件序列（assistant / item.*），
 * 历史恢复与实时流共用一套前端渲染。
 */

const fs = require('fs');
const readline = require('readline');
const { isShellToolName } = require('./streamTransform');

function textFromContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map(block => (typeof block?.text === 'string' ? block.text : ''))
    .join('');
}

/**
 * 同步读取整个 transcript 为归一事件列表（小文件；大文件用流式版本）。
 * @param {string} filePath
 * @returns {{ events: object[], meta: object }}
 */
function readCodebuddyHistorySync(filePath, { maxLines = 20000 } = {}) {
  const events = [];
  const meta = { sessionId: '', contextWindow: 0, lineCount: 0 };
  if (!filePath || !fs.existsSync(filePath)) return { events, meta };
  const raw = fs.readFileSync(filePath, 'utf8');
  ingestTranscriptLines(raw, { maxLines }, events, meta);
  return { events, meta };
}

/**
 * 流式读取（大 transcript；逐行回调，不驻留全量字符串）。
 */
async function readCodebuddyHistoryStream(filePath, { maxLines = 20000, onEvent = () => {} } = {}) {
  const meta = { sessionId: '', contextWindow: 0, lineCount: 0 };
  const events = [];
  if (!filePath || !fs.existsSync(filePath)) return { events, meta };
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  let count = 0;
  for await (const line of rl) {
    if (count >= maxLines) break;
    count += 1;
    const parsed = safeParse(line);
    if (parsed) {
      const event = transcriptRowToEvent(parsed);
      if (event) {
        events.push(event);
        onEvent(event);
      }
      collectMeta(parsed, meta);
    }
  }
  meta.lineCount = count;
  return { events, meta };
}

function safeParse(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed) return null;
  try { return JSON.parse(trimmed); } catch (_) { return null; }
}

function collectMeta(row, meta) {
  if (row?.type === 'session-meta') {
    if (row.sessionId) meta.sessionId = row.sessionId;
    if (Number.isFinite(row.contextWindow)) meta.contextWindow = Number(row.contextWindow);
  } else if (row?.sessionId && !meta.sessionId) {
    meta.sessionId = row.sessionId;
  }
}

function ingestTranscriptLines(raw, { maxLines }, events, meta) {
  const lines = raw.split('\n');
  let count = 0;
  for (const line of lines) {
    if (count >= maxLines) break;
    count += 1;
    const parsed = safeParse(line);
    if (!parsed) continue;
    const event = transcriptRowToEvent(parsed);
    if (event) events.push(event);
    collectMeta(parsed, meta);
  }
  meta.lineCount = count;
}

/**
 * transcript 行 → 归一事件（与 streamTransform 输出同构）。
 * function_call/function_call_result 就近配对：结果行直接完成对应 item。
 */
function transcriptRowToEvent(row) {
  if (!row || typeof row !== 'object') return null;

  if (row.type === 'message') {
    if (row.role === 'user') {
      const text = textFromContent(row.content);
      if (!text) return null;
      return { type: 'user', message: { content: [{ type: 'text', text }] } };
    }
    if (row.role === 'assistant') {
      const text = textFromContent(row.content);
      if (!text) return null;
      return { type: 'assistant', message: { content: [{ type: 'text', text }] } };
    }
    return null;
  }

  if (row.type === 'reasoning') {
    const text = textFromContent(row.content) || textFromContent(row.rawContent);
    if (!text) return null;
    return { type: 'item.completed', item: { type: 'reasoning', text } };
  }

  if (row.type === 'function_call') {
    const callId = String(row.callId || row.id || '');
    const name = String(row.name || 'tool');
    let item;
    if (isShellToolName(name)) {
      let command = '';
      try {
        const parsed = typeof row.arguments === 'string' ? JSON.parse(row.arguments) : (row.arguments || {});
        command = String(parsed.command || parsed.cmd || '');
      } catch (_) {}
      item = { type: 'command_execution', call_id: callId, id: callId, command, aggregated_output: '' };
    } else {
      const args = typeof row.arguments === 'string' ? row.arguments : (() => {
        try { return JSON.stringify(row.arguments ?? {}); } catch (_) { return '{}'; }
      })();
      item = { type: 'function_call', call_id: callId, id: callId, name, arguments: args, aggregated_output: '' };
    }
    return { type: 'item.started', item };
  }

  if (row.type === 'function_call_result') {
    const callId = String(row.callId || row.id || '');
    const name = String(row.name || 'tool');
    const outputText = textFromContent(row.output);
    const failed = String(row.status || '').toLowerCase() === 'failed';
    let item;
    if (isShellToolName(name)) {
      item = {
        type: 'command_execution',
        call_id: callId,
        id: callId,
        command: '',
        aggregated_output: outputText,
        exit_code: failed ? 1 : 0,
      };
    } else {
      item = {
        type: 'function_call',
        call_id: callId,
        id: callId,
        name,
        arguments: '',
        aggregated_output: outputText,
        status: failed ? 'failed' : 'completed',
      };
    }
    return { type: 'item.completed', item };
  }

  // file-history-snapshot / session-meta / 未知行：跳过
  return null;
}

module.exports = {
  readCodebuddyHistorySync,
  readCodebuddyHistoryStream,
  transcriptRowToEvent,
  textFromContent,
};
