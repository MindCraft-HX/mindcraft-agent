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
