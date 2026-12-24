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
const { DEFAULT_TURN_IDLE_TIMEOUT_MS, normalizeTurnIdleTimeoutMs } = require('./shared/turnIdleTimeout');
const { createRuntimeConf } = require('./shared/createRuntimeConf');
const { getFullEnv } = require('./shared/shellPathHelper');
const { t: lt } = require('./localeHelper');
const { CODEBUDDY_CHANNELS } = require('../shared/ipcChannels');
const { getMindCraftUserDataDir } = require('./userDataPath');
const { getDb, persistDb } = require('./db');
const { getProviders, setProviders } = require('./db/providerStorage');
const { toCodebuddyRuntime } = require('./db/providerStorage/codebuddyShape');
const { registerProviderChannelHandlers } = require('./shared/providerChannelHandlers');
const { channelModelOptions, probeChannel, resolveProbeTarget } = require('./shared/channelProbe');
const { queryChannelQuota } = require('./shared/channelQuota');
const { omitEnvironmentKeys } = require('./shared/envCredentials');
const { resolveAuthModeDefault } = require('./shared/authMode');
const {
  findSessionRecordByProvider,
  deleteSessionRecordsByProvider,
  setSessionTitle: setRegistrySessionTitle,
} = require('./sessionRegistry');
const {
  getSession,
  findByProviderScan,
  upsertRuntimeByProvider,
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
const {
  CodebuddyCliClient,
  PERMISSION_MODES,
  isResponsesApi,
  RESPONSES_SUPPORTED_EFFORTS,
} = require('./codebuddy/cliTransport');
const { getCodebuddyCliCapabilities } = require('./codebuddy/cliCapabilities');
const { createCodebuddyStreamTransformer } = require('./codebuddy/streamTransform');
const { maskCodebuddySecret } = require('./codebuddy/secretMask');
const {
  CODEBUDDY_CONTEXT_WINDOW_MIN,
  CODEBUDDY_CONTEXT_WINDOW_MAX,
  validateCodebuddyContextWindow,
} = require('./codebuddy/contextWindow');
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
const {
  createCodebuddyLoginHost,
  createCodebuddyLogoutHost,
  LOGIN_HOST_STATES,
} = require('./codebuddy/loginHost');
const {
  listLoginStorageEntries: readLoginStorageEntries,
  readLoginStorageFingerprint: readStorageFingerprint,
  readLoginStateFingerprint: readStorageStateFingerprint,
  readCodebuddyLoginState,
  publicAccountInfo,
} = require('./codebuddy/loginStorage');
// P3 会话编排：注册 codebuddy provider dep + AGENT_DONE 单点 observer。
// 本模块不与 orchestrator 内部互相 require（orchestrator 通过 dep 契约回调），
// 依赖方向单向，无环。
const orchestrator = require('./shared/orchestrator');
const { startOrchestratorHttpBridge } = require('./orchestratorBridge/httpServer');
const {
  buildCodebuddyOrchestratorMcpConfig,
  writeCodebuddyOrchestratorMcpConfig,
} = require('./codebuddy/orchestratorMcp');

// ---- 运行时配置（Conf，P2 换 SQLite providers 权威层） ----

const codebuddyRuntimeConf = createRuntimeConf(Conf, { name: 'mindcraft-codebuddy' });
setCodebuddyConfRef(codebuddyRuntimeConf);
let resolvedCodebuddyAuthMode = '';

/** run_mode 两档读取（默认 auto 可编辑；只有显式存了 readonly 才是只读） */
function readCodebuddyPermissionMode() {
  const raw = String(codebuddyRuntimeConf.get('codebuddyPermissionMode', '') || '').trim();
  return raw === PERMISSION_MODES.READONLY ? PERMISSION_MODES.READONLY : PERMISSION_MODES.AUTO;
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

/** 上下文窗口：全局生效于 WorkBuddy（账号 / API Key 两种模式共用）；空 = auto。 */
function readCodebuddyContextWindow() {
  const result = validateCodebuddyContextWindow(codebuddyRuntimeConf.get('codebuddyContextWindow', ''));
  return result.ok ? result.value : '';
}

function readCodebuddyAuthMode() {
  const stored = String(codebuddyRuntimeConf.get('codebuddyAuthMode', '') || '').trim();
  if (stored === 'account' || stored === 'apiKey') return stored;
  if (resolvedCodebuddyAuthMode) return resolvedCodebuddyAuthMode;
  // 未设置过：WorkBuddy 默认账号登录模式（shared/authMode.js 只收默认值参数，不存 provider 名）；
  // 只有用户显式切换才写入并记住（writeCodebuddyAuthMode）。
  return resolveAuthModeDefault('account');
}

async function ensureCodebuddyAuthMode() {
  const stored = String(codebuddyRuntimeConf.get('codebuddyAuthMode', '') || '').trim();
  if (stored === 'account' || stored === 'apiKey') return stored;
  if (resolvedCodebuddyAuthMode) return resolvedCodebuddyAuthMode;
  // 默认值只在内存里解析、不落盘：落盘的只会是用户的选择（writeCodebuddyAuthMode）。
  resolvedCodebuddyAuthMode = resolveAuthModeDefault('account');
  return resolvedCodebuddyAuthMode;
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
  const payload = getProviders(db, 'codebuddy', readLegacyCodebuddyProviders);
  if (payload._migratedFromLegacy) {
    await persistDb();
  }
  return payload;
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
    const normalized = String(permissionMode).trim() === PERMISSION_MODES.READONLY
      ? PERMISSION_MODES.READONLY
      : PERMISSION_MODES.AUTO;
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
    if (permissionMode !== undefined) active.permissionMode = String(permissionMode).trim() === PERMISSION_MODES.READONLY ? 'readonly' : 'auto';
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
/** @type {Map<string, string>} sessionId → 用户/编排显式指定的锁定会话标题 */
const lockedTitles = new Map();
/** AGENT_QUERY 拒绝接收的原因里属于「发送前检查失败」的几种（run 从未启动） */
const LAUNCH_FAILURE_REASONS = new Set(['cli_not_found', 'cli_incompatible', 'cli_probe_failed', 'api_key_missing']);
/** 能力探测结果未带 missing 明细时的兜底（cliTransport 实际下发的参数） */
const INCOMPATIBLE_FLAGS_FALLBACK = ['-p/--print', '--output-format', '-r/--resume'];
/** In-App Login 托管进程单例（LOGIN_START/LOGIN_CANCEL 管理） */
let loginHostInstance = null;
/** In-App Logout 托管进程单例（LOGOUT 管理） */
let logoutHostInstance = null;
/** 轮次空闲超时：这么多毫秒没有任何 CLI 事件视为挂死（默认 10 分钟）。测试经 __test__ 调短 */
const TURN_IDLE_TIMEOUT_MS = DEFAULT_TURN_IDLE_TIMEOUT_MS;
let turnIdleTimeoutMs = TURN_IDLE_TIMEOUT_MS;

// ---- 会话编排 MCP（WorkBuddy/CodeBuddy 作为指挥官；与 AGY/CodeX 同桥同权限矩阵） ----

function readOrchestrationEnabled() {
  try { return require('./settingsFacade').getOrchestrationEnabled(); } catch (_) { return true; }
}

let orchestratorBridge = null;
let orchestratorBridgePromise = null;
let orchestratorBridgeGeneration = 0;
let orchestrationOptions = {
  getOrchestrationEnabled: readOrchestrationEnabled,
  orchestratorBridgeFactory: startOrchestratorHttpBridge,
};
/** 本轮已写出、尚未清理的编排 MCP 临时配置（reset 时兜底清理） */
const pendingOrchestratorMcpCleanups = new Set();

async function ensureCodebuddyOrchestratorBridge() {
  if (orchestratorBridge) return orchestratorBridge;
  if (!orchestratorBridgePromise) {
    const generation = orchestratorBridgeGeneration;
    const promise = Promise.resolve().then(() => {
      if (typeof orchestrator.dispatchOrchestratorTool !== 'function'
        || typeof orchestrator.describeOrchestratorTools !== 'function') {
        throw Object.assign(new Error('orchestrator core is unavailable'), { code: 'ORCHESTRATOR_CORE_UNAVAILABLE' });
      }
      return orchestrationOptions.orchestratorBridgeFactory({
        dispatch: orchestrator.dispatchOrchestratorTool,
        describeTools: orchestrator.describeOrchestratorTools,
        ...(typeof orchestrator.buildOrchestratorInstructions === 'function'
          ? { describeInstructions: orchestrator.buildOrchestratorInstructions }
          : {}),
        log: message => console.log(`[codebuddy-orchestrator] ${message}`),
      });
    }).then((bridge) => {
      if (generation !== orchestratorBridgeGeneration) {
        try { Promise.resolve(bridge?.stop?.()).catch(() => {}); } catch (_) {}
        throw Object.assign(new Error('orchestrator bridge was stopped'), { code: 'ORCHESTRATOR_BRIDGE_STOPPED' });
      }
      orchestratorBridge = bridge;
      return bridge;
    }).catch((error) => {
      if (orchestratorBridgePromise === promise) orchestratorBridgePromise = null;
      throw error;
    });
    orchestratorBridgePromise = promise;
  }
  return orchestratorBridgePromise;
}

async function prepareCodebuddyOrchestratorMcpConfig({ cwd, chatKey, orchestration }) {
  if (!orchestrationOptions.getOrchestrationEnabled()) return null;
  // 旧测试 / 裁剪构建里的 orchestrator stub 没有 HTTP bridge 所需导出：静默降级为无编排工具。
  if (typeof orchestrator.dispatchOrchestratorTool !== 'function'
    || typeof orchestrator.describeOrchestratorTools !== 'function') return null;
  try {
    const bridge = await ensureCodebuddyOrchestratorBridge();
    const config = buildCodebuddyOrchestratorMcpConfig({ bridge, cwd, chatKey, orchestration });
    const written = writeCodebuddyOrchestratorMcpConfig(config);
    const cleanup = () => {
      pendingOrchestratorMcpCleanups.delete(cleanup);
      written.cleanup();
    };
    pendingOrchestratorMcpCleanups.add(cleanup);
    return { path: written.filePath, cleanup };
  } catch (error) {
    if (error?.code !== 'ORCHESTRATOR_BRIDGE_STOPPED') {
      // 不输出 ORCH_CTX / bridge token；注入失败只降级本轮编排工具，不阻断普通聊天。
      console.warn('[codebuddy-orchestrator] MCP injection failed; continuing without orchestrator tools:', error?.code || error?.name || 'unknown');
    }
    return null;
  }
}

function stopCodebuddyOrchestratorBridge() {
  orchestratorBridgeGeneration += 1;
  const bridge = orchestratorBridge;
  orchestratorBridge = null;
  orchestratorBridgePromise = null;
  if (bridge?.stop) {
    try { Promise.resolve(bridge.stop()).catch(() => {}); } catch (_) {}
  }
  // 仍在启动中的 bridge 由 ensureCodebuddyOrchestratorBridge().then 里按 generation 自行 stop。
}

function cleanupPendingOrchestratorMcpConfigs() {
  for (const cleanup of [...pendingOrchestratorMcpCleanups]) {
    try { cleanup(); } catch (_) {}
  }
  pendingOrchestratorMcpCleanups.clear();
}

// 进程退出兜底：未走完 finally 的临时配置也一并清理（token 随进程失效，文件不留盘）。
if (typeof process !== 'undefined' && typeof process.once === 'function') {
  process.once('exit', cleanupPendingOrchestratorMcpConfigs);
}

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

function buildCodebuddyAgentDonePayload({ sessionId, cliSessionId = '', filePath = '', fileSize = 0, reason = 'completed' } = {}) {
  // filePath 仅在已定位到 transcript 时携带（未定位时保持原载荷形态）
  const payload = filePath
    ? { sessionId, cliSessionId, filePath, reason }
    : { sessionId, cliSessionId, reason };
  const normalizedSize = Number(fileSize) || 0;
  if (normalizedSize > 0) payload.fileSize = normalizedSize;
  return payload;
}

/** 续聊轮次以异常收场（CLI 崩溃 / 无 result 退出）时附在错误后的说明 */
function codebuddyResumeFailureHint(cliSessionId) {
  if (!cliSessionId) return '';
  return ` ${lt('codebuddy.resumeFailedHint', { session: String(cliSessionId).slice(-8) })}`;
}

// ---- 会话发现：叶子模块 codebuddy/sessionScan.js（无 Electron 依赖，可单测） ----

// ---- IPC 注册 ----

function setupCodebuddyCliHandlers({
  getParentWindow = null,
  getOrchestrationEnabled = readOrchestrationEnabled,
  orchestratorBridgeFactory = startOrchestratorHttpBridge,
} = {}) {
  orchestrationOptions = { getOrchestrationEnabled, orchestratorBridgeFactory };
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
    const accountState = rt.authMode === 'account' ? readCodebuddyLoginState() : null;
    // 账号模式：模型清单来自 CLI 自己保存的账号目录（只读，不启动 CLI）；未登录不提供清单。
    // 默认模型：用户选过就用用户的；否则优先目录里的免费模型，找不到就取目录第一个，不编造目录外的 id。
    const accountModelOptions = accountState?.loggedIn && Array.isArray(accountState.modelIds)
      ? accountState.modelIds
      : [];
    const accountModel = accountState?.loggedIn
      ? (String(rt.model || '').trim() || accountState.defaultModel || '')
      : '';
    // The composer offers the models the active channel declares, not a static list.
    // API Key 渠道严格保持用户在渠道里排好的模型顺序（默认模型不必排在下标 0）；
    // 账号模式仍把当前账号默认模型放在目录头部。
    const modelOptions = rt.authMode === 'account'
      ? (() => {
        const list = [];
        for (const model of [accountModel, ...accountModelOptions]) {
          const id = String(typeof model === 'string' ? model : model?.id || '').trim();
          if (id && !list.includes(id)) list.push(id);
        }
        return list;
      })()
      : channelModelOptions({ model: rt.model, models: active?.models });
    // 账号模式的模型显示名/积分元数据（仅来自 CLI 本地账号目录，按 modelOptions 顺序输出）
    const accountModelDetails = accountState?.loggedIn
      ? (() => {
        const byId = new Map((Array.isArray(accountState.modelDetails) ? accountState.modelDetails : [])
          .map(item => [String(item?.id || ''), item]))
        return modelOptions.map((id) => {
          const detail = byId.get(String(id))
          const reasoning = detail?.reasoning && typeof detail.reasoning === 'object'
            ? detail.reasoning
            : null
          return {
            id: String(id),
            name: String(detail?.name || id),
            credits: String(detail?.credits || ''),
            free: Boolean(detail?.free),
            // 账号目录里模型声明的思考强度（CLI 的 supportedEfforts，原始英文值），
            // 供渲染端账号模式按模型真实支持收窄档位；无 reasoning 元数据时不输出。
            ...(reasoning ? {
              defaultEffort: String(reasoning.defaultEffort || ''),
              supportedEfforts: Array.isArray(reasoning.supportedEfforts)
                ? reasoning.supportedEfforts.map(item => String(item || '').trim()).filter(Boolean)
                : [],
            } : {}),
          }
        })
      })()
      : []
    // Responses 格式的渠道：型号配置里声明了档位，--effort 才到得了请求（附录 I.4），共用壳输入框据此列出档位；
    // Chat 格式的档位到不了请求，给空清单，输入框按“由模型服务端决定”处理。
    const responsesChannel = isResponsesApi(rt.api);
    return {
      hasApiKey: Boolean(rt.apiKey),
      baseUrl: rt.baseUrl,
      model: rt.authMode === 'account' ? accountModel : rt.model,
      modelOptions,
      effort: rt.effort || '',
      api: responsesChannel ? 'openai-responses' : 'openai-completions',
      effortOptions: responsesChannel ? [...RESPONSES_SUPPORTED_EFFORTS] : [],
      permissionMode: rt.permissionMode,
      authMode: rt.authMode,
      source: rt.source,
      providerId: rt.providerId || '',
      // 账号模式的只读登录态（共用壳输入框用，ui-contract 3.2）：本地登录标志 + 有效凭据（无 CLI 启动、无网络）。
      ...(rt.authMode === 'account' ? {
        loggedIn: Boolean(accountState?.loggedIn),
        account: publicAccountInfo(accountState || {}),
        modelCatalog: accountState?.loggedIn ? {
          total: accountModelOptions.length,
          free: Array.isArray(accountState.freeModelIds) ? accountState.freeModelIds.length : 0,
          updatedAt: Number(accountState.modelsUpdatedAt) || 0,
        } : null,
        modelDetails: accountModelDetails,
      } : {}),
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
  // 设置页“测试连接 / 获取模型列表”：用表单里的地址和 Key 探测一次；Key 留空时用这一行已保存的
  // Key（明文只在主进程里取，不回传渲染端）。
  ipcMain.handle(CODEBUDDY_CHANNELS.PROBE_CHANNEL, async (_, payload = {}) => {
    const stored = await readCodebuddyProviders().catch(() => null)
    const providers = stored?.providers || []
    const target = resolveProbeTarget(payload, providers)
    const storedRow = payload?.providerId
      ? providers.find(item => item && item.id === payload.providerId)
      : null
    const rawFormat = String(payload?.protocol || payload?.api || storedRow?.api || '').trim()
    if (/^anthropic/i.test(rawFormat)) {
      return probeChannel({ protocol: 'anthropic', url: target.url, key: target.key })
    }
    return probeChannel({ kind: 'codebuddy', url: target.url, key: target.key })
  })
  ipcMain.handle(CODEBUDDY_CHANNELS.QUERY_QUOTA, async (_, payload = {}) => {
    const rt = await readCodebuddyRequestRuntime()
    const stored = rt.authMode === 'apiKey' ? await readCodebuddyProviders().catch(() => null) : null
    const active = stored?.providers?.[stored.activeIdx] || null
    const accountState = rt.authMode === 'account' ? readCodebuddyLoginState() : null
    return queryChannelQuota({
      provider: 'codebuddy',
      authMode: rt.authMode,
      channelId: active?.id || rt.providerId || '',
      channelName: active?.name || publicAccountInfo(accountState || {}).name || '',
      baseUrl: active?.url || rt.baseUrl || '',
      apiKey: rt.apiKey || '',
      model: String(payload?.model || rt?.model || '').trim(),
      accountLoggedIn: Boolean(accountState?.loggedIn),
      accountName: publicAccountInfo(accountState || {}).name || '',
      force: Boolean(payload?.force),
    })
  })

  ipcMain.handle(CODEBUDDY_CHANNELS.GET_MODEL, async () => (await readCodebuddyRequestRuntime()).model || '');
  ipcMain.handle(CODEBUDDY_CHANNELS.SET_MODEL, async (_, model) => {
    await writeCodebuddyRequestRuntime({ model: String(model || '').trim() });
    return { ok: true };
  });

  // ---- 上下文窗口（全局，账号 / API Key 模式共用） ----
  ipcMain.handle(CODEBUDDY_CHANNELS.GET_CONTEXT_WINDOW, () => {
    const result = validateCodebuddyContextWindow(codebuddyRuntimeConf.get('codebuddyContextWindow', ''));
    const normalized = result.ok ? result : validateCodebuddyContextWindow('');
    return {
      value: normalized.value,
      mode: normalized.mode,
      tokens: normalized.tokens,
      min: CODEBUDDY_CONTEXT_WINDOW_MIN,
      max: CODEBUDDY_CONTEXT_WINDOW_MAX,
    };
  });
  ipcMain.handle(CODEBUDDY_CHANNELS.SET_CONTEXT_WINDOW, (_, value) => {
    const result = validateCodebuddyContextWindow(value);
    if (!result.ok) return { ok: false, error: result.error || 'invalid' };
    try {
      codebuddyRuntimeConf.set('codebuddyContextWindow', result.value);
      return { ok: true, value: result.value, mode: result.mode, tokens: result.tokens };
    } catch (_) {
      return { ok: false, error: 'persist' };
    }
  });

  // 账号模型清单只来自 CLI 保存的官方目录（迁移方案 A.2）：读不到或结构不符时返回空清单，
  // 不回退到写死的旧快照（不再有 OFFICIAL_MODELS）。
  ipcMain.handle(CODEBUDDY_CHANNELS.LIST_AVAILABLE_MODELS, () => {
    const state = readCodebuddyLoginState();
    if (!state.loggedIn) return { models: [], source: 'catalog', available: false };
    return {
      models: state.modelIds,
      source: 'catalog',
      available: state.modelIds.length > 0,
      modelDetails: state.modelDetails,
      updatedAt: Number(state.modelsUpdatedAt) || 0,
    };
  });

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
    let fileSize = 0;
    try { fileSize = fs.statSync(resolved).size || 0; } catch (_) {}
    return { exists: true, events, meta, filePath: resolved, ...(fileSize > 0 ? { fileSize } : {}) };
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
      lockedTitles.delete(key);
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
   * 实现集中在 codebuddy/loginStorage.js（同一份解析同时给出账号目录）。
   */
  function listCodebuddyLoginStorageEntries(homeDir = os.homedir()) {
    return readLoginStorageEntries(homeDir);
  }

  /**
   * ② 信号（内容指纹）：登录标志 entry 的整体指纹，没有合格 entry 时为 ''。
   * loginHost 在拉起 pty 之前取基线，之后只在指纹「从无到有」或「变化」时判成功
   * （上线前审查 D3）。指纹只含文件名 / 大小 / mtime / 摘要，不含 entry 内容本身。
   */
  function readCodebuddyLoginStorageFingerprint(homeDir = os.homedir()) {
    return readStorageFingerprint(homeDir);
  }

  /** 登录完成指纹：登录标志 + 扩展凭据落盘状态（CLI 登录完成可能只写凭据文件）。 */
  function readCodebuddyLoginStateFingerprint() {
    return readStorageStateFingerprint({ homeDir: os.homedir() });
  }

  /**
   * 登录托管进程的进行中进度（上线前审查 P3-7）：登录中关掉又重开设置页时，设置页实例是
   * 重建的（共享设置弹层按 v-if 销毁重建），内存里的登录状态全丢。LOGIN_START 的
   * already_running 与 LOGIN_GET_STATUS 把进行中的 state / 授权 URL 一并带回，新实例据此
   * 恢复界面。未在登录或已到终态（托管进程即将释放）时为 null。
   */
  function describeCodebuddyLoginProgress(host = loginHostInstance) {
    if (!host) return null;
    // 先按本地已确认的登录态对账：登录已完成但托管进程尚未收到退出/文本信号时，
    // 不能继续把过期的 url-ready 进度当「登录中」返回给渲染端。
    try { host.reconcile?.(); } catch (_) {}
    if (!host || host.state === LOGIN_HOST_STATES.LOGGED_IN || host.state === LOGIN_HOST_STATES.EXITED) return null;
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
      try { loginHostInstance.reconcile?.(); } catch (_) {}
    }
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
      // ② 信号：loginHost 在拉起 pty 之前取指纹基线，据此判断本次登录是否完成。
      // 真实 CLI 完成登录时可能只写/替换扩展凭据文件（local_storage 条目不变），
      // 因此同时提供完整登录态指纹与只读已登录判定（只读本地文件，不启动 CLI）。
      readLoginStorageFingerprint: () => readCodebuddyLoginStorageFingerprint(),
      readLoginStateFingerprint: () => readCodebuddyLoginStateFingerprint(),
      readLoggedInState: () => Boolean(readCodebuddyLoginState().loggedIn),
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

  // ③ 只读登录状态：读本地登录标志 + 有效凭据 + CLI 保存的账号目录；不启动 CLI、不发模型请求。
  // 此前用 `codebuddy -p` 发一条 "ping" 探活，既依赖真实模型请求（可能超时/计费）又容易判错。
  ipcMain.handle(CODEBUDDY_CHANNELS.LOGIN_GET_STATUS, async () => {
    const state = readCodebuddyLoginState();
    const hasStorage = state.hasStorage;
    const executablePath = findGlobalCodebuddyPath();
    const base = {
      hasStorage,
      cliFound: Boolean(executablePath),
      official: Boolean(state.loggedIn),
      loggedIn: Boolean(state.loggedIn),
      status: state.loggedIn ? 'logged_in' : (executablePath ? 'logged_out' : 'cli_not_found'),
      account: publicAccountInfo(state),
      credentialStatus: state.credentialStatus,
      modelCount: state.loggedIn && Array.isArray(state.modelIds) ? state.modelIds.length : 0,
      freeModelCount: state.loggedIn && Array.isArray(state.freeModelIds) ? state.freeModelIds.length : 0,
      model: state.loggedIn ? (state.defaultModel || '') : '',
      apiKeySource: state.loggedIn ? 'official' : '',
      error: !executablePath && state.loggedIn === false ? 'cli_not_found' : '',
      loginProgress: describeCodebuddyLoginProgress(),
    };
    if (readCodebuddyAuthMode() !== 'account') {
      return { ...base, official: false, loggedIn: false, status: 'not_applicable', authMode: 'apiKey', loginProgress: null };
    }
    return base;
  });

  // 退出登录：通过 CLI TUI 的 `/logout` 清理凭据与本地登录态；不直接改用户凭据文件。
  ipcMain.handle(CODEBUDDY_CHANNELS.LOGOUT, async () => {
    if (readCodebuddyAuthMode() !== 'account') return { ok: false, reason: 'account_mode_required' };
    if (logoutHostInstance) return { ok: false, reason: 'already_running' };
    if (loginHostInstance) {
      try { loginHostInstance.cancel(); } catch (_) {}
      loginHostInstance = null;
    }
    if (!readCodebuddyLoginState().loggedIn) return { ok: true, alreadyLoggedOut: true };
    const executablePath = findGlobalCodebuddyPath();
    if (!executablePath) return { ok: false, reason: 'cli_not_found' };
    const logoutEnv = omitEnvironmentKeys(getFullEnv(), ['CODEBUDDY_API_KEY', 'CODEBUDDY_BASE_URL']);
    const host = createCodebuddyLogoutHost({
      executablePath,
      cwd: os.homedir(),
      env: logoutEnv,
      spawnPty: (file, args, opts) => require('node-pty').spawn(file, args, opts),
      readLoggedInState: () => Boolean(readCodebuddyLoginState().loggedIn),
      onState: (state) => {
        if (state === 'done' || state === 'failed' || state === 'cancelled') closeCodebuddyAuthWindow();
      },
    });
    logoutHostInstance = host;
    try {
      const result = await host.start();
      return result?.ok
        ? { ok: true, loggedIn: Boolean(readCodebuddyLoginState().loggedIn) }
        : {
          ok: false,
          reason: result?.reason || 'logout_failed',
          error: maskCodebuddySecret(String(result?.error || ''), ''),
        };
    } catch (error) {
      return { ok: false, reason: 'logout_failed', error: maskCodebuddySecret(String(error?.message || error), '') };
    } finally {
      if (logoutHostInstance === host) logoutHostInstance = null;
    }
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

  async function readCodebuddyPersistedSessionRuntime(chatKey, { cliSessionId = '', filePath = '' } = {}) {
    const key = String(chatKey || '').trim();
    const cliId = String(cliSessionId || (key ? cliSessionIds.get(key) : '') || '').trim();
    const fp = String(filePath || '').trim();
    if (!key && !cliId && !fp) return null;
    try {
      const db = await getDb({ userDataDir: getMindCraftUserDataDir() });
      if (!db) return null;
      const byKey = key ? getSession(db, key, { registryFallback: false }) : null;
      const rec = byKey || ((cliId || fp) ? findByProviderScan(db, 'codebuddy', { cliSessionId: cliId, filePath: fp }) : null);
      const rt = rec?.runtime;
      if (!rt || (!rt.model && !rt.effort)) return null;
      return {
        model: String(rt.model || '').trim(),
        effort: String(rt.effort || '').trim(),
      };
    } catch (_) {
      return null;
    }
  }

  async function persistCodebuddySessionRuntime(chatKey, { cliSessionId = '', filePath = '', model = '', effort = '' } = {}) {
    const key = String(chatKey || '').trim();
    const cleanModel = String(model || '').trim();
    const cleanEffort = String(effort || '').trim();
    if (!key || (!cleanModel && !cleanEffort)) return;
    try {
      const db = await getDb({ userDataDir: getMindCraftUserDataDir() });
      if (!db) return;
      const res = upsertRuntimeByProvider(db, {
        agent: 'codebuddy',
        chatKey: key,
        cliSessionId: String(cliSessionId || '').trim(),
        filePath: String(filePath || '').trim(),
        runtime: {
          model: cleanModel,
          effort: cleanEffort || undefined,
        },
      });
      if (res?.ok) await persistDb();
    } catch (_) {}
  }

  /**
   * 单发 turn（AGENT_QUERY IPC 与编排 dep runProgrammaticQuery 共用入口，
   * 返回 {accepted, runId} 立即——turn 异步驱动，完成经 AGENT_DONE 推送）。
   */
  async function handleCodebuddyAgentQuery(event, {
    prompt,
    images,
    cwd,
    sessionId,
    sessionName: sessionNameOverride,
    model: modelOverride,
    permissionMode: permissionModeOverride,
    effort: effortOverride,
    // resume 绑定的渲染端来源：每轮带 tab.cliSessionId（上线前审查 C1）。
    // 绑定只在主进程内存（cliSessionIds），重启后 Map 为空——渲染端不告知的话，
    // 旧会话重启后的第一条消息会 startThread 新开 CLI 会话、丢掉全部上下文。
    // P3 编排注入同样走该字段（目标未在渲染端打开过时内存无记录）。
    cliSessionId: cliSessionIdOverride,
    // 编排派发的 turn 上下文：worker 只读（防递归），report 唤醒恢复写工具。
    _orchestration: orchestrationOverride,
  } = {}) {
    const existing = codebuddySessions.get(sessionId);
    if (existing && !existing.streamClosed) {
      return { accepted: false, reason: 'session_already_running' };
    }

    const runtime = await readCodebuddyRequestRuntime();
    // 内存 Map 优先（本进程内已确认的绑定），其次调用方告知的 cliSessionId
    const prevCliId = cliSessionIds.get(sessionId) || String(cliSessionIdOverride || '').trim();
    const persisted = (!String(modelOverride || '').trim() || !String(effortOverride || '').trim())
      ? await readCodebuddyPersistedSessionRuntime(sessionId, { cliSessionId: prevCliId })
      : null;
    const model = String(modelOverride || '').trim() || persisted?.model || runtime.model;
    const effort = String(effortOverride || '').trim() || persisted?.effort || runtime.effort || '';
    const contextWindow = readCodebuddyContextWindow();
    const permissionMode = permissionModeOverride === PERMISSION_MODES.AUTO || permissionModeOverride === PERMISSION_MODES.READONLY
      ? permissionModeOverride
      : runtime.permissionMode;
    const resolvedCwd = path.resolve(cwd || process.cwd());
    const explicitTitle = String(sessionNameOverride || '').trim();
    if (explicitTitle && sessionId) lockedTitles.set(sessionId, explicitTitle);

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
      model,
      effort,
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
        // 没有任何渠道被启用（列表为空，或使用中的那条被删了）与“启用中的渠道没填 Key”是两回事，按真实原因分开说。
        launchFailure = runtime.providerId
          ? { reason: 'api_key_missing', error: lt('codebuddy.apiKeyMissing') }
          : { reason: 'no_active_channel', error: lt('codebuddy.noActiveChannel') };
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
      let orchestratorMcp = null;
      try {
        orchestratorMcp = await prepareCodebuddyOrchestratorMcpConfig({
          cwd: resolvedCwd,
          chatKey: String(sessionId || ''),
          orchestration: orchestrationOverride && typeof orchestrationOverride === 'object'
            ? orchestrationOverride
            : null,
        });
        if (sessionState.abortRequested || abortController.signal.aborted) {
          finalize('aborted');
          return;
        }
        const client = new CodebuddyCliClient({
          executablePath,
          apiKey: runtime.apiKey,
          ...(runtime.baseUrl ? { baseUrl: runtime.baseUrl } : {}),
          // 渠道存的 API 格式：Responses 渠道靠传输层注入的型号配置才会真的走 /responses
          ...(runtime.api ? { api: runtime.api } : {}),
          capabilities: cliCapability.capabilities,
          env: getFullEnv(),
        });
        const threadOptions = {
          workingDirectory: resolvedCwd,
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
          ...(contextWindow ? { contextWindow } : {}),
          permissionMode,
          ...(orchestratorMcp?.path ? { mcpConfigPath: orchestratorMcp.path } : {}),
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
            const isFinal = sample.kind === 'final';
            const completedAt = isFinal ? Date.now() : 0;
            const durationMs = Number(sample.durationMs || 0) > 0
              ? Number(sample.durationMs)
              : (isFinal && Number(cur.startTime) > 0 ? Math.max(0, completedAt - Number(cur.startTime)) : 0);
            safeSend(cur.event?.sender, CODEBUDDY_CHANNELS.AGENT_METRICS, {
              sessionId,
              model: model || '',
              source: 'usage_update',
              scope: isFinal ? 'turn-final' : 'turn-live',
              inputTokens: sample.inputTokens,
              outputTokens: sample.outputTokens,
              cacheReadTokens: sample.cacheReadTokens,
              cacheCreationTokens: sample.cacheCreationTokens,
              ...(durationMs > 0 ? { durationMs } : {}),
              ...(completedAt > 0 ? { completedAt } : {}),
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
              const titleToLock = lockedTitles.get(sessionId) || '';
              const boundFilePath = locateCodebuddyTranscript({ cliSessionId: thread.id, cwd: resolvedCwd });
              void persistCodebuddySessionRuntime(sessionId, {
                cliSessionId: thread.id,
                filePath: boundFilePath,
                model,
                effort,
              });
              if (titleToLock) {
                void (async () => {
                  try {
                    const db = await getDb({ userDataDir: getMindCraftUserDataDir() });
                    if (db) {
                      setRepoSessionTitle(db, sessionId, titleToLock, {
                        agent: 'codebuddy',
                        cwd: resolvedCwd,
                        cliSessionId: thread.id,
                        filePath: boundFilePath,
                      });
                      await persistDb();
                    }
                  } catch (_) {}
                })();
              }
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
        try { orchestratorMcp?.cleanup?.(); } catch (_) {}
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
            let finalFileSize = 0;
            if (finalFilePath) {
              try { finalFileSize = fs.statSync(finalFilePath).size || 0; } catch (_) {}
            }
            if (model || effort) {
              await persistCodebuddySessionRuntime(sessionId, {
                cliSessionId: finalCliId,
                filePath: finalFilePath,
                model,
                effort,
              });
            }
            safeSend(cur.event?.sender, CODEBUDDY_CHANNELS.AGENT_DONE, buildCodebuddyAgentDonePayload({
              sessionId,
              cliSessionId: finalCliId,
              filePath: finalFilePath,
              fileSize: finalFileSize,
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
      const win = BW.getAllWindows().find(w => !w.isDestroyed() && !w.__mindcraftAuxiliaryWindow);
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
      model: s.model || '',
      effort: s.effort || '',
    };
  }

  // 1.5.0 编排模型与思考强度目录：零硬编码，复用与 GET_API_CONFIG 相同的当前渠道/账号目录来源。
  async function getCodebuddyOrchestrationModelCatalog() {
    const rt = await readCodebuddyRequestRuntime();
    if (rt.authMode === 'account') {
      const accountState = readCodebuddyLoginState();
      if (!accountState?.loggedIn) return { defaultModel: '', models: [] };
      const accountModelOptions = Array.isArray(accountState.modelIds) ? accountState.modelIds : [];
      const defaultModel = String(rt.model || '').trim() || String(accountState.defaultModel || '').trim();
      const modelOptions = [];
      for (const item of [defaultModel, ...accountModelOptions]) {
        const id = String(typeof item === 'string' ? item : item?.id || '').trim();
        if (id && !modelOptions.includes(id)) modelOptions.push(id);
      }
      const detailById = new Map((Array.isArray(accountState.modelDetails) ? accountState.modelDetails : [])
        .map(item => [String(item?.id || ''), item]));
      const models = modelOptions.map((id) => {
        const detail = detailById.get(id);
        const reasoning = detail?.reasoning && typeof detail.reasoning === 'object' ? detail.reasoning : null;
        if (reasoning && Array.isArray(reasoning.supportedEfforts) && reasoning.supportedEfforts.length) {
          return {
            id,
            efforts: reasoning.supportedEfforts.map(v => String(v || '').trim().toLowerCase()).filter(Boolean),
          };
        }
        if (detail && !reasoning) {
          return { id, efforts: [], supportsEffort: false };
        }
        return { id };
      });
      return { defaultModel, models };
    }

    const stored = rt.source === 'provider' ? await readCodebuddyProviders().catch(() => null) : null;
    const active = stored?.providers?.[stored.activeIdx] || null;
    const modelOptions = channelModelOptions({ model: rt.model, models: active?.models });
    const responsesChannel = isResponsesApi(rt.api);
    const efforts = responsesChannel ? [...RESPONSES_SUPPORTED_EFFORTS] : [];
    return {
      defaultModel: String(rt.model || '').trim(),
      models: modelOptions.map(id => (responsesChannel ? { id, efforts } : { id, efforts: [], supportsEffort: false })),
      efforts,
      supportsEffort: responsesChannel,
    };
  }

  async function getCodebuddyOrchestrationSessionPreference(chatKey, meta = null) {
    const key = String(chatKey || '').trim();
    const active = key ? codebuddySessions.get(key) : null;
    if (active && (active.model || active.effort)) {
      return {
        ...(active.model ? { model: active.model } : {}),
        ...(active.effort ? { effort: active.effort } : {}),
      };
    }
    return readCodebuddyPersistedSessionRuntime(key, {
      cliSessionId: meta?.cliSessionId || '',
      filePath: meta?.filePath || '',
    });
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
      .map(s => {
        const boundChatKey = [...cliSessionIds.entries()].find(([, boundId]) => boundId === s.cliSessionId)?.[0] || '';
        const base = {
          ...s,
          chatKey: `codebuddy-session-${s.cliSessionId}`,
          resumeAllowed: true,
          fileSize: s.size || 0,
        };
        if (boundChatKey) base.chatKey = boundChatKey;
        const lockedTitle = lockedTitles.get(base.chatKey) || '';
        if (lockedTitle) {
          base.title = lockedTitle;
          base.titleSource = 'user';
        }
        return base;
      });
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
      const explicitTitle = String(payload.sessionName || target.title || '');
      const titleLocked = Boolean(payload.sessionName || target.titleSource === 'user');
      safeSend(sender, CODEBUDDY_CHANNELS.ORCHESTRATE_ENSURE_SESSION, {
        cwd: payload.cwd || '',
        chatKey: payload.sessionId,
        cliSessionId: target.cliSessionId || '',
        filePath: target.filePath || '',
        title: explicitTitle,
        ...(titleLocked ? { titleSource: 'user' } : {}),
        ...(payload.model ? { model: String(payload.model).trim() } : {}),
        ...(payload.effort ? { effort: String(payload.effort).trim() } : {}),
        ...(payload._orchestration && !payload._orchestration.report
          && !['console', 'orchestration-report'].includes(String(payload._orchestration.by || ''))
          ? {
              parentChatKey: String(payload._orchestration.sender?.chatKey || payload._orchestration.by || ''),
              parentProvider: String(payload._orchestration.sender?.provider || ''),
              parentTitle: String(payload._orchestration.sender?.title || payload._orchestration.sender?.name || ''),
            }
          : {}),
      });
    }
    // 与 claude/codex 一致：先渲染"来自指挥的指令"用户气泡（渲染端仅对带
    // _orchestrated 标记的 user 文本渲染气泡，不影响 tool_result 流）。
    if (sender && payload?.sessionId && payload?.prompt) {
      const orchestrationFields = orchestrator.buildOrchestrationUserMessageFields(payload);
      safeSend(sender, CODEBUDDY_CHANNELS.AGENT_MESSAGE, {
        sessionId: payload.sessionId,
        msg: {
          type: 'user',
          ...orchestrationFields,
          _orchestrated: { by: payload._orchestration?.by || '',
            report: payload._orchestration?.report === true,
            kind: orchestrationFields.orchestrationMeta.kind,
            meta: orchestrationFields.orchestrationMeta,
          },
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
    getModelCatalog: getCodebuddyOrchestrationModelCatalog,
    getSessionPreference: getCodebuddyOrchestrationSessionPreference,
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
  lockedTitles.clear();
  try { loginHostInstance?.cancel?.(); } catch (_) {}
  loginHostInstance = null;
  try { logoutHostInstance?.cancel?.(); } catch (_) {}
  logoutHostInstance = null;
  cleanupPendingOrchestratorMcpConfigs();
  stopCodebuddyOrchestratorBridge();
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
    readCodebuddyAuthMode,
    ensureCodebuddyAuthMode,
    /** 回到“用户还没选过鉴权方式”的初始状态（仅测试用）。 */
    resetCodebuddyAuthModeForTest() { resolvedCodebuddyAuthMode = ''; codebuddyRuntimeConf.delete('codebuddyAuthMode'); },
    setTurnIdleTimeoutMs(ms) { turnIdleTimeoutMs = normalizeTurnIdleTimeoutMs(ms) },
  },
};
