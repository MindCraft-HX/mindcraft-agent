const fs = require('fs')
const path = require('path')
const { CORE_CHANNELS } = require('../shared/ipcChannels')
const { getProviders, subscribeProviders } = require('./providers')
const { trackDedup } = require('./shared/localDerivedCache')
const { lineRanges, parseRange, rangeHas, scanRangesForward, scanRangesBackward } = require('./shared/jsonlScan')
const { createJsonlHeadSummary } = require('./shared/jsonlHeadSummary')

// 首页指标平台：注册项 homeMetrics 声明扫描根、转录解析、成本与展示差异；
// 本文件只提供通用目录遍历、有界 JSONL 扫描、派生缓存和聚合。

function formatDateLocal(ts) {
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function todayDateStr() {
  return formatDateLocal(Date.now())
}

function startOfLocalDayTs(offsetDays = 0) {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - offsetDays)
  return d.getTime()
}

function hasUsageFields(usage) {
  if (!usage || typeof usage !== 'object') return false
  return ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cached_input_tokens', 'cache_creation_input_tokens']
    .some(key => Object.prototype.hasOwnProperty.call(usage, key))
}

function walkDir(dir, maxDepth, cb) {
  if (maxDepth < 0) return
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch (_) { return }
  for (const e of entries) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walkDir(full, maxDepth - 1, cb)
    else if (e.name.endsWith('.jsonl')) cb(full, e)
  }
}

function statFile(filePath) {
  try {
    const stat = fs.statSync(filePath)
    return { size: stat.size, mtimeMs: stat.mtimeMs }
  } catch (_) {
    return null
  }
}

function parseLine(line) {
  try {
    return JSON.parse(line)
  } catch (_) {
    return null
  }
}

function addToDate(dateMap, ts, inp, out, cr, cc) {
  if (!ts) return
  const d = formatDateLocal(ts)
  const cur = dateMap.get(d) || { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }
  cur.input += inp
  cur.output += out
  cur.cacheRead += cr
  cur.cacheCreation += cc
  dateMap.set(d, cur)
}

// 派生状态登记：
// owner  homeMetrics；key = provider id + 转录路径；真值 = 官方只追加转录。
// 签名 = size + mtimeMs。文件变小，或大小不变但 mtime 改变时丢弃重建；
// 文件只追加时从已处理偏移继续，缓存命中只读，不写注册表或官方目录。
// 内容仅为按日小计、扫描偏移与 provider 累加器，不保存转录行。
// 同一文件扫描经 trackDedup 去重；每 provider 最多 2000 个状态，超限整体清空。
const SCAN_GUARD_ROUNDS = 8
const EMPTY_CHUNK_LIMIT = 16
const DATE_STATE_LIMIT = 2000
const TREND_CACHE_TTL = 5000

let _scanChunkBytesForTest = null
const scanChunkOption = () => (_scanChunkBytesForTest ? { chunkBytes: _scanChunkBytesForTest } : {})
const _dateScans = new Map()
const _trendCache = new Map()
const _dateMapAdapters = new Map()
const _simpleChatStates = new Map()
let _lastTodayCombinedSig = ''

function toNonNegInt(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
}

function parseTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (typeof value === 'string' && value.trim()) {
    const trimmed = value.trim()
    if (/^\d+$/.test(trimmed)) {
      const num = Number(trimmed)
      if (Number.isFinite(num) && num > 0) return num
    }
    const parsed = Date.parse(trimmed)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return null
}

function getSimpleChatRoot() {
  return path.join(
    require('./userDataPath').getMindCraftUserDataDir({ app: require('electron')?.app }),
    'simple-chat',
  )
}

function isSimpleChatUsageCandidate(buf, s, e) {
  return rangeHas(buf, s, e, '"assistant"')
    && (rangeHas(buf, s, e, '"_turnTokens"') || rangeHas(buf, s, e, '"usage"'))
}

// 轻量「对话」与项目「单独问」消息（{userData}/simple-chat/threads/<id>/messages.jsonl）：
// directChatTransport + useChatStream 落盘的 _turnTokens 已归一为 MindCraft UI 语义
// （inputTokens = regularInput + cacheCreationTokens），原值读取，严禁二次叠加 cacheCreationTokens。
function readSimpleChatUsageRow(parsed, fallbackTs = null) {
  if (!parsed || typeof parsed !== 'object') return null
  if (parsed.role !== 'assistant' && parsed.message?.role !== 'assistant') return null
  const u = (parsed._turnTokens && typeof parsed._turnTokens === 'object')
    ? parsed._turnTokens
    : ((parsed.usage && typeof parsed.usage === 'object')
      ? parsed.usage
      : ((parsed.message?.usage && typeof parsed.message.usage === 'object') ? parsed.message.usage : null))
  if (!u) return null

  const hasNormalizedFields = (
    u.inputTokens !== undefined
    || u.outputTokens !== undefined
    || u.cacheReadTokens !== undefined
    || u.cacheCreationTokens !== undefined
  )
  let input = 0
  let output = 0
  let cacheRead = 0
  let cacheCreation = 0
  if (hasNormalizedFields) {
    input = toNonNegInt(u.inputTokens)
    output = toNonNegInt(u.outputTokens)
    cacheRead = toNonNegInt(u.cacheReadTokens)
    cacheCreation = toNonNegInt(u.cacheCreationTokens)
  } else if (hasUsageFields(u)) {
    cacheRead = toNonNegInt(u.cache_read_input_tokens ?? u.cached_input_tokens)
    cacheCreation = toNonNegInt(u.cache_creation_input_tokens)
    input = toNonNegInt(u.input_tokens)
    output = toNonNegInt(u.output_tokens)
  } else {
    return null
  }
  if (input === 0 && output === 0 && cacheRead === 0 && cacheCreation === 0) return null

  const ts = parseTimestampMs(u.completedAt)
    ?? parseTimestampMs(parsed.completedAt)
    ?? parseTimestampMs(parsed.timestamp)
    ?? parseTimestampMs(parsed.createdAt)
    ?? parseTimestampMs(parsed.updatedAt)
    ?? parseTimestampMs(fallbackTs)
  if (!ts) return null

  return { ts, input, output, cacheRead, cacheCreation }
}

// simple-chat JSONL 采用原子整文件覆盖写（writeMessages），派生缓存按 (size, mtimeMs) 精确命中：
// 签名未变零磁盘读取；签名变化（新回复/重新生成/编辑重发/压缩）重建单文件按日小计，避免覆盖写行偏移错位。
async function getSimpleChatDateMap(filePath) {
  const scanKey = `simple-chat:${filePath}`
  for (let round = 0; round < SCAN_GUARD_ROUNDS; round += 1) {
    const sig = statFile(filePath)
    if (!sig) {
      _simpleChatStates.delete(filePath)
      return null
    }
    const pending = _dateScans.get(scanKey)
    if (pending) {
      await awaitScan(pending)
      continue
    }
    const state = _simpleChatStates.get(filePath)
    if (state && state.size === sig.size && state.mtimeMs === sig.mtimeMs) {
      return state.dateMap
    }
    const dateMap = new Map()
    const created = { size: sig.size, mtimeMs: sig.mtimeMs, dateMap }
    let failed = false
    await trackDedup(_dateScans, scanKey, (async () => {
      try {
        await scanRangesForward(filePath, 0, (buf, s, e) => {
          if (!isSimpleChatUsageCandidate(buf, s, e)) return
          const parsed = parseRange(buf, s, e)
          const row = parsed ? readSimpleChatUsageRow(parsed, sig.mtimeMs) : null
          if (row) addToDate(dateMap, row.ts, row.input, row.output, row.cacheRead, row.cacheCreation)
        }, { ...scanChunkOption(), toOffset: sig.size })
      } catch (_) {
        failed = true
      }
    })(), 0)
    if (failed) {
      _simpleChatStates.delete(filePath)
      return null
    }
    rememberDateState(_simpleChatStates, filePath, created)
    return created.dateMap
  }
  const state = _simpleChatStates.get(filePath)
  return state ? state.dateMap : null
}

function dateStateIsStale(state, sig) {
  return sig.size < state.offset || (sig.size === state.size && sig.mtimeMs !== state.mtimeMs)
}

function rememberDateState(map, filePath, state) {
  if (map.size >= DATE_STATE_LIMIT) map.clear()
  map.set(filePath, state)
}

async function awaitScan(promise) {
  try { await promise } catch (_) { /* 发起方已清理失败状态 */ }
}

const accumulatorHelpers = {
  addToDate,
  formatDateLocal,
  hasUsageFields,
  createJsonlHeadSummary,
}

// 独立请求行通用累加器。readUsageRow 是注册项唯一的原始 usage 解释处；
// requestMetadata 保留需要 hasStop / hasUsage 的既有解析返回形状。
function createRequestAccumulator(transcript) {
  const state = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheCreation: 0,
    dateMap: new Map(),
    hasStop: false,
    hasUsage: false,
  }

  function pushParsed(parsed) {
    const row = transcript.readUsageRow(parsed)
    if (!row) return false
    state.hasUsage = true
    state.input += row.input
    state.output += row.output
    state.cacheRead += row.cacheRead
    state.cacheCreation += row.cacheCreation
    addToDate(state.dateMap, row.ts, row.input, row.output, row.cacheRead, row.cacheCreation)
    if (row.stop) state.hasStop = true
    return true
  }

  function result() {
    const totals = {
      input: state.input,
      output: state.output,
      cacheRead: state.cacheRead,
      cacheCreation: state.cacheCreation,
      dateMap: state.dateMap,
    }
    return transcript.requestMetadata
      ? { ...totals, hasStop: state.hasStop, hasUsage: state.hasUsage }
      : totals
  }

  return { pushParsed, result }
}

function createAccumulator(homeMetrics) {
  const transcript = homeMetrics.transcript
  if (typeof transcript.createAccumulator === 'function') return transcript.createAccumulator(accumulatorHelpers)
  return createRequestAccumulator(transcript)
}

function parseProviderLines(provider, lines) {
  const acc = createAccumulator(provider.homeMetrics)
  for (const line of lines) {
    const parsed = parseLine(line)
    if (parsed) acc.pushParsed(parsed)
  }
  return acc.result()
}

function readUsageRowAt(transcript, buf, s, e) {
  if (typeof transcript.isUsageCandidate === 'function' && !transcript.isUsageCandidate(buf, s, e)) return null
  const parsed = parseRange(buf, s, e)
  return parsed ? transcript.readUsageRow(parsed) : null
}

function addIndependentRowToDateMap(transcript, dateMap, buf, s, e) {
  const row = readUsageRowAt(transcript, buf, s, e)
  if (!row) return -Infinity
  addToDate(dateMap, row.ts, row.input, row.output, row.cacheRead, row.cacheCreation)
  const ts = typeof row.ts === 'number' ? row.ts : Date.parse(row.ts)
  return Number.isFinite(ts) ? ts : -Infinity
}

// 时间戳随文件顺序递增、每个用量行是独立请求的转录：尾部倒扫 + 新增字节。
function createTailScannedDateMaps(provider, transcript) {
  const states = new Map()

  function scanDatesBackward(filePath, endOffset, cutoffTs, dateMap) {
    let emptyChunks = 0
    return scanRangesBackward(filePath, (buf, from, to) => {
      let chunkMaxTs = -Infinity
      for (const [s, e] of lineRanges(buf, from, to)) {
        const ts = addIndependentRowToDateMap(transcript, dateMap, buf, s, e)
        if (ts > chunkMaxTs) chunkMaxTs = ts
      }
      if (chunkMaxTs === -Infinity) {
        emptyChunks += 1
        return emptyChunks < EMPTY_CHUNK_LIMIT
      }
      emptyChunks = 0
      return chunkMaxTs >= cutoffTs
    }, { ...scanChunkOption(), endOffset })
  }

  async function getDateMap(filePath, cutoffTs) {
    const scanKey = `${provider.id}:${filePath}`
    for (let round = 0; round < SCAN_GUARD_ROUNDS; round += 1) {
      const sig = statFile(filePath)
      if (!sig) {
        states.delete(filePath)
        return null
      }
      let state = states.get(filePath)
      if (state && dateStateIsStale(state, sig)) {
        states.delete(filePath)
        state = null
      }
      const pending = _dateScans.get(scanKey)
      if (pending) {
        await awaitScan(pending)
        continue
      }
      if (!state) {
        const created = {
          size: sig.size,
          mtimeMs: sig.mtimeMs,
          offset: sig.size,
          startOffset: sig.size,
          reachedStart: false,
          cutoffTs,
          dateMap: new Map(),
        }
        rememberDateState(states, filePath, created)
        await trackDedup(_dateScans, scanKey, (async () => {
          try {
            const scan = await scanDatesBackward(filePath, sig.size, cutoffTs, created.dateMap)
            created.startOffset = scan.stopOffset
            created.reachedStart = scan.reachedStart
          } catch (_) {
            if (states.get(filePath) === created) states.delete(filePath)
          }
        })(), 0)
        continue
      }
      if (cutoffTs < state.cutoffTs && !state.reachedStart) {
        const target = state
        await trackDedup(_dateScans, scanKey, (async () => {
          try {
            const scan = await scanDatesBackward(filePath, target.startOffset, cutoffTs, target.dateMap)
            target.startOffset = scan.stopOffset
            target.reachedStart = scan.reachedStart
            target.cutoffTs = cutoffTs
          } catch (_) {
            if (states.get(filePath) === target) states.delete(filePath)
          }
        })(), 0)
        continue
      }
      const unchanged = sig.size === state.size && sig.mtimeMs === state.mtimeMs
      if (state.offset < sig.size && !unchanged) {
        const target = state
        await trackDedup(_dateScans, scanKey, (async () => {
          try {
            const scan = await scanRangesForward(filePath, target.offset, (buf, s, e) => {
              addIndependentRowToDateMap(transcript, target.dateMap, buf, s, e)
            }, { ...scanChunkOption(), toOffset: sig.size })
            target.offset = scan.offset
            target.size = sig.size
            target.mtimeMs = sig.mtimeMs
          } catch (_) {
            if (states.get(filePath) === target) states.delete(filePath)
          }
        })(), 0)
        continue
      }
      state.size = sig.size
      state.mtimeMs = sig.mtimeMs
      return state.dateMap
    }
    const state = states.get(filePath)
    return state ? state.dateMap : null
  }

  return { states, getDateMap }
}

// 累计用量等必须顺序解释的转录：首次流式读完整文件，之后只读新增字节。
function createForwardScannedDateMaps(provider, homeMetrics) {
  const states = new Map()
  const transcript = homeMetrics.transcript

  async function scanDatesForward(filePath, state, sig) {
    try {
      const scan = await scanRangesForward(filePath, state.offset, (buf, s, e) => {
        if (typeof transcript.isUsageCandidate === 'function' && !transcript.isUsageCandidate(buf, s, e)) return
        const parsed = parseRange(buf, s, e)
        if (parsed) state.acc.pushParsed(parsed)
      }, { ...scanChunkOption(), toOffset: sig.size })
      state.offset = scan.offset
      state.size = sig.size
      state.mtimeMs = sig.mtimeMs
    } catch (_) {
      if (states.get(filePath) === state) states.delete(filePath)
    }
  }

  async function getDateMap(filePath) {
    const scanKey = `${provider.id}:${filePath}`
    for (let round = 0; round < SCAN_GUARD_ROUNDS; round += 1) {
      const sig = statFile(filePath)
      if (!sig) {
        states.delete(filePath)
        return null
      }
      let state = states.get(filePath)
      if (state && dateStateIsStale(state, sig)) {
        states.delete(filePath)
        state = null
      }
      const pending = _dateScans.get(scanKey)
      if (pending) {
        await awaitScan(pending)
        continue
      }
      if (!state) {
        const created = { size: sig.size, mtimeMs: sig.mtimeMs, offset: 0, acc: createAccumulator(homeMetrics) }
        rememberDateState(states, filePath, created)
        await trackDedup(_dateScans, scanKey, scanDatesForward(filePath, created, sig), 0)
        continue
      }
      const unchanged = sig.size === state.size && sig.mtimeMs === state.mtimeMs
      if (state.offset < sig.size && !unchanged) {
        await trackDedup(_dateScans, scanKey, scanDatesForward(filePath, state, sig), 0)
        continue
      }
      state.size = sig.size
      state.mtimeMs = sig.mtimeMs
      return state.acc.result().dateMap
    }
    const state = states.get(filePath)
    return state ? state.acc.result().dateMap : null
  }

  return { states, getDateMap }
}

function metricsProviders() {
  return getProviders().filter(provider => provider.homeMetrics?.transcript)
}

function dateMapAdapter(provider) {
  if (_dateMapAdapters.has(provider.id)) return _dateMapAdapters.get(provider.id)
  const homeMetrics = provider.homeMetrics
  const adapter = homeMetrics.transcript.scanMode === 'forward'
    ? createForwardScannedDateMaps(provider, homeMetrics)
    : createTailScannedDateMaps(provider, homeMetrics.transcript)
  _dateMapAdapters.set(provider.id, adapter)
  return adapter
}

function getProviderDateMap(provider, filePath, cutoffTs) {
  return dateMapAdapter(provider).getDateMap(filePath, cutoffTs)
}

function resetDateScanStateForTest() {
  for (const adapter of _dateMapAdapters.values()) adapter.states.clear()
  _simpleChatStates.clear()
  _dateScans.clear()
  _trendCache.clear()
  _lastTodayCombinedSig = ''
  invalidateRecentProjectCache()
}

function emptyUsageStats() {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0, sessionCount: 0 }
}

function emptyCombinedStats() {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0 }
}

function hasDateStats(todayStats) {
  return Boolean(todayStats) && (todayStats.input > 0 || todayStats.output > 0 || todayStats.cacheRead > 0 || todayStats.cacheCreation > 0)
}

async function getTodayStats() {
  const today = todayDateStr()
  const todayStartTs = startOfLocalDayTs(0)
  const result = {}
  const combined = emptyCombinedStats()

  for (const provider of metricsProviders()) {
    const homeMetrics = provider.homeMetrics
    const transcript = homeMetrics.transcript
    const stats = emptyUsageStats()
    const root = transcript.root()
    if (fs.existsSync(root)) {
      const files = []
      walkDir(root, transcript.depth, filePath => files.push(filePath))
      for (const filePath of files) {
        const stat = statFile(filePath)
        if (!stat || formatDateLocal(stat.mtimeMs) !== today) continue
        const dateMap = await getProviderDateMap(provider, filePath, todayStartTs)
        const todayStats = dateMap ? dateMap.get(today) : null
        if (!hasDateStats(todayStats)) continue
        stats.inputTokens += todayStats.input
        stats.outputTokens += todayStats.output
        stats.cacheReadTokens += todayStats.cacheRead
        stats.cacheCreationTokens += todayStats.cacheCreation
        stats.sessionCount += 1
      }
    }
    if (typeof homeMetrics.estimateCost === 'function') {
      stats.costUsd = homeMetrics.estimateCost(stats.inputTokens, stats.outputTokens, stats.cacheReadTokens, stats.cacheCreationTokens)
    }
    result[provider.id] = stats
    combined.inputTokens += stats.inputTokens
    combined.outputTokens += stats.outputTokens
    combined.cacheReadTokens += stats.cacheReadTokens
    combined.cacheCreationTokens += stats.cacheCreationTokens
    combined.costUsd += stats.costUsd
  }

  const simpleRoot = getSimpleChatRoot()
  if (fs.existsSync(simpleRoot)) {
    const files = []
    walkDir(simpleRoot, 2, filePath => files.push(filePath))
    for (const filePath of files) {
      const stat = statFile(filePath)
      if (!stat || formatDateLocal(stat.mtimeMs) !== today) continue
      const dateMap = await getSimpleChatDateMap(filePath)
      const todayStats = dateMap ? dateMap.get(today) : null
      if (!hasDateStats(todayStats)) continue
      combined.inputTokens += todayStats.input
      combined.outputTokens += todayStats.output
      combined.cacheReadTokens += todayStats.cacheRead
      combined.cacheCreationTokens += todayStats.cacheCreation
    }
  }

  const nextTodaySig = `${today}:${combined.inputTokens}:${combined.outputTokens}:${combined.cacheReadTokens}:${combined.cacheCreationTokens}`
  if (_lastTodayCombinedSig && _lastTodayCombinedSig !== nextTodaySig) {
    _trendCache.clear()
  }
  _lastTodayCombinedSig = nextTodaySig

  result.combined = combined
  return result
}

function includeTrendCacheCreation(provider) {
  return provider.homeMetrics.trend?.includeCacheCreation !== false
}

async function getTokenTrend(days) {
  const cached = _trendCache.get(days)
  const now = Date.now()
  if (cached && now - cached.time < TREND_CACHE_TTL) return cached.data

  const providers = metricsProviders()
  const cutoffTs = startOfLocalDayTs(Math.max(days - 1, 0))
  const dateAgg = new Map()

  for (const provider of providers) {
    const transcript = provider.homeMetrics.transcript
    const root = transcript.root()
    if (!fs.existsSync(root)) continue
    const files = []
    walkDir(root, transcript.depth, filePath => files.push(filePath))
    for (const filePath of files) {
      const stat = statFile(filePath)
      if (!stat || stat.mtimeMs < cutoffTs) continue
      const dateMap = await getProviderDateMap(provider, filePath, cutoffTs)
      if (!dateMap) continue
      for (const [date, vals] of dateMap) {
        const cur = dateAgg.get(date) || {}
        cur[`${provider.id}Input`] = (cur[`${provider.id}Input`] || 0) + (vals.input || 0)
        cur[`${provider.id}Output`] = (cur[`${provider.id}Output`] || 0) + (vals.output || 0)
        cur[`${provider.id}CacheRead`] = (cur[`${provider.id}CacheRead`] || 0) + (vals.cacheRead || 0)
        if (includeTrendCacheCreation(provider)) {
          cur[`${provider.id}CacheCreation`] = (cur[`${provider.id}CacheCreation`] || 0) + (vals.cacheCreation || 0)
        }
        dateAgg.set(date, cur)
      }
    }
  }

  const simpleRoot = getSimpleChatRoot()
  if (fs.existsSync(simpleRoot)) {
    const files = []
    walkDir(simpleRoot, 2, filePath => files.push(filePath))
    for (const filePath of files) {
      const stat = statFile(filePath)
      if (!stat || stat.mtimeMs < cutoffTs) continue
      const dateMap = await getSimpleChatDateMap(filePath)
      if (!dateMap) continue
      for (const [date, vals] of dateMap) {
        const cur = dateAgg.get(date) || {}
        cur._simpleChatInput = (cur._simpleChatInput || 0) + (vals.input || 0)
        cur._simpleChatOutput = (cur._simpleChatOutput || 0) + (vals.output || 0)
        cur._simpleChatCacheRead = (cur._simpleChatCacheRead || 0) + (vals.cacheRead || 0)
        dateAgg.set(date, cur)
      }
    }
  }

  const result = []
  const currentDate = new Date()
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(currentDate)
    d.setDate(d.getDate() - i)
    const dateStr = formatDateLocal(d.getTime())
    const agg = dateAgg.get(dateStr) || {}
    const row = {
      date: `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
      dateFull: dateStr,
    }
    let totalInput = agg._simpleChatInput || 0
    let totalOutput = agg._simpleChatOutput || 0
    let totalCache = agg._simpleChatCacheRead || 0
    for (const provider of providers) {
      const input = agg[`${provider.id}Input`] || 0
      const output = agg[`${provider.id}Output`] || 0
      const cacheRead = agg[`${provider.id}CacheRead`] || 0
      row[`${provider.id}Input`] = input
      row[`${provider.id}Output`] = output
      row[`${provider.id}CacheRead`] = cacheRead
      if (includeTrendCacheCreation(provider)) row[`${provider.id}CacheCreation`] = agg[`${provider.id}CacheCreation`] || 0
      totalInput += input
      totalOutput += output
      totalCache += cacheRead
    }
    row.totalInput = totalInput
    row.totalOutput = totalOutput
    row.totalCache = totalCache
    result.push(row)
  }

  _trendCache.set(days, { time: now, data: result })
  return result
}

// 最近项目沿用同一注册项：仅声明要参与展示的 provider，状态文件候选与项目名推导
// 由各自钩子给出；过滤从未发起对话的空占位新建 Tab，缩短缓存 TTL 到 2 秒保障切回首页即时性。
let _recentProjectCache = null
let _recentProjectCacheTime = 0
const RECENT_PROJECT_TTL = 2000

function invalidateRecentProjectCache() {
  _recentProjectCache = null
  _recentProjectCacheTime = 0
}

function isPlaceholderChatTitle(name) {
  const trimmed = String(name || '').trim()
  return !trimmed || trimmed === '新对话' || trimmed === 'New Chat'
}

function isPlaceholderProjectName(name) {
  const trimmed = String(name || '').trim()
  return !trimmed || trimmed === '新项目' || trimmed === 'New Project'
}

function isChattedSession(chat) {
  if (!chat || typeof chat !== 'object') return false
  if (String(chat.cliSessionId || '').trim()) return true
  if (String(chat.filePath || '').trim()) return true
  if (Array.isArray(chat.messages) && chat.messages.length > 0) return true
  if (Array.isArray(chat.inputHistory) && chat.inputHistory.some(item => String(item || '').trim())) return true
  if ((chat._userRenamed || chat.titleSource === 'user') && !isPlaceholderChatTitle(chat.name)) return true
  return false
}

function deriveProjectDisplayName(recent, proj) {
  const hookName = typeof recent.projectName === 'function' ? String(recent.projectName(proj) || '').trim() : ''
  const cwdFallback = proj?.cwd ? String(proj.cwd).replace(/\\/g, '/').split('/').filter(Boolean).pop() || '' : ''
  const derivedName = hookName || cwdFallback
  const rawName = String(proj?.name || '').trim()
  if (isPlaceholderProjectName(rawName) && derivedName) return derivedName
  return derivedName || rawName || '未命名项目'
}

function getRecentProject() {
  const now = Date.now()
  if (_recentProjectCache && now - _recentProjectCacheTime < RECENT_PROJECT_TTL) return _recentProjectCache

  const candidates = []
  for (const provider of getProviders()) {
    const recent = provider.homeMetrics?.recentProject
    if (!recent) continue
    try {
      const statePath = recent.stateFiles().find(candidate => fs.existsSync(candidate))
      if (!statePath) continue
      const state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
      for (const proj of state?.projects || []) {
        const projectName = deriveProjectDisplayName(recent, proj)
        for (const chat of proj?.chats || []) {
          if (!isChattedSession(chat)) continue
          const ts = chat.updatedAt || chat.createdAt
          const sortTs = parseTimestampMs(ts)
          if (!ts || !sortTs) continue
          candidates.push({
            agentType: recent.agentType,
            agentName: recent.agentName,
            agentColor: recent.agentColor,
            projectName,
            chatName: chat.name || '新对话',
            cwd: proj.cwd || '',
            projectId: proj.id != null ? String(proj.id) : '',
            chatId: chat.id != null ? String(chat.id) : '',
            sessionId: String(chat.cliSessionId || chat.sessionId || ''),
            updatedAt: ts,
            _sortTs: sortTs,
          })
        }
      }
    } catch (_) {}
  }

  if (candidates.length === 0) {
    const result = { hasRecent: false, projects: [] }
    _recentProjectCache = result
    _recentProjectCacheTime = now
    return result
  }

  candidates.sort((a, b) => b._sortTs - a._sortTs)
  const seen = new Set()
  const top = []
  for (const candidate of candidates) {
    const key = `${candidate.agentType}|${candidate.projectName}|${candidate.chatName}`
    if (seen.has(key)) continue
    seen.add(key)
    const { _sortTs, ...publicEntry } = candidate
    top.push(publicEntry)
    if (top.length >= 5) break
  }

  const result = { hasRecent: true, projects: top }
  _recentProjectCache = result
  _recentProjectCacheTime = now
  return result
}

function emptyTodayStats() {
  const result = {}
  const combined = emptyCombinedStats()
  for (const provider of metricsProviders()) result[provider.id] = emptyUsageStats()
  result.combined = combined
  return result
}

function setupHomeMetricsHandlers(ipcMain) {
  ipcMain.handle(CORE_CHANNELS.HOME_GET_TODAY_STATS, async () => {
    try {
      return await getTodayStats()
    } catch (e) {
      console.error('[homeMetrics] getTodayStats error:', e.message)
      return emptyTodayStats()
    }
  })

  ipcMain.handle(CORE_CHANNELS.HOME_GET_TOKEN_TREND, async (_, days = 7) => {
    try {
      const d = Math.min(Math.max(parseInt(days) || 7, 1), 90)
      return await getTokenTrend(d)
    } catch (e) {
      console.error('[homeMetrics] getTokenTrend error:', e.message)
      return []
    }
  })

  ipcMain.handle(CORE_CHANNELS.HOME_GET_RECENT_PROJECT, async () => {
    try {
      return getRecentProject()
    } catch (e) {
      console.error('[homeMetrics] getRecentProject error:', e.message)
      return { hasRecent: false }
    }
  })
}

// 旧测试入口名由注册项声明并动态挂载，平台文件不保留 provider 命名符号。
const testApi = {
  resetDateScanStateForTest,
  invalidateRecentProjectCache,
  readSimpleChatUsageRow,
  getSimpleChatDateMap,
  setScanChunkBytesForTest(value) {
    _scanChunkBytesForTest = value
  },
}

function syncLegacyTestExports() {
  for (const provider of metricsProviders()) {
    const names = provider.homeMetrics.legacyTestExports || {}
    if (names.parseLines) testApi[names.parseLines] = lines => parseProviderLines(provider, lines)
    if (names.estimateCost) {
      testApi[names.estimateCost] = (input, output, cacheRead, cacheCreation) =>
        provider.homeMetrics.estimateCost(input, output, cacheRead, cacheCreation)
    }
    if (names.getDateMap) {
      testApi[names.getDateMap] = (filePath, cutoffTs) => getProviderDateMap(provider, filePath, cutoffTs)
    }
  }
}

syncLegacyTestExports()
subscribeProviders(() => {
  _trendCache.clear()
  invalidateRecentProjectCache()
  syncLegacyTestExports()
})

module.exports = {
  setupHomeMetricsHandlers,
  getTodayStats,
  getTokenTrend,
  getRecentProject,
  invalidateRecentProjectCache,
  __test__: testApi,
}
