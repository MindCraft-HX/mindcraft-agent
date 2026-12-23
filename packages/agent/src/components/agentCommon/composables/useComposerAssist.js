import { ref } from 'vue'
import {
  applyMentionAtCaret,
  extractMentionQuery,
  filterFilePaths,
  filterSlashSuggestions,
  insertAtCaret,
  slashQuery,
  toRelativeFilePaths,
} from '../utils/composerAssist.mjs'

const MENTION_REFRESH_DEBOUNCE_MS = 150
const MENTION_LEVEL_LIMIT = 10
const MENTION_FLAT_LIMIT = 20
const MENTION_FILE_ENUM_LIMIT = 5000

/**
 * 输入框里的 `/` 命令提示与 `@` 文件引用（四家共用）。
 * 命令清单来自 `useComposerCommands` 的合并清单（deps.commands）；这里不内置任何命令。
 * 文件清单来自公共的 localSearchFiles IPC，只产出相对项目目录的路径。
 *
 * deps:
 *   commands  ref / computed / getter / 数组：`[{ cmd, desc, input, immediate? }]`
 *   getText   () => string            当前输入内容
 *   setText   (text, caret) => void   写回输入内容并把光标放到 caret
 *   getCaret  () => number            当前光标位置
 *   getCwd    () => string            已锁定的项目目录
 *   canAssist () => boolean           会话可输入时为 true
 *   onImmediateCommand (item) => void 可选：选中标记 `immediate` 的命令（如公共 /model）时回调，
 *                                     由壳打开对应界面；不插入文本。未提供时退化为插入 `/cmd `。
 */
export function useComposerAssist({
  commands,
  getText,
  setText,
  getCaret,
  getCwd,
  canAssist,
  onImmediateCommand,
}) {
  const slashSuggestions = ref([])
  const slashIdx = ref(0)
  const mentionSuggestions = ref([])
  const mentionIdx = ref(0)
  const mentionFlatMode = ref(false)
  let mentionReqSeq = 0
  let mentionRefreshTimer = null
  let allFilesCache = { cwd: '', files: [] }

  const resolveCommands = () => {
    let source = typeof commands === 'function' ? commands() : commands
    for (let depth = 0; depth < 2; depth += 1) {
      if (source && typeof source === 'object' && !Array.isArray(source) && 'value' in source) source = source.value
      else break
    }
    return Array.isArray(source) ? source : []
  }

  // ── `/` 命令 ──
  /** 光标前（本行内）最后一个 `/token` 区间；没有时返回 null。用于替换/插入而不覆盖草稿。 */
  function slashTokenAtCaret(text, caret) {
    const value = String(text ?? '')
    const pos = Number.isInteger(caret) ? Math.min(Math.max(caret, 0), value.length) : value.length
    const before = value.slice(0, pos)
    const match = before.match(/(^|\s)\/([^\s]*)$/)
    if (!match) return null
    const leading = match[1] ? match[1].length : 0
    return {
      start: before.length - match[0].length + leading,
      end: pos,
      query: `/${match[2] || ''}`,
    }
  }
  function insertSlashCommand(text, caret, cmd) {
    const value = String(text ?? '')
    const pos = Number.isInteger(caret) ? Math.min(Math.max(caret, 0), value.length) : value.length
    const token = slashTokenAtCaret(value, pos)
    if (token) {
      const before = value.slice(0, token.start)
      const after = value.slice(token.end)
      const trailing = after.length === 0 || !/^\s/.test(after) ? ' ' : ''
      return {
        text: `${before}${cmd}${trailing}${after}`,
        caret: before.length + cmd.length + trailing.length,
      }
    }
    const before = value.slice(0, pos)
    const after = value.slice(pos)
    const leading = before.length > 0 && !/\s$/.test(before) ? ' ' : ''
    const trailing = after.length === 0 || !/^\s/.test(after) ? ' ' : ''
    const inserted = `${leading}${cmd}${trailing}`
    return {
      text: `${before}${inserted}${after}`,
      caret: before.length + inserted.length,
    }
  }
  function syncSlashSuggestions() {
    const next = filterSlashSuggestions(resolveCommands(), getText())
    if (next.length === 0 && slashSuggestions.value.length === 0) return
    slashSuggestions.value = next
    slashIdx.value = 0
  }
  function applySlash(item) {
    if (!item?.cmd) return
    if (slashSuggestions.value.length) slashSuggestions.value = []
    if (slashIdx.value !== 0) slashIdx.value = 0
    if (item.immediate === true && typeof onImmediateCommand === 'function') {
      onImmediateCommand(item)
      return
    }
    const next = insertSlashCommand(getText(), getCaret(), item.cmd)
    setText(next.text, next.caret)
  }
  function triggerSlash() {
    // 不覆盖已有草稿：已有内容时保持原文，只打开菜单（已有 `/查询` 就用它过滤，否则列全部）。
    const text = getText()
    const token = slashTokenAtCaret(text, getCaret())
    const query = token ? token.query : slashQuery(text)
    const commands = resolveCommands()
    slashSuggestions.value = query
      ? commands.filter(item => String(item?.cmd || '').startsWith(query))
      : commands.slice()
    slashIdx.value = 0
  }

  // ── `@` 文件引用 ──
  async function refreshMention(rawQuery) {
    const cwd = getCwd() || ''
    if (!canAssist() || !cwd) {
      clearMention()
      return
    }
    const query = typeof rawQuery === 'string' ? rawQuery : ''
    const seq = ++mentionReqSeq
    try {
      const search = window.electronAPI?.localSearchFiles
      if (typeof search !== 'function') {
        clearMention()
        return
      }
      if (mentionFlatMode.value) {
        if (allFilesCache.cwd !== cwd) {
          const result = await search({ cwd, query: '', fileEnumLimit: MENTION_FILE_ENUM_LIMIT })
          if (seq !== mentionReqSeq) return
          allFilesCache = {
            cwd,
            files: result?.ok && Array.isArray(result?.files) ? toRelativeFilePaths(result.files, cwd) : [],
          }
        }
        mentionSuggestions.value = filterFilePaths(allFilesCache.files, query, MENTION_FLAT_LIMIT)
      } else {
        const result = await search({ cwd, query, maxResults: MENTION_LEVEL_LIMIT })
        if (seq !== mentionReqSeq) return
        mentionSuggestions.value = result?.ok && Array.isArray(result?.suggestions)
          ? toRelativeFilePaths(result.suggestions, cwd).slice(0, MENTION_LEVEL_LIMIT)
          : []
      }
      mentionIdx.value = 0
    } catch (_) {
      if (seq !== mentionReqSeq) return
      mentionSuggestions.value = []
      mentionIdx.value = 0
    }
  }
  function refreshMentionDebounced(rawQuery) {
    if (mentionRefreshTimer) clearTimeout(mentionRefreshTimer)
    mentionRefreshTimer = setTimeout(() => {
      mentionRefreshTimer = null
      void refreshMention(rawQuery)
    }, MENTION_REFRESH_DEBOUNCE_MS)
  }
  function clearMention() {
    if (mentionRefreshTimer) {
      clearTimeout(mentionRefreshTimer)
      mentionRefreshTimer = null
    }
    mentionReqSeq += 1
    if (mentionSuggestions.value.length) mentionSuggestions.value = []
    if (mentionIdx.value !== 0) mentionIdx.value = 0
  }
  function toggleMentionFlatMode() {
    mentionFlatMode.value = !mentionFlatMode.value
    allFilesCache = { cwd: '', files: [] }
    const query = extractMentionQuery(getText(), getCaret())
    if (query != null) void refreshMention(query)
  }
  function applyMention(item) {
    const next = applyMentionAtCaret(getText(), getCaret(), item)
    if (!next) return
    setText(next.text, next.caret)
    if (next.dir) {
      mentionSuggestions.value = []
      void refreshMention(next.dirQuery)
      return
    }
    clearMention()
  }
  function triggerMention() {
    const caret = getCaret()
    const text = getText()
    const charBefore = caret > 0 ? text[caret - 1] : ''
    const needsSpace = charBefore !== '' && charBefore !== ' ' && charBefore !== '\n'
    const next = insertAtCaret(text, caret, caret, needsSpace ? ' @' : '@')
    setText(next.text, next.caret)
    if (slashSuggestions.value.length) slashSuggestions.value = []
    void refreshMention('')
  }

  // ── 输入框事件 ──
  function onInput(event) {
    const text = getText()
    syncSlashSuggestions()
    const query = extractMentionQuery(text, event?.target?.selectionStart)
    if (query == null) {
      clearMention()
      return
    }
    refreshMentionDebounced(query)
  }
  /** 与 Claude Code / Codex 相同的按键：↑↓ 选择，Tab / Enter 应用，Esc 关闭；文件引用优先于命令。 */
  function onKeydown(event) {
    if (mentionSuggestions.value.length) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        mentionIdx.value = (mentionIdx.value + 1) % mentionSuggestions.value.length
        return true
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        mentionIdx.value = (mentionIdx.value - 1 + mentionSuggestions.value.length) % mentionSuggestions.value.length
        return true
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault()
        applyMention(mentionSuggestions.value[mentionIdx.value])
        return true
      }
      if (event.key === 'Escape') {
        clearMention()
        return true
      }
    }
    if (slashSuggestions.value.length) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        slashIdx.value = (slashIdx.value + 1) % slashSuggestions.value.length
        return true
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        slashIdx.value = (slashIdx.value - 1 + slashSuggestions.value.length) % slashSuggestions.value.length
        return true
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault()
        applySlash(slashSuggestions.value[slashIdx.value])
        return true
      }
      if (event.key === 'Escape') {
        slashSuggestions.value = []
        return true
      }
    }
    return false
  }
  function clear() {
    if (slashSuggestions.value.length) slashSuggestions.value = []
    if (slashIdx.value !== 0) slashIdx.value = 0
    clearMention()
  }

  return {
    slashSuggestions,
    slashIdx,
    mentionSuggestions,
    mentionIdx,
    mentionFlatMode,
    onInput,
    onKeydown,
    applySlash,
    triggerSlash,
    applyMention,
    triggerMention,
    toggleMentionFlatMode,
    clear,
  }
}
