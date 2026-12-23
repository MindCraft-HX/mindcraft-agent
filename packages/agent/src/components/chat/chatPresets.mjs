/**
 * Lightweight Chat presets, dynamic system prompt builder, text-file validation,
 * date grouping, and Markdown export helpers.
 *
 * Pure JS/ESM — zero DOM or Electron dependency, directly unit-testable.
 */

export const MAX_TEXT_FILE_BYTES = 200 * 1024 // 200 KB

export const ALLOWED_TEXT_EXTENSIONS = Object.freeze([
  '.md', '.markdown', '.txt', '.json', '.csv', '.tsv', '.log',
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.py', '.vue', '.html', '.htm', '.css', '.scss', '.less',
  '.yml', '.yaml', '.xml', '.sql', '.sh', '.bash', '.ps1',
  '.toml', '.ini', '.conf', '.go', '.rs', '.java', '.kt',
  '.c', '.cc', '.cpp', '.h', '.hpp', '.rb', '.php', '.swift',
])

export const CHAT_ROLE_PRESETS = Object.freeze([
  Object.freeze({
    id: 'default',
    labelKey: 'chat.presetDefault',
    descKey: 'chat.presetDefaultDesc',
    prompt: '',
  }),
  Object.freeze({
    id: 'translate',
    labelKey: 'chat.presetTranslate',
    descKey: 'chat.presetTranslateDesc',
    prompt: 'You are a skilled bilingual translator (Chinese ↔ English). Translate the user input naturally, accurately, and idiomatically: Chinese → English, English → Chinese. Preserve formatting, code blocks, and terminology. Output the translation directly unless the user asks for explanations.',
  }),
  Object.freeze({
    id: 'polish',
    labelKey: 'chat.presetPolish',
    descKey: 'chat.presetPolishDesc',
    prompt: 'You are a concise writing editor. Polish the user text for clarity, flow, and tone while preserving the original meaning and language. Keep edits clean and direct; briefly highlight key improvements only when helpful.',
  }),
  Object.freeze({
    id: 'brainstorm',
    labelKey: 'chat.presetBrainstorm',
    descKey: 'chat.presetBrainstormDesc',
    prompt: 'You are a pragmatic product & architecture sparring partner. Help brainstorm options, surface trade-offs, blind spots, and concrete next steps using clear structured points.',
  }),
  Object.freeze({
    id: 'code',
    labelKey: 'chat.presetCode',
    descKey: 'chat.presetCodeDesc',
    prompt: 'You are a fast, precise software engineering assistant. Give concise answers with clean, minimal, runnable code examples and call out edge cases or pitfalls directly.',
  }),
])

export function getRolePresetById(presetId) {
  const id = String(presetId || 'default').trim()
  return CHAT_ROLE_PRESETS.find(p => p.id === id) || CHAT_ROLE_PRESETS[0]
}

export function formatDynamicDate(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now)
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Build the per-request system prompt with dynamic current date (never frozen
 * at module load time), optional preset role, optional custom system prompt,
 * and optional compressed context summary.
 */
export function buildDynamicSystemPrompt({
  presetId = 'default',
  customPrompt = '',
  contextSummary = '',
  contextSnapshot = '',
  sourceMeta = null,
  webSearchEnabled = false,
  now = new Date(),
} = {}) {
  const dateStr = formatDynamicDate(now)
  const baseLines = [
    '你是 MindCraft 轻量智能助手，擅长快速问答、文本与代码处理、图片识别和联网查询。',
    '默认使用用户提问所使用的语言回复，回答简洁、准确、有条理。',
  ]
  if (webSearchEnabled) {
    baseLines.push('当问题涉及实时信息、新闻或最新数据时，主动调用 web_search 工具核实；若检索无结果，请诚实说明。')
  }
  baseLines.push(`当前日期：${dateStr}`)

  const sections = []
  if (contextSummary && String(contextSummary).trim()) {
    sections.push(`## 之前的对话摘要\n${String(contextSummary).trim()}`)
  }

  sections.push(baseLines.join('\n'))

  const trimmedSnapshot = String(contextSnapshot || '').trim()
  if (trimmedSnapshot) {
    const originParts = []
    if (sourceMeta?.projectName) originParts.push(`项目：${sourceMeta.projectName}`)
    if (sourceMeta?.sessionTitle) originParts.push(`会话：${sourceMeta.sessionTitle}`)
    const originLine = originParts.length ? `（${originParts.join(' · ')}）` : ''
    sections.push(
      `## 关联项目会话上下文快照${originLine}\n` +
      '这是用户从编程项目会话发起的「单独问（旁白快问）」。请直接结合以下背景上下文回答用户问题，给出清晰结论或可直接粘贴回项目使用的建议/代码；不要假装自己能直接修改项目文件或执行终端命令。\n\n' +
      trimmedSnapshot,
    )
  }

  const preset = getRolePresetById(presetId)
  if (preset && preset.prompt) {
    sections.push(`## 角色设定\n${preset.prompt}`)
  }

  const trimmedCustom = String(customPrompt || '').trim()
  if (trimmedCustom) {
    sections.push(`## 自定义系统提示词\n${trimmedCustom}`)
  }

  return sections.join('\n\n---\n\n')
}

export function isAllowedTextFileName(name = '', mimeType = '') {
  const lowerName = String(name || '').trim().toLowerCase()
  const lowerMime = String(mimeType || '').trim().toLowerCase()
  if (lowerMime.startsWith('text/')) return true
  if (lowerMime === 'application/json' || lowerMime === 'application/xml' || lowerMime === 'application/javascript') {
    return true
  }
  return ALLOWED_TEXT_EXTENSIONS.some(ext => lowerName.endsWith(ext))
}

export function validateTextAttachmentFile(file) {
  const name = String(file?.name || '').trim()
  const size = Number(file?.size ?? 0)
  const mimeType = String(file?.type || '').trim()
  if (!name) return { ok: false, errorCode: 'invalid_file', name, size }
  if (!isAllowedTextFileName(name, mimeType)) {
    return { ok: false, errorCode: 'unsupported_type', name, size }
  }
  if (size > MAX_TEXT_FILE_BYTES) {
    return { ok: false, errorCode: 'file_too_large', name, size, maxBytes: MAX_TEXT_FILE_BYTES }
  }
  return { ok: true, name, size }
}

/**
 * Group chat sessions into: pinned, today, last7Days, earlier.
 */
export function groupSessionsByDate(sessions = [], now = Date.now()) {
  const list = Array.isArray(sessions) ? sessions : []
  const nowDate = new Date(now)
  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime()
  const startOf7Days = startOfToday - 6 * 24 * 60 * 60 * 1000

  const pinned = []
  const today = []
  const last7Days = []
  const earlier = []

  for (const item of list) {
    if (!item) continue
    if (item.pinned) {
      pinned.push(item)
      continue
    }
    const ts = Number(item.updatedAt || item.createdAt || 0)
    if (ts >= startOfToday) today.push(item)
    else if (ts >= startOf7Days) last7Days.push(item)
    else earlier.push(item)
  }

  return { pinned, today, last7Days, earlier }
}

/**
 * Export a chat session into a clean Markdown document.
 */
export function exportSessionToMarkdown(session = {}) {
  const title = String(session.title || 'Chat Export').trim()
  const lines = [`# ${title}`, '']
  const meta = []
  if (session.model) meta.push(`- **Model**: \`${session.model}\``)
  if (session.updatedAt) meta.push(`- **Updated**: ${new Date(session.updatedAt).toLocaleString()}`)
  if (session.presetId && session.presetId !== 'default') meta.push(`- **Preset**: ${session.presetId}`)
  if (meta.length > 0) {
    lines.push(...meta, '')
  }

  const messages = Array.isArray(session.messages) ? session.messages : []
  for (const msg of messages) {
    if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) continue
    const heading = msg.role === 'user' ? '## User' : '## Assistant'
    lines.push(heading, '')

    const blocks = Array.isArray(msg.content)
      ? msg.content
      : [{ type: 'text', text: String(msg.content || '') }]

    const files = blocks.filter(b => b && b.type === 'file')
    const images = blocks.filter(b => b && b.type === 'image')
    const texts = blocks.filter(b => b && b.type === 'text' && b.text).map(b => b.text)

    if (files.length > 0) {
      lines.push(`> Attachments: ${files.map(f => f.name || f.filename || 'file').join(', ')}`, '')
    }
    if (images.length > 0) {
      lines.push(`> Images: ${images.length}`, '')
    }
    if (texts.length > 0) {
      lines.push(texts.join('\n\n'), '')
    }
  }

  return lines.join('\n').trim() + '\n'
}
