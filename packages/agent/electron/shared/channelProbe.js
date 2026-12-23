'use strict'

/**
 * 渠道连通性探测与模型列表（四家运营商渠道的“测试连接 / 获取模型列表”共用协议核心）。
 *
 * 一次请求同时回答两件事：地址 + Key 是否可用，以及端点上有哪些模型。
 * 只认协议，不认渠道名：调用方传 `protocol: 'anthropic' | 'openai' | 'gemini'`。
 *   anthropic —— `GET {base or https://api.anthropic.com}/v1/models`，请求头 `x-api-key` + `anthropic-version`
 *   gemini    —— `GET {base or https://generativelanguage.googleapis.com}/v1beta/models`，请求头 `x-goog-api-key`
 *   openai    —— OpenAI 兼容协议：`GET {base}/models`，`Authorization: Bearer`
 *                返回 `{data:[{id}]}`、`{models:[{name}]}`（Ollama）或 `{models:[{slug, display_name}]}`
 *
 * 兼容旧调用：`kind: 'antigravity' | 'codebuddy'` 仍映射到对应协议。
 *
 * 本模块不依赖 Electron，也不写日志；返回值与错误文本里不会出现 Key（端点回显的 Key 会被替换掉）。
 * `base` 一律是基址：不带 `/v1beta`、不带 `/chat/completions`、不带 `/responses`。
 */

const GEMINI_DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com'
const ANTHROPIC_DEFAULT_BASE_URL = 'https://api.anthropic.com'
const ANTHROPIC_VERSION = '2023-06-01'
const PROBE_TIMEOUT_MS = 10000
const ERROR_TEXT_LIMIT = 200
const MINDCRAFT_GATEWAY_HOST = 'api.mindcraft.com.cn'
const MINDCRAFT_ROOT_PROXY_PATH = '/antigravity'

const PROBE_PROTOCOLS = ['anthropic', 'openai', 'gemini']

function isHttpUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch (_) {
    return false
  }
}

/**
 * 去掉协议路径后缀（/v1beta、/chat/completions、/responses）和末尾斜杠，得到基址。
 * `{ anthropic: true }` 额外去掉末尾 `/messages` 与 `/v1`（Anthropic 的 `/v1/models` 由基址拼接）。
 */
function toProbeBaseUrl(value, { anthropic = false } = {}) {
  let base = String(value || '').trim().replace(/\s+/g, '').replace(/\/+$/, '')
  if (anthropic) {
    base = base.replace(/\/messages$/i, '').replace(/\/+$/, '')
    base = base.replace(/\/v1$/i, '').replace(/\/+$/, '')
    return base
  }
  return base
    .replace(/\/v1beta$/i, '').replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '').replace(/\/+$/, '')
    .replace(/\/responses$/i, '').replace(/\/+$/, '')
}

/**
 * MindCraft 统一网关 `api.mindcraft.com.cn/codingplan_v1` 已在 Nginx 层预拼 `/v1/`：
 * - OpenAI 协议直接走 `/codingplan_v1/{models,responses,chat/completions}`；
 * - Gemini（客户端固定拼 `/v1beta/...`）与 Anthropic（SDK/CLI 固定拼 `/v1/messages`、`/v1/models`）
 *   需在运行时与探测层无感重写到同域根路径入口 `${origin}/antigravity`，保留渠道保存的展示地址不变。
 */
function resolveMindcraftCodingPlanRootBase(rawUrl) {
  const cleaned = String(rawUrl || '')
    .trim()
    .replace(/\s+/g, '')
    .replace(/\/+$/, '')
    .replace(/\/messages$/i, '')
    .replace(/\/v1beta$/i, '')
    .replace(/\/+$/, '')
  if (!cleaned) return ''
  let parsed
  try {
    parsed = new URL(cleaned)
  } catch (_) {
    return ''
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
  if (parsed.hostname.toLowerCase() !== MINDCRAFT_GATEWAY_HOST) return ''
  const lowerPath = parsed.pathname.replace(/\/+$/, '').toLowerCase()
  if (lowerPath === '/codingplan_v1' || lowerPath === '/codingplan_v1/v1') {
    return `${parsed.origin}${MINDCRAFT_ROOT_PROXY_PATH}`
  }
  return ''
}

function toGeminiRuntimeBaseUrl(value) {
  const normalized = String(value || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1beta$/i, '')
    .replace(/\/+$/, '')
  if (!normalized) return ''
  return resolveMindcraftCodingPlanRootBase(normalized) || normalized
}

function toAnthropicRuntimeBaseUrl(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  return resolveMindcraftCodingPlanRootBase(raw) || raw
}

function geminiModelsUrl(baseUrl) {
  return `${toGeminiRuntimeBaseUrl(toProbeBaseUrl(baseUrl))}/v1beta/models`
}

function openAiModelsUrl(baseUrl) {
  return `${toProbeBaseUrl(baseUrl)}/models`
}

function anthropicModelsUrl(baseUrl) {
  const base = toProbeBaseUrl(toAnthropicRuntimeBaseUrl(baseUrl), { anthropic: true }) || ANTHROPIC_DEFAULT_BASE_URL
  return `${base}/v1/models`
}

function resolveProbeProtocol({ protocol = '', kind = '' } = {}) {
  const normalizedProtocol = String(protocol || '').trim().toLowerCase()
  if (PROBE_PROTOCOLS.includes(normalizedProtocol)) return normalizedProtocol
  const normalizedKind = String(kind || '').trim().toLowerCase()
  if (normalizedKind === 'antigravity' || normalizedKind === 'gemini') return 'gemini'
  if (normalizedKind === 'claude' || normalizedKind === 'anthropic') return 'anthropic'
  return 'openai'
}

function uniqueModelIds(values) {
  const seen = new Set()
  const result = []
  for (const value of Array.isArray(values) ? values : []) {
    const id = String(typeof value === 'string' ? value : (value && value.id) || '').trim()
    if (id && !seen.has(id)) {
      seen.add(id)
      result.push(id)
    }
  }
  return result
}

/**
 * 渠道声明的模型清单（严格保持用户在渠道里排好的顺序）；供输入框的模型下拉使用。
 * 仅当旧数据的默认模型 `model` 不在 `models` 中时才补到头部兼容。
 */
function channelModelOptions({ model = '', models = [] } = {}) {
  const ids = uniqueModelIds(Array.isArray(models) ? models : [])
  const defaultId = String(typeof model === 'string' ? model : (model && model.id) || '').trim()
  if (defaultId && !ids.includes(defaultId)) ids.unshift(defaultId)
  return ids
}

/** Gemini `models.list` 响应 → `[{ id, name }]`；只保留能 generateContent 的条目。 */
function normalizeGeminiModels(body) {
  const list = Array.isArray(body?.models) ? body.models : []
  return list
    .filter(item => item && typeof item === 'object')
    .filter(item => !Array.isArray(item.supportedGenerationMethods)
      || item.supportedGenerationMethods.includes('generateContent'))
    .map(item => ({
      id: String(item.name || '').trim().replace(/^models\//, ''),
      name: String(item.displayName || '').trim(),
    }))
    .filter(item => item.id)
    .map(item => ({ id: item.id, name: item.name && item.name !== item.id ? item.name : '' }))
}

/**
 * OpenAI `GET /models` 响应 → `[{ id, name }]`。三种形态都认：
 *   `{data:[{id, display_name?}]}`        OpenAI / Anthropic `{data:[{id, display_name}]}`
 *   `{models:[{name}]}`                   Ollama
 *   `{models:[{slug, display_name}]}`     部分 Responses 端点的 /api/v1/models 形态
 */
function normalizeOpenAiModels(body) {
  const list = Array.isArray(body?.data) ? body.data
    : (Array.isArray(body?.models) ? body.models : [])
  return list
    .filter(item => item && typeof item === 'object')
    .map((item) => {
      const id = String(item.id || item.name || item.slug || '').trim()
      const name = String(item.display_name || item.displayName || '').trim()
      return { id, name: name && name !== id ? name : '' }
    })
    .filter(item => item.id)
}

/** 端点回显的错误文本：截短，并把 Key 的任何出现替换掉。 */
function publicErrorText(text, secrets = []) {
  let result = String(text || '')
  for (const secret of secrets) {
    if (secret) result = result.split(secret).join('***')
  }
  return result.replace(/\s+/g, ' ').trim().slice(0, ERROR_TEXT_LIMIT)
}

function probeTarget(protocol, url) {
  if (protocol === 'gemini') {
    return {
      url: geminiModelsUrl(url || GEMINI_DEFAULT_BASE_URL),
      normalize: normalizeGeminiModels,
      hasDefaultUrl: true,
    }
  }
  if (protocol === 'anthropic') {
    return {
      url: anthropicModelsUrl(url || ANTHROPIC_DEFAULT_BASE_URL),
      normalize: normalizeOpenAiModels,
      hasDefaultUrl: true,
    }
  }
  return {
    url: openAiModelsUrl(url),
    normalize: normalizeOpenAiModels,
    hasDefaultUrl: false,
  }
}

function probeHeaders(protocol, secret) {
  if (protocol === 'gemini') {
    return { 'x-goog-api-key': secret, Accept: 'application/json' }
  }
  if (protocol === 'anthropic') {
    return { 'x-api-key': secret, 'anthropic-version': ANTHROPIC_VERSION, Accept: 'application/json' }
  }
  return { Authorization: `Bearer ${secret}`, Accept: 'application/json' }
}

/**
 * 探测一个渠道。入参 `{ protocol, url, key }`（兼容旧 `{ kind }`；url 为基址，
 * Anthropic / Gemini 留空表示官方默认地址）。
 * 返回 `{ ok, status, elapsed, models, error }`；`error` 是可直接展示的短文本，不含 Key。
 */
async function probeChannel({
  protocol = '',
  kind = '',
  url = '',
  key = '',
  fetchImpl = globalThis.fetch,
  timeoutMs = PROBE_TIMEOUT_MS,
} = {}) {
  const start = Date.now()
  const finish = (ok, extra = {}) => ({ ok, status: extra.status || 0, elapsed: Date.now() - start, models: extra.models || [], error: extra.error || '' })
  const secret = String(key || '').trim()
  if (!secret) return finish(false, { error: 'missing_key' })
  const normalizedProtocol = resolveProbeProtocol({ protocol, kind })
  const baseUrl = toProbeBaseUrl(url, { anthropic: normalizedProtocol === 'anthropic' })
  if (baseUrl && !isHttpUrl(baseUrl)) return finish(false, { error: 'invalid_url' })
  const target = probeTarget(normalizedProtocol, baseUrl)
  if (!target.hasDefaultUrl && !baseUrl) return finish(false, { error: 'missing_url' })
  if (typeof fetchImpl !== 'function') return finish(false, { error: 'network' })

  const headers = probeHeaders(normalizedProtocol, secret)

  try {
    const response = await fetchImpl(target.url, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) })
    const text = await response.text()
    if (!response.ok) {
      return finish(false, {
        status: response.status,
        error: `HTTP ${response.status}${text ? `: ${publicErrorText(text, [secret])}` : ''}`,
      })
    }
    let body = null
    try { body = JSON.parse(text) } catch (_) { body = null }
    const models = target.normalize(body).map(item => ({ id: item.id, name: item.name }))
    return finish(true, { status: response.status, models })
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError'
    return finish(false, { error: timedOut ? 'timeout' : `network: ${publicErrorText(error?.message || error, [secret])}` })
  }
}

/**
 * 渲染端发来的 `{ providerId, url, key }` → 实际探测目标。
 * Key 留空表示用这一行已保存的 Key（明文只在主进程里取）；地址留空同理。
 */
function resolveProbeTarget(payload = {}, providers = []) {
  const key = String(payload.key || '').trim()
  const url = String(payload.url || '').trim()
  if (key && url) return { key, url }
  const providerId = String(payload.providerId || '').trim()
  const stored = providerId
    ? (Array.isArray(providers) ? providers : []).find(provider => provider && provider.id === providerId)
    : null
  if (!stored) return { key, url }
  return {
    key: key || String(stored.key || '').trim(),
    url: url || String(stored.url || '').trim(),
  }
}

module.exports = {
  ANTHROPIC_DEFAULT_BASE_URL,
  ANTHROPIC_VERSION,
  GEMINI_DEFAULT_BASE_URL,
  PROBE_PROTOCOLS,
  anthropicModelsUrl,
  channelModelOptions,
  geminiModelsUrl,
  normalizeGeminiModels,
  normalizeOpenAiModels,
  openAiModelsUrl,
  probeChannel,
  publicErrorText,
  resolveProbeProtocol,
  resolveProbeTarget,
  toAnthropicRuntimeBaseUrl,
  toGeminiRuntimeBaseUrl,
  toProbeBaseUrl,
  uniqueModelIds,
}
