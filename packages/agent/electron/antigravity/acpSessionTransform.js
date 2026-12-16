'use strict'

const { normalizeAcpUsage, extractAcpTurnUsageUpdate } = require('./usageNormalizer')

function textFromAcpContent(content) {
  if (typeof content === 'string') return content
  return typeof content?.text === 'string' ? content.text : ''
}

function stringifyArguments(value) {
  if (typeof value === 'string') return value
  try { return JSON.stringify(value ?? {}) } catch (_) { return '{}' }
}

function toolOutputText(update = {}) {
  if (typeof update.rawOutput === 'string') return update.rawOutput
  if (update.rawOutput !== undefined && update.rawOutput !== null) {
    try { return JSON.stringify(update.rawOutput) } catch (_) { return String(update.rawOutput) }
  }
  return (Array.isArray(update.content) ? update.content : [])
    .filter(entry => entry?.type === 'content')
    .map(entry => textFromAcpContent(entry.content))
    .filter(Boolean)
    .join('\n')
}

function toolDiffs(update = {}) {
  return (Array.isArray(update.content) ? update.content : [])
    .filter(entry => entry?.type === 'diff')
    .map(entry => ({ path: String(entry.path || ''), newText: String(entry.newText || '') }))
}

function toolCommand(update = {}) {
  const input = update.rawInput || update.args || {}
  return String(input.CommandLine || input.command || input.cmd || input.Command || '')
}

/** 保留 ACP 原始字段，同时映射到现有渲染消息卡的类型与常用字段。 */
function acpToolUpdateToItem(update = {}, previous = {}) {
  const merged = { ...previous, ...update }
  const callId = String(merged.toolCallId || previous.call_id || '')
  const name = String(merged.name || previous.name || 'tool')
  const status = String(merged.status || previous.status || 'in_progress')
  const output = toolOutputText(merged)
  const common = {
    call_id: callId,
    id: callId,
    name,
    status,
    kind: merged.kind || previous.kind || 'other',
    title: merged.title || previous.title || '',
    locations: merged.locations || previous.locations || [],
    rawInput: merged.rawInput ?? previous.rawInput,
    rawOutput: merged.rawOutput ?? previous.rawOutput,
    content: merged.content || previous.content || [],
  }
  if (merged.kind === 'execute') {
    return {
      ...common,
      type: 'command_execution',
      command: toolCommand(merged) || previous.command || '',
      aggregated_output: output,
    }
  }
  if (merged.kind === 'read') {
    return {
      ...common,
      type: 'read',
      arguments: stringifyArguments(merged.args ?? merged.rawInput ?? previous.arguments ?? {}),
      aggregated_output: output,
    }
  }
  if (merged.kind === 'edit') {
    const changes = toolDiffs(merged)
    return {
      ...common,
      type: 'file_change',
      arguments: stringifyArguments(merged.args ?? merged.rawInput ?? previous.arguments ?? {}),
      changes,
      _fileChanges: changes,
      aggregated_output: output,
    }
  }
  return {
    ...common,
    type: 'function_call',
    arguments: stringifyArguments(merged.args ?? merged.rawInput ?? previous.arguments ?? {}),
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

  function emit(message, event, replay) {
    onEvent(withEventContext(message, event, replay))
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
        emit({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, _messageId: update.messageId || '' }, event, replay)
      } else if (type === 'agent_message_chunk') {
        emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, _messageId: update.messageId || '' }, event, replay)
      } else {
        const id = `thought:${update.messageId || 'current'}`
        emit({ type: 'item.updated', item: { type: 'reasoning', id, call_id: id, text } }, event, replay)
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
      case 'tool_call':
      case 'tool_call_update': {
        const id = String(update.toolCallId || '')
        if (!id) return false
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
    if (result.usage) onMetrics(normalizeAcpUsage(result.usage), { source: 'prompt_result', scope: 'turn-final', replay: false })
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
  }

  function reset() {
    toolCalls.clear()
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
