'use strict'

const { Conf } = require('electron-conf')
const { createRuntimeConf } = require('../shared/createRuntimeConf')
const { getDb, persistDb } = require('../db')
const { getProviders, setProviders } = require('../db/providerStorage')
const { getMindCraftUserDataDir } = require('../userDataPath')
const { toAntigravityRuntime } = require('../db/providerStorage/antigravityShape')
const { channelModelOptions } = require('../shared/channelProbe')
const { normalizeAntigravityBaseUrl } = require('./readiness')

function createAntigravityRuntimeConfig({
  conf,
  repository,
  userDataDir = getMindCraftUserDataDir(),
} = {}) {
  const runtimeConf = conf || createRuntimeConf(Conf, { name: 'mindcraft-antigravity' })
  let initialProviderRead = true
  let resolvedAuthMode = ''
  const repo = repository || {
    async read() {
      const db = await getDb({ userDataDir })
      const payload = getProviders(db, 'antigravity', readLegacyProviders)
      if (payload.providers.length) {
        // Persist a one-shot legacy backfill as well as opening an existing DB.
        // Subsequent message reads must not rewrite the database every turn.
        if (initialProviderRead) await persistDb()
        initialProviderRead = false
        return payload
      }
      initialProviderRead = false
      return null
    },
    async write(payload) {
      const db = await getDb({ userDataDir })
      const result = setProviders(db, 'antigravity', payload)
      if (!result.ok) throw new Error(result.error || 'Antigravity provider write failed')
      await persistDb()
      return result
    },
  }

  function readFallback() {
    return {
      apiKey: String(runtimeConf.get('antigravityApiKey', '') || '').trim(),
      baseUrl: normalizeAntigravityBaseUrl(runtimeConf.get('antigravityBaseUrl', '')),
      model: String(runtimeConf.get('antigravityModel', '') || '').trim(),
      thoughtLevel: String(runtimeConf.get('antigravityThoughtLevel', '') || '').trim(),
      runMode: String(runtimeConf.get('antigravityRunMode', 'default') || 'default'),
      noProxy: runtimeConf.get('antigravityNoProxy', true) !== false,
    }
  }

  function readLegacyProviders() {
    const legacy = readFallback()
    if (!legacy.apiKey && !legacy.baseUrl && !legacy.model) return null
    return {
      providers: [{
        name: 'Antigravity', key: legacy.apiKey, url: legacy.baseUrl,
        model: legacy.model, thoughtLevel: legacy.thoughtLevel,
        runMode: legacy.runMode, noProxy: legacy.noProxy,
      }],
      activeIdx: 0,
    }
  }

  async function readPayload() {
    try { return await repo.read() } catch (_) { return null }
  }

  function readAuthMode() {
    const stored = String(runtimeConf.get('antigravityAuthMode', '') || '').trim()
    if (stored === 'account' || stored === 'apiKey') return stored
    if (resolvedAuthMode) return resolvedAuthMode
    const fallback = readFallback()
    return fallback.apiKey || fallback.baseUrl ? 'apiKey' : 'account'
  }

  async function ensureAuthMode() {
    const stored = String(runtimeConf.get('antigravityAuthMode', '') || '').trim()
    if (stored === 'account' || stored === 'apiKey') return stored
    if (resolvedAuthMode) return resolvedAuthMode
    const fallback = readFallback()
    const payload = await readPayload()
    const hasApiProvider = payload?.providers?.some(provider => provider?.key || provider?.url)
    return writeAuthMode(hasApiProvider || fallback.apiKey || fallback.baseUrl ? 'apiKey' : 'account')
  }

  function writeAuthMode(mode) {
    const authMode = mode === 'account' ? 'account' : 'apiKey'
    runtimeConf.set('antigravityAuthMode', authMode)
    resolvedAuthMode = authMode
    return authMode
  }

  async function readRequestRuntime() {
    const authMode = await ensureAuthMode()
    const fallback = readFallback()
    if (authMode === 'account') {
      return {
        apiKey: '', baseUrl: '',
        model: String(runtimeConf.get('antigravityAccountModel', fallback.model) || '').trim(),
        thoughtLevel: String(runtimeConf.get('antigravityAccountThoughtLevel', fallback.thoughtLevel) || '').trim(),
        runMode: String(runtimeConf.get('antigravityAccountRunMode', fallback.runMode) || 'default'),
        noProxy: true, authMode, source: 'account', providerId: '',
      }
    }
    const payload = await readPayload()
    const active = payload?.providers?.[payload.activeIdx]
    if (active) {
      // 激活 provider 是传输凭据权威：缺 key/url 时不能向回退渠道借，避免跨渠道发送。
      return { ...toAntigravityRuntime(active), authMode, source: 'provider', providerId: active.id || '' }
    }
    if (payload?.providers?.length) {
      return {
        ...readFallback(), apiKey: '', baseUrl: '', model: '', thoughtLevel: '',
        authMode, source: 'provider', providerId: '',
      }
    }
    return { ...readFallback(), authMode, source: 'runtime', providerId: '' }
  }

  async function readPublicConfig() {
    const runtime = await readRequestRuntime()
    // The composer offers every model the channel in use declares (default first), not a static list.
    const payload = runtime.source === 'provider' ? await readPayload() : null
    const active = payload?.providers?.[payload.activeIdx]
    return {
      hasApiKey: Boolean(runtime.apiKey),
      baseUrl: runtime.baseUrl,
      model: runtime.model,
      modelOptions: channelModelOptions({ model: runtime.model, models: active?.models }),
      thoughtLevel: runtime.thoughtLevel,
      runMode: runtime.runMode,
      noProxy: runtime.noProxy,
      authMode: runtime.authMode,
      source: runtime.source,
      providerId: runtime.providerId,
    }
  }

  async function writeApiConfig(patch = {}) {
    if (patch.authMode !== undefined) writeAuthMode(patch.authMode)
    if (await ensureAuthMode() === 'account') {
      if (patch.model !== undefined) runtimeConf.set('antigravityAccountModel', String(patch.model || '').trim())
      if (patch.thoughtLevel !== undefined || patch.effort !== undefined) runtimeConf.set('antigravityAccountThoughtLevel', String(patch.thoughtLevel ?? patch.effort ?? '').trim())
      if (patch.runMode !== undefined) runtimeConf.set('antigravityAccountRunMode', String(patch.runMode || 'default'))
      return { ok: true, source: 'account', providerId: '' }
    }
    const payload = await readPayload()
    const activeIndex = payload?.activeIdx ?? -1
    if (payload?.providers?.[activeIndex]) {
      const providers = payload.providers.map(provider => ({ ...provider }))
      const active = { ...providers[activeIndex] }
      if (patch.apiKey !== undefined) active.key = String(patch.apiKey || '').trim()
      if (patch.baseUrl !== undefined) active.url = normalizeAntigravityBaseUrl(patch.baseUrl)
      if (patch.model !== undefined) active.model = String(patch.model || '').trim()
      if (patch.thoughtLevel !== undefined || patch.effort !== undefined) active.thoughtLevel = String(patch.thoughtLevel ?? patch.effort ?? '').trim()
      if (patch.runMode !== undefined) active.runMode = String(patch.runMode || 'default')
      if (patch.noProxy !== undefined) active.noProxy = patch.noProxy !== false
      providers[activeIndex] = active
      await repo.write({ providers, activeIdx: activeIndex })
      return { ok: true, source: 'provider', providerId: active.id || '' }
    }

    if (patch.apiKey !== undefined) runtimeConf.set('antigravityApiKey', String(patch.apiKey || '').trim())
    if (patch.baseUrl !== undefined) runtimeConf.set('antigravityBaseUrl', normalizeAntigravityBaseUrl(patch.baseUrl))
    if (patch.model !== undefined) runtimeConf.set('antigravityModel', String(patch.model || '').trim())
    if (patch.thoughtLevel !== undefined || patch.effort !== undefined) runtimeConf.set('antigravityThoughtLevel', String(patch.thoughtLevel ?? patch.effort ?? '').trim())
    if (patch.runMode !== undefined) runtimeConf.set('antigravityRunMode', String(patch.runMode || 'default'))
    if (patch.noProxy !== undefined) runtimeConf.set('antigravityNoProxy', patch.noProxy !== false)
    return { ok: true, source: 'runtime', providerId: '' }
  }

  async function writeProviders(payload) {
    return repo.write(payload)
  }

  return {
    conf: runtimeConf,
    readRequestRuntime,
    readPublicConfig,
    writeApiConfig,
    readPayload,
    writeProviders,
    readAuthMode,
    ensureAuthMode,
    writeAuthMode,
  }
}

const defaultAntigravityRuntimeConfig = createAntigravityRuntimeConfig()

module.exports = {
  createAntigravityRuntimeConfig,
  defaultAntigravityRuntimeConfig,
  readAntigravityRequestRuntime: defaultAntigravityRuntimeConfig.readRequestRuntime,
  writeAntigravityRequestRuntime: defaultAntigravityRuntimeConfig.writeApiConfig,
}
