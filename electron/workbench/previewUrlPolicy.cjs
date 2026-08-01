'use strict'

/**
 * 浏览器预览 URL 策略（main 侧 CJS 镜像）。
 *
 * 与 src/workbench/previewUrlPolicy.mjs（renderer ESM）必须保持逐字节一致
 * 的输出——同一份 URL 契约的两个语言面，parity 由
 * tests/workbench-preview-url-policy-parity.test.mjs 锁定。
 */

const MAX_PREVIEW_URL_CHARS = 4096

const KNOWN_SCHEMES = new Set([
  'http', 'https', 'file', 'ftp', 'data', 'javascript', 'about',
  'chrome', 'ws', 'wss', 'mailto', 'tel', 'blob', 'view-source',
])

function parseUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PREVIEW_URL_CHARS) return null
  try {
    return new URL(value)
  } catch {
    return null
  }
}

function isHttpUrl(value) {
  const url = parseUrl(value)
  return url !== null && (url.protocol === 'http:' || url.protocol === 'https:')
}

function isAllowedPreviewUrl(value) {
  const url = parseUrl(value)
  if (!url) return false
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  if (url.username || url.password) return false
  return true
}

function normalizePreviewUrl(raw) {
  if (typeof raw !== 'string') return ''
  let value = raw.trim()
  if (!value || value.length > MAX_PREVIEW_URL_CHARS) return ''

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(value)
  const hasKnownScheme = Boolean(schemeMatch && KNOWN_SCHEMES.has(schemeMatch[1].toLowerCase()))
  if (!hasKnownScheme) value = 'http://' + value

  const url = parseUrl(value)
  if (!url) return ''
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
  if (url.username || url.password) return ''
  return url.toString()
}

module.exports = { MAX_PREVIEW_URL_CHARS, isHttpUrl, isAllowedPreviewUrl, normalizePreviewUrl }
