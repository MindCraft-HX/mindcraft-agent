'use strict'

/**
 * webappPolicy（CJS）——受管应用导航策略的 main 侧事实源。
 *
 * 与 renderer 协议 src/workbench/webapp/protocol/workspaceManifest.mjs
 * 同口径（parity 测试 tests/workbench-webapp-policy-parity.test.mjs 锁定）：
 * - startUrl/origin 解析：http(s)、拒绝内嵌凭证；
 * - startUrl 的 origin 必须落在 allowedOrigins 内；
 * - 导航白名单 = allowedOrigins ∪ ssoOrigins：白名单内 allow，
 *   白名单外 http(s) 转系统浏览器，其余 deny；
 * - window.open 一律不在 APP 内开子窗口。
 *
 * main 不 import ESM（运行时约束），因此以本镜像为准；行为漂移由 parity
 * 测试兜底。URL/标题绝不落日志（调用方只记错误码）。
 */

const WORKSPACE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/
const MAX_URL_CHARS = 4096
const MAX_ORIGINS = 8

function parseHttpUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_URL_CHARS) return null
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

function parseOrigins(values) {
  const out = []
  const seen = new Set()
  for (const value of Array.isArray(values) ? values : []) {
    if (out.length >= MAX_ORIGINS) break
    const url = parseHttpUrl(value)
    if (!url || seen.has(url.origin)) continue
    seen.add(url.origin)
    out.push(url.origin)
  }
  return out
}

/**
 * 归一化受管应用策略载荷（openWorkspace 时 renderer 提交的 manifest 子集）。
 * 返回 { workspaceId, startUrl, allowlist }；非法返回 null。
 */
function normalizeManagedAppPolicy(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (typeof raw.workspaceId !== 'string' || !WORKSPACE_ID_PATTERN.test(raw.workspaceId)) return null
  const startUrl = parseHttpUrl(raw.startUrl)
  if (!startUrl) return null
  const allowedOrigins = parseOrigins(raw.allowedOrigins)
  if (!allowedOrigins.length || !allowedOrigins.includes(startUrl.origin)) return null
  const ssoOrigins = parseOrigins(raw.ssoOrigins)
  return {
    workspaceId: raw.workspaceId,
    startUrl: startUrl.toString(),
    allowlist: [...new Set([...allowedOrigins, ...ssoOrigins])],
  }
}

/** 导航分类：allow（白名单内）/ open-external（白名单外 http(s)）/ deny。 */
function decideManagedNavigation({ policy, targetUrl } = {}) {
  if (typeof targetUrl !== 'string' || !targetUrl.length || targetUrl.length > MAX_URL_CHARS || targetUrl.includes('\0')) {
    return { action: 'deny' }
  }
  const url = parseHttpUrl(targetUrl)
  if (!url) return { action: 'deny' }
  const allowlist = Array.isArray(policy?.allowlist) ? policy.allowlist : []
  if (allowlist.includes(url.origin)) return { action: 'allow', url: targetUrl }
  return { action: 'open-external', url: targetUrl }
}

/** window.open 分类：http(s) 转系统浏览器，其余 deny（不(APP)内开子窗口）。 */
function decideManagedWindowOpen({ targetUrl } = {}) {
  const url = parseHttpUrl(targetUrl)
  if (!url) return { action: 'deny' }
  return { action: 'open-external', url: targetUrl }
}

module.exports = { normalizeManagedAppPolicy, decideManagedNavigation, decideManagedWindowOpen }
