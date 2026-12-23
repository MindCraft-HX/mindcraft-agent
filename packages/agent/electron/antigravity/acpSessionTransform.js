'use strict'

const { normalizeAcpUsage, extractAcpTurnUsageUpdate } = require('./usageNormalizer')

const SHELL_TOOL_NAMES = new Set([
  'run_command',
  'bash',
  'shell',
  'shell_command',
  'powershell',
  'execute',
  'command_execution',
])

const READ_FILE_TOOL_NAMES = new Set([
  'read_file',
  'read',
  'view_file',
])

const FILE_EDIT_TOOL_NAMES = new Set([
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

const GENERIC_EXEC_TITLE_PATTERN = /^(ran|run|run_command|run command|execute|executing|command|command_execution|terminal|shell|bash|powershell|tool|pending|in_progress|completed|failed)$/i

function isGenericExecTitle(title) {
  const trimmed = String(title || '').trim()
  return !trimmed || GENERIC_EXEC_TITLE_PATTERN.test(trimmed)
}

function textFromAcpContent(content) {
  if (typeof content === 'string') return content
  return typeof content?.text === 'string' ? content.text : ''
}

function parseInputObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
    } catch (_) {
      return null
    }
  }
  return null
}

function mergeInputLayer(target, source) {
  if (!source || typeof source !== 'object') return target
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue
    if (value === '' && typeof target[key] === 'string' && target[key] !== '') continue
    target[key] = value
  }
  return target
}

function mergeToolInputs(previous = {}, update = {}) {
  const merged = {}
  mergeInputLayer(merged, parseInputObject(previous.arguments))
  mergeInputLayer(merged, parseInputObject(previous.args))
  mergeInputLayer(merged, parseInputObject(previous.rawInput))
  mergeInputLayer(merged, parseInputObject(update.args))
  mergeInputLayer(merged, parseInputObject(update.rawInput))
  return merged
}

function pickToolName(updateName, previousName) {
  const next = String(updateName || '').trim()
  const prev = String(previousName || '').trim()
  if (next && next !== 'tool') return next
  if (prev && prev !== 'tool') return prev
  return next || prev || 'tool'
}

function stringifyArguments(value) {
  if (typeof value === 'string') return value
  try { return JSON.stringify(value ?? {}) } catch (_) { return '{}' }
}

function toolOutputText(update = {}) {
  const contentText = (Array.isArray(update.content) ? update.content : [])
    .filter(entry => entry?.type === 'content')
    .map(entry => textFromAcpContent(entry.content))
    .filter(Boolean)
    .join('\n')
  if (typeof update.rawOutput === 'string') return update.rawOutput || contentText
  if (update.rawOutput !== undefined && update.rawOutput !== null) {
    if (typeof update.rawOutput === 'object' && !Array.isArray(update.rawOutput) && Object.keys(update.rawOutput).length === 0) {
      return contentText
    }
    try { return JSON.stringify(update.rawOutput) } catch (_) { return String(update.rawOutput) }
  }
  return contentText
}

function toolDiffs(update = {}) {
  return (Array.isArray(update.content) ? update.content : [])
    .filter(entry => entry?.type === 'diff')
    .map(entry => ({
      path: String(entry.path || ''),
      ...(typeof entry.oldText === 'string' ? { oldText: entry.oldText } : {}),
      newText: String(entry.newText || ''),
    }))
}

function toolCommand(input = {}, title = '', previousCommand = '') {
  const raw = input.CommandLine ?? input.commandLine ?? input.command ?? input.cmd ?? input.Command
  if (Array.isArray(raw)) {
    const joined = raw.map(part => String(part ?? '')).join(' ').trim()
    if (joined) return joined
  } else if (typeof raw === 'string' && raw.trim()) {
    return raw
  }
  if (typeof previousCommand === 'string' && previousCommand.trim()) return previousCommand
  const trimmedTitle = String(title || '').trim()
  if (trimmedTitle && !isGenericExecTitle(trimmedTitle)) return trimmedTitle
  return ''
}

function resolveMcpToolCall(name, input = {}, previous = {}) {
  const rawName = String(name || '').trim()
  const lower = rawName.toLowerCase()
  const hasMcpInputFields = Boolean(
    (input.ServerName && input.ToolName)
    || (input.serverName && input.toolName),
  )

  if (
    lower === 'call_mcp_tool'
    || ((!rawName || lower === 'tool') && (previous.type === 'mcp_tool_call' || hasMcpInputFields))
  ) {
    const server = String(
      input.ServerName ?? input.serverName ?? input.server_name ?? input.server ?? previous.server ?? '',
    ).trim()
    const tool = String(
      input.ToolName ?? input.toolName ?? input.tool_name ?? input.tool ?? previous.tool ?? '',
    ).trim()
    const rawArgs = input.Arguments ?? input.arguments ?? input.args
    const parsedArgs = parseInputObject(rawArgs)
    const prevArgs = parseInputObject(previous.arguments)
    const mcpArgs = parsedArgs && Object.keys(parsedArgs).length
      ? parsedArgs
      : (prevArgs && Object.keys(prevArgs).length
        ? prevArgs
        : (parsedArgs ?? (rawArgs !== undefined ? rawArgs : {})))
    return { server, tool, arguments: mcpArgs }
  }

  if (lower.startsWith('mcp__')) {
    const parts = rawName.split('__')
    const server = parts[1] || ''
    const tool = parts.slice(2).join('__')
    if (server && tool) return { server, tool, arguments: input }
  }

  const slashMatch = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._:-]+)$/.exec(rawName)
  if (slashMatch) {
    return { server: slashMatch[1], tool: slashMatch[2], arguments: input }
  }

  return null
}

/** 保留 ACP 原始字段，同时映射到现有渲染消息卡的类型与常用字段。 */
function acpToolUpdateToItem(update = {}, previous = {}) {
  const callId = String(update.toolCallId || previous.call_id || update.call_id || previous.id || update.id || '')
  const name = pickToolName(update.name, previous.name)
  const hasExplicitName = Boolean(name && name !== 'tool')
  const normalizedName = name.toLowerCase()
  const status = String(update.status || previous.status || 'in_progress')
  const kind = (update.kind && (update.kind !== 'other' || !previous.kind))
    ? update.kind
    : (previous.kind || 'other')
  const mergedInput = mergeToolInputs(previous, update)
  const hasInputKeys = Object.keys(mergedInput).length > 0
  const rawInput = hasInputKeys ? mergedInput : (update.rawInput ?? previous.rawInput)
  const locations = (Array.isArray(update.locations) && update.locations.length)
    ? update.locations
    : (previous.locations || [])
  const content = (Array.isArray(update.content) && update.content.length)
    ? update.content
    : []
  const rawOutput = update.rawOutput
  const title = (!isGenericExecTitle(update.title) ? update.title : '') || previous.title || update.title || ''
  const output = toolOutputText({ rawOutput, content }) || previous.aggregated_output || ''
  const serializedArgs = stringifyArguments(hasInputKeys ? mergedInput : (previous.arguments ?? {}))

  // Strip bulky raw `content` arrays and `rawOutput` duplicates once `aggregated_output`
  // and `changes` have been extracted, avoiding ~3.4x per-item IPC & JSONL payload bloat.
  const common = {
    call_id: callId,
    id: callId,
    name,
    status,
    kind,
    title: String(title || ''),
    locations,
    ...(rawInput !== undefined ? { rawInput } : {}),
  }

  const mcp = resolveMcpToolCall(name, mergedInput, previous)
  if (mcp) {
    return {
      ...common,
      type: 'mcp_tool_call',
      server: mcp.server,
      tool: mcp.tool,
      arguments: mcp.arguments,
      aggregated_output: output,
    }
  }

  if (
    SHELL_TOOL_NAMES.has(normalizedName)
    || (!hasExplicitName && (kind === 'execute' || previous.type === 'command_execution'))
  ) {
    const command = toolCommand(mergedInput, update.title || previous.title, previous.command)
    const toolSummary = String(mergedInput.toolSummary || mergedInput.description || previous.toolSummary || '')
    return {
      ...common,
      type: 'command_execution',
      command,
      ...(toolSummary ? { toolSummary } : {}),
      aggregated_output: output,
    }
  }

  if (
    READ_FILE_TOOL_NAMES.has(normalizedName)
    || (!hasExplicitName && (kind === 'read' || previous.type === 'read'))
  ) {
    return {
      ...common,
      type: 'read',
      arguments: serializedArgs,
      aggregated_output: output,
    }
  }

  const diffs = toolDiffs({ content })
  const changes = diffs.length ? diffs : (Array.isArray(previous.changes) ? previous.changes : [])
  if (
    FILE_EDIT_TOOL_NAMES.has(normalizedName)
    || changes.length > 0
    || (!hasExplicitName && (kind === 'edit' || previous.type === 'file_change'))
  ) {
    return {
      ...common,
      type: 'file_change',
      arguments: serializedArgs,
      changes,
      _fileChanges: changes,
      aggregated_output: output,
    }
  }

  return {
    ...common,
    type: 'function_call',
    arguments: serializedArgs,
    aggregated_output: output,
  }
}

function replayFingerprint(sessionId, update, text) {
  return JSON.stringify([
    sessionId,
    update.sessionUpdate,
    update.messageId || '',
    update.content?.type || 'text',
    text,
  ])
}

function withEventContext(message, event, replay) {
  return {
    ...message,
    sessionId: event.sessionId || message.sessionId || '',
    _historyReplay: replay,
    _eventPhase: replay ? 'replay' : 'live',
  }
}

/**
 * ACP session/update → 与现有 CLI 面板同构的消息事件。
 * 同一 transformer 只服务一个 turn；load 回放可在 turn 开始前写入。
 */
function createAcpSessionTransformer({ onEvent = () => {}, onMetrics = () => {}, replaySeen = new Set() } = {}) {
  const toolCalls = new Map()
  const replayOccurrences = new Map()
  const thoughts = { live: new Map(), replay: new Map() }
  const activeThoughts = { live: null, replay: null }
  const unnamedThoughtSeq = { live: 0, replay: 0 }

  function emit(message, event, replay) {
    onEvent(withEventContext(message, event, replay))
  }

  function phaseKey(replay) {
    return replay ? 'replay' : 'live'
  }

  function resolveThoughtId(messageId, replay) {
    const trimmed = String(messageId || '').trim()
    if (trimmed) return `thought:${trimmed}`
    const key = phaseKey(replay)
    const active = activeThoughts[key]
    if (active?.unnamed) return active.id
    unnamedThoughtSeq[key] += 1
    return `thought:current-${unnamedThoughtSeq[key]}`
  }

  function flushActiveThought(event, replay, nextThoughtId = '') {
    const key = phaseKey(replay)
    const active = activeThoughts[key]
    if (!active) return
    if (nextThoughtId && active.id === nextThoughtId) return
    activeThoughts[key] = null
    emit({
      type: 'item.completed',
      item: { type: 'reasoning', id: active.id, call_id: active.id, text: active.text, cumulative: true },
    }, event || active.event || {}, replay)
  }

  function write(event = {}) {
    let update = event.update || event
    if (!update || typeof update !== 'object') return false
    if (!update.sessionUpdate && update.kind) update = { ...update, sessionUpdate: update.kind }
    const type = update.sessionUpdate
    if (!type) return false
    const replay = event.replay === true || event.phase === 'replay' || event._historyReplay === true

    if (['agent_message_chunk', 'agent_thought_chunk', 'user_message_chunk'].includes(type)) {
      const text = textFromAcpContent(update.content)
      if (!text) return false
      if (replay) {
        const fingerprint = replayFingerprint(event.sessionId || '', update, text)
        const occurrence = (replayOccurrences.get(fingerprint) || 0) + 1
        replayOccurrences.set(fingerprint, occurrence)
        const occurrenceKey = `${fingerprint}#${occurrence}`
        if (replaySeen.has(occurrenceKey)) return false
        replaySeen.add(occurrenceKey)
        // 防止长驻连接的反复 load 让去重表无限增长；实时通知从不进入此表。
        if (replaySeen.size > 5000) replaySeen.delete(replaySeen.values().next().value)
      }
      if (type === 'user_message_chunk') {
        flushActiveThought(event, replay)
        emit({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, _messageId: update.messageId || '' }, event, replay)
      } else if (type === 'agent_message_chunk') {
        flushActiveThought(event, replay)
        emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, _messageId: update.messageId || '' }, event, replay)
      } else {
        const id = resolveThoughtId(update.messageId, replay)
        flushActiveThought(event, replay, id)
        const key = phaseKey(replay)
        const accumulated = (thoughts[key].get(id) || '') + text
        thoughts[key].set(id, accumulated)
        activeThoughts[key] = {
          id,
          text: accumulated,
          unnamed: !String(update.messageId || '').trim(),
          event,
        }
        emit({ type: 'item.updated', item: { type: 'reasoning', id, call_id: id, text: accumulated, cumulative: true } }, event, replay)
      }
      return true
    }

    switch (type) {
      case 'available_commands_update':
        emit({ type: 'system', subtype: 'capabilities', availableCommands: update.availableCommands || [] }, event, replay)
        return true
      case 'usage_update': {
        if (replay) return true // 历史上下文占用绝不能覆盖当前 turn 的状态栏。
        const full = extractAcpTurnUsageUpdate(update)
        if (full) onMetrics(full, { source: 'usage_update', scope: 'turn-final', replay })
        else if (Number.isFinite(Number(update.used)) && Number.isFinite(Number(update.size))) {
          onMetrics({ contextUsed: Number(update.used), contextSize: Number(update.size) }, { source: 'usage_update', scope: 'turn-live', replay })
        }
        return true
      }
      case 'session_info_update':
        emit({ type: 'system', subtype: 'session_info', title: String(update.title || '') }, event, replay)
        return true
      case 'current_mode_update':
        emit({ type: 'system', subtype: 'mode', currentModeId: String(update.currentModeId || '') }, event, replay)
        return true
      case 'config_option_update':
        emit({ type: 'system', subtype: 'config_options', configOptions: update.configOptions || [] }, event, replay)
        return true
      case 'plan': {
        const entries = Array.isArray(update.entries) ? update.entries : []
        if (!entries.length) return true
        flushActiveThought(event, replay)
        const id = String(update.planId || update.id || 'acp-plan')
        const allTerminal = entries.every(entry => {
          const st = String(entry?.status || '').toLowerCase()
          return st === 'completed' || st === 'done' || st === 'skipped' || st === 'failed' || st === 'cancelled' || st === 'canceled'
        })
        const status = allTerminal ? 'completed' : 'in_progress'
        const hadPrev = toolCalls.has(id)
        const item = {
          type: 'function_call',
          call_id: id,
          id,
          name: 'acp_plan',
          status,
          kind: 'other',
          title: 'Steps',
          locations: [],
          rawInput: { entries },
          arguments: stringifyArguments({ entries }),
          aggregated_output: '',
        }
        toolCalls.set(id, item)
        emit({ type: allTerminal ? 'item.completed' : (hadPrev ? 'item.updated' : 'item.started'), item }, event, replay)
        return true
      }
      case 'tool_call':
      case 'tool_call_update': {
        const id = String(update.toolCallId || '')
        if (!id) return false
        flushActiveThought(event, replay)
        const previous = toolCalls.get(id) || {}
        const item = acpToolUpdateToItem(update, previous)
        toolCalls.set(id, item)
        const terminal = update.status === 'completed' || update.status === 'failed'
        emit({ type: terminal ? 'item.completed' : (type === 'tool_call' ? 'item.started' : 'item.updated'), item }, event, replay)
        return true
      }
      default:
        // 协议扩展不当作错误；原始 update 供诊断与未来 renderer handler 消费。
        emit({ type: 'system', subtype: 'acp_update', update }, event, replay)
        return true
    }
  }

  function complete(result = {}, event = {}) {
    flushActiveThought(event, false)
    if (result.usage) {
      const sample = normalizeAcpUsage(result.usage)
      const durationMs = Number(event.durationMs)
      const completedAt = Number(event.completedAt)
      if (Number.isFinite(durationMs) && durationMs > 0) sample.durationMs = durationMs
      if (Number.isFinite(completedAt) && completedAt > 0) sample.completedAt = Math.round(completedAt)
      onMetrics(sample, { source: 'prompt_result', scope: 'turn-final', replay: false })
    }
    const stopReason = String(result.stopReason || '')
    const success = stopReason === 'end_turn'
    const message = {
      type: 'turn.completed',
      success,
      subtype: stopReason === 'cancelled' ? 'aborted' : (success ? 'success' : 'failed'),
      stopReason,
      sessionId: event.sessionId || result.sessionId || '',
    }
    if (!success && stopReason !== 'cancelled') {
      emit({ type: 'item.completed', item: { type: 'error', id: `stop:${stopReason || 'unknown'}`, text: `ACP turn stopped: ${stopReason || 'unknown'}` } }, event, false)
    }
    emit(message, event, false)
    return message
  }

  function beginReplay() {
    // 每次 session/load 都是新批次：批内重复原文有不同序号，下一批则可与上一批对位去重。
    replayOccurrences.clear()
    thoughts.replay.clear()
    activeThoughts.replay = null
    unnamedThoughtSeq.replay = 0
  }

  function reset() {
    toolCalls.clear()
    thoughts.live.clear()
    thoughts.replay.clear()
    activeThoughts.live = null
    activeThoughts.replay = null
    unnamedThoughtSeq.live = 0
    unnamedThoughtSeq.replay = 0
    // replaySeen 故意跨 reset 保留：同一长驻会话再次 load 仍需去重。
  }

  return { write, complete, reset, beginReplay, toolCalls, replaySeen }
}

function permissionRequestToEvent(request = {}) {
  return {
    type: 'permission.request',
    requestId: request.id,
    sessionId: request.sessionId || '',
    toolCall: request.toolCall || null,
    options: Array.isArray(request.options) ? request.options : [],
  }
}

module.exports = {
  createAcpSessionTransformer,
  acpToolUpdateToItem,
  permissionRequestToEvent,
  textFromAcpContent,
  toolOutputText,
  toolDiffs,
}
