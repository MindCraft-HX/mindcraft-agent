import { applyToolResult } from '../../agentCommon/utils/helpers.js'
import { isAuthFailureText } from '../../agentCommon/utils/turnFailureModel.mjs'
import { isPlaceholderSessionCliId } from '../../agentCommon/utils/sessionRuntimeState.mjs'
import {
  createAgentStreamComposable,
  normalizeToolStatus,
} from '../../agentCommon/composables/createAgentStreamComposable.mjs'
import {
  markCodebuddyDone,
  markCodebuddyAbortRequested,
  markCodebuddyTerminalErrorSeen,
  markCodebuddyStreamActivity,
  markCodebuddyTerminalSeen,
} from '../utils/codebuddyRuntimeState.mjs'

function getActivityLabel(toolName) {
  const n = String(toolName || '').toLowerCase()
  if (['shell', 'bash', 'execute', 'command_execution', 'powershell'].includes(n)) return 'Ran'
  if (['file_change', 'apply_patch', 'write_file', 'write', 'edit', 'str_replace', 'str_replace_editor'].includes(n)) return 'Edited'
  if (['thinking', 'reasoning'].includes(n)) return 'Thinking'
  if (['web_search'].includes(n)) return 'Searching'
  return 'Tool'
}

/** WorkBuddy 归一协议的四类工具卡差异。 */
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
      status: undefined,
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
    // 完成事件不带 status，只带 exit_code（is_error → 1）。
    status: (item, isFinal) => normalizeToolStatus(item.exit_code === 1 ? 'failed' : item.status, isFinal),
    onFinal: (toolMsg, item, toolUseId) => {
      toolMsg.expanded = true
      // 使用带 runId 前缀的卡片作用域 id，裸 item.id 无法对位。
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
    // 鉴权失败（401 / 403）的出错卡片：标题直接写明原因，不再只写「Tool」（文案由 useCodebuddyAgentStream 注入）。
    activityLabel: (item, authFailureLabel) => (
      isAuthFailureText(item.text || item.message || '') && authFailureLabel ? authFailureLabel() : ''
    ),
    status: () => 'error',
  },
}

/** WorkBuddy stream adapter over the shared agent stream kernel. */
export function useCodebuddyAgentStream({
  tabs, projects, getActiveProjectId, isPanelActive, onBackgroundTaskDone,
  scrollBottom, saveHistory, nextMsgId,
  isWriteTool, isEditTool, isBashTool, isReadTool,
  inferToolFailureFromText, createToolMessage, onNewMessage, trimMessages,
  // system/error 没带可读文本时的本地化兜底文案。
  errorText = null,
  // 出错卡片是鉴权失败时用的标题（本地化文案，由面板提供）。
  authFailureLabel = null,
}) {
  function handleSystemMessage({ tab, msg, nextMsgId: nextId, throttledScroll, throttledSave }) {
    if (msg.subtype === 'init') {
      if (msg.model && !tab.model) tab.model = msg.model
      // CLI 在启动消息里报告的 `/` 命令清单：只保存在内存里，输入框的命令菜单只读这份清单。
      if (Array.isArray(msg.slashCommands)) tab._slashCommands = msg.slashCommands
      // 新会话首轮立即学习 CLI id；已有 resume 绑定不被覆盖。
      // 编排物化会话初始 cliSessionId 可能是占位 chatKey（等于 sessionId / session-orch-*）：
      // 必须立即换成真实 CLI UUID，否则刷新时扫描缓存失配、同一会话出现两行。
      if (msg.session_id && (!tab.cliSessionId || isPlaceholderSessionCliId(tab))) {
        const nextCliSessionId = String(msg.session_id)
        if (tab.cliSessionId !== nextCliSessionId) {
          tab.cliSessionId = nextCliSessionId
          throttledSave()
        }
      }
      return true
    }
    if (msg.subtype === 'notice') {
      tab.currentAssistantId = null
      const noticeContent = msg.message?.content
      const noticeText = Array.isArray(noticeContent)
        ? noticeContent.filter(b => b.type === 'text').map(b => b.text).join('\n')
        : ''
      if (noticeText) {
        tab.messages.push({ id: nextId(), role: 'system', text: `⚠️ ${noticeText}` })
        onNewMessage?.()
      }
      throttledScroll(tab.id)
      throttledSave()
      return true
    }
    return false
  }

  function resolveDoneBinding({ tab, cliSessionId, filePath }) {
    // 空绑定保留旧值；rebind 到另一个 CLI id 且没有新路径时作废旧路径。
    const reboundWithoutPath = Boolean(cliSessionId) && Boolean(tab.cliSessionId) && tab.cliSessionId !== cliSessionId
    return {
      cliSessionId: cliSessionId || undefined,
      filePath: filePath || (reboundWithoutPath ? '' : undefined),
    }
  }

  const itemHandlers = { ...ITEM_TOOL_HANDLERS }
  if (authFailureLabel) {
    itemHandlers.error = { ...ITEM_TOOL_HANDLERS.error, activityLabel: item => ITEM_TOOL_HANDLERS.error.activityLabel(item, authFailureLabel) }
  }

  return createAgentStreamComposable({
    tabs, projects, getActiveProjectId, isPanelActive, onBackgroundTaskDone,
    scrollBottom, saveHistory, nextMsgId,
    isWriteTool, isEditTool, isBashTool, isReadTool,
    inferToolFailureFromText, createToolMessage, onNewMessage, trimMessages,
    runtime: {
      markDone: markCodebuddyDone,
      markAbortRequested: markCodebuddyAbortRequested,
      markTerminalErrorSeen: markCodebuddyTerminalErrorSeen,
      markStreamActivity: markCodebuddyStreamActivity,
      markTerminalSeen: markCodebuddyTerminalSeen,
    },
    itemHandlers,
    getActivityLabel,
    handleSystemMessage,
    resolveDoneBinding,
    errorText,
    streamLogLabel: 'codebuddy-stream',
    messageLogLabel: 'codebuddy',
  })
}
