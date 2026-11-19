'use strict';

/**
 * CodeBuddy Agent — P1 最小闭环（参照 codexAgent.js 模式精简）。
 *
 * 范围（docs/codebuddy-provider-plan.md §2.2）：
 * - check-env：CLI 探测 + 版本 + 能力（environment.js / cliCapabilities.js）
 * - chat-send（AGENT_QUERY）：CodebuddyCliClient 单发 turn，stream-json 事件
 *   经 streamTransform 归一后推 AGENT_MESSAGE / AGENT_METRICS / AGENT_DONE
 * - chat-abort（AGENT_ABORT）：taskkill 进程树 + 自构中止消息（A.4 决策⑤）
 * - scan-sessions：~/.codebuddy/projects/ 会话发现（P1 简版）
 * - 鉴权：环境变量注入（CODEBUDDY_API_KEY / CODEBUDDY_BASE_URL，A.7）
 *
 * P1 运行时配置存 Conf（mindcraft-codebuddy）；P2 接入 SQLite providers
 * 渠道体系后由此处读取合并（三层合并与 codex 对齐）。
 */

const { ipcMain } = require('electron');
const { Conf } = require('electron-conf');
const path = require('path');
const { createRuntimeConf } = require('./shared/createRuntimeConf');
const { getFullEnv } = require('./shared/shellPathHelper');
const { t: lt } = require('./localeHelper');
const { CODEBUDDY_CHANNELS } = require('../shared/ipcChannels');

const {
  findGlobalCodebuddyPath,
  findGlobalCodebuddyPathAsync,
  getConfiguredCodebuddyPath,
  isExecutableHealthy,
  isExecutableHealthyAsync,
  clearGlobalCodebuddyPathCache,
  setCodebuddyConfRef,
  isInstallingCodebuddy,
  setInstallingCodebuddy,
} = require('./codebuddy/environment');
const { CodebuddyCliClient, PERMISSION_MODES } = require('./codebuddy/cliTransport');
const { getCodebuddyCliCapabilities } = require('./codebuddy/cliCapabilities');
const { createCodebuddyStreamTransformer } = require('./codebuddy/streamTransform');
const { registerCodebuddyEnvironmentIpc } = require('./codebuddy/environmentIpc');
const {
  getCodebuddyProjectsDir,
  scanCodebuddySessions,
} = require('./codebuddy/sessionScan');

// ---- 运行时配置（Conf，P2 换 SQLite providers 权威层） ----

const codebuddyRuntimeConf = createRuntimeConf(Conf, { name: 'mindcraft-codebuddy' });
setCodebuddyConfRef(codebuddyRuntimeConf);

/** run_mode 两档读取（A.4 决策②；非法值回落 readonly） */
function readCodebuddyPermissionMode() {
  const raw = String(codebuddyRuntimeConf.get('codebuddyPermissionMode', '') || '').trim();
  return raw === PERMISSION_MODES.AUTO ? PERMISSION_MODES.AUTO : PERMISSION_MODES.READONLY;
}

function readCodebuddyRequestRuntime() {
  return {
    apiKey: String(codebuddyRuntimeConf.get('codebuddyApiKey', '') || '').trim(),
    baseUrl: String(codebuddyRuntimeConf.get('codebuddyBaseUrl', '') || '').trim(),
    model: String(codebuddyRuntimeConf.get('codebuddyModel', '') || '').trim(),
    permissionMode: readCodebuddyPermissionMode(),
  };
}

// ---- 会话状态（与 codexAgent 同构的轻量版） ----

/** @type {Map<string, object>} sessionId → run state */
const codebuddySessions = new Map();
/** @type {Map<string, string>} sessionId → CBC cliSessionId（resume 绑定） */
const cliSessionIds = new Map();

let sessionSeq = 0;
function nextCodebuddySessionRunId() {
  sessionSeq += 1;
  return `cb-${Date.now().toString(36)}-${sessionSeq}`;
}

/** 安全发送 IPC，避免窗口已销毁时抛错 */
function safeSend(sender, channel, ...args) {
  try {
    if (sender && !sender.isDestroyed()) sender.send(channel, ...args);
  } catch (_) {}
}

function listActiveCodebuddyRuns(sessions = codebuddySessions) {
  const out = [];
  for (const [sessionId, s] of sessions) {
    if (!s.streamClosed) out.push({ sessionId, runId: s.runId, startedAt: s.startTime });
  }
  return out;
}

function hasActiveCodebuddyRuns() {
  return listActiveCodebuddyRuns().length > 0;
}

function buildCodebuddyAgentDonePayload({ sessionId, cliSessionId = '', reason = 'completed' } = {}) {
  return { sessionId, cliSessionId, reason };
}

// ---- 会话发现：叶子模块 codebuddy/sessionScan.js（无 Electron 依赖，可单测） ----

// ---- IPC 注册 ----

function setupCodebuddyCliHandlers() {
  // 环境检测 / 安装 / 路径选择
  registerCodebuddyEnvironmentIpc(ipcMain, {
    findGlobalCodebuddyPath,
    findGlobalCodebuddyPathAsync,
    getConfiguredExecutablePath: getConfiguredCodebuddyPath,
    isExecutableHealthy,
    isExecutableHealthyAsync,
    clearGlobalCodebuddyPathCache,
    isInstallingCodebuddy,
    setInstallingCodebuddy,
    hasActiveCodebuddyRuns,
    lt,
  });

  ipcMain.handle(CODEBUDDY_CHANNELS.GET_EXECUTABLE_PATH, () => getConfiguredCodebuddyPath());
  ipcMain.handle(CODEBUDDY_CHANNELS.SET_EXECUTABLE_PATH, (_, execPath) => {
    codebuddyRuntimeConf.set('codebuddyExecutablePath', String(execPath || '').trim());
    clearGlobalCodebuddyPathCache();
    return { ok: true };
  });

  // 免登录环境变量渠道配置（P1 冒烟主路径；P2 由 SQLite providers 合并）
  ipcMain.handle(CODEBUDDY_CHANNELS.GET_API_CONFIG, () => {
    const rt = readCodebuddyRequestRuntime();
    // 不回传 key 本体，只回传存在性标记，避免渲染端泄漏
    return {
      hasApiKey: Boolean(rt.apiKey),
      baseUrl: rt.baseUrl,
      model: rt.model,
      permissionMode: rt.permissionMode,
    };
  });
  ipcMain.handle(CODEBUDDY_CHANNELS.SET_API_CONFIG, (_, { apiKey, baseUrl, model, permissionMode } = {}) => {
    if (apiKey !== undefined) codebuddyRuntimeConf.set('codebuddyApiKey', String(apiKey || '').trim());
    if (baseUrl !== undefined) codebuddyRuntimeConf.set('codebuddyBaseUrl', String(baseUrl || '').trim());
    if (model !== undefined) codebuddyRuntimeConf.set('codebuddyModel', String(model || '').trim());
    if (permissionMode !== undefined) {
      const normalized = String(permissionMode).trim() === PERMISSION_MODES.AUTO
        ? PERMISSION_MODES.AUTO
        : PERMISSION_MODES.READONLY;
      codebuddyRuntimeConf.set('codebuddyPermissionMode', normalized);
    }
    return { ok: true };
  });

  ipcMain.handle(CODEBUDDY_CHANNELS.GET_MODEL, () => String(codebuddyRuntimeConf.get('codebuddyModel', '') || ''));
  ipcMain.handle(CODEBUDDY_CHANNELS.SET_MODEL, (_, model) => {
    codebuddyRuntimeConf.set('codebuddyModel', String(model || '').trim());
    return { ok: true };
  });

  // P1 官方登录态下的已知模型清单（A.6 实测；P2 接 local_storage 动态发现）
  const OFFICIAL_MODELS = [
    'hy4std', 'hy4flash-free', 'hy4flash', 'deepseek-v4.1-flash',
    'glm-5.3', 'glm-5.3-flash', 'glm-5.2', 'space-bunny',
    'minimax-m3.1-flash', 'minimax-m2.7', 'kimi-k3.1-pro', 'kimi-k3-1',
    'kimi-k2.8-preview', 'deepseek-v4-pro', 'step-5-preview', 'mimo-v2.6-pro',
  ];
  ipcMain.handle(CODEBUDDY_CHANNELS.LIST_AVAILABLE_MODELS, () => ({ models: OFFICIAL_MODELS }));

  ipcMain.handle(CODEBUDDY_CHANNELS.SCAN_SESSIONS, async (_, { homeDir, limit } = {}) => {
    return scanCodebuddySessions({ homeDir, limit });
  });

  ipcMain.handle(CODEBUDDY_CHANNELS.AGENT_ACTIVE_RUNS, () => listActiveCodebuddyRuns());

  ipcMain.handle(CODEBUDDY_CHANNELS.AGENT_ABORT, async (_, sessionId) => {
    const s = codebuddySessions.get(sessionId);
    if (!s) return { ok: false, reason: 'not_running' };
    try { s.abortController?.abort?.(); } catch (_) {}
    try { s.thread?.cancel?.(); } catch (_) {}
    s.abortRequested = true;
    // A.4 决策⑤：CLI 无优雅中止事件，自构中止消息（与 codex 同款 system/abort）
    safeSend(s.event?.sender, CODEBUDDY_CHANNELS.AGENT_MESSAGE, {
      sessionId,
      msg: { type: 'system', subtype: 'abort', message: { content: [{ type: 'text', text: lt('aborted') }] } },
    });
    return { ok: true };
  });

  ipcMain.handle(CODEBUDDY_CHANNELS.AGENT_QUERY, async (event, {
    prompt,
    cwd,
    sessionId,
    model: modelOverride,
    permissionMode: permissionModeOverride,
  } = {}) => {
    const existing = codebuddySessions.get(sessionId);
    if (existing && !existing.streamClosed) {
      return { accepted: false, reason: 'session_already_running' };
    }

    const runtime = readCodebuddyRequestRuntime();
    const model = String(modelOverride || '').trim() || runtime.model;
    const permissionMode = permissionModeOverride === PERMISSION_MODES.AUTO || permissionModeOverride === PERMISSION_MODES.READONLY
      ? permissionModeOverride
      : runtime.permissionMode;
    const resolvedCwd = path.resolve(cwd || process.cwd());
    const prevCliId = cliSessionIds.get(sessionId) || '';

    const executablePath = findGlobalCodebuddyPath();
    if (!executablePath) throw new Error('CodeBuddy CLI executable was not found');
    const cliCapability = await getCodebuddyCliCapabilities(executablePath);
    if (!cliCapability.compatible) {
      throw new Error('CodeBuddy CLI must support `-p --output-format stream-json` and `-r` resume');
    }

    const runId = nextCodebuddySessionRunId();
    const abortController = new AbortController();
    const sessionState = {
      runId,
      thread: null,
      abortController,
      event,
      sessionId,
      startTime: Date.now(),
      cwd: resolvedCwd,
      streamClosed: false,
      doneSent: false,
      abortRequested: false,
    };
    codebuddySessions.set(sessionId, sessionState);

    // 异步驱动 turn；AGENT_QUERY 立即返回 accepted（与 codex 一致）
    (async () => {
      let doneReason = 'completed';
      let transformerDone = false;
      const finalize = (reason) => {
        if (transformerDone) return;
        transformerDone = true;
        doneReason = reason;
      };
      try {
        const client = new CodebuddyCliClient({
          executablePath,
          apiKey: runtime.apiKey,
          ...(runtime.baseUrl ? { baseUrl: runtime.baseUrl } : {}),
          capabilities: cliCapability.capabilities,
          env: getFullEnv(),
        });
        const threadOptions = {
          workingDirectory: resolvedCwd,
          ...(model ? { model } : {}),
          permissionMode,
        };
        const thread = prevCliId ? client.resumeThread(prevCliId, threadOptions) : client.startThread(threadOptions);
        const s = codebuddySessions.get(sessionId);
        if (!s || s.runId !== runId) return;
        s.thread = thread;

        const transformer = createCodebuddyStreamTransformer({
          onEvent: (msg) => {
            const cur = codebuddySessions.get(sessionId);
            if (!cur || cur.runId !== runId) return;
            safeSend(cur.event?.sender, CODEBUDDY_CHANNELS.AGENT_MESSAGE, { sessionId, msg: { ...msg, _runId: runId } });
          },
          onMetrics: (sample) => {
            const cur = codebuddySessions.get(sessionId);
            if (!cur || cur.runId !== runId) return;
            safeSend(cur.event?.sender, CODEBUDDY_CHANNELS.AGENT_METRICS, {
              sessionId,
              model: model || '',
              source: 'usage_update',
              scope: sample.kind === 'final' ? 'turn-final' : 'turn-live',
              inputTokens: sample.inputTokens,
              outputTokens: sample.outputTokens,
              cacheReadTokens: sample.cacheReadTokens,
              cacheCreationTokens: sample.cacheCreationTokens,
              _runId: runId,
            });
          },
        });

        // 轮次空闲超时保护（10 分钟无事件视为挂死）
        const TURN_TIMEOUT_MS = 10 * 60 * 1000;
        let turnTimedOut = false;
        let turnTimeout = null;
        const resetTurnTimeout = () => {
          if (turnTimeout) clearTimeout(turnTimeout);
          turnTimeout = setTimeout(() => {
            turnTimedOut = true;
            try { abortController.abort(); } catch (_) {}
            try { codebuddySessions.get(sessionId)?.thread?.forceCloseAfterTerminal?.(); } catch (_) {}
            const cur = codebuddySessions.get(sessionId);
            safeSend(cur?.event?.sender || event.sender, CODEBUDDY_CHANNELS.AGENT_MESSAGE, {
              sessionId,
              msg: { type: 'system', subtype: 'error', message: { content: [{ type: 'text', text: lt('codex.timeout') || 'Turn timed out' }] } },
            });
          }, TURN_TIMEOUT_MS);
        };
        resetTurnTimeout();

        try {
          const { events } = await thread.runStreamed(String(prompt || ''), { signal: abortController.signal });
          for await (const cbEvent of events) {
            const cur = codebuddySessions.get(sessionId);
            if (!cur || cur.runId !== runId) return;
            resetTurnTimeout();
            transformer.write(cbEvent);
            // resume 绑定：transport 已从 system/init 提取 session_id
            if (thread.id && cliSessionIds.get(sessionId) !== thread.id) {
              cliSessionIds.set(sessionId, thread.id);
            }
          }
          finalize('completed');
        } finally {
          if (turnTimeout) clearTimeout(turnTimeout);
        }
        if (turnTimedOut) finalize('failed');
      } catch (err) {
        const errMsg = err?.message || String(err || '');
        if (err?.name === 'AbortError' || errMsg.includes('The operation was aborted')) {
          finalize('aborted');
        } else {
          finalize('failed');
          const cur = codebuddySessions.get(sessionId);
          safeSend(cur?.event?.sender || event.sender, CODEBUDDY_CHANNELS.AGENT_MESSAGE, {
            sessionId,
            msg: { type: 'system', subtype: 'error', message: { content: [{ type: 'text', text: errMsg }] } },
          });
        }
      } finally {
        const cur = codebuddySessions.get(sessionId);
        if (cur && cur.runId === runId) {
          cur.streamClosed = true;
          if (!cur.doneSent) {
            cur.doneSent = true;
            safeSend(cur.event?.sender, CODEBUDDY_CHANNELS.AGENT_DONE, buildCodebuddyAgentDonePayload({
              sessionId,
              cliSessionId: cliSessionIds.get(sessionId) || '',
              reason: doneReason,
            }));
          }
        }
      }
    })();

    return { accepted: true, runId };
  });
}

function resetCodebuddyRuntime() {
  for (const [, s] of codebuddySessions) {
    try { s.abortController?.abort?.(); } catch (_) {}
    try { s.thread?.cancel?.(); } catch (_) {}
  }
  codebuddySessions.clear();
  cliSessionIds.clear();
}

module.exports = {
  setupCodebuddyCliHandlers,
  resetCodebuddyRuntime,
  listActiveCodebuddyRuns,
  scanCodebuddySessions,
  getCodebuddyProjectsDir,
  readCodebuddyRequestRuntime,
  buildCodebuddyAgentDonePayload,
  codebuddySessions,
  __test__: {
    nextCodebuddySessionRunId,
    readCodebuddyPermissionMode,
  },
};
