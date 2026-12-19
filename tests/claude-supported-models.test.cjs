'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const {
  buildProbeEnvDefault,
  createSupportedModelsService,
  mapSupportedModels,
  staticClaudeTiers,
} = require('../packages/agent/electron/claude/supportedModels')

const STATIC_VALUES = ['haiku', 'sonnet', 'opus', 'fable']
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

const SDK_MODELS = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (Opus 5.5)', description: 'default', supportedEffortLevels: ['low', 'high'] },
  { value: 'opus[1m]', resolvedModel: 'claude-opus-5-5-1m', displayName: 'Opus 1M' },
  { value: 'fable', resolvedModel: 'claude-fable-5-1', displayName: 'Fable', description: 'creative', supportedEffortLevels: EFFORTS },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet', description: '', supportedEffortLevels: EFFORTS },
  { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku', description: '', supportedEffortLevels: EFFORTS },
]

test('static fallback declares the four editable tiers with the full effort list', () => {
  const tiers = staticClaudeTiers()
  assert.deepEqual(tiers.map(t => t.value), STATIC_VALUES)
  for (const tier of tiers) {
    assert.equal(tier.resolvedModel, '')
    assert.equal(tier.description, '')
    assert.deepEqual(tier.supportedEffortLevels, EFFORTS)
    assert.equal(typeof tier.displayName, 'string')
    assert.ok(tier.displayName.length > 0)
  }
  // 返回副本，调用方修改不影响下一份兜底
  tiers[0].supportedEffortLevels.push('extra')
  assert.deepEqual(staticClaudeTiers()[0].supportedEffortLevels, EFFORTS)
})

test('mapSupportedModels preserves CLI fields and normalizes missing values', () => {
  assert.deepEqual(mapSupportedModels(SDK_MODELS)[1], {
    value: 'opus[1m]',
    resolvedModel: 'claude-opus-5-5-1m',
    displayName: 'Opus 1M',
    description: '',
    supportedEffortLevels: [],
  })
  assert.deepEqual(mapSupportedModels([null, {}, { value: '  ' }, { value: 'x' }]), [
    { value: 'x', resolvedModel: '', displayName: '', description: '', supportedEffortLevels: [] },
  ])
  assert.deepEqual(mapSupportedModels(null), [])
})

test('no CLI path returns static tiers immediately without touching the SDK', async () => {
  let sdkLoads = 0
  const service = createSupportedModelsService({
    findSystemClaudeImpl: async () => null,
    loadSdkImpl: async () => { sdkLoads += 1; return { query() { throw new Error('must not be called') } } },
    readCliVersion: async () => 'unused',
  })
  const result = await service.getSupportedModels()
  assert.equal(result.ok, false)
  assert.equal(result.source, 'static')
  assert.equal(result.cliVersion, '')
  assert.equal(result.error, 'cli_not_found')
  assert.deepEqual(result.tiers.map(t => t.value), STATIC_VALUES)
  assert.equal(sdkLoads, 0)
})

test('CLI path queries supportedModels with the system executable and no credentials, closes it, and caches', async () => {
  let now = 1000
  let findCalls = 0
  let versionCalls = 0
  let queryCalls = 0
  let closeCalls = 0
  const captured = []
  const service = createSupportedModelsService({
    findSystemClaudeImpl: async () => { findCalls += 1; return '/opt/claude/bin/claude.exe' },
    readCliVersion: async () => { versionCalls += 1; return 'claude-code 2.1.306 (Claude Code)' },
    buildEnv: () => ({ PATH: 'test-path' }),
    loadSdkImpl: async () => ({
      query: (options) => {
        queryCalls += 1
        captured.push(options)
        return {
          supportedModels: async () => SDK_MODELS,
          close: () => { closeCalls += 1 },
        }
      },
    }),
    now: () => now,
  })

  const result = await service.getSupportedModels()
  assert.equal(result.ok, true)
  assert.equal(result.source, 'cli')
  assert.equal(result.cliVersion, '2.1.306')
  assert.equal(result.error, undefined)
  assert.deepEqual(result.tiers.map(t => t.value), ['default', 'opus[1m]', 'fable', 'sonnet', 'haiku'])
  assert.equal(captured.length, 1)
  const { prompt, options } = captured[0]
  assert.equal(options.pathToClaudeCodeExecutable, '/opt/claude/bin/claude.exe')
  assert.equal(typeof prompt[Symbol.asyncIterator], 'function')
  assert.deepEqual(await prompt.next(), { done: true, value: undefined })
  assert.equal(options.apiKey, undefined)
  assert.equal('apiKey' in options, false)
  assert.deepEqual(options.env, { PATH: 'test-path' })
  assert.equal(closeCalls, 1, 'query is closed immediately after supportedModels resolves')

  // 缓存命中：再次调用不再探测 CLI 版本 / SDK / query
  now += 60 * 1000
  const cached = await service.getSupportedModels()
  assert.deepEqual(cached, result)
  assert.equal(findCalls, 2, 'findSystemClaude still runs to build the cache key')
  assert.equal(versionCalls, 1, 'cliVersion is cached')
  assert.equal(queryCalls, 1, 'successful result is cached for 30 minutes')
  assert.equal(closeCalls, 1)

  // 30 分钟后过期重新查询
  now += 30 * 60 * 1000 + 1
  await service.getSupportedModels()
  assert.equal(queryCalls, 2)
})

test('concurrent calls share the same in-flight promise', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let queryCalls = 0
  const service = createSupportedModelsService({
    findSystemClaudeImpl: async () => '/opt/claude/bin/claude.exe',
    readCliVersion: async () => '2.1.306',
    loadSdkImpl: async () => ({
      query: () => {
        queryCalls += 1
        return {
          supportedModels: async () => { await gate; return SDK_MODELS },
          close: () => {},
        }
      },
    }),
    buildEnv: () => ({}),
  })
  const first = service.getSupportedModels()
  const second = service.getSupportedModels()
  assert.equal(first, second)
  release()
  const [a, b] = await Promise.all([first, second])
  assert.deepEqual(a, b)
  assert.equal(queryCalls, 1)
})

test('SDK or query failure falls back to static tiers, closes the query, and caches failure briefly', async () => {
  let now = 5000
  let queryCalls = 0
  let closes = 0
  const service = createSupportedModelsService({
    findSystemClaudeImpl: async () => '/opt/claude/bin/claude.exe',
    readCliVersion: async () => '2.1.306',
    loadSdkImpl: async () => ({
      query: () => {
        queryCalls += 1
        return {
          supportedModels: async () => { throw new Error('cli handshake failed') },
          interrupt: async () => { closes += 1 },
        }
      },
    }),
    buildEnv: () => ({}),
    now: () => now,
    timeoutMs: 5000,
  })
  const failed = await service.getSupportedModels()
  assert.equal(failed.ok, false)
  assert.equal(failed.source, 'static')
  assert.equal(failed.cliVersion, '2.1.306')
  assert.match(failed.error, /cli handshake failed/)
  assert.deepEqual(failed.tiers.map(t => t.value), STATIC_VALUES)
  assert.equal(closes, 1)
  assert.equal(queryCalls, 1)

  // 失败缓存 10 秒内不重复探测
  now += 5000
  const cachedFailure = await service.getSupportedModels()
  assert.equal(cachedFailure.ok, false)
  assert.equal(queryCalls, 1)

  // 10 秒后可重试
  now += 5001
  await service.getSupportedModels()
  assert.equal(queryCalls, 2)
})

test('a hanging CLI handshake times out and falls back to static tiers', async () => {
  let closes = 0
  const service = createSupportedModelsService({
    findSystemClaudeImpl: async () => '/opt/claude/bin/claude.exe',
    readCliVersion: async () => '2.1.306',
    loadSdkImpl: async () => ({
      query: () => ({
        supportedModels: () => new Promise(() => {}),
        close: () => { closes += 1 },
      }),
    }),
    buildEnv: () => ({}),
    timeoutMs: 25,
  })
  const started = Date.now()
  const result = await service.getSupportedModels()
  assert.equal(result.ok, false)
  assert.equal(result.source, 'static')
  assert.equal(result.error, 'timeout')
  assert.equal(closes, 1)
  assert.ok(Date.now() - started < 1000)
})

test('SDK load failure returns static tiers without throwing', async () => {
  const service = createSupportedModelsService({
    findSystemClaudeImpl: async () => '/opt/claude/bin/claude.exe',
    readCliVersion: async () => '',
    loadSdkImpl: async () => { throw new Error('cannot import sdk') },
    buildEnv: () => ({}),
  })
  const result = await service.getSupportedModels()
  assert.equal(result.ok, false)
  assert.equal(result.source, 'static')
  assert.match(result.error, /sdk_unavailable/)
  assert.deepEqual(result.tiers.map(t => t.value), STATIC_VALUES)
})

test('invalidate clears cached result and CLI version', async () => {
  let versions = 0
  let queries = 0
  const service = createSupportedModelsService({
    findSystemClaudeImpl: async () => '/opt/claude/bin/claude.exe',
    readCliVersion: async () => { versions += 1; return `2.1.${versions}` },
    loadSdkImpl: async () => ({
      query: () => {
        queries += 1
        return { supportedModels: async () => SDK_MODELS, close: () => {} }
      },
    }),
    buildEnv: () => ({}),
  })
  await service.getSupportedModels()
  await service.getSupportedModels()
  assert.equal(versions, 1)
  assert.equal(queries, 1)
  service.invalidate()
  const after = await service.getSupportedModels()
  assert.equal(versions, 2)
  assert.equal(queries, 2)
  assert.equal(after.cliVersion, '2.1.2')
})

test('default probe env strips credential variables', () => {
  const saved = {
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN,
    CLAUDE_CODE_OAUTH_TOKEN: process.env.CLAUDE_CODE_OAUTH_TOKEN,
    ANTHROPIC_DEFAULT_SONNET_MODEL: process.env.ANTHROPIC_DEFAULT_SONNET_MODEL,
  }
  process.env.ANTHROPIC_API_KEY = 'placeholder-key-do-not-leak'
  process.env.ANTHROPIC_AUTH_TOKEN = 'placeholder-token-do-not-leak'
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'placeholder-oauth-do-not-leak'
  process.env.ANTHROPIC_DEFAULT_SONNET_MODEL = 'mapped-sonnet'
  try {
    const env = buildProbeEnvDefault()
    assert.equal(env.ANTHROPIC_API_KEY, undefined)
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined)
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined)
    assert.equal(env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'mapped-sonnet')
    assert.equal(JSON.stringify(env).includes('placeholder-key-do-not-leak'), false)
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
