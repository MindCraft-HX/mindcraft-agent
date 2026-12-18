'use strict'

/**
 * 渠道连通性探测与模型列表（Antigravity / WorkBuddy 的“测试连接”“获取模型列表”共用）。
 *
 * 一次请求同时回答两件事：地址 + Key 是否可用，以及端点上有哪些模型。
 *   Antigravity —— Gemini 原生协议：`GET {base}/v1beta/models`，请求头 `x-goog-api-key`
 *   WorkBuddy   —— OpenAI 兼容协议（Chat Completions 或 Responses）：`GET {base}/models`，`Authorization: Bearer`
 *                 两种格式的模型列表是同一个地址；返回 `{data:[{id}]}`（OpenAI 形态）、`{models:[{name}]}`
 *                 （Ollama）或 `{models:[{slug, display_name}]}`（Codex 形态，智谱的 /api/v1/models）都认。
 *
 * 本模块不依赖 Electron，也不写日志；返回值与错误文本里不会出现 Key（端点回显的 Key 会被替换掉）。
 * `base` 一律是基址：不带 `/v1beta`、不带 `/chat/completions`、不带 `/responses`。
 */

const GEMINI_DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com'
const PROBE_TIMEOUT_MS = 10000
const ERROR_TEXT_LIMIT = 200

function isHttpUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch (_) {
    return false
  }
}

/** 去掉协议路径后缀（/v1beta、/chat/completions、/responses）和末尾斜杠，得到基址。 */
function toProbeBaseUrl(value) {
  return String(value || '').trim().replace(/\s+/g, '').replace(/\/+$/, '')
    .replace(/\/v1beta$/i, '').replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '').replace(/\/+$/, '')
    .replace(/\/responses$/i, '').replace(/\/+$/, '')
}

function geminiModelsUrl(baseUrl) {
  return `${toProbeBaseUrl(baseUrl)}/v1beta/models`
}

function openAiModelsUrl(baseUrl) {
  return `${toProbeBaseUrl(baseUrl)}/models`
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

/** 渠道声明的模型，默认模型排在第一位；供输入框的模型下拉使用。 */
function channelModelOptions({ model = '', models = [] } = {}) {
  return uniqueModelIds([model, ...(Array.isArray(models) ? models : [])])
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
 *   `{data:[{id}]}`                       OpenAI
 *   `{models:[{name}]}`                   Ollama
 *   `{models:[{slug, display_name}]}`     Codex 形态（智谱 Responses 端点的 /api/v1/models 就是这种，2026-12-19 实测）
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

function probeTarget(kind, url) {
  if (kind === 'antigravity') return { url: geminiModelsUrl(url || GEMINI_DEFAULT_BASE_URL), normalize: normalizeGeminiModels }
  return { url: openAiModelsUrl(url), normalize: normalizeOpenAiModels }
}

/**
 * 探测一个渠道。入参 `{ kind: 'antigravity' | 'codebuddy', url, key }`（url 为基址，Antigravity 留空表示 Gemini 官方）。
 * 返回 `{ ok, status, elapsed, models, error }`；`error` 是可直接展示的短文本，不含 Key。
 */
async function probeChannel({ kind = '', url = '', key = '', fetchImpl = globalThis.fetch, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const start = Date.now()
  const finish = (ok, extra = {}) => ({ ok, status: extra.status || 0, elapsed: Date.now() - start, models: extra.models || [], error: extra.error || '' })
  const secret = String(key || '').trim()
  if (!secret) return finish(false, { error: 'missing_key' })
  const baseUrl = toProbeBaseUrl(url)
  if (baseUrl && !isHttpUrl(baseUrl)) return finish(false, { error: 'invalid_url' })
  if (kind !== 'antigravity' && !baseUrl) return finish(false, { error: 'missing_url' })
  if (typeof fetchImpl !== 'function') return finish(false, { error: 'network' })

  const target = probeTarget(kind, baseUrl)
  const headers = kind === 'antigravity'
    ? { 'x-goog-api-key': secret, Accept: 'application/json' }
    : { Authorization: `Bearer ${secret}`, Accept: 'application/json' }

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
  GEMINI_DEFAULT_BASE_URL,
  channelModelOptions,
  geminiModelsUrl,
  normalizeGeminiModels,
  normalizeOpenAiModels,
  openAiModelsUrl,
  probeChannel,
  publicErrorText,
  resolveProbeTarget,
  toProbeBaseUrl,
  uniqueModelIds,
}
