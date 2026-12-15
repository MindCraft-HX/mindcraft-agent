import { nextTick } from 'vue'
import { shouldNotifyOnTaskDone } from '../../agentCommon/utils/taskDoneNotification.mjs'
import { applyToolResult } from '../../agentCommon/utils/helpers.js'
import { sortChatsByRecencyInPlace } from '../../agentCommon/utils/chatRecency.mjs'
import { findChatBySessionId } from '../../agentCommon/utils/sessionRouting.mjs'
import { buildFunctionCallToolState } from '../../agentCommon/utils/functionCallToolPreview.mjs'
import {
  markCodebuddyDone,
  markCodebuddyAbortRequested,
  markCodebuddyTerminalErrorSeen,
  markCodebuddyStreamActivity,
  markCodebuddyTerminalSeen,
} from '../utils/codebuddyRuntimeState.mjs'

/**
 * CodeBuddy 流消费 composable（P2 批次 B）。
 *
 * 输入消息协议与 codeX 面板协议同构（streamTransform.js 归一保证）：
 *   assistant（完整 text block）/ item.started|updated|completed
 *   （reasoning | command_execution | function_call | error）/ turn.completed
 *   / system（init | abort | error）
 * 与 useCodexAgentStream 的差异：
 * - 无 codex 专属事件（compact_* / slow_notice / turn.failed / file_change /
 *   mcp_tool_call / web_search / todo_list / custom_tool_call）
 * - resume 绑定在主进程内存（cliSessionIds），onAgentDone 无 register CLI 通道
 * - 错误经 error item + turn.completed(success=false) 表达（A.4 决策①）
 * - _orchestrated user 分支保留（P3 编排接入复用，主进程 P2 不下发）
 */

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

/** turn 终态后统一收尾 running 工具卡（item.completed 丢失兜底） */
function sweepRunningToolMessages(tab, status = 'done') {
  if (!Array.isArray(tab?.messages)) return
  for (const m of tab.messages) {
    if (m.role === 'tool' && m.status === 'running') m.status = status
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

function normalizeToolStatus(itemStatus, isFinal) {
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

/** 各 item.type 对应的 tool handler 配置（codebuddy 归一协议仅产这四类） */
const ITEM_TOOL_HANDLERS = {
  reasoning: {
    toolName: 'thinking',
    baseProps: () => ({ expanded: false, newContent: '', diffLines: [] }),
    mergeProps: (item) => ({ text: item.text || '' }),
    status: (item, isFinal) => isFinal ? 'done' : 'running',
  },
  command_execution: {
    toolName: 'shell',
    baseProps: (item, tab) => ({
      filePath: '',
      bashCmd: item.command || '',
      bashCwd: tab.cwd || '',
      expanded: true,
      newContent: item.aggregated_output || '',
      diffLines: [],
    }),
    mergeProps: (item, existing) => ({
      status: undefined,  // 由 status() 单独控制
      bashCmd: item.command || existing?.bashCmd || '',
      bashOutput: item.aggregated_output || '',
      bashExitCode: item.exit_code,
      newContent: item.aggregated_output || '',
      text: JSON.stringify({
        command: item.command || existing?.bashCmd || '',
        status: item.status,
        exit_code: item.exit_code,
      }, null, 2),
    }),
    // streamTransform 的完成事件不带 status，只带 exit_code（is_error → 1）：
    // 非 0 退出必须标红，与历史映射（codebuddyHistoryEvents 的 exit_code === 1）同一判定
    status: (item, isFinal) => normalizeToolStatus(item.exit_code === 1 ? 'failed' : item.status, isFinal),
    onFinal: (toolMsg, item, toolUseId) => {
      toolMsg.expanded = true
      // 按本卡的作用域 id（runId:call_id）查找：卡片的 toolUseId 是带 runId 前缀的，
      // 用裸 item.id 永远查不到，applyToolResult 一直空转（失败命令从不标红）
      applyToolResult(toolMsg._messagesContext || [], toolUseId, item.aggregated_output || '', item.status === 'failed' || item.exit_code === 1, {
        inferToolFailureFromText: toolMsg._inferToolFailureFromText,
        isBashTool: toolMsg._isBashTool,
        isReadTool: toolMsg._isReadTool,
        isWriteTool: toolMsg._isWriteTool,
        isEditTool: toolMsg._isEditTool,
      })
    },
  },
  error: {
    toolName: 'error',
    baseProps: () => ({ expanded: true, newContent: '', diffLines: [] }),
    mergeProps: (item) => ({ text: item.text || item.message || '' }),
    status: () => 'error',
  },
}

export function useCodebuddyAgentStream({
  tabs, projects, getActiveProjectId, isPanelActive, onBackgroundTaskDone,
  scrollBottom, saveHistory, nextMsgId,
  isWriteTool, isEditTool, isBashTool, isReadTool,
  inferToolFailureFromText, createToolMessage, onNewMessage, trimMessages,
  // system/error 没带可读文本时的兜底文案（面板传 () => t('agent.codebuddyExecError')，
  // 跟随界面语言；之前是写死的中文，英文界面也显示中文）
  errorText = null,
}) {
  function handleToolItem(tab, item, isFinal, runId = '') {
    // 与 codex 同款 runId 前缀隔离：codebuddy call_id 是短序号形态，
    // 跨轮可能碰撞，upsert 会覆盖上方旧卡片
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
      const previewState = buildFunctionCallToolState({
        toolName: name,
        args,
        isWriteTool,
        isEditTool,
        isBashTool,
        isReadTool,
      })

      upsertToolMessage(tab, onNewMessage, createToolMessage, toolUseId, (existing, isNew) => {
        // completed 事件可能不带 arguments（streamTransform.handleToolResult 回传空串）：
        // 此时重建的 previewState 全是空值，Object.assign 会把 started/updated 阶段
        // 解析出的 filePath / newContent / diff 输入整体清空——卡片一完成就变空白。
        // 仅在携带 arguments 时重建预览；否则只推进状态（与历史映射
        // codebuddyHistoryEvents 的同款规则一致，恢复历史与实时流卡片不走样）
        if (!isNew && !hasArguments) {
          return { status: normalizeToolStatus(item.status, isFinal) }
        }
        return {
          ...(!isNew ? {} : {
            toolName: name,
            rawType: item.type || name,
            activityLabel: getActivityLabel(name),
            toolUseId,
            expanded: true,
            ...previewState,
          }),
          ...(isNew ? {} : previewState),
          status: normalizeToolStatus(item.status, isFinal),
          text: JSON.stringify(args, null, 2),
        }
      })
      return
    }

    const handler = ITEM_TOOL_HANDLERS[item.type]
    if (!handler) {
      console.warn(`[codebuddy-stream] unhandled item type: "${item.type}"`, { itemId: item.id, itemName: item.name, keys: Object.keys(item).join(',') })
      return
    }

    const toolName = typeof handler.toolName === 'function' ? handler.toolName(item) : handler.toolName
    const toolUseId = scopedToolUseId(item.call_id || item.id)

    upsertToolMessage(tab, onNewMessage, createToolMessage, toolUseId, (existing, isNew) => {
      const baseProps = isNew ? handler.baseProps(item, tab) : {}
      const mergeProps = handler.mergeProps(item, existing)
      const status = handler.status(item, isFinal)
      return {
        ...baseProps,
        ...mergeProps,
        ...(isNew
          ? { toolName, rawType: item.type || toolName, activityLabel: getActivityLabel(toolName), toolUseId }
          : { rawType: item.type || existing?.rawType || toolName, activityLabel: getActivityLabel(toolName) }),
        status,
      }
    })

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
    }, 3000)
  }

  function onAgentMessage({ sessionId: sid, msg }) {
    try {
      const match = findChatBySessionId({
        sessionId: sid,
        projects: projects?.value,
        tabs: tabs.value,
      })
      const tab = match?.tab
      if (!tab) return

      const isWorking = msg.type === 'assistant' || msg.type === 'item.started' || msg.type === 'item.updated'
      if (isWorking) {
        // 扫描恢复/编排物化的 IDLE tab 收到 working 流消息即 run 存活，
        // 先置 _awaitingDone 让 markCodebuddyStreamActivity 守卫放行
        if (!tab.thinking && !tab._awaitingDone) tab._awaitingDone = true
        markCodebuddyStreamActivity(tab, msg)
      }

      // 会话编排（P3）：指挥会话程序化 user 消息，协议与 codex 同构；
      // P2 主进程不下发该形态，保留分支以复用编排链路
      if (msg.type === 'user' && msg._orchestrated) {
        if (!tab.thinking && !tab._awaitingDone) {
          tab._awaitingDone = true
          markCodebuddyStreamActivity(tab, msg)
        }
        const content = msg.message?.content
        const text = Array.isArray(content)
          ? content.map(b => (b?.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('')
          : ''
        if (text.trim()) {
          tab.currentAssistantId = null
          pushMessage(tab, onNewMessage, {
            id: nextMsgId(),
            role: 'user',
            text,
            orchestratedBy: msg._orchestrated?.by ? String(msg._orchestrated.by).slice(-8) : '',
          })
          throttledScroll(tab.id)
          throttledSave()
        }
        return
      }

      if (msg.type === 'turn.completed') {
        // 本轮结束时还没收到 item.completed 的工具卡一律收尾（与 codex 同款）：turn 失败
        //（success=false / 中止）不代表这些工具本身失败，失败与否由各张卡自己的状态表达
        sweepRunningToolMessages(tab, 'done')
        markCodebuddyTerminalSeen(tab)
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
        // 工具卡与文本流不共享气泡：先断开 assistant 气泡
        tab.currentAssistantId = null
        handleToolItem(tab, item, isFinal, msg._runId || '')
        throttledScroll(tab.id)
        throttledSave()
        return
      }

      if (msg.type === 'system') {
        if (msg.subtype === 'init') {
          // 会话元信息：model/permissionMode 可回填状态栏；不渲染
          if (msg.model && !tab.model) tab.model = msg.model
          // 新会话首轮：从 system/init 学习 CLI 会话 id 并立即写回（C1）。
          // 不等 AGENT_DONE——首轮进行中退出应用，重启后也能凭它续聊；
          // 已有绑定的 resume 轮次由主进程保证 id 一致，这里不覆盖
          if (msg.session_id && !tab.cliSessionId) {
            tab.cliSessionId = String(msg.session_id)
            throttledSave()
          }
          return
        }
        if (msg.subtype === 'notice') {
          // 主进程的非致命提示（如：CLI 未按原会话续聊而是返回了新会话）。
          // 单独一条系统气泡，不改运行态；后面的回复另起气泡
          tab.currentAssistantId = null
          const noticeContent = msg.message?.content
          const noticeText = Array.isArray(noticeContent)
            ? noticeContent.filter(b => b.type === 'text').map(b => b.text).join('\n')
            : ''
          if (noticeText) {
            pushMessage(tab, onNewMessage, { id: nextMsgId(), role: 'system', text: `⚠️ ${noticeText}` })
          }
          throttledScroll(tab.id)
          throttledSave()
          return
        }
        if (msg.subtype === 'abort') {
          // 保持 send lock 直到主进程 finalizer 发出 AGENT_DONE
          markCodebuddyAbortRequested(tab)
          sweepRunningToolMessages(tab, 'done')
          throttledScroll(tab.id)
          throttledSave()
          return
        }
        if (msg.subtype === 'error') {
          // 错误渲染不释放锁；AGENT_DONE 是权威释放信号
          markCodebuddyTerminalErrorSeen(tab, msg)
          sweepRunningToolMessages(tab, 'done')
          const content = msg.message?.content
          const text = Array.isArray(content)
            ? content.filter(b => b.type === 'text').map(b => b.text).join('\n')
            : String(msg.message || '')
          const fallbackText = typeof errorText === 'function' ? String(errorText() || '') : ''
          pushMessage(tab, onNewMessage, { id: nextMsgId(), role: 'system', text: `⚠️ ${text || fallbackText || 'Error'}` })
          throttledScroll(tab.id)
          throttledSave()
          return
        }
        // 未知 system subtype：静默忽略（streamTransform 已过滤多数）
        return
      }

      // 未知 msg.type 兜底日志
      console.warn('[codebuddy] onAgentMessage: unhandled msg.type:', msg.type, msg)
    } finally {
      // 预留 perf 埋点（对齐 codex perfStart/stop 形态）
    }
  }

  function onAgentDone({ sessionId: sid, cliSessionId, filePath, reason = 'completed' } = {}) {
    // 跨所有项目搜索 session（后台项目也需要处理）
    let tab = null
    let ownerProject = null
    if (projects) {
      for (const p of projects.value) {
        tab = (p.chats || []).find(c => c.sessionId === sid)
        if (tab) { ownerProject = p; break }
      }
    }
    if (!tab) {
      tab = tabs.value.find(t => t.sessionId === sid)
    }
    if (!tab) return
    const lastThinking = [...tab.messages].reverse().find(
      m => m.role === 'tool' && String(m.toolName || '').toLowerCase() === 'thinking' && m.status === 'running'
    )
    if (lastThinking) {
      lastThinking.status = 'done'
    }
    // AGENT_DONE 可能不带 cliSessionId / filePath（run 在 system/init 前失败、
    // transcript 未定位到）：空值不得清掉 tab 已有的绑定，否则下一轮会丢上下文新开会话
    // 例外（独立验收 R6）：CLI 没按原会话续聊、回了另一个 id，而新 transcript 没定位到。
    // 旧路径属于旧 id，必须跟着一起作废——留着的话之后删除会话、读取历史作用的
    // 还是旧会话的文件（新会话的记录删不掉，下次扫描又回来）
    const reboundWithoutPath = Boolean(cliSessionId) && Boolean(tab.cliSessionId) && tab.cliSessionId !== cliSessionId
    markCodebuddyDone(tab, {
      cliSessionId: cliSessionId || undefined,
      filePath: filePath || (reboundWithoutPath ? '' : undefined),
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
        window.electronAPI?.flashTaskbar?.()
      }
    }
    trimMessages?.(tab)
    if (ownerProject?.chats) {
      sortChatsByRecencyInPlace(ownerProject.chats)
    }
    scrollBottom(tab.id)
    saveHistory()
  }

  /** 组件卸载时调用：清掉还没到点的节流落盘（否则卸载后还会再存一次） */
  function dispose() {
    if (historyTimer) {
      clearTimeout(historyTimer)
      historyTimer = null
    }
  }

  return { onAgentMessage, onAgentDone, dispose }
}
