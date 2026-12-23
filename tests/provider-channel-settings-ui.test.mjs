import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import {
  normalizeApiFormat,
  presetFormatForApi,
  presetFormatToApi,
  apiFormatLabelKey,
  buildModelSuggestions,
  toModelIds,
  keepModelEntries,
  buildChannelModels,
  splitChannelModels,
  groupModelChoices,
  toModelItems,
} from '../packages/agent/src/components/agentCommon/utils/channelFormModel.mjs'
import { genericRead, genericWrite } from '../packages/agent/src/components/agentCommon/utils/channelFormDraft.mjs'
import { getApiBasePresets } from '../packages/agent/src/components/agentCommon/utils/apiBaseCatalog.mjs'
import { codeBuddyPanelProfile } from '../packages/agent/src/components/codeBuddy/panelProfile.mjs'
import { antigravityPanelProfile } from '../packages/agent/src/components/antigravity/panelProfile.mjs'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc')

const COMPONENTS = 'packages/agent/src/components/agentCommon/components/'
const FORM = `${COMPONENTS}ProviderChannelForm.vue`
const MODEL_SLOTS = `${COMPONENTS}channelFields/ChannelFieldModelSlots.vue`
const SECRET_FIELD = `${COMPONENTS}channelFields/ChannelFieldSecret.vue`
const URL_FIELD = `${COMPONENTS}channelFields/ChannelFieldUrl.vue`
const FIELD_FILES = [
  'ChannelFieldText.vue',
  'ChannelFieldSecret.vue',
  'ChannelFieldUrl.vue',
  'ChannelFieldSelect.vue',
  'ChannelFieldModelSlots.vue',
  'ChannelFieldCode.vue',
].map(name => `${COMPONENTS}channelFields/${name}`)

const FILES = [
  `${COMPONENTS}ProviderChannelsSettings.vue`,
  'packages/agent/src/components/codeBuddy/components/APISetting.vue',
  'packages/agent/src/components/antigravity/components/APISetting.vue',
]

test('shared channel manager and both provider settings compile', () => {
  for (const filename of [...FILES, FORM, ...FIELD_FILES]) {
    const source = fs.readFileSync(filename, 'utf8')
    const { descriptor, errors } = parse(source, { filename })
    assert.deepEqual(errors, [], filename)
    const script = compileScript(descriptor, { id: `channels-${filename.split('/').at(-2)}-${filename.split('/').at(-1)}` })
    const template = compileTemplate({
      source: descriptor.template.content,
      filename,
      id: `channels-${filename.split('/').at(-2)}-${filename.split('/').at(-1)}`,
      compilerOptions: { bindingMetadata: script.bindings },
    })
    assert.deepEqual(template.errors, [], filename)
  }
})

test('both settings expose mutually exclusive account/API paths and shared multi-channel CRUD', () => {
  const manager = fs.readFileSync(FILES[0], 'utf8')
  for (const operation of ['addProvider', 'openEdit', 'copyProvider', 'removeProvider', 'activate']) assert.match(manager, new RegExp(`function ${operation}\\(`))
  // 列表是公开行；编辑时通过可选的 api.getFull 取完整行（带真实 Key/authJson/tomlText 等），取不到回退公开行。
  assert.match(manager, /typeof props\.api\?\.getFull === 'function'/)
  assert.match(manager, /await props\.api\.getFull\(\)/)
  assert.match(manager, /String\(item\.id\) === String\(provider\.id\)/)
  assert.match(manager, /source\.hasApiKey === true \|\| provider\.hasApiKey === true/)
  assert.match(manager, /draft\.value = cleanProvider\(\{ \.\.\.source, key: source\.key \|\| '' \}\)/)
  assert.match(manager, /draftHadApiKey\.value = hasKey/)
  assert.match(manager, /:had-api-key="draftHadApiKey"/)
  const secretSource = fs.readFileSync(SECRET_FIELD, 'utf8')
  assert.match(secretSource, /:type="showKey \? 'text' : 'password'"/)
  assert.match(secretSource, /showKey = !showKey/)
  assert.doesNotMatch(secretSource, /channel-api-key-saved|apiKeyConfiguredKeep|apiKeyWillReplace/)
  assert.doesNotMatch(fs.readFileSync(FORM, 'utf8'), /apiKeyConfiguredKeep|apiKeyWillReplace|:had-key=/)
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

function loadLegacyAdapter(source) {
  const start = source.indexOf('function legacyRead(')
  const end = source.indexOf('const legacyAdapter = computed(', start)
  assert.ok(start >= 0 && end > start)
  return new Function('genericRead', 'genericWrite', `${source.slice(start, end)}\nreturn { legacyRead, legacyWrite }`)(
    genericRead, genericWrite)
}

test('legacy callers keep their Antigravity / WorkBuddy draft and save semantics', () => {
  const legacySettingsSource = fs.readFileSync(FILES[0], 'utf8')
  const legacyOptions = legacySettingsSource.slice(
    legacySettingsSource.indexOf('const legacyRunModeOptions ='),
    legacySettingsSource.indexOf('const legacyPermissionOptions ='),
  )
  assert.deepEqual([...legacyOptions.matchAll(/\{ id: '([^']+)'/g)].map(match => match[1]),
    ['auto', 'default', 'plan'])
  const { legacyRead, legacyWrite } = loadLegacyAdapter(legacySettingsSource)

  // Antigravity: effort ↔ thoughtLevel、runMode 归一、noProxy 缺省 true、api 不写
  const agyDraft = legacyRead({
    name: 'Agy', url: 'https://api.example.invalid/antigravity', key: '',
    model: 'm1', models: ['m1', 'm2'], thoughtLevel: 'high', runMode: 'plan', noProxy: false,
  }, 'antigravity')
  assert.equal(agyDraft.effort, 'high')
  assert.equal(agyDraft.model, 'm1')
  assert.deepEqual(agyDraft.models, ['m1', 'm2'])
  assert.equal(agyDraft.otherModels, undefined)
  assert.equal(agyDraft.runMode, 'plan')
  assert.equal(agyDraft.noProxy, false)
  const agyRow = legacyWrite({ ...agyDraft, effort: '', runMode: 'bogus', noProxy: undefined }, { provider: { id: 'agy-1' } }, 'antigravity')
  assert.equal(agyRow.effort, '')
  assert.equal(agyRow.thoughtLevel, '')
  assert.equal(agyRow.runMode, 'auto')
  assert.equal(agyRow.noProxy, true)
  assert.equal('api' in agyRow, false)
  assert.equal(agyRow.id, 'agy-1')
  // 重新打开：清空后的 thoughtLevel 不再把旧值带回来
  assert.equal(legacyRead(agyRow, 'antigravity').effort, '')

  // WorkBuddy: permissionMode 归一、api 随草稿保存、effort 保留
  const wbDraft = legacyRead({
    name: 'WB', url: 'https://api.example.invalid/v1', key: '',
    model: 'gpt-x', models: ['gpt-x'], effort: 'high', permissionMode: 'auto', api: 'openai-responses',
  }, 'codebuddy')
  assert.equal(wbDraft.effort, 'high')
  assert.equal(wbDraft.permissionMode, 'auto')
  assert.equal(wbDraft.api, 'openai-responses')
  const wbRow = legacyWrite({ ...wbDraft, permissionMode: 'weird', api: 'openai-responses', model: 'gpt-x', otherModels: ['gpt-y'] }, {}, 'codebuddy')
  assert.equal(wbRow.permissionMode, 'auto')
  assert.equal(wbRow.api, 'openai-responses')
  assert.equal(wbRow.model, 'gpt-x')
  assert.deepEqual(wbRow.models, ['gpt-x', 'gpt-y'])
  assert.equal(wbRow.effort, 'high')
})

/** cleanProvider 及其紧随其后的辅助函数（在 legacyRead 之前），带着它们用到的纯函数一起求值。 */
function loadCleanProvider(source, kind = 'antigravity') {
  const start = source.indexOf('function cleanProvider(')
  const end = source.indexOf('\nfunction legacyRead(', start)
  assert.ok(start >= 0 && end > start)
  return new Function('props', 'toModelIds', 'keepModelEntries', `${source.slice(start, end)}\nreturn cleanProvider`)(
    { kind }, toModelIds, keepModelEntries)
}

test('the channel dialog mirrors Codex / Claude Code: presets, several models, a real connection test', () => {
  const form = fs.readFileSync(FORM, 'utf8')
  // 弹窗标题由调用方通过 copy 覆盖（新契约：新增渠道 / 编辑渠道）
  assert.match(form, /copyKey\(props\.isNew \? 'addTitle' : 'editTitle', props\.isNew \? 'settings\.addChannel' : 'settings\.editChannel'\)/)
  assert.match(form, /copyKey\('nameLabel', 'settings\.name'\)/)
  assert.match(form, /class="pf-avatar"/)
  assert.match(form, /class="setting-pair"/)
  // 地址字段在公共字段组件里包 ApiBaseInput（apiBaseType 代旧 kind 传入）
  assert.match(fs.readFileSync(URL_FIELD, 'utf8'), /<ApiBaseInput[\s\S]*?:agent-type="apiBaseType"/)
  assert.match(fs.readFileSync(SECRET_FIELD, 'utf8'), /:type="showKey \? 'text' : 'password'"/)
  // 多模型：统一有序已启用模型列表（星标默认 + 拖拽排序）；保存时 model 是默认模型，models 保持用户排序
  const modelSlots = fs.readFileSync(MODEL_SLOTS, 'utf8')
  assert.match(modelSlots, /\$t\('agent\.enabledModels'\)/)
  assert.match(modelSlots, /data-testid="channel-model-set-default"/)
  assert.match(modelSlots, /draggable="true"/)
  assert.match(modelSlots, /data-testid="channel-fetch-models"/)
  assert.match(modelSlots, /data-testid="channel-test-connection"/)
  assert.match(modelSlots, /:disabled="probing"/)
  assert.match(form, /buildChannelModels\(\{ model: draft\.model, models: draft\.models \|\| \[\] \}\)/)
  assert.match(form, /emit\('save', row\)/)
  // 获取模型列表 / 测试连接：一次真实请求，Key 留空时由主进程取这一行已保存的 Key
  assert.match(form, /data-testid="channel-form-error"/)
  assert.match(form, /props\.api\.probe\?\.\(\{[\s\S]*?providerId: props\.isNew \? '' : String\(props\.provider\?\.id \|\| ''\),/)
  assert.doesNotMatch(form, /console\./)

  const manager = fs.readFileSync(FILES[0], 'utf8')
  assert.match(manager, /:api="api"/)
  assert.match(manager, /function validateProvider\(/)
  assert.match(manager, /props\.api\.probe\(\{ providerId: provider\.id \|\| '', url: provider\.url \|\| '' \}\)/)
  assert.match(manager, /clone\.models = toModelIds\(clone\.models, clone\.model\)/)
  assert.match(manager, /function mirrorDeclaredModels\(/)
  // 旧调用方兼容清理：公开行的 hasApiKey / clearApiKey 这类渲染层标记不落盘
  assert.match(manager, /delete clone\.clearApiKey/)
  assert.match(manager, /delete clone\.hasApiKey/)
  const legacyClean = loadCleanProvider(manager, 'antigravity')
  const cleanedWithKeyFlag = legacyClean({ name: 'A', hasApiKey: true, clearApiKey: true, model: 'm', models: ['m'] })
  assert.equal('hasApiKey' in cleanedWithKeyFlag, false)
  assert.equal('clearApiKey' in cleanedWithKeyFlag, false)
})

/** 从渠道管理器源码截出 openEdit + handleFormSave，给 refs / persist / ElMessage 最简替身。 */
function loadEditAndSave(managerSource, { rows, api, persist, t = key => key, ElMessage = { success() {} } }) {
  const start = managerSource.indexOf('async function openEdit(')
  const end = managerSource.indexOf('/** Duplicate a channel in place.', start)
  assert.ok(start >= 0 && end > start, 'openEdit/handleFormSave slice not found')
  const state = {
    rows: { value: rows },
    isNew: { value: true },
    editingIndex: { value: -1 },
    selectedIdx: { value: -1 },
    draft: { value: null },
    draftHadApiKey: { value: false },
    formVisible: { value: false },
  }
  const cleanProvider = loadCleanProvider(managerSource)
  const { openEdit, handleFormSave } = new Function(
    'props', 'cleanProvider', 'persist', 't', 'ElMessage', ...Object.keys(state),
    `let formOpenSeq = 0\n${managerSource.slice(start, end)}\nreturn { openEdit, handleFormSave }`,
  )({ api }, cleanProvider, persist, t, ElMessage, ...Object.values(state))
  return { openEdit, handleFormSave, state, cleanProvider }
}

test('openEdit loads the complete row via api.getFull, keeps the real key for display and saves it back unchanged or edited', async () => {
  const manager = fs.readFileSync(FILES[0], 'utf8')
  const publicRow = { id: 'p1', name: 'Saved', key: '', hasApiKey: true, model: 'm1', models: ['m1'] }
  const otherPublic = { id: 'p2', name: 'Other', key: '', hasApiKey: false }
  const fullRow = {
    id: 'p1', name: 'Saved', key: 'stored-secret-value', hasApiKey: true, model: 'm1', models: ['m1'],
    authJson: { OPENAI_API_KEY: 'stored-secret-value' }, tomlText: 'model_provider = "saved"\n',
  }
  const payloads = []
  let getFullCalls = 0
  let formVisibleAtPersist = null
  const { openEdit, handleFormSave, state } = loadEditAndSave(manager, {
    rows: [publicRow, otherPublic],
    api: {
      getFull: async () => {
        getFullCalls += 1
        return { providers: [fullRow, { id: 'p2', name: 'Other', key: 'other-secret' }], activeIdx: 0 }
      },
    },
    persist: async (providers, options) => {
      payloads.push({ providers, options })
      formVisibleAtPersist = state.formVisible.value
      return true
    },
  })

  await openEdit(0)
  assert.equal(getFullCalls, 1)
  assert.equal(state.isNew.value, false)
  assert.equal(state.editingIndex.value, 0)
  assert.equal(state.selectedIdx.value, 0)
  assert.equal(state.formVisible.value, true)
  // 按 id 找到完整行：真实 Key、authJson、tomlText 都进入草稿。
  assert.equal(state.draft.value.id, 'p1')
  assert.equal(state.draft.value.key, 'stored-secret-value')
  assert.deepEqual(state.draft.value.authJson, { OPENAI_API_KEY: 'stored-secret-value' })
  assert.equal(state.draft.value.tomlText, 'model_provider = "saved"\n')
  assert.equal(state.draftHadApiKey.value, true)
  assert.equal(state.draft.value.hasApiKey, true)

  // 用户没改 Key：保存时原值仍在（不丢 Key）；渲染层标记 hasApiKey 不落盘。
  await handleFormSave(state.draft.value)
  assert.equal(formVisibleAtPersist, true)
  assert.equal(payloads.length, 1)
  assert.equal(payloads[0].providers[0].key, 'stored-secret-value')
  assert.equal('hasApiKey' in payloads[0].providers[0], false)
  assert.equal(payloads[0].providers[1].id, 'p2')
  assert.equal(payloads[0].options.activateIndex, -1)
  assert.equal(state.formVisible.value, false)

  // 用户改了 Key：保存用新值。
  await openEdit(0)
  state.draft.value.key = 'new-secret-value'
  await handleFormSave(state.draft.value)
  assert.equal(payloads.length, 2)
  assert.equal(payloads[1].providers[0].key, 'new-secret-value')
  assert.equal(getFullCalls, 2)
})

test('openEdit falls back to the public row when getFull is missing, fails or no longer has the id; stale opens are ignored', async () => {
  const manager = fs.readFileSync(FILES[0], 'utf8')
  const publicRow = { id: 'p1', name: 'Saved', key: '', hasApiKey: true, model: 'm1', models: ['m1'] }
  const otherPublic = { id: 'p2', name: 'Other', key: '', hasApiKey: false, model: 'm2', models: ['m2'] }
  const save = async () => true

  // 没有 getFull：直接回退公开行，仍保留 hasApiKey 供校验/保存。
  const noBridge = loadEditAndSave(manager, { rows: [publicRow], api: {}, persist: save })
  await noBridge.openEdit(0)
  assert.equal(noBridge.state.draft.value.id, 'p1')
  assert.equal(noBridge.state.draft.value.key, '')
  assert.equal(noBridge.state.draftHadApiKey.value, true)
  assert.equal(noBridge.state.draft.value.hasApiKey, true)
  assert.equal(noBridge.state.formVisible.value, true)

  // getFull 抛错：回退，不抛给调用方。
  const rejected = loadEditAndSave(manager, {
    rows: [publicRow], api: { getFull: async () => { throw new Error('bridge failed') } }, persist: save,
  })
  await rejected.openEdit(0)
  assert.equal(rejected.state.draft.value.key, '')
  assert.equal(rejected.state.draftHadApiKey.value, true)
  assert.equal(rejected.state.formVisible.value, true)

  // 只返回 { providers }（没有 activeIdx）也能按 id 取到完整行。
  const noActive = loadEditAndSave(manager, {
    rows: [publicRow],
    api: { getFull: async () => ({ providers: [{ ...publicRow, key: 'full-secret-value' }] }) },
    persist: save,
  })
  await noActive.openEdit(0)
  assert.equal(noActive.state.draft.value.key, 'full-secret-value')
  assert.equal(noActive.state.draftHadApiKey.value, true)

  // 返回列表里找不到相同 id：回退公开行。
  const missing = loadEditAndSave(manager, {
    rows: [publicRow], api: { getFull: async () => ({ providers: [{ id: 'gone', key: 'x' }] }) }, persist: save,
  })
  await missing.openEdit(0)
  assert.equal(missing.state.draft.value.id, 'p1')
  assert.equal(missing.state.draft.value.key, '')
  assert.equal(missing.state.draftHadApiKey.value, true)

  // 先点开一个慢请求，再点另一个：只让最后一次打开落地（避免旧请求把表单内容盖回去）。
  let releaseFirst
  let firstCall = true
  const providersWithKeys = [
    { ...publicRow, key: 'key-p1' },
    { ...otherPublic, key: 'key-p2' },
  ]
  const racing = loadEditAndSave(manager, {
    rows: [publicRow, otherPublic],
    api: {
      getFull: async () => {
        if (firstCall) {
          firstCall = false
          await new Promise(resolve => { releaseFirst = resolve })
        }
        return { providers: providersWithKeys }
      },
    },
    persist: save,
  })
  const slowOpen = racing.openEdit(0)
  await Promise.resolve()
  assert.equal(racing.state.editingIndex.value, 0)
  await racing.openEdit(1)
  assert.equal(racing.state.draft.value.id, 'p2')
  assert.equal(racing.state.draft.value.key, 'key-p2')
  releaseFirst()
  await slowOpen
  assert.equal(racing.state.editingIndex.value, 1)
  assert.equal(racing.state.draft.value.id, 'p2', '先发出的慢请求晚到时不覆盖后一次打开')
  assert.equal(racing.state.draft.value.key, 'key-p2')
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

  // WorkBuddy：条目上的其它字段保留，且模型顺序严格保持用户排序（不把默认模型强行挪到第 1 位）
  const codebuddy = loadCleanProvider(fs.readFileSync(FILES[0], 'utf8'), 'codebuddy')
  const wb = codebuddy({
    id: 'wb-1', name: 'Example', key: '', url: 'https://api.example.invalid/v1',
    model: 'model-a', models: [{ id: 'model-b', vendor: 'example' }, { id: 'model-a' }],
    permissionMode: 'readonly', effort: '',
    settingsConfig: { url: 'https://api.example.invalid/v1/chat/completions', apiKey: '', models: [{ id: 'model-b', vendor: 'example' }, { id: 'model-a' }] },
  })
  assert.deepEqual(wb.models, ['model-b', 'model-a'])
  assert.deepEqual(wb.settingsConfig.models, [{ id: 'model-b', vendor: 'example' }, { id: 'model-a' }])
  assert.deepEqual(codebuddy(wb), wb)
  const storedWb = normalizeCodebuddyProviderStorageShape({ provider: wb }).config
  assert.deepEqual(storedWb.models.map(item => item.id), ['model-b', 'model-a'])
  assert.equal(storedWb.model, 'model-a')
})

test('WorkBuddy settings no longer carry the "port a channel" section', () => {
  const source = fs.readFileSync(FILES[1], 'utf8')
  assert.doesNotMatch(source, /cbPort|PortChannel|channelPort|previewPort|commitPort|portSources/)
  assert.doesNotMatch(source, /codexGetProviders/)
})

test('import partial failures stay visible and Antigravity login progress is restorable', () => {
  const importSource = fs.readFileSync('packages/agent/src/components/agentCommon/components/ImportConfig.vue', 'utf8')
  assert.match(importSource, /runtimeWarnings/)
  assert.match(importSource, /provider\._action = 'skip'/)
  const agySource = fs.readFileSync(FILES[2], 'utf8')
  assert.match(agySource, /status\.loginProgress\?\.state/)
  assert.match(agySource, /status\.loginProgress\.authorizationUrl/)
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

test('every message key used by the shared channel manager, form and field components exists in both locales', () => {
  // A key the renderer cannot resolve is shown as the raw key name: deleting the channel in use
  // used to raise the toast "agent.activeChannelDeleted" (seen in the real app, 2026-12-18).
  const lookup = (messages, key) => key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), messages)
  const locales = Object.fromEntries(['zh-CN', 'en'].map(locale => [locale, JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'))]))
  for (const filename of [FILES[0], FORM, ...FIELD_FILES]) {
    // `$t('…')` in templates and `t('…')` in script; `emit('…')` / `inject('…')` are not translations.
    const keys = [...new Set([...fs.readFileSync(filename, 'utf8').matchAll(/(?<![\w$])\$?t\(\s*'([^']+)'/g)].map(match => match[1]))]
    if (filename === FILES[0] || filename === FORM) assert.ok(keys.length > 0, filename)
    for (const key of keys) {
      for (const [locale, messages] of Object.entries(locales)) {
        assert.equal(typeof lookup(messages, key), 'string', `${locale} is missing "${key}" (used in ${filename})`)
      }
    }
  }
  // 通过 copy 默认值 / helper 返回的键名不是直接的 $t('…')，单独核对。
  const dynamicKeys = [
    'settings.addChannel', 'settings.editChannel', 'settings.name', 'settings.remark',
    'settings.namePlaceholder', 'settings.remarkOptional', 'settings.apiUrl',
    'settings.apiKeyHintUnified', 'settings.applyApiKey', 'agent.apiFormat',
    'agent.followSessionDefault', 'agent.thinkingEffort', 'agent.antigravityDefaultRunMode',
    'agent.cbDefaultRunMode', 'agent.runModeAskBeforeEdits', 'agent.runModeEditAutomatically',
    'agent.runModeAcceptEditsDesc', 'agent.antigravityRunModeAutoDesc',
    'agent.runModePlanMode', 'agent.runModeReadonly', 'agent.runModeAuto',
    'agent.antigravityNoProxy', 'agent.antigravityBaseUrl', 'agent.cbBaseUrl',
    'agent.geminiEndpointHint', 'agent.cbEndpointHint', 'agent.cbEndpointHintResponses',
    'agent.modelIdPlaceholder', 'settings.modelNamePlaceholder',
    'agent.channelNameRequired', 'agent.apiKeyRequired', 'settings.pleaseSetBaseUrl',
  ]
  for (const key of dynamicKeys) {
    for (const [locale, messages] of Object.entries(locales)) {
      assert.equal(typeof lookup(messages, key), 'string', `${locale} is missing "${key}"`)
    }
  }
  for (const [locale, messages] of Object.entries(locales)) {
    assert.match(messages.agent.activeChannelDeleted, /\S/, `${locale}.agent.activeChannelDeleted`)
  }
})

/**
 * 模型字段组件里决定“可勾选清单”的几段纯计算（`sessionModelItems` … `pickerHintKey`）：
 * 从源码切片，用最简的 computed 求值，不依赖 Vue 运行时。
 */
function loadPickerModel(fieldSource, { sessionModels = [], modelOptions = [], fetched = [], pickerVisible = false, selectedIds = [], endpointModelsReadOnly = false } = {}) {
  const start = fieldSource.indexOf('const sessionModelItems = computed(')
  const end = fieldSource.indexOf('function clearAddFeedback(', start)
  assert.ok(start >= 0 && end > start, 'picker model slice not found in the model slots component')
  const computed = getter => ({ get value() { return getter() } })
  const props = { sessionModels, fetchedModels: fetched, showPicker: pickerVisible, endpointModelsReadOnly }
  const state = new Function('computed', 'props', 'toModelItems', 'groupModelChoices',
    `${fieldSource.slice(start, end)}\nreturn { pickerGroups: pickerGroups.value, showPicker: showPickerVisible.value, pickerHintKey, isReadOnlyPickerGroup }`)(
    computed, props, toModelItems, groupModelChoices)
  return { ...state, suggestions: buildModelSuggestions({ selectedIds, sessionModels, modelOptions, fetched, endpointModelsReadOnly }) }
}

const SESSION_MODELS = [
  { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }, { id: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { id: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' },
]
const ENDPOINT_MODELS = [
  { id: 'gemini-3.1-pro-preview', name: 'gemini-3.1-pro-preview' }, { id: 'gemini-4-carbon-low', name: 'gemini-4-carbon-low' }, { id: 'gemini-3.1-pro', name: '' },
]

test('the channel form lists what the CLI session offers first; a caller may make the endpoint list read-only', () => {
  const field = fs.readFileSync(MODEL_SLOTS, 'utf8')
  const SESSION = SESSION_MODELS
  const ENDPOINT = [{ id: 'gemini-3.1-pro-preview', name: 'gemini-3.1-pro-preview' }, { id: 'gemini-3.1-pro', name: '' }]

  // 调用方没给清单、也没点“获取模型列表”：什么都不显示（与修复前一样）
  const idle = loadPickerModel(field)
  assert.equal(idle.showPicker, false)
  assert.deepEqual(idle.pickerGroups, [])
  assert.deepEqual(idle.suggestions, [])
  // 点过“获取模型列表”但端点没给模型：也不摆一个空清单
  assert.equal(loadPickerModel(field, { pickerVisible: true }).showPicker, false)

  // 没声明只读的调用方：只点了“获取模型列表”就只有端点这一组，照常可勾选，提示句与原来相同
  const fetchedOnly = loadPickerModel(field, { fetched: ENDPOINT, pickerVisible: true, selectedIds: ['glm-x'] })
  assert.equal(fetchedOnly.showPicker, true)
  assert.deepEqual(fetchedOnly.pickerGroups, [{ source: 'endpoint', items: ENDPOINT }])
  assert.equal(fetchedOnly.pickerHintKey('endpoint'), 'agent.fetchedModelsHint')
  assert.equal(fetchedOnly.isReadOnlyPickerGroup('endpoint'), false)
  assert.deepEqual(fetchedOnly.suggestions, ['glm-x', 'gemini-3.1-pro-preview', 'gemini-3.1-pro'])

  // 调用方给了 CLI 会话的清单、还没去获取端点：不用先获取就能勾选
  const sessionOnly = loadPickerModel(field, { sessionModels: SESSION })
  assert.equal(sessionOnly.showPicker, true)
  assert.deepEqual(sessionOnly.pickerGroups, [{ source: 'session', items: SESSION }])
  assert.equal(sessionOnly.pickerHintKey('session'), 'agent.sessionModelsHint')
  assert.deepEqual(sessionOnly.suggestions, ['gemini-4-carbon', 'gemini-4-neon', 'gemini-3.1-pro'])

  // 只读：两份都有时 CLI 会话的在前、可勾选；端点的在后，只列名字；重名的不再列第二遍
  const readOnly = loadPickerModel(field, { sessionModels: SESSION, fetched: ENDPOINT_MODELS, pickerVisible: true, endpointModelsReadOnly: true })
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
  const readOnlyNoSession = loadPickerModel(field, { fetched: ENDPOINT_MODELS, pickerVisible: true, selectedIds: ['gemini-4-carbon'], endpointModelsReadOnly: true })
  assert.equal(readOnlyNoSession.showPicker, true)
  assert.deepEqual(readOnlyNoSession.pickerGroups, [{ source: 'endpoint', items: ENDPOINT_MODELS }])
  assert.equal(readOnlyNoSession.pickerHintKey('endpoint'), 'agent.fetchedModelsReadOnlyHint')
  assert.equal(readOnlyNoSession.isReadOnlyPickerGroup('endpoint'), true)
  assert.deepEqual(readOnlyNoSession.suggestions, ['gemini-4-carbon'])

  // 没声明只读、却同时有两份清单：端点的照常可勾选（调用方的行为只由它自己的声明决定）
  const bothWritable = loadPickerModel(field, { sessionModels: SESSION, fetched: ENDPOINT, pickerVisible: true })
  assert.equal(bothWritable.pickerHintKey('endpoint'), 'agent.fetchedModelsHint')
  assert.equal(bothWritable.isReadOnlyPickerGroup('endpoint'), false)

  // 模板：按来源分组，每组先一句来源说明；组内的复选框只在不是只读组时渲染
  assert.match(field, /<template v-if="showPickerVisible">\s*<div v-for="group in pickerGroups"[^\n]*>[\s\S]*?data-testid="channel-model-picker"[\s\S]*?<input\s+v-if="!isReadOnlyPickerGroup\(group\.source\)"\s+type="checkbox"\s+:checked="orderedModels\.includes\(item\.id\)"\s+@change="\$emit\('toggle-model', item\.id\)"/)
})

test('only Antigravity passes the list its CLI session offers to the channel form, read-only for the endpoint list; WorkBuddy is unchanged', () => {
  const manager = fs.readFileSync(FILES[0], 'utf8')
  assert.match(manager, /sessionModels: \{ type: Array, default: \(\) => \[\] \}/)
  assert.match(manager, /endpointModelsReadOnly: \{ type: Boolean, default: false \}/)
  assert.match(manager, /:model-options="normalizedModelOptions"\s+:session-models="sessionModels"\s+:endpoint-models-read-only="endpointModelsReadOnly"\s+:api-formats="apiFormats"\s+:effort-options="normalizedEffortOptions"\s+:effort-note="effortNote"\s+:channel-defaults="channelDefaults"/)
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
  const end = managerSource.indexOf('async function openEdit(', start)
  assert.ok(start >= 0 && end > start, 'addProvider slice not found in the channel manager')
  const state = { isNew: { value: false }, editingIndex: { value: -1 }, draft: { value: null }, draftHadApiKey: { value: false }, formVisible: { value: false } }
  new Function('props', 'cleanProvider', ...Object.keys(state), `let formOpenSeq = 0
${managerSource.slice(start, end)}\naddProvider()`)(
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

  const antigravity = loadNewChannelDraft(manager, { kind: 'antigravity', channelDefaults: antigravityPanelProfile.channelDefaults })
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
  assert.equal(draft.runMode, 'auto')
  assert.equal(draft.noProxy, true)
  // 给的初始值不被改写：两处用的是同一份清单的内容，不是同一个数组
  assert.notEqual(draft.models, antigravityPanelProfile.channelDefaults.models)

  // WorkBuddy：不给初始值，新渠道是空白的（与原来一样）；profile 声明默认鉴权方式 account
  const workBuddy = loadNewChannelDraft(manager, { kind: 'codebuddy', channelDefaults: codeBuddyPanelProfile.channelDefaults })
  assert.equal(workBuddy.draft.value.model, '')
  assert.deepEqual(workBuddy.draft.value.models, [])
  assert.equal(workBuddy.draft.value.permissionMode, 'auto')
  assert.equal(codeBuddyPanelProfile.channelDefaults.defaultAuthMode, 'account')
  assert.match(fs.readFileSync(FILES[1], 'utf8'), /:channel-defaults="codeBuddyPanelProfile\.channelDefaults"/)
  assert.match(fs.readFileSync(FILES[2], 'utf8'), /:channel-defaults="antigravityPanelProfile\.channelDefaults"/)
})

test('the channel form shows an explanation instead of effort levels when the caller gives one; only WorkBuddy does', () => {
  // 回归 / migration-plan 附录 I.4：WorkBuddy 的六档在 Chat Completions 渠道下到不了请求。
  // 新契约下专属字段由调用方用 ChannelField* 在表单插槽里拼装；旧调用方由列表的兼容层渲染同一句说明。
  const manager = fs.readFileSync(FILES[0], 'utf8')
  assert.match(manager, /effortNote: \{ type: String, default: '' \}/)
  assert.match(manager, /:effort-note="effortNote"/)
  assert.match(manager, /function legacyShowsEffortNote\(apiValue\)/)
  assert.match(manager, /data-testid="channel-effort-note">\{\{ effortNote \}\}/)
  const form = fs.readFileSync(FORM, 'utf8')
  assert.match(form, /effortNote: \{ type: String, default: '' \}/)
  const workBuddy = fs.readFileSync(FILES[1], 'utf8')
  // WorkBuddy 的设置页把“推理强度 / 说明”放进表单的 #fields-extra 插槽：Chat Completions 显示由服务端决定，
  // Responses 渠道才列出档位（同一套 ChannelFieldSelect + profile 档位清单）。
  assert.match(workBuddy, /:api-formats="codeBuddyPanelProfile\.channel\.apiFormats"/)
  assert.match(workBuddy, /<template #fields-extra="\{ draft \}">/)
  assert.match(workBuddy, /v-if="showsEffortNote\(draft\.api\)"/)
  assert.match(workBuddy, /data-testid="channel-effort-note"/)
  assert.match(workBuddy, /\$t\(codeBuddyPanelProfile\.effort\.apiKeyModeNote\)/)
  assert.match(workBuddy, /<ChannelFieldSelect[\s\S]{0,200}:options="effortOptions"[\s\S]{0,200}@update:model-value="draft\.effort = \$event"/)
  const antigravity = fs.readFileSync(FILES[2], 'utf8')
  assert.doesNotMatch(antigravity, /effort-note|effortNote|api-formats|apiFormats/)
  for (const locale of ['zh-CN', 'en']) {
    assert.match(JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8')).agent.effortDecidedByServer, /模型服务端|model service/)
  }
})

const WB_API_FORMATS = ['openai-completions', 'openai-responses']
const CHAT_PRESET_URL = 'https://open.bigmodel.cn/api/paas/v4'
const RESPONSES_PRESET_URL = 'https://open.bigmodel.cn/api/v1'

test('WorkBuddy channel form: the API format is offered, stored with the channel and decides which presets and effort levels appear', () => {
  const form = fs.readFileSync(FORM, 'utf8')
  const { normalizeCodebuddyProviderStorageShape, toCodebuddyRuntime } = require('../packages/agent/electron/db/providerStorage/codebuddyShape')

  // 新渠道：默认 Chat Completions；未知取值按第一个可选项（Chat）显示
  assert.equal(normalizeApiFormat(undefined, WB_API_FORMATS), 'openai-completions')
  assert.equal(normalizeApiFormat('openai-responses', WB_API_FORMATS), 'openai-responses')
  for (const api of [undefined, '', 'openai-completions', 'anthropic-messages', 'openai-codex-responses']) {
    assert.equal(normalizeApiFormat(api, WB_API_FORMATS), 'openai-completions', `api=${JSON.stringify(api)}`)
  }
  assert.equal(presetFormatForApi('openai-completions', WB_API_FORMATS), 'chat')
  assert.equal(presetFormatForApi('openai-responses', WB_API_FORMATS), 'responses')
  assert.equal(presetFormatToApi('responses', WB_API_FORMATS), 'openai-responses')
  assert.equal(presetFormatToApi('chat', WB_API_FORMATS), 'openai-completions')
  assert.equal(apiFormatLabelKey('openai-completions'), 'agent.apiFormatChatCompletions')
  assert.equal(apiFormatLabelKey('openai-responses'), 'agent.apiFormatOpenaiResponses')

  // CX 的格式取值（responses / chat）也能被同一套纯函数归一
  const CX_API_FORMATS = ['responses', 'chat']
  assert.equal(normalizeApiFormat('responses', CX_API_FORMATS), 'responses')
  assert.equal(normalizeApiFormat('chat', CX_API_FORMATS), 'chat')
  assert.equal(normalizeApiFormat('openai-responses', CX_API_FORMATS), 'responses')
  assert.equal(normalizeApiFormat('openai-completions', CX_API_FORMATS), 'chat')
  assert.equal(apiFormatLabelKey('responses'), 'agent.apiFormatResponses')
  assert.equal(apiFormatLabelKey('chat'), 'agent.apiFormatChat')

  // 换格式时：地址是原格式的预设就清掉；自己填的地址不动（表单源码使用预设清单判断）
  assert.ok(getApiBasePresets('codebuddy', 'chat').some(preset => preset.url === CHAT_PRESET_URL))
  assert.ok(getApiBasePresets('codebuddy', 'responses').some(preset => preset.url === RESPONSES_PRESET_URL))
  assert.match(form, /getApiBasePresets\(baseType\.value, currentFormat\)\.some\(preset => preset\.url === url\)\) draft\.url = ''/)
  assert.match(form, /function setApiFormat\(value\)/)
  assert.match(form, /function applyApiBasePreset\(preset\)/)
  assert.match(form, /:api-format="presetApiFormat"/)
  assert.match(form, /@preset-selected="applyApiBasePreset"/)
  assert.match(form, /@update:model-value="setApiFormat"/)
  assert.match(form, /<template v-if="apiFormatOptions\.length" #action>/)

  // 保存：WorkBuddy 的渠道带上 api；主进程照它存，运行时照它分流
  const saved = genericWrite({
    name: 'GLM Responses', url: RESPONSES_PRESET_URL, key: 'placeholder-key', api: 'openai-responses',
    model: 'GLM-5.4', models: ['GLM-5.4'], effort: 'high', permissionMode: 'readonly',
  }, { provider: { name: 'GLM Responses', url: RESPONSES_PRESET_URL, api: 'openai-responses' } })
  assert.equal(saved.api, 'openai-responses')
  assert.equal(saved.permissionMode, 'readonly')
  const stored = normalizeCodebuddyProviderStorageShape({ provider: saved }).config
  assert.equal(stored.api, 'openai-responses')
  assert.equal(stored.settingsConfig.api, 'openai-responses')
  assert.equal(stored.url, RESPONSES_PRESET_URL, 'Responses 的基址不加 /chat/completions')
  assert.equal(toCodebuddyRuntime(stored).api, 'openai-responses')
  // 切回 Chat 再保存：存成 Chat（Chat 的基址照旧补全 /chat/completions）
  const back = genericWrite({
    name: 'GLM Responses', url: CHAT_PRESET_URL, key: 'placeholder-key', api: 'openai-completions',
    model: 'GLM-5.4', models: ['GLM-5.4'], effort: 'high', permissionMode: 'readonly',
  }, { provider: { name: 'GLM Responses', url: CHAT_PRESET_URL } })
  const backToChat = normalizeCodebuddyProviderStorageShape({ provider: back }).config
  assert.equal(backToChat.api, 'openai-completions')
  assert.equal(backToChat.settingsConfig.url, `${CHAT_PRESET_URL}/chat/completions`)

  // 老渠道（存的时候没有 api 字段）：保存时写上 Chat，含义不变
  const legacy = genericWrite({
    name: 'Old', url: CHAT_PRESET_URL, key: 'placeholder-key', api: 'openai-completions',
    model: 'm', models: ['m'], permissionMode: 'readonly',
  }, { provider: { name: 'Old', url: CHAT_PRESET_URL, key: '', model: 'm' } })
  assert.equal(legacy.api, 'openai-completions')
})

test('a caller that offers no API format (Antigravity) sees no format control and saves no api field', () => {
  const form = fs.readFileSync(FORM, 'utf8')
  assert.equal(normalizeApiFormat('anything', []), '')
  assert.equal(presetFormatForApi('anything', []), '')
  assert.equal(presetFormatToApi('responses', []), '')
  // 表单只在调用方给了可选项时才设置 api / 渲染格式控件
  assert.match(form, /if \(offeredApiFormatIds\.value\.length\) next\.api = normalizeApiFormat\(next\.api, offeredApiFormatIds\.value\)/)
  assert.match(form, /<template v-if="apiFormatOptions\.length" #action>/)
  const manager = fs.readFileSync(FILES[0], 'utf8')
  // 兼容层的 AGY 写入分支不碰 api 字段
  assert.doesNotMatch(manager, /row\.api\s*=/)
  // 调用方给了说明就只说明（legacyShowsEffortNote 在 Responses 格式下才收起）
  assert.match(manager, /Boolean\(props\.effortNote\) && !responses/)
})

test('model suggestions keep selected / session / endpoint / caller options in order and drop read-only endpoint names', () => {
  assert.deepEqual(buildModelSuggestions({ selectedIds: ['a'], sessionModels: ['b', { id: 'a' }], fetched: [{ id: 'c' }], modelOptions: ['d', 'c'] }), ['a', 'b', 'c', 'd'])
  assert.deepEqual(buildModelSuggestions({ selectedIds: ['x'], sessionModels: [], fetched: [{ id: 'endpoint-only' }], modelOptions: ['m'], endpointModelsReadOnly: true }), ['x', 'm'])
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
