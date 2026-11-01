/**
 * WorkspaceManifest——受管 Web 应用的策略声明（交接 §4/§5）：
 * workspaceId、允许 origin、SSO 跳转白名单、持久会话分区、深链接与
 * 锚点声明、连接器与授权范围。它补充 MCP（连接器声明），不取代 MCP
 * 工具协议。
 *
 * 信任边界（交接 §4）：
 * - 临时网页保持通用预览安全模型（sandbox、无 preload、无业务 MCP）；
 * - 受管应用凭本 manifest 获得持久会话分区与受控导航白名单，
 *   不放宽公共浏览器导航策略，不向任意网页注入特权 preload。
 *
 * 纯逻辑（无 electron/DOM），node 下可直接测试；main 侧策略校验
 * （webappViewManager）以本契约为准，后续如需 CJS 镜像按
 * previewUrlPolicy 双面 + parity 测试惯例补齐。
 */

import { normalizeWebappWorkspaceId } from './workspaceIdentity.mjs'

export const WORKSPACE_MANIFEST_SCHEMA_VERSION = 1

export const MANIFEST_LIMITS = Object.freeze({
  MAX_ALLOWED_ORIGINS: 8,
  MAX_SSO_ORIGINS: 8,
  MAX_DEEP_LINKS: 32,
  MAX_ANCHORS: 64,
  MAX_CONNECTORS: 16,
  MAX_CAPABILITIES: 16,
  MAX_URL_CHARS: 4096,
})

/** http/https URL 解析（定长，拒绝内嵌凭证——与 previewUrlPolicy 同一防线）。 */
function parseHttpUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MANIFEST_LIMITS.MAX_URL_CHARS) return null
  let url = null
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.username || url.password) return null
  return url
}

/** 合法 origin 字符串（http/https origin，无 path/query/凭证）。 */
function parseHttpOrigin(value) {
  const url = parseHttpUrl(value)
  if (!url) return ''
  return url.origin
}

function boundedString(value, max) {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : ''
}

function boundedStringList(values, { maxItems, maxChars }) {
  if (!Array.isArray(values)) return []
  const out = []
  const seen = new Set()
  for (const value of values) {
    if (out.length >= maxItems) break
    const item = boundedString(value, maxChars)
    if (!item || seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  return out
}

function normalizeOrigins(values, maxItems) {
  if (!Array.isArray(values)) return []
  const out = []
  const seen = new Set()
  for (const value of values) {
    if (out.length >= maxItems) break
    const origin = parseHttpOrigin(value)
    if (!origin || seen.has(origin)) continue
    seen.add(origin)
    out.push(origin)
  }
  return out
}

/**
 * 归一化 WorkspaceManifest。字段与上限见各 normalize 分支；关键一致性：
 * - startUrl 的 origin 必须包含在 allowedOrigins 中（起始页不允许落在
 *   白名单之外——避免"打开即越权"）；
 * - ssoOrigins 是 allowedOrigins 之外允许跳转的受控白名单（登录跳转），
 *   与 allowedOrigins 合并后构成导航白名单。
 * 非法输入（缺字段/超限/不一致）返回 null，调用方走可恢复降级。
 */
export function normalizeWorkspaceManifest(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (raw.schemaVersion !== WORKSPACE_MANIFEST_SCHEMA_VERSION) return null
  const workspaceId = normalizeWebappWorkspaceId(raw.workspaceId)
  if (!workspaceId) return null
  const displayName = boundedString(raw.displayName, 64)
  if (!displayName) return null

  const startUrl = parseHttpUrl(raw.startUrl)
  if (!startUrl) return null

  const allowedOrigins = normalizeOrigins(raw.allowedOrigins, MANIFEST_LIMITS.MAX_ALLOWED_ORIGINS)
  if (!allowedOrigins.length) return null
  if (!allowedOrigins.includes(startUrl.origin)) return null

  // SSO 白名单与主白名单去重合并（导航判定统一走 navigationAllowlist）
  const ssoOrigins = normalizeOrigins(raw.ssoOrigins, MANIFEST_LIMITS.MAX_SSO_ORIGINS)
  const deepLinks = []
  if (Array.isArray(raw.deepLinks)) {
    for (const link of raw.deepLinks) {
      if (deepLinks.length >= MANIFEST_LIMITS.MAX_DEEP_LINKS) break
      if (!link || typeof link !== 'object' || Array.isArray(link)) continue
      const name = boundedString(link.name, 64)
      const route = boundedString(link.route, 512)
      if (!name || !route) continue
      const anchor = typeof link.anchor === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(link.anchor)
        ? link.anchor
        : undefined
      deepLinks.push(anchor ? { name, route, anchor } : { name, route })
    }
  }

  const anchors = []
  if (Array.isArray(raw.anchors)) {
    for (const anchor of raw.anchors) {
      if (anchors.length >= MANIFEST_LIMITS.MAX_ANCHORS) break
      if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor)) continue
      const id = typeof anchor.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(anchor.id)
        ? anchor.id
        : ''
      if (!id) continue
      const entry = { id }
      const route = boundedString(anchor.route, 512)
      if (route) entry.route = route
      const description = boundedString(anchor.description, 256)
      if (description) entry.description = description
      anchors.push(entry)
    }
  }

  const connectors = []
  if (Array.isArray(raw.connectors)) {
    for (const connector of raw.connectors) {
      if (connectors.length >= MANIFEST_LIMITS.MAX_CONNECTORS) break
      if (!connector || typeof connector !== 'object' || Array.isArray(connector)) continue
      const id = boundedString(connector.id, 64)
      if (!id) continue
      const entry = { id }
      const kind = boundedString(connector.kind, 32)
      if (kind) entry.kind = kind
      const scope = boundedString(connector.scope, 128)
      if (scope) entry.scope = scope
      connectors.push(entry)
    }
  }

  const capabilities = boundedStringList(raw.capabilities, {
    maxItems: MANIFEST_LIMITS.MAX_CAPABILITIES,
    maxChars: 64,
  })

  const manifest = {
    schemaVersion: WORKSPACE_MANIFEST_SCHEMA_VERSION,
    workspaceId,
    displayName,
    startUrl: startUrl.toString(),
    allowedOrigins,
    ssoOrigins,
    deepLinks,
    anchors,
    connectors,
    capabilities,
  }
  if (raw.appVersion !== undefined) {
    const appVersion = boundedString(raw.appVersion, 32)
    if (!appVersion) return null
    manifest.appVersion = appVersion
  }
  return manifest
}

/** 导航白名单：主白名单 ∪ SSO 白名单（受管应用允许停留的 origin 全集）。 */
export function navigationAllowlist(manifest) {
  const normalized = manifest && typeof manifest === 'object' ? manifest : null
  const allowed = Array.isArray(normalized?.allowedOrigins) ? normalized.allowedOrigins : []
  const sso = Array.isArray(normalized?.ssoOrigins) ? normalized.ssoOrigins : []
  return [...new Set([...allowed, ...sso])]
}

/** URL 是否落在导航白名单内（受管应用页面停留判定）。 */
export function isOriginAllowedByManifest(manifest, url) {
  const allowlist = navigationAllowlist(manifest)
  if (!allowlist.length) return false
  const parsed = parseHttpUrl(url)
  if (!parsed) return false
  return allowlist.includes(parsed.origin)
}

/**
 * 受管应用页面内导航分类（main webappViewManager 的 will-navigate 用；
 * 与 previewUrlAuth 同一职责但策略不同——受管应用允许白名单内跨 origin
 * 跳转（SSO），白名单外 http(s) 转系统浏览器，其余 deny）。
 * @returns {{ action: 'allow'|'open-external'|'deny', url?: string }}
 */
export function decideManagedNavigation({ manifest, targetUrl } = {}) {
  if (typeof targetUrl !== 'string' || !targetUrl.length || targetUrl.length > MANIFEST_LIMITS.MAX_URL_CHARS || targetUrl.includes('\0')) {
    return { action: 'deny' }
  }
  const parsed = parseHttpUrl(targetUrl)
  if (!parsed) return { action: 'deny' }
  if (isOriginAllowedByManifest(manifest, targetUrl)) return { action: 'allow', url: targetUrl }
  return { action: 'open-external', url: targetUrl }
}

/**
 * 受管应用 window.open 分类：V1 与临时网页一致——一律不在 APP 内开子窗口；
 * http(s) 目标转系统浏览器，其余（file:/javascript:/畸形 URL）直接拒绝。
 */
export function decideManagedWindowOpen({ targetUrl } = {}) {
  const parsed = parseHttpUrl(targetUrl)
  if (!parsed) return { action: 'deny' }
  return { action: 'open-external', url: targetUrl }
}
