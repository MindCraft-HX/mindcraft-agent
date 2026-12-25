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

function pushMessage(tab, onNewMessage, msg, trimMessagesOnStream = null) {
  tab.messages.push(msg)
  onNewMessage?.()
  trimMessagesOnStream?.(tab)
}

function ensureAssistantMessage(tab, nextMsgId, onNewMessage, trimMessagesOnStream = null) {
  let msg = tab.currentAssistantId
    ? tab.messages.find(m => m.id === tab.currentAssistantId)
    : null
  if (msg) return msg

  const id = nextMsgId()
  tab.currentAssistantId = id
  msg = { id, role: 'assistant', text: '', _textSource: '' }
  pushMessage(tab, onNewMessage, msg, trimMessagesOnStream)
  return msg
}

function appendAssistantText(tab, nextMsgId, onNewMessage, text, trimMessagesOnStream = null) {
  if (!text) return
  const msg = ensureAssistantMessage(tab, nextMsgId, onNewMessage, trimMessagesOnStream)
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

function upsertToolMessage(tab, onNewMessage, createToolMessage, toolUseId, factory, trimMessagesOnStream = null) {
  const existing = toolUseId
    ? tab.messages.find(m => m.role === 'tool' && m.toolUseId === toolUseId)
    : null
  if (existing) {
    const next = factory(existing, false) || existing
    Object.assign(existing, next)
    return existing
  }

  const created = factory(null, true)
  pushMessage(tab, onNewMessage, createToolMessage(created), trimMessagesOnStream)
  return tab.messages[tab.messages.length - 1]
}

function scopedToolUseId(rawId, runId = '') {
  if (!rawId) return ''
  return runId ? `${runId}:${rawId}` : String(rawId)
}

/**
 * Create the provider-neutral renderer stream kernel.
 *
 * Provider adapters own protocol-specific item handlers, runtime transitions,
 * system subtypes, done binding rules, log labels and error text. The kernel
 * owns message routing, tool upsert, throttling, background buffering, terminal cleanup and notify.
 */
export function createAgentStreamComposable({
  tabs, projects, getActiveProjectId, getActiveChatId = null, isPanelActive, onBackgroundTaskDone,
  scrollBottom, saveHistory, nextMsgId,
  isWriteTool, isEditTool, isBashTool, isReadTool,
  inferToolFailureFromText, createToolMessage, onNewMessage, trimMessages, trimMessagesOnStream = null,
  bgFlushIntervalMs = 450,
  fgFlushIntervalMs = 32,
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
    if (item.type === 'function_call') {
      const toolUseId = scopedToolUseId(item.call_id || item.id, runId)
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
      }, trimMessagesOnStream)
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
    const toolUseId = scopedToolUseId(item.call_id || item.id, runId)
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
    }, trimMessagesOnStream)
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

  // 后台非当前激活会话或隐藏面板的流式非响应式合并缓冲（默认 450ms）：
  // 所有 item.updated（按 item.id || item.call_id 键控保序保留最新快照）与 assistant delta 均在内存合并，
  // 杜绝后台高频工具流击穿缓冲并反复触发 Vue 响应式更新、滚底与落盘。
  const bgBuffers = new Map()
  // 前台活跃会话的 32ms（约 1~2 帧）leading + trailing 微批节流缓冲：
  // 首帧 0ms 同步落地，32ms 冷却窗内后续高频 delta / 同 item.id 的 item.updated 合并为窗口尾一次写入（<= 30fps）。
  const fgBuffers = new Map()

  function getTabBufferKey(tabOrKey) {
    if (!tabOrKey) return ''
    return typeof tabOrKey === 'string' ? tabOrKey : String(tabOrKey.sessionId || tabOrKey.id || '')
  }

  function isBackgroundTab(tab) {
    if (!tab) return false
    if (isPanelActive && isPanelActive.value === false) return true
    if (typeof getActiveChatId !== 'function') return false
    const activeId = getActiveChatId()
    return Boolean(activeId && tab.id !== activeId)
  }

  function ensureBgEntry(tab) {
    const key = getTabBufferKey(tab)
    let entry = bgBuffers.get(key)
    if (!entry) {
      entry = {
        key,
        tab,
        ops: [],
        itemOpByKey: new Map(),
        virtualAssistantOpen: false,
        timer: null,
      }
      bgBuffers.set(key, entry)
    } else {
      entry.tab = tab
    }
    return entry
  }

  function flushBgEntry(entry) {
    if (!entry) return
    if (entry.timer) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    bgBuffers.delete(entry.key)
    const tab = entry.tab
    const ops = entry.ops.splice(0, entry.ops.length)
    entry.itemOpByKey.clear()
    entry.virtualAssistantOpen = false
    if (!tab || ops.length === 0) return
    for (const op of ops) {
      if (op.kind === 'assistant') {
        const delta = op.chunks.join('')
        if (!delta) continue
        if (op.targetMsgId) {
          const aMsg = tab.messages.find(m => m.id === op.targetMsgId)
          if (aMsg) {
            aMsg.text = (aMsg.text || '') + delta
            aMsg._textSource = 'assistant'
            tab.currentAssistantId = aMsg.id
            continue
          }
        }
        tab.currentAssistantId = null
        appendAssistantText(tab, nextMsgId, onNewMessage, delta, trimMessagesOnStream)
      } else if (op.kind === 'item') {
        tab.currentAssistantId = null
        handleToolItem(tab, op.item, false, op.runId)
      }
    }
  }

  function scheduleBgFlush(entry) {
    if (entry.timer) return
    entry.timer = setTimeout(() => {
      entry.timer = null
      flushBgEntry(entry)
    }, bgFlushIntervalMs)
    if (typeof entry.timer?.unref === 'function') entry.timer.unref()
  }

  function ensureFgEntry(tab) {
    const key = getTabBufferKey(tab)
    let entry = fgBuffers.get(key)
    if (!entry) {
      entry = {
        key,
        tab,
        assistantCooling: false,
        assistantMsgId: null,
        assistantChunks: [],
        itemCoolingKeys: new Set(),
        pendingItemUpdates: new Map(),
        timer: null,
      }
      fgBuffers.set(key, entry)
    } else {
      entry.tab = tab
    }
    return entry
  }

  function flushFgAssistant(entry) {
    if (!entry || !entry.assistantChunks.length) return false
    const delta = entry.assistantChunks.join('')
    entry.assistantChunks.length = 0
    if (!delta || !entry.tab) return false
    const targetId = entry.assistantMsgId
    const aMsg = targetId ? entry.tab.messages.find(m => m.id === targetId) : null
    if (aMsg) {
      aMsg.text = (aMsg.text || '') + delta
      aMsg._textSource = 'assistant'
      entry.tab.currentAssistantId = aMsg.id
    } else {
      appendAssistantText(entry.tab, nextMsgId, onNewMessage, delta, trimMessagesOnStream)
      entry.assistantMsgId = entry.tab.currentAssistantId
    }
    return true
  }

  function flushFgItems(entry) {
    if (!entry || entry.pendingItemUpdates.size === 0) return null
    const flushedKeys = new Set(entry.pendingItemUpdates.keys())
    const updates = [...entry.pendingItemUpdates.values()]
    entry.pendingItemUpdates.clear()
    if (entry.tab) {
      for (const upd of updates) {
        entry.tab.currentAssistantId = null
        handleToolItem(entry.tab, upd.item, false, upd.runId)
      }
    }
    return flushedKeys
  }

  function scheduleFgFlush(entry) {
    if (entry.timer) return
    entry.timer = setTimeout(() => {
      entry.timer = null
      const flushedAssistant = flushFgAssistant(entry)
      const flushedItemKeys = flushFgItems(entry)
      const didWrite = Boolean(flushedAssistant || (flushedItemKeys && flushedItemKeys.size > 0))
      if (didWrite && entry.tab) {
        if (!isBackgroundTab(entry.tab)) throttledScroll(entry.tab.id)
        throttledSave()
        entry.assistantCooling = flushedAssistant
        entry.itemCoolingKeys = flushedItemKeys || new Set()
        scheduleFgFlush(entry)
        return
      }
      entry.assistantCooling = false
      entry.assistantMsgId = null
      entry.itemCoolingKeys.clear()
      fgBuffers.delete(entry.key)
    }, fgFlushIntervalMs)
    if (typeof entry.timer?.unref === 'function') entry.timer.unref()
  }

  function flushFgEntry(entry) {
    if (!entry) return
    if (entry.timer) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    fgBuffers.delete(entry.key)
    flushFgAssistant(entry)
    flushFgItems(entry)
    entry.assistantCooling = false
    entry.assistantMsgId = null
    entry.itemCoolingKeys.clear()
  }

  function flushTabStream(tabOrKey) {
    const key = getTabBufferKey(tabOrKey)
    if (!key) return
    const bgEntry = bgBuffers.get(key)
    if (bgEntry) flushBgEntry(bgEntry)
    const fgEntry = fgBuffers.get(key)
    if (fgEntry) flushFgEntry(fgEntry)
  }

  function flushAllStreams() {
    for (const entry of [...bgBuffers.values()]) {
      flushBgEntry(entry)
    }
    for (const entry of [...fgBuffers.values()]) {
      flushFgEntry(entry)
    }
  }

  function onAgentMessage({ sessionId: sid, msg }) {
    const match = findChatBySessionId({
      sessionId: sid,
      projects: projects?.value,
      tabs: tabs.value,
    })
    const tab = match?.tab
    if (!tab) return
    const inBackground = isBackgroundTab(tab)
    const tabKey = getTabBufferKey(tab)

    if (inBackground && tabKey && fgBuffers.has(tabKey)) {
      flushFgEntry(fgBuffers.get(tabKey))
    } else if (!inBackground && tabKey && bgBuffers.has(tabKey)) {
      flushBgEntry(bgBuffers.get(tabKey))
    }

    const isWorking = msg.type === 'assistant' || msg.type === 'item.started' || msg.type === 'item.updated'
    if (isWorking) {
      if (!tab.thinking && !tab._awaitingDone) tab._awaitingDone = true
      runtime.markStreamActivity(tab, msg)
    }

    if (msg.type === 'user') {
      flushTabStream(tab)
      if (!msg._orchestrated) return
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
        const rawOrchestratedBy = String(msg.orchestratedBy || msg._orchestrated?.by || '')
        const isOrchestrationReport = msg.orchestrationReport === true
          || msg._orchestrated?.report === true
          || ['orchestration-report', 'n-report', 'report'].includes(rawOrchestratedBy)
        const orchestrationMeta = msg.orchestrationMeta || msg._orchestrated?.meta || {
          kind: isOrchestrationReport ? 'report' : (rawOrchestratedBy === 'console' ? 'console' : 'dispatch'),
          ...(!isOrchestrationReport && rawOrchestratedBy && rawOrchestratedBy !== 'console'
            ? { sender: { chatKey: rawOrchestratedBy, chatKeyTail: rawOrchestratedBy.slice(-8) } }
            : {}),
          targets: [],
        }
        pushMessage(tab, onNewMessage, {
          id: nextMsgId(),
          role: 'user',
          text,
          orchestrationReport: msg._orchestrated?.report === true || isOrchestrationReport,
          orchestratedBy: isOrchestrationReport ? 'report' : (rawOrchestratedBy === 'console' ? 'console' : rawOrchestratedBy.slice(-8)),
          orchestrationMeta,
        }, trimMessagesOnStream)
        if (!inBackground) throttledScroll(tab.id)
        throttledSave()
      }
      return
    }

    if (msg.type === 'turn.completed') {
      flushTabStream(tab)
      sweepRunningToolMessages(tab, 'done')
      runtime.markTerminalSeen(tab)
      if (!inBackground) throttledScroll(tab.id)
      saveHistory({ immediate: true })
      return
    }

    if (msg.type === 'assistant') {
      const content = msg.message?.content
      if (!Array.isArray(content)) return
      let combined = ''
      for (const block of content) {
        if (block?.type === 'text' && block.text) combined += block.text
      }
      if (!combined) return

      if (inBackground) {
        const hasBgEntry = Boolean(tabKey && bgBuffers.has(tabKey))
        if (!hasBgEntry && !tab.currentAssistantId) {
          appendAssistantText(tab, nextMsgId, onNewMessage, combined, trimMessagesOnStream)
        } else {
          const entry = ensureBgEntry(tab)
          const lastOp = entry.ops[entry.ops.length - 1]
          if (entry.virtualAssistantOpen && lastOp && lastOp.kind === 'assistant') {
            lastOp.chunks.push(combined)
          } else {
            const targetMsgId = entry.ops.length === 0 && tab.currentAssistantId ? tab.currentAssistantId : null
            entry.ops.push({ kind: 'assistant', targetMsgId, chunks: [combined] })
            entry.virtualAssistantOpen = true
          }
          scheduleBgFlush(entry)
        }
        return
      }

      if (fgFlushIntervalMs > 0 && tabKey) {
        const entry = ensureFgEntry(tab)
        if (entry.pendingItemUpdates.size > 0) {
          flushFgItems(entry)
          entry.itemCoolingKeys.clear()
        }
        if (entry.assistantCooling && tab.currentAssistantId && entry.assistantMsgId === tab.currentAssistantId) {
          entry.assistantChunks.push(combined)
          scheduleFgFlush(entry)
          return
        }
        if (entry.assistantChunks.length > 0) {
          flushFgAssistant(entry)
        }
        appendAssistantText(tab, nextMsgId, onNewMessage, combined, trimMessagesOnStream)
        entry.assistantCooling = true
        entry.assistantMsgId = tab.currentAssistantId
        scheduleFgFlush(entry)
        throttledScroll(tab.id)
        throttledSave()
        return
      }

      appendAssistantText(tab, nextMsgId, onNewMessage, combined, trimMessagesOnStream)
      throttledScroll(tab.id)
      throttledSave()
      return
    }

    if (msg.type === 'item.started' || msg.type === 'item.updated' || msg.type === 'item.completed') {
      const item = msg.item
      if (!item) return
      const isFinal = msg.type === 'item.completed'
      const runId = msg._runId || ''
      const rawId = item.id || item.call_id
      const key = scopedToolUseId(item.call_id || item.id, runId)

      if (msg.type === 'item.updated' && rawId && key) {
        if (inBackground) {
          const entry = ensureBgEntry(tab)
          entry.virtualAssistantOpen = false
          const existingOp = entry.itemOpByKey.get(key)
          if (existingOp) {
            existingOp.item = item
            existingOp.runId = runId
          } else {
            const op = { kind: 'item', key, item, runId }
            entry.ops.push(op)
            entry.itemOpByKey.set(key, op)
          }
          scheduleBgFlush(entry)
          return
        }

        if (fgFlushIntervalMs > 0 && tabKey) {
          const entry = ensureFgEntry(tab)
          if (entry.assistantChunks.length > 0) {
            flushFgAssistant(entry)
            entry.assistantCooling = false
          }
          tab.currentAssistantId = null
          if (entry.itemCoolingKeys.has(key)) {
            entry.pendingItemUpdates.set(key, { item, runId })
            scheduleFgFlush(entry)
            return
          }
          const hadExistingCard = tab.messages.some(m => m.role === 'tool' && m.toolUseId === key)
          handleToolItem(tab, item, false, runId)
          if (hadExistingCard) {
            entry.itemCoolingKeys.add(key)
            scheduleFgFlush(entry)
          }
          throttledScroll(tab.id)
          throttledSave()
          return
        }
      }

      flushTabStream(tab)
      tab.currentAssistantId = null
      handleToolItem(tab, item, isFinal, runId)
      if (!inBackground) {
        throttledScroll(tab.id)
        throttledSave()
      }
      return
    }

    if (msg.type === 'system') {
      flushTabStream(tab)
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
        if (!inBackground) throttledScroll(tab.id)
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
        pushMessage(tab, onNewMessage, { id: nextMsgId(), role: 'system', text: `⚠️ ${text || fallbackText || 'Error'}` }, trimMessagesOnStream)
        if (!inBackground) throttledScroll(tab.id)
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
    flushTabStream(tab)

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
    if (ownerProject?.chats) {
      // 本轮收尾是会话置顶的离散边界（途中零重排）：排序前显式把时间戳推到现在，
      // 长任务一交卷，该会话（或其母子会话组）立刻回到最顶部。
      // init_error 且没有任何消息 = 这一轮根本没开始，不算活跃。
      if (reason !== 'init_error' && Array.isArray(tab.messages) && tab.messages.length > 0) {
        tab.updatedAt = Date.now()
      }
      sortChatsByRecencyInPlace(ownerProject.chats)
    }
    if (!isBackgroundTab(tab)) scrollBottom(tab.id)
    saveHistory()
  }

  function dispose() {
    flushAllStreams()
    if (historyTimer) {
      clearTimeout(historyTimer)
      historyTimer = null
    }
  }

  return { onAgentMessage, onAgentDone, flushTabStream, flushAllStreams, dispose }
}
