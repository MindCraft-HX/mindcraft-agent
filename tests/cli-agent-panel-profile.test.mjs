import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'

import {
  createCliAgentPanelProfile,
  resolveEffortOptions,
  resolveRunMode,
  runModeQueryValue,
} from '../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs'
import { codeBuddyPanelProfile } from '../packages/agent/src/components/codeBuddy/panelProfile.mjs'

const require = createRequire(import.meta.url)
const { parse, compileScript } = require('vue/compiler-sfc')

function profileWith(effort) {
  return createCliAgentPanelProfile({
    provider: 'stub',
    agentKey: 'stub',
    sessionPrefix: 'stub-session-',
    runtimeField: '_stubRuntime',
    ipc: {},
    runModes: [{ id: 'default' }],
    effort,
  })
}

test('WorkBuddy declares its real two run modes and static effort selector', () => {
  assert.deepEqual(codeBuddyPanelProfile.runModes.map(mode => mode.id), ['readonly', 'auto'])
  assert.equal(codeBuddyPanelProfile.defaultRunMode, 'readonly')
  assert.equal(codeBuddyPanelProfile.effort.source, 'static')
  assert.equal(codeBuddyPanelProfile.effort.default, 'medium')
  assert.deepEqual(resolveEffortOptions(codeBuddyPanelProfile).map(option => option.id),
    ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
  // CLI 认这六档，但 API Key 渠道下到不了请求（migration-plan 附录 I.4）：声明一句说明的文案键，
  // 共用壳据此不列档位、禁用并说明；按型号配置落地后删掉这一行即可恢复。
  assert.equal(codeBuddyPanelProfile.effort.apiKeyModeNote, 'agent.effortDecidedByServer')
  assert.equal(resolveRunMode(codeBuddyPanelProfile, 'invalid').id, 'readonly')
  assert.equal(runModeQueryValue(codeBuddyPanelProfile, 'auto'), 'auto')
  assert.equal(codeBuddyPanelProfile.runtimeField, '_codebuddyRuntimeState')
})

test('static effort supports model-gated options without borrowing another provider list', () => {
  const profile = profileWith({
    source: 'static',
    options: ['low', 'medium', 'high', 'xhigh', { id: 'max', models: ['model-a'] }],
  })
  assert.deepEqual(resolveEffortOptions(profile, { model: 'model-a' }).map(option => option.id),
    ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(resolveEffortOptions(profile, { model: 'model-b' }).map(option => option.id),
    ['low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(resolveEffortOptions(profile).map(option => option.id),
    ['low', 'medium', 'high', 'xhigh'])
})

test('CLI-version effort gates extensions through provider capability evidence', () => {
  const profile = profileWith({
    source: 'cli-version',
    options: ['minimal', 'low', 'medium', 'high', 'xhigh'],
    gatedOptions: [{ id: 'max', minVersion: '0.1.0' }, { id: 'ultra', minVersion: '0.2.0' }],
  })
  assert.deepEqual(resolveEffortOptions(profile, { cliVersion: '0.1.0' }).map(option => option.id),
    ['minimal', 'low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(resolveEffortOptions(profile, {
    cliVersion: '0.2.0',
    supportsOption: (option, version) => option.minVersion <= version,
  }).map(option => option.id), ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
})

test('ACP runtime effort consumes runtime options and never guesses a fallback', () => {
  const profile = profileWith({
    source: 'acp-runtime',
    configOption: 'thought_level',
    modelsOption: 'availableModels',
  })
  assert.deepEqual(resolveEffortOptions(profile), [])
  assert.deepEqual(resolveEffortOptions(profile, { options: ['low', 'high'] }).map(option => option.id), ['low', 'high'])
})

test('invalid effort declarations fail instead of silently inheriting defaults', () => {
  assert.throws(() => profileWith({ source: 'none', options: ['high'] }), /must not declare options/)
  assert.throws(() => profileWith({ source: 'acp-runtime' }), /configOption and modelsOption/)
  // apiKeyModeNote 只对静态档位有意义：运行时档位是真的，source=none 根本不渲染控件。
  assert.throws(() => profileWith({ source: 'none', apiKeyModeNote: 'agent.x' }), /apiKeyModeNote requires source=static/)
  assert.throws(() => profileWith({ source: 'static', options: ['low'], apiKeyModeNote: ' ' }), /apiKeyModeNote requires source=static/)
  assert.throws(() => profileWith({
    source: 'acp-runtime', configOption: 'thought_level', modelsOption: 'availableModels', apiKeyModeNote: 'agent.x',
  }), /apiKeyModeNote requires source=static/)
})

test('shared shell compiles and contains no provider IPC, brand or session-prefix literal', () => {
  const filename = 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'
  const source = fs.readFileSync(filename, 'utf8')
  const { descriptor, errors } = parse(source, { filename })
  assert.deepEqual(errors, [])
  assert.ok(compileScript(descriptor, { id: 'cli-agent-panel-shell-test' }))
  assert.doesNotMatch(source, /codebuddy-session-|agent\.codebuddy|CodeBuddy|WorkBuddy/)
  assert.match(source, /profile\.runModes/)
  assert.match(source, /resolveEffortOptions/)
  assert.match(source, /profile\.composables/)
})

test('WorkBuddy adapters call parameterized factories while deprecated aliases remain exported', async () => {
  const tabs = fs.readFileSync('packages/agent/src/components/codeBuddy/composables/useCodebuddyTabs.js', 'utf8')
  const history = fs.readFileSync('packages/agent/src/components/codeBuddy/composables/useCodebuddyHistory.js', 'utf8')
  assert.match(tabs, /createTabAdapter\(\{/)
  assert.match(history, /createHistoryAdapter\(\{/)
  assert.doesNotMatch(tabs, /createCodebuddyTabAdapter\(/)
  assert.doesNotMatch(history, /createCodebuddyHistoryAdapter\(/)
  const adapters = await import('../packages/agent/src/components/agentCommon/composables/tabProviderAdapter.mjs')
  const historyAdapters = await import('../packages/agent/src/components/agentCommon/composables/historyProviderAdapter.mjs')
  assert.equal(typeof adapters.createCodebuddyTabAdapter, 'function')
  assert.equal(typeof historyAdapters.createCodebuddyHistoryAdapter, 'function')
})

test('runtime mode and effort hooks receive the selected tab and profile IPC invoker', () => {
  const source = fs.readFileSync('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', 'utf8')
  const extract = name => {
    const start = source.indexOf(`function ${name}(`)
    const end = source.indexOf('\n}', start)
    assert.ok(start >= 0 && end > start)
    return source.slice(start, end + 2)
  }
  const calls = []
  const profile = {
    runModes: [{ id: 'default' }, { id: 'plan' }],
    defaultRunMode: 'default',
    onRunModeChange: event => calls.push(['mode', event]),
    onEffortChange: event => calls.push(['effort', event]),
  }
  const activeTab = { value: { runMode: 'default', effort: null } }
  const availableEffortOptions = { value: [{ id: 'high' }] }
  const invoke = (...args) => args
  const saveHistory = () => calls.push(['save'])
  const { setRunMode, setEffort } = new Function(
    'profile', 'activeTab', 'availableEffortOptions', 'saveHistory', 'resolveRunMode', 'invoke',
    `${extract('setRunMode')}\n${extract('setEffort')}\nreturn { setRunMode, setEffort }`,
  )(profile, activeTab, availableEffortOptions, saveHistory, resolveRunMode, invoke)

  setRunMode('plan')
  setEffort('high')
  assert.equal(activeTab.value.runMode, 'plan')
  assert.equal(activeTab.value.effort, 'high')
  assert.deepEqual(calls.map(call => call[0]), ['mode', 'save', 'effort', 'save'])
  assert.equal(calls[0][1].mode, 'plan')
  assert.equal(calls[0][1].tab, activeTab.value)
  assert.equal(calls[0][1].invoke, invoke)
  assert.equal(calls[2][1].effort, 'high')
  assert.equal(calls[2][1].tab, activeTab.value)
})
