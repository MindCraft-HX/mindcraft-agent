// `/` 命令清单合并、解析与分派结果的纯函数（不依赖 Vue / DOM / i18n，便于单测）。
// 命令来源顺序：公共命令 → profile 声明的本地命令 → CLI 报告的命令（含本地 skills）；
// 按命令名去重，先到先得（本地优先）。交互状态与分派在 composables/useComposerCommands.js。

import { HIDDEN_SLASH_COMMANDS, normalizeSlashCommands } from './composerAssist.mjs'

/** 去掉首尾空白与前导 `/`（保留大小写与 `:lite` 这类后缀）。 */
export function normalizeCommandName(value) {
  return String(value ?? '').trim().replace(/^\/+/, '')
}

/** 用于比较/去重的键：去掉前导 `/` 后转小写。 */
function commandKey(value) {
  return normalizeCommandName(value).toLowerCase()
}

function isTruthyEntry(value) {
  return Boolean(value && typeof value === 'object')
}

/**
 * 解析一段以 `/` 开头的输入。
 * 返回 `{ cmd, name, args, rest, text }`：cmd 带前导 `/`（规范化），args 为参数词数组，
 * rest 为命令名之后的原始剩余文本（去首尾空白）。不以 `/` 开头或只有 `/` 时返回 null。
 */
export function parseSlashInput(text) {
  const value = String(text ?? '').trim()
  if (!value.startsWith('/')) return null
  const match = value.match(/^(\S+)(?:\s+([\s\S]*))?$/)
  const token = match ? match[1] : value
  const name = normalizeCommandName(token)
  if (!name) return null
  const rest = String(match?.[2] ?? '').trim()
  return {
    cmd: `/${name}`,
    name,
    args: rest ? rest.split(/\s+/) : [],
    rest,
    text: value,
  }
}

function normalizeSourceEntry(item, source) {
  if (!item) return null
  const isObject = isTruthyEntry(item)
  const raw = isObject ? (item.cmd ?? item.name ?? item.command) : item
  const name = normalizeCommandName(raw)
  if (!name) return null
  if (!isObject) {
    return { cmd: `/${name}`, desc: '', input: '', source }
  }
  return {
    ...item,
    cmd: `/${name}`,
    desc: String(item.desc ?? item.description ?? ''),
    input: String(item.input ?? ''),
    source: item.source ?? source,
  }
}

/**
 * 合并四类来源为一份菜单清单：
 *   common（公共命令，如 /model）→ local（profile.commands.local）→ cli（CLI 报告）。
 * 按命令名（不区分大小写）去重，先到先得。`hidden` 与公共 HIDDEN_SLASH_COMMANDS
 * 只过滤 CLI 同名命令；`unsupported` 从菜单隐藏（同样作用于 CLI 来源）。
 * 返回项至少含 `{ cmd, desc, input, source }`，并保留来源项上的额外字段（如 descKey/immediate）。
 */
export function mergeSlashCommands(options) {
  const {
    common = [],
    local = [],
    cli = [],
    hidden = [],
    unsupported = [],
  } = options || {}
  const hiddenKeys = new Set()
  for (const entry of [...HIDDEN_SLASH_COMMANDS, ...(Array.isArray(hidden) ? hidden : [])]) {
    const key = commandKey(isTruthyEntry(entry) ? entry.cmd : entry)
    if (key) hiddenKeys.add(key)
  }
  const unsupportedKeys = new Set()
  for (const entry of Array.isArray(unsupported) ? unsupported : []) {
    const key = commandKey(isTruthyEntry(entry) ? entry.cmd : entry)
    if (key) unsupportedKeys.add(key)
  }

  const seen = new Set()
  const out = []
  const push = (item, source, { filterUnsupportedAndHidden = false } = {}) => {
    const entry = normalizeSourceEntry(item, source)
    if (!entry) return
    const key = commandKey(entry.cmd)
    if (seen.has(key)) return
    if (filterUnsupportedAndHidden && (hiddenKeys.has(key) || unsupportedKeys.has(key))) return
    seen.add(key)
    out.push(entry)
  }

  for (const item of Array.isArray(common) ? common : []) push(item, 'common')
  for (const item of Array.isArray(local) ? local : []) push(item, 'local')
  // CLI 列表可能是字符串或 ACP 的 { name, description, input }：先归一成统一形状（此处不隐藏，交给下面按来源过滤）。
  const cliEntries = normalizeSlashCommands(cli, { hide: [] })
  for (const item of cliEntries) push(item, 'cli', { filterUnsupportedAndHidden: true })

  return out
}

/** 在 commands.unsupported 中查找命中项（不区分大小写，忽略前导 `/`）；未命中返回 null。 */
export function findUnsupportedCommand(unsupported, cmd) {
  const key = commandKey(cmd)
  if (!key) return null
  for (const raw of Array.isArray(unsupported) ? unsupported : []) {
    const entry = isTruthyEntry(raw) ? raw : { cmd: String(raw ?? '') }
    const entryKey = commandKey(entry.cmd)
    if (!entryKey || entryKey !== key) continue
    return {
      cmd: `/${normalizeCommandName(entry.cmd)}`,
      messageKey: typeof entry.messageKey === 'string' && entry.messageKey ? entry.messageKey : 'agent.commandUnsupported',
    }
  }
  return null
}

/** 是否命中隐藏命令集合（公共默认 clear/exit/quit 加上 profile.commands.hidden）。 */
export function isHiddenSlashCommand(hidden, cmd) {
  const key = commandKey(cmd)
  if (!key) return false
  const list = [...HIDDEN_SLASH_COMMANDS, ...(Array.isArray(hidden) ? hidden : [])]
  return list.some(entry => commandKey(isTruthyEntry(entry) ? entry.cmd : entry) === key)
}

/**
 * 校验并归一 profile.commands.dispatch 的返回值。
 * null / undefined 视为未处理（返回 null）；四种合法 outcome 之外抛 Error。
 */
export function normalizeDispatchResult(result) {
  if (result == null) return null
  if (typeof result !== 'object') throw new Error('Invalid command result')
  switch (result.outcome) {
    case 'done': {
      const out = { outcome: 'done' }
      if (typeof result.toastKey === 'string' && result.toastKey) out.toastKey = result.toastKey
      if (result.toastParams && typeof result.toastParams === 'object') out.toastParams = result.toastParams
      if (typeof result.message === 'string' && result.message) out.message = result.message
      return out
    }
    case 'passthrough': {
      const out = { outcome: 'passthrough' }
      if (typeof result.text === 'string') out.text = result.text
      if (typeof result.prompt === 'string') out.prompt = result.prompt
      return out
    }
    case 'inject': {
      if (typeof result.prompt !== 'string') throw new Error('Command result inject requires a prompt string')
      return { outcome: 'inject', prompt: result.prompt }
    }
    case 'inject_async': {
      if (typeof result.handler !== 'function') throw new Error('Command result inject_async requires a handler function')
      return { outcome: 'inject_async', handler: result.handler }
    }
    default:
      throw new Error(`Unknown command result outcome: ${String(result.outcome)}`)
  }
}
