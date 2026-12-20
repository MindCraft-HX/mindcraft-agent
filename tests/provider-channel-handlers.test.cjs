'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const {
  fullPayload,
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

test('GET_PROVIDERS stays public by default; includeSecrets returns complete Antigravity / WorkBuddy rows with settingsConfig intact', async () => {
  const complete = {
    activeIdx: 1,
    providers: [
      {
        id: 'agy-1',
        name: 'Agy',
        key: 'agy-secret-value',
        url: 'https://api.example.invalid',
        model: 'gemini-a',
        models: ['gemini-a'],
        thoughtLevel: 'high',
        runMode: 'plan',
        noProxy: false,
        settingsConfig: {
          env: { GEMINI_API_KEY: 'agy-secret-value', GOOGLE_GEMINI_BASE_URL: 'https://api.example.invalid', OTHER: 'keep' },
          config: { model: { name: 'gemini-a' }, extra: 'keep' },
          gateway: { wireProtocol: 'genai', models: ['gemini-a'], customHeaders: { 'x-team': 'yes' } },
          extraTop: 'keep',
        },
        meta: { website: 'https://site.example.invalid', mindcraft: { thoughtLevel: 'high', runMode: 'plan', noProxy: false } },
        note: 'agy note',
      },
      {
        id: 'wb-1',
        name: 'WB',
        key: 'wb-secret-value',
        url: 'https://api.example.invalid/v1',
        model: 'GLM-5.4',
        models: [{ id: 'GLM-5.4', custom: 1 }],
        effort: 'high',
        permissionMode: 'auto',
        api: 'openai-responses',
        settingsConfig: {
          vendor: 'WorkBuddy',
          apiKey: 'wb-secret-value',
          extra: 'keep',
          models: [{ id: 'GLM-5.4', custom: 1 }],
        },
        meta: { website: 'https://wb.example.invalid', mindcraft: { permissionMode: 'auto', effort: 'high' } },
        note: 'wb note',
      },
    ],
  }
  let stored = JSON.parse(JSON.stringify(complete))
  const { ipcMain, handlers } = fakeIpc()
  registerProviderChannelHandlers({
    ipcMain,
    channels,
    readPayload: async () => stored,
    writePayload: async payload => { stored = JSON.parse(JSON.stringify(payload)); return { ok: true } },
  })

  // 默认（以及 includeSecrets 非 true）仍是 public 行：顶层 key、settingsConfig 里的秘密都被抹空。
  const pub = await handlers.get('get')()
  assert.equal(pub.providers[0].key, '')
  assert.equal(pub.providers[0].hasApiKey, true)
  assert.equal(pub.providers[0].settingsConfig.env.GEMINI_API_KEY, '')
  assert.equal(pub.providers[0].settingsConfig.env.OTHER, 'keep')
  assert.equal(pub.providers[1].key, '')
  assert.equal(pub.providers[1].hasApiKey, true)
  assert.equal(pub.providers[1].settingsConfig.apiKey, '')
  assert.equal(pub.providers[1].settingsConfig.extra, 'keep')
  assert.doesNotMatch(JSON.stringify(pub), /agy-secret-value|wb-secret-value/)
  assert.deepEqual(await handlers.get('get')(null, {}), pub)
  assert.deepEqual(await handlers.get('get')(null, { includeSecrets: false }), pub)
  assert.deepEqual(await handlers.get('get')(null, { includeSecrets: 'true' }), pub)

  // 编辑弹窗：显式 includeSecrets: true 返回完整行，settingsConfig / meta / 其他字段原样带回。
  const full = await handlers.get('get')(null, { includeSecrets: true })
  assert.deepEqual(full, complete)
  assert.equal(full.providers[0].key, 'agy-secret-value')
  assert.equal(full.providers[0].settingsConfig.env.GEMINI_API_KEY, 'agy-secret-value')
  assert.equal(full.providers[0].settingsConfig.extraTop, 'keep')
  assert.equal(full.providers[1].key, 'wb-secret-value')
  assert.equal(full.providers[1].settingsConfig.apiKey, 'wb-secret-value')
  // 返回深拷贝，不会污染主进程读到的对象。
  full.providers[0].settingsConfig.env.OTHER = 'mutated'
  assert.equal(stored.providers[0].settingsConfig.env.OTHER, 'keep')

  // 公开行保存（Key / settingsConfig 秘密为空）：按 id 从已存完整行恢复顶层与嵌套秘密，只保存用户改的字段。
  const renamed = pub.providers.map((provider, index) => (
    index === 0 ? { ...provider, name: 'Agy renamed' } : { ...provider, note: 'wb changed' }
  ))
  assert.equal((await handlers.get('set')(null, { providers: renamed })).ok, true)
  assert.equal(stored.providers[0].name, 'Agy renamed')
  assert.equal(stored.providers[0].key, 'agy-secret-value')
  assert.equal(stored.providers[0].settingsConfig.env.GEMINI_API_KEY, 'agy-secret-value')
  assert.equal(stored.providers[0].settingsConfig.env.OTHER, 'keep')
  assert.equal(stored.providers[0].settingsConfig.extraTop, 'keep')
  assert.equal(stored.providers[0].thoughtLevel, 'high')
  assert.equal(stored.providers[1].note, 'wb changed')
  assert.equal(stored.providers[1].key, 'wb-secret-value')
  assert.equal(stored.providers[1].settingsConfig.apiKey, 'wb-secret-value')
  assert.equal(stored.providers[1].settingsConfig.extra, 'keep')

  // 完整行编辑：用户改了 Key，settingsConfig 等其他字段随行保存；存储形状归一后新 Key 覆盖嵌套秘密。
  const edited = JSON.parse(JSON.stringify(complete))
  edited.providers[0].name = 'Agy renamed'
  edited.providers[0].key = 'agy-new-secret'
  edited.providers[1].note = 'wb changed'
  edited.providers[1].key = 'wb-new-secret'
  assert.equal((await handlers.get('set')(null, { providers: edited.providers })).ok, true)
  assert.equal(stored.providers[0].key, 'agy-new-secret')
  assert.equal(stored.providers[0].settingsConfig.env.OTHER, 'keep')
  assert.equal(stored.providers[0].settingsConfig.extraTop, 'keep')
  assert.equal(stored.providers[0].thoughtLevel, 'high')
  assert.equal(stored.providers[1].key, 'wb-new-secret')
  assert.equal(stored.providers[1].settingsConfig.extra, 'keep')
  assert.equal(stored.providers[1].settingsConfig.vendor, 'WorkBuddy')

  const { normalizeAntigravityProviderStorageShape } = require('../packages/agent/electron/db/providerStorage/antigravityShape')
  const { normalizeCodebuddyProviderStorageShape } = require('../packages/agent/electron/db/providerStorage/codebuddyShape')
  const agyConfig = normalizeAntigravityProviderStorageShape({
    provider: stored.providers[0], metadata: stored.providers[0].meta,
  }).config
  assert.equal(agyConfig.key, 'agy-new-secret')
  assert.equal(agyConfig.settingsConfig.env.GEMINI_API_KEY, 'agy-new-secret')
  assert.equal(agyConfig.settingsConfig.env.OTHER, 'keep')
  assert.equal(agyConfig.settingsConfig.extraTop, 'keep')
  assert.equal(agyConfig.thoughtLevel, 'high')
  const wbConfig = normalizeCodebuddyProviderStorageShape({
    provider: stored.providers[1], metadata: stored.providers[1].meta,
  }).config
  assert.equal(wbConfig.key, 'wb-new-secret')
  assert.equal(wbConfig.settingsConfig.apiKey, 'wb-new-secret')
  assert.equal(wbConfig.settingsConfig.extra, 'keep')
  assert.equal(wbConfig.settingsConfig.vendor, 'WorkBuddy')
})

test('fullPayload clones providers without adding hasApiKey and keeps activeIdx', () => {
  const source = { providers: [{ id: 'x', key: 'secret', settingsConfig: { env: { GEMINI_API_KEY: 'secret' } } }], activeIdx: 0 }
  const full = fullPayload(source)
  assert.deepEqual(full, source)
  assert.equal('hasApiKey' in full.providers[0], false)
  full.providers[0].settingsConfig.env.GEMINI_API_KEY = 'changed'
  assert.equal(source.providers[0].settingsConfig.env.GEMINI_API_KEY, 'secret')
  assert.deepEqual(fullPayload(null), { providers: [], activeIdx: -1 })
})

test('AGY and WorkBuddy declared preload bridges forward GET_PROVIDERS options unchanged', () => {
  const { createAgentBridge } = require('../packages/agent/preload/index.js')
  const { ANTIGRAVITY_CHANNELS, CODEBUDDY_CHANNELS } = require('../packages/agent/shared/ipcChannels')
  const calls = []
  const ipcRenderer = {
    invoke: (...args) => { calls.push(args); return Promise.resolve({}) },
    on() {},
    send() {},
    sendSync() {},
    removeListener() {},
    removeAllListeners() {},
  }
  const bridge = createAgentBridge(ipcRenderer)
  const options = { includeSecrets: true }
  bridge.antigravityGetProviders(options)
  bridge.codebuddyGetProviders(options)
  assert.deepEqual(calls, [
    [ANTIGRAVITY_CHANNELS.GET_PROVIDERS, options],
    [CODEBUDDY_CHANNELS.GET_PROVIDERS, options],
  ])
  bridge.antigravityGetProviders()
  bridge.codebuddyGetProviders()
  assert.deepEqual(calls.slice(2), [
    [ANTIGRAVITY_CHANNELS.GET_PROVIDERS],
    [CODEBUDDY_CHANNELS.GET_PROVIDERS],
  ])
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
