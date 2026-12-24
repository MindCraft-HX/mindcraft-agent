const { ipcMain, dialog, app } = require('electron')
const { Conf } = require('electron-conf')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { getMindCraftSettingsPath, readMindCraftSettings, writeMindCraftSettings } = require('./diagnosticsFileUtils')
const { beginTurn, submitSample, getCurrentSnapshot, clearCurrentTurn, removeStore, clearAllStores } = require('./tokenMetrics/turnStore')
const { readPluginsState } = require('./pluginState')
const claudeMetrics = require('./claudeMetrics')
const claudeMemory = require('./claudeMemory')
const { extractClaudeSessionTitle, wrapMindcraftSessionName } = require('./sessionTitleUtils')
const { augmentEnvWithBundledRg } = require('./localSearch')
const {
  deleteSessionRecordsByProvider,
  findSessionRecordByProvider,
} = require('./sessionRegistry')
const {
  getSession,
  findByProviderScan,
  ensureFromProviderScan,
  mergeRegistryFields,
  resolveClaudeProviderBinding,
  upsertRuntimeByProvider,
  setSessionTitle,
  deleteSession,
  claimScannedProviderBinding,
} = require('./sessionRepository')
const { buildFullInstructionPrompt } = require('./sessionInstructionAttachments')
const { findLegacyUserData } = require('./findLegacyUserData')
const { t: lt } = require('./localeHelper')
const { getMindCraftUserDataDir } = require('./userDataPath')
const { logRunLifecycleEvent, recordClaudeStderrChunk } = require('./agentRunLifecycleLog')
const { getDb, persistDb } = require('./db/index')
const { getClaudePref, setClaudePref } = require('./settingsFacade')
const { previewLocalCliConfig, annotateConflicts, commitImport } = require('./db/import/index')
const { getProviders, setProviders } = require('./db/providerStorage')
const { normalizeClaudeTierData, CLAUDE_TIER_KEYS, isLegacyTierAlias } = require('./db/providerStorage/claudeShape')
const { CLAUDE_CHANNELS, CORE_CHANNELS } = require('../shared/ipcChannels')
const { resolveClaudeSessionModel } = require('../shared/providerModelGuard.cjs')
const { probeChannel, resolveProbeTarget, toAnthropicRuntimeBaseUrl } = require('./shared/channelProbe')
const { queryChannelQuota, invalidateProviderQuotaCache } = require('./shared/channelQuota')
const { mergeProviderSecrets, publicPayload } = require('./shared/providerChannelHandlers')
const { getClaudeSupportedModels, invalidateClaudeSupportedModelsCache } = require('./claude/supportedModels')
const {
  cloneWithFallback: cloneSkillRepoWithFallback,
  copySkillDirAtomic,
  normalizeGithubSkillSource,
  resolveRelativeSourceDir,
  resolveSkillTargetDir,
  safeTempDir,
} = require('./skillsSecurity')
const orchestrator = require('./shared/orchestrator')

const CLAUDE_METRICS_POLL_INTERVAL_MS = 1000
let sessionRegistryOptionsForTest = null
let _claudeProviderStorage = null

const { getAgentProtocol } = require('./agentProtocolBridge')
// Note: getMindCraftSettingsPath / readMindCraftSettings / writeMindCraftSettings
// are imported from diagnosticsFileUtils above (canonical location).

// ---- Claude History Reader (extracted, Batch 2) ----
const {
  buildClaudeHistoryTurnTokensFromEntry,
  annotateClaudeHistoryEntryWithTurnTokens,
  annotateClaudeHistoryMessagesWithTurnTokens,
  readJsonlPageLinesFromTail,
} = require('./claude/historyReader')
const { perfStartIpc, perfCount, setPerfEnabled } = require('./shared/mainPerfProbe')
const { createOrchestratorSenderRouter } = require('./shared/orchestratorSenderRouter')
const { deferSdkEndInput } = require('./claude/endInputControl')
const { resolveClaudeRuntimeAuthStatus } = require('./claude/runtimeAuthStatus')
const { getClaudeResultError } = require('./claude/resultStatus')
const { maskSecret } = require('./shared/secretMask')

// ---- Shared Skills Marketplace (Batch 4) ----
const {
  createSkillsMarketplaceClient,
} = require('./shared/skills/marketplace')
const { scanSkillsDirs } = require('./shared/skills/scanner')
const { createCliExecutor } = require('./shared/cliExecutor')
const { getFullEnv } = require('./shared/shellPathHelper')

// ---- ClaudeCode IPC leaf modules (R09 main handler setup split) ----
const { registerClaudeLeafIpcs } = require('./claude/index');

// ---- ClaudeCode Environment (extracted leaf module, Phase 5) ----
const {
  getEnvWithNodePath,
  findSystemClaude,
  loadClaudeAgentSdk,
  resetSystemClaudeCache,
  resetClaudeSdkPromise,
  buildSystemClaudeEnv,
  resolveClaudeModelContextEnv,
  setClaudeConfRef,
  isInstallingClaudeCode,
  setInstallingClaudeCode,
} = require('./claude/environment')
const {
  createClaudeBackgroundTaskTracker,
  isClaudeBackgroundCleanupResult,
  isClaudePostResultMainTurnStart,
  isClaudeSessionIdleStateMessage,
} = require('./claude/backgroundTaskTracker')
const {
  CANCELLED_INTERACTIVE_REQUEST,
  createClaudeInteractiveRequestRegistry,
} = require('./claude/interactiveRequestRegistry')
const { createParkedQueryRegistry } = require('./claude/parkedQueryRegistry')
const {
  createAskQuestionPermissionResult,
  createToolPermissionResult,
} = require('./claude/permissionResult')

// 用户在询问弹窗中主动选择 '暂不回答' 的哨兵值，与中断取消区分。
const USER_DECLINED_ASK_QUESTION = Symbol('user-declined-ask-question')
const { normalizeClaudeRunMode, resolveClaudePermissionMode } = require('./claude/runMode')
const { normalizeClaudePlanReviewAction } = require('./claude/planReview')
const { inspectClaudeResumeRecovery } = require('./claude/resumeRecovery')
const {
  explainKimiServerMcpHistoryError,
  isKimiRuntime,
  transcriptHasServerMcpHistory,
} = require('./claude/providerHistoryCompatibility')
const {
  ensureServerMcpHistoryProxy,
  shutdownServerMcpHistoryProxies,
} = require('./claude/serverMcpHistoryProxy')
const { deleteClaudeRunIfOwned, ownsClaudeRun, resolveClaudeRunRouting } = require('./claude/runOwnership')
const { lineRanges, parseRange, rangeHasAny, scanRangesBackwardSync } = require('./shared/jsonlScan')

const CLAUDE_TOOL_OLD_CONTENT_MAX_BYTES = 512 * 1024
const CLAUDE_API_REQUEST_BLOB_HEAD_RE = /^\s*\{\s*"type"\s*:\s*"api-request-blob"/

/**
 * 异步读取 Write 工具覆盖前的旧文件内容（供前端 Diff 对比），
 * 避免流式期间同步 fs.readFileSync 阻塞主进程事件循环，并对超大文件（>512KB）做体积保护。
 */
async function readClaudeToolOldContentAsync(absFp, maxBytes = CLAUDE_TOOL_OLD_CONTENT_MAX_BYTES) {
  if (!absFp) return ''
  try {
    const st = await fs.promises.stat(absFp)
    if (!st.isFile() || st.size <= 0 || st.size > maxBytes) return ''
    const raw = await fs.promises.readFile(absFp, 'utf8')
    return raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  } catch (_) {
    return ''
  }
}

/** 递归扫描目录，收集所有 .jsonl 文件的 session_id */
function collectJsonlFiles(dirPath, files) {
  try {
    if (!fs.existsSync(dirPath)) return
    const entries = fs.readdirSync(dirPath, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name)
      if (entry.isDirectory()) {
        collectJsonlFiles(fullPath, files)
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        // 文件名即为 session_id (去掉 .jsonl 后缀)
        const sessionId = path.basename(entry.name, '.jsonl')
        files.push({ sessionId, filePath: fullPath })
      }
    }
  } catch (_) {}
}

/** 扫描当前项目的 CLI 会话 ID */
function scanCliSessionIds(cwd) {
  const result = []
  try {
    const projectPath = getClaudeProjectsRootDir(cwd)

    if (!fs.existsSync(projectPath)) return result

    // 收集该目录下所有 .jsonl 文件
    const jsonlFiles = []
    collectJsonlFiles(projectPath, jsonlFiles)

    // 返回所有 session_id
    for (const file of jsonlFiles) {
      result.push(file.sessionId)
    }
  } catch (_) {}
  return result
}

const MAX_CLAUDE_FILE_SUMMARY_CACHE = 512
const claudeProjectJsonlListCache = new Map()
const claudeSessionTitleCache = new Map()
const claudeFileSummaryCache = new Map() // filePath → { stamp, raw }
const _claudeScanCache = new Map() // cwd → { signature, result }
const _pendingClaudeScans = new Map() // cwd → Promise<result[]>
let claudeProvidersStateShadow = null

function clearClaudeSessionScanCaches() {
  claudeProjectJsonlListCache.clear()
  claudeSessionTitleCache.clear()
  claudeFileSummaryCache.clear()
  _claudeScanCache.clear()
  claudeMetrics.clearClaudeMetricsCaches()
}

function getDirectorySignature(dirPath) {
  try {
    const stats = fs.statSync(dirPath)
    return `${Math.trunc(stats.mtimeMs)}:${stats.size}`
  } catch (_) {
    return ''
  }
}

function listClaudeTopLevelJsonlPaths(projectDir) {
  const signature = getDirectorySignature(projectDir)
  const cached = claudeProjectJsonlListCache.get(projectDir)
  if (cached?.signature === signature) return cached.paths

  const paths = []
  try {
    const entries = fs.readdirSync(projectDir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        paths.push(path.join(projectDir, entry.name))
      }
    }
  } catch (_) {}

  claudeProjectJsonlListCache.set(projectDir, { signature, paths })
  return paths
}

function getCachedClaudeSessionTitle(filePath, fileSize, updatedAt) {
  const updatedMs = updatedAt ? new Date(updatedAt).getTime() : 0
  const key = `${filePath}:${fileSize || 0}:${Number.isFinite(updatedMs) ? Math.trunc(updatedMs) : 0}`
  const cached = claudeSessionTitleCache.get(filePath)
  if (cached?.key === key) {
    claudeSessionTitleCache.delete(filePath)
    claudeSessionTitleCache.set(filePath, cached)
    return cached.titleResult
  }

  const titleResult = extractClaudeSessionTitle(filePath)
  if (claudeSessionTitleCache.size >= MAX_CLAUDE_FILE_SUMMARY_CACHE && !claudeSessionTitleCache.has(filePath)) {
    claudeSessionTitleCache.delete(claudeSessionTitleCache.keys().next().value)
  }
  claudeSessionTitleCache.set(filePath, { key, titleResult })
  return titleResult
}

/** 安全发送 IPC，避免窗口已销毁时抛错 */
function safeSend(sender, channel, ...args) {
  try {
    // 会话编排（P0）：AGENT_DONE 单点 observer——正常 done 与 fallback done
    // 两个发送点都经过这里，通知编排核心解除 wait（崩溃兜底由其内部轮询负责）。
    if (channel === CLAUDE_CHANNELS.AGENT_DONE) orchestrator.notifyOrchestratorTurnDone(args[0])
    if (sender && typeof sender.isDestroyed === 'function' && !sender.isDestroyed()) {
      sender.send(channel, ...args)
      return true
    }
  } catch (_) {}
  return false
}

function toNonNegativeMetricNumber(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : 0
}

function extractClaudeLiveUsageMetricsFromSdkMessage(msg, fallbackModel = '') {
  const usage = msg?.message?.usage
  if (!usage || typeof usage !== 'object') return null
  const normalized = claudeMetrics.normalizeClaudeUsageForUi(usage, msg?.message?.model || msg?.model || fallbackModel || '')
  const contextUsage = (normalized.inputTokens || 0) + (normalized.cacheReadTokens || 0) + (normalized.outputTokens || 0)
  const contextWindow = contextUsage > 0
    ? claudeMetrics.preferConfiguredContextWindow(claudeMetrics.getContextWindowForModel(msg?.message?.model || msg?.model || fallbackModel || ''))
    : 0
  return {
    inputTokens: normalized.inputTokens || 0,
    outputTokens: normalized.outputTokens || 0,
    cacheReadTokens: normalized.cacheReadTokens || 0,
    cacheCreationTokens: normalized.cacheCreationTokens || 0,
    contextUsage,
    contextWindow,
    contextSource: 'usage-estimate',
    contextSampleAt: claudeMetrics.parseClaudeTimestampMs(msg?.timestamp) || 0,
  }
}

function extractClaudeCompactBoundaryMetricsFromSdkMessage(msg, fallbackModel = '') {
  if (msg?.type !== 'system' || msg?.subtype !== 'compact_boundary') return null
  const meta = msg.compactMetadata || msg.compact_metadata || {}
  const postTokens = toNonNegativeMetricNumber(meta.postTokens ?? meta.post_tokens)
  const preTokens = toNonNegativeMetricNumber(meta.preTokens ?? meta.pre_tokens)
  const contextUsage = postTokens || preTokens
  if (!contextUsage) return null
  return {
    contextUsage,
    contextWindow: claudeMetrics.preferConfiguredContextWindow(claudeMetrics.getContextWindowForModel(msg?.model || fallbackModel || '')),
    contextSource: 'compact-boundary',
    contextSampleAt: claudeMetrics.parseClaudeTimestampMs(msg?.timestamp) || 0,
  }
}

function buildClaudeFinalTurnMetricsFromResultUsage(usage, model = '') {
  const normalized = claudeMetrics.normalizeClaudeUsageForUi(usage || {}, model || '')
  const hasResultUsage = hasClaudeUsageTokenFields(usage)
  return {
    hasResultUsage,
    inputTokens: hasResultUsage ? (normalized.inputTokens || 0) : undefined,
    outputTokens: hasResultUsage ? (normalized.outputTokens || 0) : undefined,
    cacheReadTokens: hasResultUsage ? (normalized.cacheReadTokens || 0) : undefined,
    cacheCreationTokens: hasResultUsage ? (normalized.cacheCreationTokens || 0) : undefined,
  }
}

function hasClaudeUsageTokenFields(usage) {
  if (!usage || typeof usage !== 'object') return false
  return [
    usage.input_tokens,
    usage.output_tokens,
    usage.cache_read_input_tokens,
    usage.cache_creation_input_tokens,
  ].some(value => Number.isFinite(Number(value)))
}

function createClaudeTurnUsageAccumulator() {
  const totals = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
  }
  return {
    add(sample = {}) {
      totals.inputTokens += toNonNegativeMetricNumber(sample.inputTokens)
      totals.outputTokens += toNonNegativeMetricNumber(sample.outputTokens)
      totals.cacheReadTokens += toNonNegativeMetricNumber(sample.cacheReadTokens)
      totals.cacheCreationTokens += toNonNegativeMetricNumber(sample.cacheCreationTokens)
      return {
        ...sample,
        inputTokens: totals.inputTokens,
        outputTokens: totals.outputTokens,
        cacheReadTokens: totals.cacheReadTokens,
        cacheCreationTokens: totals.cacheCreationTokens,
      }
    },
  }
}

function mergeClaudeLiveMetricSamples(base = {}, next = {}) {
  const prev = base && typeof base === 'object' ? base : {}
  const curr = next && typeof next === 'object' ? next : {}
  return {
    ...prev,
    ...curr,
    inputTokens: Math.max(
      toNonNegativeMetricNumber(prev.inputTokens),
      toNonNegativeMetricNumber(curr.inputTokens),
    ),
    outputTokens: Math.max(
      toNonNegativeMetricNumber(prev.outputTokens),
      toNonNegativeMetricNumber(curr.outputTokens),
    ),
    cacheReadTokens: Math.max(
      toNonNegativeMetricNumber(prev.cacheReadTokens),
      toNonNegativeMetricNumber(curr.cacheReadTokens),
    ),
    cacheCreationTokens: Math.max(
      toNonNegativeMetricNumber(prev.cacheCreationTokens),
      toNonNegativeMetricNumber(curr.cacheCreationTokens),
    ),
    durationMs: Math.max(
      toNonNegativeMetricNumber(prev.durationMs),
      toNonNegativeMetricNumber(curr.durationMs),
    ),
  }
}

/**
 * Phase 3：通过 TurnStore 发射 metrics。
 * 样本先进入 TurnStore，再从 snapshot 构建前端 payload。
 * 确保 StatusBar / footer / history 消费同一套值。
 */
function emitClaudeMetricsViaStore(sender, sample, sessionId, model, extra = {}) {
  const { snapshot } = submitSample({
    provider: 'claude',
    chatKey: sessionId,
    providerSessionId: sample.providerSessionId || '',
    source: sample.source,
    scope: sample.scope,
    allowTurnTokens: sample.allowTurnTokens,
    inputTokens: sample.inputTokens,
    outputTokens: sample.outputTokens,
    cacheReadTokens: sample.cacheReadTokens,
    cacheCreationTokens: sample.cacheCreationTokens,
    contextUsage: sample.contextUsage,
    contextWindow: sample.contextWindow,
    contextSource: sample.contextSource,
    contextSampleAt: sample.contextSampleAt,
    durationMs: sample.durationMs,
    completedAt: sample.completedAt,
    costUsd: sample.costUsd,
  })
  if (!snapshot) return

  safeSend(sender, CLAUDE_CHANNELS.AGENT_METRICS, {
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

/** 从用户文案里解析 Windows 绝对路径，用于 additionalDirectories（与 cwd 不同的根目录） */
function additionalDirsFromUserText(resolvedCwd, text) {
  if (typeof text !== 'string' || !text.trim()) return []
  const cwdNorm = path.resolve(resolvedCwd).toLowerCase()
  const isUnderCwd = (abs) => {
    const n = path.resolve(abs).toLowerCase()
    return n === cwdNorm || n.startsWith(cwdNorm + path.sep)
  }
  const out = new Set()
  const re = /([A-Za-z]:)([\\/][^|'<>\n\r]+)/g
  let m
  while ((m = re.exec(text)) !== null) {
    const raw = m[1] + m[2]
    let abs
    try {
      abs = path.resolve(raw)
    } catch (_) {
      continue
    }
    try {
      if (!fs.existsSync(abs)) continue
      const st = fs.statSync(abs)
      const dir = st.isDirectory() ? abs : path.dirname(abs)
      if (!isUnderCwd(dir)) out.add(dir)
    } catch (_) {}
  }
  return [...out]
}

const { execSync, execFileSync, exec, execFile } = require('child_process')

function resolveClaudeDoneReasonFromError(err) {
  const errMsg = err?.message || String(err || '')
  if (err?.name === 'AbortError' || errMsg.includes('AbortError') || errMsg.includes('The operation was aborted')) {
    return 'aborted'
  }
  return 'failed'
}

function finalizeClaudeDoneReason({
  resultReceived = false,
  exitCode = 0,
  fallbackReason = '',
  sessionFileIntegrity = null,
} = {}) {
  if (fallbackReason === 'aborted') return 'aborted'
  if (fallbackReason === 'failed') return 'failed'
  if (resultReceived) return 'completed'
  if (sessionFileIntegrity?.hasDanglingToolUse) return 'interrupted'
  if (exitCode !== 0) return 'failed'
  return 'interrupted'
}

// 完整性检查只看转录尾部：run 没拿到 result 时要判断的是“刚才这一轮有没有工具调用没等到结果”，
// 相关的行一定在末尾。整份读入几百 MB 的转录会瞬间占满主进程堆（2026-12 长会话退出事故的诱因之一）。
const CLAUDE_INTEGRITY_TAIL_BYTES = 64 * 1024 * 1024

/**
 * 转录尾部有没有“发起了但没等到结果”的工具调用。
 * 从文件末尾往前配对 tool_use / tool_result：块内按旧 → 新配对，块间用 openNewer / resultsNewer
 * 把“更靠后的块里出现过、但对应的另一半在更早的块里”的调用对上；遇到 result 行就把之前的配对
 * 清零并停止往更早的块读，最多回看 maxBytes（默认 64 MB）。
 * 与整份解析的差别：更早的、从没等到结果的工具调用不再影响判断。
 */
function analyzeClaudeJsonlFileIntegrity(filePath, { maxBytes = CLAUDE_INTEGRITY_TAIL_BYTES, chunkBytes } = {}) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null
    // 从后往前匹配：块内按旧→新配对；resultsNewer 记录“更靠后的块里出现过、但对应的 tool_use 还没看到”的结果
    let openNewer = new Set()
    let resultsNewer = new Set()
    let hasResultRow = false
    scanRangesBackwardSync(filePath, (buf, from, to) => {
      const openChunk = new Set()
      const resultsChunk = new Set()
      // 块内是旧 → 新处理的：遇到 result 行要清零，但同一块里更靠后的行还得照常处理
      let sawResultRow = false
      const addToolUse = (toolUseId) => {
        if (!toolUseId) return
        if (resultsNewer.has(toolUseId)) resultsNewer.delete(toolUseId)
        else openChunk.add(toolUseId)
      }
      const addToolResult = (toolUseId) => {
        if (!toolUseId) return
        if (openChunk.has(toolUseId)) openChunk.delete(toolUseId)
        else resultsChunk.add(toolUseId)
      }
      for (const [s, e] of lineRanges(buf, from, to)) {
        if (rangeHasAny(buf, s, e, ['"tool_use"', '"tool_result"', '"result"'])) {
          const entry = parseRange(buf, s, e)
          const type = entry?.type || entry?._source_type || ''
          if (type === 'result') {
            // 只清掉这条 result 行之前的配对（本块里更早的行）；更靠后的块在文件里位于 result 行之后，不受影响
            hasResultRow = true
            sawResultRow = true
            openChunk.clear()
            resultsChunk.clear()
            continue
          }
          const isAssistantEntry = type === 'assistant' || (type === 'message' && entry?.message?.role === 'assistant')
          const isUserEntry = type === 'user' || (type === 'message' && entry?.message?.role === 'user')
          if (isAssistantEntry && Array.isArray(entry?.message?.content)) {
            for (const block of entry.message.content) {
              if (block?.type === 'tool_use') addToolUse(String(block?.id || '').trim())
              if (block?.type === 'tool_result') addToolResult(String(block?.tool_use_id || block?.toolUseId || '').trim())
            }
          }
          if (isUserEntry && Array.isArray(entry?.message?.content)) {
            for (const block of entry.message.content) {
              if (block?.type === 'tool_result') addToolResult(String(block?.tool_use_id || block?.toolUseId || '').trim())
            }
          }
        }
      }
      for (const id of openChunk) openNewer.add(id)
      for (const id of resultsChunk) resultsNewer.add(id)
      // result 行把之前的配对全部清零：更早的块不需要再看
      return !sawResultRow
    }, { maxBytes, chunkBytes })
    return {
      hasResult: hasResultRow,
      hasDanglingToolUse: openNewer.size > 0,
    }
  } catch (_) {
    return null
  }
}

/** 获取项目面板状态路径 - 使用 ~/.claude/projects/<cwd-hash>/panel-state.json */
function getClaudeCodePanelStatePath() {
  // panel state 保存到 Electron userData 目录（属于 mindcraft 应用自身数据）
  const userDataDir = app.getPath('userData')
  return path.join(userDataDir, 'claude-panel-state.json')
}

/** 获取项目会话根目录（仅 hash 目录，不含具体项目名） */
function getClaudeProjectsRootDir(cwd) {
  const resolvedCwd = path.resolve(cwd || process.cwd())
  // Claude CLI 规则：每个非字母数字字符各替换为一个 -
  // D:\示例项目\7c_washing -> D-------7c-washing
  const namePart = resolvedCwd.split('').map(c => /[a-zA-Z0-9]/.test(c) ? c : '-').join('')
  const resultPath = path.join(os.homedir(), '.claude', 'projects', namePart)
  return resultPath
}

function buildClaudeAgentDonePayload({
  sessionId,
  cliSessionId = '',
  filePath = '',
  cwd = '',
  reason = 'completed',
  errorInfo = null,
} = {}) {
  const resolvedCliSessionId = String(cliSessionId || '').trim()
  const resolvedFilePath = filePath
    ? String(filePath)
    : (resolvedCliSessionId && cwd
      ? path.join(getClaudeProjectsRootDir(cwd), `${resolvedCliSessionId}.jsonl`)
      : '')

  return {
    sessionId,
    cliSessionId: resolvedCliSessionId,
    filePath: resolvedFilePath,
    reason,
    ...(errorInfo ? { errorInfo } : {}),
  }
}

function getClaudeSdkSessionId(message) {
  return typeof message?.session_id === 'string' ? message.session_id.trim() : ''
}

function validateClaudeSessionIdentity({
  expectedSessionId = '',
  currentSessionId = '',
  incomingSessionId = '',
} = {}) {
  const expected = String(expectedSessionId || '').trim()
  const current = String(currentSessionId || '').trim()
  const incoming = String(incomingSessionId || '').trim()
  if (!incoming) return { ok: true, sessionId: current || expected }
  const owned = expected || current
  if (owned && owned !== incoming) {
    return {
      ok: false,
      error: `Claude resume returned a different Claude session (${incoming}); expected ${owned}`,
    }
  }
  return { ok: true, sessionId: incoming }
}

function mergeActiveClaudeScanSummary(raw, record) {
  if (record?.provider?.cliSessionId) {
    const scannedCliSessionId = String(raw?.cliSessionId || raw?.id || '')
    if (scannedCliSessionId && scannedCliSessionId !== String(record.provider.cliSessionId)) return null
  }
  return mergeRegistryFields('claude', raw, record)
}

/** 扫描项目根目录下所有 .jsonl 会话文件，返回带时间戳和标题的会话列表 */
async function scanCliSessionsForProject(cwd) {
  const stop = perfStartIpc('claude-scan-sessions')
  const result = []
  let db = null
  try {
    const projectDir = getClaudeProjectsRootDir(cwd)
    if (!fs.existsSync(projectDir)) { stop({ empty: 1 }); return result }

    // T201: get SQLite db for session identity/runtime reads & writes
    try { db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) }) } catch (_) {}

    // 构建复合签名：目录签名 + 各文件 mtimeMs:size（T178 scan cache）
    const sigStop = perfStartIpc('claude-scan-signature')
    const files = listClaudeTopLevelJsonlPaths(projectDir)
    const sigParts = [`dir:${getDirectorySignature(projectDir)}`]
    for (const fp of files) {
      try {
        const st = fs.statSync(fp)
        sigParts.push(`${fp}:${Math.trunc(st.mtimeMs)}:${st.size}`)
      } catch (_) {
        sigParts.push(`${fp}:MISSING`)
      }
    }
    const signature = sigParts.join('|')
    sigStop({ files: files.length })

    const cached = _claudeScanCache.get(cwd)
    if (cached?.signature === signature) {
      // T179-P1 / T201: cache hit — lookup SQLite record, merge-only
      const attachStop = perfStartIpc('claude-scan-attach')
      for (const raw of cached.rawSummaries) {
        let record = db ? findByProviderScan(db, 'claude', { cliSessionId: raw.cliSessionId, filePath: raw.filePath }) : null
        if (!record && db) {
          // 合法异常：registry record 缺失，允许一次 repair 写
          record = ensureFromProviderScan(db, 'claude', raw, { cwd })
        }
        const summary = mergeActiveClaudeScanSummary(raw, record)
        if (summary) result.push(summary)
      }
      attachStop({ sessions: result.length, cacheHit: 1 })
      stop({ cacheHit: 1, sessions: result.length })
      return result
    }

    // 只扫描顶层 .jsonl（不递归，避免把 subagents 的 jsonl 当作独立对话）
    const rawStop = perfStartIpc('claude-scan-raw')
    const jsonlFiles = []
    for (const fullPath of files) {
      const cliSessionId = path.basename(fullPath, '.jsonl')
      let createdAt = null
      let updatedAt = null
      let mtimeMs = 0
      let fileSize = null
      try {
        const stats = fs.statSync(fullPath)
        createdAt = stats.birthtime || stats.mtime
        updatedAt = stats.mtime
        mtimeMs = Math.trunc(stats.mtimeMs)
        fileSize = stats.size
      } catch (_) {}
      jsonlFiles.push({ cliSessionId, filePath: fullPath, createdAt, updatedAt, mtimeMs, fileSize })
    }

    // 按最新对话时间倒序排序
    jsonlFiles.sort((a, b) => {
      const rawA = a.updatedAt || a.createdAt
      const rawB = b.updatedAt || b.createdAt
      const timeA = rawA ? new Date(rawA).getTime() : 0
      const timeB = rawB ? new Date(rawB).getTime() : 0
      return timeB - timeA
    })

    // T178: cache raw summaries (before registry attachment)，避免 registry 变更后缓存过期。
    // 同时对单个 .jsonl 文件按 (filePath, mtimeMs, size) 做 LRU 缓存（上限 512 条）：
    // 复合目录签名因单个活跃会话流式追加失效时，其余静态大文件 O(1) 命中，零重复解析/落库。
    rawStop({ files: jsonlFiles.length })
    const attachStop = perfStartIpc('claude-scan-attach')
    const rawSummaries = []
    for (const file of jsonlFiles) {
      const stamp = `${file.filePath}:${file.mtimeMs ?? 0}:${file.fileSize ?? 0}`
      const cachedFileSummary = claudeFileSummaryCache.get(file.filePath)
      let raw
      let record = null
      if (cachedFileSummary?.stamp === stamp) {
        claudeFileSummaryCache.delete(file.filePath)
        claudeFileSummaryCache.set(file.filePath, cachedFileSummary)
        raw = cachedFileSummary.raw
        record = db ? findByProviderScan(db, 'claude', { cliSessionId: raw.cliSessionId, filePath: raw.filePath }) : null
        if (!record && db) {
          record = ensureFromProviderScan(db, 'claude', raw, { cwd })
        }
      } else {
        const titleResult = getCachedClaudeSessionTitle(file.filePath, file.fileSize, file.updatedAt)
        const title = titleResult?.title || ''
        const isCustomTitle = titleResult?.isCustomTitle || false
        const meta = await readClaudeSessionMetaByFilePath(file.filePath, { db })
        raw = {
          // `id` is kept for renderer compatibility; new code should read cliSessionId.
          id: file.cliSessionId,
          cliSessionId: file.cliSessionId,
          providerSessionId: file.cliSessionId,
          createdAt: file.createdAt,
          updatedAt: file.updatedAt,
          filePath: file.filePath,
          fileSize: file.fileSize,
          title,
          providerTitle: title,
          providerTitleSource: isCustomTitle ? 'custom-title' : 'provider',
          isCustomTitle,
          model: meta.model || null,
          effort: meta.effort || null,
          modelTier: meta.modelTier || null,
        }
        if (claudeFileSummaryCache.size >= MAX_CLAUDE_FILE_SUMMARY_CACHE && !claudeFileSummaryCache.has(file.filePath)) {
          claudeFileSummaryCache.delete(claudeFileSummaryCache.keys().next().value)
        }
        claudeFileSummaryCache.set(file.filePath, { stamp, raw })
        // T201: ensure session record in SQLite, merge registry fields into summary
        record = db ? ensureFromProviderScan(db, 'claude', raw, { cwd }) : null
      }
      rawSummaries.push(raw)
      const summary = mergeActiveClaudeScanSummary(raw, record)
      if (summary) result.push(summary)
    }
    attachStop({ sessions: result.length, cacheHit: 0 })

    _claudeScanCache.set(cwd, { signature, rawSummaries })
    stop({ cacheHit: 0, sessions: result.length })
  } catch (_) {
    stop({ error: 1 })
  }
  return result
}

function normalizeClaudeSessionMeta(data = {}) {
  const validEfforts = new Set(['low', 'medium', 'high', 'xhigh', 'max'])
  const validTiers = new Set(CLAUDE_TIER_KEYS)
  const model = typeof data.model === 'string' ? data.model.trim() : ''
  const effortRaw = typeof data.effort === 'string' ? data.effort.trim().toLowerCase() : ''
  const tierRaw = typeof data.modelTier === 'string' ? data.modelTier.trim().toLowerCase() : ''
  const modelTier = tierRaw === 'reasoning' ? 'sonnet' : (validTiers.has(tierRaw) ? tierRaw : '')
  return {
    model,
    effort: validEfforts.has(effortRaw) ? effortRaw : '',
    modelTier,
  }
}

function compactClaudeSessionMeta(meta = {}) {
  const normalized = normalizeClaudeSessionMeta(meta)
  const result = {}
  if (normalized.model) result.model = normalized.model
  if (normalized.effort) result.effort = normalized.effort
  if (normalized.modelTier) result.modelTier = normalized.modelTier
  return result
}

function getClaudeSessionMetaPath(cwd, cliSessionId) {
  const sessionId = String(cliSessionId || '').trim()
  if (!cwd || !sessionId) return ''
  return path.join(getClaudeProjectsRootDir(cwd), `${sessionId}.meta.json`)
}

function readLegacyClaudeMetaFile(metaPath) {
  try {
    if (!metaPath || !fs.existsSync(metaPath)) return {}
    return compactClaudeSessionMeta(JSON.parse(fs.readFileSync(metaPath, 'utf8')))
  } catch (_) {
    return {}
  }
}

async function readClaudeSessionMetaByFilePath(filePath, { db: providedDb = null } = {}) {
  try {
    if (!filePath) return {}
    // T201: try SQLite first. When the session row already exists in SQLite,
    // it is managed by T201 — return immediately (even `{}`) without penetrating
    // into legacy session-registry or `.meta.json`.
    try {
      const db = providedDb || await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) })
      const record = db ? findByProviderScan(db, 'claude', { filePath }) : null
      if (record) {
        return compactClaudeSessionMeta(record.runtime || {})
      }
    } catch (_) { /* fall through to legacy reads when DB unavailable */ }

    const registryRecord = findSessionRecordByProvider({ agent: 'claude', filePath }, sessionRegistryOptionsForTest || {})
    const registryMeta = compactClaudeSessionMeta(registryRecord?.runtime || {})
    if (registryMeta.model || registryMeta.effort || registryMeta.modelTier) return registryMeta

    if (!String(filePath).toLowerCase().endsWith('.jsonl')) return {}
    const metaPath = String(filePath).replace(/\.jsonl$/i, '.meta.json')
    return readLegacyClaudeMetaFile(metaPath)
  } catch (_) {
    return {}
  }
}

async function readClaudeSessionMeta(cwd, cliSessionId) {
  const sessionId = String(cliSessionId || '').trim()
  if (!sessionId) return {}
  const metaPath = getClaudeSessionMetaPath(cwd, sessionId)
  const jsonlPath = metaPath ? metaPath.replace(/\.meta\.json$/i, '.jsonl') : ''

  // T201: try SQLite first. If the session row already exists in SQLite,
  // return immediately without cascading into legacy registry or `.meta.json`.
  try {
    const db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) })
    const record = db ? findByProviderScan(db, 'claude', {
      cliSessionId: sessionId,
      ...(jsonlPath ? { filePath: jsonlPath } : {}),
    }) : null
    if (record) {
      return compactClaudeSessionMeta(record.runtime || {})
    }
  } catch (_) { /* fall through to legacy reads when DB unavailable */ }

  const registryRecord = findSessionRecordByProvider({
    agent: 'claude',
    cliSessionId: sessionId,
    ...(jsonlPath ? { filePath: jsonlPath } : {}),
  }, sessionRegistryOptionsForTest || {})
  const registryMeta = compactClaudeSessionMeta(registryRecord?.runtime || {})
  if (registryMeta.model || registryMeta.effort || registryMeta.modelTier) return registryMeta

  return readLegacyClaudeMetaFile(metaPath)
}

async function buildSessionInstructionPrompt(instruction = {}) {
  return buildFullInstructionPrompt(instruction)
}

async function writeClaudeSessionMeta(cwd, cliSessionId, data = {}, { chatKey, filePath } = {}) {
  const meta = normalizeClaudeSessionMeta(data)
  if (filePath) claudeFileSummaryCache.delete(filePath)
  const inferredPath = (!filePath && cwd && cliSessionId)
    ? path.join(getClaudeProjectsRootDir(cwd), `${String(cliSessionId).trim()}.jsonl`)
    : ''
  if (inferredPath) claudeFileSummaryCache.delete(inferredPath)
  let db = null
  try { db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) }) } catch (_) {}
  const result = upsertRuntimeByProvider(db, {
    agent: 'claude',
    chatKey,
    filePath,
    cliSessionId,
    runtime: meta,
  })
  if (result?.ok) await persistDb()
  return result
}

async function deleteClaudeSessionArtifacts(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return false
    claudeFileSummaryCache.delete(filePath)
    claudeSessionTitleCache.delete(filePath)
    let db = null
    try { db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) }) } catch (_) {}
    const record = (db && findByProviderScan(db, 'claude', { filePath }))
      || findSessionRecordByProvider({ agent: 'claude', filePath }, sessionRegistryOptionsForTest || {})
    fs.unlinkSync(filePath)
    deleteSessionRecordsByProvider({ agent: 'claude', filePath }, sessionRegistryOptionsForTest || {})
    // T201: also clean up SQLite
    if (record?.chatKey) {
      removeStore(record.chatKey)
      if (db) deleteSession(db, record.chatKey)
    }
    if (db) await persistDb()
    const metaPath = String(filePath).replace(/\.jsonl$/i, '.meta.json')
    try {
      if (metaPath !== filePath && fs.existsSync(metaPath)) fs.unlinkSync(metaPath)
    } catch (e) {
      console.warn('[claude-delete-session-file] meta delete failed:', e?.message || e)
    }
    return true
  } catch (e) {
    console.warn('[claude-delete-session-file] failed:', e?.message || e)
    return false
  }
}

function readClaudeCodePanelState() {
  const fp = getClaudeCodePanelStatePath()
  const normalizeState = (j) => {
    if (!j || typeof j !== 'object') return null
    const projects = Array.isArray(j.projects) ? j.projects : null
    const tabs = Array.isArray(j.tabs) ? j.tabs : null
    if (!projects && !tabs) return null
    return {
      lastCwd: typeof j.lastCwd === 'string' ? j.lastCwd : '',
      activeProjectId: typeof j.activeProjectId === 'string' ? j.activeProjectId : null,
      activeChatId: typeof j.activeChatId === 'string' ? j.activeChatId : null,
      projects: projects || null,
      tabs: tabs || null,
    }
  }
  try {
    if (!fs.existsSync(fp)) return null
    const raw = fs.readFileSync(fp, 'utf8')
    const state = normalizeState(JSON.parse(raw))
    if (!state) return null
    return state
  } catch (e) {
    console.warn('[claude-code-ui] read failed:', e?.message || e)
    return null
  }
}

function serializeClaudeCodePanelState(payload) {
  // 兼容新旧字段：优先使用 projects（新），回退到 tabs（旧）
  const projects = Array.isArray(payload?.projects) ? payload.projects : null
  const tabs = Array.isArray(payload?.tabs) ? payload.tabs : null
  return JSON.stringify({
    lastCwd: payload?.lastCwd != null ? String(payload.lastCwd) : '',
    // beta.38：持久化活跃项目/会话选中（此前写盘剥掉，重启后活跃选中丢失，
    // 回落到“最新会话”；codex 侧 writePanelState 本就原样写全 payload）
    activeProjectId: typeof payload?.activeProjectId === 'string' ? payload.activeProjectId : null,
    activeChatId: typeof payload?.activeChatId === 'string' ? payload.activeChatId : null,
    projects: projects || tabs || [],
  })
}

let _claudePanelWriteChain = Promise.resolve()
let _claudePanelWriteSeq = 0

function writeClaudeCodePanelState(payload) {
  const fp = getClaudeCodePanelStatePath()
  const dir = path.dirname(fp)
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  const tmp = `${fp}.${process.pid}.tmp`
  const body = serializeClaudeCodePanelState(payload)
  fs.writeFileSync(tmp, body, 'utf8')
  try {
    fs.renameSync(tmp, fp)
  } catch (_) {
    fs.copyFileSync(tmp, fp)
    try { fs.unlinkSync(tmp) } catch (_) {}
  }
  // T201: syncPanelStateSessions removed — session identity now lives in SQLite
}

function writeClaudeCodePanelStateAsync(payload) {
  let body = ''
  try {
    body = serializeClaudeCodePanelState(payload)
  } catch (e) {
    console.warn('[claude-code-ui] serialize failed:', e?.message || e)
    return Promise.resolve(false)
  }
  const fp = getClaudeCodePanelStatePath()
  const job = _claudePanelWriteChain.then(async () => {
    try {
      await fs.promises.mkdir(path.dirname(fp), { recursive: true })
      const tmp = `${fp}.${process.pid}.${++_claudePanelWriteSeq}.tmp`
      await fs.promises.writeFile(tmp, body, 'utf8')
      try {
        await fs.promises.rename(tmp, fp)
      } catch (_) {
        await fs.promises.copyFile(tmp, fp)
        try { await fs.promises.unlink(tmp) } catch (_) {}
      }
      return true
    } catch (e) {
      console.warn('[claude-code-ui] async write failed:', e?.message || e)
      return false
    }
  })
  _claudePanelWriteChain = job.catch(() => {})
  return job
}

const CLAUDE_PLUGINS_DIR = path.join(os.homedir(), '.claude', 'plugins')

// readPluginsState 已提取到 ./pluginState.js，在此仅做适配调用：CLI 偶发超时/失败时兜底，避免已安装插件全部显示为"未安装"
let _installedPluginsCache = null

// ─── Skills 管理 ───────────────────────────────────────────────
const {
  fetchSkillsMarketplace,
  mapMarketplaceSkill,
  resetCache: resetSkillsMarketplaceCache,
} = createSkillsMarketplaceClient('claude')

let _skillsStateCache = null


async function readInstalledPlugins() {
  try {
    const claudePath = await findSystemClaude()
    if (!claudePath) return _installedPluginsCache || []
    const isCmdShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(claudePath)
    const cmd = isCmdShim ? 'cmd.exe' : claudePath
    const args = isCmdShim
      ? ['/c', claudePath, 'plugin', 'list', '--json']
      : ['plugin', 'list', '--json']
    const out = execFileSync(cmd, args, { encoding: 'utf8', timeout: 10000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const j = JSON.parse(out.trim())
    const result = Array.isArray(j) ? j.map(p => ({
      id: p.id || p.plugin || p.name || String(p),
      version: p.version || '',
      enabled: p.enabled !== false,
      scope: p.scope || 'user',
      installPath: p.installPath || '',
    })) : []
    _installedPluginsCache = result  // 成功时更新缓存
    return result
  } catch (_) {
    console.warn('[claude] plugin list failed, returning stale cache');
    return _installedPluginsCache || []
  }
}

function setupClaudeHandlers({ onWorkspaceOpened } = {}) {
  // 取证锚点：handlers 就绪即落一条（应用启动时间 + pid，断流日志与
  // 应用生命周期对齐用；也让日志文件在启动时即创建，而非首条消息时）
  logRunLifecycleEvent('claude:handlers-ready', { pid: process.pid })

  // 应用启动时立即预热 SDK，避免第一次对话时冷启动延迟
  loadClaudeAgentSdk().catch(() => {})

  // 同步 renderer 端 perf flag 到主进程
  ipcMain.handle(CORE_CHANNELS.SET_PERF_ENABLED, (_, v) => { setPerfEnabled(v) })

  // 直接读写 ~/.claude/settings.json，与系统 Claude 配置一致
  const getSettingsPath = () => path.join(os.homedir(), '.claude', 'settings.json')

  /** 读取全局 settings.json（不存在则返回空对象） */
  function readGlobalSettings() {
    try {
      const p = getSettingsPath()
      if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'))
    } catch {}
    return {}
  }
  /**
   * 把"自动压缩窗口"设置声明为 Claude Code 的模型上下文窗口。
   * Claude Code 对非 claude- 前缀的模型一律按 200K 窗口计算并据此封顶自动压缩窗口（设 500K 仍
   * 在 ≈167K 压缩）；进程环境 CLAUDE_CODE_MAX_CONTEXT_TOKENS 是它读取这类模型窗口的入口。
   * 设置 ≤ 200K 或未设置时返回空对象，不改变现有行为。须在 run 启动的回填之后调用。
   */
  function buildClaudeModelContextEnv() {
    try {
      return resolveClaudeModelContextEnv(readGlobalSettings()?.autoCompactWindow)
    } catch {}
    return {}
  }
  function sanitizeClaudeSettingsForWrite(settings = {}, { preserveExistingInternal = false } = {}) {
    const next = settings && typeof settings === 'object' && !Array.isArray(settings)
      ? { ...settings }
      : {}
    delete next.key
    delete next.url
    delete next.apiKey
    delete next.primaryApiKey
    delete next.baseURL
    delete next.apiBaseUrl
    if (next.env && typeof next.env === 'object') {
      next.env = { ...next.env }
      delete next.env.ANTHROPIC_REASONING_MODEL
      if (typeof next.env.ANTHROPIC_BASE_URL === 'string' && next.env.ANTHROPIC_BASE_URL.trim()) {
        next.env.ANTHROPIC_BASE_URL = toAnthropicRuntimeBaseUrl(next.env.ANTHROPIC_BASE_URL)
      }
    }
    if (next.permissionPolicy !== undefined) {
      if (!preserveExistingInternal || getClaudePref('permissionPolicy') === undefined) {
        setClaudePref('permissionPolicy', next.permissionPolicy)
      }
      delete next.permissionPolicy
    }
    if (next.language && ['zh-CN', 'en-US'].includes(next.language)) {
      if (!preserveExistingInternal || getClaudePref('language') === undefined) {
        setClaudePref('language', next.language)
      }
      delete next.language
    }
    if (next.pathToClaudeCodeExecutable !== undefined) {
      if (!preserveExistingInternal || getClaudePref('executablePath') === undefined) {
        setClaudePref('executablePath', next.pathToClaudeCodeExecutable)
      }
      delete next.pathToClaudeCodeExecutable
    }
    if (next.gitMirrorUrl !== undefined) {
      if (!preserveExistingInternal || !internalConf.get('gitMirrorUrl')) {
        internalConf.set('gitMirrorUrl', String(next.gitMirrorUrl || '').trim())
      }
      delete next.gitMirrorUrl
    }
    if (next.memoryInjectMode !== undefined) {
      if (!preserveExistingInternal || !internalConf.get('claudeMemoryInjectMode')) {
        internalConf.set('claudeMemoryInjectMode', next.memoryInjectMode)
      }
      delete next.memoryInjectMode
    }
    if (next.theme !== undefined) {
      delete next.theme
    }
    // sdk.d.ts EffortLevel / Options.effort 允许 max；不支持的模型由 SDK 降级，
    // 写入配置时不再由 MindCraft 强制改成 xhigh。
    return next
  }
  /** 写入全局 settings.json */
  function writeGlobalSettings(obj) {
    const settingsDir = path.join(os.homedir(), '.claude')
    if (!fs.existsSync(settingsDir)) fs.mkdirSync(settingsDir, { recursive: true })
    fs.writeFileSync(getSettingsPath(), JSON.stringify(sanitizeClaudeSettingsForWrite(obj, {
      preserveExistingInternal: true,
    }), null, 2), 'utf8')
  }
  setClaudeConfRef({ readGlobalSettings, writeGlobalSettings })

  // 确保 settings.json 中有 skipWebFetchPreflight: true，否则 WebFetch 在国内网络会失败
  // （SDK 的 preflight 验证请求到 claude.ai 被 Cloudflare/GFW 阻断）
  try {
    const s = readGlobalSettings()
    if (s.skipWebFetchPreflight !== false) {
      s.skipWebFetchPreflight = true
      writeGlobalSettings(s)
    }
  } catch (_) {}

  // ─── 一次性迁移：清理 settings.json 中 App 专属字段（T118）────────────────
  // 将 permissionPolicy/language/pathToClaudeCodeExecutable/gitMirrorUrl 从
  // ~/.claude/settings.json 中的 App 专属字段迁移到 claude-internal.json
  try {
    const s = readGlobalSettings()
    let dirty = false
    // 迁移 permissionPolicy → internalConf
    if (s.permissionPolicy !== undefined) {
      if (!internalConf.get('claudePermissionPolicy')) {
        internalConf.set('claudePermissionPolicy', s.permissionPolicy)
      }
      delete s.permissionPolicy
      dirty = true
    }
    // 迁移 language（仅当值为已知 App UI 语言时；非 App UI 语言的保留为 SDK 设置）
    if (s.language && ['zh-CN', 'en-US'].includes(s.language)) {
      if (!internalConf.get('claudeLanguage')) {
        internalConf.set('claudeLanguage', s.language)
      }
      delete s.language
      dirty = true
    }
    // 迁移 pathToClaudeCodeExecutable → internalConf
    if (s.pathToClaudeCodeExecutable !== undefined) {
      if (!internalConf.get('claudeExecutablePath')) {
        internalConf.set('claudeExecutablePath', s.pathToClaudeCodeExecutable)
      }
      delete s.pathToClaudeCodeExecutable
      dirty = true
    }
    // 迁移 gitMirrorUrl → internalConf
    if (s.gitMirrorUrl !== undefined) {
      if (!internalConf.get('gitMirrorUrl')) {
        internalConf.set('gitMirrorUrl', s.gitMirrorUrl)
      }
      delete s.gitMirrorUrl
      dirty = true
    }
    // 删除旧版遗留 theme（已在 theme.json 正确存储）
    if (s.theme !== undefined) {
      delete s.theme
      dirty = true
    }
    if (dirty) writeGlobalSettings(s)
  } catch (e) {
    console.warn('[claude] settings migration failed (non-fatal):', e?.message || e)
  }

  ipcMain.handle(CLAUDE_CHANNELS.LOAD_CODE_PANEL_STATE, () => readClaudeCodePanelState())
  // T178: in-flight dedup — 同 cwd 并发调用共享同一结果
  ipcMain.handle(CLAUDE_CHANNELS.SCANNER_PROJECTS_SESSIONS, async (_, { cwd }) => {
    // 项目激活即登记 main 侧 workspace 授权（workspaceRegistry，B8/C4）
    onWorkspaceOpened?.({ cwd, source: 'claude-project-scan' })
    const pending = _pendingClaudeScans.get(cwd)
    if (pending) return (await pending).map(s => ({ ...s }))
    const promise = Promise.resolve(scanCliSessionsForProject(cwd))
    _pendingClaudeScans.set(cwd, promise)
    try { return await promise }
    finally { _pendingClaudeScans.delete(cwd) }
  })
  ipcMain.handle(CLAUDE_CHANNELS.READ_SESSION_META, (_, { cwd, cliSessionId, filePath } = {}) => {
    if (filePath) return readClaudeSessionMetaByFilePath(filePath)
    return readClaudeSessionMeta(cwd, cliSessionId)
  })
  ipcMain.handle(CLAUDE_CHANNELS.WRITE_SESSION_META, (_, { cwd, cliSessionId, filePath, chatKey, sessionId, data } = {}) => {
    return writeClaudeSessionMeta(cwd, cliSessionId, data, { chatKey: chatKey || sessionId, filePath })
  })
  ipcMain.handle(CLAUDE_CHANNELS.RENAME_SESSION, async (_, { sessionId, title, cwd }) => {
    if (!sessionId || !title) return { success: false, error: 'missing sessionId or title' }
    try {
      // T201: look up by provider in SQLite first, fall back to JSON registry
      let db = null
      let record = null
      try { db = await getDb({ userDataDir: getMindCraftUserDataDir() }) } catch (_) {}
      if (db) record = findByProviderScan(db, 'claude', { cliSessionId: sessionId })
      if (!record?.chatKey) {
        record = findSessionRecordByProvider({ agent: 'claude', cliSessionId: sessionId }, sessionRegistryOptionsForTest || {})
      }
      if (!record?.chatKey) return { success: false, error: 'registry session not found' }
      const result = setSessionTitle(db, record.chatKey, title, {
        agent: 'claude',
        cwd: cwd || record.cwd,
        cliSessionId: record.provider?.cliSessionId || sessionId,
        filePath: record.provider?.filePath || '',
      })
      if (result?.ok) await persistDb()
      return { success: Boolean(result?.ok), error: result?.error }
    } catch (e) {
      console.error('[claude-rename-session] error:', e)
      return { success: false, error: e?.message || 'unknown' }
    }
  })
  ipcMain.handle(CLAUDE_CHANNELS.READ_SESSION, async (_, { filePath }) => {
    try {
      if (!filePath) {
        console.warn('[claude-read-session-file] file not found:', filePath)
        return { error: 'file_not_found' }
      }
      let st
      try {
        st = await fs.promises.stat(filePath)
      } catch (_) {
        console.warn('[claude-read-session-file] file not found:', filePath)
        return { error: 'file_not_found' }
      }
      const fileSize = st.size
      const FULL_THRESHOLD = 1024 * 1024 // 1MB 以下全读

      let rawText
      if (fileSize < FULL_THRESHOLD) {
        rawText = await fs.promises.readFile(filePath, 'utf8')
      } else {
        // 大文件读尾部：异步读取 2MB 数据，避免阻塞主进程事件循环
        const tailSize = Math.min(fileSize, 2048 * 1024)
        const start = fileSize - tailSize
        const fh = await fs.promises.open(filePath, 'r')
        const buf = Buffer.allocUnsafe(tailSize)
        let bytesRead = 0
        try {
          const readRes = await fh.read(buf, 0, tailSize, start)
          bytesRead = readRes.bytesRead
        } finally {
          try { await fh.close() } catch (_) {}
        }
        // 跳到第一行完整的位置（可能截断了第一个 JSON 行）
        const text = buf.subarray(0, bytesRead).toString('utf8')
        const firstNewline = text.indexOf('\n')
        rawText = firstNewline >= 0 ? text.slice(firstNewline + 1) : text
      }

      const lines = rawText.split('\n').filter(line => line.trim())
      const messages = []
      const entriesForMessages = []
      for (const line of lines) {
        if (line.length >= 1024 && CLAUDE_API_REQUEST_BLOB_HEAD_RE.test(line.slice(0, 120))) continue
        try {
          const entry = JSON.parse(line)

          if (entry.type === 'queue-operation' && entry.content) {
            messages.push({ type: 'queue-operation', content: entry.content })
            entriesForMessages.push(entry)
            continue
          }

          if (entry.uuid) {
            const msgData = entry.message || entry
            const sourceType = (entry.type === 'message' && entry.message?.role === 'assistant')
              ? 'assistant'
              : entry.type
            msgData._source_type = sourceType
            if (entry.isMeta === true) msgData._isMeta = true
            if (entry.attachment) msgData._attachment = entry.attachment

            if (entry.type === 'user' && entry.message) {
              msgData._is_user_wrapper = true
            } else if (sourceType === 'assistant') {
              msgData._is_assistant_wrapper = true
            } else if (entry.type === 'command' || entry.type === 'skill' || entry.type === 'tool_use') {
              msgData._is_tool_message = true
            }

            messages.push(msgData)
            entriesForMessages.push(entry)
          }
        } catch (e) {
          console.warn('[claude-read-session-file] parse error:', e?.message)
        }
      }
      annotateClaudeHistoryMessagesWithTurnTokens(messages, entriesForMessages)
      return messages
    } catch (e) {
      console.warn('[claude-read-session-file] failed:', e?.message || e)
      return []
    }
  })

  // 分页读取：从尾部开始按页读取历史消息
  // 参数：{ filePath, page: 0, pageSize: 50 }
  // page=0 读取最后 pageSize 条，page=1 读取再往前 pageSize 条
  // 返回：{ messages, hasMore: boolean, totalPages: number }
  ipcMain.handle(CLAUDE_CHANNELS.READ_SESSION_FILE_RANGE, async (_, { filePath, page = 0, pageSize = 50 }) => {
    const stop = perfStartIpc(CLAUDE_CHANNELS.READ_SESSION_FILE_RANGE, { page, pageSize })
    try {
      if (!filePath || !fs.existsSync(filePath)) {
        stop()
        return { messages: [], hasMore: false, totalPages: 0, error: 'file_not_found' }
      }
      const pageData = readJsonlPageLinesFromTail(filePath, page, pageSize)

      const messages = []
      const entriesForMessages = []
      const collectMessages = (line) => {
        const cleanLine = String(line || '').replace(/^\uFEFF/, '')
        if (!cleanLine.trim()) return
        try {
          const entry = JSON.parse(cleanLine)
          if (entry.type === 'queue-operation' && entry.content) {
            messages.push({ type: 'queue-operation', content: entry.content })
            entriesForMessages.push(entry)
            return
          }
          if (entry.uuid) {
            const msgData = entry.message || entry
            const sourceType = (entry.type === 'message' && entry.message?.role === 'assistant')
              ? 'assistant'
              : entry.type
            msgData._source_type = sourceType
            if (entry.isMeta === true) msgData._isMeta = true
            if (entry.attachment) msgData._attachment = entry.attachment
            if (entry.type === 'user' && entry.message) {
              msgData._is_user_wrapper = true
              // MindCraft \u4F1A\u8BDD\u540D\u6807\u7B7E\u5DF2\u968F\u6D88\u606F\u843D\u76D8 transcript\uFF08\u6807\u9898\u5143\u6570\u636E\uFF09\uFF0C
              // \u5386\u53F2\u8BFB\u56DE\u65F6\u4ECE\u5C55\u793A\u5C42\u5265\u6389
              const stripTag = (value) => {
                if (typeof value === 'string' && value.includes('<mindcraft_session_name')) {
                  return value.replace(/<mindcraft_session_name>[\s\S]*?<\/mindcraft_session_name>\s*/, '')
                }
                if (Array.isArray(value)) {
                  return value.map(block => (block && typeof block.text === 'string' && block.text.includes('<mindcraft_session_name'))
                    ? { ...block, text: block.text.replace(/<mindcraft_session_name>[\s\S]*?<\/mindcraft_session_name>\s*/, '') }
                    : block)
                }
                return value
              }
              msgData.content = stripTag(msgData.content)
            }
            else if (sourceType === 'assistant') {
              msgData._is_assistant_wrapper = true
            }
            else if (entry.type === 'command' || entry.type === 'skill' || entry.type === 'tool_use') msgData._is_tool_message = true
            messages.push(msgData)
            entriesForMessages.push(entry)
          } else if (entry.type === 'ai-title') {
            // AI 生成的标题，作为特殊消息保留
            messages.push({ type: 'ai-title', aiTitle: entry.aiTitle })
            entriesForMessages.push(entry)
          }
        } catch (_) {}
      }

      for (const line of pageData.lines) collectMessages(line)
      annotateClaudeHistoryMessagesWithTurnTokens(messages, entriesForMessages)

      const hasMore = pageData.hasMore
      stop({ fileSize: pageData.fileSize, returned: messages.length, hasMore: hasMore ? 1 : 0, totalPages: pageData.totalPages })
      return { messages, hasMore, totalPages: pageData.totalPages }
    } catch (e) {
      console.warn('[claude-read-session-file-range] failed:', e?.message || e)
      stop()
      return { messages: [], hasMore: false, totalPages: 0 }
    }
  })

  ipcMain.handle(CLAUDE_CHANNELS.GET_FILE_STAT, (_, { filePath }) => {
    try {
      if (!filePath || !fs.existsSync(filePath)) return null
      const stats = fs.statSync(filePath)
      return { size: stats.size, mtime: stats.mtime }
    } catch (e) {
      console.warn('[claude-get-file-stat] failed:', e?.message || e)
      return null
    }
  })
  // beta.44：DELETE_SESSION_FILE 全链路（运行回收 + 工件删除）抽具名函数——
  // ipcMain.handle（UI 侧栏/面板）与 orchestrate_delete_session MCP 工具
  // （经 orchestrator dep deleteSessionArtifacts 注入）共用，零行为分叉。
  async function deleteClaudeSessionWithCleanup(filePath) {
    // 删除会话时同步回收其 CLI 进程，避免子进程变孤儿常驻：
    // 已完成 turn 的驻留 query 直接 close；仍在运行的 run 按用户中止处理（对齐 AGENT_ABORT）。
    try {
      let db = null
      try { db = await getDb({ userDataDir: getMindCraftUserDataDir() }) } catch (_) {}
      const record = (db && findByProviderScan(db, 'claude', { filePath }))
        || findSessionRecordByProvider({ agent: 'claude', filePath }, sessionRegistryOptionsForTest || {})
      const chatKey = record?.chatKey || ''
      if (chatKey) {
        parkedQueries.close(chatKey, '会话已删除')
        const active = agentSessions.get(chatKey)
        if (active && !active.abortRequested) {
          logRunLifecycleEvent('claude:run-abort', { chatKey, runId: active.runId, source: 'delete-session' })
          active.abortRequested = true
          interactiveRequests.cancelRun(chatKey, active.runId)
          try { active.abortController?.abort?.() } catch (_) {}
          try { active.query?.close?.() } catch (_) {}
        }
      }
    } catch (e) {
      console.warn('[claude-delete-session-file] runtime cleanup failed:', e?.message || e)
    }
    return deleteClaudeSessionArtifacts(filePath)
  }
  ipcMain.handle(CLAUDE_CHANNELS.DELETE_SESSION_FILE, async (_, { filePath }) => {
    return deleteClaudeSessionWithCleanup(filePath)
  })
  ipcMain.handle(CLAUDE_CHANNELS.SAVE_CODE_PANEL_STATE, (_, payload) => {
    return writeClaudeCodePanelStateAsync(payload)
  })
  ipcMain.on(CLAUDE_CHANNELS.SAVE_CODE_PANEL_STATE_SYNC, (event, payload) => {
    try {
      writeClaudeCodePanelState(payload)
      event.returnValue = true
    } catch (e) {
      console.warn('[claude-code-ui] sync write failed:', e?.message || e)
      event.returnValue = false
    }
  })

  ipcMain.handle(CORE_CHANNELS.PLUGINS_GET_STATE, async () => {
    const state = readPluginsState(CLAUDE_PLUGINS_DIR)
    const installed = await readInstalledPlugins()
    // 双索引匹配：先精确 ID，失败则按插件名 fallback
    // （不同 marketplace 目录名会导致 ID 后缀不同，如 anthropics-claude-plugins-official vs claude-plugins-official）
    const installedById = new Map(installed.map(p => [p.id, p]))
    const installedByName = new Map()
    for (const p of installed) {
      const name = (p.id || '').split('@')[0]
      if (name && !installedByName.has(name)) installedByName.set(name, p)
    }
    for (const p of state.plugins) {
      let match = installedById.get(p.id)
      if (!match) match = installedByName.get((p.id || '').split('@')[0])
      p.installed = !!match
      p.enabled = match ? match.enabled : true
    }
    return state
  })
  // ---- ClaudeCode CLI executor (shared, Batch 5a) ----
  const execClaudeCli = createCliExecutor({ findBinary: findSystemClaude, agentName: "claude" })

  ipcMain.handle(CORE_CHANNELS.PLUGINS_SAVE_STATE, () => true)

  ipcMain.handle(CORE_CHANNELS.PLUGINS_INSTALL, async (_, pluginId) => {
    try {
      await execClaudeCli(['plugin', 'install', pluginId])
      _installedPluginsCache = null // 安装后清缓存，下次自动刷新
      slashCommandsCache.clear() // 插件安装后刷新 slash command 缓存
      return { ok: true }
    } catch (e) {
      const errMsg = e?.stderr || e?.message || String(e)
      console.error('[claude] plugin install failed:', errMsg)
      return { ok: false, error: errMsg }
    }
  })

  ipcMain.handle(CORE_CHANNELS.PLUGINS_UNINSTALL, async (_, pluginId) => {
    try {
      await execClaudeCli(['plugin', 'uninstall', pluginId])
      _installedPluginsCache = null
      slashCommandsCache.clear() // 插件卸载后刷新 slash command 缓存
      return { ok: true }
    } catch (e) {
      const errMsg = e?.stderr || e?.message || String(e)
      console.error('[claude] plugin uninstall failed:', errMsg)
      return { ok: false, error: errMsg }
    }
  })

  ipcMain.handle(CORE_CHANNELS.PLUGINS_ENABLE, async (_, pluginId) => {
    try {
      await execClaudeCli(['plugin', 'enable', pluginId])
      _installedPluginsCache = null // 启用后清缓存
      slashCommandsCache.clear() // 插件启用后刷新 slash command 缓存
      return { ok: true }
    } catch (e) {
      const errMsg = e?.stderr || e?.message || String(e)
      console.error('[claude] plugin enable failed:', errMsg)
      return { ok: false, error: errMsg }
    }
  })

  ipcMain.handle(CORE_CHANNELS.PLUGINS_DISABLE, async (_, pluginId) => {
    try {
      await execClaudeCli(['plugin', 'disable', pluginId])
      _installedPluginsCache = null // 禁用后清缓存
      slashCommandsCache.clear() // 插件禁用后刷新 slash command 缓存
      return { ok: true }
    } catch (e) {
      const errMsg = e?.stderr || e?.message || String(e)
      console.error('[claude] plugin disable failed:', errMsg)
      return { ok: false, error: errMsg }
    }
  })

  const defaultModels = []

  // 内部配置存储（providers/tierModels 等不属于 settings.json 的数据）
  // 打包后 electron-conf 可能因路径/权限问题初始化失败，降级为 JSON 文件存储
  let internalConf
  try {
    internalConf = new Conf({ name: 'claude-internal' })
  } catch (e) {
    console.warn('[claude] electron-conf init failed, using json fallback:', e?.message)
    const fallbackPath = path.join(app.getPath('userData'), 'claude-internal.json')
    const loadFallback = () => {
      try { return JSON.parse(fs.readFileSync(fallbackPath, 'utf8')) } catch { return {} }
    }
    const saveFallback = (data) => {
      try { fs.writeFileSync(fallbackPath, JSON.stringify(data, null, 2), 'utf8') } catch {}
    }
    internalConf = {
      get: (k, def) => { const d = loadFallback(); return k in d ? d[k] : def },
      set: (k, v) => { const d = loadFallback(); d[k] = v; saveFallback(d) },
    }
  }

  /** 从全局 settings.json 读取配置（兼容旧键名） */
  function _resolveFacadePref(facadeKey, internalKey, fallback) {
    const fv = getClaudePref(facadeKey);
    return fv !== undefined ? fv : internalConf.get(internalKey, fallback);
  }
  function confGet(key, def) {
    const s = readSystemSettingsJson() || {}

    // T198: route internal-only prefs through settingsFacade first
    if (key === 'claudePermissionPolicy') return _resolveFacadePref('permissionPolicy', 'claudePermissionPolicy', s.permissionPolicy || def)
    if (key === 'claudeLanguage') return _resolveFacadePref('language', 'claudeLanguage', s.language || def)
    if (key === 'claudeModel') {
      const fv = getClaudePref('model');
      if (fv !== undefined && typeof fv === 'string' && fv.trim()) return fv.trim();
      // 重要：~/.claude/settings.json 的顶层 model 在本项目中表示 tier（sonnet/opus/...），不是”真实模型ID”。
      const stored = internalConf.get('claudeModel', '')
      return (typeof stored === 'string' && stored.trim()) ? stored.trim() : def
    }
    if (key === 'claudeExecutablePath') return _resolveFacadePref('executablePath', 'claudeExecutablePath', s.pathToClaudeCodeExecutable || '')
    if (key.startsWith('tierModels.')) {
      const tier = key.split('.')[1]
      const fv = getClaudePref('tierModels');
      if (fv && typeof fv === 'object' && fv[tier]) return fv[tier];
      const stored = internalConf.get('tierModels', null)
      if (stored) return stored[tier] || ''
      const tm = s.tierModels || {}
      return tm[tier] || ''
    }
    if (key === 'tierModels') {
      const fv = getClaudePref('tierModels');
      if (fv && typeof fv === 'object' && Object.keys(fv).length > 0) return fv;
      const stored = internalConf.get('tierModels', null)
      if (stored) return stored
      return s.tierModels || { haiku: '', sonnet: '', opus: '', fable: '' }
    }

    // 兼容旧键名 -> settings.json 字段映射
    if (key === 'claudeApiKey') return s.env?.ANTHROPIC_AUTH_TOKEN || s.apiKey || def
    if (key === 'claudeBaseURL') return s.env?.ANTHROPIC_BASE_URL || s.apiBaseUrl || def
    if (key === 'claudeEffortLevel') return _resolveFacadePref('effortLevel', 'claudeEffortLevel', s.effortLevel || def)
    if (key === 'claudeSelectedTier') {
      // 优先从 settingsFacade 读取 tier（T198：与 settings.json model 字段解耦）
      const stored = typeof getClaudePref('selectedTier') === 'string'
        ? getClaudePref('selectedTier').trim().toLowerCase()
        : ''
      if (stored === 'reasoning') return 'sonnet'
      if (stored && CLAUDE_TIER_KEYS.includes(stored)) return stored
      // 兜底：从 settings.json model 推断（向后兼容旧版本未迁移到 settingsFacade 的场景）
      const raw = (typeof s.model === 'string' ? s.model : 'sonnet').trim().toLowerCase()
      if (raw === 'reasoning') return 'sonnet'
      return CLAUDE_TIER_KEYS.includes(raw) ? raw : 'sonnet'
    }
    if (key === 'claudeModels') return s.models || []
    if (key === 'claudeProviders') {
      const stored = internalConf.get('claudeProviders', null)
      if (stored) return stored
      // 首次使用：从 settings.json 导入一次
      return s.providers || null
    }
    return def
  }
  /** 写入全局 settings.json */
  function confSet(key, val) {
    const s = readSystemSettingsJson() || {}

    // T198: route internal-only prefs through settingsFacade
    if (key === 'claudePermissionPolicy') { setClaudePref('permissionPolicy', val); return }
    if (key === 'claudeLanguage') { setClaudePref('language', val); return }
    if (key === 'claudeModel') {
      setClaudePref('model', typeof val === 'string' ? val.trim() : '')
      return
    }
    if (key === 'claudeExecutablePath') { setClaudePref('executablePath', val); return }
    if (key.startsWith('tierModels.')) {
      const tm = getClaudePref('tierModels') || { haiku: '', sonnet: '', opus: '', fable: '' }
      tm[key.split('.')[1]] = val
      setClaudePref('tierModels', tm)
      return
    }
    if (key === 'tierModels') { setClaudePref('tierModels', val); return }

    // settings.json 字段映射 (official CLI config — still writes ~/.claude/settings.json)
    if (key === 'claudeApiKey') {
      s.env = s.env || {}
      s.env.ANTHROPIC_AUTH_TOKEN = val
    } else if (key === 'claudeBaseURL') {
      s.env = s.env || {}
      s.env.ANTHROPIC_BASE_URL = toAnthropicRuntimeBaseUrl(val)
    } else if (key === 'claudeEffortLevel') {
      setClaudePref('effortLevel', val)
      s.effortLevel = val
    }
    else if (key === 'claudeSelectedTier') {
      // 主存储：tier 存 settingsFacade（T198 解耦）
      setClaudePref('selectedTier', val)
      // settings.json model 字段写入实际模型 ID（非 tier 名），确保 SDK 直接使用正确模型
      const tierModels = getClaudePref('tierModels') || {}
      s.model = tierModels[val] || val
    } else if (key === 'claudeModels') { s.models = val }
    else if (key === 'claudeProviders') { internalConf.set('claudeProviders', val); return }
    else return
    try {
      // 确保 skipWebFetchPreflight 不会被覆盖（WebFetch 在国内网络需要跳过预检）
      if (s.skipWebFetchPreflight !== false) s.skipWebFetchPreflight = true
      const p = path.join(os.homedir(), '.claude')
      if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true })
      fs.writeFileSync(path.join(p, 'settings.json'), JSON.stringify(sanitizeClaudeSettingsForWrite(s, {
        preserveExistingInternal: true,
      }), null, 2), 'utf8')
    } catch {}
  }

  function normalizeClaudeProvidersState(payload) {
    if (!payload || typeof payload !== 'object') return null
    const providers = Array.isArray(payload.providers)
      ? payload.providers.map((item) => (item && typeof item === 'object'
        ? JSON.parse(JSON.stringify(item))
        : item)).filter(Boolean)
      : []
    if (providers.length === 0) return { providers: [], activeIdx: -1 }
    const activeIdx = Number.isInteger(payload.activeIdx) ? payload.activeIdx : 0
    return {
      providers,
      activeIdx: activeIdx >= 0 && activeIdx < providers.length ? activeIdx : -1,
    }
  }

  function setClaudeProvidersStateShadow(payload) {
    claudeProvidersStateShadow = normalizeClaudeProvidersState(payload)
    return claudeProvidersStateShadow
  }

  function getClaudeProvidersStateShadow() {
    if (claudeProvidersStateShadow) return claudeProvidersStateShadow
    const legacy = normalizeClaudeProvidersState(internalConf.get('claudeProviders', null))
    if (legacy) {
      claudeProvidersStateShadow = legacy
      return legacy
    }
    return { providers: [], activeIdx: -1 }
  }

  ipcMain.handle(CLAUDE_CHANNELS.GET_KEY, () => {
    let key = confGet('claudeApiKey', '')
    if (!key) {
      const sj = readSystemSettingsJson()
      if (sj) {
        key = sj.env?.ANTHROPIC_AUTH_TOKEN || sj.primaryApiKey || sj.apiKey || ''
      }
    }
    return key
  })
  ipcMain.handle(CLAUDE_CHANNELS.GET_API_CONFIG, async () => {
    if (!claudeProvidersStateShadow) await readClaudeProviders().catch(() => null)
    return resolveClaudeRuntimeAuthStatus({
      runtimeConfig: resolveEffectiveRuntimeConfig(),
      settingsJson: readSystemSettingsJson(),
      env: process.env,
    })
  })
  ipcMain.handle(CLAUDE_CHANNELS.GET_BASE_URL, () => {
    let url = confGet('claudeBaseURL', '')
    if (!url) {
      const sj = readSystemSettingsJson()
      if (sj) {
        url = sj.env?.ANTHROPIC_BASE_URL || sj.baseURL || sj.apiBaseUrl || ''
      }
    }
    return url
  })
  function readPermissionPolicy() {
    const policy = confGet('claudePermissionPolicy', 'ask')
    const valid = ['ask', 'allow_all', 'read_only']
    return valid.includes(policy) ? policy : 'ask'
  }
  ipcMain.handle(CLAUDE_CHANNELS.GET_PERMISSION_POLICY, () => readPermissionPolicy())
  ipcMain.handle(CLAUDE_CHANNELS.SET_PERMISSION_POLICY, (_, policy) => {
    const valid = ['ask', 'allow_all', 'read_only']
    if (!valid.includes(policy)) return false
    confSet('claudePermissionPolicy', policy)
    return true
  })

  // WebFetch 预检跳过开关（在国内网络环境下需要跳过指向 claude.ai 的域名安全验证）
  ipcMain.handle(CLAUDE_CHANNELS.GET_SKIP_WEBFETCH_PREFLIGHT, () => {
    try {
      const s = readGlobalSettings()
      return s.skipWebFetchPreflight !== false
    } catch (_) { return true }
  })
  ipcMain.handle(CLAUDE_CHANNELS.SET_SKIP_WEBFETCH_PREFLIGHT, (_, val) => {
    try {
      const s = readGlobalSettings()
      s.skipWebFetchPreflight = !!val
      writeGlobalSettings(s)
      return true
    } catch (_) { return false }
  })
  ipcMain.handle(CLAUDE_CHANNELS.GET_AUTO_COMPACT_WINDOW, () => {
    try {
      const s = readGlobalSettings()
      return typeof s.autoCompactWindow === 'number' ? s.autoCompactWindow : null
    } catch (_) { return null }
  })
  ipcMain.handle(CLAUDE_CHANNELS.SET_AUTO_COMPACT_WINDOW, (_, val) => {
    try {
      const s = readGlobalSettings()
      if (val === null || val === undefined || val === '') {
        delete s.autoCompactWindow
      } else {
        const num = Number(val)
        if (!Number.isFinite(num) || num < 0) {
          delete s.autoCompactWindow
        } else {
          s.autoCompactWindow = Math.round(num)
        }
      }
      writeGlobalSettings(s)
      // 同步影子值：用户显式清空时影子清零，回填退回默认值；保存有效值时影子跟随，
      // 官方 settings.json 后续被外部重写丢字段时可在 run 启动恢复用户原值。
      try {
        if (typeof s.autoCompactWindow === 'number' && s.autoCompactWindow > 0) {
          internalConf.set('claudeAutoCompactWindowShadow', s.autoCompactWindow)
        } else {
          internalConf.set('claudeAutoCompactWindowShadow', 0)
        }
      } catch (_) {}
      return { ok: true, value: s.autoCompactWindow }
    } catch (_) { return { ok: false } }
  })
  function readLanguage() {
    const language = confGet('claudeLanguage', 'zh-CN')
    const valid = ['zh-CN', 'en-US']
    return valid.includes(language) ? language : 'zh-CN'
  }
  ipcMain.handle(CLAUDE_CHANNELS.GET_LANGUAGE, () => readLanguage())
  ipcMain.handle(CLAUDE_CHANNELS.SET_LANGUAGE, (_, language) => {
    const valid = ['zh-CN', 'en-US']
    if (!valid.includes(language)) return false
    confSet('claudeLanguage', language)
    return true
  })
  function readEffortLevel() {
    return readActiveClaudeProviderDefaults().effortLevel
  }
  ipcMain.handle(CLAUDE_CHANNELS.GET_EFFORT_LEVEL, async () => {
    if (!claudeProvidersStateShadow) await readClaudeProviders().catch(() => null)
    return readEffortLevel()
  })
  ipcMain.handle(CLAUDE_CHANNELS.GET_THINKING_ENABLED, () => {
    return internalConf.get('claudeThinkingEnabled', true)
  })
  ipcMain.handle(CLAUDE_CHANNELS.SET_THINKING_ENABLED, (_, enabled) => {
    internalConf.set('claudeThinkingEnabled', !!enabled)
    return true
  })

  // 自定义 Claude Code 可执行文件路径
  ipcMain.handle(CLAUDE_CHANNELS.GET_EXECUTABLE_PATH, () => {
    return confGet('claudeExecutablePath', '') || ''
  })
  ipcMain.handle(CLAUDE_CHANNELS.SET_EXECUTABLE_PATH, (_, p) => {
    const val = String(p || '').trim()
    confSet('claudeExecutablePath', val)
    resetSystemClaudeCache()
    invalidateClaudeSupportedModelsCache()
    return true
  })
  ipcMain.handle(CLAUDE_CHANNELS.BROWSE_EXECUTABLE, async () => {
    const result = await dialog.showOpenDialog({
      title: lt('dialog.selectExe'),
      defaultPath: os.homedir(),
      filters: process.platform === 'win32'
        ? [{ name: 'Executable', extensions: ['exe'] }]
        : [{ name: 'All Files', extensions: ['*'] }],
      properties: ['openFile', 'showHiddenFiles'],
    })
    if (result.canceled || !result.filePaths.length) return null
    return result.filePaths[0]
  })

  // 检测运行环境：Node、npm、Claude Code
  ipcMain.handle(CLAUDE_CHANNELS.CHECK_ENVIRONMENT, async (_, forceRefresh = false) => {
    // 三项检测并行；全异步，避免 execSync 冻结主进程导致设置页整体卡死。
    // 路径缓存默认复用，仅用户点“重新检测”时强制重新探测。
    const checkNode = async () => {
      try {
        const env = getFullEnv()
        const nodeVer = (await new Promise((resolve, reject) => {
          exec('node --version', { encoding: 'utf8', timeout: 5000, env }, (err, stdout) => {
            if (err) reject(err); else resolve(stdout)
          })
        })).trim()
        const match = nodeVer.match(/^v(\d+)\./)
        const major = match ? parseInt(match[1], 10) : 0
        return { installed: true, version: nodeVer, compatible: major >= 18 }
      } catch (e) {
        console.warn('[claude] node check failed:', e?.message || e)
        return { installed: false, version: null, compatible: false }
      }
    }

    const checkNpm = async () => {
      try {
        const env = getFullEnv()
        const npmVer = (await new Promise((resolve, reject) => {
          exec('npm --version', { encoding: 'utf8', timeout: 5000, env }, (err, stdout) => {
            if (err) reject(err); else resolve(stdout)
          })
        })).trim()
        return { installed: true, version: npmVer }
      } catch (e) {
        console.warn('[claude] npm check failed:', e?.message || e)
        return { installed: false, version: null }
      }
    }

    const checkClaude = async () => {
      try {
        if (forceRefresh) resetSystemClaudeCache()
        const claudePath = await findSystemClaude()
        const customPath = String(confGet('claudeExecutablePath', '') || '').trim()
        let claudeVersion = null
        if (claudePath) {
          try {
            const isCmdShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(claudePath)
            const cmd = isCmdShim ? 'cmd.exe' : claudePath
            const args = isCmdShim ? ['/c', claudePath, '--version'] : ['--version']
            const fullEnv = getFullEnv()
            claudeVersion = (await new Promise((resolve, reject) => {
              execFile(cmd, args, {
                encoding: 'utf8',
                timeout: 5000,
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe'],
                env: fullEnv,
              }, (err, stdout) => {
                if (err) reject(err); else resolve(stdout)
              })
            })).trim()
            // Normalize: "claude-code 1.0.3" → "1.0.3"
            if (claudeVersion) {
              const parts = claudeVersion.split(/\s+/)
              const verToken = parts.find(p => /^v?\d/.test(p)) || parts[0]
              claudeVersion = verToken.replace(/^v/, '').trim()
            }
          } catch (_) {}
        }
        return { installed: !!claudePath, path: claudePath || null, customPath, version: claudeVersion }
      } catch (e) {
        console.error('[claude] findSystemClaude error:', e?.message || e)
        return { installed: false, path: null, customPath: '', version: null }
      }
    }

    const [node, npm, claude] = await Promise.all([checkNode(), checkNpm(), checkClaude()])
    return { node, npm, claude }
  })

  // 安装 Claude Code（需要 Node >= 18 且 npm 可用）
  ipcMain.handle(CLAUDE_CHANNELS.INSTALL_CLAUDE_CODE, async () => {
    if (isInstallingClaudeCode()) return { success: false, message: lt('install.inProgress') }
    setInstallingClaudeCode(true)
    try {
      // 先终止可能占用 claude.exe 的进程，避免 EBUSY（仅 Windows）
      if (process.platform === 'win32') { try { execSync('taskkill /IM claude.exe /F', { encoding: 'utf8', timeout: 5000, windowsHide: true }) } catch (_) {} }
      // 如果之前有旧版 SDK 捆绑的 claude 在运行，也杀掉（仅 Windows）
      if (process.platform === 'win32') { try { execSync('taskkill /IM claude-agent-sdk-win32-x64.exe /F', { encoding: 'utf8', timeout: 5000, windowsHide: true }) } catch (_) {} }

      const env = getFullEnv()
      await new Promise((resolve, reject) => {
        exec('npm install -g @anthropic-ai/claude-code', {
          encoding: 'utf8',
          timeout: 180000,
          stdio: 'pipe',
          windowsHide: true,
          env,
        }, (err, stdout, stderr) => {
          if (err) reject(Object.assign(err, { stdout, stderr }))
          else resolve(stdout)
        })
      })
      resetSystemClaudeCache()
      invalidateClaudeSupportedModelsCache()
      const newPath = await findSystemClaude()
      // 通过 npm list -g 直接读取实际安装版本（不依赖二进制发现，兜底旧版本显示问题）
      let installedVersion = null
      try {
        const npmListOut = await new Promise((resolve, reject) => {
          exec('npm list -g @anthropic-ai/claude-code --json --depth=0', {
            encoding: 'utf8', timeout: 10000, env,
          }, (err2, stdout2) => {
            if (err2) reject(err2); else resolve(stdout2)
          })
        })
        const parsed = JSON.parse(npmListOut.trim())
        installedVersion = parsed?.dependencies?.['@anthropic-ai/claude-code']?.version || null
      } catch (_) {}
      return { success: true, path: newPath || null, version: installedVersion }
    } catch (e) {
      const msg = (e?.stderr || e?.message || String(e)).toLowerCase()
      let hint = ''
      if (msg.includes('eacces') || msg.includes('eperm') || msg.includes('check permissions')) {
        hint = lt('install.perm')
      } else if (msg.includes('enoent') || msg.includes('not found')) {
        hint = lt('install.noNpm')
      } else if (msg.includes('etimedout') || msg.includes('enotfound') || msg.includes('econnrefused')) {
        hint = lt('install.netErr')
      } else if (msg.includes('enospc')) {
        hint = lt('install.disk')
      } else if (msg.includes('ebusy') || msg.includes('elock')) {
        hint = lt('install.locked')
      } else {
        hint = e?.message || String(e)
      }
      return { success: false, message: hint }
    } finally {
      setInstallingClaudeCode(false)
    }
  })

  // 查询 npm 最新版本（用于版本对比）
  ipcMain.handle(CLAUDE_CHANNELS.CHECK_LATEST_VERSION, async () => {
    try {
      const https = require('https')
      return new Promise((resolve) => {
        https.get('https://registry.npmmirror.com/@anthropic-ai/claude-code/latest', (res) => {
          let data = ''
          res.on('data', (chunk) => { data += chunk })
          res.on('end', () => {
            try {
              const json = JSON.parse(data)
              resolve({ ok: true, version: json.version || null })
            } catch {
              resolve({ ok: false, error: '解析失败' })
            }
          })
        }).on('error', (e) => {
          // 备用：使用官方 npm registry
          https.get('https://registry.npmjs.org/@anthropic-ai/claude-code/latest', (res2) => {
            let data2 = ''
            res2.on('data', (chunk) => { data2 += chunk })
            res2.on('end', () => {
              try {
                const json = JSON.parse(data2)
                resolve({ ok: true, version: json.version || null })
              } catch {
                resolve({ ok: false, error: '解析失败' })
              }
            })
          }).on('error', (e2) => {
            resolve({ ok: false, error: e2?.message || '网络错误' })
          })
        })
      })
    } catch (e) {
      return { ok: false, error: e?.message || '查询失败' }
    }
  })

  // 读取 ~/.claude/settings.json
  ipcMain.handle(CLAUDE_CHANNELS.READ_SETTINGS_JSON, () => {
    try {
      const settingsPath = path.join(os.homedir(), '.claude', 'settings.json')
      const settings = fs.existsSync(settingsPath) ? JSON.parse(fs.readFileSync(settingsPath, 'utf8')) : {}
      const gitMirrorUrl = internalConf.get('gitMirrorUrl', settings.gitMirrorUrl || '')
      return { ...settings, gitMirrorUrl }
    } catch (_) {
      return null
    }
  })

  // 局部更新 ~/.claude/settings.json（只合并传入的字段，不覆盖其他）
  ipcMain.handle(CLAUDE_CHANNELS.PATCH_SETTINGS_JSON, (_, patch) => {
    try {
      if (Object.prototype.hasOwnProperty.call(patch || {}, 'gitMirrorUrl')) {
        internalConf.set('gitMirrorUrl', String(patch.gitMirrorUrl || '').trim())
        const { gitMirrorUrl, ...rest } = patch || {}
        patch = rest
        if (!Object.keys(patch).length) return { ok: true }
      }
      return patchClaudeRuntimeSettings(patch)
    } catch (e) {
      return { ok: false, message: e?.message || String(e) }
    }
  })

  ipcMain.handle(CLAUDE_CHANNELS.REPAIR_SETTINGS_JSON, (_, content) => {
    try {
      const claudeDir = path.join(os.homedir(), '.claude')
      if (!fs.existsSync(claudeDir)) fs.mkdirSync(claudeDir, { recursive: true })
      const settingsPath = path.join(claudeDir, 'settings.json')
      const previous = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf8') : ''
      let next
      if (typeof content === 'string') {
        next = JSON.parse(content)
      } else if (content && typeof content === 'object') {
        next = content
      } else {
        next = {}
      }
      if (!next || typeof next !== 'object' || Array.isArray(next)) {
        throw new Error('Invalid settings.json content')
      }
      next = sanitizeClaudeSettingsForWrite(next, {
        preserveExistingInternal: true,
      })
      const finalContent = JSON.stringify(next, null, 2) + '\n'
      if (previous === finalContent) return { ok: true, changed: false, backupPath: '' }
      let backupPath = ''
      if (previous) {
        const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-')
        backupPath = path.join(claudeDir, `settings.json.mindcraft-bak-${stamp}`)
        fs.copyFileSync(settingsPath, backupPath)
      }
      const tmp = `${settingsPath}.${process.pid}.tmp`
      fs.writeFileSync(tmp, finalContent, 'utf8')
      try {
        fs.renameSync(tmp, settingsPath)
      } catch (_) {
        fs.copyFileSync(tmp, settingsPath)
        try { fs.unlinkSync(tmp) } catch (_) {}
      }
      return { ok: true, changed: true, backupPath }
    } catch (e) {
      return { ok: false, message: e?.message || String(e) }
    }
  })

  function buildSystemPrompt(resolvedCwd) {
    const language = readLanguage()
    const effort = readEffortLevel()
    const langLine = language === 'en-US'
      ? 'You are an assistant. Default to English unless the user asks for another language.'
      : '你是一个中文助手。默认使用简体中文回复，除非用户明确要求其他语言。'
    const effortLine = `Reasoning effort level preference: ${effort}.`
    const cwdLine = resolvedCwd
      ? `Current working directory: ${resolvedCwd}. When creating files without an explicit absolute path, place them under this directory. Do not invent paths like /home/user, /tmp, or /root.`
      : ''
    const osLine = `Host platform: ${process.platform} (${os.arch()}).`
    return [langLine, effortLine, cwdLine, osLine].filter(Boolean).join('\n')
  }

  function readMemoryInjectMode() {
    const mode = internalConf.get('claudeMemoryInjectMode', (readSystemSettingsJson() || {}).memoryInjectMode || 'system')
    return ['system', 'user', 'off'].includes(mode) ? mode : 'system'
  }

  function readActiveClaudeProviderDefaults() {
    const providersState = getClaudeProvidersStateShadow()
    const providers = Array.isArray(providersState?.providers) ? providersState.providers : []
    const activeIdx = Number.isInteger(providersState?.activeIdx) ? providersState.activeIdx : -1
    const active = activeIdx >= 0 && activeIdx < providers.length ? providers[activeIdx] : null

    if (active) {
      const tierData = normalizeClaudeTierData(active.config || {}, {
        tierModels: active.tierModels,
        selectedTier: active.selectedTier,
        model: active.model,
        models: active.models,
      })
      const requestedEffort = String(active.effortLevel ?? active.config?.effortLevel ?? '').trim().toLowerCase()
      return {
        activeProvider: active,
        selectedTier: tierData.selectedTier,
        tierModels: tierData.tierModels,
        model: tierData.model || null,
        models: tierData.models,
        effortLevel: ['low', 'medium', 'high', 'xhigh', 'max'].includes(requestedEffort) ? requestedEffort : 'medium',
      }
    }

    // Read-only compatibility path for installations without a provider row.
    const selectedTier = confGet('claudeSelectedTier', 'sonnet')
    const storedModels = confGet('tierModels', {}) || {}
    const systemModels = readTierModelsFromSystemSettings()
    const systemSettings = readSystemSettingsJson() || {}
    const legacySystemReasoning = String(systemSettings.env?.ANTHROPIC_REASONING_MODEL || '').trim()
    const tierData = normalizeClaudeTierData(systemSettings, {
      tierModels: {
        haiku: String(storedModels.haiku || systemModels.haiku || '').trim(),
        sonnet: String(storedModels.sonnet || systemModels.sonnet || '').trim(),
        opus: String(storedModels.opus || systemModels.opus || '').trim(),
        fable: String(storedModels.fable || systemModels.fable || '').trim(),
        reasoning: String(storedModels.reasoning || legacySystemReasoning || '').trim(),
      },
      selectedTier,
      model: confGet('claudeModel', ''),
    })
    const requestedEffort = String(confGet('claudeEffortLevel', 'medium')).trim().toLowerCase()
    return {
      activeProvider: null,
      selectedTier: tierData.selectedTier,
      tierModels: tierData.tierModels,
      model: tierData.model || null,
      models: tierData.models,
      effortLevel: ['low', 'medium', 'high', 'xhigh', 'max'].includes(requestedEffort) ? requestedEffort : 'medium',
    }
  }

  function readPrimaryModel() {
    return readActiveClaudeProviderDefaults().model || null
  }

  /** 从 ~/.claude/settings.json 读取作为兜底（不覆盖，只读取） */
  function readSystemSettingsJson() {
    try {
      const p = path.join(os.homedir(), '.claude', 'settings.json')
      if (!fs.existsSync(p)) return null
      return JSON.parse(fs.readFileSync(p, 'utf8'))
    } catch (_) { return null }
  }

  /**
   * 统一计算"本次请求真实生效"的 provider 配置。
   * 优先取 active provider，避免出现顶部字段与当前激活 provider 不一致。
   */
  function resolveEffectiveRuntimeConfig() {
    const providersState = getClaudeProvidersStateShadow()
    const defaults = readActiveClaudeProviderDefaults()
    const active = defaults.activeProvider
    const selectedTier = defaults.selectedTier

    const fallbackModel = {
      haiku: null,
      sonnet: null,
      opus: null,
      fable: null,
    }

    const mergedTierModels = defaults.tierModels

    let nextApiKey = String(active?.key ?? confGet('claudeApiKey', '')).trim()
    let nextBaseURL = String(active?.url ?? confGet('claudeBaseURL', '')).trim()
    let nextModel = String(defaults.model || '').trim()
      || (!active ? String(confGet('claudeModel', '')).trim() : '')
      || fallbackModel[selectedTier]

    // Only installations without a provider row may use legacy official
    // settings. An incomplete active provider must never borrow credentials or
    // model defaults from a previously active provider.
    if (!active && (!nextApiKey || !nextBaseURL || !nextModel)) {
      const sj = readSystemSettingsJson()
      if (sj) {
        // 从 env 字段读取
        const envKey = sj.env?.ANTHROPIC_AUTH_TOKEN || ''
        const envUrl = sj.env?.ANTHROPIC_BASE_URL || ''
        const env = sj.env && typeof sj.env === 'object' ? sj.env : {}
      // T198: selectedTier 已从 settingsFacade 正确解析，无需从 sj.model 重新推导
        const envModel = String({
          haiku: env.ANTHROPIC_DEFAULT_HAIKU_MODEL,
          sonnet: env.ANTHROPIC_DEFAULT_SONNET_MODEL,
          opus: env.ANTHROPIC_DEFAULT_OPUS_MODEL,
          fable: env.ANTHROPIC_DEFAULT_FABLE_MODEL,
        }[selectedTier] || '').trim()
        // 兜底：从顶级字段读取
        const topKey = sj.primaryApiKey || sj.apiKey || ''
        const topUrl = sj.baseURL || sj.apiBaseUrl || ''
        const topModel = sj.defaultModel || ''
        if (!nextApiKey) nextApiKey = (envKey || topKey).trim()
        if (!nextBaseURL && nextBaseURL === '') nextBaseURL = (envUrl || topUrl).trim()
        if (!nextModel || nextModel === fallbackModel[selectedTier]) {
          const sjModel = (envModel || topModel).trim()
          if (sjModel) nextModel = sjModel
        }
      }
    }

    const rawBaseURL = nextBaseURL
    nextBaseURL = toAnthropicRuntimeBaseUrl(nextBaseURL)
    const baseURLRewritten = Boolean(
      rawBaseURL
      && nextBaseURL
      && nextBaseURL.replace(/\/+$/, '') !== rawBaseURL.replace(/\/+$/, ''),
    )
    if (nextBaseURL && !nextBaseURL.endsWith('/')) nextBaseURL += '/'

    // 子进程/CLI 子任务需要的档位 env 与主模型 env（旧版语义：档位映射照常下发，
    // ANTHROPIC_MODEL 指向主档位实际模型 ID）。
    const tierEnv = {}
    if (mergedTierModels.haiku) tierEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL = mergedTierModels.haiku
    if (mergedTierModels.sonnet) tierEnv.ANTHROPIC_DEFAULT_SONNET_MODEL = mergedTierModels.sonnet
    if (mergedTierModels.opus) tierEnv.ANTHROPIC_DEFAULT_OPUS_MODEL = mergedTierModels.opus
    if (mergedTierModels.fable) tierEnv.ANTHROPIC_DEFAULT_FABLE_MODEL = mergedTierModels.fable
    if (nextModel && !CLAUDE_TIER_KEYS.includes(nextModel.toLowerCase()) && nextModel.toLowerCase() !== 'reasoning') {
      tierEnv.ANTHROPIC_MODEL = nextModel
    }

    return {
      apiKey: nextApiKey,
      baseURL: nextBaseURL,
      rawBaseURL,
      baseURLRewritten,
      model: nextModel,
      models: Array.isArray(defaults.models) ? defaults.models : [],
      selectedTier,
      tierModels: mergedTierModels,
      tierEnv,
      effortLevel: defaults.effortLevel,
      providersState,
      activeProvider: active,
    }
  }

  function buildClaudeRuntimeSettingsPatch(runtimeConfig = {}) {
    const rawTier = String(runtimeConfig?.selectedTier || '').trim().toLowerCase()
    const selectedTier = CLAUDE_TIER_KEYS.includes(rawTier) ? rawTier : 'sonnet'
    const env = {}
    if (runtimeConfig?.apiKey) env.ANTHROPIC_AUTH_TOKEN = runtimeConfig.apiKey
    if (runtimeConfig?.baseURL) env.ANTHROPIC_BASE_URL = toAnthropicRuntimeBaseUrl(runtimeConfig.baseURL)
    if (runtimeConfig?.tierModels?.haiku) env.ANTHROPIC_DEFAULT_HAIKU_MODEL = runtimeConfig.tierModels.haiku
    if (runtimeConfig?.tierModels?.sonnet) env.ANTHROPIC_DEFAULT_SONNET_MODEL = runtimeConfig.tierModels.sonnet
    if (runtimeConfig?.tierModels?.opus) env.ANTHROPIC_DEFAULT_OPUS_MODEL = runtimeConfig.tierModels.opus
    if (runtimeConfig?.tierModels?.fable) env.ANTHROPIC_DEFAULT_FABLE_MODEL = runtimeConfig.tierModels.fable
    // 写入实际模型 ID 而非 tier 名（T198 解耦：SDK 直接使用实际模型，不依赖内部 tier 映射）
    const requestedModel = typeof runtimeConfig?.model === 'string' ? runtimeConfig.model.trim() : ''
    const actualModel = (requestedModel && requestedModel.toLowerCase() !== 'reasoning')
      ? requestedModel
      : (runtimeConfig?.tierModels?.[selectedTier] || selectedTier)
    if (actualModel && !CLAUDE_TIER_KEYS.includes(String(actualModel).toLowerCase()) && String(actualModel).toLowerCase() !== 'reasoning') {
      env.ANTHROPIC_MODEL = actualModel
    }
    const effortLevel = ['low', 'medium', 'high', 'xhigh', 'max'].includes(runtimeConfig?.effortLevel)
      ? runtimeConfig.effortLevel
      : readEffortLevel()
    const patch = { model: actualModel, effortLevel }
    if (Object.keys(env).length) patch.env = env
    return patch
  }

  function patchClaudeRuntimeSettings(patch = {}) {
    const claudeDir = path.join(os.homedir(), '.claude')
    if (!fs.existsSync(claudeDir)) fs.mkdirSync(claudeDir, { recursive: true })
    const settingsPath = path.join(claudeDir, 'settings.json')
    let existing = {}
    if (fs.existsSync(settingsPath)) {
      try { existing = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) } catch (_) {}
    }
    const merged = sanitizeClaudeSettingsForWrite({ ...existing, ...patch }, {
      preserveExistingInternal: true,
    })
    if (merged.env && typeof merged.env === 'object') delete merged.env.ANTHROPIC_REASONING_MODEL
    const tmp = `${settingsPath}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf8')
    try {
      fs.renameSync(tmp, settingsPath)
    } catch (_) {
      fs.copyFileSync(tmp, settingsPath)
      try { fs.unlinkSync(tmp) } catch (_) {}
    }
    return { ok: true }
  }

  /**
   * 运行时配置：只读 ~/.claude/settings.json
   * - 运行时绝不读配置列表（internalConf/providers/tierModels）
   * - 运行时绝不写入 ~/.claude/settings.json
   */
  function readRuntimeConfigFromUserSettingsFile() {
    const sj = readSystemSettingsJson() || {}
    const env = sj && typeof sj.env === 'object' && sj.env ? sj.env : {}
    const tier = (typeof sj.model === 'string' ? sj.model.trim().toLowerCase() : '') || 'sonnet'
    const tierKey = CLAUDE_TIER_KEYS.includes(tier) ? tier : 'sonnet'

    const apiKey = String(
      env.ANTHROPIC_AUTH_TOKEN || sj.primaryApiKey || sj.apiKey || ''
    ).trim()
    let baseURL = String(
      env.ANTHROPIC_BASE_URL || sj.baseURL || sj.apiBaseUrl || ''
    ).trim()
    if (baseURL && !baseURL.endsWith('/')) baseURL += '/'

    // 真实模型 ID：优先按 tier 取对应分级模型，再兜底 ANTHROPIC_MODEL / defaultModel
    const tierMap = {
      haiku: String(env.ANTHROPIC_DEFAULT_HAIKU_MODEL || '').trim(),
      sonnet: String(env.ANTHROPIC_DEFAULT_SONNET_MODEL || '').trim(),
      opus: String(env.ANTHROPIC_DEFAULT_OPUS_MODEL || '').trim(),
      fable: String(env.ANTHROPIC_DEFAULT_FABLE_MODEL || '').trim(),
    }
    // T198: sj.model 现为实际模型 ID（非 tier 名），优先使用；兜底按 tierKey 取分级模型
    const rawSjModel = typeof sj.model === 'string' ? sj.model.trim() : ''
    const model = String(
      (rawSjModel && !isLegacyTierAlias(rawSjModel) ? rawSjModel : '') ||
      tierMap[tierKey] ||
      env.ANTHROPIC_MODEL ||
      sj.defaultModel ||
      ''
    ).trim() || null

    // 供 SDK env 注入的分级模型字段（从 settings.json 来）
    const tierEnv = {}
    if (env.ANTHROPIC_DEFAULT_HAIKU_MODEL) tierEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL = env.ANTHROPIC_DEFAULT_HAIKU_MODEL
    if (env.ANTHROPIC_DEFAULT_SONNET_MODEL) tierEnv.ANTHROPIC_DEFAULT_SONNET_MODEL = env.ANTHROPIC_DEFAULT_SONNET_MODEL
    if (env.ANTHROPIC_DEFAULT_OPUS_MODEL) tierEnv.ANTHROPIC_DEFAULT_OPUS_MODEL = env.ANTHROPIC_DEFAULT_OPUS_MODEL
    if (env.ANTHROPIC_DEFAULT_FABLE_MODEL) tierEnv.ANTHROPIC_DEFAULT_FABLE_MODEL = env.ANTHROPIC_DEFAULT_FABLE_MODEL

    return { apiKey, baseURL, model, tierKey, tierEnv }
  }

  // ─── Provider storage (T174: SQLite-authoritative with legacy projection) ──

  /**
   * Dev-only bootstrap: when DB is empty and the current profile has no
   * legacy provider data, attempt a ONE-TIME backfill from the production
   * profile's claude-internal.json.
   *
   * Gated by MINDCRAFT_DEV_BOOTSTRAP_FROM_PROD=1 and only runs in dev
   * mode (app.isPackaged === false).  Matches the production profile by
   * app.getName(), not the first random sibling.
   *
   * @returns {object|null} { providers, activeIdx } or null
   */
  function readDevBootstrapClaudeProviders() {
    if (process.env.MINDCRAFT_DEV_BOOTSTRAP_FROM_PROD !== '1') return null
    try {
      const { app } = require('electron')
      if (!app || app.isPackaged) return null
      const prodName = app.getName ? app.getName() : 'mindcraft-agent'
      if (!prodName) return null
      const userDataDir = getMindCraftUserDataDir()
      const parentDir = path.dirname(userDataDir)
      const ciPath = path.join(parentDir, prodName, 'claude-internal.json')
      if (!fs.existsSync(ciPath)) return null
      const data = JSON.parse(fs.readFileSync(ciPath, 'utf8'))
      const providers = data?.claudeProviders?.providers
      if (providers && providers.length > 0) {
        console.log('[claude] Dev bootstrap — backfilling from production config:', prodName)
        return { providers, activeIdx: data.claudeProviders.activeIdx ?? 0 }
      }
    } catch (_) { /* ignore */ }
    return null
  }

  async function readClaudeProviders() {
    try {
      const db = await getDb({ userDataDir: getMindCraftUserDataDir() })
      const legacyReader = () => {
        // 1. Current profile's own internalConf
        const self = confGet('claudeProviders', null)
        if (self && self.providers && self.providers.length > 0) return self
        // 2. Dev bootstrap from production profile (one-time, explicit gate)
        return readDevBootstrapClaudeProviders()
      }
      const payload = getProviders(db, 'claude', legacyReader)
      setClaudeProvidersStateShadow(payload)
      if (payload._migratedFromLegacy) {
        await persistDb()
      }
      return payload.providers.length > 0 ? payload : null
    } catch (e) {
      console.error('[claude] readProviders error:', e.message)
      // Fallback: read legacy internalConf directly if DB path fails
      return setClaudeProvidersStateShadow(confGet('claudeProviders', null))
    }
  }

  async function writeClaudeProviders(data) {
    try {
      const db = await getDb({ userDataDir: getMindCraftUserDataDir() })
      const nextState = data || { providers: [], activeIdx: 0 }
      const result = setProviders(db, 'claude', nextState)
      if (result.ok) {
        setClaudeProvidersStateShadow(getProviders(db, 'claude'))
        await persistDb()
      }
      return result.ok
    } catch (e) {
      console.error('[claude] writeProviders error:', e.message)
      // Emergency backup to a separate path — do NOT silently overwrite the
      // legacy authority file.  If SQLite is the authority and it failed,
      // returning true would make the UI believe the save succeeded when it
      // didn't, creating a silent fork between DB and legacy.
      try {
        const emergencyPath = path.join(getMindCraftUserDataDir(), 'claude-providers.emergency.json')
        fs.writeFileSync(emergencyPath, JSON.stringify(data, null, 2), 'utf8')
        console.error('[claude] wrote emergency backup to:', emergencyPath)
      } catch (_) { /* best-effort */ }
      return false
    }
  }

  // Capture provider storage for system-level import IPC (T163).
  _claudeProviderStorage = {
    confGet,
    confSet,
    getMindCraftUserDataDir,
    readRuntimeConfigFromUserSettingsFile,
    readProviders: readClaudeProviders,
    writeProviders: writeClaudeProviders,
  }

  ipcMain.handle(CLAUDE_CHANNELS.GET_MODEL, async () => {
    if (!claudeProvidersStateShadow) await readClaudeProviders().catch(() => null)
    return readPrimaryModel()
  })
  ipcMain.handle(CLAUDE_CHANNELS.SET_KEY, (_, key) => { confSet('claudeApiKey', key); return true })
  ipcMain.handle(CLAUDE_CHANNELS.SET_BASE_URL, (_, url) => { confSet('claudeBaseURL', url); return true })
  ipcMain.handle(CLAUDE_CHANNELS.GET_MODELS, () => confGet('claudeModels', defaultModels))
  ipcMain.handle(CLAUDE_CHANNELS.SET_MODELS, (_, models) => { confSet('claudeModels', models); return true })
  ipcMain.handle(CLAUDE_CHANNELS.ADD_MODEL, (_, model) => {
    if (!model || !model.id) return false
    const list = confGet('claudeModels', [...defaultModels])
    if (list.some(m => m.id === model.id)) return false
    list.push(model)
    confSet('claudeModels', list)
    return true
  })
  ipcMain.handle(CLAUDE_CHANNELS.REMOVE_MODEL, (_, modelId) => {
    if (!modelId) return false
    const list = confGet('claudeModels', [...defaultModels])
    const idx = list.findIndex(m => m.id === modelId)
    if (idx === -1) return false
    list.splice(idx, 1)
    confSet('claudeModels', list)
    return true
  })
  ipcMain.handle(CLAUDE_CHANNELS.GET_PROVIDERS, async () => readClaudeProviders())
  ipcMain.handle(CLAUDE_CHANNELS.GET_PROVIDERS_PUBLIC, async () => publicPayload(await readClaudeProviders().catch(() => null)))
  ipcMain.handle(CLAUDE_CHANNELS.PROBE_CHANNEL, async (_, payload = {}) => {
    const stored = await readClaudeProviders().catch(() => null)
    const target = resolveProbeTarget(payload, stored?.providers || [])
    return probeChannel({ protocol: 'anthropic', url: target.url, key: target.key })
  })
  ipcMain.handle(CLAUDE_CHANNELS.QUERY_QUOTA, async (_, payload = {}) => {
    if (!claudeProvidersStateShadow) await readClaudeProviders().catch(() => null)
    const rt = resolveEffectiveRuntimeConfig()
    const active = rt.activeProvider || null
    return queryChannelQuota({
      provider: 'claude',
      authMode: 'apiKey',
      channelId: active?.id || '',
      channelName: active?.name || '',
      baseUrl: active?.url || rt.rawBaseURL || rt.baseURL || '',
      apiKey: rt.apiKey || '',
      model: String(payload?.model || rt?.model || '').trim(),
      force: Boolean(payload?.force),
    })
  })
  ipcMain.handle(CLAUDE_CHANNELS.GET_SUPPORTED_MODELS, async () => getClaudeSupportedModels())
  ipcMain.handle(CLAUDE_CHANNELS.SET_PROVIDERS, async (_, data) => {
    if (!claudeProvidersStateShadow) await readClaudeProviders().catch(() => null)
    const previousState = getClaudeProvidersStateShadow()
    const previousActive = previousState.providers?.[previousState.activeIdx] || null
    const incoming = Array.isArray(data?.providers)
      ? data.providers.filter(provider => provider && typeof provider === 'object')
      : []
    const providers = mergeProviderSecrets(incoming, previousState.providers || [])
    let activeIdx = -1
    if (previousActive?.id) {
      activeIdx = providers.findIndex(provider => provider?.id === previousActive.id)
      if (providers.length > 0 && activeIdx < 0) {
        return { ok: false, error: 'Active provider changes require activation' }
      }
    }
    const ok = await writeClaudeProviders({ providers, activeIdx })
    if (!ok) return { ok: false, error: 'DB write failed' }
    invalidateProviderQuotaCache('claude')
    if (providers.length === 0) resetAgentRuntime('providers-cleared')
    const next = await readClaudeProviders().catch(() => null)
    return { ok: true, ...publicPayload(next) }
  })
  ipcMain.handle(CLAUDE_CHANNELS.ACTIVATE_PROVIDER, async (_, data) => {
    if (!claudeProvidersStateShadow) await readClaudeProviders().catch(() => null)
    const previousState = JSON.parse(JSON.stringify(getClaudeProvidersStateShadow()))
    const incoming = Array.isArray(data?.providers)
      ? data.providers.filter(provider => provider && typeof provider === 'object')
      : []
    const providers = mergeProviderSecrets(incoming, previousState.providers || [])
    const activeIdx = Number.isInteger(data?.activeIdx) ? data.activeIdx : -1
    const active = activeIdx >= 0 && activeIdx < providers.length ? providers[activeIdx] : null
    const inputTierModels = data?.tierModels && typeof data.tierModels === 'object' ? data.tierModels : null
    const requestedModel = typeof data?.model === 'string' ? data.model.trim() : ''
    const tierData = normalizeClaudeTierData(active?.config || {}, {
      tierModels: inputTierModels || active?.tierModels,
      selectedTier: data?.selectedTier ?? active?.selectedTier,
      model: requestedModel || active?.model,
      models: active?.models,
    })
    const tierModels = tierData.tierModels
    const selectedTier = tierData.selectedTier
    const fallbackModel = {
      haiku: null,
      sonnet: null,
      opus: null,
      fable: null,
    }
    const model = requestedModel || tierData.model || (tierModels[selectedTier] || '').trim() || fallbackModel[selectedTier]
    const requestedEffort = String(data?.effortLevel || active?.effortLevel || active?.config?.effortLevel || '').trim().toLowerCase()
    const effortLevel = ['low', 'medium', 'high', 'xhigh', 'max'].includes(requestedEffort) ? requestedEffort : 'medium'

    if (active) {
      active.tierModels = tierModels
      active.selectedTier = selectedTier
      active.effortLevel = effortLevel
      active.model = tierData.model || model || ''
      active.models = tierData.models
    }

    // Write providers to SQLite via repository (T195: legacy confSet projection removed)
    const wrote = await writeClaudeProviders({ providers, activeIdx })
    if (!wrote) return { ok: false, error: 'DB write failed', model }
    invalidateProviderQuotaCache('claude')

    const runtimeConfig = resolveEffectiveRuntimeConfig()
    try {
      patchClaudeRuntimeSettings(buildClaudeRuntimeSettingsPatch({
        ...runtimeConfig,
        effortLevel,
      }))
    } catch (e) {
      const rolledBack = await writeClaudeProviders(previousState)
      return {
        ok: false,
        error: `Runtime settings projection failed: ${e?.message || e}`,
        rolledBack,
      }
    }

    resetAgentRuntime('provider-activated')
    return { ok: true, model: runtimeConfig.model || model, effortLevel }
  })
  ipcMain.handle(CLAUDE_CHANNELS.GET_SELECTED_TIER, async () => {
    if (!claudeProvidersStateShadow) await readClaudeProviders().catch(() => null)
    return readActiveClaudeProviderDefaults().selectedTier
  })
  const TIER_ENV_MAP = {
    haiku: 'ANTHROPIC_DEFAULT_HAIKU_MODEL',
    sonnet: 'ANTHROPIC_DEFAULT_SONNET_MODEL',
    opus: 'ANTHROPIC_DEFAULT_OPUS_MODEL',
    fable: 'ANTHROPIC_DEFAULT_FABLE_MODEL',
  }

  function readTierModelsFromSystemSettings() {
    const sj = readSystemSettingsJson()
    const env = sj && typeof sj.env === 'object' ? sj.env : {}
    return {
      haiku: String(env.ANTHROPIC_DEFAULT_HAIKU_MODEL || '').trim(),
      sonnet: String(env.ANTHROPIC_DEFAULT_SONNET_MODEL || '').trim(),
      opus: String(env.ANTHROPIC_DEFAULT_OPUS_MODEL || '').trim(),
      fable: String(env.ANTHROPIC_DEFAULT_FABLE_MODEL || '').trim(),
    }
  }

  function readTierModelsFromConf() {
    return readActiveClaudeProviderDefaults().tierModels
  }
  function buildTierEnv() {
    const tierModels = readTierModelsFromConf()
    const env = {}
    for (const [key, envVar] of Object.entries(TIER_ENV_MAP)) {
      if (tierModels[key]) env[envVar] = tierModels[key]
    }
    return env
  }

  ipcMain.handle(CLAUDE_CHANNELS.GET_TIER_MODELS, async () => {
    if (!claudeProvidersStateShadow) await readClaudeProviders().catch(() => null)
    return readTierModelsFromConf()
  })
  // 从 mindcraft-electron 导入 Claude 配置（手动触发）
  ipcMain.handle(CLAUDE_CHANNELS.IMPORT_LEGACY_CONFIG, (_, customPath) => {
    const imported = { providers: 0, tierModels: false }
    try {
      const legacyDir = customPath || findLegacyUserData()
      if (!legacyDir) return { notFound: true }

      // ① 优先从 mindcraft-electron 的 claude-internal.json 读取 Provider 列表
      const internalPath = path.join(legacyDir, 'claude-internal.json')
      if (fs.existsSync(internalPath)) {
        let legacy = {}
        try { legacy = JSON.parse(fs.readFileSync(internalPath, 'utf8')) } catch {}

        if (legacy.claudeProviders?.providers?.length) {
          confSet('claudeProviders', legacy.claudeProviders)
          imported.providers = legacy.claudeProviders.providers.length
        }
        if (legacy.tierModels && typeof legacy.tierModels === 'object') {
          confSet('tierModels', legacy.tierModels)
          imported.tierModels = true
        }
        if (typeof legacy.claudeModel === 'string' && legacy.claudeModel.trim()) {
          internalConf.set('claudeModel', legacy.claudeModel.trim())
        }
        if (typeof legacy.claudeThinkingEnabled === 'boolean') {
          internalConf.set('claudeThinkingEnabled', legacy.claudeThinkingEnabled)
        }
      }

      // ② 没有 Provider 时，从共享的 ~/.claude/settings.json 用 Key 创建一个默认 Provider
      //    仅当 mindcraft-agent 自身还没有任何 Provider 时才创建，避免重复导入
      if (!imported.providers) {
        const existing = internalConf.get('claudeProviders', null)
        if (!existing?.providers?.length) {
          const sj = readSystemSettingsJson() || {}
          const key = sj.env?.ANTHROPIC_AUTH_TOKEN || sj.primaryApiKey || sj.apiKey || ''
          if (key) {
            const url = sj.env?.ANTHROPIC_BASE_URL || sj.baseURL || sj.apiBaseUrl || ''
            const tierData = normalizeClaudeTierData(sj, {})
            const defaultProvider = {
              name: '从 MindCraft 导入',
              key,
              url,
              config: sj,
              model: tierData.model,
              models: tierData.models,
              tierModels: tierData.tierModels,
              selectedTier: tierData.selectedTier,
            }
            confSet('claudeProviders', { providers: [defaultProvider], activeIdx: 0 })
            imported.providers = 1
          }
        }
      }

      return { success: true, imported }
    } catch (e) {
      return { success: false, error: e?.message || String(e) }
    }
  })

  // ---- Import: preview (local-cli only) ----
  ipcMain.handle(CLAUDE_CHANNELS.CONFIG_IMPORT_PREVIEW, async (_, payload) => {
    const { source } = payload || {};

    if (source === 'cc-switch') {
      return { ok: false, providers: [], warnings: ['CC Switch import has moved to System Settings > Import Config.'] };
    }
    if (source !== 'local-cli') {
      return { ok: false, providers: [], warnings: [`Unsupported source: ${source}`] };
    }

    try {
      const fromFile = readRuntimeConfigFromUserSettingsFile();
      const cliConfig = { ANTHROPIC_AUTH_TOKEN: fromFile.apiKey || '', ANTHROPIC_BASE_URL: fromFile.baseURL || '' };
      const preview = previewLocalCliConfig({ agentType: 'claude', cliConfig });
      if (!preview.ok) return preview;

      const stored = await readClaudeProviders() || { providers: [], activeIdx: -1 };
      preview.providers = annotateConflicts(preview.providers, stored.providers || []);

      return preview;
    } catch (e) {
      return { ok: false, providers: [], warnings: [e.message] };
    }
  });

  // ---- Import: commit (local-cli only) ----
  ipcMain.handle(CLAUDE_CHANNELS.CONFIG_IMPORT_COMMIT, async (_, payload) => {
    const { source, providers: decisions } = payload || {};

    if (source === 'cc-switch') {
      return { ok: false, imported: 0, skipped: 0, backupPath: '', warnings: ['CC Switch import has moved to System Settings > Import Config.'] };
    }
    if (source !== 'local-cli') {
      return { ok: false, imported: 0, skipped: 0, backupPath: '', warnings: [`Unsupported source: ${source}`] };
    }

    try {
      const fromFile = readRuntimeConfigFromUserSettingsFile();
      const cliConfig = { ANTHROPIC_AUTH_TOKEN: fromFile.apiKey || '', ANTHROPIC_BASE_URL: fromFile.baseURL || '' };
      const preview = previewLocalCliConfig({ agentType: 'claude', cliConfig });
      if (!preview.ok) return { ...preview, imported: 0, skipped: 0, backupPath: '' };

      const stored = await readClaudeProviders() || { providers: [], activeIdx: -1 };
      const existing = stored.providers || [];

      const userDataDir = getMindCraftUserDataDir();
      const db = await getDb({ userDataDir });

      const result = commitImport(db, {
        providers: decisions || [],
        previewProviders: preview.providers,
        existingProviders: existing.map((p, i) => ({
          id: p.id,  // real UUID from repository
          name: p.name,
          config: { key: p.key || '', url: p.url || '', model: '', reasoningEffort: '', apiFormat: '' },
          isActive: i === (stored.activeIdx ?? -1),
        })),
        agentType: 'claude',
        source: 'local-cli',
        sourcePath: null,
        userDataDir,
      });

      if (!result.ok) return { ...result, imported: 0, skipped: 0, backupPath: '' };

      // Persist to disk (sql.js is in-memory)
      await persistDb();

      // 同步 active key/url 到 settings.json
      const newProviders = result.providers || [];
      const newActiveIdx = Math.max(-1, stored.activeIdx ?? -1);
      const newActive = newActiveIdx >= 0 && newActiveIdx < newProviders.length ? newProviders[newActiveIdx] : null;
      if (newActive) {
        confSet('claudeApiKey', newActive.key || newActive.config?.key || '')
        confSet('claudeBaseURL', newActive.url || newActive.config?.url || '')
      }

      return {
        ok: true,
        imported: result.imported || 0,
        skipped: result.skipped || 0,
        backupPath: result.backupPath || '',
        warnings: result.warnings || [],
      };
    } catch (e) {
      return { ok: false, imported: 0, skipped: 0, backupPath: '', warnings: [e.message] };
    }
  });

  // ── 简易对话：读取运行时配置（合并 UI 配置 + settings.json）──
  function readChatRuntimeConfig() {
    const fromFile = readRuntimeConfigFromUserSettingsFile()

    // 优先读 UI 中激活的 provider（internalConf），再兜底 settings.json
    const providersState = getClaudeProvidersStateShadow()
    const providers = Array.isArray(providersState?.providers) ? providersState.providers : []
    const activeIdx = Number.isInteger(providersState?.activeIdx) ? providersState.activeIdx : -1
    const active = activeIdx >= 0 && activeIdx < providers.length ? providers[activeIdx] : null
    const defaults = readActiveClaudeProviderDefaults()
    const selectedTier = defaults.selectedTier
    const tierModels = defaults.tierModels

    let apiKey = String(active?.key ?? confGet('claudeApiKey', '')).trim()
    let baseURL = String(active?.url ?? confGet('claudeBaseURL', '')).trim()

    // Legacy fallback applies only when SQLite has no active provider.
    if (!active && !apiKey) apiKey = fromFile.apiKey
    if (!active && !baseURL) baseURL = fromFile.baseURL
    baseURL = toAnthropicRuntimeBaseUrl(baseURL)
    if (baseURL && !baseURL.endsWith('/')) baseURL += '/'

    let defaultModel = defaults.model || (!active ? fromFile.model : null) || null

    return { apiKey, baseURL, model: defaultModel, tierModels, selectedTier }
  }

  // ── 简易对话：Claude streaming ──
  // chatId -> AbortController（支持渲染进程主动中止主进程流）
  const activeChatAborts = new Map()

  // ── 原生 fetch + SSE 流式（不用 SDK stream，避免内部缓冲 OOM）──
  /** 硬上限：防止第三方模型 thinking 模式输出失控拖垮主进程 */
  const MAX_STREAM_CHUNKS = 5000    // 最多处理 5000 个 SSE 事件
  const MAX_STREAM_CHARS = 100_000  // 累计文本最多 100K 字符
  const MAX_THINKING_CHARS = 50_000 // thinking 内容上限 50K 字符（防止第三方 provider 发送过多 thinking）

  async function runClaudeChatStream(event, { chatId, messages, model, tools, tool_choice, max_tokens, thinking, system }) {
    if (!claudeProvidersStateShadow) await readClaudeProviders().catch(() => null)
    const rt = readChatRuntimeConfig()
    if (!rt.apiKey) throw new Error(lt('api.noKey', { provider: 'Claude' }))

    const baseURL = toAnthropicRuntimeBaseUrl(rt.baseURL || 'https://api.anthropic.com').replace(/\/+$/, '')
    const url = baseURL + '/v1/messages'

    const body = {
      model: model || rt.model || 'claude-sonnet-4-20250514',
      max_tokens: max_tokens || 4096,
      messages,
      stream: true,
    }
    if (system) body.system = system
    if (tools && tools.length > 0) body.tools = tools
    if (tool_choice) body.tool_choice = tool_choice
    let thinkingRequested = false
    if (thinking) {
      if (thinking.type === 'disabled') {
        // 显式关闭思考（第三方 provider 可能不理会，已尽力）
        body.thinking = { type: 'disabled' }
      } else {
        const budget = Math.max(512, Math.min(thinking.budget_tokens || 4096, 4096))
        body.thinking = { type: 'enabled', budget_tokens: budget }
        body.max_tokens = Math.max(body.max_tokens, budget + 512)
        body.max_tokens = Math.min(body.max_tokens, 8192)
        thinkingRequested = true
      }
    }
    body.max_tokens = Math.min(body.max_tokens, 8192)

    const controller = new AbortController()
    if (chatId) activeChatAborts.set(chatId, controller)

    let fullText = ''
    let thinkingChars = 0
    const toolUseBlocks = []
    let stopReason = null
    let usage = null
    const rawAnthropicUsage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    let hasUsage = false
    let chunkCount = 0
    let idleTimedOut = false
    const IDLE_TIMEOUT_MS = 120_000
    let idleTimer = null
    const clearIdleTimer = () => { if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null } }
    const resetIdleTimer = () => {
      clearIdleTimer()
      idleTimer = setTimeout(() => { idleTimedOut = true; controller.abort() }, IDLE_TIMEOUT_MS)
    }

    try {
      resetIdleTimer()

      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': rt.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      resetIdleTimer()

      if (!resp.ok) {
        const errText = await resp.text().catch(() => '')
        throw new Error(`Anthropic API ${resp.status}: ${errText.slice(0, 300)}`)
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
            const raw = trimmed.slice(5).trim()

            let json
            try { json = JSON.parse(raw) } catch (_) { continue }

            chunkCount++
            if (chunkCount > MAX_STREAM_CHUNKS) {
              // 输出失控，截断
              controller.abort()
              stopReason = 'max_chunks_exceeded'
              break
            }

            switch (json.type) {
              case 'message_start': {
                const u = json.message?.usage
                if (u && typeof u === 'object') {
                  hasUsage = true
                  if (u.input_tokens != null) rawAnthropicUsage.input_tokens = Number(u.input_tokens) || 0
                  if (u.output_tokens != null) rawAnthropicUsage.output_tokens = Number(u.output_tokens) || 0
                  if (u.cache_read_input_tokens != null) rawAnthropicUsage.cache_read_input_tokens = Number(u.cache_read_input_tokens) || 0
                  if (u.cache_creation_input_tokens != null) rawAnthropicUsage.cache_creation_input_tokens = Number(u.cache_creation_input_tokens) || 0
                }
                break
              }
              case 'content_block_start': {
                if (json.content_block?.type === 'tool_use') {
                  const block = { id: json.content_block.id, name: json.content_block.name, input: '' }
                  toolUseBlocks.push(block)
                  safeSend(event.sender, CLAUDE_CHANNELS.STREAM_TOOL_START, { chatId, id: block.id, name: block.name })
                }
                break
              }
              case 'content_block_delta': {
                const delta = json.delta || {}
                if (delta.thinking) {
                  // thinking 内容也需要上限，防止第三方 provider 发送过多 thinking 导致卡死
                  if (thinkingChars < MAX_THINKING_CHARS) {
                    thinkingChars += delta.thinking.length
                    safeSend(event.sender, CLAUDE_CHANNELS.STREAM_THINKING, { chatId, text: delta.thinking })
                  }
                }
                if (delta.text) {
                  if (fullText.length < MAX_STREAM_CHARS) {
                    fullText += delta.text
                    safeSend(event.sender, CLAUDE_CHANNELS.STREAM_CHUNK, { chatId, text: delta.text })
                  }
                }
                if (delta.partial_json) {
                  const last = toolUseBlocks[toolUseBlocks.length - 1]
                  if (last) {
                    last.input += delta.partial_json
                    safeSend(event.sender, CLAUDE_CHANNELS.STREAM_TOOL_INPUT, { chatId, id: last.id, partial: delta.partial_json })
                  }
                }
                break
              }
              case 'message_delta': {
                stopReason = json.delta?.stop_reason || null
                const u = json.usage
                if (u && typeof u === 'object') {
                  hasUsage = true
                  if (u.input_tokens > 0) rawAnthropicUsage.input_tokens = Number(u.input_tokens) || 0
                  if (u.output_tokens != null) rawAnthropicUsage.output_tokens = Number(u.output_tokens) || 0
                  if (u.cache_read_input_tokens > 0) rawAnthropicUsage.cache_read_input_tokens = Number(u.cache_read_input_tokens) || 0
                  if (u.cache_creation_input_tokens > 0) rawAnthropicUsage.cache_creation_input_tokens = Number(u.cache_creation_input_tokens) || 0
                }
                if (hasUsage) {
                  usage = {
                    inputTokens: rawAnthropicUsage.input_tokens + rawAnthropicUsage.cache_creation_input_tokens,
                    outputTokens: rawAnthropicUsage.output_tokens,
                    cacheReadTokens: rawAnthropicUsage.cache_read_input_tokens,
                    cacheCreationTokens: rawAnthropicUsage.cache_creation_input_tokens,
                  }
                }
                break
              }
              case 'message_stop': {
                // 流正常结束
                break
              }
            }
          }
          // chunkCount 超限 → 退外层循环
          if (chunkCount > MAX_STREAM_CHUNKS) break
        }
      } finally {
        try { reader.releaseLock() } catch (_) {}
      }
    } catch (e) {
      if (idleTimedOut) {
        return { fullText, toolUseBlocks: [], stop_reason: 'timeout', usage }
      }
      if (controller.signal.aborted) {
        return { fullText, toolUseBlocks: [], stop_reason: 'aborted', usage: null }
      }
      // 处理超时错误
      if (e?.name === 'TimeoutError' || e?.message?.includes('timeout') || e?.message?.includes('The operation was aborted')) {
        return { fullText, toolUseBlocks: [], stop_reason: 'timeout', usage: null }
      }
      throw e
    } finally {
      clearIdleTimer()
      if (chatId) activeChatAborts.delete(chatId)
    }

    return {
      fullText,
      toolUseBlocks: toolUseBlocks.map(t => ({ id: t.id, name: t.name, input: t.input })),
      stop_reason: stopReason || (toolUseBlocks.length > 0 ? 'tool_use' : 'end_turn'),
      usage,
    }
  }

  ipcMain.handle(CLAUDE_CHANNELS.CHAT, async (event, payload) => runClaudeChatStream(event, payload))
  ipcMain.handle(CLAUDE_CHANNELS.CHAT_CONTINUE, async (event, payload) => runClaudeChatStream(event, payload))
  ipcMain.handle(CLAUDE_CHANNELS.CHAT_ABORT, (_event, { chatId }) => {
    const ab = activeChatAborts.get(chatId)
    if (ab) { ab.abort(); activeChatAborts.delete(chatId); return true }
    return false
  })

  // ── 简易对话：会话持久化（T175: SQLite metadata + JSONL messages）──
  // Old {userData}/chat-sessions/ JSON files are read fallback only
  // during the compatibility window. New writes go to SQLite + file layer.

  // ---- Leaf IPC modules (aggregated via claude/index.js, R09 Phase A) ----
  registerClaudeLeafIpcs(ipcMain, {
    lt,
    getDb: () => getDb({ userDataDir: getMindCraftUserDataDir() }),
    persistDb,
    userDataDir: getMindCraftUserDataDir(),
  })

  // Claude Agent SDK 会话管理
  //
  // 这里的 `sessionId` 是 renderer/runtime chat key（T130 中称为 chatKey），
  // 不是 Claude SDK 的 CLI session UUID。真实 CLI UUID 存在 cliSessionIds 中，
  // 并对应磁盘上的 `<cliSessionId>.jsonl`。磁盘 artifact 不应使用 chatKey 定位。
  const agentSessions = new Map()  // chatKey -> { runId, query, event, abortController, model, cwd }
  const cliSessionIds = new Map()  // chatKey -> SDK session_id (for resume)
  // 已完成 turn 的驻留 CLI 进程回收：done 后子进程不退出（等待后台收尾），
  // 闲置超时由 reaper 关闭，避免文件 watcher/内存常驻累积。下条消息走 resume 重建。
  const parkedQueries = createParkedQueryRegistry({
    idleMs: Number(process.env.MINDCRAFT_CLAUDE_PARKED_IDLE_MS) || 10 * 60 * 1000,
    log: (msg) => console.log(`[Claude] 回收驻留查询，${msg}`),
  })
  parkedQueries.startReaper()
  const sessionModels = new Map()  // chatKey -> model used by last completed query
  const metricsPollers = new Map() // chatKey -> { runId, interval, startTime }
  const slowNoticeSent = new Set() // chatKey 已提示"响应较慢"
  const slashCommandsCache = new Map() // key -> { ts, commands }
  const compactSummaries = new Map() // chatKey -> { summary, trigger, updatedAt }
  const pendingSessionMetaByChatKey = new Map() // chatKey -> meta waiting for first cliSessionId
  const interactiveRequests = createClaudeInteractiveRequestRegistry({
    ownsRun: (chatKey, runId) => ownsClaudeRun(agentSessions, chatKey, runId),
    log: fields => logRunLifecycleEvent('claude:interactive-request', fields),
  })
  const releaseClaudeRun = (chatKey, runId) => {
    interactiveRequests.cancelRun(chatKey, runId)
    return deleteClaudeRunIfOwned(agentSessions, chatKey, runId)
  }
  let agentRunSequence = 0

  function nextClaudeRunId() {
    agentRunSequence += 1
    return `claude-run-${agentRunSequence}`
  }

  function resetAgentRuntime(_reason) {
    for (const [sid, session] of agentSessions.entries()) {
      try { session.abortController?.abort?.() } catch (_) {}
      try { session.query?.close?.() } catch (_) {}
      releaseClaudeRun(sid, session.runId)
    }
    parkedQueries.closeAll('运行时重置')
    void shutdownServerMcpHistoryProxies()
    clearAllStores()
    // 注意：不清理 cliSessionIds。它们是 renderer chatKey -> SDK 会话 UUID 的映射，
    // 仅用于 resume 查询，不依赖当前 SDK 实例。Provider 切换后 renderer 会重新注册所有聊天。
    sessionModels.clear()
    slowNoticeSent.clear()
    slashCommandsCache.clear()
    compactSummaries.clear()
    pendingSessionMetaByChatKey.clear()
    resetClaudeSdkPromise()
    resetSystemClaudeCache()
  }
  _resetAgentRuntimeRef = resetAgentRuntime

  // 会话编排（P0）：handler 具名化，ipcMain.handle 与程序化入口
  // （runClaudeAgentQueryProgrammatic）共用同一实现，零行为分叉。
  // _orchestration 仅由编排入口注入：{ by: <指挥会话 chatKey> }，
  // 用于断环（该 turn 的 MCP 工具集不含 send/stop）与取证日志。
  async function buildOrchestratorMcpServersForQuery(resolvedCwd, commanderChatKey, orchestration) {
    // beta.31 编排总开关：设置里关闭后不注入编排 MCP（每个 turn 现查，即时生效）
    try {
      const { getOrchestrationEnabled } = require('./settingsFacade')
      if (!getOrchestrationEnabled()) return {}
    } catch (_) { /* 设置读取失败按默认开启 */ }
    try {
      const server = await orchestrator.buildOrchestratorMcpServer({
        cwd: resolvedCwd,
        commander: { provider: 'claude', chatKey: commanderChatKey || '' },
        // 断环：被编排驱动的 turn 只注入只读工具；report turn（完成推送唤醒的
        // 指挥官决策 turn，beta.33）豁免——指挥官需要完整编排权处理汇报
        orchestrationDriven: Boolean(orchestration?.by) && orchestration?.report !== true,
      })
      if (!server) return {}
      return { mcpServers: { [orchestrator.ORCHESTRATOR_MCP_SERVER_NAME]: server } }
    } catch (err) {
      logRunLifecycleEvent('claude:orchestrate-mcp-failed', { error: err?.message || String(err) })
      return {}
    }
  }

  async function handleClaudeAgentQuery(event, { prompt, images, cwd, sessionId, sessionName, runMode, model: modelOverride, effort: effortOverride, modelTier: modelTierOverride, sessionInstruction, _orchestration }) {
    // MindCraft 会话名随消息落盘 transcript（消息内容的一部分）：标题提取
    // 最优先读它，用户改名后下一轮即生效。编排/程序化路径不拼装。
    // 幂等：先剥开头的旧标签再重拼最新名。
    if (prompt) {
      const stripped = String(prompt).replace(/^<mindcraft_session_name>[\s\S]*?<\/mindcraft_session_name>\s*/, '')
      prompt = sessionName ? (wrapMindcraftSessionName(sessionName) + stripped) : stripped
    }
    const chatKey = sessionId
    let sessionDb = null
    try { sessionDb = await getDb({ userDataDir: getMindCraftUserDataDir() }) } catch (_) {}
    if (sessionDb && chatKey) {
      const resolution = resolveClaudeProviderBinding(sessionDb, chatKey, { repair: true })
      if (!resolution.ok) throw new Error(`Claude session binding conflict: ${resolution.error}`)
      if (resolution.binding?.cliSessionId) {
        cliSessionIds.set(chatKey, resolution.binding.cliSessionId)
      }
      if (resolution.repaired) await persistDb()
    }
    if (!claudeProvidersStateShadow) await readClaudeProviders().catch(() => null)
    const runtime = resolveEffectiveRuntimeConfig()
    const apiKey = runtime.apiKey
    const baseURL = runtime.baseURL
    const cliSessionIdForMeta = cliSessionIds.get(chatKey) || ''
    const sessionMeta = cliSessionIdForMeta ? await readClaudeSessionMeta(cwd, cliSessionIdForMeta) : {}
    // beta.51 模型归属校验：会话记录的模型可能属于切换前的 provider（切 provider
    // 时刻意不改写历史会话）——带着它请求新 provider 就是"模型不能调用"。换成当前
    // 激活 provider 的默认档模型（与切 provider 时写给当前会话的默认值同源）；规则
    // 与渲染端激活对齐共用 shared/providerModelGuard。UI 发送 / 编排派发 / 排队
    // 重放 / 汇报推送都经此处。
    const resolvedModel = resolveClaudeSessionModel({
      requestedModel: modelOverride || sessionMeta.model || runtime.model,
      requestedTier: modelTierOverride || sessionMeta.modelTier || '',
      activeTierModels: runtime.tierModels,
      activeSelectedTier: runtime.selectedTier,
      fallbackModel: runtime.model,
      activeModel: runtime.model,
      activeModels: runtime.models,
    })
    const requestedMeta = normalizeClaudeSessionMeta({
      model: resolvedModel.model,
      effort: effortOverride || sessionMeta.effort || readEffortLevel(),
      modelTier: resolvedModel.tier,
    })
    const model = requestedMeta.model || runtime.model
    const effort = requestedMeta.effort || readEffortLevel()
    pendingSessionMetaByChatKey.set(chatKey, { model, effort, modelTier: requestedMeta.modelTier })
    if (resolvedModel.remapped) {
      // 取证：只记模型名（不含任何凭据）；source 区分请求方是 UI 还是会话记录
      logRunLifecycleEvent('claude:model-remapped', {
        chatKey,
        from: resolvedModel.previousModel,
        to: model,
        tier: requestedMeta.modelTier,
        source: modelOverride ? 'ui' : 'session',
      })
    }
    const permissionPolicy = readPermissionPolicy()
    const mode = normalizeClaudeRunMode(runMode)

    function buildContent(text, imgs) {
      const blocks = []
      if (imgs && imgs.length) {
        for (const img of imgs) {
          const base64 = img.dataUrl.replace(/^data:[^;]+;base64,/, '')
          blocks.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType || 'image/png', data: base64 } })
        }
      }
      if (text) blocks.push({ type: 'text', text })
      return blocks.length === 1 && blocks[0].type === 'text' ? text : blocks
    }

    async function finalizeReusedQueryFailure(existingSession, err) {
      if (agentSessions.get(chatKey) !== existingSession) return
      const sessionRef = existingSession || {}
      const sender = sessionRef.event?.sender || event.sender
      const reason = resolveClaudeDoneReasonFromError(err)
      const donePayload = buildClaudeAgentDonePayload({
        sessionId,
        cliSessionId: cliSessionIds.get(chatKey) || '',
        cwd: sessionRef.cwd || cwd || '',
        reason,
      })

      safeSend(sender, CLAUDE_CHANNELS.AGENT_MESSAGE, {
        sessionId,
        msg: {
          type: 'system',
          subtype: 'error',
          message: { content: [{ type: 'text', text: lt('send.failed', { error: err?.message || err }) }] },
        },
      })
      safeSend(sender, CLAUDE_CHANNELS.AGENT_DONE, donePayload)
      clearCurrentTurn(chatKey)
      releaseClaudeRun(chatKey, existingSession.runId)
      pendingSessionMetaByChatKey.delete(chatKey)
    }

    // 主 turn 尚未返回 result 时可继续输入；result 后仍存活的 Query 只负责后台收尾。
    // 路由决策见 resolveClaudeRunRouting（runOwnership.js，纯函数含回归测试）：
    // SDK 已见过任意 result（含被过滤的零轮后台清理 result）的查询禁止 streamInput，
    // 否则 SDK 会在写入后立即关闭 stdin，权限问答通道随之断裂（弹窗永久失效）。
    const existing = agentSessions.get(chatKey)
    if (existing) {
      const routing = resolveClaudeRunRouting(existing, { model, baseURL, apiKey })
      if (routing.action === 'reject') return false
      if (routing.action === 'replace') {
        // 取证：旧运行被替换中止（区分"应用主动替换"与"进程自行死亡"）
        logRunLifecycleEvent('claude:run-replaced', {
          chatKey, oldRunId: existing.runId,
          controlStreamBroken: routing.controlStreamBroken || false,
          sdkSawAnyResult: routing.sdkSawAnyResult || false,
          runtimeChanged: routing.runtimeChanged || false,
          mainTurnFinished: routing.mainTurnFinished || false,
        })
        try { existing.abortController?.abort?.() } catch (_) {}
        try { existing.query?.close?.() } catch (_) {}
        // 只清除 SDK Query 对象，保留 cliSessionIds 以便 resume 对话历史。
        releaseClaudeRun(chatKey, existing.runId)
        if (routing.controlStreamBroken && !routing.runtimeChanged) {
          console.log(`[Claude] 权限控制流已断裂，chatKey=${chatKey.slice(-8)}，废弃旧查询并以新进程 resume。`)
        }
        if (routing.sdkSawAnyResult && !routing.runtimeChanged && !routing.mainTurnFinished && !routing.controlStreamBroken) {
          console.log(`[Claude] 查询已见过后台清理 result（sawAnySdkResult），chatKey=${chatKey.slice(-8)}，禁用 streamInput 改走新查询以保住权限通道。`)
        }
        if (routing.runtimeChanged) {
          console.log(`[Claude] 检测到运行时配置变更，chatKey=${chatKey.slice(-8)}，已中止旧查询。` +
            `模型: ${existing.model || '(none)'} → ${model || '(none)'}，` +
            `cliSessionId: ${cliSessionIds.get(chatKey) || '(none)'}`)
        }
        // 不 return，继续执行后续逻辑以创建新查询并 resume
      } else {
        existing.event = event
        if (!_orchestration?.interrupt && runMode !== undefined && existing.runMode !== mode) {
          existing.runMode = mode
          Promise.resolve(
            existing.query?.setPermissionMode?.(resolveClaudePermissionMode(mode, { permissionPolicy })),
          ).catch(() => {})
        }
        const userMsg = {
          type: 'user',
          parent_tool_use_id: null,
          message: {
            role: 'user',
            content: buildContent(prompt, images),
          },
        }
        ;(async () => {
          try {
            // 取证：本条消息走"活跃查询续写"（streamInput）而非新建进程
            logRunLifecycleEvent('claude:stream-input', {
              chatKey, runId: existing.runId,
              promptChars: String(prompt || '').length,
            })
            await existing.query.streamInput((async function* () { yield userMsg })())
          } catch (err) {
            await finalizeReusedQueryFailure(existing, err)
          }
        })()
        return
      }
    }

    return new Promise((resolve) => {
      const runId = nextClaudeRunId()
      const previousModel = sessionModels.get(chatKey)
      const previousCliSessionId = cliSessionIds.get(chatKey)
      // 允许 resume 的条件：有 cliSessionId 且为有效 UUID 格式（CLI --resume 要求 UUID）
      const isValidUuid = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)
      const resumedSessionId = (previousCliSessionId && isValidUuid(previousCliSessionId)) ? previousCliSessionId : undefined
      if (previousCliSessionId && !resumedSessionId) cliSessionIds.delete(chatKey)

      // 记录模型切换和 resume 状态
      if (previousModel && previousModel !== model) {
        console.log(`[Claude] 检测到模型切换 ${previousModel} → ${model}，chatKey=${chatKey.slice(-8)}，` +
          `cliSessionId=${previousCliSessionId || '(none)'}，` +
          `将${resumedSessionId ? 'resume 历史记录' : '创建新会话（无可用的 cliSessionId）'}`)
      } else if (resumedSessionId) {
        console.log(`[Claude] 继续会话，chatKey=${chatKey.slice(-8)}，cliSessionId=${resumedSessionId}，model=${model}`)
      }
      const abortController = new AbortController()
      let gotAnyMessage = false
      let resultReceived = false
      let resultErrorInfo = null
      let doneSent = false
      // 延迟 SDK transport.endInput()（见 claude/endInputControl.js）：
      // 1) resume 时 CLI 可能先发"零轮后台清理 result"；
      // 2) 主 turn 启动后台子代理后可能先于后台子代理发首个 result。
      // 两种情形下 SDK 都会在首个 result 处调用 transport.endInput() 关闭 stdin，
      // 导致 --permission-prompt-tool stdio 与进程内 SDK MCP 断流（"Stream closed"）。
      let endInputDeferral = null
      let backgroundTaskTracker = null
      const liveSampleCounts = { sdkLiveCount: 0, jsonlPollCount: 0, tokenCountCount: 0, sdkResultCount: 0, sawLiveTurnTokens: false, sawFinalTurnTokens: false }
      let _agentRunDoneFilePath = '' // PR 2：在 result/fallback 捕获 filePath，finally 使用
      let exitCode = 0
      const runStartedAt = Date.now()
      const resolvedCwd = path.resolve(cwd || process.cwd())
      const extraDirs = additionalDirsFromUserText(resolvedCwd, prompt || '')
      const getOwnedSession = () => ownsClaudeRun(agentSessions, chatKey, runId)
        ? agentSessions.get(chatKey)
        : null
      const getOwnedSender = () => getOwnedSession()?.event?.sender || event.sender
      const sessionRun = {
        runId,
        query: null,
        event,
        abortController,
        model,
        effort,
        startedAt: runStartedAt,
        cwd: resolvedCwd,
        baseURL,
        apiKey,
        runMode: mode,
        abortRequested: false,
        resultReceived: false,
        sawAnySdkResult: false,
      }
      // 新 turn 开始：上一个已完成 turn 的驻留进程不再需要（resume 由新进程接手）。
      parkedQueries.close(chatKey, '新查询开始')
      agentSessions.set(chatKey, sessionRun)
      // 取证：新运行创建（后续 run-end 缺席 = 进程创建即失败）
      logRunLifecycleEvent('claude:run-start', {
        chatKey, runId,
        resume: resumedSessionId || '',
        model: model || '',
        cwd: resolvedCwd,
      })
      const bootWatch = setTimeout(() => {
        if (!gotAnyMessage && ownsClaudeRun(agentSessions, chatKey, runId)) {
          if (slowNoticeSent.has(chatKey)) return
          slowNoticeSent.add(chatKey)
          const sender = getOwnedSender()
          safeSend(sender,CLAUDE_CHANNELS.AGENT_MESSAGE, {
            sessionId,
            msg: {
              type: 'system',
              message: {
                content: [{ type: 'text', text: lt('claude.slow') }],
              },
            },
          })
        }
      }, 30000)
      ;(async () => {
        const resumedTranscriptPath = resumedSessionId
          ? path.join(getClaudeProjectsRootDir(resolvedCwd), `${resumedSessionId}.jsonl`)
          : ''
        const resumeRecovery = resumedSessionId
          ? await inspectClaudeResumeRecovery(resumedTranscriptPath)
          : null
        let serverMcpHistoryProxyBaseUrl = ''
        const runQuery = async (rid) => {
          if (!ownsClaudeRun(agentSessions, chatKey, runId) || sessionRun.abortRequested) return
          const { query } = await loadClaudeAgentSdk()
          if (!ownsClaudeRun(agentSessions, chatKey, runId) || sessionRun.abortRequested) return
          // Memory user 模式注入：在首条消息前加上 memory 内容
          let effectivePrompt = prompt
          const memInjectMode = readMemoryInjectMode()
          if (memInjectMode === 'user' && !rid) {
            const memBlock = claudeMemory.buildMemoryPrompt(resolvedCwd)
            if (memBlock) effectivePrompt = memBlock + '\n\n' + (prompt || '')
          }
          const userMsg = {
            type: 'user',
            parent_tool_use_id: null,
            message: {
              role: 'user',
              content: buildContent(effectivePrompt, images),
            },
          }
          const systemClaudePath = await findSystemClaude()
          if (!systemClaudePath) {
            return { error: lt('claude.notInstalled'), details: lt('claude.notInstalledHint') }
          }
          // SDK 只从 settings.json 读取 autoCompactWindow（settingSources: ['user']）
          // query() 的 Options 类型不含此字段，显式传参被静默忽略。
          // 若用户未在设置面板配置过，写入固定默认值 200K 以确保自动压缩生效
          // （不对模型窗口做硬编码假设，第三方模型窗口无法穷举）。
          // 字段在位时同步影子值；缺失时优先恢复影子值而非写死默认值，并记录
          // lifecycle 事件 —— 官方 settings.json 可能被外部整文件重写丢掉该字段，
          // 静默回填默认值会被感知为"上下文长度自己变回默认"且无法定位删除者。
          ;(() => {
            try {
              const s = readGlobalSettings()
              if (s.autoCompactWindow === undefined) {
                const shadow = Number(internalConf.get('claudeAutoCompactWindowShadow', 0))
                const restored = Number.isFinite(shadow) && shadow > 0
                s.autoCompactWindow = restored ? Math.round(shadow) : 200000
                writeGlobalSettings(s)
                logRunLifecycleEvent('claude:settings-autocompact-refill', {
                  chatKey, runId, value: s.autoCompactWindow,
                  source: restored ? 'shadow' : 'default',
                })
              } else if (Number(s.autoCompactWindow) > 0) {
                internalConf.set('claudeAutoCompactWindowShadow', Math.round(Number(s.autoCompactWindow)))
              }
            } catch (_) {}
          })()
          const sessionInstructionPrompt = await buildSessionInstructionPrompt(sessionInstruction)
          // 跨渠道 resume 的请求级兼容：Kimi 不接受 GLM 留下的服务端 MCP 块。
          // 仅在实际存在这类历史时启用本机回环代理，将 HTTP 请求中的块转换为
          // 保留输入/结果的历史文本；官方 JSONL 与会话 UUID 均保持不变。
          if (rid && isKimiRuntime({ model, baseURL }) && await transcriptHasServerMcpHistory(resumedTranscriptPath)) {
            try {
              const compatibilityProxy = await ensureServerMcpHistoryProxy(baseURL)
              serverMcpHistoryProxyBaseUrl = compatibilityProxy.baseUrl
              logRunLifecycleEvent('claude:server-mcp-history-proxy', { chatKey, runId, enabled: true })
            } catch (proxyErr) {
              // 代理启动失败时保留原直连路径；若上游仍拒绝，synthetic 400 提示会兜底。
              logRunLifecycleEvent('claude:server-mcp-history-proxy', {
                chatKey, runId, enabled: false,
                error: String(proxyErr?.message || proxyErr).slice(0, 200),
              })
            }
          }
          const q = query({
            prompt: (async function* () { yield userMsg })(),
            options: {
              cwd: resolvedCwd,
              ...(extraDirs.length ? { additionalDirectories: extraDirs } : {}),
              model,
              // 不设置应用层 maxTurns：长任务由 SDK/CLI 默认机制管理。
              // 若上游仍返回执行边界错误，由 resultStatus 明确展示，不能静默完成。
              permissionMode: resolveClaudePermissionMode(mode, { permissionPolicy }),
              resume: rid,
              ...(rid && resumeRecovery?.resumeSessionAt ? { resumeSessionAt: resumeRecovery.resumeSessionAt } : {}),
              settingSources: ['user'],
              // settings.json 的 env 优先于子进程 env；代理地址必须通过 flag
              // settings 层注入，否则 user settings 会把请求重新指回原始上游。
              ...(serverMcpHistoryProxyBaseUrl ? {
                settings: { env: { ANTHROPIC_BASE_URL: serverMcpHistoryProxyBaseUrl } },
              } : (runtime.baseURLRewritten ? {
                settings: { env: { ANTHROPIC_BASE_URL: baseURL } },
              } : {})),
              pathToClaudeCodeExecutable: systemClaudePath,
              // 取证：捕获 CLI 子进程 stderr（heap OOM / 未捕获异常会打到 stderr，
              // 默认随进程消失）。致命特征即时落盘，完整尾巴由 finally flush。
              stderr: (data) => recordClaudeStderrChunk(sessionRun, data, { chatKey, runId }),
              thinking: internalConf.get('claudeThinkingEnabled', true)
                ? { type: 'adaptive' }
                : { type: 'disabled' },
              effort,
              skipWebFetchPreflight: true,
              systemPrompt: (() => {
                const parts = [
                  buildSystemPrompt(resolvedCwd),
                  sessionInstructionPrompt,
                ]
                const injectMode = readMemoryInjectMode()
                if (injectMode === 'system') {
                  const memoryBlock = claudeMemory.buildMemoryPrompt(resolvedCwd)
                  if (memoryBlock) parts.push(memoryBlock)
                }
                return parts.filter(Boolean).join('\n')
              })(),
              env: buildSystemClaudeEnv({
                PYTHONUTF8: '1',
                ...(apiKey ? { ANTHROPIC_AUTH_TOKEN: apiKey } : {}),
                ...((serverMcpHistoryProxyBaseUrl || baseURL)
                  ? { ANTHROPIC_BASE_URL: serverMcpHistoryProxyBaseUrl || baseURL }
                  : {}),
                ...runtime.tierEnv,
                // 第三方模型：把压缩窗口设置声明为模型窗口，否则 Claude Code 按 200K 封顶
                ...buildClaudeModelContextEnv(),
              }),
              // 会话编排（P0）：进程内 MCP server（createSdkMcpServer），
              // 零子进程/零网络/不写官方目录。每个 turn 新实例，闭包绑定
              // (cwd, chatKey)；编排驱动的 turn 只注入只读工具（断环）。
              // 构建失败不阻断会话（降级为无编排工具）。
              ...(await buildOrchestratorMcpServersForQuery(resolvedCwd, chatKey, _orchestration)),
              canUseTool: async (toolName, input, meta) => {
                gotAnyMessage = true
                const fp = input && (input.file_path || input.path)
                if (fp && typeof fp === 'string') {
                  try {
                    const abs = path.isAbsolute(fp) ? path.resolve(fp) : path.resolve(resolvedCwd, fp)
                    const cwdL = resolvedCwd.toLowerCase()
                    const absL = abs.toLowerCase()
                    if (absL !== cwdL && !absL.startsWith(cwdL + path.sep)) {
                      console.warn('[Claude] 工具路径不在当前工作目录下，写入可能被 Claude 拒绝。请在工具栏选择包含该文件的项目目录为工作目录。', { abs, cwd: resolvedCwd })
                    }
                  } catch (_) {}
                }

                // 只读/搜索类工具直接允许，不弹确认
                const nameLower = (toolName || '').toLowerCase()
                const safeTools = ['read_file', 'read', 'list_files', 'glob', 'grep', 'search_files',
                  'list_directory', 'get_file_info', 'search', 'find', 'ls',
                  'webfetch', 'web_fetch', 'websearch', 'web_search',
                  'todowrite', 'todo_write',
                  'taskcreate', 'task_create',
                  'taskupdate', 'task_update',
                  'taskdelete', 'task_delete',
                  'tasklist', 'task_list',
                  'enterplanmode', 'enter_plan_mode']
                if (safeTools.includes(nameLower)) {
                  return { behavior: 'allow', updatedInput: input }
                }
                // AskUserQuestion：发给前端让用户选择，等待回答后继续
                if (nameLower === 'askuserquestion' || nameLower === 'ask_user_question') {
                  const sender = getOwnedSender()
                  const requestId = `${sessionId}:${meta.toolUseID}:${Date.now()}`
                  const answers = await new Promise((resolve) => {
                    const registered = interactiveRequests.register({
                      requestId,
                      chatKey,
                      runId,
                      kind: 'ask-question',
                      toolName,
                      senderId: sender?.id,
                      signal: meta.signal,
                      onTimeout: () => safeSend(sender, CLAUDE_CHANNELS.AGENT_ASK_QUESTION, {
                        sessionId,
                        requestId,
                        toolUseId: meta.toolUseID || '',
                        expired: true,
                      }),
                      resolve,
                    })
                    if (registered && !safeSend(sender, CLAUDE_CHANNELS.AGENT_ASK_QUESTION, {
                      sessionId,
                      requestId,
                      toolUseId: meta.toolUseID || '',
                      questions: input.questions || [],
                    })) interactiveRequests.cancel(requestId)
                  })
                  return createAskQuestionPermissionResult(input, answers, {
                    cancelledRequest: CANCELLED_INTERACTIVE_REQUEST,
                    userDeclined: USER_DECLINED_ASK_QUESTION,
                  })
                }
                // ExitPlanMode：专用计划审查流程（不论 runMode 是什么，始终让用户审查）
                if (nameLower === 'exitplanmode' || nameLower === 'exit_plan_mode') {
                  const sender = getOwnedSender()
                  const requestId = `${sessionId}:${meta.toolUseID}:${Date.now()}`
                  const plan = typeof input.plan === 'string' ? input.plan : ''
                  const planFilePath = typeof input.planFilePath === 'string' ? input.planFilePath : ''
                  const action = await new Promise((resolve) => {
                    const registered = interactiveRequests.register({
                      requestId,
                      chatKey,
                      runId,
                      kind: 'plan-review',
                      toolName,
                      senderId: sender?.id,
                      signal: meta.signal,
                      resolve,
                    })
                    if (registered && !safeSend(sender, CLAUDE_CHANNELS.AGENT_PLAN_REVIEW, {
                      sessionId,
                      requestId,
                      plan,
                      planFilePath,
                      toolName,
                      description: meta.title || meta.description || '',
                      toolUseId: meta.toolUseID || '',
                      input,
                    })) interactiveRequests.cancel(requestId)
                  })
                  // action: { type: 'accept' | 'reject' | 'feedback', feedback?: string }
                  if (action === CANCELLED_INTERACTIVE_REQUEST || !action) {
                    return { behavior: 'deny', message: 'Interactive request cancelled' }
                  }
                  const normalizedAction = normalizeClaudePlanReviewAction(action)
                  if (!normalizedAction) {
                    return { behavior: 'deny', message: 'Invalid plan review action' }
                  }
                  if (normalizedAction.type === 'feedback') {
                    return { behavior: 'deny', message: normalizedAction.feedback }
                  }
                  if (normalizedAction.type === 'reject') {
                    return { behavior: 'deny', message: lt('plan.rejected') }
                  }
                  const ownedSession = getOwnedSession()
                  if (ownedSession) ownedSession.runMode = 'edit_automatically'
                  return { behavior: 'allow', updatedInput: input }
                }
                // 渠道只读策略优先兜底；随后：
                // - edit_automatically（UI 语义 auto = 自动模式）：SDK 层用 acceptEdits 免除工作区编辑多余往返，宿主在此自动放行 Bash/MCP 等工具；
                // - ask_before_edits（编辑前询问）：SDK default，编辑、终端与 MCP 均走审批（除非渠道 allow_all）。
                if (permissionPolicy === 'read_only') {
                  return { behavior: 'deny', message: lt('perm.readonly') }
                }
                const activeRunMode = normalizeClaudeRunMode(getOwnedSession()?.runMode ?? mode)
                if (activeRunMode === 'edit_automatically' || permissionPolicy === 'allow_all') {
                  return { behavior: 'allow', updatedInput: input }
                }
                const sender = getOwnedSender()
                const toolUseId = meta.toolUseID || ''
                const requestId = `${sessionId}:${toolUseId}:${Date.now()}`
                const msg = {
                  id: requestId,
                  request_id: requestId,
                  tool_name: toolName,
                  tool: toolName,
                  tool_use_id: toolUseId,
                  toolUseId,
                  input,
                  description: meta.title || meta.description || `Claude 请求执行 ${toolName}`,
                }
                const allowed = await new Promise((permResolve) => {
                  const registered = interactiveRequests.register({
                    requestId,
                    chatKey,
                    runId,
                    kind: 'permission',
                    toolName,
                    senderId: sender?.id,
                    signal: meta.signal,
                    onTimeout: () => safeSend(sender, CLAUDE_CHANNELS.AGENT_PERMISSION, {
                      sessionId,
                      msg: { ...msg, _requestId: requestId, expired: true },
                    }),
                    resolve: (allow) => {
                      permResolve(allow === CANCELLED_INTERACTIVE_REQUEST ? false : !!allow)
                    },
                  })
                  if (registered && !safeSend(sender,CLAUDE_CHANNELS.AGENT_PERMISSION, {
                    sessionId,
                    msg: { ...msg, _requestId: requestId },
                  })) interactiveRequests.cancel(requestId)
                })
                return createToolPermissionResult(input, allowed, lt('perm.denied'))
              },
              hooks: {
                PostCompact: [{
                  hooks: [async (hookInput) => {
                    const summary = hookInput?.compact_summary || ''
                    if (summary && typeof summary === 'string' && ownsClaudeRun(agentSessions, chatKey, runId)) {
                      compactSummaries.set(chatKey, {
                        summary,
                        trigger: hookInput?.trigger || 'manual',
                        updatedAt: Date.now(),
                      })
                      const sender = getOwnedSender()
                      safeSend(sender,CLAUDE_CHANNELS.AGENT_MESSAGE, {
                        sessionId,
                        msg: {
                          type: 'system',
                          subtype: 'compact_summary',
                          message: {
                            content: [{ type: 'text', text: `压缩摘要：\n${summary}` }],
                          },
                        },
                      })
                    }
                    return { continue: true }
                  }],
                }],
              },
              abortController,
            },
          })
          if (!ownsClaudeRun(agentSessions, chatKey, runId) || sessionRun.abortRequested) {
            try { q.close?.() } catch (_) {}
            return
          }
          sessionRun.query = q
          backgroundTaskTracker = createClaudeBackgroundTaskTracker()
          // 挂起 SDK 主动关闭 stdin 的请求：只有整次 run 真正送达 done（无活跃后台子代理、
          // 无后台通知触发的自动汇总轮次）或 finally 收尾兜底时才真正放行关闭 stdin。
          // 不能按首个 resultReceived 放行——主 turn 先于后台子代理结束时仍需保住 stdin。
          endInputDeferral = deferSdkEndInput(q, {
            onDefer: () => {
              if (doneSent) {
                endInputDeferral?.flush?.()
                return
              }
              sessionRun.endInputDeferredEarly = true
              logRunLifecycleEvent('claude:end-input-deferred-early', { chatKey, runId })
            },
          })
          sessionRun.endInputDeferral = endInputDeferral
          if (sessionRun.runMode !== mode) {
            try {
              await q.setPermissionMode(resolveClaudePermissionMode(sessionRun.runMode, { permissionPolicy }))
            } catch (err) {
              logRunLifecycleEvent('claude:set-permission-mode-failed', {
                chatKey,
                runId,
                runMode: sessionRun.runMode,
                error: String(err?.message || err).slice(0, 200),
              })
            }
          }
          // Phase 3：TurnStore — 开始新 turn
          beginTurn({ provider: 'claude', chatKey, startedAt: Date.now() })
          const sdkUsageAccumulator = createClaudeTurnUsageAccumulator()
          let latestHandledCompactSampleAt = 0
          // 启动 metrics 轮询器。只推送真实 transcript 样本，不伪造中间值；
          // 轮询间隔缩短到 1s，提升状态栏动态感。
          const pollStart = Date.now()
          let pollerRecord = null
          // A1: transcript 推进基线。每次 poll 前 stat 对比 {size, mtimeMs}，
          // 无推进（响应没有新增内容）时跳过 JSONL 全量读取与 metrics IPC，
          // 避免流式期间每秒同步重读整个 session.jsonl 阻塞主进程事件循环。
          // 对齐 CodeX didCodexTranscriptAdvance（codexAgent.js）。null = 基线未建立，视为推进。
          let pollerTranscriptStat = null
          let pollerInFlight = false
          const pollInterval = setInterval(async () => {
            if (pollerInFlight) return
            const s = getOwnedSession()
            if (!s) {
              clearInterval(pollInterval)
              if (metricsPollers.get(chatKey) === pollerRecord) metricsPollers.delete(chatKey)
              return
            }
            const cliId = cliSessionIds.get(chatKey)
            if (!cliId) return
            pollerInFlight = true
            try {
              let transcriptAdvanced = true
              try {
                const transcriptFile = claudeMetrics.resolveJsonlPath(cliId)
                if (transcriptFile) {
                  const st = await fs.promises.stat(transcriptFile)
                  const next = { size: st.size, mtimeMs: st.mtimeMs }
                  transcriptAdvanced = pollerTranscriptStat
                    ? next.size !== pollerTranscriptStat.size || next.mtimeMs !== pollerTranscriptStat.mtimeMs
                    : true
                  pollerTranscriptStat = next
                }
              } catch (_) {
                // stat 失败（文件暂不可读）按推进处理，下次再试
                transcriptAdvanced = true
              }
              if (!transcriptAdvanced) {
                perfCount('claude-metrics.poll-transcript-idle')
                return
              }
              const metrics = await claudeMetrics.pollMetrics(cliId, s.cwd, s.model, true, {
                tokenSinceMs: pollStart,
              })
              if (!ownsClaudeRun(agentSessions, chatKey, runId)) return
              if (metrics) {
                const compactBoundarySampleAt = toNonNegativeMetricNumber(metrics.compactBoundarySampleAt)
                if ((metrics.compactBoundaryContextUsage || 0) > 0 && compactBoundarySampleAt > latestHandledCompactSampleAt) {
                  emitClaudeMetricsViaStore(s.event?.sender, {
                    source: 'context-snapshot',
                    scope: 'session-context',
                    providerSessionId: cliId,
                    contextUsage: metrics.compactBoundaryContextUsage,
                    contextWindow: metrics.compactBoundaryContextWindow || metrics.contextWindow,
                    contextSource: 'compact-boundary',
                    contextSampleAt: compactBoundarySampleAt,
                  }, sessionId, model || '')
                  latestHandledCompactSampleAt = compactBoundarySampleAt
                }
                liveSampleCounts.jsonlPollCount += 1
                if ((metrics.inputTokens || 0) > 0 || (metrics.outputTokens || 0) > 0 || (metrics.cacheReadTokens || 0) > 0 || (metrics.cacheCreationTokens || 0) > 0) liveSampleCounts.sawLiveTurnTokens = true
                // Phase 3：TurnStore — jsonl transcript 已经按 tokenSinceMs 隔离到当前 turn。
                // 若 SDK 中途没给 usage，也允许用真实 jsonl 样本驱动当前 turn 的状态栏增长。
                emitClaudeMetricsViaStore(s.event?.sender, {
                  source: 'jsonl-poll',
                  scope: 'turn-live',
                  providerSessionId: cliId,
                  inputTokens: metrics.inputTokens,
                  outputTokens: metrics.outputTokens,
                  cacheReadTokens: metrics.cacheReadTokens,
                  cacheCreationTokens: metrics.cacheCreationTokens,
                  contextUsage: metrics.contextUsage,
                  contextWindow: metrics.contextWindow,
                  contextSource: metrics.contextSource,
                  contextSampleAt: metrics.contextSampleAt,
                  durationMs: metrics.durationMs,
                  costUsd: metrics.costUsd,
                  allowTurnTokens: true,
                  rawUsage: metrics.rawUsage || null,
                }, sessionId, model || '', {
                  speedOutputPerSec: metrics.speedOutputPerSec,
                  gitBranch: metrics.gitBranch,
                  gitChanges: metrics.gitChanges,
                })
              }
            } finally {
              pollerInFlight = false
            }
          }, CLAUDE_METRICS_POLL_INTERVAL_MS)
          pollerRecord = { interval: pollInterval, startTime: pollStart, runId }
          metricsPollers.set(chatKey, pollerRecord)

          async function sendCompletedDoneIfReady(sender, donePayload, { force = false } = {}) {
            if (doneSent || sessionRun.abortRequested) return false
            if (!ownsClaudeRun(agentSessions, chatKey, runId)) return false
            if (!force && (backgroundTaskTracker.hasActiveTasks() || backgroundTaskTracker.isPostResultTurnInFlight())) {
              if (donePayload) backgroundTaskTracker.setPendingDonePayload(donePayload)
              return false
            }
            const finalPayload = donePayload || backgroundTaskTracker.takePendingDonePayload()
            if (!finalPayload) return false
            doneSent = true
            backgroundTaskTracker.clearPendingDonePayload()
            backgroundTaskTracker.clearPostTaskDrain()
            // 整次 run（含全部后台子代理及后台通知触发的汇总轮次）已真正收尾：
            // 此时才放行关闭 CLI stdin，既保住后台运行期权限/MCP 通道，又不泄漏子进程。
            try { endInputDeferral?.flush?.() } catch (_) {}
            console.log('[Claude] agent-done → filePath:', finalPayload.filePath || '(empty)')
            _agentRunDoneFilePath = finalPayload.filePath || ''
            try {
              const { buildAgentTurnTerminalEvent, TerminalKind } = await getAgentProtocol()
              if (!ownsClaudeRun(agentSessions, chatKey, runId)) return false
              safeSend(sender, CORE_CHANNELS.AGENT_EVENT, buildAgentTurnTerminalEvent({
                agent: 'claudeCode',
                chatKey: sessionId,
                cliSessionId: finalPayload.cliSessionId || '',
                filePath: finalPayload.filePath,
                terminalKind: TerminalKind[String(finalPayload.reason || 'completed').toUpperCase()] || TerminalKind.FAILED,
                hasAssistantOutput: true,
              }))
            } catch (_) { /* 新通道发送失败不影响旧通道 */ }
            if (!ownsClaudeRun(agentSessions, chatKey, runId)) return false
            clearCurrentTurn(chatKey)
            pendingSessionMetaByChatKey.delete(chatKey)
            safeSend(sender, CLAUDE_CHANNELS.AGENT_DONE, finalPayload)
            releaseClaudeRun(chatKey, runId)
            // done 已送达但子进程仍驻留（等待后台收尾事件）。登记为 parked，
            // 由 reaper 在闲置超时后关闭，避免 watcher/内存随会话数累积。
            parkedQueries.park(chatKey, {
              query: q,
              abortController,
              tracker: backgroundTaskTracker,
              runId,
            })
            return true
          }

          for await (const msg of q) {
            if (!ownsClaudeRun(agentSessions, chatKey, runId) || sessionRun.abortRequested) break
            const sender = getOwnedSender()
            gotAnyMessage = true
            backgroundTaskTracker.updateFromSdkMessage(msg)
            if (resultReceived && !doneSent && isClaudePostResultMainTurnStart(msg)) {
              backgroundTaskTracker.markPostResultTurnStarted()
            }
            const incomingCliSessionId = getClaudeSdkSessionId(msg)
            const identity = validateClaudeSessionIdentity({
              expectedSessionId: resumedSessionId || '',
              currentSessionId: cliSessionIds.get(chatKey) || '',
              incomingSessionId: incomingCliSessionId,
            })
            if (!identity.ok) {
              try { abortController.abort() } catch (_) {}
              throw new Error(identity.error)
            }
            // 尽早注册 cliSessionId，并通知渲染进程用于精确匹配 pending chat
            if (incomingCliSessionId && !cliSessionIds.has(chatKey)) {
                const pendingMeta = pendingSessionMetaByChatKey.get(chatKey)
                if (pendingMeta) {
                  const saved = await writeClaudeSessionMeta(resolvedCwd, incomingCliSessionId, pendingMeta, { chatKey })
                  if (!saved?.ok) throw new Error(saved?.error || 'Unable to bind Claude session')
                }
                cliSessionIds.set(chatKey, incomingCliSessionId)
                safeSend(sender, CLAUDE_CHANNELS.AGENT_EARLY_CLI_SESSION, { sessionId, cliSessionId: incomingCliSessionId })
            }
            // Claude Code 2.1.214 may emit a zero-turn result while reconciling
            // a stopped background task before it processes the current input.
            // 该 result 不下发渲染，但 SDK 内部 firstResultReceived 已置真：
            // 记 sawAnySdkResult，之后禁止对本查询 streamInput()（否则 SDK 会在
            // 写入输入后立即 endInput() 关闭 stdin，权限问答通道断裂，弹窗失效）。
            if (isClaudeBackgroundCleanupResult(msg)) {
              sessionRun.sawAnySdkResult = true
              if (resultReceived) {
                backgroundTaskTracker.markTurnResultSettled()
                if (!doneSent && !backgroundTaskTracker.hasActiveTasks() && backgroundTaskTracker.hasPendingDonePayload()) {
                  backgroundTaskTracker.schedulePostTaskDrain(() => {
                    void sendCompletedDoneIfReady(getOwnedSender(), null, { force: true })
                  })
                }
              }
              continue
            }
            const compactBoundaryMetrics = extractClaudeCompactBoundaryMetricsFromSdkMessage(msg, model || '')
            if (compactBoundaryMetrics) {
              emitClaudeMetricsViaStore(sender, {
                source: 'context-snapshot',
                scope: 'session-context',
                providerSessionId: cliSessionIds.get(chatKey) || '',
                ...compactBoundaryMetrics,
              }, sessionId, model || '')
              latestHandledCompactSampleAt = Math.max(
                latestHandledCompactSampleAt,
                toNonNegativeMetricNumber(compactBoundaryMetrics.contextSampleAt),
              )
            }
            const liveUsageMetrics = extractClaudeLiveUsageMetricsFromSdkMessage(msg, model || '')
            if (liveUsageMetrics) {
              const liveUsageSnapshot = sdkUsageAccumulator.add(liveUsageMetrics)
              liveSampleCounts.sdkLiveCount += 1
              if ((liveUsageSnapshot.inputTokens || 0) > 0 || (liveUsageSnapshot.outputTokens || 0) > 0 || (liveUsageSnapshot.cacheReadTokens || 0) > 0 || (liveUsageSnapshot.cacheCreationTokens || 0) > 0) liveSampleCounts.sawLiveTurnTokens = true
              // Phase 3：TurnStore — sdk-live 更新 live snapshot
              emitClaudeMetricsViaStore(sender, {
                source: 'sdk-live',
                scope: 'turn-live',
                providerSessionId: cliSessionIds.get(chatKey) || '',
                ...liveUsageSnapshot,
                durationMs: Math.max(0, Date.now() - pollStart),
                rawUsage: msg?.message?.usage || null,
              }, sessionId, model || '')
            }
            if (msg.type === 'assistant' && Array.isArray(msg.message?.content)) {
              for (const block of msg.message.content) {
                if (block.type === 'tool_use') {
                  const n = (block.name || '').toLowerCase()
                  const isWrite = n === 'write_file' || n === 'create_file' || n === 'write'
                  const isEdit = n === 'str_replace_based_edit' || n === 'edit_file' || n === 'edit' || n === 'str_replace'
                  const needsOldContent = isWrite || (
                    isEdit
                    && !block.input?.old_string
                    && !block.input?.old_str
                    && !block.input?.old_content
                  )
                  if (needsOldContent && block.input && typeof block.input === 'object') {
                    const fp = block.input.file_path || block.input.path || ''
                    if (fp) {
                      const absFp = path.isAbsolute(fp) ? fp : path.resolve(resolvedCwd, fp)
                      block.input._oldContent = await readClaudeToolOldContentAsync(absFp)
                    }
                  }
                }
              }
              if (!ownsClaudeRun(agentSessions, chatKey, runId)) break
            }
            // Phase 4：对 result 消息，先 finalize TurnStore 再发送，确保前端收到 TurnStore snapshot
            if (msg.type === 'result') {
              const resultError = getClaudeResultError(msg)
              resultErrorInfo = null
              if (resultError) {
                const publicError = resultError.kind === 'max-turns'
                  ? ''
                  : (maskSecret(resultError.errors.join('; '), apiKey).slice(0, 1200) || resultError.subtype)
                resultErrorInfo = {
                  kind: resultError.kind,
                  subtype: resultError.subtype,
                  numTurns: resultError.numTurns,
                  message: resultError.kind === 'max-turns'
                    ? lt('maxSteps')
                    : lt('send.failed', { error: publicError }),
                }
                // 不记录 errors 原文：上游可能回显鉴权信息；状态字段足以事后定位。
                logRunLifecycleEvent('claude:result-error', {
                  chatKey, runId,
                  subtype: resultError.subtype,
                  kind: resultError.kind,
                  numTurns: resultError.numTurns,
                  errorCount: resultError.errors.length,
                })
              }
              resultReceived = true
              sessionRun.resultReceived = true
              // 与 SDK 的 firstResultReceived 对齐：见过任何 result 后本查询不再
              // 接受 streamInput（resultReceived 已强制 replace，此处显式同名语义）。
              sessionRun.sawAnySdkResult = true
              backgroundTaskTracker.markTurnResultSettled()
              // 注意：此处绝不能直接 endInputDeferral.flush() 关闭 CLI stdin！
              // 若本轮启动了后台子代理，CLI 子进程在首个 result 后仍继续执行后台子代理与
              // 后续汇总轮次，其 canUseTool 权限问答与进程内 SDK MCP 均依赖同一根 stdin；
              // stdin 关闭统一由 sendCompletedDoneIfReady（doneSent=true）与 finally 兜底执行。
              liveSampleCounts.sdkResultCount += 1
              const usage = msg.usage || {}
              const finalTurnMetrics = buildClaudeFinalTurnMetricsFromResultUsage(usage, model || msg.model || '')
              const completedAt = Date.now()
              const rawDurationMs = Number(msg.duration_ms)
              const resolvedDurationMs = Number.isFinite(rawDurationMs) && rawDurationMs > 0
                ? rawDurationMs
                : (Number(sessionRun.startedAt) > 0 ? Math.max(0, completedAt - Number(sessionRun.startedAt)) : undefined)
              const snapshot = emitClaudeMetricsViaStore(sender, {
                source: 'sdk-result',
                scope: 'turn-final',
                providerSessionId: msg.session_id || '',
                inputTokens: finalTurnMetrics.inputTokens,
                outputTokens: finalTurnMetrics.outputTokens,
                cacheReadTokens: finalTurnMetrics.cacheReadTokens,
                cacheCreationTokens: finalTurnMetrics.cacheCreationTokens,
                durationMs: resolvedDurationMs,
                completedAt,
                costUsd: msg.total_cost_usd || 0,
                rawUsage: usage || null,
              }, sessionId, model || '', {
                numTurns: msg.num_turns || 0,
              })
              if (snapshot) {
                if ((snapshot.inputTokens || 0) > 0 || (snapshot.outputTokens || 0) > 0 || (snapshot.cacheReadTokens || 0) > 0 || (snapshot.cacheCreationTokens || 0) > 0) liveSampleCounts.sawFinalTurnTokens = true
                msg._turnTokens = {
                  inputTokens: snapshot.inputTokens,
                  outputTokens: snapshot.outputTokens,
                  cacheReadTokens: snapshot.cacheReadTokens,
                  cacheCreationTokens: snapshot.cacheCreationTokens,
                  durationMs: snapshot.durationMs,
                  completedAt: snapshot.completedAt || snapshot.finalizedAt || completedAt,
                }
              }
            }
            // 权限控制流断裂检测：SDK 关闭权限流时会把该工具调用记为
            // "Tool permission request failed: AbortError: ... stream closed"。
            // 该 Query 的控制流此后不可恢复：取消挂起的交互请求，并在下一条消息强制重建查询。
            if (!sessionRun.controlStreamBroken && msg.type === 'user' && Array.isArray(msg.message?.content)) {
              const hitBrokenControlStream = msg.message.content.some((block) => {
                if (block?.type !== 'tool_result' || block.is_error !== true) return false
                const text = typeof block.content === 'string'
                  ? block.content
                  : (Array.isArray(block.content) ? block.content.map(item => item?.text || '').join('\n') : '')
                return /tool permission request failed/i.test(text) && /stream closed/i.test(text)
              })
              if (hitBrokenControlStream) {
                sessionRun.controlStreamBroken = true
                const cancelledCount = interactiveRequests.cancelRun(chatKey, runId)
                console.warn(`[Claude] 检测到权限控制流断裂（Stream closed），chatKey=${chatKey.slice(-8)}，已取消 ${cancelledCount} 个挂起交互请求；下一条消息将重建查询。`)
                logRunLifecycleEvent('claude:control-broken', { chatKey, runId, cancelledRequests: cancelledCount })
              }
            }
            // Claude Code 将上游 400 作为 synthetic assistant 消息发出，而非抛入 catch。
            // 只在已确认的 Kimi 400 错误路径只读扫描官方转录，给出可操作的兼容性提示；
            // 不改写转录，也不通过无 resume 的新查询制造无上下文分支。
            const outgoingMsg = await explainKimiServerMcpHistoryError(msg, {
              model,
              baseURL,
              transcriptPath: resumedTranscriptPath,
              notice: lt('claude.kimiServerMcpHistory'),
            })
            safeSend(sender,CLAUDE_CHANNELS.AGENT_MESSAGE, { sessionId, msg: outgoingMsg })
            if (
              resultReceived &&
              !doneSent &&
              msg.type !== 'result' &&
              !backgroundTaskTracker.hasActiveTasks() &&
              !backgroundTaskTracker.isPostResultTurnInFlight() &&
              backgroundTaskTracker.hasPendingDonePayload()
            ) {
              // 最后一个后台任务刚结束时，CLI 往往在数十毫秒内自动出队 <task-notification>
              // 开启主链汇总轮次：遇到明确的 session_state_changed=idle 立即收尾，否则走短窗口
              // 防抖等待是否有新主链轮次接棒，避免提前释放 run / 关闭 stdin 掐断汇总轮次。
              if (isClaudeSessionIdleStateMessage(msg)) {
                backgroundTaskTracker.clearPostTaskDrain()
                await sendCompletedDoneIfReady(sender, null, { force: true })
              } else {
                backgroundTaskTracker.schedulePostTaskDrain(() => {
                  void sendCompletedDoneIfReady(getOwnedSender(), null, { force: true })
                })
              }
            }
            if (msg.type === 'result') {
              if (incomingCliSessionId) {
                sessionModels.set(chatKey, model)
                const pendingMeta = pendingSessionMetaByChatKey.get(chatKey)
                if (pendingMeta) {
                  const saved = await writeClaudeSessionMeta(resolvedCwd, incomingCliSessionId, pendingMeta, { chatKey })
                  if (!saved?.ok) throw new Error(saved?.error || 'Unable to persist Claude session runtime')
                }
              }
              // Phase 4：emitClaudeMetricsViaStore 已在 safeSend 前调用（TurnStore 已 finalize）
              const sessionCwd = getOwnedSession()?.cwd || resolvedCwd
              const donePayload = buildClaudeAgentDonePayload({
                sessionId,
                cliSessionId: incomingCliSessionId || cliSessionIds.get(chatKey) || '',
                cwd: sessionCwd,
                reason: resultErrorInfo ? 'failed' : 'completed',
                errorInfo: resultErrorInfo,
              })
              // SDK 的后台 Agent 会在主 turn result 之后继续发 task_notification。
              // 还有后台 task 时不能立刻 done，否则 renderer 会解锁输入且后续通知无人消费。
              await sendCompletedDoneIfReady(sender, donePayload)
            }
          }
          backgroundTaskTracker.clearPostTaskDrain()
          if (resultReceived && !doneSent && !sessionRun.abortRequested && backgroundTaskTracker.hasPendingDonePayload()) {
            const sender = getOwnedSender()
            await sendCompletedDoneIfReady(sender, null, { force: true })
          }
        } // end runQuery

        try {
          await runQuery(resumedSessionId)
        } catch (err) {
          exitCode = -1
          if (!ownsClaudeRun(agentSessions, chatKey, runId)) return
          if (sessionRun.abortRequested) return
          const sender = getOwnedSender()
          const errMsg = err?.message || String(err)
          // 取证：消息循环以异常结束（SDK/CLI 抛错）。errMsg 截断防日志爆炸。
          logRunLifecycleEvent('claude:run-error', { chatKey, runId, errMsg: errMsg.slice(0, 300) })
          if (err?.message?.includes('No conversation found') && resumedSessionId) {
            console.warn(`[Claude] resume 失败 (No conversation found)，chatKey=${chatKey.slice(-8)}，cliSessionId=${resumedSessionId}，已阻止无上下文分支`)
            safeSend(sender,CLAUDE_CHANNELS.AGENT_MESSAGE, {
              sessionId,
              msg: {
                type: 'system',
                subtype: 'error',
                message: { content: [{ type: 'text', text: `Claude SDK 异常：${errMsg}。为避免创建无上下文分支，本次未自动新建会话。` }] },
              },
            })
          } else if (errMsg.includes('maximum number of turns') || errMsg.includes('maxTurns')) {
            // maxTurns 是本次 query 的边界，保留原 UUID；新建无上下文会话不是恢复策略。
            sessionModels.delete(chatKey)
            safeSend(sender,CLAUDE_CHANNELS.AGENT_MESSAGE, {
              sessionId,
              msg: {
                type: 'system',
                subtype: 'error',
                message: { content: [{ type: 'text', text: lt('maxSteps') }] },
              },
            })
          } else {
            safeSend(sender,CLAUDE_CHANNELS.AGENT_MESSAGE, {
              sessionId,
              msg: {
                type: 'system',
                subtype: 'error',
                message: { content: [{ type: 'text', text: `Claude SDK 异常：${errMsg}` }] },
              },
            })
          }
        } finally {
          clearTimeout(bootWatch)
          try { backgroundTaskTracker?.clearPostTaskDrain?.() } catch (_) {}
          // 兜底：未送达 done（abort/替换/异常）时放行 stdin，避免 CLI 挂起。
          try { endInputDeferral?.flush?.() } catch (_) {}
          // 取证：run-end 汇总（reason/exitCode/悬挂工具调用/时长）——
          // "无声断流"事后判断的唯一权威记录。
          let endReason = resultErrorInfo ? 'failed' : (resultReceived ? 'completed' : 'unknown')
          let endDanglingToolUse = false
          // 消息循环已结束（子进程退出/被回收）：同步移除 parked 登记，避免重复 close
          parkedQueries.untrack(chatKey, runId)
          // 停止 metrics 轮询器
          const poller = metricsPollers.get(chatKey)
          if (poller?.runId === runId) {
            clearInterval(poller.interval)
            metricsPollers.delete(chatKey)
          }
          // Phase 3：清理 TurnStore current turn
          const s = getOwnedSession()
          let fallbackDonePayload = null
          let fallbackDoneSender = null
          if (s) clearCurrentTurn(chatKey)
          if (!doneSent && s) {
            const fallbackCliSessionId = cliSessionIds.get(chatKey) || ''
            let finalCliSessionId = fallbackCliSessionId
            let sessionFileIntegrity = null
            if (finalCliSessionId && (s.cwd || resolvedCwd)) {
              const jsonlPath = path.join(getClaudeProjectsRootDir(s.cwd || resolvedCwd), `${finalCliSessionId}.jsonl`)
              sessionFileIntegrity = analyzeClaudeJsonlFileIntegrity(jsonlPath)
            }
            const doneReason = s.abortRequested
              ? 'aborted'
              : finalizeClaudeDoneReason({
                  resultReceived,
                  exitCode,
                  fallbackReason: exitCode === 0 ? 'interrupted' : 'failed',
                  sessionFileIntegrity,
                })
            endReason = doneReason
            endDanglingToolUse = Boolean(sessionFileIntegrity?.hasDanglingToolUse)
            fallbackDonePayload = buildClaudeAgentDonePayload({
              sessionId,
              cliSessionId: finalCliSessionId,
              cwd: s.cwd || resolvedCwd,
              reason: doneReason,
            })
            fallbackDoneSender = s.event?.sender || event.sender
            doneSent = true
            _agentRunDoneFilePath = fallbackDonePayload.filePath || ''  // PR 2：fallback 路径也捕获 filePath
          }
          // PR 2：双发 agent.run.done（finally 统一发送，abort/success/failure 全部覆盖）
          // agent.turn.terminal 在 result 到达时已发，此处是 run 收尾事件。
          // filePath 从 result/fallback 的 donePayload 捕获，abort 交给 finally 统一发。
          const canEmitRunDone = ownsClaudeRun(agentSessions, chatKey, runId) ||
            (doneSent && !agentSessions.has(chatKey))
          let runDoneEvent = null
          if (canEmitRunDone) {
            try {
              const { buildAgentRunDoneEvent } = await getAgentProtocol()
              runDoneEvent = buildAgentRunDoneEvent({
                agent: 'claudeCode',
                chatKey: sessionId,
                cliSessionId: cliSessionIds.get(chatKey) || '',
                filePath: _agentRunDoneFilePath,
              })
            } catch (_) { /* 新通道发送失败不影响旧通道 */ }
          }
          const releasedOwnedRun = releaseClaudeRun(chatKey, runId)
          if (releasedOwnedRun) {
            pendingSessionMetaByChatKey.delete(chatKey)
          }
          if (fallbackDonePayload && releasedOwnedRun) {
            safeSend(fallbackDoneSender, CLAUDE_CHANNELS.AGENT_DONE, fallbackDonePayload)
          }
          if (runDoneEvent && (releasedOwnedRun || (doneSent && !agentSessions.has(chatKey)))) {
            safeSend(event.sender, CORE_CHANNELS.AGENT_EVENT, runDoneEvent)
          }
          resolve(exitCode)
          // 异常黑匣子：仅当本 run 异常结束或 stderr 含致命特征时才落盘
          const isAbnormalRun = endReason === 'interrupted' ||
            endReason === 'failed' ||
            Boolean(sessionRun.controlStreamBroken) ||
            endDanglingToolUse ||
            (typeof exitCode === 'number' && exitCode !== 0 && !sessionRun.abortRequested)
          if (sessionRun.stderrTail) {
            logRunLifecycleEvent('claude:stderr-tail', {
              chatKey, runId,
              abnormal: isAbnormalRun,
              chars: sessionRun.stderrTail.length,
              chunks: sessionRun.stderrChunks || 0,
              tail: sessionRun.stderrTail.slice(-1500),
            })
          }
          logRunLifecycleEvent('claude:run-end', {
            chatKey, runId,
            reason: endReason,
            exitCode,
            resultReceived,
            sawAnySdkResult: sessionRun.sawAnySdkResult || false,
            abortRequested: sessionRun.abortRequested || false,
            controlStreamBroken: sessionRun.controlStreamBroken || false,
            endInputDeferralInstalled: endInputDeferral?.installed === true,
            endInputDeferredEarly: sessionRun.endInputDeferredEarly === true,
            endInputFlushed: endInputDeferral?.flushed?.() === true,
            danglingToolUse: endDanglingToolUse,
            durationMs: Date.now() - runStartedAt,
          })
        }
      })()
    })
  }

  ipcMain.handle(CLAUDE_CHANNELS.AGENT_QUERY, handleClaudeAgentQuery)

  // —— 会话编排（P0）接线 ——
  // 程序化发送入口：编排核心（MCP orchestrate_send 工具）不经过渲染进程输入框，
  // 复用 AGENT_QUERY 全链路。合成 event 仅含 sender——handler 内部对 event 的全部
  // 使用都是 event.sender / 整体赋值给 sessionRun.event，目标项目窗口的 webContents
  // 完全满足；无存活窗口时 sender 为 undefined，safeSend 静默丢弃，transcript 仍落盘。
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
  ipcMain.handle(CLAUDE_CHANNELS.ORCHESTRATE_ACTIVE_PROJECT, (event, { cwd } = {}) => {
    return orchestratorSenderRouter.noteProjectSender(cwd, event.sender)
  })

  // 本地图片文件 → SDK dataUrl 形状（编排 image_paths 附件，beta.36）。
  // 扩展名推媒体类型；读失败返回 null 由调用方落日志跳过（不中断派发）。
  function loadLocalImageAsDataUrl(filePath) {
    try {
      const p = String(filePath || '')
      if (!p) return null
      const buf = fs.readFileSync(p)
      if (!buf || !buf.length) return null
      const ext = path.extname(p).toLowerCase()
      const mediaType = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }[ext] || 'image/png'
      return { dataUrl: `data:${mediaType};base64,${buf.toString('base64')}`, mediaType }
    } catch (_) {
      return null
    }
  }

  async function runClaudeAgentQueryProgrammatic(payload) {
    const sender = getPreferredOrchestratorSender(payload?.cwd)
    // beta.36 图片附件：编排 send 的 image_paths（本地绝对路径）转 SDK 的
    // dataUrl 形状（与 UI 粘贴图片同链路，buildContent 直接消费）。
    // 存在性已在编排层校验，此处读失败（权限/竞态删除）跳过并落日志。
    const images = Array.isArray(payload?.images) ? [...payload.images] : []
    if (Array.isArray(payload?.imagePaths) && payload.imagePaths.length) {
      for (const imgPath of payload.imagePaths) {
        const conv = loadLocalImageAsDataUrl(imgPath)
        if (conv) images.push(conv)
        else logRunLifecycleEvent('claude:orchestrate-image-load-failed', { path: String(imgPath).slice(0, 260) })
      }
    }
    // 预激活：目标会话若从未在本窗口打开过，渲染端没有对应 chat 对象，后续流式
    // 消息会被丢弃。先发 ORCHESTRATE_ENSURE_SESSION（webContents.send 保序，
    // 渲染端同步物化 chat 后，后面的 AGENT_MESSAGE 才会到达）。
    if (sender && payload?.sessionId) {
      const target = payload._orchestration?.target || {}
      safeSend(sender, CLAUDE_CHANNELS.ORCHESTRATE_ENSURE_SESSION, {
        cwd: payload.cwd || '',
        chatKey: payload.sessionId,
        cliSessionId: target.cliSessionId || '',
        filePath: target.filePath || '',
        title: target.title || '',
        ...(payload.model ? { model: String(payload.model).trim() } : {}),
        ...(payload.effort ? { effort: String(payload.effort).trim() } : {}),
        ...(payload.modelTier ? { modelTier: String(payload.modelTier).trim() } : {}),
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
    // 渲染端输入框发送时会在本地把用户消息 push 进目标会话消息列表；程序化注入
    // 走不到那条路，这里补一条带 _orchestrated 标记的 user 消息，让目标会话 UI
    // 实时显示"来自指挥的指令"（渲染端仅对带标记的 user 文本渲染气泡，
    // 不影响 tool_result 流）。
    if (sender && payload?.sessionId && payload?.prompt) {
      const orchestrationFields = orchestrator.buildOrchestrationUserMessageFields(payload)
      safeSend(sender, CLAUDE_CHANNELS.AGENT_MESSAGE, {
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
    return handleClaudeAgentQuery({ sender }, { ...payload, images, imagePaths: undefined })
  }

  function getClaudeOrchestrationRuntimeState(chatKey) {
    const s = agentSessions.get(chatKey)
    if (!s) return null
    return {
      running: true,
      runId: s.runId,
      resultReceived: Boolean(s.resultReceived),
      aborted: Boolean(s.abortRequested),
      model: s.model || '',
      effort: s.effort || '',
    }
  }

  // beta.43 运行态对账：渲染端查询当前运行中的 run 列表（agentSessions 为权威，
  // run 结束 releaseClaudeRun 即除名，不会滞留误报）。对齐 codex 侧
  // listActiveCodexRuns / CODEX_CHANNELS.AGENT_ACTIVE_RUNS，供渲染端在扫描重建、
  // 项目重开、启动恢复后重新点亮侧栏"运行中"指示。
  function listActiveClaudeRuns(sessions = agentSessions) {
    const active = []
    for (const [chatKey, s] of sessions.entries()) {
      if (!chatKey || !s) continue
      active.push({
        chatKey,
        runId: s.runId || '',
        startedAt: Number(s.startedAt) || Date.now(),
        model: s.model || '',
      })
    }
    return active
  }

  ipcMain.handle(CLAUDE_CHANNELS.AGENT_ACTIVE_RUNS, () => listActiveClaudeRuns())

  async function claimClaudeSessionForOrchestration(chatKey, cliSessionId, filePath) {
    try {
      const sessionDb = await getDb({ userDataDir: getMindCraftUserDataDir() })
      return claimScannedProviderBinding(sessionDb, {
        agent: 'claude',
        chatKey,
        cliSessionId,
        filePath,
      })
    } catch (err) {
      return { ok: false, error: err?.message || String(err) }
    }
  }

  // 1.5.0 编排模型与思考强度：零硬编码模型表，仅暴露当前激活渠道已声明的模型（不启动 CLI）。
  async function getClaudeOrchestrationModelCatalog() {
    if (!claudeProvidersStateShadow) await readClaudeProviders().catch(() => null)
    const runtime = resolveEffectiveRuntimeConfig()
    const declared = []
    const pushUnique = (val) => {
      const id = String(val || '').trim()
      if (id && !declared.includes(id)) declared.push(id)
    }
    pushUnique(runtime.model)
    for (const item of Array.isArray(runtime.models) ? runtime.models : []) pushUnique(item)
    for (const tier of CLAUDE_TIER_KEYS) {
      if (runtime.tierModels?.[tier]) pushUnique(runtime.tierModels[tier])
    }
    const efforts = ['low', 'medium', 'high', 'xhigh', 'max']
    return {
      defaultModel: String(runtime.model || '').trim(),
      models: declared.map(id => ({ id, efforts })),
      efforts,
      tierModels: runtime.tierModels || {},
    }
  }

  async function getClaudeOrchestrationSessionPreference(chatKey, meta = null) {
    const key = String(chatKey || '').trim()
    const active = key ? agentSessions.get(key) : null
    if (active && (active.model || active.effort)) {
      return {
        ...(active.model ? { model: active.model } : {}),
        ...(active.effort ? { effort: active.effort } : {}),
      }
    }
    const pending = key ? pendingSessionMetaByChatKey.get(key) : null
    if (pending && (pending.model || pending.effort || pending.modelTier)) {
      return compactClaudeSessionMeta(pending)
    }
    const filePath = String(meta?.filePath || '').trim()
    const cliSessionId = String(meta?.cliSessionId || (key ? cliSessionIds.get(key) : '') || '').trim()
    try {
      const db = await getDb({ userDataDir: (sessionRegistryOptionsForTest?.userDataDir || getMindCraftUserDataDir()) })
      if (db) {
        const rec = (key ? getSession(db, key, { registryFallback: false }) : null)
          || ((cliSessionId || filePath) ? findByProviderScan(db, 'claude', { cliSessionId, filePath }) : null)
        if (rec) {
          const compacted = compactClaudeSessionMeta(rec.runtime || {})
          return (compacted.model || compacted.effort || compacted.modelTier) ? compacted : null
        }
      }
    } catch (_) {}
    if (!filePath && !cliSessionId) return null
    const registryRecord = findSessionRecordByProvider({
      agent: 'claude',
      ...(cliSessionId ? { cliSessionId } : {}),
      ...(filePath ? { filePath } : {}),
    }, sessionRegistryOptionsForTest || {})
    const registryMeta = compactClaudeSessionMeta(registryRecord?.runtime || {})
    if (registryMeta.model || registryMeta.effort || registryMeta.modelTier) return registryMeta
    const metaPath = (filePath && filePath.toLowerCase().endsWith('.jsonl'))
      ? filePath.replace(/\.jsonl$/i, '.meta.json')
      : getClaudeSessionMetaPath(meta?.cwd || '', cliSessionId)
    const legacyMeta = readLegacyClaudeMetaFile(metaPath)
    return (legacyMeta.model || legacyMeta.effort || legacyMeta.modelTier) ? legacyMeta : null
  }

  orchestrator.setSdkLoader(loadClaudeAgentSdk)
  orchestrator.initOrchestrator({
    listProjectSessions: (cwd) => scanCliSessionsForProject(cwd),
    runProgrammaticQuery: runClaudeAgentQueryProgrammatic,
    getRuntimeState: getClaudeOrchestrationRuntimeState,
    getModelCatalog: getClaudeOrchestrationModelCatalog,
    getSessionPreference: getClaudeOrchestrationSessionPreference,
    claimSession: claimClaudeSessionForOrchestration,
    abortSession: (chatKey) => abortClaudeSession(chatKey, 'orchestration'),
    // beta.44 orchestrate_delete_session：与 DELETE_SESSION_FILE IPC 同链路
    // （transcript + SQLite 记录 + 驻留/运行中 run 回收）
    deleteSessionArtifacts: deleteClaudeSessionWithCleanup,
    log: (event, data) => logRunLifecycleEvent(event, data),
    // beta.35 运行中插队预检：编排层 when_busy:"interrupt" 先看目标 run 能否
    // 安全走 streamInput（并入当前轮）。用 run 自身的 runtime 值比对（编排
    // payload 不携带 model/baseURL/apiKey，runtimeChanged 恒 false；若用户
    // 恰在此刻切换运行时配置，实际派发会走 replace 以新查询送达，指令不丢）。
    peekRunRouting: (chatKey) => {
      const s = agentSessions.get(chatKey)
      if (!s) return { action: 'idle' }
      return resolveClaudeRunRouting(s, { model: s.model || '', baseURL: s.baseURL || '', apiKey: s.apiKey || '' })
    },
  })

  function abortClaudeSession(sessionId, source = 'user') {
    const chatKey = sessionId
    const s = agentSessions.get(chatKey)
    if (s && !s.abortRequested) {
      logRunLifecycleEvent('claude:run-abort', { chatKey, runId: s.runId, source })
      s.abortRequested = true
      interactiveRequests.cancelRun(chatKey, s.runId)
      try { s.abortController?.abort?.() } catch (_) {}
      try { s.query?.close?.() } catch (_) {}
      return true
    }
    return false
  }

  ipcMain.handle(CLAUDE_CHANNELS.AGENT_ABORT, (_, sessionId) => {
    abortClaudeSession(sessionId, 'user')
  })

  // 运行时更新 runMode（用户在运行中途切换模式时生效）
  ipcMain.handle(CLAUDE_CHANNELS.AGENT_UPDATE_RUNMODE, async (_, { sessionId, runMode }) => {
    const chatKey = sessionId
    const s = agentSessions.get(chatKey)
    if (!s) return { ok: true, active: false }
    const normalizedMode = normalizeClaudeRunMode(runMode)
    s.runMode = normalizedMode
    if (!s.resultReceived && s.query?.setPermissionMode) {
      try {
        await s.query.setPermissionMode(
          resolveClaudePermissionMode(normalizedMode, { permissionPolicy: readPermissionPolicy() }),
        )
      } catch (err) {
        logRunLifecycleEvent('claude:set-permission-mode-failed', {
          chatKey,
          runId: s.runId,
          runMode: normalizedMode,
          error: String(err?.message || err).slice(0, 200),
        })
      }
    }
    return { ok: true, active: true }
  })

  /**
   * CLI 会话 UUID → 应用生成的会话键（chatKey）。渲染端按会话键找会话（claudeCode/index.vue 的
   * findClaudeTabBySessionId 用 `c.sessionId === data.sessionId` 严格匹配），而查询 Metrics 的 IPC 入参
   * 只有 cliSessionId。映射取自渲染端登记的 chatKey → cliSessionId（REGISTER_CLI_SESSIONS：启动恢复、
   * 扫描出新会话、切换渠道时都会登记）。没有登记过的返回空串，调用方沿用 cliSessionId。
   * 同一个 CLI 会话被多个会话键登记时，正在运行的那个是当前所有者，否则取先登记的。
   */
  function findClaudeChatKeyByCliSessionId(cliSessionId) {
    if (!cliSessionId) return ''
    let first = ''
    for (const [chatKey, cliId] of cliSessionIds.entries()) {
      if (cliId !== cliSessionId) continue
      if (agentSessions.has(chatKey)) return chatKey
      if (!first) first = chatKey
    }
    return first
  }

  // 主动查询会话 metrics（用于切换 tab 时恢复历史数据）
  ipcMain.handle(CLAUDE_CHANNELS.AGENT_QUERY_METRICS, async (event, { cliSessionId, model, forceGitRefresh = false }) => {
    const stop = perfStartIpc(CLAUDE_CHANNELS.AGENT_QUERY_METRICS)
    if (!cliSessionId) { stop(); return null }

    // 1. 解析 JSONL 路径（sessionJsonlCache 已缓存，第二次起 0ms）
    const jsonlPath = claudeMetrics.resolveJsonlPath(cliSessionId)

    // 2. 查 aggregate cache
    const cached = jsonlPath && claudeMetrics.getCachedClaudeAggregate(jsonlPath)
    if (cached) {
      // ── 热路径：cache hit → 直接返回 ──
      const metricsCwd = cached.cwd || claudeMetrics.getLatestSessionCwd?.(cliSessionId) || ''
      const gitInfo = metricsCwd ? await claudeMetrics.getGitInfo(metricsCwd, { forceRefresh: Boolean(forceGitRefresh) }) : null
      const result = {
        model: model || '',
        costUsd: cached.result.costUsd || 0,
        inputTokens: cached.result.inputTokens || 0,
        outputTokens: cached.result.outputTokens || 0,
        cacheReadTokens: cached.result.cacheReadTokens || 0,
        cacheCreationTokens: cached.result.cacheCreationTokens || 0,
        contextUsage: cached.result.contextUsage || 0,
        contextWindow: cached.result.contextWindow || 0,
        durationMs: cached.result.durationMs || 0,
        speedOutputPerSec: cached.result.speedOutputPerSec || 0,
        gitBranch: gitInfo?.branch || '',
        gitChanges: gitInfo?.changes || 0,
      }
      stop({ cacheHit: 1, hasMetrics: 1 })
      return result
    }

    // ── 冷路径：cache miss → 返回 null + 后台聚合 ──
    stop({ cacheHit: 0, backgroundAggregate: 1 })
    const promise = claudeMetrics.scheduleBackgroundClaudeAggregate(cliSessionId)
    if (promise && event.sender) {
      const sender = event.sender
      promise.then((aggResult) => {
        if (!aggResult || !sender || sender.isDestroyed()) return
        // 渲染端按应用生成的会话键找会话，这里不能填 CLI 会话 UUID（附录 K.5 第 9 条；E.7 第 1 项）。
        // 数值与热路径返回的字段相同，只是送达时用的键不同。
        safeSend(sender, CLAUDE_CHANNELS.AGENT_METRICS, {
          sessionId: findClaudeChatKeyByCliSessionId(cliSessionId) || cliSessionId,
          model: model || '',
          thinking: false,
          costUsd: aggResult.costUsd || 0,
          inputTokens: aggResult.inputTokens || 0,
          outputTokens: aggResult.outputTokens || 0,
          cacheReadTokens: aggResult.cacheReadTokens || 0,
          cacheCreationTokens: aggResult.cacheCreationTokens || 0,
          contextUsage: aggResult.contextUsage || 0,
          contextWindow: aggResult.contextWindow || 0,
          durationMs: aggResult.durationMs || 0,
          speedOutputPerSec: aggResult.speedOutputPerSec || 0,
          gitBranch: '',
          gitChanges: 0,
        })
      }).catch(() => {})
    }
    return null
  })

  ipcMain.handle(CLAUDE_CHANNELS.PERMISSION_RESPONSE, (event, { sessionId, requestId, allowed }) => {
    return interactiveRequests.respond({
      requestId,
      chatKey: sessionId,
      kind: 'permission',
      senderId: event.sender.id,
      value: allowed,
    })
  })

  ipcMain.handle(CLAUDE_CHANNELS.ASK_QUESTION_RESPONSE, (event, { sessionId, requestId, answers, cancelled }) => {
    return interactiveRequests.respond({
      requestId,
      chatKey: sessionId,
      kind: 'ask-question',
      senderId: event.sender.id,
      value: cancelled === true ? USER_DECLINED_ASK_QUESTION : answers,
    })
  })

  ipcMain.handle(CLAUDE_CHANNELS.PLAN_REVIEW_RESPONSE, (event, { sessionId, requestId, action }) => {
    return interactiveRequests.respond({
      requestId,
      chatKey: sessionId,
      kind: 'plan-review',
      senderId: event.sender.id,
      value: action,
    })
  })

  ipcMain.handle(CLAUDE_CHANNELS.REGISTER_CLI_SESSIONS, async (_, map) => {
    let db = null
    try { db = await getDb({ userDataDir: getMindCraftUserDataDir() }) } catch (_) {}
    for (const [sid, cliId] of Object.entries(map || {})) {
      if (!cliId) continue
      const resolution = db ? resolveClaudeProviderBinding(db, sid) : null
      if (resolution && !resolution.ok) continue
      cliSessionIds.set(sid, resolution?.binding?.cliSessionId || cliId)
    }
  })

  // 扫描并注册当前项目下的所有 CLI 会话 ID
  ipcMain.handle(CLAUDE_CHANNELS.SCAN_CLI_SESSIONS, async (_, { cwd }) => {
    onWorkspaceOpened?.({ cwd, source: 'claude-project-scan' })
    const sessionIds = scanCliSessionIds(cwd)
    return sessionIds
  })

  ipcMain.handle(CLAUDE_CHANNELS.GET_LAST_COMPACT_SUMMARY, (_, sessionId) => {
    if (!sessionId) return null
    return compactSummaries.get(sessionId) || null
  })

  /** 仅 claude-list-slash-commands：与官方 CLI 一致只读 ~/.claude/settings.json，不读 provider、不回写 conf。 */
  function readSlashCommandsEnvFromUserSettingsFile() {
    const sj = readSystemSettingsJson()
    const env = sj && typeof sj.env === 'object' && sj.env ? sj.env : {}
    const fallbackModel = {
      haiku: null,
      sonnet: null,
      opus: null,
      fable: null,
    }
    const tierFromEnv = {
      haiku: String(env.ANTHROPIC_DEFAULT_HAIKU_MODEL || '').trim(),
      sonnet: String(env.ANTHROPIC_DEFAULT_SONNET_MODEL || '').trim(),
      opus: String(env.ANTHROPIC_DEFAULT_OPUS_MODEL || '').trim(),
      fable: String(env.ANTHROPIC_DEFAULT_FABLE_MODEL || '').trim(),
    }
    const apiKey = String(env.ANTHROPIC_AUTH_TOKEN || sj?.primaryApiKey || sj?.apiKey || '').trim()
    let baseURL = String(env.ANTHROPIC_BASE_URL || sj?.baseURL || sj?.apiBaseUrl || '').trim()
    const rawBaseURL = baseURL
    baseURL = toAnthropicRuntimeBaseUrl(baseURL)
    const baseURLRewritten = Boolean(
      rawBaseURL
      && baseURL
      && baseURL.replace(/\/+$/, '') !== rawBaseURL.replace(/\/+$/, ''),
    )
    // T198: sj.model 现为实际模型 ID（非 tier 名）；兼容旧格式（tier 名）通过反向匹配 env 分级模型
    let model = ''
    const sjModel = typeof sj?.model === 'string' ? sj.model.trim() : ''
    const sjModelLower = sjModel.toLowerCase()
    const isTierName = CLAUDE_TIER_KEYS.includes(sjModelLower) || sjModelLower === 'reasoning'
    if (isTierName) {
      // 旧格式：sj.model 是 tier 名 → 按 env 分级模型查找（旧 reasoning 归一为 sonnet）
      model = (tierFromEnv[sjModelLower === 'reasoning' ? 'sonnet' : sjModelLower] || '').trim()
    } else if (sjModel) {
      // 新格式（T198）：sj.model 是实际模型 ID → 直接使用
      model = sjModel
    }
    if (!model) model = String(sj?.defaultModel || '').trim()
    if (!model) model = (tierFromEnv.sonnet || fallbackModel.sonnet || '').trim()
    if (baseURL && !baseURL.endsWith('/')) baseURL += '/'
    const tierEnv = {}
    for (const k of ['ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL']) {
      if (env[k]) tierEnv[k] = env[k]
    }
    return { apiKey, baseURL, baseURLRewritten, model, tierEnv }
  }

  ipcMain.handle(CLAUDE_CHANNELS.LIST_SLASH_COMMANDS, async (_, { cwd, sessionId }) => {
    const chatKey = sessionId
    const { apiKey, baseURL, baseURLRewritten, model, tierEnv } = readSlashCommandsEnvFromUserSettingsFile()
    const resolvedCwd = path.resolve(cwd || process.cwd())
    const cacheKey = `${resolvedCwd}::${model}`
    const now = Date.now()
    const cached = slashCommandsCache.get(cacheKey)
    if (cached && (now - cached.ts) < 10 * 60 * 1000 && Array.isArray(cached.commands) && cached.commands.length) {
      return cached.commands
    }
    try {
      const active = sessionId ? agentSessions.get(chatKey) : null
      if (active && active.query && active.model === model && active.cwd === resolvedCwd) {
        const activeCommands = await active.query.supportedCommands()
        const normalizedActive = (activeCommands || []).map(c => ({
          name: c?.name || '',
          description: typeof c?.description === 'string' ? c.description : '',
        })).filter(c => c.name)
        if (normalizedActive.length) slashCommandsCache.set(cacheKey, { ts: now, commands: normalizedActive })
        return normalizedActive
      }
      const { query } = await loadClaudeAgentSdk()
      const systemClaudePath = await findSystemClaude()
      if (!systemClaudePath) return []
      const q = query({
        prompt: 'hi',
        options: {
          cwd: resolvedCwd,
          model,
          maxTurns: 1,
          permissionMode: 'default',
          settingSources: ['user'],
          ...(baseURLRewritten ? {
            settings: { env: { ANTHROPIC_BASE_URL: baseURL } },
          } : {}),
          skipWebFetchPreflight: true,
          systemPrompt: buildSystemPrompt(resolvedCwd),
          pathToClaudeCodeExecutable: systemClaudePath,
          persistSession: false,
          env: buildSystemClaudeEnv({
            PYTHONUTF8: '1',
            ...(apiKey ? { ANTHROPIC_AUTH_TOKEN: apiKey } : {}),
            ...(baseURL ? { ANTHROPIC_BASE_URL: baseURL } : {}),
            ...tierEnv,
            ...buildClaudeModelContextEnv(),
          }),
        },
      })
      let commands = []
      try {
        commands = await q.supportedCommands()
      } finally {
        try { q.close?.() } catch (_) {}
      }
      const normalized = (commands || []).map(c => ({
        name: c?.name || '',
        description: typeof c?.description === 'string' ? c.description : '',
      })).filter(c => c.name)

      // 额外扫描项目级 .claude/commands/ 目录（SDK settingSources:['user'] 不会自动读取项目级）
      const projectCommandsDir = path.join(resolvedCwd, '.claude', 'commands')
      const userCommandsDir = path.join(os.homedir(), '.claude', 'commands')
      const readCommandsFromDir = (baseDir, scope) => {
        try {
          if (!fs.existsSync(baseDir)) return []
          const entries = fs.readdirSync(baseDir, { withFileTypes: true })
          const rows = []
          const readFirstLine = (filePath) => {
            try {
              const content = fs.readFileSync(filePath, 'utf8')
              const fm = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
              if (fm) {
                for (const line of fm[1].split(/\r?\n/)) {
                  const idx = line.indexOf(':')
                  if (idx > 0 && line.slice(0, idx).trim().toLowerCase() === 'description') {
                    const v = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '')
                    if (v) return v.slice(0, 100)
                  }
                }
                for (const ln of fm[2].split(/\r?\n/)) {
                  const t = ln.trim()
                  if (!t || t.startsWith('#')) continue
                  return t.slice(0, 100)
                }
                return ''
              }
              for (const ln of content.split(/\r?\n/)) {
                const t = ln.trim()
                if (!t || t.startsWith('#')) continue
                return t.slice(0, 100)
              }
            } catch (_) {}
            return ''
          }
          for (const e of entries) {
            const full = path.join(baseDir, e.name)
            if (e.isFile() && e.name.toLowerCase().endsWith('.md')) {
              const cmdName = path.basename(e.name, path.extname(e.name))
              rows.push({
                name: cmdName,
                description: readFirstLine(full) || `自定义命令（${scope}）`,
              })
            } else if (e.isDirectory()) {
              // 支持子目录命令（如 foo/bar.md -> /foo:bar）
              try {
                const subEntries = fs.readdirSync(full, { withFileTypes: true })
                for (const se of subEntries) {
                  if (se.isFile() && se.name.toLowerCase().endsWith('.md')) {
                    const subName = path.basename(se.name, path.extname(se.name))
                    rows.push({
                      name: `${e.name}:${subName}`,
                      description: readFirstLine(path.join(full, se.name)) || `自定义命令（${scope}）`,
                    })
                  }
                }
              } catch (_) {}
            }
          }
          return rows
        } catch (_) {
          return []
        }
      }

      // 合并本地 commands（用户级 + 项目级），已存在的不覆盖（SDK 优先）
      const localCommands = [
        ...readCommandsFromDir(userCommandsDir, '用户级'),
        ...readCommandsFromDir(projectCommandsDir, '项目级'),
      ]
      for (const lc of localCommands) {
        const cmdName = (lc.name || '').trim()
        if (!cmdName) continue
        if (!normalized.some(c => c.name === cmdName)) {
          normalized.push({ name: cmdName, description: lc.description || '本地命令' })
        }
      }

      if (normalized.length) slashCommandsCache.set(cacheKey, { ts: now, commands: normalized })
      return normalized
    } catch (e) {
      console.error('[claude-list-slash-commands]', e?.message || e)
      return []
    }
  })

  ipcMain.handle(CLAUDE_CHANNELS.LIST_LOCAL_SKILLS, async (_, { cwd }) => {
    const hasProjectCwd = !!String(cwd || '').trim()
    const result = {
      system: [],
      project: [],
      paths: {
        system: path.join(os.homedir(), '.claude', 'skills'),
        project: hasProjectCwd ? path.join(path.resolve(cwd), '.claude', 'skills') : '',
      },
    }

    function readSkillsFromDir(baseDir) {
      try {
        if (!fs.existsSync(baseDir)) return []
        const entries = fs.readdirSync(baseDir, { withFileTypes: true })
        const rows = []
        const pickSkillMarkdown = (dirPath) => {
          try {
            const files = fs.readdirSync(dirPath)
            const md = files.find(n => n.toLowerCase() === 'skill.md')
              || files.find(n => n.toLowerCase() === 'readme.md')
              || files.find(n => n.toLowerCase().endsWith('.md'))
            return md ? path.join(dirPath, md) : null
          } catch (_) {
            return null
          }
        }
        const readDesc = (filePath) => {
          let desc = ''
          try {
            const content = fs.readFileSync(filePath, 'utf8')
            const lines = content.split(/\r?\n/)
            for (const ln of lines) {
              const t = ln.trim()
              if (!t || t.startsWith('#')) continue
              desc = t.slice(0, 80)
              break
            }
          } catch (_) {}
          return desc
        }
        for (const e of entries) {
          const full = path.join(baseDir, e.name)
          if (e.isDirectory()) {
            const filePath = pickSkillMarkdown(full)
            if (!filePath) continue
            rows.push({
              name: e.name,
              path: full,
              description: readDesc(filePath),
            })
            continue
          }
          if (e.isFile() && e.name.toLowerCase().endsWith('.md')) {
            const skillName = path.basename(e.name, path.extname(e.name))
            rows.push({
              name: skillName,
              path: full,
              description: readDesc(full),
            })
          }
        }
        rows.sort((a, b) => a.name.localeCompare(b.name))
        return rows
      } catch (_) {
        return []
      }
    }

    result.system = readSkillsFromDir(result.paths.system)
    result.project = readSkillsFromDir(result.paths.project)
    return result
  })

  // ─── Skills 市场与管理 ──────────────────────────────────────────
  ipcMain.handle(CORE_CHANNELS.SKILLS_GET_CATALOG, async () => {
    const catalog = await fetchSkillsMarketplace()
    return { skills: catalog.skills || [], version: catalog.version }
  })

  ipcMain.handle(CORE_CHANNELS.SKILLS_GET_STATE, async (_, { cwd }) => {
    try {
      const catalog = await fetchSkillsMarketplace()

      const systemDir = path.join(os.homedir(), '.claude', 'skills')
      const projectDir = String(cwd || '').trim() ? path.join(path.resolve(cwd), '.claude', 'skills') : ''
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

      // 本地手动安装但不在地项目录中的 skill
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

      _skillsStateCache = { skills, version: catalog.version }
      return _skillsStateCache
    } catch (e) {
      console.error('[skills-get-state]', e?.message)
      return _skillsStateCache || { skills: [], version: '0' }
    }
  })

  // ─── Git 镜像 + 异步 clone（Skill 安装用）────────────────
  function getGitMirrorUrl() {
    try {
      const internal = internalConf.get('gitMirrorUrl', '')
      if (internal) return internal
      const s = readGlobalSettings()
      return s.gitMirrorUrl || ''
    } catch (_) { return '' }
  }

  async function resolveCatalogSkillSource(skillName) {
    const catalog = await fetchSkillsMarketplace()
    let item = (catalog.skills || []).find(s => s.name === skillName)
    if (!item) {
      const searchCatalog = await fetchSkillsMarketplace({ search: skillName, limit: 30 })
      item = (searchCatalog.skills || []).find(s => s.name === skillName)
    }
    if (!item?.gitUrl) throw new Error('该 skill 无可信安装源（GitHub URL）')
    return normalizeGithubSkillSource(item.gitUrl, item.subPath || '')
  }

  ipcMain.handle(CORE_CHANNELS.SKILLS_INSTALL, async (event, { skillName, scope, cwd, gitUrl, subPath }) => {
    try {
      const target = resolveSkillTargetDir({ agentName: 'claude', scope, cwd, skillName })
      const source = await resolveCatalogSkillSource(target.skillName)

      const sender = event.sender
      const tmpDir = safeTempDir('skill', target.skillName)
      try {
        await cloneSkillRepoWithFallback({ originalUrl: source.gitUrl, targetDir: tmpDir, sender, mirrorUrl: getGitMirrorUrl() })
        const sourceDir = resolveRelativeSourceDir(tmpDir, source.subPath)
        if (!fs.existsSync(sourceDir)) {
          return { ok: false, error: `源目录不存在: ${source.subPath || '/'}` }
        }
        copySkillDirAtomic(sourceDir, target.targetDir, target.skillName)
        fs.rmSync(tmpDir, { recursive: true, force: true })

        _skillsStateCache = null
        resetSkillsMarketplaceCache()
        slashCommandsCache.clear() // skill 安装后刷新 slash command 缓存
        return { ok: true, path: target.targetDir, scope: target.scope }
      } catch (e) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch (_) {}
        const msg = e?.stderr ? String(e.stderr).slice(0, 300) : (e?.message || String(e))
        if (msg.includes('command not found') || msg.includes('not recognized') || msg.includes('ENOENT')) {
          return { ok: false, error: '未检测到 git，请先安装 git 后再安装 Skill' }
        }
        return { ok: false, error: msg }
      }
    } catch (e) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  ipcMain.handle(CORE_CHANNELS.SKILLS_UNINSTALL, async (_, { skillName, scope, cwd }) => {
    try {
      const target = resolveSkillTargetDir({ agentName: 'claude', scope, cwd, skillName })

      if (fs.existsSync(target.targetDir)) {
        fs.rmSync(target.targetDir, { recursive: true, force: true })
      }
      _skillsStateCache = null
      slashCommandsCache.clear() // skill 卸载后刷新 slash command 缓存
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // ─── Skills 社区市场 ────────────────────────────────────────
  // 社区市场搜索已改为 renderer 直连 API，不再需要 IPC handler

  ipcMain.handle(CORE_CHANNELS.SKILLS_MARKET_INSTALL, async (event, { skillName, scope, cwd, gitUrl }) => {
    try {
      const target = resolveSkillTargetDir({ agentName: 'claude', scope, cwd, skillName })
      const source = await resolveCatalogSkillSource(target.skillName)

      // 克隆到临时目录，再复制到 skills 目录（支持镜像 + 进度 + 自动回退）
      const tmpDir = safeTempDir('skill-mkt', target.skillName)
      const sender = event.sender
      try {
        await cloneSkillRepoWithFallback({ originalUrl: source.gitUrl, targetDir: tmpDir, sender, mirrorUrl: getGitMirrorUrl() })

        // 查找 SKILL.md 所在的子目录路径（agent-skills-cli 的行为）
        const { findSkillMdSubPath } = await import('agent-skills-cli').catch(() => ({}))
        let sourceDir = tmpDir
        if (findSkillMdSubPath) {
          try {
            const subPath = findSkillMdSubPath(tmpDir)
            if (subPath) sourceDir = path.join(tmpDir, subPath)
          } catch (_) {}
        }
        // fallback：查找 SKILL.md
        if (sourceDir === tmpDir) {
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
          const found = walk(tmpDir, 0)
          if (found) sourceDir = found
        }

        copySkillDirAtomic(sourceDir, target.targetDir, target.skillName)
        fs.rmSync(tmpDir, { recursive: true, force: true })

        _skillsStateCache = null
        slashCommandsCache.clear() // 社区市场安装后刷新 slash command 缓存
        return { ok: true, path: target.targetDir, scope: target.scope }
      } catch (e) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch (_) {}
        throw e
      }
    } catch (e) {
      const msg = e?.message || String(e)
      if (msg.includes('command not found') || msg.includes('not recognized') || msg.includes('ENOENT') || msg.includes('git')) {
        return { ok: false, error: '未检测到 git，请先安装 git 后再安装 Skill' }
      }
      return { ok: false, error: msg }
    }
  })

  // ─── Memory 管理 ───────────────────────────────────────────────
  ipcMain.handle(CLAUDE_CHANNELS.MEMORY_LIST, (_, { cwd, scope }) => {
    try {
      if (scope === 'system') return claudeMemory.readSystemMemories()
      return claudeMemory.readAllMemories(cwd)
    } catch (e) {
      console.warn('[claude-memory-list]', e?.message)
      return []
    }
  })

  ipcMain.handle(CLAUDE_CHANNELS.MEMORY_READ, (_, { cwd, filename, scope }) => {
    try {
      if (scope === 'system') {
        const dir = claudeMemory.getSystemMemoryDir()
        const filePath = require('path').join(dir, filename.endsWith('.md') ? filename : `${filename}.md`)
        if (!fs.existsSync(filePath)) return null
        const content = fs.readFileSync(filePath, 'utf8')
        const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
        if (!match) return { filename, name: filename, description: '', type: 'user', body: content.trim() }
        const meta = {}
        for (const line of match[1].split(/\r?\n/)) {
          const idx = line.indexOf(':')
          if (idx > 0) meta[line.slice(0, idx).trim()] = line.slice(idx + 1).trim()
        }
        return { filename, name: meta.name || filename, description: meta.description || '', type: meta.type || 'user', body: match[2].trim() }
      }
      return claudeMemory.readMemoryFile(cwd, filename)
    } catch (e) {
      console.warn('[claude-memory-read]', e?.message)
      return null
    }
  })

  ipcMain.handle(CLAUDE_CHANNELS.MEMORY_WRITE, (_, { cwd, filename, name, description, type, body, scope }) => {
    try {
      if (scope === 'system') {
        const saved = claudeMemory.writeSystemMemoryFile(filename, { name, description, type, body })
        return { ok: true, filename: saved }
      }
      const saved = claudeMemory.writeMemoryFile(cwd, filename, { name, description, type, body })
      return { ok: true, filename: saved }
    } catch (e) {
      return { ok: false, message: e?.message || String(e) }
    }
  })

  ipcMain.handle(CLAUDE_CHANNELS.DELETE_MEMORY, (_, { cwd, filename, scope }) => {
    try {
      if (scope === 'system') {
        const deleted = claudeMemory.deleteSystemMemoryFile(filename)
        return { ok: deleted }
      }
      const deleted = claudeMemory.deleteMemoryFile(cwd, filename)
      return { ok: deleted }
    } catch (e) {
      return { ok: false, message: e?.message || String(e) }
    }
  })

  ipcMain.handle(CLAUDE_CHANNELS.MEMORY_GET_INJECT_MODE, () => {
    return readMemoryInjectMode()
  })

  ipcMain.handle(CLAUDE_CHANNELS.MEMORY_SET_INJECT_MODE, (_, mode) => {
    const valid = ['system', 'user', 'off']
    if (!valid.includes(mode)) return false
    try {
      internalConf.set('claudeMemoryInjectMode', mode)
      const sj = readSystemSettingsJson() || {}
      if (sj.memoryInjectMode !== undefined) {
        writeGlobalSettings(sj)
      }
      return true
    } catch (_) { return false }
  })
}

// setupClaudeHandlers 内的 resetAgentRuntime 是闭包，退出钩子（before-quit /
// 更新安装）需要模块级入口：Windows 上 Electron 退出不会自动回收 spawn 的
// 子进程，不在这里 abort 会把 claude CLI 及其 shell 孙进程留成孤儿常驻。
let _resetAgentRuntimeRef = null
function resetClaudeRuntime(reason) {
  try { _resetAgentRuntimeRef?.(reason) } catch (_) {}
}

module.exports = {
  setupClaudeHandlers,
  resetClaudeRuntime,
  getClaudeProviderStorage: () => _claudeProviderStorage,
  __test__: {
    analyzeClaudeJsonlFileIntegrity,
    buildClaudeAgentDonePayload,
    deleteClaudeSessionArtifacts,
    finalizeClaudeDoneReason,
    buildClaudeFinalTurnMetricsFromResultUsage,
    extractClaudeLiveUsageMetricsFromSdkMessage,
    extractClaudeCompactBoundaryMetricsFromSdkMessage,
    getClaudeSdkSessionId,
    mergeActiveClaudeScanSummary,
    getClaudeProjectsRootDir,
    readClaudeSessionMeta,
    readClaudeSessionMetaByFilePath,
    resolveClaudeDoneReasonFromError,
    validateClaudeSessionIdentity,
    scanCliSessionsForProject,
    buildClaudeHistoryTurnTokensFromEntry,
    setSessionRegistryOptionsForTest: (options) => {
      sessionRegistryOptionsForTest = options || null
      clearClaudeSessionScanCaches()
    },
    clearClaudeSessionScanCaches,
    writeClaudeSessionMeta,
    writeClaudeCodePanelStateAsync,
    readClaudeToolOldContentAsync,
    CLAUDE_TOOL_OLD_CONTENT_MAX_BYTES,
  },
}
