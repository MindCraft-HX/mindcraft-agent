import { buildFunctionCallToolState } from '../../agentCommon/utils/functionCallToolPreview.mjs'
import {
  ANTIGRAVITY_ITEM_TOOL_HANDLERS,
  antigravityActivityLabel,
  antigravityFileChanges,
} from './toolItemHandlers.mjs'

function eventText(event) {
  return (Array.isArray(event?.message?.content) ? event.message.content : [])
    .filter(block => block?.type === 'text')
    .map(block => block.text || '')
    .join('')
}

function parseArguments(raw) {
  if (raw && typeof raw === 'object') return raw
  try { return JSON.parse(raw || '{}') } catch (_) { return {} }
}

export function antigravityEventsToMessages(events, { nextMsgId, toolMatchers = {}, cwd = '' } = {}) {
  const messages = []
  const pending = new Map()
  const {
    isWriteTool = () => false, isEditTool = () => false,
    isBashTool = () => false, isReadTool = () => false,
  } = toolMatchers

  function upsertTool(item, isFinal) {
    const callId = String(item.call_id || item.id || '')
    const existing = pending.get(callId) || null
    const base = existing || {
      id: nextMsgId(), role: 'tool', toolUseId: callId,
      expanded: true, newContent: '', diffLines: [],
    }
    base.rawType = item.type || base.rawType || ''
    base.status = item.status === 'failed' ? 'error' : (isFinal ? 'done' : 'running')
    base.activityLabel = antigravityActivityLabel(item.name || item.type)

    if (item.type === 'reasoning') {
      Object.assign(base, {
        toolName: 'thinking', text: item.text || '', newContent: item.text || '', expanded: false,
      })
    } else if (item.type === 'command_execution') {
      Object.assign(base, {
        toolName: 'shell', bashCmd: item.command || base.bashCmd || '', bashCwd: cwd,
        bashOutput: item.aggregated_output || base.bashOutput || '',
        newContent: item.aggregated_output || base.newContent || '',
        text: JSON.stringify({ command: item.command || base.bashCmd || '', status: item.status }, null, 2),
      })
    } else if (item.type === 'file_change') {
      const changes = antigravityFileChanges(item)
      Object.assign(base, {
        toolName: 'file_change', filePath: changes[0]?.path || base.filePath || '',
        _fileChanges: changes, newContent: item.aggregated_output || base.newContent || '',
        toolResultContent: item.aggregated_output || base.toolResultContent || '',
        text: JSON.stringify({ changes }, null, 2),
      })
    } else if (item.type === 'read') {
      const handler = ANTIGRAVITY_ITEM_TOOL_HANDLERS.read
      Object.assign(
        base,
        existing ? {} : handler.baseProps(item, { cwd }),
        handler.mergeProps(item, base),
        { toolName: handler.toolName(item) },
      )
    } else if (item.type === 'function_call') {
      const args = parseArguments(item.arguments)
      const preview = buildFunctionCallToolState({
        toolName: item.name || 'tool', args, isWriteTool, isEditTool, isBashTool, isReadTool,
      })
      Object.assign(base, {
        toolName: item.name || 'tool', ...preview,
        toolResultContent: item.aggregated_output || base.toolResultContent || '',
        newContent: item.aggregated_output || base.newContent || '',
        text: JSON.stringify(args, null, 2),
      })
    } else if (item.type === 'error') {
      Object.assign(base, {
        toolName: 'error', text: item.text || item.message || '', status: 'error',
      })
    } else {
      Object.assign(base, {
        toolName: item.name || item.type || 'tool', text: JSON.stringify(item, null, 2), expanded: false,
      })
    }

    if (!existing) messages.push(base)
    if (isFinal) pending.delete(callId)
    else if (callId) pending.set(callId, base)
  }

  for (const event of Array.isArray(events) ? events : []) {
    if (event?.type === 'user') {
      const text = eventText(event)
      const media = (Array.isArray(event.media) ? event.media : []).filter(item => item?.readable && item?.data)
      if (!text.trim() && !media.length) continue
      const images = media.map(item => ({
        isImage: true, mediaType: item.mimeType || 'image/png',
        dataUrl: `data:${item.mimeType || 'image/png'};base64,${item.data}`,
      }))
      const content = []
      if (text) content.push({ type: 'text', text })
      for (const item of media) {
        content.push({
          type: 'image',
          source: { type: 'base64', media_type: item.mimeType || 'image/png', data: item.data },
        })
      }
      messages.push({ id: nextMsgId(), role: 'user', text, content, images, files: [] })
      continue
    }
    if (event?.type === 'assistant') {
      const text = eventText(event)
      if (text) messages.push({ id: nextMsgId(), role: 'assistant', text, _textSource: 'assistant' })
      continue
    }
    if (event?.type === 'system' && event?.subtype === 'notice') {
      const text = eventText(event)
      if (text) messages.push({ id: nextMsgId(), role: 'system', text: `⚠️ ${text}` })
      continue
    }
    if (['item.started', 'item.updated', 'item.completed'].includes(event?.type) && event.item) {
      upsertTool(event.item, event.type === 'item.completed')
    }
  }
  for (const message of pending.values()) {
    if (message.status === 'running') message.status = 'done'
  }
  return messages
}
