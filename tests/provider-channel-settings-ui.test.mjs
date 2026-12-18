import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { toModelIds, keepModelEntries, groupModelChoices, toModelItems } from '../packages/agent/src/components/agentCommon/utils/channelFormModel.mjs'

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

const FORM = 'packages/agent/src/components/agentCommon/components/ProviderChannelForm.vue'

/**
 * 表单里决定“可勾选清单”的几段纯计算（`sessionModelItems` … `suggestions`）：从源码切片，
 * 用最简的 computed 求值，不依赖 Vue 运行时。
 */
function loadPickerModel(formSource, { sessionModels = [], modelOptions = [], fetched = [], pickerVisible = false, selectedIds = [] } = {}) {
  const start = formSource.indexOf('const sessionModelItems = computed(')
  const end = formSource.indexOf('\nwatch(() => props.visible', start)
  assert.ok(start >= 0 && end > start, 'picker model slice not found in the channel form')
  const computed = getter => ({ get value() { return getter() } })
  return new Function('computed', 'props', 'fetched', 'pickerVisible', 'selectedIds', 'groupModelChoices', 'toModelItems', 'toModelIds',
    `${formSource.slice(start, end)}\nreturn { pickerGroups: pickerGroups.value, showPicker: showPicker.value, pickerHintKey, suggestions: suggestions.value }`)(
    computed, { sessionModels, modelOptions }, { value: fetched }, { value: pickerVisible }, { value: selectedIds },
    groupModelChoices, toModelItems, toModelIds)
}

test('the channel form lists what the CLI session offers first and labels the endpoint list as a reference', () => {
  // 回归第 6 节第 7 条：Antigravity 的端点清单（gemini-3.1-pro-preview）和 CLI 会话认的名字（gemini-3.1-pro）不是一套，
  // 从端点清单里选默认型号会每轮出现降级提示。所以调用方给了 CLI 会话的清单时，它排在前面，端点的只作参考。
  const form = fs.readFileSync(FORM, 'utf8')
  const SESSION = [{ id: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' }, { id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash Lite' }]
  const ENDPOINT = [{ id: 'gemini-3.1-pro-preview', name: 'gemini-3.1-pro-preview' }, { id: 'gemini-3.1-pro', name: '' }]

  // 调用方没给清单、也没点“获取模型列表”：什么都不显示（与修复前一样）
  const idle = loadPickerModel(form)
  assert.equal(idle.showPicker, false)
  assert.deepEqual(idle.pickerGroups, [])
  assert.deepEqual(idle.suggestions, [])
  // 点过“获取模型列表”但端点没给模型：也不摆一个空清单
  assert.equal(loadPickerModel(form, { pickerVisible: true }).showPicker, false)

  // 只点了“获取模型列表”（WorkBuddy 就是这样，Antigravity 拿不到 CLI 清单时也是）：只有端点这一组，提示句与原来相同
  const fetchedOnly = loadPickerModel(form, { fetched: ENDPOINT, pickerVisible: true, selectedIds: ['glm-x'] })
  assert.equal(fetchedOnly.showPicker, true)
  assert.deepEqual(fetchedOnly.pickerGroups, [{ source: 'endpoint', items: ENDPOINT }])
  assert.equal(fetchedOnly.pickerHintKey('endpoint'), 'agent.fetchedModelsHint')
  assert.deepEqual(fetchedOnly.suggestions, ['glm-x', 'gemini-3.1-pro-preview', 'gemini-3.1-pro'])

  // 调用方给了 CLI 会话的清单、还没去获取端点：不用先获取就能勾选
  const sessionOnly = loadPickerModel(form, { sessionModels: SESSION })
  assert.equal(sessionOnly.showPicker, true)
  assert.deepEqual(sessionOnly.pickerGroups, [{ source: 'session', items: SESSION }])
  assert.equal(sessionOnly.pickerHintKey('session'), 'agent.sessionModelsHint')
  assert.deepEqual(sessionOnly.suggestions, ['gemini-3.1-pro', 'gemini-3.1-flash-lite'])

  // 两份都有：CLI 会话的在前，端点的在后并说明只是参考；重名的不再列第二遍；两份都进默认型号的候选
  const both = loadPickerModel(form, { sessionModels: SESSION, fetched: ENDPOINT, pickerVisible: true })
  assert.deepEqual(both.pickerGroups, [
    { source: 'session', items: SESSION },
    { source: 'endpoint', items: [{ id: 'gemini-3.1-pro-preview', name: 'gemini-3.1-pro-preview' }] },
  ])
  assert.equal(both.pickerHintKey('session'), 'agent.sessionModelsHint')
  assert.equal(both.pickerHintKey('endpoint'), 'agent.fetchedModelsReferenceHint')
  assert.deepEqual(both.suggestions, ['gemini-3.1-pro', 'gemini-3.1-flash-lite', 'gemini-3.1-pro-preview'])

  // 模板：按来源分组，每组先一句来源说明，组内才是可勾选的条目
  assert.match(form, /<template v-if="showPicker">\s*<div v-for="group in pickerGroups"[^\n]*>\s*<div class="setting-tip model-picker-source">\{\{ \$t\(pickerHintKey\(group\.source\)\) \}\}<\/div>\s*<div class="model-picker" data-testid="channel-model-picker" :data-source="group\.source">[\s\S]*?v-for="item in group\.items"[\s\S]*?toggleModel\(item\.id\)/)
})

test('only Antigravity passes the list its CLI session offers to the channel form; WorkBuddy is unchanged', () => {
  const manager = fs.readFileSync(FILES[0], 'utf8')
  assert.match(manager, /sessionModels: \{ type: Array, default: \(\) => \[\] \}/)
  assert.match(manager, /:model-options="normalizedModelOptions"\s+:session-models="sessionModels"/)
  const antigravity = fs.readFileSync(FILES[2], 'utf8')
  // 只传 CLI 会话真实给出的那份；拿不到时是空数组（表单回到原样），不拿 fallback 冒充
  assert.match(antigravity, /:model-options="modelOptions"\s+:session-models="sessionModels"/)
  assert.match(antigravity, /const sessionModels = computed\(\(\) => selectors\.value\.model\.options\)/)
  assert.doesNotMatch(antigravity, /sessionModels = computed\([\s\S]{0,120}fallbackModelOptions/)
  assert.doesNotMatch(fs.readFileSync(FILES[1], 'utf8'), /session-models|sessionModels/)
  // 两个来源说明是函数返回的键名，上面的“逐个 $t 键”检查扫不到，这里单独核对两份语言文件
  for (const locale of ['zh-CN', 'en']) {
    const messages = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8')).agent
    assert.match(messages.sessionModelsHint, /CLI/)
    assert.match(messages.fetchedModelsReferenceHint, /参考|reference/i)
    assert.match(messages.fetchedModelsHint, /端点|endpoint/)
  }
})

test('the channel form shows an explanation instead of effort levels when the caller gives one; only WorkBuddy does', () => {
  // 回归 / migration-plan 附录 I.4：WorkBuddy 的六档在 API Key 渠道下到不了请求。渠道表单只在 API Key 模式下出现，
  // 所以 WorkBuddy 的表单里不再列档位，改为一句说明；已经存着的 effort 值随保存原样带回，不改存储。
  const form = fs.readFileSync(FORM, 'utf8')
  assert.match(form, /effortNote: \{ type: String, default: '' \}/)
  assert.match(form, /<label class="setting-label">\{\{ \$t\('agent\.thinkingEffort'\) \}\}<\/label>\s*(?:<!--[^\n]*-->\s*)?<div v-if="effortNote" class="setting-tip" data-testid="channel-effort-note">\{\{ effortNote \}\}<\/div>\s*<div v-else class="setting-select-wrap">\s*<select class="setting-input setting-select" v-model="form\.effort">/)
  assert.match(form, /\n\s+effort: form\.effort,/)
  const manager = fs.readFileSync(FILES[0], 'utf8')
  assert.match(manager, /effortNote: \{ type: String, default: '' \}/)
  assert.match(manager, /:effort-options="normalizedEffortOptions"\s+:effort-note="effortNote"/)
  const workBuddy = fs.readFileSync(FILES[1], 'utf8')
  assert.match(workBuddy, /:effort-note="\$t\(codeBuddyPanelProfile\.effort\.apiKeyModeNote\)"/)
  assert.doesNotMatch(workBuddy, /:effort-options=/)
  // Antigravity 不传说明：档位下拉照旧（运行时清单）
  assert.doesNotMatch(fs.readFileSync(FILES[2], 'utf8'), /effort-note|effortNote/)
  for (const locale of ['zh-CN', 'en']) {
    assert.match(JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8')).agent.effortDecidedByServer, /模型服务端|model service/)
  }
})
