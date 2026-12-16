'use strict'

/**
 * 首页用量统计（homeMetrics）“按日小计 + 新增字节”的差分测试。
 *
 * 背景（2026-12）：首页一次 7 天 / 30 天趋势会把时间窗内所有转录整份读入并永久缓存行数组
 * （本机 1.5 GB 以上常驻主进程堆）。现在只保留按日小计：Claude 转录从末尾往前读到时间窗之外，
 * Codex rollout 首次流式读一遍，之后都只处理新增字节。CodeBuddy 转录与 Claude 同构
 * （projects/<项目>/<会话>.jsonl，每个 assistant 行是一次独立请求、时间戳单调递增），
 * 走与 Claude 同一套尾部倒扫 + 新增字节。
 *
 * 这里在隔离的 HOME 里造出跨多天的 Claude / Codex / CodeBuddy 转录，与“改动前的整份解析算法”（ref*，
 * 逐字搬自当时的 homeMetrics.js）对比：
 *   - Claude / CodeBuddy 时间窗内每一天的小计完全相同；窗口变大再往前补读；新增字节只加一次
 *   - Codex 按日小计（累计值的相邻差分）完全相同，含增量追加、写到一半的残行、截断 / 替换
 *   - 首页“今日用量”和“N 天趋势”的最终数字与旧实现相同
 *   - 时间窗之外的旧文件不会被整份读
 */

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const homeMetrics = require('../packages/agent/electron/homeMetrics')
const { normalizeClaudeUsage, normalizeCodexUsage } = require('../packages/agent/electron/tokenMetrics/normalizer')
const scan = require('../packages/agent/electron/shared/jsonlScan')

const t = homeMetrics.__test__
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-home-tail-scan-'))
const ISO_HOME = path.join(TMP_ROOT, 'home')
const REAL_HOMEDIR = os.homedir
fs.mkdirSync(ISO_HOME, { recursive: true })
os.homedir = () => ISO_HOME

const FIELDS = ['input', 'output', 'cacheRead', 'cacheCreation']

// ==================== 基准：改动前（git HEAD）的整份解析算法 ====================

function refFormatDate(ts) {
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function refStartOfLocalDay(offsetDays = 0) {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - offsetDays)
  return d.getTime()
}

function refToday() {
  return refFormatDate(Date.now())
}

function refHasUsageFields(usage) {
  if (!usage || typeof usage !== 'object') return false
  return ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cached_input_tokens', 'cache_creation_input_tokens']
    .some(key => Object.prototype.hasOwnProperty.call(usage, key))
}

function refAddToDate(dateMap, ts, inp, out, cr, cc) {
  if (!ts) return
  const d = refFormatDate(ts)
  const cur = dateMap.get(d) || { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }
  cur.input += inp
  cur.output += out
  cur.cacheRead += cr
  cur.cacheCreation += cc
  dateMap.set(d, cur)
}

function refParseClaudeLines(lines) {
  let totalInput = 0
  let totalOutput = 0
  let totalCacheRead = 0
  let totalCacheCreation = 0
  let hasStop = false
  let hasUsage = false
  const dateMap = new Map()
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line)
      const ts = parsed.timestamp
      if (parsed.type === 'assistant' && parsed.message?.usage) {
        const u = parsed.message.usage
        const model = parsed.model_name || parsed.model || parsed.message?.model || ''
        const normalized = normalizeClaudeUsage(u, model)
        const inp = normalized.inputTokens || 0
        const out = u.output_tokens || 0
        const cr = normalized.cacheReadTokens || 0
        const cc = normalized.cacheCreationTokens || 0
        hasUsage = true
        totalInput += inp
        totalOutput += out
        totalCacheRead += cr
        totalCacheCreation += cc
        refAddToDate(dateMap, ts, inp, out, cr, cc)
        if (parsed.message.stop_reason) hasStop = true
      }
    } catch (_) {}
  }
  return { input: totalInput, output: totalOutput, cacheRead: totalCacheRead, cacheCreation: totalCacheCreation, dateMap, hasStop, hasUsage }
}

function refParseCodexLines(lines) {
  let totalInput = 0
  let totalOutput = 0
  let totalCacheRead = 0
  let totalCacheCreation = 0
  let hasTokens = false
  const dateMap = new Map()
  let lastInp = 0
  let lastOut = 0
  let lastCr = 0
  let lastCc = 0
  let lastTs = null
  let sawTotalUsage = false
  let previousTotalNorm = null
  let fallbackInput = 0
  let fallbackOutput = 0
  let fallbackCacheRead = 0
  let fallbackCacheCreation = 0
  const fallbackDateMap = new Map()
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line)
      const ts = parsed.timestamp ? (typeof parsed.timestamp === 'number' ? parsed.timestamp : Date.parse(parsed.timestamp)) : null
      if (parsed.type === 'event_msg' && parsed.payload?.type === 'token_count') {
        const info = parsed.payload?.info || parsed.info || {}
        const usage = info.total_token_usage || {}
        const lastUsage = info.last_token_usage || {}
        hasTokens = true
        if (refHasUsageFields(usage)) {
          sawTotalUsage = true
          const norm = normalizeCodexUsage(usage)
          const delta = previousTotalNorm
            ? {
                inputTokens: Math.max(0, norm.inputTokens - previousTotalNorm.inputTokens),
                outputTokens: Math.max(0, norm.outputTokens - previousTotalNorm.outputTokens),
                cacheReadTokens: Math.max(0, norm.cacheReadTokens - previousTotalNorm.cacheReadTokens),
                cacheCreationTokens: Math.max(0, norm.cacheCreationTokens - previousTotalNorm.cacheCreationTokens),
              }
            : norm
          lastInp = norm.inputTokens
          lastOut = norm.outputTokens
          lastCr = norm.cacheReadTokens
          lastCc = norm.cacheCreationTokens
          lastTs = ts
          refAddToDate(dateMap, ts, delta.inputTokens, delta.outputTokens, delta.cacheReadTokens, delta.cacheCreationTokens)
          previousTotalNorm = norm
        } else if (!sawTotalUsage && refHasUsageFields(lastUsage)) {
          const norm = normalizeCodexUsage(lastUsage)
          fallbackInput += norm.inputTokens
          fallbackOutput += norm.outputTokens
          fallbackCacheRead += norm.cacheReadTokens
          fallbackCacheCreation += norm.cacheCreationTokens
          if (ts) {
            const d = refFormatDate(ts)
            const cur = fallbackDateMap.get(d) || { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }
            cur.input += norm.inputTokens
            cur.output += norm.outputTokens
            cur.cacheRead += norm.cacheReadTokens
            cur.cacheCreation += norm.cacheCreationTokens
            fallbackDateMap.set(d, cur)
          }
        }
      }
    } catch (_) {}
  }
  if (sawTotalUsage) {
    totalInput = lastInp
    totalOutput = lastOut
    totalCacheRead = lastCr
    totalCacheCreation = lastCc
  } else if (hasTokens) {
    totalInput = fallbackInput
    totalOutput = fallbackOutput
    totalCacheRead = fallbackCacheRead
    totalCacheCreation = fallbackCacheCreation
    for (const [date, vals] of fallbackDateMap) dateMap.set(date, vals)
  }
  void lastTs
  return { input: totalInput, output: totalOutput, cacheRead: totalCacheRead, cacheCreation: totalCacheCreation, dateMap, hasTokens }
}

function refEstimateClaudeCost(input, output, cacheRead, cacheCreation) {
  const regularInput = Math.max(0, input - cacheCreation)
  return (regularInput / 1e6) * 3.0 + (output / 1e6) * 15.0 + (cacheRead / 1e6) * 0.3 + (cacheCreation / 1e6) * 3.75
}

function refEstimateCodexCost(input, output, cacheRead) {
  return (input / 1e6) * 1.25 + (output / 1e6) * 10.0 + (cacheRead / 1e6) * 0.125
}

/** 改动前（CodeBuddy 接入首页统计时）的整份解析算法，逐字搬自当时的 homeMetrics.js。 */
function refParseCodebuddyLines(lines) {
  let totalInput = 0, totalOutput = 0, totalCacheRead = 0, totalCacheCreation = 0
  const dateMap = new Map()

  function addToDate(ts, inp, out, cr, cc) {
    if (!ts) return
    const d = refFormatDate(ts)
    const cur = dateMap.get(d) || { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }
    cur.input += inp
    cur.output += out
    cur.cacheRead += cr
    cur.cacheCreation += cc
    dateMap.set(d, cur)
  }

  for (const line of lines) {
    try {
      const parsed = JSON.parse(line)
      if (parsed.type !== 'message' || parsed.role !== 'assistant') continue
      const usage = parsed.message?.usage
      if (!usage || typeof usage !== 'object') continue
      const ts = typeof parsed.timestamp === 'number'
        ? parsed.timestamp
        : (parsed.timestamp ? Date.parse(parsed.timestamp) : null)

      const inp = Number(usage.input_tokens || 0)
      const out = Number(usage.output_tokens || 0)
      const cr = Number(usage.cache_read_input_tokens || 0)
      const cc = Number(usage.cache_creation_input_tokens || 0)
      totalInput += inp
      totalOutput += out
      totalCacheRead += cr
      totalCacheCreation += cc
      addToDate(ts, inp, out, cr, cc)
    } catch (_) {}
  }

  return { input: totalInput, output: totalOutput, cacheRead: totalCacheRead, cacheCreation: totalCacheCreation, dateMap }
}

/** 与 homeMetrics 相同的目录遍历深度：Claude / CodeBuddy 2 层；Codex 3 层（真实布局 <年>/<月>/<日>/）。 */
const CODEBUDDY_SESSIONS_DEPTH = 2
const CODEX_SESSIONS_DEPTH = 3
function refWalkDir(dir, maxDepth, cb) {
  if (maxDepth < 0) return
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch (_) { return }
  for (const e of entries) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      refWalkDir(full, maxDepth - 1, cb)
    } else if (e.name.endsWith('.jsonl')) {
      cb(full, e)
    }
  }
}

function refReadLines(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8').split('\n').filter(l => l.trim())
  } catch (_) {
    return []
  }
}

function refHasDateStats(todayStats) {
  return Boolean(todayStats) && (todayStats.input > 0 || todayStats.output > 0 || todayStats.cacheRead > 0 || todayStats.cacheCreation > 0)
}

/** 改动前的 getTodayStats。 */
function refTodayStats() {
  const today = refToday()
  const claudeProjectsDir = path.join(ISO_HOME, '.claude', 'projects')
  const codexSessionsDir = path.join(ISO_HOME, '.codex', 'sessions')
  const claude = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0, sessionCount: 0 }
  const codex = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0, sessionCount: 0 }
  if (fs.existsSync(claudeProjectsDir)) {
    refWalkDir(claudeProjectsDir, 2, (filePath) => {
      let stat
      try { stat = fs.statSync(filePath) } catch (_) { return }
      if (refFormatDate(stat.mtimeMs) !== today) return
      const lines = refReadLines(filePath)
      if (!lines.length) return
      const todayStats = refParseClaudeLines(lines).dateMap.get(today)
      if (refHasDateStats(todayStats)) {
        claude.inputTokens += todayStats.input
        claude.outputTokens += todayStats.output
        claude.cacheReadTokens += todayStats.cacheRead
        claude.cacheCreationTokens += todayStats.cacheCreation
        claude.sessionCount++
      }
    })
  }
  claude.costUsd = refEstimateClaudeCost(claude.inputTokens, claude.outputTokens, claude.cacheReadTokens, claude.cacheCreationTokens)
  if (fs.existsSync(codexSessionsDir)) {
    refWalkDir(codexSessionsDir, CODEX_SESSIONS_DEPTH, (filePath) => {
      let stat
      try { stat = fs.statSync(filePath) } catch (_) { return }
      if (refFormatDate(stat.mtimeMs) !== today) return
      const lines = refReadLines(filePath)
      if (!lines.length) return
      const todayStats = refParseCodexLines(lines).dateMap.get(today)
      if (refHasDateStats(todayStats)) {
        codex.inputTokens += todayStats.input
        codex.outputTokens += todayStats.output
        codex.cacheReadTokens += todayStats.cacheRead
        codex.cacheCreationTokens += todayStats.cacheCreation
        codex.sessionCount++
      }
    })
  }
  codex.costUsd = refEstimateCodexCost(codex.inputTokens, codex.outputTokens, codex.cacheReadTokens)
  // CodeBuddy：成本不估算（第三方渠道单价各异），costUsd 恒 0
  const codebuddyProjectsDir = path.join(ISO_HOME, '.codebuddy', 'projects')
  const codebuddy = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0, sessionCount: 0 }
  if (fs.existsSync(codebuddyProjectsDir)) {
    refWalkDir(codebuddyProjectsDir, CODEBUDDY_SESSIONS_DEPTH, (filePath) => {
      let stat
      try { stat = fs.statSync(filePath) } catch (_) { return }
      if (refFormatDate(stat.mtimeMs) !== today) return
      const lines = refReadLines(filePath)
      if (!lines.length) return
      const todayStats = refParseCodebuddyLines(lines).dateMap.get(today)
      if (refHasDateStats(todayStats)) {
        codebuddy.inputTokens += todayStats.input
        codebuddy.outputTokens += todayStats.output
        codebuddy.cacheReadTokens += todayStats.cacheRead
        codebuddy.cacheCreationTokens += todayStats.cacheCreation
        codebuddy.sessionCount++
      }
    })
  }
  // Antigravity 是表驱动化后新增的第四个 provider；本用例的隔离 HOME 没有它的日志，
  // 因此显式期望一个全零分块，同时继续逐项对比原有三家与旧实现。
  const antigravity = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0, sessionCount: 0 }
  return {
    claude,
    codex,
    codebuddy,
    antigravity,
    combined: {
      inputTokens: claude.inputTokens + codex.inputTokens + codebuddy.inputTokens + antigravity.inputTokens,
      outputTokens: claude.outputTokens + codex.outputTokens + codebuddy.outputTokens + antigravity.outputTokens,
      cacheReadTokens: claude.cacheReadTokens + codex.cacheReadTokens + codebuddy.cacheReadTokens + antigravity.cacheReadTokens,
      cacheCreationTokens: claude.cacheCreationTokens + codex.cacheCreationTokens + codebuddy.cacheCreationTokens + antigravity.cacheCreationTokens,
      costUsd: claude.costUsd + codex.costUsd + codebuddy.costUsd + antigravity.costUsd,
    },
  }
}

/** 改动前的 getTokenTrend。 */
function refTokenTrend(days) {
  const claudeProjectsDir = path.join(ISO_HOME, '.claude', 'projects')
  const codexSessionsDir = path.join(ISO_HOME, '.codex', 'sessions')
  const codebuddyProjectsDir = path.join(ISO_HOME, '.codebuddy', 'projects')
  const cutoffTs = refStartOfLocalDay(Math.max(days - 1, 0))
  const dateAgg = new Map()
  const emptyAgg = () => ({ claudeInput: 0, claudeOutput: 0, claudeCacheRead: 0, codexInput: 0, codexOutput: 0, codexCacheRead: 0, codexCacheCreation: 0, codebuddyInput: 0, codebuddyOutput: 0, codebuddyCacheRead: 0, codebuddyCacheCreation: 0, antigravityInput: 0, antigravityOutput: 0, antigravityCacheRead: 0, antigravityCacheCreation: 0 })
  if (fs.existsSync(claudeProjectsDir)) {
    refWalkDir(claudeProjectsDir, 2, (filePath) => {
      let stat
      try { stat = fs.statSync(filePath) } catch (_) { return }
      if (stat.mtimeMs < cutoffTs) return
      const lines = refReadLines(filePath)
      if (!lines.length) return
      for (const [date, vals] of refParseClaudeLines(lines).dateMap) {
        const cur = dateAgg.get(date) || emptyAgg()
        cur.claudeInput += vals.input
        cur.claudeOutput += vals.output
        cur.claudeCacheRead += (vals.cacheRead || 0)
        dateAgg.set(date, cur)
      }
    })
  }
  if (fs.existsSync(codexSessionsDir)) {
    refWalkDir(codexSessionsDir, CODEX_SESSIONS_DEPTH, (filePath) => {
      let stat
      try { stat = fs.statSync(filePath) } catch (_) { return }
      if (stat.mtimeMs < cutoffTs) return
      const lines = refReadLines(filePath)
      if (!lines.length) return
      for (const [date, vals] of refParseCodexLines(lines).dateMap) {
        const cur = dateAgg.get(date) || emptyAgg()
        cur.codexInput += vals.input
        cur.codexOutput += vals.output
        cur.codexCacheRead += (vals.cacheRead || 0)
        cur.codexCacheCreation += (vals.cacheCreation || 0)
        dateAgg.set(date, cur)
      }
    })
  }
  if (fs.existsSync(codebuddyProjectsDir)) {
    refWalkDir(codebuddyProjectsDir, CODEBUDDY_SESSIONS_DEPTH, (filePath) => {
      let stat
      try { stat = fs.statSync(filePath) } catch (_) { return }
      if (stat.mtimeMs < cutoffTs) return
      const lines = refReadLines(filePath)
      if (!lines.length) return
      for (const [date, vals] of refParseCodebuddyLines(lines).dateMap) {
        const cur = dateAgg.get(date) || emptyAgg()
        cur.codebuddyInput += (vals.input || 0)
        cur.codebuddyOutput += (vals.output || 0)
        cur.codebuddyCacheRead += (vals.cacheRead || 0)
        cur.codebuddyCacheCreation += (vals.cacheCreation || 0)
        dateAgg.set(date, cur)
      }
    })
  }
  const result = []
  const currentDate = new Date()
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(currentDate)
    d.setDate(d.getDate() - i)
    const dateStr = refFormatDate(d.getTime())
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
        antigravityInput: agg.antigravityInput,
        antigravityOutput: agg.antigravityOutput,
        antigravityCacheRead: agg.antigravityCacheRead,
        antigravityCacheCreation: agg.antigravityCacheCreation,
        totalInput: agg.claudeInput + agg.codexInput + (agg.codebuddyInput || 0) + agg.antigravityInput,
        totalOutput: agg.claudeOutput + agg.codexOutput + (agg.codebuddyOutput || 0) + agg.antigravityOutput,
        totalCache: agg.claudeCacheRead + agg.codexCacheRead + (agg.codebuddyCacheRead || 0) + agg.antigravityCacheRead,
      })
    } else {
      result.push({
        date: displayDate,
        dateFull: dateStr,
        claudeInput: 0, claudeOutput: 0, claudeCacheRead: 0,
        codexInput: 0, codexOutput: 0, codexCacheRead: 0, codexCacheCreation: 0,
        codebuddyInput: 0, codebuddyOutput: 0, codebuddyCacheRead: 0, codebuddyCacheCreation: 0,
        antigravityInput: 0, antigravityOutput: 0, antigravityCacheRead: 0, antigravityCacheCreation: 0,
        totalInput: 0, totalOutput: 0, totalCache: 0,
      })
    }
  }
  return result
}

// ==================== 生成器 ====================

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const MODELS = ['claude-opus-4-8', 'claude-sonnet-4-6', 'claude-haiku-4-5', 'deepseek-v4-pro', '']
const NOW = Date.now()

/** 某一天的本地 0 点往前 offsetDays。 */
function startOfDay(offsetDays) {
  const d = new Date(NOW)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - offsetDays)
  return d.getTime()
}

/**
 * 一份 Claude 转录的行（旧 → 新，时间戳随文件顺序递增）。dayOffsets 是“几天前”的列表，
 * 每天若干条请求。行形态：user / assistant 的 message 在 type 之前，tool_result 行占大头。
 */
function generateClaudeRows(seed, dayOffsets) {
  const rand = mulberry32(seed)
  const int = (min, max) => min + Math.floor(rand() * (max - min + 1))
  const pick = (list) => list[int(0, list.length - 1)]
  let counter = 0
  const id = () => `s${seed}-${(counter += 1)}`
  const rows = []
  let clock = 0
  const sorted = [...dayOffsets].sort((a, b) => b - a)
  for (const offset of sorted) {
    const base = startOfDay(offset)
    // 当天 0:30 之后的某个时刻；今天不能晚于现在
    const latest = Math.min(base + 5 * 3600000, NOW - 120000)
    let ts = base + int(30, 120) * 60000
    if (ts > latest) ts = latest
    clock = Math.max(clock, ts)
    rows.push(`{"parentUuid":"p${id()}","isSidechain":false,"cwd":"D:\\\\home","timestamp":"${new Date(clock).toISOString()}","sessionId":"sess${seed}","version":"2.1.306","gitBranch":"main","message":{"role":"user","content":"第 ${counter} 个问题"},"uuid":"${id()}","type":"user"}`)
    const requests = int(1, 6)
    for (let r = 0; r < requests; r += 1) {
      clock += int(5, 600) * 1000
      const model = pick(MODELS)
      rows.push(`{"parentUuid":"p${id()}","isSidechain":false,"cwd":"D:\\\\home","timestamp":"${new Date(clock).toISOString()}","sessionId":"sess${seed}","version":"2.1.306","gitBranch":"main","message":{"model":${JSON.stringify(model || 'claude-sonnet-4-6')},"id":"msg_${id()}","type":"message","role":"assistant","content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn","usage":{"input_tokens":${int(0, 3000)},"cache_creation_input_tokens":${int(0, 9000)},"cache_read_input_tokens":${int(0, 150000)},"output_tokens":${int(0, 1200)}}},"uuid":"${id()}","type":"assistant"}`)
      if (rand() < 0.7) {
        const size = rand() < 0.75 ? int(40, 1500) : int(6000, 20000)
        rows.push(`{"parentUuid":"p${id()}","isSidechain":false,"cwd":"D:\\\\home","timestamp":"${new Date(clock).toISOString()}","sessionId":"sess${seed}","version":"2.1.306","gitBranch":"main","message":{"role":"user","content":[{"tool_use_id":"toolu_${id()}","type":"tool_result","content":"${'x'.repeat(size)}"}]},"uuid":"${id()}","type":"user"}`)
      }
    }
  }
  return rows
}

/** 一份 Codex rollout 的行：累计 token_count 的相邻差分 + 各种无关行。 */
function generateCodexRows(seed, dayOffsets, { fallbackOnly = false } = {}) {
  const rand = mulberry32(seed)
  const int = (min, max) => min + Math.floor(rand() * (max - min + 1))
  let counter = 0
  const id = () => `r${seed}-${(counter += 1)}`
  const rows = []
  let clock = 0
  const sorted = [...dayOffsets].sort((a, b) => b - a)
  for (const offset of sorted) {
    const base = startOfDay(offset)
    const latest = Math.min(base + 5 * 3600000, NOW - 120000)
    let ts = base + int(30, 120) * 60000
    if (ts > latest) ts = latest
    clock = Math.max(clock, ts)
    rows.push(`{"timestamp":"${new Date(clock).toISOString()}","type":"session_meta","payload":{"id":"sess${seed}","timestamp":"${new Date(clock).toISOString()}","cwd":"D:\\\\home","origin":"codex_cli_rs","cli_version":"0.50.0"}}`)
    rows.push(`{"timestamp":"${new Date(clock).toISOString()}","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"第 ${counter} 个问题"}]}}`)
    let total = fallbackOnly ? null : { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 }
    const events = int(2, 7)
    for (let e = 0; e < events; e += 1) {
      clock += int(5, 300) * 1000
      const iso = new Date(clock).toISOString()
      rows.push(`{"timestamp":"${iso}","type":"turn_context","payload":{"cwd":"D:\\\\home","approval_policy":"on-request","model":"gpt-5.1"}}`)
      if (rand() < 0.5) {
        rows.push(`{"timestamp":"${iso}","type":"response_item","payload":{"type":"function_call_output","output":"${'y'.repeat(int(40, 4000))}"}}`)
      }
      // Codex 的 input_tokens 含命中缓存的部分（input_tokens ≥ cached_input_tokens）
      const regularInput = int(1, 2000)
      const cachedInput = int(0, 60000)
      const lastUsage = { input_tokens: regularInput + cachedInput, cached_input_tokens: cachedInput, output_tokens: int(0, 800) }
      if (rand() < 0.1) {
        // info 为空：不影响统计
        rows.push(`{"timestamp":"${iso}","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":null}}`)
        continue
      }
      if (total) {
        total = {
          input_tokens: total.input_tokens + lastUsage.input_tokens,
          cached_input_tokens: total.cached_input_tokens + lastUsage.cached_input_tokens,
          output_tokens: total.output_tokens + lastUsage.output_tokens,
        }
        rows.push(`{"timestamp":"${iso}","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":${JSON.stringify(total)},"last_token_usage":${JSON.stringify(lastUsage)},"model_context_window":272000},"rate_limits":null}}`)
      } else {
        rows.push(`{"timestamp":"${iso}","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":${JSON.stringify(lastUsage)},"model_context_window":272000},"rate_limits":null}}`)
      }
    }
    rows.push('')
  }
  return rows
}

/**
 * 一份 CodeBuddy 转录的行（旧 → 新，时间戳为毫秒数字、随文件顺序递增）。行形态是 Responses 风格
 * （按本机真实转录核实）：session-meta、user / assistant message、reasoning、function_call_result、
 * file-history-snapshot。一部分 assistant 行不带 usage（流式分块的内容行），工具结果行占大头。
 */
function generateCodebuddyRows(seed, dayOffsets) {
  const rand = mulberry32(seed)
  const int = (min, max) => min + Math.floor(rand() * (max - min + 1))
  let counter = 0
  const id = () => `cb${seed}-${(counter += 1)}`
  const rows = []
  let clock = 0
  const sorted = [...dayOffsets].sort((a, b) => b - a)
  for (const offset of sorted) {
    const base = startOfDay(offset)
    // 当天 0:30 之后的某个时刻；今天不能晚于现在
    const latest = Math.min(base + 5 * 3600000, NOW - 120000)
    let ts = base + int(30, 120) * 60000
    if (ts > latest) ts = latest
    clock = Math.max(clock, ts)
    rows.push(`{"id":"${id()}","timestamp":${clock},"type":"session-meta","sessionId":"sess${seed}","contextWindow":200000}`)
    rows.push(`{"id":"${id()}","parentId":null,"timestamp":${clock},"type":"message","role":"user","content":[{"type":"input_text","text":"第 ${counter} 个问题"}],"sessionId":"sess${seed}","cwd":"D:\\\\home"}`)
    const requests = int(1, 6)
    for (let r = 0; r < requests; r += 1) {
      clock += int(5, 600) * 1000
      rows.push(`{"id":"${id()}","parentId":"p${id()}","timestamp":${clock},"type":"reasoning","content":[{"type":"text","text":"想一想"}],"sessionId":"sess${seed}"}`)
      // usage 四字段直接读取：total_tokens 不参与统计
      const input = int(0, 3000)
      const output = int(0, 1200)
      const cacheRead = int(0, 150000)
      const cacheCreation = int(0, 9000)
      const usage = { input_tokens: input, output_tokens: output, total_tokens: input + output + cacheRead, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheCreation }
      // 少数请求行没有可用时间戳：合计里算它，但归不进任何一天（旧实现与新实现同一口径）
      const stamp = rand() < 0.1 ? '"timestamp":"not-a-date",' : `"timestamp":${clock},`
      rows.push(`{"id":"${id()}","parentId":"p${id()}",${stamp}"type":"message","role":"assistant","content":[{"type":"output_text","text":"ok"}],"status":"completed","message":{"usage":${JSON.stringify(usage)}},"sessionId":"sess${seed}"}`)
      if (rand() < 0.3) {
        // 不带 usage 的分块内容行：不是一次请求，不参与统计
        rows.push(`{"id":"${id()}","parentId":"p${id()}","timestamp":${clock},"type":"message","role":"assistant","content":[{"type":"output_text","text":"分块"}],"status":"completed","sessionId":"sess${seed}"}`)
      }
      if (rand() < 0.7) {
        const size = rand() < 0.75 ? int(40, 1500) : int(6000, 20000)
        rows.push(`{"id":"${id()}","parentId":"p${id()}","timestamp":${clock},"type":"function_call_result","callId":"call_${id()}","name":"Bash","output":"${'x'.repeat(size)}","status":"completed","sessionId":"sess${seed}"}`)
      }
      if (rand() < 0.3) {
        rows.push(`{"timestamp":${clock},"type":"file-history-snapshot","messageId":"m${id()}","isSnapshotUpdate":false,"snapshot":{"trackedFileBackups":{}},"cwd":"D:\\\\home"}`)
      }
    }
  }
  return rows
}

// ==================== 工具 ====================

function writeLines(file, lines) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${lines.join('\n')}\n`)
}

/** 旧实现看到的行：split('\n') 去掉空白行；末尾写到一半的残行新实现不处理，同样去掉。 */
function completeLines(file) {
  const raw = fs.readFileSync(file, 'utf8')
  const parts = raw.split('\n')
  if (raw.length > 0 && !raw.endsWith('\n')) parts.pop()
  return parts.filter(line => line.trim())
}

function dateMapToObject(map) {
  return Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, vals]) => [date, { ...vals }]))
}

function startOfDate(date) {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y, m - 1, d).getTime()
}

function emptyDay() {
  return { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }
}

/**
 * 尾部倒扫（Claude / CodeBuddy 共用）按日小计的契约：时间窗内的每一天与整份解析完全相同；
 * 窗口起点那一天和更早的日期只可能多算进“停止块”里的几条，不会超过整天的小计。
 * @param {(lines: string[]) => { dateMap: Map }} [refParse] 整份解析的基准（默认 Claude）
 */
function assertTailScannedDateMapWithinContract(map, file, cutoffTs, label, refParse = refParseClaudeLines) {
  const full = refParse(completeLines(file)).dateMap
  const object = dateMapToObject(map)
  const expectedFull = dateMapToObject(full)
  for (const [date, vals] of Object.entries(object)) {
    const whole = expectedFull[date] || emptyDay()
    for (const field of FIELDS) {
      assert.ok(vals[field] <= whole[field], `${label}: ${date}.${field} 不超过整天的小计（${vals[field]} > ${whole[field]}）`)
      if (startOfDate(date) >= cutoffTs) {
        assert.equal(vals[field], whole[field], `${label}: 时间窗内 ${date}.${field} 与整份解析相同`)
      }
    }
  }
  for (const [date, vals] of Object.entries(expectedFull)) {
    if (startOfDate(date) >= cutoffTs && vals !== emptyDay()) {
      assert.deepEqual(object[date] || emptyDay(), vals, `${label}: 时间窗内 ${date} 的小计存在且相同`)
    }
  }
}

// ==================== 用例 ====================

async function runClaudeDateMapWindowsTest() {
  const file = path.join(TMP_ROOT, 'claude-windows.jsonl')
  const rows = generateClaudeRows(301, [0, 1, 3, 6, 9, 15, 28, 33, 45])
  writeLines(file, rows)
  const fullObject = dateMapToObject(refParseClaudeLines(completeLines(file)).dateMap)
  assert.ok(Object.keys(fullObject).length >= 7, `用例前提：跨了多天（${Object.keys(fullObject).length} 天）`)

  for (const chunkBytes of [null, 4096, 333]) {
    t.setScanChunkBytesForTest(chunkBytes)
    t.resetDateScanStateForTest()
    const cutoffs = [refStartOfLocalDay(0), refStartOfLocalDay(6), refStartOfLocalDay(29), refStartOfLocalDay(89)]
    // 窗口从小到大：7 天 → 30 天需要往前补读
    for (const cutoffTs of cutoffs) {
      const map = await t.getClaudeDateMap(file, cutoffTs)
      assertTailScannedDateMapWithinContract(map, file, cutoffTs, `chunk=${chunkBytes} cutoff=${new Date(cutoffTs).toISOString()}`)
    }
    // 与“直接按最大窗口算”的结果一致
    const grown = dateMapToObject(await t.getClaudeDateMap(file, refStartOfLocalDay(89)))
    t.resetDateScanStateForTest()
    const fresh = dateMapToObject(await t.getClaudeDateMap(file, refStartOfLocalDay(89)))
    assert.deepEqual(Object.keys(grown), Object.keys(fresh), `chunk=${chunkBytes}: 窗口逐级变大后覆盖的日期与一次算完相同`)
    for (const date of Object.keys(fresh)) {
      assert.deepEqual(grown[date], fresh[date], `chunk=${chunkBytes}: ${date} 的小计与一次算完相同`)
    }
  }
  t.setScanChunkBytesForTest(null)
  void fullObject
}

async function runClaudeDateMapIncrementalTest() {
  for (const [seed, chunkBytes] of [[410, null], [411, 4096], [412, 211]]) {
    const file = path.join(TMP_ROOT, `claude-grow-${seed}.jsonl`)
    const rows = generateClaudeRows(seed, [2, 1])
    writeLines(file, rows)
    t.setScanChunkBytesForTest(chunkBytes)
    t.resetDateScanStateForTest()
    const cutoff = refStartOfLocalDay(0)
    const label = `Claude 增量 seed=${seed} chunk=${chunkBytes}`
    const first = await t.getClaudeDateMap(file, cutoff)
    assertTailScannedDateMapWithinContract(first, file, cutoff, `${label} 初始`)

    // 今天的新行：逐条追加，一部分先写半行
    const more = generateClaudeRows(seed + 1000, [0])
    const todayStart = startOfDay(0)
    for (const line of more) {
      if (line.length > 200 && line.length % 2 === 0) {
        fs.appendFileSync(file, line.slice(0, Math.floor(line.length / 3)))
        // 残行不算：与“只算完整行”的整份解析比较（今天的小计此时不含残行所在的那条请求）
        const during = await t.getClaudeDateMap(file, cutoff)
        assertTailScannedDateMapWithinContract(during, file, cutoff, `${label} 写到一半`)
        fs.appendFileSync(file, `${line.slice(Math.floor(line.length / 3))}\n`)
      } else {
        fs.appendFileSync(file, `${line}\n`)
      }
      const after = await t.getClaudeDateMap(file, cutoff)
      assertTailScannedDateMapWithinContract(after, file, cutoff, `${label} 追加后`)
    }
    // 时间窗只含今天：今天的小计必须与整份解析逐项相同
    const finalMap = dateMapToObject(await t.getClaudeDateMap(file, cutoff))
    const expected = dateMapToObject(refParseClaudeLines(completeLines(file)).dateMap)
    assert.deepEqual(finalMap[refToday()], expected[refToday()], `${label}: 今天的小计与整份解析相同`)
    assert.ok((expected[refToday()]?.input || 0) > 0, `${label}: 用例前提：今天有小计`)
    // 窗口扩大到 3 天：前两天的也补齐
    const threeDays = dateMapToObject(await t.getClaudeDateMap(file, refStartOfLocalDay(2)))
    for (const date of Object.keys(expected)) {
      if (startOfDate(date) >= todayStart - 2 * 86400000) assert.deepEqual(threeDays[date], expected[date], `${label}: ${date} 的小计与整份解析相同`)
    }
    // 文件没变：不读盘
    scan.takeReadBytesForTest()
    await t.getClaudeDateMap(file, refStartOfLocalDay(2))
    assert.equal(scan.takeReadBytesForTest(), 0, `${label}: 文件没变时不读盘`)
  }
  t.setScanChunkBytesForTest(null)
}

async function runClaudeDateMapStaleFilesTest() {
  // 旧文件（所有请求都早于时间窗）：读一小块就停
  const oldFile = path.join(TMP_ROOT, 'claude-old.jsonl')
  writeLines(oldFile, generateClaudeRows(77, [40, 50, 60, 70]))
  t.setScanChunkBytesForTest(1024)
  t.resetDateScanStateForTest()
  scan.takeReadBytesForTest()
  const oldMap = await t.getClaudeDateMap(oldFile, refStartOfLocalDay(6))
  const oldRead = scan.takeReadBytesForTest()
  assert.equal(dateMapToObject(oldMap)[refToday()], undefined, '旧文件对今天没有贡献')
  assert.ok(oldRead < 8 * 1024, `旧文件只读开头一小块（读了 ${oldRead} 字节，文件 ${fs.statSync(oldFile).size} 字节）`)

  // 末尾是一长段没有请求的工具输出：要越过它们找到时间窗内的请求
  const tailFile = path.join(TMP_ROOT, 'claude-tail.jsonl')
  const padding = 'z'.repeat(1400)
  const trailing = Array.from({ length: 12 }, (_, i) =>
    `{"parentUuid":"p${i}","cwd":"D:\\\\home","timestamp":"${new Date(NOW - 60000).toISOString()}","message":{"role":"user","content":[{"tool_use_id":"t${i}","type":"tool_result","content":"${padding}"}]},"type":"user"}`)
  writeLines(tailFile, [...generateClaudeRows(78, [0]), ...trailing])
  t.resetDateScanStateForTest()
  const tailMap = dateMapToObject(await t.getClaudeDateMap(tailFile, refStartOfLocalDay(0)))
  const tailExpected = dateMapToObject(refParseClaudeLines(completeLines(tailFile)).dateMap)
  assert.deepEqual(tailMap[refToday()], tailExpected[refToday()], '末尾一长段没有请求的行不影响今天的小计')

  // 连续太多块都没有请求行时停止（有界读取的代价：约 16 块，默认分块下约 57 MB 没有请求才触发）
  const veryLongTail = path.join(TMP_ROOT, 'claude-long-tail.jsonl')
  writeLines(veryLongTail, [...generateClaudeRows(79, [0]), ...Array.from({ length: 40 }, (_, i) => trailing[i % trailing.length].replace(`t${i % trailing.length}`, `u${i}`))])
  t.resetDateScanStateForTest()
  const longMap = dateMapToObject(await t.getClaudeDateMap(veryLongTail, refStartOfLocalDay(0)))
  assert.equal(longMap[refToday()], undefined, '超过空白块上限后不再往前找（文档化的限制）')
  t.setScanChunkBytesForTest(null)
}

async function runCodexDateMapDifferentialTest() {
  for (const [seed, chunkBytes, options] of [[901, null, {}], [902, 4096, {}], [903, 97, { fallbackOnly: true }]]) {
    const file = path.join(TMP_ROOT, `codex-${seed}.jsonl`)
    const rows = generateCodexRows(seed, [0, 1, 4, 12], options)
    writeLines(file, rows)
    t.setScanChunkBytesForTest(chunkBytes)
    t.resetDateScanStateForTest()
    const label = `Codex seed=${seed} chunk=${chunkBytes}`

    const asObject = (map) => dateMapToObject(map)
    assert.deepEqual(asObject(await t.getCodexDateMap(file)), asObject(refParseCodexLines(completeLines(file)).dateMap), `${label}: 按日小计与整份解析相同`)
    const expected = refParseCodexLines(completeLines(file))
    assert.ok(Object.keys(asObject(expected.dateMap)).length >= 3, `${label}: 用例前提：跨了多天`)
    assert.ok([...expected.dateMap.values()].some(day => day.input > 0 && day.output > 0 && day.cacheRead > 0), `${label}: 用例前提：有小计`)

    // 新增（含半行写入）：累计值继续差分。追加的行带累计值：即使原文件只有回退口径的行
    // （fallbackOnly），也要和旧实现一样在出现累计值行后丢弃回退口径的日期
    const more = generateCodexRows(seed + 1000, [0])
    for (const line of more) {
      if (line.length > 200 && line.length % 2 === 0) {
        fs.appendFileSync(file, line.slice(0, Math.floor(line.length / 2)))
        assert.deepEqual(asObject(await t.getCodexDateMap(file)), asObject(refParseCodexLines(completeLines(file)).dateMap), `${label}: 写到一半时只算完整行`)
        fs.appendFileSync(file, `${line.slice(Math.floor(line.length / 2))}\n`)
      } else {
        fs.appendFileSync(file, line ? `${line}\n` : '\n')
      }
      assert.deepEqual(asObject(await t.getCodexDateMap(file)), asObject(refParseCodexLines(completeLines(file)).dateMap), `${label}: 追加后`)
    }

    // 文件没变：不读盘
    scan.takeReadBytesForTest()
    await t.getCodexDateMap(file)
    assert.equal(scan.takeReadBytesForTest(), 0, `${label}: 文件没变时不读盘`)

    // 截断 / 同大小替换（mtime 变了）：丢弃状态重建
    writeLines(file, generateCodexRows(seed + 2000, [0, 2]))
    assert.deepEqual(asObject(await t.getCodexDateMap(file)), asObject(refParseCodexLines(completeLines(file)).dateMap), `${label}: 截断后`)
    const before = fs.statSync(file)
    // 每个 output_tokens 的末位数字换一个（位数不变，所以文件大小不变；直接改原文，保留空行）
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/"output_tokens":(\d+)/g, (match, digits) =>
      `"output_tokens":${digits.length > 1 ? digits.slice(0, -1) : ''}${(Number(digits.slice(-1)) + 1) % 10}`))
    assert.equal(fs.statSync(file).size, before.size, `${label}: 用例前提：替换后大小不变`)
    const future = new Date(before.mtimeMs + 7000)
    fs.utimesSync(file, future, future)
    assert.deepEqual(asObject(await t.getCodexDateMap(file)), asObject(refParseCodexLines(completeLines(file)).dateMap), `${label}: 同大小替换后`)

    // 按行数组的入口仍然可用且结果相同
    const lines = completeLines(file)
    assert.deepEqual(asObject(t.parseCodexLines(lines).dateMap), asObject(refParseCodexLines(lines).dateMap), `${label}: parseCodexLines`)
    assert.deepEqual(
      { ...t.parseCodexLines(lines), dateMap: undefined },
      { ...refParseCodexLines(lines), dateMap: undefined },
      `${label}: parseCodexLines 合计`
    )
    assert.equal(t.parseCodexLines([]).hasTokens, false)
    assert.equal(t.parseCodexLines(['not json']).hasTokens, false)
  }
  t.setScanChunkBytesForTest(null)
}

async function runParseClaudeLinesDifferentialTest() {
  const file = path.join(TMP_ROOT, 'claude-lines.jsonl')
  writeLines(file, generateClaudeRows(555, [0, 5]))
  const lines = completeLines(file)
  const actual = t.parseClaudeLines(lines)
  const expected = refParseClaudeLines(lines)
  assert.deepEqual(dateMapToObject(actual.dateMap), dateMapToObject(expected.dateMap))
  assert.deepEqual({ ...actual, dateMap: undefined }, { ...expected, dateMap: undefined })
  assert.deepEqual({ ...t.parseClaudeLines([]), dateMap: undefined }, { ...refParseClaudeLines([]), dateMap: undefined })
  // 非请求行不参与
  assert.deepEqual(dateMapToObject(t.parseClaudeLines(['{"type":"user"}', 'not json', '{"type":"event_msg","payload":{"type":"token_count"}}']).dateMap), {})
}

/**
 * CodeBuddy 按日小计（与 Claude 共用尾部倒扫 + 新增字节）与整份解析的差分：
 *   - 多种分块下，窗口逐级变大（7 → 90 天）时时间窗内每天的小计与整份解析相同，窗口外不超过整天
 *   - 今天逐行追加（一部分先写半行）：今天的小计始终等于“只算完整行”的整份解析；窗口变大往前补读
 *   - 文件没变不读盘；旧文件只读末尾一小块；截断 / 同大小替换（mtime 变了）丢弃状态重建
 *   - parseCodebuddyLines（整份解析入口）与改动前逐项相同
 */
async function runCodebuddyDateMapDifferentialTest() {
  const codebuddyLabel = (chunkBytes, cutoffTs) => `CodeBuddy chunk=${chunkBytes} cutoff=${new Date(cutoffTs).toISOString()}`
  const codebuddyContract = (map, file, cutoffTs, label) =>
    assertTailScannedDateMapWithinContract(map, file, cutoffTs, label, refParseCodebuddyLines)

  // ---- 窗口逐级变大 ----
  const file = path.join(TMP_ROOT, 'codebuddy-windows.jsonl')
  writeLines(file, generateCodebuddyRows(601, [0, 1, 3, 6, 9, 15, 28, 33, 45]))
  assert.ok(Object.keys(dateMapToObject(refParseCodebuddyLines(completeLines(file)).dateMap)).length >= 7, '用例前提：跨了多天')
  for (const chunkBytes of [null, 4096, 333]) {
    t.setScanChunkBytesForTest(chunkBytes)
    t.resetDateScanStateForTest()
    const cutoffs = [refStartOfLocalDay(0), refStartOfLocalDay(6), refStartOfLocalDay(29), refStartOfLocalDay(89)]
    for (const cutoffTs of cutoffs) {
      const map = await t.getCodebuddyDateMap(file, cutoffTs)
      codebuddyContract(map, file, cutoffTs, codebuddyLabel(chunkBytes, cutoffTs))
    }
    // 与“直接按最大窗口算”的结果一致
    const grown = dateMapToObject(await t.getCodebuddyDateMap(file, refStartOfLocalDay(89)))
    t.resetDateScanStateForTest()
    const fresh = dateMapToObject(await t.getCodebuddyDateMap(file, refStartOfLocalDay(89)))
    assert.deepEqual(Object.keys(grown), Object.keys(fresh), `chunk=${chunkBytes}: 窗口逐级变大后覆盖的日期与一次算完相同`)
    for (const date of Object.keys(fresh)) {
      assert.deepEqual(grown[date], fresh[date], `chunk=${chunkBytes}: ${date} 的小计与一次算完相同`)
    }
  }

  // ---- 今天逐行追加（含半行写入）+ 窗口变大 + 文件没变不读盘 ----
  const todayStart = startOfDay(0)
  for (const [seed, chunkBytes] of [[610, null], [611, 4096], [612, 211]]) {
    const growFile = path.join(TMP_ROOT, `codebuddy-grow-${seed}.jsonl`)
    writeLines(growFile, generateCodebuddyRows(seed, [2, 1]))
    t.setScanChunkBytesForTest(chunkBytes)
    t.resetDateScanStateForTest()
    const cutoff = refStartOfLocalDay(0)
    const label = `CodeBuddy 增量 seed=${seed} chunk=${chunkBytes}`
    codebuddyContract(await t.getCodebuddyDateMap(growFile, cutoff), growFile, cutoff, `${label} 初始`)

    const more = generateCodebuddyRows(seed + 1000, [0])
    for (const line of more) {
      if (line.length > 200 && line.length % 2 === 0) {
        fs.appendFileSync(growFile, line.slice(0, Math.floor(line.length / 3)))
        // 残行不算：与“只算完整行”的整份解析比较
        codebuddyContract(await t.getCodebuddyDateMap(growFile, cutoff), growFile, cutoff, `${label} 写到一半`)
        fs.appendFileSync(growFile, `${line.slice(Math.floor(line.length / 3))}\n`)
      } else {
        fs.appendFileSync(growFile, `${line}\n`)
      }
      codebuddyContract(await t.getCodebuddyDateMap(growFile, cutoff), growFile, cutoff, `${label} 追加后`)
    }
    // 时间窗只含今天：今天的小计必须与整份解析逐项相同
    const finalMap = dateMapToObject(await t.getCodebuddyDateMap(growFile, cutoff))
    const expected = dateMapToObject(refParseCodebuddyLines(completeLines(growFile)).dateMap)
    assert.deepEqual(finalMap[refToday()], expected[refToday()], `${label}: 今天的小计与整份解析相同`)
    assert.ok((expected[refToday()]?.input || 0) > 0, `${label}: 用例前提：今天有小计`)
    // 窗口扩大到 3 天：前两天的也补齐
    const threeDays = dateMapToObject(await t.getCodebuddyDateMap(growFile, refStartOfLocalDay(2)))
    for (const date of Object.keys(expected)) {
      if (startOfDate(date) >= todayStart - 2 * 86400000) assert.deepEqual(threeDays[date], expected[date], `${label}: ${date} 的小计与整份解析相同`)
    }
    // 文件没变：不读盘
    scan.takeReadBytesForTest()
    await t.getCodebuddyDateMap(growFile, refStartOfLocalDay(2))
    assert.equal(scan.takeReadBytesForTest(), 0, `${label}: 文件没变时不读盘`)

    // 截断（文件变小）：丢弃状态重建，与整份解析相同。截到一半的完整行，保证比已扫描的偏移小
    const complete = completeLines(growFile)
    const before = fs.statSync(growFile)
    writeLines(growFile, complete.slice(0, Math.floor(complete.length / 2)))
    assert.ok(fs.statSync(growFile).size < before.size, `${label}: 用例前提：截断后文件变小`)
    const truncatedCutoff = refStartOfLocalDay(2)
    const truncatedMap = dateMapToObject(await t.getCodebuddyDateMap(growFile, truncatedCutoff))
    const truncatedExpected = dateMapToObject(refParseCodebuddyLines(completeLines(growFile)).dateMap)
    for (const date of Object.keys(truncatedExpected)) {
      assert.deepEqual(truncatedMap[date], truncatedExpected[date], `${label}: 截断后 ${date} 的小计与整份解析相同`)
    }
    // 同大小替换（mtime 变了）：丢弃状态重建。把每个 output_tokens 的末位数字换一个（位数不变）
    const beforeReplace = fs.statSync(growFile)
    fs.writeFileSync(growFile, fs.readFileSync(growFile, 'utf8').replace(/"output_tokens":(\d+)/g, (match, digits) =>
      `"output_tokens":${digits.length > 1 ? digits.slice(0, -1) : ''}${(Number(digits.slice(-1)) + 1) % 10}`))
    assert.equal(fs.statSync(growFile).size, beforeReplace.size, `${label}: 用例前提：替换后大小不变`)
    const future = new Date(beforeReplace.mtimeMs + 7000)
    fs.utimesSync(growFile, future, future)
    const replacedMap = dateMapToObject(await t.getCodebuddyDateMap(growFile, truncatedCutoff))
    const replacedExpected = dateMapToObject(refParseCodebuddyLines(completeLines(growFile)).dateMap)
    for (const date of Object.keys(replacedExpected)) {
      assert.deepEqual(replacedMap[date], replacedExpected[date], `${label}: 同大小替换后 ${date} 的小计与整份解析相同`)
    }
    assert.notDeepEqual(replacedMap, truncatedMap, `${label}: 用例前提：替换改变了小计`)
  }

  // ---- 旧文件不整份读：按生产的默认分块，倒扫首块固定 256KB（jsonlScan FIRST_CHUNK_BYTES），
  //      所有请求都早于时间窗的旧文件读完首块就停，读盘量与文件大小无关 ----
  const oldFile = path.join(TMP_ROOT, 'codebuddy-old.jsonl')
  writeLines(oldFile, generateCodebuddyRows(677, Array.from({ length: 90 }, (_, i) => 10 + i)))
  t.setScanChunkBytesForTest(null)
  t.resetDateScanStateForTest()
  const oldSize = fs.statSync(oldFile).size
  assert.ok(oldSize > 2 * 256 * 1024, `用例前提：旧文件远大于倒扫首块（${oldSize} 字节）`)
  scan.takeReadBytesForTest()
  const oldMap = await t.getCodebuddyDateMap(oldFile, refStartOfLocalDay(6))
  const oldRead = scan.takeReadBytesForTest()
  assert.equal(dateMapToObject(oldMap)[refToday()], undefined, '旧文件对今天没有贡献')
  assert.ok(oldRead <= 256 * 1024 + 1, `旧文件只读末尾首块就停（读了 ${oldRead} 字节，文件 ${oldSize} 字节）`)
  assert.ok(oldRead < oldSize / 2, `旧文件没有被整份读（读了 ${oldRead} 字节，文件 ${oldSize} 字节）`)

  // 末尾是一长段没有请求的工具结果（默认分块下首块被占满、要继续往前找）：要越过它们找到时间窗内的请求
  const tailFile = path.join(TMP_ROOT, 'codebuddy-tail.jsonl')
  const padding = 'z'.repeat(1400)
  const trailing = Array.from({ length: 200 }, (_, i) =>
    `{"id":"r${i}","parentId":"p${i}","timestamp":${NOW - 60000},"type":"function_call_result","callId":"call_t${i}","name":"Bash","output":"${padding}","status":"completed","sessionId":"sess678"}`)
  writeLines(tailFile, [...generateCodebuddyRows(678, [0]), ...trailing])
  t.resetDateScanStateForTest()
  const tailMap = dateMapToObject(await t.getCodebuddyDateMap(tailFile, refStartOfLocalDay(0)))
  const tailExpected = dateMapToObject(refParseCodebuddyLines(completeLines(tailFile)).dateMap)
  assert.deepEqual(tailMap[refToday()], tailExpected[refToday()], '末尾一长段工具结果行不影响今天的小计')

  // ---- parseCodebuddyLines：与改动前逐项相同 ----
  const lines = completeLines(file)
  const actualLines = t.parseCodebuddyLines(lines)
  const expectedLines = refParseCodebuddyLines(lines)
  assert.deepEqual(dateMapToObject(actualLines.dateMap), dateMapToObject(expectedLines.dateMap), 'parseCodebuddyLines 按日小计')
  assert.deepEqual({ ...actualLines, dateMap: undefined }, { ...expectedLines, dateMap: undefined }, 'parseCodebuddyLines 合计')
  assert.deepEqual({ ...t.parseCodebuddyLines([]), dateMap: undefined }, { ...refParseCodebuddyLines([]), dateMap: undefined }, 'parseCodebuddyLines 空输入')
  assert.deepEqual(dateMapToObject(t.parseCodebuddyLines(['not json', 'null', '{"type":"message","role":"user"}', '{"type":"message","role":"assistant","content":[]}']).dateMap), {}, '非请求行不参与')
  t.setScanChunkBytesForTest(null)
}

async function runHomeStatsAndTrendTest() {
  // 距午夜太近时“今天”会在用例执行中翻转，跳过（概率极低）
  if (startOfDay(-1) - Date.now() < 3 * 60000) return

  const claudeDirA = path.join(ISO_HOME, '.claude', 'projects', 'proj-a')
  const claudeDirB = path.join(ISO_HOME, '.claude', 'projects', 'proj-b')
  const codexDir = path.join(ISO_HOME, '.codex', 'sessions')
  writeLines(path.join(claudeDirA, 'sess-a1.jsonl'), generateClaudeRows(1, [0, 1, 2, 5, 10, 20, 29]))
  writeLines(path.join(claudeDirA, 'sess-a2.jsonl'), generateClaudeRows(2, [0, 3, 8, 35]))
  writeLines(path.join(claudeDirB, 'sess-b1.jsonl'), generateClaudeRows(3, [1, 4, 12]))
  // 超过遍历深度的 Claude 文件不参与（与旧实现一致）
  writeLines(path.join(claudeDirB, 'deeper', 'sess-deep.jsonl'), generateClaudeRows(4, [0]))
  // Codex 的真实布局是 <年>/<月>/<日>/rollout-*.jsonl（在 sessions 下第 3 层）；
  // 此前只找 1 层，一个文件都找不到，首页 Codex 统计一直是 0
  const codexToday = new Date(NOW)
  const codexDayDir = path.join(codexDir, String(codexToday.getFullYear()), String(codexToday.getMonth() + 1).padStart(2, '0'), String(codexToday.getDate()).padStart(2, '0'))
  writeLines(path.join(codexDir, 'rollout-c1.jsonl'), generateCodexRows(5, [0, 2, 9, 25]))
  writeLines(path.join(codexDir, '2026', 'rollout-c2.jsonl'), generateCodexRows(6, [0, 1, 6]))
  writeLines(path.join(codexDayDir, 'rollout-real-layout.jsonl'), generateCodexRows(7, [0]))
  // CodeBuddy 的布局与 Claude 同构：<项目>/<会话>.jsonl（在 projects 下第 2 层）；
  // 再深一层（第 3 层）的文件超出遍历深度，新旧实现都不统计
  const codebuddyDir = path.join(ISO_HOME, '.codebuddy', 'projects', 'proj-cb')
  writeLines(path.join(codebuddyDir, 'sess-cb1.jsonl'), generateCodebuddyRows(21, [0, 1, 2, 5, 10, 20, 29]))
  writeLines(path.join(codebuddyDir, 'sess-cb2.jsonl'), generateCodebuddyRows(22, [0, 3, 8, 35]))
  writeLines(path.join(codebuddyDir, 'deeper', 'deeper2', 'sess-deep.jsonl'), generateCodebuddyRows(23, [0]))

  t.setScanChunkBytesForTest(4096)
  t.resetDateScanStateForTest()
  const expectedToday = refTodayStats()
  assert.ok(expectedToday.claude.inputTokens > 0, '用例前提：今天有 Claude 用量')
  assert.ok(expectedToday.codex.inputTokens > 0, '用例前提：今天有 Codex 用量')
  assert.ok(expectedToday.codebuddy.inputTokens > 0, '用例前提：今天有 CodeBuddy 用量')
  assert.equal(expectedToday.codex.sessionCount, 3, '用例前提：3 个 Codex 文件都被找到（含真实布局 <年>/<月>/<日>/ 下的那个）')
  assert.equal(expectedToday.codebuddy.sessionCount, 2, '用例前提：2 个 CodeBuddy 文件被找到（超出遍历深度的那个不算）')
  assert.deepEqual(await homeMetrics.getTodayStats(), expectedToday, '今日用量与旧实现相同')

  for (const days of [7, 30]) {
    const expectedTrend = refTokenTrend(days)
    assert.ok(expectedTrend.some(day => day.claudeInput > 0), `用例前提：${days} 天趋势里有 Claude 用量`)
    assert.ok(expectedTrend.some(day => day.codexInput > 0), `用例前提：${days} 天趋势里有 Codex 用量`)
    assert.ok(expectedTrend.some(day => day.codebuddyInput > 0), `用例前提：${days} 天趋势里有 CodeBuddy 用量`)
    assert.deepEqual(await homeMetrics.getTokenTrend(days), expectedTrend, `${days} 天趋势与旧实现相同`)
  }
  // 趋势缓存 30 秒：同一个天数直接返回缓存
  assert.equal(await homeMetrics.getTokenTrend(7), await homeMetrics.getTokenTrend(7), '趋势结果被缓存')

  // 今天继续使用：今日用量随之增长（与旧实现相同）
  writeLines(path.join(claudeDirA, 'sess-a1.jsonl'), generateClaudeRows(1, [0, 1, 2, 5, 10, 20, 29]).concat(generateClaudeRows(11, [0])))
  fs.appendFileSync(path.join(codexDir, 'rollout-c1.jsonl'), `${generateCodexRows(15, [0]).join('\n')}\n`)
  // CodeBuddy：cb1 只追加新行（走新增字节），cb2 整份重写（签名变化）
  fs.appendFileSync(path.join(codebuddyDir, 'sess-cb1.jsonl'), `${generateCodebuddyRows(31, [0]).join('\n')}\n`)
  writeLines(path.join(codebuddyDir, 'sess-cb2.jsonl'), generateCodebuddyRows(22, [0, 3, 8, 35]).concat(generateCodebuddyRows(32, [0])))
  const grownToday = await homeMetrics.getTodayStats()
  assert.deepEqual(grownToday, refTodayStats(), '新增用量后的今日用量与旧实现相同')
  assert.ok(grownToday.claude.inputTokens > expectedToday.claude.inputTokens, '用例前提：Claude 今日用量增长了')
  assert.ok(grownToday.codex.inputTokens > expectedToday.codex.inputTokens, '用例前提：Codex 今日用量增长了')
  assert.ok(grownToday.codebuddy.inputTokens > expectedToday.codebuddy.inputTokens, '用例前提：CodeBuddy 今日用量增长了')
  t.setScanChunkBytesForTest(null)
}

async function run() {
  await runParseClaudeLinesDifferentialTest()
  await runClaudeDateMapWindowsTest()
  await runClaudeDateMapIncrementalTest()
  await runClaudeDateMapStaleFilesTest()
  await runCodexDateMapDifferentialTest()
  await runCodebuddyDateMapDifferentialTest()
  await runHomeStatsAndTrendTest()
  console.log('home metrics tail scan tests passed')
}

run().then(() => {
  os.homedir = REAL_HOMEDIR
  fs.rmSync(TMP_ROOT, { recursive: true, force: true })
}).catch(async error => {
  console.error(error)
  process.exitCode = 1
  os.homedir = REAL_HOMEDIR
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }) } catch (_) {}
})
