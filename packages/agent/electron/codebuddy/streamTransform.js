'use strict';

/**
 * CodeBuddy stream-json → 前端事件转换（P1 transform 层）。
 *
 * 输入：cliTransport 逐行 yield 的 CBC stream-json 事件（A.2 schema）。
 * 输出：两个回调 ——
 *   onEvent(msg)   → CODEBUDDY_CHANNELS.AGENT_MESSAGE 的 msg 载荷
 *                    （assistant / item.* / turn.completed，兼容 codeX 面板协议）
 *   onMetrics(m)   → AGENT_METRICS 载荷（usage_update 归一化）
 *
 * 差异定案落地点（A.3/A.4）：
 * - 判错：result.is_error + errors[]（退出码恒 0）→ turn.completed(success=false)
 *   + error item。
 * - assistant 事件是完整消息块（非 delta），text block 直接透传前端追加。
 * - thinking block → reasoning item（前端 thinking 卡）。
 * - tool_use/tool_result 按 call_id 配对：Bash/PowerShell → command_execution，
 *   其余 → function_call 通用卡（P2 细化 file_change）。
 * - file-history-snapshot / system/status：忽略（P1 不消费）。
 * - abort 由 transport 层 taskkill 后调用方自构消息，不经此模块。
 */

const SHELL_TOOL_NAMES = new Set(['bash', 'powershell', 'shell', 'shell_command']);

function isShellToolName(name) {
  return SHELL_TOOL_NAMES.has(String(name || '').toLowerCase());
}

/**
 * 启动消息里的 slash_commands → `[{ name, description }]`。
 * 清单可能是 ["/compact"] 这样的字符串数组，也可能是带说明的对象数组，两种都原样保留；
 * 哪些命令不进菜单由渲染端的一份纯数据决定（composerAssist.mjs 的 HIDDEN_SLASH_COMMANDS）。
 * CLI 没有报告时返回空数组。
 */
function normalizeSlashCommands(raw) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const isObject = item !== null && typeof item === 'object';
    const name = String(isObject ? (item.name || item.command || item.cmd) : item || '').trim().replace(/^\/+/, '');
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, description: String(isObject ? (item.description || item.desc || '') : '') });
  }
  return out;
}

function toolResultToText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(block => (block?.type === 'text' && typeof block.text === 'string' ? block.text : ''))
      .join('');
  }
  return '';
}

function extractTurnUsage(event) {
  const turnUsage = event?._meta?.['codebuddy.ai/turnUsage'];
  const usage = turnUsage?.total?.usage;
  if (!usage) return null;
  return {
    kind: turnUsage.kind || '',
    inputTokens: Number(usage.input_tokens || 0),
    outputTokens: Number(usage.output_tokens || 0),
    cacheReadTokens: Number(usage.cache_read_input_tokens || 0),
    cacheCreationTokens: Number(usage.cache_creation_input_tokens || 0),
  };
}

/**
 * 构造可复放的 transformer。usage/model 信息通过 context 注入。
 *
 * @param {{ onEvent?: (msg: object) => void, onMetrics?: (sample: object) => void, redact?: (text: string) => string }} handlers
 *   redact：错误文本（result.errors[]）进入事件之前的打码函数（codebuddyAgent 注入
 *   maskCodebuddySecret）。只作用于错误文本——助手回复、工具输出原样透传
 */
function createCodebuddyStreamTransformer({ onEvent = () => {}, onMetrics = () => {}, redact = null } = {}) {
  /** @type {Map<string, {type:string,name:string}>} call_id → 工具形态 */
  const toolCalls = new Map();
  let sawAnyResult = false;
  /**
   * 本轮最后一条 usage_update 的用量（CLI 的本轮口径）。没有出现过则为 null。
   *
   * WorkBuddy 的 `result.usage` 是会话累计量，不是本轮值：续聊（`-r`）轮次里它等于之前各轮加本轮
   * （2026-12-19 用 CLI 2.185.0 实测同一会话三轮：25869 → 51776 → 77793，每轮的 usage_update
   * 分别是 25869 / 25907 / 26017；E.3 的四份多轮录制结论相同）。会话第一轮两者恰好相等，
   * 所以此前只有续聊之后才看得出：状态栏和页脚显示的是会话累计（session total 冒充当前 turn）。
   * 本轮值取最后一条 usage_update（CLI 在 result 之前总会给一条 kind 为 snapshot 的本轮汇总）。
   */
  let lastTurnUsage = null;

  function emitItemEvent(phase, item) {
    onEvent({ type: `item.${phase}`, item });
  }

  function handleToolUse(block) {
    const callId = String(block.id || '');
    const name = String(block.name || 'tool');
    const argumentsText = (() => {
      try { return JSON.stringify(block.input ?? {}); } catch (_) { return '{}'; }
    })();
    let item;
    if (isShellToolName(name)) {
      let command = '';
      try {
        const parsed = typeof block.input === 'string' ? JSON.parse(block.input) : (block.input || {});
        command = String(parsed.command || parsed.cmd || '');
      } catch (_) {}
      item = { type: 'command_execution', call_id: callId, id: callId, command, aggregated_output: '' };
      toolCalls.set(callId, { type: 'command_execution', name });
    } else {
      item = { type: 'function_call', call_id: callId, id: callId, name, arguments: argumentsText, aggregated_output: '' };
      toolCalls.set(callId, { type: 'function_call', name });
    }
    emitItemEvent('started', item);
  }

  function handleToolResult(block) {
    const callId = String(block.tool_use_id || '');
    const known = toolCalls.get(callId);
    const outputText = toolResultToText(block.content);
    const isTerminalError = block.is_error === true;
    let item;
    if (known?.type === 'command_execution') {
      item = {
        type: 'command_execution',
        call_id: callId,
        id: callId,
        command: '',
        aggregated_output: outputText,
        exit_code: isTerminalError ? 1 : 0,
      };
    } else {
      item = {
        type: 'function_call',
        call_id: callId,
        id: callId,
        name: known?.name || 'tool',
        arguments: '',
        aggregated_output: outputText,
        status: isTerminalError ? 'failed' : 'completed',
      };
    }
    toolCalls.delete(callId);
    emitItemEvent('completed', item);
  }

  function write(event) {
    if (!event || typeof event !== 'object') return;

    if (event.type === 'system') {
      if (event.subtype === 'init') {
        // 会话元信息：前端不渲染，调试/状态栏用（apiKeySource 区分鉴权通道）
        onEvent({
          type: 'system',
          subtype: 'init',
          session_id: event.session_id || '',
          model: event.model || '',
          apiKeySource: event.apiKeySource || '',
          permissionMode: event.permissionMode || '',
          // CLI 在启动消息里报告的 `/` 命令清单；面板只显示这份清单里的命令。
          slashCommands: normalizeSlashCommands(event.slash_commands),
        });
        return;
      }
      if (event.subtype === 'usage_update') {
        const usage = extractTurnUsage(event);
        if (usage) {
          lastTurnUsage = usage;
          onMetrics(usage);
        }
        return;
      }
      // system/status 等其余子类型：忽略
      return;
    }

    if (event.type === 'assistant') {
      const blocks = Array.isArray(event.message?.content) ? event.message.content : [];
      for (const block of blocks) {
        if (block?.type === 'text' && typeof block.text === 'string') {
          // 完整消息块直接透传（前端 assistant 分支按 content 追加）
          onEvent({ type: 'assistant', message: { content: [{ type: 'text', text: block.text }] } });
        } else if (block?.type === 'thinking' && typeof block.text === 'string') {
          emitItemEvent('updated', { type: 'reasoning', text: block.text });
        } else if (block?.type === 'tool_use') {
          handleToolUse(block);
        }
      }
      return;
    }

    if (event.type === 'user') {
      const blocks = Array.isArray(event.message?.content) ? event.message.content : [];
      for (const block of blocks) {
        if (block?.type === 'tool_result') handleToolResult(block);
      }
      return;
    }

    if (event.type === 'result') {
      if (sawAnyResult) return; // 防御：一个 turn 只收一个 result
      sawAnyResult = true;
      const usage = event.usage || {};
      // 错误文本先打码（字符串项才处理，其它形态保持原样）
      const errors = Array.isArray(event.errors)
        ? event.errors.filter(Boolean).map(error => (typeof error === 'string' && redact ? redact(error) : error))
        : [];
      // 终值：本轮出现过 usage_update 就取最后一条（本轮值），不取会话累计的 result.usage；
      // 一次都没有出现过时没有本轮值可用，沿用 result.usage（现状）。见 lastTurnUsage 的注释。
      const turnUsage = lastTurnUsage || {
        inputTokens: Number(usage.input_tokens || 0),
        outputTokens: Number(usage.output_tokens || 0),
        cacheReadTokens: Number(usage.cache_read_input_tokens || 0),
        cacheCreationTokens: Number(usage.cache_creation_input_tokens || 0),
      };
      onMetrics({
        kind: 'final',
        inputTokens: turnUsage.inputTokens,
        outputTokens: turnUsage.outputTokens,
        cacheReadTokens: turnUsage.cacheReadTokens,
        cacheCreationTokens: turnUsage.cacheCreationTokens,
        ...(Number(event.duration_ms || 0) > 0 ? { durationMs: Number(event.duration_ms) } : {}),
      });
      if (event.is_error === true) {
        // A.4 决策①：错误以 error item + turn.completed(success=false) 表达
        emitItemEvent('completed', {
          type: 'error',
          call_id: `cb-error-${Date.now()}`,
          text: errors.length ? errors.join('; ') : 'Unknown WorkBuddy error',
        });
      }
      onEvent({
        type: 'turn.completed',
        subtype: event.subtype || 'success',
        success: event.is_error !== true,
        errors,
        durationMs: Number(event.duration_ms || 0),
        costUsd: Number(event.total_cost_usd || 0),
        numTurns: Number(event.num_turns || 0),
        sessionId: event.session_id || '',
      });
      return;
    }

    // file-history-snapshot 及未知事件：容忍 + 忽略（A.4 决策⑬）
  }

  /** 新 turn 复用同一 transformer 实例时的状态复位 */
  function reset() {
    toolCalls.clear();
    sawAnyResult = false;
    lastTurnUsage = null;
  }

  return { write, reset };
}

module.exports = {
  createCodebuddyStreamTransformer,
  isShellToolName,
  toolResultToText,
  extractTurnUsage,
};
