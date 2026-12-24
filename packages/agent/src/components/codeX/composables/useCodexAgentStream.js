// Codex 前端 debug 输出开关（需要查看详细日志时改为 true）
import { nextTick } from 'vue'
import { log as debugLog } from '../../agentCommon/utils/rendererDebug.mjs'
import { perfStart } from '../../agentCommon/utils/rendererPerfProbe.mjs'
import { shouldNotifyOnTaskDone } from '../../agentCommon/utils/taskDoneNotification.mjs'
import { getLiveAppPreferences } from '../../../settings/appPreferences.mjs'
import { applyToolResult } from '../../agentCommon/utils/helpers.js'
import { attachTurnTokensToLastRenderableMessage } from '../../agentCommon/utils/turnTokensAttachment.mjs'
import { codexMetricsAdapter } from '../utils/codexMetricsAdapter.mjs'
import { sortChatsByRecencyInPlace } from '../../agentCommon/utils/chatRecency.mjs'
import { findChatBySessionId } from '../utils/sessionRouting.mjs'
import { buildFunctionCallToolState } from '../utils/functionCallToolPreview.mjs'
import {
  applyTaskToolEvent,
  isInlineCollapsibleTaskTool,
  isTaskToolName,
} from '../../agentCommon/utils/taskPanelState.mjs'
import {
  markCodexDone,
  markCodexAbortRequested,
  markCodexTerminalErrorSeen,
  markCodexStreamActivity,
  markCodexTerminalSeen,
} from '../utils/codexRuntimeState.mjs'
const CODEX_DEBUG = false

/** Codex 的 Heads up 是建议性提示；但带真实 HTTP/API/权限错误信号时仍按错误处理。 */
export function isCodexNonFatalAdvisoryText(text) {
  const value = String(text ?? '').trim()
  if (!/^Heads up:\s+/i.test(value)) return false
  return !/(?:\b[45]\d{2}\b|\bAPI\s+Error\b|\bPermission\s+Error\b|\bRate limit exceeded\b|\bUnauthorized\b|\bForbidden\b)/i.test(value)
}

function normalizeIncomingFileChange(c = {}) {
  return {
    path: c?.path || '',
    operation: c?.operation || c?.kind || '',
    move_path: c?.move_path || c?.movePath || '',
    unified_diff: c?.unified_diff || '',
    _diffSource: c?._diffSource || '',
    _noDiffReason: c?.unified_diff ? '' : (c?._noDiffReason || ''),
    _oldStr: c?._oldStr || '',
    _newStr: c?._newStr || '',
    diffLines: Array.isArray(c?.diffLines) ? c.diffLines : [],
  }
}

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

function attachPerTurnTokens(tab, perTurnTokens, options = {}) {
  if (!Array.isArray(tab?.messages)) return false
  // 主进程扫描历史时挂的每回合用量就是终值（阶段 3，K.3.2）：六字段由 Codex 的 adapter 取。
  const turnTokens = codexMetricsAdapter.pickTurnTokens(perTurnTokens)
  if (!turnTokens) return false
  return attachTurnTokensToLastRenderableMessage(tab.messages, turnTokens, {
    replace: Boolean(options.replace),
  })
}

function normalizeToolStatus(itemStatus, isFinal) {
  // 部分 item（如 file_change）的终态可能随 item.updated 而非 item.completed
  // 到达；非 final 事件里显式携带 completed/failed 也应认账，否则卡片会
  // 永远停在 running。
  if (itemStatus === 'failed') return 'error'
  if (itemStatus === 'completed') return 'done'
  return isFinal ? 'done' : 'running'
}

/**
 * turn 进入终态（完成/失败/中止）后不可能还有工具在执行：把所有 running
 * 工具卡统一收尾。兜底 item.completed 事件丢失或 reducer 改写 id 导致
 * 终态更新对不上原卡片时"运行中"卡死的问题。
 */
function sweepRunningToolMessages(tab, status = 'done') {
  if (!Array.isArray(tab?.messages)) return
  for (const m of tab.messages) {
    if (m.role === 'tool' && m.status === 'running') m.status = status
  }
}

/**
 * 将 patch_apply_end.changes 统一转为 _fileChanges 数组。
 * SDK 可能返回对象格式 {path: {type, unified_diff, ...}} 或数组格式 [{path, operation, unified_diff}]，
 * 此处兼容两种格式，与 electron 侧 toFileChangeChangesFromPatchEnd 逻辑一致。
 */
function getActivityLabel() {
  return ''
}

/** 解析 apply_patch 原始输入文本，返回 _fileChanges 数组 */
function parseApplyPatchInput(input) {
  if (!input || typeof input !== 'string') return []
  const lines = input.split(/\r?\n/)
  const result = []
  let curDel = []
  let curAdd = []
  
  function parsePatchFileHeader(line) {
    const match = line.match(/^\*\*\*\s+(Update|Add|Delete) File:\s*(.+)$/)
    if (!match) return null
    const [, kind, rawPath] = match
    return {
      path: rawPath.trim(),
      operation: kind === 'Add' ? 'add' : kind === 'Delete' ? 'delete' : 'modify',
    }
  }

  function flushHunk() {
    if (curDel.length || curAdd.length) {
      const last = result[result.length - 1]
      if (last) last.diffHunks.push({ del: [...curDel], add: [...curAdd] })
    }
    curDel = []
    curAdd = []
  }

  for (const line of lines) {
    const fileHeader = parsePatchFileHeader(line)
    if (fileHeader) {
      flushHunk()
      result.push({ path: fileHeader.path, operation: fileHeader.operation, unified_diff: '', diffHunks: [] })
    } else if (line.startsWith('***')) {
      // 忽略 *** Begin Patch 等标记
    } else if (line.startsWith('@@')) {
      flushHunk()
    } else if (line.startsWith('-')) {
      curDel.push(line.slice(1))
    } else if (line.startsWith('+')) {
      curAdd.push(line.slice(1))
    }
  }
  flushHunk()

  // 如果解析结果为空但 input 中有内容，兜底：从 input 文本中提取文件路径
  if (!result.length) {
    const match = input.match(/\*\*\*\s+(Update|Add|Delete) File:\s*(.+)/)
    if (match) {
      const [, kind, rawPath] = match
      result.push({
        path: rawPath.trim(),
        operation: kind === 'Add' ? 'add' : kind === 'Delete' ? 'delete' : 'modify',
        unified_diff: '',
        diffHunks: [],
      })
    }
  }

  return result
}

function normalizeTodoItems(items) {
  if (!Array.isArray(items)) return []
  return items.map((item, index) => ({
    id: item.id || `todo-${index}`,
    content: item.content || item.text || '',
    status: item.status || (item.completed ? 'completed' : 'pending'),
  }))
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

function hasRichFileChangePreview(changes) {
  if (!Array.isArray(changes) || !changes.length) return false
  return changes.some(change => {
    if (!change || typeof change !== 'object') return false
    return Boolean(
      change.unified_diff
      || (Array.isArray(change.diffLines) && change.diffLines.length)
      || (Array.isArray(change._diffHunks) && change._diffHunks.length)
      || change._oldStr
      || change._newStr
    )
  })
}

function mergeFileChangePreview(existingChanges, nextChanges) {
  const existingList = Array.isArray(existingChanges) ? existingChanges : []
  const nextList = Array.isArray(nextChanges) ? nextChanges : []

  if (!nextList.length) return existingList
  if (!existingList.length) return nextList

  const existingByPath = new Map(existingList.map(change => [change?.path || '', change]))
  return nextList.map(change => {
    const path = change?.path || ''
    const existing = existingByPath.get(path)
    if (!existing) return change

    const nextUnifiedDiff = change?.unified_diff || ''
    const unifiedDiff = nextUnifiedDiff || existing?.unified_diff || ''
    const diffChanged = Boolean(nextUnifiedDiff && nextUnifiedDiff !== (existing?.unified_diff || ''))

    return {
      ...existing,
      ...change,
      operation: change?.operation || change?.kind || existing?.operation || '',
      move_path: change?.move_path || change?.movePath || existing?.move_path || '',
      unified_diff: unifiedDiff,
      _diffHunks: Array.isArray(change?._diffHunks) && change._diffHunks.length
        ? change._diffHunks
        : (existing?._diffHunks || []),
      _diffSource: change?._diffSource || existing?._diffSource || '',
      _noDiffReason: unifiedDiff ? '' : (change?._noDiffReason || existing?._noDiffReason || ''),
      diffLines: Array.isArray(change?.diffLines) && change.diffLines.length
        ? change.diffLines
        : (diffChanged ? [] : (existing?.diffLines || [])),
      _oldStr: change?._oldStr || existing?._oldStr || '',
      _newStr: change?._newStr || existing?._newStr || '',
    }
  })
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

/** 各 item.type 对应的 tool handler 配置 */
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
    status: (item, isFinal) => normalizeToolStatus(item.status, isFinal),
    onFinal: (toolMsg, item) => {
      toolMsg.expanded = true
      applyToolResult(toolMsg._messagesContext || [], item.id, item.aggregated_output || '', item.status === 'failed', {
        inferToolFailureFromText: toolMsg._inferToolFailureFromText,
        isBashTool: toolMsg._isBashTool,
        isReadTool: toolMsg._isReadTool,
        isWriteTool: toolMsg._isWriteTool,
        isEditTool: toolMsg._isEditTool,
      })
    },
  },
  file_change: {
    toolName: 'file_change',
    baseProps: (item) => {
      const changes = Array.isArray(item.changes) ? item.changes : []
      const filePath = changes.map(c => c.path).filter(Boolean).join('\n')
      // 构建 _fileChanges 数组，每项包含 _diffInput 供 ToolWrite.vue 计算 diff
      const _fileChanges = changes.map(normalizeIncomingFileChange)
      return { expanded: true, newContent: '', diffLines: [], filePath, _fileChanges }
    },
    mergeProps: (item, existing) => {
      const changes = Array.isArray(item.changes) ? item.changes : []
      const filePath = changes.map(c => c.path).filter(Boolean).join('\n')
      const nextFileChanges = changes.map(normalizeIncomingFileChange)
      const _fileChanges = hasRichFileChangePreview(existing?._fileChanges)
        ? mergeFileChangePreview(existing?._fileChanges, nextFileChanges)
        : nextFileChanges
      return {
        filePath: filePath || existing?.filePath || '',
        _fileChanges,
        text: JSON.stringify({ changes, status: item.status }, null, 2),
      }
    },
    status: (item, isFinal) => normalizeToolStatus(item.status, isFinal),
  },
  mcp_tool_call: {
    toolName: 'mcp_tool',
    baseProps: (item) => ({
      expanded: true, newContent: '', diffLines: [],
      serverName: item.server || '',
      mcpToolName: item.tool || '',
    }),
    mergeProps: (item) => ({
      serverName: item.server || '',
      mcpToolName: item.tool || '',
      text: JSON.stringify(item.arguments || {}, null, 2),
      toolResultContent: item.result ? JSON.stringify(item.result, null, 2) : '',
      toolError: item.error?.message || '',
    }),
    status: (item, isFinal) => normalizeToolStatus(item.status, isFinal),
  },
  web_search: {
    toolName: 'web_search',
    baseProps: () => ({ expanded: false, newContent: '', diffLines: [] }),
    mergeProps: (item) => ({ text: JSON.stringify({ query: item.query }, null, 2) }),
    status: (item, isFinal) => isFinal ? 'done' : 'running',
  },
  todo_list: {
    toolName: 'todo_list',
    baseProps: () => ({ expanded: false, newContent: '', diffLines: [] }),
    mergeProps: (item) => {
      const todoItems = normalizeTodoItems(item.items)
      return { text: JSON.stringify({ todos: todoItems }, null, 2), todoItems }
    },
    status: (item, isFinal) => isFinal ? 'done' : 'running',
  },
  error: {
    toolName: 'error',
    baseProps: () => ({ expanded: true, newContent: '', diffLines: [] }),
    mergeProps: (item) => ({ text: item.message || '' }),
    status: () => 'error',
  },
  // 普通 custom_tool_call（非 apply_patch）：如 web_search、read_file 等
  // 实时流中之前被遗漏（仅 history restore 有处理），现在补齐为通用 tool card。
  custom_tool_call: {
    toolName: (item) => item.name || 'tool',
    baseProps: (item) => ({
      expanded: true,
      newContent: '',
      diffLines: [],
      filePath: '',
    }),
    mergeProps: (item) => ({
      text: JSON.stringify({ name: item.name, input: String(item.input || '').substring(0, 2000) }, null, 2),
      filePath: item.name === 'apply_patch'
        ? (String(item.input || '').match(/\*\*\*\s+Update File:\s*(.+)/) || [])[1]?.trim() || ''
        : '',
    }),
    status: (item, isFinal) => normalizeToolStatus(item.status, isFinal),
  },
  custom_tool_call_output: {
    toolName: (item) => item.name || 'tool',
    baseProps: () => ({ expanded: true, newContent: '', diffLines: [] }),
    mergeProps: (item, existing) => ({
      text: existing?.text || '',
      toolResultContent: item.output || '',
    }),
    status: (item) => item.status === 'failed' ? 'error' : 'done',
  },
}

export function useCodexAgentStream({
  tabs, projects, getActiveProjectId, getActiveChatId = null, isPanelActive, onBackgroundTaskDone,
  scrollBottom, saveHistory, nextMsgId,
  isWriteTool, isEditTool, isBashTool, isReadTool,
  inferToolFailureFromText, createToolMessage, onNewMessage, trimMessages,
  trimMessagesOnStream = null,
  bgFlushIntervalMs = 450,
  onCompactBoundary = () => {},
}) {
  function recordCompactAdvisory(tab, rawText) {
    const text = String(rawText || '').trim()
    if (!text || !Array.isArray(tab?.messages)) return
    const alreadyRecorded = tab.messages.some(msg => msg?._isCompactAdvisory && (
      String(msg.compactAdvisory || '').includes(text)
      || String(msg.compactSummary || '').includes(text)
      || String(msg.text || '') === text
    ))
    if (alreadyRecorded) return

    const lastCompact = [...tab.messages].reverse().find(msg => msg?._isCompact)
    if (lastCompact) {
      lastCompact._isCompactAdvisory = true
      lastCompact.compactAdvisory = text
      const summary = String(lastCompact.compactSummary || '')
      if (!summary.includes(text)) lastCompact.compactSummary = summary ? `${summary}\n\n${text}` : text
      onNewMessage?.()
      return
    }

    // 没有边界记录时也仅生成可展开的轻量压缩提示，绝不创建 error 工具卡。
    pushMessage(tab, onNewMessage, {
      id: nextMsgId(),
      role: 'system',
      text,
      compactTitle: 'CodeX 上下文提示',
      compactSummary: text,
      compactAdvisory: text,
      expanded: false,
      _isCompact: true,
      _isCompactAdvisory: true,
    }, trimMessagesOnStream)
  }

  function handleToolItem(tab, item, isFinal, runId = '') {
    if (item?.type === 'error' && isCodexNonFatalAdvisoryText(item.message)) {
      recordCompactAdvisory(tab, item.message)
      return
    }
    // 非代理链路（直连 responses provider）下真实工具项的 id 是每进程从 item_0
    // 重启的序号；应用每轮新开一个 CLI 进程，裸 id 会跨轮碰撞，upsert 覆盖
    // 位于对话上方的旧卡片。用主进程附带的 runId 做键前缀隔离。
    // 代理链路 id 全局唯一，加前缀不改变行为。
    const scopedToolUseId = (rawId) => {
      if (!rawId) return ''
      return runId ? `${runId}:${rawId}` : String(rawId)
    }
    // apply_patch 特殊处理：custom_tool_call 类型，需要解析 input 文本构建 _fileChanges
    if (item.type === 'custom_tool_call' && item.name === 'apply_patch') {
      const patchText = item.input || ''
      const changes = parseApplyPatchInput(patchText)
      const filePath = changes.map(c => c.path).filter(Boolean).join('\n')
      const _fileChanges = changes.map(c => ({
        path: c.path || '',
        operation: c.operation || 'modify',
        unified_diff: '',
        _diffHunks: c.diffHunks || [],
        diffLines: [],
      }))
      const toolUseId = scopedToolUseId(item.call_id || item.id)
      if (CODEX_DEBUG) console.log('[codex-stream] apply_patch call', {
        itemId: item.id,
        callId: item.call_id,
        status: item.status,
        parsedFiles: _fileChanges.length,
        filePath,
      })
      upsertToolMessage(tab, onNewMessage, createToolMessage, toolUseId, (existing, isNew) => {
        return {
          ...(!isNew ? {} : {
            toolName: 'apply_patch',
            rawType: 'apply_patch',
            activityLabel: getActivityLabel('apply_patch'),
            toolUseId,
            expanded: true,
            newContent: '',
            diffLines: [],
            filePath,
            _fileChanges,
          }),
          ...(isNew ? {} : { filePath, _fileChanges }),
          status: normalizeToolStatus(item.status, isFinal),
          text: JSON.stringify({ name: item.name, input: String(item.input || '').slice(0, 2000) }, null, 2),
        }
      }, trimMessagesOnStream)
      return
    }

    if (item.type === 'function_call') {
      const toolUseId = scopedToolUseId(item.call_id || item.id)
      if (!toolUseId) return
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

      const nextStatus = normalizeToolStatus(item.status, isFinal)
      const upsertedFnMsg = upsertToolMessage(tab, onNewMessage, createToolMessage, toolUseId, (existing, isNew) => ({
        ...(!isNew ? {} : {
          toolName: name,
          rawType: item.type || name,
          activityLabel: getActivityLabel(name),
          toolUseId,
          expanded: nextStatus === 'error' ? true : !isInlineCollapsibleTaskTool(name),
          ...previewState,
        }),
        ...(isNew ? {} : previewState),
        status: nextStatus,
        text: JSON.stringify(args, null, 2),
      }), trimMessagesOnStream)
      if (isTaskToolName(name)) {
        applyTaskToolEvent(tab, {
          toolName: name,
          toolUseId,
          input: args,
          output: item.aggregated_output || null,
          sourceMessageId: upsertedFnMsg?.id ?? null,
        })
      }
      return
    }

    const handler = ITEM_TOOL_HANDLERS[item.type]
    if (!handler) {
      // 始终输出未处理的 item 类型，方便排查"卡住"问题
      console.warn(`[codex-stream] unhandled item type: "${item.type}"`, { itemId: item.id, itemName: item.name, keys: Object.keys(item).join(',') })
      return
    }

    const toolName = typeof handler.toolName === 'function' ? handler.toolName(item) : handler.toolName

    const fileChangeCallUseId = item.type === 'file_change' ? scopedToolUseId(item.call_id) : ''
    const hasApplyPatchPreview = item.type === 'file_change' && fileChangeCallUseId && tab.messages.some(message => (
      message.role === 'tool'
      && message.toolUseId === fileChangeCallUseId
      && (message.toolName === 'apply_patch' || message.rawType === 'apply_patch')
    ))
    const toolUseId = item.type === 'file_change'
      ? (hasApplyPatchPreview ? fileChangeCallUseId : scopedToolUseId(item.id || item.call_id))
      : scopedToolUseId(item.call_id || item.id)
    const matchedExisting = typeof handler.findExistingMessage === 'function'
      ? handler.findExistingMessage(tab, item)
      : null

    if (matchedExisting) {
      const mergeProps = handler.mergeProps(item, matchedExisting)
      const status = handler.status(item, isFinal)
      // 非终态更新（如 P0 异步 diff preview 补发的 item.updated）不应把终端状态打回 running
      const finalStatus = (!isFinal && (matchedExisting.status === 'done' || matchedExisting.status === 'error'))
        ? matchedExisting.status
        : status
      Object.assign(matchedExisting, {
        ...mergeProps,
        rawType: matchedExisting.rawType || item.type || matchedExisting.toolName || toolName,
        activityLabel: matchedExisting.activityLabel || getActivityLabel(matchedExisting.toolName || toolName),
        status: finalStatus,
      })
      return
    }

    const upsertedHandlerMsg = upsertToolMessage(tab, onNewMessage, createToolMessage, toolUseId, (existing, isNew) => {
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

    // command_execution 完成时需要额外处理
    if (isFinal && handler.onFinal) {
      const msg = tab.messages.find(m => m.role === 'tool' && m.toolUseId === toolUseId)
      if (msg) {
        // 将 helper 函数临时挂到 msg 上供 onFinal 使用
        msg._messagesContext = tab.messages
        msg._inferToolFailureFromText = inferToolFailureFromText
        msg._isBashTool = isBashTool
        msg._isReadTool = isReadTool
        msg._isWriteTool = isWriteTool
        msg._isEditTool = isEditTool
        handler.onFinal(msg, item)
        delete msg._messagesContext
        delete msg._inferToolFailureFromText
        delete msg._isBashTool
        delete msg._isReadTool
        delete msg._isWriteTool
        delete msg._isEditTool
      }
    }
  }

  // T179 Phase 3: 节流 scrollBottom — nextTick 去重（对齐 ClaudeCode）
  const scrollPending = new Set()
  function throttledScroll(tabId) {
    if (scrollPending.has(tabId)) return
    scrollPending.add(tabId)
    nextTick(() => {
      scrollBottom(tabId)
      scrollPending.delete(tabId)
    })
  }

  // T179 Phase 3: 节流 saveHistory — 3s debounce（对齐 ClaudeCode）
  let historyTimer = null
  function throttledSave() {
    if (historyTimer) return
    historyTimer = setTimeout(() => {
      historyTimer = null
      saveHistory()
    }, 3000)
  }

  // 后台非当前查看会话的流式合并缓冲：在后台仅内存累积 delta，低频批次刷新或在切入/终态边界立即刷新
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
        agentMessageText: null,
        pendingItemUpdates: new Map(),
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
    if (tab) {
      if (entry.assistantChunks.length && entry.assistantMsgId !== null) {
        const delta = entry.assistantChunks.join('')
        entry.assistantChunks.length = 0
        const aMsg = tab.messages.find(m => m.id === entry.assistantMsgId)
        if (aMsg) {
          aMsg.text = (aMsg.text || '') + delta
          aMsg._textSource = 'assistant'
        }
      } else {
        entry.assistantChunks.length = 0
      }
      if (entry.agentMessageText !== null) {
        const cleaned = entry.agentMessageText
        entry.agentMessageText = null
        const aMsg = ensureAssistantMessage(tab, nextMsgId, onNewMessage, trimMessagesOnStream)
        if (aMsg._textSource !== 'assistant') {
          aMsg.text = cleaned
          aMsg._textSource = 'agent_message'
        }
      }
      if (entry.pendingItemUpdates.size > 0) {
        const updates = [...entry.pendingItemUpdates.values()]
        entry.pendingItemUpdates.clear()
        for (const upd of updates) {
          handleToolItem(tab, upd.item, false, upd.runId)
        }
      }
    } else {
      entry.assistantChunks.length = 0
      entry.agentMessageText = null
      entry.pendingItemUpdates.clear()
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

  function onAgentMessage({ sessionId: sid, msg }) {
    const stopMsg = perfStart('codex.onAgentMessage')
    try {
    // 打印最原始数据
    if (msg.type === 'item.started' || msg.type === 'item.updated' || msg.type === 'item.completed') {
      if (CODEX_DEBUG) console.log('[codex-stream] === RAW onAgentMessage ===',msg)
    }

    const match = findChatBySessionId({
      sessionId: sid,
      projects: projects?.value,
      tabs: tabs.value,
    })
    const tab = match?.tab
    if (!tab) return
    const inBackground = isBackgroundTab(tab)

    const isWorking = msg.type === 'assistant' || msg.type === 'item.started' || msg.type === 'item.updated'
    if (isWorking) {
      // beta.43 IDLE 唤醒：扫描重建/恢复物化的 IDLE tab（错过 turn 启动标记）收到
      // working 流消息即 run 存活，先置 _awaitingDone 让 markCodexStreamActivity
      // 守卫放行——与编排 user 注入分支同模式，防止侧栏 thinking 卡死不自愈。
      if (!tab.thinking && !tab._awaitingDone) tab._awaitingDone = true
      markCodexStreamActivity(tab, msg)
    }

    // 会话编排：来自指挥会话的程序化 user 消息（主进程 runCodexAgentQueryProgrammatic
    // 下发，带 _orchestrated 标记；codex CLI 事件流里不存在 type:'user'）。
    // 仅渲染"来自指挥的指令"文本气泡，与 claude 侧 useClaudeAgentStream 对齐。
    if (msg.type === 'user' && msg._orchestrated) {
      flushTabStream(tab)
      // 编排 turn 启动标记：物化/恢复的 chat 处于 IDLE 且无 _awaitingDone 时，
      // markCodexStreamActivity 的守卫会忽略后续流活动（手动路径由 sendMessage
      // 先做启动标记，编排路径此前无人做）——导致侧栏 thinking 不亮、输入锁
      // (isCodexTurnLocked) 与停止按钮全部失效。这里补上，使被编排会话的
      // 运行时状态与手动运行完全一致；turn 结束仍由 markCodexTerminalSeen /
      // onAgentDone 既有链路清理。
      if (!tab.thinking && !tab._awaitingDone) {
        tab._awaitingDone = true
        markCodexStreamActivity(tab, msg)
      }
      const content = msg.message?.content
      const text = Array.isArray(content)
        ? content.map(b => (b?.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('')
        : ''
      if (text.trim()) {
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

    if (msg.type === 'turn.completed' || msg.type === 'task_complete') {
      flushTabStream(tab)
      sweepRunningToolMessages(tab, 'done')
      attachPerTurnTokens(tab, msg._perTurnTokens, { replace: false })
      markCodexTerminalSeen(tab)
      if (!inBackground) throttledScroll(tab.id)
      saveHistory({ immediate: true })
      return
    }

    if (msg.type === 'assistant') {
      const content = msg.message?.content
      if (!Array.isArray(content)) return
      for (const block of content) {
        if (block.type === 'text' && block.text) {
          if (inBackground && tab.currentAssistantId !== null) {
            const entry = ensureBgEntry(tab)
            if (entry.assistantMsgId !== null && entry.assistantMsgId !== tab.currentAssistantId) {
              flushBgEntry(entry)
            }
            const nextEntry = ensureBgEntry(tab)
            nextEntry.assistantMsgId = tab.currentAssistantId
            nextEntry.assistantChunks.push(block.text)
            scheduleBgFlush(nextEntry)
          } else {
            appendAssistantText(tab, nextMsgId, onNewMessage, block.text, trimMessagesOnStream)
          }
        }
      }
      if (!inBackground) {
        throttledScroll(tab.id)
        throttledSave()
      }
      return
    }

    if (msg.type === 'item.started' || msg.type === 'item.updated' || msg.type === 'item.completed') {
      const item = msg.item
      if (!item) return
      const isFinal = msg.type === 'item.completed'
      if (item.type === 'file_change') {
        if (CODEX_DEBUG) console.log('[codex-stream] file_change received', {
          eventType: msg.type,
          itemId: item.id,
          status: item.status,
          changesCount: Array.isArray(item.changes) ? item.changes.length : 0,
          sessionId: sid,
        })
      }

      if (item.type === 'agent_message') {
        const raw = item.message || item.text || ''
        // Strip <thinking>...</thinking> blocks; these are internal progress,
        // not final assistant content. Empty after stripping → skip entirely.
        const cleaned = raw.replace(/<thinking>[\s\S]*?<\/thinking>/g, '').trim()
        if (!cleaned) {
          if (isFinal) {
            flushTabStream(tab)
            tab.currentAssistantId = null
          }
          return
        }
        if (inBackground && msg.type === 'item.updated' && tab.currentAssistantId !== null) {
          const entry = ensureBgEntry(tab)
          entry.agentMessageText = cleaned
          scheduleBgFlush(entry)
          return
        }
        flushTabStream(tab)
        const aMsg = ensureAssistantMessage(tab, nextMsgId, onNewMessage, trimMessagesOnStream)
        // agent_message may be the only visible text for a turn, but it is
        // secondary when the primary assistant stream has already produced text.
        if (aMsg._textSource !== 'assistant') {
          aMsg.text = cleaned
          aMsg._textSource = 'agent_message'
        }
        if (isFinal) tab.currentAssistantId = null
        if (!inBackground) {
          throttledScroll(tab.id)
          throttledSave()
        }
        return
      }

      if (
        inBackground
        && msg.type === 'item.updated'
        && (item.type === 'reasoning' || item.type === 'command_execution')
      ) {
        const rawId = item.call_id || item.id || item.type
        const key = `${msg._runId || ''}:${rawId}`
        const existingCard = tab.messages.some(m => m.role === 'tool' && m.toolUseId === key)
        if (existingCard) {
          const entry = ensureBgEntry(tab)
          entry.pendingItemUpdates.set(key, { item, runId: msg._runId || '' })
          scheduleBgFlush(entry)
          return
        }
      }

      flushTabStream(tab)
      tab.currentAssistantId = null
      handleToolItem(tab, item, isFinal, msg._runId || '')
      if (item.type === 'file_change') {
        const scopedItemIds = [item.id, item.call_id].filter(Boolean).map(rawId => (msg._runId ? `${msg._runId}:` : '') + rawId)
        const justUpserted = [...tab.messages].reverse().find(
          m => m.role === 'tool' && scopedItemIds.includes(m.toolUseId)
        )
        if (CODEX_DEBUG) console.log('[codex-stream] file_change rendered', {
          found: !!justUpserted,
          toolUseId: justUpserted?.toolUseId,
          status: justUpserted?.status,
          filePath: justUpserted?.filePath,
        })
      }

      if (!inBackground) {
        throttledScroll(tab.id)
        throttledSave()
      }
      return
    }

    if (msg.type === 'turn.failed') {
      flushTabStream(tab)
      markCodexTerminalErrorSeen(tab, msg.error || msg.message)
      sweepRunningToolMessages(tab, 'done')
      const errorText = msg.error?.message || msg.message || 'Turn 执行失败'
      pushMessage(tab, onNewMessage, { id: nextMsgId(), role: 'system', text: `⚠️ ${errorText}` })
      throttledScroll(tab.id)
      saveHistory({ immediate: true })
      return
    }

    if (msg.type === 'system') {
      flushTabStream(tab)
      if (msg.subtype === 'debug') {
        // 调试消息，仅 console 输出，不渲染到对话
        return
      }
      if (msg.subtype === 'abort') {
        // The provider may still be flushing stdout/transcript. Keep the send
        // lock until the main-process finalizer emits AGENT_DONE.
        markCodexAbortRequested(tab)
        sweepRunningToolMessages(tab, 'done')
        throttledScroll(tab.id)
        throttledSave()
        return
      }
      if (msg.subtype === 'error') {
        // Error rendering is not ownership release. Keep the send lock until
        // the main-process finalizer emits the authoritative AGENT_DONE.
        markCodexTerminalErrorSeen(tab, msg)
        sweepRunningToolMessages(tab, 'done')
        const content = msg.message?.content
        const text = Array.isArray(content)
          ? content.filter(b => b.type === 'text').map(b => b.text).join('\n')
          : String(msg.message || '')
        pushMessage(tab, onNewMessage, { id: nextMsgId(), role: 'system', text: `⚠️ ${text || '执行异常'}` })
        throttledScroll(tab.id)
        throttledSave()
        return
      }
      if (msg.subtype === 'compact_advisory') {
        const content = msg.message?.content
        const text = Array.isArray(content)
          ? content.filter(block => block?.type === 'text').map(block => block.text || '').join('\n').trim()
          : String(msg.message || msg.text || '').trim()
        recordCompactAdvisory(tab, text)
        throttledScroll(tab.id)
        throttledSave()
        return
      }
      if (msg.subtype === 'compact_started') {
        tab._compacting = true
        pushMessage(tab, onNewMessage, {
          id: nextMsgId(),
          role: 'system',
          text: 'CodeX 自动压缩中',
          compactTitle: 'CodeX 自动压缩中',
          compactSummary: '',
          expanded: false,
          _isCompact: true,
          _compacting: true,
        })
        throttledScroll(tab.id)
        throttledSave()
        return
      }
      if (msg.subtype === 'compact_summary') {
        tab._compacting = false
        const content = msg.message?.content
        const summary = Array.isArray(content)
          ? content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim()
          : String(msg.message || '').trim()
        tab._carryCompactSummary = summary
        const lastCompact = [...tab.messages].reverse().find(m => m._isCompact)
        if (lastCompact) {
          lastCompact.compactSummary = summary
          lastCompact._compacting = false
        } else {
          pushMessage(tab, onNewMessage, {
            id: nextMsgId(),
            role: 'system',
            text: '上下文已压缩',
            compactTitle: '上下文已压缩',
            compactSummary: summary,
            expanded: false,
            _isCompact: true,
          })
        }
        throttledScroll(tab.id)
        throttledSave()
        return
      }
      if (msg.subtype === 'compact_boundary') {
        tab._compacting = false
        const meta = msg.compact_metadata || {}
        const pre = Number(meta.pre_compact_tokens || meta.preCompactTokens || 0)
        const post = Number(meta.post_compact_tokens || meta.postCompactTokens || 0)
        const preK = pre > 0 ? Math.round(pre / 1000) : 0
        const postK = post > 0 ? Math.round(post / 1000) : 0
        const title = post > 0
          ? `上下文已压缩 ${preK}k → ${postK}k tokens`
          : '上下文已压缩'
        const lastCompact = [...tab.messages].reverse().find(m => m._isCompact)
        if (lastCompact) {
          lastCompact.text = title
          lastCompact.compactTitle = title
          lastCompact._compacting = false
        } else {
          pushMessage(tab, onNewMessage, {
            id: nextMsgId(),
            role: 'system',
            text: title,
            compactTitle: title,
            compactSummary: '',
            expanded: false,
            _isCompact: true,
          })
        }
        throttledScroll(tab.id)
        throttledSave()
        if (post > 0) onCompactBoundary(post)
        return
      }
      if (msg.subtype === 'slow_notice') {
        const text = msg.message?.content?.[0]?.text || 'Codex 响应较慢，请稍候…'
        pushMessage(tab, onNewMessage, { id: nextMsgId(), role: 'system', text })
        throttledScroll(tab.id)
        throttledSave()
        return
      }
      // startup_warning（codex ≥0.162 启动期配置/模型告警）已由主进程拦截，
      // 只记主进程日志、不再下发；此处不渲染，即使收到也静默忽略（落入下方兜底）。
      // 已知的 system subtype 已在上面处理，未知 subtype 仅打日志不渲染
      if (CODEX_DEBUG) {
        console.warn('[codex] onAgentMessage: unhandled system subtype:', msg.subtype, 'text preview:', String(msg.message).slice(0, 200))
      }
      return
    }

    if (msg.type === 'metrics' && msg.usage) {
      tab.lastMetrics = { ...tab.lastMetrics, ...msg.usage }
      throttledSave()
      return
    }

    // 未知 msg.type 兜底日志
    console.warn('[codex] onAgentMessage: unhandled msg.type:', msg.type, msg)
    } finally {
      stopMsg()
    }
  }

  function onAgentDone({ sessionId: sid, cliSessionId, filePath, reason = 'completed', detachResume = false }) {
    // 跨所有项目搜索 session（不仅是当前活跃项目，后台项目也需要处理）
    let tab = null
    let ownerProject = null
    if (projects) {
      for (const p of projects.value) {
        tab = (p.chats || []).find(c => c.sessionId === sid)
        if (tab) { ownerProject = p; break }
      }
    }
    if (!tab) {
      // 回退到当前活跃 tab 列表
      tab = tabs.value.find(t => t.sessionId === sid)
    }
    debugLog('agentDone', 'onAgentDone', { sid, tabFound: !!tab, ownerProj: ownerProject?.id || 'none', activeProj: getActiveProjectId?.() || 'none', panelActive: isPanelActive?.value ?? 'N/A', reason })
    if (!tab) return
    flushTabStream(tab)
    if (detachResume) {
      window.electronAPI.codexUnregisterCliSession?.(sid)
    } else if (cliSessionId) {
      window.electronAPI.codexRegisterCliSessions?.({ [sid]: cliSessionId })
    }
    if (filePath && CODEX_DEBUG) console.log('[CodexStream] onAgentDone → filePath:', filePath)
    const lastThinking = [...tab.messages].reverse().find(
      m => m.role === 'tool' && String(m.toolName || '').toLowerCase() === 'thinking' && m.status === 'running'
    )
    if (lastThinking) {
      lastThinking.status = 'done'
    }
    markCodexDone(tab, {
      cliSessionId: detachResume ? '' : cliSessionId,
      filePath: detachResume ? '' : filePath,
      reason,
    })
    // T182: agent 完成后精准更新 fileSize，替代等扫描
    if (filePath && !detachResume) {
      window.electronAPI.codexGetFileStat?.(filePath).then(stat => {
        if (!stat || !tab) return
        let changed = false
        if (tab.fileSize !== stat.size) {
          tab.fileSize = stat.size
          changed = true
        }
        if (stat.mtime && new Date(stat.mtime).getTime() > new Date(tab.updatedAt || 0).getTime()) {
          tab.updatedAt = stat.mtime
          changed = true
        }
        if (changed) saveHistory({ immediate: true, force: true })
      }).catch(() => {})
    }
    if (ownerProject && reason === 'completed') {
      // 视觉提醒（任务栏闪烁 + Tab 高亮）：仅后台/非活跃项目时
      const notified = shouldNotifyOnTaskDone({
        ownerProjectId: ownerProject.id,
        activeProjectId: getActiveProjectId?.(),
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
    trimMessages?.(tab)
    if (ownerProject?.chats) {
      sortChatsByRecencyInPlace(ownerProject.chats)
    }
    scrollBottom(tab.id)
    saveHistory()
  }

  return { onAgentMessage, onAgentDone, flushTabStream, flushAllStreams, dispose }
}
