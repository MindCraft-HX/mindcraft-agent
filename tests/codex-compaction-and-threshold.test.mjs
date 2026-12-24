import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { h, ref } from 'vue'

import {
  isCodexNonFatalAdvisoryText,
  useCodexAgentStream,
} from '../packages/agent/src/components/codeX/composables/useCodexAgentStream.js'
import { parseApiError } from '../packages/agent/src/components/agentCommon/utils/apiErrorParser.mjs'
import { buildWorkbenchDisplayBlocks } from '../packages/agent/src/components/agentCommon/utils/toolWorkbenchModel.mjs'
import {
  CODEX_AUTO_COMPACT_MAX,
  CODEX_AUTO_COMPACT_MIN,
  normalizeCodexAutoCompactWindow,
} from '../packages/agent/src/components/codeX/utils/providerToml.mjs'
import * as providerToml from '../packages/agent/src/components/codeX/utils/providerToml.mjs'
import {
  checkTemplate,
  loadLocales,
  read,
  renderComponent,
  textOf,
  translateWith,
} from './helpers/sfc-ssr.mjs'

const require = createRequire(import.meta.url)
const ADVISORY = 'Heads up: Long threads and multiple compactions can cause the model to be less accurate. Start a new thread when possible to keep threads small and targeted.'

globalThis.requestIdleCallback = globalThis.requestIdleCallback || ((callback) => setTimeout(() => callback({
  didTimeout: false,
  timeRemaining: () => 0,
}), 0))
globalThis.window = globalThis.window || { electronAPI: {} }

function createStreamHarness() {
  let id = 0
  const tab = {
    id: 'chat-1',
    sessionId: 'session-1',
    cwd: 'D:/repo',
    messages: [],
    thinking: false,
    currentAssistantId: null,
  }
  const tabs = ref([tab])
  const projects = ref([{ id: 'project-1', chats: [tab] }])
  const nextMsgId = () => `message-${++id}`
  const stream = useCodexAgentStream({
    tabs,
    projects,
    getActiveProjectId: () => 'project-1',
    getActiveChatId: () => tab.id,
    isPanelActive: ref(true),
    onBackgroundTaskDone: () => {},
    scrollBottom: () => {},
    saveHistory: () => {},
    nextMsgId,
    isWriteTool: () => false,
    isEditTool: () => false,
    isBashTool: name => ['shell', 'bash'].includes(String(name || '').toLowerCase()),
    isReadTool: () => false,
    inferToolFailureFromText: () => false,
    createToolMessage: props => ({ id: nextMsgId(), role: 'tool', ...props }),
    onNewMessage: () => {},
    trimMessages: () => {},
  })
  return { tab, stream }
}

function sendItem(stream, item) {
  stream.onAgentMessage({
    sessionId: 'session-1',
    msg: { type: 'item.completed', item },
  })
}

test('Codex Heads up 只豁免非错误建议，真实 HTTP/API/权限错误不被误吞', () => {
  assert.equal(isCodexNonFatalAdvisoryText(ADVISORY), true)
  assert.equal(isCodexNonFatalAdvisoryText('heads up:  Long threads and multiple compactions need attention.'), true)
  assert.equal(isCodexNonFatalAdvisoryText('Heads up: HTTP 401 Unauthorized'), false)
  assert.equal(isCodexNonFatalAdvisoryText('Heads up: 401'), false)
  assert.equal(isCodexNonFatalAdvisoryText('Heads up: API Error: 500 Internal Server Error'), false)
  assert.equal(isCodexNonFatalAdvisoryText('Heads up: Permission Error'), false)
  assert.equal(isCodexNonFatalAdvisoryText('401 Unauthorized'), false)
  assert.equal(isCodexNonFatalAdvisoryText('Rate limit exceeded'), false)

  assert.equal(parseApiError({ role: 'tool', toolName: 'error', text: ADVISORY }, { explicitError: true }), null)
  assert.equal(parseApiError({ type: 'error', message: ADVISORY }), null)
  assert.ok(parseApiError({ role: 'tool', toolName: 'error', text: '401 Unauthorized' }, { explicitError: true }))
  assert.ok(parseApiError({ role: 'tool', toolName: 'error', text: 'Rate limit exceeded' }, { explicitError: true }))
})

test('item.completed 的 Heads up 转为轻量压缩提示并去重，绝不生成 error 工具卡', () => {
  const { tab, stream } = createStreamHarness()
  sendItem(stream, { id: 'item-advisory-1', type: 'error', message: ADVISORY })
  sendItem(stream, { id: 'item-advisory-2', type: 'error', message: ADVISORY })

  assert.equal(tab.messages.length, 1)
  assert.equal(tab.messages[0].role, 'system')
  assert.equal(tab.messages[0]._isCompactAdvisory, true)
  assert.equal(tab.messages[0]._isCompact, true)
  assert.equal(tab.messages[0].compactSummary, ADVISORY)
  assert.equal(tab.messages.some(message => message.toolName === 'error'), false)
  assert.equal(parseApiError(tab.messages[0]), null)
})

test('已有压缩记录时 Heads up 合并为摘要附注，真实错误仍独立报错', () => {
  const { tab, stream } = createStreamHarness()
  tab.messages.push({
    id: 'compact-1',
    role: 'system',
    text: '上下文已压缩 198k → 42k tokens',
    compactTitle: '上下文已压缩 198k → 42k tokens',
    compactSummary: '保留现有任务状态。',
    _isCompact: true,
  })

  sendItem(stream, { id: 'advisory', type: 'error', message: ADVISORY })
  sendItem(stream, { id: 'auth', type: 'error', message: '401 Unauthorized' })
  sendItem(stream, { id: 'rate', type: 'error', message: 'Rate limit exceeded' })

  assert.equal(tab.messages.length, 3)
  assert.equal(tab.messages[0]._isCompactAdvisory, true)
  assert.equal(tab.messages[0].compactAdvisory, ADVISORY)
  assert.match(tab.messages[0].compactSummary, /保留现有任务状态/)
  assert.match(tab.messages[0].compactSummary, /Long threads and multiple compactions/)
  const errors = tab.messages.filter(message => message.toolName === 'error')
  assert.deepEqual(errors.map(message => message.text), ['401 Unauthorized', 'Rate limit exceeded'])
  assert.deepEqual(errors.map(message => message.status), ['error', 'error'])
})

test('自动压缩边界不腰斩连续工具工作台，压缩记录紧随其后且原数组不变', () => {
  const read = { id: 'read-1', role: 'tool', toolName: 'Read', status: 'done', filePath: 'src/a.js' }
  const compact = {
    id: 'compact-1',
    role: 'system',
    text: '上下文已压缩 198k → 42k tokens',
    compactTitle: '上下文已压缩 198k → 42k tokens',
    _isCompact: true,
  }
  const bash = { id: 'bash-2', role: 'tool', toolName: 'Bash', status: 'done', bashCmd: 'npm test' }
  const edit = { id: 'edit-3', role: 'tool', toolName: 'Edit', status: 'done', filePath: 'src/a.js' }
  const messages = [read, compact, bash, edit]

  const blocks = buildWorkbenchDisplayBlocks(messages)
  assert.deepEqual(blocks.map(block => block.kind), ['workbench', 'single'])
  assert.deepEqual(blocks[0].steps.map(step => step.id), ['read-1', 'bash-2', 'edit-3'])
  assert.deepEqual(blocks[0].messageIds, ['read-1', 'bash-2', 'edit-3'])
  assert.equal(blocks[1].msg, compact)
  assert.deepEqual(messages, [read, compact, bash, edit])

  const realError = { id: 'error-4', role: 'tool', toolName: 'error', status: 'error', text: 'HTTP 500' }
  const errorBlocks = buildWorkbenchDisplayBlocks([read, compact, bash, realError, edit])
  assert.deepEqual(errorBlocks.map(block => block.kind), ['workbench', 'single', 'single', 'workbench'])
  assert.deepEqual(errorBlocks[0].steps.map(step => step.id), ['read-1', 'bash-2'])
  assert.equal(errorBlocks[1].msg, compact)
  assert.equal(errorBlocks[2].msg, realError)
})

test('CODEX_CHANNELS 派生自动压缩桥接并使用正确通道与参数', async () => {
  const {
    CODEX_CHANNELS,
    getChannelGroups,
  } = require('../packages/agent/shared/ipcChannels.js')
  assert.equal(CODEX_CHANNELS.GET_AUTO_COMPACT_WINDOW, 'codex-get-auto-compact-window')
  assert.equal(CODEX_CHANNELS.SET_AUTO_COMPACT_WINDOW, 'codex-set-auto-compact-window')

  const codexGroup = getChannelGroups().find(group => group.id === 'codex')
  const declarations = codexGroup.bridges.filter(bridge => bridge.channel.includes('AUTO_COMPACT_WINDOW'))
  assert.deepEqual(declarations.map(bridge => bridge.api).sort(), [
    'codexGetAutoCompactWindow',
    'codexSetAutoCompactWindow',
  ])

  const calls = []
  const ipcRenderer = {
    invoke: (...args) => { calls.push(['invoke', ...args]); return Promise.resolve({ ok: true }) },
    send: () => {},
    sendSync: () => {},
    on: () => {},
    removeListener: () => {},
    removeAllListeners: () => {},
  }
  const { createAgentBridge } = require('../packages/agent/preload/index.js')
  const bridge = createAgentBridge(ipcRenderer)
  await bridge.codexGetAutoCompactWindow()
  await bridge.codexSetAutoCompactWindow(96000)
  assert.deepEqual(calls, [
    ['invoke', 'codex-get-auto-compact-window'],
    ['invoke', 'codex-set-auto-compact-window', 96000],
  ])
})

const confStores = new Map()
class MemoryConf {
  constructor({ name }) {
    if (!confStores.has(name)) confStores.set(name, new Map())
    this.values = confStores.get(name)
  }

  get(key, fallback) {
    return this.values.has(key) ? this.values.get(key) : fallback
  }

  set(key, value) {
    this.values.set(key, value)
  }

  delete(key) {
    this.values.delete(key)
  }
}

const confModulePath = require.resolve('electron-conf')
require.cache[confModulePath] = {
  id: confModulePath,
  filename: confModulePath,
  loaded: true,
  exports: { Conf: MemoryConf },
  children: [],
  parent: null,
  path: confModulePath,
  isPreloading: false,
}

const { registerConfigIpc } = require('../packages/agent/electron/codex/configIpc.js')
const { __test__: codexAgentTest } = require('../packages/agent/electron/codexAgent.js')
const { serializeConfigOverrides } = require('../packages/agent/electron/codex/cliTransport.js')
const { CODEX_CHANNELS } = require('../packages/agent/shared/ipcChannels.js')

test('自动压缩阈值归一化、IPC 读取/保存/重置、TOML 参考与范围校验', async () => {
  assert.equal(CODEX_AUTO_COMPACT_MIN, 32000)
  assert.equal(CODEX_AUTO_COMPACT_MAX, 1048576)
  for (const value of ['', null, undefined, 0, '0', -1, 1.5, 'invalid']) {
    assert.equal(normalizeCodexAutoCompactWindow(value), 0)
  }
  assert.equal(normalizeCodexAutoCompactWindow('96000'), 96000)

  const conf = new MemoryConf({ name: 'mindcraft-codex' })
  conf.set('runtime', { contextWindow: 200000, keepMarker: 'preserved' })
  const handlers = new Map()
  const ipcMain = {
    handle(channel, handler) {
      assert.equal(handlers.has(channel), false, `重复注册 ${channel}`)
      handlers.set(channel, handler)
    },
  }
  registerConfigIpc(ipcMain, {
    readRuntimeConfig: () => ({ contextWindow: 200000, model: 'gpt-test' }),
    codexConfigDir: 'D:/not-written/.codex',
    configTomlFile: 'D:/not-written/.codex/config.toml',
    readSandboxMode: () => 'read-only',
    CODEX_SANDBOX_MODES: ['read-only', 'danger-full-access'],
    findLegacyUserData: () => '',
    normalizeCodexReasoningEffort: value => value || '',
    userDataDir: 'D:/not-written/userData',
    readProviders: async () => ({ providers: [], activeIdx: -1 }),
    writeProviders: async () => {},
    readCodexConfigTomlRaw: () => 'model_auto_compact_token_limit = 64000\n',
  })

  const getValue = handlers.get(CODEX_CHANNELS.GET_AUTO_COMPACT_WINDOW)
  const setValue = handlers.get(CODEX_CHANNELS.SET_AUTO_COMPACT_WINDOW)
  assert.equal(typeof getValue, 'function')
  assert.equal(typeof setValue, 'function')
  assert.deepEqual(await getValue(), { saved: 0, effective: 64000 })

  for (const value of [-1, 1.5, 'invalid', CODEX_AUTO_COMPACT_MIN - 1, CODEX_AUTO_COMPACT_MAX + 1]) {
    assert.deepEqual(await setValue(null, value), { ok: false, error: 'range' })
  }
  assert.deepEqual(await setValue(null, '96000'), { ok: true })
  assert.deepEqual(await getValue(), { saved: 96000, effective: 96000 })
  assert.equal(conf.get('runtime').keepMarker, 'preserved')
  assert.equal(conf.get('runtime').contextWindow, 200000)

  assert.deepEqual(await setValue(null, 0), { ok: true })
  assert.equal(Object.hasOwn(conf.get('runtime'), 'autoCompactWindow'), false)
  assert.deepEqual(await getValue(), { saved: 0, effective: 64000 })
  assert.deepEqual(await setValue(null, ''), { ok: true })
})

test('主进程优先 MindCraft 阈值并注入 CLI，自动夹紧到 model_context_window', () => {
  assert.equal(codexAgentTest.readCodexAutoCompactWindowPreference({
    runtime: { autoCompactWindow: 96000 },
    toml: { model_auto_compact_token_limit: 64000 },
  }), 96000)
  assert.equal(codexAgentTest.readCodexAutoCompactWindowPreference({
    runtime: { autoCompactWindow: 0 },
    toml: { model_auto_compact_token_limit: 64000 },
  }), 64000)
  assert.equal(codexAgentTest.resolveCodexAutoCompactTokenLimit(256000, 200000), 200000)
  assert.equal(codexAgentTest.resolveCodexAutoCompactTokenLimit(96000, 200000), 96000)
  assert.equal(codexAgentTest.resolveCodexAutoCompactTokenLimit(96000, 0), 96000)
  assert.equal(codexAgentTest.resolveCodexAutoCompactTokenLimit(0, 200000), 0)
  assert.equal(codexAgentTest.resolveCodexAutoCompactTokenLimit(1000, 200000), 0)

  const config = codexAgentTest.buildCodexModelConfig(
    { model_provider: 'mindcraft_active' },
    200000,
    256000,
  )
  assert.deepEqual(config, {
    model_provider: 'mindcraft_active',
    model_context_window: 200000,
    model_auto_compact_token_limit: 200000,
  })
  assert.ok(serializeConfigOverrides(config).includes('model_auto_compact_token_limit=200000'))
  assert.equal(Object.hasOwn(codexAgentTest.buildCodexModelConfig({}, 200000, 0), 'model_auto_compact_token_limit'), false)

  assert.equal(codexAgentTest.isCodexNonFatalAdvisoryText(ADVISORY), true)
  assert.equal(codexAgentTest.buildToolMessageFromItem({ id: 'advisory', type: 'error', message: ADVISORY }), null)
  assert.equal(codexAgentTest.buildToolMessageFromItem({ id: 'real', type: 'error', message: '401 Unauthorized' }).toolName, 'error')
})

function loadSettingsSfc(relative, id, modules) {
  const { parse, compileScript } = require('vue/compiler-sfc')
  const { descriptor, errors } = parse(read(relative), { filename: relative })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id, inlineTemplate: true })
  let code = script.content.replace(
    /import\s*\{([\s\S]*?)\}\s*from\s*["']([^"']+)["'];?/g,
    (_, names, specifier) => {
      const bindings = names.replace(/\s+as\s+/g, ': ').replace(/\s+/g, ' ').trim()
      const target = Object.hasOwn(modules, specifier) ? `__modules[${JSON.stringify(specifier)}]` : `require(${JSON.stringify(specifier)})`
      return `const { ${bindings} } = ${target};`
    },
  )
  code = code.replace(
    /import\s+([A-Za-z_$][\w$]*)\s+from\s*["']([^"']+)["'];?/g,
    (_, name, specifier) => {
      const target = Object.hasOwn(modules, specifier) ? `__modules[${JSON.stringify(specifier)}]` : `require(${JSON.stringify(specifier)})`
      return `const ${name} = ${target};`
    },
  ).replace(/export default/, 'module.exports =')
  const module = { exports: {} }
  new Function('require', 'module', '__modules', `${code}\nreturn module.exports;`)(require, module, modules)
  return module.exports
}

test('Codex APISetting 自动压缩设置行 SFC 编译并正常渲染', async () => {
  const relative = 'packages/agent/src/components/codeX/components/APISetting.vue'
  checkTemplate(relative, 'codex-compaction-threshold-test')

  const locales = loadLocales()
  const t = translateWith(locales, 'zh')
  const Empty = { render: () => null }
  const Slot = {
    render() { return h('section', this.$slots.default?.()) },
  }
  const store = {
    sandboxLevels: [],
    sandboxMode: 'read-only',
    defaultNetworkAccess: true,
    defaultWebSearch: 'cached',
    webSearchOptions: [],
    loadSandboxMode: () => {},
    loadDefaultNetworkAccess: () => {},
    loadDefaultWebSearch: () => {},
  }
  const component = loadSettingsSfc(relative, 'codex-compaction-threshold-render-test', {
    'vue-i18n': { useI18n: () => ({ t }) },
    'element-plus': { ElMessage: { success: () => {}, warning: () => {}, error: () => {} } },
    '../../agentCommon/components/ConfirmDialog.vue': Empty,
    '../../agentCommon/components/SettingsPageShell.vue': Slot,
    '../../agentCommon/components/SettingsOptionsSection.vue': Slot,
    '../../agentCommon/components/CliEnvironmentSetting.vue': Empty,
    '../../agentCommon/components/ProviderChannelsSettings.vue': Empty,
    './CodexChannelFields.vue': Empty,
    '../../../stores/codexConfig.js': { useCodexConfigStore: () => store },
    '../panelProfile.mjs': {
      codexPanelProfile: {
        settings: { environment: {}, channelRepair: {}, options: { enabled: true } },
        listPolicy: {},
        channelDefaults: {},
        channel: { apiFormats: [] },
        keyApplyUrl: '',
      },
    },
    '../utils/channelAdapter.mjs': { codexChannelAdapter: {} },
    '../utils/providerToml.mjs': providerToml,
  })

  const html = await renderComponent(component, { embedded: true }, { locales })
  assert.match(html, /data-testid="codex-auto-compact-setting"/)
  assert.match(html, /type="number"/)
  assert.match(html, /min="32000"/)
  assert.match(html, /max="1048576"/)
  assert.match(html, new RegExp(t('settings.defaultSdk')))
  const text = textOf(html)
  assert.match(text, new RegExp(t('settings.autoCompact')))
  assert.match(text, new RegExp(t('common.save')))
  assert.match(text, new RegExp(t('settings.reset')))
})
