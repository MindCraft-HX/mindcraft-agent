'use strict'

// E2E：主进程不再整份读取会话转录（长会话把主进程堆撑到上限后瞬间退出，所有会话同时断开）
//
// 全程隔离：MindCraft userData / HOME / 工作目录都是临时目录；API 流量只指向本脚本内置的本地假
// Anthropic 端点（dummy token，无外网请求、无真实密钥、不复制真实 DB）。
//
// Usage:
//   node tests/e2e/repro-claude-transcript-tail-scan.cjs <exe> <fixed|broken> [--repo <repoRoot>] [--mb <n>] [--keep]
//     [--repo <repoRoot>]  exe 为 electron.exe 时必填（非打包：electron.exe <repo>）
//     [--mb <n>]           合成转录的目标大小（MB），默认 fixed=100、broken=50
//     [--keep]             结束后保留临时目录（排障用）
//
// 流程：
//   1. 在隔离 HOME 里造一份约 --mb MB 的合成会话转录（构成对齐真实转录：约九成是 api-request-blob 与
//      tool_result 行，只有少量 assistant 请求行），外加几份跨多天的转录和一个 Codex rollout
//      （放在真实布局 sessions/<年>/<月>/<日>/ 下；首页统计用）
//   2. 启动应用：先在首页核对 loadTodayStats / loadTokenTrend(7|30)
//   3. 打开大会话：核对状态栏数据源 claudeAgentQueryMetrics 的本轮 token / 费用 / 时长 / 上下文
//   4. 在大会话里真实发一轮（Claude Code CLI --resume 这份大转录，假端点回复）：核对运行中的指标推送
//      和结束后的本轮数字
//   全程用一个独立的 PowerShell 进程每秒采样主进程私有内存；每次驱动调用记录耗时（主进程被阻塞时
//   驱动调用会变慢）。
//
// 期望值来自“改动前的整份解析算法”（下面的 old*，逐字搬自 git HEAD 的 claudeMetrics.js /
// homeMetrics.js），所以 fixed 与 broken 的数字都必须与它相同；两者的差别只在内存与耗时。

const { spawn, spawnSync } = require('child_process')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const { createWebContentsProxy } = require('./e2e-hook-client.cjs')
const { capturePage } = require('./e2e-driver.cjs')
const { normalizeClaudeUsage, normalizeCodexUsage } = require('../../packages/agent/electron/tokenMetrics/normalizer')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const SECRET_RE = /(sk-[A-Za-z0-9_-]{4,})|api[_-]?key|authorization|bearer|access[_-]?token/ig
// 隔离实例不得继承宿主进程（可能是编排会话）的 Claude / Anthropic 变量与真实端点凭据
const SCRUB_ENV_RE = /^(CLAUDE|ANTHROPIC)|^MINDCRAFT_(API_KEY|SEED_DB_PATH|DEV_BOOTSTRAP_FROM_PROD)$/i
const MODEL = 'GLM-5.3'
const FAKE_INPUT_TOKENS = 23000
const FAKE_OUTPUT_TOKENS = 456
const SETTLE_MS = 4000

function scrub(value, max = 400) {
  if (typeof value !== 'string') return value
  return value.replace(SECRET_RE, '[redacted]').slice(0, max)
}

function log(record) {
  console.log(JSON.stringify(record))
}

function toSafe(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : 0
}

function near(a, b, tolerance = 1e-9) {
  return Math.abs(Number(a) - Number(b)) <= tolerance
}

// ==================== 基准：改动前的整份解析算法（git HEAD） ====================

function oldIsToolResultOnly(content) {
  return Array.isArray(content) && content.length > 0 && content.every(block => block?.type === 'tool_result')
}

function oldIsBoundary(entry) {
  if (!entry || typeof entry !== 'object') return false
  if (entry.type === 'queue-operation' && typeof entry.content === 'string' && entry.content.trim()) return true
  if (entry.type !== 'user') return false
  const content = entry.message?.content ?? entry.content
  if (oldIsToolResultOnly(content)) return false
  if (typeof content === 'string') {
    const text = content.trim()
    return Boolean(text && text !== '[Request interrupted by user]')
  }
  if (!Array.isArray(content)) return false
  return content.some(block => {
    if (block?.type !== 'text' || !block.text) return false
    const text = String(block.text).trim()
    if (!text || text === '[Request interrupted by user]') return false
    return !text.startsWith('<system-reminder') && !text.startsWith('<environment_context') && !text.startsWith('<ide_')
  })
}

function oldCostUsd(inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens) {
  const perMillion = { input: 3.0, output: 15.0, cacheRead: 0.3, cacheCreation: 3.75 }
  const regularInputTokens = Math.max(0, inputTokens - cacheCreationTokens)
  return (regularInputTokens / 1e6 * perMillion.input) +
    (outputTokens / 1e6 * perMillion.output) +
    (cacheReadTokens / 1e6 * perMillion.cacheRead) +
    (cacheCreationTokens / 1e6 * perMillion.cacheCreation)
}

/** 旧 collectClaudeTokenMetricsFromLines 的“最后一条真实用户消息之后”口径（rows 是逐行解析后的对象）。 */
function oldTurnMetrics(rows) {
  if (!rows.length) return null
  let start = -1
  rows.forEach((row, index) => { if (oldIsBoundary(row)) start = index })
  const inScope = start < 0 ? rows : rows.slice(start)
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheCreationTokens = 0
  let lastUserTimestamp = null
  let lastTurnDurationMs = null
  let latestContext = 0
  for (const row of rows) {
    if (oldIsBoundary(row) && row.timestamp) lastUserTimestamp = Date.parse(row.timestamp)
  }
  for (const row of inScope) {
    if (row.type !== 'assistant' || !row.message?.usage) continue
    const normalized = normalizeClaudeUsage(row.message.usage, row.message?.model || '')
    inputTokens += toSafe(normalized.inputTokens)
    outputTokens += toSafe(normalized.outputTokens)
    cacheReadTokens += toSafe(normalized.cacheReadTokens)
    cacheCreationTokens += toSafe(normalized.cacheCreationTokens)
    const context = toSafe(normalized.inputTokens) + toSafe(normalized.cacheReadTokens) + toSafe(normalized.outputTokens)
    if (context > 0) latestContext = context
    if (row.message.stop_reason && lastUserTimestamp !== null && row.timestamp) {
      const end = Date.parse(row.timestamp)
      if (end >= lastUserTimestamp) lastTurnDurationMs = end - lastUserTimestamp
    }
  }
  return {
    inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens,
    contextUsage: latestContext,
    durationMs: lastTurnDurationMs,
    costUsd: oldCostUsd(inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens),
  }
}

function oldFormatDate(ts) {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function oldAddToDate(dateMap, ts, inp, out, cr, cc) {
  if (!ts) return
  const d = oldFormatDate(ts)
  const cur = dateMap.get(d) || { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }
  cur.input += inp
  cur.output += out
  cur.cacheRead += cr
  cur.cacheCreation += cc
  dateMap.set(d, cur)
}

/** 旧 parseClaudeLines 的按日小计（rows 里带 usage 的 assistant 行参与统计）。 */
function oldClaudeDateMap(rows) {
  const dateMap = new Map()
  for (const row of rows) {
    if (row.type !== 'assistant' || !row.message?.usage) continue
    const usage = row.message.usage
    const normalized = normalizeClaudeUsage(usage, row.model_name || row.model || row.message?.model || '')
    oldAddToDate(dateMap, Date.parse(row.timestamp), normalized.inputTokens || 0, usage.output_tokens || 0, normalized.cacheReadTokens || 0, normalized.cacheCreationTokens || 0)
  }
  return dateMap
}

function oldHasUsageFields(usage) {
  if (!usage || typeof usage !== 'object') return false
  return ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cached_input_tokens', 'cache_creation_input_tokens']
    .some(key => Object.prototype.hasOwnProperty.call(usage, key))
}

/** 旧 parseCodexLines 的按日小计（累计值的相邻差分）。 */
function oldCodexDateMap(rows) {
  const dateMap = new Map()
  let previous = null
  for (const row of rows) {
    const usage = row.payload?.info?.total_token_usage
    if (!oldHasUsageFields(usage)) continue
    const norm = normalizeCodexUsage(usage)
    const delta = previous
      ? {
          inputTokens: Math.max(0, norm.inputTokens - previous.inputTokens),
          outputTokens: Math.max(0, norm.outputTokens - previous.outputTokens),
          cacheReadTokens: Math.max(0, norm.cacheReadTokens - previous.cacheReadTokens),
          cacheCreationTokens: Math.max(0, norm.cacheCreationTokens - previous.cacheCreationTokens),
        }
      : norm
    oldAddToDate(dateMap, Date.parse(row.timestamp), delta.inputTokens, delta.outputTokens, delta.cacheReadTokens, delta.cacheCreationTokens)
    previous = norm
  }
  return dateMap
}

/** 旧 getTodayStats / getTokenTrend：files = [{ claudeRows | codexRows }]（时间窗外的文件已按 mtime 排除）。 */
function oldHomeStats(files, { days = null } = {}) {
  const dateAgg = new Map()
  const today = oldFormatDate(Date.now())
  const cutoff = (() => {
    const d = new Date()
    d.setHours(0, 0, 0, 0)
    d.setDate(d.getDate() - (days === null ? 0 : Math.max(days - 1, 0)))
    return d.getTime()
  })()
  let claudeSessionCount = 0
  let codexSessionCount = 0
  const claudeToday = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }
  const codexToday = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }
  for (const file of files) {
    if (file.mtimeMs < cutoff) continue
    const map = file.claudeRows ? oldClaudeDateMap(file.claudeRows) : oldCodexDateMap(file.codexRows)
    const isClaude = Boolean(file.claudeRows)
    const todayStats = map.get(today)
    if (todayStats && (todayStats.input > 0 || todayStats.output > 0 || todayStats.cacheRead > 0 || todayStats.cacheCreation > 0)) {
      const target = isClaude ? claudeToday : codexToday
      target.input += todayStats.input
      target.output += todayStats.output
      target.cacheRead += todayStats.cacheRead
      target.cacheCreation += todayStats.cacheCreation
      if (isClaude) claudeSessionCount += 1
      else codexSessionCount += 1
    }
    for (const [date, vals] of map) {
      const cur = dateAgg.get(date) || { claudeInput: 0, claudeOutput: 0, claudeCacheRead: 0, codexInput: 0, codexOutput: 0, codexCacheRead: 0, codexCacheCreation: 0 }
      if (isClaude) {
        cur.claudeInput += vals.input
        cur.claudeOutput += vals.output
        cur.claudeCacheRead += vals.cacheRead || 0
      } else {
        cur.codexInput += vals.input
        cur.codexOutput += vals.output
        cur.codexCacheRead += vals.cacheRead || 0
        cur.codexCacheCreation += vals.cacheCreation || 0
      }
      dateAgg.set(date, cur)
    }
  }
  const claudeCost = (() => {
    const regular = Math.max(0, claudeToday.input - claudeToday.cacheCreation)
    return (regular / 1e6) * 3.0 + (claudeToday.output / 1e6) * 15.0 + (claudeToday.cacheRead / 1e6) * 0.3 + (claudeToday.cacheCreation / 1e6) * 3.75
  })()
  const codexCost = (codexToday.input / 1e6) * 1.25 + (codexToday.output / 1e6) * 10.0 + (codexToday.cacheRead / 1e6) * 0.125
  const todayStats = {
    claude: { ...claudeToday, costUsd: claudeCost, sessionCount: claudeSessionCount },
    codex: { ...codexToday, costUsd: codexCost, sessionCount: codexSessionCount },
    combined: {
      inputTokens: claudeToday.input + codexToday.input,
      outputTokens: claudeToday.output + codexToday.output,
      cacheReadTokens: claudeToday.cacheRead + codexToday.cacheRead,
      cacheCreationTokens: claudeToday.cacheCreation + codexToday.cacheCreation,
      costUsd: claudeCost + codexCost,
    },
  }
  if (days === null) return { todayStats }
  const result = []
  const currentDate = new Date()
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(currentDate)
    d.setDate(d.getDate() - i)
    const dateStr = oldFormatDate(d.getTime())
    const agg = dateAgg.get(dateStr)
    const displayDate = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    result.push({
      date: displayDate,
      dateFull: dateStr,
      claudeInput: agg?.claudeInput || 0,
      claudeOutput: agg?.claudeOutput || 0,
      claudeCacheRead: agg?.claudeCacheRead || 0,
      codexInput: agg?.codexInput || 0,
      codexOutput: agg?.codexOutput || 0,
      codexCacheRead: agg?.codexCacheRead || 0,
      codexCacheCreation: agg?.codexCacheCreation || 0,
      totalInput: (agg?.claudeInput || 0) + (agg?.codexInput || 0),
      totalOutput: (agg?.claudeOutput || 0) + (agg?.codexOutput || 0),
      totalCache: (agg?.claudeCacheRead || 0) + (agg?.codexCacheRead || 0),
    })
  }
  return { todayStats, trend: result }
}

// ==================== 合成转录 ====================

const FILLER_UNIT = 'The quick brown fox jumps over the lazy dog 0123456789 lorem ipsum dolor sit amet '

function filler(bytes) {
  const pieces = []
  let remaining = bytes
  while (remaining > 0) {
    pieces.push(FILLER_UNIT.slice(0, Math.min(remaining, FILLER_UNIT.length)))
    remaining -= FILLER_UNIT.length
  }
  return pieces.join('')
}

/** 只保留基准算法会用到的行（用户消息 / assistant 请求行），不带大体积内容。 */
function metricView(row) {
  if (row.type === 'user') {
    return { type: 'user', timestamp: row.timestamp, message: { role: 'user', content: row.message.content } }
  }
  if (row.type === 'assistant') {
    return { type: 'assistant', timestamp: row.timestamp, message: { model: row.message.model, usage: row.message.usage, stop_reason: row.message.stop_reason, content: [] } }
  }
  return null
}

/**
 * 写一份大会话转录，返回基准算法需要的行。
 * 构成对齐真实转录：大部分字节是 api-request-blob（CLI 自己的日志，不进上下文）和 tool_result；
 * 真正的请求行（assistant + usage）只占很小一部分。最后一轮是“当前轮”，文件以几条无关行结尾。
 */
function writeGiantTranscript(file, { sid, cwd, model, targetBytes, startMs }) {
  const fd = fs.openSync(file, 'w')
  const metricRows = []
  let size = 0
  let parentUuid = null
  let clock = startMs
  let counter = 0
  const write = (row) => {
    counter += 1
    row.parentUuid = parentUuid
    row.uuid = `${sid}-${counter}`
    parentUuid = row.uuid
    row.isSidechain = false
    row.userType = 'external'
    row.cwd = cwd
    row.sessionId = sid
    row.version = '2.1.306'
    row.gitBranch = 'main'
    row.timestamp = new Date(clock).toISOString()
    clock += 1000
    const text = `${JSON.stringify(row)}\n`
    fs.writeSync(fd, text)
    size += Buffer.byteLength(text)
    const view = metricView(row)
    if (view) metricRows.push(view)
  }
  const userTurn = (text) => write({ type: 'user', message: { role: 'user', content: text } })
  const assistant = (blocks, stopReason, usage) => write({
    type: 'assistant',
    message: { id: `msg_${sid}_${counter}`, type: 'message', role: 'assistant', model, content: blocks, stop_reason: stopReason, usage },
  })
  const toolResult = (toolUseId, bytes) => write({ type: 'user', message: { role: 'user', content: [{ tool_use_id: toolUseId, type: 'tool_result', content: filler(bytes), is_error: false }] } })
  const blob = (bytes) => write({ type: 'api-request-blob', message: { model }, blobType: 'api_request', request: { note: filler(bytes) } })
  const usageOf = (turn, kind) => ({
    input_tokens: 1000 + turn * 7 + kind,
    cache_creation_input_tokens: 100 + turn,
    cache_read_input_tokens: 20000 + turn * 13 + kind * 11,
    output_tokens: 50 + turn + kind,
  })

  const blobBytes = 340 * 1024
  const toolResultBytes = 1500
  let turn = 0
  // 普通轮：用户消息 → 工具调用 → 工具结果 → 收尾回复 → 两条大体积无关行
  while (size < targetBytes - 2 * blobBytes - 32 * 1024) {
    turn += 1
    userTurn(`第 ${turn} 轮请求`)
    assistant([{ type: 'tool_use', id: `toolu_${sid}_${turn}`, name: 'Bash', input: { command: 'echo hi' } }], 'tool_use', usageOf(turn, 1))
    toolResult(`toolu_${sid}_${turn}`, toolResultBytes)
    assistant([{ type: 'text', text: `第 ${turn} 轮完成` }], 'end_turn', usageOf(turn, 2))
    blob(blobBytes)
    blob(blobBytes)
  }
  // 当前轮：30 次工具调用，让本轮的 token 合计足够有辨识度
  userTurn('当前这一轮：把检查脚本完整跑一遍')
  for (let i = 0; i < 30; i += 1) {
    assistant([{ type: 'tool_use', id: `toolu_${sid}_cur_${i}`, name: 'Bash', input: { command: `npm run check -- ${i}` } }], 'tool_use', {
      input_tokens: 3000 + i, cache_creation_input_tokens: 200, cache_read_input_tokens: 40000 + i * 17, output_tokens: 90 + i,
    })
    toolResult(`toolu_${sid}_cur_${i}`, toolResultBytes)
  }
  assistant([{ type: 'text', text: '当前这一轮完成' }], 'end_turn', {
    input_tokens: 2600, cache_creation_input_tokens: 0, cache_read_input_tokens: 46000, output_tokens: 180,
  })
  blob(blobBytes)
  blob(blobBytes)
  fs.closeSync(fd)
  return { size: fs.statSync(file).size, metricRows, rows: counter }
}

function writeSmallClaudeTranscript(file, { sid, cwd, model, dayOffsets, startMsOf }) {
  const lines = []
  const metricRows = []
  const sorted = [...dayOffsets].sort((a, b) => b - a)
  sorted.forEach((offset, dayIndex) => {
    let clock = startMsOf(offset) + 30 * 60000
    const row = (type, message, extra = {}) => {
      const entry = { parentUuid: null, isSidechain: false, userType: 'external', cwd, sessionId: sid, version: '2.1.306', gitBranch: 'main', type, message, uuid: `${sid}-${lines.length + 1}`, timestamp: new Date(clock).toISOString(), ...extra }
      lines.push(JSON.stringify(entry))
      const view = metricView(entry)
      if (view) metricRows.push(view)
      clock += 20000
    }
    row('user', { role: 'user', content: `第 ${dayIndex + 1} 天的请求` })
    for (let i = 0; i < 3; i += 1) {
      row('assistant', { id: `msg_${sid}_${dayIndex}_${i}`, type: 'message', role: 'assistant', model, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: {
        input_tokens: 700 + dayIndex * 3 + i, cache_creation_input_tokens: 20 + i, cache_read_input_tokens: 9000 + dayIndex * 101 + i, output_tokens: 40 + i * 5,
      } })
    }
  })
  fs.writeFileSync(file, `${lines.join('\n')}\n`)
  return metricRows
}

function writeCodexRollout(file, { dayOffsets, startMsOf }) {
  const lines = []
  const rows = []
  const sorted = [...dayOffsets].sort((a, b) => b - a)
  let total = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 }
  sorted.forEach((offset, dayIndex) => {
    let clock = startMsOf(offset) + 40 * 60000
    lines.push(JSON.stringify({ timestamp: new Date(clock).toISOString(), type: 'session_meta', payload: { id: 'rollout-e2e', cwd: 'D:\\e2e' } }))
    for (let i = 0; i < 3; i += 1) {
      clock += 30000
      total = {
        input_tokens: total.input_tokens + 500 + dayIndex * 11 + i,
        cached_input_tokens: total.cached_input_tokens + 300 + dayIndex * 7 + i,
        output_tokens: total.output_tokens + 60 + i,
      }
      const row = { timestamp: new Date(clock).toISOString(), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { ...total }, last_token_usage: { input_tokens: 500, cached_input_tokens: 300, output_tokens: 60 } }, rate_limits: null } }
      lines.push(JSON.stringify(row))
      rows.push(row)
    }
  })
  fs.writeFileSync(file, `${lines.join('\n')}\n`)
  return rows
}

// ==================== 本地假 Anthropic 端点 ====================

function buildSse({ model, text }) {
  const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
  return [
    event('message_start', {
      type: 'message_start',
      message: {
        id: `msg_e2e_${Date.now().toString(36)}`, type: 'message', role: 'assistant', model,
        content: [], stop_reason: null, stop_sequence: null,
        usage: { input_tokens: FAKE_INPUT_TOKENS, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 },
      },
    }),
    event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }),
    event('content_block_stop', { type: 'content_block_stop', index: 0 }),
    event('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: FAKE_OUTPUT_TOKENS } }),
    event('message_stop', { type: 'message_stop' }),
  ].join('')
}

function startFakeAnthropic() {
  const state = { requests: 0, maxBodyBytes: 0 }
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks)
      const url = new URL(req.url, 'http://127.0.0.1')
      if (req.method === 'POST' && /\/v1\/messages$/.test(url.pathname)) {
        state.requests += 1
        state.maxBodyBytes = Math.max(state.maxBodyBytes, raw.length)
        let body = null
        try { body = JSON.parse(raw.toString('utf8')) } catch (_) {}
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        res.end(buildSse({ model: String(body?.model || 'e2e-model'), text: 'TAILSCAN_E2E_ACK：检查跑完了。' }))
        return
      }
      const isCountTokens = req.method === 'POST' && /\/v1\/messages\/count_tokens$/.test(url.pathname)
      const isHello = /\/api\/hello$/.test(url.pathname)
      const payload = isCountTokens ? { input_tokens: 1000 } : (isHello ? { ok: true } : { type: 'error', error: { type: 'not_found_error', message: 'e2e fake endpoint' } })
      res.writeHead(isCountTokens || isHello ? 200 : 404, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
    })
  })
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        state,
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise(done => {
          try { server.closeAllConnections && server.closeAllConnections() } catch (_) {}
          server.close(() => done())
        }),
      })
    })
  })
}

// ==================== 主进程内存采样 ====================

/** 独立的 PowerShell 进程每秒输出一行 "毫秒时间戳,私有字节,工作集"；进程消失时输出 gone。 */
function startMemorySampler(pid) {
  const samples = []
  const script = [
    `$target = ${pid}`,
    'for (;;) {',
    '  $p = Get-Process -Id $target -ErrorAction SilentlyContinue',
    '  if ($p -and -not $p.HasExited) {',
    '    Write-Output (([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()).ToString() + \',\' + $p.PrivateMemorySize64 + \',\' + $p.WorkingSet64)',
    '  } else { Write-Output \'gone\'; break }',
    '  Start-Sleep -Milliseconds 1000',
    '}',
  ].join('\n')
  const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let buffer = ''
  let stderr = ''
  proc.stdout.on('data', chunk => {
    buffer += chunk.toString()
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      index = buffer.indexOf('\n')
      const parts = line.split(',')
      if (parts.length === 3) {
        const sample = { at: Number(parts[0]), privateBytes: Number(parts[1]), workingSet: Number(parts[2]) }
        if (Number.isFinite(sample.at) && sample.privateBytes > 0) samples.push(sample)
      }
    }
  })
  proc.stderr.on('data', chunk => { stderr += chunk.toString() })
  return {
    samples,
    stop: () => {
      try { proc.kill() } catch (_) {}
      return stderr
    },
  }
}

function summarizeMemory(samples, fromMs, toMs) {
  // 采样约每秒一次：阶段窗口前后各放宽一点，很短的阶段也能取到样本
  const window = samples.filter(sample => sample.at >= fromMs - 1500 && sample.at <= toMs + 1500)
  if (!window.length) return null
  const peak = window.reduce((max, sample) => Math.max(max, sample.privateBytes), 0)
  return { samples: window.length, first: window[0].privateBytes, peak, last: window[window.length - 1].privateBytes }
}

/** 某个时刻之前的最后一个采样（作为“做这件事之前”的基线）。 */
function memoryBefore(samples, atMs) {
  let found = null
  for (const sample of samples) {
    if (sample.at > atMs) break
    found = sample
  }
  return found ? { samples: 1, first: found.privateBytes, peak: found.privateBytes, last: found.privateBytes } : null
}

// ==================== 应用驱动 ====================

function claudeNamePart(cwd) {
  return String(cwd).split('').map(char => (/[a-zA-Z0-9]/.test(char) ? char : '-')).join('')
}

function seedPanelState(userData, cwd, sid, filePath) {
  const chat = {
    id: 'chat-tailscan', name: '大转录 E2E', sessionId: `claude::${sid}`, cliSessionId: sid, filePath,
    createdAt: Date.now(), updatedAt: Date.now(), model: MODEL, effort: 'medium',
    thinking: false, messages: [], currentAssistantId: null, taskState: null, metrics: {}, inputHistory: [], runMode: 'edit_automatically',
  }
  const state = {
    projects: [{ id: 'p-tailscan', name: 'tailscan-e2e', cwd, cwdLocked: true, chats: [chat] }],
    activeProjectId: 'p-tailscan',
    activeChatId: chat.id,
    lastCwd: cwd,
  }
  fs.writeFileSync(path.join(userData, 'claude-panel-state.json'), JSON.stringify(state))
}

function buildAppEnv(userData, homeDir, readyFile) {
  const env = {}
  const scrubbed = []
  for (const [key, value] of Object.entries(process.env)) {
    if (SCRUB_ENV_RE.test(key)) { scrubbed.push(key); continue }
    env[key] = value
  }
  return {
    scrubbed,
    env: {
      ...env,
      MINDCRAFT_USER_DATA_DIR: userData,
      MINDCRAFT_E2E_TEST: 'claude-transcript-tail-scan',
      MINDCRAFT_E2E_READY_FILE: readyFile,
      MINDCRAFT_E2E_NO_TRAY: '1',
      MINDCRAFT_E2E_NO_AUTO_UPDATE: '1',
      HOME: homeDir,
      USERPROFILE: homeDir,
    },
  }
}

function boot(exe, userData, homeDir, repo) {
  const unpacked = /^(electron|electron\.exe)$/i.test(path.basename(exe))
  if (unpacked && !repo) throw new Error('--repo <repoRoot> is required when exe is electron.exe')
  const readyFile = path.join(userData, `.e2e-ready-${Date.now()}`)
  // E2E 窗口通常被其它窗口遮住：关掉 Chromium 原生遮挡检测，页面轮询才不会停转
  const OCCLUSION_SWITCH = '--disable-features=CalculateNativeWinOcclusion'
  return new Promise((resolve, reject) => {
    const { env, scrubbed } = buildAppEnv(userData, homeDir, readyFile)
    const proc = spawn(exe, unpacked ? [repo, OCCLUSION_SWITCH] : [OCCLUSION_SWITCH], {
      cwd: unpacked ? repo : path.dirname(exe),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    let stdout = ''
    proc.stderr.on('data', chunk => { stderr += chunk.toString() })
    proc.stdout.on('data', chunk => { stdout += chunk.toString() })
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { proc.kill() } catch (_) {}
      reject(new Error(`App boot timeout: ${scrub(stderr.slice(-400))}`))
    }, 120000)
    const poll = setInterval(() => {
      try {
        if (!fs.existsSync(readyFile)) return
        const readyData = JSON.parse(fs.readFileSync(readyFile, 'utf8'))
        clearInterval(poll)
        clearTimeout(timer)
        settled = true
        setTimeout(() => resolve({ proc, readyData, scrubbed, tail: () => scrub(`${stdout.slice(-300)}\n${stderr.slice(-600)}`, 900) }), 1500)
      } catch (_) {}
    }, 400)
    proc.once('error', error => { clearInterval(poll); clearTimeout(timer); if (!settled) { settled = true; reject(error) } })
    proc.once('exit', code => {
      clearInterval(poll)
      clearTimeout(timer)
      if (!settled) { settled = true; reject(new Error(`App exited before readiness (${code}): ${scrub(stderr.slice(-400))}`)) }
    })
  })
}

/** 每次驱动调用都记耗时：主进程事件循环被整份读盘 / 解析阻塞时，这里会跟着变慢。 */
function createTimedPage(win) {
  const latencies = []
  let exited = false
  return {
    latencies,
    markExited: () => { exited = true },
    async evalInPage(code) {
      if (exited) throw new Error('app exited')
      const started = Date.now()
      try {
        const result = await win.executeJavaScript(code)
        latencies.push({ at: started, ms: Date.now() - started })
        return result
      } catch (error) {
        latencies.push({ at: started, ms: Date.now() - started, failed: true })
        throw error
      }
    },
  }
}

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await sleep(500)
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${scrub(String(lastError.message || lastError), 200)}` : ''}`)
}

async function screenshot(win, file) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    await capturePage(win, file)
    return path.basename(file)
  } catch (error) {
    return `capture-failed: ${scrub(String(error?.message || error), 160)}`
  }
}

async function dismissSetupDialog(page) {
  return page.evalInPage(`(() => {
    const buttons = [...document.querySelectorAll('.cc-confirm-btn.cancel')]
    buttons.forEach(button => button.click())
    return buttons.length
  })()`)
}

/** 只结束本次 spawn 出来的应用进程树（按 PID 精确匹配，不做任何按进程名的批量结束）。 */
async function cleanup(proc, dirs) {
  if (proc && proc.exitCode === null) {
    try { spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 30000 }) } catch (_) {}
    try { proc.kill() } catch (_) {}
  }
  await sleep(1500)
  for (let attempt = 0; attempt < 12; attempt += 1) {
    let failed = false
    for (const dir of dirs) {
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) { failed = true }
    }
    if (!failed) return []
    await sleep(1000)
  }
  return dirs.filter(dir => fs.existsSync(dir))
}

function readLifecycle(userData) {
  const file = path.join(userData, 'logs', 'agent-run-lifecycle.log')
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(line => {
    try { return JSON.parse(line) } catch (_) { return null }
  }).filter(Boolean)
}

/** 只读文件 [fromOffset, size) 里完整的行并解析（不把大文件整份读进来）。 */
function readRowsFrom(file, fromOffset) {
  const size = fs.statSync(file).size
  if (size <= fromOffset) return []
  const length = Math.min(size - fromOffset, 64 * 1024 * 1024)
  const buffer = Buffer.alloc(length)
  const fd = fs.openSync(file, 'r')
  try { fs.readSync(fd, buffer, 0, length, fromOffset) } finally { fs.closeSync(fd) }
  const parts = buffer.toString('utf8').split('\n')
  if (fromOffset + length < size || !buffer.toString('utf8').endsWith('\n')) parts.pop()
  return parts.filter(line => line.trim()).map(line => {
    try { return JSON.parse(line) } catch (_) { return null }
  }).filter(Boolean)
}

function textOf(row) {
  return (Array.isArray(row.message?.content) ? row.message.content : [])
    .filter(block => block?.type === 'text').map(block => block.text || '').join('\n')
}

// ==================== 主流程 ====================

async function run(expect, { exe, repo, targetMb, keep, fake }) {
  const resultsDir = path.join(__dirname, '..', '..', 'test-results')
  const stamp = Date.now().toString(36).toUpperCase()
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-tailscan-ud-'))
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-tailscan-home-'))
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-tailscan-cwd-'))
  const dirs = [userData, homeDir, workDir]
  const report = { event: 'run', expect, targetMb, checks: {} }
  let proc
  let win
  let sampler
  let booted
  try {
    // —— 造数据 ——
    const now = Date.now()
    const startOfLocalDay = offsetDays => {
      const d = new Date()
      d.setHours(0, 0, 0, 0)
      d.setDate(d.getDate() - offsetDays)
      return d.getTime()
    }
    // 会话 ID 必须是合法 UUID：MindCraft 只在有有效 UUID 的 cliSessionId 时才让 CLI --resume
    const sid = require('crypto').randomUUID()
    const projectDir = path.join(homeDir, '.claude', 'projects', claudeNamePart(workDir))
    fs.mkdirSync(projectDir, { recursive: true })
    const giantFile = path.join(projectDir, `${sid}.jsonl`)
    const giant = writeGiantTranscript(giantFile, { sid, cwd: workDir, model: MODEL, targetBytes: targetMb * 1024 * 1024, startMs: now - 6 * 3600000 })
    report.giant = { fileBytes: giant.size, fileMb: Math.round(giant.size / 1048576 * 10) / 10, rows: giant.rows, metricRows: giant.metricRows.length }

    const otherProjectDir = path.join(homeDir, '.claude', 'projects', claudeNamePart(`${workDir}-other`))
    fs.mkdirSync(otherProjectDir, { recursive: true })
    const homeFiles = [{ claudeRows: giant.metricRows, mtimeMs: now }]
    const smallA = writeSmallClaudeTranscript(path.join(otherProjectDir, 'tailscan-home-a.jsonl'), { sid: 'tailscan-home-a', cwd: `${workDir}-other`, model: MODEL, dayOffsets: [0, 1, 3, 6, 10, 20, 29], startMsOf: startOfLocalDay })
    const smallB = writeSmallClaudeTranscript(path.join(otherProjectDir, 'tailscan-home-b.jsonl'), { sid: 'tailscan-home-b', cwd: `${workDir}-other`, model: MODEL, dayOffsets: [0, 2, 40], startMsOf: startOfLocalDay })
    homeFiles.push({ claudeRows: smallA, mtimeMs: now }, { claudeRows: smallB, mtimeMs: now })
    // Codex 的真实布局：<home>/.codex/sessions/<年>/<月>/<日>/rollout-<时间>-<id>.jsonl（第 3 层；
    // 首页统计此前只往下找 1 层，Codex 永远是 0）
    const codexDir = path.join(homeDir, '.codex', 'sessions')
    const codexNow = new Date()
    const codexDayDir = path.join(codexDir, String(codexNow.getFullYear()), String(codexNow.getMonth() + 1).padStart(2, '0'), String(codexNow.getDate()).padStart(2, '0'))
    fs.mkdirSync(codexDayDir, { recursive: true })
    const codexRows = writeCodexRollout(path.join(codexDayDir, `rollout-${codexNow.toISOString().replace(/[:.]/g, '-')}-${stamp.toLowerCase()}.jsonl`), { dayOffsets: [0, 1, 5, 12], startMsOf: startOfLocalDay })
    homeFiles.push({ codexRows, mtimeMs: now })
    // 距午夜太近时“今天”会在用例执行中翻转
    report.nearMidnight = startOfLocalDay(-1) - Date.now() < 3 * 60000

    const expectedTurn = oldTurnMetrics(giant.metricRows)
    const expectedToday = oldHomeStats(homeFiles).todayStats
    const expectedTrend = days => oldHomeStats(homeFiles, { days }).trend
    report.expected = { turn: expectedTurn, today: expectedToday.combined }
    seedPanelState(userData, workDir, sid, giantFile)

    // —— 启动 ——
    booted = await boot(exe, userData, homeDir, repo)
    proc = booted.proc
    report.scrubbedEnvKeys = booted.scrubbed
    let exitedCode = null
    proc.once('exit', code => { exitedCode = code })
    sampler = startMemorySampler(proc.pid)
    win = createWebContentsProxy(booted.readyData.driverPort, 'win')
    const page = createTimedPage(win)
    proc.once('exit', () => page.markExited())

    // —— provider（本地假端点）——
    await page.evalInPage(`location.hash = '#/main/home'`)
    await waitFor(() => page.evalInPage(`!!window.electronAPI && !!window.electronAPI.loadTodayStats`), 30000, 'preload API')
    const provider = {
      id: `e2e-tailscan-${stamp.toLowerCase()}`,
      name: 'E2E 本地假端点',
      key: 'e2e-dummy-token',
      url: fake.baseUrl,
      config: { env: { ANTHROPIC_AUTH_TOKEN: 'e2e-dummy-token', ANTHROPIC_BASE_URL: fake.baseUrl, ANTHROPIC_DEFAULT_SONNET_MODEL: MODEL } },
      tierModels: { haiku: '', sonnet: MODEL, opus: '', reasoning: '' },
      selectedTier: 'sonnet',
      effortLevel: 'medium',
    }
    report.providerIpc = await page.evalInPage(`(async () => {
      const api = window.electronAPI
      const providers = [${JSON.stringify(provider)}]
      const out = {}
      try {
        const r = await api.claudeSetProviders({ providers, activeIdx: 0 })
        out.set = Boolean(r && r.ok)
      } catch (e) { out.setError = String((e && e.message) || e).slice(0, 160) }
      try {
        const r = await api.claudeActivateProvider({ providers, activeIdx: 0, selectedTier: 'sonnet', tierModels: providers[0].tierModels, model: providers[0].tierModels.sonnet, effortLevel: 'medium' })
        out.activate = Boolean(r && r.ok)
        out.model = r && r.model
      } catch (e) { out.activateError = String((e && e.message) || e).slice(0, 160) }
      return out
    })()`)
    await page.evalInPage(`(() => {
      window.__e2eMetrics = []
      window.electronAPI.onClaudeAgentMetrics?.(data => {
        window.__e2eMetrics.push({
          at: Date.now(),
          inputTokens: data.inputTokens || 0, outputTokens: data.outputTokens || 0,
          cacheReadTokens: data.cacheReadTokens || 0, cacheCreationTokens: data.cacheCreationTokens || 0,
          contextUsage: data.contextUsage || 0, durationMs: data.durationMs || 0, costUsd: data.costUsd || 0,
        })
      })
      return true
    })()`)
    await sleep(SETTLE_MS)
    await dismissSetupDialog(page)

    // —— 1. 首页统计 ——
    const homeStarted = Date.now()
    const home = await page.evalInPage(`(async () => {
      const api = window.electronAPI
      const out = {}
      const started = Date.now()
      out.today = await api.loadTodayStats()
      out.todayMs = Date.now() - started
      const t7 = Date.now()
      out.trend7 = await api.loadTokenTrend(7)
      out.trend7Ms = Date.now() - t7
      const t30 = Date.now()
      out.trend30 = await api.loadTokenTrend(30)
      out.trend30Ms = Date.now() - t30
      return out
    })()`)
    const homeEnded = Date.now()
    report.home = {
      todayMs: home.todayMs, trend7Ms: home.trend7Ms, trend30Ms: home.trend30Ms,
      today: home.today?.combined,
      memory: summarizeMemory(sampler.samples, homeStarted, homeEnded + 1000),
    }
    report.screenshotHome = await screenshot(win, path.join(resultsDir, `tail-scan-${expect}-home.png`))
    const trendOk = (actual, expected) => Array.isArray(actual) && actual.length === expected.length
      && actual.every((day, index) => ['date', 'dateFull', 'claudeInput', 'claudeOutput', 'claudeCacheRead', 'codexInput', 'codexOutput', 'codexCacheRead', 'codexCacheCreation', 'totalInput', 'totalOutput', 'totalCache']
        .every(key => day[key] === expected[index][key]))
    const todayFields = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens']
    report.checks.homeTodayMatches = Boolean(home.today) && todayFields.every(key => home.today.combined[key] === expectedToday.combined[key])
      && near(home.today.combined.costUsd, expectedToday.combined.costUsd, 1e-6)
      && home.today.claude.sessionCount === expectedToday.claude.sessionCount
      && home.today.codex.sessionCount === expectedToday.codex.sessionCount
    report.checks.homeTrendMatches = trendOk(home.trend7, expectedTrend(7)) && trendOk(home.trend30, expectedTrend(30))
    report.checks.homeSeesCodex = Boolean(home.today) && home.today.codex.inputTokens > 0

    // —— 2. 打开大会话：本轮数字 ——
    const restoreStarted = Date.now()
    const baseline = memoryBefore(sampler.samples, restoreStarted)
    await page.evalInPage(`location.hash = '#/main/claudeCode'`)
    await waitFor(() => page.evalInPage(`!!document.querySelector('.cc-textarea')`), 30000, 'Claude textarea')
    let restore = null
    let restoreMs = null
    const restoreDeadline = Date.now() + 60000
    while (Date.now() < restoreDeadline) {
      const value = await page.evalInPage(`window.electronAPI.claudeAgentQueryMetrics({ cliSessionId: ${JSON.stringify(sid)}, model: ${JSON.stringify(MODEL)} })`)
      if (value) { restore = value; restoreMs = Date.now() - restoreStarted; break }
      await sleep(250)
    }
    await sleep(SETTLE_MS)
    await dismissSetupDialog(page)
    const restoreEnded = Date.now()
    report.restore = {
      ms: restoreMs,
      metrics: restore ? {
        inputTokens: restore.inputTokens, outputTokens: restore.outputTokens, cacheReadTokens: restore.cacheReadTokens,
        cacheCreationTokens: restore.cacheCreationTokens, costUsd: restore.costUsd, durationMs: restore.durationMs,
        contextUsage: restore.contextUsage, contextWindow: restore.contextWindow,
      } : null,
      statusBar: await page.evalInPage(`((document.querySelector('.status-bar-metrics') || {}).innerText || '').replace(/\\s+/g, ' ').slice(0, 200)`),
      memory: summarizeMemory(sampler.samples, restoreStarted, restoreEnded + 1000),
    }
    report.screenshotSession = await screenshot(win, path.join(resultsDir, `tail-scan-${expect}-session.png`))
    const turnOk = restore && expectedTurn && [
      restore.inputTokens === expectedTurn.inputTokens,
      restore.outputTokens === expectedTurn.outputTokens,
      restore.cacheReadTokens === expectedTurn.cacheReadTokens,
      restore.cacheCreationTokens === expectedTurn.cacheCreationTokens,
      near(restore.costUsd, expectedTurn.costUsd, 1e-6),
      restore.durationMs === expectedTurn.durationMs,
      restore.contextUsage === expectedTurn.contextUsage,
    ].every(Boolean)
    report.checks.restoreMetricsMatch = Boolean(turnOk)
    report.checks.restoreReturned = Boolean(restore)

    // —— 3. 真实发一轮：CLI --resume 这份大转录 ——
    const chatKey = `claude::${sid}`
    const runEndsBefore = readLifecycle(userData).filter(event => event.chatKey === chatKey && event.event === 'claude:run-end').length
    const sizeBefore = fs.statSync(giantFile).size
    const fakeRequestsBefore = fake.state.requests
    const prompt = '这是长转录续跑验证。不要调用工具，不要修改文件，只回复一句话说明检查已经跑完。'
    const runStarted = Date.now()
    const send = await page.evalInPage(`(() => {
      const textarea = document.querySelector('.cc-textarea')
      if (!textarea) return 'no-textarea'
      textarea.value = ${JSON.stringify(prompt)}
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
      const button = document.querySelector('.send-btn')
      if (!button) return 'no-send-button'
      button.disabled = false
      button.click()
      return 'sent'
    })()`)
    let sawRunEnd = false
    let sawAck = false
    let runEndSeenAt = 0
    let ackSeenAt = 0
    const runDeadline = Date.now() + 420000
    while (Date.now() < runDeadline && !(sawRunEnd && sawAck)) {
      if (proc.exitCode !== null) break
      const runEnds = readLifecycle(userData).filter(event => event.chatKey === chatKey && event.event === 'claude:run-end').length
      if (!sawRunEnd && runEnds > runEndsBefore) {
        sawRunEnd = true
        runEndSeenAt = Date.now()
      }
      if (!sawAck) {
        try {
          const appended = readRowsFrom(giantFile, sizeBefore)
          if (appended.some(row => row.type === 'assistant' && textOf(row).includes('TAILSCAN_E2E_ACK'))) {
            sawAck = true
            ackSeenAt = Date.now()
          }
        } catch (_) {}
      }
      // 回复落盘与 run-end 谁先到不固定：先到的那一个之后最多再等 20 秒
      if ((sawRunEnd && Date.now() - runEndSeenAt > 20000) || (sawAck && Date.now() - ackSeenAt > 20000)) break
      await sleep(1500)
    }
    await sleep(SETTLE_MS)
    const runEnded = Date.now()
    const appendedRows = readRowsFrom(giantFile, sizeBefore)
    const expectedRun = oldTurnMetrics(appendedRows)
    const live = await page.evalInPage(`(window.__e2eMetrics || []).slice(-200)`)
    // 运行结束后再查一次：本轮 = 刚才这一轮
    let after = null
    const afterDeadline = Date.now() + 30000
    while (Date.now() < afterDeadline) {
      const value = await page.evalInPage(`window.electronAPI.claudeAgentQueryMetrics({ cliSessionId: ${JSON.stringify(sid)}, model: ${JSON.stringify(MODEL)} })`)
      if (value && value.inputTokens !== (restore ? restore.inputTokens : -1)) { after = value; break }
      await sleep(400)
    }
    report.screenshotAfterRun = await screenshot(win, path.join(resultsDir, `tail-scan-${expect}-after-run.png`))
    report.liveRun = {
      send, sawRunEnd, sawAck,
      appendedRows: appendedRows.length,
      appendedBytes: fs.statSync(giantFile).size - sizeBefore,
      fakeRequests: fake.state.requests - fakeRequestsBefore,
      fakeMaxBodyBytes: fake.state.maxBodyBytes,
      runMs: runEnded - runStarted,
      liveSamples: live.length,
      liveInputSamples: live.slice(-8).map(sample => sample.inputTokens),
      expectedAfter: expectedRun,
      after: after ? {
        inputTokens: after.inputTokens, outputTokens: after.outputTokens, cacheReadTokens: after.cacheReadTokens,
        cacheCreationTokens: after.cacheCreationTokens, costUsd: after.costUsd, durationMs: after.durationMs, contextUsage: after.contextUsage,
      } : null,
      statusBar: await page.evalInPage(`((document.querySelector('.status-bar-metrics') || {}).innerText || '').replace(/\\s+/g, ' ').slice(0, 200)`),
      memory: summarizeMemory(sampler.samples, runStarted, runEnded + 1000),
    }
    const lifecycle = readLifecycle(userData).filter(event => event.chatKey === chatKey && /^claude:(run-start|run-end|stderr-tail)$/.test(event.event))
      .map(event => ({ event: event.event, resumed: Boolean(event.resume), reason: event.reason, exitCode: event.exitCode, resultReceived: event.resultReceived, durationMs: event.durationMs }))
    report.lifecycle = lifecycle
    const afterOk = after && expectedRun && [
      after.inputTokens === expectedRun.inputTokens,
      after.outputTokens === expectedRun.outputTokens,
      after.cacheReadTokens === expectedRun.cacheReadTokens,
      after.cacheCreationTokens === expectedRun.cacheCreationTokens,
      near(after.costUsd, expectedRun.costUsd, 1e-6),
      after.contextUsage === expectedRun.contextUsage,
    ].every(Boolean)
    report.checks.liveRunCompleted = send === 'sent' && sawRunEnd && sawAck
    report.checks.liveMetricsMatch = Boolean(afterOk)
    report.checks.liveSamplesPushed = live.some(sample => sample.inputTokens > 0 || sample.outputTokens > 0)

    // —— 收尾：仍然存活、调用耗时 ——
    await sleep(SETTLE_MS)
    const aliveProbe = await page.evalInPage(`document.visibilityState`).then(() => true, () => false)
    const finalMemory = summarizeMemory(sampler.samples, 0, Date.now())
    report.appAlive = aliveProbe && proc.exitCode === null
    report.mainExitCode = exitedCode
    report.memory = { baseline, restore: report.restore.memory, liveRun: report.liveRun.memory, wholeRun: finalMemory }
    const slowest = [...page.latencies].sort((a, b) => b.ms - a.ms).slice(0, 5)
    report.rpcLatency = { calls: page.latencies.length, maxMs: slowest[0]?.ms || 0, failed: page.latencies.filter(item => item.failed).length, slowest }
    report.checks.appAlive = report.appAlive
    if (expect === 'fixed') {
      // 内存与响应性：主进程只读尾部，整个流程里私有内存的增量与驱动调用的耗时都应该很小
      const growBytes = (value) => (baseline && value ? value.peak - baseline.first : null)
      const restoreGrow = growBytes(report.restore.memory)
      const liveGrow = growBytes(report.liveRun.memory)
      report.memoryGrowMb = { restore: restoreGrow === null ? null : Math.round(restoreGrow / 1048576), liveRun: liveGrow === null ? null : Math.round(liveGrow / 1048576) }
      report.checks.restoreFast = restoreMs !== null && restoreMs < 5000
      report.checks.memoryBounded = Number.isFinite(restoreGrow) && Number.isFinite(liveGrow)
        && restoreGrow < 250 * 1024 * 1024 && liveGrow < 350 * 1024 * 1024
      report.checks.rpcResponsive = page.latencies.every(item => !item.failed) && page.latencies.filter(item => item.ms > 2500).length === 0
    }
    report.ok = Object.values(report.checks).every(Boolean)
  } catch (error) {
    report.ok = false
    report.error = scrub(String(error?.message || error), 700)
    try { if (win) report.screenshotError = await screenshot(win, path.join(resultsDir, `tail-scan-${expect}-error.png`)) } catch (_) {}
  } finally {
    if (sampler) {
      report.samplerStderr = scrub(sampler.stop(), 200) || undefined
      report.memorySamples = sampler.samples.length
    }
    report.appTail = booted ? booted.tail() : undefined
    if (keep) {
      if (proc && proc.exitCode === null) {
        try { spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 30000 }) } catch (_) {}
      }
      report.leftoverDirs = dirs
    } else {
      report.leftoverDirs = await cleanup(proc, dirs)
    }
  }
  return report
}

;(async () => {
  const argv = process.argv.slice(2)
  const positional = []
  const options = { keep: false, mb: null, repo: '' }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--repo') options.repo = argv[++index]
    else if (arg === '--mb') options.mb = Number(argv[++index])
    else if (arg === '--keep') options.keep = true
    else positional.push(arg)
  }
  const [exeArg, expect] = positional
  if (!exeArg || !['fixed', 'broken'].includes(expect)) {
    throw new Error('Usage: <exe> <fixed|broken> [--repo <repoRoot>] [--mb <n>] [--keep]')
  }
  const targetMb = options.mb && options.mb > 0 ? options.mb : (expect === 'fixed' ? 100 : 50)
  const exe = path.resolve(exeArg)
  if (!fs.existsSync(exe)) throw new Error(`exe not found: ${exe}`)
  const fake = await startFakeAnthropic()
  let report
  try {
    report = await run(expect, { exe, repo: options.repo ? path.resolve(options.repo) : '', targetMb, keep: options.keep, fake })
  } catch (error) {
    report = { event: 'run', expect, ok: false, error: scrub(String(error?.message || error), 600) }
  } finally {
    await fake.close()
  }
  try {
    const resultsDir = path.join(__dirname, '..', '..', 'test-results')
    fs.mkdirSync(resultsDir, { recursive: true })
    fs.writeFileSync(path.join(resultsDir, `claude-transcript-tail-scan-${expect}.json`), JSON.stringify(report, null, 2))
  } catch (_) {}
  log(report)
  if (!report.ok) process.exitCode = 1
})().catch(error => {
  console.error(JSON.stringify({ event: 'fatal', message: scrub(String(error?.message || error), 500) }))
  process.exitCode = 1
})
