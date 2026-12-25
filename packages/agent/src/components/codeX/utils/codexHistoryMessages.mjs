import { stripSystemContextTags as stripSystemContextTagsShared } from '../../agentCommon/utils/helpers.js'
import { isVisibleCodexUserMessage } from './visibleUserMessages.mjs'

/** 过滤 Codex session 文件中的系统上下文消息（环境信息、系统提醒等不应在 UI 显示） */
/** 检测消息是否包含项目文档（AGENTS.md / CLAUDE.md）泄漏内容 */
export function isAgentDocLeak(m) {
  const text = typeof m?.text === 'string' ? m.text : ''
  const contentText = Array.isArray(m?.content)
    ? m.content.map(b => b?.text || '').join('\n')
    : text
  const t = (text || contentText).trim()
  if (!t) return false
  const docMarkers = [
    '# MindCraft AGENTS',
    '# MindCraft — Claude Code',
    '# AGENTS.md instructions',
    '## 项目定位',
    '## 关键路径',
    '## 常用命令',
    '## 开发注意事项',
    '## 协作约定',
  ]
  const hitCount = docMarkers.filter(marker => t.includes(marker)).length
  return hitCount >= 2
}

// 移除 SDK 注入到 user 消息中的系统上下文标签（与 Claude Code 共用 helpers.js）
export function stripCodexSystemContextTags(text) {
  if (!text || typeof text !== 'string') return ''
  return stripSystemContextTagsShared(text)
}

const STRIP_COMPACT_FROM_USER = true

// 从用户消息文本中提取真实用户输入（与 Claude Code 共用逻辑）
export function extractRealUserInput(text) {
  if (!text || typeof text !== 'string') return text
  const s = text.trim()
  if (!s) return text

  const cnDelimiters = ['\n用户当前问题：', '用户当前问题：']
  for (const delim of cnDelimiters) {
    const idx = s.lastIndexOf(delim)
    if (idx !== -1) {
      const after = s.substring(idx + delim.length).trim()
      return after || ''
    }
  }

  const enDelimiters = [
    /\nuser'?s?\s+current\s+(?:question|problem|task|message|query|input)[：:]/gi,
    /\ncurrent\s+user\s+(?:question|problem|task|message|query)[：:]/gi,
  ]
  for (const pat of enDelimiters) {
    let lastMatch = null
    let m
    while ((m = pat.exec(s)) !== null) lastMatch = m
    if (lastMatch) {
      const after = s.substring(lastMatch.index + lastMatch[0].length).trim()
      return after || ''
    }
  }

  const hasCompactMarker = /以下是上一会话压缩后的上下文摘要/.test(s)
    || /本会话从之前的对话延续/.test(s)
    || /^This session is being continued from a previous conversation/im.test(s)
  if (hasCompactMarker) return ''

  return text
}

export function filterCodexSystemMessages(messages) {
  return (Array.isArray(messages) ? messages : []).filter(m => {
    if (m?.type === 'system' && m?.subtype === 'init') return false

    if (m?.role === 'system' || m?.type === 'system') {
      const text = typeof m?.text === 'string' ? m.text : ''
      const stripped = stripCodexSystemContextTags(text)
      if (!stripped) return false
    }

    if (isAgentDocLeak(m)) return false

    if (m?.role === 'user') {
      if (STRIP_COMPACT_FROM_USER) {
        const rawText = typeof m?.text === 'string' ? m.text : ''
        if (rawText) {
          const cleaned = extractRealUserInput(rawText)
          if (cleaned !== rawText) {
            m.text = cleaned
            if (Array.isArray(m?.content)) {
              const nonTextBlocks = m.content.filter(b =>
                b?.type === 'image' || b?.type === 'file' || b?.type === 'input_image' || b?.type === 'input_file'
              )
              m.content = cleaned
                ? [{ type: 'text', text: cleaned }, ...nonTextBlocks]
                : nonTextBlocks
            }
          }
        }
      }

      const text = typeof m?.text === 'string' ? m.text.trim() : ''
      if (!text && !(Array.isArray(m?.content) && m.content.some(b =>
        (b?.type === 'image' && b.source) || (b?.type === 'file' && b.source) ||
        (b?.type === 'input_image' && b.image_url) || (b?.type === 'input_file' && b.file_url)
      ))) return false

      if (Array.isArray(m?.content) && m.content.length > 0) {
        const hasRealText = m.content.some(b => {
          if (!b) return false
          if (b.type === 'text' || b.type === 'input_text' || b.type === 'output_text') {
            const stripped = stripCodexSystemContextTags(b.text || '')
            if (!stripped) return false
            return true
          }
          if (b.type === 'image' && b.source) return true
          if (b.type === 'input_image' && b.image_url) return true
          if (b.type === 'file' && b.source) return true
          if (b.type === 'input_file' && (b.file_url || b.filename || b.source)) return true
          return false
        })
        if (!hasRealText) return false
      }

      if (typeof m?.text === 'string') {
        m.text = stripCodexSystemContextTags(m.text)
      }
      if (Array.isArray(m?.content)) {
        m.content = m.content.map(b => {
          if (b && (b.type === 'text' || b.type === 'input_text' || b.type === 'output_text')) {
            return { ...b, text: stripCodexSystemContextTags(b.text || '') }
          }
          return b
        })
      }
      if (!isVisibleCodexUserMessage(m)) return false
    }

    return true
  })
}

function hasRichNormalizedFileChanges(fileChanges) {
  if (!Array.isArray(fileChanges) || !fileChanges.length) return false
  return fileChanges.some(change => Boolean(
    change?.unified_diff
    || (Array.isArray(change?.diffLines) && change.diffLines.length)
    || (Array.isArray(change?.diffHunks) && change.diffHunks.length)
    || (Array.isArray(change?._diffHunks) && change._diffHunks.length)
    || change?._oldStr
    || change?._newStr
  ))
}

export function normalizeCodexFileChangeMessages(messages) {
  if (!messages?.length) return
  for (const msg of messages) {
    if (msg.role !== 'tool') continue
    const rawType = String(msg.rawType || msg.toolName || '')
    let parsedText = null
    try {
      parsedText = typeof msg.text === 'string' ? JSON.parse(msg.text) : msg.text
    } catch (_) {}
    const isFileChange = rawType === 'file_change'
    const isApplyPatch = rawType === 'apply_patch'
      || String(msg.toolName || '') === 'apply_patch'
      || parsedText?.name === 'apply_patch'
    if (!isFileChange && !isApplyPatch) continue
    if (hasRichNormalizedFileChanges(msg._fileChanges)) continue

    let changes = null
    try {
      if (parsedText?.changes) changes = parsedText.changes
    } catch (_) {}
    if (changes && Array.isArray(changes)) {
      msg.filePath = changes.map(c => c.path).filter(Boolean).join('\n')
      msg._fileChanges = changes.map(c => ({
        path: c.path || '',
        operation: c.operation || c.kind || '',
        move_path: c.move_path || c.movePath || '',
        unified_diff: c.unified_diff || '',
        _diffSource: c._diffSource || '',
        _noDiffReason: c.unified_diff ? '' : (c._noDiffReason || ''),
        _oldStr: c._oldStr || '',
        _newStr: c._newStr || '',
        diffLines: [],
      }))
      if (hasRichNormalizedFileChanges(msg._fileChanges) || !isApplyPatch) continue
    }

    if (isApplyPatch && msg.text) {
      try {
        const input = parsedText?.input || parsedText?._inputText || ''
        if (input && typeof input === 'string') {
          const fileChanges = parseApplyPatchForNormalize(input)
          if (fileChanges.length) {
            msg._fileChanges = fileChanges
            msg.filePath = fileChanges.map(c => c.path).filter(Boolean).join('\n')
          }
        }
      } catch (_) {}
    }
  }
}

function parseApplyPatchForNormalize(input) {
  const lines = input.split(/\r?\n/)
  const result = []
  const curDel = []
  const curAdd = []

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
    curDel.length = 0
    curAdd.length = 0
  }

  for (const line of lines) {
    const fileHeader = parsePatchFileHeader(line)
    if (fileHeader) {
      flushHunk()
      result.push({ path: fileHeader.path, operation: fileHeader.operation, unified_diff: '', diffHunks: [] })
    } else if (line.startsWith('***')) {
      // 忽略标记
    } else if (line.startsWith('@@')) {
      flushHunk()
    } else if (line.startsWith('-')) {
      curDel.push(line.slice(1))
    } else if (line.startsWith('+')) {
      curAdd.push(line.slice(1))
    }
  }
  flushHunk()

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

/** 面板状态恢复时的消息过滤（与历史磁盘读取共用归一规则）。 */
export function codexFilterMessages(messages) {
  const list = Array.isArray(messages) ? messages : []
  const filtered = filterCodexSystemMessages(list)
  normalizeCodexFileChangeMessages(filtered)
  return filtered
}

/** 壳的 history.eventsToMessages：主进程 readSessionFileRange 返回的就是 UI 消息；传入 nextMsgId 时统一重赋唯一 id 避免翻页撞车。 */
export function codexEventsToMessages(events, opts = {}) {
  const filtered = codexFilterMessages(Array.isArray(events) ? events : [])
  const nextMsgId = typeof opts?.nextMsgId === 'function' ? opts.nextMsgId : null
  if (!nextMsgId) return filtered
  return filtered.map(msg => ({ ...msg, id: nextMsgId() }))
}

/**
 * 读取 Codex transcript 第一页（最近 60 条）并直接填进 chat（安全模式延迟加载 / 兜底）。
 * 主进程保证每条消息带 id；返回是否读到内容。
 */
export async function loadCodexChatMessages(chat, api = (typeof window !== 'undefined' ? window.electronAPI : null)) {
  if (!chat?.filePath || !api?.codexReadSessionFileRange) return false
  const rawData = await api.codexReadSessionFileRange({
    filePath: chat.filePath,
    page: 0,
    pageSize: 60,
  })
  if (!rawData?.messages?.length) return false
  const allMessages = codexFilterMessages(rawData.messages)
  normalizeCodexFileChangeMessages(allMessages)
  chat.messages = allMessages.slice(-60)
  chat.hasMoreHistory = Boolean(rawData.hasMore)
  chat.currentPage = 0
  chat.pageSize = 60
  chat._messagesLoaded = true
  return true
}
