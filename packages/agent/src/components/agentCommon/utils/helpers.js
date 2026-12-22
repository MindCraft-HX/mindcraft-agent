import { diffArrays } from 'diff'
import { stripSystemContextTags as stripSystemContextTagsShared } from '../../../../shared/systemContextTags.mjs'

export function normalizeDiffText(value) {
  if (value === null || value === undefined) return ''
  return String(value).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

function splitNormalizedLines(normText) {
  if (!normText) return []
  return normText.replace(/\n$/, '').split('\n')
}

function linearLineDiff(oldLines, newLines) {
  const blocks = []
  let oi = 0
  let ni = 0
  const LOOKAHEAD = 24
  while (oi < oldLines.length || ni < newLines.length) {
    if (oi >= oldLines.length) {
      blocks.push({ added: true, value: newLines.slice(ni) })
      break
    }
    if (ni >= newLines.length) {
      blocks.push({ removed: true, value: oldLines.slice(oi) })
      break
    }
    if (oldLines[oi] === newLines[ni]) {
      const start = oi
      while (oi < oldLines.length && ni < newLines.length && oldLines[oi] === newLines[ni]) {
        oi++
        ni++
      }
      blocks.push({ value: oldLines.slice(start, oi) })
      continue
    }
    let synced = false
    for (let look = 1; look <= LOOKAHEAD; look++) {
      if (ni + look < newLines.length && oldLines[oi] === newLines[ni + look]) {
        blocks.push({ added: true, value: newLines.slice(ni, ni + look) })
        ni += look
        synced = true
        break
      }
      if (oi + look < oldLines.length && newLines[ni] === oldLines[oi + look]) {
        blocks.push({ removed: true, value: oldLines.slice(oi, oi + look) })
        oi += look
        synced = true
        break
      }
      if (oi + look < oldLines.length && ni + look < newLines.length && oldLines[oi + look] === newLines[ni + look]) {
        blocks.push({ removed: true, value: oldLines.slice(oi, oi + look) })
        blocks.push({ added: true, value: newLines.slice(ni, ni + look) })
        oi += look
        ni += look
        synced = true
        break
      }
    }
    if (!synced) {
      blocks.push({ removed: true, value: [oldLines[oi++]] })
      blocks.push({ added: true, value: [newLines[ni++]] })
    }
  }
  return blocks
}

export function buildDiffLines(oldStr, newStr) {
  const oldNorm = normalizeDiffText(oldStr)
  const newNorm = normalizeDiffText(newStr)
  if (!oldNorm && !newNorm) return []
  const oldLines = splitNormalizedLines(oldNorm)
  const newLines = splitNormalizedLines(newNorm)
  if (oldLines.length === newLines.length && oldNorm.replace(/\n$/, '') === newNorm.replace(/\n$/, '')) {
    return []
  }
  const lines = []
  let oi = 0, ni = 0
  while (oi < oldLines.length || ni < newLines.length) {
    if (oi >= oldLines.length) { lines.push({ type: 'add', text: newLines[ni++] }); continue }
    if (ni >= newLines.length) { lines.push({ type: 'del', text: oldLines[oi++] }); continue }
    if (oldLines[oi] === newLines[ni]) {
      lines.push({ type: 'ctx', text: oldLines[oi++] }); ni++
    } else {
      let matched = false
      for (let look = 1; look <= 4; look++) {
        if (ni + look < newLines.length && oldLines[oi] === newLines[ni + look]) {
          for (let k = 0; k < look; k++) lines.push({ type: 'add', text: newLines[ni++] })
          matched = true; break
        }
        if (oi + look < oldLines.length && newLines[ni] === oldLines[oi + look]) {
          for (let k = 0; k < look; k++) lines.push({ type: 'del', text: oldLines[oi++] })
          matched = true; break
        }
      }
      if (!matched) {
        lines.push({ type: 'del', text: oldLines[oi++] })
        lines.push({ type: 'add', text: newLines[ni++] })
      }
    }
  }
  const hunks = []
  let i = 0
  while (i < lines.length) {
    const l = lines[i]
    if (l.type === 'ctx') { hunks.push({ type: 'ctx', text: l.text }); i++; continue }
    const hunk = { type: 'hunk', del: [], add: [] }
    while (i < lines.length && lines[i].type !== 'ctx') {
      if (lines[i].type === 'del') hunk.del.push(lines[i].text)
      else hunk.add.push(lines[i].text)
      i++
    }
    hunks.push(hunk)
  }
  return hunks
}

/**
 * Shared line-level diff builder used by split diff renderers.
 * - Normalizes CRLF/CR -> LF first so Windows disk files vs model LF payloads
 *   never produce spurious full-file red/green diffs.
 * - Strips O(N) common prefix/suffix lines before running Myers `diffArrays`,
 *   with `maxEditLength` + linear fallback so 1,500+ line files never stall UI.
 * - Collapses unchanged regions to `contextRadius` lines around changed hunks.
 */
export function buildDiffLinesEnhanced(oldStr, newStr, options = {}) {
  const oldNorm = normalizeDiffText(oldStr)
  const newNorm = normalizeDiffText(newStr)
  if (!oldNorm && !newNorm) return []

  const oldLines = splitNormalizedLines(oldNorm)
  const newLines = splitNormalizedLines(newNorm)
  if (!oldLines.length && !newLines.length) return []

  let prefixLen = 0
  const minLen = Math.min(oldLines.length, newLines.length)
  while (prefixLen < minLen && oldLines[prefixLen] === newLines[prefixLen]) {
    prefixLen++
  }
  if (prefixLen === oldLines.length && prefixLen === newLines.length) {
    return []
  }

  let suffixLen = 0
  const maxSuffix = minLen - prefixLen
  while (
    suffixLen < maxSuffix
    && oldLines[oldLines.length - 1 - suffixLen] === newLines[newLines.length - 1 - suffixLen]
  ) {
    suffixLen++
  }

  const oldMid = oldLines.slice(prefixLen, oldLines.length - suffixLen)
  const newMid = newLines.slice(prefixLen, newLines.length - suffixLen)
  const midTotal = oldMid.length + newMid.length
  const midChanges = midTotal === 0
    ? []
    : midTotal <= 2000
      ? diffArrays(oldMid, newMid)
      : (diffArrays(oldMid, newMid, { maxEditLength: 350 }) || linearLineDiff(oldMid, newMid))

  const contextRadius = Number.isFinite(options.contextRadius)
    ? Math.max(0, options.contextRadius)
    : (options.contextRadius === Infinity ? Infinity : 3)

  // Assemble raw segments: { type: 'ctx', lines } | { type: 'hunk', del, add }
  const segments = []
  if (prefixLen > 0) {
    const start = contextRadius === Infinity ? 0 : Math.max(0, prefixLen - contextRadius)
    if (start < prefixLen) {
      segments.push({ type: 'ctx', lines: oldLines.slice(start, prefixLen) })
    }
  }

  let delBuffer = []
  let addBuffer = []
  function flushHunk() {
    if (delBuffer.length || addBuffer.length) {
      segments.push({ type: 'hunk', del: delBuffer.slice(), add: addBuffer.slice() })
      delBuffer = []
      addBuffer = []
    }
  }

  for (const ch of midChanges) {
    if (ch.added) {
      addBuffer.push(...ch.value)
    } else if (ch.removed) {
      delBuffer.push(...ch.value)
    } else if (ch.value?.length) {
      flushHunk()
      if (contextRadius === Infinity || ch.value.length <= contextRadius * 2) {
        segments.push({ type: 'ctx', lines: ch.value })
      } else if (contextRadius > 0) {
        segments.push({
          type: 'ctx',
          lines: [
            ...ch.value.slice(0, contextRadius),
            ...ch.value.slice(ch.value.length - contextRadius),
          ],
        })
      }
    }
  }
  flushHunk()

  if (suffixLen > 0) {
    const suffixStart = oldLines.length - suffixLen
    const suffixEnd = contextRadius === Infinity
      ? oldLines.length
      : Math.min(oldLines.length, suffixStart + contextRadius)
    if (suffixStart < suffixEnd) {
      segments.push({ type: 'ctx', lines: oldLines.slice(suffixStart, suffixEnd) })
    }
  }

  const hunks = []
  for (const seg of segments) {
    if (seg.type === 'ctx') {
      for (const line of seg.lines) {
        hunks.push({ type: 'ctx', text: line })
      }
    } else {
      hunks.push({ type: 'hunk', del: seg.del, add: seg.add })
    }
  }

  return hunks
}

export function applyToolResult(messages, toolUseId, content, isErrorFlag, {
  inferToolFailureFromText, isBashTool, isReadTool, isWriteTool, isEditTool,
}) {
  if (!Array.isArray(messages) || !messages.length) return
  const t = toolUseId
    ? messages.find(m => m.role === 'tool' && m.toolUseId === toolUseId)
    : [...messages].reverse().find(m => m.role === 'tool' && m.status === 'running')
  if (!t) return

  const toolNameLower = String(t.toolName || '').toLowerCase()
  const isTaskTool = [
    'taskcreate', 'task_create',
    'taskupdate', 'task_update',
    'taskdelete', 'task_delete',
    'tasklist', 'task_list',
    'taskget', 'task_get',
    'todowrite', 'todo_write',
  ].includes(toolNameLower)

  let resultContent = ''
  if (isTaskTool && typeof content === 'object' && !Array.isArray(content)) {
    const tasksObj = content?.tool_use_result || content
    if (Array.isArray(tasksObj?.tasks)) resultContent = JSON.stringify({ tasks: tasksObj.tasks })
    else if (Array.isArray(content?.tasks)) resultContent = JSON.stringify({ tasks: content.tasks })
  } else if (Array.isArray(content)) {
    resultContent = content.filter(b => b.type === 'text').map(b => b.text).join('\n')
  } else if (typeof content === 'string') {
    resultContent = content
  }

  const isDeclinedAskQuestion = ['askuserquestion', 'ask_user_question'].includes(toolNameLower) && t.askCancelled === true
  const failed = !isDeclinedAskQuestion && (isErrorFlag === true || inferToolFailureFromText(resultContent))
  t.status = isDeclinedAskQuestion ? 'denied' : (failed ? 'error' : 'done')
  t.toolError = failed ? resultContent : ''
  if (isBashTool(t.toolName)) { t.bashOutput = resultContent; t.expanded = true }
  else if (isReadTool(t.toolName)) { t.readContent = resultContent; t.expanded = false }
  else if (isWriteTool(t.toolName) || isEditTool(t.toolName)) { t.expanded = true }
  const isMcpOrOrchTool = toolNameLower.startsWith('mcp__')
    || toolNameLower.startsWith('orchestrate_')
    || toolNameLower === 'mcp_tool'
    || toolNameLower === 'call_mcp_tool'
  if ((isTaskTool || isMcpOrOrchTool) && resultContent) t.toolResultContent = resultContent
}

/**
 * 防御 Vue reactive Proxy 导致 Electron contextBridge 结构化克隆失败。
 *
 * 背景：Vue 3 reactive/ref 包裹的原始值（字符串、数组元素等）在某些 Electron
 * 版本（36.x）的 contextBridge 结构化克隆中可能失败，即使值的类型是标准 JSON。
 * 手动 JSON 序列化 + 反序列化可以剥离所有 Proxy，确保传给 IPC 的是纯对象。
 *
 * 用法：
 *   const clean = safeIpcPayload(raw, 'codexAgentQuery')
 *   await window.electronAPI.codexAgentQuery?.(clean)
 *
 * @param {object} obj  - 原始 payload（可能含 Vue reactive Proxy）
 * @param {string} label - 调用方标识，仅用于诊断日志
 * @returns {object} 纯 JSON 对象
 */
export function safeIpcPayload(obj, label = 'ipc') {
  const DIAG = Boolean(globalThis.__MCPF_DEBUG__?.ipcPayload) // 仅显式开启 __MCPF_DEBUG__.ipcPayload 时逐字段诊断
  try {
    if (DIAG) {
      for (const [key, value] of Object.entries(obj)) {
        try {
          JSON.stringify(value)
        } catch (fieldErr) {
          console.error(`[safeIpcPayload] ${label} — 字段 "${key}" 序列化失败:`, {
            type: typeof value,
            constructor: value?.constructor?.name,
            isProxy: typeof value === 'object' && value !== null && !!value?.__v_isRef,
            message: fieldErr?.message,
          })
        }
      }
    }
    return JSON.parse(JSON.stringify(obj))
  } catch (err) {
    console.error(`[safeIpcPayload] ${label} — 整体序列化失败，回退原始对象（可能导致 IPC 克隆错误）:`, {
      message: err?.message,
      keys: Object.keys(obj),
      types: Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, typeof v])),
    })
    return obj
  }
}

/**
 * 剥离 SDK 注入到用户消息中的系统上下文 XML 标签。
 *
 * SDK 在写入会话 JSONL 时，会在用户消息开头注入各类系统上下文块
 * （AGENTS.md 内容、环境信息、系统提醒等）。这些块使用 XML 标签包装。
 *
 * 采用标签命名模式匹配（snake_case / kebab-case / ALLCAPS），
 * 而非硬编码标签白名单，确保未来 SDK 新增标签类型时自动覆盖。
 *
 * 模式：
 *   Pass 1 — 含 _ 或 - 的命名标签（snake_case / kebab-case）:
 *     system-reminder, environment_context, task-notification, ide_*
 *   Pass 2 — 全大写长标签（≥5 字符）:
 *     INSTRUCTIONS
 *
 * 安全边界：不匹配标准 HTML 标签（div, span, code 等不含分隔符的短单词）。
 *
 * @param {string} text - 原始消息文本（可能含 SDK 系统上下文注入）
 * @returns {string} 剥离系统上下文后的文本
 */
export function stripSystemContextTags(text) {
  return stripSystemContextTagsShared(text)
}
