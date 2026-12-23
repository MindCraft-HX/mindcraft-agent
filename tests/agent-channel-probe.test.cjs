'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const {
  channelModelOptions,
  geminiModelsUrl,
  normalizeGeminiModels,
  normalizeOpenAiModels,
  openAiModelsUrl,
  probeChannel,
  publicErrorText,
  resolveProbeTarget,
  toProbeBaseUrl,
} = require('../packages/agent/electron/shared/channelProbe')

const KEY = 'test-key-placeholder'
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8')

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  }
}

test('channel probe builds the model-list request from a base URL for both protocols', () => {
  assert.equal(toProbeBaseUrl('https://api.example.invalid/antigravity/v1beta/'), 'https://api.example.invalid/antigravity')
  assert.equal(toProbeBaseUrl('https://api.example.invalid/v1/chat/completions/'), 'https://api.example.invalid/v1')
  // 用户把完整的 Responses 端点粘进来：去掉 /responses，与运行时给 CLI 的基址一致
  assert.equal(toProbeBaseUrl('https://api.example.invalid/api/v1/responses/'), 'https://api.example.invalid/api/v1')
  assert.equal(geminiModelsUrl('https://api.example.invalid/antigravity'), 'https://api.example.invalid/antigravity/v1beta/models')
  assert.equal(openAiModelsUrl('https://api.example.invalid/v1/chat/completions'), 'https://api.example.invalid/v1/models')
  assert.equal(openAiModelsUrl('https://api.example.invalid/api/v1/responses'), 'https://api.example.invalid/api/v1/models')
  assert.equal(geminiModelsUrl('https://generativelanguage.googleapis.com/v1beta'), 'https://generativelanguage.googleapis.com/v1beta/models')
})

test('channel probe: a Responses channel asks the same {base}/models and reads the { models: [{ id }] } shape', async () => {
  // WorkBuddy 渠道选了 OpenAI Responses 时，“获取模型列表 / 测试连接”仍然请求 {基址}/models；
  // 智谱的 /api/v1/models 返回的是 { models: [...] }，不是 OpenAI 的 { data: [...] }。
  const calls = []
  const result = await probeChannel({
    kind: 'codebuddy',
    url: 'https://open.bigmodel.example/api/v1',
    key: KEY,
    fetchImpl: async (url, options) => {
      calls.push({ url, authorization: options.headers.Authorization })
      return response(200, { models: [{ id: 'GLM-example', object: 'model', owned_by: 'zhipu' }, { id: ' ' }, null, { id: 'glm-other' }] })
    },
  })
  assert.deepEqual(calls, [{ url: 'https://open.bigmodel.example/api/v1/models', authorization: `Bearer ${KEY}` }])
  assert.equal(result.ok, true)
  assert.deepEqual(result.models, [{ id: 'GLM-example', name: '' }, { id: 'glm-other', name: '' }])
  // 地址带了完整的 /responses 后缀也一样
  let seen = ''
  await probeChannel({
    kind: 'codebuddy', url: 'https://open.bigmodel.example/api/v1/responses', key: KEY,
    fetchImpl: async (url) => { seen = url; return response(200, { data: [{ id: 'a' }] }) },
  })
  assert.equal(seen, 'https://open.bigmodel.example/api/v1/models')
})

test('channel probe sends the Gemini key as x-goog-api-key and strips the models/ prefix', async () => {
  const calls = []
  const result = await probeChannel({
    kind: 'antigravity',
    url: 'https://api.example.invalid',
    key: KEY,
    fetchImpl: async (url, options) => {
      calls.push({ url, options })
      return response(200, {
        models: [
          { name: 'models/gemini-example-pro', displayName: 'Gemini Example Pro', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-example-embed', supportedGenerationMethods: ['embedContent'] },
        ],
      })
    },
  })
  assert.deepEqual(calls, [{
    url: 'https://api.example.invalid/v1beta/models',
    options: { method: 'GET', headers: { 'x-goog-api-key': KEY, Accept: 'application/json' }, signal: calls[0].options.signal },
  }])
  assert.equal(result.ok, true)
  assert.equal(result.status, 200)
  assert.deepEqual(result.models, [{ id: 'gemini-example-pro', name: 'Gemini Example Pro' }])
  assert.equal(result.error, '')
})

test('channel probe uses the official Gemini endpoint when the Antigravity address is empty', async () => {
  let seen = ''
  const result = await probeChannel({
    kind: 'antigravity',
    url: '',
    key: KEY,
    fetchImpl: async (url) => { seen = url; return response(200, { models: [{ name: 'models/gemini-example' }] }) },
  })
  assert.equal(seen, 'https://generativelanguage.googleapis.com/v1beta/models')
  assert.deepEqual(result.models, [{ id: 'gemini-example', name: '' }])
})

test('channel probe sends a bearer token for WorkBuddy and reads the OpenAI model list', async () => {
  let seen = null
  const result = await probeChannel({
    kind: 'codebuddy',
    url: 'https://api.example.invalid/v1/chat/completions',
    key: KEY,
    fetchImpl: async (url, options) => {
      seen = { url, authorization: options.headers.Authorization }
      return response(200, { data: [{ id: 'GLM-example', owned_by: 'example' }] })
    },
  })
  assert.deepEqual(seen, { url: 'https://api.example.invalid/v1/models', authorization: `Bearer ${KEY}` })
  assert.deepEqual(result.models, [{ id: 'GLM-example', name: '' }])
  // Ollama 形态的 { models: [{ name }] } 也认
  assert.deepEqual(normalizeOpenAiModels({ models: [{ name: 'local-model' }] }), [{ id: 'local-model', name: '' }])
  assert.deepEqual(normalizeOpenAiModels({ data: [{ id: 'a' }, null, { id: ' ' }] }), [{ id: 'a', name: '' }])
  // Codex 形态（智谱 Responses 端点 /api/v1/models 的实际返回，2026-12-19 实测）：型号在 slug、显示名在 display_name。
  // 此前只认 id / name，这种返回被当成“端点没有返回模型”。
  assert.deepEqual(normalizeOpenAiModels({ models: [
    { slug: 'glm-5.4', display_name: 'GLM 5.4', default_reasoning_level: 'max', supported_reasoning_levels: ['low', 'high', 'max'] },
    { slug: 'glm-5.3', display_name: 'glm-5.3' },
    { slug: ' ' },
    null,
  ] }), [{ id: 'glm-5.4', name: 'GLM 5.4' }, { id: 'glm-5.3', name: '' }])
})

test('channel probe reports missing input without sending anything', async () => {
  let calls = 0
  const fetchImpl = async () => { calls += 1; return response(200, {}) }
  const missingKey = await probeChannel({ kind: 'antigravity', url: '', key: '', fetchImpl })
  assert.equal(missingKey.ok, false)
  assert.equal(missingKey.error, 'missing_key')
  assert.deepEqual(missingKey.models, [])
  const missingUrl = await probeChannel({ kind: 'codebuddy', url: '', key: KEY, fetchImpl })
  assert.equal(missingUrl.ok, false)
  assert.equal(missingUrl.error, 'missing_url')
  assert.equal((await probeChannel({ kind: 'codebuddy', url: 'ftp://api.example.invalid', key: KEY, fetchImpl })).error, 'invalid_url')
  assert.equal(calls, 0)
})

test('channel probe never returns the key, even when the endpoint echoes it', async () => {
  const rejected = await probeChannel({
    kind: 'codebuddy',
    url: 'https://api.example.invalid/v1',
    key: KEY,
    fetchImpl: async () => response(401, `{"error":"bad key ${KEY}"}`),
  })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.status, 401)
  assert.match(rejected.error, /^HTTP 401/)
  assert.ok(!JSON.stringify(rejected).includes(KEY))

  const broken = await probeChannel({
    kind: 'antigravity',
    url: 'https://api.example.invalid',
    key: KEY,
    fetchImpl: async () => { throw new Error(`connect failed for ${KEY}`) },
  })
  assert.equal(broken.ok, false)
  assert.match(broken.error, /^network: /)
  assert.ok(!JSON.stringify(broken).includes(KEY))

  const timeout = await probeChannel({
    kind: 'antigravity',
    url: 'https://api.example.invalid',
    key: KEY,
    fetchImpl: async () => { const error = new Error('too slow'); error.name = 'TimeoutError'; throw error },
  })
  assert.equal(timeout.error, 'timeout')
  assert.equal(publicErrorText(`x ${KEY} y`.repeat(40), [KEY]).length <= 200, true)
  assert.ok(!publicErrorText(`x ${KEY} y`, [KEY]).includes(KEY))
})

test('a blank key or address on an edited channel falls back to the stored row', () => {
  const providers = [{ id: 'row-1', key: 'stored-key-placeholder', url: 'https://stored.example.invalid/v1' }]
  assert.deepEqual(
    resolveProbeTarget({ key: KEY, url: 'https://typed.example.invalid/v1' }, providers),
    { key: KEY, url: 'https://typed.example.invalid/v1' },
  )
  assert.deepEqual(
    resolveProbeTarget({ providerId: 'row-1', key: '', url: '' }, providers),
    { key: 'stored-key-placeholder', url: 'https://stored.example.invalid/v1' },
  )
  assert.deepEqual(
    resolveProbeTarget({ providerId: 'row-1', key: '', url: 'https://typed.example.invalid/v1' }, providers),
    { key: 'stored-key-placeholder', url: 'https://typed.example.invalid/v1' },
  )
  // 找不到这一行（或新建渠道）：不借用任何别的 Key
  assert.deepEqual(resolveProbeTarget({ providerId: 'missing', key: '', url: '' }, providers), { key: '', url: '' })
  assert.deepEqual(resolveProbeTarget({}, undefined), { key: '', url: '' })
})

test('the composer model list preserves the channel declaration order and prepends missing legacy default', () => {
  assert.deepEqual(channelModelOptions({ model: 'b', models: ['a', { id: 'b' }, 'c', '', null] }), ['a', 'b', 'c'])
  assert.deepEqual(channelModelOptions({ model: 'legacy-default', models: ['a', 'b'] }), ['legacy-default', 'a', 'b'])
  assert.deepEqual(channelModelOptions({ model: '', models: [{ id: 'x' }] }), ['x'])
  assert.deepEqual(channelModelOptions({}), [])
  assert.deepEqual(normalizeGeminiModels({ models: [{ name: 'models/m', displayName: 'm' }, { name: 'models/n' }] }), [
    { id: 'm', name: '' },
    { id: 'n', name: '' },
  ])
})

test('both providers register the probe IPC and the renderer reaches it through the channel api', () => {
  assert.match(read('packages/agent/shared/channels/antigravity.js'), /PROBE_CHANNEL: \{ api: 'antigravityProbeChannel' \}/)
  const channels = read('packages/agent/shared/ipcChannels.js')
  assert.match(channels, /PROBE_CHANNEL: 'codebuddy:probe-channel'/)
  assert.match(channels, /invokeKeys: \[[^\]]*'PROBE_CHANNEL'/)
  const antigravity = read('packages/agent/electron/antigravityAgent.js')
  assert.match(antigravity, /targetIpcMain\.handle\(ANTIGRAVITY_CHANNELS\.PROBE_CHANNEL/)
  assert.match(antigravity, /probeChannel\(\{ kind: 'antigravity', url: target\.url, key: target\.key \}\)/)
  const codebuddy = read('packages/agent/electron/codebuddyAgent.js')
  assert.match(codebuddy, /ipcMain\.handle\(CODEBUDDY_CHANNELS\.PROBE_CHANNEL/)
  assert.match(codebuddy, /probeChannel\(\{ kind: 'codebuddy', url: target\.url, key: target\.key \}\)/)
  assert.match(read('packages/agent/src/components/antigravity/components/APISetting.vue'), /probe: payload => window\.electronAPI\?\.antigravityProbeChannel\?\.\(payload\)/)
  assert.match(read('packages/agent/src/components/codeBuddy/components/APISetting.vue'), /probe: payload => window\.electronAPI\?\.codebuddyProbeChannel\?\.\(payload\)/)
  // Antigravity 的公开配置也要带上渠道声明的模型（之前只发布运行时模型）
  assert.match(read('packages/agent/electron/antigravity/runtimeConfig.js'), /modelOptions: channelModelOptions\(\{ model: runtime\.model, models: active\?\.models \}\)/)
})

test('claude and codex register protocol probes, public provider channels, and supportedModels IPC', () => {
  const channels = read('packages/agent/shared/ipcChannels.js')
  assert.match(channels, /PROBE_CHANNEL: 'claude-probe-channel'/)
  assert.match(channels, /GET_SUPPORTED_MODELS: 'claude-get-supported-models'/)
  assert.match(channels, /GET_PROVIDERS_PUBLIC: 'claude-get-providers-public'/)
  assert.match(channels, /PROBE_CHANNEL: 'codex-probe-channel'/)
  assert.match(channels, /ACTIVATE_PROVIDER: 'codex-activate-provider'/)
  assert.match(channels, /GET_PROVIDERS_PUBLIC: 'codex-get-providers-public'/)

  const preload = read('packages/agent/preload/index.js')
  assert.match(preload, /claudeProbeChannel: \(payload\) => ipcRenderer\.invoke\(CLAUDE_CHANNELS\.PROBE_CHANNEL, payload\)/)
  assert.match(preload, /claudeGetSupportedModels: \(\) => ipcRenderer\.invoke\(CLAUDE_CHANNELS\.GET_SUPPORTED_MODELS\)/)
  assert.match(preload, /claudeGetPublicProviders: \(\) => ipcRenderer\.invoke\(CLAUDE_CHANNELS\.GET_PROVIDERS_PUBLIC\)/)
  assert.match(preload, /claudeCheckEnvironment: \(forceRefresh = false\) => ipcRenderer\.invoke\(CLAUDE_CHANNELS\.CHECK_ENVIRONMENT, forceRefresh\)/)
  assert.match(preload, /codexProbeChannel: \(payload\) => ipcRenderer\.invoke\(CODEX_CHANNELS\.PROBE_CHANNEL, payload\)/)
  assert.match(preload, /codexActivateProvider: \(data\) => ipcRenderer\.invoke\(CODEX_CHANNELS\.ACTIVATE_PROVIDER, data\)/)
  assert.match(preload, /codexGetPublicProviders: \(\) => ipcRenderer\.invoke\(CODEX_CHANNELS\.GET_PROVIDERS_PUBLIC\)/)
  assert.match(preload, /codexGetApiConfig: \(\) => ipcRenderer\.invoke\(CODEX_CHANNELS\.GET_API_CONFIG\)/)

  const claude = read('packages/agent/electron/claudeAgent.js')
  assert.match(claude, /ipcMain\.handle\(CLAUDE_CHANNELS\.PROBE_CHANNEL/)
  assert.match(claude, /probeChannel\(\{ protocol: 'anthropic', url: target\.url, key: target\.key \}\)/)
  assert.match(claude, /ipcMain\.handle\(CLAUDE_CHANNELS\.GET_SUPPORTED_MODELS/)
  assert.match(claude, /ipcMain\.handle\(CLAUDE_CHANNELS\.GET_PROVIDERS_PUBLIC/)
  const codex = read('packages/agent/electron/codexAgent.js')
  assert.match(codex, /ipcMain\.handle\(CODEX_CHANNELS\.PROBE_CHANNEL/)
  assert.match(codex, /probeChannel\(\{ protocol: 'openai', url: target\.url, key: target\.key \}\)/)
  assert.match(codex, /ipcMain\.handle\(CODEX_CHANNELS\.GET_PROVIDERS_PUBLIC/)
  assert.match(codex, /ipcMain\.handle\(CODEX_CHANNELS\.ACTIVATE_PROVIDER/)
})

test('the WorkBuddy channel port feature is gone from the product', () => {
  const files = [
    'packages/agent/electron/codebuddyAgent.js',
    'packages/agent/electron/codebuddy/index.js',
    'packages/agent/shared/ipcChannels.js',
    'packages/agent/preload/index.js',
    'packages/agent/src/components/codeBuddy/components/APISetting.vue',
    'package.json',
  ]
  for (const file of files) assert.doesNotMatch(read(...file.split('/')), /channelPort|portProviderToCodebuddy|PORT_CHANNEL|PortChannel|cbPort|channel-port/, file)
  assert.equal(fs.existsSync(path.join(ROOT, 'packages/agent/electron/codebuddy/channelPort.js')), false)
  assert.equal(fs.existsSync(path.join(ROOT, 'packages/agent/src/components/codeBuddy/utils/channelPortModel.mjs')), false)
  for (const locale of ['zh-CN', 'en']) {
    const dict = JSON.parse(read('src/locales', `${locale}.json`))
    assert.deepEqual(Object.keys(dict.agent).filter(key => /^cbPort/.test(key)), [])
    for (const key of ['fetchModels', 'testConnection', 'otherModels', 'connectionOk', 'connectionFailed', 'cbEndpointHint']) {
      assert.ok(dict.agent[key], `${locale}.agent.${key}`)
    }
  }
})
