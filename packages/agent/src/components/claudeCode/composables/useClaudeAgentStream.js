import { log as debugLog } from '../../agentCommon/utils/rendererDebug.mjs'
import { perfStart } from '../../agentCommon/utils/rendererPerfProbe.mjs'
import { applyClaudeToolResult, getClaudeToolUseResult } from '../utils/claudeToolResult.mjs'
import { shouldNotifyOnTaskDone } from '../../agentCommon/utils/taskDoneNotification.mjs'
import { getLiveAppPreferences } from '../../../settings/appPreferences.mjs'
import { nextTick } from 'vue'
import {
  applyPlanToolUse,
  applyPlanToolResult,
  beginTaskBatch,
  getTaskDebugSnapshot,
  isTaskToolName,
  registerTaskStarted,
  registerTaskUpdated,
} from './useClaudeTaskState.mjs'
import {
  markClaudeDone,
  markClaudeStreamActivity,
  markClaudeTurnStarting,
} from '../utils/claudeRuntimeState.mjs'
import { attachTurnTokensToLastRenderableMessage } from '../../agentCommon/utils/turnTokensAttachment.mjs'
import { claudeMetricsAdapter } from '../utils/claudeMetricsAdapter.mjs'
import { sortChatsByRecencyInPlace } from '../../agentCommon/utils/chatRecency.mjs'

/** 序列化工具入参时剔除主进程注入的临时 _oldContent 大文本，避免把整份旧文件（最高数百 KB）塞进 toolMsg.text */
function serializeToolInput(input) {
  if (!input || typeof input !== 'object' || !Object.prototype.hasOwnProperty.call(input, '_oldContent')) {
    return JSON.stringify(input || {}, null, 2)
  }
  const { _oldContent, ...clean } = input
  return JSON.stringify(clean, null, 2)
}

/** 追加消息到 messages */
function pushMessage(tab, onNewMessage, msg, trimMessagesOnStream = null) {
  const last = Array.isArray(tab?.messages) ? tab.messages[tab.messages.length - 1] : null
  if (last && msg && last.role === msg.role) {
    // 工具调用或交互确认卡片：不同 toolUseId / requestId / status 代表不同事件或权限状态跃迁，不能按同文案静默去重
    const distinctToolEvent = msg.role === 'tool' && (
      Boolean(msg.requestId) || Boolean(last.requestId)
      || (msg.toolUseId && last.toolUseId && msg.toolUseId !== last.toolUseId)
      || msg.status !== last.status
    )
    const sameText = typeof last.text === 'string' && typeof msg.text === 'string' && last.text === msg.text
    const sameCompact = Boolean(last._isCompact) === Boolean(msg._isCompact)
    const sameTool = String(last.toolName || '') === String(msg.toolName || '')
    if (!distinctToolEvent && sameText && sameCompact && sameTool) return
  }
  tab.messages.push(msg)
  onNewMessage?.()
  trimMessagesOnStream?.(tab)
}

function extractToolUseIdFromRequestId(requestId, chatKey) {
  if (typeof requestId !== 'string' || !chatKey) return ''
  const prefix = `${chatKey}:`
  if (!requestId.startsWith(prefix)) return ''
  const rest = requestId.slice(prefix.length)
  const lastColon = rest.lastIndexOf(':')
  return lastColon > 0 ? rest.slice(0, lastColon) : ''
}

function readClaudeCompactBoundaryTokens(msg = {}) {
  const meta = msg?.compactMetadata || msg?.compact_metadata || {}
  return {
    pre: Number(meta.preTokens ?? meta.pre_tokens ?? 0),
    post: Number(meta.postTokens ?? meta.post_tokens ?? 0),
  }
}

/** 滚动节流：同一个 tab 在一个 tick 内只滚一次 */
const scrollPending = new Set()
function throttledScrollBottom(tabId, scrollBottom) {
  if (scrollPending.has(tabId)) return
  scrollPending.add(tabId)
  nextTick(() => {
    scrollBottom(tabId)
    scrollPending.delete(tabId)
  })
}

/** 保存历史节流：避免流式期间频繁保存 */
let saveHistoryTimer = null
function throttledSaveHistory(saveHistory) {
  if (saveHistoryTimer) return
  saveHistoryTimer = setTimeout(() => {
    saveHistoryTimer = null
    saveHistory()
  }, 3000)
}

function ensureTaskToolUseIds(tab) {
  if (!(tab._taskToolUseIds instanceof Set)) {
    tab._taskToolUseIds = new Set()
  }
  return tab._taskToolUseIds
}

function normalizeBackgroundTask(task = {}) {
  const taskId = String(task.task_id || task.taskId || '')
  if (!taskId) return null
  const toolUseId = String(task.tool_use_id || task.toolUseId || '')
  return {
    taskId,
    description: String(task.description || ''),
    ...(toolUseId ? { toolUseId } : {}),
  }
}

function replaceActiveBackgroundTasks(tab, tasks = []) {
  tab._activeBackgroundTasks = tasks.map(normalizeBackgroundTask).filter(Boolean)
}

function upsertActiveBackgroundTask(tab, task = {}) {
  const normalized = normalizeBackgroundTask(task)
  if (!normalized) return
  const current = Array.isArray(tab._activeBackgroundTasks) ? tab._activeBackgroundTasks : []
  const next = current.filter(item => item.taskId !== normalized.taskId)
  next.push(normalized)
  tab._activeBackgroundTasks = next
}

function removeActiveBackgroundTask(tab, taskId) {
  const id = String(taskId || '')
  if (!id) return
  const current = Array.isArray(tab._activeBackgroundTasks) ? tab._activeBackgroundTasks : []
  tab._activeBackgroundTasks = current.filter(item => item.taskId !== id)
}

function findToolMessage(tab, toolUseId) {
  if (!toolUseId || !Array.isArray(tab?.messages)) return null
  for (let i = tab.messages.length - 1; i >= 0; i--) {
    const msg = tab.messages[i]
    if (msg?.role === 'tool' && msg.toolUseId === toolUseId) {
      return msg
    }
  }
  return null
}

function syncPlanTaskStateFromToolResult(tab, toolUseId, content, saveHistory, extraPayload = null) {
  const toolMsg = findToolMessage(tab, toolUseId)
  if (!toolMsg || !isTaskToolName(toolMsg.toolName)) return

  const meta = applyPlanToolResult(tab, {
    toolName: toolMsg.toolName,
    toolUseId,
    content: extraPayload && typeof extraPayload === 'object'
      ? { ...extraPayload, content }
      : content,
    now: Date.now(),
  })

  if (meta.shouldPersistImmediately) {
    saveHistory({ immediate: true })
  }
}

function markOpenToolsInterrupted(tab, reason = 'interrupted') {
  const messages = Array.isArray(tab?.messages) ? tab.messages : []
  const label = reason === 'failed'
    ? 'Claude 本轮执行失败，工具调用未返回结果。'
    : 'Claude 本轮执行中断，工具调用未返回结果。'
  let changed = false
  for (const msg of messages) {
    if (!msg || msg.role !== 'tool') continue
    if (msg.status !== 'running' && msg.status !== 'pending') continue
    msg.status = 'error'
    msg.toolError = msg.toolError || label
    msg._interruptedToolUse = true
    msg.expanded = true
    changed = true
  }
  return changed
}

export function useClaudeAgentStream({
  tabs,
  projects,
  getActiveProjectId,
  getActiveChatId = null,
  isPanelActive,
  scrollBottom,
  saveHistory,
  nextMsgId,
  isWriteTool,
  isEditTool,
  isBashTool,
  isReadTool,
  inferToolFailureFromText,
  createToolMessage,
  onCompactBoundary,
  onNewMessage,
  trimMessages,
  trimMessagesOnStream = null,
  bgFlushIntervalMs = 450,
  onBackgroundTaskDone,
  onPendingApproval,
  onRunModeChanged,
}) {
  // 后台非当前查看会话的流式文本/思考缓冲：不在每 16ms chunk 上触发 Vue 响应式变更、滚动与落盘调度
  const bgBuffers = new Map()

  function isBackgroundTab(tab) {
    if (!tab || typeof getActiveChatId !== 'function') return false
    if (isPanelActive && isPanelActive.value === false) return true
    const activeId = getActiveChatId()
    return Boolean(activeId && tab.id !== activeId)
  }

  function ensureBgEntry(tab) {
    const key = tab.sessionId || tab.id
    let entry = bgBuffers.get(key)
    if (!entry) {
      entry = {
        key,
        tab,
        assistantMsgId: null,
        assistantChunks: [],
        thinkingMsg: null,
        thinkingChunks: [],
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
    const tab = entry.tab
    if (tab && entry.assistantChunks.length && entry.assistantMsgId !== null) {
      const delta = entry.assistantChunks.join('')
      entry.assistantChunks.length = 0
      const m = tab.messages.find(item => item.id === entry.assistantMsgId)
      if (m) m.text += delta
    } else {
      entry.assistantChunks.length = 0
    }
    if (entry.thinkingChunks.length && entry.thinkingMsg) {
      const joined = entry.thinkingChunks.join('\n\n')
      entry.thinkingChunks.length = 0
      entry.thinkingMsg.text = entry.thinkingMsg.text
        ? `${entry.thinkingMsg.text}\n\n${joined}`
        : joined
    } else {
      entry.thinkingChunks.length = 0
    }
    bgBuffers.delete(entry.key)
  }

  function scheduleBgFlush(entry) {
    if (entry.timer) return
    entry.timer = setTimeout(() => {
      entry.timer = null
      flushBgEntry(entry)
    }, bgFlushIntervalMs)
    if (typeof entry.timer?.unref === 'function') entry.timer.unref()
  }

  function flushTabStream(tabOrKey) {
    if (!tabOrKey) return
    const key = typeof tabOrKey === 'string' ? tabOrKey : (tabOrKey.sessionId || tabOrKey.id)
    const entry = key ? bgBuffers.get(key) : null
    if (entry) flushBgEntry(entry)
  }

  function flushAllStreams() {
    for (const entry of [...bgBuffers.values()]) {
      flushBgEntry(entry)
    }
  }

  function dispose() {
    flushAllStreams()
  }

  function onAgentMessage({ sessionId: chatKey, msg }) {
    const stopMsg = perfStart('claude.onAgentMessage')
    try {
    const tab = tabs.value.find(t => t.sessionId === chatKey)
    if (!tab) return
    const inBackground = isBackgroundTab(tab)

    // 诊断日志：记录所有 task 相关消息
    if (msg.type === 'system' && (msg.subtype || '').startsWith('task_')) {
      debugLog('taskDiag', 'event', {
        chatKey: chatKey.slice(-8),
        type: msg.type,
        subtype: msg.subtype,
        taskId: msg.task_id || '',
        toolUseId: msg.tool_use_id || '',
        patch: msg.patch || {},
        description: msg.description || '',
      })
    }

    const isWorkingMsg = msg.type === 'assistant' || msg.type === 'user' || msg.type === 'tool_result'
    if (isWorkingMsg) {
      // beta.43 IDLE 唤醒：working 流消息到达本身即 run 存活的强证据（AGENT_DONE
      // 与消息同一事件序保序送达，turn 结束进入 IDLE 后不会再有 working 消息）。
      // tab 是扫描重建/恢复物化的 IDLE 对象时（错过 turn 启动标记），先唤醒再记
      // 活动——否则 markClaudeStreamActivity 的 IDLE 守卫会卡死侧栏"运行中"圆点、
      // 输入锁与停止按钮（内容仍渲染，指示永不亮）。与编排 user 注入分支同模式。
      if (!tab.thinking) markClaudeTurnStarting(tab)
      markClaudeStreamActivity(tab, msg)
    }

    if (msg.type === 'assistant') {
      const content = msg.message?.content
      if (!Array.isArray(content)) return
      for (const block of content) {
        if (block.type === 'text' && block.text) {
          if (tab.currentAssistantId === null) {
            flushTabStream(tab)
            tab.currentAssistantId = nextMsgId()
            pushMessage(tab, onNewMessage, { id: tab.currentAssistantId, role: 'assistant', text: block.text }, trimMessagesOnStream)
          } else if (inBackground) {
            const entry = ensureBgEntry(tab)
            if (entry.assistantMsgId !== null && entry.assistantMsgId !== tab.currentAssistantId) {
              flushBgEntry(entry)
            }
            const nextEntry = ensureBgEntry(tab)
            nextEntry.assistantMsgId = tab.currentAssistantId
            nextEntry.assistantChunks.push(block.text)
            scheduleBgFlush(nextEntry)
          } else {
            const m = tab.messages.find(m => m.id === tab.currentAssistantId)
            if (m) m.text += block.text
          }
          if (!inBackground) throttledScrollBottom(tab.id, scrollBottom)
        } else if (block.type === 'tool_use') {
          flushTabStream(tab)
          tab.currentAssistantId = null
          const input = block.input || {}
          const name = block.name
          const nameLower = (name || '').toLowerCase()
          if (isTaskToolName(nameLower)) {
            const toolUseIds = ensureTaskToolUseIds(tab)
            if (block.id) toolUseIds.add(block.id)
            const syncMeta = applyPlanToolUse(tab, {
              toolName: name,
              toolUseId: block.id,
              input,
              now: Date.now(),
            })
            debugLog('taskDiag', 'tool_use applied', {
              chatKey: chatKey.slice(-8),
              toolName: name,
              toolUseId: block.id || '',
              changed: syncMeta.changed,
              snapshot: getTaskDebugSnapshot(tab),
            })
            if (syncMeta.shouldPersistImmediately) {
              saveHistory({ immediate: true })
            }
          }

          const existingInteractiveTool = block.id
            ? findToolMessage(tab, block.id)
            : null
          const isPlanReview = existingInteractiveTool?.planReview && ['exitplanmode', 'exit_plan_mode'].includes(nameLower)
          const isAskQuestion = existingInteractiveTool?.requestId && ['askuserquestion', 'ask_user_question'].includes(nameLower)
          const isPendingPermission = Boolean(
            existingInteractiveTool && (existingInteractiveTool.status === 'pending' || existingInteractiveTool.requestId),
          )
          if (isPlanReview || isAskQuestion || isPendingPermission) {
            const filePath = input.path || input.file_path || input.filename || ''
            const isBash = nameLower === 'bash' || nameLower === 'execute' || nameLower === 'run_command'
            const bashCmd = isBash ? (input.command || input.cmd || '') : ''
            existingInteractiveTool.toolName = name
            existingInteractiveTool.text = serializeToolInput(input)
            if (filePath && !existingInteractiveTool.filePath) existingInteractiveTool.filePath = filePath
            if (bashCmd && !existingInteractiveTool.bashCmd) existingInteractiveTool.bashCmd = bashCmd
            if (isBash && !existingInteractiveTool.bashCwd) existingInteractiveTool.bashCwd = tab.cwd || ''
            if (!existingInteractiveTool.newContent) {
              existingInteractiveTool.newContent = input.content || input.new_content || input.file_content || input.new_string || ''
            }
            if (!existingInteractiveTool._diffInput && (isWriteTool?.(name) || isEditTool?.(name))) {
              existingInteractiveTool._diffInput = {
                oldStr: input.old_string || input.old_str || input.old_content || '',
                newStr: isWriteTool?.(name) && input._oldContent
                  ? (input.content || input.new_content || '')
                  : (input.new_string || input.new_str || input.new_content || ''),
              }
            }
            existingInteractiveTool.expanded = true
            if (!inBackground) throttledScrollBottom(tab.id, scrollBottom)
            continue
          }

          const filePath = input.path || input.file_path || input.filename || ''
          const isBash = nameLower === 'bash' || nameLower === 'execute' || nameLower === 'run_command'
          const bashCmd = isBash ? (input.command || input.cmd || '') : ''
          const defaultExpanded = isWriteTool(name) || isEditTool(name) || isBash
          const toolMsg = createToolMessage({
            toolName: name,
            status: 'running',
            toolUseId: block.id,
            filePath,
            bashCmd,
            bashCwd: isBash ? (tab.cwd || '') : '',
            text: serializeToolInput(input),
            expanded: defaultExpanded,
            newContent: input.content || input.new_content || input.file_content || input.new_string || '',
            _diffInput: (isWriteTool(name) || isEditTool(name)) ? {
              oldStr: input.old_string || input.old_str || input.old_content || '',
              newStr: isWriteTool(name) && input._oldContent ? (input.content || input.new_content || '') : (input.new_string || input.new_str || input.new_content || ''),
            } : null,
          })
          pushMessage(tab, onNewMessage, toolMsg, trimMessagesOnStream)
          if (!inBackground) throttledScrollBottom(tab.id, scrollBottom)
        } else if (block.type === 'thinking') {
          if (tab.currentAssistantId !== null) flushTabStream(tab)
          tab.currentAssistantId = null
          const thinking = typeof block.thinking === 'string' ? block.thinking : (typeof block.text === 'string' ? block.text : '')
          // 从尾部倒序查找（不走全量拷贝）
          const msgs = tab.messages
          let lastThinking = null
          for (let i = msgs.length - 1; i >= 0; i--) {
            const m = msgs[i]
            if (m.role === 'tool' && String(m.toolName || '').toLowerCase() === 'thinking' && m.status === 'running') {
              lastThinking = m
              break
            }
          }
          if (lastThinking) {
            if (inBackground && thinking) {
              const entry = ensureBgEntry(tab)
              if (entry.thinkingMsg && entry.thinkingMsg !== lastThinking) flushBgEntry(entry)
              const nextEntry = ensureBgEntry(tab)
              nextEntry.thinkingMsg = lastThinking
              nextEntry.thinkingChunks.push(thinking)
              scheduleBgFlush(nextEntry)
            } else {
              lastThinking.text = lastThinking.text ? (lastThinking.text + '\n\n' + thinking) : thinking
            }
            // 思考过程默认折叠，避免 CLS 和内容闪烁
          } else {
            pushMessage(tab, onNewMessage, createToolMessage({
              toolName: 'thinking',
              status: 'running',
              toolUseId: null,
              text: thinking,
              expanded: false,
              newContent: '',
              diffLines: [],
            }), trimMessagesOnStream)
          }
          if (!inBackground) throttledScrollBottom(tab.id, scrollBottom)
        }
      }
    }
    else if (msg.type === 'user') {
      flushTabStream(tab)
      const content = msg.message?.content
      if (!Array.isArray(content)) return
      for (const block of content) {
        if (block.type === 'tool_result') {
          applyClaudeToolResult(tab.messages, block.tool_use_id, block.content, block.is_error === true, {
            inferToolFailureFromText, isBashTool, isReadTool, isWriteTool, isEditTool,
          }, getClaudeToolUseResult(msg, block))
          syncPlanTaskStateFromToolResult(tab, block.tool_use_id, block.content, saveHistory, msg)
        } else if (block.type === 'text' && msg._orchestrated && block.text) {
          // 会话编排（P0）：主进程程序化注入的指令。渲染端输入框本地 push 的
          // 用户气泡走不到程序化路径，这里补渲染；仅对带 _orchestrated 标记的
          // user 文本生效，不影响 tool_result 流。
          // 同 codex 侧：编排 turn 启动标记（否则 IDLE 态 chat 的流活动被
          // markClaudeStreamActivity 守卫忽略，侧栏 thinking/输入锁/停止按钮失效）。
          if (!tab.thinking) markClaudeTurnStarting(tab)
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
            text: block.text,
            orchestrationReport: msg._orchestrated?.report === true || isOrchestrationReport,
            orchestratedBy: isOrchestrationReport ? 'report' : (rawOrchestratedBy === 'console' ? 'console' : rawOrchestratedBy.slice(-8)),
            orchestrationMeta,
          })
          throttledScrollBottom(tab.id, scrollBottom)
        }
      }
    }
    else if (msg.type === 'tool_result') {
      flushTabStream(tab)
      applyClaudeToolResult(tab.messages, msg.tool_use_id, msg.content, msg.is_error === true, {
        inferToolFailureFromText, isBashTool, isReadTool, isWriteTool, isEditTool,
      }, getClaudeToolUseResult(msg, msg))
      syncPlanTaskStateFromToolResult(tab, msg.tool_use_id, msg.content, saveHistory, msg)
    }
    else if (msg.type === 'result') {
      flushTabStream(tab)
      tab.currentAssistantId = null
      // 倒序查找，不走全量拷贝
      const msgs = tab.messages
      for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i]
        if (m.role === 'tool' && String(m.toolName || '').toLowerCase() === 'thinking' && m.status === 'running') {
          m.status = 'done'
          break
        }
      }
      // 只消费主进程附带的 final snapshot，前端不再自行解释 raw usage。
      // 终值来源见 Claude 的 adapter（阶段 3，K.3.2）：sdk-result 定稿的快照由主进程写进 msg._turnTokens，它就是终值，
      // 六字段由 adapter 取。
      const turnTokens = claudeMetricsAdapter.pickTurnTokens(msg._turnTokens)
      if (turnTokens) {
        attachTurnTokensToLastRenderableMessage(msgs, turnTokens, { nextMsgId, onNewMessage })
      } else if (msg.usage) {
        console.warn('[perf] claudeAgentStream: result usage received without _turnTokens — final snapshot missing', {
          hasUsage: true,
          msgType: msg.type,
        })
      }
      throttledScrollBottom(tab.id, scrollBottom)
    }
    else if (msg.type === 'system') {
      const content = msg.message?.content
      let text = ''
      const subtype = msg.subtype || ''

      // Claude can enter native Plan mode itself via EnterPlanMode. The SDK reports
      // that authoritative state on init/status messages; keep the app selector aligned.
      if ((subtype === 'init' || subtype === 'status') && msg.permissionMode === 'plan') {
        if (tab.runMode !== 'plan_mode') {
          tab.runMode = 'plan_mode'
          onRunModeChanged?.(tab, 'plan_mode')
        }
      }

      if (subtype === 'task_started') {
        upsertActiveBackgroundTask(tab, msg)
        const meta = registerTaskStarted(tab, {
          taskId: msg.task_id,
          description: msg.description || '',
          toolUseId: msg.tool_use_id || '',
          now: Date.now(),
        })
        debugLog('taskDiag', 'task_started applied', {
          chatKey: chatKey.slice(-8),
          taskId: msg.task_id || '',
          toolUseId: msg.tool_use_id || '',
          created: meta.created,
          adoptedPendingTaskId: meta.adoptedPendingTaskId || '',
          snapshot: getTaskDebugSnapshot(tab),
        })
        if (meta.shouldPersistImmediately) {
          saveHistory({ immediate: true })
        }
        return
      }

      if (subtype === 'task_updated') {
        const taskStatus = String(msg.patch?.status || '')
        if (['completed', 'failed', 'killed'].includes(taskStatus)) {
          removeActiveBackgroundTask(tab, msg.task_id)
        } else {
          upsertActiveBackgroundTask(tab, {
            task_id: msg.task_id,
            description: msg.patch?.description || '',
          })
        }
        const meta = registerTaskUpdated(tab, {
          taskId: msg.task_id,
          patch: msg.patch || {},
          now: Date.now(),
        })
        debugLog('taskDiag', 'task_updated applied', {
          chatKey: chatKey.slice(-8),
          taskId: msg.task_id || '',
          patch: msg.patch || {},
          created: meta.created,
          becameDone: meta.becameDone,
          snapshot: getTaskDebugSnapshot(tab),
        })
        if (meta.shouldPersistImmediately) {
          saveHistory({ immediate: true })
        }
        return
      }

      if (subtype === 'task_progress') {
        upsertActiveBackgroundTask(tab, msg)
        const meta = registerTaskUpdated(tab, {
          taskId: msg.task_id,
          patch: {
            status: 'running',
            description: msg.description || msg.summary || '',
            toolUseId: msg.tool_use_id || '',
          },
          now: Date.now(),
        })
        debugLog('taskDiag', 'task_progress applied', {
          chatKey: chatKey.slice(-8),
          taskId: msg.task_id || '',
          toolUseId: msg.tool_use_id || '',
          created: meta.created,
          snapshot: getTaskDebugSnapshot(tab),
        })
        if (meta.shouldPersistImmediately) {
          saveHistory({ immediate: true })
        }
        return
      }

      if (subtype === 'task_notification') {
        removeActiveBackgroundTask(tab, msg.task_id)
        const terminalStatus = msg.status === 'completed'
          ? 'completed'
          : msg.status === 'failed'
            ? 'failed'
            : 'stopped'
        const meta = registerTaskUpdated(tab, {
          taskId: msg.task_id,
          patch: {
            status: terminalStatus,
            description: '',
            toolUseId: msg.tool_use_id || '',
          },
          now: Date.now(),
        })
        if (msg.tool_use_id) {
          applyClaudeToolResult(tab.messages, msg.tool_use_id, msg.summary || msg.status || '', msg.status === 'failed', {
            inferToolFailureFromText, isBashTool, isReadTool, isWriteTool, isEditTool,
          }, undefined, true)
        }
        debugLog('taskDiag', 'task_notification applied', {
          chatKey: chatKey.slice(-8),
          taskId: msg.task_id || '',
          toolUseId: msg.tool_use_id || '',
          status: msg.status || '',
          becameDone: meta.becameDone,
          snapshot: getTaskDebugSnapshot(tab),
        })
        if (meta.shouldPersistImmediately) {
          saveHistory({ immediate: true })
        }
        return
      }

      if (subtype === 'background_tasks_changed') {
        replaceActiveBackgroundTasks(tab, Array.isArray(msg.tasks) ? msg.tasks : [])
        return
      }

      if (subtype.startsWith('task_')) {
        return
      }

      if (subtype === 'local_command_output' && typeof msg.content === 'string' && msg.content.trim()) {
        const raw = msg.content.trim()
        const summaryMatch = /\nSummary:\s*\n([\s\S]*)$/i.exec(raw)
        if (summaryMatch) {
          const summary = summaryMatch[1].trim()
          if (tab._awaitingCompactResult) {
            tab._pendingCompactSummary = summary
            return
          }
          const compactTitle = raw.split('\n')[0]?.trim() || 'Compacted chat'
          pushMessage(tab, onNewMessage, {
            id: nextMsgId(),
            role: 'system',
            text: compactTitle,
            compactTitle,
            compactSummary: summary,
            expanded: false,
            _isCompact: true,
          })
        } else {
          pushMessage(tab, onNewMessage, { id: nextMsgId(), role: 'system', text: raw })
        }
        throttledScrollBottom(tab.id, scrollBottom)
        return
      }

      if (subtype === 'compact_started') {
        tab._compacting = true
        const existingCompact = tab.messages.find(m => m._isCompact && m._compacting)
        if (existingCompact) return
        const compactMsg = {
          id: nextMsgId(),
          role: 'system',
          text: '正在进行上下文压缩...',
          compactTitle: '正在进行上下文压缩',
          compactSummary: '',
          expanded: false,
          _isCompact: true,
          _compacting: true,
        }
        tab.messages.push(compactMsg)
        onNewMessage?.()
        throttledScrollBottom(tab.id, scrollBottom)
        return
      }

      if (subtype === 'compact_boundary') {
        const compactingMsg = tab.messages.find(m => m._isCompact && m._compacting)
        if (compactingMsg) compactingMsg._compacting = false
        tab._compacting = false
        const { pre, post } = readClaudeCompactBoundaryTokens(msg)
        const saved = pre > 0 && post > 0 ? Math.max(0, pre - post) : 0
        const compactTitle = pre > 0 && post > 0
          ? `上下文已压缩：${pre} → ${post} tokens（减少 ${saved}）`
          : '上下文已压缩'
        const pendingSummary = tab._pendingCompactSummary || ''
        tab._pendingCompactSummary = ''
        pushMessage(tab, onNewMessage, { id: nextMsgId(), role: 'system', text: compactTitle, compactTitle, compactSummary: pendingSummary, expanded: false, _isCompact: true })
        if (post > 0 && onCompactBoundary) {
          onCompactBoundary(post)
        }
        throttledScrollBottom(tab.id, scrollBottom)
        return
      }

      if (subtype === 'compact_summary') {
        const raw = content?.find?.(b => b.type === 'text')?.text
          || msg.content
          || msg.compact_summary
          || ''
        const summary = raw.replace(/^压缩摘要：\n?/i, '').trim()
        if (summary) {
          tab._carryCompactSummary = summary
          const last = tab.messages[tab.messages.length - 1]
          if (last?._isCompact && !last.compactSummary) {
            last.compactSummary = summary
          } else {
            tab._pendingCompactSummary = summary
          }
        }
        return
      }

      // 新版 SDK 压缩状态：status: 'compacting' | 'requesting' | null
      if (subtype === 'status') {
        const sdkStatus = msg.status
        if (sdkStatus === 'compacting') {
          tab._compacting = true
          const existingCompact = tab.messages.find(m => m._isCompact && m._compacting)
          if (existingCompact) return
          tab.messages.push({
            id: nextMsgId(),
            role: 'system',
            text: '正在压缩上下文...',
            compactTitle: '正在压缩上下文',
            compactSummary: '',
            expanded: false,
            _isCompact: true,
            _compacting: true,
          })
          onNewMessage?.()
          throttledScrollBottom(tab.id, scrollBottom)
          return
        }
        if (msg.compact_result === 'failed') {
          const compactingMsg = tab.messages.find(m => m._isCompact && m._compacting)
          if (compactingMsg) {
            compactingMsg._compacting = false
            compactingMsg.text = '上下文压缩失败' + (msg.compact_error ? `：${msg.compact_error}` : '')
            compactingMsg.compactTitle = '上下文压缩失败'
          }
          tab._compacting = false
          throttledScrollBottom(tab.id, scrollBottom)
          return
        }
        if (msg.compact_result === 'success') {
          // compact 成功但尚未收到 compact_boundary 时的状态。
          // 对齐 compact_boundary 分支：立即清除 _compacting，避免状态栏"压缩中"
          // 在 agent 已恢复响应时残留（SDK 可能不发送后续 compact_boundary）。
          const compactingMsg = tab.messages.find(m => m._isCompact && m._compacting)
          if (compactingMsg) {
            compactingMsg._compacting = false
            compactingMsg.text = '上下文压缩完成，正在整理...'
          }
          tab._compacting = false
          return
        }
        // status: 'requesting' 等 → 不展示，过于频繁
        return
      }

      if (Array.isArray(content)) {
        text = content.filter(b => b.type === 'text').map(b => b.text).join('\n')
      } else if (typeof msg.message === 'string') {
        text = msg.message
      }

      // 这些子类型永远不应出现在聊天中，无论是否有文本内容
      const alwaysFiltered = new Set([
      ])
      if (alwaysFiltered.has(subtype)) return

      if (subtype === 'init') {
        return
      } else if (!text) {
        const noisySubtypes = new Set([
          'token_count',
          'context_usage',
          'prompt_suggestion',
          'agent_progress',
          'tool_decision',
          'api_retry',
        ])
        if (noisySubtypes.has(subtype)) return
        return
      }

      if (text) {
        pushMessage(tab, onNewMessage, { id: nextMsgId(), role: 'system', text })
        throttledScrollBottom(tab.id, scrollBottom)
      }
    }

    // 流式过程中也保存（节流），避免用户中途关闭导致丢历史；后台非当前会话不每帧触发保存调度
    if (!inBackground) throttledSaveHistory(saveHistory)
    } finally {
      stopMsg()
    }
  }

  function onAgentPermission({ sessionId: chatKey, msg }) {
    const tab = tabs.value.find(t => t.sessionId === chatKey)
    if (!tab || !msg) return null
    flushTabStream(tab)
    // beta.43 同款 IDLE 唤醒：权限请求本身证明 run 仍在跑（扫描恢复的 tab 可能错过 turn 启动标记）。
    if (!tab.thinking) markClaudeTurnStarting(tab)
    markClaudeStreamActivity(tab, msg)
    const toolName = msg.tool_name || msg.tool || 'permission'
    const requestId = msg.id || msg.request_id || msg.requestId || msg._requestId || null
    const toolUseId = msg.toolUseId || msg.tool_use_id || extractToolUseIdFromRequestId(requestId, chatKey) || null
    if (msg.expired) {
      const toolMsg = (requestId && tab.messages.find(item => (
        item?.role === 'tool' && (item.requestId === requestId || item._lastPermissionRequestId === requestId)
      ))) || findToolMessage(tab, toolUseId)
      if (toolMsg) {
        toolMsg.status = 'error'
        toolMsg.requestId = ''
        toolMsg.toolError = '权限请求已超时，本轮工具调用已拒绝。请重新发送消息。'
        toolMsg.expanded = true
      }
      return toolMsg || null
    }
    const input = msg.input || {}
    const serializedInput = serializeToolInput(input)
    const filePath = input.path || input.file_path || input.filename || ''
    const nameLower = String(toolName).toLowerCase()
    const isBash = nameLower === 'bash' || nameLower === 'execute' || nameLower === 'run_command'
    const bashCmd = input.command || input.cmd || ''
    const permDesc = msg.description || `是否允许 Claude 执行 ${toolName}？`

    let toolMsg = findToolMessage(tab, toolUseId)
      || (requestId ? tab.messages.find(item => item?.role === 'tool' && item.requestId === requestId) : null)
    if (!toolMsg && !toolUseId) {
      for (let i = tab.messages.length - 1; i >= 0; i--) {
        const candidate = tab.messages[i]
        if (!candidate || candidate.role !== 'tool') continue
        if (candidate.status === 'running' && !candidate.requestId
          && String(candidate.toolName || '') === String(toolName)
          && candidate.text === serializedInput) {
          toolMsg = candidate
          break
        }
      }
    }

    const alreadySamePending = Boolean(
      toolMsg && toolMsg.status === 'pending' && requestId && toolMsg.requestId === requestId,
    )
    if (toolMsg) {
      toolMsg.toolName = toolName || toolMsg.toolName
      toolMsg.status = 'pending'
      if (toolUseId && !toolMsg.toolUseId) toolMsg.toolUseId = toolUseId
      toolMsg.requestId = requestId
      toolMsg._lastPermissionRequestId = requestId
      toolMsg.sessionId = chatKey
      toolMsg.chatKey = chatKey
      toolMsg.permDesc = permDesc
      if (filePath && !toolMsg.filePath) toolMsg.filePath = filePath
      if (bashCmd && !toolMsg.bashCmd) toolMsg.bashCmd = bashCmd
      if (isBash && !toolMsg.bashCwd) toolMsg.bashCwd = tab.cwd || ''
      if (!toolMsg.text || toolMsg.text === '{}') toolMsg.text = serializedInput
      toolMsg.expanded = true
    } else {
      toolMsg = createToolMessage({
        toolName,
        status: 'pending',
        toolUseId,
        requestId,
        _lastPermissionRequestId: requestId,
        sessionId: chatKey,
        chatKey,
        permDesc,
        filePath,
        bashCmd,
        bashCwd: isBash ? (tab.cwd || '') : '',
        text: serializedInput,
        newContent: input.content || input.new_content || input.file_content || input.new_string || '',
        _diffInput: (isWriteTool?.(toolName) || isEditTool?.(toolName)) ? {
          oldStr: input.old_string || input.old_str || input.old_content || '',
          newStr: isWriteTool?.(toolName) && input._oldContent
            ? (input.content || input.new_content || '')
            : (input.new_string || input.new_str || input.new_content || ''),
        } : null,
        diffLines: [],
        expanded: true,
      })
      pushMessage(tab, onNewMessage, toolMsg)
    }

    if (!alreadySamePending) {
      onPendingApproval?.({ sessionId: tab.sessionId })
    }
    throttledScrollBottom(tab.id, scrollBottom)
    return toolMsg
  }

  /**
   * 断流可见化（2026-10-15 GT-HMI 会话反馈）：非用户中止的意外结束必须
   * 在渲染端留下明确痕迹 —— 此前唯一表现是输入框解锁，用户只看到 agent
   * "莫名停了"，无法区分静默故障与正常完成。
   */
  function notifyUnexpectedRunEnd(tab, reason, errorInfo = null) {
    const fallbackText = reason === 'failed'
      ? '本轮执行失败，对话已中断。直接发送新消息即可重试，本会话上下文不会丢失。'
      : '本轮对话流意外中断（未收到完成结果）。直接发送新消息即可恢复本会话继续。'
    const text = errorInfo?.message
      ? (errorInfo.kind === 'max-turns'
          ? errorInfo.message
          : `${errorInfo.message}\n直接发送新消息即可继续，本会话上下文不会丢失。`)
      : fallbackText
    pushMessage(tab, onNewMessage, {
      id: nextMsgId(),
      role: 'assistant',
      text,
      _interruptedNotice: true,
    })
    try {
      window.dispatchEvent(new CustomEvent('mindcraft-toast', { detail: { type: 'warning', message: text } }))
    } catch (_) { /* 测试环境无 window.dispatchEvent */ }
    scrollBottom(tab.id)
  }

  function onAgentDone({ sessionId: chatKey, cliSessionId, filePath, reason = 'completed', errorInfo = null }) {
    const tab = tabs.value.find(t => t.sessionId === chatKey)
    if (!tab) return
    flushTabStream(tab)
    replaceActiveBackgroundTasks(tab, [])
    // The SDK can end a turn before emitting compact_boundary. Completion is
    // authoritative, so clear temporary compact UI state here as a fallback.
    for (const message of tab.messages) {
      if (message?._isCompact && message._compacting) message._compacting = false
    }
    tab._compacting = false
    if (cliSessionId) window.electronAPI.claudeRegisterCliSessions?.({ [chatKey]: cliSessionId })
    if (filePath) debugLog('agentDone', 'onAgentDone', { filePath })
    if (tab._awaitingCompactResult) {
      tab._awaitingCompactResult = false
      tab._pendingCompactSummary = ''
    }
    // 倒序查找 thinking 卡片，不走全量拷贝
    const msgs = tab.messages
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i]
      if (m.role === 'tool' && String(m.toolName || '').toLowerCase() === 'thinking' && m.status === 'running') {
        m.status = 'done'
        break
      }
    }
    markClaudeDone(tab, { cliSessionId, filePath, reason })
    // T182: agent 完成后精准更新 fileSize，替代等扫描
    if (filePath) {
      window.electronAPI.claudeGetFileStat?.(filePath).then(stat => {
        if (!stat || !tab || tab.fileSize === stat.size) return
        tab.fileSize = stat.size
        saveHistory()  // 普通 debounce，不阻塞 done 主流程
      }).catch(() => {})
    }
    if (reason !== 'completed') {
      markOpenToolsInterrupted(tab, reason)
      tab._sessionIntegrity = {
        ...(tab._sessionIntegrity || {}),
        hasDanglingToolUse: true,
        recommendedDoneReason: reason,
      }
      tab._hasDanglingToolRecovery = true
      // aborted = 用户主动中止，无需提示；interrupted/failed = 意外结束，必须可见
      if (reason === 'interrupted' || reason === 'failed') {
        notifyUnexpectedRunEnd(tab, reason, errorInfo)
      }
    }

    if (projects && getActiveProjectId) {
      const ownerProject = projects.value.find(p => (p.chats || []).some(c => c.sessionId === chatKey))
      if (ownerProject && reason === 'completed') {
        // 视觉提醒（任务栏闪烁 + Tab 高亮）：仅后台/非活跃项目时
        const notified = shouldNotifyOnTaskDone({
          ownerProjectId: ownerProject.id,
          activeProjectId: getActiveProjectId(),
          isPanelActive: isPanelActive?.value,
        })
        if (notified) {
          ownerProject.hasDoneNotification = true
          onBackgroundTaskDone?.()
          if (getLiveAppPreferences().flashTaskbarEnabled !== false) {
            window.electronAPI?.flashTaskbar?.()
          }
        }
      }
    }
    tab._taskToolUseIds = new Set()
    // 对话结束，截断旧消息
    trimMessages?.(tab)
    if (projects) {
      const ownerProject = projects.value.find(p => (p.chats || []).some(c => c.sessionId === chatKey))
      if (ownerProject?.chats) {
        // 本轮收尾是会话置顶的离散边界（途中零重排）：排序前显式把时间戳推到现在，
        // 长任务一交卷，该会话（或其母子会话组）立刻回到最顶部。
        // init_error 且没有任何消息 = 这一轮根本没开始，不算活跃。
        if (reason !== 'init_error' && Array.isArray(tab.messages) && tab.messages.length > 0) {
          tab.updatedAt = Date.now()
        }
        sortChatsByRecencyInPlace(ownerProject.chats)
      }
    }
    scrollBottom(tab.id)
    // onAgentDone 是明确边界，立即保存
    saveHistory()
  }

  function onAgentAskQuestion({ sessionId: chatKey, requestId, toolUseId, questions, expired = false }) {
    const tab = tabs.value.find(t => t.sessionId === chatKey)
    if (!tab) return null
    flushTabStream(tab)
    markClaudeStreamActivity(tab, { type: 'ask_question' })
    let toolMsg = findToolMessage(tab, toolUseId)
      || tab.messages.find(msg => msg?.role === 'tool' && msg.requestId === requestId)
    if (expired) {
      if (toolMsg) {
        toolMsg.status = 'error'
        toolMsg.toolError = '询问已超时，本轮问题已取消。请重新发送消息。'
        toolMsg.askResponseError = toolMsg.toolError
        toolMsg.askSubmitting = false
        toolMsg.expanded = true
      }
      return toolMsg || null
    }
    if (!toolMsg) {
      toolMsg = createToolMessage({
        toolName: 'AskUserQuestion',
        status: 'pending',
        toolUseId: toolUseId || null,
        requestId,
        sessionId: chatKey,
        chatKey,
        permDesc: '',
        filePath: '',
        bashCmd: '',
        text: JSON.stringify({ questions: Array.isArray(questions) ? questions : [] }, null, 2),
        newContent: '',
        diffLines: [],
        expanded: true,
      })
      pushMessage(tab, onNewMessage, toolMsg)
    } else {
      toolMsg.toolName = 'AskUserQuestion'
      toolMsg.status = 'pending'
      toolMsg.requestId = requestId
      toolMsg.sessionId = chatKey
      toolMsg.chatKey = chatKey
      if (Array.isArray(questions)) toolMsg.text = JSON.stringify({ questions }, null, 2)
      toolMsg.expanded = true
    }
    scrollBottom(tab.id)
    return toolMsg
  }

  // 主进程在流式首条消息时推送到此事件，提前告知 cliSessionId，
  // 让扫描器能精确匹配 pending chat 到对应的 JSONL 文件，无需盲猜
  function onEarlyCliSession({ sessionId: chatKey, cliSessionId }) {
    const tab = tabs.value.find(t => t.sessionId === chatKey)
    if (!tab || !cliSessionId) return
    tab._expectedCliSessionId = cliSessionId
    // 编排物化的会话在首条消息前把 cliSessionId 暂填成 chatKey（与 sessionId 同值）。
    // 拿到真实 CLI UUID 后立即替换，后续刷新按 cliSessionId 命中同一个 chat 对象。
    if (tab.cliSessionId && tab.cliSessionId === tab.sessionId) {
      tab.cliSessionId = cliSessionId
    }
  }

  return {
    onAgentMessage,
    onAgentPermission,
    onAgentAskQuestion,
    onAgentDone,
    onEarlyCliSession,
    flushTabStream,
    flushAllStreams,
    dispose,
  }
}
