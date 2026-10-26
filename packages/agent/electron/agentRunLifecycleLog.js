'use strict';

/**
 * Agent 运行生命周期取证日志（始终开启）。
 *
 * 背景（2026-10-15 GT-HMI 会话断流排查）：CLI 子进程由 SDK 内部 spawn，
 * 应用不持有句柄；进程死亡时 for-await 循环静默结束，console.warn 在打包
 * 版中消失 —— 事后完全无法判断"什么时候断的、怎么断的、谁杀的"。
 *
 * 本日志以单行 JSON 记录 Claude 运行的关键生命周期事实（spawn / 输入路由 /
 * 中止与替换 / 控制流断裂 / 异常 / 结束原因与退出码），供断流事后取证。
 * 体量控制：512KB × 2 份轮转；不记 apiKey/baseURL 等敏感字段。
 *
 * 与 diagnostics 开关无关（那是 token 指标等重型诊断的 opt-in 门）——
 * 生命周期日志是故障排查的底线设施，必须默认存在。
 */

const path = require('path');
const { appendLogLineWithRotation } = require('./diagnosticsFileUtils');
const { getMindCraftUserDataDir } = require('./userDataPath');

const LIFECYCLE_LOG_MAX_BYTES = 512 * 1024;

let overridePath = '';

function getRunLifecycleLogPath() {
  if (overridePath) return overridePath;
  return path.join(getMindCraftUserDataDir(), 'logs', 'agent-run-lifecycle.log');
}

/**
 * 追加一条生命周期事件。fields 必须是可 JSON 化的平铺字段；
 * 永不抛错（日志失败不能影响运行本身）。
 */
function logRunLifecycleEvent(event, fields = {}) {
  try {
    const entry = JSON.stringify({ t: new Date().toISOString(), event, ...fields });
    appendLogLineWithRotation(getRunLifecycleLogPath(), `${entry}\n`, {
      maxBytes: LIFECYCLE_LOG_MAX_BYTES,
    });
    return true;
  } catch (_) {
    return false;
  }
}

/** 测试注入：重定向日志路径（传 '' 恢复默认） */
function _setRunLifecycleLogPathForTest(p) {
  overridePath = p || '';
}

// ── CLI stderr 尾巴捕获（beta.9 断流取证升级）──────────────────────────────
// 背景：CLI 子进程死亡（heap OOM / 未捕获异常）时会把致命错误打到 stderr，
// 但 SDK 内部 spawn 的 stderr 默认无人消费——死因证据随进程消失。
// SDK Options.stderr 回调在进程退出（stderr 关闭，带短 grace）前保证送达，
// 这里做两件事：① 命中致命特征的块立即落盘（claude:stderr-hot）；
// ② 全量保存在 run 状态的定长尾巴里，由 claudeAgent finally 统一 flush。
const STDERR_TAIL_BUFFER_CHARS = 8 * 1024;
const STDERR_HOT_PATTERN = /(fatal|out of memory|heap|uncaught|unhandled|segfault|SIGSEGV|abort)/i;

/**
 * 记录一块 CLI stderr。state 为运行状态对象（sessionRun），累积到
 * state.stderrTail / state.stderrChunks；命中致命特征时立即写日志。
 */
function recordClaudeStderrChunk(state, chunk, meta = {}) {
  const s = String(chunk || '');
  if (!s) return;
  state.stderrTail = (state.stderrTail || '') + s;
  if (state.stderrTail.length > STDERR_TAIL_BUFFER_CHARS) {
    state.stderrTail = state.stderrTail.slice(state.stderrTail.length - STDERR_TAIL_BUFFER_CHARS);
  }
  state.stderrChunks = (state.stderrChunks || 0) + 1;
  if (STDERR_HOT_PATTERN.test(s)) {
    logRunLifecycleEvent('claude:stderr-hot', {
      chatKey: meta.chatKey || '',
      runId: meta.runId,
      excerpt: s.slice(-400).replace(/\s+/g, ' ').trim(),
    });
  }
}

module.exports = {
  getRunLifecycleLogPath,
  logRunLifecycleEvent,
  recordClaudeStderrChunk,
  _setRunLifecycleLogPathForTest,
};
