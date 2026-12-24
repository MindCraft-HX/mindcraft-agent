'use strict'

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { ipcMain, BrowserWindow, session, shell } = require('electron')
const { t: lt } = require('./localeHelper')
const { getFullEnv } = require('./shared/shellPathHelper')
const { trackDedup } = require('./shared/localDerivedCache')
const { registerCliEnvironmentIpc } = require('./shared/cliEnvironmentIpc')
const { createConversationLog } = require('./shared/conversationLog')
const { getMindCraftUserDataDir } = require('./userDataPath')
const {
  findGlobalAntigravityPath,
  findGlobalAntigravityPathAsync,
  getConfiguredAntigravityPath,
  isAntigravityExecutableHealthy,
  isAntigravityExecutableHealthyAsync,
  clearGlobalAntigravityPathCache,
  setAntigravityConfRef,
  isInstallingAntigravity,
  setInstallingAntigravity,
} = require('./antigravity/environment')
const { getAntigravityCapabilities, probeAntigravityLoginStatus, logoutAntigravity } = require('./antigravity/cliCapabilities')
const { checkAntigravityReadiness, clearAntigravityEndpointCache } = require('./antigravity/readiness')
const {
  AntigravityTransportManager,
  antigravityConfigFingerprint,
  publicTransportError,
  buildAntigravityAcpEnv,
} = require('./antigravity/acpTransport')
const { createCliExecutor } = require('./shared/cliExecutor')
const { createAcpSessionTransformer, permissionRequestToEvent } = require('./antigravity/acpSessionTransform')
const {
  getAntigravityBrainRoot,
  getAntigravityTranscriptPath,
  readAntigravityHistory,
} = require('./antigravity/historyReader')
const { getAntigravityContextWindowForModel } = require('./antigravity/usageNormalizer')
const { createAntigravityPanelStateStore } = require('./antigravity/panelState')
const { ANTIGRAVITY_CHANNELS } = require('./antigravity/channels')
const { defaultAntigravityRuntimeConfig } = require('./antigravity/runtimeConfig')
const { normalizeAntigravityRunMode } = require('./db/providerStorage/antigravityShape')
const {
  ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL,
  BRIDGED_CLAUDE_CARRIER_MODEL,
  BRIDGED_CLAUDE_EFFORTS,
  antigravityEndpointKind,
  clampBridgedClaudeEffort,
  isBridgedClaudeModelId,
  normalizeAntigravityEndpointModels,
  parseBridgedClaudeModel,
  shouldEnableClaudeRelayProxy,
} = require('./antigravity/sessionModels')
const { maskSecret } = require('./antigravity/secretMask')
const { fetchAntigravityLatestVersion, installAntigravityCli, installFailureReason } = require('./antigravity/release')
const { registerProviderChannelHandlers } = require('./shared/providerChannelHandlers')
const { probeChannel, resolveProbeTarget } = require('./shared/channelProbe')
const { createChannelQuotaService } = require('./shared/channelQuota')
const { createAntigravityLoginHost } = require('./antigravity/loginHost')
const { createAntigravityAuthWindowOpener } = require('./antigravity/authWindow')
const { omitEnvironmentKeys } = require('./shared/envCredentials')
const { startOrchestratorHttpBridge } = require('./orchestratorBridge/httpServer')
const { warmMcpNodeRunner } = require('./orchestratorBridge/nodeRunner')
const {
  buildAntigravityOrchestratorMcpServers,
  orchestrationAllowsWrite,
  identifyOrchestratorMcpPermission,
  shouldAutoAllowOrchestratorPermission,
  isOrchestratorMcpServerName,
} = require('./antigravity/orchestratorMcp')

const RUN_FINALIZE_LIMIT_MS = 2500
// 与 Claude 交互式权限请求同等待时长：此前 30 秒无人应答会自动拒绝，
// 用户稍慢阅读权限卡就被误判成“自动失败”。超时仍安全拒绝，不扩大默认权限。
const PERMISSION_TIMEOUT_MS = 10 * 60 * 1000
const DEFAULT_STREAM_BATCH_INTERVAL_MS = 45
const LOG_AUTO_TRUNCATE_THRESHOLD_BYTES = 8 * 1024 * 1024
const LOG_AUTO_TRUNCATE_MAX_BYTES = 2 * 1024 * 1024
const LOG_AUTO_TRUNCATE_MAX_EVENTS = 400

function readOrchestrationEnabled() {
  try { return require('./settingsFacade').getOrchestrationEnabled() } catch (_) { return true }
}

function readOrchestrationModelControlEnabled() {
  try { return require('./settingsFacade').getOrchestrationModelControlEnabled() } catch (_) { return true }
}

function safeSend(sender, channel, payload) {
  try {
    if (sender && !sender.isDestroyed?.()) sender.send(channel, payload)
  } catch (_) {}
}

/**
 * 安装进度与结束事件发给所有窗口：发起安装的设置页关掉之后，共享设置页或面板里的另一个
 * 设置实例仍然要能看到进度并取消，不能只回给发起的那一个 webContents。
 */
function broadcastToAllWindows(channel, payload) {
  try {
    for (const window of BrowserWindow?.getAllWindows() || []) {
      if (!window.isDestroyed?.() && !window.__mindcraftAuxiliaryWindow) safeSend(window.webContents, channel, payload)
    }
  } catch (_) {}
}

function settleWithin(promise, milliseconds) {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve({ timedOut: true }), milliseconds)
    timer.unref?.()
    Promise.resolve(promise).then(
      value => { clearTimeout(timer); resolve({ timedOut: false, value }) },
      error => { clearTimeout(timer); resolve({ timedOut: false, error }) },
    )
  })
}

function nextRunIdFactory() {
  let sequence = 0
  return () => `agy-${Date.now().toString(36)}-${++sequence}`
}

function toAcpPromptContent({ prompt = '', images = [] } = {}) {
  const content = [{ type: 'text', text: String(prompt || '') }]
  for (const image of Array.isArray(images) ? images : []) {
    const data = String(image?.data || image?.base64 || '')
    const mimeType = String(image?.mimeType || image?.mediaType || '')
    if (!data || !mimeType) throw Object.assign(new Error('Every Antigravity image requires base64 data and mimeType'), { code: 'AGY_INVALID_IMAGE' })
    // base64 约 4/3 倍；在解码前限制，避免超大附件进入 ACP ndjson。
    if (data.length > 28 * 1024 * 1024) throw Object.assign(new Error('Antigravity image exceeds the 20 MiB input limit'), { code: 'AGY_IMAGE_TOO_LARGE' })
    content.push({ type: 'image', data, mimeType })
  }
  return content
}

function extractConversationLogMetricsSnapshot(events = []) {
  let latestModel = ''
  let latestContextUsed = null
  let latestContextSize = 0
  let latestTurnRunId = ''
  let latestTurnTokens = null

  for (const ev of Array.isArray(events) ? events : []) {
    if (ev?.type !== 'metrics') continue
    if (typeof ev.model === 'string' && ev.model.trim()) latestModel = ev.model.trim()
    const used = ev.contextUsed ?? ev.contextUsage
    if (Number.isFinite(Number(used)) && Number(used) >= 0) latestContextUsed = Math.round(Number(used))
    const size = ev.contextSize ?? ev.contextWindow
    if (Number.isFinite(Number(size)) && Number(size) > 0) latestContextSize = Math.round(Number(size))

    const hasTokens = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens']
      .some(key => Object.prototype.hasOwnProperty.call(ev, key))
    const runId = String(ev._runId || '')
    if (hasTokens) {
      const prevDur = (latestTurnTokens && runId && runId === latestTurnRunId) ? latestTurnTokens.durationMs : 0
      const nextDur = Number(ev.durationMs) > 0 ? Math.round(Number(ev.durationMs)) : prevDur
      latestTurnRunId = runId
      latestTurnTokens = {
        inputTokens: Math.max(0, Math.round(Number(ev.inputTokens) || 0)),
        outputTokens: Math.max(0, Math.round(Number(ev.outputTokens) || 0)),
        cacheReadTokens: Math.max(0, Math.round(Number(ev.cacheReadTokens) || 0)),
        cacheCreationTokens: Math.max(0, Math.round(Number(ev.cacheCreationTokens) || 0)),
        ...(nextDur > 0 ? { durationMs: nextDur } : {}),
      }
    } else if (Number(ev.durationMs) > 0) {
      const dur = Math.round(Number(ev.durationMs))
      if (latestTurnTokens && (!runId || !latestTurnRunId || runId === latestTurnRunId)) {
        latestTurnTokens = { ...latestTurnTokens, durationMs: dur }
      } else if (!latestTurnTokens) {
        latestTurnRunId = runId
        latestTurnTokens = { durationMs: dur }
      }
    }
  }

  if (!latestContextSize && latestModel) {
    latestContextSize = getAntigravityContextWindowForModel(latestModel)
  }
  if (latestContextUsed === null && !(latestContextSize > 0) && !latestTurnTokens) return null

  return {
    ...(latestModel ? { model: latestModel } : {}),
    ...(latestTurnTokens || {}),
    ...(latestContextUsed !== null ? { contextUsed: latestContextUsed } : {}),
    ...(latestContextSize > 0 ? { contextSize: latestContextSize } : {}),
  }
}

function permissionOption(request, allow) {
  const options = Array.isArray(request.options) ? request.options : []
  return options.find(option => option?.kind === (allow ? 'allow_once' : 'reject_once'))
    || options.find(option => option?.optionId === (allow ? 'allow' : 'deny'))
    || null
}

function createAntigravityAgent({
  runtimeConfig = defaultAntigravityRuntimeConfig,
  manager: providedManager = null,
  idleTtlMs,
  maxIdleTransports,
  streamBatchIntervalMs = DEFAULT_STREAM_BATCH_INTERVAL_MS,
  getFullEnvImpl = getFullEnv,
  findExecutable = findGlobalAntigravityPathAsync,
  getCapabilities = getAntigravityCapabilities,
  checkReadiness = checkAntigravityReadiness,
  userDataDir = () => getMindCraftUserDataDir(),
  conversationLogFactory = createConversationLog,
  readHistory = readAntigravityHistory,
  nextRunId = nextRunIdFactory(),
  permissionTimeoutMs = PERMISSION_TIMEOUT_MS,
  finalizeLimitMs = RUN_FINALIZE_LIMIT_MS,
  loginHostFactory = createAntigravityLoginHost,
  probeLoginStatusImpl = probeAntigravityLoginStatus,
  logoutImpl = logoutAntigravity,
  authWindowOpenerFactory = createAntigravityAuthWindowOpener,
  execFileImpl,
  // 测试注入：假的 https 与更短的超时 / 进度间隔。生产环境不传，用的是 installAntigravityCli 的默认值。
  installCliOptions = {},
  getOrchestrationEnabled = readOrchestrationEnabled,
  getOrchestrationModelControlEnabled = readOrchestrationModelControlEnabled,
  orchestratorBridgeFactory = startOrchestratorHttpBridge,
  // 安装进度事件的广播目标。生产环境是所有窗口；测试里换成收集器。
  broadcast = broadcastToAllWindows,
} = {}) {
  const runs = new Map()
  const bindings = new Map()
  const lockedTitles = new Map()
  const sessionSelections = new Map()
  const pendingPermissions = new Map()
  const replayFingerprints = new Map()
  const logs = new Map()
  const sessionActivityMs = new Map()
  const manager = providedManager || new AntigravityTransportManager({ idleTtlMs, maxIdleTransports })
  if (manager && typeof manager === 'object' && 'externalIsBusy' in manager && !manager.externalIsBusy) {
    manager.externalIsBusy = (chatKey) => {
      const r = runs.get(chatKey)
      if (r && !r.streamClosed) return true
      for (const pending of pendingPermissions.values()) {
        if (pending.run?.chatKey === chatKey) return true
      }
      return false
    }
  }

  const READINESS_CACHE_TTL_MS = 30000
  const READINESS_CACHE_MAX = 16
  const READINESS_DEDUP_TIMEOUT_MS = 15000
  const SCAN_CACHE_TTL_MS = 20000
  const SCAN_CACHE_MAX = 32
  const SCAN_DEDUP_TIMEOUT_MS = 30000
  const readinessCache = new Map()
  const pendingReadiness = new Map()
  const scanRawCache = new Map()
  const pendingScans = new Map()

  function normalizeScanCacheKey(cwd = '') {
    const resolved = path.resolve(cwd || process.cwd())
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }

  function buildReadinessCacheKey(executablePath, runtime = {}) {
    const rawKey = String(runtime?.apiKey || '').trim()
    const keyDigest = rawKey
      ? crypto.createHash('sha256').update(rawKey).digest('hex').slice(0, 16)
      : ''
    return [
      String(executablePath || ''),
      String(runtime?.authMode || ''),
      String(runtime?.providerId || ''),
      String(runtime?.baseUrl || ''),
      keyDigest,
    ].join('\u0000')
  }

  function invalidateScanCache(cwd = '') {
    if (!cwd) {
      scanRawCache.clear()
      pendingScans.clear()
      return
    }
    const key = normalizeScanCacheKey(cwd)
    scanRawCache.delete(key)
    pendingScans.delete(key)
  }

  function invalidateReadinessCache() {
    readinessCache.clear()
    pendingReadiness.clear()
    clearAntigravityEndpointCache()
  }

  function invalidateRuntimeCaches() {
    invalidateReadinessCache()
    invalidateScanCache()
  }

  function rememberSessionSelection(chatKey, patch = {}) {
    const key = String(chatKey || '').trim()
    if (!key) return
    const previous = sessionSelections.get(key) || { model: '', thoughtLevel: '' }
    const rawModel = patch.model !== undefined ? String(patch.model || '').trim() : previous.model
    const parsedModel = parseBridgedClaudeModel(rawModel)
    const model = parsedModel ? parsedModel.baseModel : rawModel
    let thoughtLevel = patch.thoughtLevel !== undefined ? String(patch.thoughtLevel || '').trim() : ''
    if (!thoughtLevel && patch.thoughtLevel === undefined) {
      thoughtLevel = (parsedModel?.suffixEffort && !previous.thoughtLevel)
        ? parsedModel.suffixEffort
        : previous.thoughtLevel
    }
    const effectiveModel = model || previous.model || ''
    if (thoughtLevel && isBridgedClaudeModelId(effectiveModel)) {
      thoughtLevel = clampBridgedClaudeEffort(thoughtLevel, '')
    }
    if (!model && !thoughtLevel) return
    sessionSelections.set(key, {
      model: effectiveModel,
      thoughtLevel: thoughtLevel || previous.thoughtLevel || '',
    })
  }

  // 1.5.0 单会话持久化（SQLite sessions.runtime，绝不写 ~/.gemini）：
  // 供重启后恢复编排/UI 指定的模型与思考强度，以及 orchestrate_list_sessions/status 读取。
  async function readPersistedSessionSelection(chatKey, { cliSessionId = '', filePath = '' } = {}) {
    const key = String(chatKey || '').trim()
    const cliId = String(cliSessionId || (key ? bindings.get(key) : '') || '').trim()
    const fp = String(filePath || (cliId ? getAntigravityTranscriptPath(cliId) : '') || '').trim()
    if (!key && !cliId && !fp) return null
    try {
      const { getDb } = require('./db')
      const { getSession, findByProviderScan } = require('./sessionRepository')
      const db = await getDb({ userDataDir: userDataDir() })
      if (!db) return null
      const byKey = key ? getSession(db, key, { registryFallback: false }) : null
      const rec = byKey || ((cliId || fp) ? findByProviderScan(db, 'antigravity', { cliSessionId: cliId, filePath: fp }) : null)
      const rt = rec?.runtime
      if (!rt || (!rt.model && !rt.effort && !rt.reasoningEffort)) return null
      const rawModel = String(rt.model || '').trim()
      const parsed = parseBridgedClaudeModel(rawModel)
      const model = parsed ? parsed.baseModel : (rawModel === BRIDGED_CLAUDE_CARRIER_MODEL ? '' : rawModel)
      let thoughtLevel = String(rt.effort || rt.reasoningEffort || '').trim()
      if (!thoughtLevel && parsed?.suffixEffort) thoughtLevel = parsed.suffixEffort
      if (thoughtLevel && isBridgedClaudeModelId(model)) thoughtLevel = clampBridgedClaudeEffort(thoughtLevel, '')
      if (!model && !thoughtLevel) return null
      return { model, thoughtLevel }
    } catch (_) {
      return null
    }
  }

  async function persistSessionSelectionToDb(chatKey, { cliSessionId = '', filePath = '', model = '', thoughtLevel = '' } = {}) {
    const key = String(chatKey || '').trim()
    if (!key) return
    const rawModel = String(model || '').trim()
    const parsed = parseBridgedClaudeModel(rawModel)
    const cleanModel = parsed ? parsed.baseModel : (rawModel === BRIDGED_CLAUDE_CARRIER_MODEL ? '' : rawModel)
    let cleanThought = String(thoughtLevel || '').trim()
    if (cleanThought && isBridgedClaudeModelId(cleanModel)) cleanThought = clampBridgedClaudeEffort(cleanThought, '')
    if (!cleanModel && !cleanThought) return
    const cliId = String(cliSessionId || bindings.get(key) || '').trim()
    const fp = String(filePath || (cliId ? getAntigravityTranscriptPath(cliId) : '') || '').trim()
    try {
      const { getDb, persistDb } = require('./db')
      const { upsertRuntimeByProvider } = require('./sessionRepository')
      const db = await getDb({ userDataDir: userDataDir() })
      if (!db) return
      const res = upsertRuntimeByProvider(db, {
        agent: 'antigravity',
        chatKey: key,
        cliSessionId: cliId,
        filePath: fp,
        runtime: {
          model: cleanModel,
          effort: cleanThought || undefined,
        },
      })
      if (res?.ok) await persistDb()
    } catch (_) {}
  }

  function syncSelectionsFromPanelState(state) {
    for (const project of Array.isArray(state?.projects) ? state.projects : []) {
      for (const chat of Array.isArray(project?.chats) ? project.chats : []) {
        const chatKey = String(chat?.sessionId || '').trim()
        if (!chatKey) continue
        const existing = sessionSelections.get(chatKey)
        const model = String(chat?.model || '').trim()
        const thoughtLevel = String(chat?.effort || chat?.thoughtLevel || '').trim()
        rememberSessionSelection(chatKey, {
          ...(model && (chat?._modelExplicit || !existing?.model) ? { model } : {}),
          ...(thoughtLevel && (chat?._effortExplicit || !existing?.thoughtLevel) ? { thoughtLevel } : {}),
        })
      }
    }
  }
  let ephemeralSequence = 0
  let panelStore = null
  let loginHostInstance = null
  let authWindowOpener = null
  // 进行中的 CLI 安装；CANCEL_INSTALL 靠它中止下载，安装结束时清空。
  let installController = null
  let orchestratorBridgePromise = null

  async function ensureOrchestratorBridge() {
    if (!orchestratorBridgePromise) {
      orchestratorBridgePromise = Promise.resolve().then(async () => {
        await warmMcpNodeRunner().catch(() => '')
        const orchestrator = require('./shared/orchestrator')
        return orchestratorBridgeFactory({
          dispatch: orchestrator.dispatchOrchestratorTool,
          describeTools: orchestrator.describeOrchestratorTools,
          describeInstructions: orchestrator.buildOrchestratorInstructions,
          log: message => console.log(`[antigravity-orchestrator] ${message}`),
        })
      }).catch(error => {
        orchestratorBridgePromise = null
        throw error
      })
    }
    return orchestratorBridgePromise
  }

  async function orchestratorMcpServersForRun(run) {
    if (!getOrchestrationEnabled()) return []
    try {
      const bridge = await ensureOrchestratorBridge()
      return buildAntigravityOrchestratorMcpServers({
        bridge,
        cwd: run.cwd,
        chatKey: run.chatKey,
        orchestration: run._orchestration,
        orchestrationModelControlEnabled: getOrchestrationModelControlEnabled(),
      })
    } catch (error) {
      // 不输出 ORCH_CTX / bridge token；注入失败仅降级本 turn 的工具，不阻断普通聊天。
      console.warn('[antigravity-orchestrator] MCP injection failed; continuing without orchestrator tools:', error?.code || error?.name || 'unknown')
      return []
    }
  }

  function getPanelStore() {
    if (!panelStore) panelStore = createAntigravityPanelStateStore({ userDataDir: userDataDir() })
    return panelStore
  }

  function conversationLogPath(chatKey) {
    const key = crypto.createHash('sha256').update(String(chatKey)).digest('hex').slice(0, 32)
    return path.join(userDataDir(), 'antigravity', 'conversations', `${key}.jsonl`)
  }

  function conversationLog(chatKey) {
    if (!logs.has(chatKey)) {
      logs.set(chatKey, conversationLogFactory({ filePath: conversationLogPath(chatKey) }))
    }
    return logs.get(chatKey)
  }

  function statFileSizeSafe(targetPath) {
    if (!targetPath) return 0
    try {
      const size = fs.statSync(targetPath).size
      return Number.isFinite(size) && size > 0 ? size : 0
    } catch (_) {
      return 0
    }
  }

  function resolveSessionFileSize({ cliSessionId = '', chatKey = '', transcriptPath = '' } = {}) {
    const officialPath = transcriptPath || (cliSessionId ? getAntigravityTranscriptPath(cliSessionId) : '')
    const officialSize = statFileSizeSafe(officialPath)
    if (officialSize > 0) return officialSize
    if (chatKey) {
      const existingLog = logs.get(chatKey)
      const logPath = existingLog?.filePath || conversationLogPath(chatKey)
      const logSize = statFileSizeSafe(logPath)
      if (logSize > 0) return logSize
    }
    return 0
  }

  function appendLog(chatKey, event) {
    if (!event || event._historyReplay) return
    // Skip high-frequency streaming intermediates to prevent JSONL write amplification:
    // - item.updated (reasoning / tool partial deltas; item.started / item.completed retain state)
    // - un-aggregated assistant token chunks (a single aggregated assistant entry is logged per segment)
    // - repeated capabilities snapshots
    if (event.type === 'item.updated') return
    if (event.type === 'assistant' && !event._aggregated) return
    if (event.type === 'system' && event.subtype === 'capabilities') return
    const { _aggregated, ...cleanEvent } = event
    const task = conversationLog(chatKey).append({ ...cleanEvent, loggedAt: new Date().toISOString() })
    task?.catch?.(() => {})
  }

  function maybeTruncateConversationLogAsync(chatKey) {
    const log = logs.get(chatKey)
    if (!log?.filePath || typeof log.truncate !== 'function') return
    void fs.promises.stat(log.filePath).then((st) => {
      if (st && st.size > LOG_AUTO_TRUNCATE_THRESHOLD_BYTES) {
        return log.truncate({
          maxEvents: LOG_AUTO_TRUNCATE_MAX_EVENTS,
          maxBytes: LOG_AUTO_TRUNCATE_MAX_BYTES,
        })
      }
      return null
    }).catch(() => {})
  }

  function listActiveRuns() {
    return [...runs.entries()].filter(([, run]) => !run.streamClosed).map(([chatKey, run]) => ({
      chatKey,
      runId: run.runId,
      cliSessionId: bindings.get(chatKey) || run.cliSessionId || '',
      startedAt: run.startedAt,
    }))
  }

  function lockSessionTitle({ chatKey = '', cliSessionId = '', title = '' } = {}) {
    const trimmed = String(title || '').trim()
    if (!trimmed) return
    const key = String(chatKey || '').trim()
    const cliId = String(cliSessionId || '').trim() || (key ? String(bindings.get(key) || '').trim() : '')
    if (key) lockedTitles.set(key, trimmed)
    if (cliId) {
      lockedTitles.set(`antigravity-session-${cliId}`, trimmed)
      for (const [boundChatKey, boundId] of bindings.entries()) {
        if (String(boundId) === cliId) lockedTitles.set(boundChatKey, trimmed)
      }
      for (const [runChatKey, activeRun] of runs.entries()) {
        if (String(activeRun?.cliSessionId || '') === cliId) lockedTitles.set(runChatKey, trimmed)
      }
    }
  }

  function isRunTitleLocked(run) {
    if (!run) return false
    if (lockedTitles.has(run.chatKey)) return true
    const cliId = String(run.cliSessionId || bindings.get(run.chatKey) || '').trim()
    return Boolean(cliId && lockedTitles.has(`antigravity-session-${cliId}`))
  }

  function extractAssistantMessageText(msg) {
    return (Array.isArray(msg?.message?.content) ? msg.message.content : [])
      .filter(block => block?.type === 'text')
      .map(block => String(block.text || ''))
      .join('')
  }

  function flushPendingMessages(run) {
    if (!run) return
    if (run.pendingBatchTimer) {
      clearTimeout(run.pendingBatchTimer)
      run.pendingBatchTimer = null
    }
    if (!run.pendingBatchQueue?.length) return
    const batch = run.pendingBatchQueue.splice(0)
    run.pendingItemIndexById?.clear()
    if (runs.get(run.chatKey) !== run || run.streamClosed) return
    for (const entry of batch) {
      safeSend(run.event?.sender, ANTIGRAVITY_CHANNELS.AGENT_MESSAGE, {
        sessionId: run.chatKey,
        msg: entry.payload,
      })
    }
  }

  function flushLoggedAssistant(run) {
    if (!run || !run.logAssistantText) return
    const text = run.logAssistantText
    const messageId = run.logAssistantMessageId || ''
    run.logAssistantText = ''
    run.logAssistantMessageId = ''
    appendLog(run.chatKey, {
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text }] },
      ...(messageId ? { _messageId: messageId } : {}),
      _runId: run.runId,
      _aggregated: true,
    })
  }

  function schedulePendingFlush(run) {
    if (streamBatchIntervalMs <= 0) {
      flushPendingMessages(run)
      return
    }
    if (run.pendingBatchTimer) return
    run.pendingBatchTimer = setTimeout(() => {
      flushPendingMessages(run)
    }, streamBatchIntervalMs)
  }

  function emitMessage(run, msg) {
    if (!msg || msg._historyReplay) return
    if (runs.get(run.chatKey) !== run || run.streamClosed) return
    if (msg.type === 'system' && msg.subtype === 'session_info' && isRunTitleLocked(run)) return

    if (msg.type === 'assistant') {
      const deltaText = extractAssistantMessageText(msg)
      if (deltaText) {
        run.logAssistantText = (run.logAssistantText || '') + deltaText
        if (msg._messageId && !run.logAssistantMessageId) run.logAssistantMessageId = msg._messageId
      }
      const queue = run.pendingBatchQueue
      const last = queue.length > 0 ? queue[queue.length - 1] : null
      if (last && last.kind === 'assistant') {
        last.text += deltaText
        last.payload = {
          ...last.payload,
          ...(msg._messageId ? { _messageId: msg._messageId } : {}),
          message: {
            ...(last.payload.message || {}),
            role: 'assistant',
            content: [{ type: 'text', text: last.text }],
          },
        }
      } else {
        queue.push({
          kind: 'assistant',
          text: deltaText,
          payload: {
            ...msg,
            _runId: run.runId,
            message: {
              ...(msg.message || {}),
              role: 'assistant',
              content: [{ type: 'text', text: deltaText }],
            },
          },
        })
      }
      schedulePendingFlush(run)
      return
    }

    if (msg.type === 'item.updated') {
      const itemId = String(msg.item?.call_id || msg.item?.id || '')
      const payload = { ...msg, _runId: run.runId }
      if (itemId && run.pendingItemIndexById.has(itemId)) {
        const idx = run.pendingItemIndexById.get(itemId)
        run.pendingBatchQueue[idx].payload = payload
      } else {
        const idx = run.pendingBatchQueue.length
        run.pendingBatchQueue.push({ kind: 'item.updated', itemId, payload })
        if (itemId) run.pendingItemIndexById.set(itemId, idx)
      }
      schedulePendingFlush(run)
      return
    }

    // Boundary events (item.started, item.completed, turn.completed, system, user, etc.)
    // must synchronously flush queued streaming frames first to guarantee strict ordering.
    flushPendingMessages(run)
    flushLoggedAssistant(run)
    const payload = { ...msg, _runId: run.runId }
    safeSend(run.event?.sender, ANTIGRAVITY_CHANNELS.AGENT_MESSAGE, { sessionId: run.chatKey, msg: payload })
    appendLog(run.chatKey, payload)
  }

  async function bindLockedSessionTitle(run) {
    const chatKey = String(run?.chatKey || '').trim()
    const cliSessionId = String(run?.cliSessionId || bindings.get(chatKey) || '').trim()
    if (!chatKey) return
    const syntheticKey = cliSessionId ? `antigravity-session-${cliSessionId}` : ''
    let titleToLock = String(
      run?.sessionName
      || lockedTitles.get(chatKey)
      || (syntheticKey ? lockedTitles.get(syntheticKey) : '')
      || '',
    ).trim()
    try {
      const { getDb, persistDb } = require('./db')
      const { findByProviderScan, getSession, setSessionTitle } = require('./sessionRepository')
      const db = await getDb({ userDataDir: userDataDir() })
      if (db) {
        const filePath = cliSessionId ? getAntigravityTranscriptPath(cliSessionId) : ''
        const existingByKey = getSession(db, chatKey, { registryFallback: false })
        const existingByProvider = cliSessionId
          ? findByProviderScan(db, 'antigravity', { cliSessionId, filePath })
          : null
        if (existingByKey?.titleSource === 'user' && existingByKey?.title) {
          titleToLock = String(existingByKey.title).trim()
        } else if (existingByProvider?.titleSource === 'user' && existingByProvider?.title) {
          titleToLock = String(existingByProvider.title).trim()
        }
        if (titleToLock) {
          lockSessionTitle({ chatKey, cliSessionId, title: titleToLock })
          if (existingByProvider?.chatKey) {
            lockSessionTitle({ chatKey: existingByProvider.chatKey, cliSessionId, title: titleToLock })
          }
          const targetKey = existingByProvider?.chatKey || chatKey
          const result = setSessionTitle(db, targetKey, titleToLock, {
            agent: 'antigravity',
            cwd: run.cwd,
            ...(cliSessionId ? {
              cliSessionId,
              filePath,
            } : {}),
          })
          if (result?.ok) await persistDb()
          return
        }
      }
    } catch (_) {}
    if (titleToLock) lockSessionTitle({ chatKey, cliSessionId, title: titleToLock })
  }

  function emitMetrics(run, sample, meta = {}) {
    if (meta.replay || runs.get(run.chatKey) !== run || run.streamClosed) return
    if (meta.scope === 'turn-final') {
      flushPendingMessages(run)
      flushLoggedAssistant(run)
    }
    const effectiveModel = sample?.model || run.model || ''
    const fallbackContextSize = (
      sample?.contextSize === undefined
      && sample?.contextWindow === undefined
    ) ? getAntigravityContextWindowForModel(effectiveModel) : 0
    const payload = {
      sessionId: run.chatKey,
      model: effectiveModel,
      source: meta.source || 'usage_update',
      scope: meta.scope || 'turn-live',
      ...(fallbackContextSize > 0 ? { contextSize: fallbackContextSize } : {}),
      ...sample,
      _runId: run.runId,
    }
    safeSend(run.event?.sender, ANTIGRAVITY_CHANNELS.AGENT_METRICS, payload)
    appendLog(run.chatKey, { type: 'metrics', ...payload })
  }

  function clearPermission(key) {
    const pending = pendingPermissions.get(key)
    if (!pending) return
    clearTimeout(pending.timer)
    pendingPermissions.delete(key)
  }

  function cancelRunPermissions(run) {
    for (const [key, pending] of [...pendingPermissions]) {
      if (pending.run !== run) continue
      clearPermission(key)
      try { pending.request.cancel() } catch (_) {}
    }
  }

  function handlePermissionRequest(chatKey, request) {
    const run = runs.get(chatKey)
    if (!run || run.streamClosed) {
      try { request.cancel() } catch (_) {}
      return undefined
    }
    flushPendingMessages(run)
    const policy = run.permissionPolicy
    // host-auto 也不改变 worker 防递归：隐藏写编排工具仍 fail-closed，不能借 allow policy 执行。
    const orchestratorPermission = identifyOrchestratorMcpPermission(request)
    if (policy === 'allow' && run.orchestrationMcpInjected === true
      && orchestratorPermission?.write && run.orchestrationAllowWrite !== true) {
      const deny = permissionOption(request, false)
      try { deny ? request.respond(deny.optionId) : request.cancel() } catch (_) {}
      return undefined
    }
    if (policy === 'allow' || policy === 'deny') {
      const option = permissionOption(request, policy === 'allow')
      if (option) request.respond(option.optionId)
      else request.cancel()
      return undefined
    }
    // 内置编排 MCP（mindcraft-orchestrator）是宿主可信工具：正常 turn 的编排读写与
    // worker turn 的只读 list/status 直接允许，不再弹权限卡；第三方 MCP / 命令 / 文件仍走回调。
    if (shouldAutoAllowOrchestratorPermission(request, {
      orchestrationMcpInjected: run.orchestrationMcpInjected === true,
      allowWrite: run.orchestrationAllowWrite === true,
    })) {
      const allow = permissionOption(request, true)
      if (allow) {
        try { request.respond(allow.optionId) } catch (_) {}
        return undefined
      }
    }
    const key = `${chatKey}:${typeof request.id}:${String(request.id)}`
    const timer = setTimeout(() => {
      const pending = pendingPermissions.get(key)
      if (!pending) return
      clearPermission(key)
      const deny = permissionOption(request, false)
      try { deny ? request.respond(deny.optionId) : request.cancel() } catch (_) {}
      // 超时已自动拒绝；通知渲染端把权限卡收尾为超时错误，不能继续显示可点击按钮或误写成“用户拒绝”。
      safeSend(run.event?.sender, ANTIGRAVITY_CHANNELS.PERMISSION_REQUEST, {
        sessionId: chatKey,
        runId: run.runId,
        expired: true,
        reason: 'timeout',
        request: permissionRequestToEvent(request),
      })
    }, permissionTimeoutMs)
    timer.unref?.()
    pendingPermissions.set(key, { run, request, timer })
    safeSend(run.event?.sender, ANTIGRAVITY_CHANNELS.PERMISSION_REQUEST, {
      sessionId: chatKey,
      runId: run.runId,
      request: permissionRequestToEvent(request),
    })
    return undefined
  }

  function accountEnvironment() {
    return omitEnvironmentKeys(getFullEnvImpl(), ['GEMINI_API_KEY', 'GOOGLE_GEMINI_BASE_URL'])
  }

  function getAuthWindowOpener() {
    if (!authWindowOpener) {
      authWindowOpener = authWindowOpenerFactory({
        BrowserWindow,
        getParentWindow: () => (typeof BrowserWindow?.getFocusedWindow === 'function' ? BrowserWindow.getFocusedWindow() : null),
        session,
        shell,
      })
    }
    return authWindowOpener
  }

  async function resolveCachedReadiness(executablePath, runtime) {
    const cacheKey = buildReadinessCacheKey(executablePath, runtime)
    const now = Date.now()
    const cached = readinessCache.get(cacheKey)
    if (cached) {
      if (cached.expiresAt > now) return { ...cached.value }
      readinessCache.delete(cacheKey)
    }
    const inflight = pendingReadiness.get(cacheKey)
    if (inflight) {
      const result = await inflight
      return result ? { ...result } : result
    }
    const task = Promise.resolve().then(() => checkReadiness({
      executablePath,
      ...runtime,
      env: runtime.authMode === 'account' ? accountEnvironment() : getFullEnvImpl(),
    })).then((result) => {
      if (result?.ready === true) {
        if (readinessCache.size >= READINESS_CACHE_MAX && !readinessCache.has(cacheKey)) {
          readinessCache.delete(readinessCache.keys().next().value)
        }
        readinessCache.set(cacheKey, {
          value: { ...result },
          expiresAt: Date.now() + READINESS_CACHE_TTL_MS,
        })
      }
      return result
    })
    const result = await trackDedup(pendingReadiness, cacheKey, task, READINESS_DEDUP_TIMEOUT_MS)
    return result ? { ...result } : result
  }

  async function prepareRuntime() {
    const executablePath = await findExecutable()
    if (!executablePath) throw Object.assign(new Error('Antigravity CLI (agy) was not found'), { code: 'AGY_CLI_NOT_FOUND' })
    const capability = await getCapabilities(executablePath, { env: getFullEnvImpl(), includeLoginStatus: false })
    if (!capability.compatible) {
      throw Object.assign(new Error(`Antigravity CLI is incompatible; missing: ${(capability.missing || []).join(', ')}`), { code: 'AGY_CLI_INCOMPATIBLE' })
    }
    const runtime = await runtimeConfig.readRequestRuntime()
    const readiness = await resolveCachedReadiness(executablePath, runtime)
    if (!readiness.ready) {
      // 没有启用中的渠道：真实原因不是“Key 没填”，直接给出可以照着做的说明。
      const message = readiness.reason === 'no_active_channel'
        ? lt('antigravity.noActiveChannel')
        : `Antigravity is not ready: ${readiness.reason}`
      throw Object.assign(new Error(message), { code: 'AGY_NOT_READY', readiness })
    }
    return { executablePath, capability, runtime, readiness }
  }

  async function finalizeRun(run, reason) {
    if (run.finalizing || run.finalized) return
    run.finalizing = true
    flushPendingMessages(run)
    flushLoggedAssistant(run)
    if (run.onSessionUpdate) run.transport?.removeListener('sessionUpdate', run.onSessionUpdate)
    if (run.onResumeFallback) run.transport?.removeListener('resumeFallback', run.onResumeFallback)
    cancelRunPermissions(run)
    if (run.closeTransport && run.transport) {
      await settleWithin(manager.close(run.chatKey), finalizeLimitMs)
    }
    // 旧 finalizer 在 await 后必须重新核对 ownership；替换后的 run 不由它收尾或推送。
    if (runs.get(run.chatKey) !== run) return
    flushPendingMessages(run)
    flushLoggedAssistant(run)
    run.finalized = true
    run.finalizing = false
    run.streamClosed = true
    run.transport = null
    const cliSessionId = bindings.get(run.chatKey) || run.cliSessionId || ''
    if (cliSessionId) sessionActivityMs.set(cliSessionId, Date.now())
    manager.setBusy?.(run.chatKey, false)
    maybeTruncateConversationLogAsync(run.chatKey)
    if (run.doneSent) return
    run.doneSent = true
    const candidate = cliSessionId ? getAntigravityTranscriptPath(cliSessionId) : ''
    const fileSize = resolveSessionFileSize({ cliSessionId, chatKey: run.chatKey, transcriptPath: candidate })
    const donePayload = {
      sessionId: run.chatKey,
      cliSessionId,
      filePath: candidate && fs.existsSync(candidate) ? candidate : '',
      fileSize,
      reason,
      runId: run.runId,
    }
    safeSend(run.event?.sender, ANTIGRAVITY_CHANNELS.AGENT_DONE, donePayload)
    // 编排等待、队列出队与完成推送共用这一 done 观察点；IPC 推送失败也不能断编排。
    try { require('./shared/orchestrator').notifyOrchestratorTurnDone(donePayload) } catch (_) {}
  }

  async function executeRun(run, prepared) {
    let reason = 'failed'
    try {
      const mcpServers = await orchestratorMcpServersForRun(run)
      run.orchestrationMcpInjected = Array.isArray(mcpServers) && mcpServers.some(server => isOrchestratorMcpServerName(server?.name))
      run.orchestrationAllowWrite = orchestrationAllowsWrite(run._orchestration)
      const effectiveRuntime = (
        prepared.runtime?.authMode !== 'account'
        && antigravityEndpointKind(prepared.runtime?.baseUrl) !== 'official'
        && isBridgedClaudeModelId(run.requestedModel || run.model)
      )
        ? { ...prepared.runtime, enableClaudeRelay: true }
        : prepared.runtime
      const transport = manager.acquire(run.chatKey, {
        executablePath: prepared.executablePath,
        runtime: effectiveRuntime,
        env: getFullEnvImpl(),
        mcpServers,
        onPermissionRequest: request => handlePermissionRequest(run.chatKey, request),
      })
      run.transport = transport
      run.onSessionUpdate = event => {
        if (runs.get(run.chatKey) === run && !run.streamClosed) run.transformer.write(event)
      }
      run.onResumeFallback = event => emitMessage(run, {
        type: 'system', subtype: 'notice', reason: event.reason,
        message: { content: [{ type: 'text', text: 'The previous Antigravity session was not found; a new session was created because resumeFallback=new was explicit.' }] },
      })
      transport.on('sessionUpdate', run.onSessionUpdate)
      transport.on('resumeFallback', run.onResumeFallback)

      await bindLockedSessionTitle(run)
      if (runs.get(run.chatKey) !== run) return
      const previousCliSessionId = run.cliSessionId
      const previousBoundId = bindings.get(run.chatKey) || ''
      const willReuseLoaded = Boolean(
        run.cliSessionId
        && typeof transport.canReuseLoadedSession === 'function'
        && transport.canReuseLoadedSession({ cwd: run.cwd, cliSessionId: run.cliSessionId, mcpServers }),
      )
      if (run.cliSessionId && !willReuseLoaded) run.transformer.beginReplay()
      const started = await transport.start({
        cwd: run.cwd,
        cliSessionId: run.cliSessionId,
        resumeFallback: run.resumeFallback,
        readiness: prepared.readiness,
        signal: run.abortController.signal,
        mcpServers,
      })
      if (runs.get(run.chatKey) !== run) return
      run.cliSessionId = started.sessionId
      bindings.set(run.chatKey, started.sessionId)
      sessionActivityMs.set(started.sessionId, Date.now())
      if (!previousCliSessionId || previousCliSessionId !== started.sessionId || previousBoundId !== started.sessionId || started.fellBack) {
        invalidateScanCache(run.cwd)
      }
      await bindLockedSessionTitle(run)
      // 聊天回合用容忍模式：渠道或会话里记着的模型 / 思考档位 / 模式不在这次会话的可选清单里时
      //（例如 CLI 升级后清单变了），不再整轮拒绝，而是沿用会话当前值继续，并在下面给出可见提示。
      const capabilities = await transport.applySelections({
        model: run.model,
        thoughtLevel: run.thoughtLevel,
        runMode: run.runMode,
        // 渠道和会话都没存档位时（含 API Key 与 Google 账号登录模式）显式下发 high：
        // 新会话 CLI 默认 gemini-3.1-pro · low，只换型号会停在 low；新型号支持 high 时默认用 high。
        defaultThoughtLevel: ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL,
      }, { tolerant: true })
      const modelRejected = Array.isArray(capabilities.ignored) && capabilities.ignored.some(item => item?.field === 'model')
      const thoughtRejected = Array.isArray(capabilities.ignored) && capabilities.ignored.some(item => item?.field === 'thoughtLevel')
      const liveModel = capabilities.configOptions?.find(option => option.id === 'model')?.currentValue
        || capabilities.models?.currentModelId
        || ''
      const liveThought = capabilities.configOptions?.find(option => option.id === 'thought_level')?.currentValue || ''
      const requestedBridged = (
        !modelRejected
        && (shouldEnableClaudeRelayProxy(effectiveRuntime) || Array.isArray(capabilities.bridgedClaudeModels))
      )
        ? parseBridgedClaudeModel(run.requestedModel || run.model)
        : null
      if (requestedBridged && (!liveModel || liveModel === BRIDGED_CLAUDE_CARRIER_MODEL || liveModel === requestedBridged.baseModel)) {
        run.model = requestedBridged.baseModel
      } else {
        run.model = liveModel || run.model
      }
      rememberSessionSelection(run.chatKey, {
        model: (!modelRejected && run.requestedModel) ? run.requestedModel : (sessionSelections.get(run.chatKey)?.model || run.model || ''),
        thoughtLevel: (!thoughtRejected && run.thoughtLevel)
          ? run.thoughtLevel
          : (sessionSelections.get(run.chatKey)?.thoughtLevel || (liveThought === ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL ? liveThought : '')),
      })
      const savedSelection = sessionSelections.get(run.chatKey)
      void persistSessionSelectionToDb(run.chatKey, {
        cliSessionId: started.sessionId,
        filePath: getAntigravityTranscriptPath(started.sessionId),
        model: savedSelection?.model || run.model || '',
        thoughtLevel: savedSelection?.thoughtLevel || run.thoughtLevel || '',
      })
      emitMessage(run, {
        type: 'system', subtype: 'init', session_id: started.sessionId,
        model: run.model || '',
        models: capabilities.models || null,
        modes: capabilities.modes || null,
        configOptions: capabilities.configOptions || [],
        ...(Array.isArray(capabilities.bridgedClaudeModels) ? { bridgedClaudeModels: capabilities.bridgedClaudeModels } : {}),
        agentCapabilities: capabilities.agentCapabilities || null,
        // CLI 报告的 `/` 命令清单；之后若有更新，仍经 capabilities 系统消息送达。
        availableCommands: capabilities.availableCommands || [],
        protocolVersion: capabilities.protocolVersion,
        apiKeySource: prepared.runtime.source,
        resumed: started.resumed,
        fellBack: started.fellBack,
        hostRunMode: run.runMode,
        hostAutoApprove: run.permissionPolicy === 'allow',
      })
      if (Array.isArray(capabilities.ignored) && capabilities.ignored.length) {
        // 放在 init 之后：渲染端先拿到会话的真实选项，再显示“要的是哪个、实际用了哪个”。
        const ignored = capabilities.ignored.map(item => ({
          field: String(item.field || ''),
          requested: String(item.requested || ''),
          used: String(item.used || ''),
        }))
        emitMessage(run, {
          type: 'system', subtype: 'notice', reason: 'selection_not_offered', ignored,
          message: { content: [{ type: 'text', text: ignored.map(item => `The current Antigravity session does not offer ${item.field} "${item.requested}"; this turn used "${item.used}".`).join(' ') }] },
        })
      }
      if (run.abortRequested || run.abortController.signal.aborted) {
        run.closeTransport = true
        reason = 'aborted'
        return
      }
      appendLog(run.chatKey, {
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: String(run.prompt || '') }] },
        images: run.images.map(image => ({ mimeType: image.mimeType || image.mediaType || '', base64Length: String(image.data || image.base64 || '').length })),
        _runId: run.runId,
      })
      const result = await transport.prompt(toAcpPromptContent(run), { idleTimeoutMs: run.turnIdleTimeoutMs })
      const completedAt = Date.now()
      const durationMs = Number(run.startedAt) > 0 ? Math.max(0, completedAt - Number(run.startedAt)) : 0
      const terminal = run.transformer.complete(result, {
        sessionId: started.sessionId,
        durationMs,
        completedAt,
      })
      if (runs.get(run.chatKey) === run && !run.streamClosed) {
        emitMetrics(run, { durationMs, completedAt }, { source: 'turn-duration', scope: 'turn-final' })
      }
      reason = terminal.success ? 'completed' : (terminal.subtype === 'aborted' ? 'aborted' : 'failed')
    } catch (error) {
      const publicError = publicTransportError(error, {
        apiKey: prepared.runtime.apiKey,
        oauthTriggered: run.transport?.oauthTriggered,
        idleTimedOut: run.transport?.idleTimedOut,
      })
      // idle 看门狗也通过 AbortController 结束 prompt；它不是用户主动停止。
      // 必须先保留 transport 的公开错误分类，否则 UI 会把超时误写成“已中断”并隐藏真实错误。
      reason = run.abortRequested ? 'aborted'
        : (publicError.code === 'AGY_OAUTH_REQUIRED' ? 'oauth_required'
          : (publicError.code === 'AGY_TURN_IDLE_TIMEOUT' ? 'failed'
            : (error?.name === 'AbortError' ? 'aborted' : 'failed')))
      run.closeTransport = true
      if (reason !== 'aborted') {
        emitMessage(run, {
          type: 'system', subtype: 'error', code: publicError.code,
          message: { content: [{ type: 'text', text: publicError.message }] },
        })
      }
    } finally {
      await finalizeRun(run, reason)
    }
  }

  async function handleAgentQuery(event, payload = {}) {
    const chatKey = String(payload.sessionId || payload.chatKey || '').trim()
    if (!chatKey) return { accepted: false, reason: 'missing_session_id' }
    const existing = runs.get(chatKey)
    if (existing && !existing.streamClosed) return { accepted: false, reason: 'session_already_running' }
    const run = {
      chatKey,
      runId: nextRunId(),
      event,
      prompt: String(payload.prompt || ''),
      images: Array.isArray(payload.images) ? payload.images : [],
      cwd: path.resolve(payload.cwd || process.cwd()),
      cliSessionId: bindings.get(chatKey) || String(payload.cliSessionId || '').trim(),
      resumeFallback: payload.resumeFallback === 'new' || payload.allowNewSessionOnMissing === true ? 'new' : 'error',
      model: String(payload.model || '').trim(),
      requestedModel: String(payload.model || '').trim(),
      thoughtLevel: String(payload.thoughtLevel ?? payload.effort ?? '').trim(),
      runMode: String(payload.runMode || '').trim(),
      permissionPolicy: payload.permissionPolicy || (payload.autoApprove === true ? 'allow' : 'callback'),
      turnIdleTimeoutMs: payload.turnIdleTimeoutMs,
      sessionName: String(payload.sessionName || '').trim(),
      _orchestration: payload._orchestration && typeof payload._orchestration === 'object' ? payload._orchestration : null,
      orchestrationMcpInjected: false,
      orchestrationAllowWrite: false,
      abortController: new AbortController(),
      abortRequested: false,
      closeTransport: false,
      startedAt: Date.now(),
      streamClosed: false,
      doneSent: false,
      pendingBatchQueue: [],
      pendingItemIndexById: new Map(),
      pendingBatchTimer: null,
      logAssistantText: '',
      logAssistantMessageId: '',
      transformer: null,
      transport: null,
    }
    run.transformer = createAcpSessionTransformer({
      replaySeen: replayFingerprints.get(chatKey) || new Set(),
      onEvent: msg => emitMessage(run, msg),
      onMetrics: (sample, meta) => emitMetrics(run, sample, meta),
    })
    replayFingerprints.set(chatKey, run.transformer.replaySeen)
    if (run.sessionName) lockedTitles.set(chatKey, run.sessionName)
    runs.set(chatKey, run)
    manager.setBusy?.(chatKey, true)

    let prepared
    try {
      prepared = await prepareRuntime()
      let remembered = sessionSelections.get(chatKey) || null
      if (!remembered) {
        const persisted = await readPersistedSessionSelection(chatKey, { cliSessionId: run.cliSessionId })
        if (persisted) {
          rememberSessionSelection(chatKey, persisted)
          remembered = sessionSelections.get(chatKey) || persisted
        }
      }
      const commanderKey = String(payload?._orchestration?.by || '').trim()
      const commanderRemembered = (!run.cliSessionId && commanderKey && commanderKey !== 'orchestration-report')
        ? (sessionSelections.get(commanderKey) || null)
        : null
      const chosenModel = run.model || remembered?.model || commanderRemembered?.model || ''
      const chosenThoughtLevel = run.thoughtLevel || remembered?.thoughtLevel || commanderRemembered?.thoughtLevel || ''
      if (chosenModel || chosenThoughtLevel) {
        rememberSessionSelection(chatKey, {
          ...(chosenModel ? { model: chosenModel } : {}),
          ...(chosenThoughtLevel ? { thoughtLevel: chosenThoughtLevel } : {}),
        })
      }
      // 显式传参 > 当前会话最近已知选择 > 编排新建子会话继承指挥官选择 > provider 渠道默认。
      run.model = chosenModel || prepared.runtime.model || ''
      if (!run.requestedModel) run.requestedModel = run.model
      run.thoughtLevel = chosenThoughtLevel || prepared.runtime.thoughtLevel || ''
      if (shouldEnableClaudeRelayProxy({ ...prepared.runtime, model: run.model })) {
        const parsedBridged = parseBridgedClaudeModel(run.model)
        if (parsedBridged) {
          run.model = parsedBridged.baseModel
          run.requestedModel = parsedBridged.baseModel
          if (run.thoughtLevel) {
            run.thoughtLevel = clampBridgedClaudeEffort(run.thoughtLevel, '')
          } else if (parsedBridged.suffixEffort) {
            run.thoughtLevel = clampBridgedClaudeEffort(parsedBridged.suffixEffort, '')
          }
        }
      }
      run.runMode = normalizeAntigravityRunMode(run.runMode || prepared.runtime.runMode)
      // auto 是宿主权限策略：ACP 仍映射 accept-edits，但这轮所有 ACP 权限请求由宿主直接允许。
      run.permissionPolicy = payload.permissionPolicy
        || (payload.autoApprove === true || run.runMode === 'auto' ? 'allow' : 'callback')
    } catch (error) {
      if (runs.get(chatKey) === run) runs.delete(chatKey)
      manager.setBusy?.(chatKey, false)
      return { accepted: false, reason: error.code || 'preflight_failed', error: maskSecret(error.message, '') }
    }
    if (run.abortRequested) {
      await finalizeRun(run, 'aborted')
      return { accepted: true, runId: run.runId, aborted: true }
    }
    executeRun(run, prepared).catch(() => {}) // executeRun 自身统一收尾；这里只防意外逃逸成未处理拒绝。
    return { accepted: true, runId: run.runId }
  }

  async function abortRun(chatKey) {
    const run = runs.get(chatKey)
    if (!run || run.streamClosed || run.finalizing) return { ok: false, reason: 'not_running' }
    if (run.abortRequested) return { ok: false, reason: 'already_aborting' }
    run.abortRequested = true
    run.abortController.abort()
    cancelRunPermissions(run)
    emitMessage(run, { type: 'system', subtype: 'abort', message: { content: [{ type: 'text', text: 'Aborted' }] } })
    try { await run.transport?.cancelSession() } catch (_) { run.closeTransport = true; run.transport?.terminate() }
    return { ok: true }
  }

  async function withEphemeralTransport(cwd, cliSessionId, callback, createSession = false) {
    const prepared = await prepareRuntime()
    const key = `__ephemeral_${Date.now()}_${++ephemeralSequence}`
    const transport = manager.acquire(key, { executablePath: prepared.executablePath, runtime: prepared.runtime, env: getFullEnvImpl() })
    try {
      if (cliSessionId || createSession) await transport.start({ cwd, cliSessionId, readiness: prepared.readiness })
      else await transport.connect(prepared.readiness)
      return await callback(transport)
    } finally {
      await settleWithin(manager.close(key), finalizeLimitMs)
    }
  }

  function findReusableIdleTransport(prepared) {
    if (!(manager?.transports instanceof Map)) return null
    const wantedBaseFp = prepared
      ? antigravityConfigFingerprint({ executablePath: prepared.executablePath, runtime: prepared.runtime })
      : ''
    for (const [chatKey, transport] of manager.transports.entries()) {
      if (!transport || transport.closed || transport.oauthTriggered) continue
      if (String(chatKey).startsWith('__ephemeral_')) continue
      if (typeof transport.listSessions !== 'function') continue
      const activeRun = runs.get(chatKey)
      if (activeRun && !activeRun.streamClosed) continue
      if (typeof manager.isBusy === 'function' && manager.isBusy(chatKey, transport)) continue
      if (transport.activePrompts > 0 || (transport.pendingPermissionRequests?.size || 0) > 0) continue
      const connected = typeof transport.isConnected === 'function'
        ? transport.isConnected()
        : Boolean(transport.sessionId)
      if (!connected) continue
      if (wantedBaseFp && transport.baseFingerprint && transport.baseFingerprint !== wantedBaseFp) continue
      return { chatKey, transport }
    }
    return null
  }

  // —— P3 编排 dep：复用同一份 ACP 就绪判定、transport 与 run 生命周期 ——

  async function fetchRawAcpSessions(cwd) {
    const resolvedCwd = path.resolve(cwd || process.cwd())
    const scanKey = normalizeScanCacheKey(resolvedCwd)
    const now = Date.now()
    const cached = scanRawCache.get(scanKey)
    if (cached) {
      if (cached.expiresAt > now) return cached.sessions.map(item => ({ ...item }))
      scanRawCache.delete(scanKey)
    }
    const inflight = pendingScans.get(scanKey)
    if (inflight) {
      const list = await inflight
      return Array.isArray(list) ? list.map(item => ({ ...item })) : []
    }
    const task = (async () => {
      const prepared = await prepareRuntime()
      const reusable = findReusableIdleTransport(prepared)
      if (reusable) {
        try {
          manager.touch?.(reusable.chatKey)
          return await reusable.transport.listSessions(cwd)
        } catch (_) {
          // Fall back to ephemeral transport if the idle connection closed mid-call
        }
      }
      const key = `__ephemeral_${Date.now()}_${++ephemeralSequence}`
      const transport = manager.acquire(key, {
        executablePath: prepared.executablePath,
        runtime: prepared.runtime,
        env: getFullEnvImpl(),
      })
      try {
        await transport.connect(prepared.readiness)
        return await transport.listSessions(cwd)
      } finally {
        await settleWithin(manager.close(key), finalizeLimitMs)
      }
    })().then((list) => {
      const normalized = Array.isArray(list) ? list.map(item => ({ ...item })) : []
      if (scanRawCache.size >= SCAN_CACHE_MAX && !scanRawCache.has(scanKey)) {
        scanRawCache.delete(scanRawCache.keys().next().value)
      }
      scanRawCache.set(scanKey, {
        sessions: normalized,
        expiresAt: Date.now() + SCAN_CACHE_TTL_MS,
      })
      return normalized
    })
    const list = await trackDedup(pendingScans, scanKey, task, SCAN_DEDUP_TIMEOUT_MS)
    return Array.isArray(list) ? list.map(item => ({ ...item })) : []
  }

  async function scanProjectSessions(cwd) {
    const sessions = await fetchRawAcpSessions(cwd)
    const recordsByCliId = new Map()
    const recordsByChatKey = new Map()
    try {
      const { getDb } = require('./db')
      const { listSessions } = require('./sessionRepository')
      const db = await getDb({ userDataDir: userDataDir() })
      for (const record of db ? listSessions(db, { agent: 'antigravity', registryFallback: false }) : []) {
        if (record?.provider?.cliSessionId) recordsByCliId.set(String(record.provider.cliSessionId), record)
        if (record?.chatKey) recordsByChatKey.set(String(record.chatKey), record)
      }
    } catch (_) { /* SQLite 暂不可用时仍保留 ACP 官方摘要 */ }
    return sessions.map(session => {
      const cliSessionId = String(session.sessionId || session.cliSessionId || '')
      const boundChatKey = [...bindings.entries()].find(([, boundId]) => boundId === cliSessionId)?.[0] || ''
      const record = recordsByCliId.get(cliSessionId) || (boundChatKey ? recordsByChatKey.get(boundChatKey) : null)
      const chatKey = record?.chatKey || boundChatKey || `antigravity-session-${cliSessionId}`
      if (record?.titleSource === 'user' && record?.title) {
        lockSessionTitle({ chatKey, cliSessionId, title: record.title })
      }
      const userTitle = (record?.titleSource === 'user' && record?.title)
        ? String(record.title)
        : (lockedTitles.get(chatKey) || (cliSessionId ? lockedTitles.get(`antigravity-session-${cliSessionId}`) : '') || '')
      const filePath = getAntigravityTranscriptPath(cliSessionId)
      const fileSize = resolveSessionFileSize({ cliSessionId, chatKey, transcriptPath: filePath })
      const activeRun = (boundChatKey ? runs.get(boundChatKey) : null)
        || [...runs.values()].find(r => !r.streamClosed && r.cliSessionId === cliSessionId)
        || null
      const memActivity = Math.max(
        Number(activeRun?.startedAt) || 0,
        Number(cliSessionId ? sessionActivityMs.get(cliSessionId) : 0) || 0,
      )
      const rawUpdatedMs = typeof session.updatedAt === 'number'
        ? session.updatedAt
        : (session.updatedAt ? Date.parse(String(session.updatedAt)) || 0 : 0)
      const nextUpdatedAt = memActivity > rawUpdatedMs
        ? (typeof session.updatedAt === 'number' ? memActivity : new Date(memActivity).toISOString())
        : session.updatedAt
      return {
        ...session,
        ...(nextUpdatedAt !== undefined ? { updatedAt: nextUpdatedAt } : {}),
        title: userTitle || session.title || record?.title || '',
        ...(userTitle ? { titleSource: 'user', _userRenamed: true } : {}),
        cwd: cwd || session.cwd || record?.cwd || '',
        cliSessionId,
        chatKey,
        filePath,
        fileSize,
        size: fileSize,
        resumeAllowed: record?.provider?.resumeAllowed !== false,
      }
    })
  }

  function getOrchestrationRuntimeState(chatKey) {
    const run = runs.get(String(chatKey || ''))
    if (!run) return null
    return {
      running: !run.streamClosed,
      runId: run.runId,
      resultReceived: run.doneSent === true,
      aborted: Boolean(run.abortRequested),
      model: run.model || '',
      effort: run.thoughtLevel || '',
    }
  }

  // 1.5.0 编排模型与思考强度目录：
  // 零硬编码模型表、绝不在 list_sessions 里同步阻塞拉起新 ACP 进程；
  // 桥接 Claude 始终暴露干净基名（claude-sonnet-5-5 / claude-opus-5-5）且不泄露载体 gemini-4-carbon。
  async function getOrchestrationModelCatalog() {
    const publicConfig = typeof runtimeConfig.readPublicConfig === 'function'
      ? await runtimeConfig.readPublicConfig().catch(() => null)
      : null
    const authMode = publicConfig?.authMode === 'account' ? 'account' : 'apiKey'
    const defaultModelRaw = String(publicConfig?.model || '').trim()
    const parsedDefault = parseBridgedClaudeModel(defaultModelRaw)
    const defaultModel = parsedDefault ? parsedDefault.baseModel : defaultModelRaw

    // 仅从已经存活的 transport 复用能力快照，绝不新建 ACP 进程。
    const liveEffortsByModel = new Map()
    const liveModels = []
    try {
      const transportEntries = manager?.transports instanceof Map ? [...manager.transports.values()] : []
      for (const transport of transportEntries) {
        const caps = typeof transport?.getCapabilities === 'function' ? transport.getCapabilities() : null
        if (!caps) continue
        const modelOpt = Array.isArray(caps.configOptions)
          ? caps.configOptions.find(opt => opt?.id === 'model')
          : null
        const thoughtOpt = Array.isArray(caps.configOptions)
          ? caps.configOptions.find(opt => opt?.id === 'thought_level')
          : null
        const currentModel = String(modelOpt?.currentValue || caps.models?.currentModelId || '').trim()
        const thoughtValues = Array.isArray(thoughtOpt?.options)
          ? thoughtOpt.options.map(opt => String(opt?.value ?? opt?.id ?? '').trim().toLowerCase()).filter(Boolean)
          : []
        if (currentModel && thoughtValues.length && !liveEffortsByModel.has(currentModel)) {
          liveEffortsByModel.set(currentModel, thoughtValues)
        }
        if (authMode === 'account') {
          const offered = Array.isArray(modelOpt?.options)
            ? modelOpt.options.map(opt => String(opt?.value ?? opt?.id ?? '').trim())
            : (Array.isArray(caps.models?.availableModels)
              ? caps.models.availableModels.map(item => String(item?.modelId ?? item?.id ?? '').trim())
              : [])
          for (const id of offered) {
            if (id && id !== BRIDGED_CLAUDE_CARRIER_MODEL && !liveModels.includes(id)) liveModels.push(id)
          }
        }
      }
    } catch (_) {}

    const rawList = [
      ...(defaultModel ? [defaultModel] : []),
      ...(Array.isArray(publicConfig?.modelOptions) ? publicConfig.modelOptions : []),
      ...(authMode === 'account' ? liveModels : []),
    ]
    const seen = new Set()
    const models = []
    for (const rawId of rawList) {
      const trimmed = String(rawId || '').trim()
      if (!trimmed) continue
      const parsed = parseBridgedClaudeModel(trimmed)
      const id = parsed ? parsed.baseModel : trimmed
      if (id === BRIDGED_CLAUDE_CARRIER_MODEL) continue
      if (seen.has(id)) continue
      seen.add(id)
      if (isBridgedClaudeModelId(id)) {
        models.push({ id, efforts: [...BRIDGED_CLAUDE_EFFORTS] })
      } else if (liveEffortsByModel.has(id)) {
        models.push({ id, efforts: liveEffortsByModel.get(id) })
      } else {
        models.push({ id })
      }
    }
    return {
      defaultModel,
      models,
      ...(authMode === 'account' ? { dynamic: true } : {}),
    }
  }

  async function getOrchestrationSessionPreference(chatKey, meta = null) {
    const key = String(chatKey || '').trim()
    const active = key ? runs.get(key) : null
    if (active && (active.model || active.thoughtLevel)) {
      const parsed = parseBridgedClaudeModel(active.model)
      const cleanModel = parsed ? parsed.baseModel : (active.model === BRIDGED_CLAUDE_CARRIER_MODEL ? '' : active.model)
      return {
        ...(cleanModel ? { model: cleanModel } : {}),
        ...(active.thoughtLevel ? { effort: active.thoughtLevel } : {}),
      }
    }
    const remembered = key ? sessionSelections.get(key) : null
    if (remembered && (remembered.model || remembered.thoughtLevel)) {
      const parsed = parseBridgedClaudeModel(remembered.model)
      const cleanModel = parsed ? parsed.baseModel : (remembered.model === BRIDGED_CLAUDE_CARRIER_MODEL ? '' : remembered.model)
      return {
        ...(cleanModel ? { model: cleanModel } : {}),
        ...(remembered.thoughtLevel ? { effort: remembered.thoughtLevel } : {}),
      }
    }
    const persisted = await readPersistedSessionSelection(key, {
      cliSessionId: meta?.cliSessionId || '',
      filePath: meta?.filePath || '',
    })
    if (persisted && (persisted.model || persisted.thoughtLevel)) {
      return {
        ...(persisted.model ? { model: persisted.model } : {}),
        ...(persisted.thoughtLevel ? { effort: persisted.thoughtLevel } : {}),
      }
    }
    return null
  }

  function getPreferredOrchestratorSender() {
    try {
      const { BrowserWindow } = require('electron')
      const win = BrowserWindow.getAllWindows().find(item => !item.isDestroyed() && !item.__mindcraftAuxiliaryWindow)
      return win ? win.webContents : undefined
    } catch (_) {
      return undefined
    }
  }

  const ORCHESTRATION_IMAGE_MAX_BYTES = 20 * 1024 * 1024

  function loadOrchestrationImage(filePath) {
    try {
      const source = String(filePath || '')
      if (!source) return { image: null, reason: 'unreadable' }
      if (fs.statSync(source).size > ORCHESTRATION_IMAGE_MAX_BYTES) {
        return { image: null, reason: 'too_large' }
      }
      const buffer = fs.readFileSync(source)
      if (!buffer.length) return { image: null, reason: 'unreadable' }
      const mediaType = {
        '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
        '.gif': 'image/gif', '.webp': 'image/webp',
      }[path.extname(source).toLowerCase()] || 'image/png'
      return { image: { base64: buffer.toString('base64'), mediaType }, reason: '' }
    } catch (_) {
      return { image: null, reason: 'unreadable' }
    }
  }

  function notifyOrchestratedLaunchFailure(sender, payload, outcome) {
    if (!payload?.sessionId) return
    const errorText = String(outcome?.error || outcome?.reason || 'Antigravity launch failed')
    safeSend(sender, ANTIGRAVITY_CHANNELS.AGENT_MESSAGE, {
      sessionId: payload.sessionId,
      msg: { type: 'system', subtype: 'error', message: { content: [{ type: 'text', text: errorText }] } },
    })
    const done = {
      sessionId: payload.sessionId,
      cliSessionId: String(payload?._orchestration?.target?.cliSessionId || ''),
      filePath: String(payload?._orchestration?.target?.filePath || ''),
      reason: 'failed',
      runId: '',
    }
    safeSend(sender, ANTIGRAVITY_CHANNELS.AGENT_DONE, done)
    try { require('./shared/orchestrator').notifyOrchestratorTurnDone(done) } catch (_) {}
  }

  async function runProgrammaticQuery(payload) {
    if (!String(payload?.cwd || '').trim()) {
      throw new Error('编排目标缺少工作区目录（cwd）：无法确定 Antigravity 会话落盘位置，请在指挥会话所在项目内派发或显式指定目标 cwd')
    }
    const sender = getPreferredOrchestratorSender()
    const target = payload?._orchestration?.target || {}
    if (sender && payload?.sessionId) {
      const explicitTitle = String(payload.sessionName || target.title || '')
      const titleLocked = Boolean(payload.sessionName || target.titleSource === 'user')
      const ensuredEffort = String(payload.thoughtLevel || payload.effort || '').trim()
      safeSend(sender, ANTIGRAVITY_CHANNELS.ORCHESTRATE_ENSURE_SESSION, {
        cwd: payload.cwd,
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
      if (payload.prompt) {
        const orchestrationFields = require('./shared/orchestrator').buildOrchestrationUserMessageFields(payload)
        safeSend(sender, ANTIGRAVITY_CHANNELS.AGENT_MESSAGE, {
          sessionId: payload.sessionId,
          msg: {
            type: 'user',
            ...orchestrationFields,
            _orchestrated: { by: payload?._orchestration?.by || '',
              report: payload?._orchestration?.report === true,
              kind: orchestrationFields.orchestrationMeta.kind,
              meta: orchestrationFields.orchestrationMeta,
            },
            message: { role: 'user', content: [{ type: 'text', text: String(payload.prompt) }] },
          },
        })
      }
    }
    const images = Array.isArray(payload?.images) ? [...payload.images] : []
    for (const imagePath of Array.isArray(payload?.imagePaths) ? payload.imagePaths : []) {
      const loaded = loadOrchestrationImage(imagePath)
      if (loaded.image) {
        images.push(loaded.image)
        continue
      }
      console.log('[antigravity-orchestrator] orchestrate-image-load-failed', {
        path: String(imagePath).slice(0, 260), reason: loaded.reason,
      })
      safeSend(sender, ANTIGRAVITY_CHANNELS.AGENT_MESSAGE, {
        sessionId: payload.sessionId,
        msg: {
          type: 'system', subtype: 'notice',
          message: { content: [{ type: 'text', text: `Image attachment skipped (${loaded.reason}): ${path.basename(String(imagePath))}` }] },
        },
      })
    }
    const outcome = await handleAgentQuery({ sender }, {
      ...payload,
      images,
      imagePaths: undefined,
      cliSessionId: String(target.cliSessionId || '').trim(),
    })
    // 物化与 synthetic user 已发出时，preflight 拒绝必须补齐可见错误和 done，解锁目标 UI。
    if (outcome?.accepted === false && outcome.reason !== 'session_already_running') {
      notifyOrchestratedLaunchFailure(sender, payload, outcome)
    }
    return outcome
  }

  async function claimSession(chatKey, cliSessionId) {
    const key = String(chatKey || '').trim()
    const id = String(cliSessionId || '').trim()
    if (!key || !id || !getAntigravityTranscriptPath(id)) return { ok: false, error: 'invalid_session_identity' }
    bindings.set(key, id)
    return { ok: true }
  }

  function abortSession(chatKey) {
    const run = runs.get(String(chatKey || ''))
    if (!run || run.streamClosed || run.finalizing || run.abortRequested) return false
    void abortRun(run.chatKey)
    return true
  }

  function sessionIdFromTranscriptPath(filePath) {
    const resolved = path.resolve(String(filePath || ''))
    const relative = path.relative(getAntigravityBrainRoot(), resolved)
    const parts = relative.split(path.sep)
    if (parts.length !== 4 || parts[1] !== '.system_generated' || parts[2] !== 'logs' || parts[3] !== 'transcript_full.jsonl') return ''
    const id = parts[0]
    return getAntigravityTranscriptPath(id) && path.normalize(getAntigravityTranscriptPath(id)) === path.normalize(resolved) ? id : ''
  }

  async function deleteSessionArtifacts(filePath) {
    const cliSessionId = sessionIdFromTranscriptPath(filePath)
    if (!cliSessionId) return false
    const keys = new Set([`antigravity-session-${cliSessionId}`])
    for (const [chatKey, boundId] of bindings) if (boundId === cliSessionId) keys.add(chatKey)
    let db = null
    try {
      const { getDb } = require('./db')
      const { findByProviderScan } = require('./sessionRepository')
      db = await getDb({ userDataDir: userDataDir() })
      const record = db ? findByProviderScan(db, 'antigravity', { filePath: String(filePath || ''), cliSessionId }) : null
      if (record?.chatKey) keys.add(String(record.chatKey))
    } catch (_) {}
    // Windows 下先关掉长驻 ACP，再让官方 CLI 删除会话库、brain 与上传媒体。
    for (const key of keys) {
      const run = runs.get(key)
      if (run && !run.streamClosed) return false
      await settleWithin(manager.close(key), finalizeLimitMs)
      runs.delete(key)
      bindings.delete(key)
      lockedTitles.delete(key)
      sessionSelections.delete(key)
      replayFingerprints.delete(key)
      logs.delete(key)
    }
    sessionActivityMs.delete(cliSessionId)
    const executablePath = await findExecutable()
    if (!executablePath) return false
    const runtime = await runtimeConfig.readRequestRuntime()
    const execute = createCliExecutor({ findBinary: async () => executablePath, agentName: 'antigravity', execFile: execFileImpl })
    await execute(['conversations', 'clean', '--yes', cliSessionId], {
      env: buildAntigravityAcpEnv(runtime, getFullEnvImpl()), timeout: 60000,
    })
    // agy clean 删除 conversation SQLite，但实测保留 brain/<id> 文本与上传媒体；
    // 路径上方已严格限定为 brain/<id>/.system_generated/logs/transcript_full.jsonl，
    // 因此只补删这一已验证的官方会话目录，不触其它会话或全局摘要库。
    fs.rmSync(path.join(getAntigravityBrainRoot(), cliSessionId), { recursive: true, force: true })
    invalidateScanCache()
    const { deleteSessionRecordsByProvider } = require('./sessionRegistry')
    deleteSessionRecordsByProvider({ agent: 'antigravity', filePath: String(filePath || ''), cliSessionId }, { userDataDir: userDataDir() })
    if (db) {
      try {
        const { deleteSession } = require('./sessionRepository')
        const { persistDb } = require('./db')
        for (const key of keys) deleteSession(db, key)
        await persistDb()
      } catch (_) {}
    }
    return true
  }

  const orchestrationDeps = {
    listProjectSessions: scanProjectSessions,
    runProgrammaticQuery,
    getRuntimeState: getOrchestrationRuntimeState,
    getModelCatalog: getOrchestrationModelCatalog,
    getSessionPreference: getOrchestrationSessionPreference,
    claimSession,
    abortSession,
    deleteSessionArtifacts,
    onSessionRenamed: ({ chatKey, cliSessionId, title }) => lockSessionTitle({ chatKey, cliSessionId, title }),
    log: (event, data) => console.log(`[antigravity-orchestrator] ${event}`, data || ''),
  }

  function setupAntigravityHandlers({ ipcMain: targetIpcMain = ipcMain } = {}) {
    setAntigravityConfRef(runtimeConfig.conf)
    registerCliEnvironmentIpc(targetIpcMain, {
      channels: {
        checkEnvironment: ANTIGRAVITY_CHANNELS.CHECK_ENVIRONMENT,
        browseExecutable: ANTIGRAVITY_CHANNELS.BROWSE_EXECUTABLE,
        selectDirectory: ANTIGRAVITY_CHANNELS.SELECT_DIRECTORY,
        checkLatestVersion: ANTIGRAVITY_CHANNELS.CHECK_LATEST_VERSION,
      },
      resultKey: 'antigravity',
      findGlobalPath: findGlobalAntigravityPath,
      findGlobalPathAsync: findGlobalAntigravityPathAsync,
      getConfiguredExecutablePath: getConfiguredAntigravityPath,
      isExecutableHealthy: isAntigravityExecutableHealthy,
      isExecutableHealthyAsync: isAntigravityExecutableHealthyAsync,
      clearGlobalPathCache: clearGlobalAntigravityPathCache,
      isInstalling: isInstallingAntigravity,
      setInstalling: setInstallingAntigravity,
      hasActiveRuns: () => listActiveRuns().length > 0,
      getCapabilities,
      fetchLatestVersion: fetchAntigravityLatestVersion,
      mapLatestVersionError(result, translate) {
        return result.reason === 'timeout' ? translate('antigravity.versionCheckTimeout') : result.error
      },
      lt,
      getFullEnv: getFullEnvImpl,
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.GET_EXECUTABLE_PATH, () => getConfiguredAntigravityPath())
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.SET_EXECUTABLE_PATH, (_, executable) => {
      runtimeConfig.conf.set('antigravityExecutablePath', String(executable || '').trim())
      clearGlobalAntigravityPathCache()
      invalidateRuntimeCaches()
      return { ok: true }
    })
    /**
     * 安装 / 更新 CLI。返回三种结果，界面按 reason 挑文案：
     *   { success: true, path, version }
     *   { success: false, cancelled: true, reason: 'cancelled' }         用户点了取消
     *   { success: false, reason, code, message }                        失败；reason 是 installFailureReason 的分类，
     *                                                                  message 保留原始文字便于排障
     * 另有两条前置拦截（不变）：正在安装（带 inProgress: true，界面据此留在“安装中”）、有运行中的会话。
     * 安装期间经 INSTALL_PROGRESS 广播 { phase: 'download', received, total }（节流 400 ms），
     * 结束时广播 { phase: 'end', outcome, reason?, code?, message? }：失败时带上与返回值相同的归类，
     * 没有发起这次安装、只是旁观的设置实例据此显示失败原因。
     */
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.INSTALL_CLI, async () => {
      if (isInstallingAntigravity()) return { success: false, inProgress: true, message: lt('install.inProgress') }
      if (listActiveRuns().length) return { success: false, message: lt('antigravity.activeRunsInstall') }
      const controller = new AbortController()
      installController = controller
      setInstallingAntigravity(true)
      let outcome = 'failed'
      let failure = null
      try {
        await settleWithin(manager.closeAll(), finalizeLimitMs)
        const result = await installAntigravityCli({
          ...installCliOptions,
          // 注意：不传 executablePath。installAntigravityCli 写的是官方默认位置
          //（%LOCALAPPDATA%\agy\bin\agy.exe），与设置里手动指定的路径无关。
          stagingDir: path.join(userDataDir(), 'antigravity', 'staging'),
          signal: controller.signal,
          onProgress: progress => broadcast(ANTIGRAVITY_CHANNELS.INSTALL_PROGRESS, { phase: 'download', ...progress }),
        })
        outcome = 'success'
        clearGlobalAntigravityPathCache()
        invalidateRuntimeCaches()
        return result
      } catch (error) {
        const reason = installFailureReason(error)
        if (reason === 'cancelled') {
          outcome = 'cancelled'
          return { success: false, cancelled: true, reason }
        }
        failure = {
          reason, code: String(error?.code || ''),
          message: maskSecret(error?.message || String(error), ''),
        }
        return { success: false, ...failure }
      } finally {
        installController = null
        setInstallingAntigravity(false)
        broadcast(ANTIGRAVITY_CHANNELS.INSTALL_PROGRESS, { phase: 'end', outcome, ...failure })
      }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.CANCEL_INSTALL, () => {
      const controller = installController
      if (!controller) return { ok: false }
      controller.abort()
      return { ok: true }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.DELETE_SESSION, async (_, payload = {}) => {
      const cliSessionId = String(payload.cliSessionId || '').trim()
      const filePath = String(payload.filePath || '') || getAntigravityTranscriptPath(cliSessionId)
      if (!cliSessionId && !filePath) return { ok: true }
      const deleted = await deleteSessionArtifacts(filePath)
      return deleted
        ? { ok: true }
        : { ok: false, error: lt('antigravity.deleteFailed') }
    })
    async function refreshRuntimeConfiguration() {
      invalidateRuntimeCaches()
      const runtime = await runtimeConfig.readRequestRuntime()
      const executablePath = await findExecutable()
      manager.unblockConfiguration({ executablePath, runtime })
    }
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.GET_API_CONFIG, () => runtimeConfig.readPublicConfig())
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.SET_API_CONFIG, async (_, patch = {}) => {
      const result = await runtimeConfig.writeApiConfig(patch)
      await refreshRuntimeConfiguration()
      return result
    })
    // 设置页“测试连接 / 获取模型列表”：用表单里的地址和 Key 探测一次；Key 留空时用这一行已保存的
    // Key（明文只在主进程里取，不回传渲染端）。
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.PROBE_CHANNEL, async (_, payload = {}) => {
      const stored = typeof runtimeConfig.readPayload === 'function'
        ? await runtimeConfig.readPayload().catch(() => null)
        : null
      const target = resolveProbeTarget(payload, stored?.providers || [])
      const result = await probeChannel({ kind: 'antigravity', url: target.url, key: target.key })
      if (result?.ok && Array.isArray(result.models)) {
        return { ...result, models: normalizeAntigravityEndpointModels(result.models, target.url) }
      }
      return result
    })
    const antigravityQuotaService = createChannelQuotaService({ execFileImpl })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.QUERY_QUOTA, async (_, payload = {}) => {
      const runtime = await runtimeConfig.readRequestRuntime()
      const model = String(payload?.model || runtime?.model || '').trim()
      const authMode = runtime.authMode === 'account' ? 'account' : 'apiKey'
      if (authMode === 'account') {
        const executablePath = await findExecutable()
        const env = accountEnvironment()
        const status = executablePath
          ? await probeLoginStatusImpl(executablePath, { env }).catch(() => ({ loggedIn: false, account: '' }))
          : { loggedIn: false, account: '' }
        return antigravityQuotaService.queryQuota({
          provider: 'antigravity',
          authMode: 'account',
          executablePath: executablePath || '',
          accountLoggedIn: Boolean(status?.loggedIn),
          accountName: String(status?.account || ''),
          model,
          env,
          force: Boolean(payload?.force),
        })
      }
      const stored = typeof runtimeConfig.readPayload === 'function'
        ? await runtimeConfig.readPayload().catch(() => null)
        : null
      const active = stored?.providers?.[stored.activeIdx] || null
      return antigravityQuotaService.queryQuota({
        provider: 'antigravity',
        authMode: 'apiKey',
        channelId: active?.id || runtime.providerId || '',
        channelName: active?.name || '',
        baseUrl: active?.url || runtime.configuredBaseUrl || runtime.baseUrl || '',
        apiKey: runtime.apiKey || '',
        model,
        force: Boolean(payload?.force),
      })
    })
    if (typeof runtimeConfig.readPayload === 'function' && typeof runtimeConfig.writeProviders === 'function') {
      registerProviderChannelHandlers({
        ipcMain: targetIpcMain,
        channels: ANTIGRAVITY_CHANNELS,
        readPayload: runtimeConfig.readPayload,
        writePayload: runtimeConfig.writeProviders,
        onChanged: async (info) => {
          antigravityQuotaService.invalidateProvider('antigravity')
          await refreshRuntimeConfiguration(info)
        },
        getAuthMode: () => runtimeConfig.ensureAuthMode?.() || runtimeConfig.readAuthMode?.() || 'apiKey',
        setAuthMode: mode => runtimeConfig.writeAuthMode(mode),
      })
    }
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.GET_LOGIN_STATUS, async () => {
      const authMode = (runtimeConfig.ensureAuthMode ? await runtimeConfig.ensureAuthMode() : runtimeConfig.readAuthMode?.() || (await runtimeConfig.readRequestRuntime()).authMode || 'apiKey')
      if (authMode !== 'account') return { loggedIn: false, status: 'not_applicable', authMode: 'apiKey' }
      const executablePath = await findExecutable()
      if (!executablePath) return { loggedIn: false, status: 'cli_not_found', authMode }
      const status = await probeLoginStatusImpl(executablePath, { env: accountEnvironment() })
      // 只读登录已确认时，立刻结束可能仍在等待子进程退出的登录托管并关闭授权窗；
      // 不能把过期的 url-ready 进度当作“登录中”继续返回（与 WB 的 reconcile 同义）。
      if (status.loggedIn === true && loginHostInstance) {
        try { loginHostInstance.complete?.() } catch (_) {}
        loginHostInstance = null
        try { getAuthWindowOpener().closeAntigravityAuthWindow() } catch (_) {}
      }
      return {
        ...status,
        authMode,
        loginProgress: status.loggedIn === true ? null : (loginHostInstance?.snapshot?.() || null),
      }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.LOGIN_START, async event => {
      const authMode = (runtimeConfig.ensureAuthMode ? await runtimeConfig.ensureAuthMode() : runtimeConfig.readAuthMode?.() || (await runtimeConfig.readRequestRuntime()).authMode || 'apiKey')
      if (authMode !== 'account') return { ok: false, reason: 'account_mode_required' }
      if (loginHostInstance) return { ok: false, reason: 'already_running', ...loginHostInstance.snapshot() }
      const executablePath = await findExecutable()
      if (!executablePath) return { ok: false, reason: 'cli_not_found' }
      const host = loginHostFactory({
        executablePath,
        env: accountEnvironment(),
        // 兜底完成信号：CLI 登录成功后子进程不退出/退出码不可靠时，用只读
        // `agy login --status` 轮询确认，不触发新的登录。
        readLoggedInState: async () => {
          const status = await probeLoginStatusImpl(executablePath, { env: accountEnvironment() })
          return status?.loggedIn === true
        },
        onState: (state, payload) => {
          safeSend(event.sender, ANTIGRAVITY_CHANNELS.LOGIN_STATE, { state, ...payload })
          if (state === 'logged-in') {
            void (async () => {
              const status = await probeLoginStatusImpl(executablePath, { env: accountEnvironment() })
              if (status.loggedIn === true) await refreshRuntimeConfiguration()
            })().catch(() => {})
          }
          if (['logged-in', 'failed', 'cancelled'].includes(state)) {
            try { getAuthWindowOpener().closeAntigravityAuthWindow() } catch (_) {}
          }
          if (['logged-in', 'failed', 'cancelled'].includes(state) && loginHostInstance === host) loginHostInstance = null
        },
      })
      loginHostInstance = host
      const result = host.start()
      if (!result.ok && loginHostInstance === host) loginHostInstance = null
      return result
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.LOGIN_SUBMIT, (_, payload = {}) => {
      if (!loginHostInstance) return { ok: false, reason: 'not_running' }
      return loginHostInstance.submit(typeof payload === 'string' ? payload : payload.value)
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.LOGIN_CANCEL, () => {
      if (!loginHostInstance) return { ok: false, reason: 'not_running' }
      const result = loginHostInstance.cancel()
      loginHostInstance = null
      invalidateReadinessCache()
      try { getAuthWindowOpener().closeAntigravityAuthWindow() } catch (_) {}
      return result
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.OPEN_AUTH_WINDOW, (_, url) => {
      try {
        return getAuthWindowOpener().openAntigravityAuthWindow(url)
      } catch (error) {
        return { ok: false, reason: 'open_failed', error: maskSecret(error?.message || String(error), '') }
      }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.LOGOUT, async () => {
      const authMode = (runtimeConfig.ensureAuthMode ? await runtimeConfig.ensureAuthMode() : runtimeConfig.readAuthMode?.() || (await runtimeConfig.readRequestRuntime()).authMode || 'apiKey')
      if (authMode !== 'account') return { ok: false, reason: 'account_mode_required' }
      const executablePath = await findExecutable()
      if (!executablePath) return { ok: false, reason: 'cli_not_found' }
      const status = await probeLoginStatusImpl(executablePath, { env: accountEnvironment() })
      if (loginHostInstance) {
        // 本地只读状态已确认登录时，残留的登录托管直接收尾，允许继续登出；否则才是登录进行中。
        if (status.loggedIn === true) {
          try { loginHostInstance.complete?.() } catch (_) {}
          loginHostInstance = null
        } else {
          return { ok: false, reason: 'already_running' }
        }
      }
      if (!status.loggedIn) return { ok: true, alreadyLoggedOut: true, loggedIn: false }
      const result = await logoutImpl(executablePath, { env: accountEnvironment(), execFileImpl })
      if (result.ok) {
        antigravityQuotaService.invalidateProvider('antigravity')
        try { getAuthWindowOpener().closeAntigravityAuthWindow() } catch (_) {}
        await refreshRuntimeConfiguration().catch(() => {})
        return { ok: true, loggedIn: false }
      }
      return { ok: false, status: result.status || 'error', error: result.error || '' }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.AGENT_QUERY, handleAgentQuery)
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.AGENT_ABORT, (_, chatKey) => abortRun(String(chatKey || '')))
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.AGENT_ACTIVE_RUNS, () => listActiveRuns())
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.RESPOND_PERMISSION, (_, { sessionId, runId, requestId, optionId } = {}) => {
      const key = `${sessionId}:string:${String(requestId)}`
      const numericKey = `${sessionId}:number:${String(requestId)}`
      const pending = pendingPermissions.get(key) || pendingPermissions.get(numericKey)
      if (!pending) return { ok: false, reason: 'not_pending' }
      if (runId && pending.run.runId !== runId) return { ok: false, reason: 'not_pending' }
      const actualKey = pendingPermissions.has(key) ? key : numericKey
      if (!['allow', 'deny'].includes(optionId) || !pending.request.options?.some(option => option.optionId === optionId)) {
        return { ok: false, reason: 'invalid_option' }
      }
      clearPermission(actualKey)
      return { ok: pending.request.respond(optionId) }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.GET_SESSION_CAPABILITIES, async (_, payload = {}) => {
      const chatKey = String(payload.sessionId || payload.chatKey || '')
      const existing = manager.get(chatKey)
      if (existing?.sessionId) return { ok: true, ...existing.getCapabilities() }
      // 探测会话只读能力：等 CLI 报告完 `/` 命令清单再返回，新会话在第一条消息之前也有命令可选。
      const capabilities = await withEphemeralTransport(path.resolve(payload.cwd || process.cwd()), String(payload.cliSessionId || ''), async transport => {
        if (typeof transport.waitForAvailableCommands === 'function') await transport.waitForAvailableCommands()
        return transport.getCapabilities()
      }, true)
      return { ok: true, ...capabilities }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.SET_MODE, async (_, { sessionId, modeId } = {}) => {
      const transport = manager.get(String(sessionId || ''))
      if (!transport?.sessionId) return { ok: false, reason: 'not_running_session' }
      await transport.setMode(modeId)
      return { ok: true, ...transport.getCapabilities(), hostRunMode: modeId === 'auto' ? 'auto' : '' }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.SET_MODEL, async (_, { sessionId, modelId } = {}) => {
      const chatKey = String(sessionId || '')
      if (modelId) {
        rememberSessionSelection(chatKey, { model: modelId })
        const saved = sessionSelections.get(chatKey)
        void persistSessionSelectionToDb(chatKey, { model: saved?.model || modelId, thoughtLevel: saved?.thoughtLevel || '' })
      }
      const transport = manager.get(chatKey)
      if (!transport?.sessionId) return { ok: false, reason: 'not_running_session' }
      await transport.setModel(modelId)
      return { ok: true, ...transport.getCapabilities() }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.SET_CONFIG_OPTION, async (_, { sessionId, configId, value } = {}) => {
      const chatKey = String(sessionId || '')
      if (configId === 'model' && value) {
        rememberSessionSelection(chatKey, { model: value })
        const saved = sessionSelections.get(chatKey)
        void persistSessionSelectionToDb(chatKey, { model: saved?.model || value, thoughtLevel: saved?.thoughtLevel || '' })
      } else if (configId === 'thought_level' && value) {
        rememberSessionSelection(chatKey, { thoughtLevel: value })
        const saved = sessionSelections.get(chatKey)
        void persistSessionSelectionToDb(chatKey, { model: saved?.model || '', thoughtLevel: saved?.thoughtLevel || value })
      }
      const transport = manager.get(chatKey)
      if (!transport?.sessionId) return { ok: false, reason: 'not_running_session' }
      const result = await transport.setConfigOption(configId, value)
      return { ok: true, ...result, ...transport.getCapabilities() }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.SCAN_SESSIONS, async (_, { cwd = '' } = {}) => {
      try {
        return { sessions: await scanProjectSessions(cwd) }
      } catch (error) { return { sessions: [], error: maskSecret(error.message, '') } }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.GET_SESSION, async (_, payload = {}) => {
      const cliSessionId = String(payload.cliSessionId || '').trim()
      const chatKey = String(payload.sessionId || payload.chatKey || '')
      const transcript = cliSessionId ? getAntigravityTranscriptPath(cliSessionId) : String(payload.filePath || '')
      if (transcript && fs.existsSync(transcript)) {
        const result = await readHistory(transcript, { maxLines: payload.maxLines, maxBytes: payload.maxBytes })
        const fileSize = statFileSizeSafe(transcript) || Number(result?.meta?.bytesScanned) || 0
        return { exists: true, source: 'official_transcript', fileSize, ...result }
      }
      if (!chatKey) return { exists: false, source: 'none', events: [], meta: {}, filePath: '', fileSize: 0 }
      const log = conversationLog(chatKey)
      const tail = await log.readTail({ maxEvents: payload.maxEvents, maxBytes: payload.maxBytes })
      const metricsSnapshot = extractConversationLogMetricsSnapshot(tail.events)
      const fileSize = statFileSizeSafe(log.filePath)
      return {
        exists: tail.events.length > 0,
        source: 'conversation_log',
        events: tail.events,
        meta: {
          truncated: tail.truncated,
          ...(metricsSnapshot ? { metricsSnapshot } : {}),
        },
        filePath: log.filePath,
        fileSize,
      }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.LOAD_CODE_PANEL_STATE, async () => {
      const state = getPanelStore().readPanelState()
      if (!state) return state
      syncSelectionsFromPanelState(state)
      for (const project of Array.isArray(state?.projects) ? state.projects : []) {
        for (const chat of Array.isArray(project?.chats) ? project.chats : []) {
          if ((chat?.titleSource === 'user' || chat?._userRenamed) && chat?.name) {
            lockSessionTitle({
              chatKey: chat.sessionId || '',
              cliSessionId: chat.cliSessionId || '',
              title: chat.name,
            })
          }
        }
      }
      try {
        const { getDb, persistDb } = require('./db')
        const { backfillUserTitlesFromPanelState, findByProviderScan, setSessionTitle } = require('./sessionRepository')
        const db = await getDb({ userDataDir: userDataDir() })
        if (db) {
          const backfilled = backfillUserTitlesFromPanelState(db, 'antigravity', state)
          let changed = Boolean(backfilled?.changed)
          for (const project of Array.isArray(state?.projects) ? state.projects : []) {
            for (const chat of Array.isArray(project?.chats) ? project.chats : []) {
              const cliId = String(chat?.cliSessionId || '').trim()
              const legacyTitle = String(chat?.name || '').trim()
              if (!cliId || !legacyTitle || (chat?.titleSource !== 'user' && !chat?._userRenamed)) continue
              const owner = findByProviderScan(db, 'antigravity', {
                cliSessionId: cliId,
                filePath: String(chat?.filePath || ''),
              })
              if (owner?.chatKey && owner.titleSource !== 'user') {
                const repaired = setSessionTitle(db, owner.chatKey, legacyTitle, {
                  agent: 'antigravity',
                  projectId: String(project?.id || ''),
                  cwd: String(project?.cwd || ''),
                  cliSessionId: cliId,
                  filePath: String(chat?.filePath || ''),
                })
                if (repaired?.ok) changed = true
              }
            }
          }
          if (changed) await persistDb()
        }
      } catch (_) { /* SQLite 暂不可用时不阻塞面板恢复，内存 lockedTitles 已兜底 */ }
      return state
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.SAVE_CODE_PANEL_STATE, (_, payload) => {
      syncSelectionsFromPanelState(payload)
      const store = getPanelStore()
      return typeof store.writePanelStateAsync === 'function'
        ? store.writePanelStateAsync(payload)
        : store.writePanelState(payload)
    })
    targetIpcMain.on(ANTIGRAVITY_CHANNELS.SAVE_CODE_PANEL_STATE_SYNC, (event, payload) => {
      syncSelectionsFromPanelState(payload)
      event.returnValue = getPanelStore().writePanelState(payload)
    })
  }

  async function resetAntigravityRuntime() {
    try { loginHostInstance?.cancel?.() } catch (_) {}
    loginHostInstance = null
    try { authWindowOpener?.closeAntigravityAuthWindow?.() } catch (_) {}
    const active = [...runs.values()]
    for (const run of active) {
      if (run.pendingBatchTimer) {
        clearTimeout(run.pendingBatchTimer)
        run.pendingBatchTimer = null
      }
      run.pendingBatchQueue?.splice(0)
      run.pendingItemIndexById?.clear()
      run.abortRequested = true
      run.abortController.abort()
      cancelRunPermissions(run)
      try { await run.transport?.cancelSession() } catch (_) {}
    }
    await settleWithin(manager.closeAll(), finalizeLimitMs)
    const bridgePromise = orchestratorBridgePromise
    orchestratorBridgePromise = null
    if (bridgePromise) {
      const bridge = await settleWithin(bridgePromise, finalizeLimitMs)
      if (bridge.value?.stop) await settleWithin(bridge.value.stop(), finalizeLimitMs)
    }
    runs.clear()
    bindings.clear()
    lockedTitles.clear()
    sessionSelections.clear()
    replayFingerprints.clear()
    sessionActivityMs.clear()
    invalidateRuntimeCaches()
    panelStore = null
  }

  return {
    setupAntigravityHandlers,
    resetAntigravityRuntime,
    handleAgentQuery,
    abortRun,
    listActiveRuns,
    prepareRuntime,
    orchestrationDeps,
    __state: { runs, bindings, lockedTitles, sessionSelections, pendingPermissions, replayFingerprints, logs, manager },
  }
}

const defaultAgent = createAntigravityAgent()

module.exports = {
  createAntigravityAgent,
  toAcpPromptContent,
  setupAntigravityHandlers: defaultAgent.setupAntigravityHandlers,
  resetAntigravityRuntime: defaultAgent.resetAntigravityRuntime,
  handleAntigravityAgentQuery: defaultAgent.handleAgentQuery,
  abortAntigravityRun: defaultAgent.abortRun,
  listActiveAntigravityRuns: defaultAgent.listActiveRuns,
  getAntigravityOrchestrationDeps: () => defaultAgent.orchestrationDeps,
  __test__: defaultAgent.__state,
}
