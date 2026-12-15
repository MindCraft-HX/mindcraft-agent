/**
 * CodeBuddy 转录行的轻量识别与用量取数（与 claude/transcriptRows.js 同一定位）。
 *
 * 分类：纯函数 + 对 Buffer 字节范围的判断，无运行态、不依赖 electron。
 *
 * 行形态（~/.codebuddy/projects/<项目>/<会话>.jsonl，Responses 风格条目）：
 *   { type: 'message', role: 'assistant', timestamp: <毫秒数字>, message: { usage: {...} } }
 * message/assistant 行不一定带 usage（流式分块的内容行没有），其余行是 user 消息 /
 * reasoning / function_call / function_call_result / file-history-snapshot / session-meta，
 * 其中工具结果行往往很大，首页统计不需要解析它们。
 *
 * 可靠性约定（与 Claude 侧一致）：预筛只会“多解析”，不会“漏解析”。
 *   - 一行里只要有紧凑的 `"role":"` 令牌却不含 `"role":"assistant"`，才判定为无关；
 *   - 格式若变成带空格（`"role": "assistant"`），行里就没有紧凑令牌 → 照常解析，只是慢一点；
 *   - 字符串字段里转义后的 JSON（`\"role\":\"user\"`）不含紧凑令牌，不会被误判。
 *
 * @module codebuddyTranscriptRows
 */

'use strict';

const { rangeHas } = require('../shared/jsonlScan');

const COMPACT_ROLE_TOKEN = '"role":"';
const ASSISTANT_ROLE_TOKEN = '"role":"assistant"';

/** 可能是带 usage 的 assistant 请求行（需要解析确认）。 */
function isCodebuddyAssistantRowCandidate(buf, s, e) {
  return rangeHas(buf, s, e, ASSISTANT_ROLE_TOKEN) || !rangeHas(buf, s, e, COMPACT_ROLE_TOKEN);
}

/**
 * 一条带 usage 的 assistant 请求的用量与时间戳；不是这样的行返回 null。
 * 四个字段直接读取，口径与 streamTransform.extractTurnUsage 一致。
 * timestamp 数字毫秒优先、兼容 ISO 字符串；无效时 ts 为 NaN / null，调用方不计入按日小计。
 */
function readCodebuddyAssistantUsage(parsed) {
  if (!parsed || parsed.type !== 'message' || parsed.role !== 'assistant') return null;
  const usage = parsed.message?.usage;
  if (!usage || typeof usage !== 'object') return null;
  const ts = typeof parsed.timestamp === 'number'
    ? parsed.timestamp
    : (parsed.timestamp ? Date.parse(parsed.timestamp) : null);
  return {
    ts,
    input: Number(usage.input_tokens || 0),
    output: Number(usage.output_tokens || 0),
    cacheRead: Number(usage.cache_read_input_tokens || 0),
    cacheCreation: Number(usage.cache_creation_input_tokens || 0),
  };
}

module.exports = {
  isCodebuddyAssistantRowCandidate,
  readCodebuddyAssistantUsage,
};
