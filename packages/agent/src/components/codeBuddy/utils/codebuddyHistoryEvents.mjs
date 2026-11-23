import { buildFunctionCallToolState } from '../../codeX/utils/functionCallToolPreview.mjs'

/**
 * CodeBuddy 历史事件 → UI 消息映射（P2 批次 B）。
 *
 * 输入：GET_SESSION 返回的归一事件序列（historyReader 产，
 * 与实时流 streamTransform 输出同构）。
 * 输出：与 useCodebuddyAgentStream 渲染形态一致的 messages 数组，
 * 保证「历史恢复」与「实时流」同一套卡片渲染。
 */

function tryParseJsonObject(raw) {
  if (!raw || typeof raw !== 'string') return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch (_) {
    return null
  }
}

function getActivityLabel(toolName) {
  const n = String(toolName || '').toLowerCase()
  if (['shell', 'bash', 'execute', 'command_execution', 'powershell'].includes(n)) return 'Ran'
  if (['file_change', 'apply_patch', 'write_file', 'write', 'edit', 'str_replace', 'str_replace_editor'].includes(n)) return 'Edited'
  if (['thinking', 'reasoning'].includes(n)) return 'Thinking'
  if (['web_search'].includes(n)) return 'Searching'
  return 'Tool'
}

/**
 * @param {Array<object>} events - 归一事件序列
 * @param {object} opts
 * @param {() => number} opts.nextMsgId
 * @param {object} [opts.toolMatchers] - { isWriteTool, isEditTool, isBashTool, isReadTool }
 * @param {string} [opts.cwd] - bash 卡 bashCwd 回显
 * @returns {Array<object>} UI messages
 */
export function codebuddyEventsToMessages(events, { nextMsgId, toolMatchers = {}, cwd = '' } = {}) {
  const messages = []
  const pending = new Map() // call_id → tool 消息
  const {
    isWriteTool = () => false,
    isEditTool = () => false,
    isBashTool = () => false,
    isReadTool = () => false,
  } = toolMatchers

  function findTool(callId) {
    if (!callId) return null
    const direct = pending.get(callId)
    if (direct) return direct
    return messages.find(m => m.role === 'tool' && m.toolUseId === String(callId)) || null
  }

  for (const ev of Array.isArray(events) ? events : []) {
    if (ev?.type === 'user') {
      const blocks = Array.isArray(ev.message?.content) ? ev.message.content : []
      const text = blocks.map(b => (typeof b?.text === 'string' ? b.text : '')).join('')
      if (!text.trim()) continue
      messages.push({
        id: nextMsgId(),
        role: 'user',
        text,
        content: [{ type: 'text', text }],
        images: [],
        files: [],
      })
      continue
    }

    if (ev?.type === 'assistant') {
      const blocks = Array.isArray(ev.message?.content) ? ev.message.content : []
      const text = blocks.map(b => (typeof b?.text === 'string' ? b.text : '')).join('')
      if (!text.trim()) continue
      messages.push({
        id: nextMsgId(),
        role: 'assistant',
        text,
        _textSource: 'assistant',
      })
      continue
    }

    if (ev?.type === 'item.started' || ev?.type === 'item.updated' || ev?.type === 'item.completed') {
      const item = ev?.item
      if (!item) continue
      const callId = String(item.call_id || item.id || '')
      const isFinal = ev.type === 'item.completed'

      if (item.type === 'reasoning') {
        messages.push({
          id: nextMsgId(),
          role: 'tool',
          toolName: 'thinking',
          rawType: 'reasoning',
          activityLabel: getActivityLabel('thinking'),
          toolUseId: callId || `reasoning-${messages.length}`,
          text: item.text || '',
          status: 'done',
          expanded: false,
          newContent: '',
          diffLines: [],
        })
        continue
      }

      if (item.type === 'command_execution') {
        const existing = findTool(callId)
        if (existing) {
          existing.bashOutput = item.aggregated_output || existing.bashOutput || ''
          existing.bashExitCode = item.exit_code ?? existing.bashExitCode
          existing.newContent = item.aggregated_output || existing.newContent || ''
          existing.text = JSON.stringify({
            command: item.command || existing.bashCmd || '',
            status: item.status,
            exit_code: item.exit_code,
          }, null, 2)
          existing.status = item.status === 'failed' || item.exit_code === 1 ? 'error' : (isFinal ? 'done' : existing.status)
          if (isFinal) pending.delete(callId)
          continue
        }
        const toolMsg = {
          id: nextMsgId(),
          role: 'tool',
          toolName: 'shell',
          rawType: 'command_execution',
          activityLabel: getActivityLabel('shell'),
          toolUseId: callId,
          filePath: '',
          bashCmd: item.command || '',
          bashCwd: cwd || '',
          bashOutput: item.aggregated_output || '',
          bashExitCode: item.exit_code,
          expanded: true,
          newContent: item.aggregated_output || '',
          diffLines: [],
          text: JSON.stringify({
            command: item.command || '',
            status: item.status,
            exit_code: item.exit_code,
          }, null, 2),
          status: item.status === 'failed' || item.exit_code === 1 ? 'error' : (isFinal ? 'done' : 'running'),
        }
        messages.push(toolMsg)
        if (!isFinal && callId) pending.set(callId, toolMsg)
        continue
      }

      if (item.type === 'function_call') {
        const name = item.name || 'tool'
        const args = tryParseJsonObject(item.arguments || '{}') || {}
        const previewState = buildFunctionCallToolState({
          toolName: name,
          args,
          isWriteTool,
          isEditTool,
          isBashTool,
          isReadTool,
        })
        const existing = findTool(callId)
        if (existing) {
          // completed 事件可能不带 arguments——仅在携带时重建 previewState，
          // 否则保留 started/updated 阶段已解析的字段（filePath/newContent 等）
          if (item.arguments) {
            Object.assign(existing, previewState)
          }
          existing.toolResultContent = item.aggregated_output || existing.toolResultContent || ''
          existing.status = item.status === 'failed' ? 'error' : (isFinal ? 'done' : existing.status)
          if (isFinal) pending.delete(callId)
          continue
        }
        const toolMsg = {
          id: nextMsgId(),
          role: 'tool',
          toolName: name,
          rawType: item.type || name,
          activityLabel: getActivityLabel(name),
          toolUseId: callId,
          expanded: true,
          ...previewState,
          text: JSON.stringify(args, null, 2),
          toolResultContent: item.aggregated_output || '',
          status: item.status === 'failed' ? 'error' : (isFinal ? 'done' : 'running'),
        }
        messages.push(toolMsg)
        if (!isFinal && callId) pending.set(callId, toolMsg)
        continue
      }

      if (item.type === 'error') {
        messages.push({
          id: nextMsgId(),
          role: 'tool',
          toolName: 'error',
          rawType: 'error',
          activityLabel: 'Error',
          toolUseId: callId || `error-${messages.length}`,
          text: item.text || item.message || '',
          status: 'error',
          expanded: true,
          newContent: '',
          diffLines: [],
        })
        continue
      }

      // 未知 item：通用 tool 卡兜底（保持渲染不丢；同 call_id 合并不重复渲染）
      const existingGeneric = findTool(callId)
      if (existingGeneric) {
        existingGeneric.status = item.status === 'failed' ? 'error' : (isFinal ? 'done' : existingGeneric.status)
        if (isFinal) pending.delete(callId)
        continue
      }
      const genericMsg = {
        id: nextMsgId(),
        role: 'tool',
        toolName: item.name || item.type || 'tool',
        rawType: item.type || '',
        activityLabel: getActivityLabel(item.name || item.type),
        toolUseId: callId || `item-${messages.length}`,
        text: JSON.stringify(item, null, 2),
        status: isFinal ? 'done' : 'running',
        expanded: false,
        newContent: '',
        diffLines: [],
      }
      messages.push(genericMsg)
      if (!isFinal && callId) pending.set(callId, genericMsg)
    }
  }

  return messages
}
