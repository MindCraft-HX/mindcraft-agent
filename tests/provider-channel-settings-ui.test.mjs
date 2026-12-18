import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { toModelIds, keepModelEntries } from '../packages/agent/src/components/agentCommon/utils/channelFormModel.mjs'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc')

const FILES = [
  'packages/agent/src/components/agentCommon/components/ProviderChannelsSettings.vue',
  'packages/agent/src/components/codeBuddy/components/APISetting.vue',
  'packages/agent/src/components/antigravity/components/APISetting.vue',
]

test('shared channel manager and both provider settings compile', () => {
  for (const filename of FILES) {
    const source = fs.readFileSync(filename, 'utf8')
    const { descriptor, errors } = parse(source, { filename })
    assert.deepEqual(errors, [], filename)
    const script = compileScript(descriptor, { id: `channels-${filename.split('/').at(-2)}` })
    const template = compileTemplate({
      source: descriptor.template.content,
      filename,
      id: `channels-${filename.split('/').at(-2)}`,
      compilerOptions: { bindingMetadata: script.bindings },
    })
    assert.deepEqual(template.errors, [], filename)
  }
})

test('both settings expose mutually exclusive account/API paths and shared multi-channel CRUD', () => {
  const manager = fs.readFileSync(FILES[0], 'utf8')
  for (const operation of ['addProvider', 'openEdit', 'copyProvider', 'removeProvider', 'activate']) assert.match(manager, new RegExp(`function ${operation}\\(`))
  // 列表只知道“这一行是否已存有 Key”，编辑草稿不带秘密；密码输入在公共表单里，默认掩码。
  assert.match(manager, /draftHadApiKey\.value = provider\.hasApiKey === true/)
  assert.match(manager, /draft\.value = cleanProvider\(\{ \.\.\.provider, key: '' \}\)/)
  assert.match(manager, /:had-api-key="draftHadApiKey"/)
  assert.match(fs.readFileSync('packages/agent/src/components/agentCommon/components/ProviderChannelForm.vue', 'utf8'), /:type="showKey \? 'text' : 'password'"/)
  for (const [filename, provider] of [[FILES[1], 'codebuddy'], [FILES[2], 'antigravity']]) {
    const source = fs.readFileSync(filename, 'utf8')
    assert.match(source, /ProviderChannelsSettings/)
    assert.match(source, /authMode === 'account'/)
    assert.match(source, new RegExp(`${provider}GetProviders`))
    assert.match(source, new RegExp(`${provider}SetAuthMode`))
  }
})

test('clearing Antigravity effort does not resurrect the previous thoughtLevel', () => {
  const source = fs.readFileSync(FILES[0], 'utf8')
  const cleanProvider = loadCleanProvider(source)
  assert.equal(cleanProvider({ effort: '', thoughtLevel: 'high' }).thoughtLevel, '')
  assert.equal(cleanProvider({ thoughtLevel: 'low' }).thoughtLevel, 'low')
})

/** cleanProvider 及其紧随其后的辅助函数（在 loadProviders 之前），带着它们用到的纯函数一起求值。 */
function loadCleanProvider(source, kind = 'antigravity') {
  const start = source.indexOf('function cleanProvider(')
  const end = source.indexOf('\nasync function loadProviders', start)
  assert.ok(start >= 0 && end > start)
  return new Function('props', 'toModelIds', 'keepModelEntries', `${source.slice(start, end)}\nreturn cleanProvider`)(
    { kind }, toModelIds, keepModelEntries)
}

test('the channel dialog mirrors Codex / Claude Code: presets, several models, a real connection test', () => {
  const form = fs.readFileSync('packages/agent/src/components/agentCommon/components/ProviderChannelForm.vue', 'utf8')
  // 与 Codex ProviderForm 相同的弹窗骨架与字段：名称、Key（掩码）、预设地址、模型
  assert.match(form, /\$t\('settings\.addProvider'\) : \$t\('settings\.editProvider'\)/)
  assert.match(form, /\$t\('settings\.providerName'\)/)
  assert.match(form, /<ApiBaseInput[\s\S]*?:agent-type="kind"/)
  assert.match(form, /:type="showKey \? 'text' : 'password'"/)
  // 多模型：默认模型 + 其他模型；保存时 model 是默认模型，models 是全部模型
  assert.match(form, /\$t\('agent\.defaultModel'\)/)
  assert.match(form, /\$t\('agent\.otherModels'\)/)
  assert.match(form, /buildChannelModels\(\{ model: form\.model, extras: extraModels\.value \}\)/)
  assert.match(form, /const \{ model, models \} = buildChannelModels\(/)
  assert.match(form, /emit\('save', \{[\s\S]*?\bmodel,\s*\n\s*models,/)
  // 获取模型列表 / 测试连接：一次真实请求，Key 留空时由主进程取这一行已保存的 Key
  assert.match(form, /data-testid="channel-fetch-models"/)
  assert.match(form, /data-testid="channel-test-connection"/)
  assert.match(form, /props\.api\.probe\?\.\(\{[\s\S]*?providerId: props\.isNew \? '' : String\(props\.provider\?\.id \|\| ''\),/)
  assert.match(form, /:disabled="probing"/)
  assert.doesNotMatch(form, /console\./)

  const manager = fs.readFileSync(FILES[0], 'utf8')
  assert.match(manager, /:api="api"/)
  assert.match(manager, /function validateProvider\(/)
  assert.match(manager, /props\.api\.probe\(\{ providerId: provider\.id \|\| '', url: provider\.url \|\| '' \}\)/)
  assert.match(manager, /clone\.models = toModelIds\(clone\.models, clone\.model\)/)
  assert.match(manager, /function mirrorDeclaredModels\(/)
})

test('every model saved by the dialog reaches the stored channel and the composer list', () => {
  const cleanProvider = loadCleanProvider(fs.readFileSync(FILES[0], 'utf8'))
  const { normalizeAntigravityProviderStorageShape } = require('../packages/agent/electron/db/providerStorage/antigravityShape')
  const { normalizeCodebuddyProviderStorageShape } = require('../packages/agent/electron/db/providerStorage/codebuddyShape')

  // 编辑一条已有两个模型的 Antigravity 渠道，去掉一个、再加一个
  const antigravity = cleanProvider({
    id: 'agy-1', name: 'Example', key: '', url: 'https://api.example.invalid/antigravity',
    model: 'gemini-example-pro', models: ['gemini-example-pro', 'gemini-example-flash', 'gemini-example-new'],
    thoughtLevel: 'high', runMode: 'default', noProxy: true,
    settingsConfig: { env: { GOOGLE_GEMINI_BASE_URL: 'https://api.example.invalid/antigravity' }, gateway: { models: ['gemini-example-pro', 'gemini-example-flash'] } },
  })
  assert.deepEqual(antigravity.models, ['gemini-example-pro', 'gemini-example-flash', 'gemini-example-new'])
  assert.deepEqual(antigravity.settingsConfig.gateway.models, antigravity.models)
  const storedAgy = normalizeAntigravityProviderStorageShape({ provider: antigravity }).config
  assert.deepEqual(storedAgy.models, antigravity.models)
  assert.equal(storedAgy.model, 'gemini-example-pro')
  assert.equal(storedAgy.url, 'https://api.example.invalid/antigravity')

  // WorkBuddy：条目上的其它字段保留，新模型只有 id；未改动的行再次清理结果不变
  const codebuddy = loadCleanProvider(fs.readFileSync(FILES[0], 'utf8'), 'codebuddy')
  const wb = codebuddy({
    id: 'wb-1', name: 'Example', key: '', url: 'https://api.example.invalid/v1',
    model: 'model-a', models: [{ id: 'model-b', vendor: 'example' }, { id: 'model-a' }],
    permissionMode: 'readonly', effort: '',
    settingsConfig: { url: 'https://api.example.invalid/v1/chat/completions', apiKey: '', models: [{ id: 'model-b', vendor: 'example' }, { id: 'model-a' }] },
  })
  assert.deepEqual(wb.models, ['model-a', 'model-b'])
  assert.deepEqual(wb.settingsConfig.models, [{ id: 'model-a' }, { id: 'model-b', vendor: 'example' }])
  assert.deepEqual(codebuddy(wb), wb)
  const storedWb = normalizeCodebuddyProviderStorageShape({ provider: wb }).config
  assert.deepEqual(storedWb.models.map(item => item.id), ['model-a', 'model-b'])
  assert.equal(storedWb.model, 'model-a')
})

test('WorkBuddy settings no longer carry the "port a channel" section', () => {
  const source = fs.readFileSync(FILES[1], 'utf8')
  assert.doesNotMatch(source, /cbPort|PortChannel|channelPort|previewPort|commitPort|portSources/)
  assert.doesNotMatch(source, /codexGetProviders/)
})

const require2 = createRequire(import.meta.url)

test('import partial failures stay visible and Antigravity login progress is restorable', () => {
  const importSource = fs.readFileSync('packages/agent/src/components/agentCommon/components/ImportConfig.vue', 'utf8')
  assert.match(importSource, /runtimeWarnings/)
  assert.match(importSource, /provider\._action = 'skip'/)
  const agySource = fs.readFileSync(FILES[2], 'utf8')
  assert.match(agySource, /loginStatus\.value\.loginProgress\?\.state/)
  assert.match(agySource, /loginStatus\.value\.loginProgress\.authorizationUrl/)
})

test('product settings do not expose the retired internal deployment category', () => {
  for (const filename of FILES) assert.doesNotMatch(fs.readFileSync(filename, 'utf8'), /账号反代|Account proxy|antigravityProxyAuth|antigravityAiStudioAuth/)
  for (const locale of ['zh-CN', 'en']) {
    const dict = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'))
    for (const key of ['usageMethod', 'accountLogin', 'apiKeyChannels', 'usageMethodHint', 'channelNameRequired', 'apiKeyRequired']) {
      assert.ok(dict.agent[key], `${locale}.${key}`)
    }
    assert.doesNotMatch(JSON.stringify(dict.agent), /账号反代|Account proxy/)
  }
})

test('every message key used by the shared channel manager and its form exists in both locales', () => {
  // A key the renderer cannot resolve is shown as the raw key name: deleting the channel in use
  // used to raise the toast "agent.activeChannelDeleted" (seen in the real app, 2026-12-18).
  const lookup = (messages, key) => key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), messages)
  const locales = Object.fromEntries(['zh-CN', 'en'].map(locale => [locale, JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'))]))
  for (const filename of [FILES[0], 'packages/agent/src/components/agentCommon/components/ProviderChannelForm.vue']) {
    // `$t('…')` in templates and `t('…')` in script; `emit('…')` / `inject('…')` are not translations.
    const keys = [...new Set([...fs.readFileSync(filename, 'utf8').matchAll(/(?<![\w$])\$?t\(\s*'([^']+)'/g)].map(match => match[1]))]
    assert.ok(keys.length > 10, filename)
    for (const key of keys) {
      for (const [locale, messages] of Object.entries(locales)) {
        assert.equal(typeof lookup(messages, key), 'string', `${locale} is missing "${key}" (used in ${filename})`)
      }
    }
  }
  for (const [locale, messages] of Object.entries(locales)) {
    assert.match(messages.agent.activeChannelDeleted, /\S/, `${locale}.agent.activeChannelDeleted`)
  }
})
