'use strict'

const http = require('http')
const https = require('https')
const { probeAntigravityLoginStatus } = require('./cliCapabilities')
const { toGeminiRuntimeBaseUrl } = require('../shared/channelProbe')

const OFFICIAL_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com'
const LAST_GOOD_GRACE_MS = 5 * 60 * 1000
const LAST_GOOD_MAX_ENTRIES = 16
const DEFAULT_PROBE_RETRY_DELAY_MS = 300
const NON_RETRYABLE_ERRORS = new Set([
  'invalid_endpoint_url',
  'unsupported_endpoint_protocol',
  'ENOTFOUND',
  'EAI_NONAME',
])

// 按归一化端点 URL 记录最近一次探测成功时间（上限 16 条，超限淘汰最旧项）。
// 仅供并发瞬时抖动优雅降级，切渠道或单测可调 clearAntigravityEndpointCache() 清理。
const lastGoodEndpoints = new Map()

function clearAntigravityEndpointCache() {
  lastGoodEndpoints.clear()
}

function recordLastGoodEndpoint(normalizedUrl, now) {
  if (!normalizedUrl) return
  if (lastGoodEndpoints.has(normalizedUrl)) lastGoodEndpoints.delete(normalizedUrl)
  lastGoodEndpoints.set(normalizedUrl, now)
  while (lastGoodEndpoints.size > LAST_GOOD_MAX_ENTRIES) {
    const oldestKey = lastGoodEndpoints.keys().next().value
    if (oldestKey === undefined) break
    lastGoodEndpoints.delete(oldestKey)
  }
}

function hasRecentGoodEndpoint(normalizedUrl, now, graceMs = LAST_GOOD_GRACE_MS) {
  const ts = lastGoodEndpoints.get(normalizedUrl)
  if (!Number.isFinite(ts)) return false
  if (now - ts <= graceMs) return true
  lastGoodEndpoints.delete(normalizedUrl)
  return false
}

function isTransientProbeFailure(result) {
  if (!result || result.ok) return false
  if (typeof result.status === 'number' && result.status >= 500) return true
  const code = String(result.error || '').trim()
  if (!code) return false
  return !NON_RETRYABLE_ERRORS.has(code)
}

function normalizeAntigravityBaseUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '').replace(/\/v1beta$/i, '')
}

function probeAntigravityEndpointOnce(target, { timeoutMs = 3000, requestImpl = null } = {}) {
  return new Promise(resolve => {
    const transport = target.protocol === 'https:' ? https : http
    const requestFactory = requestImpl || transport.request
    let settled = false
    const finish = value => {
      if (settled) return
      settled = true
      resolve(value)
    }
    const request = requestFactory(target, { method: 'GET', timeout: timeoutMs }, response => {
      const status = Number(response.statusCode) || 0
      response.resume()
      finish({ reachable: true, ok: status < 500, status })
    })
    request.once('timeout', () => request.destroy(new Error('endpoint_probe_timeout')))
    request.once('error', error => finish({ reachable: false, ok: false, error: error.code || error.message || 'endpoint_probe_failed' }))
    request.end()
  })
}

async function probeAntigravityEndpoint(baseUrl, {
  timeoutMs = 3000,
  requestImpl = null,
  retryDelayMs = DEFAULT_PROBE_RETRY_DELAY_MS,
  graceMs = LAST_GOOD_GRACE_MS,
  nowImpl = Date.now,
} = {}) {
  const normalized = toGeminiRuntimeBaseUrl(normalizeAntigravityBaseUrl(baseUrl))
  let target
  try { target = new URL(normalized) } catch (_) {
    return { reachable: false, ok: false, error: 'invalid_endpoint_url' }
  }
  if (!['http:', 'https:'].includes(target.protocol)) {
    return { reachable: false, ok: false, error: 'unsupported_endpoint_protocol' }
  }

  let result = await probeAntigravityEndpointOnce(target, { timeoutMs, requestImpl })
  if (result.ok) {
    recordLastGoodEndpoint(normalized, nowImpl())
    return result
  }

  if (isTransientProbeFailure(result)) {
    if (retryDelayMs > 0) {
      await new Promise(resolve => setTimeout(resolve, retryDelayMs))
    }
    result = await probeAntigravityEndpointOnce(target, { timeoutMs, requestImpl })
    if (result.ok) {
      recordLastGoodEndpoint(normalized, nowImpl())
      return result
    }
    if (isTransientProbeFailure(result) && hasRecentGoodEndpoint(normalized, nowImpl(), graceMs)) {
      return {
        reachable: true,
        ok: true,
        degradedFromLastGood: true,
        ...(typeof result.status === 'number' ? { status: result.status } : {}),
        ...(result.error ? { lastError: result.error } : {}),
      }
    }
  }

  return result
}

/**
 * API Key 模式只要求 key + 端点可达；账号登录态是另一套互斥的使用路径。
 * 未走 API key 时只执行 login --status，绝不触发 login/logout 或对话进程。
 */
async function checkAntigravityReadiness({
  executablePath,
  apiKey = '',
  baseUrl = '',
  authMode = '',
  providerId = '',
  probeEndpoint = probeAntigravityEndpoint,
  probeLoginStatus = probeAntigravityLoginStatus,
  env = process.env,
  execFileImpl,
} = {}) {
  const key = String(apiKey || '').trim()
  const customBaseUrl = normalizeAntigravityBaseUrl(baseUrl)
  const explicitApiMode = authMode === 'apiKey'
  if (explicitApiMode || (!authMode && key)) {
    if (!key) {
      // 没有启用中的渠道：真实原因不是“Key 没填”，分开报。只看有没有使用中的渠道——全新环境连渠道列表都还没有
      // （source 是 runtime），同样是“没有启用中的渠道”，不说成“没有 API Key”（2026-12-18 真机验证后更正：
      // 之前只认 source=provider，全新环境仍然报 api_key_missing）。
      const hasChannel = Boolean(String(providerId || '').trim())
      return { ready: false, mode: 'api_key_official', baseUrl: customBaseUrl || OFFICIAL_GEMINI_BASE_URL, reason: hasChannel ? 'api_key_missing' : 'no_active_channel' }
    }
    const endpoint = customBaseUrl || OFFICIAL_GEMINI_BASE_URL
    const probe = await probeEndpoint(endpoint)
    return {
      ready: Boolean(probe.ok),
      mode: customBaseUrl ? 'api_key_endpoint' : 'api_key_official',
      baseUrl: endpoint,
      endpoint: probe,
      reason: probe.ok ? '' : 'endpoint_unavailable',
    }
  }
  if (!authMode && customBaseUrl) {
    return { ready: false, mode: 'api_key_endpoint', baseUrl: customBaseUrl, reason: 'api_key_missing' }
  }
  if (!executablePath) return { ready: false, mode: authMode === 'account' ? 'account' : 'subscription', reason: 'cli_not_found' }
  const login = await probeLoginStatus(executablePath, { env, ...(execFileImpl ? { execFileImpl } : {}) })
  return {
    ready: login.loggedIn === true,
    mode: authMode === 'account' ? 'account' : 'subscription',
    login,
    reason: login.loggedIn ? '' : (login.status === 'error' ? 'login_status_failed' : (authMode === 'account' ? 'account_not_logged_in' : 'subscription_not_logged_in')),
  }
}

module.exports = {
  OFFICIAL_GEMINI_BASE_URL,
  LAST_GOOD_GRACE_MS,
  clearAntigravityEndpointCache,
  normalizeAntigravityBaseUrl,
  probeAntigravityEndpoint,
  checkAntigravityReadiness,
}
