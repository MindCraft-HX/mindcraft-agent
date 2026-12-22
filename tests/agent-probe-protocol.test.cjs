'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const {
  ANTHROPIC_DEFAULT_BASE_URL,
  ANTHROPIC_VERSION,
  anthropicModelsUrl,
  probeChannel,
  resolveProbeProtocol,
  toProbeBaseUrl,
} = require('../packages/agent/electron/shared/channelProbe')

const KEY = 'test-key-placeholder'

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  }
}

test('protocol resolution accepts new protocol names and legacy kind aliases', () => {
  assert.equal(resolveProbeProtocol({ protocol: 'anthropic' }), 'anthropic')
  assert.equal(resolveProbeProtocol({ protocol: 'openai' }), 'openai')
  assert.equal(resolveProbeProtocol({ protocol: 'gemini' }), 'gemini')
  assert.equal(resolveProbeProtocol({ kind: 'antigravity' }), 'gemini')
  assert.equal(resolveProbeProtocol({ kind: 'codebuddy' }), 'openai')
  assert.equal(resolveProbeProtocol({ kind: 'claude' }), 'anthropic')
  assert.equal(resolveProbeProtocol({ kind: 'codex' }), 'openai')
  // 新协议参数优先于旧 kind
  assert.equal(resolveProbeProtocol({ protocol: 'anthropic', kind: 'codebuddy' }), 'anthropic')
})

test('anthropic base URL strips trailing /v1 and /messages and defaults to the official endpoint', () => {
  assert.equal(toProbeBaseUrl('https://proxy.example/anthropic/v1/messages/', { anthropic: true }), 'https://proxy.example/anthropic')
  assert.equal(toProbeBaseUrl('https://proxy.example/anthropic/v1', { anthropic: true }), 'https://proxy.example/anthropic')
  assert.equal(toProbeBaseUrl('https://proxy.example/anthropic/v1/chat/completions', { anthropic: true }), 'https://proxy.example/anthropic/v1/chat/completions')
  assert.equal(anthropicModelsUrl('https://proxy.example/anthropic/v1/messages'), 'https://proxy.example/anthropic/v1/models')
  assert.equal(anthropicModelsUrl(''), `${ANTHROPIC_DEFAULT_BASE_URL}/v1/models`)
})

test('anthropic probe sends x-api-key + anthropic-version and reads display_name', async () => {
  const calls = []
  const result = await probeChannel({
    protocol: 'anthropic',
    url: 'https://api.example.invalid/v1/messages',
    key: KEY,
    fetchImpl: async (url, options) => {
      calls.push({ url, options })
      return response(200, {
        data: [
          { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', type: 'model' },
          { id: 'claude-sonnet-5-5' },
          null,
        ],
      })
    },
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.example.invalid/v1/models')
  assert.deepEqual(calls[0].options.headers, {
    'x-api-key': KEY,
    'anthropic-version': ANTHROPIC_VERSION,
    Accept: 'application/json',
  })
  assert.equal(result.ok, true)
  assert.equal(result.status, 200)
  assert.deepEqual(result.models, [
    { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
    { id: 'claude-sonnet-5-5', name: '' },
  ])
})

test('anthropic probe uses the official base URL when the channel leaves the address empty', async () => {
  let seen = ''
  const result = await probeChannel({
    protocol: 'anthropic',
    url: '',
    key: KEY,
    fetchImpl: async (url) => { seen = url; return response(200, { data: [{ id: 'claude-x' }] }) },
  })
  assert.equal(seen, 'https://api.anthropic.com/v1/models')
  assert.equal(result.ok, true)
  assert.deepEqual(result.models, [{ id: 'claude-x', name: '' }])
})

test('openai protocol keeps requiring an explicit URL; missing/invalid inputs never call fetch', async () => {
  let calls = 0
  const fetchImpl = async () => { calls += 1; return response(200, {}) }
  assert.equal((await probeChannel({ protocol: 'openai', url: '', key: KEY, fetchImpl })).error, 'missing_url')
  assert.equal((await probeChannel({ protocol: 'anthropic', url: 'ftp://x.invalid', key: KEY, fetchImpl })).error, 'invalid_url')
  assert.equal((await probeChannel({ protocol: 'anthropic', url: '', key: '', fetchImpl })).error, 'missing_key')
  assert.equal(calls, 0)
})

test('probe errors never contain the key for any protocol', async () => {
  for (const protocol of ['anthropic', 'openai', 'gemini']) {
    const result = await probeChannel({
      protocol,
      url: protocol === 'openai' ? 'https://api.example.invalid/v1' : '',
      key: KEY,
      fetchImpl: async () => response(403, `forbidden for key ${KEY}`),
    })
    assert.equal(result.ok, false)
    assert.equal(result.status, 403)
    assert.match(result.error, /^HTTP 403/)
    assert.ok(!JSON.stringify(result).includes(KEY), `${protocol} error leaked key`)
  }
})

test('MindCraft codingplan_v1 unified gateway routes gemini & anthropic probes to /antigravity while keeping openai on /codingplan_v1', async () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const {
    geminiModelsUrl,
    openAiModelsUrl,
    toAnthropicRuntimeBaseUrl,
    toGeminiRuntimeBaseUrl,
  } = require('../packages/agent/electron/shared/channelProbe')
  const { normalizeAntigravityEndpointModels } = require('../packages/agent/electron/antigravity/sessionModels')
  const {
    normalizeCodebuddyProviderStorageShape,
    toCodebuddyRuntime,
  } = require('../packages/agent/electron/db/providerStorage/codebuddyShape')
  const { normalizeClaudeProviderStorageShape } = require('../packages/agent/electron/db/providerStorage/claudeShape')
  const { CodebuddyCliClient } = require('../packages/agent/electron/codebuddy/cliTransport')

  const gatewayUrl = 'https://api.mindcraft.com.cn/codingplan_v1'
  assert.equal(geminiModelsUrl(gatewayUrl), 'https://api.mindcraft.com.cn/antigravity/v1beta/models')
  assert.equal(geminiModelsUrl(`${gatewayUrl}/`), 'https://api.mindcraft.com.cn/antigravity/v1beta/models')
  assert.equal(anthropicModelsUrl(gatewayUrl), 'https://api.mindcraft.com.cn/antigravity/v1/models')
  assert.equal(anthropicModelsUrl(`${gatewayUrl}/v1/messages`), 'https://api.mindcraft.com.cn/antigravity/v1/models')
  assert.equal(openAiModelsUrl(gatewayUrl), 'https://api.mindcraft.com.cn/codingplan_v1/models')
  assert.equal(openAiModelsUrl(`${gatewayUrl}/responses`), 'https://api.mindcraft.com.cn/codingplan_v1/models')

  // probeChannel end-to-end across all three protocols
  const seenUrls = {}
  for (const protocol of ['gemini', 'anthropic', 'openai']) {
    const res = await probeChannel({
      protocol,
      url: gatewayUrl,
      key: KEY,
      fetchImpl: async (url) => {
        seenUrls[protocol] = url
        if (protocol === 'gemini') {
          return response(200, {
            models: [
              { name: 'models/gemini-4-carbon', displayName: 'Gemini 4 Carbon' },
              { name: 'models/claude-sonnet-5-5-high' },
              { name: 'models/claude-opus-5-5-low' },
            ],
          })
        }
        return response(200, { data: [{ id: 'gpt-5.4' }] })
      },
    })
    assert.equal(res.ok, true)
    if (protocol === 'gemini') {
      assert.deepEqual(normalizeAntigravityEndpointModels(res.models, gatewayUrl), [
        { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
        { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
        { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      ])
    }
  }
  assert.deepEqual(seenUrls, {
    gemini: 'https://api.mindcraft.com.cn/antigravity/v1beta/models',
    anthropic: 'https://api.mindcraft.com.cn/antigravity/v1/models',
    openai: 'https://api.mindcraft.com.cn/codingplan_v1/models',
  })

  // Runtime base URL helpers rewrite codingplan_v1 -> antigravity without touching other hosts
  assert.equal(toAnthropicRuntimeBaseUrl(gatewayUrl), 'https://api.mindcraft.com.cn/antigravity')
  assert.equal(toAnthropicRuntimeBaseUrl(`${gatewayUrl}/v1`), 'https://api.mindcraft.com.cn/antigravity')
  assert.equal(toAnthropicRuntimeBaseUrl('https://api.anthropic.com'), 'https://api.anthropic.com')
  assert.equal(toGeminiRuntimeBaseUrl(gatewayUrl), 'https://api.mindcraft.com.cn/antigravity')

  // Claude stored provider shape keeps codingplan_v1 for UI display, while claudeAgent runtime rewrites ANTHROPIC_BASE_URL
  const claudeStored = normalizeClaudeProviderStorageShape({
    provider: { name: 'MindCraft', key: KEY, url: gatewayUrl, model: 'claude-sonnet-5-5-high' },
  })
  assert.equal(claudeStored.config.url, gatewayUrl)
  const claudeAgentSrc = fs.readFileSync(path.join(__dirname, '../packages/agent/electron/claudeAgent.js'), 'utf8')
  assert.match(claudeAgentSrc, /nextBaseURL = toAnthropicRuntimeBaseUrl\(nextBaseURL\)/)
  assert.match(claudeAgentSrc, /env\.ANTHROPIC_BASE_URL = toAnthropicRuntimeBaseUrl\(runtimeConfig\.baseURL\)/)
  assert.match(claudeAgentSrc, /runtime\.baseURLRewritten \? \{\s*settings: \{ env: \{ ANTHROPIC_BASE_URL: baseURL \} \}/)

  // WorkBuddy: OpenAI formats keep codingplan_v1, Anthropic format rewrites runtime baseUrl to /antigravity while preserving stored url
  const wbOpenAiStored = normalizeCodebuddyProviderStorageShape({
    provider: { name: 'MC-WB-Chat', key: KEY, url: gatewayUrl, api: 'openai-completions', model: 'glm-5.4' },
  })
  assert.equal(wbOpenAiStored.config.url, gatewayUrl)
  assert.equal(toCodebuddyRuntime(wbOpenAiStored.config).baseUrl, gatewayUrl)

  const wbResponsesStored = normalizeCodebuddyProviderStorageShape({
    provider: { name: 'MC-WB-Resp', key: KEY, url: gatewayUrl, api: 'openai-responses', model: 'gpt-5.4' },
  })
  assert.equal(wbResponsesStored.config.url, gatewayUrl)
  assert.equal(toCodebuddyRuntime(wbResponsesStored.config).baseUrl, gatewayUrl)

  const wbAnthropicStored = normalizeCodebuddyProviderStorageShape({
    provider: { name: 'MC-WB-Anthropic', key: KEY, url: gatewayUrl, api: 'anthropic-messages', model: 'claude-sonnet-5-5-high' },
  })
  assert.equal(wbAnthropicStored.config.url, gatewayUrl, 'stored provider url stays codingplan_v1')
  assert.equal(toCodebuddyRuntime(wbAnthropicStored.config).baseUrl, 'https://api.mindcraft.com.cn/antigravity')

  // CodebuddyCliClient prepareInput rewrites Anthropic format env to /antigravity while keeping OpenAI unchanged
  let capturedAnthropicEnv = null
  const cbClient = new CodebuddyCliClient({
    executablePath: process.execPath,
    apiKey: KEY,
    baseUrl: gatewayUrl,
    api: 'anthropic-messages',
    env: { PATH: '/bin' },
    spawnImpl: (_cmd, _args, opts) => {
      capturedAnthropicEnv = opts.env
      const { EventEmitter } = require('node:events')
      const { PassThrough } = require('node:stream')
      const child = Object.assign(new EventEmitter(), {
        pid: 99999,
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill() {},
      })
      process.nextTick(() => {
        child.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' })}\n`)
        child.stdout.end()
        child.stderr.end()
        child.emit('exit', 0, null)
        child.emit('exit', 0, null); child.emit('close', 0, null)
      })
      return child
    },
  })
  const thread = cbClient.startThread({ workingDirectory: process.cwd(), model: 'claude-sonnet-5-5-high' })
  const { events } = await thread.runStreamed('hi')
  for await (const _ of events) { /* consume */ }
  assert.equal(capturedAnthropicEnv.CODEBUDDY_BASE_URL, 'https://api.mindcraft.com.cn/antigravity')
  assert.equal(capturedAnthropicEnv.ANTHROPIC_BASE_URL, 'https://api.mindcraft.com.cn/antigravity')
})
