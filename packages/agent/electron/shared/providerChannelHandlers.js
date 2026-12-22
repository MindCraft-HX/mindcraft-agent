'use strict'

const { isSecretSettingKey } = require('../db/providerStorage/ccSwitchCodec')
const { invalidateProviderQuotaCache } = require('./channelQuota')

function clone(value) {
  return value && typeof value === 'object'
    ? JSON.parse(JSON.stringify(value))
    : value
}

function isSecretKey(key, parentKey = '') {
  if (isSecretSettingKey(key, parentKey)) return true
  // Vendor-prefixed credential keys (e.g. ANTHROPIC_AUTH_TOKEN / OPENAI_API_KEY).
  const normalized = String(key || '').trim().toLowerCase()
  return /(?:^|[_-])(?:api[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|secret|password)$/.test(normalized)
}

function redactSecrets(value, parentKey = '') {
  if (Array.isArray(value)) return value.map(item => redactSecrets(item, parentKey))
  if (!value || typeof value !== 'object') return value
  const result = {}
  for (const [key, item] of Object.entries(value)) {
    if (key === 'rawSettings') continue
    result[key] = isSecretKey(key, parentKey) ? '' : redactSecrets(item, key)
  }
  return result
}

function containsSecret(value, parentKey = '') {
  if (Array.isArray(value)) return value.some(item => containsSecret(item, parentKey))
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(([key, item]) => (
    isSecretKey(key, parentKey) ? Boolean(String(item || '').trim()) : containsSecret(item, key)
  ))
}

function publicProvider(provider) {
  const sanitized = redactSecrets(clone(provider) || {})
  sanitized.key = ''
  sanitized.hasApiKey = containsSecret(provider)
  return sanitized
}

function publicPayload(payload) {
  return {
    providers: (Array.isArray(payload?.providers) ? payload.providers : []).map(publicProvider),
    activeIdx: Number.isInteger(payload?.activeIdx) ? payload.activeIdx : -1,
  }
}

/**
 * 完整渠道行（含明文密钥与 settingsConfig 等全部字段）：只有编辑弹窗显式传
 * `{ includeSecrets: true }` 时才返回；列表/默认 GET_PROVIDERS 仍走 publicPayload。
 * 深拷贝一份，避免渲染端拿到的引用影响主进程读出的对象。
 */
function fullPayload(payload) {
  return {
    providers: (Array.isArray(payload?.providers) ? payload.providers : []).map(clone),
    activeIdx: Number.isInteger(payload?.activeIdx) ? payload.activeIdx : -1,
  }
}

/** Blank credential fields in an edited public provider mean "keep the stored secret". */
function restoreSecrets(incoming, previous, { clearSecret = false, parentKey = '' } = {}) {
  if (Array.isArray(incoming)) {
    return incoming.map((item, index) => restoreSecrets(item, previous?.[index], { clearSecret, parentKey }))
  }
  if (!incoming || typeof incoming !== 'object') return incoming
  const result = {}
  for (const [key, value] of Object.entries(incoming)) {
    if (key === 'hasApiKey' || key === 'clearApiKey') continue
    if (isSecretKey(key, parentKey)) {
      const next = String(value || '').trim()
      result[key] = !clearSecret && !next && previous?.[key] !== undefined
        ? previous[key]
        : value
    } else {
      result[key] = restoreSecrets(value, previous?.[key], { clearSecret, parentKey: key })
    }
  }
  // Legacy UI/runtime uses top-level key while CC Switch settings carry apiKey/env credentials.
  if (!clearSecret && !String(result.key || '').trim() && previous?.key) result.key = previous.key
  return result
}

/**
 * Where the stored secrets for an incoming provider live. A provider keeps its own
 * identity; a copied provider has none yet and names the row it was copied from,
 * so the renderer never needs the plaintext key to duplicate a channel.
 */
function secretSourceFor(provider, previous = [], previousById) {
  if (previousById.has(provider?.id)) return previousById.get(provider.id)
  if (!provider?.id && provider?.copyFromId && previousById.has(provider.copyFromId)) {
    return previousById.get(provider.copyFromId)
  }
  if (!provider?.id && Number.isInteger(provider?.copyFromIndex)) return previous[provider.copyFromIndex]
  return undefined
}

const COPY_ROUTING_FIELDS = ['copyFromId', 'copyFromIndex']

function mergeProviderSecrets(incoming, previous) {
  const previousList = Array.isArray(previous) ? previous : []
  const previousById = new Map(previousList.filter(p => p?.id).map(p => [p.id, p]))
  return (incoming || []).map(provider => {
    const merged = restoreSecrets(
      clone(provider) || {},
      secretSourceFor(provider, previousList, previousById),
      { clearSecret: provider?.clearApiKey === true },
    )
    // Copy routing only travels renderer → this merge step; it is never stored.
    for (const field of COPY_ROUTING_FIELDS) delete merged[field]
    return merged
  })
}

function normalizeProviderList(data) {
  return Array.isArray(data?.providers)
    ? data.providers.filter(provider => provider && typeof provider === 'object').map(clone)
    : []
}

/**
 * Shared multi-channel IPC. SET_PROVIDERS edits the list but never silently activates
 * another channel; ACTIVATE_PROVIDER is the only operation that changes activeIdx.
 */
function registerProviderChannelHandlers({
  ipcMain,
  channels,
  readPayload,
  writePayload,
  onChanged = async () => {},
  getAuthMode = () => 'apiKey',
  setAuthMode = async () => {},
}) {
  const providerId = String(channels?.GET_PROVIDERS || '').split(':')[0]
  // 默认仍返回 public 行（密钥脱敏 + hasApiKey）；只有显式 { includeSecrets: true } 才返回完整行，
  // 供设置页“编辑渠道”草稿回显真实 Key / settingsConfig；保存仍走 SET_PROVIDERS 的合并语义。
  ipcMain.handle(channels.GET_PROVIDERS, async (_, options = {}) => {
    const payload = await readPayload()
    return options?.includeSecrets === true ? fullPayload(payload) : publicPayload(payload)
  })
  ipcMain.handle(channels.SET_PROVIDERS, async (_, data = {}) => {
    const previous = await readPayload()
    const previousProviders = previous?.providers || []
    const previousActive = previousProviders[previous?.activeIdx]
    const providers = mergeProviderSecrets(normalizeProviderList(data), previousProviders)
    const activeIdx = previousActive?.id
      ? providers.findIndex(provider => provider.id === previousActive.id)
      : -1
    const result = await writePayload({ providers, activeIdx })
    if (result?.ok === false) return result
    invalidateProviderQuotaCache(providerId)
    await onChanged({ reason: 'providers-updated' })
    return { ok: true, ...publicPayload(await readPayload()) }
  })
  ipcMain.handle(channels.ACTIVATE_PROVIDER, async (_, data = {}) => {
    const previous = await readPayload()
    const providers = mergeProviderSecrets(normalizeProviderList(data), previous?.providers || [])
    const activeIdx = Number.isInteger(data?.activeIdx) ? data.activeIdx : -1
    if (activeIdx < 0 || activeIdx >= providers.length) return { ok: false, error: 'invalid_active_provider' }
    const result = await writePayload({ providers, activeIdx })
    if (result?.ok === false) return result
    await setAuthMode('apiKey')
    invalidateProviderQuotaCache(providerId)
    await onChanged({ reason: 'provider-activated' })
    return { ok: true, ...publicPayload(await readPayload()) }
  })
  ipcMain.handle(channels.GET_AUTH_MODE, async () => ({ authMode: await getAuthMode() === 'account' ? 'account' : 'apiKey' }))
  ipcMain.handle(channels.SET_AUTH_MODE, async (_, payload = {}) => {
    const authMode = (typeof payload === 'string' ? payload : payload.authMode) === 'account' ? 'account' : 'apiKey'
    await setAuthMode(authMode)
    invalidateProviderQuotaCache(providerId)
    await onChanged({ reason: 'auth-mode-changed' })
    return { ok: true, authMode }
  })
}

module.exports = {
  containsSecret,
  fullPayload,
  mergeProviderSecrets,
  publicPayload,
  publicProvider,
  redactSecrets,
  registerProviderChannelHandlers,
  restoreSecrets,
}
