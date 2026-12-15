'use strict'

const { Conf } = require('electron-conf')
const { createRuntimeConf } = require('../shared/createRuntimeConf')
const { getDb, persistDb } = require('../db')
const { getProviders, setProviders } = require('../db/providerStorage')
const { getMindCraftUserDataDir } = require('../userDataPath')
const { toAntigravityRuntime } = require('../db/providerStorage/antigravityShape')
const { normalizeAntigravityBaseUrl } = require('./readiness')

function createAntigravityRuntimeConfig({
  conf,
  repository,
  userDataDir = getMindCraftUserDataDir(),
} = {}) {
  const runtimeConf = conf || createRuntimeConf(Conf, { name: 'mindcraft-antigravity' })
  const repo = repository || {
    async read() {
      const db = await getDb({ userDataDir })
      const payload = getProviders(db, 'antigravity')
      return payload.providers.length ? payload : null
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

  async function readPayload() {
    try { return await repo.read() } catch (_) { return null }
  }

  async function readRequestRuntime() {
    const payload = await readPayload()
    const active = payload?.providers?.[payload.activeIdx]
    if (active) {
      // 激活 provider 是传输凭据权威：缺 key/url 时不能向回退渠道借，避免跨渠道发送。
      return { ...toAntigravityRuntime(active), source: 'provider', providerId: active.id || '' }
    }
    return { ...readFallback(), source: 'runtime', providerId: '' }
  }

  async function readPublicConfig() {
    const runtime = await readRequestRuntime()
    return {
      hasApiKey: Boolean(runtime.apiKey),
      baseUrl: runtime.baseUrl,
      model: runtime.model,
      thoughtLevel: runtime.thoughtLevel,
      runMode: runtime.runMode,
      noProxy: runtime.noProxy,
      source: runtime.source,
      providerId: runtime.providerId,
    }
  }

  async function writeApiConfig(patch = {}) {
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

  return { conf: runtimeConf, readRequestRuntime, readPublicConfig, writeApiConfig, readPayload }
}

const defaultAntigravityRuntimeConfig = createAntigravityRuntimeConfig()

module.exports = {
  createAntigravityRuntimeConfig,
  defaultAntigravityRuntimeConfig,
  readAntigravityRequestRuntime: defaultAntigravityRuntimeConfig.readRequestRuntime,
  writeAntigravityRequestRuntime: defaultAntigravityRuntimeConfig.writeApiConfig,
}
