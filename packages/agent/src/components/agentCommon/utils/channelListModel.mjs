// 渠道列表的纯逻辑（不依赖 Vue，也不带任何 Provider 名字）：
// 头像字母、显示名称、副文案、删除后的激活边界、副本命名等。

import { toModelIds } from './channelFormModel.mjs'

function firstChar(value) {
  const text = String(value ?? '').trim()
  if (!text) return ''
  return Array.from(text)[0].toUpperCase()
}

function urlFirstChar(value) {
  let text = String(value ?? '').trim()
  if (!text) return ''
  text = text.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '')
  text = text.replace(/^[/\\]+/, '')
  return firstChar(text)
}

/**
 * 列表行 / 表单头像字母：名称首字母 → 地址首字母（去协议后取 host/path 首字符）→ fallback → '?'。
 * 不再用列表序号数字。
 */
export function resolveAvatarLetter(provider, { fallback = '' } = {}) {
  return firstChar(provider?.name) || urlFirstChar(provider?.url) || firstChar(fallback) || '?'
}

/** 列表行名称：provider.name → defaultName（调用方已翻译的兜底文案）。 */
export function channelDisplayName(provider, { defaultName = '' } = {}) {
  const name = String(provider?.name ?? '').trim()
  return name || defaultName
}

function defaultModelOf(provider) {
  const explicit = String(provider?.model ?? '').trim()
  if (explicit) return explicit
  const ids = toModelIds(provider?.models, '')
  return ids[0] || ''
}

/**
 * 列表行副文案：“地址 · 默认模型”，缺一项只显示另一项；两者都没有时用 fallbackLabel。
 */
export function channelRowDetail(provider, { fallbackLabel = '', separator = ' · ' } = {}) {
  const url = String(provider?.url ?? '').trim()
  const model = defaultModelOf(provider)
  const parts = [url, model].filter(Boolean)
  return parts.length ? parts.join(separator) : fallbackLabel
}

/**
 * 删除第 index 行后新的 active 下标：
 * - 'activate-adjacent'：优先原下标，越界取末项；
 * - 'none'（以及任何其它值）：不留 active，返回 -1。
 */
export function nextActiveIndexAfterDelete(index, remainingLength, policy = 'none') {
  const length = Math.max(0, Number.isFinite(Number(remainingLength)) ? Math.trunc(Number(remainingLength)) : 0)
  if (!length) return -1
  if (policy !== 'activate-adjacent') return -1
  const at = Math.max(0, Number.isFinite(Number(index)) ? Math.trunc(Number(index)) : 0)
  return Math.min(at, length - 1)
}

/**
 * 复制渠道行：深拷贝、删 id、名称加后缀、记录来源（主进程按来源 id / 下标复制已存 Key）。
 * 返回的对象随后由调用方的 cleanProvider 处理。
 */
export function buildCopyRow(source, index, { copySuffix = '', unnamedLabel = '' } = {}) {
  const copy = JSON.parse(JSON.stringify(source || {}))
  delete copy.id
  const baseName = String(source?.name || '').trim() || unnamedLabel
  copy.name = `${baseName}${copySuffix}`
  if (source?.id) copy.copyFromId = source.id
  else copy.copyFromIndex = index
  return copy
}

/** 工作区可写选项只在当前值已经是 workspace-write 时可见（供会话选项弹层使用）。 */
export function isWorkspaceWriteOptionVisible(current) {
  return current === 'workspace-write'
}
