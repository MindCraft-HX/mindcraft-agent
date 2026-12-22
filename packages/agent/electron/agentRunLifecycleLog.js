'use strict';

/**
 * Agent 崩溃与异常黑匣子日志（仅在进程崩溃 / 子进程异常退出 / 致命错误时落盘）。
 *
 * 策略（设置中心改版清理 A 方案）：
 *   - 正常对话过程（run-start / stream-input / 正常 run-end / handlers-ready 等）0 磁盘写入；
 *   - 仅当主进程/渲染进程/GPU 子进程崩溃、CLI 子进程致命 stderr、控制流异常断裂、
 *     回合非预期中断或运行报错时才追加单行 JSON；
 *   - 体量上限：512KB × 2 份轮转（总计 ≤ 1MB），绝不记录 apiKey 等敏感字段，永不抛错。
 */

const path = require('path');
const { appendLogLineWithRotation } = require('./diagnosticsFileUtils');
const { getMindCraftUserDataDir } = require('./userDataPath');

const LIFECYCLE_LOG_MAX_BYTES = 512 * 1024;
const STDERR_TAIL_BUFFER_CHARS = 8 * 1024;
const STDERR_HOT_PATTERN = /(fatal|out of memory|heap|uncaught|unhandled|segfault|SIGSEGV|abort)/i;

const CRASH_OR_ERROR_EXACT_EVENTS = new Set([
  'main:uncaught-exception',
  'main:unhandled-rejection',
  'main:child-process-gone',
  'main:render-process-gone',
  'main:open-external-failed',
  'claude:stderr-hot',
  'claude:control-broken',
]);

const CRASH_OR_ERROR_EVENT_SUFFIX_RE = /(?::|-)(?:error|failed|crash|fatal)$/i;

let overridePath = '';

function getRunLifecycleLogPath() {
  if (overridePath) return overridePath;
  return path.join(getMindCraftUserDataDir(), 'logs', 'agent-run-lifecycle.log');
}

/**
 * 判定是否为需要落盘的崩溃 / 子进程异常退出 / 致命错误事件。
 * 正常回合生命周期（run-start / stream-input / completed|aborted run-end / 常规导航与电源切换）一律跳过写盘。
 */
function shouldPersistLifecycleEvent(event, fields = {}) {
  const name = String(event || '').trim();
  if (!name) return false;
  if (CRASH_OR_ERROR_EXACT_EVENTS.has(name)) return true;
  if (CRASH_OR_ERROR_EVENT_SUFFIX_RE.test(name)) return true;

  if (name.endsWith(':run-end')) {
    const reason = String(fields?.reason || '');
    if (reason === 'interrupted' || reason === 'failed') return true;
    if (fields?.controlStreamBroken === true || fields?.danglingToolUse === true) return true;
    if (
      typeof fields?.exitCode === 'number' &&
      fields.exitCode !== 0 &&
      fields?.abortRequested !== true &&
      reason !== 'aborted'
    ) {
      return true;
    }
    return false;
  }

  if (name === 'claude:stderr-tail') {
    if (fields?.abnormal === true) return true;
    const tail = String(fields?.tail || '');
    return Boolean(tail && STDERR_HOT_PATTERN.test(tail));
  }

  return false;
}

/**
 * 记录一条异常生命周期事件（常规非异常事件直接内存短路返回 false，0 磁盘写入）。
 */
function logRunLifecycleEvent(event, fields = {}) {
  try {
    if (!shouldPersistLifecycleEvent(event, fields)) return false;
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

/**
 * 记录一块 CLI stderr。累积到 state.stderrTail（上限 8KB），命中致命特征时立即落盘。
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
  shouldPersistLifecycleEvent,
  logRunLifecycleEvent,
  recordClaudeStderrChunk,
  _setRunLifecycleLogPathForTest,
};
