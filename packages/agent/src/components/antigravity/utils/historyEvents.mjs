import { buildFunctionCallToolState } from '../../agentCommon/utils/functionCallToolPreview.mjs'
import { stripSystemContextTags } from '../../agentCommon/utils/helpers.js'
import { isInlineCollapsibleTaskTool } from '../../agentCommon/utils/taskPanelState.mjs'
import {
  attachTurnTokensToLastRenderableMessage,
  normalizeTurnTokens,
} from '../../agentCommon/utils/turnTokensAttachment.mjs'
import { antigravityMetricsAdapter } from './antigravityMetricsAdapter.mjs'
import {
  ANTIGRAVITY_ITEM_TOOL_HANDLERS,
  antigravityActivityLabel,
  antigravityMcpIdentity,
  antigravityToolInput,
} from './toolItemHandlers.mjs'

function eventText(event) {
  return (Array.isArray(event?.message?.content) ? event.message.content : [])
    .filter(block => block?.type === 'text')
    .map(block => block.text || '')
    .join('')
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
    const mcpInfo = antigravityMcpIdentity(item)
    const effectiveType = mcpInfo.isMcp ? 'mcp_tool_call' : item.type
    base.rawType = effectiveType || base.rawType || ''
    base.status = item.status === 'failed' ? 'error' : (isFinal ? 'done' : 'running')

    const handler = ANTIGRAVITY_ITEM_TOOL_HANDLERS[effectiveType]
    if (handler) {
      const resolvedName = typeof handler.toolName === 'function' ? handler.toolName(item) : handler.toolName
      Object.assign(
        base,
        existing ? {} : handler.baseProps(item, { cwd }),
        handler.mergeProps(item, base),
        {
          toolName: resolvedName,
          rawType: effectiveType || base.rawType || resolvedName,
          activityLabel: handler.activityLabel?.(item) || antigravityActivityLabel(resolvedName),
        },
      )
    } else if (effectiveType === 'function_call') {
      const args = antigravityToolInput(item)
      const hasArgs = Object.keys(args).length > 0
      const resolvedName = (item.name && item.name !== 'tool') ? item.name : (base.toolName || 'tool')
      base.toolName = resolvedName
      base.activityLabel = antigravityActivityLabel(resolvedName)
      if (isInlineCollapsibleTaskTool(resolvedName) && base.status !== 'error') {
        base.expanded = false
      }
      if (!existing || hasArgs || !base.text || base.text === '{}') {
        const preview = buildFunctionCallToolState({
          toolName: resolvedName, args, isWriteTool, isEditTool, isBashTool, isReadTool,
        })
        Object.assign(base, preview, { text: JSON.stringify(args, null, 2) })
      }
      if (item.aggregated_output) {
        base.toolResultContent = item.aggregated_output
        base.newContent = item.aggregated_output
      } else {
        base.toolResultContent = base.toolResultContent || ''
      }
    } else {
      const resolvedName = item.name || effectiveType || 'tool'
      Object.assign(base, {
        toolName: resolvedName,
        activityLabel: antigravityActivityLabel(resolvedName),
        text: JSON.stringify(item, null, 2),
        expanded: false,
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
      if (text) {
        const turnTokens = event._turnTokens ? normalizeTurnTokens(event._turnTokens) : null
        messages.push({
          id: nextMsgId(),
          role: 'assistant',
          text,
          _textSource: 'assistant',
          ...(turnTokens ? { _turnTokens: turnTokens } : {}),
        })
      }
      continue
    }
    if (event?.type === 'metrics') {
      const rank = antigravityMetricsAdapter.finalRank(event)
      if (rank) {
        const picked = antigravityMetricsAdapter.pickTurnTokens(event)
        if (picked) {
          attachTurnTokensToLastRenderableMessage(messages, picked, {
            replace: rank === 'final-override',
            merge: rank === 'final-merge',
          })
        }
      }
      continue
    }
    if (event?.type === 'system' && event?.subtype === 'notice') {
      const text = stripSystemContextTags(eventText(event))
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
