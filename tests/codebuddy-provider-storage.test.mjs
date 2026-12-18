import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

const {
  normalizeCodebuddyPermissionMode,
  buildCodebuddySettingsConfig,
  normalizeCodebuddyProviderStorageShape,
  normalizeCodebuddyUrl,
  readCodebuddyConnection,
  toCodebuddyRuntime,
} = require('../packages/agent/electron/db/providerStorage/codebuddyShape')
const { daoToLegacyProvider, legacyToDaoProvider } = require('../packages/agent/electron/db/providerStorage/index')
const { VALID_AGENT_TYPES } = require('../packages/agent/electron/db/schema')

// ---------------------------------------------------------------------------
// A. Shape normalization（参照 codex-provider-defaults 系列风格）
// ---------------------------------------------------------------------------

test('codebuddy is a valid agent type in the DB schema enum', () => {
  assert.ok(VALID_AGENT_TYPES.includes('codebuddy'))
})

test('permission mode normalizes to the two-tier run_mode (A.4 decision)', () => {
  assert.equal(normalizeCodebuddyPermissionMode('auto'), 'auto')
  assert.equal(normalizeCodebuddyPermissionMode('readonly'), 'readonly')
  assert.equal(normalizeCodebuddyPermissionMode('yolo'), 'readonly')
  assert.equal(normalizeCodebuddyPermissionMode(''), 'readonly')
  assert.equal(normalizeCodebuddyPermissionMode(undefined), 'readonly')
})

test('url normalization strips whitespace but keeps the full endpoint path', () => {
  assert.equal(normalizeCodebuddyUrl('  https://open.bigmodel.cn/api/v1 '), 'https://open.bigmodel.cn/api/v1')
  assert.equal(normalizeCodebuddyUrl(null), '')
})

test('legacy provider payload round-trips through the storage shape', () => {
  const legacy = {
    name: 'GLM Coding',
    key: 'sk-glm-test',
    url: 'https://open.bigmodel.cn/api/v1',
    model: 'GLM-5.3',
    permissionMode: 'auto',
    website: 'https://bigmodel.cn',
    note: '智谱双协议',
  }
  const dao = legacyToDaoProvider(legacy, 'codebuddy')
  assert.equal(dao.name, 'GLM Coding')
  assert.equal(dao.config.key, 'sk-glm-test')
  assert.equal(dao.config.url, 'https://open.bigmodel.cn/api/v1')
  assert.equal(dao.config.model, 'GLM-5.3')
  assert.equal(dao.config.permissionMode, 'auto')
  assert.equal(dao.metadata.website, 'https://bigmodel.cn')
  assert.equal(dao.metadata.note, '智谱双协议')

  const back = daoToLegacyProvider({
    id: 'row-1',
    agentType: 'codebuddy',
    name: dao.name,
    config: dao.config,
    metadata: dao.metadata,
    isActive: true,
  })
  assert.equal(back.key, 'sk-glm-test')
  assert.equal(back.model, 'GLM-5.3')
  assert.equal(back.permissionMode, 'auto')
  assert.equal(back.website, 'https://bigmodel.cn')
  assert.equal(back.note, '智谱双协议')
})

test('invalid permission mode falls back to readonly through the full shape', () => {
  const { config } = normalizeCodebuddyProviderStorageShape({
    provider: { key: 'k', url: 'u', model: 'm', permissionMode: 'dangerous' },
  })
  assert.equal(config.permissionMode, 'readonly')
})

test('stored config maps to transport runtime (env-var injection contract, A.7)', () => {
  const runtime = toCodebuddyRuntime({
    key: ' sk-x ',
    url: 'https://api.kimi.com/coding/v1',
    model: 'kimi-k3.1-pro',
    permissionMode: 'auto',
  })
  assert.deepEqual(runtime, {
    apiKey: 'sk-x',
    baseUrl: 'https://api.kimi.com/coding/v1',
    model: 'kimi-k3.1-pro',
    permissionMode: 'auto',
    effort: '',
    // 没写 api 的旧行按 Chat Completions 带给运行时（含义与原来一样：默认值）
    api: 'openai-completions',
    authMode: 'apiKey',
  })
})

test('editing the default model adds it to CC Switch models and runtime import selects API mode', () => {
  const settings = buildCodebuddySettingsConfig({
    key: 'fixture', url: 'https://api.example/v1', model: 'new-model',
    settingsConfig: { vendor: 'Fixture', url: 'https://api.example/v1/chat/completions', apiKey: 'fixture', models: [{ id: 'old-model', custom: true }] },
  })
  assert.deepEqual(settings.models.map(model => model.id), ['new-model', 'old-model'])
  assert.equal(settings.models[1].custom, true)
  assert.equal(toCodebuddyRuntime({ key: 'fixture', authMode: 'account' }).authMode, 'apiKey')
})

test('empty row config degrades to readonly empty runtime', () => {
  assert.deepEqual(toCodebuddyRuntime({}), {
    apiKey: '',
    baseUrl: '',
    model: '',
    permissionMode: 'readonly',
    effort: '',
    api: 'openai-completions',
    authMode: 'apiKey',
  })
})

test('latest WorkBuddy settings/meta/models survive daoToLegacy/legacyToDao without losing unknown fields', () => {
  const settingsConfig = {
    vendor: 'Fixture Vendor',
    url: 'https://workbuddy.example/v1/chat/completions',
    apiKey: 'sk-workbuddy-fixture',
    api: 'openai-completions',
    models: [{
      id: 'fixture-reasoner',
      name: 'Fixture Reasoner',
      maxInputTokens: 200000,
      maxOutputTokens: 16384,
      supportsToolCall: true,
      supportsImages: true,
      supportsReasoning: true,
      reasoning: {
        supportedEfforts: ['low', 'high', 'xhigh'],
        defaultEffort: 'high',
        canDisableThinking: false,
        futureReasoning: 'keep',
      },
      thinkingLevelMap: { off: null, low: 'low', high: 'high', xhigh: 'max' },
      futureModelField: { keep: true },
    }],
    futureRootField: { keep: 'root' },
  }
  const legacy = {
    name: 'Latest WorkBuddy',
    settingsConfig,
    ccSwitchAppType: 'workbuddy',
    models: settingsConfig.models,
    effort: 'xhigh',
    authMode: 'apiKey',
    permissionMode: 'auto',
    meta: {
      authBinding: { source: 'managed_account', authProvider: 'future', accountId: 'fixture' },
      futureMetaField: [1, 2, 3],
      mindcraft: { effort: 'xhigh', authMode: 'apiKey', permissionMode: 'auto', futurePreference: true },
    },
  }
  const dao = legacyToDaoProvider(legacy, 'codebuddy')
  assert.equal(dao.config.key, 'sk-workbuddy-fixture')
  assert.equal(dao.config.url, settingsConfig.url)
  assert.equal(dao.config.model, 'fixture-reasoner')
  assert.equal(dao.config.effort, 'xhigh')
  assert.equal(dao.config.authMode, 'apiKey')
  assert.deepEqual(dao.config.settingsConfig, settingsConfig)
  assert.deepEqual(dao.metadata.authBinding, legacy.meta.authBinding)
  assert.deepEqual(dao.metadata.futureMetaField, [1, 2, 3])

  const back = daoToLegacyProvider({
    id: 'row-latest', agentType: 'codebuddy', name: dao.name,
    config: dao.config, metadata: dao.metadata, isActive: true,
  })
  assert.deepEqual(back.settingsConfig, settingsConfig)
  assert.deepEqual(back.models, settingsConfig.models)
  assert.deepEqual(back.meta.authBinding, legacy.meta.authBinding)
  assert.deepEqual(back.meta.futureMetaField, [1, 2, 3])
  assert.equal(back.meta.mindcraft.futurePreference, true)
  assert.equal(back.effort, 'xhigh')
  assert.equal(back.authMode, 'apiKey')
  assert.equal(back.api, 'openai-completions', '渠道的 API 格式随 daoToLegacy 回到渲染端')
  assert.deepEqual(toCodebuddyRuntime(back), {
    apiKey: 'sk-workbuddy-fixture',
    baseUrl: 'https://workbuddy.example/v1',
    model: 'fixture-reasoner',
    permissionMode: 'auto',
    effort: 'xhigh',
    api: 'openai-completions',
    authMode: 'apiKey',
  })

  const editedModels = back.settingsConfig.models.map((model, index) => index === 0
    ? { ...model, futureModelField: { keep: 'edited-in-json-editor' } }
    : model)
  const edited = legacyToDaoProvider({
    ...back,
    settingsConfig: { ...back.settingsConfig, models: editedModels },
  }, 'codebuddy')
  assert.deepEqual(edited.config.models[0].futureModelField, { keep: 'edited-in-json-editor' })
  assert.deepEqual(edited.config.settingsConfig.models[0].futureModelField, { keep: 'edited-in-json-editor' })
})

test('settingsConfig alone derives runtime fields and direct CodeBuddy model data remains readable', () => {
  const runtime = toCodebuddyRuntime({
    settingsConfig: {
      vendor: 'Direct', url: 'https://direct.example/openai/v1/chat/completions', apiKey: 'sk-direct-fixture',
      name: 'Direct Model', supportsReasoning: true, futureField: 'keep',
    },
    ccSwitchAppType: 'codebuddy',
    ccSwitchId: 'direct-model-id',
  })
  assert.equal(runtime.apiKey, 'sk-direct-fixture')
  assert.equal(runtime.baseUrl, 'https://direct.example/openai/v1')
  assert.equal(runtime.model, 'direct-model-id')
  assert.equal(readCodebuddyConnection({ settingsConfig: { models: [{ id: 'm', custom: 1 }], url: 'u', apiKey: 'k' } }).models[0].custom, 1)
})

test('selected model credentials override shared values without affecting fallback models', () => {
  const settingsConfig = {
    url: 'https://shared.example/v1/chat/completions', apiKey: 'shared-key', api: 'openai-completions',
    models: [
      { id: 'shared-model' },
      { id: 'override-model', url: 'https://override.example/v1/chat/completions', apiKey: 'override-key' },
    ],
  }
  const overridden = toCodebuddyRuntime({ settingsConfig, model: 'override-model' })
  assert.equal(overridden.apiKey, 'override-key')
  assert.equal(overridden.baseUrl, 'https://override.example/v1')
  const fallback = toCodebuddyRuntime({ settingsConfig, model: 'shared-model' })
  assert.equal(fallback.apiKey, 'shared-key')
  assert.equal(fallback.baseUrl, 'https://shared.example/v1')
})

test('Responses endpoints stay unchanged while chat endpoints gain their required suffix', () => {
  const responses = buildCodebuddySettingsConfig({
    url: 'https://responses.example/v1', apiKey: 'k', model: 'm', api: 'openai-responses',
    settingsConfig: { url: 'https://responses.example/v1', apiKey: 'k', api: 'openai-responses', models: [{ id: 'm' }] },
  })
  assert.equal(responses.api, 'openai-responses')
  assert.equal(responses.url, 'https://responses.example/v1')
  const chat = buildCodebuddySettingsConfig({ url: 'https://chat.example/v1', apiKey: 'k', model: 'm', api: 'openai-completions' })
  assert.equal(chat.url, 'https://chat.example/v1/chat/completions')
})

test('runtime carries the stored API format; a Responses channel reaches the CLI as Responses (appendix I.5 item 1)', () => {
  // 此前 toCodebuddyRuntime 不带 api：存成 openai-responses 的渠道（例如导入的行）照样被当成 Chat 跑，智谱回 403。
  const row = {
    key: 'fixture', model: 'fixture-reasoner', permissionMode: 'auto', effort: 'high',
    settingsConfig: {
      url: 'https://open.example/api/v1', apiKey: 'fixture', api: 'openai-responses', models: [{ id: 'fixture-reasoner' }],
    },
  }
  const dao = legacyToDaoProvider({ name: 'Responses', ...row, models: row.settingsConfig.models, settingsConfig: row.settingsConfig }, 'codebuddy')
  assert.equal(dao.config.api, 'openai-responses')
  const back = daoToLegacyProvider({ id: 'row-responses', agentType: 'codebuddy', name: dao.name, config: dao.config, metadata: dao.metadata, isActive: true })
  assert.equal(back.api, 'openai-responses', '设置页表单据此显示“OpenAI Responses”')
  assert.deepEqual(toCodebuddyRuntime(dao.config), {
    apiKey: 'fixture',
    baseUrl: 'https://open.example/api/v1',
    model: 'fixture-reasoner',
    permissionMode: 'auto',
    effort: 'high',
    api: 'openai-responses',
    authMode: 'apiKey',
  })
  // 基址里带了完整的 /responses 后缀：运行时去掉，CLI 自己拼
  assert.equal(toCodebuddyRuntime({ ...dao.config, url: 'https://open.example/api/v1/responses/' }).baseUrl, 'https://open.example/api/v1')
  // 其它取值原样带给运行时（含义不变：传输层只把 openai-responses 当 Responses，其余都按 Chat）
  assert.equal(toCodebuddyRuntime({ key: 'k', url: 'https://a.example/v1', api: 'anthropic-messages' }).api, 'anthropic-messages')
})
