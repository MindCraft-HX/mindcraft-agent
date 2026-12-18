'use strict'

const http = require('http')
const https = require('https')
const { probeAntigravityLoginStatus } = require('./cliCapabilities')

const OFFICIAL_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com'

function normalizeAntigravityBaseUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '').replace(/\/v1beta$/i, '')
}

function probeAntigravityEndpoint(baseUrl, { timeoutMs = 3000, requestImpl = null } = {}) {
  const normalized = normalizeAntigravityBaseUrl(baseUrl)
  let target
  try { target = new URL(normalized) } catch (_) {
    return Promise.resolve({ reachable: false, ok: false, error: 'invalid_endpoint_url' })
  }
  if (!['http:', 'https:'].includes(target.protocol)) {
    return Promise.resolve({ reachable: false, ok: false, error: 'unsupported_endpoint_protocol' })
  }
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

/**
 * API Key 模式只要求 key + 端点可达；账号登录态是另一套互斥的使用路径。
 * 未走 API key 时只执行 login --status，绝不触发 login/logout 或对话进程。
 */
async function checkAntigravityReadiness({
  executablePath,
  apiKey = '',
  baseUrl = '',
  authMode = '',
  source = '',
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
      // 渠道列表里没有启用中的渠道（列表为空，或使用中的那条被删了）：真实原因不是“Key 没填”，分开报。
      const noChannel = source === 'provider' && !String(providerId || '').trim()
      return { ready: false, mode: 'api_key_official', baseUrl: customBaseUrl || OFFICIAL_GEMINI_BASE_URL, reason: noChannel ? 'no_active_channel' : 'api_key_missing' }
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
  normalizeAntigravityBaseUrl,
  probeAntigravityEndpoint,
  checkAntigravityReadiness,
}
