// Claude Code transcript → UI messages 归一化（从旧 claudeCode/index.vue 迁移）。
// 依赖通过 configureClaudeHistoryMessages 注入（nextMsgId / t / cwd / tool matchers / createToolMessage / markDangling）。
import { analyzeClaudeSessionIntegrity, markDanglingClaudeToolsInterrupted } from './sessionIntegrity.mjs'
import { isClaudeMetaUserEntry } from './internalPromptFilter.mjs'
import { stripSystemContextTags as stripSystemContextTagsShared } from '../../agentCommon/utils/helpers.js'
import { applyClaudeToolResult, getClaudeToolUseResult } from './claudeToolResult.mjs'

let fallbackMsgId = 0
const deps = {
  nextMsgId: () => ++fallbackMsgId,
  t: (key) => key,
  cwd: () => '',
  isWriteTool: (name) => ['Write','Edit','MultiEdit','NotebookEdit','write_file','edit_file'].includes(String(name || '')),
  isEditTool: (name) => ['Edit','MultiEdit','NotebookEdit','edit_file'].includes(String(name || '')),
  isBashTool: (name) => ['Bash','bash','shell','Execute'].includes(String(name || '')),
  isReadTool: (name) => ['Read','read_file'].includes(String(name || '')),
  inferToolFailureFromText: () => false,
  createToolMessage: (opts = {}) => ({
    id: deps.nextMsgId(),
    role: 'tool',
    toolName: opts.toolName || '',
    status: opts.status || 'running',
    expanded: Boolean(opts.expanded),
    toolUseId: opts.toolUseId ?? null,
    requestId: opts.requestId ?? null,
    sessionId: opts.sessionId ?? null,
    permDesc: opts.permDesc || '',
    filePath: opts.filePath || '',
    bashCmd: opts.bashCmd || '',
    bashCwd: opts.bashCwd || '',
    bashOutput: '',
    readContent: '',
    toolError: '',
    toolResultContent: '',
    text: opts.text || '',
    newContent: opts.newContent || '',
    diffLines: Array.isArray(opts.diffLines) ? opts.diffLines : [],
    _diffInput: opts._diffInput ?? null,
  }),
  stripSystemContextTags: (text) => stripSystemContextTagsShared(text),
  markDangling: (out, rawData) => markDanglingClaudeToolsInterrupted(out, analyzeClaudeSessionIntegrity(rawData), { nextId: () => deps.nextMsgId() }),
  applyToolResult: (messages, toolUseId, content, isErrorFlag, structuredResult) => applyClaudeToolResult(messages, toolUseId, content, isErrorFlag, {
    inferToolFailureFromText: (name, text) => deps.inferToolFailureFromText(name, text),
    isBashTool: (name) => deps.isBashTool(name),
    isReadTool: (name) => deps.isReadTool(name),
    isWriteTool: (name) => deps.isWriteTool(name),
    isEditTool: (name) => deps.isEditTool(name),
  }, structuredResult),
}

export function configureClaudeHistoryMessages(patch = {}) {
  if (patch && typeof patch === 'object') Object.assign(deps, patch)
}

function normalizeSessionTextContentToString(content) {
  if (Array.isArray(content)) return content.filter(b => b.type === 'text' && b.text).map(b => b.text).join('\n')
  if (typeof content === 'string') return content
  return ''
}

// 检测文本是否为 compact summary（SDK compact 后写入 session 文件的 user 消息）
function isCompactSummaryText(text) {
  if (!text || typeof text !== 'string') return false
  const s = text.trim()
  return /^This session is being continued from a previous conversation/i.test(s)
    || /^本会话从之前的对话延续/i.test(s)
    || (/Summary:/i.test(s) && /context|compact|conversation|对话|压缩|上下文/i.test(s) && s.length > 200)
}

// 从 compact summary 文本中提取摘要内容
function extractCompactSummary(text) {
  const s = String(text || '').trim()
  const match = /Summary:\s*\n([\s\S]*)$/i.exec(s)
  if (match) return match[1].trim()
  const lines = s.split('\n')
  if (lines.length > 2) return lines.slice(1).join('\n').trim()
  return s
}

// 开关：从用户消息文本中剥离 compact 上下文（compact 前缀 + 摘要），只保留真实用户输入
let STRIP_COMPACT_FROM_USER = true

// 从用户消息文本中提取真实用户输入（剥离 compact 摘要上下文）
// compact 后 SDK 可能在用户文本前注入源码、配置等系统上下文，导致 isCompactSummaryText 开头匹配失败
// 使用 lastIndexOf 搜索分隔符（用户输入在文本末尾，避免摘要内部误匹配）
function extractRealUserInput(text) {
  if (!text || typeof text !== 'string') return text
  const s = text.trim()
  if (!s) return text

  // 中文分隔符：用 lastIndexOf 取最后一个，确保取到的是用户输入而非摘要内部的引用
  const cnDelimiters = ['\n用户当前问题：', '用户当前问题：']
  for (const delim of cnDelimiters) {
    const idx = s.lastIndexOf(delim)
    if (idx !== -1) {
      const after = s.substring(idx + delim.length).trim()
      return after || '' // 分隔符后无内容 → 返回空
    }
  }

  // 英文分隔符：找最后一个匹配
  const enDelimiters = [
    /\nuser'?s?\s+current\s+(?:question|problem|task|message|query|input)[：:]/gi,
    /\ncurrent\s+user\s+(?:question|problem|task|message|query)[：:]/gi,
  ]
  for (const pat of enDelimiters) {
    let lastMatch = null; let m
    while ((m = pat.exec(s)) !== null) lastMatch = m
    if (lastMatch) {
      const after = s.substring(lastMatch.index + lastMatch[0].length).trim()
      return after || ''
    }
  }

  // 没找到分隔符但文本包含 compact 标记 → 整段不可靠，返回空
  const hasCompactMarker = /以下是上一会话压缩后的上下文摘要/.test(s)
    || /本会话从之前的对话延续/.test(s)
    || /^This session is being continued from a previous conversation/im.test(s)
  if (hasCompactMarker) return ''

  // 无 compact 标记，原样返回
  return text
}

// 对 user 消息的 joined text + userBlocks 应用 compact 剥离
// 返回清洗后的 { text, blocks }，调用方直接用返回值替换原来的 t/userBlocks
function applyCompactStripping(t, userBlocks) {
  if (!STRIP_COMPACT_FROM_USER || !t) return { text: t, blocks: userBlocks }
  const cleaned = extractRealUserInput(t)
  if (cleaned === t) return { text: t, blocks: userBlocks }
  // 文本被修改了，同步更新 blocks（保留图片/文件等非文本 block）
  const nonTextBlocks = (userBlocks || []).filter(b => b.type !== 'text')
  const blocks = cleaned
    ? [{ type: 'text', text: cleaned }, ...nonTextBlocks]
    : nonTextBlocks
  return { text: cleaned || '', blocks }
}

// 检测是否为 SDK 本地命令的内部包装消息（不应显示给用户）
function isLocalCommandWrapper(text) {
  if (!text || typeof text !== 'string') return false
  const s = text.trim()
  return s.startsWith('<local-command-caveat>')
    || s.startsWith('<command-name>')
    || s.startsWith('<local-command-stdout>')
    || s.startsWith('<local-command-stderr>')
}

// 从 local-command 标签中提取纯文本内容
function stripLocalCommandTags(text) {
  if (!text || typeof text !== 'string') return ''
  return text
    .replace(/<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/g, '$1')
    .replace(/<local-command-stderr>([\s\S]*?)<\/local-command-stderr>/g, '$1')
    .replace(/<local-command-caveat>[\s\S]*?<\/local-command-caveat>/g, '')
    .replace(/<command-name>[\s\S]*?<\/command-name>/g, '')
    .replace(/<command-message>[\s\S]*?<\/command-message>/g, '')
    .replace(/<command-args>[\s\S]*?<\/command-args>/g, '')
    .trim()
}


// Phase 4：此函数公式与 tokenMetrics/normalizer.normalizeClaudeUsage 完全一致。
// 由于历史恢复在 renderer 进程中运行，无法直接 require Node.js 模块，
// 此处保持内联公式。若修改 native/third-party 判断逻辑，须同步更新 normalizer。
function readClaudeCompactBoundaryTokens(entry = {}) {
  const meta = entry?.compactMetadata || entry?.compact_metadata || {}
  return {
    pre: Number(meta.preTokens ?? meta.pre_tokens ?? 0),
    post: Number(meta.postTokens ?? meta.post_tokens ?? 0),
  }
}

function attachClaudeHistoryTurnTokens(messages, entry) {
  const turnTokens = entry?._turnTokens
  if (!turnTokens) return
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message?.role !== 'assistant') continue
    message._turnTokens = turnTokens
    return
  }
}

function normalizeSessionEventsToUiMessages(rawData, { recoverDanglingTools = false } = {}) {
  const out = []
  let currentAssistantId = null

  function splitBracketMetaLines(text) {
    const s = String(text || '').replace(/\r\n/g, '\n')
    const lines = s.split('\n')
    const meta = []
    const keep = []
    for (const line of lines) {
      const t = line.trim()
      const isBracket = /^\[[^\]]+\]$/.test(t)
      const looksMeta = /request|interrupted|cancel|aborted|tool/i.test(t)
      if (isBracket && looksMeta) meta.push(t)
      else keep.push(line)
    }
    return { text: keep.join('\n').trim(), meta }
  }

  for (const entry of Array.isArray(rawData) ? rawData : []) {
    if (!entry) continue
    // 兼容部分 session 文件使用 _source_type 而非 type
    const entryType = entry.type || entry._source_type || ''

    // assistant：拆 content blocks，生成 assistant 文本 + tool 卡片 + specialItems(thinking/ide_*)
    if (entryType === 'assistant') {
      const content = entry.message?.content
      // 兼容 content 为字符串的情况
      if (typeof content === 'string') {
        const { text: t, meta } = splitBracketMetaLines(content)
        for (const m of meta) out.push({ id: deps.nextMsgId(), role: 'system', text: m })
        if (t) out.push({ id: deps.nextMsgId(), role: 'assistant', text: t, specialItems: [] })
        if (t) attachClaudeHistoryTurnTokens(out, entry)
        continue
      }
      if (!Array.isArray(content)) continue

      for (const block of content) {
        if (!block) continue

        if (block.type === 'text' && block.text) {
          const { text: cleaned, meta } = splitBracketMetaLines(block.text)
          for (const m of meta) out.push({ id: deps.nextMsgId(), role: 'system', text: m })
          if (!cleaned) continue
          if (currentAssistantId === null) {
            currentAssistantId = deps.nextMsgId()
            out.push({ id: currentAssistantId, role: 'assistant', text: cleaned, specialItems: [] })
          } else {
            const m = out.find(m => m.id === currentAssistantId)
            if (m) m.text = (m.text || '') + cleaned
          }
        }
        else if (block.type === 'tool_use') {
          currentAssistantId = null
          const input = block.input || {}
          const name = block.name
          const nameLower = (name || '').toLowerCase()
          const filePath = input.path || input.file_path || input.filename || ''
          const isBash = nameLower === 'bash' || nameLower === 'execute' || nameLower === 'run_command'
          const isAskQ = nameLower === 'askquestion' || nameLower === 'ask_user_question'
          const bashCmd = isBash ? (input.command || input.cmd || '') : ''
          const defaultExpanded = deps.isWriteTool(name) || deps.isEditTool(name) || isBash || isAskQ
          out.push(deps.createToolMessage({
            toolName: name,
            status: 'running',
            toolUseId: block.id,
            filePath,
            bashCmd,
            bashCwd: isBash ? (deps.cwd()) : '',
            text: JSON.stringify(input, null, 2),
            expanded: defaultExpanded,
            newContent: input.content || input.new_content || input.file_content || input.new_string || '',
            _diffInput: (deps.isEditTool(name) || deps.isWriteTool(name)) ? {
              oldStr: input.old_string || input.old_str || input.old_content || '',
              newStr: deps.isWriteTool(name) && input._oldContent ? (input.content || input.new_content || '') : (input.new_string || input.new_str || input.new_content || ''),
            } : null,
          }))
        }
        else {
          // 统一：将 thinking / ide_* / 其他特殊块也拆成 tool 卡片，避免刷新回显走 SpecialContentCard
          currentAssistantId = null
          const tname = block.type || 'special'
          // thinking 默认折叠，其他 block 保留原展开状态
          const expanded = tname === 'thinking' ? false : (block.expanded !== false)
          let rawText = ''
          try { rawText = JSON.stringify(block, null, 2) } catch (_) { rawText = String(block) }
          out.push(deps.createToolMessage({
            toolName: tname,
            status: 'done',
            expanded,
            text: rawText,
          }))
        }
      }
      attachClaudeHistoryTurnTokens(out, entry)
      continue
    }

    // tool_result：更新最近的 tool message（同实时逻辑）
    if (entryType === 'tool_result') {
      deps.applyToolResult(out, entry.tool_use_id, entry.content, entry.is_error === true, getClaudeToolUseResult(entry, entry))
      continue
    }

    // queue-operation：CLI session 常见的”用户发起操作/提问”记录，映射成 user 文本
    if (entryType === 'queue-operation') {
      currentAssistantId = null
      const text = typeof entry.content === 'string' ? entry.content : ''
      if (text && text.trim()) {
        const { text: t, meta } = splitBracketMetaLines(text)
        for (const m of meta) out.push({ id: deps.nextMsgId(), role: 'system', text: m })
        if (!t) continue
        out.push({
          id: deps.nextMsgId(),
          role: 'user',
          text: t,
          content: [{ type: 'text', text: t }],
          specialItems: [],
        })
      }
      continue
    }

    // user：主要关心 tool_result blocks（session 文件里可能包在 user.message.content）
    if (entryType === 'user') {
      if (isClaudeMetaUserEntry(entry)) {
        continue
      }
      currentAssistantId = null
      const content = entry.message?.content
      // 跳过 SDK 内部的 command 标签消息（/compact 等本地命令的 caveat/command 包装）
      const rawContentStr = typeof content === 'string' ? content : (typeof entry.content === 'string' ? entry.content : '')
      if (rawContentStr && isLocalCommandWrapper(rawContentStr)) {
        continue
      }
      // 跳过中断提示消息
      if (rawContentStr && rawContentStr.trim() === '[Request interrupted by user]') {
        continue
      }
      // 跳过纯系统上下文消息（整条消息只有 <ide_* / <system-reminder / <environment_context 等标签，没有真实用户输入）
      if (Array.isArray(content)) {
        const hasRealText = content.some(b => {
          if (b?.type !== 'text' || !b.text) return false
          const stripped = deps.stripSystemContextTags(b.text).trim()
          if (!stripped) return false
          if (stripped.startsWith('<system-reminder') || stripped.startsWith('<environment_context') || stripped.startsWith('<ide_')) return false
          return stripped !== '[Request interrupted by user]'
        })
        const hasNonText = content.some(b => b?.type === 'tool_result' || b?.type === 'image' || b?.type === 'file')
        if (!hasRealText && !hasNonText) continue
      }
      // 常见：user.message.content 为 blocks（含 text / tool_result）
      if (Array.isArray(content)) {
        const texts = []
        const userBlocks = []
        for (const block of content) {
          if (!block) continue
          if (block.type === 'text' && block.text) {
            const stripped = deps.stripSystemContextTags(block.text)
            const { text: cleaned, meta } = splitBracketMetaLines(stripped)
            for (const m of meta) out.push({ id: deps.nextMsgId(), role: 'system', text: m })
            if (cleaned) {
              texts.push(cleaned)
              userBlocks.push({ type: 'text', text: cleaned })
            }
          }
          else if (block.type === 'image' && block.source) {
            userBlocks.push({ type: 'image', source: block.source })
          }
          else if (block.type === 'file' && block.source) {
            userBlocks.push({ type: 'file', source: block.source })
          }
          else if (block.type === 'tool_result') {
            deps.applyToolResult(out, block.tool_use_id || block.toolUseId, block.content, block.is_error === true, getClaudeToolUseResult(entry, block))
          }
        }
        const rawText = texts.join('').trim()
        const { text: t, blocks: displayBlocks } = applyCompactStripping(rawText, userBlocks)
        // 检测 compact summary：SDK compact 后写入的 user 消息
        if (t && isCompactSummaryText(t)) {
          const summary = extractCompactSummary(t)
          out.push({ id: deps.nextMsgId(), role: 'system', text: deps.t('agent.contextCompacted'), compactTitle: deps.t('agent.contextCompacted'), compactSummary: summary, expanded: false, _isCompact: true })
        } else if (t || displayBlocks.length) {
          out.push({
            id: deps.nextMsgId(),
            role: 'user',
            text: t,
            content: displayBlocks.length ? displayBlocks : [{ type: 'text', text: t }],
            specialItems: [],
          })
        }
        continue
      }
      // 兼容：content/entry.content 直接是字符串
      const text = normalizeSessionTextContentToString(content) || (typeof entry.content === 'string' ? entry.content : '')
      const textStripped = deps.stripSystemContextTags(text)
      if (textStripped && textStripped.trim()) {
        const { text: rawT, meta } = splitBracketMetaLines(textStripped)
        for (const m of meta) out.push({ id: deps.nextMsgId(), role: 'system', text: m })
        if (!rawT) continue
        const t = STRIP_COMPACT_FROM_USER ? extractRealUserInput(rawT) : rawT
        if (!t) continue // compact 上下文但无用户输入 → 跳过
        // 检测 compact summary
        if (isCompactSummaryText(t)) {
          const summary = extractCompactSummary(t)
          out.push({ id: deps.nextMsgId(), role: 'system', text: deps.t('agent.contextCompacted'), compactTitle: deps.t('agent.contextCompacted'), compactSummary: summary, expanded: false, _isCompact: true })
        } else {
          out.push({
            id: deps.nextMsgId(),
            role: 'user',
            text: t,
            content: [{ type: 'text', text: t }],
            specialItems: [],
          })
        }
      }
      continue
    }

    // system：尽量保留文本，避免回显缺失关键提示
    if (entryType === 'system') {
      const subtype = entry.subtype || ''
      if (subtype === 'init') continue

      // local_command：提取标签内文本，跳过无意义的包装
      if (subtype === 'local_command' || subtype === 'local_command_output') {
        const raw = (typeof entry.content === 'string' ? entry.content : normalizeSessionTextContentToString(entry.message?.content) || '').trim()
        if (!raw) continue
        const extracted = stripLocalCommandTags(raw)
        if (!extracted) continue
        const summaryMatch = /\nSummary:\s*\n([\s\S]*)$/i.exec(extracted)
        if (summaryMatch) {
          const summary = summaryMatch[1].trim()
          const compactTitle = extracted.split('\n')[0]?.trim() || 'Compacted chat'
          out.push({ id: deps.nextMsgId(), role: 'system', text: compactTitle, compactTitle, compactSummary: summary, expanded: false, _isCompact: true })
        } else {
          out.push({ id: deps.nextMsgId(), role: 'system', text: extracted })
        }
        continue
      }
      if (subtype === 'compact_boundary') {
        const { pre, post } = readClaudeCompactBoundaryTokens(entry)
        const saved = pre > 0 && post > 0 ? Math.max(0, pre - post) : 0
        const compactTitle = pre > 0 && post > 0
          ? deps.t('agent.compactTokens', { pre, post, saved })
          : deps.t('agent.contextCompacted')
        out.push({ id: deps.nextMsgId(), role: 'system', text: compactTitle, compactTitle, compactSummary: '', expanded: false, _isCompact: true })
        continue
      }
      if (subtype === 'compact_summary') {
        const raw = normalizeSessionTextContentToString(entry.message?.content) || entry.content || entry.compact_summary || ''
        const summary = raw.replace(/^压缩摘要：\n?/i, '').trim()
        if (summary) {
          const last = out[out.length - 1]
          if (last?._isCompact && !last.compactSummary) {
            last.compactSummary = summary
          } else {
            out.push({ id: deps.nextMsgId(), role: 'system', text: deps.t('agent.contextCompacted'), compactTitle: deps.t('agent.contextCompacted'), compactSummary: summary, expanded: false, _isCompact: true })
          }
        }
        continue
      }

      const text = normalizeSessionTextContentToString(entry.message?.content) || (typeof entry.content === 'string' ? entry.content : '')
      const textStripped = deps.stripSystemContextTags(text)
      if (textStripped && textStripped.trim()) out.push({ id: deps.nextMsgId(), role: 'system', text: textStripped.trim() })
      continue
    }
  }

  if (recoverDanglingTools) {
    markDanglingClaudeToolsInterrupted(out, analyzeClaudeSessionIntegrity(rawData), { nextId: () => deps.nextMsgId() })
  }
  return out
}

// 扁平 session：{ role, content:[...], _source_type } —— 将 tool_use / tool_result 也拆成与实时流一致的 UI 消息
function normalizeFlatSessionMessagesToUiMessages(rawData, { recoverDanglingTools = false } = {}) {
  const out = []
  let currentAssistantId = null

  function splitBracketMetaLines(text) {
    const s = String(text || '').replace(/\r\n/g, '\n')
    const lines = s.split('\n')
    const meta = []
    const keep = []
    for (const line of lines) {
      const t = line.trim()
      const isBracket = /^\[[^\]]+\]$/.test(t)
      const looksMeta = /request|interrupted|cancel|aborted|tool/i.test(t)
      if (isBracket && looksMeta) meta.push(t)
      else keep.push(line)
    }
    return { text: keep.join('\n').trim(), meta }
  }

  for (const entry of Array.isArray(rawData) ? rawData : []) {
    if (!entry) continue
    const role = entry.role || (entry._source_type || entry.type)

    // assistant：把 text 拼到 assistant bubble，把 tool_use 拆成 tool message，把其他块留给 SpecialContentCard
    if (role === 'assistant') {
      // 每遇到新的 assistant entry 先重置，避免跨轮对话的气泡合并
      currentAssistantId = null
      const content = entry.content
      if (!Array.isArray(content)) {
        const raw = typeof entry.content === 'string' ? entry.content : ''
        const { text, meta } = splitBracketMetaLines(raw)
        for (const m of meta) out.push({ id: deps.nextMsgId(), role: 'system', text: m })
        if (text) out.push({ id: deps.nextMsgId(), role: 'assistant', text, specialItems: [] })
        if (text) attachClaudeHistoryTurnTokens(out, entry)
        continue
      }

      for (const block of content) {
        if (!block) continue
        if (block.type === 'text' && block.text) {
          const { text: cleaned, meta } = splitBracketMetaLines(block.text)
          for (const m of meta) out.push({ id: deps.nextMsgId(), role: 'system', text: m })
          if (!cleaned) continue
          if (currentAssistantId === null) {
            currentAssistantId = deps.nextMsgId()
            out.push({ id: currentAssistantId, role: 'assistant', text: cleaned, specialItems: [] })
          } else {
            const m = out.find(m => m.id === currentAssistantId)
            if (m) m.text = (m.text || '') + cleaned
          }
        }
        else if (block.type === 'tool_use') {
          currentAssistantId = null
          const input = block.input || {}
          const name = block.name || block.tool_name || ''
          const nameLower = (name || '').toLowerCase()
          const filePath = input.path || input.file_path || input.filename || ''
          const isBash = nameLower === 'bash' || nameLower === 'execute' || nameLower === 'run_command'
          const isAskQ = nameLower === 'askquestion' || nameLower === 'ask_user_question'
          const bashCmd = isBash ? (input.command || input.cmd || '') : ''
          const defaultExpanded = deps.isWriteTool(name) || deps.isEditTool(name) || isBash || isAskQ
          out.push(deps.createToolMessage({
            toolName: name,
            status: 'running',
            toolUseId: block.id || block.toolUseId || null,
            filePath,
            bashCmd,
            bashCwd: isBash ? (deps.cwd()) : '',
            text: JSON.stringify(input, null, 2),
            expanded: defaultExpanded,
            newContent: input.content || input.new_content || input.file_content || input.new_string || '',
            _diffInput: (deps.isEditTool(name) || deps.isWriteTool(name)) ? {
              oldStr: input.old_string || input.old_str || input.old_content || '',
              newStr: deps.isWriteTool(name) && input._oldContent ? (input.content || input.new_content || '') : (input.new_string || input.new_str || input.new_content || ''),
            } : null,
          }))
        }
        else {
          // 统一：扁平 session 中的 thinking / ide_* / 其他特殊块也拆成 tool 卡片
          currentAssistantId = null
          const tname = block.type || 'special'
          // thinking 默认折叠，其他 block 保留原展开状态
          const expanded = tname === 'thinking' ? false : (block.expanded !== false)
          let rawText = ''
          try { rawText = JSON.stringify(block, null, 2) } catch (_) { rawText = String(block) }
          out.push(deps.createToolMessage({
            toolName: tname,
            status: 'done',
            expanded,
            text: rawText,
          }))
        }
      }
      attachClaudeHistoryTurnTokens(out, entry)
      continue
    }

    // user：把 text/image/file 组装成 content blocks（保持与实时发送一致）
    if (role === 'user') {
      if (isClaudeMetaUserEntry(entry)) {
        continue
      }
      currentAssistantId = null
      const content = entry.content
      // 跳过 SDK 内部的 command 标签消息（/compact 等本地命令的 caveat/command 包装）
      if (typeof content === 'string' && isLocalCommandWrapper(content)) {
        continue
      }
      // 跳过纯系统上下文消息（整条消息只有 <ide_* / <system-reminder / <environment_context 等标签，没有真实用户输入）
      if (Array.isArray(content)) {
        const hasRealText = content.some(b => {
          if (b?.type !== 'text' || !b.text) return false
          const stripped = deps.stripSystemContextTags(b.text).trim()
          if (!stripped) return false
          if (stripped.startsWith('<system-reminder') || stripped.startsWith('<environment_context') || stripped.startsWith('<ide_')) return false
          return stripped !== '[Request interrupted by user]'
        })
        const hasNonText = content.some(b => b?.type === 'tool_result' || b?.type === 'image' || b?.type === 'file')
        if (!hasRealText && !hasNonText) continue
      }
      if (Array.isArray(content)) {
        const texts = []
        const userBlocks = []
        for (const block of content) {
          if (!block) continue
          if (block.type === 'text' && block.text) {
            const stripped = deps.stripSystemContextTags(block.text)
            const { text: cleaned, meta } = splitBracketMetaLines(stripped)
            for (const m of meta) out.push({ id: deps.nextMsgId(), role: 'system', text: m })
            if (cleaned) { texts.push(cleaned); userBlocks.push({ type: 'text', text: cleaned }) }
          }
          else if (block.type === 'image' && block.source) userBlocks.push({ type: 'image', source: block.source })
          else if (block.type === 'file' && block.source) userBlocks.push({ type: 'file', source: block.source })
          else if (block.type === 'tool_result') {
            deps.applyToolResult(out, block.tool_use_id || block.toolUseId, block.content, block.is_error === true, getClaudeToolUseResult(entry, block))
          }
        }
        const rawText = texts.join('').trim()
        const { text: t, blocks: displayBlocks } = applyCompactStripping(rawText, userBlocks)
        if (t && isCompactSummaryText(t)) {
          const summary = extractCompactSummary(t)
          out.push({ id: deps.nextMsgId(), role: 'system', text: deps.t('agent.contextCompacted'), compactTitle: deps.t('agent.contextCompacted'), compactSummary: summary, expanded: false, _isCompact: true })
        } else if (t || displayBlocks.length) {
          out.push({ id: deps.nextMsgId(), role: 'user', text: t, content: displayBlocks.length ? displayBlocks : [{ type: 'text', text: t }], specialItems: [] })
        }
        continue
      }

      const raw = typeof content === 'string' ? content : (typeof entry.text === 'string' ? entry.text : '')
      // 跳过纯系统上下文字符串（stripSystemContextTags 移除系统标签后再判断）
      const rawStripped = deps.stripSystemContextTags(raw)
      if (rawStripped && rawStripped.trim()) {
        const rawTrim = rawStripped.trim()
        if (rawTrim === '[Request interrupted by user]') continue
        const { text: rawT, meta } = splitBracketMetaLines(rawStripped)
        for (const m of meta) out.push({ id: deps.nextMsgId(), role: 'system', text: m })
        if (!rawT) continue
        const t = STRIP_COMPACT_FROM_USER ? extractRealUserInput(rawT) : rawT
        if (!t) continue
        if (t && isCompactSummaryText(t)) {
          const summary = extractCompactSummary(t)
          out.push({ id: deps.nextMsgId(), role: 'system', text: deps.t('agent.contextCompacted'), compactTitle: deps.t('agent.contextCompacted'), compactSummary: summary, expanded: false, _isCompact: true })
        } else if (t) {
          out.push({ id: deps.nextMsgId(), role: 'user', text: t, content: [{ type: 'text', text: t }], specialItems: [] })
        }
      }
      continue
    }

    // tool_result：顶层出现时也尝试更新最近 tool message
    if ((entry._source_type || entry.type) === 'tool_result') {
      deps.applyToolResult(out, entry.tool_use_id || entry.toolUseId, entry.content, entry.is_error === true, getClaudeToolUseResult(entry, entry))
      continue
    }

    // system：尽量保留
    if (role === 'system') {
      const subtype = entry.subtype || ''
      if (subtype === 'init') continue

      // local_command：提取标签内文本，跳过无意义的包装
      if (subtype === 'local_command' || subtype === 'local_command_output') {
        const raw = (typeof entry.content === 'string' ? entry.content : normalizeSessionTextContentToString(entry.message?.content) || '').trim()
        if (!raw) continue
        const extracted = stripLocalCommandTags(raw)
        if (!extracted) continue
        const summaryMatch = /\nSummary:\s*\n([\s\S]*)$/i.exec(extracted)
        if (summaryMatch) {
          const summary = summaryMatch[1].trim()
          const compactTitle = extracted.split('\n')[0]?.trim() || 'Compacted chat'
          out.push({ id: deps.nextMsgId(), role: 'system', text: compactTitle, compactTitle, compactSummary: summary, expanded: false, _isCompact: true })
        } else {
          out.push({ id: deps.nextMsgId(), role: 'system', text: extracted })
        }
        continue
      }
      if (subtype === 'compact_boundary') {
        const { pre, post } = readClaudeCompactBoundaryTokens(entry)
        const saved = pre > 0 && post > 0 ? Math.max(0, pre - post) : 0
        const compactTitle = pre > 0 && post > 0
          ? deps.t('agent.compactTokens', { pre, post, saved })
          : deps.t('agent.contextCompacted')
        out.push({ id: deps.nextMsgId(), role: 'system', text: compactTitle, compactTitle, compactSummary: '', expanded: false, _isCompact: true })
        continue
      }
      if (subtype === 'compact_summary') {
        const raw = normalizeSessionTextContentToString(entry.message?.content) || (typeof entry.content === 'string' ? entry.content : '') || entry.compact_summary || ''
        const summary = raw.replace(/^压缩摘要：\n?/i, '').trim()
        if (summary) {
          const last = out[out.length - 1]
          if (last?._isCompact && !last.compactSummary) {
            last.compactSummary = summary
          } else {
            out.push({ id: deps.nextMsgId(), role: 'system', text: deps.t('agent.contextCompacted'), compactTitle: deps.t('agent.contextCompacted'), compactSummary: summary, expanded: false, _isCompact: true })
          }
        }
        continue
      }

      const text = typeof entry.content === 'string' ? entry.content : normalizeSessionTextContentToString(entry.message?.content)
      const textStripped = deps.stripSystemContextTags(text)
      if (textStripped && textStripped.trim()) out.push({ id: deps.nextMsgId(), role: 'system', text: textStripped.trim() })
      continue
    }
  }

  if (recoverDanglingTools) {
    markDanglingClaudeToolsInterrupted(out, analyzeClaudeSessionIntegrity(rawData), { nextId: () => deps.nextMsgId() })
  }
  return out
}

export function detectFlatClaudeMessages(rawMessages = []) {
  return (Array.isArray(rawMessages) ? rawMessages : []).some(e =>
    e && (typeof e.role === 'string' || Array.isArray(e.content) || typeof e.content === 'string')
  )
}

/** 初始磁盘恢复：明确开启悬空工具恢复（dangling recovery）。 */
export function normalizeInitialClaudeDiskMessages(rawData = {}) {
  const looksLikeFlatMessages = detectFlatClaudeMessages(rawData.messages)
  const allMessages = looksLikeFlatMessages
    ? normalizeFlatSessionMessagesToUiMessages(rawData.messages, { recoverDanglingTools: true })
      .filter(msg => msg && (msg.role || msg.specialItems?.length > 0))
    : normalizeSessionEventsToUiMessages(rawData.messages, { recoverDanglingTools: true })
      .filter(msg => msg && (msg.role || msg.specialItems?.length > 0))
  return allMessages
}

/** 历史翻页：明确关闭悬空工具恢复。 */
export function normalizePagedClaudeDiskMessages(rawData = {}) {
  const looksLikeFlatMessages = detectFlatClaudeMessages(rawData.messages)
  const moreMessages = looksLikeFlatMessages
    ? normalizeFlatSessionMessagesToUiMessages(rawData.messages, { recoverDanglingTools: false })
      .filter(msg => msg && (msg.role || msg.specialItems?.length > 0))
    : normalizeSessionEventsToUiMessages(rawData.messages, { recoverDanglingTools: false })
      .filter(msg => msg && (msg.role || msg.specialItems?.length > 0))
  return moreMessages
}

/**
 * 公共壳 history.eventsToMessages 入口：opts = { nextMsgId, toolMatchers, cwd }。
 * 只做临时依赖覆盖；不支持 async。
 */
export function claudeEventsToMessages(rawEvents = [], opts = {}) {
  const prev = { nextMsgId: deps.nextMsgId, cwd: deps.cwd, isWriteTool: deps.isWriteTool, isEditTool: deps.isEditTool, isBashTool: deps.isBashTool, isReadTool: deps.isReadTool }
  if (typeof opts.nextMsgId === 'function') deps.nextMsgId = opts.nextMsgId
  if (opts.cwd != null) deps.cwd = () => opts.cwd
  const m = opts.toolMatchers || {}
  if (typeof m.isWriteTool === 'function') deps.isWriteTool = m.isWriteTool
  if (typeof m.isEditTool === 'function') deps.isEditTool = m.isEditTool
  if (typeof m.isBashTool === 'function') deps.isBashTool = m.isBashTool
  if (typeof m.isReadTool === 'function') deps.isReadTool = m.isReadTool
  try {
    return opts?.paged
      ? normalizePagedClaudeDiskMessages({ messages: rawEvents })
      : normalizeInitialClaudeDiskMessages({ messages: rawEvents })
  } finally {
    Object.assign(deps, prev)
  }
}

export {
  normalizeSessionTextContentToString,
  isCompactSummaryText,
  extractCompactSummary,
  extractRealUserInput,
  applyCompactStripping,
  isLocalCommandWrapper,
  stripLocalCommandTags,
  readClaudeCompactBoundaryTokens,
  attachClaudeHistoryTurnTokens,
  normalizeSessionEventsToUiMessages,
  normalizeFlatSessionMessagesToUiMessages,
}
