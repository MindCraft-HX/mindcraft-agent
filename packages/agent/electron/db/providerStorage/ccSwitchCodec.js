'use strict'

/** Pure helpers for structured CC Switch settings/metadata round-trips. */

function isJsonObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function cloneJson(value) {
  if (Array.isArray(value)) return value.map(cloneJson)
  if (isJsonObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneJson(item)]))
  }
  return value
}

function objectValue(value) {
  return isJsonObject(value) ? value : {}
}

function stringValue(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function ownValue(source, key, fallback = undefined) {
  return Object.prototype.hasOwnProperty.call(source || {}, key) ? source[key] : fallback
}

const SECRET_SETTING_KEYS = new Set([
  'apikey', 'api_key', 'api-key', 'key', 'gemini_api_key', 'x-api-key',
  'authorization', 'proxy-authorization', 'x-auth-token', 'auth_token',
  'access_token', 'refresh_token', 'token', 'secret',
])
const SECRET_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'api-key',
  'x-api-key',
  'x-goog-api-key',
  'x-auth-token',
  'auth-token',
])

function isSecretHeader(name) {
  const normalized = String(name || '').trim().toLowerCase()
  return SECRET_HEADER_NAMES.has(normalized) || /(?:^|[-_])api[-_]?key$/.test(normalized)
}

function isSecretSettingKey(name, parentKey = '') {
  const normalized = String(name || '').trim().toLowerCase()
  return SECRET_SETTING_KEYS.has(normalized)
    || (String(parentKey).toLowerCase() === 'customheaders' && isSecretHeader(normalized))
}

/**
 * Redact credentials without discarding the surrounding, editable JSON shape.
 * Unknown preferences, models, gateway options and non-secret headers survive.
 */
function redactCcSwitchSecrets(value, parentKey = '') {
  if (Array.isArray(value)) return value.map(item => redactCcSwitchSecrets(item, parentKey))
  if (!isJsonObject(value)) return value
  const result = {}
  for (const [key, item] of Object.entries(value)) {
    const isSecret = isSecretSettingKey(key, parentKey)
    result[key] = isSecret ? '' : redactCcSwitchSecrets(item, key)
  }
  return result
}

/** Remove MindCraft's import audit data before projecting metadata to legacy/UI. */
function toLegacyCcSwitchMeta(metadata = {}) {
  const meta = cloneJson(objectValue(metadata))
  delete meta.ccSwitch
  if (meta.source === 'cc-switch') delete meta.source
  delete meta.website
  delete meta.note
  return meta
}

function buildCcSwitchMeta(provider = {}, mindcraft = {}, defaults = {}, { includeSecrets = true } = {}) {
  const meta = toLegacyCcSwitchMeta(provider.meta || provider.ccSwitchMeta || {})
  for (const [key, value] of Object.entries(defaults)) {
    if (meta[key] === undefined) meta[key] = value
  }
  meta.mindcraft = {
    ...objectValue(meta.mindcraft),
    ...cloneJson(mindcraft),
  }
  return includeSecrets ? meta : redactCcSwitchSecrets(meta)
}

function normalizeChatCompletionsUrl(value) {
  const url = stringValue(value).replace(/\s+/g, '').replace(/\/+$/, '')
  if (!url || /\/chat\/completions$/i.test(url)) return url
  return `${url}/chat/completions`
}

function toOpenAiRuntimeBaseUrl(value) {
  return stringValue(value).replace(/\s+/g, '').replace(/\/+$/, '').replace(/\/chat\/completions$/i, '').replace(/\/+$/, '')
}

function getCustomHeader(settings, names) {
  const headers = objectValue(objectValue(settings.gateway).customHeaders)
  const wanted = new Set(names.map(name => name.toLowerCase()))
  for (const [name, value] of Object.entries(headers)) {
    if (wanted.has(name.toLowerCase()) && typeof value === 'string') return value.trim()
  }
  return ''
}

module.exports = {
  buildCcSwitchMeta,
  cloneJson,
  getCustomHeader,
  isJsonObject,
  isSecretHeader,
  isSecretSettingKey,
  normalizeChatCompletionsUrl,
  objectValue,
  ownValue,
  redactCcSwitchSecrets,
  stringValue,
  toLegacyCcSwitchMeta,
  toOpenAiRuntimeBaseUrl,
}
