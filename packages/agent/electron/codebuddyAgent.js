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

const { ipcMain, BrowserWindow } = require('electron');
const { Conf } = require('electron-conf');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { createRuntimeConf } = require('./shared/createRuntimeConf');
const { getFullEnv } = require('./shared/shellPathHelper');
const { t: lt } = require('./localeHelper');
const { CODEBUDDY_CHANNELS } = require('../shared/ipcChannels');
const { getMindCraftUserDataDir } = require('./userDataPath');
const { getDb, persistDb } = require('./db');
const {
  findSessionRecordByProvider,
  deleteSessionRecordsByProvider,
  setSessionTitle: setRegistrySessionTitle,
} = require('./sessionRegistry');
const {
  findByProviderScan,
  setSessionTitle: setRepoSessionTitle,
  deleteSession: deleteRepoSession,
} = require('./sessionRepository');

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
  buildCodebuddySessionSummaries,
} = require('./codebuddy/sessionScan');
const { readCodebuddyHistorySync } = require('./codebuddy/historyReader');
const { createCodebuddyPanelStateStore } = require('./codebuddy/panelState');
const { createCodebuddyAuthWindowOpener } = require('./codebuddy/authWindow');
const { portProviderToCodebuddy } = require('./codebuddy/channelPort');
const {
  createCodebuddyLoginHost,
  probeCodebuddyLoginChannel,
  LOGIN_HOST_STATES,
} = require('./codebuddy/loginHost');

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
/** In-App Login 托管进程单例（LOGIN_START/LOGIN_CANCEL 管理） */
let loginHostInstance = null;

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

function setupCodebuddyCliHandlers({ getParentWindow = null } = {}) {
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

  // P2 批次 B：返回前端可消费的 summary（cwd + 标题 + mtime/size），
  // 面板侧栏按 cwd 过滤合并（buildCodebuddySessionSummaries 注入 historyReader）
  ipcMain.handle(CODEBUDDY_CHANNELS.SCAN_SESSIONS, async (_, { homeDir, limit } = {}) => {
    const summaries = buildCodebuddySessionSummaries({
      homeDir,
      limit: Number(limit) || 100,
      readHistorySync: readCodebuddyHistorySync,
    });
    return { sessions: summaries };
  });

  // ---- P2 批次 A：会话生命周期（transcript 读写 + registry 清理） ----

  function locateCodebuddyTranscript({ homeDir, cliSessionId, filePath } = {}) {
    if (filePath && fs.existsSync(filePath)) return filePath;
    if (!cliSessionId) return '';
    const { sessions } = scanCodebuddySessions({ homeDir, limit: 2000 });
    const hit = sessions.find(s => s.cliSessionId === cliSessionId);
    return hit ? hit.filePath : '';
  }

  ipcMain.handle(CODEBUDDY_CHANNELS.GET_SESSION, (_, { homeDir, cliSessionId, filePath } = {}) => {
    const resolved = locateCodebuddyTranscript({ homeDir, cliSessionId, filePath });
    if (!resolved) return { exists: false, events: [], meta: {}, filePath: '' };
    const { events, meta } = readCodebuddyHistorySync(resolved);
    return { exists: true, events, meta, filePath: resolved };
  });

  // 标题提取：transcript 无标题字段，取首条 user 消息截断（A.3 第 9 条）
  ipcMain.handle(CODEBUDDY_CHANNELS.GET_SESSION_TITLE, (_, { homeDir, cliSessionId, filePath } = {}) => {
    const resolved = locateCodebuddyTranscript({ homeDir, cliSessionId, filePath });
    if (!resolved) return { title: '', found: false };
    const { events } = readCodebuddyHistorySync(resolved, { maxLines: 400 });
    const firstUser = events.find(e => e.type === 'user');
    const blocks = Array.isArray(firstUser?.message?.content) ? firstUser.message.content : [];
    const text = blocks.map(b => (typeof b?.text === 'string' ? b.text : '')).join(' ').replace(/\s+/g, ' ').trim();
    if (!text) return { title: '', found: false };
    const title = text.length > 80 ? `${text.slice(0, 80)}…` : text;
    return { title, found: true };
  });

  function abortActiveCodebuddyRun(sessionId) {
    const s = codebuddySessions.get(sessionId);
    if (!s || s.abortRequested) return false;
    s.abortRequested = true;
    try { s.abortController?.abort?.(); } catch (_) {}
    try { s.thread?.cancel?.(); } catch (_) {}
    try { s.thread?.forceCloseAfterTerminal?.(); } catch (_) {}
    return true;
  }

  ipcMain.handle(CODEBUDDY_CHANNELS.DELETE_SESSION, async (_, {
    filePath, cliSessionId, chatKey, sessionId,
  } = {}) => {
    try {
      const resolved = locateCodebuddyTranscript({ cliSessionId, filePath });
      let deletedTranscript = false;
      if (resolved && fs.existsSync(resolved)) {
        fs.unlinkSync(resolved);
        deletedTranscript = true;
      }
      const key = chatKey || sessionId || '';
      const deletedRecords = deleteSessionRecordsByProvider({
        agent: 'codebuddy',
        filePath: resolved,
        cliSessionId,
        chatKey: key,
      });
      if (key) {
        // 同步回收运行中的 run，避免子进程变孤儿常驻（对齐 codex 删除语义）
        abortActiveCodebuddyRun(key);
        codebuddySessions.delete(key);
        cliSessionIds.delete(key);
        let db = null;
        try { db = await getDb({ userDataDir: getMindCraftUserDataDir() }); } catch (_) {}
        if (db) {
          deleteRepoSession(db, key);
          await persistDb();
        }
      }
      return { ok: deletedTranscript || deletedRecords > 0, deletedTranscript, deletedRecords };
    } catch (e) {
      return { ok: false, error: e?.message || String(e), deletedTranscript: false, deletedRecords: 0 };
    }
  });

  ipcMain.handle(CODEBUDDY_CHANNELS.RENAME_SESSION, async (_, { sessionId, title } = {}) => {
    if (!sessionId || !title) return { success: false, error: 'missing sessionId or title' };
    try {
      // SQLite 权威层优先，JSON registry 回退（与 codex RENAME_SESSION 同链路）
      let db = null;
      let record = null;
      try { db = await getDb({ userDataDir: getMindCraftUserDataDir() }); } catch (_) {}
      if (db) record = findByProviderScan(db, 'codebuddy', { cliSessionId: sessionId });
      if (!record?.chatKey) {
        record = findSessionRecordByProvider({ agent: 'codebuddy', cliSessionId: sessionId });
      }
      if (!record?.chatKey) return { success: false, error: 'registry session not found' };
      const titleArgs = {
        agent: 'codebuddy',
        cwd: record.cwd,
        cliSessionId: record.provider?.cliSessionId || sessionId,
        filePath: record.provider?.filePath || '',
      };
      let result = null;
      if (db) result = setRepoSessionTitle(db, record.chatKey, title, titleArgs);
      if (!result?.ok) result = setRegistrySessionTitle(record.chatKey, title, titleArgs);
      if (result?.ok && db) await persistDb();
      return { success: Boolean(result?.ok), error: result?.error };
    } catch (e) {
      return { success: false, error: e?.message || 'unknown' };
    }
  });

  // ---- P2 批次 A：In-App Login（pty 托管，A.6 定案路径） ----

  /** ② 信号：local_storage 出现含 userId 的大 entry（d43e9699 形态，A.6） */
  function checkCodebuddyLoginStorage(homeDir = os.homedir()) {
    try {
      const dir = path.join(homeDir, '.codebuddy', 'local_storage');
      if (!fs.existsSync(dir)) return false;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !/^entry_.+\.info$/i.test(entry.name)) continue;
        const entryPath = path.join(dir, entry.name);
        try {
          const stat = fs.statSync(entryPath);
          if (stat.size < 2048) continue; // internal/productFeatures 小 entry 非登录标志
          const head = fs.readFileSync(entryPath, 'utf8').slice(0, 65536);
          if (head.includes('userId')) return true;
        } catch (_) {}
      }
    } catch (_) {}
    return false;
  }

  ipcMain.handle(CODEBUDDY_CHANNELS.LOGIN_START, async (event) => {
    if (loginHostInstance) return { ok: false, reason: 'already_running' };
    const executablePath = findGlobalCodebuddyPath();
    if (!executablePath) return { ok: false, reason: 'cli_not_found' };
    const sender = event.sender;
    let lastState = LOGIN_HOST_STATES.STARTING;
    loginHostInstance = createCodebuddyLoginHost({
      executablePath,
      cwd: os.homedir(),
      env: getFullEnv(),
      spawnPty: (file, args, opts) => require('node-pty').spawn(file, args, opts),
      checkLoginStorage: () => checkCodebuddyLoginStorage(),
      onState: (state, payload) => {
        lastState = state;
        // 登录成功即自动关闭应用内授权窗口（用户无需手动关）
        if (state === LOGIN_HOST_STATES.LOGGED_IN) closeCodebuddyAuthWindow();
        safeSend(sender, CODEBUDDY_CHANNELS.LOGIN_STATE, { state, ...payload });
        if (state === LOGIN_HOST_STATES.EXITED) loginHostInstance = null;
      },
    });
    await loginHostInstance.start();
    return { ok: lastState !== LOGIN_HOST_STATES.FAILED, state: lastState };
  });

  ipcMain.handle(CODEBUDDY_CHANNELS.LOGIN_CANCEL, async () => {
    if (!loginHostInstance) return { ok: false, reason: 'not_running' };
    loginHostInstance.cancel();
    return { ok: true };
  });

  // A.6 定案：授权 URL 应用内 BrowserWindow 打开（白名单域，单例窗口，
  // 挂主窗口为非模态子窗口；登录成功信号自动关闭）
  const { openCodebuddyAuthWindow, closeCodebuddyAuthWindow } = createCodebuddyAuthWindowOpener({
    BrowserWindow,
    getParentWindow,
  });
  ipcMain.handle(CODEBUDDY_CHANNELS.OPEN_AUTH_WINDOW, (_, url) => openCodebuddyAuthWindow(url));

  // ③ 权威信号：探活 init.apiKeySource（copilot.tencent.com=官方登录）
  ipcMain.handle(CODEBUDDY_CHANNELS.LOGIN_GET_STATUS, async () => {
    const hasStorage = checkCodebuddyLoginStorage();
    const executablePath = findGlobalCodebuddyPath();
    if (!executablePath) {
      return { hasStorage, cliFound: false, official: false, apiKeySource: '', model: '', error: 'cli_not_found' };
    }
    const rt = readCodebuddyRequestRuntime();
    const probe = await probeCodebuddyLoginChannel({
      executablePath,
      ...(rt.apiKey ? { apiKey: rt.apiKey } : {}),
      ...(rt.baseUrl ? { baseUrl: rt.baseUrl } : {}),
      env: getFullEnv(),
    });
    return {
      hasStorage,
      cliFound: true,
      probeOk: probe.ok,
      official: Boolean(probe.official),
      apiKeySource: probe.apiKeySource || '',
      model: probe.model || '',
      error: probe.error || '',
    };
  });

  // ---- P2 批次 B：面板持久化（纯 JSON 原子写，简化 codex 的 SQLite 回填链路） ----

  const { readPanelState: readCodebuddyPanelState, writePanelState: writeCodebuddyPanelState } =
    createCodebuddyPanelStateStore({ userDataDir: getMindCraftUserDataDir() });

  ipcMain.handle(CODEBUDDY_CHANNELS.LOAD_CODE_PANEL_STATE, () => readCodebuddyPanelState());
  ipcMain.handle(CODEBUDDY_CHANNELS.SAVE_CODE_PANEL_STATE, (_, payload) => {
    writeCodebuddyPanelState(payload);
    return true;
  });
  ipcMain.on(CODEBUDDY_CHANNELS.SAVE_CODE_PANEL_STATE_SYNC, (event, payload) => {
    writeCodebuddyPanelState(payload);
    event.returnValue = true;
  });

  // ---- P2 批次 A：渠道移植（channelPort 接线，A.8 三类转换） ----

  ipcMain.handle(CODEBUDDY_CHANNELS.PORT_CHANNEL_PREVIEW, (_, { provider } = {}) => {
    const result = portProviderToCodebuddy(provider || {}, { modelsMode: true });
    // key 本体不回传渲染端，只回传存在性（与 GET_API_CONFIG 同策略）
    return {
      ok: result.ok,
      reason: result.reason || '',
      warnings: result.warnings || [],
      protocol: result.protocol,
      baseUrl: result.baseUrl,
      hasApiKey: Boolean(result.apiKey),
      model: result.model,
      envVarName: result.envVarName || '',
      modelsEntry: result.modelsEntry || null,
      candidates: result.candidates || [],
    };
  });

  ipcMain.handle(CODEBUDDY_CHANNELS.PORT_CHANNEL_COMMIT, (_, { provider } = {}) => {
    const result = portProviderToCodebuddy(provider || {});
    if (!result.ok) return { ok: false, reason: result.reason, warnings: result.warnings };
    codebuddyRuntimeConf.set('codebuddyApiKey', result.apiKey);
    codebuddyRuntimeConf.set('codebuddyBaseUrl', result.baseUrl);
    if (result.model) codebuddyRuntimeConf.set('codebuddyModel', result.model);
    return { ok: true, warnings: result.warnings };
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
    images,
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
          // 图片输入：text + CC 兼容 base64 image blocks（A.2 实测 stdin stream-json 形态）
          const inputParts = Array.isArray(images) && images.length
            ? [
              { type: 'text', text: String(prompt || '') },
              ...images
                .filter(img => img && typeof img.base64 === 'string' && img.base64)
                .map(img => ({
                  type: 'image',
                  source: { type: 'base64', media_type: img.mediaType || 'image/png', data: img.base64 },
                })),
            ]
            : String(prompt || '');
          const { events } = await thread.runStreamed(inputParts, { signal: abortController.signal });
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
  try { loginHostInstance?.cancel?.(); } catch (_) {}
  loginHostInstance = null;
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
