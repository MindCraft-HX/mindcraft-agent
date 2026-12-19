'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const {
  mergeProviderSecrets,
  publicPayload,
  registerProviderChannelHandlers,
} = require('../packages/agent/electron/shared/providerChannelHandlers')

function fakeIpc() {
  const handlers = new Map()
  return {
    handlers,
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
  }
}

const channels = {
  GET_PROVIDERS: 'get', SET_PROVIDERS: 'set', ACTIVATE_PROVIDER: 'activate',
  GET_AUTH_MODE: 'get-auth', SET_AUTH_MODE: 'set-auth',
}

test('public provider payload redacts every credential projection and preserves editing metadata', () => {
  const result = publicPayload({
    activeIdx: 0,
    providers: [{
      id: 'a', name: 'A', key: 'top-secret',
      settingsConfig: {
        env: { GEMINI_API_KEY: 'env-secret', OTHER: 'preserved' },
        gateway: { customHeaders: {
          'x-goog-api-key': 'header-secret', 'x-api-key': 'header-secret-2',
          'proxy-authorization': 'header-secret-3', 'x-team': 'yes',
        } },
      },
      meta: { api_key: 'meta-secret', nested: { access_token: 'token-secret', keep: true } },
      metadata: { ccSwitch: { rawSettings: '{"apiKey":"duplicate-secret"}', appType: 'agy' } },
    }],
  })
  assert.equal(result.providers[0].hasApiKey, true)
  assert.equal(result.providers[0].key, '')
  assert.equal(result.providers[0].settingsConfig.env.GEMINI_API_KEY, '')
  assert.equal(result.providers[0].settingsConfig.env.OTHER, 'preserved')
  assert.equal(result.providers[0].settingsConfig.gateway.customHeaders['x-goog-api-key'], '')
  assert.equal(result.providers[0].settingsConfig.gateway.customHeaders['x-team'], 'yes')
  assert.equal(result.providers[0].settingsConfig.gateway.customHeaders['x-api-key'], '')
  assert.equal(result.providers[0].settingsConfig.gateway.customHeaders['proxy-authorization'], '')
  assert.equal(result.providers[0].meta.api_key, '')
  assert.equal(result.providers[0].meta.nested.access_token, '')
  assert.equal(result.providers[0].meta.nested.keep, true)
  assert.equal(result.providers[0].metadata.ccSwitch.rawSettings, undefined)
  assert.equal(result.providers[0].metadata.ccSwitch.appType, 'agy')
  assert.doesNotMatch(JSON.stringify(result), /top-secret|env-secret|header-secret|duplicate-secret|meta-secret|token-secret/)
})

test('vendor-prefixed credential env keys are redacted and restored on save', () => {
  const stored = {
    activeIdx: 0,
    providers: [{
      id: 'claude-row',
      name: 'Claude',
      key: 'top-secret',
      config: {
        env: {
          ANTHROPIC_AUTH_TOKEN: 'anthropic-token-secret',
          ANTHROPIC_API_KEY: 'anthropic-api-secret',
          ANTHROPIC_BASE_URL: 'https://api.example.invalid',
        },
      },
    }],
  }
  const pub = publicPayload(stored)
  assert.equal(pub.providers[0].key, '')
  assert.equal(pub.providers[0].hasApiKey, true)
  assert.equal(pub.providers[0].config.env.ANTHROPIC_AUTH_TOKEN, '')
  assert.equal(pub.providers[0].config.env.ANTHROPIC_API_KEY, '')
  assert.equal(pub.providers[0].config.env.ANTHROPIC_BASE_URL, 'https://api.example.invalid')
  assert.doesNotMatch(JSON.stringify(pub), /top-secret|anthropic-token-secret|anthropic-api-secret/)

  const merged = mergeProviderSecrets(pub.providers, stored.providers)
  assert.equal(merged[0].key, 'top-secret')
  assert.equal(merged[0].config.env.ANTHROPIC_AUTH_TOKEN, 'anthropic-token-secret')
  assert.equal(merged[0].config.env.ANTHROPIC_API_KEY, 'anthropic-api-secret')
})

test('blank public secrets restore the matching stored provider without borrowing another provider', () => {
  const previous = [
    { id: 'a', key: 'key-a', settingsConfig: { env: { GEMINI_API_KEY: 'env-a' } } },
    { id: 'b', key: 'key-b', settingsConfig: { env: { GEMINI_API_KEY: 'env-b' } } },
  ]
  const merged = mergeProviderSecrets([
    { id: 'a', key: '', settingsConfig: { env: { GEMINI_API_KEY: '' } } },
    { id: 'b', key: 'replacement-b', settingsConfig: { env: { GEMINI_API_KEY: '' } } },
  ], previous)
  assert.equal(merged[0].key, 'key-a')
  assert.equal(merged[0].settingsConfig.env.GEMINI_API_KEY, 'env-a')
  assert.equal(merged[1].key, 'replacement-b')
  assert.equal(merged[1].settingsConfig.env.GEMINI_API_KEY, 'env-b')
})

test('SET edits cannot activate a channel; ACTIVATE is explicit and selects API mode', async () => {
  let stored = {
    providers: [{ id: 'a', name: 'A', key: 'key-a' }, { id: 'b', name: 'B', key: 'key-b' }],
    activeIdx: 0,
  }
  let authMode = 'account'
  const { ipcMain, handlers } = fakeIpc()
  registerProviderChannelHandlers({
    ipcMain, channels,
    readPayload: async () => stored,
    writePayload: async payload => { stored = payload; return { ok: true } },
    getAuthMode: () => authMode,
    setAuthMode: mode => { authMode = mode },
  })
  const publicRows = (await handlers.get('get')()).providers
  const edited = publicRows.map((provider, index) => index === 0 ? provider : { ...provider, name: 'B edited' })
  const setResult = await handlers.get('set')(null, { providers: edited, activeIdx: 1 })
  assert.equal(setResult.ok, true)
  assert.equal(stored.activeIdx, 0)
  assert.equal(stored.providers[0].key, 'key-a')
  assert.equal(stored.providers[1].name, 'B edited')
  assert.equal(authMode, 'account')

  const activated = await handlers.get('activate')(null, { providers: edited, activeIdx: 1 })
  assert.equal(activated.ok, true)
  assert.equal(stored.activeIdx, 1)
  assert.equal(authMode, 'apiKey')
})

test('deleting the active row leaves no implicit fallback activation', async () => {
  let stored = { providers: [{ id: 'a', key: 'key-a' }, { id: 'b', key: 'key-b' }], activeIdx: 0 }
  const { ipcMain, handlers } = fakeIpc()
  registerProviderChannelHandlers({
    ipcMain, channels,
    readPayload: async () => stored,
    writePayload: async payload => { stored = payload; return { ok: true } },
  })
  const rows = (await handlers.get('get')()).providers
  const result = await handlers.get('set')(null, { providers: [rows[1]] })
  assert.equal(result.ok, true)
  assert.equal(stored.activeIdx, -1)
  assert.equal(stored.providers[0].key, 'key-b')
})
