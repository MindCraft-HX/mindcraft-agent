import test from 'node:test'
import assert from 'node:assert/strict'
import {
  splitModelDraft,
  joinModelDraft,
  genericRead,
  genericWrite,
  validateChannelDraft,
} from '../packages/agent/src/components/agentCommon/utils/channelFormDraft.mjs'

test('splitModelDraft / joinModelDraft preserve user model order and de-duplicate', () => {
  assert.deepEqual(splitModelDraft({ model: 'b', models: [{ id: 'a' }, 'b', 'c'] }), {
    model: 'b',
    models: ['a', 'b', 'c'],
    extras: ['a', 'c'],
  })
  assert.deepEqual(splitModelDraft({ model: '', models: ['only'] }), { model: 'only', models: ['only'], extras: [] })
  assert.deepEqual(splitModelDraft({}), { model: '', models: [], extras: [] })
  assert.deepEqual(joinModelDraft({ model: 'm2', models: ['m1', 'm2', 'm3', 'm1', ''] }), {
    model: 'm2',
    models: ['m1', 'm2', 'm3'],
  })
  // 兼容旧 otherModels 传参
  assert.deepEqual(joinModelDraft({ model: 'm', otherModels: ['n', ''] }), { model: 'm', models: ['m', 'n'] })
  assert.deepEqual(joinModelDraft({ model: '', otherModels: ['x', 'y'] }), { model: 'x', models: ['x', 'y'] })
  assert.deepEqual(joinModelDraft({}), { model: '', models: [] })
})

test('genericRead clones the provider, removes clearApiKey, preserves ordered models and keeps unknown fields', () => {
  const source = {
    id: 'p1', name: 'Alpha', note: 'n', url: 'https://api.example.com', key: 'secret-should-not-matter',
    model: 'm1', models: [{ id: 'm2' }, 'm1', 'm3'], effort: 'high',
    clearApiKey: true, hasApiKey: true, api: 'openai-responses',
    configJson: '{"a":1}', tomlText: 'model = "m1"', settingsConfig: { nested: { value: 1 } },
  }
  const draft = genericRead(source)
  assert.equal(draft.id, 'p1')
  assert.equal(draft.name, 'Alpha')
  assert.equal(draft.note, 'n')
  assert.equal(draft.url, 'https://api.example.com')
  assert.equal(draft.key, 'secret-should-not-matter')
  assert.equal(draft.model, 'm1')
  assert.deepEqual(draft.models, ['m2', 'm1', 'm3'])
  assert.equal(draft.otherModels, undefined)
  assert.equal(draft.effort, 'high')
  assert.equal(draft.clearApiKey, undefined)
  assert.equal(draft.hasApiKey, true)
  assert.equal(draft.api, 'openai-responses')
  assert.equal(draft.configJson, '{"a":1}')
  assert.equal(draft.tomlText, 'model = "m1"')
  assert.deepEqual(draft.settingsConfig, { nested: { value: 1 } })
  assert.notEqual(draft.settingsConfig, source.settingsConfig, 'deep clone')
  // 空 / 非法输入有缺省字段
  const empty = genericRead(null)
  assert.deepEqual(
    { name: empty.name, note: empty.note, url: empty.url, key: empty.key, effort: empty.effort, model: empty.model, models: empty.models },
    { name: '', note: '', url: '', key: '', effort: '', model: '', models: [] },
  )
})

test('genericWrite preserves unknown fields, keeps user model order and strips UI-only fields', () => {
  const provider = {
    id: 'p1', name: 'Old', url: 'https://old.example.com', key: 'stored-key',
    model: 'old', models: ['old'], settingsConfig: { keep: true }, tomlText: 'old',
    customProviderField: 'keep-me',
  }
  const draft = {
    id: 'p1', name: '  New Name  ', note: 'new note', url: '  https://new.example.com  ', key: '',
    model: 'm2', models: ['m1', 'm2', 'm3', 'm1', ''], effort: 'high', api: 'openai-responses',
    configJson: '{"new":true}', clearApiKey: true,
    settingsConfig: { keep: true, updated: 1 }, customDraftField: 'draft-value',
  }
  const row = genericWrite(draft, { provider })
  assert.equal(row.id, 'p1')
  assert.equal(row.name, 'New Name')
  assert.equal(row.note, 'new note')
  assert.equal(row.url, 'https://new.example.com')
  assert.equal(row.key, '')
  assert.equal(row.model, 'm2')
  assert.deepEqual(row.models, ['m1', 'm2', 'm3'])
  assert.equal(row.effort, 'high')
  assert.equal(row.api, 'openai-responses')
  assert.equal(row.configJson, '{"new":true}')
  assert.deepEqual(row.settingsConfig, { keep: true, updated: 1 })
  assert.equal(row.tomlText, 'old', 'provider-only fields are kept')
  assert.equal(row.customProviderField, 'keep-me')
  assert.equal(row.customDraftField, 'draft-value')
  assert.equal(row.otherModels, undefined)
  assert.equal(row.extras, undefined)
  assert.equal(row.clearApiKey, undefined)

  // 默认模型为空时第一个模型顶替
  const filled = genericWrite({ name: 'A', key: 'k', model: '', models: ['x', 'y'] }, {})
  assert.equal(filled.model, 'x')
  assert.deepEqual(filled.models, ['x', 'y'])
  assert.equal(filled.note, '')
  assert.equal(filled.url, '')
  assert.equal(filled.effort, '')
  // provider 里的 key 在 draft 没给 key 时沿用
  const fallback = genericWrite({ name: 'A' }, { provider: { key: 'old-key', note: 'old-note' } })
  assert.equal(fallback.key, 'old-key')
  assert.equal(fallback.note, 'old-note')
})

test('validateChannelDraft enforces name, key (unless hadApiKey) and optional URL', () => {
  assert.deepEqual(validateChannelDraft({ name: '', key: 'k' }), { key: 'agent.channelNameRequired', params: {} })
  assert.deepEqual(validateChannelDraft({ name: '  ', key: 'k' }, { hadApiKey: true }), { key: 'agent.channelNameRequired', params: {} })
  assert.deepEqual(validateChannelDraft({ name: 'A', key: '' }), { key: 'agent.apiKeyRequired', params: {} })
  assert.deepEqual(validateChannelDraft({ name: 'A', key: '  ' }), { key: 'agent.apiKeyRequired', params: {} })
  assert.equal(validateChannelDraft({ name: 'A', key: '' }, { hadApiKey: true }), null)
  assert.equal(validateChannelDraft({ name: 'A', key: 'k' }), null)
  assert.deepEqual(validateChannelDraft({ name: 'A', key: 'k', url: '' }, { requireUrl: true }), { key: 'settings.pleaseSetBaseUrl', params: {} })
  assert.deepEqual(validateChannelDraft({ name: 'A', key: 'k', url: '  ' }, { requireUrl: true }), { key: 'settings.pleaseSetBaseUrl', params: {} })
  assert.equal(validateChannelDraft({ name: 'A', key: 'k', url: 'https://x' }, { requireUrl: true }), null)
  // 顺序：名称 → Key → 地址
  assert.equal(validateChannelDraft({ name: '', key: '', url: '' }, { requireUrl: true }).key, 'agent.channelNameRequired')
  assert.equal(validateChannelDraft({ name: 'A', key: '', url: '' }, { requireUrl: true }).key, 'agent.apiKeyRequired')
  // 校验函数不修改草稿
  const draft = { name: ' A ', key: ' k ', url: ' u ' }
  validateChannelDraft(draft, { requireUrl: true })
  assert.deepEqual(draft, { name: ' A ', key: ' k ', url: ' u ' })
})

test('generic read → write round-trips a channel row preserving non-first default model and exact order', () => {
  const row = {
    id: 'row-9', name: 'Alpha', url: 'https://api.example.com/v1', key: '',
    model: 'm2', models: [{ id: 'm1' }, 'm2', 'm3'], effort: '', api: 'openai-completions',
    settingsConfig: { url: 'https://api.example.com/v1/chat/completions', apiKey: '', models: [{ id: 'm1' }, { id: 'm2', vendor: 'x' }, { id: 'm3' }] },
  }
  const draft = genericRead(row)
  assert.equal(draft.model, 'm2')
  assert.deepEqual(draft.models, ['m1', 'm2', 'm3'])
  assert.equal(draft.otherModels, undefined)
  draft.name = 'Alpha 2'
  const written = genericWrite(draft, { provider: row })
  assert.equal(written.id, 'row-9')
  assert.equal(written.name, 'Alpha 2')
  assert.equal(written.key, '')
  assert.equal(written.model, 'm2')
  assert.deepEqual(written.models, ['m1', 'm2', 'm3'])
  assert.deepEqual(written.settingsConfig, row.settingsConfig)
  // 再次读取验证 100% 保持原顺序与默认模型
  const reopened = genericRead(written)
  assert.equal(reopened.model, 'm2')
  assert.deepEqual(reopened.models, ['m1', 'm2', 'm3'])
})
