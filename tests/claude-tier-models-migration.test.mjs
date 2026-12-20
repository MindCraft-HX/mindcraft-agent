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
  // 不再写陈旧 tier 名；主模型为兼容迁入的旧 reasoning 模型 ID。
  assert.equal(normalized.model, 'old-reasoning')
  assert.notEqual(normalized.model, 'sonnet')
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

test('tier mapping stays the Claude main model semantics after normalization', () => {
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
  // 主档位（opus）槽位里的真实模型 ID 是主模型；旧档位映射与额外模型不丢失。
  assert.equal(shaped.metadata.model, 'o')
  assert.deepEqual(shaped.metadata.models, ['o', 'default-model', 'other-model', 'h', 's', 'f'])
  assert.equal(shaped.metadata.selectedTier, 'opus')
  assert.deepEqual(shaped.metadata.tierModels, { haiku: 'h', sonnet: 's', opus: 'o', fable: 'f' })
  // 存储 config 的 model/env.ANTHROPIC_MODEL 与主档位实际模型 ID 一致，档位 env 全部保留。
  assert.equal(shaped.config.model, 'o')
  assert.equal(shaped.config.env.ANTHROPIC_MODEL, 'o')
  assert.equal(shaped.config.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'h')
  assert.equal(shaped.config.env.ANTHROPIC_DEFAULT_SONNET_MODEL, 's')
  assert.equal(shaped.config.env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'o')
  assert.equal(shaped.config.env.ANTHROPIC_DEFAULT_FABLE_MODEL, 'f')
})

test('provider public shape exposes tier models consistently with runtime tier reads', () => {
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
  assert.equal(legacy.model, 'o')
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
  assert.equal(config.model, 'o')
})

test('legacy channel with full tierModels + selectedTier + custom model keeps mappings, env, model menu and send model on upgrade', async () => {
  const claudeProvider = require('../packages/agent/electron/providers/claude')
  const {
    readClaudeChannelProvider,
    writeClaudeChannelProvider,
    syncClaudeConfigFromDraft,
  } = await import('../packages/agent/src/components/claudeCode/utils/channelAdapter.mjs')
  const { collectClaudeProviderModelIds } = await import('../packages/agent/src/components/claudeCode/utils/claudePanelRuntime.mjs')
  const { resolveClaudeSessionModel } = await import('../packages/agent/shared/providerModelGuard.mjs')

  const placeholderToken = 'unit-test-placeholder-token'
  const tiers = {
    haiku: 'glm-flash',
    sonnet: 'deepseek-v4-pro',
    opus: 'kimi-k2.6',
    fable: 'fable-5',
  }
  const storedRow = {
    id: 'legacy-row',
    agentType: 'claude',
    name: 'Legacy',
    isActive: true,
    config: {
      key: placeholderToken,
      url: 'https://api.example.invalid',
      model: 'sonnet', // 旧版本残留的 tier 名，不应再原样留在配置 JSON
      env: {
        ANTHROPIC_AUTH_TOKEN: placeholderToken,
        ANTHROPIC_BASE_URL: 'https://api.example.invalid',
        ANTHROPIC_MODEL: 'deepseek-v4-pro',
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-flash',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'deepseek-v4-pro',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'kimi-k2.6',
        ANTHROPIC_DEFAULT_FABLE_MODEL: 'fable-5',
      },
    },
    metadata: {
      selectedTier: 'sonnet',
      tierModels: tiers,
      model: 'deepseek-v4-pro',
      models: ['deepseek-v4-pro', 'glm-flash', 'kimi-k2.6', 'fable-5'],
      appLanguage: 'zh-CN',
      permissionPolicy: 'ask',
    },
  }
  const legacy = claudeProvider.storage.shape.daoToLegacy(storedRow, {
    id: 'legacy-row',
    name: 'Legacy',
    key: placeholderToken,
    url: 'https://api.example.invalid',
  })
  assert.equal(legacy.model, 'deepseek-v4-pro')
  assert.equal(legacy.selectedTier, 'sonnet')
  assert.deepEqual(legacy.tierModels, tiers)

  // 激活/导出下发的 settings.json 形态：档位 env 原样保留，model/ANTHROPIC_MODEL 指向主档位真实模型 ID。
  const { buildClaudeSettingsConfig } = claudeProvider.importExport.sqlHelpers
  const config = buildClaudeSettingsConfig(legacy, { includeSecrets: true })
  assert.equal(config.model, 'deepseek-v4-pro')
  assert.equal(config.env.ANTHROPIC_MODEL, 'deepseek-v4-pro')
  assert.equal(config.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'glm-flash')
  assert.equal(config.env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'deepseek-v4-pro')
  assert.equal(config.env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'kimi-k2.6')
  assert.equal(config.env.ANTHROPIC_DEFAULT_FABLE_MODEL, 'fable-5')
  assert.equal(Object.prototype.hasOwnProperty.call(config.env, 'ANTHROPIC_REASONING_MODEL'), false)

  // 旧数据迁移/归一不丢档位映射，也不把主档位改成 tier 名。
  const shaped = normalizeClaudeProviderStorageShape({ config: legacy.config, metadata: {}, provider: legacy })
  assert.deepEqual(shaped.metadata.tierModels, tiers)
  assert.equal(shaped.metadata.selectedTier, 'sonnet')
  assert.equal(shaped.metadata.model, 'deepseek-v4-pro')
  assert.equal(shaped.config.model, 'deepseek-v4-pro')
  assert.equal(shaped.config.env.ANTHROPIC_MODEL, 'deepseek-v4-pro')
  assert.equal(shaped.config.env.ANTHROPIC_DEFAULT_FABLE_MODEL, 'fable-5')

  // 模型弹窗候选 = 各已映射档位槽位的真实模型 ID（按四档顺序）。
  assert.deepEqual(
    collectClaudeProviderModelIds(legacy),
    ['glm-flash', 'deepseek-v4-pro', 'kimi-k2.6', 'fable-5'],
  )
  // 发送解析：选中的真实模型 ID 保留；失效模型回落到主档位模型。
  assert.deepEqual(resolveClaudeSessionModel({
    requestedModel: 'kimi-k2.6',
    requestedTier: 'opus',
    activeTierModels: legacy.tierModels,
    activeSelectedTier: legacy.selectedTier,
    fallbackModel: legacy.model,
    activeModel: legacy.model,
    activeModels: collectClaudeProviderModelIds(legacy),
  }), { model: 'kimi-k2.6', tier: 'opus', remapped: false })
  assert.deepEqual(resolveClaudeSessionModel({
    requestedModel: 'removed-model',
    requestedTier: 'opus',
    activeTierModels: legacy.tierModels,
    activeSelectedTier: legacy.selectedTier,
    fallbackModel: legacy.model,
    activeModel: legacy.model,
    activeModels: collectClaudeProviderModelIds(legacy),
  }), { model: 'deepseek-v4-pro', tier: 'sonnet', remapped: true, previousModel: 'removed-model' })

  // 编辑时读取完整行：真实 Key 进入草稿/配置 JSON；改主档位/其他历史模型不丢未触碰的档位映射。
  const draft = readClaudeChannelProvider(legacy)
  assert.equal(draft.key, placeholderToken)
  assert.equal(draft.selectedTier, 'sonnet')
  assert.equal(draft.model, 'deepseek-v4-pro')
  assert.deepEqual(draft.tierModels, tiers)
  const synced = syncClaudeConfigFromDraft(draft)
  assert.equal(synced.model, 'deepseek-v4-pro')
  assert.equal(synced.env.ANTHROPIC_MODEL, 'deepseek-v4-pro')
  assert.equal(synced.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'glm-flash')
  assert.equal(synced.env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'deepseek-v4-pro')
  assert.equal(synced.env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'kimi-k2.6')
  assert.equal(synced.env.ANTHROPIC_DEFAULT_FABLE_MODEL, 'fable-5')
  assert.equal(synced.env.ANTHROPIC_AUTH_TOKEN, placeholderToken)

  const saved = writeClaudeChannelProvider({ ...draft, otherModels: ['extra-model'] })
  assert.equal(saved.key, placeholderToken)
  assert.deepEqual(saved.tierModels, tiers)
  assert.equal(saved.selectedTier, 'sonnet')
  assert.equal(saved.model, 'deepseek-v4-pro')
  assert.equal(saved.config.model, 'deepseek-v4-pro')
  assert.equal(saved.config.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'glm-flash')
  assert.equal(saved.config.env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'deepseek-v4-pro')
  assert.equal(saved.config.env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'kimi-k2.6')
  assert.equal(saved.config.env.ANTHROPIC_DEFAULT_FABLE_MODEL, 'fable-5')

  // 仅修改主档位时，其它档位映射保持原样，配置 JSON 同步指向新的主档位模型 ID。
  const switched = writeClaudeChannelProvider({ ...draft, selectedTier: 'opus', tierModels: { ...tiers, opus: 'kimi-k2.6-new' } })
  assert.equal(switched.selectedTier, 'opus')
  assert.equal(switched.model, 'kimi-k2.6-new')
  assert.equal(switched.config.model, 'kimi-k2.6-new')
  assert.equal(switched.config.env.ANTHROPIC_MODEL, 'kimi-k2.6-new')
  assert.equal(switched.config.env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'deepseek-v4-pro')
  assert.equal(switched.config.env.ANTHROPIC_DEFAULT_FABLE_MODEL, 'fable-5')
})

test('legacy old-shape channel without explicit default model resolves main model from selected tier mapping', () => {
  const claudeProvider = require('../packages/agent/electron/providers/claude')
  const shaped = normalizeClaudeProviderStorageShape({
    config: {
      model: 'sonnet',
      env: {
        ANTHROPIC_BASE_URL: 'https://api.example.invalid',
        ANTHROPIC_MODEL: 'old-sonnet-model',
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'old-haiku',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'old-sonnet-model',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'old-opus',
        ANTHROPIC_DEFAULT_FABLE_MODEL: 'old-fable',
      },
    },
    metadata: {},
    provider: { name: 'Old', selectedTier: 'sonnet' },
  })
  assert.deepEqual(shaped.metadata.tierModels, {
    haiku: 'old-haiku',
    sonnet: 'old-sonnet-model',
    opus: 'old-opus',
    fable: 'old-fable',
  })
  assert.equal(shaped.metadata.selectedTier, 'sonnet')
  assert.equal(shaped.metadata.model, 'old-sonnet-model')
  assert.equal(shaped.config.model, 'old-sonnet-model')
  assert.equal(shaped.config.env.ANTHROPIC_MODEL, 'old-sonnet-model')
  assert.equal(shaped.config.env.ANTHROPIC_DEFAULT_FABLE_MODEL, 'old-fable')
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

test('claudeAgent runtime carries tier env to CLI subtasks and writes actual main model to settings patch', () => {
  const source = read('packages', 'agent', 'electron', 'claudeAgent.js')
  const runtimeStart = source.indexOf('function resolveEffectiveRuntimeConfig(')
  const runtimeEnd = source.indexOf('function buildClaudeRuntimeSettingsPatch(', runtimeStart)
  const runtimeBody = source.slice(runtimeStart, runtimeEnd)
  assert.match(runtimeBody, /tierEnv\.ANTHROPIC_DEFAULT_HAIKU_MODEL = mergedTierModels\.haiku/)
  assert.match(runtimeBody, /tierEnv\.ANTHROPIC_DEFAULT_SONNET_MODEL = mergedTierModels\.sonnet/)
  assert.match(runtimeBody, /tierEnv\.ANTHROPIC_DEFAULT_OPUS_MODEL = mergedTierModels\.opus/)
  assert.match(runtimeBody, /tierEnv\.ANTHROPIC_DEFAULT_FABLE_MODEL = mergedTierModels\.fable/)
  assert.match(runtimeBody, /tierEnv\.ANTHROPIC_MODEL = nextModel/)
  assert.match(runtimeBody, /return \{[\s\S]*?tierEnv,/)
  assert.match(source, /\.\.\.runtime\.tierEnv,/)

  const patchStart = source.indexOf('function buildClaudeRuntimeSettingsPatch(')
  const patchEnd = source.indexOf('function patchClaudeRuntimeSettings(', patchStart)
  const patchBody = source.slice(patchStart, patchEnd)
  assert.match(patchBody, /env\.ANTHROPIC_MODEL = actualModel/)
  assert.match(patchBody, /const patch = \{ model: actualModel, effortLevel \}/)
})
