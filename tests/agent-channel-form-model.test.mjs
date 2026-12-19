import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import {
  apiFormatLabelKey,
  buildChannelModels,
  buildModelSuggestions,
  describeProbe,
  groupModelChoices,
  keepModelEntries,
  normalizeApiFormat,
  presetFormatForApi,
  presetFormatToApi,
  probeErrorReason,
  splitChannelModels,
  toModelIds,
  toModelItems,
} from '../packages/agent/src/components/agentCommon/utils/channelFormModel.mjs'

const require = createRequire(import.meta.url)
const { normalizeAntigravityProviderStorageShape } = require('../packages/agent/electron/db/providerStorage/antigravityShape')
const { normalizeCodebuddyProviderStorageShape, toCodebuddyRuntime } = require('../packages/agent/electron/db/providerStorage/codebuddyShape')

// 与 vue-i18n 的 t(key, params) 同形：按键取名，参数原样代入
const messages = {
  'agent.connectionOk': '连接成功：{count} 个模型（{ms} 毫秒）',
  'agent.connectionNoModels': '连接成功，但端点没有返回模型',
  'agent.connectionFailed': '连接失败：{reason}',
  'agent.probeMissingKey': '没有可用的 Key',
  'agent.probeMissingUrl': '请填写地址',
  'agent.probeInvalidUrl': '地址格式不对',
  'agent.probeTimeout': '连接超时',
  'agent.probeNetwork': '无法连接：{reason}',
  'agent.probeAuthFailed': 'Key 无效或没有权限（HTTP {status}）',
  'settings.apiKeyInvalidShort': 'Key 无效',
}
const t = (key, params = {}) => String(messages[key] || key).replace(/\{(\w+)\}/g, (_, name) => params[name])

test('a channel keeps several models: the default one first, ids only, no duplicates', () => {
  assert.deepEqual(toModelIds(['b', { id: 'a' }, 'b', '', null, { id: ' ' }], 'c'), ['c', 'b', 'a'])
  assert.deepEqual(buildChannelModels({ model: 'GLM-default', extras: ['GLM-other', 'GLM-default'] }), {
    model: 'GLM-default',
    models: ['GLM-default', 'GLM-other'],
  })
  // 没填默认模型时，第一个其他模型顶上，列表不为空
  assert.deepEqual(buildChannelModels({ model: ' ', extras: ['x', 'y'] }), { model: 'x', models: ['x', 'y'] })
  assert.deepEqual(buildChannelModels({}), { model: '', models: [] })
  assert.deepEqual(splitChannelModels({ model: 'b', models: [{ id: 'a' }, 'b', 'c'] }), { model: 'b', extras: ['a', 'c'] })
  assert.deepEqual(splitChannelModels({ model: '', models: ['only'] }), { model: 'only', extras: [] })
})

test('WorkBuddy model entries keep their other fields when the model is still selected', () => {
  const previous = [{ id: 'a', vendor: 'example', maxInputTokens: 1000 }, { id: 'b' }, 'c']
  assert.deepEqual(keepModelEntries(previous, ['b', 'a', 'new']), [
    { id: 'b' },
    { id: 'a', vendor: 'example', maxInputTokens: 1000 },
    { id: 'new' },
  ])
  assert.deepEqual(keepModelEntries(undefined, ['a']), [{ id: 'a' }])
  assert.deepEqual(keepModelEntries(previous, undefined), [])
})

test('selectable models list what the CLI session offers first and keep the endpoint list as a reference', () => {
  // 真实来源（CLI 会话提供的型号）在前并保留显示名；端点清单只补它没有的，重名的不重复列
  const sessionModels = [
    { id: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' },
    { id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash Lite' },
  ]
  const fetched = [
    { id: 'gemini-3.1-pro-preview', name: 'gemini-3.1-pro-preview' },
    { id: 'gemini-3.1-pro' },
    { id: 'gemini-3.1-flash', name: '' },
  ]
  assert.deepEqual(groupModelChoices({ sessionModels, fetched }), [
    { source: 'session', items: sessionModels },
    { source: 'endpoint', items: [{ id: 'gemini-3.1-pro-preview', name: 'gemini-3.1-pro-preview' }, { id: 'gemini-3.1-flash', name: '' }] },
  ])
  // 只有端点清单（WorkBuddy，或 Antigravity 的 CLI 清单拿不到时）：与原来一样
  assert.deepEqual(groupModelChoices({ fetched: [{ id: 'glm-x' }] }), [{ source: 'endpoint', items: [{ id: 'glm-x', name: '' }] }])
  // 只有 CLI 会话的清单：只列它，不凭空造一份端点清单
  assert.deepEqual(groupModelChoices({ sessionModels: ['a'] }), [{ source: 'session', items: [{ id: 'a', name: '' }] }])
  // 两份都没有（或传进来的不是数组）：什么都不列，界面保持原样
  assert.deepEqual(groupModelChoices({}), [])
  assert.deepEqual(groupModelChoices({ sessionModels: null, fetched: 'oops' }), [])
  assert.deepEqual(groupModelChoices(), [])
  // 字符串、`{ value, label }` 这类条目也认；空的和重复的丢掉，顺序跟随输入
  assert.deepEqual(toModelItems(['a', { value: 'b', label: 'B' }, { id: 'a' }, { id: ' ' }, null, 7]), [
    { id: 'a', name: '' },
    { id: 'b', name: 'B' },
  ])
})

test('probe results become short, localised text with the key already removed upstream', () => {
  assert.deepEqual(describeProbe({ ok: true, elapsed: 123, models: [{ id: 'a' }, { id: 'b' }] }, t), {
    kind: 'ok',
    text: '连接成功：2 个模型（123 毫秒）',
  })
  assert.deepEqual(describeProbe({ ok: true, elapsed: 5, models: [] }, t), { kind: 'empty', text: '连接成功，但端点没有返回模型' })
  // 契约升级（2026-12-18 真机回归第 6 节第 2 条）：鉴权失败不再把端点返回的原始 JSON 甩给用户。
  // 此前这里断言的是原样透传：“连接失败：HTTP 401: {"error":"invalid api key"}”。
  assert.deepEqual(describeProbe({ ok: false, status: 401, error: 'HTTP 401: {"error":"invalid api key"}' }, t), {
    kind: 'error',
    text: '连接失败：Key 无效或没有权限（HTTP 401）',
  })
  // 只带错误文字（没有 status 字段）时从 HTTP 状态码认；其它状态码保持原样。
  assert.equal(probeErrorReason({ error: 'HTTP 403: {"error":"forbidden"}' }, t), 'Key 无效或没有权限（HTTP 403）')
  assert.equal(probeErrorReason({ status: 401, error: '' }, t), 'Key 无效或没有权限（HTTP 401）')
  assert.equal(probeErrorReason({ status: 404, error: 'HTTP 404: {"error":"not found"}' }, t), 'HTTP 404: {"error":"not found"}')
  assert.equal(describeProbe(null, t), null)
  for (const [error, text] of [
    ['missing_key', '没有可用的 Key'],
    ['missing_url', '请填写地址'],
    ['invalid_url', '地址格式不对'],
    ['timeout', '连接超时'],
    ['network: ECONNREFUSED', '无法连接：ECONNREFUSED'],
    ['', 'Key 无效'],
  ]) {
    assert.equal(probeErrorReason({ error }, t), text)
  }
})

test('API format helpers normalize values, map presets and resolve option labels', () => {
  const WB = ['openai-completions', 'openai-responses']
  const CX = ['responses', 'chat']
  assert.equal(normalizeApiFormat('', WB), 'openai-completions')
  assert.equal(normalizeApiFormat('openai-responses', WB), 'openai-responses')
  assert.equal(normalizeApiFormat('anthropic-messages', WB), 'openai-completions')
  assert.equal(normalizeApiFormat('responses', CX), 'responses')
  assert.equal(normalizeApiFormat('openai-completions', CX), 'chat')
  assert.equal(normalizeApiFormat('responses', []), '')
  assert.equal(presetFormatForApi('openai-responses', WB), 'responses')
  assert.equal(presetFormatForApi('chat', CX), 'chat')
  assert.equal(presetFormatForApi('anything', []), '')
  assert.equal(presetFormatToApi('responses', WB), 'openai-responses')
  assert.equal(presetFormatToApi('chat', WB), 'openai-completions')
  assert.equal(presetFormatToApi('chat', CX), 'chat')
  assert.equal(presetFormatToApi('responses', []), '')
  assert.equal(apiFormatLabelKey('responses'), 'agent.apiFormatResponses')
  assert.equal(apiFormatLabelKey('chat'), 'agent.apiFormatChat')
  assert.equal(apiFormatLabelKey('openai-completions'), 'agent.apiFormatChatCompletions')
  assert.equal(apiFormatLabelKey('openai-responses'), 'agent.apiFormatOpenaiResponses')
  assert.equal(apiFormatLabelKey('unknown'), '')
  assert.deepEqual(buildModelSuggestions({
    selectedIds: ['a'], sessionModels: [{ id: 'b' }, 'a'], fetched: [{ id: 'c', name: 'C' }], modelOptions: ['d', 'c'],
  }), ['a', 'b', 'c', 'd'])
  assert.deepEqual(buildModelSuggestions({
    selectedIds: ['x'], sessionModels: [], fetched: ['endpoint'], modelOptions: ['m'], endpointModelsReadOnly: true,
  }), ['x', 'm'])
})

test('what the form saves round-trips through both storage shapes with every model kept', () => {
  // Antigravity：models 是字符串数组，地址存基址
  const antigravitySaved = normalizeAntigravityProviderStorageShape({
    provider: {
      id: 'agy-1', name: 'Example', key: 'test-key-placeholder', url: 'https://api.example.invalid/antigravity',
      model: 'gemini-example-pro', models: ['gemini-example-pro', 'gemini-example-flash'],
      thoughtLevel: 'high', runMode: 'plan', noProxy: false,
      settingsConfig: { gateway: { models: ['gemini-example-pro', 'gemini-example-flash'] } },
    },
  })
  assert.equal(antigravitySaved.config.url, 'https://api.example.invalid/antigravity')
  assert.equal(antigravitySaved.config.model, 'gemini-example-pro')
  assert.deepEqual(antigravitySaved.config.models, ['gemini-example-pro', 'gemini-example-flash'])

  // WorkBuddy：models 是 models.json 条目，条目上的其它字段保留；运行时基址不带 /chat/completions
  const codebuddySaved = normalizeCodebuddyProviderStorageShape({
    provider: {
      id: 'wb-1', name: 'Example', key: 'test-key-placeholder', url: 'https://api.example.invalid/v1',
      model: 'model-a', models: ['model-a', 'model-b'],
      effort: '', permissionMode: 'readonly',
      settingsConfig: {
        url: 'https://api.example.invalid/v1/chat/completions',
        models: keepModelEntries([{ id: 'model-b', vendor: 'example' }, { id: 'model-a' }], ['model-a', 'model-b']),
      },
    },
  })
  assert.equal(codebuddySaved.config.model, 'model-a')
  assert.deepEqual(codebuddySaved.config.models, [{ id: 'model-a' }, { id: 'model-b', vendor: 'example' }])
  assert.equal(toCodebuddyRuntime(codebuddySaved.config).baseUrl, 'https://api.example.invalid/v1')
})
