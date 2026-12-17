'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const {
  normalizeAcpUsage,
  normalizeHeadlessStepUsage,
  extractAcpTurnUsageUpdate,
  normalizeAntigravityUsage,
} = require('../packages/agent/electron/antigravity/usageNormalizer')
const {
  normalizeAntigravityProviderStorageShape,
  toAntigravityRuntime,
} = require('../packages/agent/electron/db/providerStorage/antigravityShape')

test('usage: ACP total includes cache read and in includes cache creation', () => {
  const normalized = normalizeAcpUsage({
    inputTokens: 2284, outputTokens: 1691, cachedReadTokens: 9278,
    cachedWriteTokens: 7, thoughtTokens: 1425, totalTokens: 13253,
  }, { used: 13253, size: 1048576 })
  assert.equal(normalized.inputTokens, 2291)
  assert.equal(normalized.outputTokens, 1691, 'thought tokens are already included and must not be added twice')
  assert.equal(normalized.cacheReadTokens, 9278)
  assert.equal(normalized.cacheCreationTokens, 7)
  assert.equal(normalized.calculatedTotalTokens, 13253)
  assert.equal(normalized.totalMatches, true)
  assert.equal(normalized.contextUsed, 13253)
  assert.equal(normalized.contextSize, 1048576)
  assert.equal(normalized.contextMatchesTotal, true)
})

test('usage: headless total excludes cache read and is only taken from a step', () => {
  const normalized = normalizeHeadlessStepUsage({ input_tokens: 2425, output_tokens: 123, cache_read_tokens: 9256, total_tokens: 2548 })
  assert.equal(normalized.inputTokens, 2425)
  assert.equal(normalized.cacheReadTokens, 9256)
  assert.equal(normalized.calculatedTotalTokens, 2548)
  assert.equal(normalized.totalMatches, true)
  assert.equal('contextUsed' in normalized, false, 'headless has no current-context metric')
})

test('usage: missing and invalid values are not fabricated', () => {
  const empty = normalizeAcpUsage({})
  assert.equal(empty.inputTokens, 0)
  assert.equal('totalMatches' in empty, false)
  assert.equal('contextUsed' in empty, false)
  assert.equal(extractAcpTurnUsageUpdate({ used: 1, size: 2 }), null)
  const update = { used: 11, size: 100, _meta: { antigravity: { turnUsage: { inputTokens: 3, outputTokens: 4, cachedReadTokens: 4, totalTokens: 11 } } } }
  assert.equal(extractAcpTurnUsageUpdate(update).contextMatchesTotal, true)
  assert.equal(normalizeAntigravityUsage({ input_tokens: 1, output_tokens: 2 }, { channel: 'headless' }).calculatedTotalTokens, 3)
})

test('storage: provider row maps to runtime env settings without fixing effort options', () => {
  const { config, metadata } = normalizeAntigravityProviderStorageShape({
    provider: { key: ' k ', url: 'https://proxy/antigravity/v1beta/', model: 'runtime-model', thoughtLevel: 'future-level', runMode: 'plan', note: 'n' },
  })
  assert.equal(config.url, 'https://proxy/antigravity')
  assert.equal(config.thoughtLevel, 'future-level')
  assert.equal(metadata.note, 'n')
  assert.deepEqual(toAntigravityRuntime(config), {
    apiKey: 'k', baseUrl: 'https://proxy/antigravity', model: 'runtime-model',
    thoughtLevel: 'future-level', runMode: 'plan', noProxy: true, authMode: 'apiKey',
  })
})
