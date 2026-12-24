const { ipcMain, dialog } = require('electron')
const { Conf } = require('electron-conf')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { getMindCraftUserDataDir } = require('./userDataPath')
const { getDb, listProviders } = require('./db')
const { beginTurn, submitSample, clearCurrentTurn, getCurrentSnapshot, getFinalSnapshot, removeStore, clearAllStores } = require('./tokenMetrics/turnStore')
const { shouldStopTurnTimeoutOnEvent } = require('./codexTurnState')
const { extractCodexSessionSummary, isCodexSubagentThreadFile, wrapMindcraftSessionName, extractMindcraftSessionName } = require('./sessionTitleUtils')
const { getGitInfo } = require('./claudeMetrics')
const { getCodexPanelStatePaths, getCodexPanelStateReadCandidates } = require('./codexPanelStatePaths')
const {
  normalizeCodexPanelStateClosure,
  recordCodexPanelStateRemovals,
  restoreCodexPanelStateFromSources,
} = require('./codexPanelStateRestore')
const { augmentEnvWithBundledRg } = require('./localSearch')
const { DEFAULT_TURN_IDLE_TIMEOUT_MS } = require('./shared/turnIdleTimeout')
const { createFileDerivedCache, trackDedup } = require('./shared/localDerivedCache')
const {
  iterateLines,
  lineRanges,
  parseRange,
  rangeHas,
  rangeHasAny,
  rangeIsBlank,
  scanRangesBackward,
  scanRangesForward,
} = require('./shared/jsonlScan')
const { createRuntimeConf } = require('./shared/createRuntimeConf')
const { deleteSessionRecordsByProvider, detachSessionProviderBinding, findSessionRecordByProvider, restorePanelStateFromSessionRegistry } = require('./sessionRegistry')
const { getSession, findByProviderScan, ensureFromProviderScan, mergeRegistryFields, claimScannedProviderBinding, getOwnedProviderBinding, isOwnedProviderBinding, upsertRuntimeByProvider, setSessionTitle, deleteSession, restorePanelState, backfillUserTitlesFromPanelState } = require('./sessionRepository')
const { getFullEnv, getFullEnvAsync } = require('./shared/shellPathHelper')
const { findLegacyUserData } = require('./findLegacyUserData')
const { t: lt } = require('./localeHelper')
const { ensureProxy, shutdownProxy, isProxyRunning } = require('./codex/chatProxyManager')
const { generateFileChangePreviewsAsync } = require('./codexFileChangePreview')
const { createFileChangeEventReducer, isInternalExecWrapper } = require('./codex/fileChangeEventReducer')
const { createHistoryToolCallCollector } = require('./codex/historyToolCallCollector')
const {
  createRolloutFileChangeReader,
  createRunFileSnapshotStore,
  findRolloutFileFast,
} = require('./codex/rolloutFileChangeReader')
const { getCodexReasoningEfforts, normalizeCodexReasoningEffort } = require('../src/components/codeX/utils/normalizeReasoningEffort.cjs')
const { getToolActivityLabel, buildHistoryToolMessage } = require('../src/components/codeX/utils/codexUiEventMapper.cjs')
const {
  cloneWithFallback: cloneSkillRepoWithFallback,
  copySkillDirAtomic,
  normalizeGithubSkillSource,
  resolveRelativeSourceDir,
  resolveSkillTargetDir,
  safeTempDir,
} = require('./skillsSecurity')
const { perfStartIpc, perfCount } = require('./shared/mainPerfProbe')
const { createOrchestratorSenderRouter } = require('./shared/orchestratorSenderRouter')
const orchestrator = require('./shared/orchestrator')
const { startOrchestratorHttpBridge } = require('./orchestratorBridge/httpServer')
const { resolveMcpNodeRunner, warmMcpNodeRunner } = require('./orchestratorBridge/nodeRunner')

const { getAgentProtocol } = require('./agentProtocolBridge')
const { CODEX_CHANNELS, CORE_CHANNELS } = require('../shared/ipcChannels')
const { resolveCodexSessionModel } = require('../shared/providerModelGuard.cjs')
const { logRunLifecycleEvent } = require('./agentRunLifecycleLog')
const {
  CODEX_TERMINAL_CLOSE_GRACE_MS,
  armCodexTerminalCloseWatchdog,
  canStartCodexSessionRun,
  didCodexTranscriptAdvance,
  markCodexTerminalSeen,
  markCodexTransportClosed,
} = require('./codex/runLifecycle')

// ---- CodeX Config (extracted leaf module, Phase 5) ----
// Stateless TOML utils — no deps on module constants, safe to load early.
const {
  parseTomlStringValue,
  stripTomlInlineComment,
  splitTomlDottedKey,
  parseSimpleTomlContent,
  parseSimpleToml,
  selectCodexTomlProvider,
  normalizeCodexContextWindow,
  normalizeCodexApiFormatValue,
  buildDirectProviderCodexConfig,
  createCodexConfigManager,
} = require('./codex/configManager')

const CODEX_AUTO_COMPACT_MIN = 32000
const CODEX_AUTO_COMPACT_MAX = 1048576

function normalizeCodexAutoCompactWindow(value) {
  if (value === '' || value === null || value === undefined) return 0
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 ? number : 0
}

function readCodexAutoCompactWindowPreference({ runtime = {}, toml = {} } = {}) {
  return normalizeCodexAutoCompactWindow(runtime.autoCompactWindow)
    || normalizeCodexAutoCompactWindow(toml.model_auto_compact_token_limit)
}

function resolveCodexAutoCompactTokenLimit(autoCompactWindow, contextWindow = 0) {
  const configured = normalizeCodexAutoCompactWindow(autoCompactWindow)
  if (!configured || configured < CODEX_AUTO_COMPACT_MIN || configured > CODEX_AUTO_COMPACT_MAX) return 0
  const context = normalizeCodexContextWindow(contextWindow)
  return context > 0 ? Math.min(configured, context) : configured
}

function buildCodexModelConfig(baseConfig = null, contextWindow = 0, autoCompactWindow = 0) {
  const context = normalizeCodexContextWindow(contextWindow)
  const autoCompact = resolveCodexAutoCompactTokenLimit(autoCompactWindow, context)
  return {
    ...(baseConfig || {}),
    ...(context ? { model_context_window: context } : {}),
    ...(autoCompact ? { model_auto_compact_token_limit: autoCompact } : {}),
  }
}

function readConfiguredCodexAutoCompactWindow() {
  let runtime = {}
  try {
    const conf = new Conf({ name: 'mindcraft-codex' })
    runtime = conf.get('runtime') || {}
  } catch (_) {}
  return readCodexAutoCompactWindowPreference({
    runtime,
    toml: parseSimpleToml(CONFIG_TOML_FILE),
  })
}

function isCodexNonFatalAdvisoryText(text) {
  const value = String(text ?? '').trim()
  if (!/^Heads up:\s+/i.test(value)) return false
  return !/(?:\b[45]\d{2}\b|\bAPI\s+Error\b|\bPermission\s+Error\b|\bRate limit exceeded\b|\bUnauthorized\b|\bForbidden\b)/i.test(value)
}

// ---- CodeX Environment (extracted leaf module, Phase 5) ----
const {
  findGlobalCodexPath,
  findGlobalCodexPathAsync,
  getConfiguredCodexPath,
  isExecutableHealthy,
  isExecutableHealthyAsync,
  clearGlobalCodexPathCache,
  setCodexConfRef,
  isInstallingCodex,
  setInstallingCodex,
} = require('./codex/environment')
const { CodexCliClient } = require('./codex/cliTransport')
const { getCodexCliCapabilities } = require('./codex/cliCapabilities')
const {
  syncCodexConfigTomlFromProvider,
  syncCodexRuntimeConfFromProvider,
} = require('./codex/configSync')

// ---- CodeX Done Payload builders (extracted, Batch 2) ----
const {
  resolveCodexDoneReasonFromError,
  buildCodexAgentDonePayload,
} = require('./codex/donePayload')

// ---- CodeX Context Window helpers (extracted, Batch 2) ----
const {
  getCodexContextWindowForModel,
  toPositiveNumber,
  pickCodexContextUsage,
  pickCodexContextWindow,
  estimateCodexCostUsd,
} = require('./codex/contextWindow')

// ---- CodeX Page Reader helpers (extracted, Batch 2) ----
const { readFirstLine, safeJsonParse } = require('./codex/pageReader')

// ---- CodeX Message/Tool helpers (extracted, Batch 2) ----
const {
  pickFirstStringValue,
  buildMessageDedupKey,
  normalizeCodexToolName,
  isCodeXWriteToolName,
  isCodeXEditToolName,
  isCodeXReadToolName,
} = require('./codex/messageTools')

// ---- Shared Skills Marketplace (Batch 4) ----
const {
  createSkillsMarketplaceClient,
} = require('./shared/skills/marketplace')
const { scanSkillsDirs } = require('./shared/skills/scanner')
const { createCliExecutor } = require('./shared/cliExecutor')
const { channelModelOptions, probeChannel, resolveProbeTarget } = require('./shared/channelProbe')
const { queryChannelQuota } = require('./shared/channelQuota')

// ---- CodeX Config IPC (extracted, R09) ----
const { registerCodexLeafIpcs } = require('./codex/index');

/** 安全发送 IPC，避免窗口已销毁时抛错 */
function safeSend(sender, channel, ...args) {
  try {
    // 会话编排：finalizer 的 AGENT_DONE 单点 observer（解除编排 wait；
    // 崩溃兜底由编排核心内部轮询负责）。
    if (channel === CODEX_CHANNELS.AGENT_DONE) orchestrator.notifyOrchestratorTurnDone(args[0])
    if (sender && typeof sender.isDestroyed === 'function' && !sender.isDestroyed()) {
      sender.send(channel, ...args)
    }
  } catch (_) {}
}

function sendMetrics(sender, payload) {
  safeSend(sender, CODEX_CHANNELS.AGENT_METRICS, payload)
}

function mergeCodexTurnSnapshotWithSessionMetrics(turnSnapshot = null, sessionMetrics = null, { sessionId = '', model = '' } = {}) {
  const session = sessionMetrics && typeof sessionMetrics === 'object' ? sessionMetrics : {}
  const turn = turnSnapshot && typeof turnSnapshot === 'object' ? turnSnapshot : null
  return {
    ...session,
    sessionId: sessionId || session.sessionId || '',
    model: model || session.model || turn?.model || '',
    inputTokens: turn?.inputTokens ?? 0,
    outputTokens: turn?.outputTokens ?? 0,
    cacheReadTokens: turn?.cacheReadTokens ?? 0,
    cacheCreationTokens: turn?.cacheCreationTokens ?? 0,
    durationMs: turn?.durationMs ?? 0,
    costUsd: turn?.costUsd ?? 0,
    ...(toNonNegativeNumber(turn?.completedAt) > 0 ? { completedAt: toNonNegativeNumber(turn.completedAt) } : {}),
  }
}

function hasMeaningfulTurnTokenSnapshot(snapshot = null) {
  if (!snapshot || typeof snapshot !== 'object') return false
  return (
    toNonNegativeNumber(snapshot.inputTokens) > 0
    || toNonNegativeNumber(snapshot.outputTokens) > 0
    || toNonNegativeNumber(snapshot.cacheReadTokens) > 0
    || toNonNegativeNumber(snapshot.cacheCreationTokens) > 0
  )
}

function extractLatestCodexHistoryTurnSnapshot(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null
  const history = readSessionFileRange(filePath, 0, 60)
  const messages = Array.isArray(history?.messages) ? history.messages : []
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const turnTokens = messages[i]?._turnTokens
    if (!turnTokens) continue
    return {
      inputTokens: toNonNegativeNumber(turnTokens.inputTokens),
      outputTokens: toNonNegativeNumber(turnTokens.outputTokens),
      cacheReadTokens: toNonNegativeNumber(turnTokens.cacheReadTokens),
      cacheCreationTokens: toNonNegativeNumber(turnTokens.cacheCreationTokens),
      durationMs: toNonNegativeNumber(turnTokens.durationMs),
      costUsd: 0,
      ...(toNonNegativeNumber(turnTokens.completedAt) > 0 ? { completedAt: toNonNegativeNumber(turnTokens.completedAt) } : {}),
    }
  }
  return null
}

function extractLatestCodexFinalTurnSnapshotFromJsonl(filePath, { model = '' } = {}) {
  if (!filePath || !fs.existsSync(filePath)) return null
  const lines = readJsonlTailLines(filePath, 200)
  if (!lines.length) return null

  let historyModel = model || ''
  let activeTurnTokens = null
  let latestFinalTurnSnapshot = null

  function ensureActiveTurnTokens(ts = null) {
    if (!activeTurnTokens) {
      activeTurnTokens = {
        startedAt: ts,
        completedAt: 0,
        startTotals: null,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        durationMs: 0,
      }
    } else if (!activeTurnTokens.startedAt && ts) {
      activeTurnTokens.startedAt = ts
    }
    return activeTurnTokens
  }

  function finalizeActiveTurnTokens() {
    if (!activeTurnTokens) return
    latestFinalTurnSnapshot = {
      inputTokens: toNonNegativeNumber(activeTurnTokens.inputTokens),
      outputTokens: toNonNegativeNumber(activeTurnTokens.outputTokens),
      cacheReadTokens: toNonNegativeNumber(activeTurnTokens.cacheReadTokens),
      cacheCreationTokens: toNonNegativeNumber(activeTurnTokens.cacheCreationTokens),
      durationMs: toNonNegativeNumber(activeTurnTokens.durationMs),
      costUsd: 0,
      ...(toNonNegativeNumber(activeTurnTokens.completedAt) > 0 ? { completedAt: toNonNegativeNumber(activeTurnTokens.completedAt) } : {}),
    }
    activeTurnTokens = null
  }

  for (const line of lines) {
    const row = safeJsonParse(line)
    if (!row) continue
    const parsedTs = Date.parse(row.timestamp || '')
    const ts = Number.isFinite(parsedTs) ? parsedTs : null

    if (row.type === 'turn_context' && row.payload?.model) historyModel = historyModel || row.payload.model
    if (row.type === 'session_meta' && row.payload?.model) historyModel = historyModel || row.payload.model

    if (row.type === 'event_msg' && row.payload?.type === 'user_message') {
      finalizeActiveTurnTokens()
      activeTurnTokens = {
        startedAt: ts,
        completedAt: 0,
        startTotals: null,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        durationMs: 0,
      }
      continue
    }

    if (row.type === 'event_msg' && row.payload?.type === 'token_count') {
      const totalUsage = row.payload?.info?.total_token_usage || {}
      const turn = ensureActiveTurnTokens(ts)
      if (ts && ts >= 946684800000) turn.completedAt = ts
      if (!turn.startTotals && hasCodexUsageFields(totalUsage)) {
        turn.startTotals = inferCodexTurnStartTotalsFromTokenCountInfo(row.payload?.info || {})
      }
      const metrics = buildCodexMetricsFromTokenCountPayload(row.payload, {
        model: historyModel,
        durationMs: activeTurnTokens?.startedAt && ts ? Math.max(0, ts - activeTurnTokens.startedAt) : 0,
        turnStartTotals: turn.startTotals,
      })
      if (!metrics) continue
      turn.inputTokens = toNonNegativeNumber(metrics.inputTokens, turn.inputTokens)
      turn.outputTokens = toNonNegativeNumber(metrics.outputTokens, turn.outputTokens)
      turn.cacheReadTokens = toNonNegativeNumber(metrics.cacheReadTokens, turn.cacheReadTokens)
      turn.cacheCreationTokens = toNonNegativeNumber(metrics.cacheCreationTokens, turn.cacheCreationTokens)
      turn.durationMs = toNonNegativeNumber(metrics.durationMs, turn.durationMs)
      continue
    }

    if (row.type === 'event_msg' && row.payload?.type === 'task_complete') {
      const turn = ensureActiveTurnTokens(ts)
      if (ts && ts >= 946684800000) turn.completedAt = ts
      turn.durationMs = toNonNegativeNumber(row.payload?.duration_ms, turn.durationMs)
      if (!turn.durationMs && turn.startedAt && ts) {
        turn.durationMs = Math.max(0, ts - turn.startedAt)
      }
      finalizeActiveTurnTokens()
    }
  }

  return latestFinalTurnSnapshot
}

function isCodexSnapshotFreshForRunningTurn(snapshot = null, thinkingStart = 0) {
  if (!snapshot || typeof snapshot !== 'object') return false
  const startedAt = Number(thinkingStart) || 0
  if (startedAt <= 0) return snapshot.phase === 'live'
  const sampleAt = toNonNegativeNumber(snapshot.finalizedAt, snapshot.updatedAt || 0)
  return sampleAt >= Math.max(0, startedAt - 1000)
}

async function queryCodexStatusBarMetrics({ sessionId = '', cliSessionId = '', filePath = '', model = '', cwd = '', thinking = false, thinkingStart = 0, lightOnly = false, forceGitRefresh = false } = {}) {
  const subResolve = perfStartIpc('codex-metrics.resolve')
  const resolvedFilePath = resolveCodexSessionFilePath({
    sessionId,
    cliSessionId,
    fallbackFilePath: filePath,
  })
  const running = Boolean(thinking)
  const configuredContextWindow = codexSessions.get(sessionId)?.contextWindow || 0
  const currentTurnSnapshot = getCurrentSnapshot(sessionId) || null
  const finalTurnSnapshot = getFinalSnapshot(sessionId) || null
  const currentTurnTokenSnapshot = hasMeaningfulTurnTokenSnapshot(currentTurnSnapshot)
    ? currentTurnSnapshot
    : null
  const finalTurnTokenSnapshot = hasMeaningfulTurnTokenSnapshot(finalTurnSnapshot)
    ? finalTurnSnapshot
    : null
  const turnSnapshot = running
    ? (isCodexSnapshotFreshForRunningTurn(currentTurnTokenSnapshot, thinkingStart) ? currentTurnTokenSnapshot : null)
    : (currentTurnTokenSnapshot || finalTurnTokenSnapshot)
  const historyTurnSnapshot = running
    ? turnSnapshot
    : (turnSnapshot
      || extractLatestCodexFinalTurnSnapshotFromJsonl(resolvedFilePath, { model })
      || extractLatestCodexHistoryTurnSnapshot(resolvedFilePath))
  subResolve({ hasTurnSnapshot: turnSnapshot ? 1 : 0, hasHistorySnapshot: historyTurnSnapshot ? 1 : 0 })
  let sessionMetrics = null
  const subSession = perfStartIpc('codex-metrics.session-read')
  if (resolvedFilePath && String(resolvedFilePath).toLowerCase().endsWith('.jsonl')) {
    if (lightOnly) {
      // T177: lightOnly 模式 — 仅用缓存，不触发全量读取
      const cached = getCachedMetricsAggregate(resolvedFilePath)
      if (cached) sessionMetrics = { ...cached.result }
    } else {
      sessionMetrics = await getCodexSessionMetricsByFile(resolvedFilePath, model || '', cwd || '', { forceGitRefresh, configuredContextWindow })
    }
  } else if (sessionId || cliSessionId) {
    if (!lightOnly) {
      sessionMetrics = await getCodexSessionMetrics(sessionId || cliSessionId, model || '', cwd || '', { forceGitRefresh, configuredContextWindow })
    }
  }
  subSession({ hasSessionMetrics: sessionMetrics ? 1 : 0 })
  if (!historyTurnSnapshot && !sessionMetrics) return null
  return mergeCodexTurnSnapshotWithSessionMetrics(historyTurnSnapshot, sessionMetrics, {
    sessionId,
    model: model || '',
  })
}

/**
 * Phase 3：通过 TurnStore 发射 CodeX metrics。
 */
function emitCodexMetricsViaStore(sender, sample, sessionId, model, extra = {}) {
  const { snapshot } = submitSample({
    provider: 'codex',
    chatKey: sessionId,
    providerSessionId: sample.providerSessionId || '',
    source: sample.source,
    inputTokens: sample.inputTokens,
    outputTokens: sample.outputTokens,
    cacheReadTokens: sample.cacheReadTokens,
    cacheCreationTokens: sample.cacheCreationTokens,
    contextUsage: sample.contextUsage,
    contextWindow: sample.contextWindow,
    contextSource: sample.contextSource,
    durationMs: sample.durationMs,
    completedAt: sample.completedAt,
    costUsd: sample.costUsd,
  })
  if (!snapshot) return

  safeSend(sender, CODEX_CHANNELS.AGENT_METRICS, {
    sessionId,
    model: model || '',
    thinking: snapshot.phase === 'live',
    inputTokens: snapshot.inputTokens,
    outputTokens: snapshot.outputTokens,
    cacheReadTokens: snapshot.cacheReadTokens,
    cacheCreationTokens: snapshot.cacheCreationTokens,
    contextUsage: snapshot.contextUsage,
    contextWindow: snapshot.contextWindow,
    durationMs: snapshot.durationMs,
    costUsd: snapshot.costUsd,
    ...extra,
  })

  return snapshot
}

const CODEX_CONFIG_DIR = path.join(os.homedir(), '.codex')
const CONFIG_TOML_FILE = path.join(CODEX_CONFIG_DIR, 'config.toml')
let SESSIONS_DIR = path.join(CODEX_CONFIG_DIR, 'sessions')
let sessionRegistryOptionsForTest = null
const CODEX_METRICS_POLL_INTERVAL_MS = 1000
// 全量聚合（重读整个 rollout JSONL）不能跟着 1s 轮询跑：活跃会话每轮都会让
// mtime/size 变化并使缓存失效，60MB+ 会话会以每秒一次的频率被完整重读，
// 主进程内存会在两分钟内被 GC 追不上地推到数 GB 并静默 OOM。实时 token 已由
// 尾部 120 行采样提供，聚合值只需低频刷新。
const CODEX_METRICS_AGGREGATE_MIN_INTERVAL_MS = 30000
const CODEX_LIVE_GIT_REFRESH_COOLDOWN_MS = 5000
// 超过该大小的 JSONL 不进入行缓存：巨型 rollout 缓存一次就是上百 MB，
// 且任何追加都会使整份缓存失效，既占内存又制造重复解析。
const JSONL_LINE_CACHE_MAX_BYTES = 8 * 1024 * 1024

/** 全量聚合节流闸门：单飞 + 最小间隔。 */
function shouldRefreshCodexAggregate(sessionRun, now = Date.now()) {
  if (!sessionRun || sessionRun.__aggregateInFlight) return false
  if (!sessionRun.__lastAggregateAt) return true
  return now - sessionRun.__lastAggregateAt >= CODEX_METRICS_AGGREGATE_MIN_INTERVAL_MS
}

/** 巨型 rollout 只读不缓存，避免缓存常驻 + 每次追加全量失效。 */
function shouldCacheJsonlLines(fileSize) {
  return Number.isFinite(fileSize) && fileSize > 0 && fileSize <= JSONL_LINE_CACHE_MAX_BYTES
}

// ---- CodeX Config Manager (factory — needs constants above) ----
const _codexCfg = createCodexConfigManager({
  codexConfigDir: CODEX_CONFIG_DIR,
  configTomlFile: CONFIG_TOML_FILE,
  Conf,
  normalizeReasoningEffort: normalizeCodexReasoningEffort,
})
const codexRuntimeConf = createRuntimeConf(Conf, { name: 'mindcraft-codex' })
setCodexConfRef(codexRuntimeConf)

const {
  readCodexProvidersConfig,
  buildRuntimeConfigFromProvider,
  getActiveCodexProviderRuntime,
  buildRuntimeConfigFromToml,
  readRuntimeConfig,
  readSandboxMode,
  CODEX_SANDBOX_MODES,
  CODEX_SANDBOX_MIGRATE,
} = _codexCfg

function getActiveCodexProviderRuntimeFromRows(rows = []) {
  const activeProvider = Array.isArray(rows) ? rows.find(provider => provider?.isActive) : null
  if (!activeProvider) return {}

  return buildRuntimeConfigFromProvider({
    key: activeProvider.config?.key || '',
    url: activeProvider.config?.url || '',
    model: activeProvider.config?.model || '',
    reasoningEffort: activeProvider.config?.reasoningEffort || '',
    contextWindow: activeProvider.config?.contextWindow,
    apiFormat: activeProvider.config?.apiFormat || '',
    tomlText: activeProvider.config?.tomlText || '',
  })
}

function mergeCodexRequestRuntime(fallbackRuntime = {}, activeProviderRuntime = {}) {
  if (!activeProviderRuntime || typeof activeProviderRuntime !== 'object') return { ...fallbackRuntime }

  // Provider transport settings must come from SQLite, the configured authority.
  // The fallback remains only for legacy recovery or profiles without providers.
  return {
    apiKey: activeProviderRuntime.apiKey || fallbackRuntime.apiKey || '',
    baseURL: activeProviderRuntime.baseURL || fallbackRuntime.baseURL || '',
    model: activeProviderRuntime.model || fallbackRuntime.model || '',
    reasoningEffort: activeProviderRuntime.reasoningEffort || fallbackRuntime.reasoningEffort || '',
    contextWindow: normalizeCodexContextWindow(activeProviderRuntime.contextWindow || fallbackRuntime.contextWindow),
    apiFormat: activeProviderRuntime.apiFormat || fallbackRuntime.apiFormat || 'responses',
  }
}

// beta.51：除 runtime 外一并返回激活 provider 的可用模型槽位，供发送链路做模型
// 归属校验（shared/providerModelGuard）。modelSlots 为 null = 无激活 provider /
// DB 不可用，调用方视为"无从判断"保持原值。runtime 形状与旧 API 完全一致。
async function readCodexRequestRuntimeWithModelSlots() {
  const fallbackRuntime = readRuntimeConfig()
  try {
    const db = await getDb({ userDataDir: getMindCraftUserDataDir() })
    const rows = listProviders(db, 'codex')
    const activeProviderRuntime = getActiveCodexProviderRuntimeFromRows(rows)
    const activeProvider = Array.isArray(rows) ? rows.find(provider => provider?.isActive) : null
    const modelSlots = activeProvider
      ? {
          model: String(activeProviderRuntime.model || '').trim(),
          alternativeModels: Array.isArray(activeProvider.config?.alternativeModels)
            ? activeProvider.config.alternativeModels
            : [],
          models: Array.isArray(activeProvider.config?.models)
            ? activeProvider.config.models
            : [],
        }
      : null
    return { runtime: mergeCodexRequestRuntime(fallbackRuntime, activeProviderRuntime), modelSlots, activeProvider }
  } catch (_) {
    // DB unavailability must not prevent existing legacy configurations from running.
    return { runtime: fallbackRuntime, modelSlots: null, activeProvider: null }
  }
}

async function readCodexRuntimeConfigForRequest() {
  return (await readCodexRequestRuntimeWithModelSlots()).runtime
}

/**
 * 把激活 provider 投影到 ~/.codex/config.toml 与旧版 runtime conf（自愈）。
 * 只记错误消息，不记录 provider 字段/凭据。
 */
function syncCodexProviderConfig(provider) {
  if (!provider || typeof provider !== 'object') return
  try {
    syncCodexConfigTomlFromProvider(provider, { configTomlFile: CONFIG_TOML_FILE })
  } catch (e) {
    console.warn('[codex] config.toml sync failed:', e?.message || e)
  }
  try {
    syncCodexRuntimeConfFromProvider(provider, { runtimeConf: codexRuntimeConf })
  } catch (e) {
    console.warn('[codex] runtime conf sync failed:', e?.message || e)
  }
}

function getCodexUploadsDir() {
  return path.join(getMindCraftUserDataDir(), 'codex-tmp-uploads')
}

// Codex debug 输出开关（需要查看详细日志时改为 true）
const CODEX_DEBUG = false
// Public CLI event types; newer executables can emit additional types.
const KNOWN_EVENT_TYPES = new Set([
  'thread.started', 'turn.started', 'turn.completed', 'turn.failed',
  'task_started', 'task_complete',   // CLI aliases for turn.started / turn.completed
  'item.started', 'item.updated', 'item.completed', 'thread.error', 'error',
  // CodeX 二进制 compact 事件（autoCompact 触发时通过 JSONL 输出）
  'compaction', 'compaction_trigger', 'context_compaction', 'contextCompaction',
  // CLI JSONL event types that are not directly rendered.
  'turn_context', 'session_meta', 'token_count', 'user_message', 'agent_message', 'reasoning',
])

function extractCodexAgentMessageText(raw = {}) {
  const directText = typeof raw?.text === 'string' ? raw.text.trim() : ''
  if (directText) return directText

  const directMessage = typeof raw?.message === 'string' ? raw.message.trim() : ''
  if (directMessage) return directMessage

  const content = raw?.message?.content || raw?.content || raw?.payload?.content
  if (Array.isArray(content)) {
    const text = content
      .filter(block => block && typeof block.text === 'string' && ['text', 'input_text', 'output_text'].includes(block.type))
      .map(block => block.text)
      .join('\n')
      .trim()
    if (text) return text
  }

  return ''
}

function buildCodexAssistantHistoryMessage(text = '', { phase = '', turnId = '' } = {}) {
  const normalizedText = String(text || '').trim()
  if (!normalizedText) return null
  return {
    role: 'assistant',
    text: normalizedText,
    content: [{ type: 'output_text', text: normalizedText }],
    ...(phase ? { _codexPhase: phase } : {}),
    ...(turnId ? { _codexTurnId: turnId } : {}),
  }
}

function extractCodexAssistantHistoryMessageFromJsonlRow(row = {}) {
  if (!row || typeof row !== 'object') return null
  if (row.type === 'agent_message') {
    return buildCodexAssistantHistoryMessage(extractCodexAgentMessageText(row), {
      phase: row.phase || '',
      turnId: row.internal_chat_message_metadata_passthrough?.turn_id || '',
    })
  }
  if (row.payload?.type === 'agent_message') {
    return buildCodexAssistantHistoryMessage(extractCodexAgentMessageText(row.payload), {
      phase: row.payload.phase || '',
      turnId: row.payload.internal_chat_message_metadata_passthrough?.turn_id || '',
    })
  }
  return null
}

function collapseCodexAssistantPhases(messages = []) {
  const finalTurns = new Set(messages
    .filter(message => message?._codexTurnId && message?._codexPhase === 'final_answer')
    .map(message => message._codexTurnId))
  const lastCommentaryByTurn = new Map()
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (message?._codexTurnId && message?._codexPhase === 'commentary') {
      lastCommentaryByTurn.set(message._codexTurnId, index)
    }
  }
  return messages.filter((message, index) => {
    if (!message?._codexTurnId || message?._codexPhase !== 'commentary') return true
    if (finalTurns.has(message._codexTurnId)) return false
    return lastCommentaryByTurn.get(message._codexTurnId) === index
  })
}

function normalizeTopLevelCodexStreamEvent(ev = {}) {
  if (ev?.type !== 'agent_message') return null
  const text = extractCodexAgentMessageText(ev)
  if (!text) return null
  return {
    type: 'item.completed',
    item: {
      id: ev.id || `agent_message_${Date.now()}_${Math.random().toString(16).slice(2)}`,
      type: 'agent_message',
      text,
    },
  }
}

function ensureDirSync(dirPath) {
  if (!dirPath) return
  try {
    fs.mkdirSync(dirPath, { recursive: true })
  } catch (_) {}
}

/** 将 data URL 图片写入 Codex 临时目录，返回文件路径 */
function dataUrlToTempImagePath(img = {}) {
  const dataUrl = typeof img?.dataUrl === 'string' ? img.dataUrl : ''
  if (!dataUrl.startsWith('data:')) return ''
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/)
  if (!match) return ''

  const mediaType = img?.mediaType || match[1] || 'image/png'
  const base64 = match[2]
  const extMap = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'image/bmp': '.bmp',
  }
  const ext = extMap[String(mediaType).toLowerCase()] || '.png'

  try {
    const uploadsDir = getCodexUploadsDir()
    ensureDirSync(uploadsDir)
    const tmpPath = path.join(uploadsDir, `codex-upload-${Date.now()}-${Math.random().toString(16).slice(2)}${ext}`)
    fs.writeFileSync(tmpPath, Buffer.from(base64, 'base64'))
    return tmpPath
  } catch (_) {
    return ''
  }
}


/** 解析图片输入：系统路径直传，data URL 写入临时文件 */
function resolveImageInputPath(img = {}) {
  if (img?.path && fs.existsSync(img.path)) return img.path
  return dataUrlToTempImagePath(img)
}

const codexSlashCommandsCache = new Map() // key -> { ts, commands }

function extractSlashCommandsFromText(text) {
  const map = new Map()
  const lines = String(text || '').split(/\r?\n/)
  for (const line of lines) {
    const m = line.match(/^\s*\/([a-zA-Z0-9._-]+)\s+(.+?)\s*$/)
    if (!m) continue
    const name = String(m[1] || '').trim()
    const description = String(m[2] || '').trim()
    if (!name) continue
    if (!map.has(name)) map.set(name, { name, description })
    else if (!map.get(name).description && description) map.set(name, { name, description })
  }
  return Array.from(map.values())
}

/** 路径标准化：统一为当前平台分隔符、小写、去尾斜杠，用于跨平台路径匹配 */
function normalizeFsPath(p) {
  let normalized = String(p || '').replace(/[/\\]+/g, path.sep)
  // 去除尾部连续分隔符
  while (normalized.endsWith(path.sep)) normalized = normalized.slice(0, -path.sep.length)
  return normalized.toLowerCase()
}

/** 递归遍历目录收集所有文件路径 */
function walkFiles(dir, out = []) {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name)
      if (entry.isDirectory()) walkFiles(fullPath, out)
      else if (entry.isFile()) out.push(fullPath)
    }
  } catch (_) {}
  return out
}

const codexJsonlScanCache = {
  root: '',
  signature: '',
  files: [],
}
const codexSessionSummaryCache = new Map()
const _codexScanByCwdCache = new Map() // normalizedCwd → { treeSignature, result }
const _pendingCodexScans = new Map() // normalizedCwd → Promise<result[]>

function getCodexSessionsTreeSignature(dir) {
  try {
    const parts = []
    function visit(current) {
      const stat = fs.statSync(current)
      parts.push(`${current}:${Math.trunc(stat.mtimeMs)}:${stat.size}`)
      const entries = fs.readdirSync(current, { withFileTypes: true })
      for (const entry of entries) {
        const fullPath = path.join(current, entry.name)
        if (entry.isDirectory()) {
          visit(fullPath)
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.jsonl')) {
          const fileStat = fs.statSync(fullPath)
          parts.push(`${fullPath}:${Math.trunc(fileStat.mtimeMs)}:${fileStat.size}`)
        }
      }
    }
    visit(dir)
    return parts.join('|')
  } catch (_) {
    return ''
  }
}

function listCodexJsonlFilesCached(treeSignature = null) {
  const root = SESSIONS_DIR
  // 调用方已在本轮计算过 signature 时必须复用，避免同一 IPC 再递归 stat 一次。
  // 无参数的旧调用（按 thread id 找文件）仍自行计算。
  const signature = typeof treeSignature === 'string'
    ? treeSignature
    : getCodexSessionsTreeSignature(root)
  if (
    codexJsonlScanCache.root === root
    && codexJsonlScanCache.signature === signature
    && Array.isArray(codexJsonlScanCache.files)
  ) {
    return codexJsonlScanCache.files
  }

  const files = walkFiles(root).filter(file => file.toLowerCase().endsWith('.jsonl'))
  codexJsonlScanCache.root = root
  codexJsonlScanCache.signature = signature
  codexJsonlScanCache.files = files
  return files
}

function clearCodexJsonlCaches() {
  jsonlLineCache.clear()
  _metricsAggregateCache.clear()
  _codexTranscriptStates.clear()
  _codexTranscriptScans.clear()
  codexSessionSummaryCache.clear()
  _codexScanByCwdCache.clear()
  codexJsonlScanCache.root = ''
  codexJsonlScanCache.signature = ''
  codexJsonlScanCache.files = []
}

function findCodexSessionFileByThreadId(threadId) {
  const id = String(threadId || '').trim()
  if (!id) return ''
  const files = listCodexJsonlFilesCached()
    .filter(file => path.basename(file).includes(id))
    .filter(file => {
      try { return fs.statSync(file).isFile() } catch (_) { return false }
    })
    .sort((a, b) => {
      try { return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs } catch (_) { return 0 }
    })
  return files[0] || ''
}

function resolveCodexSessionFilePath({ sessionId, cliSessionId, fallbackFilePath } = {}) {
  const fallback = String(fallbackFilePath || '').trim()
  if (fallback && fs.existsSync(fallback)) return fallback

  const threadId = String(cliSessionId || '').trim()
  if (threadId) {
    const registryRecord = findSessionRecordByProvider({ agent: 'codex', cliSessionId: threadId })
    const registryPath = registryRecord?.provider?.filePath || ''
    if (registryPath && fs.existsSync(registryPath)) return registryPath
  }

  if (sessionId) {
    const mappedCliId = cliSessionIds.get(sessionId)
    if (mappedCliId && mappedCliId !== threadId) {
      const registryRecord = findSessionRecordByProvider({ agent: 'codex', cliSessionId: mappedCliId })
      const registryPath = registryRecord?.provider?.filePath || ''
      if (registryPath && fs.existsSync(registryPath)) return registryPath
    }
  }

  return findCodexSessionFileByThreadId(threadId || cliSessionIds.get(sessionId) || sessionId)
}

// T183 Phase 1: migrated to createFileDerivedCache
const jsonlLineCache = createFileDerivedCache({
  signature: 'mtimeMs',
  clone: (v) => ({ lines: [...v.lines] }),
})

// T177: metrics aggregate 结果缓存，避免每次 query 都全量 JSON.parse 聚合
// T183 Phase 1: migrated to createFileDerivedCache
const _metricsAggregateCache = createFileDerivedCache({
  signature: 'mtimeMs+size',
  clone: (v) => ({ result: { ...v.result }, cwd: v.cwd || '' }),
})

function getCachedMetricsAggregate(filePath) {
  return _metricsAggregateCache.get(filePath)
}

// T177/T183: 后台聚合去重 — 同 filePath 同时只跑一份，带超时释放
const _pendingAggregates = new Map() // filePath → Promise

function scheduleBackgroundAggregate(filePath, model, cwd, sender, sessionId) {
  if (!filePath || _pendingAggregates.has(filePath)) return
  const promise = (async () => {
    await getCodexSessionMetricsByFile(filePath, model || '', cwd || '')
    // 聚合完成后通过 push 通道通知 renderer（仅推送 session context 字段）
    if (sender && !sender.isDestroyed()) {
      const cached = getCachedMetricsAggregate(filePath)
      if (cached) {
        safeSend(sender, CODEX_CHANNELS.AGENT_METRICS, {
          sessionId,
          model: model || cached.result.model || '',
          thinking: false,
          contextUsage: cached.result.contextUsage,
          contextWindow: cached.result.contextWindow,
          durationMs: cached.result.durationMs,
          costUsd: cached.result.costUsd,
          speedOutputPerSec: cached.result.speedOutputPerSec,
          gitBranch: '',
          gitChanges: 0,
        })
      }
    }
  })()
  trackDedup(_pendingAggregates, filePath, promise)
}

function readJsonlLines(filePath, maxLines = Infinity) {
  const cached = jsonlLineCache.get(filePath)
  if (cached) {
    return maxLines === Infinity ? cached.lines : cached.lines.slice(0, maxLines)
  }
  try {
    // ⚠️ 此函数仅被 async 调用方使用；调用方已改为流式异步读取
    // 保留此同步路径用于向后兼容，但新代码应使用 readJsonlLinesAsync
    const fileSize = fs.statSync(filePath).size
    const content = fs.readFileSync(filePath, 'utf8')
    const lines = content.split(/\r?\n/).filter(Boolean)
    if (shouldCacheJsonlLines(fileSize)) jsonlLineCache.set(filePath, { lines })
    return maxLines === Infinity ? lines : lines.slice(0, maxLines)
  } catch (_) { return [] }
}

/** T177: 流式读取 JSONL 行，避免 fs.readFileSync 阻塞主进程 event loop */
async function readJsonlLinesAsync(filePath, maxLines = Infinity) {
  const cached = jsonlLineCache.get(filePath)
  if (cached) {
    return maxLines === Infinity ? cached.lines : cached.lines.slice(0, maxLines)
  }
  try {
    const fileSize = fs.statSync(filePath).size
    const lines = []
    const stream = fs.createReadStream(filePath, { encoding: 'utf8', highWaterMark: 64 * 1024 })
    let remainder = ''
    for await (const chunk of stream) {
      remainder += chunk
      const parts = remainder.split('\n')
      remainder = parts.pop() || ''
      for (const part of parts) {
        if (part.trim()) lines.push(part)
      }
    }
    if (remainder.trim()) lines.push(remainder)
    if (shouldCacheJsonlLines(fileSize)) jsonlLineCache.set(filePath, { lines })
    return maxLines === Infinity ? lines : lines.slice(0, maxLines)
  } catch (_) { return [] }
}

/** 高效读取 JSONL 文件头部行（不加载全文），用于提取 session 元数据 */
function readJsonlHeadLines(filePath, maxLines = 80) {
  try {
    const fd = fs.openSync(filePath, 'r')
    const bufSize = 64 * 1024
    const buffer = Buffer.alloc(bufSize)
    let lineBuffer = ''
    let pos = 0
    let bytesRead = 0
    const lines = []

    while (lines.length < maxLines && (bytesRead = fs.readSync(fd, buffer, 0, bufSize, pos)) > 0) {
      lineBuffer += buffer.subarray(0, bytesRead).toString('utf8')
      pos += bytesRead
      const chunks = lineBuffer.split('\n')
      lineBuffer = chunks.pop() || ''
      for (const line of chunks) {
        if (!line.trim()) continue
        lines.push(line)
        if (lines.length >= maxLines) break
      }
    }

    if (lineBuffer.trim() && lines.length < maxLines) lines.push(lineBuffer)
    fs.closeSync(fd)
    return lines
  } catch (_) { return [] }
}

function readJsonlTailLines(filePath, maxLines = 80) {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.size) return []
    const fd = fs.openSync(filePath, 'r')
    try {
      const chunkSize = Math.min(256 * 1024, stat.size)
      const start = Math.max(0, stat.size - chunkSize)
      const buffer = Buffer.alloc(stat.size - start)
      fs.readSync(fd, buffer, 0, stat.size - start, start)
      const text = buffer.toString('utf8')
      const firstNewline = text.indexOf('\n')
      const safeText = firstNewline >= 0 ? text.slice(firstNewline + 1) : text
      return safeText.split(/\r?\n/).filter(Boolean).slice(-maxLines)
    } finally {
      fs.closeSync(fd)
    }
  } catch (_) { return [] }
}

function isBlankCodexBuffer(buf, start = 0, end = buf.length) {
  for (let i = start; i < end; i += 1) {
    if (buf[i] > 0x20) return false
  }
  return true
}

function assembleCodexTailLineBuffer(part, carryParts) {
  if (!carryParts.length) return Buffer.from(part)
  if (part.length > 0) carryParts.push(Buffer.from(part))
  const total = carryParts.reduce((sum, item) => sum + item.length, 0)
  const out = Buffer.allocUnsafe(total)
  let offset = 0
  for (let idx = carryParts.length - 1; idx >= 0; idx -= 1) {
    const seg = carryParts[idx]
    seg.copy(out, offset)
    offset += seg.length
  }
  carryParts.length = 0
  return out
}

function peekCodexTailLineHead(part, carryParts, scratch) {
  const maxLen = scratch.length
  if (!carryParts.length || part.length >= maxLen) {
    return part.subarray(0, Math.min(part.length, maxLen))
  }
  let written = 0
  if (part.length > 0) {
    part.copy(scratch, 0, 0, part.length)
    written = part.length
  }
  for (let idx = carryParts.length - 1; idx >= 0 && written < maxLen; idx -= 1) {
    const seg = carryParts[idx]
    const take = Math.min(seg.length, maxLen - written)
    if (take > 0) {
      seg.copy(scratch, written, 0, take)
      written += take
    }
  }
  return scratch.subarray(0, written)
}

function createCodexBackwardTailLineCursor(filePath, chunkSize = 64 * 1024, { shouldSkipBuffer = null } = {}) {
  const fd = fs.openSync(filePath, 'r')
  const fileSize = fs.fstatSync(fd).size
  let pos = fileSize
  let closed = false
  const carryParts = []
  let carryBytes = 0
  let pendingNewestFirst = []
  const headScratch = Buffer.allocUnsafe(512)

  function close() {
    if (closed) return
    closed = true
    try { fs.closeSync(fd) } catch (_) {}
  }

  function finalizeSegment(part) {
    const totalLen = part.length + carryBytes
    if (totalLen <= 0) {
      carryParts.length = 0
      carryBytes = 0
      return { skipped: false, buf: null }
    }
    if (shouldSkipBuffer && totalLen >= 2048) {
      const headView = peekCodexTailLineHead(part, carryParts, headScratch)
      if (shouldSkipBuffer(headView, totalLen)) {
        carryParts.length = 0
        carryBytes = 0
        return { skipped: true, buf: null }
      }
    }
    if (!carryParts.length) {
      return {
        skipped: false,
        buf: isBlankCodexBuffer(part) ? null : Buffer.from(part),
      }
    }
    const merged = assembleCodexTailLineBuffer(part, carryParts)
    carryBytes = 0
    return {
      skipped: false,
      buf: merged.length > 0 && !isBlankCodexBuffer(merged) ? merged : null,
    }
  }

  /** 继续向文件头方向读取最多 batchCount 条有效非空白行（按旧 → 新顺序返回），不重读已扫过的尾部字节 */
  function readOlderBatch(batchCount) {
    const target = Math.max(1, batchCount)
    const rawLimit = target * 4
    let rawLinesSeen = 0
    const outNewestFirst = []
    while (pendingNewestFirst.length > 0 && outNewestFirst.length < target) {
      outNewestFirst.push(pendingNewestFirst.shift())
      rawLinesSeen += 1
    }
    while (pos > 0 && outNewestFirst.length < target && rawLinesSeen < rawLimit) {
      const toRead = Math.min(chunkSize, pos)
      pos -= toRead
      const buf = Buffer.allocUnsafe(toRead)
      const bytesRead = fs.readSync(fd, buf, 0, toRead, pos)
      if (bytesRead <= 0) break

      let end = bytesRead
      for (let i = bytesRead - 1; i >= 0; i--) {
        if (buf[i] !== 0x0a) continue
        const part = buf.subarray(i + 1, end)
        const { skipped, buf: lineBuf } = finalizeSegment(part)
        end = i
        if (skipped) {
          rawLinesSeen += 1
          continue
        }
        if (lineBuf) {
          rawLinesSeen += 1
          if (outNewestFirst.length < target) outNewestFirst.push(lineBuf)
          else pendingNewestFirst.push(lineBuf)
        }
      }
      if (end > 0) {
        const prefix = Buffer.from(buf.subarray(0, end))
        carryParts.push(prefix)
        carryBytes += prefix.length
      }
    }

    if (pos <= 0 && carryParts.length > 0) {
      const { buf: lineBuf } = finalizeSegment(Buffer.alloc(0))
      if (lineBuf) {
        rawLinesSeen += 1
        if (outNewestFirst.length < target) outNewestFirst.push(lineBuf)
        else pendingNewestFirst.push(lineBuf)
      }
    }

    // 探测是否还有更早的非空有效行，用于精确计算 hasMore
    if (pendingNewestFirst.length === 0 && pos > 0) {
      while (pos > 0 && pendingNewestFirst.length === 0) {
        const toRead = Math.min(chunkSize, pos)
        pos -= toRead
        const buf = Buffer.allocUnsafe(toRead)
        const bytesRead = fs.readSync(fd, buf, 0, toRead, pos)
        if (bytesRead <= 0) break
        let end = bytesRead
        for (let i = bytesRead - 1; i >= 0; i--) {
          if (buf[i] !== 0x0a) continue
          const part = buf.subarray(i + 1, end)
          const { buf: lineBuf } = finalizeSegment(part)
          end = i
          if (lineBuf) pendingNewestFirst.push(lineBuf)
        }
        if (end > 0) {
          const prefix = Buffer.from(buf.subarray(0, end))
          carryParts.push(prefix)
          carryBytes += prefix.length
        }
      }
      if (pos <= 0 && carryParts.length > 0) {
        const { buf: lineBuf } = finalizeSegment(Buffer.alloc(0))
        if (lineBuf) pendingNewestFirst.push(lineBuf)
      }
    }

    const lines = outNewestFirst.reverse().map(line => line.toString('utf8').replace(/^\uFEFF/, ''))
    const hasMore = pendingNewestFirst.length > 0 || pos > 0
    return { lines, rawLinesSeen, hasMore, fileSize }
  }

  return { readOlderBatch, close, fileSize }
}

function readJsonlPageLinesFromTail(filePath, page = 0, pageSize = 60) {
  const safePage = Math.max(0, Number(page) || 0)
  const safePageSize = Math.max(1, Math.min(1000, Number(pageSize) || 60))
  const newestToSkip = safePage * safePageSize
  const wanted = safePageSize + 1
  const maxLinesToRead = newestToSkip + wanted
  const chunkSize = 64 * 1024
  const linesNewestFirst = []
  let fd = null
  let fileSize = 0

  try {
    fd = fs.openSync(filePath, 'r')
    fileSize = fs.fstatSync(fd).size
    let pos = fileSize
    const carryParts = []

    while (pos > 0 && linesNewestFirst.length < maxLinesToRead) {
      const toRead = Math.min(chunkSize, pos)
      pos -= toRead
      const buf = Buffer.allocUnsafe(toRead)
      const bytesRead = fs.readSync(fd, buf, 0, toRead, pos)
      if (bytesRead <= 0) break

      let end = bytesRead
      for (let i = bytesRead - 1; i >= 0; i--) {
        if (buf[i] !== 0x0a) continue
        const part = buf.subarray(i + 1, end)
        if (!carryParts.length) {
          if (part.length > 0 && !isBlankCodexBuffer(part)) {
            linesNewestFirst.push(Buffer.from(part))
            if (linesNewestFirst.length >= maxLinesToRead) break
          }
        } else {
          const lineBuf = assembleCodexTailLineBuffer(part, carryParts)
          if (lineBuf.length > 0 && !isBlankCodexBuffer(lineBuf)) {
            linesNewestFirst.push(lineBuf)
            if (linesNewestFirst.length >= maxLinesToRead) break
          }
        }
        end = i
      }
      if (end > 0 && linesNewestFirst.length < maxLinesToRead) {
        carryParts.push(Buffer.from(buf.subarray(0, end)))
      }
    }

    if (carryParts.length > 0 && linesNewestFirst.length < maxLinesToRead) {
      const lineBuf = assembleCodexTailLineBuffer(Buffer.alloc(0), carryParts)
      if (lineBuf.length > 0 && !isBlankCodexBuffer(lineBuf)) {
        linesNewestFirst.push(lineBuf)
      }
    }

    const pageLinesNewestFirst = linesNewestFirst.slice(newestToSkip, newestToSkip + safePageSize)
    const hasMore = linesNewestFirst.length > newestToSkip + safePageSize
    return {
      lines: pageLinesNewestFirst.reverse().map(line => line.toString('utf8').replace(/^\uFEFF/, '')),
      hasMore,
      totalPages: hasMore ? safePage + 2 : safePage + 1,
      fileSize,
    }
  } finally {
    if (fd != null) {
      try { fs.closeSync(fd) } catch (_) {}
    }
  }
}

function extractLatestCodexLiveTurnMetricsFromJsonl(filePath, {
  model = '',
  turnStartedAt = 0,
  configuredContextWindow = 0,
  now = Date.now(),
} = {}) {
  if (!filePath || !fs.existsSync(filePath)) return null
  const startedAt = Number(turnStartedAt) || 0
  if (startedAt <= 0) return null
  const minTs = startedAt - 2000
  const lines = readJsonlTailLines(filePath, 120)
  let latest = null
  let startTotals = null
  for (const line of lines) {
    const row = safeJsonParse(line)
    if (!row || row.type !== 'event_msg' || row.payload?.type !== 'token_count') continue
    const ts = Date.parse(row.timestamp || '')
    if (!Number.isFinite(ts) || ts < minTs) continue
    const info = row.payload?.info || {}
    if (!startTotals) startTotals = inferCodexTurnStartTotalsFromTokenCountInfo(info)
    latest = { row, ts }
  }
  if (!latest) return null
  const metrics = buildCodexMetricsFromTokenCountPayload(latest.row.payload, {
    model,
    durationMs: Math.max(0, latest.ts - startedAt || now - startedAt),
    turnStartTotals: startTotals,
    configuredContextWindow,
  })
  if (!metrics || !hasMeaningfulCodexTurnMetrics(metrics)) return null
  return metrics
}

function collectSessionTailRiskSummary(filePath, maxLines = 80) {
  const lines = readJsonlTailLines(filePath, maxLines)
  let tailLargeOutputCount = 0
  let tailMaxOutputChars = 0

  for (const line of lines) {
    const row = safeJsonParse(line)
    if (!row) continue
    const output = String(
      row?.payload?.output
      || row?.output
      || row?.item?.aggregated_output
      || ''
    )
    if (output.length > 12000) tailLargeOutputCount += 1
    if (output.length > tailMaxOutputChars) tailMaxOutputChars = output.length
  }

  return {
    tailLargeOutputCount,
    tailMaxOutputChars,
  }
}

function toNonNegativeNumber(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

function pickCodexTurnTokenValue(lastValue, deltaValue, fallback = 0) {
  const direct = Number(lastValue)
  if (Number.isFinite(direct) && direct >= 0) return direct
  const delta = Number(deltaValue)
  if (Number.isFinite(delta) && delta >= 0) return delta
  return fallback
}

function normalizeCodexUsage(usage = {}) {
  if (!usage || typeof usage !== 'object') return null
  // Phase 1：委托给统一 normalizer
  const { normalizeCodexUsage: _norm } = require('./tokenMetrics/normalizer')
  const base = _norm(usage)
  const rawInputTokens = toNonNegativeNumber(usage.input_tokens)
  return {
    input_tokens: base.inputTokens,
    output_tokens: base.outputTokens,
    total_tokens: toNonNegativeNumber(usage.total_tokens),
    cache_read_input_tokens: base.cacheReadTokens,
    cache_creation_input_tokens: base.cacheCreationTokens,
    raw_input_tokens: rawInputTokens,
  }
}

function buildCodexPerTurnTokens(parsedMetrics, usage = null) {
  const normalizedUsage = normalizeCodexUsage(usage)
  const inputTokens = toNonNegativeNumber(
    parsedMetrics?.inputTokens,
    normalizedUsage?.input_tokens
  )
  const outputTokens = toNonNegativeNumber(
    parsedMetrics?.outputTokens,
    normalizedUsage?.output_tokens
  )
  const cacheReadTokens = toNonNegativeNumber(
    parsedMetrics?.cacheReadTokens,
    normalizedUsage?.cache_read_input_tokens
  )
  const cacheCreationTokens = toNonNegativeNumber(
    parsedMetrics?.cacheCreationTokens,
    normalizedUsage?.cache_creation_input_tokens
  )
  const durationMs = toNonNegativeNumber(parsedMetrics?.durationMs)
  if (inputTokens <= 0 && outputTokens <= 0 && cacheReadTokens <= 0 && cacheCreationTokens <= 0 && durationMs <= 0) {
    return null
  }
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    durationMs,
  }
}

function hasCodexUsageFields(usage = {}) {
  if (!usage || typeof usage !== 'object') return false
  return ['input_tokens', 'output_tokens', 'cached_input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'total_tokens']
    .some(key => Object.prototype.hasOwnProperty.call(usage, key))
}

function hasMeaningfulCodexTurnMetrics(metrics = null) {
  if (!metrics || typeof metrics !== 'object') return false
  return (
    toNonNegativeNumber(metrics.inputTokens) > 0 ||
    toNonNegativeNumber(metrics.outputTokens) > 0 ||
    toNonNegativeNumber(metrics.cacheReadTokens) > 0 ||
    toNonNegativeNumber(metrics.cacheCreationTokens) > 0
  )
}

function isCodexTerminalUsageCompatibleWithSessionTotals(usage = {}, turnStartTotals = {}) {
  if (!hasCodexUsageFields(usage) || !hasCodexUsageFields(turnStartTotals)) return false

  return (
    toNonNegativeNumber(usage.input_tokens) >= toNonNegativeNumber(turnStartTotals.input_tokens) &&
    toNonNegativeNumber(usage.output_tokens) >= toNonNegativeNumber(turnStartTotals.output_tokens) &&
    toNonNegativeNumber(usage.cache_read_input_tokens, usage.cached_input_tokens) >= toNonNegativeNumber(turnStartTotals.cache_read_input_tokens, turnStartTotals.cached_input_tokens) &&
    toNonNegativeNumber(usage.cache_creation_input_tokens) >= toNonNegativeNumber(turnStartTotals.cache_creation_input_tokens)
  )
}

function buildCodexFinalTurnMetricsFromTerminalUsage(terminalUsage = {}, {
  turnStartTotals = null,
  liveSnapshot = null,
  tokenCountSeen = false,
} = {}) {
  if (hasMeaningfulCodexTurnMetrics(liveSnapshot)) {
    return {
      authority: 'live-snapshot',
      inputTokens: undefined,
      outputTokens: undefined,
      cacheReadTokens: undefined,
      cacheCreationTokens: undefined,
    }
  }

  if (!hasCodexUsageFields(terminalUsage)) {
    return {
      authority: 'no-terminal-usage',
      inputTokens: undefined,
      outputTokens: undefined,
      cacheReadTokens: undefined,
      cacheCreationTokens: undefined,
    }
  }

  const hasTurnStartTotals = hasCodexUsageFields(turnStartTotals) && (
    toNonNegativeNumber(turnStartTotals.input_tokens) > 0 ||
    toNonNegativeNumber(turnStartTotals.output_tokens) > 0 ||
    toNonNegativeNumber(turnStartTotals.cached_input_tokens, turnStartTotals.cache_read_input_tokens) > 0 ||
    toNonNegativeNumber(turnStartTotals.cache_creation_input_tokens) > 0
  )

  if (tokenCountSeen && hasTurnStartTotals && isCodexTerminalUsageCompatibleWithSessionTotals(terminalUsage, turnStartTotals || {})) {
    return {
      authority: 'token-count-total-delta',
      ...buildCodexLiveTurnMetricsFromTotals(terminalUsage, turnStartTotals || {}, null),
    }
  }

  // Codex turn.completed.usage has been observed as session/context cumulative
  // data. Without a live snapshot or a reliable start total, keep it diagnostic
  // only; do not fabricate current-turn precision for StatusBar/footer.
  return {
    authority: hasTurnStartTotals ? 'ambiguous-session-total' : 'untrusted-terminal-usage',
    inputTokens: undefined,
    outputTokens: undefined,
    cacheReadTokens: undefined,
    cacheCreationTokens: undefined,
  }
}

function buildCodexLiveTurnMetricsFromTotals(totalUsage = {}, turnStartTotals = {}, fallbackLastUsage = null) {
  const normalizedTotal = normalizeCodexUsage(totalUsage) || {}
  const normalizedStart = normalizeCodexUsage(turnStartTotals) || {}
  const hasTotal = hasCodexUsageFields(totalUsage)
  const hasStart = hasCodexUsageFields(turnStartTotals)

  if (hasTotal && hasStart) {
    const rawTotalInput = toNonNegativeNumber(normalizedTotal.raw_input_tokens, normalizedTotal.input_tokens)
    const rawStartInput = toNonNegativeNumber(normalizedStart.raw_input_tokens, normalizedStart.input_tokens)
    const totalOutput = toNonNegativeNumber(normalizedTotal.output_tokens)
    const startOutput = toNonNegativeNumber(normalizedStart.output_tokens)
    const totalCacheRead = toNonNegativeNumber(normalizedTotal.cache_read_input_tokens)
    const startCacheRead = toNonNegativeNumber(normalizedStart.cache_read_input_tokens)
    const totalCacheCreation = toNonNegativeNumber(normalizedTotal.cache_creation_input_tokens)
    const startCacheCreation = toNonNegativeNumber(normalizedStart.cache_creation_input_tokens)

    const cacheReadTokens = Math.max(0, totalCacheRead - startCacheRead)
    const cacheCreationTokens = Math.max(0, totalCacheCreation - startCacheCreation)
    const rawInputTokens = Math.max(0, rawTotalInput - rawStartInput)
    const inputTokens = Math.max(0, rawInputTokens - cacheReadTokens) + cacheCreationTokens
    const outputTokens = Math.max(0, totalOutput - startOutput)

    return {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheCreationTokens,
    }
  }

  // Codex token_count carries both session cumulative totals and last request usage.
  // Without a reliable turn-start total, last_token_usage is only a degraded
  // latest-request fallback, not a full-turn aggregate.
  if (hasCodexUsageFields(fallbackLastUsage)) {
    const last = normalizeCodexUsage(fallbackLastUsage) || {}
    return {
      inputTokens: toNonNegativeNumber(last.input_tokens),
      outputTokens: toNonNegativeNumber(last.output_tokens),
      cacheReadTokens: toNonNegativeNumber(last.cache_read_input_tokens),
      cacheCreationTokens: toNonNegativeNumber(last.cache_creation_input_tokens),
    }
  }

  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }
}

function inferCodexTurnStartTotalsFromTokenCountInfo(info = {}) {
  const totalUsage = info?.total_token_usage || {}
  const lastUsage = info?.last_token_usage || {}
  if (!hasCodexUsageFields(totalUsage)) return null
  return {
    input_tokens: Math.max(0, toNonNegativeNumber(totalUsage.input_tokens) - toNonNegativeNumber(lastUsage.input_tokens)),
    output_tokens: Math.max(0, toNonNegativeNumber(totalUsage.output_tokens) - toNonNegativeNumber(lastUsage.output_tokens)),
    cached_input_tokens: Math.max(0, toNonNegativeNumber(totalUsage.cached_input_tokens) - toNonNegativeNumber(lastUsage.cached_input_tokens)),
    cache_creation_input_tokens: Math.max(0, toNonNegativeNumber(totalUsage.cache_creation_input_tokens) - toNonNegativeNumber(lastUsage.cache_creation_input_tokens)),
  }
}

function buildCodexMetricsFromTokenCountPayload(payload = {}, {
  model = '',
  durationMs = 0,
  gitBranch = '',
  gitChanges = 0,
  turnStartTotals = null,
  configuredContextWindow = 0,
} = {}) {
  const info = payload?.info || payload || {}
  const total = info.total_token_usage || {}
  const last = info.last_token_usage || {}
  const liveTurnMetrics = buildCodexLiveTurnMetricsFromTotals(total, turnStartTotals || {}, last)
  const inputTokens = toNonNegativeNumber(liveTurnMetrics.inputTokens)
  const outputTokens = toNonNegativeNumber(liveTurnMetrics.outputTokens)
  const cacheReadTokens = toNonNegativeNumber(liveTurnMetrics.cacheReadTokens)
  const cacheCreationTokens = toNonNegativeNumber(liveTurnMetrics.cacheCreationTokens)
  const contextUsage = pickCodexContextUsage(info, payload)
  const contextWindow = pickCodexContextWindow(
    info,
    payload,
    toPositiveNumber(configuredContextWindow, getCodexContextWindowForModel(model)),
  )
  if (inputTokens <= 0 && outputTokens <= 0 && cacheReadTokens <= 0 && cacheCreationTokens <= 0 && contextUsage <= 0) {
    return null
  }

  return {
    model: model || '',
    costUsd: estimateCodexCostUsd(inputTokens, outputTokens, cacheReadTokens),
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    contextUsage,
    contextWindow,
    contextSource: 'usage-estimate',
    durationMs,
    speedOutputPerSec: 0,
    gitBranch,
    gitChanges,
  }
}

// ==================== Codex 转录尾部 + 增量游标状态 ====================
//
// 状态登记（对齐 docs/token-metrics-contract.md §8.3 缓存六要素）：
//   owner   codexAgent
//   key     rollout 转录文件路径；签名 = size + mtimeMs
//   真值    官方 ~/.codex/sessions rollout JSONL（只追加）。文件变小，或大小不变但 mtime 变化 → 丢弃重建
//   内容    已处理字节偏移 offset + 最后一轮/上下文标量累加器；不保留任何转录行文本
//   并发    trackDedup(_codexTranscriptScans, filePath, promise, 0) 单飞排队
//   上限    最多 500 个文件，超限整体清空（下次访问从尾部重建）；回看上限 64 MB
const CODEX_TRANSCRIPT_STATE_LIMIT = 500
const CODEX_METRICS_LOOKBACK_BYTES = 64 * 1024 * 1024
const CODEX_NO_USER_LOOKBACK_BYTES = 8 * 1024 * 1024
const CODEX_SCAN_GUARD_ROUNDS = 8
const CODEX_METRIC_TOP_TYPES = new Set(['event_msg', 'turn_context', 'session_meta'])
const CODEX_METRIC_EVENT_TOKENS = ['"token_count"', '"user_message"', '"task_started"', '"task_complete"']
const CODEX_METRIC_ANY_TOKENS = ['"token_count"', '"user_message"', '"task_started"', '"task_complete"', '"turn_context"', '"session_meta"']

const _codexTranscriptStates = new Map() // filePath -> { size, mtimeMs, offset, sawLine, acc }
const _codexTranscriptScans = new Map()  // filePath -> Promise

function peekCodexTopLevelType(buf, s, e) {
  if (e - s < 1024) return null
  const limit = Math.min(e, s + 384)
  let i = s
  while (i < limit && buf[i] <= 0x20) i += 1
  if (i >= limit || buf[i] !== 0x7b) return null
  i += 1
  while (i < limit) {
    while (i < limit && (buf[i] <= 0x20 || buf[i] === 0x2c)) i += 1
    if (i >= limit || buf[i] !== 0x22) return null
    i += 1
    const keyStart = i
    let keyEscaped = false
    while (i < limit) {
      const b = buf[i]
      if (b === 0x5c) { keyEscaped = true; i += 2; continue }
      if (b === 0x22) break
      i += 1
    }
    if (i >= limit) return null
    const keyEnd = i
    i += 1
    while (i < limit && buf[i] <= 0x20) i += 1
    if (i >= limit || buf[i] !== 0x3a) return null
    i += 1
    while (i < limit && buf[i] <= 0x20) i += 1
    if (i >= limit) return null

    const isTypeKey = !keyEscaped
      && keyEnd - keyStart === 4
      && buf[keyStart] === 0x74
      && buf[keyStart + 1] === 0x79
      && buf[keyStart + 2] === 0x70
      && buf[keyStart + 3] === 0x65
    const valFirst = buf[i]
    if (isTypeKey) {
      if (valFirst !== 0x22) return null
      i += 1
      const valStart = i
      while (i < limit) {
        const b = buf[i]
        if (b === 0x5c) return null
        if (b === 0x22) return buf.toString('utf8', valStart, i)
        i += 1
      }
      return null
    }
    if (valFirst === 0x7b || valFirst === 0x5b) return null
    if (valFirst === 0x22) {
      i += 1
      while (i < limit) {
        const b = buf[i]
        if (b === 0x5c) { i += 2; continue }
        if (b === 0x22) { i += 1; break }
        i += 1
      }
    } else {
      while (i < limit) {
        const b = buf[i]
        if (b === 0x2c || b === 0x7d || b <= 0x20) break
        i += 1
      }
    }
  }
  return null
}

function isCodexMetricRowRange(buf, s, e) {
  const topType = peekCodexTopLevelType(buf, s, e)
  if (topType !== null) {
    if (!CODEX_METRIC_TOP_TYPES.has(topType)) return false
    if (topType === 'event_msg') {
      const headEnd = Math.min(e, s + 420)
      if (rangeHas(buf, s, headEnd, '"payload":{"type":"')) {
        return rangeHasAny(buf, s, headEnd, CODEX_METRIC_EVENT_TOKENS)
      }
      return rangeHasAny(buf, s, e, CODEX_METRIC_EVENT_TOKENS)
    }
    return true
  }
  return rangeHasAny(buf, s, e, CODEX_METRIC_ANY_TOKENS) || !rangeHas(buf, s, e, '"type":"')
}

function createCodexTranscriptMetricsAccumulator({ initialModel = '', initialCwd = '' } = {}) {
  const st = {
    fileModel: initialModel || '',
    fileCwd: initialCwd || '',
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    contextUsage: 0,
    contextWindow: 0,
    lastTurnDurationMs: 0,
    cumulativeInputTokens: 0,
    cumulativeOutputTokens: 0,
    cumulativeCacheReadTokens: 0,
    cumulativeCacheCreationTokens: 0,
    turnStartInputTokens: 0,
    turnStartOutputTokens: 0,
    turnStartCacheReadTokens: 0,
    turnStartCacheCreationTokens: 0,
    lastUserTs: null,
    prevCumulativeInput: 0,
    prevCumulativeOutput: 0,
    pendingInput: 0,
    pendingOutput: 0,
    pendingTokenTs: null,
    hasPendingTurn: false,
    turnSpeedOutputTokens: 0,
    turnSpeedDurationMs: 0,
  }

  function settleTurnSpeed() {
    if (!st.hasPendingTurn || !st.lastUserTs || !st.pendingTokenTs) return
    const interval = st.pendingTokenTs - st.lastUserTs
    if (interval > 0) {
      st.turnSpeedOutputTokens = Math.max(0, st.pendingOutput - st.prevCumulativeOutput)
      st.turnSpeedDurationMs = interval
    }
    st.prevCumulativeInput = st.pendingInput
    st.prevCumulativeOutput = st.pendingOutput
    st.lastUserTs = null
    st.pendingTokenTs = null
    st.hasPendingTurn = false
  }

  /** 用最后一轮起点之前最近一条 token_count 初始化累计基线（无需从第 0 字节正扫整份百兆文件） */
  function seedPriorTokenCount(row) {
    if (!row || row.type !== 'event_msg' || row.payload?.type !== 'token_count') return
    const info = row.payload.info || {}
    const total = info.total_token_usage || {}
    st.cumulativeInputTokens = toNonNegativeNumber(total.input_tokens, 0)
    st.cumulativeOutputTokens = toNonNegativeNumber(total.output_tokens, 0)
    st.cumulativeCacheReadTokens = toNonNegativeNumber(total.cached_input_tokens, 0)
    st.cumulativeCacheCreationTokens = toNonNegativeNumber(total.cache_creation_input_tokens, 0)
    st.turnStartInputTokens = st.cumulativeInputTokens
    st.turnStartOutputTokens = st.cumulativeOutputTokens
    st.turnStartCacheReadTokens = st.cumulativeCacheReadTokens
    st.turnStartCacheCreationTokens = st.cumulativeCacheCreationTokens
    st.prevCumulativeInput = st.cumulativeInputTokens
    st.prevCumulativeOutput = st.cumulativeOutputTokens
    st.contextUsage = pickCodexContextUsage(info, row.payload) || st.contextUsage
    st.contextWindow = pickCodexContextWindow(info, row.payload, st.contextWindow)
  }

  function pushParsed(row) {
    if (!row) return
    const parsedTs = Date.parse(row.timestamp || '')
    const ts = Number.isNaN(parsedTs) ? null : parsedTs

    if (row.type === 'event_msg' && row.payload?.type === 'task_started') {
      st.contextWindow = pickCodexContextWindow({}, row.payload, st.contextWindow)
      return
    }
    if (row.type === 'turn_context') {
      if (row.payload?.model && !st.fileModel) st.fileModel = row.payload.model
      if (row.payload?.cwd && !st.fileCwd) st.fileCwd = row.payload.cwd
      return
    }
    if (row.type === 'session_meta') {
      if (row.payload?.model && !st.fileModel) st.fileModel = row.payload.model
      if (row.payload?.cwd && !st.fileCwd) st.fileCwd = row.payload.cwd
      return
    }
    if (row.type === 'event_msg' && row.payload?.type === 'user_message') {
      settleTurnSpeed()
      st.lastUserTs = ts
      st.turnStartInputTokens = st.cumulativeInputTokens
      st.turnStartOutputTokens = st.cumulativeOutputTokens
      st.turnStartCacheReadTokens = st.cumulativeCacheReadTokens
      st.turnStartCacheCreationTokens = st.cumulativeCacheCreationTokens
      return
    }
    if (row.type === 'event_msg' && row.payload?.type === 'token_count') {
      const info = row.payload.info || {}
      const total = info.total_token_usage || {}
      const last = info.last_token_usage || {}
      const nextCumulativeInput = toNonNegativeNumber(total.input_tokens, st.cumulativeInputTokens)
      const nextCumulativeOutput = toNonNegativeNumber(total.output_tokens, st.cumulativeOutputTokens)
      const nextCumulativeCacheRead = toNonNegativeNumber(total.cached_input_tokens, st.cumulativeCacheReadTokens)
      const nextCumulativeCacheCreation = toNonNegativeNumber(total.cache_creation_input_tokens, st.cumulativeCacheCreationTokens)

      const hasTotal = hasCodexUsageFields(total)
      const rawTurnInput = hasTotal
        ? Math.max(0, nextCumulativeInput - st.turnStartInputTokens)
        : pickCodexTurnTokenValue(last.input_tokens, null, st.inputTokens)
      st.outputTokens = hasTotal
        ? Math.max(0, nextCumulativeOutput - st.turnStartOutputTokens)
        : pickCodexTurnTokenValue(last.output_tokens, null, st.outputTokens)
      st.cacheReadTokens = hasTotal
        ? Math.max(0, nextCumulativeCacheRead - st.turnStartCacheReadTokens)
        : pickCodexTurnTokenValue(last.cached_input_tokens, null, st.cacheReadTokens)
      st.cacheCreationTokens = hasTotal
        ? Math.max(0, nextCumulativeCacheCreation - st.turnStartCacheCreationTokens)
        : pickCodexTurnTokenValue(last.cache_creation_input_tokens, null, st.cacheCreationTokens)
      st.inputTokens = Math.max(0, rawTurnInput - st.cacheReadTokens) + st.cacheCreationTokens
      st.cumulativeInputTokens = nextCumulativeInput
      st.cumulativeOutputTokens = nextCumulativeOutput
      st.cumulativeCacheReadTokens = nextCumulativeCacheRead
      st.cumulativeCacheCreationTokens = nextCumulativeCacheCreation
      if (st.lastUserTs && ts) st.lastTurnDurationMs = Math.max(0, ts - st.lastUserTs)
      st.contextUsage = pickCodexContextUsage(info, row.payload) || st.contextUsage
      st.contextWindow = pickCodexContextWindow(info, row.payload, st.contextWindow)

      st.pendingInput = Number(total.input_tokens) || st.pendingInput || 0
      st.pendingOutput = Number(total.output_tokens) || st.pendingOutput || 0
      st.pendingTokenTs = ts || st.pendingTokenTs
      st.hasPendingTurn = true
    }
  }

  function snapshot({ overrideModel = '', fallbackCwd = '', configuredContextWindow = 0 } = {}) {
    const resolvedModel = overrideModel || st.fileModel || ''
    const resolvedCwd = fallbackCwd || st.fileCwd || ''
    const resolvedWindow = st.contextWindow
      || toPositiveNumber(configuredContextWindow, getCodexContextWindowForModel(resolvedModel))

    let speedOutTokens = st.turnSpeedOutputTokens
    let speedDurationMs = st.turnSpeedDurationMs
    if (st.hasPendingTurn && st.lastUserTs && st.pendingTokenTs && st.pendingTokenTs > st.lastUserTs) {
      speedOutTokens = Math.max(0, st.pendingOutput - st.prevCumulativeOutput)
      speedDurationMs = st.pendingTokenTs - st.lastUserTs
    }
    const speedSec = speedDurationMs / 1000

    return {
      cwd: resolvedCwd,
      result: {
        model: resolvedModel,
        costUsd: estimateCodexCostUsd(st.inputTokens, st.outputTokens, st.cacheReadTokens),
        inputTokens: st.inputTokens,
        outputTokens: st.outputTokens,
        cacheReadTokens: st.cacheReadTokens,
        cacheCreationTokens: st.cacheCreationTokens,
        contextUsage: st.contextUsage,
        contextWindow: resolvedWindow,
        contextSource: st.contextUsage > 0 ? 'system-context' : '',
        durationMs: st.lastTurnDurationMs,
        speedOutputPerSec: speedSec > 0 ? Math.round(speedOutTokens / speedSec) : 0,
      },
    }
  }

  return { st, seedPriorTokenCount, pushParsed, snapshot }
}

function statCodexTranscript(filePath) {
  try {
    const st = fs.statSync(filePath)
    return { size: st.size, mtimeMs: st.mtimeMs }
  } catch (_) {
    return null
  }
}

function codexTranscriptStateIsStale(state, sig) {
  return sig.size < state.offset || (sig.size === state.size && sig.mtimeMs !== state.mtimeMs)
}

/**
 * 反向尾部扫描定位：
 *   1) 最后一条 token_count 所属轮次的起点 user_message（turnStartOffset）；
 *   2) 该 user_message 之前最近的一条 token_count（priorTokenCountRow，提供精确累计基线）。
 * 最多回看 64 MB；命中即停（对 116 MB rollout 通常只需读尾部 256 KB ~ 1 MB）。
 */
async function findCodexLatestTurnRegion(filePath, fileSize) {
  let sawLatestTokenCount = false
  let latestTokenCountOffset = -1
  let latestTokenHasTotal = false
  let latestTaskStartedOffset = -1
  let latestContextUsage = 0
  let latestContextWindow = 0
  let latestModel = ''
  let latestCwd = ''
  let sawCurrentTurnTaskStarted = false
  let foundTurnStart = false
  let turnStartOffset = 0
  let priorTokenCountRow = null
  let sawAnyLine = false

  await scanRangesBackward(filePath, (buf, from, to, absFrom) => {
    const ranges = [...lineRanges(buf, from, to)]
    for (let i = ranges.length - 1; i >= 0; i -= 1) {
      const [s, e] = ranges[i]
      if (!sawAnyLine && !rangeIsBlank(buf, s, e)) sawAnyLine = true
      if (!isCodexMetricRowRange(buf, s, e)) continue
      const row = parseRange(buf, s, e)
      if (!row) continue

      if ((row.type === 'turn_context' || row.type === 'session_meta') && row.payload) {
        if (!latestModel && row.payload.model) latestModel = row.payload.model
        if (!latestCwd && row.payload.cwd) latestCwd = row.payload.cwd
        continue
      }
      if (row.type !== 'event_msg') continue

      const pType = row.payload?.type
      const rowOffset = absFrom + (s - from)
      if (pType === 'task_started') {
        if (!latestContextWindow) latestContextWindow = pickCodexContextWindow({}, row.payload, 0)
        if (sawLatestTokenCount && !foundTurnStart) {
          if (!sawCurrentTurnTaskStarted) {
            sawCurrentTurnTaskStarted = true
            latestTaskStartedOffset = rowOffset
          } else {
            // 已越过当前轮 task_started 又遇到上一轮 task_started 且无 user_message（codex exec 模式）
            return false
          }
        }
      } else if (pType === 'task_complete') {
        if (sawLatestTokenCount && !foundTurnStart && sawCurrentTurnTaskStarted) {
          // 已越过当前轮 task_started 又遇到上一轮 task_complete 且无 user_message（codex exec 模式）
          return false
        }
      } else if (pType === 'token_count') {
        const info = row.payload?.info || {}
        const totalUsage = info.total_token_usage || {}
        const lastUsage = info.last_token_usage || {}
        const hasTotal = hasCodexUsageFields(totalUsage)
        const hasUsage = hasTotal || hasCodexUsageFields(lastUsage)
        if (!latestContextUsage) latestContextUsage = pickCodexContextUsage(info, row.payload) || 0
        if (!latestContextWindow) latestContextWindow = pickCodexContextWindow(info, row.payload, 0)

        if (!foundTurnStart) {
          if (!sawLatestTokenCount) {
            if (hasUsage || latestTokenCountOffset < 0) {
              latestTokenCountOffset = rowOffset
              latestTokenHasTotal = hasTotal
            }
            if (hasUsage) sawLatestTokenCount = true
          } else if (sawCurrentTurnTaskStarted) {
            // 已越过当前轮 task_started 又遇到上一轮 token_count 且无 user_message（codex exec 模式）
            return false
          }
        } else if (hasUsage) {
          priorTokenCountRow = row
          return false
        }
      } else if (pType === 'user_message' && sawLatestTokenCount && !foundTurnStart) {
        foundTurnStart = true
        turnStartOffset = rowOffset
      }
    }

    if (!foundTurnStart && sawLatestTokenCount && latestTokenCountOffset >= 0) {
      if ((latestTokenCountOffset - absFrom) >= CODEX_NO_USER_LOOKBACK_BYTES) {
        return false
      }
    }
    return true
  }, { startOffset: Math.max(0, fileSize - CODEX_METRICS_LOOKBACK_BYTES) })

  if (!foundTurnStart) {
    if (latestTokenCountOffset >= 0) {
      turnStartOffset = latestTokenHasTotal
        ? latestTokenCountOffset
        : (latestTaskStartedOffset >= 0 ? latestTaskStartedOffset : Math.max(0, fileSize - 256 * 1024))
    } else {
      turnStartOffset = Math.max(0, fileSize - 256 * 1024)
    }
  }
  return {
    turnStartOffset,
    priorTokenCountRow,
    sawAnyLine,
    latestContextUsage,
    latestContextWindow,
    latestModel,
    latestCwd,
  }
}

function readCodexHeadModelAndCwd(filePath) {
  let headModel = ''
  let headCwd = ''
  let sawHeadLine = false
  const headLines = readJsonlHeadLines(filePath, 20)
  for (const line of headLines) {
    if (line.trim()) sawHeadLine = true
    const row = safeJsonParse(line)
    if (!row) continue
    if ((row.type === 'session_meta' || row.type === 'turn_context') && row.payload) {
      if (!headModel && row.payload.model) headModel = row.payload.model
      if (!headCwd && row.payload.cwd) headCwd = row.payload.cwd
    }
    if (headModel && headCwd) break
  }
  return { headModel, headCwd, sawHeadLine }
}

async function feedCodexTranscriptState(filePath, state, toOffset) {
  const scan = await scanRangesForward(filePath, state.offset, (buf, s, e) => {
    if (!state.sawLine) {
      if (rangeIsBlank(buf, s, e)) return
      state.sawLine = true
    }
    if (!isCodexMetricRowRange(buf, s, e)) return
    const row = parseRange(buf, s, e)
    if (row) state.acc.pushParsed(row)
  }, { toOffset })
  state.offset = scan.offset
  return scan
}

async function initCodexTranscriptState(filePath, state, sig) {
  try {
    const { headModel, headCwd, sawHeadLine } = readCodexHeadModelAndCwd(filePath)
    if (headModel) state.acc.st.fileModel = headModel
    if (headCwd) state.acc.st.fileCwd = headCwd
    if (sawHeadLine) state.sawLine = true

    const region = await findCodexLatestTurnRegion(filePath, sig.size)
    if (region.sawAnyLine) state.sawLine = true
    if (!state.acc.st.fileModel && region.latestModel) state.acc.st.fileModel = region.latestModel
    if (!state.acc.st.fileCwd && region.latestCwd) state.acc.st.fileCwd = region.latestCwd
    if (region.latestContextUsage > 0) state.acc.st.contextUsage = region.latestContextUsage
    if (region.latestContextWindow > 0) state.acc.st.contextWindow = region.latestContextWindow
    if (region.priorTokenCountRow) {
      state.acc.seedPriorTokenCount(region.priorTokenCountRow)
    }
    state.offset = region.turnStartOffset
    await feedCodexTranscriptState(filePath, state, sig.size)
    state.size = sig.size
    state.mtimeMs = sig.mtimeMs
  } catch (_) {
    if (_codexTranscriptStates.get(filePath) === state) _codexTranscriptStates.delete(filePath)
  }
}

async function appendCodexTranscriptState(filePath, state, sig) {
  try {
    await feedCodexTranscriptState(filePath, state, sig.size)
    state.size = sig.size
    state.mtimeMs = sig.mtimeMs
  } catch (_) {
    if (_codexTranscriptStates.get(filePath) === state) _codexTranscriptStates.delete(filePath)
  }
}

async function ensureCodexTranscriptState(filePath) {
  for (let round = 0; round < CODEX_SCAN_GUARD_ROUNDS; round += 1) {
    const sig = statCodexTranscript(filePath)
    if (!sig) {
      _codexTranscriptStates.delete(filePath)
      return null
    }
    let state = _codexTranscriptStates.get(filePath)
    if (state && codexTranscriptStateIsStale(state, sig)) {
      _codexTranscriptStates.delete(filePath)
      state = null
    }
    const pending = _codexTranscriptScans.get(filePath)
    if (pending) {
      try { await pending } catch (_) {}
      continue
    }
    if (!state) {
      if (_codexTranscriptStates.size >= CODEX_TRANSCRIPT_STATE_LIMIT) _codexTranscriptStates.clear()
      state = {
        size: sig.size,
        mtimeMs: sig.mtimeMs,
        offset: sig.size,
        sawLine: false,
        acc: createCodexTranscriptMetricsAccumulator(),
      }
      _codexTranscriptStates.set(filePath, state)
      await trackDedup(_codexTranscriptScans, filePath, initCodexTranscriptState(filePath, state, sig), 0)
      continue
    }
    const unchanged = sig.size === state.size && sig.mtimeMs === state.mtimeMs
    if (state.offset < sig.size && !unchanged) {
      await trackDedup(_codexTranscriptScans, filePath, appendCodexTranscriptState(filePath, state, sig), 0)
      continue
    }
    state.size = sig.size
    state.mtimeMs = sig.mtimeMs
    return state
  }
  return _codexTranscriptStates.get(filePath) || null
}

/** 从 Codex 会话 JSONL 文件解析完整指标：tokens、cost、duration、context（尾部反向定位 + 字节偏移增量游标） */
// P1-4：级联 async — getGitInfo 已异步化
// NOTE: Transcript/session aggregate helper only. Valid for history restore, diagnostics,
// and session context refresh. Its aggregate token totals must never be used as StatusBar
// current-turn `in/out/cache`; StatusBar must read TurnStore live/final snapshots.
async function getCodexSessionMetricsByFile(filePath, model = '', fallbackCwd = '', { forceGitRefresh = false, configuredContextWindow = 0 } = {}) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null
    // T177: 优先走 aggregate 缓存 — 文件未变时直接返回已聚合结果
    const cachedAggregate = getCachedMetricsAggregate(filePath)
    if (cachedAggregate !== null) {
      perfCount('codex-metrics.aggregate-cache-hit')
      const gitInfo = await getGitInfo(cachedAggregate.cwd || fallbackCwd || '', { forceRefresh: forceGitRefresh })
      const effectiveModel = model || cachedAggregate.result.model || ''
      const effectiveWindow = cachedAggregate.result.contextWindow
        || toPositiveNumber(configuredContextWindow, getCodexContextWindowForModel(effectiveModel))
      return {
        ...cachedAggregate.result,
        model: effectiveModel,
        contextWindow: effectiveWindow,
        gitBranch: gitInfo?.branch || '',
        gitChanges: gitInfo?.changes || 0,
      }
    }
    perfCount('codex-metrics.aggregate-cache-miss')

    const state = await ensureCodexTranscriptState(filePath)
    if (!state || !state.sawLine) return null

    const { cwd, result } = state.acc.snapshot({
      overrideModel: model,
      fallbackCwd,
      configuredContextWindow,
    })

    // T177: 缓存聚合结果（不含 git，存拷贝防止外部 mutate 污染缓存）
    try {
      _metricsAggregateCache.set(filePath, { cwd, result: { ...result } })
    } catch (_) { /* stat 失败不阻塞返回 */ }

    // git 状态独立获取（getGitInfo 自带 30s TTL cache，不与 JSONL aggregate 混用）
    const gitInfo = await getGitInfo(cwd, { forceRefresh: forceGitRefresh })

    return {
      ...result,
      gitBranch: gitInfo?.branch || '',
      gitChanges: gitInfo?.changes || 0,
    }
  } catch (_) {
    return null
  }
}

/** 通过 sessionId 获取指标（会匹配 cliSessionId 找到对应 JSONL 文件） */
// P1-4：级联 async — getCodexSessionMetricsByFile 已异步化
async function getCodexSessionMetrics(sessionId, model = '', fallbackCwd = '', options = {}) {
  const cliSessionId = cliSessionIds.get(sessionId) || sessionId
  if (!cliSessionId) return null
  const files = listCodexJsonlFilesCached()
  const matched = files.find(file => {
    const base = path.basename(file, '.jsonl')
    return base === cliSessionId || file.includes(cliSessionId)
  })
  if (!matched) return null
  const sessionCwd = codexSessions.get(sessionId)?.cwd || fallbackCwd || ''
  return await getCodexSessionMetricsByFile(matched, model, sessionCwd, {
    ...options,
    configuredContextWindow: toPositiveNumber(options.configuredContextWindow, codexSessions.get(sessionId)?.contextWindow),
  })
}

function extractSessionSummary(filePath) {
  try {
    const stat = fs.statSync(filePath)
    const key = `${filePath}:${stat.size}:${Math.trunc(stat.mtimeMs)}`
    const cached = codexSessionSummaryCache.get(filePath)
    if (cached?.key === key) {
      return cached.summary ? { ...cached.summary, historyLoadGuard: { ...(cached.summary.historyLoadGuard || {}) } } : null
    }
    const summary = extractCodexSessionSummary(filePath, collectSessionTailRiskSummary)
    codexSessionSummaryCache.set(filePath, { key, summary })
    return summary ? { ...summary, historyLoadGuard: { ...(summary.historyLoadGuard || {}) } } : null
  } catch (_) {
    return null
  }
}

/** 将 Codex agent item（reasoning/command_execution/file_change 等）转为前端 tool message */
/** 将 Codex stream item 转换为前端 ToolMessageCard 所需的消息对象 */
function buildToolMessageFromItem(item) {
  if (!item || !item.id) return null
  if (item.type === 'error' && isCodexNonFatalAdvisoryText(item.message)) return null

  const builders = {
    reasoning: () => ({
      role: 'tool', toolName: 'thinking', toolUseId: item.id,
      rawType: item.type,
      activityLabel: getToolActivityLabel('thinking'),
      status: 'done', text: item.text || '', expanded: false, newContent: '', diffLines: [],
    }),
    command_execution: () => ({
      role: 'tool', toolName: 'shell', toolUseId: item.id,
      rawType: item.type,
      activityLabel: getToolActivityLabel('shell'),
      status: item.status === 'failed' ? 'error' : 'done',
      filePath: '', bashCmd: item.command || '', bashCwd: '',
      bashOutput: item.aggregated_output || '', bashExitCode: item.exit_code,
      expanded: true, newContent: item.aggregated_output || '', diffLines: [],
      text: JSON.stringify({ command: item.command || '', status: item.status, exit_code: item.exit_code }, null, 2),
    }),
    file_change: () => {
      const changes = Array.isArray(item.changes) ? item.changes : []
      return {
        role: 'tool', toolName: 'file_change', toolUseId: item.id,
        rawType: item.type,
        activityLabel: getToolActivityLabel('file_change'),
        status: item.status === 'failed' ? 'error' : 'done',
        filePath: changes.map(c => c.path).filter(Boolean).join('\n'),
        expanded: true, newContent: '', diffLines: [],
        text: JSON.stringify({ changes, status: item.status }, null, 2),
      }
    },
    mcp_tool_call: () => ({
      role: 'tool', toolName: 'mcp_tool', toolUseId: item.id,
      rawType: item.type,
      activityLabel: getToolActivityLabel('mcp_tool'),
      status: item.status === 'failed' ? 'error' : 'done',
      expanded: true, newContent: '', diffLines: [],
      text: JSON.stringify(item.arguments || {}, null, 2),
      toolResultContent: item.result ? JSON.stringify(item.result, null, 2) : '',
      toolError: item.error?.message || '',
      serverName: item.server || '',
      mcpToolName: item.tool || '',
    }),
    web_search: () => ({
      role: 'tool', toolName: 'web_search', toolUseId: item.id,
      rawType: item.type,
      activityLabel: getToolActivityLabel('web_search'),
      status: 'done', expanded: false, newContent: '', diffLines: [],
      text: JSON.stringify({ query: item.query }, null, 2),
    }),
    todo_list: () => {
      const todoItems = (Array.isArray(item.items) ? item.items : []).map((t, i) => ({
        id: t?.id || `todo-${i}`, content: t?.content || t?.text || '',
        status: t?.status || (t?.completed ? 'completed' : 'pending'),
      }))
      return {
        role: 'tool', toolName: 'todo_list', toolUseId: item.id,
        rawType: item.type,
        activityLabel: getToolActivityLabel('todo_list'),
        status: 'done', expanded: false, newContent: '', diffLines: [],
        text: JSON.stringify({ todos: todoItems }, null, 2), todoItems,
      }
    },
    error: () => ({
      role: 'tool', toolName: 'error', toolUseId: item.id,
      rawType: item.type,
      activityLabel: getToolActivityLabel('error'),
      status: 'error', expanded: true, newContent: '', diffLines: [],
      text: item.message || '',
    }),
  }

  const build = builders[item.type]
  if (build) return build()
  console.warn('[codex] buildToolMessageFromItem: unknown item.type:', item.type, item)
  return null
}

/** 将 Anthropic 风格的 response_item(role=tool) 转为前端 tool message */
/** 将 Codex CLI 响应 payload 转换为前端 ToolMessageCard 所需的消息对象（历史恢复用） */
function buildToolMessageFromResponse(payload) {
  if (!payload) return null
  const content = payload.content
  let toolName = 'tool'
  let toolUseId = ''
  let status = 'done'
  let text = ''

  if (Array.isArray(content)) {
    for (const block of content) {
      if (block.type === 'tool_result') {
        toolName = block.tool_name || block.name || 'tool'
        toolUseId = block.tool_use_id || block.id || ''
        if (block.is_error) status = 'error'
      }
      if (block.type === 'text') text += block.text || ''
    }
  }

  if (!toolUseId) return null

  return {
    role: 'tool',
    toolName,
    rawType: payload.type || 'tool_result',
    activityLabel: getToolActivityLabel(toolName),
    toolUseId,
    status,
    text,
    expanded: false,
    newContent: '',
    diffLines: [],
  }
}

function buildMessageTextFromContent(content) {
  if (!Array.isArray(content)) return ''
  const textParts = content
    .filter(item => item?.type === 'input_text' || item?.type === 'output_text' || item?.type === 'text')
    .map(item => String(item.text || '').replace(/<image\s[^>]*>/g, '').replace(/<\/image>/g, ''))
    .join('\n')
    .trim()
  return textParts
}

function hasRenderableMessageContent(content) {
  if (!Array.isArray(content)) return false
  return content.some(item => {
    if (!item || typeof item !== 'object') return false
    if ((item.type === 'input_text' || item.type === 'output_text' || item.type === 'text') && String(item.text || '').trim()) return true
    if (item.type === 'image' && item.source) return true
    if (item.type === 'file' && item.source) return true
    return false
  })
}

function pushHistoryMessage(messages, seenMessages, message) {
  if (!message) return false
  const key = buildMessageDedupKey(message.role, message.text, message.content)
  const previous = messages[messages.length - 1]
  const previousKey = previous ? buildMessageDedupKey(previous.role, previous.text, previous.content) : ''
  if (previousKey === key || seenMessages.has(`${messages.length}:${key}`)) return false
  seenMessages.add(`${messages.length}:${key}`)
  messages.push(message)
  return true
}

function attachTurnTokensToLastAssistantMessage(messages, turnTokens) {
  if (!turnTokens || !Array.isArray(messages)) return
  const completedAt = toNonNegativeNumber(turnTokens.completedAt)
  const hasTokens = toNonNegativeNumber(turnTokens.inputTokens) > 0
    || toNonNegativeNumber(turnTokens.outputTokens) > 0
    || toNonNegativeNumber(turnTokens.cacheReadTokens) > 0
    || toNonNegativeNumber(turnTokens.cacheCreationTokens) > 0
    || toNonNegativeNumber(turnTokens.durationMs) > 0
    || completedAt >= 946684800000
  if (!hasTokens) return
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message?.role !== 'assistant') continue
    message._turnTokens = {
      inputTokens: toNonNegativeNumber(turnTokens.inputTokens),
      outputTokens: toNonNegativeNumber(turnTokens.outputTokens),
      cacheReadTokens: toNonNegativeNumber(turnTokens.cacheReadTokens),
      cacheCreationTokens: toNonNegativeNumber(turnTokens.cacheCreationTokens),
      durationMs: toNonNegativeNumber(turnTokens.durationMs),
      ...(completedAt >= 946684800000 ? { completedAt } : {}),
    }
    return
  }
}

function isWriteFunctionTool(name) {
  return isCodeXWriteToolName(name)
}

function isEditFunctionTool(name) {
  return isCodeXEditToolName(name)
}

function isReadFunctionTool(name) {
  return isCodeXReadToolName(name)
}

function buildFunctionCallPreviewState(toolName, args = {}) {
  const isWrite = isWriteFunctionTool(toolName)
  const isEdit = isEditFunctionTool(toolName)
  const isRead = isReadFunctionTool(toolName)

  const filePath = pickFirstStringValue(args.path, args.file_path, args.filename)
  const readContent = isRead ? pickFirstStringValue(args.content, args.file_content, args.output) : ''
  const newContent = isWrite
    ? pickFirstStringValue(args.content, args.new_content, args.file_content, args.new_string, args.new_str)
    : isEdit
      ? pickFirstStringValue(args.new_string, args.new_str, args.new_content, args.content)
      : ''
  const oldStr = isWrite
    ? pickFirstStringValue(args.old_string, args.old_str, args.old_content, args._oldContent)
    : isEdit
      ? pickFirstStringValue(args.old_string, args.old_str, args.old_content)
      : ''

  return {
    filePath,
    readContent,
    newContent,
    diffLines: [],
    _diffInput: (isWrite || isEdit)
      ? {
          oldStr,
          newStr: newContent,
        }
      : null,
  }
}

/**
 * 快速跳过历史恢复完全不消费的大体积行（如数十 MB 的 compacted / item_completed），
 * 兼容含 "ordinal"、"session_id" 等前置标量字段的真实 Codex CLI JSONL 行头，避免巨型 Buffer 拼接与 JSON.parse。
 */
const CODEX_HISTORY_CONSUMED_TOP_TYPES = new Set([
  'response_item',
  'event_msg',
  'turn_context',
  'session_meta',
  'agent_message',
])
const CODEX_HISTORY_SKIP_EVENT_PAYLOAD_TYPES = new Set([
  'item_completed',
  'item_started',
  'item_updated',
  'agent_reasoning',
  'reasoning',
  'agent_reasoning_delta',
  'agent_message_delta',
  'exec_command_output_delta',
  'turn_diff',
])

function readJsonHeadStringToken(str, startIdx) {
  const len = str.length
  if (startIdx >= len || str.charCodeAt(startIdx) !== 0x22) return null
  let i = startIdx + 1
  let hasEscape = false
  while (i < len) {
    const ch = str.charCodeAt(i)
    if (ch === 0x5c) {
      hasEscape = true
      i += 2
      continue
    }
    if (ch === 0x22) {
      const raw = str.slice(startIdx + 1, i)
      if (!hasEscape) return { value: raw, next: i + 1 }
      try {
        return { value: JSON.parse(`"${raw}"`), next: i + 1 }
      } catch (_) {
        return null
      }
    }
    i += 1
  }
  return null
}

function skipJsonHeadPrimitiveValue(str, startIdx) {
  const len = str.length
  if (startIdx >= len) return -1
  const first = str.charCodeAt(startIdx)
  if (first === 0x7b || first === 0x5b) return -1
  if (first === 0x22) {
    const tok = readJsonHeadStringToken(str, startIdx)
    return tok ? tok.next : -1
  }
  let i = startIdx
  while (i < len) {
    const ch = str.charCodeAt(i)
    if (ch === 0x2c || ch === 0x7d || ch <= 0x20) return i
    i += 1
  }
  return -1
}

const CODEX_HISTORY_FILE_CHANGE_ITEM_HEAD_RE = /"item"\s*:\s*\{[^}]{0,220}"type"\s*:\s*"FileChange"/
const MAX_CODEX_FILE_CHANGE_LINE_BYTES = 4 * 1024 * 1024

function shouldSkipCodexHistoryHeadString(head, totalByteLength = 0) {
  const len = head.length
  let i = 0
  if (len > 0 && head.charCodeAt(0) === 0xfeff) i += 1
  while (i < len && head.charCodeAt(i) <= 0x20) i += 1
  if (i >= len || head.charCodeAt(i) !== 0x7b) return false
  i += 1

  let topType = null
  while (i < len) {
    while (i < len && (head.charCodeAt(i) <= 0x20 || head.charCodeAt(i) === 0x2c)) i += 1
    if (i >= len || head.charCodeAt(i) === 0x7d) break
    const keyTok = readJsonHeadStringToken(head, i)
    if (!keyTok) return false
    i = keyTok.next
    while (i < len && head.charCodeAt(i) <= 0x20) i += 1
    if (i >= len || head.charCodeAt(i) !== 0x3a) return false
    i += 1
    while (i < len && head.charCodeAt(i) <= 0x20) i += 1
    if (i >= len) return false

    if (keyTok.value === 'type') {
      const valTok = readJsonHeadStringToken(head, i)
      if (!valTok) return false
      topType = valTok.value
      if (!CODEX_HISTORY_CONSUMED_TOP_TYPES.has(topType)) return true
      if (topType !== 'event_msg') return false
      i = valTok.next
      continue
    }

    if (keyTok.value === 'payload' && head.charCodeAt(i) === 0x7b) {
      if (topType !== 'event_msg') return false
      i += 1
      while (i < len) {
        while (i < len && (head.charCodeAt(i) <= 0x20 || head.charCodeAt(i) === 0x2c)) i += 1
        if (i >= len || head.charCodeAt(i) === 0x7d) return false
        const pKeyTok = readJsonHeadStringToken(head, i)
        if (!pKeyTok) return false
        i = pKeyTok.next
        while (i < len && head.charCodeAt(i) <= 0x20) i += 1
        if (i >= len || head.charCodeAt(i) !== 0x3a) return false
        i += 1
        while (i < len && head.charCodeAt(i) <= 0x20) i += 1
        if (i >= len) return false
        if (pKeyTok.value === 'type') {
          const pValTok = readJsonHeadStringToken(head, i)
          if (!pValTok) return false
          // Codex >=0.162 persists authoritative patch diffs inside
          // event_msg(item_completed, item.type="FileChange"). Preserve
          // bounded FileChange rows while still skipping large non-FileChange
          // item_completed rows (CommandExecution/Reasoning/AgentMessage).
          if (
            pValTok.value === 'item_completed'
            && (!totalByteLength || totalByteLength <= MAX_CODEX_FILE_CHANGE_LINE_BYTES)
            && CODEX_HISTORY_FILE_CHANGE_ITEM_HEAD_RE.test(head)
          ) {
            return false
          }
          return CODEX_HISTORY_SKIP_EVENT_PAYLOAD_TYPES.has(pValTok.value)
        }
        const nextIdx = skipJsonHeadPrimitiveValue(head, i)
        if (nextIdx < 0) return false
        i = nextIdx
      }
      return false
    }

    const nextIdx = skipJsonHeadPrimitiveValue(head, i)
    if (nextIdx < 0) return false
    i = nextIdx
  }
  return false
}

function shouldSkipCodexHistoryBuffer(headBuf, totalByteLength) {
  if (!headBuf || totalByteLength < 2048) return false
  const head = headBuf.subarray(0, Math.min(512, headBuf.length)).toString('utf8')
  return shouldSkipCodexHistoryHeadString(head, totalByteLength)
}

function shouldSkipCodexHistoryLine(line) {
  if (!line || line.length < 2048) return false
  return shouldSkipCodexHistoryHeadString(line.slice(0, 512), Buffer.byteLength(line, 'utf8'))
}

/**
 * Live `file_change` diff enrichment priority chain (non-blocking, bounded):
 *   1) Authoritative rollout `item_completed(FileChange)` / `patch_apply_end`
 *   2) In-memory pre-edit snapshot vs post-edit file incremental diff
 *   3) `git diff` / untracked text file preview as last-resort fallback
 */
async function enrichLiveFileChangeChanges(rawChanges, {
  isAuthoritativePatch = false,
  rolloutFileChangeReader = null,
  runSnapshotStore = null,
  cwd = '',
  fallbackPreviewGenerator = generateFileChangePreviewsAsync,
} = {}) {
  const list = Array.isArray(rawChanges) ? rawChanges : []
  if (!list.length || isAuthoritativePatch) return list

  const hasUnresolved = (changes) => changes.some(c => c && !c.unified_diff && !c._noDiffReason)
  if (!hasUnresolved(list)) return list

  let current = list
  // Priority 1: Codex rollout JSONL authoritative FileChange diff
  if (rolloutFileChangeReader) {
    try {
      const fromRollout = await rolloutFileChangeReader.matchChanges(current)
      if (Array.isArray(fromRollout) && fromRollout.length) {
        current = fromRollout
      }
    } catch (_) {}
  }
  if (!hasUnresolved(current)) return current

  // Priority 2: Pre-edit in-memory snapshot vs post-edit file incremental diff
  if (runSnapshotStore) {
    try {
      current = await runSnapshotStore.enrichChanges(current)
    } catch (_) {}
  }
  if (!hasUnresolved(current)) return current

  // Priority 3: git diff / new-file fallback for remaining unresolved entries
  if (typeof fallbackPreviewGenerator === 'function' && cwd) {
    try {
      current = await fallbackPreviewGenerator(current, cwd)
    } catch (_) {}
  }
  return current
}

/** 分页读取 Codex session JSONL 文件，用于历史恢复 */
function readSessionFileRange(filePath, page = 0, pageSize = 60) {
  try {
    const stopStat = perfStartIpc('codex.readRange.stat')
    if (!fs.existsSync(filePath)) {
      stopStat({ found: 0 })
      return { messages: [], hasMore: false, totalPages: 0 }
    }

    const safePage = Math.max(0, Number(page) || 0)
    const safePageSize = Math.max(1, Number(pageSize) || 60)
    const fileSize = fs.statSync(filePath).size
    stopStat({ found: 1, fileSizeKB: Math.round(fileSize / 1024) })

    if (safePage === 0) {
      const firstPageLineBudget = Math.max(240, safePageSize * 4)
      const maxFirstPageScans = 12
      const parsedRows = []
      let hasMoreLines = false
      const messages = []
      const seenMessages = new Set()
      let historyToolCollector = null
      let historyModel = ''
      let currentTurnId = ''
      let activeTurnTokens = null

      function appendHistoryToolAction(action) {
        const item = action?.kind === 'file_change' ? action.item : action.call
        const output = action?.kind === 'tool' ? action.output : ''
        const msg = buildHistoryToolMessage(item, output, { historyRestore: true })
        if (!msg) return
        if (action?.kind === 'tool' && item.type === 'function_call' && item.name !== 'shell_command') {
          let args = {}
          try { args = JSON.parse(item.arguments || '{}') } catch (_) {}
          Object.assign(msg, buildFunctionCallPreviewState(item.name, args))
        }
        messages.push(msg)
      }

      function resetHistoryToolCollector() {
        historyToolCollector = createHistoryToolCallCollector({ onAction: appendHistoryToolAction })
      }
      resetHistoryToolCollector()

      function ensureActiveTurnTokens(ts = null) {
        if (!activeTurnTokens) {
          activeTurnTokens = {
            startedAt: ts,
            completedAt: 0,
            startTotals: null,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            durationMs: 0,
          }
        } else if (!activeTurnTokens.startedAt && ts) {
          activeTurnTokens.startedAt = ts
        }
        return activeTurnTokens
      }

      function flushActiveTurnTokens() {
        if (!activeTurnTokens) return
        // Phase 4：activeTurnTokens 值已由 buildCodexLiveTurnMetricsFromTotals
        // 通过 normalizeCodexUsage 规范化，与 TurnStore 口径一致。
        attachTurnTokensToLastAssistantMessage(messages, activeTurnTokens)
        activeTurnTokens = null
      }

      function collectParsedRow(row) {
        if (!row) return
        const parsedTs = Date.parse(row.timestamp || '')
        const ts = Number.isFinite(parsedTs) ? parsedTs : null
        if (row.type === 'event_msg' && row.payload?.type === 'task_started') {
          historyToolCollector.flushCompleted()
          if (row.payload?.turn_id) currentTurnId = row.payload.turn_id
          flushActiveTurnTokens()
          activeTurnTokens = {
            startedAt: ts,
            completedAt: 0,
            startTotals: null,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            durationMs: 0,
          }
        }
        if (row.type === 'turn_context' && row.payload?.turn_id) currentTurnId = row.payload.turn_id
        if (row.type === 'turn_context' && row.payload?.model) historyModel = historyModel || row.payload.model
        if (row.type === 'session_meta' && row.payload?.model) historyModel = historyModel || row.payload.model

        if (row.type === 'event_msg' && row.payload?.type === 'user_message') {
          historyToolCollector.flushCompleted()
          flushActiveTurnTokens()
          activeTurnTokens = {
            startedAt: ts,
            completedAt: 0,
            startTotals: null,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            durationMs: 0,
          }
          return
        }

        if (row.type === 'event_msg' && row.payload?.type === 'token_count') {
          const totalUsage = row.payload?.info?.total_token_usage || {}
          const turn = ensureActiveTurnTokens(ts)
          if (ts && ts >= 946684800000) turn.completedAt = ts
          if (!turn.startTotals && hasCodexUsageFields(totalUsage)) {
            turn.startTotals = inferCodexTurnStartTotalsFromTokenCountInfo(row.payload?.info || {})
          }
          const metrics = buildCodexMetricsFromTokenCountPayload(row.payload, {
            model: historyModel,
            durationMs: activeTurnTokens?.startedAt && ts ? Math.max(0, ts - activeTurnTokens.startedAt) : 0,
            turnStartTotals: turn.startTotals,
          })
          if (metrics) {
            turn.inputTokens = toNonNegativeNumber(metrics.inputTokens, turn.inputTokens)
            turn.outputTokens = toNonNegativeNumber(metrics.outputTokens, turn.outputTokens)
            turn.cacheReadTokens = toNonNegativeNumber(metrics.cacheReadTokens, turn.cacheReadTokens)
            turn.cacheCreationTokens = toNonNegativeNumber(metrics.cacheCreationTokens, turn.cacheCreationTokens)
            turn.durationMs = toNonNegativeNumber(metrics.durationMs, turn.durationMs)
          }
          return
        }

        if (row.type === 'event_msg' && row.payload?.type === 'task_complete') {
          historyToolCollector.flushCompleted()
          const turn = ensureActiveTurnTokens(ts)
          if (ts && ts >= 946684800000) turn.completedAt = ts
          turn.durationMs = toNonNegativeNumber(row.payload?.duration_ms, turn.durationMs)
          if (!turn.durationMs && turn.startedAt && ts) {
            turn.durationMs = Math.max(0, ts - turn.startedAt)
          }
        }

        // user/assistant/system 消息只取 response_item（数据最完整，含图片等），
        // event_msg.user_message / agent_message 直接跳过避免重复
        if (row.type === 'response_item' && row.payload?.type === 'message') {
          const role = row.payload.role
          if (role === 'user' || role === 'assistant' || role === 'system') {
            historyToolCollector.flushCompleted()
            const text = buildMessageTextFromContent(row.payload.content)
            if (text || hasRenderableMessageContent(row.payload.content)) {
              // MindCraft 会话名标签已随消息落盘 transcript（标题元数据），
              // 历史读回时从展示层剥掉（text 与 content 块双剥）
              let displayText = text
              let displayContent = row.payload.content
              if (role === 'user' && extractMindcraftSessionName(text)) {
                displayText = text.replace(/<mindcraft_session_name>[\s\S]*?<\/mindcraft_session_name>\s*/, '').trim()
                if (Array.isArray(row.payload.content)) {
                  displayContent = row.payload.content.map(block => {
                    if (block && typeof block.text === 'string' && block.text.includes('<mindcraft_session_name')) {
                      return { ...block, text: block.text.replace(/<mindcraft_session_name>[\s\S]*?<\/mindcraft_session_name>\s*/, '').trim() }
                    }
                    return block
                  })
                }
              }
              pushHistoryMessage(messages, seenMessages, {
                role, text: displayText, content: displayContent,
                ...(role === 'assistant' && row.payload.phase ? { _codexPhase: row.payload.phase } : {}),
                ...(role === 'assistant' && row.payload.internal_chat_message_metadata_passthrough?.turn_id
                  ? { _codexTurnId: row.payload.internal_chat_message_metadata_passthrough.turn_id }
                  : {}),
              })
              if (role === 'assistant' && ts && ts >= 946684800000) {
                const turn = ensureActiveTurnTokens(ts)
                turn.completedAt = ts
                if (!turn.durationMs && turn.startedAt && ts >= turn.startedAt) {
                  turn.durationMs = Math.max(0, ts - turn.startedAt)
                }
              }
            }
          }
          return
        }

        // 元数据行（session_meta、turn_context 等），跳过
        if (row.type === 'turn_context' || row.type === 'session_meta') return

        // --- Codex tool calls (response_item level) ---
        const p = row.payload
        if (!p) return

        if (historyToolCollector.ingest(p)) return

        // --- Newer CLI event_msg types (silently skip or collect) ---

        // agent_message → 作为 assistant 消息收集（含 final_answer 最终回复）
        const agentMessage = extractCodexAssistantHistoryMessageFromJsonlRow(row)
        if (agentMessage) {
          historyToolCollector.flushCompleted()
          if (!agentMessage._codexTurnId && currentTurnId) agentMessage._codexTurnId = currentTurnId
          pushHistoryMessage(messages, seenMessages, agentMessage)
          return
        }

        // 以下类型只是元数据，跳过不警告
        if (p.type === 'reasoning' || p.type === 'agent_reasoning') {
          historyToolCollector.flushCompleted()
          return
        }
        if (p.type === 'task_complete' || p.type === 'task_started' || p.type === 'turn_context' ||
            p.type === 'token_count' || p.type === 'user_message') {
          return
        }

        // 未知 payload 类型兜底日志
        if (CODEX_DEBUG) console.warn('[codex] collectMessage: unhandled payload.type:', p.type)
      }
      const stopTail = perfStartIpc('codex.readRange.tailRead')
      let actualScans = 0
      let totalLinesRead = 0
      const cursor = createCodexBackwardTailLineCursor(filePath, 64 * 1024, {
        shouldSkipBuffer: shouldSkipCodexHistoryBuffer,
      })
      try {
        for (let scanPage = 0; scanPage < maxFirstPageScans; scanPage += 1) {
          actualScans = scanPage + 1
          const batch = cursor.readOlderBatch(firstPageLineBudget)
          hasMoreLines = batch.hasMore
          totalLinesRead += batch.rawLinesSeen || batch.lines.length
          if (batch.lines.length) {
            const batchParsed = []
            for (const line of batch.lines) {
              if (shouldSkipCodexHistoryLine(line)) continue
              const parsed = safeJsonParse(line)
              if (parsed) batchParsed.push(parsed)
            }
            if (batchParsed.length) parsedRows.unshift(...batchParsed)
          }
          messages.length = 0
          seenMessages.clear()
          resetHistoryToolCollector()
          historyModel = ''
          currentTurnId = ''
          activeTurnTokens = null
          for (const row of parsedRows) collectParsedRow(row)
          if (messages.length >= safePageSize || !hasMoreLines) break
        }
      } finally {
        cursor.close()
      }
      // tailRead 含 I/O + collectMessage（循环内交替），仅记录扫描次数和行数
      stopTail({ scanPages: actualScans, linesRead: totalLinesRead })
      // collect：循环后的消息收尾（flush + pending flush）
      const stopCollect = perfStartIpc('codex.readRange.collect')
      flushActiveTurnTokens()
      historyToolCollector.flushCompleted()

      stopCollect({ pendingFlushed: 0 })

      const stopProcess = perfStartIpc('codex.readRange.process')
      const collapsedMessages = collapseCodexAssistantPhases(messages)
      const sliced = collapsedMessages.slice(-safePageSize)
      const estimatedTotalPages = hasMoreLines ? actualScans + 1 : 1
      const result = {
        messages: sliced.map((message, index) => ({ id: index + 1, ...message })),
        hasMore: hasMoreLines || collapsedMessages.length > sliced.length,
        totalPages: Math.max(1, estimatedTotalPages, Math.ceil(collapsedMessages.length / safePageSize)),
      }
      stopProcess({ resultMessages: result.messages.length, resultHasMore: result.hasMore ? 1 : 0 })
      return result
    }

    const pageData = readJsonlPageLinesFromTail(filePath, safePage, safePageSize)
    if (!pageData.lines.length) return { messages: [], hasMore: false, totalPages: pageData.totalPages }

    const messages = []
    const seenMessages = new Set()
    let historyToolCollector = null
    let historyModel = ''
    let currentTurnId = ''
    let activeTurnTokens = null

    function appendHistoryToolAction(action) {
      const item = action?.kind === 'file_change' ? action.item : action.call
      const output = action?.kind === 'tool' ? action.output : ''
      const msg = buildHistoryToolMessage(item, output, { historyRestore: true })
      if (!msg) return
      if (action?.kind === 'tool' && item.type === 'function_call' && item.name !== 'shell_command') {
        let args = {}
        try { args = JSON.parse(item.arguments || '{}') } catch (_) {}
        Object.assign(msg, buildFunctionCallPreviewState(item.name, args))
      }
      messages.push(msg)
    }
    historyToolCollector = createHistoryToolCallCollector({ onAction: appendHistoryToolAction })

    function ensureActiveTurnTokens(ts = null) {
      if (!activeTurnTokens) {
        activeTurnTokens = {
          startedAt: ts,
          completedAt: 0,
          startTotals: null,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          durationMs: 0,
        }
      } else if (!activeTurnTokens.startedAt && ts) {
        activeTurnTokens.startedAt = ts
      }
      return activeTurnTokens
    }

    function flushActiveTurnTokens() {
      if (!activeTurnTokens) return
      attachTurnTokensToLastAssistantMessage(messages, activeTurnTokens)
      activeTurnTokens = null
    }
    function collectMessage(line) {
      if (!line.trim() || shouldSkipCodexHistoryLine(line)) return
      const row = safeJsonParse(line)
      if (!row) return
      const parsedTs = Date.parse(row.timestamp || '')
      const ts = Number.isFinite(parsedTs) ? parsedTs : null
      if (row.type === 'event_msg' && row.payload?.type === 'task_started') {
        historyToolCollector.flushCompleted()
        if (row.payload?.turn_id) currentTurnId = row.payload.turn_id
        flushActiveTurnTokens()
        activeTurnTokens = {
          startedAt: ts,
          completedAt: 0,
          startTotals: null,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          durationMs: 0,
        }
      }
      if (row.type === 'turn_context' && row.payload?.turn_id) currentTurnId = row.payload.turn_id
      if (row.type === 'turn_context' && row.payload?.model) historyModel = historyModel || row.payload.model
      if (row.type === 'session_meta' && row.payload?.model) historyModel = historyModel || row.payload.model

      if (row.type === 'event_msg' && row.payload?.type === 'user_message') {
        historyToolCollector.flushCompleted()
        flushActiveTurnTokens()
        activeTurnTokens = {
          startedAt: ts,
          completedAt: 0,
          startTotals: null,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          durationMs: 0,
        }
        return
      }

      if (row.type === 'event_msg' && row.payload?.type === 'token_count') {
        const totalUsage = row.payload?.info?.total_token_usage || {}
        const turn = ensureActiveTurnTokens(ts)
        if (ts && ts >= 946684800000) turn.completedAt = ts
        if (!turn.startTotals && hasCodexUsageFields(totalUsage)) {
          turn.startTotals = inferCodexTurnStartTotalsFromTokenCountInfo(row.payload?.info || {})
        }
        const metrics = buildCodexMetricsFromTokenCountPayload(row.payload, {
          model: historyModel,
          durationMs: activeTurnTokens?.startedAt && ts ? Math.max(0, ts - activeTurnTokens.startedAt) : 0,
          turnStartTotals: turn.startTotals,
        })
        if (metrics) {
          turn.inputTokens = toNonNegativeNumber(metrics.inputTokens, turn.inputTokens)
          turn.outputTokens = toNonNegativeNumber(metrics.outputTokens, turn.outputTokens)
          turn.cacheReadTokens = toNonNegativeNumber(metrics.cacheReadTokens, turn.cacheReadTokens)
          turn.cacheCreationTokens = toNonNegativeNumber(metrics.cacheCreationTokens, turn.cacheCreationTokens)
          turn.durationMs = toNonNegativeNumber(metrics.durationMs, turn.durationMs)
        }
        return
      }

      if (row.type === 'event_msg' && row.payload?.type === 'task_complete') {
        historyToolCollector.flushCompleted()
        const turn = ensureActiveTurnTokens(ts)
        if (ts && ts >= 946684800000) turn.completedAt = ts
        turn.durationMs = toNonNegativeNumber(row.payload?.duration_ms, turn.durationMs)
        if (!turn.durationMs && turn.startedAt && ts) {
          turn.durationMs = Math.max(0, ts - turn.startedAt)
        }
      }

      if (row.type === 'response_item' && row.payload?.type === 'message') {
        const role = row.payload.role
        if (role === 'user' || role === 'assistant' || role === 'system') {
          historyToolCollector.flushCompleted()
          const text = buildMessageTextFromContent(row.payload.content)
          if (text || hasRenderableMessageContent(row.payload.content)) {
            pushHistoryMessage(messages, seenMessages, {
              role, text, content: row.payload.content,
              ...(role === 'assistant' && row.payload.phase ? { _codexPhase: row.payload.phase } : {}),
              ...(role === 'assistant' && row.payload.internal_chat_message_metadata_passthrough?.turn_id
                ? { _codexTurnId: row.payload.internal_chat_message_metadata_passthrough.turn_id }
                : {}),
            })
            if (role === 'assistant' && ts && ts >= 946684800000) {
              const turn = ensureActiveTurnTokens(ts)
              turn.completedAt = ts
              if (!turn.durationMs && turn.startedAt && ts >= turn.startedAt) {
                turn.durationMs = Math.max(0, ts - turn.startedAt)
              }
            }
          }
        }
        return
      }

      // turn_context 行只是元数据（cwd、sandbox、model 等），跳过
      if (row.type === 'turn_context' || row.type === 'session_meta') return

      // --- Codex tool calls ---
      const p = row.payload
      if (!p) return

      if (historyToolCollector.ingest(p)) return

      // --- Newer CLI event_msg types (silently skip or collect) ---

      // agent_message → 作为 assistant 消息收集（含 final_answer 最终回复）
      const agentMessage = extractCodexAssistantHistoryMessageFromJsonlRow(row)
      if (agentMessage) {
        historyToolCollector.flushCompleted()
        if (!agentMessage._codexTurnId && currentTurnId) agentMessage._codexTurnId = currentTurnId
        pushHistoryMessage(messages, seenMessages, agentMessage)
        return
      }

      // 以下类型只是元数据，跳过不警告
      if (p.type === 'reasoning' || p.type === 'agent_reasoning') {
        historyToolCollector.flushCompleted()
        return
      }
      if (p.type === 'task_complete' || p.type === 'task_started' || p.type === 'turn_context' ||
          p.type === 'token_count' || p.type === 'user_message') {
        return
      }

      // 未知 payload 类型兜底日志
      if (CODEX_DEBUG) console.warn('[codex] collectMessage: unhandled payload.type:', p.type)
    }
    for (const line of pageData.lines) collectMessage(line)
    flushActiveTurnTokens()
    historyToolCollector.flushCompleted()

    const baseId = -((safePage + 1) * 100000)
    const collapsedMessages = collapseCodexAssistantPhases(messages)
    return {
      messages: collapsedMessages.map((message, index) => ({ id: baseId + index, ...message })),
      hasMore: pageData.hasMore,
      totalPages: pageData.totalPages,
    }
  } catch (_) {
    return { messages: [], hasMore: false, totalPages: 0 }
  }
}

/** 按工作目录列出所有 Codex 会话历史 */
async function listSessionsByCwd(targetCwd) {
  const stop = perfStartIpc('codex-list-sessions-by-cwd')
  const normalizedTarget = normalizeFsPath(targetCwd)

  // T201: get SQLite db for session identity/runtime reads & writes
  let db = null
  try {
    const { getDb } = require('./db')
    const { getMindCraftUserDataDir } = require('./userDataPath')
    db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) })
  } catch (_) {}
  const canonicalBindingByChatKey = new Map()
  const getCanonicalBinding = (record) => {
    const chatKey = record?.chatKey || ''
    if (!chatKey || !db) return null
    if (!canonicalBindingByChatKey.has(chatKey)) {
      canonicalBindingByChatKey.set(chatKey, getOwnedProviderBinding(db, chatKey))
    }
    return canonicalBindingByChatKey.get(chatKey)
  }

  // T178: scan cache — 用 tree signature 检测文件变更
  const sigStop = perfStartIpc('codex-scan-signature')
  const treeSignature = getCodexSessionsTreeSignature(SESSIONS_DIR)
  sigStop()
  const cached = _codexScanByCwdCache.get(normalizedTarget)
  if (cached?.treeSignature === treeSignature) {
    // T179-P1 / T201: cache hit — lookup SQLite record, merge-only
    const attachStop = perfStartIpc('codex-scan-attach')
    const sessions = []
    for (const raw of cached.rawSummaries) {
      let record = db ? findByProviderScan(db, 'codex', { cliSessionId: raw.cliSessionId || raw.id, filePath: raw.filePath }) : null
      if (!record && db) {
        record = ensureFromProviderScan(db, 'codex', raw, { cwd: targetCwd })
      }
      if (!shouldIncludeCodexScanSummary(record, raw, getCanonicalBinding(record))) continue
      const attached = mergeRegistryFields('codex', raw, record)
      if (attached) sessions.push(attached)
    }
    const result = sessions.sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')))
    attachStop({ sessions: result.length, cacheHit: 1 })
    stop({ cacheHit: 1, sessions: result.length })
    return result
  }

  const rawStop = perfStartIpc('codex-scan-raw')
  const files = listCodexJsonlFilesCached(treeSignature)
  rawStop({ files: files.length })
  const attachStop = perfStartIpc('codex-scan-attach')
  const rawSummaries = []
  const sessions = []
  let processedFiles = 0

  for (const file of files) {
    const summary = extractSessionSummary(file)
    if (summary && normalizeFsPath(summary.cwd) === normalizedTarget) {
      rawSummaries.push(summary)
      // T201: ensure session record in SQLite, merge registry fields
      const record = db ? ensureFromProviderScan(db, 'codex', summary, { cwd: targetCwd }) : null
      if (shouldIncludeCodexScanSummary(record, summary, getCanonicalBinding(record))) {
        const attached = mergeRegistryFields('codex', summary, record)
        if (attached) sessions.push(attached)
      }
    }
    processedFiles += 1
    // 每个文件仍有同步 head/tail I/O；小批量让出事件循环，避免 190+ rollout
    // 冷扫描期间历史、active-runs 和其他 IPC 全部排在整个循环之后。
    if (processedFiles % 4 === 0) await new Promise(resolve => setImmediate(resolve))
  }

  const result = sessions.sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')))
  attachStop({ sessions: result.length, cacheHit: 0 })
  _codexScanByCwdCache.set(normalizedTarget, { treeSignature, rawSummaries })
  stop({ cacheHit: 0, sessions: result.length })
  return result
}

const codexSessions = new Map()
const cliSessionIds = new Map()
const sessionFingerprints = new Map()
const slowNoticeSent = new Set()
const codexMetricsPollers = new Map() // sessionId -> { interval, startTime }

function listActiveCodexRuns(sessions = codexSessions, cliIds = cliSessionIds) {
  const active = []
  for (const [chatKey, session] of sessions) {
    if (!chatKey || !session || session.streamClosed) continue
    active.push({
      chatKey,
      runId: session.runId || '',
      cliSessionId: session.thread?.id || cliIds.get(chatKey) || '',
      startedAt: Number(session.startTime) || 0,
    })
  }
  return active
}

function stopCodexMetricsPoller(sessionId, runId = null) {
  const poller = codexMetricsPollers.get(sessionId)
  if (!poller) return false
  if (runId && poller.runId && poller.runId !== runId) return false
  clearInterval(poller.interval)
  codexMetricsPollers.delete(sessionId)
  return true
}

function startCodexMetricsPoller(sessionId, poller) {
  stopCodexMetricsPoller(sessionId)
  codexMetricsPollers.set(sessionId, poller)
}
let codexSessionRunSeq = 0

function nextCodexSessionRunId() {
  codexSessionRunSeq += 1
  return `codex-run-${codexSessionRunSeq}`
}

function isCodexSessionRunTerminal(existing) {
  return Boolean(existing?.doneSent || existing?.resultReceived)
}

function markCodexSessionDoneSent(session) {
  if (!session) return
  session.doneSent = true
}

function codexEventHasErrorType(value, targetType) {
  const expected = String(targetType || '').trim()
  if (!expected) return false
  const seen = new Set()
  function visit(node) {
    if (!node || typeof node !== 'object') return false
    if (seen.has(node)) return false
    seen.add(node)
    if (String(node.type || '') === expected) return true
    if (String(node.code || '') === expected) return true
    if (String(node.error?.type || '') === expected) return true
    if (String(node.error?.code || '') === expected) return true
    for (const child of Object.values(node)) {
      if (child && typeof child === 'object' && visit(child)) return true
    }
    return false
  }
  return visit(value)
}

function isEmptyUpstreamCodexFailure(ev) {
  return codexEventHasErrorType(ev, 'empty_upstream_response')
}

function detachCodexResumeMapping({ sessionId, cliSessionId, filePath } = {}) {
  const sid = String(sessionId || '').trim()
  const cliId = String(cliSessionId || '').trim()
  if (sid) cliSessionIds.delete(sid)
  try {
    detachSessionProviderBinding({
      agent: 'codex',
      chatKey: sid || undefined,
      cliSessionId: cliId || undefined,
      filePath: filePath || undefined,
    })
  } catch (e) {
    console.warn('[codex] failed to detach resume mapping:', e?.message || e)
  }
}

function deleteCodexSessionRunIfCurrent(sessions, sessionId, runId) {
  const current = sessions.get(sessionId)
  if (current?.runId !== runId) return false
  sessions.delete(sessionId)
  return true
}

function shouldEmitCodexSessionTerminalSignals(sessions, sessionId, runId) {
  return sessions.get(sessionId)?.runId === runId
}

async function waitForCodexSessionRunToClose(existing, timeoutMs = 0) {
  if (!existing) return true
  if (existing.streamClosed) return true
  if (!existing.completionPromise || timeoutMs <= 0) return existing.streamClosed === true

  let timeoutId = null
  try {
    await Promise.race([
      existing.completionPromise.catch(() => {}),
      new Promise((resolve) => {
        timeoutId = setTimeout(resolve, timeoutMs)
      }),
    ])
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
  }
  return existing.streamClosed === true
}

function findCodexSessionForSlashCommands(sessions, cliSessionMap, sessionId) {
  if (!sessionId) return null
  const direct = sessions.get(sessionId)
  if (direct) return direct
  for (const [sid, session] of sessions.entries()) {
    if (!session) continue
    if (session?.thread?.id === sessionId) return session
    if (cliSessionMap.get(sid) === sessionId) return session
  }
  return null
}

function finalizeCodexSessionDoneState({ resultReceived, doneReason }) {
  if (!resultReceived && doneReason === 'completed') {
    return { doneReason: 'failed', shouldSendSilentFailureMessage: true }
  }
  return { doneReason, shouldSendSilentFailureMessage: false }
}

function closeCodexSessionRun(session, {
  resultReceived = session?.resultReceived,
  doneSent = session?.doneSent,
} = {}) {
  if (!session) return
  if (session.__turnTimeout) {
    clearTimeout(session.__turnTimeout)
    session.__turnTimeout = null
  }
  if (session.__bootWatch) {
    clearTimeout(session.__bootWatch)
    session.__bootWatch = null
  }
  session.resultReceived = Boolean(resultReceived)
  session.doneSent = Boolean(doneSent)
  markCodexTransportClosed(session)
  try { session.resolveCompletion?.() } catch (_) {}
}

// 删除会话等场景下回收运行中的 run（对齐 claude DELETE_SESSION_FILE 的清理）：
// abort + taskkill root + 毁 stdout 读端。codex 的 shell 孙进程（bash/gcc 等
// 后台命令）可能继承 stdout 写端，不毁读端则 for-await 永远等不到 EOF，
// 迭代器/finally/session 条目永久残留，进程树也变孤儿常驻。
function abortActiveCodexRun(chatKey) {
  if (!chatKey) return false
  const active = codexSessions.get(chatKey)
  if (!active || active.abortRequested) return false
  active.abortRequested = true
  try { active.abortController?.abort?.() } catch (_) {}
  try { active.thread?.cancel?.() } catch (_) {}
  try { active.thread?.forceCloseAfterTerminal?.() } catch (_) {}
  return true
}

function resetCodexRuntime() {
  for (const [, poller] of codexMetricsPollers.entries()) {
    clearInterval(poller.interval)
  }
  codexMetricsPollers.clear()
  for (const [, s] of codexSessions.entries()) {
    try { s.abortController?.abort?.() } catch (_) {}
    codexSessions.delete(s.sessionId)
  }
  cliSessionIds.clear()
  sessionFingerprints.clear()
  slowNoticeSent.clear()
  clearAllStores()
}

function bindCodexThreadIdentity(cliIds, sessionId, threadId) {
  const nextId = String(threadId || '').trim()
  if (!sessionId || !nextId) return { changed: false, previousId: '', threadId: nextId }
  const previousId = cliIds.get(sessionId) || ''
  cliIds.set(sessionId, nextId)
  return { changed: previousId !== nextId, previousId, threadId: nextId }
}

function canRegisterCodexResumeBinding(record, sessionId, cliSessionId) {
  const provider = record?.provider || null
  return Boolean(
    record?.chatKey === sessionId &&
    provider?.cliSessionId === cliSessionId &&
    isOwnedProviderBinding(provider)
  )
}

function isCodexResumeIdentityMismatch(previousCliSessionId, nextCliSessionId) {
  return Boolean(
    previousCliSessionId &&
    nextCliSessionId &&
    previousCliSessionId !== nextCliSessionId
  )
}

function shouldIncludeCodexScanSummary(record, summary, canonicalBinding) {
  if (!record?.chatKey || !canonicalBinding?.cliSessionId) return true
  const scannedThreadId = String(summary?.cliSessionId || summary?.id || '')
  return scannedThreadId === canonicalBinding.cliSessionId
}

/** Register Codex external-CLI IPC handlers (query/abort/history/settings). */
function buildCodexSessionFingerprint({ model, baseURL, apiFormat, reasoningEffort } = {}) {
  return JSON.stringify({
    model: String(model || '').trim(),
    baseURL: String(baseURL || '').trim(),
    apiFormat: String(apiFormat || '').trim() || 'responses',
    reasoningEffort: normalizeCodexReasoningEffort(reasoningEffort),
  })
}

function shouldResumeCodexSession({ previousCliId } = {}) {
  // P0: 只要存在旧 threadId 就尝试 resume，不再因 fingerprint 变化阻断
  // The public CLI resume command accepts the current run options.
  return Boolean(String(previousCliId || '').trim())
}

function setupCodexCliHandlers({ onWorkspaceOpened } = {}) {
  // GET_API_CONFIG 首屏只读已解析配置；CLI 版本由独立后台 IPC 填充。
  let lastCodexCliVersion = ''
  // 会话编排：handler 具名化，ipcMain.handle 与程序化入口
  // （runCodexAgentQueryProgrammatic）共用同一实现。_orchestration 仅由编排
  // 注入：{ by: <指挥会话 chatKey> }，用于断环（该 turn 的 MCP 工具集只读）。
  async function handleCodexAgentQuery(event, { prompt, images, cwd, sessionId, sessionName, networkAccessEnabled, webSearchMode, additionalDirectories, sandboxMode: frontendSandbox, model: modelOverride, reasoningEffort: reasoningEffortOverride, effort: effortOverride, _orchestration }) {
    // MindCraft 会话名随消息落盘到官方 transcript（消息内容的一部分，不写
    // 官方目录之外的文件）：标题提取最优先读它（UI 命名 > 首条消息兜底），
    // 用户改名后下一轮即生效。编排/程序化路径不带 sessionName，不拼装。
    // 幂等：先剥掉开头的旧标签（排队 flush 重放等场景）再重拼最新名。
    if (prompt) {
      const stripped = String(prompt).replace(/^<mindcraft_session_name>[\s\S]*?<\/mindcraft_session_name>\s*/, '')
      prompt = sessionName ? (wrapMindcraftSessionName(sessionName) + stripped) : stripped
    }
    const { runtime, modelSlots, activeProvider } = await readCodexRequestRuntimeWithModelSlots()
    // 请求前自愈：保证 config.toml 与 SQLite 激活渠道一致（旧版激活未同步的脏文件）。
    if (activeProvider) syncCodexProviderConfig(activeProvider)
    if (CODEX_DEBUG) console.log('[codex-diag] readRuntimeConfig:', {
      hasApiKey: !!runtime.apiKey,
      baseURL: runtime.baseURL,
      model: runtime.model,
      reasoningEffort: runtime.reasoningEffort,
      apiFormat: runtime.apiFormat,
      cwd: path.resolve(cwd || process.cwd()),
    })
    const apiKey = runtime.apiKey || ''
    const baseURL = runtime.baseURL || ''
    // 1.5.0 单会话持久化回读（SQLite sessions.runtime，绝不写 ~/.codex）：
    // 编排/续聊未显式传 model/reasoningEffort 时，沿用该会话上次落盘的模型与思考强度。
    let persistedRuntime = null
    const explicitEffortOverride = String(reasoningEffortOverride || effortOverride || '').trim()
    if (sessionId && (!String(modelOverride || '').trim() || !explicitEffortOverride)) {
      try {
        const db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) })
        if (db) {
          const boundCliId = cliSessionIds.get(sessionId) || ''
          const rec = getSession(db, sessionId, { registryFallback: false })
            || (boundCliId ? findByProviderScan(db, 'codex', { cliSessionId: boundCliId }) : null)
          if (rec?.runtime && typeof rec.runtime === 'object') persistedRuntime = rec.runtime
        }
      } catch (_) {}
    }
    if (!String(modelOverride || '').trim() && persistedRuntime?.model) {
      modelOverride = String(persistedRuntime.model).trim()
    }
    // beta.51 模型归属校验：会话记录的模型可能属于切换前的 provider（切 provider
    // 时不改写历史会话）——带着它请求新 provider 就是"模型不能调用"。不在激活
    // provider 候选集内则回落到激活 provider 的主模型；规则与渲染端激活对齐共用
    // shared/providerModelGuard。无激活 provider 时无从判断，保持原值。
    const resolvedModel = resolveCodexSessionModel({
      requestedModel: modelOverride,
      activeModel: modelSlots?.model || '',
      alternativeModels: modelSlots?.alternativeModels || [],
      activeModels: modelSlots?.models || [],
      runtimeModel: runtime.model || '',
    })
    const model = resolvedModel.model
    if (resolvedModel.remapped) {
      // 取证：只记模型名（不含任何凭据）
      logRunLifecycleEvent('codex:model-remapped', {
        sessionId,
        from: resolvedModel.previousModel,
        to: model,
      })
    }
    let reasoningEffort = String(explicitEffortOverride || persistedRuntime?.reasoningEffort || runtime.reasoningEffort || '').trim()
    const contextWindow = normalizeCodexContextWindow(runtime.contextWindow)
    const autoCompactWindow = readConfiguredCodexAutoCompactWindow()
    const apiFormat = String(runtime.apiFormat || '').trim() || 'responses'
    const configuredDefaultSandbox = (() => {
      try {
        const { getCodexDefault } = require('./settingsFacade')
        const val = getCodexDefault('sandboxMode')
        if (val === 'read-only' || val === 'read_only') return 'read-only'
        if (val) return 'danger-full-access'
      } catch (_) {}
      return readSandboxMode() === 'read-only' ? 'read-only' : 'danger-full-access'
    })()
    const sandboxMode = frontendSandbox
      ? (frontendSandbox === 'read-only' ? 'read-only' : 'danger-full-access')
      : configuredDefaultSandbox
    const resolvedCwd = path.resolve(cwd || process.cwd())

    console.log('[codex] session launch:', {
      sessionId,
      cwd: resolvedCwd,
      sandboxMode,
    })

    // 前端已通过排队机制（_queuedInput）阻止运行中发送，正常情况下不应命中此分支。
    // 若因时序竞态命中，统一 abort 旧 session 后走新建路径，避免 fire-and-forget IIFE
    // 导致的"双 finally / 事件丢失 / 无 done 通知"问题（B027）。
    const existing = codexSessions.get(sessionId)
    if (existing && !canStartCodexSessionRun(existing)) {
      if (!isCodexSessionRunTerminal(existing)) {
        console.warn('[codex] duplicate query ignored: session already running. sessionId=', sessionId, 'runId=', existing?.runId || '')
        return { accepted: false, reason: 'session_already_running' }
      }
      console.warn('[codex] waiting for previous terminal session to close before starting next run. sessionId=', sessionId, 'runId=', existing?.runId || '')
      let closed = await waitForCodexSessionRunToClose(existing, 2500)
      if (!closed) {
        console.warn('[codex] terminal session did not close in time, aborting before restart. sessionId=', sessionId, 'runId=', existing?.runId || '')
        try { existing.abortController?.abort?.() } catch (_) {}
        closed = await waitForCodexSessionRunToClose(existing, 750)
      }
    }
    const settledExisting = codexSessions.get(sessionId)
    if (settledExisting && !canStartCodexSessionRun(settledExisting)) {
      console.warn('[codex] duplicate query ignored after close wait: session still running. sessionId=', sessionId, 'runId=', settledExisting?.runId || '')
      return { accepted: false, reason: 'session_close_timeout' }
    }
    let previousCliId = cliSessionIds.get(sessionId) || ''
    if (!previousCliId) {
      try {
        const db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) })
        const binding = getOwnedProviderBinding(db, sessionId)
        if (binding?.cliSessionId) {
          previousCliId = binding.cliSessionId
          cliSessionIds.set(sessionId, previousCliId)
        }
      } catch (_) {}
    }
    const runId = nextCodexSessionRunId()
    if (settledExisting && settledExisting.thread) {
      console.warn('[codex] query collision: session already running, aborting old and starting new. sessionId=', sessionId)
      try { settledExisting.abortController?.abort?.() } catch (_) {}
      // 清除旧 poller
      stopCodexMetricsPoller(sessionId)
      // 立即清除旧 turnTimeout，防止旧 IIFE 的 finally 延迟清除导致二次超时消息
      if (settledExisting.__turnTimeout) { clearTimeout(settledExisting.__turnTimeout); settledExisting.__turnTimeout = null }
      if (settledExisting.__bootWatch) { clearTimeout(settledExisting.__bootWatch); settledExisting.__bootWatch = null }
      codexSessions.delete(sessionId)
    }

    return new Promise((resolve) => {
      const nextFingerprint = buildCodexSessionFingerprint({
        model,
        baseURL,
        apiFormat,
        reasoningEffort,
      })
      // P0: 不再因 fingerprint 变化阻断 resume，始终尝试恢复旧 thread
      const prevCliId = previousCliId || ''
      const abortController = new AbortController()
      let resolveCompletion = () => {}
      const completionPromise = new Promise((completionResolve) => {
        resolveCompletion = completionResolve
      })
      let gotAnyMessage = false
      let resultReceived = false
      // Keep shared diagnostic field names stable across provider adapters.
      const liveSampleCounts = { sdkLiveCount: 0, jsonlPollCount: 0, tokenCountCount: 0, sdkResultCount: 0, sawLiveTurnTokens: false, sawFinalTurnTokens: false }
      let exitCode = 0
      let doneReason = 'completed'
      let detachResumeOnDone = false
      const fileChangeReducer = createFileChangeEventReducer()
      const runSnapshotStore = createRunFileSnapshotStore({ cwd: resolvedCwd })
      let cachedRunRolloutPath = ''
      const rolloutFileChangeReader = createRolloutFileChangeReader({
        cwd: resolvedCwd,
        getFilePath: async () => {
          if (cachedRunRolloutPath) return cachedRunRolloutPath
          const tid = sessionState.thread?.id || prevCliId || cliSessionIds.get(sessionId) || ''
          if (!tid) return ''
          const found = await findRolloutFileFast({
            sessionsDir: SESSIONS_DIR,
            threadId: tid,
            resolveFallback: (id) => resolveCodexSessionFilePath({ sessionId, cliSessionId: id }),
          })
          if (found) cachedRunRolloutPath = found
          return found
        },
      })
      // On resumed turns, anchor the rollout reader at the pre-turn EOF so we
      // never match an older turn's FileChange entry against a new edit.
      if (prevCliId) {
        const preTurnPath = resolveCodexSessionFilePath({ sessionId, cliSessionId: prevCliId })
        if (preTurnPath) {
          cachedRunRolloutPath = preTurnPath
          try {
            const preStat = fs.statSync(preTurnPath)
            rolloutFileChangeReader.setInitialOffset(preStat.size)
          } catch (_) {}
        }
      }

      const sessionState = {
        runId, thread: null, abortController, event, model, reasoningEffort, baseURL, apiKey, contextWindow,
        sessionId, startTime: Date.now(), cwd: resolvedCwd,
        resultReceived: false, doneSent: false, streamClosed: false,
        completionPromise, resolveCompletion,
      }
      codexSessions.set(sessionId, sessionState)
      // Phase 3: begin turn for TurnStore
      beginTurn({ provider: 'codex', chatKey: sessionId, providerSessionId: prevCliId || '', startedAt: Date.now() })

      const bootWatch = setTimeout(() => {
        if (!gotAnyMessage && !slowNoticeSent.has(sessionId)) {
          slowNoticeSent.add(sessionId)
          const sender = codexSessions.get(sessionId)?.event?.sender || event.sender
          safeSend(sender, CODEX_CHANNELS.AGENT_MESSAGE, {
            sessionId,
            msg: { type: 'system', subtype: 'slow_notice', message: { content: [{ type: 'text', text: lt('codex.slow') }] } },
          })
        }
      }, 30000)
      // 存到 session（延迟设置，要等 codexSessions.set 之后才能赋值）
      // 通过小延迟确保 session 已创建
      setImmediate(() => {
        const s = codexSessions.get(sessionId)
        if (s) s.__bootWatch = bootWatch
      })

      // 轮次空闲超时保护（10 分钟无事件视为挂死），每次收到事件时重置计时器
      const TURN_TIMEOUT_MS = DEFAULT_TURN_IDLE_TIMEOUT_MS
      let turnTimedOut = false
      let turnTimeout = null
      function resetTurnTimeout() {
        if (turnTimeout) clearTimeout(turnTimeout)
        turnTimeout = setTimeout(() => {
          turnTimedOut = true
          console.warn('[codex] turn idle timeout after', TURN_TIMEOUT_MS / 60000, 'min, aborting session', sessionId)
          try { abortController.abort() } catch (_) {}
          // 挂死场景下 root 被 taskkill 后，stdout 写端可能仍被其 shell 孙进程
          // （bash/gcc 等未退出的命令）持有，for-await 永远等不到 EOF → 迭代器、
          // finally、session 条目永久残留。补毁读端释放迭代器（与 terminal-close
          // watchdog 同一语义，thread 尚未绑定时为空操作）。
          try { codexSessions.get(sessionId)?.thread?.forceCloseAfterTerminal?.() } catch (_) {}
          const sender = codexSessions.get(sessionId)?.event?.sender || event.sender
          safeSend(sender, CODEX_CHANNELS.AGENT_MESSAGE, {
            sessionId,
            msg: { type: 'system', subtype: 'error', message: { content: [{ type: 'text', text: lt('codex.timeout') }] } },
          })
        }, TURN_TIMEOUT_MS)
        // 存到 session 对象上，方便碰撞/abort 时从外部清除
        const s = codexSessions.get(sessionId)
        if (s) s.__turnTimeout = turnTimeout
      }
      resetTurnTimeout()

      let drainTimer = null
      // 以下变量在 try / finally 之间共享（let 在 try 块内声明则 finally 无法访问）
          let doneSent = false
          let logicalTerminalHandled = false
          let logicalTerminalReason = 'completed'
      let pendingItemIds = new Set()
      let thread = null
      ;(async () => {
        try {
          // 协议转换代理：跟随 apiFormat 自动管理，通过本次 Codex 子进程 config 指向本地 proxy
          let effectiveBaseUrl = baseURL || ''
          let proxyCodexConfig = null
          let directCodexConfig = null
          if (apiFormat === 'chat' && baseURL) {
            try {
              const { baseUrl: proxyBaseUrl, codexConfig } = await ensureProxy({
                upstreamUrl: baseURL,
                apiKey,
                model: model || '',
                reasoningEffort,
              })
              effectiveBaseUrl = proxyBaseUrl
              proxyCodexConfig = codexConfig
            } catch (proxyErr) {
              console.error('[codex] proxy start failed:', {
                upstream: baseURL,
                model: model || '',
                message: proxyErr?.message || String(proxyErr),
              })
              throw new Error(`Codex Chat proxy failed to start for ${model || 'current model'}: ${proxyErr?.message || proxyErr}`)
            }
          } else {
            // apiFormat 不是 chat → 确保代理关闭（含 toml 恢复）
            try { await shutdownProxy() } catch (_) {}
            // 直连 responses：显式覆盖本次 CLI 的 model_provider + base_url，
            // 避免用户 ~/.codex/config.toml 里残留的 model_provider（如旧版写入的
            // deepseek）把请求带到别的上游。
            if (effectiveBaseUrl) directCodexConfig = buildDirectProviderCodexConfig(effectiveBaseUrl)
          }

          const executablePath = findGlobalCodexPath()
          if (!executablePath) throw new Error('Codex CLI executable was not found')
          const cliCapability = await getCodexCliCapabilities(executablePath)
          if (!cliCapability.compatible) {
            throw new Error('Codex CLI must support `exec --json` and `exec resume`')
          }
          reasoningEffort = normalizeCodexReasoningEffort(reasoningEffort, { cliVersion: cliCapability.version })
          sessionState.reasoningEffort = reasoningEffort
          const codexConfig = buildCodexModelConfig(
            proxyCodexConfig || directCodexConfig || {},
            contextWindow,
            autoCompactWindow,
          )

          // 会话编排（CodeX 侧）：把 mindcraft-orchestrator stdio MCP server 注入
          // 本 turn 的 config 覆盖（-c mcp_servers.…，不污染 ~/.codex/config.toml）。
          // server 进程由 codex CLI spawn，经 127.0.0.1 HTTP bridge 回主进程编排核心。
          // default_tools_approval_mode="approve"：exec 单向模式下 MCP 工具调用无审批
          // 回路（与会话级 approval_policy=never 一致）；断环/busy/自指保护在核心层。
          let orchestrationExtraEnv = null
          // beta.31 编排总开关：设置里关闭后不注入 stdio MCP（每 turn 现查，即时生效）
          let orchestrationEnabled = true
          try {
            const { getOrchestrationEnabled } = require('./settingsFacade')
            orchestrationEnabled = getOrchestrationEnabled()
          } catch (_) { /* 设置读取失败按默认开启 */ }
          if (orchestrationEnabled) {
            try {
              const bridge = await ensureOrchestratorBridge()
              // 断环：被编排驱动的 turn 只给只读工具；report turn（完成推送唤醒的
              // 指挥官决策 turn，beta.33）豁免——指挥官需要完整编排权处理汇报
              const allowWrite = !(_orchestration && _orchestration.by && _orchestration.report !== true)
              const serverScript = resolveOrchestratorServerScript()
              const runner = resolveMcpNodeRunner()
              orchestrationExtraEnv = {
                ...(runner.useElectronRunAsNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
                ORCH_BRIDGE_PORT: String(bridge.port),
                ORCH_BRIDGE_TOKEN: bridge.token,
                ORCH_CTX: JSON.stringify({
                  provider: 'codex',
                  cwd: resolvedCwd,
                  commander: { provider: 'codex', chatKey: sessionId },
                  allowWrite,
                }),
              }
              codexConfig.mcp_servers = {
                [orchestrator.ORCHESTRATOR_MCP_SERVER_NAME.replace(/-/g, '_')]: {
                  command: runner.command,
                  args: [serverScript],
                  env: orchestrationExtraEnv,
                  default_tools_approval_mode: 'approve',
                },
              }
            } catch (err) {
              console.warn('[codex-orchestrator] MCP 注入失败（降级为无编排工具）:', err?.message || err)
            }
          }
          const codex = new CodexCliClient({
            executablePath,
            capabilities: cliCapability.capabilities,
            apiKey,
            ...(effectiveBaseUrl ? { baseUrl: effectiveBaseUrl } : {}),
            config: codexConfig,
            env: augmentEnvWithBundledRg({
              ...getFullEnv(),
              OPENAI_API_KEY: apiKey,
              ...(effectiveBaseUrl ? { OPENAI_BASE_URL: effectiveBaseUrl } : {}),
            }),
          })

          const threadOptions = {
            workingDirectory: resolvedCwd,
            // 会话编排：thread 级 env（bridge 端口/token/ctx），由 cliTransport
            // 合并进 spawn env；不会进入 CLI 参数。
            ...(orchestrationExtraEnv ? { extraEnv: orchestrationExtraEnv } : {}),
            skipGitRepoCheck: true,
            // `codex exec --json` is one-way: stdin closes after the prompt,
            // 无法回复 CLI 发出的 ExecApprovalRequest 事件（需要双向 app-server 协议）。
            // 权限由 sandboxMode OS 级强制执行，approvalPolicy 固定 'never'。
            approvalPolicy: 'never',
            ...(sandboxMode ? { sandboxMode } : {}),
            ...(model ? { model } : {}),
            ...(reasoningEffort ? { modelReasoningEffort: reasoningEffort } : {}),
            ...(networkAccessEnabled !== undefined ? { networkAccessEnabled } : {}),
            ...(webSearchMode ? { webSearchMode } : {}),
            ...(additionalDirectories?.length ? { additionalDirectories } : {}),
          }

          // 恢复已有线程；若线程已失效则降级为新建
          thread = null
          if (prevCliId) {
            try {
              thread = codex.resumeThread(prevCliId, threadOptions)
            } catch (e) {
              console.warn('[codex] resumeThread failed, starting new thread:', e?.message, 'sessionId=', sessionId, 'prevCliId=', prevCliId)
              cliSessionIds.delete(sessionId)
              thread = codex.startThread(threadOptions)
            }
          } else {
            // B023 guard：记录每次 startThread 调用，便于排查空会话（仅含'/'）来源
            console.log('[codex] startThread: sessionId=', sessionId, 'cwd=', resolvedCwd, 'sandboxMode=', sandboxMode, 'hasPrompt=', !!prompt)
            thread = codex.startThread(threadOptions)
          }

          const inputParts = []
          if (prompt) inputParts.push({ type: 'text', text: prompt })
          if (images?.length) {
            for (const img of images) {
              const imagePath = resolveImageInputPath(img)
              if (imagePath) inputParts.push({ type: 'local_image', path: imagePath })
            }
          }
          const input = inputParts.length === 1 && inputParts[0].type === 'text'
            ? inputParts[0].text
            : (inputParts.length ? inputParts : (prompt || ''))

          const currentSessionState = codexSessions.get(sessionId)
          if (!currentSessionState || currentSessionState.runId !== runId) return
          Object.assign(currentSessionState, { thread })

          sendMetrics(event.sender, {
            sessionId,
            model: model || '',
            thinking: true,
          })

          // 启动 metrics 轮询器。只推送真实 JSONL 样本，不伪造中间值；
          // 轮询间隔缩短到 1s，提升状态栏动态感。
          const pollStart = Date.now()
          const pollInterval = setInterval(async () => {
            const stopLocalPoller = () => {
              clearInterval(pollInterval)
              stopCodexMetricsPoller(sessionId, runId)
            }
            const s = codexSessions.get(sessionId)
            if (!s) {
              stopLocalPoller()
              return
            }
            if (s.runId !== runId) {
              stopLocalPoller()
              return
            }
            if (s.streamClosed) {
              stopLocalPoller()
              return
            }
            const cliId = cliSessionIds.get(sessionId)
            if (!cliId) return
            const filePath = resolveCodexSessionFilePath({ sessionId, cliSessionId: cliId })
            if (!fs.existsSync(filePath)) return
            const hadPrevStat = Boolean(s.__transcriptStat)
            let transcriptAdvanced = false
            try {
              const stat = fs.statSync(filePath)
              const nextTranscriptStat = { size: stat.size, mtimeMs: stat.mtimeMs }
              transcriptAdvanced = didCodexTranscriptAdvance(s.__transcriptStat, nextTranscriptStat)
              s.__transcriptStat = nextTranscriptStat
            } catch (_) {}
            if (hadPrevStat && !transcriptAdvanced) return
            if (transcriptAdvanced) {
              resetTurnTimeout()
              const now = Date.now()
              const lastGitRefresh = s.__lastGitRefreshAt || 0
              if (now - lastGitRefresh >= CODEX_LIVE_GIT_REFRESH_COOLDOWN_MS) {
                try {
                  await getGitInfo(s.cwd || '', { forceRefresh: true })
                  s.__lastGitRefreshAt = now
                } catch (_) {}
              }
            }
            const liveMetrics = extractLatestCodexLiveTurnMetricsFromJsonl(filePath, {
              model: model || '',
              turnStartedAt: s.startTime || pollStart,
              configuredContextWindow: contextWindow,
            })
            let sawJsonlPollSample = false
            if (liveMetrics) {
              sawJsonlPollSample = true
              liveSampleCounts.sawLiveTurnTokens = true
              emitCodexMetricsViaStore(s.event?.sender, {
                source: 'jsonl-poll',
                scope: 'turn-live',
                inputTokens: liveMetrics.inputTokens,
                outputTokens: liveMetrics.outputTokens,
                cacheReadTokens: liveMetrics.cacheReadTokens,
                cacheCreationTokens: liveMetrics.cacheCreationTokens,
                contextUsage: liveMetrics.contextUsage,
                contextWindow: liveMetrics.contextWindow,
                durationMs: liveMetrics.durationMs,
                costUsd: liveMetrics.costUsd,
                rawUsage: liveMetrics.rawUsage || null,
              }, sessionId, model || '')
            }
            // 全量聚合限频 + 单飞：1s 轮询里只有尾部采样负责实时 token；
            // 完整 JSONL 重读（含 JSON.parse）每 30s 至多一次，且同一会话
            // 不允许并发叠加，避免大 rollout 把主进程推到 OOM。
            const aggregateNow = Date.now()
            if (shouldRefreshCodexAggregate(s, aggregateNow)) {
              s.__lastAggregateAt = aggregateNow
              s.__aggregateInFlight = true
              let metrics = null
              try {
                metrics = await getCodexSessionMetricsByFile(filePath, model || '', s.cwd || '', { configuredContextWindow: contextWindow })
              } finally {
                s.__aggregateInFlight = false
              }
              if (metrics) {
                sawJsonlPollSample = true
                emitCodexMetricsViaStore(s.event?.sender, {
                  source: 'jsonl-poll',
                  scope: 'session-context',
                  contextUsage: metrics.contextUsage,
                  contextWindow: metrics.contextWindow,
                  durationMs: metrics.durationMs,
                  costUsd: metrics.costUsd,
                  gitBranch: metrics.gitBranch || '',
                  gitChanges: metrics.gitChanges || 0,
                  rawUsage: metrics.rawUsage || null,
                }, sessionId, model || '')
              }
            }
            if (sawJsonlPollSample) liveSampleCounts.jsonlPollCount += 1
          }, CODEX_METRICS_POLL_INTERVAL_MS)
          startCodexMetricsPoller(sessionId, { interval: pollInterval, startTime: pollStart, runId })

          const { events } = await thread.runStreamed(input, { signal: abortController.signal })

          const authoritativeFileChangeIds = new Set()
          pendingItemIds = new Set()
          let turnCompletedSeen = false
          // codex ≥0.162 会在 turn.started 之前把配置/模型告警作为 item error 发出
          let turnStartedSeen = false
          doneSent = false
          let turnCompletedAt = 0
          let lastItemProgressAt = 0
          const DRAIN_EMPTY_MS = 200
          const DRAIN_PENDING_IDLE_MS = 250
          const DRAIN_MAX_MS = 1000

          function scheduleDone(delayMs) {
            if (logicalTerminalHandled) return
            if (drainTimer) clearTimeout(drainTimer)
            drainTimer = setTimeout(flushDone, Math.max(0, delayMs))
          }

          function maybeSendDone() {
            if (logicalTerminalHandled) return
            if (!turnCompletedSeen) return
            console.log(`[codex] maybeSendDone: pendingItems=${pendingItemIds.size} sessionId=${sessionId}`)
            if (pendingItemIds.size === 0) {
              scheduleDone(DRAIN_EMPTY_MS)
              return
            }
            scheduleDone(Math.min(DRAIN_PENDING_IDLE_MS, DRAIN_MAX_MS))

            // 启动 drain window 等待尾部事件
          }

          function flushDone() {
            if (logicalTerminalHandled) return
            drainTimer = null
            if (!turnCompletedSeen) return
            const now = Date.now()
            const totalWait = turnCompletedAt > 0 ? now - turnCompletedAt : 0
            const idleWait = lastItemProgressAt > 0 ? now - lastItemProgressAt : 0
            console.log(`[codex] flushDone: totalWait=${totalWait}ms idleWait=${idleWait}ms pendingItems=${pendingItemIds.size} sessionId=${sessionId}`)

            // pending 重新出现（有新 item started），续期
            if (totalWait >= DRAIN_MAX_MS) {
              triggerDone()
              return
            }

            if (pendingItemIds.size === 0) {
              triggerDone()
              return
            }

            // 总上限到达，强制结束
            if (idleWait >= DRAIN_PENDING_IDLE_MS) {
              triggerDone()
              return
            }

            // 等待更多事件：取 idle 剩余和总上限剩余的较小值
            const maxRemaining = DRAIN_MAX_MS - totalWait
            const idleRemaining = DRAIN_PENDING_IDLE_MS - idleWait
            const remaining = Math.min(idleRemaining, maxRemaining)
            if (remaining > 0) {
              drainTimer = setTimeout(flushDone, remaining)
            } else {
              triggerDone()
            }
          }

          function triggerDone(reason = 'completed') {
            if (logicalTerminalHandled) { console.log(`[codex] triggerDone: terminal already handled, skipping. sessionId=${sessionId}`); return }
            const currentSession = codexSessions.get(sessionId)
            if (currentSession?.runId !== runId) { console.warn(`[codex] triggerDone: session gone or runId mismatch. currentRunId=${currentSession?.runId} expected=${runId} sessionId=${sessionId}`); return }
            logicalTerminalHandled = true
            logicalTerminalReason = reason === 'failed' ? 'failed' : 'completed'
            drainTimer = null
            if (turnTimeout) {
              clearTimeout(turnTimeout)
              turnTimeout = null
            }
            currentSession.__turnTimeout = null
            // A terminal event means answer rendering is complete, not that the
            // CLI transport has exited. Keep ownership until finally closes it,
            // but bound inherited stdout/descendant-process hangs to this run.
            markCodexTerminalSeen(currentSession)
            armCodexTerminalCloseWatchdog(currentSession, {
              onTimeout: () => {
                const activeSession = codexSessions.get(sessionId)
                if (activeSession?.runId !== runId || activeSession.streamClosed) return
                const forced = thread?.forceCloseAfterTerminal?.() === true
                if (CODEX_DEBUG) console.warn(`[codex] terminal transport close forced: sessionId=${sessionId} runId=${runId} forced=${forced}`)
              },
            })
            console.log(`[codex] terminal seen; waiting for transport close: sessionId=${sessionId} cliId=${thread?.id || ''}`)
          }

          for await (const ev of events) {
            if (codexSessions.get(sessionId)?.runId !== runId) break
            gotAnyMessage = true
            resetTurnTimeout()
            try {
              const t = String(ev?.type || '')
              const isKnown = KNOWN_EVENT_TYPES.has(t)
              // 未知事件类型始终记录（主进程控制台），便于排查卡住原因
              if (!isKnown) {
                const subtype = ev?.subtype || ''
                console.warn(`[codex] unknown event: type=${t}${subtype ? ' subtype=' + subtype : ''} keys=${Object.keys(ev).join(',')}`)
              }
              // 全量日志仅在 debug 模式开启
              if (CODEX_DEBUG) {
                const subtype = ev?.subtype || ''
                const label = isKnown ? t : `[UNKNOWN] ${t}`
                console.log(`[codex-main] event: ${label}${subtype ? ' subtype=' + subtype : ''}`, !isKnown ? JSON.stringify(ev).slice(0, 500) : '')
              }
            } catch (_) {}
  
            if (shouldStopTurnTimeoutOnEvent(ev.type)) {
              if (turnTimeout) {
                clearTimeout(turnTimeout)
                turnTimeout = null
              }
              const activeSession = codexSessions.get(sessionId)
              if (activeSession) activeSession.__turnTimeout = null
            }

            if (ev.type === 'thread.started' && ev.thread_id) {
              if (isCodexResumeIdentityMismatch(prevCliId, ev.thread_id)) {
                thread.id = prevCliId
                cliSessionIds.set(sessionId, prevCliId)
                const error = new Error(`Codex resume started a different thread (${ev.thread_id})`)
                error.code = 'CODEX_RESUME_IDENTITY_MISMATCH'
                throw error
              }
              const identity = bindCodexThreadIdentity(cliSessionIds, sessionId, ev.thread_id)
              if (identity.changed) {
                // A new MindCraft chat acquires its provider identity from the
                // first thread.started event. Resumed chats must keep their ID.
                try {
                  const db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) })
                  const result = upsertRuntimeByProvider(db, {
                    agent: 'codex', chatKey: sessionId, cliSessionId: ev.thread_id,
                    runtime: { model: model || '', reasoningEffort: reasoningEffort || undefined },
                  })
                  if (result.ok) await persistDb()
                } catch (_) {}
              }
            }

            if (ev.type === 'turn.completed') {
              sessionFingerprints.set(sessionId, nextFingerprint)
            }

            if (ev.type === 'user_message' || ev.payload?.type === 'user_message') {
              const session = codexSessions.get(sessionId)
              if (session) {
                session._liveTurnStartTotals = session._liveLastTotals
                  ? { ...session._liveLastTotals }
                  : null
              }
            }

            if (ev.type === 'token_count' || ev.payload?.type === 'token_count') {
              liveSampleCounts.tokenCountCount += 1
              const session = codexSessions.get(sessionId)
              const sender = session?.event?.sender || event.sender
              const tokenPayload = ev.payload?.type === 'token_count' ? ev.payload : ev
              const tokenInfo = tokenPayload?.info || tokenPayload || {}
              const totalUsage = tokenInfo.total_token_usage || {}
              if (session && !session._liveTurnStartTotals) {
                session._liveTurnStartTotals = inferCodexTurnStartTotalsFromTokenCountInfo(tokenInfo)
              }
              if (session && hasCodexUsageFields(totalUsage)) {
                session._liveLastTotals = {
                  input_tokens: toNonNegativeNumber(totalUsage.input_tokens),
                  output_tokens: toNonNegativeNumber(totalUsage.output_tokens),
                  cached_input_tokens: toNonNegativeNumber(totalUsage.cached_input_tokens),
                  cache_creation_input_tokens: toNonNegativeNumber(totalUsage.cache_creation_input_tokens),
                }
              }
              const elapsedMs = Math.max(0, Date.now() - pollStart)
              const liveMetrics = buildCodexMetricsFromTokenCountPayload(tokenPayload, {
                model: model || '',
                durationMs: elapsedMs,
                gitBranch: '',
                gitChanges: 0,
                turnStartTotals: session?._liveTurnStartTotals || null,
                configuredContextWindow: contextWindow,
              })
              if (liveMetrics) {
                if ((liveMetrics.inputTokens || 0) > 0 || (liveMetrics.outputTokens || 0) > 0 || (liveMetrics.cacheReadTokens || 0) > 0 || (liveMetrics.cacheCreationTokens || 0) > 0) liveSampleCounts.sawLiveTurnTokens = true
                emitCodexMetricsViaStore(sender, {
                  source: 'token-count',
                  scope: 'turn-live',
                  inputTokens: liveMetrics.inputTokens,
                  outputTokens: liveMetrics.outputTokens,
                  cacheReadTokens: liveMetrics.cacheReadTokens,
                  cacheCreationTokens: liveMetrics.cacheCreationTokens,
                  contextUsage: liveMetrics.contextUsage,
                  contextWindow: liveMetrics.contextWindow,
                  durationMs: liveMetrics.durationMs,
                  costUsd: liveMetrics.costUsd,
                  rawUsage: totalUsage || null,
                }, sessionId, model || '')
              }
            }

            if (ev.type === 'turn.completed' || ev.type === 'turn.failed' || ev.type === 'task_complete') {
              liveSampleCounts.sdkResultCount += 1
              console.log(`[codex] turn terminal: type=${ev.type} sessionId=${sessionId} pendingItems=${pendingItemIds.size}`)
              resultReceived = true
              const session = codexSessions.get(sessionId)
              if (session?.runId === runId) session.resultReceived = true
              const sender = session?.event?.sender || event.sender
              const completedAt = Date.now()
              const durationMs = Math.max(0, completedAt - (session?.startTime || completedAt))
              const liveSnapshot = getCurrentSnapshot(sessionId) || null
              const finalTurnMetrics = buildCodexFinalTurnMetricsFromTerminalUsage(ev.usage || {}, {
                turnStartTotals: session?._liveTurnStartTotals || null,
                liveSnapshot,
                tokenCountSeen: liveSampleCounts.tokenCountCount > 0,
              })
              // Phase 4：先 finalize TurnStore，再从 snapshot 构建 _perTurnTokens
              const snapshot = emitCodexMetricsViaStore(sender, {
                source: 'sdk-result',
                scope: 'turn-final',
                // normalizeCodexUsage 返回 snake_case 字段（phase 1 wrapper），需用正确 key
                inputTokens: finalTurnMetrics.inputTokens,
                outputTokens: finalTurnMetrics.outputTokens,
                cacheReadTokens: finalTurnMetrics.cacheReadTokens,
                cacheCreationTokens: finalTurnMetrics.cacheCreationTokens,
                contextUsage: 0,
                contextWindow: 0,
                durationMs,
                completedAt,
                costUsd: 0,
                rawUsage: {
                  authority: finalTurnMetrics.authority,
                  usage: ev.usage || null,
                },
              }, sessionId, model || '', {
                speedOutputPerSec: 0,
                usageApiSessionPct: null,
              })
              // 从 TurnStore snapshot 构建 perTurnTokens（与 StatusBar 同源）
              if (snapshot && ((snapshot.inputTokens || 0) > 0 || (snapshot.outputTokens || 0) > 0 || (snapshot.cacheReadTokens || 0) > 0 || (snapshot.cacheCreationTokens || 0) > 0)) liveSampleCounts.sawFinalTurnTokens = true
              const perTurnTokens = snapshot ? {
                inputTokens: snapshot.inputTokens,
                outputTokens: snapshot.outputTokens,
                cacheReadTokens: snapshot.cacheReadTokens,
                cacheCreationTokens: snapshot.cacheCreationTokens,
                durationMs: snapshot.durationMs,
                completedAt: snapshot.completedAt || snapshot.finalizedAt || completedAt,
              } : null
              safeSend(sender, CODEX_CHANNELS.AGENT_MESSAGE, {
                sessionId,
                msg: { type: ev.type, payload: ev.payload || ev, _perTurnTokens: perTurnTokens },
              })
              if (session?.runId === runId) {
                const currentSession = codexSessions.get(sessionId)
                if (currentSession) {
                  currentSession._liveTurnStartTotals = null
                  currentSession._liveLastTotals = null
                }
              }
            }

            if (ev.type === 'turn.started' || ev.type === 'task_started') {
              turnStartedSeen = true
            }

            // 转发 item 事件到前端
            if (ev.type === 'item.started' || ev.type === 'item.updated' || ev.type === 'item.completed') {
              lastItemProgressAt = Date.now()
              const item = ev.item

              // 多次压缩后的 Heads up 是 CLI 官方非阻断建议。转成轻量压缩附注，
              // 不下发 error item，避免渲染成 ApiErrorCard 或切分工具工作台。
              if (item?.type === 'error' && isCodexNonFatalAdvisoryText(item.message)) {
                if (item.id) pendingItemIds.delete(item.id)
                const warnText = String(item.message || '').trim()
                const sess = codexSessions.get(sessionId)
                if (!sess._compactAdvisoriesSent) sess._compactAdvisoriesSent = new Set()
                if (warnText && !sess._compactAdvisoriesSent.has(warnText)) {
                  sess._compactAdvisoriesSent.add(warnText)
                  safeSend(sess.event?.sender || event.sender, CODEX_CHANNELS.AGENT_MESSAGE, {
                    sessionId,
                    msg: {
                      type: 'system',
                      subtype: 'compact_advisory',
                      message: { content: [{ type: 'text', text: warnText }] },
                    },
                  })
                }
                continue
              }

              // codex ≥0.162 在 turn.started 之前把配置/模型告警当作 item error 发出
              // （每次 exec 进程启动都发，id 固定 item_0/1/2）。这不是真正的执行错误：
              // 内容是 CLI 配置级噪音（废弃配置键、自定义模型无内置元数据），
              // 对用户没有可操作性，且每个新会话都会重复出现。
              // 只记主进程日志（按会话去重），不进入对话渲染；真正的执行错误
              // 发生在 turn 期间（turnStartedSeen 后），不受此分支影响。
              // 旧版 CLI 不发此类事件，此分支对新旧版本均安全。
              if (!turnStartedSeen && item?.type === 'error') {
                const warnText = String(item.message || '').trim()
                const sess = codexSessions.get(sessionId)
                if (warnText && sess) {
                  if (!sess._startupWarningsLogged) sess._startupWarningsLogged = new Set()
                  if (!sess._startupWarningsLogged.has(warnText)) {
                    if (sess._startupWarningsLogged.size >= 20) sess._startupWarningsLogged.clear()
                    sess._startupWarningsLogged.add(warnText)
                    console.warn(`[codex] CLI startup warning (suppressed in chat): ${warnText}`)
                  }
                }
                continue
              }

              if (item?.id) {
                if (ev.type === 'item.started' || ev.type === 'item.updated') pendingItemIds.add(item.id)
                if (ev.type === 'item.completed') pendingItemIds.delete(item.id)
              }
              if (item?.type === 'custom_tool_call' || item?.type === 'function_call') {
                fileChangeReducer.ingestMutationCall(item)
              }
              if (isInternalExecWrapper(item)) {
                continue
              }
              let forwardItem = ev.item
              if (item?.type === 'patch_apply_end') {
                forwardItem = fileChangeReducer.ingestPatchApplyEnd(item)?.item || null
              } else if (item?.type === 'file_change') {
                forwardItem = fileChangeReducer.ingestFileChange(item)?.item || item
              }
              if (forwardItem?._diffAuthority === 'patch_apply_end' && forwardItem.id) {
                authoritativeFileChangeIds.add(forwardItem.id)
                if (authoritativeFileChangeIds.size > 128) authoritativeFileChangeIds.delete(authoritativeFileChangeIds.values().next().value)
              }
              if (forwardItem?.type === 'file_change') {
                // P0: 异步 diff preview 不阻塞主进程 event loop
                // - in_progress（item.started）：仅在内存异步采集修改前快照（不提前跑 git diff）
                // - completed / failed：优先读 rollout 权威 FileChange diff → 内存前后快照增量 diff → git diff 兜底
                const rawChanges = [...(forwardItem.changes || [])]
                const { changes: _, ...itemBase } = forwardItem

                const forwardItemId = forwardItem.id
                const isAuthoritativePatch = forwardItem._diffAuthority === 'patch_apply_end'
                const isInProgressFileChange = !isAuthoritativePatch
                  && (ev.type === 'item.started' || forwardItem.status === 'in_progress')

                if (isInProgressFileChange) {
                  runSnapshotStore.capturePreEdit(rawChanges).catch(() => {})
                } else {
                  const previewTask = enrichLiveFileChangeChanges(rawChanges, {
                    isAuthoritativePatch,
                    rolloutFileChangeReader,
                    runSnapshotStore,
                    cwd: resolvedCwd,
                  })
                  previewTask
                    .then(enrichedChanges => {
                      if (codexSessions.get(sessionId)?.runId !== runId) return
                      if (!isAuthoritativePatch && authoritativeFileChangeIds.has(forwardItemId)) return
                      const updatedItem = { ...itemBase, changes: enrichedChanges }
                      const s = codexSessions.get(sessionId)?.event?.sender || event.sender
                      if (!forwardItemId || updatedItem.id !== forwardItemId) return
                      safeSend(s, CODEX_CHANNELS.AGENT_MESSAGE, { sessionId, msg: { type: 'item.updated', item: updatedItem, _runId: runId } })
                    })
                    .catch(err => {
                      console.warn('[codex] file_change preview update failed', err?.message || err)
                    })
                }
              }
              if (forwardItem?.type === 'file_change') {
                if (CODEX_DEBUG) {
                  const debugChanges = Array.isArray(forwardItem?.changes) ? forwardItem.changes : []
                  const debugPaths = debugChanges.map(c => c?.path).filter(Boolean)
                  const debugDiffPreview = debugChanges
                    .map(c => String(c?.unified_diff || '').slice(0, 300))
                    .filter(Boolean)
                  const debugText = String(forwardItem?.text || item?.text || '')
                  console.log('[codex-main] stream tool item:', {
                    eventType: ev.type,
                    itemType: item?.type,
                    forwardType: forwardItem?.type,
                    itemId: item?.id,
                    callId: item?.call_id || forwardItem?.call_id,
                    status: item?.status || forwardItem?.status,
                    changesCount: Array.isArray(item?.changes)
                      ? item.changes.length
                      : (Array.isArray(forwardItem?.changes) ? forwardItem.changes.length : 0),
                    paths: debugPaths,
                    diffPreview: debugDiffPreview,
                    textPreview: debugText.slice(0, 300),
                  })
                  try {
                    safeSend(codexSessions.get(sessionId)?.event?.sender || event.sender, CODEX_CHANNELS.AGENT_MESSAGE, {
                      sessionId,
                      msg: {
                        type: 'system',
                        subtype: 'debug',
                        message: {
                          content: [{
                            type: 'text',
                            text: `[debug] file_change ev=${ev.type} itemId=${item?.id || ''} status=${item?.status || forwardItem?.status || ''} paths=${debugPaths.join(', ') || '(none)'} diff=${debugDiffPreview[0] ? debugDiffPreview[0].replace(/\n/g, '\\n') : '(none)'} text=${debugText ? debugText.slice(0, 160).replace(/\n/g, '\\n') : '(none)'}`,
                          }],
                        },
                      },
                    })
                  } catch (_) {}
                }
              }
              const sender = codexSessions.get(sessionId)?.event?.sender || event.sender
              // _runId：每轮 exec 进程的标识，renderer 用它给 upsert 键加前缀，
              // 防止非代理链路 item_N id 跨轮碰撞覆盖旧卡片
              safeSend(sender, CODEX_CHANNELS.AGENT_MESSAGE, { sessionId, msg: { type: ev.type, item: forwardItem, _runId: runId } })
            }

            if (ev.type === 'turn.completed' || ev.type === 'task_complete') {
              // 防重：turn.completed 和 task_complete 可能同时出现，只发一次 terminal 事件
              const wasAlreadyTerminal = turnCompletedSeen
              turnCompletedSeen = true
              turnCompletedAt = Date.now()
              // 旧 done 优先（不阻塞），新 event fire-and-forget
              maybeSendDone()
              if (!wasAlreadyTerminal) {
                const sender = codexSessions.get(sessionId)?.event?.sender || event.sender
                getAgentProtocol().then(({ buildAgentTurnTerminalEvent, TerminalKind }) => {
                  safeSend(sender, CORE_CHANNELS.AGENT_EVENT, buildAgentTurnTerminalEvent({
                    agent: 'codex',
                    chatKey: sessionId,
                    runId,
                    cliSessionId: thread?.id || '',
                    terminalKind: TerminalKind.COMPLETED,
                    hasAssistantOutput: true,
                  }))
                }).catch(() => {})
              }
            }

            const topLevelAgentMessage = normalizeTopLevelCodexStreamEvent(ev)
            if (topLevelAgentMessage) {
              const sender = codexSessions.get(sessionId)?.event?.sender || event.sender
              safeSend(sender, CODEX_CHANNELS.AGENT_MESSAGE, { sessionId, msg: { ...topLevelAgentMessage, _runId: runId } })
              continue
            }

            if (ev.type === 'thread.error' || ev.type === 'turn.failed') {
              resultReceived = true
              doneReason = 'failed'
              const session = codexSessions.get(sessionId)
              if (session?.runId === runId) session.resultReceived = true
              if (ev.type === 'turn.failed' && isEmptyUpstreamCodexFailure(ev)) {
                const cliId = thread?.id || cliSessionIds.get(sessionId) || ''
                const filePath = resolveCodexSessionFilePath({ sessionId, cliSessionId: cliId })
                console.warn('[codex] empty upstream response; detaching bad resume mapping:', {
                  sessionId,
                  cliSessionId: cliId,
                  filePath: !!filePath,
                })
                detachResumeOnDone = true
                detachCodexResumeMapping({ sessionId, cliSessionId: cliId, filePath })
              }
              const sender = session?.event?.sender || event.sender
              const errorText = ev.message || ev.error?.message || ev.payload?.error?.message || ev.error?.type || ev.payload?.error?.type || ''
              logRunLifecycleEvent('codex:turn-error', {
                chatKey: sessionId,
                runId,
                cliSessionId: thread?.id || '',
                errMsg: String(errorText).slice(0, 300),
              })
              safeSend(sender, CODEX_CHANNELS.AGENT_MESSAGE, {
                sessionId,
                msg: { type: 'system', subtype: 'error', message: { content: [{ type: 'text', text: lt('codex.error', { error: errorText }) }] } },
              })
              triggerDone('failed')
            }

            // ---- CodeX 二进制 compact（压缩）事件处理 ----
            // 当 model_auto_compact_token_limit 触发时，binary 会通过 JSONL 输出这些事件
            // compaction_trigger: 压缩即将开始
            if (ev.type === 'compaction_trigger') {
              if (CODEX_DEBUG) console.log('[codex-main] compaction_trigger:', JSON.stringify(ev).slice(0, 500))
              safeSend(codexSessions.get(sessionId)?.event?.sender || event.sender, CODEX_CHANNELS.AGENT_MESSAGE, {
                sessionId,
                msg: {
                  type: 'system',
                  subtype: 'compact_started',
                  message: { content: [{ type: 'text', text: lt('compacting') }] },
                },
              })
            }

            // compaction / context_compaction: 压缩完成
            if (ev.type === 'compaction' || ev.type === 'context_compaction' || ev.type === 'contextCompaction') {
              if (CODEX_DEBUG) console.log('[codex-main] compaction result:', JSON.stringify(ev).slice(0, 800))
              const preTokens = toPositiveNumber(
                ev.pre_compact_tokens, ev.preCompactTokens,
                ev.pre_compaction_tokens, ev.pre_compaction_input_tokens
              )
              const postTokens = toPositiveNumber(
                ev.post_compact_tokens, ev.postCompactTokens,
                ev.post_compaction_tokens, ev.compacted_tokens
              )
              const summary = ev.summary || ev.compact_summary || ev.compaction_summary || ''

              // 更新会话 compact 指标（后续 getCodexSessionMetrics 会用到）
              const csession = codexSessions.get(sessionId)
              if (csession) {
                csession._compactedAfter = postTokens
                csession._compactedBefore = preTokens
              }

              safeSend(codexSessions.get(sessionId)?.event?.sender || event.sender, CODEX_CHANNELS.AGENT_MESSAGE, {
                sessionId,
                msg: {
                  type: 'system',
                  subtype: 'compact_boundary',
                  compact_metadata: {
                    pre_compact_tokens: preTokens,
                    post_compact_tokens: postTokens,
                    compact_summary: summary,
                  },
                },
              })

              // 如果有摘要文本，也发送 compact_summary 消息
              if (summary) {
                safeSend(codexSessions.get(sessionId)?.event?.sender || event.sender, CODEX_CHANNELS.AGENT_MESSAGE, {
                  sessionId,
                  msg: {
                    type: 'system',
                    subtype: 'compact_summary',
                    message: { content: [{ type: 'text', text: String(summary) }] },
                  },
                })
              }
            }
          }

        } catch (err) {
          exitCode = -1
          const errMsg = err?.message || String(err)
          const terminalCloseForced = Boolean(logicalTerminalHandled && sessionState.terminalCloseForced)
          const canEmitTerminalSignals = shouldEmitCodexSessionTerminalSignals(codexSessions, sessionId, runId)
          if (!terminalCloseForced && !(err?.name === 'AbortError' || errMsg.includes('AbortError') || errMsg.includes('The operation was aborted'))) {
            logRunLifecycleEvent('codex:run-error', {
              chatKey: sessionId,
              runId,
              cliSessionId: thread?.id || '',
              errMsg: String(errMsg).slice(0, 300),
            })
          }

          if (terminalCloseForced) {
            exitCode = 0
            doneReason = logicalTerminalReason
            resultReceived = true
          }
          // 用户主动中断不算错误
          else if (err?.name === 'AbortError' || errMsg.includes('AbortError') || errMsg.includes('The operation was aborted')) {
            doneReason = resolveCodexDoneReasonFromError(err)
            resultReceived = true // 阻止发送错误消息
            if (canEmitTerminalSignals) {
              safeSend(event.sender, CODEX_CHANNELS.AGENT_MESSAGE, {
                sessionId,
                msg: { type: 'system', subtype: 'abort', message: { content: [{ type: 'text', text: lt('aborted') }] } },
              })
              const session = codexSessions.get(sessionId)
              sendMetrics(event.sender, {
                sessionId,
                model: model || '',
                durationMs: Math.max(0, Date.now() - (session?.startTime || Date.now())),
                thinking: false,
              })
            }
          }
          // Missing executable errors get a localized setup hint.
          else if (/Codex CLI executable was not found/i.test(errMsg) || /Unable to locate Codex CLI/i.test(errMsg)) {
            doneReason = resolveCodexDoneReasonFromError(err)
            if (!resultReceived && canEmitTerminalSignals) {
              safeSend(event.sender, CODEX_CHANNELS.AGENT_MESSAGE, {
                sessionId,
                msg: { type: 'system', subtype: 'error', message: { content: [{ type: 'text', text: lt('noCodex') }] } },
              })
            }
          }
          else if (!resultReceived && canEmitTerminalSignals) {
            doneReason = resolveCodexDoneReasonFromError(err)
            safeSend(event.sender, CODEX_CHANNELS.AGENT_MESSAGE, {
              sessionId,
              msg: { type: 'system', subtype: 'error', message: { content: [{ type: 'text', text: lt('codex.error', { error: errMsg }) }] } },
            })
          }
        } finally {
          clearTimeout(bootWatch)
          clearTimeout(turnTimeout)
          if (drainTimer) { clearTimeout(drainTimer); drainTimer = null }
          // Phase 3: clear current turn for TurnStore
          clearCurrentTurn(sessionId)
          // 停止 metrics 轮询器
          stopCodexMetricsPoller(sessionId, runId)
          // 同步清除 session 上存储的 timeout 引用（防御性清理）
          const finalized = finalizeCodexSessionDoneState({ resultReceived, doneReason })
          doneReason = finalized.doneReason
          closeCodexSessionRun(sessionState, { resultReceived, doneSent })

          const s = codexSessions.get(sessionId)
          if (s?.runId === runId) {
            closeCodexSessionRun(s, { resultReceived, doneSent })
          }
          slowNoticeSent.delete(sessionId)

          // 清理日志：记录退出时的状态，方便排查卡住原因
          if (finalized.shouldSendSilentFailureMessage) {
            console.error(`[codex] stream ended without turn.completed: sessionId=${sessionId} runId=${runId} cliId=${thread?.id || ''} pendingItems=${pendingItemIds.size}`)
          }
          console.log(`[codex] cleanup: sessionId=${sessionId} runId=${runId} resultReceived=${resultReceived} doneSent=${doneSent} turnTimedOut=${turnTimedOut} pendingItems=${pendingItemIds.size}`)
          logRunLifecycleEvent('codex:run-end', {
            chatKey: sessionId,
            runId,
            cliSessionId: thread?.id || '',
            reason: doneReason,
            exitCode,
            resultReceived,
            turnTimedOut,
          })

          // 确保 codex-agent-done 始终发送（drain timer 可能在 for 循环结束后
          // 被 finally 取消，且 resultReceived=true 时也不会走 if 分支）。
          // 前台 onAgentDone 负责记录 cliSessionId、注册 session 映射等关键收尾。
          const needDone = !doneSent
          const isCurrentRunAtCleanup = codexSessions.get(sessionId)?.runId === runId
          runSnapshotStore.clear()

          deleteCodexSessionRunIfCurrent(codexSessions, sessionId, runId)

          if (isCurrentRunAtCleanup && !resultReceived) {
            if (finalized.shouldSendSilentFailureMessage) {
              safeSend(event.sender, CODEX_CHANNELS.AGENT_MESSAGE, {
                sessionId,
                msg: { type: 'system', subtype: 'error', message: { content: [{ type: 'text', text: lt('codex.ended') }] } },
              })
            }
            const session = codexSessions.get(sessionId)
            sendMetrics(event.sender, {
              sessionId,
              model: model || '',
              durationMs: Math.max(0, Date.now() - (session?.startTime || Date.now())),
              thinking: false,
            })
          }

          // 统一发送 done（避免 drain timer 被清除后丢失）
          if (isCurrentRunAtCleanup && needDone) {
            const sfilePath = resolveCodexSessionFilePath({ sessionId, cliSessionId: thread?.id })
            // Only a run actually owned by MindCraft can make a thread
            // resumable on future launches. Scans remain read-only until claim.
            if (thread?.id && !detachResumeOnDone) {
              try {
                const db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) })
                upsertRuntimeByProvider(db, {
                  agent: 'codex', chatKey: sessionId, cliSessionId: thread.id, filePath: sfilePath,
                  runtime: { model: model || '', reasoningEffort: reasoningEffort || undefined },
                })
                await persistDb()
              } catch (_) {}
            }
            if (CODEX_DEBUG) console.log('[Codex] agent-done (finally) → filePath:', sfilePath || '(empty)')
            safeSend(event.sender, CODEX_CHANNELS.AGENT_DONE, buildCodexAgentDonePayload({
              sessionId,
              cliSessionId: thread?.id,
              filePath: sfilePath,
              reason: doneReason,
              detachResume: detachResumeOnDone,
            }))
            // PR 2：双发 agent.run.done
            try {
              const { buildAgentRunDoneEvent } = await getAgentProtocol()
              safeSend(event.sender, CORE_CHANNELS.AGENT_EVENT, buildAgentRunDoneEvent({
                agent: 'codex',
                chatKey: sessionId,
                runId,
                cliSessionId: thread?.id || '',
                filePath: sfilePath,
              }))
            } catch (_) { /* 新通道发送失败不影响旧通道 */ }
          }

          resolve({ accepted: true, exitCode })
        }
      })()
    })
  }

  ipcMain.handle(CODEX_CHANNELS.AGENT_QUERY, handleCodexAgentQuery)

  // —— 会话编排（CodeX 侧）接线 ——
  // bridge 懒启动：第一次需要注入 MCP 时才拉起 127.0.0.1 HTTP bridge。
  let orchestratorBridge = null
  async function ensureOrchestratorBridge() {
    if (orchestratorBridge) return orchestratorBridge
    await warmMcpNodeRunner().catch(() => '')
    orchestratorBridge = await startOrchestratorHttpBridge({
      describeTools: (allowWrite) => orchestrator.describeOrchestratorTools(allowWrite),
      describeInstructions: (ctx) => orchestrator.buildOrchestratorInstructions(ctx),
      dispatch: (tool, args, ctx) => orchestrator.dispatchOrchestratorTool(tool, args, ctx),
      log: (m) => console.log(`[codex-orchestrator] ${m}`),
    })
    return orchestratorBridge
  }

  // 打包态：mcpStdioServer.js 经 asarUnpack 解包到 app.asar.unpacked，
  // ELECTRON_RUN_AS_NODE 外部 spawn 读不了 asar 内脚本，这里重写到解包路径。
  function resolveOrchestratorServerScript() {
    const p = path.join(__dirname, 'orchestratorBridge', 'mcpStdioServer.js')
    const unpacked = p.replace(/\.asar([\\/])/, '.asar.unpacked$1')
    if (unpacked !== p) {
      try { if (fs.existsSync(unpacked)) return unpacked } catch (_) {}
    }
    return p
  }

  function getCodexOrchestrationRuntimeState(chatKey) {
    const s = codexSessions.get(chatKey)
    if (!s) return null
    return {
      running: !(s.doneSent || s.resultReceived === true),
      runId: s.runId,
      resultReceived: s.resultReceived === true,
      aborted: Boolean(s.abortRequested),
      model: s.model || '',
      effort: s.reasoningEffort || '',
    }
  }

  function abortCodexSessionForOrchestration(chatKey) {
    const s = codexSessions.get(chatKey)
    if (!s) return false
    try { s.abortController?.abort?.() } catch (_) {}
    if (s.__bootWatch) { clearTimeout(s.__bootWatch); s.__bootWatch = null }
    return true
  }

  const orchestratorSenderRouter = createOrchestratorSenderRouter({
    getFallbackSender: () => {
      try {
        const { BrowserWindow } = require('electron')
        const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && !w.__mindcraftAuxiliaryWindow)
        return win ? win.webContents : undefined
      } catch (_) {
        return undefined
      }
    },
  })
  function getPreferredOrchestratorSender(cwd) {
    return orchestratorSenderRouter.getSender(cwd)
  }
  // CodeHub 只在用户实际激活 agent 项目标签时登记；后台恢复/扫描不得抢路由。
  ipcMain.handle(CODEX_CHANNELS.ORCHESTRATE_ACTIVE_PROJECT, (event, { cwd } = {}) => {
    return orchestratorSenderRouter.noteProjectSender(cwd, event.sender)
  })

  async function runCodexAgentQueryProgrammatic(payload) {
    const sender = getPreferredOrchestratorSender(payload?.cwd)
    // 预激活：目标会话若从未在本窗口打开过，渲染端没有对应 chat 对象，后续流式
    // 消息会被丢弃。先发 ORCHESTRATE_ENSURE_SESSION（webContents.send 保序，
    // 渲染端同步物化 chat 后，后面的 AGENT_MESSAGE 才会到达）。
    if (sender && payload?.sessionId) {
      const target = payload._orchestration?.target || {}
      const explicitTitle = String(payload.sessionName || target.title || '')
      const titleLocked = Boolean(payload.sessionName || target.titleSource === 'user')
      const ensuredEffort = String(payload.reasoningEffort || payload.effort || '').trim()
      safeSend(sender, CODEX_CHANNELS.ORCHESTRATE_ENSURE_SESSION, {
        cwd: payload.cwd || '',
        chatKey: payload.sessionId,
        cliSessionId: target.cliSessionId || '',
        filePath: target.filePath || '',
        title: explicitTitle,
        ...(titleLocked ? { titleSource: 'user' } : {}),
        ...(payload.model ? { model: String(payload.model).trim() } : {}),
        ...(ensuredEffort ? { effort: ensuredEffort } : {}),
        ...(payload._orchestration && !payload._orchestration.report
          && !['console', 'orchestration-report'].includes(String(payload._orchestration.by || ''))
          ? {
              parentChatKey: String(payload._orchestration.sender?.chatKey || payload._orchestration.by || ''),
              parentProvider: String(payload._orchestration.sender?.provider || ''),
              parentTitle: String(payload._orchestration.sender?.title || payload._orchestration.sender?.name || ''),
            }
          : {}),
      })
    }
    // 与 claude 侧一致：先渲染"来自指挥的指令"用户气泡（渲染端仅对带
    // _orchestrated 标记的 user 文本生效，不影响 tool_result 流）。
    if (sender && payload?.sessionId && payload?.prompt) {
      const orchestrationFields = orchestrator.buildOrchestrationUserMessageFields(payload)
      safeSend(sender, CODEX_CHANNELS.AGENT_MESSAGE, {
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
      })
    }
    // beta.36 图片附件：编排 send 的 image_paths（本地绝对路径）转 codex 的
    // { path } 形状（resolveImageInputPath 对存在的系统路径直传，不落临时文件）。
    const images = Array.isArray(payload?.images) ? [...payload.images] : []
    if (Array.isArray(payload?.imagePaths) && payload.imagePaths.length) {
      for (const imgPath of payload.imagePaths) {
        const p = String(imgPath || '').trim()
        if (p && fs.existsSync(p)) images.push({ path: p })
      }
    }
    return handleCodexAgentQuery({ sender }, { ...payload, images, imagePaths: undefined })
  }

  async function claimCodexSessionForOrchestration(chatKey, cliSessionId, filePath) {
    try {
      const db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) })
      const result = claimScannedProviderBinding(db, { agent: 'codex', chatKey, cliSessionId, filePath })
      if (result.ok) {
        cliSessionIds.set(chatKey, cliSessionId)
        await persistDb()
      }
      return result
    } catch (err) {
      return { ok: false, error: err?.message || String(err) }
    }
  }

  // 1.5.0 编排模型与思考强度：仅来自当前激活渠道声明的模型与已探测 CLI 版本的档位（零硬编码模型表）。
  async function getCodexOrchestrationModelCatalog() {
    const { runtime, modelSlots } = await readCodexRequestRuntimeWithModelSlots()
    const declaredModels = [
      ...(Array.isArray(modelSlots?.models) ? modelSlots.models : []),
      ...(Array.isArray(modelSlots?.alternativeModels) ? modelSlots.alternativeModels : []),
    ]
    const modelOptions = channelModelOptions({ model: runtime.model, models: declaredModels })
    const efforts = getCodexReasoningEfforts(lastCodexCliVersion)
    return {
      defaultModel: String(runtime.model || '').trim(),
      models: modelOptions.map(id => ({ id, efforts })),
      efforts,
    }
  }

  async function getCodexOrchestrationSessionPreference(chatKey, meta = null) {
    const key = String(chatKey || '').trim()
    const active = key ? codexSessions.get(key) : null
    if (active && (active.model || active.reasoningEffort)) {
      return {
        ...(active.model ? { model: active.model } : {}),
        ...(active.reasoningEffort ? { effort: active.reasoningEffort } : {}),
      }
    }
    try {
      const db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) })
      if (db) {
        const byKey = key ? getSession(db, key, { registryFallback: false }) : null
        const cliId = String(meta?.cliSessionId || (key ? cliSessionIds.get(key) : '') || '').trim()
        const filePath = String(meta?.filePath || '').trim()
        const rec = byKey || ((cliId || filePath) ? findByProviderScan(db, 'codex', { cliSessionId: cliId, filePath }) : null)
        const rt = rec?.runtime
        if (rt && (rt.model || rt.reasoningEffort)) {
          return {
            ...(rt.model ? { model: String(rt.model).trim() } : {}),
            ...(rt.reasoningEffort ? { effort: String(rt.reasoningEffort).trim() } : {}),
          }
        }
      }
    } catch (_) {}
    return null
  }

  orchestrator.registerOrchestratorProvider('codex', {
    listProjectSessions: (cwd) => Promise.resolve(listSessionsByCwd(cwd)),
    runProgrammaticQuery: runCodexAgentQueryProgrammatic,
    getRuntimeState: getCodexOrchestrationRuntimeState,
    getModelCatalog: getCodexOrchestrationModelCatalog,
    getSessionPreference: getCodexOrchestrationSessionPreference,
    claimSession: claimCodexSessionForOrchestration,
    abortSession: abortCodexSessionForOrchestration,
    // beta.44 orchestrate_delete_session：与 DELETE_SESSION_FILE IPC 同链路
    // （transcript + 扫描缓存/记录 + 运行中 run 回收 + SQLite）
    deleteSessionArtifacts: deleteCodexSessionWithCleanup,
    log: (event, data) => console.log(`[codex-orchestrator] ${event}`, data || ''),
  })

  ipcMain.handle(CODEX_CHANNELS.AGENT_ABORT, async (_, sessionId) => {
    const s = codexSessions.get(sessionId)
    if (s) {
      try { s.abortController?.abort?.() } catch (_) {}
      if (s.__bootWatch) { clearTimeout(s.__bootWatch); s.__bootWatch = null }
      // Terminate only the thread's owned CLI child process.
      try {
        if (s.thread && typeof s.thread.cancel === 'function') await s.thread.cancel()
        else if (s.thread && typeof s.thread.stop === 'function') await s.thread.stop()
      } catch (_) {}
      // 宽限 root 退出并自行关闭传输；若其 shell 孙进程继承 stdout 不放，
      // 迭代器永远等不到 EOF（session 永久残留，后续查询只能拿到
      // session_already_running）。宽限期满仍没关传输则强制毁读端。
      const abortRunId = s.runId
      const abortForceCloseTimer = setTimeout(() => {
        const cur = codexSessions.get(sessionId)
        if (cur && cur.runId === abortRunId && !cur.streamClosed) {
          try { cur.thread?.forceCloseAfterTerminal?.() } catch (_) {}
        }
      }, CODEX_TERMINAL_CLOSE_GRACE_MS)
      abortForceCloseTimer.unref?.()
      // Keep ownership until the iterator finally closes; otherwise a new run
      // can overlap a process that is still flushing its transcript.
      s.abortRequested = true
      // Stop the button immediately, but leave _awaitingDone locked until the
      // common finalizer emits the single authoritative AGENT_DONE.
      safeSend(s.event?.sender, CODEX_CHANNELS.AGENT_MESSAGE, {
        sessionId,
        msg: { type: 'system', subtype: 'abort', message: { content: [{ type: 'text', text: lt('aborted') }] } },
      })
    }
  })

  ipcMain.handle(CODEX_CHANNELS.REGISTER_CLI_SESSIONS, async (_, map) => {
    for (const [sid, cliId] of Object.entries(map || {})) {
      if (!cliId) continue
      let record = null
      try { record = findByProviderScan(await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) }), 'codex', { cliSessionId: cliId }) } catch (_) {}
      if (!canRegisterCodexResumeBinding(record, sid, cliId)) {
        cliSessionIds.delete(sid)
        continue
      }
      cliSessionIds.set(sid, cliId)
    }
  })

  ipcMain.handle(CODEX_CHANNELS.CLAIM_CLI_SESSION, async (_, { sessionId, cliSessionId, filePath } = {}) => {
    if (!sessionId || !cliSessionId) return { ok: false, error: 'Missing session identity' }
    try {
      const db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) })
      const result = claimScannedProviderBinding(db, { agent: 'codex', chatKey: sessionId, cliSessionId, filePath })
      if (result.ok) {
        cliSessionIds.set(sessionId, cliSessionId)
        await persistDb()
      }
      return result
    } catch (error) { return { ok: false, error: error?.message || String(error) } }
  })

  ipcMain.handle(CODEX_CHANNELS.UNREGISTER_CLI_SESSION, (_, sessionId) => {
    if (sessionId) {
      cliSessionIds.delete(sessionId)
      sessionFingerprints.delete(sessionId)
    }
  })

  // T178: in-flight dedup — 同 cwd 并发调用共享同一结果
  ipcMain.handle(CODEX_CHANNELS.LIST_SESSIONS_BY_CWD, async (_, cwd) => {
    if (!cwd) return []
    // 项目激活即登记 main 侧 workspace 授权（workspaceRegistry，B8/C4）
    onWorkspaceOpened?.({ cwd, source: 'codex-project-scan' })
    const normalizedTarget = normalizeFsPath(cwd)
    const pending = _pendingCodexScans.get(normalizedTarget)
    if (pending) return (await pending).map(s => ({ ...s }))
    const promise = Promise.resolve(listSessionsByCwd(cwd))
    _pendingCodexScans.set(normalizedTarget, promise)
    try { return await promise }
    finally { _pendingCodexScans.delete(normalizedTarget) }
  })

  // beta.44：DELETE_SESSION_FILE 全链路抽具名函数——ipcMain.handle（UI 侧栏/面板）
  // 与 orchestrate_delete_session MCP 工具（经 orchestrator dep 注入）共用，零行为分叉。
  async function deleteCodexSessionWithCleanup(filePath) {
    try {
      if (!filePath || !fs.existsSync(filePath)) return false
      let db = null
      try { db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) }) } catch (_) {}
      const record = (db && findByProviderScan(db, 'codex', { filePath }))
        || findSessionRecordByProvider({ agent: 'codex', filePath })
      fs.unlinkSync(filePath)
      clearCodexJsonlCaches()
      deleteSessionRecordsByProvider({ agent: 'codex', filePath })
      if (record?.chatKey) {
        // 同步回收运行中的 run，避免子进程变孤儿常驻（对齐 claude 侧删除语义）
        abortActiveCodexRun(record.chatKey)
        detachCodexResumeMapping({
          sessionId: record.chatKey,
          cliSessionId: record.provider?.cliSessionId || '',
          filePath,
        })
        removeStore(record.chatKey)
        // T201: also clean up SQLite
        if (db) deleteSession(db, record.chatKey)
      }
      if (db) await persistDb()
      return true
    } catch (e) {
      console.warn('[codex-delete-session-file] failed:', e?.message || e)
      return false
    }
  }
  ipcMain.handle(CODEX_CHANNELS.DELETE_SESSION_FILE, async (_, { filePath }) => {
    return deleteCodexSessionWithCleanup(filePath)
  })

  // T182: 获取单个 session 文件的 stat（用于 agent done 后精准更新 fileSize）
  ipcMain.handle(CODEX_CHANNELS.GET_FILE_STAT, (_, { filePath }) => {
    try {
      if (!filePath || !fs.existsSync(filePath)) return null
      const stats = fs.statSync(filePath)
      return { size: stats.size, mtime: stats.mtime.getTime() }
    } catch (e) {
      console.warn('[codex-get-file-stat] failed:', e?.message || e)
      return null
    }
  })

  ipcMain.handle(CODEX_CHANNELS.DELETE_SESSION, async (_, payload = {}) => {
    try {
      const filePath = typeof payload?.filePath === 'string' ? payload.filePath : ''
      const cliSessionId = typeof payload?.cliSessionId === 'string' ? payload.cliSessionId : ''
      const chatKey = typeof payload?.chatKey === 'string' ? payload.chatKey : ''
      let deletedTranscript = false

      if (filePath && fs.existsSync(filePath)) {
        fs.unlinkSync(filePath)
        deletedTranscript = true
        clearCodexJsonlCaches()
      }

      const deletedRecords = deleteSessionRecordsByProvider({
        agent: 'codex',
        filePath,
        cliSessionId,
        chatKey,
      })
      if (chatKey) {
        // 同步回收运行中的 run，避免子进程变孤儿常驻（对齐 claude 侧删除语义）
        abortActiveCodexRun(chatKey)
        detachCodexResumeMapping({ sessionId: chatKey, cliSessionId, filePath })
        removeStore(chatKey)
        // T201: also clean up SQLite
        let db = null
        try { db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) }) } catch (_) {}
        if (db) deleteSession(db, chatKey)
        if (db) await persistDb()
      }

      return {
        ok: deletedTranscript || deletedRecords > 0,
        deletedTranscript,
        deletedRecords,
      }
    } catch (e) {
      console.warn('[codex-delete-session] failed:', e?.message || e)
      return { ok: false, error: e?.message || String(e), deletedTranscript: false, deletedRecords: 0 }
    }
  })

  ipcMain.handle(CODEX_CHANNELS.RENAME_SESSION, async (_, { sessionId, title }) => {
    if (!sessionId || !title) return { success: false, error: 'missing sessionId or title' }
    try {
      // T201: look up by provider in SQLite first, fall back to JSON registry
      let db = null
      let record = null
      try { db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) }) } catch (_) {}
      if (db) record = findByProviderScan(db, 'codex', { cliSessionId: sessionId })
      if (!record?.chatKey) {
        record = findSessionRecordByProvider({ agent: 'codex', cliSessionId: sessionId })
      }
      if (!record?.chatKey) return { success: false, error: 'registry session not found' }
      const result = setSessionTitle(db, record.chatKey, title, {
        agent: 'codex',
        cwd: record.cwd,
        cliSessionId: record.provider?.cliSessionId || sessionId,
        filePath: record.provider?.filePath || '',
      })
      if (result?.ok) await persistDb()
      return { success: Boolean(result?.ok), error: result?.error }
    } catch (e) {
      console.error('[codex-rename-session] error:', e)
      return { success: false, error: e?.message || 'unknown' }
    }
  })

  ipcMain.handle(CODEX_CHANNELS.READ_SESSION_FILE_RANGE, (_, { filePath, page = 0, pageSize = 60 } = {}) => {
    const stop = perfStartIpc('codex-read-session-file-range', { page, pageSize })
    if (!filePath || !String(filePath).toLowerCase().endsWith('.jsonl')) {
      stop()
      return { messages: [], hasMore: false }
    }
    const result = readSessionFileRange(filePath, page, pageSize)
    stop({ returned: result?.messages?.length || 0, hasMore: result?.hasMore ? 1 : 0 })
    return result
  })

  // NOTE: Easy-to-misuse bridge. StatusBar current-turn token fields must come from
  // TurnStore snapshots. Session/file aggregate metrics may only supplement session-level
  // fields such as context usage, git info, and speed.
  ipcMain.handle(CODEX_CHANNELS.AGENT_QUERY_METRICS, async (event, { sessionId, cliSessionId, filePath, model, cwd, thinking, thinkingStart, forceGitRefresh = false } = {}) => {
    const stop = perfStartIpc(CODEX_CHANNELS.AGENT_QUERY_METRICS)
    const resolvedFilePath = resolveCodexSessionFilePath({ sessionId, cliSessionId, fallbackFilePath: filePath })
    const cacheHit = resolvedFilePath && getCachedMetricsAggregate(resolvedFilePath)

    if (cacheHit) {
      // 热路径：缓存命中，正常流程
      const result = await queryCodexStatusBarMetrics({ sessionId, cliSessionId, filePath, model, cwd, thinking, thinkingStart, forceGitRefresh })
      stop({ hasMetrics: result ? 1 : 0, cacheHit: 1 })
      return result
    }

    // T177: 冷路径 — 先返回轻结果（仅 TurnStore snapshot），后台异步聚合
    const lightResult = await queryCodexStatusBarMetrics({ sessionId, cliSessionId, filePath, model, cwd, thinking, thinkingStart, lightOnly: true, forceGitRefresh })
    stop({ hasMetrics: lightResult ? 1 : 0, cacheHit: 0, backgroundAggregate: 1 })

    if (resolvedFilePath) {
      scheduleBackgroundAggregate(resolvedFilePath, model || '', cwd || '', event.sender, sessionId)
    }

    return lightResult
  })

  ipcMain.handle(CODEX_CHANNELS.AGENT_ACTIVE_RUNS, () => listActiveCodexRuns())

  ipcMain.handle(CODEX_CHANNELS.LIST_SLASH_COMMANDS, async (_, { cwd, sessionId } = {}) => {
    const resolvedCwd = path.resolve(cwd || process.cwd())
    const cacheKey = `${resolvedCwd}::${sessionId || ''}`
    const now = Date.now()
    const cached = codexSlashCommandsCache.get(cacheKey)
    // Default commands are handled by the renderer's curated command table.
    if (cached && (now - cached.ts) < 10 * 60 * 1000 && Array.isArray(cached.commands) && cached.commands.length) {
      return cached.commands
    }
    if (!sessionId) return []
    const runningSession = findCodexSessionForSlashCommands(codexSessions, cliSessionIds, sessionId)
    if (runningSession && !runningSession.streamClosed) {
      return (cached && Array.isArray(cached.commands)) ? cached.commands : []
    }

    // `codex exec --json` exposes no supported-commands RPC. This endpoint is
    // cache-only; the renderer owns the curated command list.
    void resolvedCwd
    return []
  })

  ipcMain.handle(CODEX_CHANNELS.LIST_LOCAL_SKILLS, async (_, { cwd } = {}) => {
    try {
      const hasProjectCwd = !!String(cwd || '').trim()
      const dirs = {
        system: path.join(os.homedir(), '.codex', 'skills'),
        project: hasProjectCwd ? path.join(path.resolve(cwd), '.codex', 'skills') : '',
      }
      const collect = (baseDir, scope) => {
        const out = []
        if (!fs.existsSync(baseDir)) return out
        const entries = fs.readdirSync(baseDir, { withFileTypes: true })
        for (const e of entries) {
          if (!e.isDirectory()) continue
          const skillDir = path.join(baseDir, e.name)
          const md = path.join(skillDir, 'SKILL.md')
          if (!fs.existsSync(md)) continue
          out.push({
            name: e.name,
            description: readFirstLine(md) || `本地 Skill（${scope}）`,
            scope,
            path: skillDir,
          })
        }
        return out
      }
      return {
        system: collect(dirs.system, '系统级'),
        project: collect(dirs.project, '项目级'),
      }
    } catch (_) {
      return { system: [], project: [] }
    }
  })

  // ─── Skills 市场与管理 ──────────────────────────────────────────
  ipcMain.handle(CODEX_CHANNELS.SKILLS_GET_CATALOG, async () => {
    const catalog = await fetchSkillsMarketplace()
    return { skills: catalog.skills || [], version: catalog.version }
  })

  ipcMain.handle(CODEX_CHANNELS.GET_SKILLS_STATE, async (_, { cwd }) => {
    try {
      const catalog = await fetchSkillsMarketplace()

      const systemDir = path.join(os.homedir(), '.codex', 'skills')
      const projectDir = String(cwd || '').trim() ? path.join(path.resolve(cwd), '.codex', 'skills') : ''
      const installed = scanSkillsDirs(systemDir, projectDir)

      const skills = (catalog.skills || []).map(s => {
        const inst = installed.get(s.name)
        return {
          ...s,
          installed: !!inst,
          scope: inst ? inst.scope : null,
          installPath: inst ? inst.path : null,
          _busy: false,
        }
      })

      for (const [name, info] of installed) {
        if (!skills.find(s => s.name === name)) {
          skills.push({
            name,
            displayName: name,
            description: info.description || '本地安装的 Skill',
            author: 'local',
            category: 'unknown',
            tags: [],
            sourceUrl: '',
            gitUrl: '',
            subPath: '',
            installed: true,
            scope: info.scope,
            installPath: info.path,
            _busy: false,
          })
        }
      }

      _codexSkillsStateCache = { skills, version: catalog.version }
      return _codexSkillsStateCache
    } catch (e) {
      console.error('[codex-skills-get-state]', e?.message)
      return _codexSkillsStateCache || { skills: [], version: '0' }
    }
  })

  // ─── Git 镜像 + 异步 clone（Skill 安装用）────────────────
  function getGitMirrorUrl() {
    try {
      // 优先从 claude-internal.json 读取（T118 迁移后）
      try {
        const conf = new Conf({ name: 'claude-internal' })
        const val = conf.get('gitMirrorUrl', '')
        if (val) return val
      } catch (_) {}
      // 兜底：从 ~/.claude/settings.json 读取（迁移前或迁移失败）
      const settingsPath = require('path').join(require('os').homedir(), '.claude', 'settings.json')
      if (require('fs').existsSync(settingsPath)) {
        const s = JSON.parse(require('fs').readFileSync(settingsPath, 'utf8'))
        return s.gitMirrorUrl || ''
      }
    } catch (_) {}
    return ''
  }

  async function resolveCodexCatalogSkillSource(skillName) {
    const catalog = await fetchSkillsMarketplace()
    let item = (catalog.skills || []).find(s => s.name === skillName)
    if (!item) {
      const searchCatalog = await fetchSkillsMarketplace({ search: skillName, limit: 30 })
      item = (searchCatalog.skills || []).find(s => s.name === skillName)
    }
    if (!item?.gitUrl) throw new Error(lt('skill.noSource'))
    return normalizeGithubSkillSource(item.gitUrl, item.subPath || '')
  }

  ipcMain.handle(CODEX_CHANNELS.INSTALL_SKILL, async (event, { skillName, scope, cwd, gitUrl, subPath }) => {
    try {
      const target = resolveSkillTargetDir({ agentName: 'codex', scope, cwd, skillName })
      const source = await resolveCodexCatalogSkillSource(target.skillName)

      const sender = event.sender
      const tmpDir = safeTempDir('codex-skill', target.skillName)
      try {
        await cloneSkillRepoWithFallback({ originalUrl: source.gitUrl, targetDir: tmpDir, sender, mirrorUrl: getGitMirrorUrl() })
        const sourceDir = resolveRelativeSourceDir(tmpDir, source.subPath)
        if (!fs.existsSync(sourceDir)) {
          return { ok: false, error: lt('skill.noSourceDir', { path: source.subPath || '/' }) }
        }
        copySkillDirAtomic(sourceDir, target.targetDir, target.skillName)
        fs.rmSync(tmpDir, { recursive: true, force: true })

        _codexSkillsStateCache = null
        resetCodexSkillsMarketplaceCache()
        codexSlashCommandsCache.clear()
        return { ok: true, path: target.targetDir, scope: target.scope }
      } catch (e) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch (_) {}
        const msg = e?.stderr ? String(e.stderr).slice(0, 300) : (e?.message || String(e))
        if (msg.includes('command not found') || msg.includes('not recognized') || msg.includes('ENOENT')) {
          return { ok: false, error: lt('skill.noGit') }
        }
        return { ok: false, error: msg }
      }
    } catch (e) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle(CODEX_CHANNELS.UNINSTALL_SKILL, async (_, { skillName, scope, cwd }) => {
    try {
      const target = resolveSkillTargetDir({ agentName: 'codex', scope, cwd, skillName })

      if (fs.existsSync(target.targetDir)) {
        fs.rmSync(target.targetDir, { recursive: true, force: true })
      }
      _codexSkillsStateCache = null
      codexSlashCommandsCache.clear()
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 社区市场搜索已改为 renderer 直连 API，不再需要 IPC handler

  ipcMain.handle(CODEX_CHANNELS.MARKET_INSTALL_SKILL, async (event, { skillName, scope, cwd, gitUrl }) => {
    try {
      const target = resolveSkillTargetDir({ agentName: 'codex', scope, cwd, skillName })
      const source = await resolveCodexCatalogSkillSource(target.skillName)

      const tmpDir = safeTempDir('codex-skill-mkt', target.skillName)
      const sender = event.sender
      try {
        await cloneSkillRepoWithFallback({ originalUrl: source.gitUrl, targetDir: tmpDir, sender, mirrorUrl: getGitMirrorUrl() })

        // 查找 SKILL.md 子目录
        const walk = (dir, depth = 0) => {
          if (depth > 3) return null
          try {
            const entries = fs.readdirSync(dir, { withFileTypes: true })
            for (const e of entries) {
              if (e.name === 'SKILL.md' && depth > 0) return dir
              if (e.isDirectory() && !e.name.startsWith('.')) {
                const found = walk(path.join(dir, e.name), depth + 1)
                if (found) return found
              }
            }
          } catch (_) {}
          return null
        }
        let sourceDir = walk(tmpDir, 0) || tmpDir

        copySkillDirAtomic(sourceDir, target.targetDir, target.skillName)
        fs.rmSync(tmpDir, { recursive: true, force: true })

        _codexSkillsStateCache = null
        codexSlashCommandsCache.clear()
        return { ok: true, path: target.targetDir, scope: target.scope }
      } catch (e) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch (_) {}
        throw e
      }
    } catch (e) {
      const msg = e?.message || String(e)
      if (msg.includes('command not found') || msg.includes('not recognized') || msg.includes('ENOENT') || msg.includes('git')) {
        return { ok: false, error: lt('skill.noGit') }
      }
      return { ok: false, error: msg }
    }
  })

  // ---- Leaf IPC modules (aggregated via codex/index.js, R09 Phase A) ----
  registerCodexLeafIpcs(ipcMain, {
    readRuntimeConfig,
    readSandboxMode,
    CODEX_SANDBOX_MODES,
    findLegacyUserData,
    normalizeCodexReasoningEffort,
    codexConfigDir: CODEX_CONFIG_DIR,
    configTomlFile: CONFIG_TOML_FILE,
    findGlobalCodexPath,
    findGlobalCodexPathAsync,
    getConfiguredExecutablePath: getConfiguredCodexPath,
    isExecutableHealthy,
    isExecutableHealthyAsync,
    clearGlobalCodexPathCache,
    isInstallingCodex,
    setInstallingCodex,
    hasActiveCodexRuns: () => codexSessions.size > 0,
    readPanelState,
    lt,
    userDataDir: getMindCraftUserDataDir(),
    readProviders,
    writeProviders,
    readCodexConfigTomlRaw: () => fs.existsSync(CONFIG_TOML_FILE) ? fs.readFileSync(CONFIG_TOML_FILE, 'utf8') : '',
    onCodexExecutablePathChanged: () => {
      lastCodexCliVersion = ''
      clearGlobalCodexPathCache()
    },
  })

  // 面板状态持久化：MindCraft 自有 UI 状态写入 userData；旧 ~/.codex 文件只作为迁移 fallback。
  const { primary: PANEL_STATE_FILE, legacy: LEGACY_PANEL_STATE_FILE } = getCodexPanelStatePaths()
  function getActivePanelStateFile() {
    const userDataDir = sessionRegistryOptionsForTest?.userDataDir
    return userDataDir ? getCodexPanelStatePaths({ userDataDir }).primary : PANEL_STATE_FILE
  }
  const AUTH_JSON_FILE = path.join(CODEX_CONFIG_DIR, 'auth.json')
  const DEFAULT_PANEL_STATE = { lastCwd: '', projects: [] }

  function normalizePanelState(parsed) {
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_PANEL_STATE }
    const projects = Array.isArray(parsed.projects) ? parsed.projects.map(project => ({
      ...project,
      chats: Array.isArray(project?.chats) ? project.chats.map(chat => ({
        ...chat,
        messages: chat?.filePath ? [] : (Array.isArray(chat?.messages) ? chat.messages : []),
      })) : [],
    })) : []
    return {
      lastCwd: typeof parsed.lastCwd === 'string' ? parsed.lastCwd : '',
      projects,
      ...normalizeCodexPanelStateClosure(parsed),
    }
  }

  // Codex 原生 subagent 兼容：面板状态里历史遗留的 subagent 聊天条目
  // （此前经 scan 物化 + isRestoredNonResumable 保留分支）会长期滞留侧栏。
  // 渲染层无 fs 访问，判别只能在主进程做（读 rollout 首行 meta）。
  // 无证据（无 filePath / 文件缺失）不删；幂等。渲染端随后保存面板状态时
  // 自然覆盖掉这些条目。见 docs/codex-subagent-vs-orchestration.md §5.1。
  function pruneCodexSubagentPanelChats(panelState) {
    if (!panelState || !Array.isArray(panelState.projects)) return { changed: false, panelState }
    let changed = false
    for (const project of panelState.projects) {
      if (!Array.isArray(project?.chats) || !project.chats.length) continue
      const kept = project.chats.filter(chat => {
        const fp = chat?.filePath
        if (!fp) return true
        if (isCodexSubagentThreadFile(fp)) { changed = true; return false }
        return true
      })
      if (kept.length !== project.chats.length) project.chats = kept
    }
    return { changed, panelState }
  }

  async function restoreNormalizedPanelState(normalized, db = null) {
    // T201: restore from SQLite first (post-migration sessions), then JSON fallback.
    // 回填结果必须写盘且返回给渲染端；显式关闭的项目/聊天由墓碑排除，不能复活。
    const restored = await restoreCodexPanelStateFromSources({
      state: normalized,
      db,
      backfillUserTitlesFromPanelState,
      restorePanelState,
      restorePanelStateFromSessionRegistry,
      persistDb,
      writePanelState,
      registryOptions: sessionRegistryOptionsForTest || {},
    })
    if (restored.state !== normalized) {
      normalized.lastCwd = restored.state.lastCwd
      normalized.projects = restored.state.projects
    }
    return normalized
  }

  async function readPanelState() {
    let db = null
    try { db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) }) } catch (_) {}
    for (const candidate of getCodexPanelStateReadCandidates()) {
      try {
        if (!fs.existsSync(candidate)) continue
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'))
        if (!parsed || typeof parsed !== 'object') continue
        const normalized = normalizePanelState(parsed)
        pruneCodexSubagentPanelChats(normalized)
        if (candidate === LEGACY_PANEL_STATE_FILE && !fs.existsSync(getActivePanelStateFile())) {
          writePanelState(normalized)
        }
        await restoreNormalizedPanelState(normalized, db)
        return normalized
      } catch (e) {
        console.warn('[codex] readPanelState failed:', e?.message || e, 'file=', candidate)
      }
    }
    // 没有任何可用 panel-state 文件时才执行全量迁移恢复。已有文件里的显式关闭
    // 墓碑会由 restoreNormalizedPanelState 保留并过滤；空文件/用户关空不会混为一谈。
    return restoreNormalizedPanelState({ ...DEFAULT_PANEL_STATE }, db)
  }
  let _codexPanelWriteChain = Promise.resolve()
  let _codexPanelWriteSeq = 0

  function writePanelState(payload) {
    const panelStateFile = getActivePanelStateFile()
    try {
      let previous = null
      try {
        if (fs.existsSync(panelStateFile)) previous = JSON.parse(fs.readFileSync(panelStateFile, 'utf8'))
      } catch (_) { previous = null }
      // 渲染端只保存 lastCwd/projects；主进程根据前后集合差异记录显式关闭，
      // 并继承已有墓碑，确保下次启动恢复不会把关闭的项目/聊天加回来。
      const next = recordCodexPanelStateRemovals(previous, payload)
      const dir = path.dirname(panelStateFile)
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
      const tmp = `${panelStateFile}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(next), 'utf8')
      fs.renameSync(tmp, panelStateFile)
      // T201: syncPanelStateSessions removed — session identity now lives in SQLite
    } catch (e) {
      console.warn('[codex] writePanelState failed:', e?.message || e, 'file=', panelStateFile)
    }
  }

  function writePanelStateAsync(payload) {
    const panelStateFile = getActivePanelStateFile()
    const job = _codexPanelWriteChain.then(async () => {
      try {
        let previous = null
        try {
          const raw = await fs.promises.readFile(panelStateFile, 'utf8')
          previous = JSON.parse(raw)
        } catch (_) { previous = null }
        const next = recordCodexPanelStateRemovals(previous, payload)
        const body = JSON.stringify(next)
        await fs.promises.mkdir(path.dirname(panelStateFile), { recursive: true })
        const tmp = `${panelStateFile}.${process.pid}.${++_codexPanelWriteSeq}.tmp`
        await fs.promises.writeFile(tmp, body, 'utf8')
        try {
          await fs.promises.rename(tmp, panelStateFile)
        } catch (_) {
          await fs.promises.copyFile(tmp, panelStateFile)
          try { await fs.promises.unlink(tmp) } catch (_) {}
        }
        return true
      } catch (e) {
        console.warn('[codex] writePanelStateAsync failed:', e?.message || e, 'file=', panelStateFile)
        return false
      }
    })
    _codexPanelWriteChain = job.catch(() => {})
    return job
  }

  ipcMain.handle(CODEX_CHANNELS.LOAD_CODE_PANEL_STATE, () => readPanelState())
  ipcMain.handle(CODEX_CHANNELS.SAVE_CODE_PANEL_STATE, async (_, payload) => {
    return writePanelStateAsync(payload)
  })
  ipcMain.on(CODEX_CHANNELS.SAVE_CODE_PANEL_STATE_SYNC, (event, payload) => {
    writePanelState(payload)
    event.returnValue = true
  })

  // ─── Provider storage (T174: SQLite-authoritative with legacy projection) ──
  const PROVIDERS_FILE = path.join(CODEX_CONFIG_DIR, 'providers.json')
  const { getDb, persistDb } = require('./db')
  const { getProviders, setProviders, migrateFromLegacy } = require('./db/providerStorage')
  const { createCodexProviderChannelHandlers } = require('./codex/providerChannels')

  async function readProviders() {
    try {
      const db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) })
      const legacyReader = () => {
        try {
          if (!fs.existsSync(PROVIDERS_FILE)) return null
          return JSON.parse(fs.readFileSync(PROVIDERS_FILE, 'utf8'))
        } catch (_) { return null }
      }
      const payload = getProviders(db, 'codex', legacyReader)
      if (payload._migratedFromLegacy) {
        await persistDb()
      }
      return payload.providers.length > 0 ? payload : null
    } catch (e) {
      console.error('[codex] readProviders error:', e.message)
      // Fallback: read legacy file directly if DB path fails
      try {
        if (!fs.existsSync(PROVIDERS_FILE)) return null
        return JSON.parse(fs.readFileSync(PROVIDERS_FILE, 'utf8'))
      } catch (_) { return null }
    }
  }

  async function writeProviders(data) {
    try {
      const db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) })
      const result = setProviders(db, 'codex', data || { providers: [], activeIdx: 0 })

      if (result.ok) {
        await persistDb()
      }
      return result.ok
    } catch (e) {
      console.error('[codex] writeProviders error:', e.message)
      // Emergency backup to a separate path — do NOT silently overwrite the
      // legacy authority file.  If SQLite is the authority and it failed,
      // returning true would make the UI believe the save succeeded when it
      // didn't, creating a silent fork between DB and legacy.
      try {
        const emergencyPath = path.join(getMindCraftUserDataDir(), 'codex-providers.emergency.json')
        fs.writeFileSync(emergencyPath, JSON.stringify(data, null, 2), 'utf8')
        console.error('[codex] wrote emergency backup to:', emergencyPath)
      } catch (_) { /* best-effort */ }
      return false
    }
  }

  // 渠道读写语义（留空保留秘密、按来源 id 复制、SET 不改变使用中的渠道）在 codex/providerChannels.js。
  const codexProviderChannels = createCodexProviderChannelHandlers({
    readProviders,
    writeProviders,
    syncActiveProviderConfig: syncCodexProviderConfig,
  })
  ipcMain.handle(CODEX_CHANNELS.GET_PROVIDERS, codexProviderChannels.getProviders)
  ipcMain.handle(CODEX_CHANNELS.SET_PROVIDERS, codexProviderChannels.setProviders)
  ipcMain.handle(CODEX_CHANNELS.GET_PROVIDERS_PUBLIC, codexProviderChannels.getPublicProviders)
  ipcMain.handle(CODEX_CHANNELS.ACTIVATE_PROVIDER, codexProviderChannels.activateProvider)
  // 启动自愈：已有脏 ~/.codex/config.toml 的用户无需手动点修复，启动即按激活渠道重投影。
  void (async () => {
    try {
      const stored = await readProviders()
      const rows = Array.isArray(stored?.providers) ? stored.providers : []
      const activeIdx = Number.isInteger(stored?.activeIdx) ? stored.activeIdx : -1
      if (activeIdx >= 0 && rows[activeIdx]) syncCodexProviderConfig(rows[activeIdx])
    } catch (_) {}
  })()
  ipcMain.handle(CODEX_CHANNELS.PROBE_CHANNEL, async (_, payload = {}) => {
    const stored = await readProviders().catch(() => null)
    const target = resolveProbeTarget(payload, stored?.providers || [])
    return probeChannel({ protocol: 'openai', url: target.url, key: target.key })
  })
  ipcMain.handle(CODEX_CHANNELS.QUERY_QUOTA, async (_, payload = {}) => {
    const rt = await readCodexRuntimeConfigForRequest()
    const stored = await readProviders().catch(() => null)
    const active = stored?.providers?.[stored.activeIdx] || null
    return queryChannelQuota({
      provider: 'codex',
      authMode: 'apiKey',
      channelId: active?.id || '',
      channelName: active?.name || '',
      baseUrl: rt.baseURL || active?.url || '',
      apiKey: rt.apiKey || '',
      model: String(payload?.model || rt?.model || '').trim(),
      force: Boolean(payload?.force),
    })
  })
  ipcMain.handle(CODEX_CHANNELS.GET_API_CONFIG, async () => {
    const rt = await readCodexRuntimeConfigForRequest()
    const stored = await readProviders().catch(() => null)
    const active = stored?.providers?.[stored.activeIdx] || null
    const declaredModels = [
      ...(Array.isArray(active?.models) ? active.models : []),
      ...(Array.isArray(active?.alternativeModels) ? active.alternativeModels : []),
    ]
    // 不在这里查找 CLI 或启动 --version/--help：这些慢速探测由
    // GET_CLI_CAPABILITIES 后台执行。未知版本保持空值，max/ultra 不会虚报支持。
    const cliVersion = lastCodexCliVersion
    const { getCodexDefault } = require('./settingsFacade')
    const configuredNetwork = getCodexDefault('defaultNetworkAccess')
    const configuredWebSearch = getCodexDefault('defaultWebSearch')
    const configuredSandbox = getCodexDefault('sandboxMode')
    return {
      hasApiKey: Boolean(rt.apiKey),
      baseUrl: rt.baseURL || '',
      model: rt.model || '',
      modelOptions: channelModelOptions({ model: rt.model, models: declaredModels }),
      effort: rt.reasoningEffort || '',
      reasoningEffort: rt.reasoningEffort || '',
      apiFormat: rt.apiFormat || 'responses',
      contextWindow: rt.contextWindow || 0,
      authMode: 'apiKey',
      source: active ? 'provider' : 'runtime',
      providerId: active?.id || '',
      cliVersion,
      defaultNetworkAccess: configuredNetwork !== false,
      defaultWebSearch: ['disabled', 'cached', 'live'].includes(configuredWebSearch) ? configuredWebSearch : 'disabled',
      defaultSandboxMode: (configuredSandbox === 'read-only' || configuredSandbox === 'read_only')
        ? 'read-only'
        : (configuredSandbox ? 'danger-full-access' : (readSandboxMode() === 'read-only' ? 'read-only' : 'danger-full-access')),
    }
  })

  // 慢速 CLI 路径/能力探测独立后台执行。失败和未安装都返回保守的未知版本，
  // 不让首屏 IPC 等待，也不影响发送链路自己按真实能力做最终归一。
  ipcMain.handle(CODEX_CHANNELS.GET_CLI_CAPABILITIES, async () => {
    try {
      const executablePath = await (findGlobalCodexPathAsync ? findGlobalCodexPathAsync() : findGlobalCodexPath())
      if (!executablePath) {
        lastCodexCliVersion = ''
        return { cliVersion: '', capabilities: null, compatible: false }
      }
      const capabilityEnv = typeof getFullEnvAsync === 'function' ? await getFullEnvAsync() : getFullEnv()
      const capability = await getCodexCliCapabilities(executablePath, { env: capabilityEnv })
      lastCodexCliVersion = String(capability?.version || '')
      return {
        cliVersion: lastCodexCliVersion,
        capabilities: capability?.capabilities || null,
        compatible: capability?.compatible === true,
      }
    } catch (_) {
      lastCodexCliVersion = ''
      return { cliVersion: '', capabilities: null, compatible: false }
    }
  })

  ipcMain.handle(CODEX_CHANNELS.WRITE_AUTH_JSON, (_, obj) => {
    try {
      if (!fs.existsSync(CODEX_CONFIG_DIR)) fs.mkdirSync(CODEX_CONFIG_DIR, { recursive: true })
      fs.writeFileSync(AUTH_JSON_FILE, JSON.stringify(obj, null, 2), 'utf8')
      return { ok: true }
    } catch (e) { return { ok: false, message: e.message } }
  })

  // TOML file operations moved to codex/configIpc.js (Batch 5c)
  // ─── CodeX 插件管理 ──────────────────────────────────────────
  const CODEX_PLUGINS_MARKET_DIR = path.join(CODEX_CONFIG_DIR, '.tmp', 'plugins')
  const CODEX_PLUGIN_CACHE_DIR = path.join(CODEX_CONFIG_DIR, 'plugins', 'cache')
  const CODEX_CONFIG_TOML = path.join(CODEX_CONFIG_DIR, 'config.toml')

  function codexReadMarketplacePlugins() {
    const marketplacePath = path.join(CODEX_PLUGINS_MARKET_DIR, '.agents', 'plugins', 'marketplace.json')
    const plugins = []
    try {
      if (!fs.existsSync(marketplacePath)) return []
      const j = JSON.parse(fs.readFileSync(marketplacePath, 'utf8'))
      for (const entry of (j.plugins || [])) {
        const pluginDir = path.join(CODEX_PLUGINS_MARKET_DIR, 'plugins', entry.name)
        const metaPath = path.join(pluginDir, '.codex-plugin', 'plugin.json')
        let meta = {}
        try {
          if (fs.existsSync(metaPath)) meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'))
        } catch (_) {}
        plugins.push({
          id: `${entry.name}@${j.name}`,
          name: meta.name || entry.name,
          description: meta.description || '',
          author: (meta.author?.name || meta.author) || (meta.interface?.developerName) || j.name,
          market: j.name,
          category: entry.category || '',
          installed: false,
          enabled: false,
          displayName: meta.interface?.displayName || meta.name || '',
          brandColor: meta.interface?.brandColor || '',
        })
      }
    } catch (_) {}
    return plugins
  }

  // ---- CodeX CLI executor (shared, Batch 5a) ----
  const execCodexCli = createCliExecutor({ findBinary: findGlobalCodexPath, agentName: "codex" })

  // 模块级缓存：CLI 偶发超时/失败时兜底，避免已安装插件全部显示为"未安装"
  let _codexInstalledPluginsCache = null

  // ─── Skills 管理 (marketplace — shared via Batch 4) ────────────
  let _codexSkillsStateCache = null

  const {
    fetchSkillsMarketplace,
    mapMarketplaceSkill,
    resetCache: resetCodexSkillsMarketplaceCache,
  } = createSkillsMarketplaceClient('codex')


  async function codexReadInstalledPlugins() {
    const installed = []
    try {
      const out = await execCodexCli(['plugin', 'list'], { timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] })
      // 解析表格输出，格式：PLUGIN_ID    STATUS    ...
      // STATUS 列可能包含 "not installed"、"installed"、"enabled" 等词
      for (const line of out.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('PLUGIN') || trimmed.startsWith('Marketplace')) continue
        const parts = trimmed.split(/\s{2,}/)
        const id = parts[0] || ''
        if (!id || !id.includes('@')) continue
        // 合并所有状态列，用词边界匹配避免 "not installed" 被误判
        const allStatus = parts.slice(1).join(' ')
        installed.push({
          id,
          installed: /\binstalled\b/.test(allStatus) && !/\bnot\s+installed\b/i.test(allStatus),
          enabled: /\benabled\b/.test(allStatus),
        })
      }
      _codexInstalledPluginsCache = installed  // 成功时更新缓存
      return installed
    } catch (_) {
      console.warn('[codex] plugin list failed, returning stale cache');
      return _codexInstalledPluginsCache || []
    }
  }

  ipcMain.handle(CODEX_CHANNELS.GET_PLUGINS_STATE, async () => {
    const plugins = codexReadMarketplacePlugins()
    const installed = await codexReadInstalledPlugins()
    const installedMap = new Map(installed.map(p => [p.id, p]))
    for (const p of plugins) {
      const match = installedMap.get(p.id)
      p.installed = match ? match.installed : false
      p.enabled = match ? match.enabled : false
    }
    return { plugins, marketplaces: [{ id: 'openai-curated', url: 'https://github.com/openai/plugins' }] }
  })

  ipcMain.handle(CODEX_CHANNELS.INSTALL_PLUGIN, async (_, pluginId) => {
    try {
      await execCodexCli(['plugin', 'add', pluginId])
      _codexInstalledPluginsCache = null // 安装后清缓存
      codexSlashCommandsCache.clear()
      return { ok: true }
    } catch (e) {
      const errMsg = e?.stderr || e?.message || String(e)
      console.error('[codex] plugin install failed:', errMsg)
      return { ok: false, error: errMsg }
    }
  })

  ipcMain.handle(CODEX_CHANNELS.UNINSTALL_PLUGIN, async (_, pluginId) => {
    try {
      await execCodexCli(['plugin', 'remove', pluginId])
      _codexInstalledPluginsCache = null
      codexSlashCommandsCache.clear()
      return { ok: true }
    } catch (e) {
      const errMsg = e?.stderr || e?.message || String(e)
      console.error('[codex] plugin uninstall failed:', errMsg)
      return { ok: false, error: errMsg }
    }
  })

  // CodeX 没有独立的 enable/disable 命令，用 add/remove 代替
  ipcMain.handle(CODEX_CHANNELS.ENABLE_PLUGIN, async (_, pluginId) => {
    try {
      await execCodexCli(['plugin', 'add', pluginId])
      _codexInstalledPluginsCache = null
      codexSlashCommandsCache.clear()
      return { ok: true }
    } catch (e) {
      const errMsg = e?.stderr || e?.message || String(e)
      console.error('[codex] plugin enable failed:', errMsg)
      return { ok: false, error: errMsg }
    }
  })

  ipcMain.handle(CODEX_CHANNELS.DISABLE_PLUGIN, async (_, pluginId) => {
    try {
      await execCodexCli(['plugin', 'remove', pluginId])
      _codexInstalledPluginsCache = null
      codexSlashCommandsCache.clear()
      return { ok: true }
    } catch (e) {
      const errMsg = e?.stderr || e?.message || String(e)
      console.error('[codex] plugin disable failed:', errMsg)
      return { ok: false, error: errMsg }
    }
  })

  // ── 简易对话：CodeX (OpenAI Responses API) streaming ──
  // chatId -> AbortController（支持渲染进程主动中止）
  const activeChatAborts = new Map()

  /** 硬上限：防止第三方模型输出失控拖垮主进程 */
  const MAX_STREAM_CHUNKS = 5000
  const MAX_STREAM_CHARS = 100_000
  const MAX_THINKING_CHARS = 50_000 // thinking 内容上限 50K 字符（防止第三方 provider 发送过多 thinking）

  /** 将会话消息转成 Responses API input 格式 */
  function messagesToResponsesInput(messages) {
    if (!Array.isArray(messages)) return []
    const input = []
    for (const m of messages) {
      if (m.role === 'user') {
        // 多模态：Responses API content 块格式与 Chat Completions 略有不同
        if (Array.isArray(m.content)) {
          const blocks = m.content.map(b => {
            if (b.type === 'image_url' && b.image_url?.url) {
              return { type: 'input_image', image_url: b.image_url.url }
            }
            if (b.type === 'text') {
              return { type: 'input_text', text: b.text || '' }
            }
            return b
          })
          input.push({ role: 'user', content: blocks })
        } else {
          input.push({ role: 'user', content: m.content || '' })
        }
      } else if (m.role === 'system') {
        input.push({ role: 'system', content: m.content || '' })
      } else if (m.role === 'assistant') {
        // assistant content 可能是纯文本或数组
        let text = ''
        if (typeof m.content === 'string') {
          text = m.content
        } else if (Array.isArray(m.content)) {
          text = m.content.filter(c => c.type === 'text').map(c => c.text || '').join('')
        }
        input.push({ role: 'assistant', content: text })
        // assistant.tool_calls → Responses API 的 function_call items
        if (Array.isArray(m.tool_calls)) {
          for (const tc of m.tool_calls) {
            if (!tc.id) continue
            input.push({
              type: 'function_call',
              id: tc.id,
              call_id: tc.id,
              name: tc.function?.name || '',
              arguments: tc.function?.arguments || '',
            })
          }
        }
      } else if (m.role === 'tool') {
        input.push({
          type: 'function_call_output',
          call_id: m.tool_call_id || '',
          output: m.content || '',
        })
      }
    }
    return input
  }

  async function runCodexChatStream(event, { chatId, messages, model, tools, max_tokens, reasoning }) {
    const rt = await readCodexRuntimeConfigForRequest()
    if (!rt.apiKey) throw new Error(lt('noApiKey'))

    const baseURL = rt.baseURL || 'https://api.openai.com/v1'
    const url = baseURL.replace(/\/+$/, '') + '/responses'

    const input = messagesToResponsesInput(messages)

    const body = {
      model: model || rt.model || 'gpt-4o',
      stream: true,
      input,
    }

    if (max_tokens) body.max_output_tokens = Math.min(max_tokens, 8192)
    if (reasoning) body.reasoning = reasoning
    if (tools && tools.length > 0) {
      // Chat Completions 工具定义（嵌套 function）→ Responses API 格式（扁平）
      body.tools = tools.map(t => {
        if (t.function) {
          return {
            type: t.type || 'function',
            name: t.function.name || '',
            description: t.function.description || '',
            parameters: t.function.parameters || {},
          }
        }
        return t
      })
    }

    const controller = new AbortController()
    if (chatId) activeChatAborts.set(chatId, controller)

    // 120s 空闲超时（每个 SSE chunk 续期）
    const IDLE_TIMEOUT_MS = 120_000
    let idleTimedOut = false
    let idleTimer = null
    const clearIdleTimer = () => { if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null } }
    const resetIdleTimer = () => {
      clearIdleTimer()
      idleTimer = setTimeout(() => { idleTimedOut = true; controller.abort() }, IDLE_TIMEOUT_MS)
    }

    let fullText = ''
    let thinkingChars = 0
    const toolCalls = []
    let finishReason = null
    let usage = null
    let chunkCount = 0

    try {
      resetIdleTimer()
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${rt.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      resetIdleTimer()

      if (!resp.ok) {
        const errText = await resp.text().catch(() => '')
        throw new Error(`OpenAI Responses API ${resp.status}: ${errText.slice(0, 300)}`)
      }

      const reader = resp.body.getReader()
      const decoder = new TextDecoder()
      let lineBuffer = ''

      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          resetIdleTimer()
          lineBuffer += decoder.decode(value, { stream: true })

          const lines = lineBuffer.split('\n')
          lineBuffer = lines.pop() || ''

          for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed || !trimmed.startsWith('data:')) continue
            const data = trimmed.slice(5).trim()
            if (data === '[DONE]') continue

            let json
            try { json = JSON.parse(data) } catch (_) { continue }

            chunkCount++
            if (chunkCount > MAX_STREAM_CHUNKS) {
              controller.abort()
              finishReason = 'max_chunks_exceeded'
              break
            }

            // Responses API 格式
            switch (json.type) {
              case 'response.output_text.delta':
                if (fullText.length < MAX_STREAM_CHARS) {
                  fullText += json.delta || ''
                  safeSend(event.sender, CODEX_CHANNELS.STREAM_CHUNK, { chatId, text: json.delta || '' })
                }
                break

              case 'response.reasoning_text.delta':
                if (thinkingChars < MAX_THINKING_CHARS) {
                  thinkingChars += (json.delta || '').length
                  safeSend(event.sender, CODEX_CHANNELS.STREAM_THINKING, { chatId, text: json.delta || '' })
                }
                break

              case 'response.reasoning_summary_text.delta':
                if (thinkingChars < MAX_THINKING_CHARS) {
                  thinkingChars += (json.delta || '').length
                  safeSend(event.sender, CODEX_CHANNELS.STREAM_THINKING, { chatId, text: json.delta || '' })
                }
                break

              case 'response.output_item.added':
                if (json.item?.type === 'function_call') {
                  const item = json.item
                  const idx = toolCalls.length
                  toolCalls.push({
                    id: item.id || '',
                    type: 'function',
                    function: { name: item.name || '', arguments: '' },
                  })
                  safeSend(event.sender, CODEX_CHANNELS.STREAM_TOOL_DELTA, {
                    chatId, index: idx, id: item.id || '', name: item.name || '', arguments: '',
                  })
                }
                break

              case 'response.output_item.done':
                if (json.item?.type === 'function_call') {
                  const item = json.item
                  const matchId = item.id || item.call_id || ''
                  const idx = toolCalls.findIndex(tc => tc.id === matchId)
                  if (idx >= 0) {
                    toolCalls[idx].function.arguments = item.arguments || ''
                  }
                }
                break

              case 'response.completed':
                finishReason = json.response?.status || 'completed'
                usage = normalizeCodexUsage(json.response?.usage)
                break
            }
          }
          if (chunkCount > MAX_STREAM_CHUNKS) break
        }
      } finally {
        reader.releaseLock()
      }
    } catch (e) {
      if (idleTimedOut) {
        return { fullText, finish_reason: 'timeout', stop_reason: 'timeout', toolCalls: [], usage }
      }
      if (controller.signal.aborted) {
        return { fullText, finish_reason: 'aborted', stop_reason: 'aborted', toolCalls: [], usage: null }
      }
      // 超时 → 返回已收到的部分内容
      if (e?.name === 'TimeoutError' || e?.message?.includes('timeout') || e?.message?.includes('The operation was aborted')) {
        return { fullText, finish_reason: 'timeout', stop_reason: 'timeout', toolCalls: [], usage: null }
      }
      throw e
    } finally {
      clearIdleTimer()
      if (chatId) activeChatAborts.delete(chatId)
    }

    if (!finishReason) finishReason = toolCalls.length > 0 ? 'tool_calls' : 'stop'
    return { fullText, finish_reason: finishReason, toolCalls, usage }
  }

  ipcMain.handle(CODEX_CHANNELS.CHAT, async (event, payload) => runCodexChatStream(event, payload))
  ipcMain.handle(CODEX_CHANNELS.CHAT_CONTINUE, async (event, payload) => runCodexChatStream(event, payload))
  ipcMain.handle(CODEX_CHANNELS.CHAT_ABORT, (_event, { chatId }) => {
    const ab = activeChatAborts.get(chatId)
    if (ab) { ab.abort(); activeChatAborts.delete(chatId); return true }
    return false
  })

  // Capture provider storage for system-level import IPC (T163/T174).
  // T195 Phase 1: write projection to ~/.codex/providers.json is stopped.
  // Only read fallback remains — all writes go through SQLite.
  _codexProviderStorage = {
    readProviders: () => {
      // Read legacy file as fallback; all writes go through SQLite authority.
      try {
        if (!fs.existsSync(PROVIDERS_FILE)) return null
        return JSON.parse(fs.readFileSync(PROVIDERS_FILE, 'utf8'))
      } catch (_) { return null }
    },
    // writeProviders: REMOVED (T195 Phase 1 — SQLite is the sole authority).
    readCodexConfigTomlRaw: () => fs.existsSync(CONFIG_TOML_FILE) ? fs.readFileSync(CONFIG_TOML_FILE, 'utf8') : '',
    userDataDir: getMindCraftUserDataDir(),
  };
}

// Module-level storage accessor for system-level import IPC (T163)
let _codexProviderStorage = null;
function getCodexProviderStorage() { return _codexProviderStorage; }

module.exports = {
  setupCodexCliHandlers,
  getCodexProviderStorage,
  resetCodexRuntime,
  __test__: {
    buildCodexAgentDonePayload,
    buildCodexMetricsFromTokenCountPayload,
    buildCodexPerTurnTokens,
    buildCodexFinalTurnMetricsFromTerminalUsage,
    extractLatestCodexLiveTurnMetricsFromJsonl,
    codexEventHasErrorType,
    getCodexSessionMetricsByFile,
    getCodexSessionMetrics,
    isEmptyUpstreamCodexFailure,
    normalizeCodexUsage,
    buildCodexSessionFingerprint,
    shouldResumeCodexSession,
    readSessionFileRange,
    listSessionsByCwd,
    resolveCodexSessionFilePath,
    resolveCodexDoneReasonFromError,
    isCodexSessionRunTerminal,
    canStartCodexSessionRun,
    deleteCodexSessionRunIfCurrent,
    shouldEmitCodexSessionTerminalSignals,
    waitForCodexSessionRunToClose,
    findCodexSessionForSlashCommands,
    listActiveCodexRuns,
    bindCodexThreadIdentity,
    canRegisterCodexResumeBinding,
    isCodexResumeIdentityMismatch,
    shouldIncludeCodexScanSummary,
    finalizeCodexSessionDoneState,
    closeCodexSessionRun,
    abortActiveCodexRun,
    codexSessions,
    markCodexSessionDoneSent,
    parseSimpleTomlContent,
    buildRuntimeConfigFromToml,
    getActiveCodexProviderRuntimeFromRows,
    mergeCodexRequestRuntime,
    readCodexAutoCompactWindowPreference,
    resolveCodexAutoCompactTokenLimit,
    buildCodexModelConfig,
    isCodexNonFatalAdvisoryText,
    buildToolMessageFromItem,
    extractCodexAgentMessageText,
    extractCodexAssistantHistoryMessageFromJsonlRow,
    collapseCodexAssistantPhases,
    normalizeTopLevelCodexStreamEvent,
    mergeCodexTurnSnapshotWithSessionMetrics,
    queryCodexStatusBarMetrics,
    selectCodexTomlProvider,
    setSessionsDirForTest: (dir) => {
      SESSIONS_DIR = dir
      clearCodexJsonlCaches()
    },
    clearCodexJsonlCaches,
    shouldSkipCodexHistoryLine,
    shouldSkipCodexHistoryBuffer,
    enrichLiveFileChangeChanges,
    getCodexSessionMetricsByFile,
    shouldRefreshCodexAggregate,
    shouldCacheJsonlLines,
    CODEX_METRICS_AGGREGATE_MIN_INTERVAL_MS,
    JSONL_LINE_CACHE_MAX_BYTES,
    setSessionRegistryOptionsForTest: (options) => {
      sessionRegistryOptionsForTest = options
    },
  },
}
