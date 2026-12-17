'use strict';

/**
 * CodeBuddy Agent — P1 最小闭环（参照 codexAgent.js 模式精简）。
 *
 * 范围（docs/archive/codebuddy-provider-plan.md §2.2）：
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

const { ipcMain, BrowserWindow, session, shell } = require('electron');
const { Conf } = require('electron-conf');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { createRuntimeConf } = require('./shared/createRuntimeConf');
const { getFullEnv } = require('./shared/shellPathHelper');
const { t: lt } = require('./localeHelper');
const { CODEBUDDY_CHANNELS } = require('../shared/ipcChannels');
const { getMindCraftUserDataDir } = require('./userDataPath');
const { getDb, persistDb } = require('./db');
const { getProviders, setProviders } = require('./db/providerStorage');
const { toCodebuddyRuntime } = require('./db/providerStorage/codebuddyShape');
const { registerProviderChannelHandlers } = require('./shared/providerChannelHandlers');
const { omitEnvironmentKeys } = require('./shared/envCredentials');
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
const { maskCodebuddySecret } = require('./codebuddy/secretMask');
const { registerCodebuddyEnvironmentIpc } = require('./codebuddy/environmentIpc');
const {
  getCodebuddyProjectsDir,
  scanCodebuddySessions,
  buildCodebuddySessionSummaries,
  readCodebuddySessionHeadSummary,
  isCodebuddyTranscriptPath,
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
// P3 会话编排：注册 codebuddy provider dep + AGENT_DONE 单点 observer。
// 本模块不与 orchestrator 内部互相 require（orchestrator 通过 dep 契约回调），
// 依赖方向单向，无环。
const orchestrator = require('./shared/orchestrator');

// ---- 运行时配置（Conf，P2 换 SQLite providers 权威层） ----

const codebuddyRuntimeConf = createRuntimeConf(Conf, { name: 'mindcraft-codebuddy' });
setCodebuddyConfRef(codebuddyRuntimeConf);
let resolvedCodebuddyAuthMode = '';

/** run_mode 两档读取（A.4 决策②；非法值回落 readonly） */
function readCodebuddyPermissionMode() {
  const raw = String(codebuddyRuntimeConf.get('codebuddyPermissionMode', '') || '').trim();
  return raw === PERMISSION_MODES.AUTO ? PERMISSION_MODES.AUTO : PERMISSION_MODES.READONLY;
}

function readCodebuddyLegacyRuntime() {
  return {
    apiKey: String(codebuddyRuntimeConf.get('codebuddyApiKey', '') || '').trim(),
    baseUrl: String(codebuddyRuntimeConf.get('codebuddyBaseUrl', '') || '').trim(),
    model: String(codebuddyRuntimeConf.get('codebuddyModel', '') || '').trim(),
    effort: String(codebuddyRuntimeConf.get('codebuddyEffort', '') || '').trim(),
    permissionMode: readCodebuddyPermissionMode(),
  };
}

function readCodebuddyAuthMode() {
  const stored = String(codebuddyRuntimeConf.get('codebuddyAuthMode', '') || '').trim();
  if (stored === 'account' || stored === 'apiKey') return stored;
  if (resolvedCodebuddyAuthMode) return resolvedCodebuddyAuthMode;
  const legacy = readCodebuddyLegacyRuntime();
  return legacy.apiKey || legacy.baseUrl ? 'apiKey' : 'account';
}

async function ensureCodebuddyAuthMode() {
  const stored = String(codebuddyRuntimeConf.get('codebuddyAuthMode', '') || '').trim();
  if (stored === 'account' || stored === 'apiKey') return stored;
  if (resolvedCodebuddyAuthMode) return resolvedCodebuddyAuthMode;
  const legacy = readCodebuddyLegacyRuntime();
  const payload = await readCodebuddyProviders().catch(() => null);
  const hasApiProvider = payload?.providers?.some(provider => provider?.key || provider?.url);
  return writeCodebuddyAuthMode(hasApiProvider || legacy.apiKey || legacy.baseUrl ? 'apiKey' : 'account');
}

function writeCodebuddyAuthMode(mode) {
  const authMode = mode === 'account' ? 'account' : 'apiKey';
  codebuddyRuntimeConf.set('codebuddyAuthMode', authMode);
  resolvedCodebuddyAuthMode = authMode;
  return authMode;
}

function readLegacyCodebuddyProviders() {
  const legacy = readCodebuddyLegacyRuntime();
  if (!legacy.apiKey && !legacy.baseUrl) return null;
  return {
    providers: [{
      name: 'WorkBuddy', key: legacy.apiKey, url: legacy.baseUrl,
      model: legacy.model, effort: legacy.effort, permissionMode: legacy.permissionMode,
    }],
    activeIdx: 0,
  };
}

async function readCodebuddyProviders() {
  const db = await getDb({ userDataDir: getMindCraftUserDataDir() });
  return getProviders(db, 'codebuddy', readLegacyCodebuddyProviders);
}

async function writeCodebuddyProviders(payload) {
  const db = await getDb({ userDataDir: getMindCraftUserDataDir() });
  const result = setProviders(db, 'codebuddy', payload);
  if (!result.ok) return result;
  await persistDb();
  return result;
}

async function readCodebuddyRequestRuntime() {
  const authMode = await ensureCodebuddyAuthMode();
  const legacy = readCodebuddyLegacyRuntime();
  if (authMode === 'account') {
    return {
      apiKey: '', baseUrl: '',
      model: String(codebuddyRuntimeConf.get('codebuddyAccountModel', legacy.model) || '').trim(),
      effort: String(codebuddyRuntimeConf.get('codebuddyAccountEffort', legacy.effort) || '').trim(),
      permissionMode: legacy.permissionMode,
      authMode, source: 'account', providerId: '',
    };
  }

  let payload = null;
  try { payload = await readCodebuddyProviders(); } catch (_) { /* legacy fallback below */ }
  const active = payload?.providers?.[payload.activeIdx];
  if (active) {
    return {
      ...toCodebuddyRuntime(active), authMode,
      source: 'provider', providerId: active.id || '',
    };
  }
  if (payload?.providers?.length) {
    // A list without an active row is deliberately unusable. Never borrow the
    // legacy key or another channel after the active row was removed.
    return {
      apiKey: '', baseUrl: '', model: '', effort: '', permissionMode: legacy.permissionMode,
      authMode, source: 'provider', providerId: '',
    };
  }
  return { ...legacy, authMode, source: 'runtime', providerId: '' };
}

// 错误文本进入 IPC 载荷 / 日志前打码：codebuddy/secretMask.js（当前 API Key 精确替换 +
// 凭据常见形态兜底）。独立验收 TR8：此前只有「发送前检查失败」一处打码，CLI 崩溃时
// 带着凭据的 stderr 会原样进 system/error 消息并落到面板状态文件

/**
 * Update only the selected usage path. Account preferences never overwrite an
 * API channel, and an API patch never writes account credentials.
 */
async function writeCodebuddyRequestRuntime({ apiKey, baseUrl, model, effort, permissionMode, authMode } = {}) {
  if (authMode !== undefined) writeCodebuddyAuthMode(authMode);
  if (permissionMode !== undefined) {
    const normalized = String(permissionMode).trim() === PERMISSION_MODES.AUTO
      ? PERMISSION_MODES.AUTO
      : PERMISSION_MODES.READONLY;
    codebuddyRuntimeConf.set('codebuddyPermissionMode', normalized);
  }
  if (await ensureCodebuddyAuthMode() === 'account') {
    if (model !== undefined) codebuddyRuntimeConf.set('codebuddyAccountModel', String(model || '').trim());
    if (effort !== undefined) codebuddyRuntimeConf.set('codebuddyAccountEffort', String(effort || '').trim());
    return { ok: true, source: 'account' };
  }

  const payload = await readCodebuddyProviders().catch(() => null);
  const activeIndex = payload?.activeIdx ?? -1;
  if (payload?.providers?.[activeIndex]) {
    const providers = payload.providers.map(provider => ({ ...provider }));
    const active = { ...providers[activeIndex] };
    if (apiKey !== undefined) active.key = String(apiKey || '').trim();
    if (baseUrl !== undefined) active.url = String(baseUrl || '').trim();
    if (model !== undefined) active.model = String(model || '').trim();
    if (effort !== undefined) active.effort = String(effort || '').trim();
    if (permissionMode !== undefined) active.permissionMode = String(permissionMode).trim() === PERMISSION_MODES.AUTO ? 'auto' : 'readonly';
    providers[activeIndex] = active;
    const result = await writeCodebuddyProviders({ providers, activeIdx: activeIndex });
    return { ...result, source: 'provider', providerId: active.id || '' };
  }

  if (apiKey !== undefined) codebuddyRuntimeConf.set('codebuddyApiKey', String(apiKey || '').trim());
  if (baseUrl !== undefined) codebuddyRuntimeConf.set('codebuddyBaseUrl', String(baseUrl || '').trim());
  if (model !== undefined) codebuddyRuntimeConf.set('codebuddyModel', String(model || '').trim());
  if (effort !== undefined) codebuddyRuntimeConf.set('codebuddyEffort', String(effort || '').trim());
  return { ok: true, source: 'runtime' };
}

// ---- 会话状态（与 codexAgent 同构的轻量版） ----

/** @type {Map<string, object>} sessionId → run state */
const codebuddySessions = new Map();
/** @type {Map<string, string>} sessionId → CBC cliSessionId（resume 绑定） */
const cliSessionIds = new Map();
/** AGENT_QUERY 拒绝接收的原因里属于「发送前检查失败」的几种（run 从未启动） */
const LAUNCH_FAILURE_REASONS = new Set(['cli_not_found', 'cli_incompatible', 'cli_probe_failed', 'api_key_missing']);
/** 能力探测结果未带 missing 明细时的兜底（cliTransport 实际下发的参数） */
const INCOMPATIBLE_FLAGS_FALLBACK = ['-p/--print', '--output-format', '-r/--resume'];
/** In-App Login 托管进程单例（LOGIN_START/LOGIN_CANCEL 管理） */
let loginHostInstance = null;
/** 轮次空闲超时：这么多毫秒没有任何 CLI 事件视为挂死（默认 10 分钟）。测试经 __test__ 调短 */
const TURN_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
let turnIdleTimeoutMs = TURN_IDLE_TIMEOUT_MS;

let sessionSeq = 0;
function nextCodebuddySessionRunId() {
  sessionSeq += 1;
  return `cb-${Date.now().toString(36)}-${sessionSeq}`;
}

/** 安全发送 IPC，避免窗口已销毁时抛错 */
function safeSend(sender, channel, ...args) {
  try {
    // 会话编排（P3）：AGENT_DONE 单点 observer——解除编排 wait、完成汇报推送
    // 入批、队列消费都在 orchestrator 侧（崩溃兜底由其内部轮询负责）。
    if (channel === CODEBUDDY_CHANNELS.AGENT_DONE) orchestrator.notifyOrchestratorTurnDone(args[0]);
    if (sender && !sender.isDestroyed()) sender.send(channel, ...args);
  } catch (_) {}
}

function listActiveCodebuddyRuns(sessions = codebuddySessions, cliIds = cliSessionIds) {
  const out = [];
  for (const [chatKey, s] of sessions) {
    if (!chatKey || !s || s.streamClosed) continue;
    // 字段与 claude/codex 的 AGENT_ACTIVE_RUNS 对齐（chatKey/cliSessionId）——
    // 渲染端共享 restoreActiveRuns 按 run.chatKey 匹配 tab.sessionId；此前
    // 返回 sessionId 字段导致恢复对账全部 miss（运行态永不点亮）
    out.push({
      chatKey,
      runId: s.runId || '',
      cliSessionId: s.thread?.id || cliIds.get(chatKey) || '',
      startedAt: Number(s.startTime) || 0,
    });
  }
  return out;
}

function hasActiveCodebuddyRuns() {
  return listActiveCodebuddyRuns().length > 0;
}

function buildCodebuddyAgentDonePayload({ sessionId, cliSessionId = '', filePath = '', reason = 'completed' } = {}) {
  // filePath 仅在已定位到 transcript 时携带（未定位时保持原载荷形态）
  return filePath
    ? { sessionId, cliSessionId, filePath, reason }
    : { sessionId, cliSessionId, reason };
}

/** 续聊轮次以异常收场（CLI 崩溃 / 无 result 退出）时附在错误后的说明 */
function codebuddyResumeFailureHint(cliSessionId) {
  if (!cliSessionId) return '';
  return ` ${lt('codebuddy.resumeFailedHint', { session: String(cliSessionId).slice(-8) })}`;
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
  ipcMain.handle(CODEBUDDY_CHANNELS.GET_API_CONFIG, async () => {
    const rt = await readCodebuddyRequestRuntime();
    // 不回传 key 本体，只回传存在性标记，避免渲染端泄漏
    const stored = rt.source === 'provider' ? await readCodebuddyProviders().catch(() => null) : null;
    const active = stored?.providers?.[stored.activeIdx];
    // The composer offers the models the active channel declares, not a static list.
    const modelOptions = [];
    for (const model of [rt.model, ...(Array.isArray(active?.models) ? active.models : [])]) {
      const id = String(typeof model === 'string' ? model : model?.id || '').trim();
      if (id && !modelOptions.includes(id)) modelOptions.push(id);
    }
    return {
      hasApiKey: Boolean(rt.apiKey),
      baseUrl: rt.baseUrl,
      model: rt.model,
      modelOptions,
      effort: rt.effort || '',
      permissionMode: rt.permissionMode,
      authMode: rt.authMode,
      source: rt.source,
      providerId: rt.providerId || '',
    };
  });
  ipcMain.handle(CODEBUDDY_CHANNELS.SET_API_CONFIG, async (_, payload = {}) => {
    return writeCodebuddyRequestRuntime(payload);
  });
  registerProviderChannelHandlers({
    ipcMain,
    channels: CODEBUDDY_CHANNELS,
    readPayload: readCodebuddyProviders,
    writePayload: writeCodebuddyProviders,
    getAuthMode: ensureCodebuddyAuthMode,
    setAuthMode: writeCodebuddyAuthMode,
  });

  ipcMain.handle(CODEBUDDY_CHANNELS.GET_MODEL, async () => (await readCodebuddyRequestRuntime()).model || '');
  ipcMain.handle(CODEBUDDY_CHANNELS.SET_MODEL, async (_, model) => {
    await writeCodebuddyRequestRuntime({ model: String(model || '').trim() });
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
  // 面板侧栏按 cwd 过滤合并。同级补全项 1：摘要只读 transcript 头部 +
  // 缓存（与编排 dep 共用同一入口，不再注入整文件读取器）
  ipcMain.handle(CODEBUDDY_CHANNELS.SCAN_SESSIONS, async (_, { homeDir, limit, cwd } = {}) => {
    const summaries = buildCodebuddySessionSummaries({
      homeDir,
      limit: Number(limit) || 100,
      // 带上 cwd：先按映射目录预筛再截断。不带 cwd 时是「全局限量」（上线前审查 D4）——
      // 别的项目里较新的会话会把本项目的会话挤出前 N 条，渲染端再按 cwd 过滤就少了
      cwd: typeof cwd === 'string' ? cwd.trim() : '',
    });
    return { sessions: summaries };
  });

  // ---- P2 批次 A：会话生命周期（transcript 读写 + registry 清理） ----

  function locateCodebuddyTranscript({ homeDir, cliSessionId, filePath, cwd = '' } = {}) {
    if (filePath && fs.existsSync(filePath)) return filePath;
    if (!cliSessionId) return '';
    // cwd 只用于映射目录预筛（目录不存在时 scan 自动回退全扫）
    const { sessions } = scanCodebuddySessions({ homeDir, limit: 2000, cwd });
    const hit = sessions.find(s => s.cliSessionId === cliSessionId);
    return hit ? hit.filePath : '';
  }

  ipcMain.handle(CODEBUDDY_CHANNELS.GET_SESSION, (_, { homeDir, cliSessionId, filePath } = {}) => {
    const resolved = locateCodebuddyTranscript({ homeDir, cliSessionId, filePath });
    if (!resolved) return { exists: false, events: [], meta: {}, filePath: '' };
    const { events, meta } = readCodebuddyHistorySync(resolved);
    return { exists: true, events, meta, filePath: resolved };
  });

  // 标题提取：transcript 无标题字段，取首条 user 消息截断（A.3 第 9 条）。
  // 同级补全项 1：只读头部固定字节 + 缓存复用（不再整读 maxLines 行）
  ipcMain.handle(CODEBUDDY_CHANNELS.GET_SESSION_TITLE, (_, { homeDir, cliSessionId, filePath } = {}) => {
    const resolved = locateCodebuddyTranscript({ homeDir, cliSessionId, filePath });
    if (!resolved) return { title: '', found: false };
    const { title } = readCodebuddySessionHeadSummary(resolved);
    return { title, found: Boolean(title) };
  });

  function abortActiveCodebuddyRun(sessionId) {
    const s = codebuddySessions.get(sessionId);
    // 条目在 run 收尾后仍保留（编排 runtime 状态查询 / 同会话互斥判断要用），所以
    // 「有条目」不等于「在跑」：已收尾的 run 没有可中止的东西（上线前审查 E6）
    if (!s || s.streamClosed || s.abortRequested) return false;
    s.abortRequested = true;
    try { s.abortController?.abort?.(); } catch (_) {}
    try { s.thread?.cancel?.(); } catch (_) {}
    try { s.thread?.forceCloseAfterTerminal?.(); } catch (_) {}
    return true;
  }

  /**
   * transcript + registry 记录 + 运行回收（DELETE_SESSION IPC 与编排 dep
   * deleteSessionArtifacts 共用同一条清理链路，防两处逻辑漂移）。
   * cliSessionId/chatKey 缺失时按已定位的 transcript 路径反查 SQLite 记录
   * 补 chatKey（编排删除场景 dep 只带 filePath）。
   */
  async function deleteCodebuddySessionRecords({ filePath, cliSessionId, chatKey } = {}) {
    const resolved = locateCodebuddyTranscript({ cliSessionId, filePath });
    let deletedTranscript = false;
    if (resolved && fs.existsSync(resolved)) {
      // 上线前审查 D5：filePath 来自渲染端 / 面板状态，可能是任意路径。只删
      // ~/.codebuddy/projects/ 之内的 .jsonl；不合规则整条删除请求拒绝（记录也不动），
      // 不能出现「文件没删、登记行却没了」的半删状态
      if (!isCodebuddyTranscriptPath(resolved)) {
        return { ok: false, error: 'invalid_transcript_path', deletedTranscript: false, deletedRecords: 0, dbDeleted: false };
      }
      fs.unlinkSync(resolved);
      deletedTranscript = true;
    }
    const deletedRecords = deleteSessionRecordsByProvider({
      agent: 'codebuddy',
      filePath: resolved,
      cliSessionId,
      chatKey: chatKey || '',
    });
    let key = String(chatKey || '').trim();
    if (!key && resolved) {
      try {
        const db = await getDb({ userDataDir: getMindCraftUserDataDir() });
        if (db) {
          const rec = findByProviderScan(db, 'codebuddy', { filePath: resolved });
          if (rec?.chatKey) key = String(rec.chatKey);
        }
      } catch (_) { /* 反查失败不阻塞 transcript/registry 清理 */ }
    }
    let dbDeleted = false;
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
        dbDeleted = true;
      }
    }
    return { deletedTranscript, deletedRecords, dbDeleted };
  }

  ipcMain.handle(CODEBUDDY_CHANNELS.DELETE_SESSION, async (_, {
    filePath, cliSessionId, chatKey, sessionId,
  } = {}) => {
    try {
      const result = await deleteCodebuddySessionRecords({
        filePath,
        cliSessionId,
        chatKey: chatKey || sessionId || '',
      });
      // ok 判定与既有语义逐字一致（transcript 或 registry 记录任一命中）
      return {
        ok: Boolean(result.ok ?? (result.deletedTranscript || result.deletedRecords > 0)),
        deletedTranscript: result.deletedTranscript,
        deletedRecords: result.deletedRecords,
        ...(result.error ? { error: result.error } : {}),
      };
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
      if (!record?.chatKey) {
        // 面板会话通常没有登记表记录：codebuddy 无 SQLite 扫描绑定链路，记录只经
        // 编排等外部途径写入。查不到不是失败——名字落在面板状态（chat.name /
        // _userRenamed / titleSource，随面板状态持久化）。修复前这里返回
        // success:false，渲染端据此报错并放弃改名（上线前审查 C3：改名必败）
        return { success: true, registryUpdated: false };
      }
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
      return { success: Boolean(result?.ok), error: result?.error, registryUpdated: Boolean(result?.ok) };
    } catch (e) {
      return { success: false, error: e?.message || 'unknown' };
    }
  });

  // ---- P2 批次 A：In-App Login（pty 托管，A.6 定案路径） ----

  /** 登录终态：之后的 exited 只是 pty 回收完毕的清理态（loginHost.finish 的固定收尾） */
  function isTerminalLoginState(state) {
    return state === LOGIN_HOST_STATES.LOGGED_IN
      || state === LOGIN_HOST_STATES.CANCELLED
      || state === LOGIN_HOST_STATES.FAILED;
  }

  /**
   * 登录标志 entry：local_storage 下 ≥2048 字节且内容含 userId 的 entry_*.info（d43e9699 形态，A.6）。
   * 每项描述为「文件名:大小:mtime:内容摘要」——供 ② 信号区分「从无到有」与「内容变化」。
   */
  function listCodebuddyLoginStorageEntries(homeDir = os.homedir()) {
    const out = [];
    try {
      const dir = path.join(homeDir, '.codebuddy', 'local_storage');
      if (!fs.existsSync(dir)) return out;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !/^entry_.+\.info$/i.test(entry.name)) continue;
        const entryPath = path.join(dir, entry.name);
        try {
          const stat = fs.statSync(entryPath);
          if (stat.size < 2048) continue; // internal/productFeatures 小 entry 非登录标志
          const head = fs.readFileSync(entryPath, 'utf8').slice(0, 65536);
          if (!head.includes('userId')) continue;
          const digest = crypto.createHash('sha1').update(head).digest('hex');
          out.push(`${entry.name}:${stat.size}:${Math.floor(stat.mtimeMs)}:${digest}`);
        } catch (_) {}
      }
    } catch (_) {}
    return out.sort();
  }

  /** ② 信号（存在性）：local_storage 出现含 userId 的大 entry。登录状态徽标用 */
  function checkCodebuddyLoginStorage(homeDir = os.homedir()) {
    return listCodebuddyLoginStorageEntries(homeDir).length > 0;
  }

  /**
   * ② 信号（内容指纹）：登录标志 entry 的整体指纹，没有合格 entry 时为 ''。
   * loginHost 在拉起 pty 之前取基线，之后只在指纹「从无到有」或「变化」时判成功
   * （上线前审查 D3）。指纹只含文件名 / 大小 / mtime / 摘要，不含 entry 内容本身。
   */
  function readCodebuddyLoginStorageFingerprint(homeDir = os.homedir()) {
    const entries = listCodebuddyLoginStorageEntries(homeDir);
    if (!entries.length) return '';
    return crypto.createHash('sha1').update(entries.join('|')).digest('hex');
  }

  /**
   * 登录托管进程的进行中进度（上线前审查 P3-7）：登录中关掉又重开设置页时，设置页实例是
   * 重建的（共享设置弹层按 v-if 销毁重建），内存里的登录状态全丢。LOGIN_START 的
   * already_running 与 LOGIN_GET_STATUS 把进行中的 state / 授权 URL 一并带回，新实例据此
   * 恢复界面。未在登录或已到终态（托管进程即将释放）时为 null。
   */
  function describeCodebuddyLoginProgress(host = loginHostInstance) {
    if (!host) return null;
    const state = host.state;
    if (state !== LOGIN_HOST_STATES.STARTING
      && state !== LOGIN_HOST_STATES.NEGOTIATING
      && state !== LOGIN_HOST_STATES.URL_READY) {
      return null;
    }
    return { state, authorizationUrl: String(host.authorizationUrl || '') };
  }

  ipcMain.handle(CODEBUDDY_CHANNELS.LOGIN_START, async (event) => {
    if (loginHostInstance) {
      // 登录已在进行：带上当前进度。登录中重开设置页时新实例据此恢复界面
      //（授权 URL 卡片不丢，不必取消后重来；上线前审查 P3-7）
      return {
        ok: false,
        reason: 'already_running',
        ...(describeCodebuddyLoginProgress() || { state: '', authorizationUrl: '' }),
      };
    }
    const executablePath = findGlobalCodebuddyPath();
    if (!executablePath) return { ok: false, reason: 'cli_not_found' };
    if (readCodebuddyAuthMode() !== 'account') return { ok: false, reason: 'account_mode_required' };
    const loginEnv = omitEnvironmentKeys(getFullEnv(), ['CODEBUDDY_API_KEY', 'CODEBUDDY_BASE_URL']);
    const sender = event.sender;
    let lastState = LOGIN_HOST_STATES.STARTING;
    // start() 返回前就到达的终态。loginHost.finish 固定在终态之后立刻推 exited（pty 回收完毕
    // 的清理态），只看 lastState 会把同步失败（pty 拉不起来等）报成 ok（上线前审查 D2）
    let outcome = null;
    loginHostInstance = createCodebuddyLoginHost({
      executablePath,
      cwd: os.homedir(),
      env: loginEnv,
      spawnPty: (file, args, opts) => require('node-pty').spawn(file, args, opts),
      // ② 信号：loginHost 在拉起 pty 之前取指纹基线，只在 local_storage 相对基线变化时判成功
      readLoginStorageFingerprint: () => readCodebuddyLoginStorageFingerprint(),
      onState: (state, payload) => {
        lastState = state;
        if (isTerminalLoginState(state)) {
          outcome = { state, payload: payload || {} };
          // 登录终态（成功 / 取消 / 失败 / 超时）即自动关闭应用内授权窗口：
          // 留着一个已经不会被回调的登录页只会误导用户继续扫一张失效的码
          closeCodebuddyAuthWindow();
        }
        safeSend(sender, CODEBUDDY_CHANNELS.LOGIN_STATE, { state, ...payload });
        if (state === LOGIN_HOST_STATES.EXITED) loginHostInstance = null;
      },
    });
    const instance = loginHostInstance;
    try {
      await instance.start();
    } catch (error) {
      // start() 抛错时 loginHost 不会推 exited：自己释放，否则之后的登录永远 already_running
      if (loginHostInstance === instance) loginHostInstance = null;
      return {
        ok: false,
        reason: 'start_failed',
        state: LOGIN_HOST_STATES.FAILED,
        error: error?.message || String(error),
      };
    }
    const failure = outcome?.state === LOGIN_HOST_STATES.FAILED ? outcome.payload : null;
    return {
      ok: !failure,
      state: failure ? LOGIN_HOST_STATES.FAILED : lastState,
      ...(failure ? { reason: 'login_failed', failureReason: String(failure.reason || ''), error: String(failure.error || '') } : {}),
    };
  });

  ipcMain.handle(CODEBUDDY_CHANNELS.LOGIN_CANCEL, async () => {
    if (!loginHostInstance) return { ok: false, reason: 'not_running' };
    loginHostInstance.cancel();
    return { ok: true };
  });

  // A.6 定案：授权 URL 应用内 BrowserWindow 打开（白名单域，单例窗口，
  // 挂主窗口为非模态子窗口；登录终态自动关闭）。session / shell 注入给窗口加固
  //（独立内存 partition + 权限全拒 + 弹窗改道系统浏览器，见 authWindow.js）
  const { openCodebuddyAuthWindow, closeCodebuddyAuthWindow } = createCodebuddyAuthWindowOpener({
    BrowserWindow,
    getParentWindow,
    session,
    shell,
  });
  ipcMain.handle(CODEBUDDY_CHANNELS.OPEN_AUTH_WINDOW, (_, url) => openCodebuddyAuthWindow(url));

  // ③ 权威信号：探活 init.apiKeySource（copilot.tencent.com=官方登录）
  ipcMain.handle(CODEBUDDY_CHANNELS.LOGIN_GET_STATUS, async () => {
    const hasStorage = checkCodebuddyLoginStorage();
    if (readCodebuddyAuthMode() !== 'account') {
      return { hasStorage, cliFound: true, official: false, apiKeySource: '', model: '', status: 'not_applicable', authMode: 'apiKey', loginProgress: null };
    }
    const executablePath = findGlobalCodebuddyPath();
    if (!executablePath) {
      return { hasStorage, cliFound: false, official: false, apiKeySource: '', model: '', error: 'cli_not_found', loginProgress: describeCodebuddyLoginProgress() };
    }
    const rt = await readCodebuddyRequestRuntime();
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
      // 探活之后再取：探活期间这次登录可能已经结束
      loginProgress: describeCodebuddyLoginProgress(),
    };
  });

  // ---- P2 批次 B：面板持久化（纯 JSON 原子写，简化 codex 的 SQLite 回填链路） ----

  const { readPanelState: readCodebuddyPanelState, writePanelState: writeCodebuddyPanelState } =
    createCodebuddyPanelStateStore({ userDataDir: getMindCraftUserDataDir() });

  ipcMain.handle(CODEBUDDY_CHANNELS.LOAD_CODE_PANEL_STATE, () => readCodebuddyPanelState());
  // 返回 { ok, error } 而不是恒 true：渲染端据此提示「会话列表没存上」（上线前审查 E2）
  ipcMain.handle(CODEBUDDY_CHANNELS.SAVE_CODE_PANEL_STATE, (_, payload) => writeCodebuddyPanelState(payload));
  ipcMain.on(CODEBUDDY_CHANNELS.SAVE_CODE_PANEL_STATE_SYNC, (event, payload) => {
    event.returnValue = writeCodebuddyPanelState(payload);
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

  ipcMain.handle(CODEBUDDY_CHANNELS.PORT_CHANNEL_COMMIT, async (_, { provider } = {}) => {
    const result = portProviderToCodebuddy(provider || {});
    if (!result.ok) return { ok: false, reason: result.reason, warnings: result.warnings };
    const payload = await readCodebuddyProviders().catch(() => null);
    if (payload?.providers?.[payload.activeIdx]) {
      await writeCodebuddyRequestRuntime({
        apiKey: result.apiKey,
        baseUrl: result.baseUrl,
        ...(result.model ? { model: result.model } : {}),
        authMode: 'apiKey',
      });
    } else {
      const providers = [...(payload?.providers || []), {
        name: String(provider?.name || 'WorkBuddy Ported Channel'),
        key: result.apiKey,
        url: result.baseUrl,
        model: result.model || '',
        api: result.protocol === 'responses' ? 'openai-responses' : 'openai-completions',
        effort: '',
        permissionMode: readCodebuddyPermissionMode(),
      }];
      const written = await writeCodebuddyProviders({ providers, activeIdx: providers.length - 1 });
      if (written?.ok === false) return { ok: false, reason: written.error || 'provider_write_failed', warnings: result.warnings };
      writeCodebuddyAuthMode('apiKey');
    }
    return { ok: true, warnings: result.warnings };
  });

  ipcMain.handle(CODEBUDDY_CHANNELS.AGENT_ACTIVE_RUNS, () => listActiveCodebuddyRuns());

  ipcMain.handle(CODEBUDDY_CHANNELS.AGENT_ABORT, async (_, sessionId) => {
    const s = codebuddySessions.get(sessionId);
    // 只对进行中的 run 下发 system/abort（上线前审查 E6）。已收尾的 run 之后不会再有
    // AGENT_DONE，而渲染端收到 abort 就进入「等待 AGENT_DONE」——标签页会永久锁在
    // 收尾中。触发点并不罕见：删除一个已结束的会话会先 abort 一次（requestDeleteChat）
    if (!s || s.streamClosed) return { ok: false, reason: 'not_running' };
    if (s.abortRequested) return { ok: false, reason: 'already_aborting' };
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

  /**
   * 单发 turn（AGENT_QUERY IPC 与编排 dep runProgrammaticQuery 共用入口，
   * 返回 {accepted, runId} 立即——turn 异步驱动，完成经 AGENT_DONE 推送）。
   */
  async function handleCodebuddyAgentQuery(event, {
    prompt,
    images,
    cwd,
    sessionId,
    model: modelOverride,
    permissionMode: permissionModeOverride,
    effort: effortOverride,
    // resume 绑定的渲染端来源：每轮带 tab.cliSessionId（上线前审查 C1）。
    // 绑定只在主进程内存（cliSessionIds），重启后 Map 为空——渲染端不告知的话，
    // 旧会话重启后的第一条消息会 startThread 新开 CLI 会话、丢掉全部上下文。
    // P3 编排注入同样走该字段（目标未在渲染端打开过时内存无记录）。
    cliSessionId: cliSessionIdOverride,
  } = {}) {
    const existing = codebuddySessions.get(sessionId);
    if (existing && !existing.streamClosed) {
      return { accepted: false, reason: 'session_already_running' };
    }

    const runtime = await readCodebuddyRequestRuntime();
    const model = String(modelOverride || '').trim() || runtime.model;
    const effort = String(effortOverride || '').trim() || runtime.effort || '';
    const permissionMode = permissionModeOverride === PERMISSION_MODES.AUTO || permissionModeOverride === PERMISSION_MODES.READONLY
      ? permissionModeOverride
      : runtime.permissionMode;
    const resolvedCwd = path.resolve(cwd || process.cwd());
    // 内存 Map 优先（本进程内已确认的绑定），其次调用方告知的 cliSessionId
    const prevCliId = cliSessionIds.get(sessionId) || String(cliSessionIdOverride || '').trim();

    // C5：先登记、再 await。能力探测冷缓存要数秒（Windows 下经 cmd shim 跑
    // --version/--help），这段时间 AGENT_ABORT 必须找得到这个 run——否则探测结束后
    // 照常启动 CLI，用户的「停止」被静默忽略。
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
    // 调用方告知的绑定写回内存 Map：本轮 AGENT_ACTIVE_RUNS 与 AGENT_DONE 才能回传同一个 id
    if (prevCliId && !cliSessionIds.has(sessionId)) cliSessionIds.set(sessionId, prevCliId);

    // 发送前检查（CLI 是否存在 / 能力是否兼容）。失败不再 throw：与「运行中互斥」
    // 用同一种回执 { accepted:false, reason, error }——真实原因经 IPC 到达渲染端与
    // 编排器。throw 形态下渲染端的 catch(_) 拿不到原因，只能一律提示「会话正在运行」。
    let executablePath = '';
    let cliCapability = null;
    let launchFailure = null;
    try {
      if (runtime.authMode === 'apiKey' && !runtime.apiKey) {
        launchFailure = { reason: 'api_key_missing', error: lt('codebuddy.apiKeyMissing') };
      } else {
      executablePath = findGlobalCodebuddyPath();
      if (!executablePath) {
        launchFailure = { reason: 'cli_not_found', error: lt('codebuddy.cliNotFound') };
      } else {
        cliCapability = await getCodebuddyCliCapabilities(executablePath);
        if (!cliCapability.compatible) {
          const missing = (Array.isArray(cliCapability.missing) && cliCapability.missing.length
            ? cliCapability.missing
            : INCOMPATIBLE_FLAGS_FALLBACK).join(', ');
          const version = String(cliCapability.version || '').replace(/^v/, '');
          launchFailure = {
            reason: 'cli_incompatible',
            error: version
              ? lt('codebuddy.cliIncompatible', { version, missing })
              : lt('codebuddy.cliIncompatibleNoVersion', { missing }),
          };
        }
      }
      }
    } catch (err) {
      // 探测本身失败（CLI 起不来 / 超时）：不等于不兼容，原因单独标注
      launchFailure = { reason: 'cli_probe_failed', error: String(err?.message || err) };
    }
    if (launchFailure) {
      // run 没启动过：撤掉登记（不留幽灵运行态）
      if (codebuddySessions.get(sessionId) === sessionState) codebuddySessions.delete(sessionId);
      return {
        accepted: false,
        reason: launchFailure.reason,
        error: maskCodebuddySecret(launchFailure.error, runtime.apiKey),
      };
    }

    if (sessionState.abortRequested || abortController.signal.aborted) {
      // 探测窗口内用户点了停止：不启动 CLI，直接按 aborted 收尾。AGENT_ABORT 已下发
      // system/abort；这里必须补发 AGENT_DONE——渲染端以它为唯一权威的解锁信号
      sessionState.streamClosed = true;
      sessionState.doneSent = true;
      safeSend(event.sender, CODEBUDDY_CHANNELS.AGENT_DONE, buildCodebuddyAgentDonePayload({
        sessionId,
        cliSessionId: cliSessionIds.get(sessionId) || '',
        reason: 'aborted',
      }));
      return { accepted: true, runId, aborted: true };
    }

    // 异步驱动 turn；AGENT_QUERY 立即返回 accepted（与 codex 一致）
    (async () => {
      let doneReason = 'completed';
      let transformerDone = false;
      // 空闲超时标志必须声明在 try 之外：catch 里靠它区分「超时收掉」和「用户中止」——
      // 两者在 transport 里都表现为 AbortError。独立验收 M6：此前它声明在 try 内，
      // catch 看不到，超时挂死的轮次被报成 aborted（「已停止」），下面那句
      // finalize('failed') 也永远走不到
      let turnTimedOut = false;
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
          ...(effort ? { effort } : {}),
          permissionMode,
        };
        const thread = prevCliId ? client.resumeThread(prevCliId, threadOptions) : client.startThread(threadOptions);
        const s = codebuddySessions.get(sessionId);
        if (!s || s.runId !== runId) return;
        s.thread = thread;

        const transformer = createCodebuddyStreamTransformer({
          // 网关报错文本可能回显鉴权凭据（"Incorrect API key provided: sk-…" 一类）：
          // 进入 error item / turn.completed.errors 之前打码
          redact: (text) => maskCodebuddySecret(text, runtime.apiKey),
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
              msg: { type: 'system', subtype: 'error', message: { content: [{ type: 'text', text: lt('codebuddy.timeout') }] } },
            });
          }, turnIdleTimeoutMs);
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
          let sawResult = false;
          let initSeen = false;
          for await (const cbEvent of events) {
            const cur = codebuddySessions.get(sessionId);
            if (!cur || cur.runId !== runId) return;
            resetTurnTimeout();
            if (cbEvent?.type === 'result') sawResult = true;
            // 续聊校验（C1）：resume 轮次的 system/init 必须回同一个 session_id
            // （实测 resume 时 id 不变，A.3 第 11 条）。回的是另一个 id = CLI 没有
            // 按请求续聊——唯一能可靠识别的「目标会话在 CLI 侧不存在」形态
            // （CLI 自行新建了会话）。此时继续本轮作答，但必须明确告知用户上下文
            // 可能未带入，不能静默换成新会话。其余失败形态（CLI 报错 / 崩溃 /
            // 无 result 退出）一律给出明确错误，不自行回落新开会话。
            if (!initSeen && cbEvent?.type === 'system' && cbEvent?.subtype === 'init') {
              initSeen = true;
              const returnedId = String(cbEvent.session_id || '');
              if (prevCliId && returnedId && returnedId !== prevCliId) {
                safeSend(cur.event?.sender, CODEBUDDY_CHANNELS.AGENT_MESSAGE, {
                  sessionId,
                  msg: {
                    type: 'system',
                    subtype: 'notice',
                    message: { content: [{ type: 'text', text: lt('codebuddy.resumeMismatchNotice', {
                      old: prevCliId.slice(-8),
                      new: returnedId.slice(-8),
                    }) }] },
                    _runId: runId,
                  },
                });
              }
            }
            transformer.write(cbEvent);
            // resume 绑定：transport 已从 system/init 提取 session_id
            if (thread.id && cliSessionIds.get(sessionId) !== thread.id) {
              cliSessionIds.set(sessionId, thread.id);
            }
          }
          if (sawResult) {
            finalize('completed');
          } else {
            // CLI 以 0 退出却没有任何 result 事件（A.2：每轮必以 result 收尾）——
            // 多为把错误打到 stderr 后静默退出。按 completed 收尾会让用户看到
            // 「消息发出去了但没有任何回复」，这里给出明确错误。
            finalize('failed');
            const cur = codebuddySessions.get(sessionId);
            safeSend(cur.event?.sender, CODEBUDDY_CHANNELS.AGENT_MESSAGE, {
              sessionId,
              msg: {
                type: 'system',
                subtype: 'error',
                message: { content: [{ type: 'text', text: `${lt('codebuddy.noResult')}${codebuddyResumeFailureHint(prevCliId)}` }] },
              },
            });
          }
        } finally {
          if (turnTimeout) clearTimeout(turnTimeout);
        }
        if (turnTimedOut) finalize('failed');
      } catch (err) {
        // CLI 崩溃时的错误文本带着 stderr 原文：先打码再进 IPC（独立验收 TR8）
        const errMsg = maskCodebuddySecret(err?.message || String(err || ''), runtime.apiKey);
        if (turnTimedOut) {
          // 空闲超时：watchdog 已发过超时提示，这里只定收尾原因。不是用户中止——
          // 报成 aborted 渲染端会落「已停止」
          finalize('failed');
        } else if (err?.name === 'AbortError' || errMsg.includes('The operation was aborted')) {
          finalize('aborted');
        } else {
          finalize('failed');
          const cur = codebuddySessions.get(sessionId);
          safeSend(cur?.event?.sender || event.sender, CODEBUDDY_CHANNELS.AGENT_MESSAGE, {
            sessionId,
            msg: { type: 'system', subtype: 'error', message: { content: [{ type: 'text', text: `${errMsg}${codebuddyResumeFailureHint(prevCliId)}` }] } },
          });
        }
      } finally {
        const cur = codebuddySessions.get(sessionId);
        if (cur && cur.runId === runId) {
          cur.streamClosed = true;
          if (!cur.doneSent) {
            cur.doneSent = true;
            const finalCliId = cliSessionIds.get(sessionId) || '';
            // transcript 由 CLI 在本轮内落盘：按最终 cliSessionId 重新定位，
            // 渲染端据此更新 tab.filePath（新会话首轮 / 回落到新会话后都要重定位）
            const finalFilePath = finalCliId
              ? locateCodebuddyTranscript({ cliSessionId: finalCliId, cwd: resolvedCwd })
              : '';
            safeSend(cur.event?.sender, CODEBUDDY_CHANNELS.AGENT_DONE, buildCodebuddyAgentDonePayload({
              sessionId,
              cliSessionId: finalCliId,
              filePath: finalFilePath,
              reason: doneReason,
            }));
          }
          // run 已收尾：放手 CLI 客户端（环境变量副本 / 鉴权）与线程对象。条目本身
          // 保留到会话删除——编排 runtime 状态查询与「同会话互斥」判断还要用，但不必
          // 替每个聊完的会话一直攥着这些（上线前审查 E5）
          cur.thread = null;
        }
      }
    })();

    return { accepted: true, runId };
  }
  ipcMain.handle(CODEBUDDY_CHANNELS.AGENT_QUERY, (event, payload) => handleCodebuddyAgentQuery(event, payload));

  // ---- P3 会话编排：codebuddy provider dep 注册（与 claude/codex 同构） ----

  function getPreferredOrchestratorSender() {
    try {
      const { BrowserWindow: BW } = require('electron');
      const win = BW.getAllWindows().find(w => !w.isDestroyed());
      return win ? win.webContents : undefined;
    } catch (_) {
      return undefined;
    }
  }

  /** 编排 runtime 状态查询（对齐 claude/codex 形态；无记录返回 null=空闲） */
  function getCodebuddyOrchestrationRuntimeState(chatKey) {
    const s = codebuddySessions.get(chatKey);
    if (!s) return null;
    return {
      running: !s.streamClosed,
      runId: s.runId,
      resultReceived: s.doneSent === true,
      aborted: Boolean(s.abortRequested),
      model: '',
    };
  }

  /**
   * 编排解析池（dep.listProjectSessions）：项目目录过滤的扫描摘要。
   * P3 chatKey 规范：`codebuddy-session-<cliSessionId>`——渲染端
   * buildChatFromSessionSummary 会把扫描 summary 的 chatKey（裸 cliSessionId）
   * 派生为 `codebuddy-session-${chatKey}` 作为 chat.sessionId；编排层直接用
   * 最终形态，保证主进程 runtime（codebuddySessions 的 key=渲染端 sessionId）、
   * AGENT_MESSAGE/AGENT_DONE 推送、完成推送路由（inferProviderFromChatKey
   * 识别 codebuddy-session- 前缀）全链路同 key。cliSessionId 保留裸值供
   * resume/删除/transcript 定位链路。
   */
  function listCodebuddySessionsForOrchestration(cwd) {
    const wanted = String(cwd || '').trim();
    // 与渲染端 _normCwd 同规则（独立验收 O2）：斜杠方向只是写法差异，
    // 否则编排池按正斜杠 cwd 查反斜杠 transcript（或反过来）会把本项目会话全部滤掉
    const normalize = (p) => String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    // 同级补全项 1：cwd 直传 summaries 入口做映射目录预筛（跨 provider
    // 回退每次未命中都会走到这里）；行内 cwd 精筛保留（映射有损兜底）
    const summaries = buildCodebuddySessionSummaries({ cwd: wanted });
    return (Array.isArray(summaries) ? summaries : [])
      .filter(s => !wanted || (s?.cwd && normalize(s.cwd) === normalize(wanted)))
      .map(s => ({
        ...s,
        chatKey: `codebuddy-session-${s.cliSessionId}`,
        resumeAllowed: true,
        fileSize: s.size || 0,
      }));
  }

  /**
   * 编排附件单图上限（字节）。编排传入的是本地任意路径：一张几十 MB 的截图 / 录屏
   * 整读再 base64 会瞬间占掉数倍内存，而模型侧同样收不了（上线前审查 E4）
   */
  const CODEBUDDY_ORCH_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

  /**
   * 本地图片文件 → {base64, mediaType}（AGENT_QUERY stdin image blocks 消费形态）。
   * @returns {{ image: object|null, reason: string }}
   *   reason = 没带上的原因码（too_large 超过上限 / unreadable 读不到），'' = 已带上
   */
  function loadLocalImageAsCodebuddyBase64(filePath) {
    try {
      const p = String(filePath || '');
      if (!p) return { image: null, reason: 'unreadable' };
      // 先看大小再读：超限的文件不进内存
      if (fs.statSync(p).size > CODEBUDDY_ORCH_IMAGE_MAX_BYTES) return { image: null, reason: 'too_large' };
      const buf = fs.readFileSync(p);
      if (!buf || !buf.length) return { image: null, reason: 'unreadable' };
      const ext = path.extname(p).toLowerCase();
      const mediaType = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }[ext] || 'image/png';
      return { image: { base64: buf.toString('base64'), mediaType }, reason: '' };
    } catch (_) {
      return { image: null, reason: 'unreadable' };
    }
  }

  /**
   * 编排程序化派发入口（dep.runProgrammaticQuery）：cwd 校验 → 预激活物化 →
   * "来自指挥的指令"气泡 → 图片 base64 转换 → 复用 AGENT_QUERY 主链路。
   */
  async function runCodebuddyAgentQueryProgrammatic(payload) {
    // 编排派发必须带工作区目录（transcript 落盘位置 + 渲染端物化项目定位）。
    // create 兜底用指挥会话 cwd；仍为空说明上下文异常——明确报错，不静默落
    // 主进程 process.cwd()（会话会落到任意目录）。
    if (!String(payload?.cwd || '').trim()) {
      throw new Error('编排目标缺少工作区目录（cwd）：无法确定 codebuddy 会话落盘位置，请在指挥会话所在项目内派发或显式指定目标 cwd');
    }
    const sender = getPreferredOrchestratorSender();
    // 预激活：目标会话若从未在本窗口打开过，渲染端没有对应 chat 对象，后续流式
    // 消息会被丢弃。先发 ORCHESTRATE_ENSURE_SESSION（webContents.send 保序，
    // 渲染端同步物化 chat 后，后面的 AGENT_MESSAGE 才会到达）。
    if (sender && payload?.sessionId) {
      const target = payload._orchestration?.target || {};
      safeSend(sender, CODEBUDDY_CHANNELS.ORCHESTRATE_ENSURE_SESSION, {
        cwd: payload.cwd || '',
        chatKey: payload.sessionId,
        cliSessionId: target.cliSessionId || '',
        filePath: target.filePath || '',
        title: target.title || '',
      });
    }
    // 与 claude/codex 一致：先渲染"来自指挥的指令"用户气泡（渲染端仅对带
    // _orchestrated 标记的 user 文本渲染气泡，不影响 tool_result 流）。
    if (sender && payload?.sessionId && payload?.prompt) {
      safeSend(sender, CODEBUDDY_CHANNELS.AGENT_MESSAGE, {
        sessionId: payload.sessionId,
        msg: {
          type: 'user',
          _orchestrated: { by: payload._orchestration?.by || '' },
          message: {
            role: 'user',
            content: [{ type: 'text', text: String(payload.prompt) }],
          },
        },
      });
    }
    // P3 图片附件：编排 send 的 image_paths（本地绝对路径）读文件转 base64
    // （AGENT_QUERY 消费 {base64, mediaType}，stdin stream-json image blocks）。
    // 存在性已在编排层校验；此处读不到 / 超过单图上限的跳过、落日志，并在目标会话里
    // 留一条可见提示——指挥端看着「已附图」，目标却只收到文字，不说一声无从察觉（E4）
    const images = Array.isArray(payload?.images) ? [...payload.images] : [];
    const skippedImages = [];
    if (Array.isArray(payload?.imagePaths) && payload.imagePaths.length) {
      for (const imgPath of payload.imagePaths) {
        const loaded = loadLocalImageAsCodebuddyBase64(imgPath);
        if (loaded.image) {
          images.push(loaded.image);
        } else {
          skippedImages.push({ path: String(imgPath), reason: loaded.reason });
          console.log('[codebuddy-orchestrator] orchestrate-image-load-failed', {
            path: String(imgPath).slice(0, 260),
            reason: loaded.reason,
          });
        }
      }
    }
    if (sender && payload?.sessionId) {
      for (const skipped of skippedImages) {
        const reasonText = skipped.reason === 'too_large'
          ? lt('codebuddy.imageSkippedTooLarge', { limitMb: CODEBUDDY_ORCH_IMAGE_MAX_BYTES / (1024 * 1024) })
          : lt('codebuddy.imageSkippedUnreadable');
        safeSend(sender, CODEBUDDY_CHANNELS.AGENT_MESSAGE, {
          sessionId: payload.sessionId,
          msg: {
            type: 'system',
            subtype: 'notice',
            message: { content: [{ type: 'text', text: lt('codebuddy.imageSkipped', { name: path.basename(skipped.path), reason: reasonText }) }] },
          },
        });
      }
    }
    const outcome = await handleCodebuddyAgentQuery({ sender }, {
      ...payload,
      images,
      imagePaths: undefined,
      // resume 绑定兜底：目标未在渲染端打开过时内存无记录，用登记表/扫描池带
      // 的 cliSessionId resume 目标 transcript（空则 startThread 新会话——create 路径）
      cliSessionId: String(payload?._orchestration?.target?.cliSessionId || '').trim(),
    });
    // 发送前检查失败（CLI 缺失 / 不兼容 / 探测失败）：上面的「来自指挥的指令」气泡
    // 已把目标会话置于「等待 AGENT_DONE」。补一条可见原因，并补发 AGENT_DONE(failed)
    // 解锁——否则目标会话停在「运行中」，用户在里面再也发不出消息。
    // session_already_running 不在此列：目标的 AGENT_DONE 由正在跑的那一轮负责。
    if (outcome?.accepted === false && LAUNCH_FAILURE_REASONS.has(outcome.reason)) {
      notifyOrchestratedLaunchFailure(sender, payload, outcome);
    }
    return outcome;
  }

  function notifyOrchestratedLaunchFailure(sender, payload, outcome) {
    if (!sender || !payload?.sessionId) return;
    safeSend(sender, CODEBUDDY_CHANNELS.AGENT_MESSAGE, {
      sessionId: payload.sessionId,
      msg: {
        type: 'system',
        subtype: 'error',
        message: { content: [{ type: 'text', text: lt('codebuddy.orchLaunchFailed', { reason: outcome.error }) }] },
      },
    });
    safeSend(sender, CODEBUDDY_CHANNELS.AGENT_DONE, buildCodebuddyAgentDonePayload({
      sessionId: payload.sessionId,
      cliSessionId: String(payload?._orchestration?.target?.cliSessionId || '').trim(),
      reason: 'failed',
    }));
  }

  /** 编排删除（dep.deleteSessionArtifacts）：与 DELETE_SESSION IPC 同链路。 */
  async function deleteCodebuddySessionArtifacts(filePath) {
    const result = await deleteCodebuddySessionRecords({ filePath, cliSessionId: '', chatKey: '' });
    return Boolean(result.deletedTranscript || result.deletedRecords > 0 || result.dbDeleted);
  }

  orchestrator.registerOrchestratorProvider('codebuddy', {
    listProjectSessions: (cwd) => Promise.resolve(listCodebuddySessionsForOrchestration(cwd)),
    runProgrammaticQuery: runCodebuddyAgentQueryProgrammatic,
    getRuntimeState: getCodebuddyOrchestrationRuntimeState,
    // codebuddy 无 SQLite 扫描绑定认领链路（扫描池 resume 恒可行：CLI -r resume
    // 与 transcript 文件一一对应），claim 直接放行
    claimSession: async () => ({ ok: true }),
    abortSession: (chatKey) => abortActiveCodebuddyRun(chatKey),
    // beta.44 orchestrate_delete_session：与 DELETE_SESSION IPC 同链路
    deleteSessionArtifacts: deleteCodebuddySessionArtifacts,
    log: (event, data) => console.log(`[codebuddy-orchestrator] ${event}`, data || ''),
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
  turnIdleTimeoutMs = TURN_IDLE_TIMEOUT_MS;
}

module.exports = {
  setupCodebuddyCliHandlers,
  resetCodebuddyRuntime,
  listActiveCodebuddyRuns,
  scanCodebuddySessions,
  getCodebuddyProjectsDir,
  readCodebuddyRequestRuntime,
  writeCodebuddyRequestRuntime,
  buildCodebuddyAgentDonePayload,
  codebuddySessions,
  __test__: {
    nextCodebuddySessionRunId,
    readCodebuddyPermissionMode,
    maskCodebuddySecret,
    setTurnIdleTimeoutMs(ms) { turnIdleTimeoutMs = Number.isFinite(ms) && ms > 0 ? ms : TURN_IDLE_TIMEOUT_MS },
  },
};
