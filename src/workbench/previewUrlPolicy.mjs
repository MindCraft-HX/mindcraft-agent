/**
 * 浏览器预览 URL 策略（renderer 侧 ESM）。
 *
 * 设计 docs/browser-preview-and-e2e-plan.md §5.2：预览 view 只加载
 * http/https，其余 scheme（file://、javascript:、data: 等）一律拒绝。
 * 本模块是安全边界的纯逻辑面，不依赖 electron/DOM，node 下可直接测。
 *
 * 与 electron/workbench/previewUrlPolicy.cjs（main 侧 CJS 镜像）必须保持
 * 逐字节一致输出——同一份 URL 契约的两个语言面，parity 由
 * tests/workbench-preview-url-policy-parity.test.mjs 锁定。
 */

export const MAX_PREVIEW_URL_CHARS = 4096

// 地址栏"无显式 scheme"启发式：仅当开头冒号前是已知 scheme 才认为带 scheme，
// 否则按 host[:port][/path] 补全 http://（如 localhost:5173、example.com/path）。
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

/** 解析后协议为 http/https（不带内嵌凭证约束，一般分类用）。 */
export function isHttpUrl(value) {
  const url = parseUrl(value)
  return url !== null && (url.protocol === 'http:' || url.protocol === 'https:')
}

/**
 * 导航授权（main 侧 will-navigate / window-open 用）：http/https 且无内嵌
 * 凭证（user:pass@host 是凭证混淆/钓鱼向量）。长度上限由 parseUrl 强制。
 */
export function isAllowedPreviewUrl(value) {
  const url = parseUrl(value)
  if (!url) return false
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  if (url.username || url.password) return false
  return true
}

/**
 * 地址栏/链接输入 → 规范化 http(s) URL；非法输入返回 ''。
 * - 无显式 scheme：按 host[:port][/path] 补全 http://（localhost:5173 → http://localhost:5173/）
 * - 已知非 http(s) scheme（file:/javascript:/data: 等）：拒绝
 * - 内嵌凭证（user:pass@host）：拒绝
 * - 空串 / 超长（MAX_PREVIEW_URL_CHARS）：拒绝
 */
export function normalizePreviewUrl(raw) {
  if (typeof raw !== 'string') return ''
  let value = raw.trim()
  if (!value || value.length > MAX_PREVIEW_URL_CHARS) return ''

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(value)
  const hasKnownScheme = Boolean(schemeMatch && KNOWN_SCHEMES.has(schemeMatch[1].toLowerCase()))
  if (!hasKnownScheme) value = 'http://' + value // 未知/无 scheme → 补全（localhost:5173 等）

  const url = parseUrl(value)
  if (!url) return ''
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
  if (url.username || url.password) return ''
  return url.toString()
}
