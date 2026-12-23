import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { reactive, ref } from 'vue'

import { codexPanelProfile } from '../packages/agent/src/components/codeX/panelProfile.mjs'
import { resolveEffortOptions } from '../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs'
import {
  buildCodexShellProfile,
  codexShellIpc,
  disposeCodexShellAdapters,
} from '../packages/agent/src/components/codeX/shellAdapters.mjs'
import { bindCodexRuntime, codexRuntime } from '../packages/agent/src/components/codeX/utils/codexPanelRuntime.mjs'
import {
  codexChannelAdapter,
  readCodexChannelProvider,
  writeCodexChannelProvider,
  validateCodexChannelDraft,
} from '../packages/agent/src/components/codeX/utils/channelAdapter.mjs'
import { INIT_PROMPT, REVIEW_PROMPT_UNCOMMITTED } from '../packages/agent/src/components/codeX/utils/codexPrompts.mjs'
import { effortLabelKey } from '../packages/agent/src/components/agentCommon/utils/modelDisplay.mjs'

const read = relative => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8')

test('Codex panel profile declares the shared-shell contract fields', () => {
  const p = codexPanelProfile
  assert.equal(p.provider, 'codex')
  assert.equal(p.agentKey, 'codex')
  assert.equal(p.sessionPrefix, 'codex-session-')
  assert.deepEqual(p.runModes.map(mode => mode.id), ['danger-full-access', 'read-only'])
  assert.deepEqual(p.runModes.map(mode => mode.semantic), ['auto', 'readOnly'])
  assert.equal(p.defaultRunMode, 'danger-full-access')
  assert.deepEqual(p.toolbar, { runMode: true, effort: true, sessionOptions: true })
  assert.equal(p.capabilities.images, true)
  assert.equal(p.capabilities.topBar, true)
  assert.equal(p.capabilities.sessionInstruction, true)
  assert.equal(p.capabilities.thinking, false)
  assert.equal(p.capabilities.compact, false)
  assert.equal(p.capabilities.sessionModel, false)
  assert.equal(p.capabilities.orchestration, true)
  assert.equal(p.capabilities.git, true)
  assert.deepEqual(p.entries, {
    plugins: { apiPrefix: 'codexPlugins' },
    skills: { apiPrefix: 'codexSkills', cwdFromActive: true },
    sessionInstruction: { showToggle: true },
  })
  assert.deepEqual(p.slashPopup, { visible: 'always', loading: true })
  assert.equal(p.projectSettings, true)
  assert.equal(typeof p.projectSettingsHooks.add, 'function')
  assert.equal(typeof p.projectSettingsHooks.remove, 'function')
  assert.equal(p.planOverview.enabled, false)
  assert.equal(p.taskSurface.tabKey, 'task')
  assert.equal(typeof p.taskSurface.getView, 'function')
  assert.equal(p.statusBar.modelDisplay, 'short')
  assert.equal(p.statusBar.showModel, false)
  assert.deepEqual(p.listPolicy, { onDeleteActive: 'activate-adjacent' })
  assert.deepEqual(p.channelDefaults, { defaultAuthMode: 'apiKey', model: '', models: [] })
  assert.deepEqual(p.channel.apiFormats, ['responses', 'chat'])
  assert.equal(p.keyApplyUrl, 'https://www.mindcraft.com.cn/#/apiKeys')
  assert.equal(p.avatarLetter, undefined)
  assert.equal(p.settings.options.enabled, true)
  assert.equal(p.settings.channelRepair.enabled, true)
  assert.equal(p.settings.channelRepair.labelKey, 'settings.codexRepairConfig')
  assert.equal(p.settings.environment.resultKey, 'codex')
  assert.equal(p.settings.environment.showPathRow, true)
  assert.equal(p.settings.environment.showNpm, true)
  assert.equal(p.settings.environment.forceRefreshOnManual, true)
  assert.equal(p.settings.environment.ipc.installCli, 'codexInstallCodex')
  assert.equal(p.settings.usageMethod.enabled, false)
  assert.equal(p.settings.accountLogin.enabled, false)
  assert.equal(p.channelAdapter.read, codexChannelAdapter.read)
  assert.equal(p.channelAdapter.write, codexChannelAdapter.write)
  assert.equal(p.channelAdapter.validate, codexChannelAdapter.validate)
  assert.equal(p.channelAdapter.cleanProvider, codexChannelAdapter.cleanProvider)
  assert.equal(typeof p.commands.dispatch, 'function')
})

test('Codex shell wrapper profile exposes the same run-mode control and payload field', () => {
  const shellProfile = buildCodexShellProfile(codexPanelProfile)
  assert.equal(shellProfile.toolbar.runMode, true)
  assert.deepEqual(shellProfile.runModes.map(mode => mode.id), ['danger-full-access', 'read-only'])
  assert.equal(shellProfile.defaultRunMode, 'danger-full-access')
  assert.equal(shellProfile.query.runModeField, 'sandboxMode')
  assert.equal(shellProfile.commands, codexPanelProfile.commands)
})

test('Codex session controls keep network and web search while run mode owns sandbox selection', () => {
  const controls = Object.fromEntries(codexPanelProfile.sessionControls.controls.map(c => [c.id, c]))
  assert.deepEqual(Object.keys(controls), ['networkAccess', 'webSearchMode'])
  const ctx = { tab: {}, defaults: { defaultNetworkAccess: false, defaultSandboxMode: 'read-only', defaultWebSearch: 'cached' } }
  assert.equal(controls.networkAccess.kind, 'toggle')
  assert.equal(controls.networkAccess.get(ctx), false)
  assert.equal(controls.webSearchMode.get(ctx), 'cached')

  controls.networkAccess.set(ctx, true)
  assert.equal(ctx.tab.networkAccessEnabled, true)
  assert.equal(controls.networkAccess.get(ctx), true)

  codexPanelProfile.onRunModeChange({ tab: ctx.tab, mode: 'read-only' })
  assert.equal(ctx.tab.runMode, 'read-only')
  assert.equal(ctx.tab.sandboxMode, 'read-only')
  codexPanelProfile.onRunModeChange({ tab: ctx.tab, mode: 'danger-full-access' })
  assert.equal(ctx.tab.runMode, 'danger-full-access')
  assert.equal(ctx.tab.sandboxMode, 'danger-full-access')
  codexPanelProfile.onRunModeChange({ tab: ctx.tab, mode: 'workspace-write' })
  assert.equal(ctx.tab.runMode, 'danger-full-access', 'unsupported legacy value falls back to auto')
  assert.equal(ctx.tab.sandboxMode, 'danger-full-access')

  controls.webSearchMode.set(ctx, 'live')
  assert.equal(ctx.tab.webSearchMode, 'live')
})

test('Codex local commands follow the dispatch protocol and never expose /model to the CLI', async () => {
  const local = codexPanelProfile.commands.local
  assert.equal(local.length, 13)
  assert.equal(local[0].cmd, '/new')
  assert.ok(local.some(item => item.cmd === '/plugins'))
  assert.ok(local.some(item => item.cmd === '/skills'))
  assert.deepEqual(codexPanelProfile.commands.hidden, ['clear'])
  const dispatch = codexPanelProfile.commands.dispatch

  assert.equal(await dispatch({ cmd: '/model', name: 'model', text: '/model' }, {}), null)
  assert.equal(await dispatch({ cmd: '/status', name: 'status', text: '/status' }, {}), null)

  const tab = { sessionId: 's1', messages: [] }
  const toasts = []
  const ctx = {
    tab,
    project: { cwd: 'D:/proj', chats: [tab], additionalDirectories: [] },
    t: key => `t:${key}`,
    message: opts => toasts.push(opts),
    saveHistory: () => {},
  }

  const init = await dispatch({ cmd: '/init', name: 'init', text: '/init' }, ctx)
  assert.deepEqual(init, { outcome: 'inject', prompt: INIT_PROMPT })
  assert.equal(codexRuntime.suppressPlanInjection, true)
  codexRuntime.suppressPlanInjection = false

  const reviewCustom = await dispatch({ cmd: '/review', name: 'review', rest: '检查登录流程', text: '/review 检查登录流程' }, ctx)
  assert.deepEqual(reviewCustom, { outcome: 'inject', prompt: '检查登录流程' })
  codexRuntime.suppressPlanInjection = false

  const prevElectron = globalThis.window?.electronAPI
  globalThis.window = { ...(globalThis.window || {}), electronAPI: { codexRunGitDiff: async () => ({ isGitRepo: true, diff: 'diff --git a b' }) } }
  try {
    const reviewAsync = await dispatch({ cmd: '/review', name: 'review', text: '/review' }, ctx)
    assert.equal(reviewAsync.outcome, 'inject_async')
    const prompt = await reviewAsync.handler()
    assert.ok(prompt.startsWith(REVIEW_PROMPT_UNCOMMITTED))
    assert.match(prompt, /Git diff:/)
    codexRuntime.suppressPlanInjection = false
  } finally {
    globalThis.window = { ...(globalThis.window || {}), electronAPI: prevElectron }
  }

  const beforePlan = codexRuntime.planModeActive
  const plan = await dispatch({ cmd: '/plan', name: 'plan', text: '/plan' }, ctx)
  assert.deepEqual(plan, { outcome: 'done' })
  assert.equal(codexRuntime.planModeActive, !beforePlan)
  await dispatch({ cmd: '/plan', name: 'plan', text: '/plan' }, ctx)
  assert.equal(codexRuntime.planModeActive, beforePlan)

  const clear = await dispatch({ cmd: '/clear', name: 'clear', text: '/clear' }, ctx)
  assert.deepEqual(clear, { outcome: 'done' })
  assert.match(tab.messages.at(-1).text, /\/clear/)

  const compact = await dispatch({ cmd: '/compact', name: 'compact', text: '/compact' }, ctx)
  assert.deepEqual(compact, { outcome: 'done' })
  assert.equal(toasts.at(-1).message, 't:agent.codexAutoCompactDesc')

  const opened = []
  codexRuntime.managerRefs.plugins = { open: () => opened.push('plugins') }
  codexRuntime.managerRefs.skills = { open: () => opened.push('skills') }
  assert.deepEqual(await dispatch({ cmd: '/plugins', name: 'plugins', text: '/plugins' }, ctx), { outcome: 'done' })
  assert.deepEqual(await dispatch({ cmd: '/skills', name: 'skills', text: '/skills' }, ctx), { outcome: 'done' })
  assert.deepEqual(opened, ['plugins', 'skills'])
  codexRuntime.managerRefs.plugins = null
  codexRuntime.managerRefs.skills = null
})

test('Codex deferred history is declared for safe mode and loads the transcript page', async () => {
  const deferred = codexPanelProfile.history.deferred
  const tab = { filePath: 'D:/rollout.jsonl', messages: [], _historyLoadDeferred: true, _historyLoadRequested: false }
  assert.equal(deferred.isDeferred(tab), true)
  const prevWindow = globalThis.window
  globalThis.window = {
    electronAPI: {
      codexReadSessionFileRange: async () => ({
        messages: [
          { id: 1, role: 'system', text: '' },
          { id: 2, role: 'user', text: '继续' },
        ],
        hasMore: true,
      }),
    },
  }
  try {
    await deferred.load(tab)
  } finally {
    globalThis.window = prevWindow
  }
  assert.equal(tab._historyLoadRequested, true)
  assert.equal(tab._historyLoadDeferred, false)
  assert.equal(deferred.isDeferred(tab), false)
  assert.equal(tab.messages.length, 1)
  assert.equal(tab.messages[0].text, '继续')
  assert.equal(tab.hasMoreHistory, true)
  assert.equal(tab._messagesLoaded, true)
})

test('Codex taskSurface derives the latest active update_plan and honours dismiss until a new plan arrives', () => {
  const surface = codexPanelProfile.taskSurface
  const message = {
    id: 'm-plan',
    role: 'tool',
    toolName: 'update_plan',
    text: JSON.stringify({
      explanation: '推进设置页重构',
      plan: [{ step: '改设置页', status: 'in_progress' }],
    }),
  }
  const tab = { id: 't1', thinking: true, messages: [message], _awaitingDone: false }
  const view = surface.getView(tab)
  assert.equal(view.visible, true)
  assert.equal(view.sourceMessageId, 'm-plan')
  assert.equal(view.explanation, '推进设置页重构')
  assert.equal(view.currentItem.description, '改设置页')

  surface.dismiss(tab)
  assert.equal(surface.getView(tab).visible, false)

  tab.messages.push({ id: 'm-plan-2', role: 'tool', toolName: 'update_plan', text: JSON.stringify({ plan: [{ step: '验证', status: 'pending' }] }) })
  // 新 source message 出现后旧的 dismiss 自动失效
  const next = surface.getView(tab)
  assert.equal(next.visible, true)
  assert.equal(next.sourceMessageId, 'm-plan-2')
})

test('Codex loadDefaults consumes getApiConfig/getModel/reasoning and safe mode', async () => {
  let safeModeLoaded = 0
  bindCodexRuntime({
    loadSafeMode: async () => { safeModeLoaded += 1; codexRuntime.safeModeEnabled = true },
  })
  const invoke = async (name) => ({
    getApiConfig: {
      hasApiKey: true,
      model: '',
      modelOptions: ['gpt-5.4', 'gpt-5.5'],
      reasoningEffort: 'high',
      cliVersion: '0.162.0',
      authMode: 'apiKey',
      defaultNetworkAccess: false,
      defaultWebSearch: 'cached',
      defaultSandboxMode: 'read-only',
    },
    getModel: 'gpt-5.4',
    getReasoningEffort: 'medium',
  }[name])
  const defaults = await codexPanelProfile.loadDefaults({ invoke })
  assert.equal(safeModeLoaded, 1)
  assert.equal(codexRuntime.safeModeEnabled, true)
  assert.equal(defaults.model, 'gpt-5.4')
  assert.equal(defaults.effort, 'high')
  assert.equal(defaults.thoughtLevel, 'high')
  assert.equal(defaults.cliVersion, '0.162.0')
  assert.deepEqual(defaults.modelOptions, ['gpt-5.4', 'gpt-5.5'])
  assert.deepEqual(codexRuntime.configDefaults, {
    defaultNetworkAccess: false,
    defaultWebSearch: 'cached',
    defaultSandboxMode: 'read-only',
  })
  const effortRuntime = codexPanelProfile.getEffortRuntime({ defaults })
  assert.deepEqual(resolveEffortOptions(codexPanelProfile, effortRuntime).map(o => o.id),
    ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
  assert.equal(codexPanelProfile.onEffortChange.length >= 0, true)
  const tab = { model: 'old', effort: 'low' }
  codexPanelProfile.onModelChange({ tab, model: 'gpt-5.4' })
  codexPanelProfile.onEffortChange({ tab, effort: 'ultra' })
  assert.equal(tab.model, 'gpt-5.4')
  assert.equal(tab.metrics.model, 'gpt-5.4')
  assert.equal(tab.effort, 'ultra')
  assert.equal(tab.reasoningEffort, 'ultra')
})

test('Codex deferred defaults preserve config, gate unknown versions, then refresh effort controls', async () => {
  bindCodexRuntime({ loadSafeMode: async () => {} })
  const calls = []
  const defaults = await codexPanelProfile.loadDefaults({
    invoke: async name => {
      calls.push(name)
      return {
        getApiConfig: {
          hasApiKey: true, model: 'gpt-configured', reasoningEffort: 'max', cliVersion: '',
          defaultNetworkAccess: false, defaultWebSearch: 'live', defaultSandboxMode: 'read-only',
        },
        getModel: '',
        getReasoningEffort: '',
      }[name]
    },
  })
  assert.equal(defaults.effort, 'xhigh', 'unknown CLI must not claim max/ultra support')
  assert.deepEqual(resolveEffortOptions(codexPanelProfile, codexPanelProfile.getEffortRuntime({ defaults })).map(o => o.id),
    ['minimal', 'low', 'medium', 'high', 'xhigh'])

  let release
  const gate = new Promise(resolve => { release = resolve })
  const deferredPromise = codexPanelProfile.loadDeferredDefaults({
    invoke: async name => {
      calls.push(name)
      assert.equal(name, 'getCliCapabilities')
      await gate
      return { cliVersion: '0.162.0', capabilities: { execJson: true }, compatible: true }
    },
  })
  let settled = false
  void deferredPromise.then(() => { settled = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  release()
  const deferred = await deferredPromise
  assert.equal(deferred.cliVersion, '0.162.0')
  assert.equal(deferred.effort, 'max', 'raw configured effort is restored after the real version arrives')
  assert.deepEqual(calls, ['getApiConfig', 'getModel', 'getReasoningEffort', 'getCliCapabilities'])
  assert.equal(codexRuntime.lastDefaults.model, 'gpt-configured')
  assert.equal(codexRuntime.lastDefaults.defaultSandboxMode, 'read-only')
  assert.equal(codexRuntime.lastDefaults.defaultNetworkAccess, false)
  assert.deepEqual(resolveEffortOptions(codexPanelProfile, codexPanelProfile.getEffortRuntime({ defaults: codexRuntime.lastDefaults })).map(o => o.id),
    ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
})

test('Codex deferred defaults failure keeps saved config and conservatively hides max/ultra', async () => {
  bindCodexRuntime({ loadSafeMode: async () => {} })
  await codexPanelProfile.loadDefaults({
    invoke: async name => ({
      getApiConfig: { model: 'gpt-unchanged', reasoningEffort: 'ultra', cliVersion: '' },
      getModel: '', getReasoningEffort: '',
    }[name]),
  })
  const deferred = await codexPanelProfile.loadDeferredDefaults({ invoke: async () => { throw new Error('CLI unavailable') } })
  assert.equal(deferred.cliVersion, '')
  assert.equal(deferred.effort, 'xhigh')
  assert.equal(codexRuntime.lastDefaults.model, 'gpt-unchanged')
  assert.equal(codexRuntime.lastDefaults.cliCompatible, false)
})

test('Codex channel adapter reads/writes Codex provider rows and validates drafts', () => {
  const draft = readCodexChannelProvider({
    id: 'p1',
    name: 'MindCraft',
    key: '',
    hasApiKey: true,
    url: 'https://api.example.com/v1',
    model: 'gpt-5.4',
    models: ['gpt-5.4', 'gpt-5.5'],
    alternativeModels: ['gpt-5.5'],
    reasoningEffort: 'high',
    contextWindow: 300000,
    apiFormat: 'chat',
    authJson: { OPENAI_API_KEY: '' },
    tomlText: 'model = "gpt-5.4"\n[model_providers.mindcraft]\nbase_url = "https://api.example.com/v1"\n',
  })
  assert.equal(draft.name, 'MindCraft')
  assert.equal(draft.model, 'gpt-5.4')
  assert.deepEqual(draft.models, ['gpt-5.4', 'gpt-5.5'])
  assert.equal(draft.otherModels, undefined)
  assert.equal(draft.api, 'chat')
  assert.equal(draft.reasoningEffort, 'high')
  assert.equal(draft.contextWindow, 300000)

  assert.deepEqual(validateCodexChannelDraft({ name: '', key: '', url: '' }, { hadApiKey: false }), { key: 'agent.channelNameRequired', params: {} })
  assert.deepEqual(validateCodexChannelDraft({ name: 'x', key: '', url: 'https://a' }, { hadApiKey: false }), { key: 'agent.apiKeyRequired', params: {} })
  assert.equal(validateCodexChannelDraft({ name: 'x', key: '', url: '' }, { hadApiKey: true }).key, 'settings.pleaseSetBaseUrl')
  assert.equal(validateCodexChannelDraft({ name: 'x', key: 'sk', url: 'https://a', authJsonText: '{bad' }, {}).key, 'settings.authJsonSyntaxError')
  assert.equal(validateCodexChannelDraft({ name: 'x', key: 'sk', url: 'https://a', authJsonText: '{"OPENAI_API_KEY":"sk"}' }, {}), null)

  const row = writeCodexChannelProvider({
    ...draft,
    key: 'sk-new',
    model: 'gpt-5.4',
    models: ['gpt-5.4', 'gpt-5.5', 'gpt-5.6'],
    api: 'responses',
    reasoningEffort: 'max',
    contextWindow: 400000,
    authJsonText: '{"OPENAI_API_KEY":"sk-new","extra":1}',
    tomlText: 'model = "gpt-5.4"\n',
  })
  assert.equal(row.key, 'sk-new')
  assert.equal(row.apiFormat, 'responses')
  assert.deepEqual(row.models, ['gpt-5.4', 'gpt-5.5', 'gpt-5.6'])
  assert.deepEqual(row.alternativeModels, ['gpt-5.5', 'gpt-5.6'])
  assert.equal(row.reasoningEffort, 'max')
  assert.equal(row.contextWindow, 400000)
  assert.deepEqual(row.authJson, { OPENAI_API_KEY: 'sk-new', extra: 1 })
  assert.equal('otherModels' in row, false)
  assert.equal('api' in row, false)
  assert.equal('authJsonText' in row, false)

  const cleaned = codexChannelAdapter.cleanProvider({ ...row, clearApiKey: true, otherModels: ['x'], api: 'chat', authJsonText: '{}' })
  assert.equal('clearApiKey' in cleaned, false)
  assert.equal('otherModels' in cleaned, false)
  assert.equal('api' in cleaned, false)
  assert.equal('authJsonText' in cleaned, false)
})

test('Codex channel effort options keep English ids and use the shared localized labels', () => {
  const fields = read('packages/agent/src/components/codeX/components/CodexChannelFields.vue')
  assert.match(fields, /import \{ effortLabelKey \} from '\.\.\/\.\.\/agentCommon\/utils\/modelDisplay\.mjs'/)
  assert.match(fields, /getCodexReasoningEfforts\(props\.cliVersion\)/)
  assert.match(fields, /\.filter\(level => level !== 'minimal'\)/)
  assert.match(fields, /\.map\(level => \(\{ value: level, label: t\(effortLabelKey\(level, level\)\) \}\)\)/)
  assert.match(fields, /:options="effortLevels"/)
  assert.match(fields, /maxUltraVersionHint/)
  const zh = JSON.parse(read('src/locales/zh-CN.json'))
  const resolveKey = (messages, key) => key.split('.').reduce((value, part) => value?.[part], messages)
  for (const [effort, label] of Object.entries({
    low: '低',
    medium: '中',
    high: '高',
    xhigh: '超高',
    max: '最大',
    ultra: '极高',
  })) {
    assert.equal(resolveKey(zh, effortLabelKey(effort)), label, `${effort} label must come from the shared effort i18n key`)
  }
})

test('Codex wrapper and settings page use the shared shell and shared settings components', () => {
  const wrapper = read('packages/agent/src/components/codeX/index.vue')
  assert.match(wrapper, /<CliAgentPanelShell/)
  assert.match(wrapper, /panelProfile\.mjs/)
  assert.match(wrapper, /shellAdapters\.mjs/)
  assert.match(wrapper, /:settings-component="APISetting"/)
  assert.match(wrapper, /import APISetting from '\.\/components\/APISetting\.vue'/)
  assert.doesNotMatch(wrapper, /switchToClaude|InputToolbar|SelectModel|SlashPopup|MentionPopup|CodexToolbar/)
  assert.doesNotMatch(wrapper, /empty-icon-class|empty-title=|thinking-avatar-class/)

  const apiSetting = read('packages/agent/src/components/codeX/components/APISetting.vue')
  for (const shared of [
    'SettingsPageShell',
    'CliEnvironmentSetting',
    'SettingsOptionsSection',
    'ProviderChannelsSettings',
    'CodexChannelFields',
  ]) {
    assert.match(apiSetting, new RegExp(shared), `APISetting should use ${shared}`)
  }
  assert.match(apiSetting, /@changed="handleProviderChanged"/)
  assert.match(apiSetting, /#title-actions/)
  assert.match(apiSetting, /#row-actions/)
  assert.match(apiSetting, /#fields-extra/)
  assert.doesNotMatch(apiSetting, /ProviderForm/)
})

test('Codex shell send adapter sends a structured-cloneable payload without reactive proxies or prototype mutation', async () => {
  const prevWindow = globalThis.window
  const prevHistory = codexRuntime.history
  const prevDefaults = codexRuntime.lastDefaults
  const protoKeysBefore = Reflect.ownKeys(Object.prototype)
  const calls = []
  const api = Object.freeze({
    codexAgentQuery: async (payload) => { calls.push(payload); return { accepted: true } },
    codexClaimCliSession: async () => ({ ok: true }),
    codexRegisterCliSessions: async () => {},
    onCodexAgentMetrics: () => () => {},
  })
  globalThis.window = { electronAPI: api }
  const tab = reactive({
    id: 'chat-probe',
    name: 'Probe Chat',
    sessionId: 'codex-session-chat-probe-1',
    cliSessionId: 'cli-probe-1',
    sandboxMode: 'danger-full-access',
    networkAccessEnabled: true,
    webSearchMode: 'disabled',
    model: 'deepseek-flash',
    reasoningEffort: 'medium',
  })
  const project = reactive({
    cwd: 'D:/probe-project',
    additionalDirectories: ['D:/probe-extra'],
    chats: [tab],
  })
  codexRuntime.history = { projects: ref([project]) }
  codexRuntime.lastDefaults = { model: 'deepseek-flash', effort: 'medium' }
  try {
    assert.equal(codexPanelProfile.ipc.agentQuery, codexShellIpc.agentQuery)
    assert.equal(typeof codexPanelProfile.ipc.agentQuery, 'function')
    const result = await codexPanelProfile.ipc.agentQuery({ prompt: 'hello', sessionId: tab.sessionId, images: [] })
    assert.deepEqual(result, { accepted: true })
    assert.equal(calls.length, 1)
    const sent = calls[0]
    assert.doesNotThrow(() => structuredClone(sent), 'bridge payload must cross contextBridge')
    assert.deepEqual(sent.additionalDirectories, ['D:/probe-extra'])
    assert.notEqual(sent.additionalDirectories, project.additionalDirectories,
      'additionalDirectories must be a plain copy, not the Vue reactive proxy')
    assert.equal(sent.sessionName, 'Probe Chat')
    assert.equal(sent.model, 'deepseek-flash')
    assert.equal(sent.cwd, 'D:/probe-project')
    assert.equal(sent.sandboxMode, 'danger-full-access')
    assert.equal('codexShellAgentQuery' in api, false)
    assert.deepEqual(Reflect.ownKeys(Object.prototype), protoKeysBefore)
  } finally {
    disposeCodexShellAdapters()
    globalThis.window = prevWindow
    codexRuntime.history = prevHistory
    codexRuntime.lastDefaults = prevDefaults
  }
})

test('Codex defaults keep hasApiKey/model options so composer is not unconfigured', async () => {
  const invoke = async (name) => ({
    getApiConfig: {
      hasApiKey: true,
      model: 'deepseek-flash',
      modelOptions: ['deepseek-flash', 'gpt-6-astra'],
      reasoningEffort: 'high',
      cliVersion: '0.163.0',
      authMode: 'apiKey',
      source: 'provider',
    },
    getModel: 'deepseek-flash',
    getReasoningEffort: 'high',
  }[name])
  const defaults = await codexPanelProfile.loadDefaults({ invoke })
  assert.equal(defaults.hasApiKey, true)
  assert.equal(defaults.authMode, 'apiKey')
  assert.equal(defaults.model, 'deepseek-flash')
  assert.deepEqual(defaults.modelOptions, ['deepseek-flash', 'gpt-6-astra'])
  assert.equal(defaults.effort, 'high')
})

test('Codex settings exposes api.getFull and adapter drafts real credentials for editing', () => {
  const apiSetting = read('packages/agent/src/components/codeX/components/APISetting.vue')
  assert.match(apiSetting, /getFull:\s*\(\)\s*=>\s*window\.electronAPI\?\.codexGetProviders\?\.\(\)/)
  assert.match(apiSetting, /get:\s*\(\)\s*=>\s*window\.electronAPI\?\.codexGetPublicProviders\?\.\(\)/)

  // 完整渠道行（旧版 GET_PROVIDERS 形状）：编辑草稿应带回真实 Key / auth.json / toml，
  // 与旧设置页行为一致；password 掩码由共享 ChannelFieldSecret 负责。
  const fullDraft = readCodexChannelProvider({
    id: 'p-full',
    name: 'DeepSeek',
    key: 'placeholder-real-key',
    url: 'https://api.example.invalid/v1',
    model: 'deepseek-flash',
    alternativeModels: ['gpt-6-astra'],
    reasoningEffort: 'high',
    apiFormat: 'responses',
    authJson: { OPENAI_API_KEY: 'placeholder-real-key', extra: 'keep-me' },
    tomlText: 'model = "deepseek-flash"\n[model_providers.DeepSeek]\nbase_url = "https://api.example.invalid/v1"\nexperimental_bearer_token = "placeholder-real-key"\n',
  })
  assert.equal(fullDraft.key, 'placeholder-real-key')
  assert.match(fullDraft.authJsonText, /"OPENAI_API_KEY": "placeholder-real-key"/)
  assert.match(fullDraft.authJsonText, /"extra": "keep-me"/)
  assert.match(fullDraft.tomlText, /experimental_bearer_token = "placeholder-real-key"/)

  const row = writeCodexChannelProvider(JSON.parse(JSON.stringify(fullDraft)), {
    provider: { id: 'p-full' }, isNew: false, hadApiKey: true,
  })
  assert.equal(row.key, 'placeholder-real-key')
  assert.equal(row.authJson.OPENAI_API_KEY, 'placeholder-real-key')
  assert.equal(row.authJson.extra, 'keep-me')
  assert.match(row.tomlText, /experimental_bearer_token = "placeholder-real-key"/)

  // 不再有“已保存（不回显）”占位或提示块这套设计
  const fields = read('packages/agent/src/components/codeX/components/CodexChannelFields.vue')
  assert.doesNotMatch(fields, /codex-saved-secret-hint|codex-saved-secret-badge|SAVED_SECRET_SENTINEL|antigravityApiKeyConfigured|已保存（不回显）/)
  assert.match(fields, /:model-value="draft\.authJsonText \|\| ''"/)
  assert.match(fields, /:model-value="draft\.tomlText \|\| ''"/)

  const adapterSource = read('packages/agent/src/components/codeX/utils/channelAdapter.mjs')
  assert.doesNotMatch(adapterSource, /SAVED_SECRET_SENTINEL|已保存（不回显）|maskSecretsForDisplay|maskTomlSecretsForDisplay/)
})

test('Codex preserves user model order when default model is not index 0 across adapter, storage shape, modelSlots and composer runtime', async () => {
  const { createRequire } = await import('node:module')
  const require = createRequire(import.meta.url)
  const codexProviderDef = require('../packages/agent/electron/providers/codex.js')
  const { buildCodexModelSlots } = await import('../packages/agent/src/components/codeX/utils/modelSlots.mjs')

  const written = writeCodexChannelProvider({
    name: 'Ordered Codex',
    url: 'https://api.example.invalid/v1',
    key: 'sk-codex',
    model: 'gpt-6-astra',
    models: ['deepseek-flash', 'gpt-6-astra', 'o4-mini'],
    api: 'responses',
    reasoningEffort: 'high',
    authJsonText: '{"OPENAI_API_KEY":"sk-codex"}',
    tomlText: 'model = "gpt-6-astra"\n',
  })
  assert.equal(written.model, 'gpt-6-astra')
  assert.deepEqual(written.models, ['deepseek-flash', 'gpt-6-astra', 'o4-mini'])
  assert.deepEqual(written.alternativeModels, ['deepseek-flash', 'o4-mini'])

  // Storage shape round-trip: DAO <-> legacy retains exact models order
  const dao = codexProviderDef.storage.shape.legacyToDao(written)
  assert.deepEqual(dao.config.models, ['deepseek-flash', 'gpt-6-astra', 'o4-mini'])
  assert.deepEqual(dao.config.alternativeModels, ['deepseek-flash', 'o4-mini'])
  const legacy = codexProviderDef.storage.shape.daoToLegacy({ config: dao.config }, { id: 'p-codex', name: dao.name })
  assert.equal(legacy.model, 'gpt-6-astra')
  assert.deepEqual(legacy.models, ['deepseek-flash', 'gpt-6-astra', 'o4-mini'])

  const reopened = readCodexChannelProvider(legacy)
  assert.equal(reopened.model, 'gpt-6-astra')
  assert.deepEqual(reopened.models, ['deepseek-flash', 'gpt-6-astra', 'o4-mini'])

  // buildCodexModelSlots keeps user order and marks starred default
  const slots = buildCodexModelSlots({ storedProviders: { providers: [legacy], activeIdx: 0 } })
  assert.deepEqual(slots.items, [
    { id: 'deepseek-flash', slot: 'other' },
    { id: 'gpt-6-astra', slot: 'default' },
    { id: 'o4-mini', slot: 'other' },
  ])

  // Codex 不应劫持 getModelRuntime，由共享壳按 modelOptions/models 保序并在未配置时返回空
  assert.equal(codexPanelProfile.getModelRuntime, undefined)
  const { resolveComposerOptions } = await import('../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs')
  const ordered = resolveComposerOptions({
    configured: ['deepseek-flash', 'gpt-6-astra', 'o4-mini', 'gpt-6-astra', ''],
    unavailable: false,
  })
  assert.deepEqual(ordered.map(opt => opt.id), ['deepseek-flash', 'gpt-6-astra', 'o4-mini'])
  assert.deepEqual(resolveComposerOptions({
    configured: ['deepseek-flash', 'gpt-6-astra', 'gpt-6-astra'],
    unavailable: true,
  }), [])
})
