import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import * as channelFormModel from '../packages/agent/src/components/agentCommon/utils/channelFormModel.mjs'
import * as channelFormDraft from '../packages/agent/src/components/agentCommon/utils/channelFormDraft.mjs'
import * as channelListModel from '../packages/agent/src/components/agentCommon/utils/channelListModel.mjs'
import * as apiBaseCatalog from '../packages/agent/src/components/agentCommon/utils/apiBaseCatalog.mjs'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate, compileStyle } = require('vue/compiler-sfc')
const { createSSRApp, h } = require('vue')
const { renderToString } = require('vue/server-renderer')

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const COMPONENTS = path.join(ROOT, 'packages/agent/src/components/agentCommon/components')
const FIELD_DIR = path.join(COMPONENTS, 'channelFields')
const FIELD_NAMES = [
  'ChannelFieldText',
  'ChannelFieldSecret',
  'ChannelFieldUrl',
  'ChannelFieldSelect',
  'ChannelFieldModelSlots',
  'ChannelFieldCode',
]

const locales = Object.fromEntries(['zh-CN', 'en'].map(locale => [
  locale,
  JSON.parse(fs.readFileSync(path.join(ROOT, `src/locales/${locale}.json`), 'utf8')),
]))
const lookup = (messages, key) => key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), messages)

function translate(locale = 'zh-CN') {
  const messages = locales[locale]
  return (key, values = {}) => {
    let text = String(lookup(messages, key) ?? key)
    for (const [name, value] of Object.entries(values)) text = text.replaceAll(`{${name}}`, String(value))
    return text
  }
}

function createRuntime(locale = 'zh-CN') {
  const runtime = { locale, messages: { success: [], error: [], info: [] } }
  runtime.t = translate(locale)
  runtime.mocks = {
    'vue-i18n': { useI18n: () => ({ t: (key, values) => runtime.t(key, values) }) },
    'element-plus': {
      ElMessage: {
        success: message => runtime.messages.success.push(message),
        error: message => runtime.messages.error.push(message),
        info: message => runtime.messages.info.push(message),
      },
    },
  }
  runtime.modules = {}
  for (const [file, ns] of Object.entries({
    'packages/agent/src/components/agentCommon/utils/channelFormModel.mjs': channelFormModel,
    'packages/agent/src/components/agentCommon/utils/channelFormDraft.mjs': channelFormDraft,
    'packages/agent/src/components/agentCommon/utils/channelListModel.mjs': channelListModel,
    'packages/agent/src/components/agentCommon/utils/apiBaseCatalog.mjs': apiBaseCatalog,
  })) {
    runtime.modules[path.resolve(ROOT, file)] = ns
  }
  runtime.cache = new Map()
  runtime.counter = 0
  return runtime
}

function transformImports(code, filename) {
  let out = code
  const namedFrom = (source) => new RegExp(`import\\s*\\{([\\s\\S]*?)\\}\\s*from\\s*["']${source}["'];?`, 'g')
  const bindingsOf = names => names.replace(/\s+as\s+/g, ': ').replace(/\s+/g, ' ').trim()
  out = out.replace(namedFrom('vue'), (_, names) => `const { ${bindingsOf(names)} } = __require("vue");`)
  out = out.replace(namedFrom('vue-i18n'), (_, names) => `const { ${bindingsOf(names)} } = __runtime.mocks["vue-i18n"];`)
  out = out.replace(namedFrom('element-plus'), (_, names) => `const { ${bindingsOf(names)} } = __runtime.mocks["element-plus"];`)
  out = out.replace(/import\s+(\w+)\s+from\s*["']([^"']+\.vue)["'];?/g, (_, name, spec) => {
    const target = path.resolve(path.dirname(filename), spec)
    return `const ${name} = __loadComponent(${JSON.stringify(target)});`
  })
  out = out.replace(/import\s*\{([\s\S]*?)\}\s*from\s*["']([^"']+\.mjs)["'];?/g, (_, names, spec) => {
    const target = path.resolve(path.dirname(filename), spec)
    return `const { ${bindingsOf(names)} } = __runtime.modules[${JSON.stringify(target)}];`
  })
  out = out.replace(/import\s+\*\s+as\s+(\w+)\s+from\s*["']([^"']+\.mjs)["'];?/g, (_, name, spec) => {
    const target = path.resolve(path.dirname(filename), spec)
    return `const ${name} = __runtime.modules[${JSON.stringify(target)}];`
  })
  out = out.replace(/export default/, 'module.exports =')
  return out
}

function loadComponent(runtime, filename) {
  const key = path.resolve(filename)
  if (runtime.cache.has(key)) return runtime.cache.get(key)
  const source = fs.readFileSync(key, 'utf8')
  const { descriptor, errors } = parse(source, { filename: key })
  assert.deepEqual(errors, [], `${key} SFC 解析无错`)
  const id = `cf-${++runtime.counter}`
  const script = compileScript(descriptor, { id, inlineTemplate: true })
  const code = transformImports(script.content, key)
  const module = { exports: {} }
  const load = target => loadComponent(runtime, target)
  new Function('__require', '__runtime', '__loadComponent', 'module', `${code}\nreturn module.exports;`)(
    require, runtime, load, module,
  )
  runtime.cache.set(key, module.exports)
  return module.exports
}

async function render(runtime, component, props = {}, slots = {}, locale = 'zh-CN') {
  const { createSSRApp: createApp, h: createH } = require('vue')
  const app = createApp({ render: () => createH(component, props, slots) })
  app.config.globalProperties.$t = translate(locale)
  return (await renderToString(app)).replace(/<!--.*?-->/gs, '')
}

function compileOnly(filename) {
  const source = fs.readFileSync(filename, 'utf8')
  const { descriptor, errors } = parse(source, { filename })
  assert.deepEqual(errors, [], filename)
  const id = `compile-${path.basename(filename)}`
  const script = compileScript(descriptor, { id })
  const template = compileTemplate({
    source: descriptor.template.content,
    filename,
    id,
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(template.errors, [], filename)
}

// ── 编译、无 provider 名、样式只使用 --cc-* 变量 ───────────────────────────────────────

test('B2 field components and form compile, stay provider-agnostic and use only theme variables', () => {
  const files = [
    ...FIELD_NAMES.map(name => path.join(FIELD_DIR, `${name}.vue`)),
    path.join(COMPONENTS, 'ProviderChannelForm.vue'),
    path.join(ROOT, 'packages/agent/src/components/agentCommon/utils/channelListModel.mjs'),
    path.join(ROOT, 'packages/agent/src/components/agentCommon/utils/channelFormDraft.mjs'),
  ]
  for (const filename of files) {
    if (filename.endsWith('.vue')) {
      compileOnly(filename)
      const source = fs.readFileSync(filename, 'utf8')
      assert.doesNotMatch(source, /claude|codex|codebuddy|antigravity/i, `${path.basename(filename)} 不得出现四家 provider 名字`)
      assert.doesNotMatch(source, /window\.electronAPI|ipcRenderer/, `${path.basename(filename)} 不直接写 IPC`)
      const { descriptor } = parse(source, { filename })
      for (const style of descriptor.styles) {
        const result = compileStyle({
          source: style.content,
          filename,
          id: `style-${path.basename(filename)}`,
          scoped: Boolean(style.scoped),
          preprocessLang: style.lang || 'css',
        })
        assert.deepEqual(result.errors, [], `${path.basename(filename)} 样式编译通过`)
      }
      assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, `${path.basename(filename)} 颜色只用 --cc-* 变量`)
    } else {
      const source = fs.readFileSync(filename, 'utf8')
      assert.doesNotMatch(source, /claude|codex|codebuddy|antigravity/i, `${path.basename(filename)} 不得出现四家 provider 名字`)
      assert.doesNotMatch(source, /from\s+["']vue["']/, `${path.basename(filename)} 纯函数不依赖 Vue`)
    }
  }
  // 字段组件（ChannelFieldUrl 包裹 ApiBaseInput 除外）不 import 任何 Provider 目录或业务组件。
  for (const name of FIELD_NAMES) {
    const source = fs.readFileSync(path.join(FIELD_DIR, `${name}.vue`), 'utf8')
    const imports = [...source.matchAll(/import\s+[^'"]+from\s+['"]([^'"]+)['"]/g)].map(match => match[1])
    for (const spec of imports) {
      assert.ok(!/claudeCode|codeX|codeBuddy|antigravity/.test(spec), `${name} 不 import provider 目录`)
    }
  }
})

// ── ChannelFieldText ──────────────────────────────────────────────────────────────

test('ChannelFieldText renders label/input/hint/action slot and required marker', async () => {
  const runtime = createRuntime()
  const component = loadComponent(runtime, path.join(FIELD_DIR, 'ChannelFieldText.vue'))
  assert.ok(component.emits.includes('update:modelValue'))
  const html = await render(runtime, component, {
    label: '名称', modelValue: 'Alpha', placeholder: '如:mindcraft', hintKey: 'settings.remarkOptional',
    testId: 'channel-name', required: true, disabled: true,
  }, { action: () => h('span', { class: 'action-slot' }, 'ACTION') })
  assert.match(html, /class="cf-label"/)
  assert.match(html, /名称/)
  assert.match(html, /class="cf-required"/)
  assert.match(html, /action-slot/)
  assert.match(html, /<input[^>]*type="text"/)
  assert.match(html, /<input[^>]*value="Alpha"/)
  assert.match(html, /<input[^>]*placeholder="如:mindcraft"/)
  assert.match(html, /<input[^>]*data-testid="channel-name"/)
  assert.match(html, /<input[^>]*disabled/)
  assert.match(html, /可选备注/)
  // hint 字面量优先于 hintKey
  const custom = await render(runtime, component, { label: 'L', modelValue: '', hint: '自定义提示', hintKey: 'settings.remarkOptional' })
  assert.match(custom, /自定义提示/)
  assert.doesNotMatch(custom, /可选备注/)
})

// ── ChannelFieldSecret ────────────────────────────────────────────────────────────

test('ChannelFieldSecret masks the key by default, offers the apply link and toggles visibility', async () => {
  const runtime = createRuntime()
  const filename = path.join(FIELD_DIR, 'ChannelFieldSecret.vue')
  const component = loadComponent(runtime, filename)
  assert.ok(component.emits.includes('update:modelValue'))
  assert.ok(component.emits.includes('apply'))
  // 旧版行为：已存渠道的完整 Key 直接进输入框，默认 password 掩码成圆点，右侧“显示”按钮切换明文。
  const html = await render(runtime, component, {
    label: 'API Key', modelValue: 'stored-secret-value', hintKey: 'settings.apiKeyHintUnified',
    applyUrl: 'https://www.mindcraft.com.cn/#/apiKeys',
  })
  assert.match(html, /<input[^>]*type="password"/)
  assert.match(html, /<input[^>]*value="stored-secret-value"/)
  assert.match(html, /autocomplete="new-password"/)
  assert.match(html, /placeholder="请输入 API Key"/)
  assert.doesNotMatch(html, /data-testid="channel-api-key-saved"/)
  assert.doesNotMatch(html, /已配置 API Key/)
  assert.match(html, /用于身份认证，支持官方 Key、第三方代理 Key 或自建 Key。/)
  assert.match(html, /href="https:\/\/www\.mindcraft\.com\.cn\/#\/apiKeys"/)
  assert.match(html, /申请 API Key →/)
  assert.match(html, /<button[^>]*title="显示"[^>]*>显示<\/button>/)

  // 新增渠道：空输入 + 普通占位“请输入 API Key”，没有已配置徽标。
  const fresh = await render(runtime, component, { label: 'API Key', modelValue: '' })
  assert.match(fresh, /placeholder="请输入 API Key"/)
  assert.doesNotMatch(fresh, /data-testid="channel-api-key-saved"/)
  assert.doesNotMatch(fresh, /已配置 API Key/)
  const custom = await render(runtime, component, { label: 'API Key', modelValue: 'draft-key', placeholder: 'sk-...' })
  assert.match(custom, /value="draft-key"/)
  assert.match(custom, /placeholder="sk-\.\.\."/)
  const source = fs.readFileSync(filename, 'utf8')
  assert.match(source, /showKey = !showKey/)
  assert.match(source, /:title="\$t\(showKey \? 'common\.hide' : 'common\.show'\)"/)
  assert.match(source, /:type="showKey \? 'text' : 'password'"/)
})

// ── ChannelFieldUrl ───────────────────────────────────────────────────────────────

test('ChannelFieldUrl wraps ApiBaseInput with presets, hint, optional marker and title action slot', async () => {
  const runtime = createRuntime()
  const component = loadComponent(runtime, path.join(FIELD_DIR, 'ChannelFieldUrl.vue'))
  assert.ok(component.emits.includes('update:modelValue'))
  assert.ok(component.emits.includes('preset-selected'))
  const html = await render(runtime, component, {
    label: 'Gemini 协议端点', modelValue: 'https://generativelanguage.googleapis.com',
    apiBaseType: 'antigravity', apiFormat: '', placeholder: 'https://generativelanguage.googleapis.com',
    hintKey: 'agent.geminiEndpointHint', optional: true,
  }, { action: () => h('span', { class: 'url-action' }, 'FORMAT') })
  assert.match(html, /class="api-base-input/ )
  assert.match(html, /value="https:\/\/generativelanguage\.googleapis\.com"/)
  assert.match(html, /\(可选\)/)
  assert.match(html, /url-action/)
  assert.match(html, /使用 Gemini 协议/)
  const source = fs.readFileSync(path.join(FIELD_DIR, 'ChannelFieldUrl.vue'), 'utf8')
  assert.match(source, /:agent-type="apiBaseType"/)
  assert.match(source, /:api-format="apiFormat \|\| ''"/)
  assert.match(source, /@preset-selected="\$emit\('preset-selected', \$event\)"/)
  assert.match(source, /@update:model-value="\$emit\('update:modelValue', String\(\$event \|\| ''\)\)"/)
})

// ── ChannelFieldSelect ────────────────────────────────────────────────────────────

test('ChannelFieldSelect resolves labelKey options, placeholder, inline layout and test id', async () => {
  const runtime = createRuntime()
  const component = loadComponent(runtime, path.join(FIELD_DIR, 'ChannelFieldSelect.vue'))
  assert.ok(component.emits.includes('update:modelValue'))
  const html = await render(runtime, component, {
    label: 'API 格式', modelValue: 'openai-responses',
    options: [
      { id: 'openai-completions', labelKey: 'agent.apiFormatChatCompletions' },
      { id: 'openai-responses', labelKey: 'agent.apiFormatOpenaiResponses' },
      { id: 'custom', name: 'Custom Format' },
    ],
    placeholder: '跟随会话默认', hint: '说明文字', testId: 'channel-api-format', inline: true,
  })
  assert.match(html, /class="cf-group is-inline"/)
  assert.match(html, /<option value>跟随会话默认<\/option>/)
  assert.match(html, /<option value="openai-completions"[^>]*>OpenAI Chat Completions<\/option>/)
  assert.match(html, /<option value="openai-responses"[^>]*>OpenAI Responses<\/option>/)
  assert.match(html, /<option value="custom"[^>]*>Custom Format<\/option>/)
  assert.match(html, /data-testid="channel-api-format"/)
  assert.match(html, /说明文字/)
  const en = await render(runtime, component, {
    label: 'API format', modelValue: 'chat',
    options: [{ id: 'chat', labelKey: 'agent.apiFormatChat' }],
  }, {}, 'en')
  assert.match(en, /OpenAI Chat Completions/)
  const disabled = await render(runtime, component, { label: 'L', modelValue: 'a', options: ['a', 'b'], disabled: true })
  assert.match(disabled, /<select[^>]*disabled/)
})

// ── ChannelFieldCode ──────────────────────────────────────────────────────────────

test('ChannelFieldCode renders label, format action, slot controls, textarea and hint', async () => {
  const runtime = createRuntime()
  const component = loadComponent(runtime, path.join(FIELD_DIR, 'ChannelFieldCode.vue'))
  assert.ok(component.emits.includes('update:modelValue'))
  assert.ok(component.emits.includes('format'))
  const html = await render(runtime, component, {
    label: '配置 JSON', modelValue: '{"a":1}', hintKey: 'settings.configJson', rows: 6, formatLabelKey: 'settings.format',
  }, { default: () => h('div', { class: 'code-controls' }, 'SWITCHES') })
  assert.match(html, /配置 JSON/)
  assert.match(html, /class="cf-link cf-format"[^>]*>格式化<\/button>/)
  assert.match(html, /code-controls/)
  assert.match(html, /<textarea[^>]*rows="6"/)
  assert.match(html, /<textarea[^>]*>[\s\S]*?1[\s\S]*?<\/textarea>/)
  assert.match(html, /spellcheck="false"/)
  assert.match(html, /配置 JSON/)
})

// ── ChannelFieldModelSlots ────────────────────────────────────────────────────────

test('ChannelFieldModelSlots marks selected models the CLI session does not offer and still keeps them saved', async () => {
  const runtime = createRuntime()
  const filename = path.join(FIELD_DIR, 'ChannelFieldModelSlots.vue')
  const component = loadComponent(runtime, filename)
  const sessionModels = [
    { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
  ]
  const html = await render(runtime, component, {
    defaultModel: 'gemini-4-carbon',
    models: ['gemini-4-carbon', 'gemini-4-neon', 'claude-sonnet-5-5', 'claude-opus-5-5'],
    suggestions: ['gemini-4-carbon', 'gemini-4-neon'],
    sessionModels,
    fetchedModels: [],
    probing: false,
    probe: null,
    showPicker: true,
  })
  assert.match(html, /data-testid="channel-unsupported-models"[^>]*>[\s\S]*claude-sonnet-5-5[\s\S]*claude-opus-5-5/)
  assert.match(html, /data-testid="channel-unsupported-tag"[^>]*>当前会话不支持<\/span>/)
  assert.match(html, /class="model-chip is-unsupported"[^>]*draggable="true"[^>]*data-testid="channel-enabled-model"/)
  // 会话提供的已选型号不标不支持。
  assert.equal((html.match(/data-testid="channel-unsupported-tag"/g) || []).length, 2)
  // 没有 sessionModels 时（WorkBuddy 等）不显示标记或告警。
  const withoutSession = await render(runtime, component, {
    defaultModel: 'custom-model', models: ['custom-model', 'other-custom'], suggestions: [], sessionModels: [], fetchedModels: [],
  })
  assert.doesNotMatch(withoutSession, /channel-unsupported-models|channel-unsupported-tag/)
})

test('ChannelFieldModelSlots renders unified ordered enabled models with default star, drag support and picker groups', async () => {
  const runtime = createRuntime()
  const filename = path.join(FIELD_DIR, 'ChannelFieldModelSlots.vue')
  const component = loadComponent(runtime, filename)
  for (const event of ['update:defaultModel', 'update:models', 'fetch-models', 'test-connection', 'toggle-model', 'set-default', 'remove-model', 'reorder-models']) {
    assert.ok(component.emits.includes(event), event)
  }
  const sessionModels = [
    { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
  ]
  const fetchedModels = [
    { id: 'gemini-3.1-pro-preview', name: 'gemini-3.1-pro-preview' },
    { id: 'gemini-4-carbon-low', name: 'gemini-4-carbon-low' },
  ]
  // 默认模型在第 2 位：列表顺序保持原样，且第 2 项亮起 ★ 默认
  const html = await render(runtime, component, {
    defaultModel: 'gemini-4-neon',
    models: ['gemini-4-carbon', 'gemini-4-neon', 'extra-model'],
    suggestions: ['gemini-4-carbon', 'gemini-4-neon', 'extra-model'],
    sessionModels,
    fetchedModels,
    endpointModelsReadOnly: true,
    probing: false,
    probe: { kind: 'ok', text: '连接成功：2 个模型（12 毫秒）' },
    showPicker: true,
  }, { advanced: () => h('div', { class: 'advanced-slot' }, 'ADVANCED') })
  assert.match(html, /data-testid="channel-fetch-models"[^>]*>获取模型列表<\/button>/)
  assert.match(html, /data-testid="channel-test-connection"[^>]*>测试连接<\/button>/)
  assert.match(html, /class="probe-result ok"/)
  assert.match(html, /data-testid="channel-probe-result"/)
  assert.match(html, /连接成功：2 个模型（12 毫秒）/)
  // 两组：CLI 会话在前（可勾选），端点在后（只读）
  assert.match(html, /data-source="session"/)
  assert.match(html, /data-source="endpoint"/)
  assert.match(html, /data-read-only="true"/)
  assert.match(html, /CLI 会话认的型号（推荐从这里选）/)
  assert.match(html, /端点返回的型号：仅供核对/)
  assert.match(html, /<input type="checkbox"[^>]*checked/)
  // 统一有序已启用模型列表：draggable、星标默认、保持顺序、底部添加带 datalist
  assert.match(html, /data-testid="channel-enabled-models"/)
  assert.match(html, /已启用模型/)
  const chipIds = [...html.matchAll(/data-model-id="([^"]+)"/g)].map(match => match[1])
  assert.deepEqual(chipIds, ['gemini-4-carbon', 'gemini-4-neon', 'extra-model'])
  assert.match(html, /data-model-id="gemini-4-neon"[^>]*data-default="true"/)
  assert.match(html, /data-testid="channel-default-badge"[^>]*>默认<\/span>/)
  assert.equal((html.match(/data-testid="channel-default-badge"/g) || []).length, 1)
  assert.match(html, /draggable="true"/)
  assert.match(html, /<datalist id="channel-model-options"/)
  assert.match(html, /data-testid="channel-add-model"/)
  assert.match(html, /data-testid="channel-add-model-btn"[^>]*>添加<\/button>/)
  assert.match(html, /模型设置/)
  assert.match(html, /分档映射（高级）仅在渠道支持时显示/)
  assert.match(html, /advanced-slot/)

  // 验证中：按钮禁用并显示“检查中…”
  const probing = await render(runtime, component, {
    defaultModel: '', models: [], suggestions: [], sessionModels: [], fetchedModels: [],
    probing: true, probe: null, showPicker: false,
  })
  assert.match(probing, /<button[^>]*disabled[^>]*data-testid="channel-fetch-models"[^>]*>检查中…<\/button>/)
  assert.match(probing, /<button[^>]*disabled[^>]*data-testid="channel-test-connection"/)

  // #actions 槽覆盖右上按钮
  const customActions = await render(runtime, component, {
    defaultModel: '', models: [], suggestions: [], sessionModels: [], fetchedModels: [],
  }, { actions: () => h('button', { class: 'custom-actions' }, 'CUSTOM ACTIONS') })
  assert.match(customActions, /custom-actions/)
  assert.doesNotMatch(customActions, /channel-fetch-models/)

  // 空白表单：没有 probe / picker / chips 时不渲染多余空块
  const blank = await render(runtime, component, {
    defaultModel: '', models: [], suggestions: [], sessionModels: [], fetchedModels: [], showPicker: false,
  })
  assert.doesNotMatch(blank, /channel-probe-result/)
  assert.doesNotMatch(blank, /channel-model-picker/)
  assert.match(blank, /尚未添加模型/)
})

test('ChannelFieldModelSlots add, star-default and drag-reorder actions keep order and default semantics', () => {
  const filename = path.join(FIELD_DIR, 'ChannelFieldModelSlots.vue')
  const source = fs.readFileSync(filename, 'utf8')
  assert.match(source, /@keydown\.enter\.prevent="addModel"/)
  assert.match(source, /@click="addModel"/)
  assert.match(source, /agent\.modelAddEmpty/)
  assert.match(source, /agent\.modelAlreadyAdded/)
  assert.match(source, /agent\.modelAddUnsupported/)
  assert.match(source, /data-testid="channel-duplicate-set-default"/)
  assert.match(source, /draggable="true"/)

  const makeRef = value => ({ value })
  const runHandlers = ({ ordered = ['model-a', 'model-b'], effective = 'model-a', sessionIds = [], inputValue = '' } = {}) => {
    const newModel = makeRef(inputValue)
    const addFeedback = makeRef('')
    const duplicateModelId = makeRef('')
    const dragIndex = makeRef(-1)
    const dropTarget = makeRef({ index: -1, position: '' })
    const orderedModels = { value: [...ordered] }
    const effectiveDefault = { value: effective }
    const sessionModelIdSet = { value: new Set(sessionIds) }
    const props = { defaultModel: effective }
    const emitted = []
    const emit = (event, value) => emitted.push([event, value])
    const start = source.indexOf('function clearAddFeedback(')
    const end = source.indexOf('\nconst sessionModelIdSet', start)
    assert.ok(start >= 0 && end > start, 'model slots handlers slice not found')
    const fns = new Function(
      'newModel', 'addFeedback', 'duplicateModelId', 'dragIndex', 'dropTarget',
      'orderedModels', 'effectiveDefault', 'sessionModelIdSet', 'props', 'emit',
      'addChannelModel', 'reorderChannelModels',
      `${source.slice(start, end)}\nreturn { addModel, selectDefault, promoteDuplicateToDefault, onDragStart, onDragOver, onDrop }`,
    )(
      newModel, addFeedback, duplicateModelId, dragIndex, dropTarget,
      orderedModels, effectiveDefault, sessionModelIdSet, props, emit,
      channelFormModel.addChannelModel, channelFormModel.reorderChannelModels,
    )
    return { ...fns, newModel, addFeedback, duplicateModelId, dragIndex, dropTarget, emitted }
  }

  // 空输入：提示但不添加，输入内容不清空
  const emptyRun = runHandlers({ inputValue: '   ' })
  emptyRun.addModel()
  assert.equal(emptyRun.addFeedback.value, 'empty')
  assert.deepEqual(emptyRun.emitted, [])
  assert.equal(emptyRun.newModel.value, '   ')

  // 重复（非默认项）：提示已存在并记录 duplicateModelId，可直接一键设为默认
  const dupRun = runHandlers({ ordered: ['model-a', 'model-b'], effective: 'model-a', inputValue: 'model-b' })
  dupRun.addModel()
  assert.equal(dupRun.addFeedback.value, 'duplicate')
  assert.equal(dupRun.duplicateModelId.value, 'model-b')
  assert.deepEqual(dupRun.emitted, [])
  dupRun.promoteDuplicateToDefault()
  assert.deepEqual(dupRun.emitted, [['set-default', 'model-b'], ['update:defaultModel', 'model-b']])

  // 正常添加（空列表添加第 1 个自动成为默认）
  const firstAdd = runHandlers({ ordered: [], effective: '', inputValue: '  model-first  ' })
  firstAdd.addModel()
  assert.equal(firstAdd.addFeedback.value, '')
  assert.equal(firstAdd.newModel.value, '')
  assert.deepEqual(firstAdd.emitted, [['update:models', ['model-first']], ['update:defaultModel', 'model-first']])

  // 当前 CLI 会话不提供的型号：仍添加并保存，但给出明确“不支持”提示
  const unsupportedRun = runHandlers({
    ordered: ['gemini-4-carbon'],
    effective: 'gemini-4-carbon',
    sessionIds: ['gemini-4-carbon', 'gemini-4-neon'],
    inputValue: 'claude-sonnet-5-5',
  })
  unsupportedRun.addModel()
  assert.equal(unsupportedRun.addFeedback.value, 'unsupported')
  assert.deepEqual(unsupportedRun.emitted, [['update:models', ['gemini-4-carbon', 'claude-sonnet-5-5']]])

  // 点击非首项星标设为默认：仅发 set-default / update:defaultModel，绝不改动列表顺序
  const starRun = runHandlers({ ordered: ['m1', 'm2', 'm3'], effective: 'm1' })
  starRun.selectDefault('m2')
  assert.deepEqual(starRun.emitted, [['set-default', 'm2'], ['update:defaultModel', 'm2']])

  // 拖拽调序：把下标 2 拖到下标 0 之前，输出新顺序且不改默认模型
  const dragRun = runHandlers({ ordered: ['m1', 'm2', 'm3'], effective: 'm2' })
  dragRun.onDragStart(2, { dataTransfer: { effectAllowed: '', setData() {} } })
  dragRun.onDragOver(0, { currentTarget: { getBoundingClientRect: () => ({ left: 0, width: 100 }) }, clientX: 10, dataTransfer: { dropEffect: '' } })
  dragRun.onDrop(0)
  assert.deepEqual(dragRun.emitted, [
    ['update:models', ['m3', 'm1', 'm2']],
    ['reorder-models', ['m3', 'm1', 'm2']],
  ])
})

// ── ProviderChannelForm ───────────────────────────────────────────────────────────

test('ProviderChannelForm renders the unified field order, copy overrides, avatar letter and error row', async () => {
  const runtime = createRuntime()
  const component = loadComponent(runtime, path.join(COMPONENTS, 'ProviderChannelForm.vue'))
  for (const event of ['save', 'close']) assert.ok(component.emits.includes(event))

  // 编辑已存渠道：完整行带真实 Key → 输入框里是有值的 password（掩码），不再是空框 + 占位符/徽标。
  const html = await render(runtime, component, {
    visible: true,
    provider: { name: 'Alpha', note: 'note', model: 'model-a', models: ['model-a', 'model-b'], url: '', key: 'stored-secret-value' },
    isNew: false,
    hadApiKey: true,
    api: {},
  })
  // 弹窗头：字母圈头像 + 标题（copy 覆盖） + 关闭
  assert.match(html, /data-testid="channel-form"/)
  assert.match(html, /class="pf-avatar"[^>]*>A<\/div>/)
  assert.match(html, /class="pf-title"[^>]*>编辑渠道<\/span>/)
  assert.match(html, /class="pf-close"/)
  // 字段顺序：名称/备注 → API Key → 地址 → 模型（最后是 footer）
  const order = ['data-testid="channel-name"', 'data-testid="channel-api-key"', 'api-base-input', 'data-testid="channel-fetch-models"', 'data-testid="channel-enabled-models"', 'data-testid="channel-add-model"', 'class="pf-footer"']
  let at = -1
  for (const needle of order) {
    const next = html.indexOf(needle)
    assert.ok(next > at, `${needle} 应该出现在前一个字段之后`)
    at = next
  }
  assert.match(html, /编辑渠道/)
  assert.match(html, /名称/)
  assert.match(html, /备注/)
  assert.match(html, /API Key/)
  assert.match(html, /<input[^>]*type="password"/)
  assert.match(html, /<input[^>]*value="stored-secret-value"/)
  assert.doesNotMatch(html, /data-testid="channel-api-key-saved"/)
  assert.doesNotMatch(html, /已配置 API Key/)
  assert.match(html, /用于身份认证，支持官方 Key、第三方代理 Key 或自建 Key。/)
  assert.match(html, /申请 API Key →/)
  assert.match(html, /API 请求地址/)
  assert.match(html, /已启用模型/)
  assert.match(html, /data-model-id="model-a"[^>]*data-default="true"/)
  assert.match(html, /data-model-id="model-b"/)
  assert.match(html, /取消/)
  assert.match(html, /保存/)
  assert.doesNotMatch(html, /data-testid="channel-form-error"/)

  const fresh = await render(runtime, component, {
    visible: true, provider: {}, isNew: true, api: {},
  })
  assert.match(fresh, /新增渠道/)
  assert.match(fresh, /class="pf-avatar"[^>]*>\?<\/div>/)
  // 新增渠道没有已存 Key：空框 + 普通占位“请输入 API Key”，无徽标
  assert.doesNotMatch(fresh, /data-testid="channel-api-key-saved"/)
  assert.match(fresh, /placeholder="请输入 API Key"/)

  // getFull 取不到时的公开行回退：Key 为空，但仍保留“已存 Key”事实供校验/保存，不显示徽标。
  const fallback = await render(runtime, component, {
    visible: true, provider: { name: 'Alpha', key: '' }, isNew: false, hadApiKey: true, api: {},
  })
  assert.match(fallback, /placeholder="请输入 API Key"/)
  assert.doesNotMatch(fallback, /data-testid="channel-api-key-saved"/)
  assert.doesNotMatch(fallback, /已配置 API Key/)
  // copy 覆盖标题 / 字段标签 / 地址标签
  const customCopy = await render(runtime, component, {
    visible: true, provider: {}, isNew: true, api: {},
    copy: { addTitle: 'settings.editChannel', urlLabelKey: 'agent.cbBaseUrl', nameLabel: 'settings.remark' },
  })
  assert.match(customCopy, /编辑渠道/)
  assert.match(customCopy, /Base URL/)
  assert.match(customCopy, /class="cf-label"[\s\S]{0,40}备注/)
  // API 格式控件只在 apiFormats 非空时渲染
  const withFormats = await render(runtime, component, {
    visible: true, provider: { name: 'GLM', api: 'openai-responses' }, isNew: false, api: {},
    apiBaseType: 'codebuddy', apiFormats: ['openai-completions', 'openai-responses'],
  })
  assert.match(withFormats, /data-testid="channel-api-format"/)
  assert.match(withFormats, /API 格式/)
  assert.match(withFormats, /OpenAI Responses/)
  assert.match(withFormats, /openai-responses/)
  const noFormats = await render(runtime, component, { visible: true, provider: {}, isNew: true, api: {} })
  assert.doesNotMatch(noFormats, /data-testid="channel-api-format"/)
})

test('ProviderChannelForm supports before/after/extra/permissions slots and a full #fields override', async () => {
  const runtime = createRuntime()
  const component = loadComponent(runtime, path.join(COMPONENTS, 'ProviderChannelForm.vue'))
  const html = await render(runtime, component, {
    visible: true, provider: { name: 'Alpha' }, isNew: true, api: {},
  }, {
    'before-fields': () => h('div', { class: 'before-slot' }, 'BEFORE'),
    'fields-extra': props => h('div', { class: 'extra-slot' }, `EXTRA:${props.draft.name}`),
    permissions: props => h('div', { class: 'permissions-slot' }, `PERM:${props.draft.name}`),
    'after-fields': () => h('div', { class: 'after-slot' }, 'AFTER'),
    'model-advanced': () => h('div', { class: 'model-advanced-slot' }, 'ADVANCED'),
  })
  assert.match(html, /before-slot/)
  assert.match(html, /extra-slot[^>]*>EXTRA:Alpha/)
  assert.match(html, /permissions-slot[^>]*>PERM:Alpha/)
  assert.match(html, /after-slot/)
  assert.match(html, /model-advanced-slot/)
  const order = ['before-slot', 'channel-name', 'channel-fetch-models', 'model-advanced-slot', 'extra-slot', 'permissions-slot', 'after-slot']
  let at = -1
  for (const needle of order) {
    const next = html.indexOf(needle)
    assert.ok(next > at, `${needle} out of order`)
    at = next
  }

  const overridden = await render(runtime, component, {
    visible: true, provider: { name: 'Alpha' }, isNew: true, api: {},
  }, {
    fields: props => h('div', { class: 'full-fields-slot' }, `FIELDS:${props.draft.name}`),
  })
  assert.match(overridden, /full-fields-slot[^>]*>FIELDS:Alpha/)
  assert.doesNotMatch(overridden, /channel-name/)
  assert.doesNotMatch(overridden, /channel-fetch-models/)

  // 不可见时不渲染
  const hidden = await render(runtime, component, { visible: false, provider: {}, api: {} })
  assert.equal(hidden.trim(), '')
})

test('ProviderChannelForm #model-slots replaces the generic model block; callers without the slot keep the old DOM', async () => {
  const runtime = createRuntime()
  const component = loadComponent(runtime, path.join(COMPONENTS, 'ProviderChannelForm.vue'))
  const provider = { name: 'Alpha', model: 'model-a', models: ['model-a', 'model-b'], key: 'stored-secret-value' }

  const defaultHtml = await render(runtime, component, { visible: true, provider, isNew: false, hadApiKey: true, api: {} })
  assert.match(defaultHtml, /data-testid="channel-enabled-models"/)
  assert.match(defaultHtml, /data-testid="channel-enabled-model"/)
  assert.match(defaultHtml, /data-testid="channel-fetch-models"/)
  assert.match(defaultHtml, /data-testid="channel-test-connection"/)

  const html = await render(runtime, component, { visible: true, provider, isNew: false, hadApiKey: true, api: {} }, {
    'model-slots': slotProps => h('div', {
      class: 'custom-model-slots',
      'data-draft-name': slotProps.draft.name,
      'data-has-t': typeof slotProps.t,
      'data-has-fetch': typeof slotProps.fetchModels,
    }, `SLOTS:${slotProps.draft.name}:${slotProps.draft.key}`),
  })
  assert.match(html, /class="custom-model-slots"/)
  assert.match(html, /data-draft-name="Alpha"/)
  assert.match(html, /data-has-t="function"/)
  assert.match(html, /data-has-fetch="function"/)
  assert.match(html, /SLOTS:Alpha:stored-secret-value/)
  // 通用模型区块整体被替换；其他字段仍在。
  assert.doesNotMatch(html, /data-testid="channel-enabled-models"/)
  assert.doesNotMatch(html, /data-testid="channel-enabled-model"/)
  assert.doesNotMatch(html, /data-testid="channel-fetch-models"/)
  assert.doesNotMatch(html, /data-testid="channel-test-connection"/)
  assert.match(html, /data-testid="channel-name"/)
  assert.match(html, /data-testid="channel-api-key"/)
  assert.match(html, /class="pf-footer"/)

  const formSource = fs.readFileSync(path.join(COMPONENTS, 'ProviderChannelForm.vue'), 'utf8')
  assert.match(formSource, /<slot\s+name="model-slots"/)
  assert.match(formSource, /:fetch-models="fetchModels"/)
  const managerSource = fs.readFileSync(path.join(COMPONENTS, 'ProviderChannelsSettings.vue'), 'utf8')
  assert.match(managerSource, /<template v-if="\$slots\['model-slots'\]" #model-slots="slotProps">/)
  assert.match(managerSource, /<slot name="model-slots" v-bind="slotProps" \/>/)
})

test('ProviderChannelForm source wires validation, save payload and probe through adapter/field components', () => {
  const source = fs.readFileSync(path.join(COMPONENTS, 'ProviderChannelForm.vue'), 'utf8')
  // 校验失败显示错误行并 ElMessage.error，不关闭
  assert.match(source, /data-testid="channel-form-error"/)
  assert.match(source, /formError\.value = text/)
  assert.match(source, /ElMessage\.error\(text\)/)
  assert.match(source, /validateChannelDraft\(draft, ctx\)/)
  assert.match(source, /props\.adapter\.validate\(draft, ctx\)/)
  // 保存：buildChannelModels 按用户顺序写回 model/models 后交给 adapter.write / genericWrite
  assert.match(source, /buildChannelModels\(\{ model: draft\.model, models: draft\.models \|\| \[\] \}\)/)
  assert.match(source, /props\.adapter\.write/)
  assert.match(source, /genericWrite/)
  assert.match(source, /emit\('save', row\)/)
  // 保存按钮统一禁用态
  assert.match(source, /<button class="settings-btn primary" :disabled="saving" @click="onSave">/)
  // 所有字段组件都接了进来
  for (const name of ['ChannelFieldText', 'ChannelFieldSecret', 'ChannelFieldUrl', 'ChannelFieldSelect', 'ChannelFieldModelSlots']) {
    assert.match(source, new RegExp(`import ${name} from`))
  }
  // 旧的 kind 分支已移除：表单完全由 apiBaseType / adapter / copy / 插槽驱动
  assert.doesNotMatch(source, /=== 'antigravity'|=== 'codebuddy'|=== 'codex'|=== 'claude'/)
})
