'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const { stripSystemContextTags } = require('../../shared/systemContextTags.cjs')
const {
  lineRanges,
  parseRange,
  scanRangesBackward,
  scanRangesBackwardSync,
} = require('../shared/jsonlScan')
const { acpToolUpdateToItem } = require('./acpSessionTransform')
const {
  getAntigravityContextWindowForModel,
  readAntigravityTranscriptStepMetrics,
} = require('./usageNormalizer')
const {
  antigravityBaseModelName,
  parseBridgedClaudeModel,
} = require('./sessionModels')

function normalizeTranscriptModelId(rawModel = '') {
  const trimmed = String(rawModel || '').trim()
  if (!trimmed) return ''
  const bridged = parseBridgedClaudeModel(trimmed)
  if (bridged) return bridged.baseModel
  return antigravityBaseModelName(trimmed)
}

const MIN_VALID_COMPLETED_AT_MS = 946684800000

function parseTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    return Number.isNaN(parsed) ? null : parsed
  }
  return null
}

function toValidCompletedAtMs(ts) {
  return typeof ts === 'number' && Number.isFinite(ts) && ts >= MIN_VALID_COMPLETED_AT_MS
    ? Math.round(ts)
    : 0
}

const DEFAULT_MAX_LINES = 20000
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024
const MAX_MEDIA_BYTES = 20 * 1024 * 1024

function getAntigravityBrainRoot({ homeDir = os.homedir() } = {}) {
  return path.join(homeDir, '.gemini', 'antigravity-cli', 'brain')
}

function getAntigravityTranscriptPath(sessionId, options = {}) {
  const id = String(sessionId || '')
  if (!id || id === '.' || id === '..' || path.basename(id) !== id || /[\\/]/.test(id)) return ''
  return path.join(getAntigravityBrainRoot(options), id, '.system_generated', 'logs', 'transcript_full.jsonl')
}

function extractWrappedText(content, tag) {
  const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(String(content || ''))
  return match ? match[1].trim() : ''
}

function cleanUserText(content) {
  const request = extractWrappedText(content, 'USER_REQUEST')
  return (request || stripSystemContextTags(String(content || ''))).trim()
}

function cleanSystemText(content) {
  const inner = extractWrappedText(content, 'SYSTEM_MESSAGE')
  return (inner || String(content || '')).trim()
}

function cleanGenericOutput(content) {
  return String(content || '')
    .split(/\r?\n/)
    .filter((line, index) => !(index < 2 && /^(Created At|Completed At):/.test(line)))
    .join('\n')
    .trim()
}

function normalizeMediaUri(uri, { brainRoot } = {}) {
  const raw = String(uri || '')
  if (!raw) return ''
  // 官方 uri 为绝对路径。测试和脱敏录制可显式传 brainRoot，并把 uri 写成相对上传目录。
  return path.isAbsolute(raw) ? path.normalize(raw) : (brainRoot ? path.resolve(brainRoot, raw) : '')
}

function restoreMedia(media = [], { sessionId = '', homeDir, brainRoot = '', maxBytes = MAX_MEDIA_BYTES } = {}) {
  const uploadRoot = brainRoot || path.join(getAntigravityBrainRoot({ homeDir }), String(sessionId || ''), '.user_uploaded')
  return (Array.isArray(media) ? media : []).map(item => {
    const uri = normalizeMediaUri(item?.uri, { brainRoot: uploadRoot })
    const restored = { mimeType: String(item?.mime_type || item?.mimeType || ''), uri }
    if (!uri) return restored
    const relative = path.relative(uploadRoot, uri)
    if (relative.startsWith('..') || path.isAbsolute(relative)) return { ...restored, readable: false, reason: 'outside_user_uploaded' }
    try {
      const stat = fs.statSync(uri)
      if (stat.size > maxBytes) return { ...restored, readable: false, reason: 'too_large', size: stat.size }
      restored.data = fs.readFileSync(uri).toString('base64')
      restored.readable = true
      restored.size = stat.size
    } catch (_) {
      restored.readable = false
      restored.reason = 'unreadable'
    }
    return restored
  })
}

function historyContext(message, row) {
  return {
    ...message,
    _historyReplay: true,
    _eventPhase: 'replay',
    _historySource: 'transcript_full',
    ...(row.created_at ? { timestamp: row.created_at } : {}),
  }
}

const EXECUTE_TOOL_NAMES = new Set([
  'run_command',
  'bash',
  'shell',
  'shell_command',
  'powershell',
  'execute',
  'command_execution',
])

const EDIT_TOOL_NAMES = new Set([
  'write_file',
  'edit_file',
  'create_file',
  'write',
  'edit',
  'str_replace',
  'str_replace_editor',
  'str_replace_based_edit',
  'file_change',
  'apply_patch',
  'delete_file',
  'move_file',
])

const READ_TOOL_NAMES = new Set([
  'read_file',
  'read',
  'view_file',
])

const SEARCH_TOOL_NAMES = new Set([
  'search_web',
  'web_search',
  'grep_search',
  'find_by_name',
  'grep',
  'glob',
  'list_dir',
  'list_files',
])

function inferToolKind(name) {
  const normalized = String(name || '').toLowerCase().trim()
  if (EXECUTE_TOOL_NAMES.has(normalized)) return 'execute'
  if (EDIT_TOOL_NAMES.has(normalized)) return 'edit'
  if (READ_TOOL_NAMES.has(normalized)) return 'read'
  if (SEARCH_TOOL_NAMES.has(normalized)) return 'search'
  return 'other'
}

/** 一行 transcript 可对应思考、工具调用与文本多个统一事件。 */
function transcriptRowToEvents(row = {}, state = {}, options = {}) {
  const pendingTools = state.pendingTools || []
  if (row.type === 'USER_INPUT') {
    const text = cleanUserText(row.content)
    const media = restoreMedia(row.media, { ...options, sessionId: options.sessionId || state.sessionId })
    if (!text && !media.length) return []
    const content = []
    if (text) content.push({ type: 'text', text })
    for (const item of media) {
      content.push({ type: 'image', mimeType: item.mimeType, ...(item.data ? { data: item.data } : {}), uri: item.uri })
    }
    return [historyContext({ type: 'user', message: { role: 'user', content }, media }, row)]
  }

  if (row.type === 'PLANNER_RESPONSE') {
    const events = []
    const thinking = String(row.thinking || '')
    if (thinking) {
      const id = `thought:step-${row.step_index ?? 'unknown'}`
      events.push(historyContext({ type: 'item.completed', item: { type: 'reasoning', id, call_id: id, text: thinking } }, row))
    }
    const calls = Array.isArray(row.tool_calls) ? row.tool_calls : []
    calls.forEach((call, index) => {
      const id = `step-${row.step_index ?? 'unknown'}:tool-${index}`
      const update = {
        toolCallId: id,
        name: call.name || 'tool',
        args: call.args || {},
        rawInput: call.args || {},
        kind: inferToolKind(call.name),
        status: 'in_progress',
        title: call.name || 'tool',
      }
      const item = acpToolUpdateToItem(update)
      pendingTools.push({ id, item })
      events.push(historyContext({ type: 'item.started', item }, row))
    })
    const text = String(row.content || '')
    if (text) events.push(historyContext({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } }, row))
    return events
  }

  if (row.type === 'GENERIC') {
    const pending = pendingTools.shift()
    const output = cleanGenericOutput(row.content) || String(row.error || '')
    if (!pending) return [historyContext({ type: 'system', subtype: 'generic', message: { content: [{ type: 'text', text: output }] } }, row)]
    const failed = row.status === 'ERROR' || row.status === 'CANCELED'
    const item = {
      ...pending.item,
      status: failed ? 'failed' : 'completed',
      rawOutput: output,
      aggregated_output: output,
    }
    return [historyContext({ type: 'item.completed', item }, row)]
  }

  if (row.type === 'SYSTEM_MESSAGE') {
    const text = cleanSystemText(row.content)
    return text ? [historyContext({ type: 'system', subtype: 'notice', message: { content: [{ type: 'text', text }] } }, row)] : []
  }
  return []
}

function summarizeTranscriptRows(rows = [], options = {}) {
  const state = { pendingTools: [], sessionId: options.sessionId || '' }
  const events = []
  let currentTurn = null
  let latestContextUsed = null
  let latestModel = ''
  let latestTurnSummary = null

  function createTurnState(userTs = null) {
    return {
      userTs,
      lastStepTs: null,
      lastAssistantEvent: null,
      sawUsage: false,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
    }
  }

  function finalizeTurn() {
    if (!currentTurn) return
    const completedAt = toValidCompletedAtMs(currentTurn.lastStepTs)
    const durationMs = (
      currentTurn.userTs !== null
      && currentTurn.lastStepTs !== null
      && currentTurn.lastStepTs >= currentTurn.userTs
    ) ? Math.round(currentTurn.lastStepTs - currentTurn.userTs) : 0
    const hasMeaningful = (
      currentTurn.inputTokens > 0
      || currentTurn.outputTokens > 0
      || currentTurn.cacheReadTokens > 0
      || currentTurn.cacheCreationTokens > 0
      || durationMs > 0
      || completedAt > 0
    )
    if (currentTurn.sawUsage || durationMs > 0) {
      latestTurnSummary = {
        inputTokens: currentTurn.inputTokens,
        outputTokens: currentTurn.outputTokens,
        cacheReadTokens: currentTurn.cacheReadTokens,
        cacheCreationTokens: currentTurn.cacheCreationTokens,
        durationMs,
      }
    }
    if (hasMeaningful && currentTurn.lastAssistantEvent) {
      currentTurn.lastAssistantEvent._turnTokens = {
        inputTokens: currentTurn.inputTokens,
        outputTokens: currentTurn.outputTokens,
        cacheReadTokens: currentTurn.cacheReadTokens,
        cacheCreationTokens: currentTurn.cacheCreationTokens,
        durationMs,
        costUsd: 0,
        ...(completedAt > 0 ? { completedAt } : {}),
      }
    }
    currentTurn = null
  }

  for (const row of rows) {
    const rowTs = parseTimestampMs(row?.created_at || row?.timestamp)
    if (row?.type === 'USER_INPUT') {
      finalizeTurn()
      currentTurn = createTurnState(rowTs)
    } else if (row?.type === 'PLANNER_RESPONSE') {
      if (!currentTurn) currentTurn = createTurnState(null)
      if (typeof row.model === 'string' && row.model.trim()) {
        const cleanModel = normalizeTranscriptModelId(row.model)
        if (cleanModel) latestModel = cleanModel
      }
      const usage = readAntigravityTranscriptStepMetrics(row)
      if (usage) {
        currentTurn.sawUsage = true
        currentTurn.inputTokens += usage.input
        currentTurn.outputTokens += usage.output
        currentTurn.cacheReadTokens += usage.cacheRead
        currentTurn.cacheCreationTokens += usage.cacheCreation
        latestContextUsed = usage.contextUsed
      }
      if (rowTs !== null) currentTurn.lastStepTs = rowTs
    }
    const rowEvents = transcriptRowToEvents(row, state, options)
    for (const ev of rowEvents) {
      events.push(ev)
      if (ev?.type === 'assistant' && currentTurn) {
        currentTurn.lastAssistantEvent = ev
        if (rowTs !== null) currentTurn.lastStepTs = rowTs
      }
    }
  }
  finalizeTurn()

  const contextSize = getAntigravityContextWindowForModel(latestModel)
  const hasSnapshot = latestContextUsed !== null || contextSize > 0 || latestTurnSummary !== null
  const metricsSnapshot = hasSnapshot
    ? {
        ...(latestModel ? { model: latestModel } : {}),
        ...(latestTurnSummary ? {
          inputTokens: latestTurnSummary.inputTokens,
          outputTokens: latestTurnSummary.outputTokens,
          cacheReadTokens: latestTurnSummary.cacheReadTokens,
          cacheCreationTokens: latestTurnSummary.cacheCreationTokens,
          ...(latestTurnSummary.durationMs > 0 ? { durationMs: latestTurnSummary.durationMs } : {}),
        } : {}),
        ...(latestContextUsed !== null ? { contextUsed: latestContextUsed } : {}),
        ...(contextSize > 0 ? { contextSize } : {}),
      }
    : null

  return { events, metricsSnapshot }
}

function transcriptRowsToEvents(rows = [], options = {}) {
  return summarizeTranscriptRows(rows, options).events
}

function collectTailRows(filePath, scanner, { maxLines, maxBytes }) {
  const newestFirst = []
  let limitReached = false
  const scan = scanner(filePath, (buffer, from, to) => {
    const ranges = [...lineRanges(buffer, from, to)]
    for (let index = ranges.length - 1; index >= 0; index -= 1) {
      const row = parseRange(buffer, ranges[index][0], ranges[index][1])
      if (row) newestFirst.push(row)
      if (newestFirst.length >= maxLines) {
        limitReached = true
        return false
      }
    }
    return true
  }, { maxBytes })
  return {
    rows: newestFirst.reverse(),
    truncated: limitReached || !scan.reachedStart,
    bytesScanned: scan.bytesScanned,
  }
}

function historyMeta(filePath, tail) {
  const match = /brain[\\/]+([^\\/]+)[\\/]+\.system_generated[\\/]+logs[\\/]+transcript_full\.jsonl$/i.exec(filePath)
  return {
    sessionId: match?.[1] || '',
    lineCount: tail.rows.length,
    truncated: tail.truncated,
    bytesScanned: tail.bytesScanned,
  }
}

function readAntigravityHistorySync(filePath, options = {}) {
  if (!filePath || !fs.existsSync(filePath)) return { events: [], meta: { sessionId: '', lineCount: 0, truncated: false, bytesScanned: 0 } }
  const tail = collectTailRows(filePath, scanRangesBackwardSync, {
    maxLines: options.maxLines || DEFAULT_MAX_LINES,
    maxBytes: options.maxBytes || DEFAULT_MAX_BYTES,
  })
  const meta = historyMeta(filePath, tail)
  const { events, metricsSnapshot } = summarizeTranscriptRows(tail.rows, { ...options, sessionId: meta.sessionId })
  if (metricsSnapshot) meta.metricsSnapshot = metricsSnapshot
  return { events, meta, filePath }
}

async function readAntigravityHistory(filePath, options = {}) {
  if (!filePath || !fs.existsSync(filePath)) return { events: [], meta: { sessionId: '', lineCount: 0, truncated: false, bytesScanned: 0 } }
  const tail = await collectTailRows(filePath, scanRangesBackward, {
    maxLines: options.maxLines || DEFAULT_MAX_LINES,
    maxBytes: options.maxBytes || DEFAULT_MAX_BYTES,
  })
  const meta = historyMeta(filePath, tail)
  const { events, metricsSnapshot } = summarizeTranscriptRows(tail.rows, { ...options, sessionId: meta.sessionId })
  if (metricsSnapshot) meta.metricsSnapshot = metricsSnapshot
  return { events, meta, filePath }
}

function normalizeAgyCwd(value) {
  let normalized = String(value || '').trim()
  try { normalized = decodeURIComponent(normalized) } catch (_) {}
  normalized = normalized.replace(/\\/g, '/')
  if (/^\/[A-Za-z]:\//.test(normalized)) normalized = normalized.slice(1)
  normalized = normalized.replace(/\/+$/, '')
  return process.platform === 'win32' || /^[A-Za-z]:\//.test(normalized) ? normalized.toLowerCase() : normalized
}

function filterAcpSessionsByCwd(sessions = [], cwd = '') {
  const wanted = normalizeAgyCwd(cwd)
  if (!wanted) return [...sessions]
  return sessions.filter(session => normalizeAgyCwd(session?.cwd) === wanted)
}

module.exports = {
  DEFAULT_MAX_LINES,
  DEFAULT_MAX_BYTES,
  MAX_MEDIA_BYTES,
  getAntigravityBrainRoot,
  getAntigravityTranscriptPath,
  cleanUserText,
  cleanSystemText,
  restoreMedia,
  transcriptRowToEvents,
  transcriptRowsToEvents,
  readAntigravityHistorySync,
  readAntigravityHistory,
  normalizeAgyCwd,
  filterAcpSessionsByCwd,
}
