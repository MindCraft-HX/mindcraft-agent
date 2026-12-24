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
const { readCodebuddyAssistantUsage } = require('./transcriptRows');

const MIN_VALID_COMPLETED_AT_MS = 946684800000;

function parseTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function toValidCompletedAtMs(ts) {
  return typeof ts === 'number' && Number.isFinite(ts) && ts >= MIN_VALID_COMPLETED_AT_MS
    ? Math.round(ts)
    : 0;
}

function textFromContent(content) {
  if (typeof content === 'string') return content;
  // Real CodeBuddy transcripts may store function_call_result.output as one text
  // object instead of a content-block array. Preserve it just like the array form.
  if (content && typeof content === 'object' && !Array.isArray(content)
    && typeof content.text === 'string') return content.text;
  if (!Array.isArray(content)) return '';
  return content
    .map(block => (typeof block?.text === 'string' ? block.text : ''))
    .join('');
}

/**
 * 截断上限（行）：超过后只保留最新的一段，见 ingestTranscriptWindow。
 * 长会话（上万次工具调用）恢复时，用户要看的是最近聊到哪，而不是会话开头。
 */
const DEFAULT_MAX_LINES = 20000;

const SESSION_ID_PATTERN = /"sessionId"\s*:\s*"([^"]+)"/;

function createMeta() {
  return {
    sessionId: '',
    contextWindow: 0,
    /** 实际解析进事件的行数（尾窗内；截断时不含开头被丢掉的半轮） */
    lineCount: 0,
    /** 文件总行数（含空行 / 垃圾行；结尾换行不算一行） */
    totalLines: 0,
    /** 没有进事件的开头行数（= totalLines - lineCount） */
    skippedLines: 0,
    /** 是否发生了截断（渲染端据此提示「仅显示最近的部分」） */
    truncated: false,
  };
}

function normalizeMaxLines(maxLines) {
  const n = Math.floor(Number(maxLines));
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_LINES;
}

/**
 * 同步读取整个 transcript 为归一事件列表（小文件；大文件用流式版本）。
 * 超过 maxLines 时保留**最新**的行（上线前审查 E1：原来保留最早的 maxLines 行，
 * 长会话恢复出来的是会话开头，最新的消息反而看不到）。
 * @param {string} filePath
 * @returns {{ events: object[], meta: object }}
 */
function readCodebuddyHistorySync(filePath, { maxLines = DEFAULT_MAX_LINES } = {}) {
  const events = [];
  const meta = createMeta();
  if (!filePath || !fs.existsSync(filePath)) return { events, meta };
  const raw = fs.readFileSync(filePath, 'utf8');
  ingestTranscriptLines(raw, { maxLines }, events, meta);
  return { events, meta };
}

/**
 * 流式读取（大 transcript；不驻留全量字符串，只保留尾窗的行）。
 * 截断语义与同步版本一致（同一个 ingestTranscriptWindow）：回调在读完文件、
 * 确定尾窗之后逐事件触发。
 */
async function readCodebuddyHistoryStream(filePath, { maxLines = DEFAULT_MAX_LINES, onEvent = () => {} } = {}) {
  const events = [];
  const meta = createMeta();
  if (!filePath || !fs.existsSync(filePath)) return { events, meta };
  const limit = normalizeMaxLines(maxLines);
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  // 尾窗环形缓冲：读满后每进一行挤掉最旧的一行（不做 shift——窗口两万行时是 O(n²)）
  const ring = [];
  const fallback = { sessionId: '' };
  let total = 0;
  for await (const line of rl) {
    if (total >= limit) {
      collectMetaFromSkippedLine(ring[total % limit], meta, fallback);
      ring[total % limit] = line;
    } else {
      ring.push(line);
    }
    total += 1;
  }
  const split = total % limit;
  const kept = total > limit ? ring.slice(split).concat(ring.slice(0, split)) : ring.slice(0, total);
  ingestTranscriptWindow(kept, { dropped: Math.max(0, total - limit), fallback }, events, meta, onEvent);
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

function ingestTranscriptLines(raw, { maxLines }, events, meta, onEvent = () => {}) {
  const lines = String(raw || '').split('\n');
  // 结尾换行切出的空元素不是一行（与流式版本 readline 的行数口径一致）
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const limit = normalizeMaxLines(maxLines);
  const dropped = Math.max(0, lines.length - limit);
  const fallback = { sessionId: '' };
  for (let i = 0; i < dropped; i += 1) collectMetaFromSkippedLine(lines[i], meta, fallback);
  ingestTranscriptWindow(lines.slice(dropped), { dropped, fallback }, events, meta, onEvent);
}

/**
 * 被丢掉的头部行只取元信息（头部可能有上万行，不逐行 JSON.parse）：
 * session-meta 行取 sessionId / contextWindow；其余行留一个 sessionId 兜底
 * （尾窗里的行都没带 sessionId 时用）。
 */
function collectMetaFromSkippedLine(line, meta, fallback) {
  if (line.includes('session-meta')) {
    const parsed = safeParse(line);
    if (parsed?.type === 'session-meta') {
      collectMeta(parsed, meta);
      return;
    }
  }
  if (!meta.sessionId && !fallback.sessionId && line.includes('"sessionId"')) {
    const matched = SESSION_ID_PATTERN.exec(line);
    if (matched) fallback.sessionId = matched[1];
  }
}

/**
 * 尾窗里第一条 user 消息的下标（没有则 -1）。先用子串预筛，只对候选行做 JSON 解析。
 * 判定与渲染端一致：空文本的 user 行不算（codebuddyEventsToMessages 会跳过）。
 */
function findTurnStart(lines) {
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].includes('"user"')) continue;
    const row = safeParse(lines[i]);
    if (row?.type === 'message' && row.role === 'user' && textFromContent(row.content).trim()) return i;
  }
  return -1;
}

/**
 * 尾窗 ingestion（同步 / 流式共用，两处截断语义不会漂移）。
 * 截断后窗口开头是被切断的半轮（工具卡孤悬、没有对应的提问）——起点对齐到窗口里
 * 第一条 user 消息，整轮起显示；窗口里一条 user 消息都没有（单轮就有上万行）时
 * 照常从窗口开头显示，不清空。
 * @param {string[]} kept        尾窗内的行（已是最新的一段）
 * @param {{ dropped?: number, fallback?: { sessionId: string } }} info
 *        dropped = 文件开头被丢掉的行数（0 = 没截断）
 * @param {object[]} events
 * @param {object} meta
 * @param {(event: object) => void} [onEvent]
 */
function ingestTranscriptWindow(kept, { dropped = 0, fallback = { sessionId: '' } } = {}, events, meta, onEvent = () => {}) {
  let start = 0;
  if (dropped > 0) {
    const turnStart = findTurnStart(kept);
    if (turnStart > 0) start = turnStart;
  }
  let count = 0;
  let currentTurn = null;
  const createTurn = (userTs = null) => ({
    userTs,
    lastAssistantTs: null,
    lastAssistantEvent: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
  });
  const finalizeTurn = () => {
    if (!currentTurn || !currentTurn.lastAssistantEvent) {
      currentTurn = null;
      return;
    }
    const completedAt = toValidCompletedAtMs(currentTurn.lastAssistantTs);
    const durationMs = (
      currentTurn.userTs !== null
      && currentTurn.lastAssistantTs !== null
      && currentTurn.lastAssistantTs >= currentTurn.userTs
    ) ? Math.round(currentTurn.lastAssistantTs - currentTurn.userTs) : 0;
    const hasMeaningful = (
      currentTurn.inputTokens > 0
      || currentTurn.outputTokens > 0
      || currentTurn.cacheReadTokens > 0
      || currentTurn.cacheCreationTokens > 0
      || durationMs > 0
      || completedAt > 0
    );
    if (hasMeaningful) {
      currentTurn.lastAssistantEvent._turnTokens = {
        inputTokens: currentTurn.inputTokens,
        outputTokens: currentTurn.outputTokens,
        cacheReadTokens: currentTurn.cacheReadTokens,
        cacheCreationTokens: currentTurn.cacheCreationTokens,
        durationMs,
        costUsd: 0,
        ...(completedAt > 0 ? { completedAt } : {}),
      };
    }
    currentTurn = null;
  };

  for (let i = start; i < kept.length; i += 1) {
    count += 1;
    const parsed = safeParse(kept[i]);
    if (!parsed) continue;
    const rowTs = parseTimestampMs(parsed.timestamp);
    if (parsed.type === 'message' && parsed.role === 'user' && textFromContent(parsed.content).trim()) {
      finalizeTurn();
      currentTurn = createTurn(rowTs);
    } else if (parsed.type === 'message' && parsed.role === 'assistant') {
      if (!currentTurn) currentTurn = createTurn(null);
      const usage = readCodebuddyAssistantUsage(parsed);
      if (usage) {
        currentTurn.inputTokens += usage.input;
        currentTurn.outputTokens += usage.output;
        currentTurn.cacheReadTokens += usage.cacheRead;
        currentTurn.cacheCreationTokens += usage.cacheCreation;
      }
      if (rowTs !== null) currentTurn.lastAssistantTs = rowTs;
    }
    const event = transcriptRowToEvent(parsed);
    if (event) {
      events.push(event);
      if (event.type === 'assistant' && currentTurn) {
        currentTurn.lastAssistantEvent = event;
        if (rowTs !== null) currentTurn.lastAssistantTs = rowTs;
      }
    }
    collectMeta(parsed, meta);
  }
  finalizeTurn();
  for (const event of events) onEvent(event);
  meta.lineCount = count;
  meta.totalLines = dropped + kept.length;
  meta.skippedLines = dropped + start;
  meta.truncated = meta.skippedLines > 0;
  if (!meta.sessionId && fallback.sessionId) meta.sessionId = fallback.sessionId;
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
