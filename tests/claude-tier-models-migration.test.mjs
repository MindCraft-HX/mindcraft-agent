import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8')

const {
  CLAUDE_TIER_KEYS,
  normalizeClaudeTierData,
  normalizeClaudeStoredConfig,
  normalizeClaudeProviderStorageShape,
} = require('../packages/agent/electron/db/providerStorage/claudeShape')

test('CLAUDE_TIER_KEYS is haiku/sonnet/opus/fable with no reasoning slot', () => {
  assert.deepEqual([...CLAUDE_TIER_KEYS], ['haiku', 'sonnet', 'opus', 'fable'])
})

test('old reasoning tier migrates into models/model and selectedTier reasoning normalizes to sonnet', () => {
  const result = normalizeClaudeTierData({
    env: { ANTHROPIC_DEFAULT_FABLE_MODEL: 'fable-from-env' },
    model: '',
  }, {
    tierModels: {
      haiku: 'haiku-model',
      sonnet: '',
      opus: 'opus-model',
      fable: '',
      reasoning: 'legacy-reasoning-model',
    },
    selectedTier: 'reasoning',
    models: ['existing-model', 'legacy-reasoning-model'],
  })
  assert.deepEqual(result.tierModels, {
    haiku: 'haiku-model',
    sonnet: '',
    opus: 'opus-model',
    fable: 'fable-from-env',
  })
  assert.equal(Object.prototype.hasOwnProperty.call(result.tierModels, 'reasoning'), false)
  assert.equal(result.selectedTier, 'sonnet')
  assert.equal(result.model, 'legacy-reasoning-model')
  assert.deepEqual(result.models, ['legacy-reasoning-model', 'existing-model', 'haiku-model', 'opus-model', 'fable-from-env'])
})

test('fable comes from metadata or env and invalid selectedTier falls back to sonnet', () => {
  const fromMeta = normalizeClaudeTierData({}, {
    tierModels: { fable: 'meta-fable' },
    selectedTier: 'max',
  })
  assert.equal(fromMeta.tierModels.fable, 'meta-fable')
  assert.equal(fromMeta.selectedTier, 'sonnet')
  const fromEnv = normalizeClaudeTierData({ env: { ANTHROPIC_DEFAULT_FABLE_MODEL: ' env-fable ' } }, {})
  assert.equal(fromEnv.tierModels.fable, 'env-fable')
})

test('concrete config model still backfills the selected tier slot', () => {
  const result = normalizeClaudeTierData({ model: 'deepseek-v4-pro' }, {})
  assert.equal(result.selectedTier, 'sonnet')
  assert.equal(result.tierModels.sonnet, 'deepseek-v4-pro')
  assert.equal(result.model, 'deepseek-v4-pro')
})

test('normalizeClaudeStoredConfig drops ANTHROPIC_REASONING_MODEL and writes fable env', () => {
  const normalized = normalizeClaudeStoredConfig({
    key: 'placeholder-key',
    url: 'https://api.example.invalid',
    model: 'reasoning',
    env: {
      ANTHROPIC_REASONING_MODEL: 'old-reasoning',
      ANTHROPIC_DEFAULT_FABLE_MODEL: 'fable-model',
    },
  })
  assert.equal(Object.prototype.hasOwnProperty.call(normalized.env, 'ANTHROPIC_REASONING_MODEL'), false)
  assert.equal(normalized.env.ANTHROPIC_DEFAULT_FABLE_MODEL, 'fable-model')
  assert.equal(normalized.env.ANTHROPIC_MODEL, 'old-reasoning')
  assert.equal(normalized.model, 'sonnet')
})

test('provider storage shape migration is idempotent and preserves key/url/config', () => {
  const legacyProvider = {
    name: 'Legacy',
    key: 'placeholder-key',
    url: 'https://api.example.invalid',
    effortLevel: 'high',
    selectedTier: 'reasoning',
    tierModels: { haiku: 'h', sonnet: 's', opus: 'o', reasoning: 'legacy-reasoning' },
    config: {
      env: { ANTHROPIC_REASONING_MODEL: 'legacy-reasoning', ANTHROPIC_DEFAULT_SONNET_MODEL: 's' },
    },
  }
  const first = normalizeClaudeProviderStorageShape({ config: legacyProvider.config, metadata: {}, provider: legacyProvider })
  assert.deepEqual(first.metadata.tierModels, { haiku: 'h', sonnet: 's', opus: 'o', fable: '' })
  assert.equal(first.metadata.selectedTier, 'sonnet')
  assert.equal(first.metadata.model, 's')
  assert.ok(first.metadata.models.includes('legacy-reasoning'))
  assert.ok(first.metadata.models.includes('s'))
  assert.equal(Object.prototype.hasOwnProperty.call(first.config.env, 'ANTHROPIC_REASONING_MODEL'), false)
  assert.equal(first.config.key, 'placeholder-key')
  assert.equal(first.config.url, 'https://api.example.invalid')

  const second = normalizeClaudeProviderStorageShape({ config: first.config, metadata: first.metadata, provider: {} })
  assert.deepEqual(second.metadata.tierModels, first.metadata.tierModels)
  assert.equal(second.metadata.selectedTier, first.metadata.selectedTier)
  assert.equal(second.metadata.model, first.metadata.model)
  assert.deepEqual(second.metadata.models, first.metadata.models)
})

test('unified model/models on a new-style channel survive normalization', () => {
  const shaped = normalizeClaudeProviderStorageShape({
    config: {},
    metadata: {},
    provider: {
      name: 'New',
      key: 'placeholder-key',
      url: 'https://api.example.invalid',
      model: 'default-model',
      models: ['default-model', 'other-model'],
      tierModels: { haiku: 'h', sonnet: 's', opus: 'o', fable: 'f' },
      selectedTier: 'opus',
    },
  })
  assert.equal(shaped.metadata.model, 'default-model')
  assert.deepEqual(shaped.metadata.models, ['default-model', 'other-model', 'h', 's', 'o', 'f'])
  assert.equal(shaped.metadata.selectedTier, 'opus')
  assert.deepEqual(shaped.metadata.tierModels, { haiku: 'h', sonnet: 's', opus: 'o', fable: 'f' })
  // 存储 config 的 env/model 也使用同一份 tierData，不沿用旧 config 里的过期映射
  assert.equal(shaped.config.model, 'opus')
  assert.equal(shaped.config.env.ANTHROPIC_MODEL, 'o')
  assert.equal(shaped.config.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'h')
  assert.equal(shaped.config.env.ANTHROPIC_DEFAULT_SONNET_MODEL, 's')
  assert.equal(shaped.config.env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'o')
  assert.equal(shaped.config.env.ANTHROPIC_DEFAULT_FABLE_MODEL, 'f')
})

test('provider public shape exposes declared model/models/tierModels consistently with runtime tier reads', () => {
  const claudeProvider = require('../packages/agent/electron/providers/claude')
  const { metadata, config } = claudeProvider.storage.shape.legacyToDao({
    name: 'Shape',
    key: 'placeholder-key',
    url: 'https://api.example.invalid',
    model: 'default-model',
    models: ['default-model', 'other-model'],
    tierModels: { haiku: 'h', sonnet: 's', opus: 'o', fable: 'f' },
    selectedTier: 'opus',
    config: { env: { ANTHROPIC_DEFAULT_SONNET_MODEL: 'stale' } },
  })
  const legacy = claudeProvider.storage.shape.daoToLegacy(
    { id: 'shape-id', agentType: 'claude', name: 'Shape', config, metadata, isActive: true },
    { id: 'shape-id', name: 'Shape', key: 'placeholder-key', url: 'https://api.example.invalid' },
  )
  assert.equal(legacy.model, 'default-model')
  assert.equal(legacy.selectedTier, 'opus')
  assert.deepEqual(legacy.tierModels, { haiku: 'h', sonnet: 's', opus: 'o', fable: 'f' })
  for (const id of ['default-model', 'other-model', 'h', 's', 'o', 'f']) {
    assert.ok(legacy.models.includes(id), `public shape models should include ${id}`)
  }
  // 主进程读取 tierModels/selectedTier 时重算的结果与 public shape 一致
  const runtimeTierData = normalizeClaudeTierData(legacy.config, {
    tierModels: legacy.tierModels,
    selectedTier: legacy.selectedTier,
    model: legacy.model,
    models: legacy.models,
  })
  assert.deepEqual(runtimeTierData.tierModels, legacy.tierModels)
  assert.equal(runtimeTierData.selectedTier, legacy.selectedTier)
  assert.equal(runtimeTierData.model, legacy.model)
  assert.deepEqual(runtimeTierData.models, legacy.models)
})

test('buildClaudeSettingsConfig emits ANTHROPIC_DEFAULT_FABLE_MODEL and never ANTHROPIC_REASONING_MODEL', () => {
  const claudeProvider = require('../packages/agent/electron/providers/claude')
  const { buildClaudeSettingsConfig } = claudeProvider.importExport.sqlHelpers
  const config = buildClaudeSettingsConfig({
    name: 'Channel',
    key: 'placeholder-key',
    url: 'https://api.example.invalid',
    selectedTier: 'opus',
    tierModels: { haiku: 'h', sonnet: 's', opus: 'o', fable: 'f', reasoning: 'should-be-dropped' },
    config: { env: { ANTHROPIC_REASONING_MODEL: 'stale-reasoning' } },
  }, { includeSecrets: true })
  assert.equal(config.env.ANTHROPIC_DEFAULT_FABLE_MODEL, 'f')
  assert.equal(Object.prototype.hasOwnProperty.call(config.env, 'ANTHROPIC_REASONING_MODEL'), false)
  assert.equal(config.env.ANTHROPIC_MODEL, 'o')
  assert.equal(config.model, 'opus')
})

test('providerModelGuard twins are byte-identical and drop reasoning while accepting fable', async () => {
  const cjsPath = path.join(ROOT, 'packages/agent/shared/providerModelGuard.cjs')
  const mjsPath = path.join(ROOT, 'packages/agent/shared/providerModelGuard.mjs')
  const cjs = fs.readFileSync(cjsPath, 'utf8').replace(/\r\n/g, '\n')
  const mjs = fs.readFileSync(mjsPath, 'utf8').replace(/\r\n/g, '\n')
  assert.equal(mjs, cjs.replace('module.exports = {', 'export {'))
  const guard = require(cjsPath)
  const mjsGuard = await import(pathToFileURL(mjsPath).href)
  assert.deepEqual([...guard.CLAUDE_MODEL_TIERS], ['haiku', 'sonnet', 'opus', 'fable'])
  assert.equal(guard.CLAUDE_MODEL_TIERS.includes('reasoning'), false)

  for (const module of [guard, mjsGuard]) {
    assert.deepEqual(module.resolveClaudeSessionModel({
      requestedModel: 'stale-model',
      requestedTier: 'reasoning',
      activeTierModels: { opus: 'GLM-5.4' },
      activeSelectedTier: 'opus',
      fallbackModel: 'GLM-5.4',
    }), { model: 'GLM-5.4', tier: 'opus', remapped: true, previousModel: 'stale-model' })
    assert.deepEqual(module.resolveClaudeSessionModel({
      requestedModel: 'reasoning',
      activeTierModels: { opus: 'GLM-5.4' },
      activeSelectedTier: 'opus',
      fallbackModel: 'GLM-5.4',
    }), { model: 'GLM-5.4', tier: 'opus', remapped: false })
    assert.deepEqual(module.resolveClaudeSessionModel({
      requestedModel: 'fable-model',
      requestedTier: 'fable',
      activeTierModels: { opus: 'GLM-5.4', fable: 'fable-model' },
      activeSelectedTier: 'opus',
    }), { model: 'fable-model', tier: 'fable', remapped: false })
  }
})

test('claudeAgent runtime patch maps fable and never emits ANTHROPIC_REASONING_MODEL', () => {
  const source = read('packages', 'agent', 'electron', 'claudeAgent.js')
  const patchStart = source.indexOf('function buildClaudeRuntimeSettingsPatch(')
  const patchEnd = source.indexOf('function patchClaudeRuntimeSettings(', patchStart)
  const patchBody = source.slice(patchStart, patchEnd)
  assert.match(patchBody, /ANTHROPIC_DEFAULT_FABLE_MODEL/)
  assert.doesNotMatch(patchBody, /env\.ANTHROPIC_REASONING_MODEL\s*=/)
  assert.match(patchBody, /ANTHROPIC_DEFAULT_HAIKU_MODEL/)
  assert.match(patchBody, /ANTHROPIC_DEFAULT_SONNET_MODEL/)
  assert.match(patchBody, /ANTHROPIC_DEFAULT_OPUS_MODEL/)
  const mapStart = source.indexOf('const TIER_ENV_MAP = {')
  const mapEnd = source.indexOf('}', mapStart)
  const mapBody = source.slice(mapStart, mapEnd)
  assert.match(mapBody, /fable:\s*'ANTHROPIC_DEFAULT_FABLE_MODEL'/)
  assert.doesNotMatch(mapBody, /reasoning/)
})
