// 输入框辅助的纯函数：`/` 命令清单的归一化与过滤、`@` 引用的识别与替换。
// 不依赖 Vue / DOM（便于单测）；交互状态在 composables/useComposerAssist.js。
// 与 Claude Code / Codex 输入框的识别规则保持一致：
//   - `/` 只在输入内容以它开头、且还没有空格时触发命令提示；
//   - `@` 只在光标前的最后一段（前面是行首或空白）触发文件提示。

/**
 * 默认不在命令菜单里列出的命令名（纯数据；调用方可通过 normalizeSlashCommands 的 hide 覆盖）。
 * 理由：这几条改变的是 CLI 的会话本身（清空上下文、退出进程），而会话的“新建 / 关闭”由应用承担，
 * 交给 CLI 可能让界面与 CLI 的会话状态分叉；Claude Code / Codex 的菜单同样不列 /clear。
 * 未经实测：这些命令在本应用的非交互模式下实际会怎样，没有用真实 CLI 验证过。
 */
export const HIDDEN_SLASH_COMMANDS = Object.freeze(['clear', 'exit', 'quit'])

/**
 * 把 CLI 报告的命令清单归一成 `{ cmd, desc, input }`。
 * 接受三种来源：字符串数组（"/compact"）、ACP 的 `{ name, description, input }`、
 * `{ command, desc }` 这类变体。没有名字的条目丢弃，重名只留第一条，顺序跟随 CLI。
 * 这里不内置任何命令：清单里有什么完全由 CLI 的报告决定。
 */
export function normalizeSlashCommands(list, { hide = HIDDEN_SLASH_COMMANDS } = {}) {
  const hidden = new Set((Array.isArray(hide) ? hide : []).map(name => String(name || '').toLowerCase()))
  const out = []
  const seen = new Set()
  for (const item of Array.isArray(list) ? list : []) {
    const isObject = item && typeof item === 'object'
    const raw = isObject ? (item.name || item.command || item.cmd) : item
    const name = String(raw ?? '').trim().replace(/^\/+/, '')
    if (!name || seen.has(name) || hidden.has(name.toLowerCase())) continue
    seen.add(name)
    out.push({
      cmd: `/${name}`,
      desc: String(isObject ? (item.description || item.desc || '') : ''),
      input: String(isObject ? (item.input || '') : ''),
    })
  }
  return out
}

/** 输入内容正处在一个 `/命令` 词上时返回这个词（如 "/com"），否则返回空串。 */
export function slashQuery(text) {
  const value = String(text ?? '')
  return value.startsWith('/') && !value.includes(' ') ? value : ''
}

export function filterSlashSuggestions(commands, text) {
  const query = slashQuery(text)
  if (!query) return []
  return (Array.isArray(commands) ? commands : []).filter(item => String(item?.cmd || '').startsWith(query))
}

/** 光标前是否正在输入 `@引用`；是则返回查询词（可以是空串），否则返回 null。 */
export function extractMentionQuery(text, caretPos) {
  const value = String(text ?? '')
  const pos = Number.isInteger(caretPos) ? caretPos : value.length
  const match = value.slice(0, pos).match(/(?:^|\s)@([^\s@]*)$/)
  if (!match) return null
  return match[1] || ''
}

/**
 * 把光标处的 `@查询` 替换成选中的条目（相对路径，文件夹以 / 结尾）。
 * 文件夹：返回 `dir: true` 与下一级的查询词，调用方保持弹层并钻入；
 * 文件：返回新的光标位置，调用方关闭弹层。
 */
export function applyMentionAtCaret(text, caretPos, item) {
  const value = String(text ?? '')
  const pos = Number.isInteger(caretPos) ? caretPos : value.length
  const beforeCaret = value.slice(0, pos)
  const afterCaret = value.slice(pos)
  const match = beforeCaret.match(/(?:^|\s)@([^\s@]*)$/)
  if (!match || !item) return null
  const prefix = beforeCaret.slice(0, beforeCaret.length - match[0].length)
  const lead = match[0].startsWith(' ') ? ' ' : ''
  const isDir = item.endsWith('/')
  const name = isDir ? item.slice(0, -1) : item
  const inserted = `${lead}@${name}${isDir ? '/' : ''}`
  return {
    text: `${prefix}${inserted}${afterCaret}`,
    caret: (prefix + inserted).length,
    dir: isDir,
    dirQuery: isDir ? `${name}/` : '',
  }
}

/** 在选区 [start, end) 处插入文本，返回新内容与新光标位置。 */
export function insertAtCaret(text, start, end, insert) {
  const value = String(text ?? '')
  const from = Number.isInteger(start) ? start : value.length
  const to = Number.isInteger(end) ? end : value.length
  return { text: value.slice(0, from) + insert + value.slice(to), caret: from + insert.length }
}

/** 平铺模式拿到的可能是绝对路径：统一成相对项目目录的正斜杠路径。 */
export function toRelativeFilePaths(files, cwd) {
  const base = String(cwd ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
  const lowerBase = base.toLowerCase()
  return (Array.isArray(files) ? files : []).map(file => {
    let value = String(file ?? '').replace(/\\/g, '/')
    if (base && value.toLowerCase().startsWith(`${lowerBase}/`)) value = value.slice(base.length + 1)
    return value
  }).filter(Boolean)
}

export function filterFilePaths(files, query, limit = 20) {
  const needle = String(query ?? '').toLowerCase()
  const list = Array.isArray(files) ? files : []
  const filtered = needle ? list.filter(file => file.toLowerCase().includes(needle)) : list
  return filtered.slice(0, limit)
}
