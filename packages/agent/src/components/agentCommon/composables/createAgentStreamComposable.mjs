import { nextTick } from 'vue'
import { getLiveAppPreferences } from '../../../settings/appPreferences.mjs'
import { shouldNotifyOnTaskDone } from '../utils/taskDoneNotification.mjs'
import { sortChatsByRecencyInPlace } from '../utils/chatRecency.mjs'
import { findChatBySessionId } from '../utils/sessionRouting.mjs'
import { buildFunctionCallToolState } from '../utils/functionCallToolPreview.mjs'
import {
  applyTaskToolEvent,
  isInlineCollapsibleTaskTool,
  isTaskToolName,
  prepareTaskStateForUserTurn,
} from '../utils/taskPanelState.mjs'

function pushMessage(tab, onNewMessage, msg) {
  tab.messages.push(msg)
  onNewMessage?.()
}

function ensureAssistantMessage(tab, nextMsgId, onNewMessage) {
  let msg = tab.currentAssistantId
    ? tab.messages.find(m => m.id === tab.currentAssistantId)
    : null
  if (msg) return msg

  const id = nextMsgId()
  tab.currentAssistantId = id
  msg = { id, role: 'assistant', text: '', _textSource: '' }
  pushMessage(tab, onNewMessage, msg)
  return msg
}

function appendAssistantText(tab, nextMsgId, onNewMessage, text) {
  if (!text) return
  const msg = ensureAssistantMessage(tab, nextMsgId, onNewMessage)
  msg.text = (msg.text || '') + text
  msg._textSource = 'assistant'
}

function sweepRunningToolMessages(tab, status = 'done') {
  if (!Array.isArray(tab?.messages)) return
  for (const m of tab.messages) {
    if (m.role === 'tool' && m.status === 'running') m.status = status
  }
}

export function normalizeToolStatus(itemStatus, isFinal) {
  if (itemStatus === 'failed') return 'error'
  if (itemStatus === 'completed') return 'done'
  return isFinal ? 'done' : 'running'
}

function tryParseJsonObject(raw) {
  if (!raw || typeof raw !== 'string') return null
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch (_) {
    return null
  }
}

function upsertToolMessage(tab, onNewMessage, createToolMessage, toolUseId, factory) {
  const existing = toolUseId
    ? tab.messages.find(m => m.role === 'tool' && m.toolUseId === toolUseId)
    : null
  if (existing) {
    const next = factory(existing, false) || existing
    Object.assign(existing, next)
    return existing
  }

  const created = factory(null, true)
  pushMessage(tab, onNewMessage, createToolMessage(created))
  return tab.messages[tab.messages.length - 1]
}

/**
 * Create the provider-neutral renderer stream kernel.
 *
 * Provider adapters own protocol-specific item handlers, runtime transitions,
 * system subtypes, done binding rules, log labels and error text. The kernel
 * owns message routing, tool upsert, throttling, terminal cleanup and notify.
 */
export function createAgentStreamComposable({
  tabs, projects, getActiveProjectId, isPanelActive, onBackgroundTaskDone,
  scrollBottom, saveHistory, nextMsgId,
  isWriteTool, isEditTool, isBashTool, isReadTool,
  inferToolFailureFromText, createToolMessage, onNewMessage, trimMessages,
  runtime,
  itemHandlers,
  getActivityLabel,
  handleSystemMessage = () => false,
  resolveDoneBinding = ({ cliSessionId, filePath }) => ({ cliSessionId, filePath }),
  buildFunctionCallState = buildFunctionCallToolState,
  preserveFunctionCallPreviewWithoutArguments = true,
  errorText = null,
  resolveToolError = null,
  streamLogLabel = 'agent-stream',
  messageLogLabel = 'agent',
  saveDelay = 3000,
  flashTaskbar = () => {
    if (getLiveAppPreferences().flashTaskbarEnabled !== false) {
      window.electronAPI?.flashTaskbar?.()
    }
  },
}) {
  function applyResolvedToolError(tab, toolUseId, item, toolName) {
    if (typeof resolveToolError !== 'function' || !toolUseId) return
    const msg = tab.messages.find(m => m.role === 'tool' && m.toolUseId === toolUseId)
    if (!msg || msg.status !== 'error' || msg.toolError) return
    const text = resolveToolError({ item, toolName, message: msg })
    if (text) msg.toolError = String(text)
  }

  function handleToolItem(tab, item, isFinal, runId = '') {
    const scopedToolUseId = (rawId) => {
      if (!rawId) return ''
      return runId ? `${runId}:${rawId}` : String(rawId)
    }

    if (item.type === 'function_call') {
      const toolUseId = scopedToolUseId(item.call_id || item.id)
      if (!toolUseId) return
      const name = item.name || 'tool'
      const hasArguments = Boolean(item.arguments)
      const args = tryParseJsonObject(item.arguments || '{}') || {}
      const hasNonEmptyArgs = Object.keys(args).length > 0
      const previewState = buildFunctionCallState({
        toolName: name,
        args,
        isWriteTool,
        isEditTool,
        isBashTool,
        isReadTool,
      })

      const upsertedMsg = upsertToolMessage(tab, onNewMessage, createToolMessage, toolUseId, (existing, isNew) => {
        const resultPatch = item.aggregated_output !== undefined
          ? { toolResultContent: item.aggregated_output || existing?.toolResultContent || '' }
          : {}
        const namePatch = (!isNew && name && name !== 'tool' && (!existing?.toolName || existing.toolName === 'tool'))
          ? {
              toolName: name,
              activityLabel: getActivityLabel(name),
              ...(isInlineCollapsibleTaskTool(name) ? { expanded: false } : {}),
            }
          : {}
        if (
          preserveFunctionCallPreviewWithoutArguments
          && !isNew
          && (!hasArguments || (!hasNonEmptyArgs && existing?.text && existing.text !== '{}'))
        ) {
          return { ...namePatch, ...resultPatch, status: normalizeToolStatus(item.status, isFinal) }
        }
        const nextStatus = normalizeToolStatus(item.status, isFinal)
        return {
          ...(!isNew ? namePatch : {
            toolName: name,
            rawType: item.type || name,
            activityLabel: getActivityLabel(name),
            toolUseId,
            expanded: nextStatus === 'error' ? true : !isInlineCollapsibleTaskTool(name),
            ...previewState,
          }),
          ...(isNew ? {} : previewState),
          ...resultPatch,
          status: nextStatus,
          text: JSON.stringify(args, null, 2),
        }
      })
      const effectiveToolName = (name && name !== 'tool') ? name : (upsertedMsg?.toolName || name)
      if (isTaskToolName(effectiveToolName)) {
        applyTaskToolEvent(tab, {
          toolName: effectiveToolName,
          toolUseId,
          input: hasNonEmptyArgs ? args : (upsertedMsg?.text || null),
          output: item.aggregated_output || null,
          sourceMessageId: upsertedMsg?.id ?? null,
        })
      }
      applyResolvedToolError(tab, toolUseId, item, name)
      return
    }

    const handler = itemHandlers[item.type]
    if (!handler) {
      console.warn(`[${streamLogLabel}] unhandled item type: "${item.type}"`, { itemId: item.id, itemName: item.name, keys: Object.keys(item).join(',') })
      return
    }

    const toolName = typeof handler.toolName === 'function' ? handler.toolName(item) : handler.toolName
    const toolUseId = scopedToolUseId(item.call_id || item.id)
    const upsertedHandlerMsg = upsertToolMessage(tab, onNewMessage, createToolMessage, toolUseId, (existing, isNew) => {
      const baseProps = isNew ? handler.baseProps(item, tab) : {}
      const mergeProps = handler.mergeProps(item, existing)
      const status = handler.status(item, isFinal)
      return {
        ...baseProps,
        ...mergeProps,
        ...(isNew
          ? { toolName, rawType: item.type || toolName, activityLabel: handler.activityLabel?.(item) || getActivityLabel(toolName), toolUseId }
          : { rawType: item.type || existing?.rawType || toolName, activityLabel: handler.activityLabel?.(item) || getActivityLabel(toolName) }),
        status,
      }
    })
    if (isTaskToolName(toolName)) {
      applyTaskToolEvent(tab, {
        toolName,
        toolUseId,
        input: upsertedHandlerMsg?.todoItems
          ? { todos: upsertedHandlerMsg.todoItems }
          : (upsertedHandlerMsg?.text || null),
        output: upsertedHandlerMsg?.toolResultContent || null,
        sourceMessageId: upsertedHandlerMsg?.id ?? null,
      })
    }

    if (isFinal && handler.onFinal) {
      const msg = tab.messages.find(m => m.role === 'tool' && m.toolUseId === toolUseId)
      if (msg) {
        msg._messagesContext = tab.messages
        msg._inferToolFailureFromText = inferToolFailureFromText
        msg._isBashTool = isBashTool
        msg._isReadTool = isReadTool
        msg._isWriteTool = isWriteTool
        msg._isEditTool = isEditTool
        handler.onFinal(msg, item, toolUseId)
        delete msg._messagesContext
        delete msg._inferToolFailureFromText
        delete msg._isBashTool
        delete msg._isReadTool
        delete msg._isWriteTool
        delete msg._isEditTool
      }
    }
    applyResolvedToolError(tab, toolUseId, item, toolName)
  }

  const scrollPending = new Set()
  function throttledScroll(tabId) {
    if (scrollPending.has(tabId)) return
    scrollPending.add(tabId)
    nextTick(() => {
      scrollBottom(tabId)
      scrollPending.delete(tabId)
    })
  }

  let historyTimer = null
  function throttledSave() {
    if (historyTimer) return
    historyTimer = setTimeout(() => {
      historyTimer = null
      saveHistory()
    }, saveDelay)
  }

  function onAgentMessage({ sessionId: sid, msg }) {
    const match = findChatBySessionId({
      sessionId: sid,
      projects: projects?.value,
      tabs: tabs.value,
    })
    const tab = match?.tab
    if (!tab) return

    const isWorking = msg.type === 'assistant' || msg.type === 'item.started' || msg.type === 'item.updated'
    if (isWorking) {
      if (!tab.thinking && !tab._awaitingDone) tab._awaitingDone = true
      runtime.markStreamActivity(tab, msg)
    }

    if (msg.type === 'user' && msg._orchestrated) {
      if (!tab.thinking && !tab._awaitingDone) {
        tab._awaitingDone = true
        runtime.markStreamActivity(tab, msg)
      }
      const content = msg.message?.content
      const text = Array.isArray(content)
        ? content.map(b => (b?.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('')
        : ''
      if (text.trim()) {
        prepareTaskStateForUserTurn(tab)
        tab.currentAssistantId = null
        pushMessage(tab, onNewMessage, {
          id: nextMsgId(),
          role: 'user',
          text,
          orchestrationReport: msg._orchestrated?.report === true,
          orchestratedBy: msg._orchestrated?.by ? String(msg._orchestrated.by).slice(-8) : '',
        })
        throttledScroll(tab.id)
        throttledSave()
      }
      return
    }

    if (msg.type === 'turn.completed') {
      sweepRunningToolMessages(tab, 'done')
      runtime.markTerminalSeen(tab)
      throttledScroll(tab.id)
      saveHistory({ immediate: true })
      return
    }

    if (msg.type === 'assistant') {
      const content = msg.message?.content
      if (!Array.isArray(content)) return
      for (const block of content) {
        if (block.type === 'text' && block.text) appendAssistantText(tab, nextMsgId, onNewMessage, block.text)
      }
      throttledScroll(tab.id)
      throttledSave()
      return
    }

    if (msg.type === 'item.started' || msg.type === 'item.updated' || msg.type === 'item.completed') {
      const item = msg.item
      if (!item) return
      const isFinal = msg.type === 'item.completed'
      tab.currentAssistantId = null
      handleToolItem(tab, item, isFinal, msg._runId || '')
      throttledScroll(tab.id)
      throttledSave()
      return
    }

    if (msg.type === 'system') {
      if (handleSystemMessage({
        tab,
        msg,
        nextMsgId,
        onNewMessage,
        throttledScroll,
        throttledSave,
      })) return

      if (msg.subtype === 'abort') {
        runtime.markAbortRequested(tab)
        sweepRunningToolMessages(tab, 'done')
        throttledScroll(tab.id)
        throttledSave()
        return
      }
      if (msg.subtype === 'error') {
        runtime.markTerminalErrorSeen(tab, msg)
        sweepRunningToolMessages(tab, 'done')
        const content = msg.message?.content
        const text = Array.isArray(content)
          ? content.filter(b => b.type === 'text').map(b => b.text).join('\n')
          : String(msg.message || '')
        const fallbackText = typeof errorText === 'function' ? String(errorText() || '') : ''
        pushMessage(tab, onNewMessage, { id: nextMsgId(), role: 'system', text: `⚠️ ${text || fallbackText || 'Error'}` })
        throttledScroll(tab.id)
        throttledSave()
      }
      return
    }

    console.warn(`[${messageLogLabel}] onAgentMessage: unhandled msg.type:`, msg.type, msg)
  }

  function onAgentDone({ sessionId: sid, cliSessionId, filePath, reason = 'completed' } = {}) {
    const match = findChatBySessionId({
      sessionId: sid,
      projects: projects?.value,
      tabs: tabs.value,
    })
    const tab = match?.tab
    const ownerProject = match?.ownerProject || null
    if (!tab) return

    const lastThinking = [...tab.messages].reverse().find(
      m => m.role === 'tool' && String(m.toolName || '').toLowerCase() === 'thinking' && m.status === 'running'
    )
    if (lastThinking) lastThinking.status = 'done'

    runtime.markDone(tab, {
      ...resolveDoneBinding({ tab, cliSessionId, filePath }),
      reason,
    })
    if (ownerProject && reason === 'completed') {
      if (shouldNotifyOnTaskDone({
        ownerProjectId: ownerProject.id,
        activeProjectId: getActiveProjectId?.(),
        isPanelActive: isPanelActive?.value,
      })) {
        ownerProject.hasDoneNotification = true
        onBackgroundTaskDone?.()
        flashTaskbar()
      }
    }
    trimMessages?.(tab)
    if (ownerProject?.chats) sortChatsByRecencyInPlace(ownerProject.chats)
    scrollBottom(tab.id)
    saveHistory()
  }

  function dispose() {
    if (historyTimer) {
      clearTimeout(historyTimer)
      historyTimer = null
    }
  }

  return { onAgentMessage, onAgentDone, dispose }
}
