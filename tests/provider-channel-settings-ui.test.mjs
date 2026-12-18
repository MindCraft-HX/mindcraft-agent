import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { toModelIds, keepModelEntries, groupModelChoices, toModelItems, buildChannelModels, splitChannelModels } from '../packages/agent/src/components/agentCommon/utils/channelFormModel.mjs'
import { getApiBasePresets } from '../packages/agent/src/components/agentCommon/utils/apiBaseCatalog.mjs'
import { codeBuddyPanelProfile } from '../packages/agent/src/components/codeBuddy/panelProfile.mjs'
import { antigravityPanelProfile } from '../packages/agent/src/components/antigravity/panelProfile.mjs'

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
function loadPickerModel(formSource, { sessionModels = [], modelOptions = [], fetched = [], pickerVisible = false, selectedIds = [], endpointModelsReadOnly = false } = {}) {
  const start = formSource.indexOf('const sessionModelItems = computed(')
  const end = formSource.indexOf('\nwatch(() => props.visible', start)
  assert.ok(start >= 0 && end > start, 'picker model slice not found in the channel form')
  const computed = getter => ({ get value() { return getter() } })
  return new Function('computed', 'props', 'fetched', 'pickerVisible', 'selectedIds', 'groupModelChoices', 'toModelItems', 'toModelIds',
    `${formSource.slice(start, end)}\nreturn { pickerGroups: pickerGroups.value, showPicker: showPicker.value, pickerHintKey, isReadOnlyPickerGroup, suggestions: suggestions.value }`)(
    computed, { sessionModels, modelOptions, endpointModelsReadOnly }, { value: fetched }, { value: pickerVisible }, { value: selectedIds },
    groupModelChoices, toModelItems, toModelIds)
}

const SESSION_MODELS = [
  { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }, { id: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { id: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' },
]
const ENDPOINT_MODELS = [
  { id: 'gemini-3.1-pro-preview', name: 'gemini-3.1-pro-preview' }, { id: 'gemini-4-carbon-low', name: 'gemini-4-carbon-low' }, { id: 'gemini-3.1-pro', name: '' },
]

test('the channel form lists what the CLI session offers first; a caller may make the endpoint list read-only', () => {
  // 回归第 6 节第 7 条：Antigravity 的端点清单（gemini-3.1-pro-preview）和 CLI 会话认的名字（gemini-3.1-pro）不是一套。
  // 查证报告（test-results/agy-models/report.md §2.2）证实端点清单里的名字在应用的 ACP 链路上一个都选不上，
  // CLI 一律回 Unknown model ID——所以 Antigravity 把端点那一组做成只读：只列名字、不可勾选（endpointModelsReadOnly）。
  const form = fs.readFileSync(FORM, 'utf8')
  const SESSION = SESSION_MODELS
  const ENDPOINT = [{ id: 'gemini-3.1-pro-preview', name: 'gemini-3.1-pro-preview' }, { id: 'gemini-3.1-pro', name: '' }]

  // 调用方没给清单、也没点“获取模型列表”：什么都不显示（与修复前一样）
  const idle = loadPickerModel(form)
  assert.equal(idle.showPicker, false)
  assert.deepEqual(idle.pickerGroups, [])
  assert.deepEqual(idle.suggestions, [])
  // 点过“获取模型列表”但端点没给模型：也不摆一个空清单
  assert.equal(loadPickerModel(form, { pickerVisible: true }).showPicker, false)

  // 没声明只读的调用方（WorkBuddy）：只点了“获取模型列表”就只有端点这一组，照常可勾选，提示句与原来相同
  const fetchedOnly = loadPickerModel(form, { fetched: ENDPOINT, pickerVisible: true, selectedIds: ['glm-x'] })
  assert.equal(fetchedOnly.showPicker, true)
  assert.deepEqual(fetchedOnly.pickerGroups, [{ source: 'endpoint', items: ENDPOINT }])
  assert.equal(fetchedOnly.pickerHintKey('endpoint'), 'agent.fetchedModelsHint')
  assert.equal(fetchedOnly.isReadOnlyPickerGroup('endpoint'), false)
  assert.deepEqual(fetchedOnly.suggestions, ['glm-x', 'gemini-3.1-pro-preview', 'gemini-3.1-pro'])

  // 调用方给了 CLI 会话的清单、还没去获取端点：不用先获取就能勾选
  const sessionOnly = loadPickerModel(form, { sessionModels: SESSION })
  assert.equal(sessionOnly.showPicker, true)
  assert.deepEqual(sessionOnly.pickerGroups, [{ source: 'session', items: SESSION }])
  assert.equal(sessionOnly.pickerHintKey('session'), 'agent.sessionModelsHint')
  assert.deepEqual(sessionOnly.suggestions, ['gemini-4-carbon', 'gemini-4-neon', 'gemini-3.1-pro'])

  // 只读（Antigravity）：两份都有时 CLI 会话的在前、可勾选；端点的在后，只列名字；重名的不再列第二遍
  const readOnly = loadPickerModel(form, { sessionModels: SESSION, fetched: ENDPOINT_MODELS, pickerVisible: true, endpointModelsReadOnly: true })
  assert.deepEqual(readOnly.pickerGroups, [
    { source: 'session', items: SESSION },
    { source: 'endpoint', items: [{ id: 'gemini-3.1-pro-preview', name: 'gemini-3.1-pro-preview' }, { id: 'gemini-4-carbon-low', name: 'gemini-4-carbon-low' }] },
  ])
  assert.equal(readOnly.pickerHintKey('session'), 'agent.sessionModelsHint')
  assert.equal(readOnly.pickerHintKey('endpoint'), 'agent.fetchedModelsReadOnlyHint')
  assert.equal(readOnly.isReadOnlyPickerGroup('endpoint'), true)
  assert.equal(readOnly.isReadOnlyPickerGroup('session'), false, 'the CLI session list stays selectable')
  // 端点独有的名字不进默认模型的候选（只读的清单不能在这里选）；会话的和已选的照旧
  assert.deepEqual(readOnly.suggestions, ['gemini-4-carbon', 'gemini-4-neon', 'gemini-3.1-pro'])
  // 会话清单拿不到（还没起过会话）：端点这一组同样只读，不退回到可勾选
  const readOnlyNoSession = loadPickerModel(form, { fetched: ENDPOINT_MODELS, pickerVisible: true, selectedIds: ['gemini-4-carbon'], endpointModelsReadOnly: true })
  assert.equal(readOnlyNoSession.showPicker, true)
  assert.deepEqual(readOnlyNoSession.pickerGroups, [{ source: 'endpoint', items: ENDPOINT_MODELS }])
  assert.equal(readOnlyNoSession.pickerHintKey('endpoint'), 'agent.fetchedModelsReadOnlyHint')
  assert.equal(readOnlyNoSession.isReadOnlyPickerGroup('endpoint'), true)
  assert.deepEqual(readOnlyNoSession.suggestions, ['gemini-4-carbon'])

  // 没声明只读、却同时有两份清单：端点的照常可勾选（调用方的行为只由它自己的声明决定）
  const bothWritable = loadPickerModel(form, { sessionModels: SESSION, fetched: ENDPOINT, pickerVisible: true })
  assert.equal(bothWritable.pickerHintKey('endpoint'), 'agent.fetchedModelsHint')
  assert.equal(bothWritable.isReadOnlyPickerGroup('endpoint'), false)

  // 模板：按来源分组，每组先一句来源说明；组内的复选框只在不是只读组时渲染
  assert.match(form, /<template v-if="showPicker">\s*<div v-for="group in pickerGroups"[^\n]*>\s*<div class="setting-tip model-picker-source">\{\{ \$t\(pickerHintKey\(group\.source\)\) \}\}<\/div>\s*<div\s+class="model-picker"\s+:class="\{ 'is-read-only': isReadOnlyPickerGroup\(group\.source\) \}"\s+data-testid="channel-model-picker"\s+:data-source="group\.source"\s+:data-read-only="isReadOnlyPickerGroup\(group\.source\) \? 'true' : null"\s*>\s*<label v-for="item in group\.items"[^\n]*:class="\{ 'is-read-only': isReadOnlyPickerGroup\(group\.source\) \}">\s*<input v-if="!isReadOnlyPickerGroup\(group\.source\)" type="checkbox" :checked="selectedIds\.includes\(item\.id\)" @change="toggleModel\(item\.id\)" \/>/)
})

test('only Antigravity passes the list its CLI session offers to the channel form, read-only for the endpoint list; WorkBuddy is unchanged', () => {
  const manager = fs.readFileSync(FILES[0], 'utf8')
  assert.match(manager, /sessionModels: \{ type: Array, default: \(\) => \[\] \}/)
  assert.match(manager, /endpointModelsReadOnly: \{ type: Boolean, default: false \}/)
  assert.match(manager, /:model-options="normalizedModelOptions"\s+:session-models="sessionModels"\s+:endpoint-models-read-only="endpointModelsReadOnly"\s+:channel-defaults="channelDefaults"/)
  const antigravity = fs.readFileSync(FILES[2], 'utf8')
  // 只传 CLI 会话真实给出的那份；拿不到时是空数组（表单回到原样），不拿 fallback 冒充
  assert.match(antigravity, /:model-options="modelOptions"\s+:session-models="sessionModels"/)
  assert.match(antigravity, /:endpoint-models-read-only="true"/)
  assert.match(antigravity, /const sessionModels = computed\(\(\) => selectors\.value\.model\.options\)/)
  assert.doesNotMatch(antigravity, /sessionModels = computed\([\s\S]{0,120}fallbackModelOptions/)
  const workBuddy = fs.readFileSync(FILES[1], 'utf8')
  assert.doesNotMatch(workBuddy, /session-models|sessionModels|endpoint-models-read-only/)
  // 两个来源说明是函数返回的键名，上面的“逐个 $t 键”检查扫不到，这里单独核对两份语言文件
  for (const locale of ['zh-CN', 'en']) {
    const messages = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8')).agent
    assert.match(messages.sessionModelsHint, /CLI/)
    assert.match(messages.fetchedModelsReadOnlyHint, /仅供核对|reference only/i)
    assert.equal('fetchedModelsReferenceHint' in messages, false, 'the old "reference" wording is gone: the endpoint list is read-only, not a pickable reference')
    assert.match(messages.fetchedModelsHint, /端点|endpoint/)
  }
})

/** 渠道管理器里“新建渠道”的初始草稿（cleanProvider 一组 + addProvider）：从源码切片求值，ref 用最简 { value } 替身。 */
function loadNewChannelDraft(managerSource, { kind = 'antigravity', channelDefaults = {} } = {}) {
  const start = managerSource.indexOf('function addProvider() {')
  const end = managerSource.indexOf('function openEdit(', start)
  assert.ok(start >= 0 && end > start, 'addProvider slice not found in the channel manager')
  const state = { isNew: { value: false }, editingIndex: { value: -1 }, draft: { value: null }, draftHadApiKey: { value: false }, formVisible: { value: false } }
  new Function('props', 'cleanProvider', ...Object.keys(state), `${managerSource.slice(start, end)}\naddProvider()`)(
    { kind, channelDefaults }, loadCleanProvider(managerSource, kind), ...Object.values(state))
  return state
}

test('a new Antigravity channel opens with Gemini 4 Carbon as the model and Neon / Hydrogen / 3.8 Flash ticked; WorkBuddy opens blank', () => {
  // 主会话 2026-12-19 决定（AGY 默认型号查证报告 §4.1）：新渠道一开始就填好默认型号与其他型号，用户仍可改；
  // gemini-3.1-pro 只是兼容项，不勾选。WorkBuddy 不给初始值，新渠道与原来一样是空白的。
  const manager = fs.readFileSync(FILES[0], 'utf8')
  assert.match(manager, /channelDefaults: \{ type: Object, default: \(\) => \(\{\}\) \}/)
  assert.match(manager, /const defaults = props\.channelDefaults && typeof props\.channelDefaults === 'object' \? props\.channelDefaults : \{\}/)
  assert.match(manager, /model: String\(defaults\.model \|\| ''\),\s*models: Array\.isArray\(defaults\.models\) \? \[\.\.\.defaults\.models\] : \[\],/)

  const antigravity = loadNewChannelDraft(manager, { kind: 'antigravity', channelDefaults: antigravityPanelProfile.channel.defaults })
  assert.equal(antigravity.isNew.value, true)
  assert.equal(antigravity.formVisible.value, true)
  assert.equal(antigravity.draftHadApiKey.value, false)
  const draft = antigravity.draft.value
  assert.equal(draft.model, 'gemini-4-carbon')
  // 默认模型在前、其他型号在后：原样保存后，渠道的 models 与 settingsConfig.gateway.models 都是这一份
  const expectedModels = ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash']
  assert.deepEqual(draft.models, expectedModels)
  const stored = require('../packages/agent/electron/db/providerStorage/antigravityShape').normalizeAntigravityProviderStorageShape({ provider: draft }).config
  assert.deepEqual(stored.models, expectedModels)
  assert.deepEqual(stored.settingsConfig.gateway.models, expectedModels)
  assert.equal(stored.model, 'gemini-4-carbon')
  assert.equal(draft.models.includes('gemini-3.1-pro'), false, 'the compatibility model is not ticked')
  assert.equal(draft.thoughtLevel, '', 'no thought level yet: the main process sends high until the user picks one')
  assert.equal(draft.url, '', 'the base URL is left to the user (blank means the official endpoint)')
  for (const field of ['name', 'note', 'key', 'effort']) assert.equal(draft[field], '', `${field} starts empty`)
  assert.equal(draft.runMode, 'default')
  assert.equal(draft.noProxy, true)
  // 给的初始值不被改写：两处用的是同一份清单的内容，不是同一个数组
  assert.notEqual(draft.models, antigravityPanelProfile.channel.defaults.models)

  // WorkBuddy：不给初始值，新渠道是空白的（与原来一样）
  const workBuddy = loadNewChannelDraft(manager, { kind: 'codebuddy' })
  assert.equal(workBuddy.draft.value.model, '')
  assert.deepEqual(workBuddy.draft.value.models, [])
  assert.equal(workBuddy.draft.value.permissionMode, 'readonly')
  assert.doesNotMatch(fs.readFileSync(FILES[1], 'utf8'), /channel-defaults|channelDefaults/)
  assert.match(fs.readFileSync(FILES[2], 'utf8'), /:channel-defaults="antigravityPanelProfile\.channel\.defaults"/)
})

test('the channel form shows an explanation instead of effort levels when the caller gives one; only WorkBuddy does', () => {
  // 回归 / migration-plan 附录 I.4：WorkBuddy 的六档在 Chat Completions 渠道下到不了请求。渠道表单只在 API Key 模式下
  // 出现，所以 WorkBuddy 的表单里不再列档位，改为一句说明；已经存着的 effort 值随保存原样带回，不改存储。
  // 例外：渠道选了 OpenAI Responses（型号配置里声明了档位，--effort 到得了请求）时列出调用方给的档位，见下一个用例。
  const form = fs.readFileSync(FORM, 'utf8')
  assert.match(form, /effortNote: \{ type: String, default: '' \}/)
  assert.match(form, /<label class="setting-label">\{\{ \$t\('agent\.thinkingEffort'\) \}\}<\/label>\s*(?:<!--[\s\S]*?-->\s*)*<div v-if="showEffortNote" class="setting-tip" data-testid="channel-effort-note">\{\{ effortNote \}\}<\/div>\s*<div v-else class="setting-select-wrap">\s*<select class="setting-input setting-select" v-model="form\.effort">/)
  // 没有提供格式选择的调用方（Antigravity）：说明与原来一样，只看调用方给没给
  assert.match(form, /const showEffortNote = computed\(\(\) => Boolean\(props\.effortNote\) && !isResponsesFormat\.value\)/)
  assert.match(form, /\n\s+effort: form\.effort,/)
  const manager = fs.readFileSync(FILES[0], 'utf8')
  assert.match(manager, /effortNote: \{ type: String, default: '' \}/)
  assert.match(manager, /:api-formats="apiFormats"\s+:effort-options="normalizedEffortOptions"\s+:effort-note="effortNote"/)
  const workBuddy = fs.readFileSync(FILES[1], 'utf8')
  assert.match(workBuddy, /:effort-note="\$t\(codeBuddyPanelProfile\.effort\.apiKeyModeNote\)"/)
  // 档位清单也给，但只在 Responses 格式的渠道下列出（上面的 showEffortNote）
  assert.match(workBuddy, /:api-formats="codeBuddyPanelProfile\.channel\.apiFormats"\s+:effort-options="codeBuddyPanelProfile\.effort\.options"/)
  // Antigravity 不传说明、不提供格式选择：档位下拉照旧（运行时清单）
  const antigravity = fs.readFileSync(FILES[2], 'utf8')
  assert.doesNotMatch(antigravity, /effort-note|effortNote|api-formats|apiFormats/)
  for (const locale of ['zh-CN', 'en']) {
    assert.match(JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8')).agent.effortDecidedByServer, /模型服务端|model service/)
  }
})

const WB_API_FORMATS = ['openai-completions', 'openai-responses']
const CHAT_PRESET_URL = 'https://open.bigmodel.cn/api/paas/v4'
const RESPONSES_PRESET_URL = 'https://open.bigmodel.cn/api/v1'

/**
 * 表单里决定 API 格式的几段（常量、派生状态、setApiFormat / applyApiBasePreset、initFromProps、onSave）：
 * 从源码切片求值，computed / reactive 用最简替身，不依赖 Vue 运行时。
 */
function loadApiFormatModel(formSource, { kind = 'codebuddy', apiFormats = WB_API_FORMATS, effortNote = '', provider = {}, saving = false } = {}) {
  const constantsStart = formSource.indexOf('const CHAT_API = ')
  const constantsEnd = formSource.indexOf('const props = defineProps(', constantsStart)
  const start = formSource.indexOf('const offeredApiFormats = computed(')
  const end = formSource.indexOf('const avatarLetter = computed(', start)
  const initStart = formSource.indexOf('function initFromProps() {')
  const initEnd = formSource.indexOf('function onClose() {', initStart)
  const saveStart = formSource.indexOf('function onSave() {')
  const saveEnd = formSource.indexOf('\n</script>', saveStart)
  for (const [name, index] of Object.entries({ constantsStart, start, initStart, saveStart })) assert.ok(index >= 0, `${name} not found in the channel form`)
  assert.ok(constantsEnd > constantsStart && end > start && initEnd > initStart && saveEnd > saveStart, 'api format slices out of order')
  const computed = getter => ({ get value() { return getter() } })
  const props = { kind, apiFormats, effortNote, provider, saving, isNew: false }
  const form = {}
  const emitted = []
  const errors = []
  // initFromProps / resetProbe / onSave 用到的几个 ref：最简的 { value } 替身
  const refs = { showKey: { value: false }, probing: { value: false }, probe: { value: null }, fetched: { value: [] }, pickerVisible: { value: false }, newModel: { value: '' }, extraModels: { value: [] } }
  const state = new Function('computed', 'reactive', 'props', 'form', 'getApiBasePresets', 'buildChannelModels', 'splitChannelModels',
    'ElMessage', 't', 'emit', 'errors', ...Object.keys(refs),
    `${formSource.slice(constantsStart, constantsEnd)}
     ${formSource.slice(start, end)}
     ${formSource.slice(initStart, initEnd)}
     ${formSource.slice(saveStart, saveEnd)}
     return { apiFormatOptions, isResponsesFormat, presetApiFormat, endpointHintKey, showEffortNote, offeredApiFormats,
       setApiFormat, applyApiBasePreset, initFromProps, onSave };`)(
    computed, value => value, props, form, getApiBasePresets, buildChannelModels, splitChannelModels,
    { error: message => errors.push(message) }, key => key, (...args) => emitted.push(args), errors, ...Object.values(refs),
  )
  return Object.assign(state, { form, emitted, errors, props, refs })
}

test('WorkBuddy channel form: the API format is offered, stored with the channel and decides which presets and effort levels appear', () => {
  const form = fs.readFileSync(FORM, 'utf8')
  const { normalizeCodebuddyProviderStorageShape, toCodebuddyRuntime } = require('../packages/agent/electron/db/providerStorage/codebuddyShape')

  // 新渠道：默认 Chat Completions（现状不变），下拉列 Chat 的 20 条
  const fresh = loadApiFormatModel(form)
  fresh.initFromProps()
  assert.equal(fresh.form.api, 'openai-completions')
  assert.deepEqual(fresh.apiFormatOptions.value.map(option => option.id), WB_API_FORMATS)
  assert.equal(fresh.isResponsesFormat.value, false)
  assert.equal(fresh.presetApiFormat.value, 'chat')
  assert.equal(fresh.endpointHintKey.value, 'agent.cbEndpointHint')
  assert.equal(fresh.showEffortNote.value, false, '调用方没给说明时仍是下拉（与原来一样）')

  // 调用方给了“由模型服务端决定”的说明：Chat 渠道只说明；Responses 渠道列出调用方给的档位
  const withNote = loadApiFormatModel(form, { effortNote: '当前渠道的推理强度由模型服务端决定' })
  withNote.initFromProps()
  assert.equal(withNote.showEffortNote.value, true)
  withNote.setApiFormat('openai-responses')
  assert.equal(withNote.showEffortNote.value, false, 'Responses 渠道的档位到得了请求')

  // 编辑一条存成 openai-responses 的渠道：表单显示 Responses，下拉只列 Responses 的 15 条，说明句也换
  const responses = loadApiFormatModel(form, { provider: { name: 'GLM Responses', url: RESPONSES_PRESET_URL, api: 'openai-responses', effort: 'high' }, effortNote: '说明' })
  responses.initFromProps()
  assert.equal(responses.form.api, 'openai-responses')
  assert.equal(responses.form.url, RESPONSES_PRESET_URL)
  assert.equal(responses.form.effort, 'high')
  assert.equal(responses.isResponsesFormat.value, true)
  assert.equal(responses.presetApiFormat.value, 'responses')
  assert.equal(responses.endpointHintKey.value, 'agent.cbEndpointHintResponses')
  assert.equal(responses.showEffortNote.value, false)
  // 存着的其它取值（例如导入行带来的）按 Chat 显示——与主进程运行时的判断一致
  for (const api of [undefined, '', 'openai-completions', 'anthropic-messages', 'openai-codex-responses']) {
    const odd = loadApiFormatModel(form, { provider: { name: 'odd', api } })
    odd.initFromProps()
    assert.equal(odd.form.api, 'openai-completions', `api=${JSON.stringify(api)}`)
  }

  // 换格式：地址是原格式的预设时清掉；自己填的地址、或本来就是新格式的预设地址，不动
  const switched = loadApiFormatModel(form, { provider: { name: 'GLM', url: CHAT_PRESET_URL } })
  switched.initFromProps()
  switched.setApiFormat('openai-responses')
  assert.equal(switched.form.api, 'openai-responses')
  assert.equal(switched.form.url, '', 'Chat 的预设地址不带到 Responses 去')
  switched.setApiFormat('openai-completions')
  assert.equal(switched.form.api, 'openai-completions')
  switched.form.url = 'http://127.0.0.1:9000/v1'
  switched.setApiFormat('openai-responses')
  assert.equal(switched.form.url, 'http://127.0.0.1:9000/v1', '自己填的地址不动')
  const typed = loadApiFormatModel(form, { provider: { name: 'GLM', url: RESPONSES_PRESET_URL } })
  typed.initFromProps()
  typed.setApiFormat('openai-responses')
  assert.equal(typed.form.url, RESPONSES_PRESET_URL, '已经是新格式的预设地址：不动')
  // 选预设时格式跟着预设的协议走
  typed.setApiFormat('openai-completions')
  typed.applyApiBasePreset({ apiFormat: 'responses', url: RESPONSES_PRESET_URL })
  assert.equal(typed.form.api, 'openai-responses')
  typed.applyApiBasePreset({ apiFormat: 'chat', url: CHAT_PRESET_URL })
  assert.equal(typed.form.api, 'openai-completions')
  // 传进来的值不在可选项里：归到 Chat（不会被写成别的值）
  const stray = loadApiFormatModel(form)
  stray.initFromProps()
  stray.setApiFormat('anthropic-messages')
  assert.equal(stray.form.api, 'openai-completions')

  // 模板：标题行右侧的格式下拉、按格式筛选的地址下拉、选预设时应用格式
  assert.match(form, /<select\s+id="channel-api-format"\s+class="setting-input setting-select"\s+:value="form\.api"\s+data-testid="channel-api-format"\s+@change="setApiFormat\(\$event\.target\.value\)"/)
  assert.match(form, /<ApiBaseInput\s+class="setting-base"\s+:model-value="form\.url"\s+:agent-type="kind"\s+:api-format="presetApiFormat"[\s\S]*?@preset-selected="applyApiBasePreset"/)
  assert.match(form, /\$t\(endpointHintKey\)/)

  // 保存：WorkBuddy 的渠道带上 api；主进程照它存，运行时照它分流
  const saved = loadApiFormatModel(form, { provider: { name: 'GLM Responses', url: RESPONSES_PRESET_URL, api: 'openai-responses' }, effortNote: '说明' })
  saved.initFromProps()
  saved.form.key = 'placeholder-key'
  saved.form.model = 'GLM-5.4'
  saved.form.effort = 'high'
  saved.onSave()
  assert.equal(saved.emitted.length, 1)
  const [event, payload] = saved.emitted[0]
  assert.equal(event, 'save')
  assert.equal(payload.api, 'openai-responses')
  assert.equal(payload.permissionMode, 'readonly')
  const stored = normalizeCodebuddyProviderStorageShape({ provider: payload }).config
  assert.equal(stored.api, 'openai-responses')
  assert.equal(stored.settingsConfig.api, 'openai-responses')
  assert.equal(stored.url, RESPONSES_PRESET_URL, 'Responses 的基址不加 /chat/completions')
  assert.equal(toCodebuddyRuntime(stored).api, 'openai-responses')
  // 切回 Chat 再保存：存成 Chat（Chat 的基址照旧补全 /chat/completions）
  saved.setApiFormat('openai-completions')
  saved.form.url = CHAT_PRESET_URL
  saved.onSave()
  const backToChat = normalizeCodebuddyProviderStorageShape({ provider: saved.emitted.at(-1)[1] }).config
  assert.equal(backToChat.api, 'openai-completions')
  assert.equal(backToChat.settingsConfig.url, `${CHAT_PRESET_URL}/chat/completions`)

  // 老渠道（存的时候没有 api 字段）：保存时写上 Chat，含义不变
  const legacy = loadApiFormatModel(form, { provider: { name: 'Old', url: CHAT_PRESET_URL, key: '', model: 'm' } })
  legacy.initFromProps()
  legacy.form.key = 'placeholder-key'
  legacy.onSave()
  assert.equal(legacy.emitted.at(-1)[1].api, 'openai-completions')
})

test('a caller that offers no API format (Antigravity) sees no format control and saves no api field', () => {
  const form = fs.readFileSync(FORM, 'utf8')
  const state = loadApiFormatModel(form, { kind: 'antigravity', apiFormats: [], provider: { name: 'Agy', url: 'https://generativelanguage.googleapis.com', thoughtLevel: 'high' }, effortNote: '' })
  state.initFromProps()
  assert.deepEqual(state.apiFormatOptions.value, [])
  assert.equal(state.presetApiFormat.value, '', '地址下拉不筛，与原来一样')
  assert.equal(state.endpointHintKey.value, 'agent.geminiEndpointHint')
  state.form.key = 'placeholder-key'
  state.onSave()
  const [event, payload] = state.emitted.at(-1)
  assert.equal(event, 'save')
  assert.equal('api' in payload, false, '不写这个字段')
  assert.equal(payload.thoughtLevel, 'high')
  // 不提供格式选择时，带协议的预设也不会改表单
  state.form.api = 'openai-completions'
  state.applyApiBasePreset({ apiFormat: 'responses', url: RESPONSES_PRESET_URL })
  assert.equal(state.form.api, 'openai-completions')
  // 调用方给了说明就只说明（isResponsesFormat 永远是 false）
  const noted = loadApiFormatModel(form, { kind: 'antigravity', apiFormats: [], effortNote: '说明' })
  assert.equal(noted.showEffortNote.value, true)
  // 模板：格式下拉只在有可选项时渲染
  assert.match(form, /<div v-if="apiFormatOptions\.length" class="setting-label-actions api-format">/)
})

test('WorkBuddy\'s effort levels in the renderer are exactly the levels the main process declares for a Responses channel', () => {
  // 型号配置里声明的档位（codebuddy/cliTransport.js RESPONSES_SUPPORTED_EFFORTS）决定 --effort 能不能到请求；
  // 渲染端列出的档位必须与它一致，否则会出现“选了但没生效”的档位。
  const { RESPONSES_SUPPORTED_EFFORTS, RESPONSES_API } = require('../packages/agent/electron/codebuddy/cliTransport')
  assert.deepEqual(codeBuddyPanelProfile.effort.options.map(option => option.id), [...RESPONSES_SUPPORTED_EFFORTS])
  assert.deepEqual(codeBuddyPanelProfile.channel.apiFormats, ['openai-completions', RESPONSES_API])
  for (const locale of ['zh-CN', 'en']) {
    const messages = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8')).agent
    for (const key of ['apiFormat', 'apiFormatChatCompletions', 'apiFormatOpenaiResponses', 'cbEndpointHintResponses']) {
      assert.match(messages[key] || '', /\S/, `${locale}.agent.${key}`)
    }
    assert.match(messages.cbEndpointHintResponses, /responses/i)
  }
})
