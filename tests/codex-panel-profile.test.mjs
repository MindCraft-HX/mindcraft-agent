import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { reactive, ref } from 'vue'

import { codexPanelProfile } from '../packages/agent/src/components/codeX/panelProfile.mjs'
import { resolveEffortOptions } from '../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs'
import {
  buildCodexShellProfile,
  installCodexShellBridges,
  uninstallCodexShellBridges,
} from '../packages/agent/src/components/codeX/shellAdapters.mjs'
import { bindCodexRuntime, codexRuntime } from '../packages/agent/src/components/codeX/utils/codexPanelRuntime.mjs'
import {
  SAVED_SECRET_SENTINEL,
  codexChannelAdapter,
  maskAllTomlSecretsForDisplay,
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
  assert.deepEqual(p.runModes, [])
  assert.equal(p.defaultRunMode, '')
  assert.deepEqual(p.toolbar, { runMode: false, effort: true, sessionOptions: true })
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
  assert.equal(p.planOverview.enabled, true)
  assert.equal(p.statusBar.modelDisplay, 'short')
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

test('Codex shell wrapper profile hides the run-mode control while keeping the shell contract', () => {
  const shellProfile = buildCodexShellProfile(codexPanelProfile)
  assert.equal(shellProfile.toolbar.runMode, false)
  assert.equal(shellProfile.runModes.length, 1)
  assert.equal(shellProfile.defaultRunMode, 'default')
  assert.equal(shellProfile.query.runModeField, 'sandboxMode')
  assert.equal(shellProfile.commands, codexPanelProfile.commands)
})

test('Codex session controls read/set network, sandbox and web search on the active tab', () => {
  const controls = Object.fromEntries(codexPanelProfile.sessionControls.controls.map(c => [c.id, c]))
  assert.deepEqual(Object.keys(controls), ['networkAccess', 'sandboxMode', 'webSearchMode'])
  const ctx = { tab: {}, defaults: { defaultNetworkAccess: false, defaultSandboxMode: 'read-only', defaultWebSearch: 'cached' } }
  assert.equal(controls.networkAccess.kind, 'toggle')
  assert.equal(controls.networkAccess.get(ctx), false)
  assert.equal(controls.sandboxMode.get(ctx), 'read-only')
  assert.equal(controls.webSearchMode.get(ctx), 'cached')

  controls.networkAccess.set(ctx, true)
  assert.equal(ctx.tab.networkAccessEnabled, true)
  assert.equal(controls.networkAccess.get(ctx), true)

  controls.sandboxMode.set(ctx, 'danger-full-access')
  assert.equal(ctx.tab.sandboxMode, 'danger-full-access')
  // workspace-write 单向 stdin 无法审批：禁止写入
  assert.equal(controls.sandboxMode.set(ctx, 'workspace-write'), false)
  assert.equal(ctx.tab.sandboxMode, 'danger-full-access')
  const workspaceOption = controls.sandboxMode.options.find(o => o.id === 'workspace-write')
  assert.equal(workspaceOption.visible(ctx, 'danger-full-access'), false)
  assert.equal(workspaceOption.visible(ctx, 'workspace-write'), true)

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

test('Codex plan overview derives the latest active update_plan and honours dismiss', () => {
  const plan = codexPanelProfile.planOverview
  const message = {
    id: 'm-plan',
    role: 'tool',
    toolName: 'update_plan',
    text: JSON.stringify({ plan: [{ step: '改设置页', status: 'in_progress' }] }),
  }
  const tab = { id: 't1', thinking: true, messages: [message], _awaitingDone: false }
  codexRuntime.planDismissedSourceMessageId.value = null
  const overview = plan.derive(tab, {})
  assert.equal(overview.sourceMessageId, 'm-plan')
  assert.equal(overview.currentStep.step, '改设置页')

  plan.dismiss(tab, { messageId: 'm-plan' })
  assert.equal(plan.derive(tab, {}), null)

  tab.messages.push({ id: 'm-plan-2', role: 'tool', toolName: 'update_plan', text: JSON.stringify({ plan: [{ step: '验证', status: 'pending' }] }) })
  // 新 source message 出现后旧的 dismiss 自动失效
  globalThis.window = globalThis.window || {}
  const next = plan.derive(tab, {})
  assert.equal(next.sourceMessageId, 'm-plan-2')
  codexRuntime.planDismissedSourceMessageId.value = null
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
  assert.deepEqual(draft.otherModels, ['gpt-5.5'])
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
    otherModels: ['gpt-5.5', 'gpt-5.6'],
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

test('Codex shell send bridge sends a structured-cloneable payload without reactive proxies', async () => {
  const prevWindow = globalThis.window
  const prevHistory = codexRuntime.history
  const prevDefaults = codexRuntime.lastDefaults
  const calls = []
  const api = {
    codexAgentQuery: async (payload) => { calls.push(payload); return { accepted: true } },
    codexClaimCliSession: async () => ({ ok: true }),
    codexRegisterCliSessions: async () => {},
    onCodexAgentMetrics: () => {},
  }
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
    installCodexShellBridges()
    assert.equal(typeof api.codexShellAgentQuery, 'function')
    const result = await api.codexShellAgentQuery({ prompt: 'hello', sessionId: tab.sessionId, images: [] })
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
  } finally {
    uninstallCodexShellBridges()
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

test('Codex public channel draft keeps saved-key signal and masks credential editors instead of showing empty quotes', () => {
  const draft = readCodexChannelProvider({
    id: 'p-public',
    name: 'DeepSeek',
    key: '',
    hasApiKey: true,
    url: 'https://api.example.invalid/v1',
    model: 'deepseek-flash',
    alternativeModels: ['gpt-6-astra', ''],
    reasoningEffort: 'high',
    apiFormat: 'responses',
    authJson: { OPENAI_API_KEY: '' },
    tomlText: 'model = "deepseek-flash"\n[model_providers.DeepSeek]\nbase_url = "https://api.example.invalid/v1"\nexperimental_bearer_token = ""\n',
  })
  assert.equal(draft.key, '')
  assert.equal(draft.hasApiKey, true)
  assert.deepEqual(draft.otherModels, ['gpt-6-astra'])
  assert.match(draft.authJsonText, new RegExp(`"OPENAI_API_KEY": "${SAVED_SECRET_SENTINEL}"`))
  assert.doesNotMatch(draft.authJsonText, /"OPENAI_API_KEY": ""/)
  assert.match(draft.tomlText, new RegExp(`experimental_bearer_token = "${SAVED_SECRET_SENTINEL}"`))
  assert.doesNotMatch(draft.tomlText, /experimental_bearer_token = ""/)

  // 保存前必须把展示占位还原成空串（不能把占位当新 Key）
  const row = writeCodexChannelProvider(JSON.parse(JSON.stringify(draft)), { provider: { id: 'p-public' }, isNew: false, hadApiKey: true })
  assert.equal(row.key, '')
  assert.equal(row.authJson.OPENAI_API_KEY, '')
  assert.doesNotMatch(row.tomlText, new RegExp(SAVED_SECRET_SENTINEL))
  assert.match(row.tomlText, /experimental_bearer_token = ""/)

  // 新渠道（无已存 Key）不出现占位
  const fresh = readCodexChannelProvider({ name: 'New', url: 'https://new.invalid/v1' })
  assert.doesNotMatch(fresh.authJsonText + fresh.tomlText, new RegExp(SAVED_SECRET_SENTINEL))

  // 已存渠道清空新填 Key 时，toml 密文字段回到占位
  assert.equal(
    maskAllTomlSecretsForDisplay('experimental_bearer_token = "typed-new"\n'),
    `experimental_bearer_token = "${SAVED_SECRET_SENTINEL}"\n`,
  )

  const fields = read('packages/agent/src/components/codeX/components/CodexChannelFields.vue')
  assert.match(fields, /data-testid="codex-saved-secret-hint"/)
  assert.match(fields, /data-testid="codex-saved-secret-badge"/)
  assert.match(fields, /agent\.antigravityApiKeyConfigured/)
  assert.match(fields, /agent\.antigravityApiKeyHint/)
  assert.match(fields, /SAVED_SECRET_SENTINEL/)
  assert.match(fields, /extractProviderDraftFromToml\(draft\.tomlText \|\| ''\)\.apiKey/)
})

test('Codex channel write derives a new key from auth.json or TOML edits but ignores the display sentinel', () => {
  const baseDraft = {
    name: 'DeepSeek',
    url: 'https://api.example.invalid/v1',
    model: 'deepseek-flash',
    api: 'responses',
    key: '',
    hasApiKey: true,
    authJsonText: JSON.stringify({ OPENAI_API_KEY: SAVED_SECRET_SENTINEL }, null, 2),
    tomlText: `model = "deepseek-flash"\n[model_providers.DeepSeek]\nbase_url = "https://api.example.invalid/v1"\nexperimental_bearer_token = "${SAVED_SECRET_SENTINEL}"\n`,
  }
  const untouched = writeCodexChannelProvider({ ...baseDraft })
  assert.equal(untouched.key, '')
  assert.equal(untouched.authJson.OPENAI_API_KEY, '')
  assert.doesNotMatch(untouched.tomlText, new RegExp(SAVED_SECRET_SENTINEL))

  const authNew = writeCodexChannelProvider({
    ...baseDraft,
    authJsonText: JSON.stringify({ OPENAI_API_KEY: 'brand-new-auth-key' }, null, 2),
  })
  assert.equal(authNew.key, 'brand-new-auth-key')
  assert.equal(authNew.authJson.OPENAI_API_KEY, 'brand-new-auth-key')

  const tomlNew = writeCodexChannelProvider({
    ...baseDraft,
    tomlText: `model = "deepseek-flash"\n[model_providers.DeepSeek]\nbase_url = "https://api.example.invalid/v1"\nexperimental_bearer_token = "brand-new-toml-token"\n`,
  })
  assert.equal(tomlNew.key, 'brand-new-toml-token')
  assert.equal(tomlNew.authJson.OPENAI_API_KEY, '')
})
