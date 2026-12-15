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

// ── 任务结束提示取证（beta.51）──────────────────────────────────────────────
// 背景：用户反馈"任务结束时提示状态和提示音时有时无"，而提示链路（声音闸门
// 放行 → 音频上下文恢复 → 振荡器调度 / 完成提醒判定）此前不落任何事实，事后
// 无从判断是哪一步没走到。渲染端把平铺事实单向上报到这里，白名单过滤后追加
// 到同一份生命周期日志（沿用上面的 512KB 轮转，上限不变）。
// 只记录，不参与任何提醒判定；闸门/播放/提醒逻辑一行不改。
const NOTIFY_DIAG_EVENTS = new Set(['ui:notify-sound', 'ui:task-done']);
const NOTIFY_DIAG_TEXT_FIELDS = [
  'panel', 'agent', 'chatKey', 'kind', 'gate',
  'ctxBefore', 'ctxAfter', 'err', 'vis', 'reason',
];
const NOTIFY_DIAG_BOOL_FIELDS = [
  'hasOut', 'resumed', 'resumeStuck', 'focus',
  'hasTab', 'hasOwner', 'ownerActive', 'panelActive', 'notified',
];
const NOTIFY_DIAG_NUM_FIELDS = ['resumeMs', 'ageMs', 'tones'];
const NOTIFY_DIAG_TEXT_MAX = 80;
// 限频：正常每次任务结束 ≤ 3 行；上限只用于兜住渲染端异常循环，
// 避免取证行把真正有用的运行生命周期记录挤出轮转窗口。
const NOTIFY_DIAG_RATE_LIMIT = 200;
const NOTIFY_DIAG_RATE_WINDOW_MS = 60 * 1000;
const NOTIFY_DIAG_SECRET_RE = /(sk-[A-Za-z0-9_-]{4,})|api[_-]?key|authorization|bearer|access[_-]?token/i;

let notifyDiagWindow = { start: 0, count: 0, dropped: 0 };

/**
 * 白名单过滤渲染端上报：未知事件 → null；只保留登记过的字段，
 * 文本压空白并截断，数字取整并限幅。不信任渲染端的任何输入。
 */
function sanitizeNotifyDiagnostic(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const event = String(payload.event || '');
  if (!NOTIFY_DIAG_EVENTS.has(event)) return null;
  const out = { event };
  for (const key of NOTIFY_DIAG_TEXT_FIELDS) {
    if (typeof payload[key] !== 'string') continue;
    const text = payload[key].replace(/\s+/g, ' ').trim().slice(0, NOTIFY_DIAG_TEXT_MAX);
    if (!text) continue;
    out[key] = NOTIFY_DIAG_SECRET_RE.test(text) ? '[redacted]' : text;
  }
  for (const key of NOTIFY_DIAG_BOOL_FIELDS) {
    if (typeof payload[key] === 'boolean') out[key] = payload[key];
  }
  for (const key of NOTIFY_DIAG_NUM_FIELDS) {
    const value = payload[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    out[key] = Math.round(Math.min(Math.max(value, 0), 24 * 3600 * 1000));
  }
  return out;
}

function allowNotifyDiagnostic(now) {
  if (now - notifyDiagWindow.start >= NOTIFY_DIAG_RATE_WINDOW_MS) {
    if (notifyDiagWindow.dropped > 0) {
      logRunLifecycleEvent('ui:notify-diag-dropped', { dropped: notifyDiagWindow.dropped });
    }
    notifyDiagWindow = { start: now, count: 0, dropped: 0 };
  }
  if (notifyDiagWindow.count < NOTIFY_DIAG_RATE_LIMIT) {
    notifyDiagWindow.count += 1;
    return true;
  }
  notifyDiagWindow.dropped += 1;
  return false;
}

/**
 * 记一条任务结束提示取证。payload 形如 { event: 'ui:notify-sound', ...fields }。
 * 永不抛错（日志失败不能影响提醒本身）。
 */
function logNotifyDiagnostic(payload) {
  try {
    const { event, ...fields } = sanitizeNotifyDiagnostic(payload) || {};
    if (!event) return false;
    if (!allowNotifyDiagnostic(Date.now())) return false;
    return logRunLifecycleEvent(event, fields);
  } catch (_) {
    return false;
  }
}

/** 测试注入：清零限频窗口 */
function _resetNotifyDiagRateForTest() {
  notifyDiagWindow = { start: 0, count: 0, dropped: 0 };
}

/**
 * 注册渲染端取证上报通道（单向 on，无回包）。targetIpcMain 由调用方传入，
 * 本模块不直接依赖 electron。
 */
function registerNotifyDiagnosticIpc(targetIpcMain) {
  if (!targetIpcMain || typeof targetIpcMain.on !== 'function') return false;
  try {
    const { CORE_CHANNELS } = require('../shared/ipcChannels');
    targetIpcMain.on(CORE_CHANNELS.NOTIFY_DIAGNOSTIC_LOG, (_event, payload) => {
      logNotifyDiagnostic(payload);
    });
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = {
  getRunLifecycleLogPath,
  logRunLifecycleEvent,
  recordClaudeStderrChunk,
  sanitizeNotifyDiagnostic,
  logNotifyDiagnostic,
  registerNotifyDiagnosticIpc,
  _setRunLifecycleLogPathForTest,
  _resetNotifyDiagRateForTest,
};
