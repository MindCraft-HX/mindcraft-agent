const fs = require('fs')
const path = require('path')
const os = require('os')
const { app } = require('electron')
const { getCodexPanelStateReadCandidates } = require('./codexPanelStatePaths')
const { CORE_CHANNELS } = require('../shared/ipcChannels')
const { normalizeClaudeUsageForUi } = require('./claudeMetrics')
const { normalizeCodexUsage } = require('./tokenMetrics/normalizer')
const { trackDedup } = require('./shared/localDerivedCache')
const { lineRanges, parseRange, rangeHas, scanRangesForward, scanRangesBackward } = require('./shared/jsonlScan')
const { isAssistantUsageCandidateRange } = require('./claude/transcriptRows')
const { isCodebuddyAssistantRowCandidate, readCodebuddyAssistantUsage } = require('./codebuddy/transcriptRows')

// ==================== 工具函数 ====================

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
    if (e.isDirectory()) {
      walkDir(full, maxDepth - 1, cb)
    } else if (e.name.endsWith('.jsonl')) {
      cb(full, e)
    }
  }
}

// 目录层级（maxDepth = 根目录下还能往下几层）：
//   Claude     ~/.claude/projects/<项目>/<会话>.jsonl
//   CodeBuddy  ~/.codebuddy/projects/<项目>/<会话>.jsonl（与 Claude 同构）
//   Codex      ~/.codex/sessions/<年>/<月>/<日>/rollout-<时间>-<id>.jsonl
// Codex 此前只找 1 层，一个文件都找不到（2026-12-07 实测本机 163 个 rollout 全部在第 3 层），
// 首页的 Codex 统计因此一直是 0。
const CLAUDE_SESSIONS_DEPTH = 2
const CODEBUDDY_SESSIONS_DEPTH = 2
const CODEX_SESSIONS_DEPTH = 3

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

// ==================== 转录读取：尾部 + 新增字节，不整份读入 ====================
//
// 此前 readJsonlLinesCached 把每个转录整份 readFileSync + split('\n') 并把行数组永久缓存：
// 首页一次 7 天趋势就要把时间窗内所有转录（本机实测 1.5 GB 以上）常驻主进程堆内存。
// 现在只保留“按日小计”，转录按需读尾部、之后只读新增字节。
//
// 状态登记（CLAUDE.md "New caches require an owner, key, source of truth, invalidation…"）：
//   owner   homeMetrics
//   key     转录文件路径；签名 = 文件大小 + mtimeMs
//   真值    官方转录（只追加）。文件变小、或大小不变但 mtime 变了 → 丢弃重建
//   内容    Claude：时间窗内的按日小计 + 已扫描区间；Codex：按日小计 + 顺序累加状态。不保存任何行
//   并发    同一文件同一时刻只跑一个扫描（trackDedup，不设超时）
//   失效    签名对不上；条目数超过上限时整体清空（下次访问重算）
//
//   Claude：请求行的时间戳随文件顺序单调递增，所以从文件末尾往前读到“某一块里的请求都早于
//           时间窗”为止；时间窗之后变大（7 天 → 30 天）时再往前补读。
//   Codex ：按日小计来自累计值的相邻差分，必须从会话开头顺序处理；首次访问流式读一遍整份
//           rollout（不保留行，分块让出事件循环），之后只处理新增字节。
//   CodeBuddy：与 Claude 同构（projects/<项目>/<会话>.jsonl，每个 assistant 行是一次独立请求、
//           时间戳单调递增），走同一套尾部倒扫 + 新增字节，见 createTailScannedDateMaps。

const SCAN_GUARD_ROUNDS = 8
const EMPTY_CHUNK_LIMIT = 16
const DATE_STATE_LIMIT = 2000

// 测试用：把分块调小，用小文件覆盖跨块的边界情况
let _scanChunkBytesForTest = null
const scanChunkOption = () => (_scanChunkBytesForTest ? { chunkBytes: _scanChunkBytesForTest } : {})

// 尾部倒扫的按日状态按 provider 各自一份（createTailScannedDateMaps 内部持有）：
//   Claude / CodeBuddy：filePath -> { size, mtimeMs, offset, startOffset, reachedStart, cutoffTs, dateMap }
const _codexDateStates = new Map() // filePath -> { size, mtimeMs, offset, acc }
const _dateScans = new Map() // `${provider}:${filePath}` -> 进行中的扫描 Promise
const _trendCache = new Map()

function dateStateIsStale(state, sig) {
  return sig.size < state.offset || (sig.size === state.size && sig.mtimeMs !== state.mtimeMs)
}

function rememberDateState(map, filePath, state) {
  if (map.size >= DATE_STATE_LIMIT) map.clear()
  map.set(filePath, state)
}

async function awaitScan(promise) {
  try {
    await promise
  } catch (_) { /* 已由发起方处理 */ }
}

// ==================== Claude JSONL 解析 ====================

/**
 * 解析 Claude JSONL，按日期聚合 token
 * @returns { input, output, cacheRead, cacheCreation, dateMap, hasStop, hasUsage }
 *   dateMap: Map<dateStr, {input,output,cacheRead,cacheCreation}>
 */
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

/** 按日小计的 Claude 累加器（各行互不影响，可以按任意顺序喂）。 */
function createClaudeUsageAccumulator() {
  // Home is a historical consumption aggregate. Each assistant usage row is a
  // real model request, so cache read must be summed across the transcript.
  const state = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheCreation: 0,
    dateMap: new Map(),
    hasStop: false,
    hasUsage: false,
  }

  /** 返回 true = 这是一条带 usage 的 assistant 行 */
  function pushParsed(parsed) {
    if (parsed.type !== 'assistant' || !parsed.message?.usage) return false
    const usage = parsed.message.usage
    const model = parsed.model_name || parsed.model || parsed.message?.model || ''
    const normalized = normalizeClaudeUsageForUi(usage, model)
    const inp = normalized.inputTokens || 0
    const out = usage.output_tokens || 0
    const cr = normalized.cacheReadTokens || 0
    const cc = normalized.cacheCreationTokens || 0
    state.hasUsage = true
    state.input += inp
    state.output += out
    state.cacheRead += cr
    state.cacheCreation += cc
    addToDate(state.dateMap, parsed.timestamp, inp, out, cr, cc)
    if (parsed.message.stop_reason) {
      state.hasStop = true
    }
    return true
  }

  function pushLine(line) {
    const parsed = parseLine(line)
    if (!parsed) return false
    return pushParsed(parsed)
  }

  function result() {
    return {
      input: state.input,
      output: state.output,
      cacheRead: state.cacheRead,
      cacheCreation: state.cacheCreation,
      dateMap: state.dateMap,
      hasStop: state.hasStop,
      hasUsage: state.hasUsage,
    }
  }

  return { state, pushParsed, pushLine, result }
}

function parseClaudeLines(lines) {
  const acc = createClaudeUsageAccumulator()
  for (const line of lines) acc.pushLine(line)
  return acc.result()
}

/** 把一行带 usage 的 assistant 请求累加进 dateMap；返回它的时间戳（不是请求行则返回 -Infinity）。 */
function addClaudeAssistantRowToDateMap(dateMap, buf, s, e) {
  if (!isAssistantUsageCandidateRange(buf, s, e)) return -Infinity
  const parsed = parseRange(buf, s, e)
  if (!parsed || parsed.type !== 'assistant' || !parsed.message?.usage) return -Infinity
  const usage = parsed.message.usage
  const model = parsed.model_name || parsed.model || parsed.message?.model || ''
  const normalized = normalizeClaudeUsageForUi(usage, model)
  addToDate(dateMap, parsed.timestamp, normalized.inputTokens || 0, usage.output_tokens || 0, normalized.cacheReadTokens || 0, normalized.cacheCreationTokens || 0)
  const ts = typeof parsed.timestamp === 'number' ? parsed.timestamp : Date.parse(parsed.timestamp)
  return Number.isFinite(ts) ? ts : -Infinity
}

// ==================== 尾部倒扫 + 新增字节（Claude / CodeBuddy 共用） ====================
//
// 适用于“时间戳随文件顺序单调递增、每个 assistant 行是一次独立请求、逐行累加”的转录
// （Claude 与 CodeBuddy 的 projects/<项目>/<会话>.jsonl 同构）。Codex 的按日小计来自
// 累计值的相邻差分、必须顺序处理，不适用，见下节。

/**
 * @param {string} provider 状态归属与扫描去重键的前缀（`${provider}:${filePath}`）
 * @param {(dateMap: Map, buf: Buffer, s: number, e: number) => number} addRowToDateMap
 *   把一行请求累加进 dateMap 并返回它的时间戳；不是请求行返回 -Infinity
 */
function createTailScannedDateMaps(provider, addRowToDateMap) {
  const states = new Map() // filePath -> { size, mtimeMs, offset, startOffset, reachedStart, cutoffTs, dateMap }

  /**
   * 从 endOffset 往前按日累加，直到某一块里的请求全部早于时间窗（更早的块只会更早）。
   * 一块里一条请求都没有（例如一长段工具输出）时继续往前，连续太多块都没有才停。
   */
  function scanDatesBackward(filePath, endOffset, cutoffTs, dateMap) {
    let emptyChunks = 0
    return scanRangesBackward(filePath, (buf, from, to) => {
      let chunkMaxTs = -Infinity
      for (const [s, e] of lineRanges(buf, from, to)) {
        const ts = addRowToDateMap(dateMap, buf, s, e)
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

  /** 某个转录在时间窗内的按日小计：首次从末尾往前读到时间窗之外，之后只处理新增字节。 */
  async function getDateMap(filePath, cutoffTs) {
    const scanKey = `${provider}:${filePath}`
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
      // 文件末尾可能有写到一半的行：签名没变就不用再读
      const unchanged = sig.size === state.size && sig.mtimeMs === state.mtimeMs
      if (state.offset < sig.size && !unchanged) {
        const target = state
        await trackDedup(_dateScans, scanKey, (async () => {
          try {
            const scan = await scanRangesForward(filePath, target.offset, (buf, s, e) => {
              addRowToDateMap(target.dateMap, buf, s, e)
            }, { ...scanChunkOption(), toOffset: sig.size })
            target.offset = scan.offset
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

const claudeDateMaps = createTailScannedDateMaps('claude', addClaudeAssistantRowToDateMap)
/** 某个 Claude 转录在时间窗内的按日小计（见 createTailScannedDateMaps）。 */
const getClaudeDateMap = claudeDateMaps.getDateMap

// ==================== Codex JSONL 解析 ====================

/**
 * 解析 Codex JSONL，按日期聚合 token
 * 必须按文件顺序喂（dateMap 来自累计值的相邻差分）。
 */
function createCodexUsageAccumulator() {
  // 注：首页统一口径：in = 常规输入 + cache_creation = input_tokens - cache_read + cache_creation
  //     cache = cache_read
  //     total_token_usage 是累积值，不应多事件累加——只取末值
  const state = {
    hasTokens: false,
    sawTotalUsage: false,
    lastInp: 0,
    lastOut: 0,
    lastCr: 0,
    lastCc: 0,
    previousTotalNorm: null,
    dateMap: new Map(),
    fallbackInput: 0,
    fallbackOutput: 0,
    fallbackCacheRead: 0,
    fallbackCacheCreation: 0,
    fallbackDateMap: new Map(),
  }

  // Full-session totals use the last cumulative total_token_usage, while dateMap
  // uses adjacent deltas so old session history is not counted as today's usage.
  function pushParsed(parsed) {
    if (parsed.type !== 'event_msg' || parsed.payload?.type !== 'token_count') return false
    const ts = parsed.timestamp ? (typeof parsed.timestamp === 'number' ? parsed.timestamp : Date.parse(parsed.timestamp)) : null
    const info = parsed.payload?.info || parsed.info || {}
    const usage = info.total_token_usage || {}
    const lastUsage = info.last_token_usage || {}
    state.hasTokens = true
    // Phase 1：走统一 normalizer，不再手写 provider 公式
    if (hasUsageFields(usage)) {
      state.sawTotalUsage = true
      const norm = normalizeCodexUsage(usage)
      const previous = state.previousTotalNorm
      const delta = previous
        ? {
            inputTokens: Math.max(0, norm.inputTokens - previous.inputTokens),
            outputTokens: Math.max(0, norm.outputTokens - previous.outputTokens),
            cacheReadTokens: Math.max(0, norm.cacheReadTokens - previous.cacheReadTokens),
            cacheCreationTokens: Math.max(0, norm.cacheCreationTokens - previous.cacheCreationTokens),
          }
        : norm
      state.lastInp = norm.inputTokens
      state.lastOut = norm.outputTokens
      state.lastCr = norm.cacheReadTokens
      state.lastCc = norm.cacheCreationTokens
      addToDate(state.dateMap, ts, delta.inputTokens, delta.outputTokens, delta.cacheReadTokens, delta.cacheCreationTokens)
      state.previousTotalNorm = norm
    } else if (!state.sawTotalUsage && hasUsageFields(lastUsage)) {
      const norm = normalizeCodexUsage(lastUsage)
      state.fallbackInput += norm.inputTokens
      state.fallbackOutput += norm.outputTokens
      state.fallbackCacheRead += norm.cacheReadTokens
      state.fallbackCacheCreation += norm.cacheCreationTokens
      if (ts) {
        const d = formatDateLocal(ts)
        const cur = state.fallbackDateMap.get(d) || { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }
        cur.input += norm.inputTokens
        cur.output += norm.outputTokens
        cur.cacheRead += norm.cacheReadTokens
        cur.cacheCreation += norm.cacheCreationTokens
        state.fallbackDateMap.set(d, cur)
      }
    }
    return true
  }

  function pushLine(line) {
    const parsed = parseLine(line)
    if (!parsed) return false
    return pushParsed(parsed)
  }

  function result() {
    // 只读：累加器会随着新增字节继续被喂，不能在这里改动内部的小计表
    //（旧实现每次从头解析；这里曾经把回退口径的日期直接写进 dateMap，之后 rollout 里出现
    // 累计值行时这些条目没有被丢弃，与旧实现不一致）
    // Phase 1：normalizeCodexUsage 已产出统一语义，不再手算
    let input = 0
    let output = 0
    let cacheRead = 0
    let cacheCreation = 0
    let dateMap = state.dateMap
    if (state.sawTotalUsage) {
      input = state.lastInp
      output = state.lastOut
      cacheRead = state.lastCr
      cacheCreation = state.lastCc
    } else if (state.hasTokens) {
      input = state.fallbackInput
      output = state.fallbackOutput
      cacheRead = state.fallbackCacheRead
      cacheCreation = state.fallbackCacheCreation
      if (state.fallbackDateMap.size) {
        dateMap = new Map(state.dateMap)
        for (const [date, vals] of state.fallbackDateMap) dateMap.set(date, vals)
      }
    }
    return { input, output, cacheRead, cacheCreation, dateMap, hasTokens: state.hasTokens }
  }

  return { state, pushParsed, pushLine, result }
}

function parseCodexLines(lines) {
  const acc = createCodexUsageAccumulator()
  for (const line of lines) acc.pushLine(line)
  return acc.result()
}

/** 把 [state.offset, toOffset) 里的 token_count 行顺序喂进累加器（流式，不保留行）。 */
async function scanCodexDatesForward(filePath, state, toOffset) {
  try {
    const scan = await scanRangesForward(filePath, state.offset, (buf, s, e) => {
      if (!rangeHas(buf, s, e, 'token_count')) return
      const parsed = parseRange(buf, s, e)
      if (parsed) state.acc.pushParsed(parsed)
    }, { ...scanChunkOption(), toOffset })
    state.offset = scan.offset
  } catch (_) {
    // 读失败：丢掉状态（累加器可能已被喂了一部分），下次访问从头重建
    if (_codexDateStates.get(filePath) === state) _codexDateStates.delete(filePath)
  }
}

/** 某个 Codex rollout 的按日小计：首次流式读一遍整份文件，之后只处理新增字节。 */
async function getCodexDateMap(filePath) {
  const scanKey = `codex:${filePath}`
  for (let round = 0; round < SCAN_GUARD_ROUNDS; round += 1) {
    const sig = statFile(filePath)
    if (!sig) {
      _codexDateStates.delete(filePath)
      return null
    }
    let state = _codexDateStates.get(filePath)
    if (state && dateStateIsStale(state, sig)) {
      _codexDateStates.delete(filePath)
      state = null
    }
    const pending = _dateScans.get(scanKey)
    if (pending) {
      await awaitScan(pending)
      continue
    }
    if (!state) {
      const created = { size: sig.size, mtimeMs: sig.mtimeMs, offset: 0, acc: createCodexUsageAccumulator() }
      rememberDateState(_codexDateStates, filePath, created)
      await trackDedup(_dateScans, scanKey, scanCodexDatesForward(filePath, created, sig.size), 0)
      continue
    }
    // 文件末尾可能有写到一半的行：签名没变就不用再读
    const unchanged = sig.size === state.size && sig.mtimeMs === state.mtimeMs
    if (state.offset < sig.size && !unchanged) {
      await trackDedup(_dateScans, scanKey, scanCodexDatesForward(filePath, state, sig.size), 0)
      continue
    }
    state.size = sig.size
    state.mtimeMs = sig.mtimeMs
    return state.acc.result().dateMap
  }
  const state = _codexDateStates.get(filePath)
  return state ? state.acc.result().dateMap : null
}

function resetDateScanStateForTest() {
  claudeDateMaps.states.clear()
  codebuddyDateMaps.states.clear()
  _codexDateStates.clear()
  _dateScans.clear()
}

// ==================== CodeBuddy JSONL 解析 ====================

/**
 * CodeBuddy 转录的按日小计累加器（同级补全项 5）。
 *
 * transcript 行形态（~/.codebuddy/projects/<project>/<sessionId>.jsonl）：
 *   { type: 'message', role: 'assistant', timestamp: <ms number>,
 *     message: { usage: { input_tokens, output_tokens,
 *                         cache_read_input_tokens, cache_creation_input_tokens } } }
 *
 * usage 归一与运行时 AGENT_METRICS 同源——参照
 * codebuddy/streamTransform.js extractTurnUsage 对 usage_update 的取法：
 * 四字段直接读取（取数函数在 codebuddy/transcriptRows.js）。每个 assistant 行是一次真实
 * 模型请求，逐行累加（语义同 Claude，非 Codex 的累积总量）。
 *
 * 成本不估算：codebuddy 是第三方 OpenAI 兼容渠道集合，模型单价各异，
 * 无可靠单价表，costUsd 恒 0（字段齐平，便于 UI 未来接入）。
 */
function createCodebuddyUsageAccumulator() {
  const state = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, dateMap: new Map() }

  /** 返回 true = 这是一条带 usage 的 assistant 行 */
  function pushParsed(parsed) {
    const row = readCodebuddyAssistantUsage(parsed)
    if (!row) return false
    state.input += row.input
    state.output += row.output
    state.cacheRead += row.cacheRead
    state.cacheCreation += row.cacheCreation
    addToDate(state.dateMap, row.ts, row.input, row.output, row.cacheRead, row.cacheCreation)
    return true
  }

  function pushLine(line) {
    return pushParsed(parseLine(line))
  }

  function result() {
    return { input: state.input, output: state.output, cacheRead: state.cacheRead, cacheCreation: state.cacheCreation, dateMap: state.dateMap }
  }

  return { state, pushParsed, pushLine, result }
}

/** 整份解析（按行数组的入口，整份解析基准）；首页统计走尾部倒扫 getCodebuddyDateMap。 */
function parseCodebuddyLines(lines) {
  const acc = createCodebuddyUsageAccumulator()
  for (const line of lines) acc.pushLine(line)
  return acc.result()
}

/** 把一行带 usage 的 assistant 请求累加进 dateMap；返回它的时间戳（不是请求行则返回 -Infinity）。 */
function addCodebuddyAssistantRowToDateMap(dateMap, buf, s, e) {
  if (!isCodebuddyAssistantRowCandidate(buf, s, e)) return -Infinity
  const row = readCodebuddyAssistantUsage(parseRange(buf, s, e))
  if (!row) return -Infinity
  addToDate(dateMap, row.ts, row.input, row.output, row.cacheRead, row.cacheCreation)
  return Number.isFinite(row.ts) ? row.ts : -Infinity
}

const codebuddyDateMaps = createTailScannedDateMaps('codebuddy', addCodebuddyAssistantRowToDateMap)
/** 某个 CodeBuddy 转录在时间窗内的按日小计（与 Claude 同一套尾部倒扫 + 新增字节）。 */
const getCodebuddyDateMap = codebuddyDateMaps.getDateMap

// ==================== 成本估算 ====================

function estimateClaudeCost(input, output, cacheRead, cacheCreation) {
  const regularInput = Math.max(0, input - cacheCreation)
  return (regularInput / 1e6) * 3.0 + (output / 1e6) * 15.0 + (cacheRead / 1e6) * 0.3 + (cacheCreation / 1e6) * 3.75
}

function estimateCodexCost(input, output, cacheRead) {
  return (input / 1e6) * 1.25 + (output / 1e6) * 10.0 + (cacheRead / 1e6) * 0.125
}

// ==================== 今日用量 ====================

function hasDateStats(todayStats) {
  return Boolean(todayStats) && (todayStats.input > 0 || todayStats.output > 0 || todayStats.cacheRead > 0 || todayStats.cacheCreation > 0)
}

async function getTodayStats() {
  const today = todayDateStr()
  const claudeProjectsDir = path.join(os.homedir(), '.claude', 'projects')
  const codexSessionsDir = path.join(os.homedir(), '.codex', 'sessions')
  const todayStartTs = startOfLocalDayTs(0)

  let claude = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0, sessionCount: 0 }
  let codex = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0, sessionCount: 0 }

  // 扫描 Claude sessions
  if (fs.existsSync(claudeProjectsDir)) {
    const files = []
    walkDir(claudeProjectsDir, CLAUDE_SESSIONS_DEPTH, (filePath) => files.push(filePath))
    for (const filePath of files) {
      const stat = statFile(filePath)
      // 用 mtime 快速过滤：今天修改过的文件才解析
      if (!stat || formatDateLocal(stat.mtimeMs) !== today) continue
      const dateMap = await getClaudeDateMap(filePath, todayStartTs)
      const todayStats = dateMap ? dateMap.get(today) : null
      if (hasDateStats(todayStats)) {
        claude.inputTokens += todayStats.input
        claude.outputTokens += todayStats.output
        claude.cacheReadTokens += todayStats.cacheRead
        claude.cacheCreationTokens += todayStats.cacheCreation
        claude.sessionCount++
      }
    }
  }
  claude.costUsd = estimateClaudeCost(claude.inputTokens, claude.outputTokens, claude.cacheReadTokens, claude.cacheCreationTokens)

  // 扫描 Codex sessions
  if (fs.existsSync(codexSessionsDir)) {
    const files = []
    walkDir(codexSessionsDir, CODEX_SESSIONS_DEPTH, (filePath) => files.push(filePath))
    for (const filePath of files) {
      const stat = statFile(filePath)
      if (!stat || formatDateLocal(stat.mtimeMs) !== today) continue
      const dateMap = await getCodexDateMap(filePath)
      const todayStats = dateMap ? dateMap.get(today) : null
      if (hasDateStats(todayStats)) {
        codex.inputTokens += todayStats.input
        codex.outputTokens += todayStats.output
        codex.cacheReadTokens += todayStats.cacheRead
        codex.cacheCreationTokens += todayStats.cacheCreation
        codex.sessionCount++
      }
    }
  }
  codex.costUsd = estimateCodexCost(codex.inputTokens, codex.outputTokens, codex.cacheReadTokens)

  // 扫描 CodeBuddy sessions（同级补全项 5；projects/<project>/<sessionId>.jsonl 与 claude 同构）
  let codebuddy = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0, sessionCount: 0 }
  const codebuddyProjectsDir = path.join(os.homedir(), '.codebuddy', 'projects')
  if (fs.existsSync(codebuddyProjectsDir)) {
    const files = []
    walkDir(codebuddyProjectsDir, CODEBUDDY_SESSIONS_DEPTH, (filePath) => files.push(filePath))
    for (const filePath of files) {
      const stat = statFile(filePath)
      if (!stat || formatDateLocal(stat.mtimeMs) !== today) continue
      const dateMap = await getCodebuddyDateMap(filePath, todayStartTs)
      const todayStats = dateMap ? dateMap.get(today) : null
      if (hasDateStats(todayStats)) {
        codebuddy.inputTokens += todayStats.input
        codebuddy.outputTokens += todayStats.output
        codebuddy.cacheReadTokens += todayStats.cacheRead
        codebuddy.cacheCreationTokens += todayStats.cacheCreation
        codebuddy.sessionCount++
      }
    }
  }
  // 成本不估算：第三方渠道单价各异，见 createCodebuddyUsageAccumulator 注释

  const combined = {
    inputTokens: claude.inputTokens + codex.inputTokens + codebuddy.inputTokens,
    outputTokens: claude.outputTokens + codex.outputTokens + codebuddy.outputTokens,
    cacheReadTokens: claude.cacheReadTokens + codex.cacheReadTokens + codebuddy.cacheReadTokens,
    cacheCreationTokens: claude.cacheCreationTokens + codex.cacheCreationTokens + codebuddy.cacheCreationTokens,
    costUsd: claude.costUsd + codex.costUsd + codebuddy.costUsd,
  }

  return { claude, codex, codebuddy, combined }
}

// ==================== 趋势数据 ====================

async function getTokenTrend(days) {
  const cached = _trendCache.get(days)
  const now = Date.now()
  if (cached && now - cached.time < 30000) {
    return cached.data
  }

  const claudeProjectsDir = path.join(os.homedir(), '.claude', 'projects')
  const codexSessionsDir = path.join(os.homedir(), '.codex', 'sessions')
  const codebuddyProjectsDir = path.join(os.homedir(), '.codebuddy', 'projects')
  const cutoffTs = startOfLocalDayTs(Math.max(days - 1, 0))

  // 聚合 Map: dateStr -> { claudeInput, claudeOutput, claudeCacheRead, codexInput, codexOutput, codexCacheRead, codexCacheCreation }
  const dateAgg = new Map()

  // Claude
  if (fs.existsSync(claudeProjectsDir)) {
    const files = []
    walkDir(claudeProjectsDir, CLAUDE_SESSIONS_DEPTH, (filePath) => files.push(filePath))
    for (const filePath of files) {
      const stat = statFile(filePath)
      if (!stat || stat.mtimeMs < cutoffTs) continue
      const dateMap = await getClaudeDateMap(filePath, cutoffTs)
      if (!dateMap) continue
      for (const [date, vals] of dateMap) {
        const cur = dateAgg.get(date) || { claudeInput: 0, claudeOutput: 0, claudeCacheRead: 0, codexInput: 0, codexOutput: 0, codexCacheRead: 0, codexCacheCreation: 0, codebuddyInput: 0, codebuddyOutput: 0, codebuddyCacheRead: 0, codebuddyCacheCreation: 0 }
        cur.claudeInput += vals.input
        cur.claudeOutput += vals.output
        cur.claudeCacheRead += (vals.cacheRead || 0)
        dateAgg.set(date, cur)
      }
    }
  }

  // Codex
  if (fs.existsSync(codexSessionsDir)) {
    const files = []
    walkDir(codexSessionsDir, CODEX_SESSIONS_DEPTH, (filePath) => files.push(filePath))
    for (const filePath of files) {
      const stat = statFile(filePath)
      if (!stat || stat.mtimeMs < cutoffTs) continue
      const dateMap = await getCodexDateMap(filePath)
      if (!dateMap) continue
      for (const [date, vals] of dateMap) {
        const cur = dateAgg.get(date) || { claudeInput: 0, claudeOutput: 0, claudeCacheRead: 0, codexInput: 0, codexOutput: 0, codexCacheRead: 0, codexCacheCreation: 0, codebuddyInput: 0, codebuddyOutput: 0, codebuddyCacheRead: 0, codebuddyCacheCreation: 0 }
        cur.codexInput += vals.input
        cur.codexOutput += vals.output
        cur.codexCacheRead += (vals.cacheRead || 0)
        cur.codexCacheCreation += (vals.cacheCreation || 0)
        dateAgg.set(date, cur)
      }
    }
  }

  // CodeBuddy（同级补全项 5；与 Claude 同一套尾部倒扫 + 新增字节）
  if (fs.existsSync(codebuddyProjectsDir)) {
    const files = []
    walkDir(codebuddyProjectsDir, CODEBUDDY_SESSIONS_DEPTH, (filePath) => files.push(filePath))
    for (const filePath of files) {
      const stat = statFile(filePath)
      if (!stat || stat.mtimeMs < cutoffTs) continue
      const dateMap = await getCodebuddyDateMap(filePath, cutoffTs)
      if (!dateMap) continue
      for (const [date, vals] of dateMap) {
        const cur = dateAgg.get(date) || { claudeInput: 0, claudeOutput: 0, claudeCacheRead: 0, codexInput: 0, codexOutput: 0, codexCacheRead: 0, codexCacheCreation: 0, codebuddyInput: 0, codebuddyOutput: 0, codebuddyCacheRead: 0, codebuddyCacheCreation: 0 }
        cur.codebuddyInput += (vals.input || 0)
        cur.codebuddyOutput += (vals.output || 0)
        cur.codebuddyCacheRead += (vals.cacheRead || 0)
        cur.codebuddyCacheCreation += (vals.cacheCreation || 0)
        dateAgg.set(date, cur)
      }
    }
  }

  // 生成最近 N 天的数组（含零值填充）
  const result = []
  const currentDate = new Date()
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(currentDate)
    d.setDate(d.getDate() - i)
    const dateStr = formatDateLocal(d.getTime())
    const agg = dateAgg.get(dateStr)
    const displayDate = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

    if (agg) {
      result.push({
        date: displayDate,
        dateFull: dateStr,
        claudeInput: agg.claudeInput,
        claudeOutput: agg.claudeOutput,
        claudeCacheRead: agg.claudeCacheRead,
        codexInput: agg.codexInput,
        codexOutput: agg.codexOutput,
        codexCacheRead: agg.codexCacheRead,
        codexCacheCreation: agg.codexCacheCreation,
        codebuddyInput: agg.codebuddyInput || 0,
        codebuddyOutput: agg.codebuddyOutput || 0,
        codebuddyCacheRead: agg.codebuddyCacheRead || 0,
        codebuddyCacheCreation: agg.codebuddyCacheCreation || 0,
        totalInput: agg.claudeInput + agg.codexInput + (agg.codebuddyInput || 0),
        totalOutput: agg.claudeOutput + agg.codexOutput + (agg.codebuddyOutput || 0),
        totalCache: agg.claudeCacheRead + agg.codexCacheRead + (agg.codebuddyCacheRead || 0),
      })
    } else {
      result.push({
        date: displayDate,
        dateFull: dateStr,
        claudeInput: 0, claudeOutput: 0, claudeCacheRead: 0,
        codexInput: 0, codexOutput: 0, codexCacheRead: 0, codexCacheCreation: 0,
        codebuddyInput: 0, codebuddyOutput: 0, codebuddyCacheRead: 0, codebuddyCacheCreation: 0,
        totalInput: 0, totalOutput: 0, totalCache: 0,
      })
    }
  }

  _trendCache.set(days, { time: now, data: result })
  return result
}

// ==================== 最近项目 ====================

let _recentProjectCache = null
let _recentProjectCacheTime = 0
const RECENT_PROJECT_TTL = 30000 // 30s

function getRecentProject() {
  const now = Date.now()
  if (_recentProjectCache && now - _recentProjectCacheTime < RECENT_PROJECT_TTL) {
    return _recentProjectCache
  }

  const candidates = []

  // 读取 Claude panel state
  try {
    const userData = app.getPath('userData')
    const claudeStatePath = path.join(userData, 'claude-panel-state.json')
    if (fs.existsSync(claudeStatePath)) {
      const raw = fs.readFileSync(claudeStatePath, 'utf8')
      const state = JSON.parse(raw)
      const projects = state?.projects || []
      for (const proj of projects) {
        const chats = proj?.chats || []
        const derivedName = proj.cwd ? proj.cwd.split(/[\\/]/).pop() || '' : ''
        for (const chat of chats) {
          const ts = chat.updatedAt || chat.createdAt
          if (ts) {
            candidates.push({
              agentType: 'claudeCode',
              agentName: 'Claude Code',
              agentColor: '#D97757',
              projectName: derivedName || proj.name || '未命名项目',
              chatName: chat.name || '新对话',
              cwd: proj.cwd || '',
              projectId: proj.id,
              chatId: chat.id ?? '',
              sessionId: chat.cliSessionId || chat.sessionId || '',
              updatedAt: ts,
            })
          }
        }
      }
    }
  } catch (_) {}

  // 读取 Codex panel state
  try {
    const codexStatePath = getCodexPanelStateReadCandidates().find(candidate => fs.existsSync(candidate))
    if (codexStatePath) {
      const raw = fs.readFileSync(codexStatePath, 'utf8')
      const state = JSON.parse(raw)
      const projects = state?.projects || []
      for (const proj of projects) {
        const chats = proj?.chats || []
        const derivedName = proj.cwd ? proj.cwd.replace(/\\/g, '/').split('/').filter(Boolean).pop() || '' : ''
        for (const chat of chats) {
          const ts = chat.updatedAt || chat.createdAt
          if (ts) {
            candidates.push({
              agentType: 'codex',
              agentName: 'GPT Codex',
              agentColor: '#74AA9C',
              projectName: derivedName || proj.name || '未命名项目',
              chatName: chat.name || '新对话',
              cwd: proj.cwd || '',
              projectId: proj.id,
              chatId: chat.id ?? '',
              sessionId: chat.cliSessionId || chat.sessionId || '',
              updatedAt: ts,
            })
          }
        }
      }
    }
  } catch (_) {}

  if (candidates.length === 0) {
    const result = { hasRecent: false, projects: [] }
    _recentProjectCache = result
    _recentProjectCacheTime = now
    return result
  }

  // 按 updatedAt 降序，取前 5 条（同一项目+对话去重）
  candidates.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
  const seen = new Set()
  const top = []
  for (const c of candidates) {
    const key = `${c.agentType}|${c.projectName}|${c.chatName}`
    if (seen.has(key)) continue
    seen.add(key)
    top.push(c)
    if (top.length >= 5) break
  }

  const result = {
    hasRecent: true,
    projects: top,
  }
  _recentProjectCache = result
  _recentProjectCacheTime = now
  return result
}

// ==================== IPC 注册 ====================

function setupHomeMetricsHandlers(ipcMain) {
  ipcMain.handle(CORE_CHANNELS.HOME_GET_TODAY_STATS, async () => {
    try {
      return await getTodayStats()
    } catch (e) {
      console.error('[homeMetrics] getTodayStats error:', e.message)
      return {
        claude: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0, sessionCount: 0 },
        codex: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0, sessionCount: 0 },
        codebuddy: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0, sessionCount: 0 },
        combined: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0 },
      }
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

module.exports = {
  setupHomeMetricsHandlers,
  getTodayStats,
  getTokenTrend,
  getRecentProject,
  __test__: {
    parseClaudeLines,
    parseCodexLines,
    parseCodebuddyLines,
    estimateClaudeCost,
    estimateCodexCost,
    getClaudeDateMap,
    getCodexDateMap,
    getCodebuddyDateMap,
    resetDateScanStateForTest,
    setScanChunkBytesForTest(value) {
      _scanChunkBytesForTest = value
    },
  },
}
