import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'

import {
  createCliAgentPanelProfile,
  hasProfileIpc,
  resolveEffortOptions,
  resolveProfileIpc,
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
    runModes: [{ id: 'default', labelKey: 'agent.execMode' }],
    effort,
  })
}

test('WorkBuddy declares its real two run modes and static effort selector', () => {
  assert.deepEqual(codeBuddyPanelProfile.runModes.map(mode => mode.id), ['auto', 'readonly'])
  assert.equal(codeBuddyPanelProfile.defaultRunMode, 'auto')
  assert.equal(codeBuddyPanelProfile.effort.source, 'static')
  assert.equal(codeBuddyPanelProfile.effort.default, 'medium')
  assert.deepEqual(resolveEffortOptions(codeBuddyPanelProfile).map(option => option.id),
    ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
  // CLI 认这六档，但 API Key 渠道下到不了请求（migration-plan 附录 I.4）：声明一句说明的文案键，
  // 共用壳据此不列档位、禁用并说明；按型号配置落地后删掉这一行即可恢复。
  assert.equal(codeBuddyPanelProfile.effort.apiKeyModeNote, 'agent.effortDecidedByServer')
  assert.equal(resolveRunMode(codeBuddyPanelProfile, 'invalid').id, 'auto')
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
    runModes: [{ id: 'default' }, { id: 'accept-edits' }, { id: 'plan' }],
    defaultRunMode: 'default',
    getRunModeRuntime: ({ tab }) => ({ currentValue: tab._acpMode || '' }),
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

  activeTab.value.runMode = 'accept-edits'
  activeTab.value._acpMode = 'default'
  setRunMode('accept-edits')
  assert.deepEqual(calls.slice(-2).map(call => call[0]), ['mode', 'save'], 'selecting the persisted mode again reasserts it when the live ACP mode differs')
  assert.equal(calls.at(-2)[1].mode, 'accept-edits')
})

// ── 对称统一契约 §1：新增字段、缺省与校验 ──

function baseProfile(overrides = {}) {
  return {
    provider: 'stub',
    agentKey: 'stub',
    title: 'Stub Agent',
    sessionPrefix: 'stub-session-',
    runtimeField: '_stubRuntime',
    ipc: {},
    ...overrides,
  }
}

test('profile: runModes may be empty and new fields default to the legacy behavior', () => {
  const profile = createCliAgentPanelProfile(baseProfile())
  assert.deepEqual(profile.runModes, [])
  assert.equal(profile.defaultRunMode, '')
  assert.equal(profile.toolbar.runMode, false)
  assert.equal(profile.toolbar.effort, false)
  assert.equal(profile.toolbar.sessionOptions, false)
  assert.deepEqual(profile.entries, {})
  assert.deepEqual(profile.sessionControls, { titleKey: 'agent.sessionOptions', controls: [] })
  assert.deepEqual(profile.commands, { local: [], hidden: [], unsupported: [] })
  assert.deepEqual(profile.slashPopup, { visible: 'always', loading: false })
  assert.deepEqual(profile.modelPalette, { titleKey: 'agent.modelPaletteTitle', showThinking: false })
  assert.equal(profile.thinking, null)
  assert.equal(profile.taskSurface, null)
  assert.deepEqual(profile.statusBar, { modelDisplay: 'short', showDuration: true })
  assert.equal(profile.projectSettings, false)
  assert.equal(profile.projectSettingsHooks, null)
  assert.deepEqual(profile.planOverview, { enabled: false })
  assert.equal(profile.firstUseCheck, null)
  assert.equal(profile.avatarLetter, undefined)
  assert.deepEqual(profile.listPolicy, { onDeleteActive: 'none' })
  assert.deepEqual(profile.channelDefaults, { defaultAuthMode: 'apiKey', model: '', models: [] })
  assert.deepEqual(profile.channelAdapter, {})
  assert.equal(profile.keyApplyUrl, 'https://www.mindcraft.com.cn/#/apiKeys')
  assert.equal(profile.placeholderName, 'Stub Agent')
  assert.deepEqual(profile.settings.usageMethod, { enabled: false, defaultAuthMode: 'apiKey' })
  assert.deepEqual(profile.settings.accountLogin, { enabled: false })
  assert.deepEqual(profile.settings.options, { enabled: false })
  assert.equal(profile.settings.channelRepair, null)
  assert.equal(profile.capabilities.compact, false)
  assert.equal(profile.capabilities.sessionModel, false)
  assert.equal(profile.capabilities.topBar, false)
  assert.equal(profile.capabilities.sessionInstruction, false)
  assert.equal(profile.capabilities.thinking, false)
  assert.equal(profile.capabilities.images, true)
})

test('profile: runModes validation and automatic default/fallback rules', () => {
  const modes = [
    { id: 'ask', semantic: 'ask' },
    { id: 'auto', semantic: 'auto' },
  ]
  const profile = createCliAgentPanelProfile(baseProfile({ runModes: modes }))
  assert.equal(profile.defaultRunMode, 'auto')
  assert.deepEqual(profile.runModes.map(mode => mode.id), ['auto', 'ask'])
  assert.equal(profile.toolbar.runMode, true)
  assert.equal(createCliAgentPanelProfile(baseProfile({ runModes: modes, defaultRunMode: 'ask' })).defaultRunMode, 'auto')
  assert.equal(createCliAgentPanelProfile(baseProfile({ runModes: modes, defaultRunMode: 'missing' })).defaultRunMode, 'auto')
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ runModes: [], defaultRunMode: 'ask' })), /defaultRunMode must be empty/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ runModes: [{ id: 'ask' }] })), /shared semantic or labelKey/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ runModes: [modes[0], modes[0]] })), /Duplicate run mode/)
})

test('profile: toolbar derives from declarations and explicit booleans override', () => {
  const derived = createCliAgentPanelProfile(baseProfile({
    effort: { source: 'static', options: ['low', 'high'] },
    sessionControls: { controls: [{ id: 'c', kind: 'readonly', labelKey: 'agent.x', get: () => 'v' }] },
  }))
  assert.deepEqual(derived.toolbar, { runMode: false, effort: true, sessionOptions: true })
  const overridden = createCliAgentPanelProfile(baseProfile({
    runModes: [{ id: 'a', labelKey: 'agent.x' }],
    toolbar: { runMode: false, effort: false, sessionOptions: false },
  }))
  assert.deepEqual(overridden.toolbar, { runMode: false, effort: false, sessionOptions: false })
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ toolbar: { runMode: 'yes' } })), /toolbar\.runMode must be a boolean/)
})

test('profile: entries require apiPrefix and sessionInstruction needs its capability', () => {
  const profile = createCliAgentPanelProfile(baseProfile({
    capabilities: { sessionInstruction: true },
    entries: {
      plugins: { apiPrefix: 'plugins' },
      skills: { apiPrefix: 'skills', cwdFromActive: true },
      sessionInstruction: { showToggle: true },
    },
  }))
  assert.equal(profile.entries.plugins.apiPrefix, 'plugins')
  assert.equal(profile.entries.skills.cwdFromActive, true)
  assert.equal(profile.entries.sessionInstruction.showToggle, true)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ entries: { plugins: {} } })), /apiPrefix/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ entries: { sessionInstruction: { showToggle: true } } })), /entries\.sessionInstruction requires capabilities\.sessionInstruction/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ entries: { skills: { apiPrefix: 'skills', cwdFromActive: 'yes' } } })), /cwdFromActive/)
})

test('profile: sessionControls validate ids, kinds, get/set and select options', () => {
  const get = () => 'on'
  const set = () => {}
  const profile = createCliAgentPanelProfile(baseProfile({
    sessionControls: {
      controls: [
        { id: 'toggle', kind: 'toggle', labelKey: 'agent.networkAccess', get, set },
        { id: 'select', kind: 'select', labelKey: 'agent.fileAccess', get, set, options: [{ id: 'a', labelKey: 'settings.a', visible: () => true }] },
        { id: 'readonly', kind: 'readonly', labelKey: 'settings.permissionPolicy', hintKey: 'agent.permissionPolicyFromChannel', get },
      ],
    },
  }))
  assert.equal(profile.sessionControls.controls.length, 3)
  assert.equal(profile.sessionControls.titleKey, 'agent.sessionOptions')
  assert.throws(() => createCliAgentPanelProfile(baseProfile({
    sessionControls: { controls: [{ id: 'a', kind: 'toggle', labelKey: 'agent.x', get, set }, { id: 'a', kind: 'toggle', labelKey: 'agent.x', get, set }] },
  })), /Duplicate session control/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({
    sessionControls: { controls: [{ id: 'a', kind: 'weird', labelKey: 'agent.x', get }] },
  })), /Unknown session control kind/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({
    sessionControls: { controls: [{ id: 'a', kind: 'toggle', labelKey: 'agent.x', get }] },
  })), /requires set/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({
    sessionControls: { controls: [{ id: 'a', kind: 'select', labelKey: 'agent.x', get, set }] },
  })), /requires options/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({
    sessionControls: { controls: [{ id: 'a', kind: 'readonly', labelKey: 'agent.x' }] },
  })), /requires get/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({
    sessionControls: { controls: [{ id: 'a', kind: 'select', labelKey: 'agent.x', get, set, options: [{ id: 'a', labelKey: 'x', visible: true }] }] },
  })), /option\.visible must be a function/)
})

test('profile: commands validate local commands and normalize hidden/unsupported names', () => {
  const dispatch = () => null
  const profile = createCliAgentPanelProfile(baseProfile({
    commands: {
      local: [{ cmd: '/memory', descKey: 'slashCmd.memory' }],
      hidden: ['/clear', 'quit'],
      unsupported: ['/model:lite', { cmd: '/model:reasoning', messageKey: 'agent.commandUnsupported' }],
      dispatch,
    },
  }))
  assert.deepEqual(profile.commands.local.map(c => c.cmd), ['/memory'])
  assert.deepEqual(profile.commands.hidden, ['clear', 'quit'])
  assert.deepEqual(profile.commands.unsupported, [
    { cmd: 'model:lite' },
    { cmd: 'model:reasoning', messageKey: 'agent.commandUnsupported' },
  ])
  assert.equal(profile.commands.dispatch, dispatch)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ commands: { local: [{ cmd: 'memory' }] } })), /must start with/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ commands: { local: [{ cmd: '/a' }, { cmd: '/a' }] } })), /Duplicate local command/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ commands: { dispatch: 'nope' } })), /dispatch must be a function/)
})

test('profile: slashPopup, modelPalette and thinking declarations are validated', () => {
  const profile = createCliAgentPanelProfile(baseProfile({
    capabilities: { thinking: true },
    modelPalette: { showThinking: true, titleKey: 'agent.modelPaletteTitle' },
    thinking: { get: () => true, set: () => true },
    slashPopup: { loading: true },
  }))
  assert.equal(profile.slashPopup.loading, true)
  assert.equal(profile.modelPalette.showThinking, true)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ slashPopup: { visible: 'sometimes' } })), /Unknown slashPopup\.visible/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ slashPopup: { loading: 'yes' } })), /slashPopup\.loading must be a boolean/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ modelPalette: { showThinking: true } })), /showThinking must match capabilities\.thinking/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ capabilities: { thinking: true } })), /showThinking must match capabilities\.thinking/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ thinking: { get: () => true, set: () => true } })), /thinking requires capabilities\.thinking/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ capabilities: { thinking: true }, modelPalette: { showThinking: true }, thinking: { get: () => true } })), /get\(ctx\) and set/)
})

test('profile: taskSurface, statusBar, history, project hooks, planOverview and firstUseCheck', () => {
  const profile = createCliAgentPanelProfile(baseProfile({
    taskSurface: { getView: () => null, dismiss: () => {}, toggleCollapsed: () => {} },
    statusBar: { modelDisplay: 'claude-short', backgroundTaskCount: () => 2 },
    history: {
      formatTitle: session => session.name,
      deferred: { isDeferred: () => false, load: async () => {}, hintKey: 'agent.deferredHistoryHint' },
    },
    projectSettings: true,
    projectSettingsHooks: { add: async () => {}, remove: async () => {} },
    planOverview: { enabled: true, derive: () => null, dismiss: () => {} },
    firstUseCheck: { run: async () => {} },
    avatarLetter: '  az ',
    listPolicy: { onDeleteActive: 'activate-adjacent' },
  }))
  assert.equal(profile.taskSurface.tabKey, 'task')
  assert.equal(profile.taskSurface.labelKey, 'agent.topDockTabTask')
  assert.equal(profile.statusBar.modelDisplay, 'short')
  assert.equal(profile.statusBar.showDuration, true)
  assert.equal(typeof profile.history.formatTitle, 'function')
  assert.equal(typeof profile.history.deferred.load, 'function')
  assert.equal(profile.projectSettings, true)
  assert.equal(typeof profile.projectSettingsHooks.add, 'function')
  assert.equal(profile.planOverview.enabled, true)
  assert.equal(typeof profile.firstUseCheck.run, 'function')
  assert.equal(profile.avatarLetter, 'a')
  assert.equal(profile.listPolicy.onDeleteActive, 'activate-adjacent')
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ taskSurface: { dismiss: () => {} } })), /requires getView/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ statusBar: { modelDisplay: 'weird' } })), /Unknown statusBar\.modelDisplay/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ statusBar: { showModel: 'no' } })), /statusBar\.showModel must be a boolean/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ statusBar: { backgroundTaskCount: 2 } })), /backgroundTaskCount must be a function/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ history: { formatTitle: 'nope' } })), /history\.formatTitle must be a function/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ history: { deferred: { isDeferred: () => false } } })), /deferred requires load/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ projectSettingsHooks: { add: () => {} } })), /requires remove/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ planOverview: { enabled: 'yes' } })), /planOverview\.enabled must be a boolean/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ firstUseCheck: { run: true } })), /firstUseCheck requires run/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ listPolicy: { onDeleteActive: 'always' } })), /Unknown listPolicy\.onDeleteActive/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ avatarLetter: 7 })), /avatarLetter must be a string/)
})

test('profile: channelDefaults derives legacy channel defaults and normalizes models', () => {
  const legacy = createCliAgentPanelProfile(baseProfile({
    channel: { defaults: { model: 'm-default', models: ['m-other', 'm-default', 'm-other', ' '] } },
  }))
  assert.deepEqual(legacy.channelDefaults, { defaultAuthMode: 'apiKey', model: 'm-default', models: ['m-default', 'm-other'] })
  const explicit = createCliAgentPanelProfile(baseProfile({
    channel: { defaults: { model: 'legacy', models: ['legacy'] } },
    channelDefaults: { defaultAuthMode: 'account', model: 'm1', models: ['m1', 'm2', 'm1'] },
  }))
  assert.deepEqual(explicit.channelDefaults, { defaultAuthMode: 'account', model: 'm1', models: ['m1', 'm2'] })
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ channelDefaults: { defaultAuthMode: 'oauth' } })), /Unknown channelDefaults\.defaultAuthMode/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ channelDefaults: { models: 'm1' } })), /models must be an array/)
})

test('profile: channelAdapter, keyApplyUrl and settings sections are validated', () => {
  const adapter = { read: () => ({}), write: () => ({}), validate: () => null, clean: p => p, rowDetail: () => '' }
  const profile = createCliAgentPanelProfile(baseProfile({
    channelAdapter: adapter,
    keyApplyUrl: 'https://example.com/keys',
    settings: {
      usageMethod: { enabled: true, defaultAuthMode: 'account' },
      accountLogin: { enabled: true, ipc: { getStatus: 'a', start: 'b', cancel: 'c', onState: 'd' } },
      options: { enabled: true },
      channelRepair: { enabled: true, labelKey: 'settings.claudeRepairConfig', hintKey: 'settings.claudeRepairConfigHint' },
      environment: { cliName: 'X', ipc: {} },
    },
  }))
  assert.equal(profile.channelAdapter.read, adapter.read)
  assert.equal(profile.keyApplyUrl, 'https://example.com/keys')
  assert.equal(profile.settings.usageMethod.enabled, true)
  assert.equal(profile.settings.accountLogin.enabled, true)
  assert.equal(profile.settings.options.enabled, true)
  assert.equal(profile.settings.channelRepair.enabled, true)
  assert.equal(profile.settings.environment.showPathRow, true)
  assert.equal(profile.settings.environment.showNpm, true)
  assert.equal(profile.settings.environment.forceRefreshOnManual, true)

  assert.throws(() => createCliAgentPanelProfile(baseProfile({ channelAdapter: { read: 'x' } })), /channelAdapter\.read must be a function/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ keyApplyUrl: 'ftp://example.com' })), /http\(s\) URL/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ settings: { usageMethod: { defaultAuthMode: 'oauth' } } })), /Unknown settings\.usageMethod/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ settings: { accountLogin: { enabled: true, ipc: { getStatus: 'a', start: 'b', cancel: 'c' } } } })), /requires settings\.usageMethod\.enabled/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({
    settings: {
      usageMethod: { enabled: true },
      accountLogin: { enabled: true, ipc: { getStatus: 'a', start: 'b', cancel: 'c' } },
    },
  })), /accountLogin\.ipc\.onState/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ settings: { channelRepair: { enabled: true } } })), /labelKey is required/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ settings: { options: { enabled: 'yes' } } })), /options\.enabled must be a boolean/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ settings: { environment: { showNpm: 'yes' } } })), /showNpm must be a boolean/)
})

test('profile: existing provider profiles normalize without changing their effective legacy behavior', async () => {
  const { antigravityPanelProfile } = await import('../packages/agent/src/components/antigravity/panelProfile.mjs')
  assert.equal(antigravityPanelProfile.statusBar.modelDisplay, 'short')
  assert.equal(antigravityPanelProfile.statusBar.showModel, false)
  assert.deepEqual(antigravityPanelProfile.channelDefaults, {
    defaultAuthMode: 'apiKey',
    model: 'gemini-4-carbon',
    models: ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash'],
  })
  assert.equal(antigravityPanelProfile.toolbar.runMode, true)
  assert.equal(antigravityPanelProfile.toolbar.effort, true)
  assert.equal(antigravityPanelProfile.settings.environment.showPathRow, true)
  assert.equal(codeBuddyPanelProfile.statusBar.modelDisplay, 'short')
  assert.equal(codeBuddyPanelProfile.statusBar.showModel, false)
  assert.equal(codeBuddyPanelProfile.listPolicy.onDeleteActive, 'none')
  assert.equal(codeBuddyPanelProfile.avatarLetter, undefined)
})

test('profile.ipc accepts both bridge method names and direct adapter functions without mutating electronAPI', async () => {
  const queryAdapter = async payload => ({ accepted: true, echoed: payload })
  const profile = createCliAgentPanelProfile(baseProfile({
    ipc: {
      agentQuery: queryAdapter,
      agentAbort: 'stubAgentAbort',
      optionalUnset: undefined,
    },
  }))
  assert.equal(profile.ipc.agentQuery, queryAdapter)
  assert.equal(profile.ipc.agentAbort, 'stubAgentAbort')
  assert.equal('optionalUnset' in profile.ipc, false)
  assert.equal(hasProfileIpc(profile.ipc, 'agentQuery'), true)
  assert.equal(hasProfileIpc(profile.ipc, 'agentAbort'), true)
  assert.equal(hasProfileIpc(profile.ipc, 'missing'), false)

  const protoKeysBefore = Reflect.ownKeys(Object.prototype)
  const frozenApi = Object.freeze({
    stubAgentAbort: id => ({ aborted: id }),
  })
  assert.deepEqual(await resolveProfileIpc(profile.ipc, 'agentQuery', frozenApi)({ prompt: 'hi' }), {
    accepted: true,
    echoed: { prompt: 'hi' },
  })
  assert.deepEqual(resolveProfileIpc(profile.ipc, 'agentAbort', frozenApi)('s1'), { aborted: 's1' })
  assert.equal(resolveProfileIpc(profile.ipc, 'missing', frozenApi), undefined)
  assert.deepEqual(Reflect.ownKeys(Object.prototype), protoKeysBefore)

  assert.throws(() => createCliAgentPanelProfile(baseProfile({ ipc: [] })), /ipc must be an object/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ ipc: { agentQuery: 123 } })), /ipc\.agentQuery/)
  assert.throws(() => createCliAgentPanelProfile(baseProfile({ ipc: { agentAbort: '   ' } })), /ipc\.agentAbort/)
})
