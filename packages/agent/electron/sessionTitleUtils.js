const fs = require('fs')
const { StringDecoder } = require('string_decoder')

// MindCraft 会话名标签：随用户消息落盘到官方 transcript（消息内容的一部分，
// 不写官方目录之外的任何文件）。标题提取最优先读它——"我们自己的会话名"
// （UI 显示名，含自动命名与用户重命名）成为一等元数据，改名下一轮即生效，
// registry 重建也不丢。见 docs/session-orchestration.md §4.1。
const MINDCRAFT_SESSION_NAME_RE = /<mindcraft_session_name>([\s\S]*?)<\/mindcraft_session_name>/gi

function sanitizeMindcraftSessionName(name) {
  return String(name || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 35)
}

function wrapMindcraftSessionName(name) {
  const clean = sanitizeMindcraftSessionName(name)
  return clean ? `<mindcraft_session_name>${clean}</mindcraft_session_name>\n\n` : ''
}

/** 取文本中最后一次出现的会话名（最新值，覆盖改名前的旧值） */
function extractMindcraftSessionName(text) {
  if (!text || typeof text !== 'string') return ''
  let found = ''
  let m
  const re = new RegExp(MINDCRAFT_SESSION_NAME_RE.source, 'gi')
  while ((m = re.exec(text)) !== null) {
    const value = String(m[1] || '').replace(/\s+/g, ' ').trim()
    if (value) found = value.slice(0, 35)
  }
  return found
}

function stripMindcraftSessionInstruction(text) {
  if (!text || typeof text !== 'string') return ''
  return String(text)
    .replace(/<mindcraft_session_instruction\b[^>]*>[\s\S]*?<\/mindcraft_session_instruction>/gi, '')
    .replace(/<mindcraft_session_attachment\b[^>]*>[\s\S]*?<\/mindcraft_session_attachment>/gi, '')
    .replace(/<mindcraft_session_name\b[^>]*>[\s\S]*?<\/mindcraft_session_name>/gi, '')
    .replace(/^\s*用户当前请求[:：]\s*/gim, '')
    .trim()
}

function safeParseJson(line) {
  if (!line || !line.trim()) return null
  try {
    return JSON.parse(line)
  } catch (_) {
    return null
  }
}

function readHeadLines(filePath, maxBytes = 64 * 1024) {
  try {
    const fd = fs.openSync(filePath, 'r')
    try {
      const stat = fs.fstatSync(fd)
      const size = Math.min(maxBytes, stat.size || 0)
      if (!size) return []
      const buffer = Buffer.alloc(size)
      fs.readSync(fd, buffer, 0, size, 0)
      return buffer.toString('utf8').split('\n')
    } finally {
      fs.closeSync(fd)
    }
  } catch (_) {
    return []
  }
}

function readTailLines(filePath, maxBytes = 64 * 1024) {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.size) return []
    const size = Math.min(maxBytes, stat.size)
    const start = Math.max(0, stat.size - size)
    const fd = fs.openSync(filePath, 'r')
    try {
      const buffer = Buffer.alloc(size)
      fs.readSync(fd, buffer, 0, size, start)
      const text = buffer.toString('utf8')
      const firstNewline = text.indexOf('\n')
      const chunk = firstNewline >= 0 ? text.slice(firstNewline + 1) : text
      return chunk.split('\n')
    } finally {
      fs.closeSync(fd)
    }
  } catch (_) {
    return []
  }
}

function clipTitle(value, maxLen = 35) {
  return String(value || '').trim().slice(0, maxLen)
}

function extractClaudeHeadCandidate(entry, ideFallbackRef) {
  if (!entry) return ''
  if (entry.type === 'queue-operation' && entry.content && !ideFallbackRef.value) {
    ideFallbackRef.value = clipTitle(entry.content)
  }
  if (entry.type !== 'user' || !entry.message) return ''
  const content = entry.message.content
  if (typeof content === 'string' && content.trim()) {
    return clipTitle(stripMindcraftSessionInstruction(content))
  }
  if (!Array.isArray(content)) return ''
  const nonIdeText = content
    .filter(c => c && c.type === 'text' && c.text && !String(c.text).trim().startsWith('<ide_'))
    .map(c => stripMindcraftSessionInstruction(String(c.text || '')))
    .filter(Boolean)
    .join('\n')
    .trim()
  if (nonIdeText) return clipTitle(nonIdeText)
  if (!ideFallbackRef.value) {
    const firstIde = content.find(c => c && c.type === 'text' && c.text && String(c.text).trim().startsWith('<ide_'))
    if (firstIde) ideFallbackRef.value = clipTitle(firstIde.text)
  }
  return ''
}

// Codex 原生 subagent 线程判别（见 docs/codex-subagent-vs-orchestration.md §2.1）：
// rollout 首行 session_meta 带 thread_source === 'subagent' 与 parent_thread_id。
// 这类线程由其父 CLI 进程管理（spawn_agent / send_input / resume_agent），
// MindCraft 把它们当普通会话会导致：侧栏兜底名撞车、编排目标污染、
// 认领后 resume 与父进程并发写同一 jsonl。originator 两种线程都是
// codex_exec，不能用于区分。
function isCodexSubagentThreadMeta(meta) {
  if (!meta || typeof meta !== 'object') return false
  if (meta.thread_source === 'subagent') return true
  if (meta.parent_thread_id) return true
  return false
}

// 逐块读到首行换行符或字节上限。session_meta 固定为 rollout 首行，但该行
// 内嵌 instructions 等大字段（2026-11 实测最长 ~22.8KB，本地 154 个 rollout
// 首行全部 >8KB）——固定小缓冲截断读取会让 JSON.parse 失败、meta 判别
// 静默失效（入库拒建 / claim 拒绝 / 存量清理 / 面板剪枝四个二级防御层
// 全部依赖本函数，测试 fixture 首行短暴露不了）。
function readFirstJsonLine(filePath, maxBytes = 1024 * 1024) {
  try {
    const fd = fs.openSync(filePath, 'r')
    try {
      const decoder = new StringDecoder('utf8')
      const chunk = Buffer.alloc(64 * 1024)
      let line = ''
      let bytesRead = 0
      for (;;) {
        const n = fs.readSync(fd, chunk, 0, chunk.length, null)
        if (n <= 0) return line
        bytesRead += n
        const text = decoder.write(chunk.subarray(0, n))
        const newlineAt = text.indexOf('\n')
        if (newlineAt >= 0) return line + text.slice(0, newlineAt)
        line += text
        if (bytesRead > maxBytes) return line
      }
    } finally {
      fs.closeSync(fd)
    }
  } catch (_) {
    return ''
  }
}

// 只读文件首行，解析 session_meta payload（Codex rollout 固定首行）。
// 文件缺失 / 首行损坏时返回 null（视为无法判定，调用方按非 subagent 处理）。
function readCodexSessionMetaFromFile(filePath) {
  if (!filePath || typeof filePath !== 'string') return null
  const row = safeParseJson(readFirstJsonLine(filePath))
  return row && row.type === 'session_meta' && row.payload ? row.payload : null
}

function isCodexSubagentThreadFile(filePath) {
  return isCodexSubagentThreadMeta(readCodexSessionMetaFromFile(filePath))
}

// Codex CLI 会在会话头部自动注入非用户输入的 message(user/developer) 行，
// 提取标题时必须滤掉，否则所有同项目会话的标题都会变成 AGENTS.md 开头。
// 实测注入格式（~/.codex/sessions rollout，2026-11 实测）：
//   "# AGENTS.md instructions for <path>"（纯文本开头标记）
//   <skills_instructions> / <user_instructions> / <environment_context> /
//   <turn_context> / <permissions>（XML 包装）
function isCodexInjectedUserContent(text) {
  const t = String(text || '').trim().toLowerCase()
  if (!t) return true
  if (t.startsWith('# agents.md instructions for')) return true
  if (t.startsWith('<skills_instructions')) return true
  if (t.startsWith('<user_instructions')) return true
  if (t.startsWith('<environment_context')) return true
  if (t.startsWith('<turn_context')) return true
  if (t.startsWith('<permissions')) return true
  return false
}

function extractCodexHeadCandidate(entry) {
  if (!entry) return { meta: null, firstUserText: '', lastAgentText: '', sessionName: '' }
  if (entry.type === 'session_meta' && entry.payload) return { meta: entry.payload, firstUserText: '', lastAgentText: '', sessionName: '' }
  // exec 模式（codex exec / 原生 spawn_agent）不落 event_msg user_message 行，
  // 用户与 assistant 内容全部以 response_item/message 行落盘——首条真实用户
  // 消息是会话标题的唯一语义来源（否则编排/侧栏只剩无语义兜底名，模型无法
  // 按用户口中的会话名匹配目标）。见 docs/codex-subagent-vs-orchestration.md §3.2。
  if (entry.type === 'response_item' && entry.payload?.type === 'message') {
    const role = entry.payload.role
    const content = Array.isArray(entry.payload.content) ? entry.payload.content : []
    const text = content.map(c => (c && typeof c.text === 'string') ? c.text : '').join('\n').trim()
    if (role === 'user') {
      // MindCraft 会话名标签在 strip 之前提取（strip 会剥掉标签）
      const sessionName = extractMindcraftSessionName(text)
      const stripped = stripMindcraftSessionInstruction(text)
      if (isCodexInjectedUserContent(stripped)) {
        return { meta: null, firstUserText: '', lastAgentText: '', sessionName }
      }
      return { meta: null, firstUserText: clipTitle(stripped), lastAgentText: '', sessionName }
    }
    if (role === 'assistant' && text) {
      return { meta: null, firstUserText: '', lastAgentText: clipTitle(text), sessionName: '' }
    }
    return { meta: null, firstUserText: '', lastAgentText: '', sessionName: '' }
  }
  if (entry.type === 'event_msg' && entry.payload?.type === 'user_message') {
    const raw = String(entry.payload.message || '')
    return { meta: null, firstUserText: stripMindcraftSessionInstruction(raw), lastAgentText: '', sessionName: extractMindcraftSessionName(raw) }
  }
  if (entry.type === 'event_msg' && entry.payload?.type === 'agent_message') {
    return { meta: null, firstUserText: '', lastAgentText: String(entry.payload.message || ''), sessionName: '' }
  }
  return { meta: null, firstUserText: '', lastAgentText: '', sessionName: '' }
}

function findCustomTitleInLines(lines) {
  for (const line of lines) {
    const entry = safeParseJson(line)
    if (entry && entry.type === 'custom-title' && entry.customTitle) {
      return clipTitle(entry.customTitle)
    }
  }
  return ''
}

function extractClaudeSessionTitle(filePath) {
  const ideFallbackRef = { value: '' }
  let headTitle = ''
  let sessionName = ''
  const headLines = readHeadLines(filePath)
  for (const line of headLines) {
    const entry = safeParseJson(line)
    if (!entry) continue
    if (entry.type === 'custom-title' && entry.customTitle) {
      return { title: clipTitle(entry.customTitle), isCustomTitle: true }
    }
    if (!headTitle) {
      headTitle = extractClaudeHeadCandidate(entry, ideFallbackRef)
    } else {
      extractClaudeHeadCandidate(entry, ideFallbackRef)
    }
    // MindCraft 会话名标签：取最新出现（用户改名后下一轮带新值）
    if (entry.type === 'user' && entry.message) {
      const content = entry.message.content
      const raw = typeof content === 'string'
        ? content
        : (Array.isArray(content) ? content.map(c => (c && typeof c.text === 'string') ? c.text : '').join('\n') : '')
      const value = extractMindcraftSessionName(raw)
      if (value) sessionName = value
    }
  }
  const tailLines = readTailLines(filePath)
  const customTitle = findCustomTitleInLines(tailLines)
  if (customTitle) return { title: customTitle, isCustomTitle: true }
  for (const line of tailLines) {
    const value = extractMindcraftSessionName(line)
    if (value) sessionName = value
  }
  return { title: sessionName || headTitle || ideFallbackRef.value || '', isCustomTitle: false }
}

function extractCodexSessionSummary(filePath, collectSessionTailRiskSummary) {
  let meta = null
  let model = ''
  let reasoningEffort = ''
  let firstUserText = ''
  let lastAgentText = ''
  let sessionName = ''
  let headCustomTitle = ''
  const headLines = readHeadLines(filePath, 80 * 1024)
  for (const line of headLines) {
    const row = safeParseJson(line)
    if (!row) continue
    if (row.type === 'custom-title' && row.customTitle && !headCustomTitle) headCustomTitle = clipTitle(row.customTitle)
    const parsed = extractCodexHeadCandidate(row)
    if (parsed.meta && !meta) meta = parsed.meta
    const payload = row.payload || {}
    if ((row.type === 'session_meta' || row.type === 'turn_context') && payload) {
      if (!model && payload.model) model = String(payload.model || '').trim()
      if (!reasoningEffort) {
        reasoningEffort = String(payload.model_reasoning_effort || payload.reasoning_effort || payload.reason_effort || '').trim()
      }
    }
    if (parsed.firstUserText && !firstUserText) firstUserText = parsed.firstUserText
    if (parsed.lastAgentText) lastAgentText = parsed.lastAgentText
    // 会话名标签取最新出现（用户改名后下一轮消息带新值，后者覆盖前者）
    if (parsed.sessionName) sessionName = parsed.sessionName
  }
  const tailLines = readTailLines(filePath)
  const customTitle = headCustomTitle || findCustomTitleInLines(tailLines)
  // 长会话改名发生在 tail（head 只有早期消息）——tail 再扫一次标签取最新
  for (const line of tailLines) {
    const value = extractMindcraftSessionName(line)
    if (value) sessionName = value
  }
  if (!meta?.id || !meta?.cwd) return null
  // Codex 原生 subagent 线程不作为独立会话暴露（主过滤点）：
  // 上游 listSessionsByCwd 对 null 直接 skip，扫描/入库/侧栏/编排一处全拦。
  if (isCodexSubagentThreadMeta(meta)) return null
  const stat = fs.statSync(filePath)
  return {
    id: meta.id,
    sessionId: meta.id,
    cliSessionId: meta.id,
    cwd: meta.cwd,
    // 标题优先级：CLI custom-title（codex /rename）> MindCraft 会话名标签
    // （"我们自己的会话名"，UI 显示名）> 首条真实用户消息 > 最后 assistant
    // 消息 > 兜底名（线程 ID 尾 8 位：UUIDv7 时间前缀必撞车，尾号与编排
    // 工具入参对齐）。
    name: customTitle || sessionName || firstUserText || lastAgentText || `session ${String(meta.id).slice(-8)}`,
    _isCustomTitle: Boolean(customTitle),
    createdAt: meta.timestamp || stat.birthtime?.toISOString?.() || stat.mtime.toISOString(),
    updatedAt: stat.mtime.toISOString(),
    fileSize: stat.size,
    filePath,
    model,
    reasoningEffort,
    historyLoadGuard: collectSessionTailRiskSummary(filePath),
  }
}

/**
 * 提取会话最后一条 assistant 回复摘要（编排完成推送用，beta.33）。
 * 从 transcript 尾部从后往前找：claude 为 type:'assistant' 的 message.content
 * text 项；codex 为 event_msg/agent_message 或 response_item/message(role:assistant)；
 * codebuddy 为 type:'message' role:'assistant'（Responses 风格 content[].text）。
 * 单行化 + 截断（推送消息要控制长度，完整内容指挥会话可打开目标会话查看）。
 * @param {string} filePath transcript 路径（claude jsonl / codex rollout jsonl / codebuddy jsonl）
 * @param {'claude'|'codex'|'codebuddy'} provider
 * @returns {string} 摘要（找不到返回空串）
 */
function extractLastAssistantSummary(filePath, provider) {
  const lines = readTailLines(filePath, 256 * 1024)
  for (let i = lines.length - 1; i >= 0; i--) {
    const row = safeParseJson(lines[i])
    if (!row) continue
    let text = ''
    if (provider === 'codex') {
      if (row.type === 'event_msg' && row.payload?.type === 'agent_message') {
        text = String(row.payload.message || '')
      } else if (row.type === 'response_item' && row.payload?.type === 'message' && row.payload.role === 'assistant') {
        const content = Array.isArray(row.payload.content) ? row.payload.content : []
        text = content.map(c => (c && typeof c.text === 'string') ? c.text : '').join('\n')
      }
    } else if (provider === 'codebuddy') {
      // Responses 风格（historyReader transcriptRowToEvent 同源）：message 行
      // role=assistant，content[] 的 text 字段拼取（output_text/input_text 同构）
      if (row.type === 'message' && row.role === 'assistant') {
        const content = Array.isArray(row.content) ? row.content : []
        text = content.map(c => (c && typeof c.text === 'string') ? c.text : '').join('\n')
      }
    } else {
      if (row.type !== 'assistant' || !row.message) continue
      const content = Array.isArray(row.message.content) ? row.message.content : []
      text = content.filter(c => c && c.type === 'text' && typeof c.text === 'string').map(c => c.text).join('\n')
    }
    text = String(text || '').trim()
    if (text) return text.replace(/\s+/g, ' ').trim().slice(0, 500)
  }
  return ''
}

module.exports = {
  extractClaudeSessionTitle,
  extractCodexSessionSummary,
  extractLastAssistantSummary,
  findCustomTitleInLines,
  isCodexSubagentThreadMeta,
  readCodexSessionMetaFromFile,
  isCodexSubagentThreadFile,
  wrapMindcraftSessionName,
  extractMindcraftSessionName,
  sanitizeMindcraftSessionName,
  stripMindcraftSessionInstruction,
}
