const fs = require('fs')
const path = require('path')
const os = require('os')
const { execFile } = require('child_process')
const { promisify } = require('util')
const execFileAsync = promisify(execFile)
const https = require('https')
const { perfStartIpc } = require('./shared/mainPerfProbe')
const { createFileDerivedCache, trackDedup } = require('./shared/localDerivedCache')
const {
  lineRanges,
  parseRange,
  rangeHas,
  rangeIsBlank,
  scanRangesBackwardSync,
  scanRangesForward,
  scanRangesBackward,
} = require('./shared/jsonlScan')
const {
  isRealUserTurnBoundary,
  isMetricRowRange,
  isTurnBoundaryCandidateRange,
  isAssistantUsageCandidateRange,
} = require('./claude/transcriptRows')

// ==================== JSONL 文件定位 ====================

const sessionJsonlCache = new Map() // cliSessionId -> filePath

function resolveJsonlPath(cliSessionId) {
  const stop = perfStartIpc('claude-metrics.resolveJsonlPath')
  if (sessionJsonlCache.has(cliSessionId)) {
    const cached = sessionJsonlCache.get(cliSessionId)
    if (cached && fs.existsSync(cached)) {
      stop({ cacheHit: 1 })
      return cached
    }
  }

  const claudeProjectsDir = path.join(os.homedir(), '.claude', 'projects')
  if (!fs.existsSync(claudeProjectsDir)) {
    stop({ cacheHit: 0, found: 0 })
    return null
  }

  const target = `${cliSessionId}.jsonl`

  let dirsScanned = 0
  // 递归扫描所有子目录
  function scanDir(dir) {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true })
      dirsScanned++
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          const found = scanDir(fullPath)
          if (found) return found
        } else if (entry.name === target) {
          return fullPath
        }
      }
    } catch (e) {
      console.log('[resolveJsonlPath] scanDir error:', e.message)
    }
    return null
  }

  const found = scanDir(claudeProjectsDir)
  if (found) {
    sessionJsonlCache.set(cliSessionId, found)
    stop({ cacheHit: 0, found: 1, dirsScanned })
    return found
  }

  try {
    const entries = fs.readdirSync(claudeProjectsDir, { withFileTypes: true })
    entries.forEach(e => console.log('  ', e.name, e.isDirectory() ? '[dir]' : '[file]'))
  } catch (_) {}

  stop({ cacheHit: 0, found: 0, dirsScanned })
  return null
}

// ==================== JSONL 指标解析 ====================
//
// 转录只读“尾部 + 新增字节”，永远不整份读入内存（设计与实测见 docs/token-metrics-contract.md §8）。
// 此前 readJsonlLines 整份 readFileSync + split('\n') 并把行数组常驻缓存：几百 MB 的长会话
// 每秒轮询都要重读一遍，V8 堆被撑到上限后主进程直接退出（所有会话同时断开）。
//
// 状态登记（CLAUDE.md "New caches require an owner, key, source of truth, invalidation…"）：
//   owner   claudeMetrics
//   key     转录文件路径；签名 = 文件大小 + mtimeMs
//   真值    官方转录文件（只追加）。文件变小、或大小不变但 mtime 变了 → 视为被截断/替换，整份丢弃重建
//   内容    每个文件一个小对象：已处理到的字节偏移、“本轮”累加器、几个文件级事实。不保存任何转录行
//   并发    同一文件同一时刻只跑一个扫描（trackDedup，不设超时）；后来者等它结束后再判断有没有
//           新增字节，保证同一份累加器不会被喂两次
//   失效    clearClaudeMetricsCaches()；文件消失时在下一次访问中移除
//   上限    最多 500 个文件，超过后整体清空（下次访问时从尾部重建）
//
// 为什么只看尾部就够（UI 语义不变，数字与整份解析逐项相同）：
//   - 状态栏 / 会话恢复要的是“本轮”——最后一条真实用户消息之后的那一段。从文件末尾往前找到
//     这条消息，只需要处理它之后的内容；之后的刷新只喂新增字节。
//   - 运行中的轮询带 tokenSinceMs（本次运行的起点时间）。assistant 行的时间戳随文件顺序单调
//     递增，本次运行的行一定都在“最后一条早于本次运行的 assistant 行”之后（留几秒余量）。
//   - 上下文占用的回退样本（compact_boundary / context_usage）是文件级的“最后一条”。本轮内
//     没有时最多向前回看 64 MB 找上一条，找不到按 0 处理（旧实现会一直找到文件开头）。

const CONTEXT_LOOKBACK_BYTES = 64 * 1024 * 1024
// 回放范围往前多留几秒：只需覆盖主进程与 CLI 之间的时钟抖动（这些行按时间过滤本来就不计入）
const RUN_REGION_MARGIN_MS = 5 * 1000
const CWD_TAIL_BYTES = 256 * 1024
const CWD_MAX_BYTES = 4 * 1024 * 1024
const SCAN_GUARD_ROUNDS = 8
// 状态条目数上限：超过后整体清空，下次访问时从尾部重建（每条只是一个小对象，这里只是兜底）
const TRANSCRIPT_STATE_LIMIT = 500
let transcriptStateLimit = TRANSCRIPT_STATE_LIMIT
let contextLookbackBytes = CONTEXT_LOOKBACK_BYTES
let cwdTailBytes = CWD_TAIL_BYTES
let cwdMaxBytes = CWD_MAX_BYTES

// 测试用：把分块调小，用小文件覆盖跨块的边界情况
let _scanChunkBytesForTest = null
const scanChunkOption = () => (_scanChunkBytesForTest ? { chunkBytes: _scanChunkBytesForTest } : {})

const _transcriptStates = new Map() // filePath -> { size, mtimeMs, offset, facts, tokenAcc, speedAcc }
const _transcriptScans = new Map() // filePath -> 进行中的扫描 Promise
const _runAccumulators = new Map() // filePath -> { sinceMs, offset, acc }（运行中轮询：tokenSinceMs 模式）
const _runScans = new Map() // filePath -> 进行中的运行区间扫描 Promise

// ==================== Aggregate Cache ====================
// 缓存“本轮指标 + 速度”的合并结果：filePath + mtimeMs + size 作为签名，文件没变时
// 切换标签页直接命中（T183 Phase 1: createFileDerivedCache）。git 状态不进入缓存（独立 30s TTL）。
const _claudeAggregateCache = createFileDerivedCache({
  signature: 'mtimeMs+size',
  clone: (v) => ({ result: { ...v.result }, cwd: v.cwd || '' }),
})
const _pendingClaudeAggregates = new Map() // filePath -> Promise

function getCachedClaudeAggregate(filePath) {
  if (!filePath) return null
  return _claudeAggregateCache.get(filePath)
}

async function computeAndCacheClaudeAggregate(cliSessionId) {
  const filePath = resolveJsonlPath(cliSessionId)
  if (!filePath) return null

  const tokenMetrics = await getTokenMetrics(cliSessionId)
  if (!tokenMetrics) return null
  const speedMetrics = await getSpeedMetrics(cliSessionId)
  const cwd = getLatestSessionCwd(cliSessionId)

  const result = {
    costUsd: tokenMetrics.costUsd || 0,
    inputTokens: tokenMetrics.inputTokens || 0,
    outputTokens: tokenMetrics.outputTokens || 0,
    cacheReadTokens: tokenMetrics.cacheReadTokens || 0,
    cacheCreationTokens: tokenMetrics.cacheCreationTokens || 0,
    contextUsage: tokenMetrics.contextUsage || 0,
    contextWindow: preferConfiguredContextWindow(tokenMetrics.contextWindow || 0),
    durationMs: tokenMetrics.durationMs || 0,
    speedOutputPerSec: speedMetrics?.outputTokensPerSec || 0,
  }

  try {
    _claudeAggregateCache.set(filePath, { cwd: cwd || '', result: { ...result } })
  } catch (_) {}

  return result
}

function scheduleBackgroundClaudeAggregate(cliSessionId) {
  const filePath = resolveJsonlPath(cliSessionId)
  if (!filePath) return null
  // F5 fix: return in-flight promise so callers can await, not just null
  if (_pendingClaudeAggregates.has(filePath)) return _pendingClaudeAggregates.get(filePath)

  const promise = (async () => {
    // yield to event loop before heavy work
    await new Promise(resolve => setImmediate(resolve))
    return computeAndCacheClaudeAggregate(cliSessionId)
  })()

  return trackDedup(_pendingClaudeAggregates, filePath, promise)
}

function clearClaudeMetricsCaches() {
  _claudeAggregateCache.clear()
  _transcriptStates.clear()
  _runAccumulators.clear()
  sessionJsonlCache.clear()
}

function toSafeTokenCount(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : 0
}

function parseClaudeTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    return Number.isNaN(parsed) ? null : parsed
  }
  return null
}

function getClaudeSystemContextUsageFromData(data) {
  const inputTokens = toSafeTokenCount(data?.input_tokens)
  const cacheReadTokens = toSafeTokenCount(data?.cache_read_input_tokens)
  const cacheCreationTokens = toSafeTokenCount(data?.cache_creation_input_tokens)
  return inputTokens + cacheReadTokens + cacheCreationTokens
}

function normalizeClaudeUsageForUi(usage, model) {
  // Phase 1：委托给统一 normalizer
  const { normalizeClaudeUsage } = require('./tokenMetrics/normalizer')
  return normalizeClaudeUsage(usage, model)
}

function getClaudeContextEstimateFromNormalizedUsage(normalized) {
  if (!normalized || typeof normalized !== 'object') return 0
  return toSafeTokenCount(normalized.inputTokens) +
    toSafeTokenCount(normalized.cacheReadTokens) +
    toSafeTokenCount(normalized.outputTokens)
}

function addNormalizedUsageToTotals(totals, normalized) {
  if (!totals || !normalized) return
  totals.inputTokens += toSafeTokenCount(normalized.inputTokens)
  totals.outputTokens += toSafeTokenCount(normalized.outputTokens)
  totals.cacheReadTokens += toSafeTokenCount(normalized.cacheReadTokens)
  totals.cacheCreationTokens += toSafeTokenCount(normalized.cacheCreationTokens)
}

function pickClaudeTurnDurationMs(turnStartTs, turnEndTs, fallbackDurationMs = null) {
  if (typeof turnStartTs === 'number' && typeof turnEndTs === 'number' && turnEndTs >= turnStartTs) {
    return turnEndTs - turnStartTs
  }
  return typeof fallbackDurationMs === 'number' && fallbackDurationMs > 0 ? fallbackDurationMs : null
}

function parseJsonLine(line) {
  try {
    return JSON.parse(line)
  } catch (_) {
    return null
  }
}

// ---------- 轮累加器：按“旧 → 新”推入转录行，随时可以取当前结果 ----------

/** 文件级事实：不随轮切换清零的几个量（最后一条带时间戳的用户消息、最后一条上下文样本）。 */
function createClaudeTurnFacts() {
  return {
    lastUserTimestamp: null,
    lastAssistantTimestamp: null,
    lastContextUsage: null,
    lastContextWindow: null,
    lastContextOrder: -1,
    lastContextSource: '',
    lastContextSampleAt: 0,
  }
}

function copyClaudeTurnFacts(facts) {
  return {
    lastUserTimestamp: facts.lastUserTimestamp,
    lastAssistantTimestamp: facts.lastAssistantTimestamp,
    lastContextUsage: facts.lastContextUsage,
    lastContextWindow: facts.lastContextWindow,
    lastContextOrder: facts.lastContextOrder,
    lastContextSource: facts.lastContextSource,
    lastContextSampleAt: facts.lastContextSampleAt,
  }
}

/**
 * token / 费用 / 时长 / 上下文占用的逐行累加器。
 *   latestTurnOnly（默认）：只统计最后一条真实用户消息之后的内容，遇到新的用户消息就清零重算
 *   tokenSinceMs：只统计时间戳不早于它的 assistant 行（运行中的轮询用）
 * 同一套逐行逻辑既服务于文件扫描（按字节范围读、只解析相关行），也服务于按行数组的入口。
 */
function createClaudeTokenAccumulator({ tokenSinceMs = null, latestTurnOnly = true, facts = createClaudeTurnFacts() } = {}) {
  const state = {
    order: -1,
    turnStartOrder: -1, // 本轮起点行的序号；-1 = 还没出现过用户消息（整份算一轮）
    totals: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
    lastTurnDurationMs: null,
    latestUsageContextUsage: 0,
    latestUsageContextWindow: 0,
    latestUsageContextOrder: -1,
    latestUsageContextSampleAt: 0,
    compactBoundaryContextUsage: 0,
    compactBoundaryContextWindow: 0,
    compactBoundarySampleAt: 0,
    lastInScopeTs: null, // 最后一条计入统计的请求的时间戳（没有则为 null）
  }

  function resetTurn() {
    state.totals.inputTokens = 0
    state.totals.outputTokens = 0
    state.totals.cacheReadTokens = 0
    state.totals.cacheCreationTokens = 0
    state.lastTurnDurationMs = null
    state.latestUsageContextUsage = 0
    state.latestUsageContextWindow = 0
    state.latestUsageContextOrder = -1
    state.latestUsageContextSampleAt = 0
    state.lastInScopeTs = null
  }

  /** 推入一条已解析的行。order 是它在扫描顺序里的序号，只用来比较先后。返回 true = 这一行开启了新一轮。 */
  function pushParsed(parsed, order = state.order + 1) {
    state.order = order
    const ts = parseClaudeTimestampMs(parsed.timestamp)
    const isBoundary = isRealUserTurnBoundary(parsed)
    if (isBoundary) {
      if (latestTurnOnly) {
        resetTurn()
        state.turnStartOrder = order
      }
      if (typeof ts === 'number') facts.lastUserTimestamp = ts
    }

    if (parsed.type === 'assistant' && parsed.message?.usage) {
      if (typeof ts === 'number') facts.lastAssistantTimestamp = ts
      const inTimeScope = tokenSinceMs === null || (typeof ts === 'number' && ts >= tokenSinceMs)
      const inTurnScope = !latestTurnOnly || state.turnStartOrder < 0 || order >= state.turnStartOrder
      if (inTimeScope && inTurnScope) {
        const usage = parsed.message.usage
        const entryModel = parsed.model_name || parsed.model || parsed.message?.model || ''
        const normalized = normalizeClaudeUsageForUi(usage, entryModel)
        // 最新一次请求的 usage 可以估计当前上下文占用；多份 usage 不能相加
        const usageContext = getClaudeContextEstimateFromNormalizedUsage(normalized)
        if (usageContext > 0) {
          state.latestUsageContextUsage = usageContext
          state.latestUsageContextWindow = getContextWindowForModel(entryModel)
          state.latestUsageContextOrder = order
          state.latestUsageContextSampleAt = typeof ts === 'number' ? ts : 0
        }
        addNormalizedUsageToTotals(state.totals, normalized)
        if (typeof ts === 'number') state.lastInScopeTs = ts
        // 带着完整 stop_reason 的请求才算结束；流式跳回的 0 值不计入时长
        if (parsed.message.stop_reason) {
          state.lastTurnDurationMs = pickClaudeTurnDurationMs(facts.lastUserTimestamp, ts, state.lastTurnDurationMs)
        }
      }
    }

    if (parsed.type === 'system' && parsed.subtype === 'context_usage') {
      const data = parsed.data || {}
      if (data.usage) {
        facts.lastContextUsage = data.usage.total || 0
        facts.lastContextWindow = data.total_tokens || data.context_window_size || 0
        facts.lastContextOrder = order
        facts.lastContextSource = 'system-context'
        facts.lastContextSampleAt = typeof ts === 'number' ? ts : 0
      }
      if (data.input_tokens && !data.usage) {
        facts.lastContextUsage = getClaudeSystemContextUsageFromData(data)
        facts.lastContextWindow = data.context_window_size || 0
        facts.lastContextOrder = order
        facts.lastContextSource = 'system-context'
        facts.lastContextSampleAt = typeof ts === 'number' ? ts : 0
      }
    }

    if (parsed.type === 'system' && parsed.subtype === 'compact_boundary') {
      const meta = parsed.compactMetadata || parsed.compact_metadata || {}
      const preTokens = toSafeTokenCount(meta.preTokens ?? meta.pre_tokens)
      const postTokens = toSafeTokenCount(meta.postTokens ?? meta.post_tokens)
      const compactTokens = postTokens || preTokens
      const compactIsInScope = tokenSinceMs === null || (typeof ts === 'number' && ts >= tokenSinceMs)
      if (compactTokens > 0 && compactIsInScope) {
        state.compactBoundaryContextUsage = compactTokens
        state.compactBoundaryContextWindow = getContextWindowForModel('')
        state.compactBoundarySampleAt = typeof ts === 'number' ? ts : 0
      }
      if (postTokens > 0 || preTokens > 0) {
        facts.lastContextUsage = postTokens || preTokens
        facts.lastContextWindow = getContextWindowForModel('')
        facts.lastContextOrder = order
        facts.lastContextSource = 'compact-boundary'
        facts.lastContextSampleAt = typeof ts === 'number' ? ts : 0
      }
    }
    return isBoundary
  }

  function pushLine(line, order = state.order + 1) {
    const parsed = parseJsonLine(line)
    if (!parsed) return false
    return pushParsed(parsed, order)
  }

  function result() {
    let lastTurnDurationMs = state.lastTurnDurationMs
    // 本轮合计为 0 时，旧实现会再扫一遍并用最后一条请求的时间算时长（保持这个口径）
    if (state.totals.inputTokens === 0 && state.totals.outputTokens === 0 && state.lastInScopeTs !== null) {
      lastTurnDurationMs = pickClaudeTurnDurationMs(facts.lastUserTimestamp, state.lastInScopeTs, lastTurnDurationMs)
    }
    if (lastTurnDurationMs === null) {
      lastTurnDurationMs = pickClaudeTurnDurationMs(facts.lastUserTimestamp, facts.lastAssistantTimestamp, null)
    }

    let contextUsage
    let contextWindow
    let contextSource
    let contextSampleAt
    if (state.latestUsageContextUsage > 0 && state.latestUsageContextOrder >= facts.lastContextOrder) {
      contextUsage = state.latestUsageContextUsage
      contextWindow = state.latestUsageContextWindow || getContextWindowForModel('')
      contextSource = 'usage-estimate'
      contextSampleAt = state.latestUsageContextSampleAt
    } else if (facts.lastContextUsage !== null) {
      contextUsage = facts.lastContextUsage
      contextWindow = facts.lastContextWindow || getContextWindowForModel('')
      contextSource = facts.lastContextSource
      contextSampleAt = facts.lastContextSampleAt
    } else {
      contextUsage = 0
      contextWindow = 0
      contextSource = ''
      contextSampleAt = 0
    }

    if (!contextWindow && contextUsage > 0) {
      contextWindow = getContextWindowForModel('')
    }
    contextWindow = preferConfiguredContextWindow(contextWindow)

    const { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens } = state.totals
    const costUsd = estimateCostUsd(inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens)

    return {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheCreationTokens,
      contextUsage,
      contextWindow,
      contextSource: contextSource || (contextUsage > 0 ? 'usage-estimate' : ''),
      contextSampleAt: contextSampleAt || 0,
      compactBoundaryContextUsage: state.compactBoundaryContextUsage,
      compactBoundaryContextWindow: state.compactBoundaryContextWindow,
      compactBoundarySampleAt: state.compactBoundarySampleAt,
      costUsd,
      durationMs: lastTurnDurationMs,
    }
  }

  return { state, facts, pushParsed, pushLine, result }
}

/**
 * 请求速度累加器（输入/输出 token ÷ 每个“用户消息 → 带 stop_reason 的 assistant 行”的间隔）。
 * 只统计本轮：整份会话的平均速度需要读完整份转录，而长会话里它早已不反映当前情况。
 * 真实转录的时间戳是 ISO 字符串，而这段口径只认数字时间戳，所以对真实转录它一直返回 null，
 * 状态栏的速度来自 pollMetrics 的兜底算法（本轮 token ÷ 墙钟时间）。
 */
function createClaudeTurnSpeedAccumulator() {
  const state = {
    lastUserTimestamp: null,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalDurationMs: 0,
    requestCount: 0,
  }

  function reset() {
    state.lastUserTimestamp = null
    state.totalInputTokens = 0
    state.totalOutputTokens = 0
    state.totalDurationMs = 0
    state.requestCount = 0
  }

  function pushParsed(parsed) {
    if (parsed.type === 'user') {
      const ts = parsed.timestamp
      if (typeof ts === 'number') state.lastUserTimestamp = ts
    }

    if (parsed.type === 'assistant' && parsed.message?.usage && parsed.message.stop_reason) {
      const usage = parsed.message.usage
      const ts = parsed.timestamp
      state.totalInputTokens += usage.input_tokens || 0
      state.totalOutputTokens += usage.output_tokens || 0
      if (state.lastUserTimestamp !== null && typeof ts === 'number') {
        const intervalMs = ts - state.lastUserTimestamp
        if (intervalMs > 0) {
          state.totalDurationMs += intervalMs
          state.requestCount += 1
        }
      }
      state.lastUserTimestamp = null
    }
  }

  function result() {
    if (state.totalDurationMs <= 0) return null
    const totalDurationSec = state.totalDurationMs / 1000
    return {
      inputTokens: state.totalInputTokens,
      outputTokens: state.totalOutputTokens,
      totalTokens: state.totalInputTokens + state.totalOutputTokens,
      totalDurationMs: state.totalDurationMs,
      requestCount: state.requestCount,
      inputTokensPerSec: Math.round(state.totalInputTokens / totalDurationSec),
      outputTokensPerSec: Math.round(state.totalOutputTokens / totalDurationSec),
      totalTokensPerSec: Math.round((state.totalInputTokens + state.totalOutputTokens) / totalDurationSec),
    }
  }

  return { state, reset, pushParsed, result }
}

// ---------- 文件扫描：尾部初始化 + 新增字节增量 ----------

function statTranscript(filePath) {
  try {
    const stat = fs.statSync(filePath)
    return { size: stat.size, mtimeMs: stat.mtimeMs }
  } catch (_) {
    return null
  }
}

function transcriptStateIsStale(state, sig) {
  return sig.size < state.offset || (sig.size === state.size && sig.mtimeMs !== state.mtimeMs)
}

/** 从文件末尾往前找最后一条真实用户消息（本轮起点）。返回 { found, offset, ts, previousTs }。 */
async function findLatestTurnStart(filePath) {
  const found = { found: false, offset: 0, ts: null, previousTs: null }
  await scanRangesBackward(filePath, (buf, from, to, absFrom) => {
    const ranges = [...lineRanges(buf, from, to)]
    for (let i = ranges.length - 1; i >= 0; i -= 1) {
      const [s, e] = ranges[i]
      if (!isTurnBoundaryCandidateRange(buf, s, e)) continue
      const parsed = parseRange(buf, s, e)
      if (!parsed || !isRealUserTurnBoundary(parsed)) continue
      const offset = absFrom + (s - from)
      const ts = parseClaudeTimestampMs(parsed.timestamp)
      if (!found.found) {
        found.found = true
        found.offset = offset
        found.ts = typeof ts === 'number' ? ts : null
      }
      if (typeof ts === 'number') {
        // 本轮起点那条消息没有时间戳时，耗时回退用的是更早的带时间戳的那条
        if (offset !== found.offset) found.previousTs = ts
        return false
      }
    }
    return true
  }, scanChunkOption())
  return found
}

/** stopOffset 之前最后一条能提供上下文样本的行（compact_boundary / context_usage），最多回看 64 MB。 */
async function findLastContextRowBefore(filePath, stopOffset) {
  let found = null
  if (stopOffset <= 0) return found
  await scanRangesBackward(filePath, (buf, from, to) => {
    const ranges = [...lineRanges(buf, from, to)]
    for (let i = ranges.length - 1; i >= 0; i -= 1) {
      const [s, e] = ranges[i]
      if (!rangeHas(buf, s, e, '"context_usage"') && !rangeHas(buf, s, e, '"compact_boundary"')) continue
      const parsed = parseRange(buf, s, e)
      if (!parsed || parsed.type !== 'system') continue
      const data = parsed.data || {}
      const meta = parsed.compactMetadata || parsed.compact_metadata || {}
      const hasTokens = toSafeTokenCount(meta.preTokens ?? meta.pre_tokens) > 0
        || toSafeTokenCount(meta.postTokens ?? meta.post_tokens) > 0
      const usage = data.usage
      const providesSample = parsed.subtype === 'compact_boundary'
        ? hasTokens
        : parsed.subtype === 'context_usage' && (Boolean(usage) || (Boolean(data.input_tokens) && !usage))
      if (!providesSample) continue
      found = parsed
      return false
    }
    return true
  }, { ...scanChunkOption(), startOffset: Math.max(0, stopOffset - contextLookbackBytes), endOffset: stopOffset })
  return found
}

/** stopOffset 之前最后一条带 usage 的 assistant 行的时间戳（最多回看 64 MB）；没有则返回 null。 */
async function findLastAssistantTimestampBefore(filePath, stopOffset) {
  let found = null
  if (stopOffset <= 0) return found
  await scanRangesBackward(filePath, (buf, from, to) => {
    const ranges = [...lineRanges(buf, from, to)]
    for (let i = ranges.length - 1; i >= 0; i -= 1) {
      const [s, e] = ranges[i]
      if (!isAssistantUsageCandidateRange(buf, s, e)) continue
      const parsed = parseRange(buf, s, e)
      if (!parsed || parsed.type !== 'assistant' || !parsed.message?.usage) continue
      const ts = parseClaudeTimestampMs(parsed.timestamp)
      if (typeof ts === 'number') {
        found = ts
        return false
      }
    }
    return true
  }, { ...scanChunkOption(), startOffset: Math.max(0, stopOffset - contextLookbackBytes), endOffset: stopOffset })
  return found
}

/**
 * 本次运行（tokenSinceMs）的行在文件里的起点：最后一条早于本次运行的 assistant 行之后。
 * 行时间戳单调递增，所以只需从末尾往前找到第一条“早于本次运行（留几秒余量）”的请求；
 * 末尾一大段工具输出里没有请求时要继续往前找，直到文件开头为止（找不到 = 整份都在范围内）。
 */
async function findRunRegionStart(filePath, sinceMs) {
  const cutoff = sinceMs - RUN_REGION_MARGIN_MS
  let regionStart = 0
  await scanRangesBackward(filePath, (buf, from, to, absFrom) => {
    let lastOldLineEnd = -1
    let sawInWindow = false
    for (const [s, e] of lineRanges(buf, from, to)) {
      if (!isAssistantUsageCandidateRange(buf, s, e)) continue
      const parsed = parseRange(buf, s, e)
      if (!parsed || parsed.type !== 'assistant' || !parsed.message?.usage) continue
      const ts = parseClaudeTimestampMs(parsed.timestamp)
      if (typeof ts !== 'number') continue
      if (ts < cutoff) {
        lastOldLineEnd = absFrom + (e - from) + 1
      } else {
        sawInWindow = true
        if (lastOldLineEnd >= 0) {
          // 同一块里：这条旧请求之后出现了本次运行的请求
          regionStart = lastOldLineEnd
          return false
        }
      }
    }
    // 这一块里有旧请求：最后一条旧请求之后（含更靠后的块）就是本次运行的范围
    if (lastOldLineEnd >= 0) {
      regionStart = lastOldLineEnd
      return false
    }
    // 这一块里没有旧请求（只有本次运行的请求，或者全是工具输出）：继续往前找
    return true
  }, scanChunkOption())
  return regionStart
}

/**
 * 把 [fromOffset, toOffset) 的完整行喂给一个累加器；返回新的“完整行末尾”偏移。
 * host.sawLine 记录是否见过非空白行：没有任何内容的文件与旧实现一样按 null 处理。
 */
async function feedTokenAccumulator(filePath, fromOffset, toOffset, acc, host = { sawLine: false }) {
  const scan = await scanRangesForward(filePath, fromOffset, (buf, s, e) => {
    if (!host.sawLine) {
      if (rangeIsBlank(buf, s, e)) return
      host.sawLine = true
    }
    if (!isMetricRowRange(buf, s, e)) return
    const parsed = parseRange(buf, s, e)
    if (!parsed) return
    acc.pushParsed(parsed)
  }, { ...scanChunkOption(), toOffset })
  return { ...scan, sawLine: host.sawLine }
}

async function feedTranscriptState(filePath, state, toOffset, syncRun = null) {
  const scan = await scanRangesForward(filePath, state.offset, (buf, s, e, offset) => {
    if (!state.sawLine) {
      if (rangeIsBlank(buf, s, e)) return
      state.sawLine = true
    }
    if (!isMetricRowRange(buf, s, e)) return
    const parsed = parseRange(buf, s, e)
    if (!parsed) return
    if (parsed.type === 'assistant' && parsed.message?.usage) {
      const ts = parseClaudeTimestampMs(parsed.timestamp)
      if (typeof ts === 'number') {
        state.lastAssistantUsageTs = ts
        state.lastAssistantUsageEndOffset = offset + (e - s) + 1
      }
    }
    if (state.tokenAcc.pushParsed(parsed)) {
      // 新的一轮开始：速度统计清零，记下本轮起点在文件里的位置
      state.speedAcc.reset()
      state.turnStartOffset = offset
    }
    state.speedAcc.pushParsed(parsed)
    if (syncRun) syncRun.acc.pushParsed(parsed)
  }, { ...scanChunkOption(), toOffset })
  state.offset = scan.offset
  if (syncRun) syncRun.offset = scan.offset
  return scan
}

/** 首次接触一个文件：从本轮起点开始读，建立起增量状态。 */
async function scanTranscriptFromTurnStart(filePath, state, sig) {
  try {
    const boundary = await findLatestTurnStart(filePath)
    if (boundary.found && boundary.ts === null && typeof boundary.previousTs === 'number') {
      state.facts.lastUserTimestamp = boundary.previousTs
    }
    // 新建的状态把读取位置放在文件末尾（表示“没有新增字节”）；首次要从本轮起点读到末尾
    state.offset = boundary.offset
    state.turnStartOffset = boundary.offset
    await feedTranscriptState(filePath, state, sig.size)
    if (state.facts.lastAssistantTimestamp === null && boundary.offset > 0) {
      // 本轮还没有任何带时间戳的请求：耗时回退算法会用到上一条请求的时间
      state.facts.lastAssistantTimestamp = await findLastAssistantTimestampBefore(filePath, boundary.offset)
    }
    state.size = sig.size
    state.mtimeMs = sig.mtimeMs
  } catch (_) {
    // 读失败：丢掉半成品状态（累加器可能已被喂了一部分），下次访问重建
    if (_transcriptStates.get(filePath) === state) _transcriptStates.delete(filePath)
  }
}

/** 把回看找到的上下文样本记入文件级事实（序号 -1：早于本轮所有行），不推进累加器的行序号。 */
function rememberLookedUpContextRow(tokenAcc, contextRow) {
  const order = tokenAcc.state.order
  tokenAcc.pushParsed(contextRow, -1)
  tokenAcc.state.order = order
}

/**
 * 本轮起点之前还没有已知的上下文样本时，回看上一条样本（最多 64 MB）。每个状态最多回看一次：
 * 之后任何新样本都会在增量读取时看到，不会比回看找到的更旧。
 */
function needsContextLookback(state) {
  if (state.facts.lastContextOrder >= 0 || state.lookbackDone) return false
  return state.turnStartOffset > 0
}

async function runContextLookback(filePath, state) {
  try {
    const contextRow = await findLastContextRowBefore(filePath, state.turnStartOffset)
    if (_transcriptStates.get(filePath) !== state) return
    if (contextRow) rememberLookedUpContextRow(state.tokenAcc, contextRow)
    state.lookbackDone = true
  } catch (_) {
    // 读失败：先不回看（下次访问再试）；状态本身仍然有效
  }
}

/**
 * 把新增字节喂进已有状态。
 * 注意：文件末尾存在写到一半的残行（如数 MB 的 api-request-blob 分块落盘，尚无换行符）时，
 * scan.offset 会停在残行起点（< sig.size）。此时必须同步记录已观测的 sig.size/mtimeMs，
 * 否则外层 SCAN_GUARD_ROUNDS 循环会误判“还有未读变更”而连续重读该残行 8 遍。
 * 若已有活跃的运行累加器（_runAccumulators）且游标与 state.offset 对齐，则同趟顺带喂入，
 * 避免 pollMetrics 每秒对同一段新增字节重复 open + read + JSON.parse 第二遍。
 */
async function appendTranscriptState(filePath, state, sig) {
  const candidateRun = _runAccumulators.get(filePath)
  const syncRun = candidateRun && candidateRun.offset === state.offset && !_runScans.has(filePath)
    ? candidateRun
    : null
  try {
    await feedTranscriptState(filePath, state, sig.size, syncRun)
    state.size = sig.size
    state.mtimeMs = sig.mtimeMs
  } catch (_) {
    if (_transcriptStates.get(filePath) === state) _transcriptStates.delete(filePath)
    if (syncRun && _runAccumulators.get(filePath) === syncRun) _runAccumulators.delete(filePath)
  }
}

/** 等一个进行中的扫描结束。扫描内部不会抛错，这里只是保证调用方永远不会因此 reject。 */
async function awaitScan(promise) {
  try {
    await promise
  } catch (_) { /* 已由发起方处理 */ }
}

/**
 * 保证某个转录文件的增量状态已处理到当前文件末尾，并返回它；文件不存在时返回 null。
 * 同一文件的并发调用会排队等待同一个扫描。
 */
async function ensureTranscriptState(filePath) {
  for (let round = 0; round < SCAN_GUARD_ROUNDS; round += 1) {
    const sig = statTranscript(filePath)
    if (!sig) {
      _transcriptStates.delete(filePath)
      _runAccumulators.delete(filePath)
      return null
    }
    let state = _transcriptStates.get(filePath)
    if (state && transcriptStateIsStale(state, sig)) {
      _transcriptStates.delete(filePath)
      _runAccumulators.delete(filePath)
      state = null
    }
    const pending = _transcriptScans.get(filePath)
    if (pending) {
      await awaitScan(pending)
      continue
    }
    if (!state) {
      if (_transcriptStates.size >= transcriptStateLimit) _transcriptStates.clear()
      const facts = createClaudeTurnFacts()
      state = {
        size: sig.size,
        mtimeMs: sig.mtimeMs,
        offset: sig.size,
        sawLine: false,
        turnStartOffset: 0,
        lookbackDone: false,
        lastAssistantUsageTs: null,
        lastAssistantUsageEndOffset: 0,
        facts,
        tokenAcc: createClaudeTokenAccumulator({ facts }),
        speedAcc: createClaudeTurnSpeedAccumulator(),
      }
      _transcriptStates.set(filePath, state)
      await trackDedup(_transcriptScans, filePath, scanTranscriptFromTurnStart(filePath, state, sig), 0)
      continue
    }
    // 文件末尾可能有写到一半的行（offset < size）：签名没变就不用再读
    const unchanged = sig.size === state.size && sig.mtimeMs === state.mtimeMs
    if (state.offset < sig.size && !unchanged) {
      await trackDedup(_transcriptScans, filePath, appendTranscriptState(filePath, state, sig), 0)
      continue
    }
    if (needsContextLookback(state)) {
      // 与其它扫描共用同一把“锁”：并发的调用方等这一次回看结束
      await trackDedup(_transcriptScans, filePath, runContextLookback(filePath, state), 0)
      continue
    }
    state.size = sig.size
    state.mtimeMs = sig.mtimeMs
    return state
  }
  return _transcriptStates.get(filePath) || null
}

/** 运行中轮询的累加器（tokenSinceMs 模式）：从本次运行在文件里的起点回放，之后只喂新增字节。 */
async function getRunTokenMetrics(filePath, state, sinceMs) {
  let run = _runAccumulators.get(filePath) || null
  for (let round = 0; round < SCAN_GUARD_ROUNDS; round += 1) {
    const pending = _runScans.get(filePath)
    if (pending) {
      await awaitScan(pending)
      continue
    }
    run = _runAccumulators.get(filePath) || null
    if (!run || run.sinceMs !== sinceMs) {
      const facts = copyClaudeTurnFacts(state.facts)
      facts.lastContextOrder = -1 // 已知的上一条上下文样本早于本次运行里的所有行
      const cutoff = sinceMs - RUN_REGION_MARGIN_MS
      const hasKnownOldBoundary = typeof state.lastAssistantUsageTs === 'number'
        && state.lastAssistantUsageTs < cutoff
        && state.lastAssistantUsageEndOffset > 0
      const next = {
        sinceMs,
        offset: hasKnownOldBoundary ? state.lastAssistantUsageEndOffset : 0,
        acc: createClaudeTokenAccumulator({ tokenSinceMs: sinceMs, latestTurnOnly: false, facts }),
      }
      _runAccumulators.set(filePath, next)
      if (!hasKnownOldBoundary) {
        await trackDedup(_runScans, filePath, (async () => {
          try {
            next.offset = await findRunRegionStart(filePath, sinceMs)
          } catch (_) {
            _runAccumulators.delete(filePath)
          }
        })(), 0)
      }
      run = next
      continue
    }
    if (run.offset < state.offset) {
      const target = run
      await trackDedup(_runScans, filePath, (async () => {
        try {
          const scan = await feedTokenAccumulator(filePath, target.offset, state.offset, target.acc)
          target.offset = scan.offset
        } catch (_) {
          if (_runAccumulators.get(filePath) === target) _runAccumulators.delete(filePath)
        }
      })(), 0)
      continue
    }
    return run.acc.result()
  }
  return run ? run.acc.result() : null
}

/** 整份文件顺序流式统计（不保留行）；只有显式 latestTurnOnly=false 且不带 tokenSinceMs 时才需要。 */
async function collectTokenMetricsWholeFile(filePath) {
  const acc = createClaudeTokenAccumulator({ tokenSinceMs: null, latestTurnOnly: false })
  const scan = await feedTokenAccumulator(filePath, 0, null, acc)
  return scan.sawLine ? acc.result() : null
}

// ---------- 对外：会话指标 ----------

async function getTokenMetrics(cliSessionId, options = {}) {
  const stop = perfStartIpc('claude-metrics.getTokenMetrics')
  const filePath = resolveJsonlPath(cliSessionId)
  if (!filePath) { stop({ found: 0 }); return null }
  const result = await getTokenMetricsByFile(filePath, options)
  stop({ found: 1, hasResult: result ? 1 : 0 })
  return result
}

/**
 * “本轮”的 token / 费用 / 时长 / 上下文占用。
 *   默认               最后一条真实用户消息之后的内容（状态栏恢复、会话聚合缓存）
 *   tokenSinceMs       时间戳不早于它的请求（运行中轮询）
 *   latestTurnOnly=false 整份会话合计（流式读整份文件，目前没有调用方）
 */
async function getTokenMetricsByFile(filePath, options = {}) {
  const tokenSinceMs = Number.isFinite(options?.tokenSinceMs) ? Number(options.tokenSinceMs) : null
  if (tokenSinceMs === null && options?.latestTurnOnly === false) {
    return collectTokenMetricsWholeFile(filePath, options)
  }
  const state = await ensureTranscriptState(filePath)
  if (!state || !state.sawLine) return null
  if (tokenSinceMs === null) return state.tokenAcc.result()
  return getRunTokenMetrics(filePath, state, tokenSinceMs)
}

async function getSpeedMetrics(cliSessionId) {
  const stop = perfStartIpc('claude-metrics.getSpeedMetrics')
  const filePath = resolveJsonlPath(cliSessionId)
  if (!filePath) { stop({ found: 0 }); return null }
  const result = await getSpeedMetricsByFile(filePath)
  stop({ found: 1, hasResult: result ? 1 : 0 })
  return result
}

/** 本轮的请求速度（见 createClaudeTurnSpeedAccumulator；真实转录的时间戳是字符串，通常返回 null）。 */
async function getSpeedMetricsByFile(filePath) {
  const state = await ensureTranscriptState(filePath)
  return state ? state.speedAcc.result() : null
}

function getLatestSessionCwdFromLines(lines) {
  if (!Array.isArray(lines) || lines.length === 0) return ''
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const parsed = parseJsonLine(lines[i])
    const cwd = typeof parsed?.cwd === 'string' ? parsed.cwd.trim() : ''
    if (cwd) return cwd
  }
  return ''
}

/** 最后一条带 cwd 的行：只读文件尾部（256 KB），不够再逐级向前扩大，最多 4 MB。 */
function getLatestSessionCwdByFile(filePath) {
  let tail = cwdTailBytes
  while (tail <= cwdMaxBytes) {
    let cwd = ''
    let sawLine = false
    try {
      scanRangesBackwardSync(filePath, (buf, from, to) => {
        const ranges = [...lineRanges(buf, from, to)]
        for (let i = ranges.length - 1; i >= 0; i -= 1) {
          sawLine = true
          const parsed = parseRange(buf, ranges[i][0], ranges[i][1])
          const value = typeof parsed?.cwd === 'string' ? parsed.cwd.trim() : ''
          if (value) {
            cwd = value
            return false
          }
        }
        return true
      }, { maxBytes: tail, chunkBytes: tail })
    } catch (_) {
      return ''
    }
    if (cwd || !sawLine) return cwd
    if (tail >= cwdMaxBytes) return ''
    tail *= 4
  }
  return ''
}

function getLatestSessionCwd(cliSessionId) {
  const filePath = resolveJsonlPath(cliSessionId)
  if (!filePath) return ''
  return getLatestSessionCwdByFile(filePath)
}

/** 按行数组的入口（测试 / 既有调用方）：与逐行扫描文件同一套累加逻辑。 */
function collectClaudeTokenMetricsFromLines(lines, options = {}) {
  if (!Array.isArray(lines) || lines.length === 0) return null
  const tokenSinceMs = Number.isFinite(options?.tokenSinceMs) ? Number(options.tokenSinceMs) : null
  const latestTurnOnly = tokenSinceMs === null && options?.latestTurnOnly !== false
  const acc = createClaudeTokenAccumulator({ tokenSinceMs, latestTurnOnly })
  for (let index = 0; index < lines.length; index += 1) {
    acc.pushLine(lines[index], index)
  }
  return acc.result()
}

function resetTranscriptScanStateForTest() {
  _transcriptStates.clear()
  _transcriptScans.clear()
  _runAccumulators.clear()
  _runScans.clear()
}

// ==================== Git 信息 ====================

const gitCache = new Map() // cwd -> { branch, changes, timestamp }
const GIT_CACHE_TTL = 30000 // 30 秒

// P1-4：execFileSync → 异步 execFile，避免 git 操作阻塞主进程
async function getGitInfo(cwd, { forceRefresh = false } = {}) {
  if (!cwd) return null

  const now = Date.now()
  const cached = gitCache.get(cwd)
  if (!forceRefresh && cached && now - cached.timestamp < GIT_CACHE_TTL) {
    return cached
  }

  try {
    // timeout + windowsHide：git 在网络盘/杀毒软件干扰下可能挂起，无 timeout 的
    // execFile 永不 reap，git.exe 会随 metrics 轮询挂一个漏一个（进程泄漏）。
    const GIT_OPTS = { cwd, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 5000, windowsHide: true }
    const { stdout: workTreeCheck } = await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], GIT_OPTS)
    if (workTreeCheck.trim() !== 'true') return null

    let branch = ''
    try {
      branch = (await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], GIT_OPTS)).stdout.trim()
    } catch (_) {}

    let changes = 0
    try {
      const shortStatus = (await execFileAsync('git', ['status', '--short'], GIT_OPTS)).stdout.trim()
      if (shortStatus) {
        changes = shortStatus.split('\n').filter(l => l.trim()).length
      }
    } catch (_) {}

    const result = { branch, changes, timestamp: now }
    gitCache.set(cwd, result)
    return result
  } catch (_) {
    return null
  }
}

// ==================== Usage API ====================

let cachedUsageData = null
let usageCacheTime = 0
const USAGE_CACHE_TTL = 180000 // 180 秒
let usageFetchInProgress = false
let usageBlockedUntil = 0

function getUsageToken() {
  try {
    const credPath = path.join(os.homedir(), '.claude', '.credentials.json')
    if (fs.existsSync(credPath)) {
      const raw = fs.readFileSync(credPath, 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed?.claudeAiOauth?.accessToken) {
        return parsed.claudeAiOauth.accessToken
      }
    }
  } catch (_) {}
  return null
}

function fetchUsageApiData() {
  const now = Date.now()

  // 检查内存缓存
  if (cachedUsageData && now - usageCacheTime < USAGE_CACHE_TTL) {
    return cachedUsageData
  }

  // 检查速率限制
  if (now < usageBlockedUntil) {
    return null
  }

  // 防止并发
  if (usageFetchInProgress) {
    return null
  }

  const token = getUsageToken()
  if (!token) return null

  usageFetchInProgress = true

  return new Promise((resolve) => {
    const req = https.request({
      hostname: 'api.anthropic.com',
      path: '/api/oauth/usage',
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'anthropic-beta': 'oauth-2025-04-20',
      },
      timeout: 5000,
    }, (res) => {
      let data = ''
      res.on('data', chunk => data += chunk)
      res.on('end', () => {
        usageFetchInProgress = false

        if (res.statusCode === 200) {
          try {
            const body = JSON.parse(data)
            const result = {
              sessionUsage: body?.five_hour?.utilization ?? null,
              weeklyUsage: body?.seven_day?.utilization ?? null,
              sessionResetAt: body?.five_hour?.resets_at ?? null,
              weeklyResetAt: body?.seven_day?.resets_at ?? null,
            }
            cachedUsageData = result
            usageCacheTime = Date.now()
            resolve(result)
          } catch (_) {
            resolve(null)
          }
        } else if (res.statusCode === 429) {
          const retryAfter = parseInt(res.headers['retry-after'] || '300', 10)
          usageBlockedUntil = Date.now() + (retryAfter || 300) * 1000
          resolve(null)
        } else {
          usageBlockedUntil = Date.now() + 30000
          resolve(null)
        }
      })
    })

    req.on('error', () => {
      usageFetchInProgress = false
      resolve(null)
    })
    req.on('timeout', () => {
      req.destroy()
      usageFetchInProgress = false
      resolve(null)
    })
    req.end()
  })
}

// 同步获取缓存数据
function getCachedUsageData() {
  const now = Date.now()
  if (cachedUsageData && now - usageCacheTime < USAGE_CACHE_TTL) {
    return cachedUsageData
  }
  return null
}

// ==================== 主导出接口 ====================

const CLAUDE_MODEL_CONTEXT = [
  ['fable-5', 1000000], ['mythos-5', 1000000], ['mythos-preview', 1000000],
  ['opus-4-8', 1000000], ['opus-4-7', 1000000], ['opus-4-6', 1000000],
  ['opus-4', 200000], ['opus', 200000],
  ['sonnet-4-6', 1000000], ['sonnet-4', 200000], ['sonnet-3-5', 200000], ['sonnet-3', 200000], ['sonnet', 200000],
  ['haiku-4-5', 200000], ['haiku-4', 200000], ['haiku-3', 200000], ['haiku', 200000],
]

function getContextWindowForModel(model) {
  if (!model) return 200000
  const lower = model.toLowerCase()
  for (const [key, size] of CLAUDE_MODEL_CONTEXT) {
    if (lower.includes(key)) return size
  }
  return 200000
}

// 用户配置的自动压缩窗口（~/.claude/settings.json -> autoCompactWindow）。
// 配置后作为状态栏上下文百分比的分母，与 SDK 实际压缩阈值保持一致；
// 未配置时回退到模型表。带 mtime 缓存，避免每次计算都读盘。
let _autoCompactWindowCache = { mtimeMs: -1, value: null }
let _autoCompactWindowTestOverride = undefined
function getConfiguredAutoCompactWindow() {
  if (_autoCompactWindowTestOverride !== undefined) return _autoCompactWindowTestOverride
  try {
    const p = path.join(os.homedir(), '.claude', 'settings.json')
    const stat = fs.statSync(p)
    if (stat.mtimeMs !== _autoCompactWindowCache.mtimeMs) {
      const s = JSON.parse(fs.readFileSync(p, 'utf8'))
      const v = Number(s && s.autoCompactWindow)
      _autoCompactWindowCache = {
        mtimeMs: stat.mtimeMs,
        value: Number.isFinite(v) && v > 0 ? Math.round(v) : null,
      }
    }
    return _autoCompactWindowCache.value
  } catch (_) {
    return null
  }
}

// 分母选择：仅在原本会显示圆环（contextWindow > 0）时用配置值覆盖，
// 避免空会话因配置存在而凭空出现 0% 圆环。
function preferConfiguredContextWindow(contextWindow) {
  if (!(contextWindow > 0)) return contextWindow
  return getConfiguredAutoCompactWindow() || contextWindow
}

function estimateCostUsd(inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens) {
  const perMillion = { input: 3.0, output: 15.0, cacheRead: 0.3, cacheCreation: 3.75 }
  const regularInputTokens = Math.max(0, inputTokens - cacheCreationTokens)
  return (regularInputTokens / 1e6 * perMillion.input) +
    (outputTokens / 1e6 * perMillion.output) +
    (cacheReadTokens / 1e6 * perMillion.cacheRead) +
    (cacheCreationTokens / 1e6 * perMillion.cacheCreation)
}

const sessionPollInfo = new Map() // cliSessionId -> { inputTokens, outputTokens, durationMs, firstSeenAt, lastInputTokens, lastOutputTokens, lastPollAt }

async function pollMetrics(cliSessionId, cwd, model, thinking, options = {}) {
  if (!cliSessionId) return null

  const stop = perfStartIpc('claude-metrics.pollMetrics')
  const tokenMetrics = await getTokenMetrics(cliSessionId, options) || {}
  const speedMetrics = await getSpeedMetrics(cliSessionId) || {}
  const gitInfo = await getGitInfo(cwd)
  const now = Date.now()

  // 严守 account | apiKey 鉴权互斥（docs/codehub/architecture.md §4.3）：
  // 不再在 API Key 渠道会话的 pollMetrics 中无条件暗查 ~/.claude/.credentials.json 官方 OAuth 额度；
  // 账户/渠道配额统一走按需触发的 channelQuota 模块，与 TurnStore/StatusBarMetrics 解耦。

  // 缓存最新 + 记录首次出现时间用于 fallback 速度计算
  const prev = sessionPollInfo.get(cliSessionId) || {}
  const firstSeenAt = prev.firstSeenAt || (tokenMetrics.inputTokens > 0 ? now : null)
  sessionPollInfo.set(cliSessionId, {
    inputTokens: tokenMetrics.inputTokens || 0,
    outputTokens: tokenMetrics.outputTokens || 0,
    durationMs: tokenMetrics.durationMs || 0,
    firstSeenAt,
    lastInputTokens: prev.inputTokens || 0,
    lastOutputTokens: prev.outputTokens || 0,
    lastPollAt: now,
  })

  // 速度 fallback：getSpeedMetrics 需要 completed request（有 stop_reason），
  // 流式期间可能返回 null/0。此时用累计 token / 墙钟时间估算速度。
  let inputPerSec = speedMetrics.inputTokensPerSec || 0
  let outputPerSec = speedMetrics.outputTokensPerSec || 0
  if (!inputPerSec && !outputPerSec && firstSeenAt) {
    const elapsedSec = Math.max(1, (now - firstSeenAt) / 1000)
    inputPerSec = Math.round((tokenMetrics.inputTokens || 0) / elapsedSec)
    outputPerSec = Math.round((tokenMetrics.outputTokens || 0) / elapsedSec)
  }

  const costUsd = estimateCostUsd(
    tokenMetrics.inputTokens || 0,
    tokenMetrics.outputTokens || 0,
    tokenMetrics.cacheReadTokens || 0,
    tokenMetrics.cacheCreationTokens || 0
  )

  const result = {
    model: model || '',
    costUsd,
    inputTokens: tokenMetrics.inputTokens || 0,
    outputTokens: tokenMetrics.outputTokens || 0,
    cacheReadTokens: tokenMetrics.cacheReadTokens || 0,
    cacheCreationTokens: tokenMetrics.cacheCreationTokens || 0,
    contextUsage: tokenMetrics.contextUsage || 0,
    contextWindow: preferConfiguredContextWindow(tokenMetrics.contextWindow || 0),
    contextSource: tokenMetrics.contextSource || '',
    contextSampleAt: tokenMetrics.contextSampleAt || 0,
    compactBoundaryContextUsage: tokenMetrics.compactBoundaryContextUsage || 0,
    compactBoundaryContextWindow: tokenMetrics.compactBoundaryContextWindow || 0,
    compactBoundarySampleAt: tokenMetrics.compactBoundarySampleAt || 0,
    durationMs: tokenMetrics.durationMs || 0,
    speedOutputPerSec: outputPerSec,
    gitBranch: gitInfo?.branch || '',
    gitChanges: gitInfo?.changes || 0,
    usageApiSessionPct: null,
    usageApiWeeklyPct: null,
    usageApiSessionReset: null,
    usageApiWeeklyReset: null,
    thinking,
  }
  stop({ hasResult: 1 })
  return result
}

function resetSession(cliSessionId) {
  sessionJsonlCache.delete(cliSessionId)
  sessionPollInfo.delete(cliSessionId)
}

module.exports = {
  resolveJsonlPath,
  getTokenMetrics,
  getSpeedMetrics,
  getCachedClaudeAggregate,
  scheduleBackgroundClaudeAggregate,
  clearClaudeMetricsCaches,
  getLatestSessionCwd,
  getGitInfo,
  fetchUsageApiData,
  getCachedUsageData,
  pollMetrics,
  resetSession,
  getContextWindowForModel,
  getConfiguredAutoCompactWindow,
  preferConfiguredContextWindow,
  parseClaudeTimestampMs,
  normalizeClaudeUsageForUi,
  __test__: {
    getClaudeSystemContextUsageFromData,
    normalizeClaudeUsageForUi,
    collectClaudeTokenMetricsFromLines,
    getClaudeContextEstimateFromNormalizedUsage,
    getLatestSessionCwdFromLines,
    getLatestSessionCwd,
    pickClaudeTurnDurationMs,
    parseClaudeTimestampMs,
    getContextWindowForModel,
    getConfiguredAutoCompactWindow,
    preferConfiguredContextWindow,
    setConfiguredAutoCompactWindowForTest(value) {
      _autoCompactWindowTestOverride = value
    },
    createClaudeTokenAccumulator,
    createClaudeTurnSpeedAccumulator,
    setScanChunkBytesForTest(value) {
      _scanChunkBytesForTest = value
    },
    setStateLimitForTest(value) {
      transcriptStateLimit = value > 0 ? value : TRANSCRIPT_STATE_LIMIT
    },
    setScanLimitsForTest({ contextLookbackBytes: lookback, cwdTailBytes: tail, cwdMaxBytes: max } = {}) {
      contextLookbackBytes = lookback ?? CONTEXT_LOOKBACK_BYTES
      cwdTailBytes = tail ?? CWD_TAIL_BYTES
      cwdMaxBytes = max ?? CWD_MAX_BYTES
    },
    getTokenMetricsByFile,
    getSpeedMetricsByFile,
    getLatestSessionCwdByFile,
    resetTranscriptScanStateForTest,
  },
}
