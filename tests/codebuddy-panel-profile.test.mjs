import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'

import { codeBuddyPanelProfile } from '../packages/agent/src/components/codeBuddy/panelProfile.mjs'
import { resolveEffortOptions } from '../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs'
import {
  codebuddyChannelAdapter,
  readCodebuddyChannelProvider,
  writeCodebuddyChannelProvider,
  validateCodebuddyChannelDraft,
  cleanCodebuddyChannelProvider,
} from '../packages/agent/src/components/codeBuddy/utils/channelAdapter.mjs'
import { mergeSlashCommands } from '../packages/agent/src/components/agentCommon/utils/slashCommandSources.mjs'
import { useComposerCommands } from '../packages/agent/src/components/agentCommon/composables/useComposerCommands.js'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc')
const read = relative => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8')

const WB_API_SETTING = 'packages/agent/src/components/codeBuddy/components/APISetting.vue'
const WB_WRAPPER = 'packages/agent/src/components/codeBuddy/index.vue'

test('WorkBuddy panel profile declares the shared-shell contract fields', () => {
  const p = codeBuddyPanelProfile
  assert.equal(p.provider, 'codebuddy')
  assert.equal(p.agentKey, 'codeBuddy')
  assert.equal(p.title, 'WorkBuddy')
  assert.equal(p.placeholderName, 'WorkBuddy')
  assert.equal(p.iconClass, 'agent-icon-workbuddy')
  assert.equal(p.sessionPrefix, 'codebuddy-session-')
  assert.equal(p.runtimeField, '_codebuddyRuntimeState')

  assert.deepEqual(p.runModes.map(mode => mode.id), ['auto', 'readonly'])
  assert.equal(p.defaultRunMode, 'auto')
  assert.equal(p.settings.accountLogin.ipc.logout, 'codebuddyLogout')
  const wbSettings = read('packages/agent/src/components/codeBuddy/components/APISetting.vue')
  assert.match(wbSettings, /reconcileLoginFromStatus/)
  assert.match(wbSettings, /startLoginStatusPolling/)
  assert.match(wbSettings, /function markLoginCompleted/)
  assert.deepEqual(p.toolbar, { runMode: true, effort: true, sessionOptions: false })
  assert.equal(p.capabilities.images, true)
  assert.equal(p.capabilities.topBar, true)
  assert.equal(p.capabilities.sessionInstruction, false)
  assert.equal(p.capabilities.thinking, false)
  assert.equal(p.capabilities.compact, false)
  assert.equal(p.capabilities.sessionModel, false)
  assert.equal(p.capabilities.approvals, false)
  assert.equal(p.capabilities.plan, false)
  assert.equal(p.capabilities.orchestration, true)
  assert.equal(p.capabilities.defaultModel, true)
  assert.equal(p.capabilities.git, true)

  // 没有加号菜单、没有会话选项弹层、没有任务条 / 计划总览 / 延迟历史 / 首次检查。
  assert.deepEqual(p.entries, {})
  assert.equal(p.sessionControls.controls.length, 0)
  assert.equal(p.taskSurface.tabKey, 'task')
  assert.equal(typeof p.taskSurface.getView, 'function')
  assert.equal(p.planOverview.enabled, false)
  assert.equal(p.history.deferred, undefined)
  assert.equal(p.firstUseCheck, null)
  assert.equal(p.thinking, null)
  assert.equal(p.projectSettings, false)

  assert.deepEqual(p.slashPopup, { visible: 'always', loading: false })
  assert.equal(p.commands.local.length, 0)
  assert.deepEqual(p.commands.hidden, ['model', 'model:lite', 'model:reasoning'])
  assert.deepEqual(p.commands.unsupported, [
    { cmd: 'model:lite', messageKey: 'agent.commandUnsupported' },
    { cmd: 'model:reasoning', messageKey: 'agent.commandUnsupported' },
  ])
  assert.equal(p.commands.dispatch, undefined)

  assert.deepEqual(p.statusBar, { modelDisplay: 'short', showModel: false, showDuration: true })
  assert.deepEqual(p.listPolicy, { onDeleteActive: 'none' })
  assert.deepEqual(p.channelDefaults, { defaultAuthMode: 'account', model: '', models: [] })
  assert.deepEqual(p.channel.apiFormats, ['openai-completions', 'openai-responses'])
  assert.equal(p.keyApplyUrl, 'https://www.mindcraft.com.cn/#/apiKeys')
  assert.equal(p.avatarLetter, undefined)

  assert.equal(p.effort.source, 'static')
  assert.equal(p.effort.default, 'medium')
  assert.deepEqual(resolveEffortOptions(p).map(option => option.id),
    ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(p.effort.apiKeyModeNote, 'agent.effortDecidedByServer')

  assert.deepEqual(p.settings.usageMethod, { enabled: true, defaultAuthMode: 'account' })
  assert.equal(p.settings.accountLogin.enabled, true)
  assert.equal(p.settings.accountLogin.ipc.getStatus, 'codebuddyLoginGetStatus')
  assert.equal(p.settings.accountLogin.ipc.start, 'codebuddyLoginStart')
  assert.equal(p.settings.accountLogin.ipc.cancel, 'codebuddyLoginCancel')
  assert.equal(p.settings.accountLogin.ipc.onState, 'onCodebuddyLoginState')
  assert.equal(p.settings.options.enabled, false)
  assert.equal(p.settings.channelRepair, null)
  assert.equal(p.settings.environment.resultKey, 'codebuddy')
  assert.equal(p.settings.environment.cliName, 'CodeBuddy CLI')
  assert.equal(p.settings.environment.showPathRow, true)
  assert.equal(p.settings.environment.showNpm, true)
  assert.equal(p.settings.environment.forceRefreshOnManual, true)
  assert.equal(p.settings.environment.requiresNode, undefined)
  // WorkBuddy 安装走 npm：不声明安装进度/取消/失败原因。
  assert.equal(p.settings.environment.ipc.installProgress, undefined)
  assert.equal(p.settings.environment.ipc.cancelInstall, undefined)
  assert.equal(p.settings.environment.i18n.installErrors, undefined)
  assert.equal(p.settings.environment.i18n.note, 'agent.cbCliNameNote')

  assert.equal(p.ipc.getProviders, 'codebuddyGetProviders')
  assert.equal(p.ipc.setProviders, 'codebuddySetProviders')
  assert.equal(p.ipc.activateProvider, 'codebuddyActivateProvider')
  assert.equal(p.ipc.probeChannel, 'codebuddyProbeChannel')
  assert.equal(p.ipc.getAuthMode, 'codebuddyGetAuthMode')
  assert.equal(p.ipc.setAuthMode, 'codebuddySetAuthMode')
  assert.equal(p.ipc.getLoginState, undefined)
  assert.equal(p.channelAdapter.read, codebuddyChannelAdapter.read)
  assert.equal(p.channelAdapter.write, codebuddyChannelAdapter.write)
  assert.equal(p.channelAdapter.validate, codebuddyChannelAdapter.validate)
  assert.equal(p.channelAdapter.cleanProvider, codebuddyChannelAdapter.cleanProvider)
})

test('WorkBuddy settings page exposes the context window option via its own IPC bridge', () => {
  const source = read(WB_API_SETTING)
  assert.match(source, /import SettingsOptionsSection from '\.\.\/\.\.\/agentCommon\/components\/SettingsOptionsSection\.vue'/)
  assert.match(source, /<SettingsOptionsSection>/)
  assert.match(source, /data-testid="cb-context-window-mode"/)
  assert.match(source, /data-testid="cb-context-window-input"/)
  assert.match(source, /data-testid="cb-context-window-save"/)
  assert.match(source, /data-testid="cb-context-window-error"/)
  assert.match(source, /window\.electronAPI\?\.codebuddyGetContextWindow\?\.\(\)/)
  assert.match(source, /window\.electronAPI\?\.codebuddySetContextWindow/)
  assert.match(source, /agent\.cbContextWindowModeAuto/)
  assert.match(source, /agent\.cbContextWindowModeDefault/)
  assert.match(source, /agent\.cbContextWindowModeMax/)
  assert.match(source, /agent\.cbContextWindowModeCustom/)
  assert.match(source, /agent\.cbContextWindowInvalid/)
  assert.match(source, /function saveContextWindow/)
  assert.match(source, /function loadContextWindow/)
  assert.match(source, /void loadContextWindow\(\)/)
})

test('WorkBuddy loadDefaults keeps the channel model source and permission mode', async () => {
  const config = {
    hasApiKey: true,
    model: 'glm-5.4',
    modelOptions: ['glm-5.4', 'glm-5.3'],
    effort: 'high',
    api: 'openai-responses',
    effortOptions: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    permissionMode: 'auto',
    authMode: 'apiKey',
    source: 'provider',
    providerId: 'p1',
  }
  const defaults = await codeBuddyPanelProfile.loadDefaults({ invoke: async name => (name === 'getApiConfig' ? config : undefined) })
  assert.equal(defaults.model, 'glm-5.4')
  assert.deepEqual(defaults.modelOptions, ['glm-5.4', 'glm-5.3'])
  assert.equal(defaults.runMode, 'auto')
  assert.equal(defaults.effort, 'high')
  assert.equal(defaults.authMode, 'apiKey')
  assert.equal(defaults.permissionMode, 'auto')

  const login = await codeBuddyPanelProfile.loadLoginState({
    invoke: async name => (name === 'getApiConfig' ? { authMode: 'account', loggedIn: true } : undefined),
  })
  assert.deepEqual(login, { loggedIn: true })
})

test('WorkBuddy /model opens the palette; CLI model commands stay hidden; :lite / :reasoning are blocked locally', async () => {
  const cliCommands = [
    { name: 'model', description: 'switch model' },
    { name: 'model:lite', description: 'lite model' },
    { name: 'model:reasoning', description: 'reasoning model' },
    { name: 'compact', description: 'compact context' },
    { name: 'goal', description: 'set goal' },
    { name: 'clear', description: 'clear' },
    { name: 'exit', description: 'exit' },
  ]
  const merged = mergeSlashCommands({
    common: [{ cmd: '/model', desc: 'model' }],
    local: codeBuddyPanelProfile.commands.local,
    cli: cliCommands,
    hidden: codeBuddyPanelProfile.commands.hidden,
    unsupported: codeBuddyPanelProfile.commands.unsupported,
  })
  assert.deepEqual(merged.map(item => item.cmd), ['/model', '/compact', '/goal'])
  assert.equal(merged[0].source, 'common')

  let paletteOpened = 0
  const commands = useComposerCommands({
    profile: codeBuddyPanelProfile,
    getCliCommands: () => cliCommands,
    getActiveTab: () => ({ id: 'chat-1' }),
    getActiveProject: () => ({ cwd: 'D:/work/demo' }),
    openModelPalette: async () => { paletteOpened += 1 },
    invoke: async () => {},
    message: () => {},
    t: key => key,
    saveHistory: () => {},
    getCtx: () => ({}),
  })
  assert.deepEqual(await commands.execute('/model'), { outcome: 'done' })
  assert.deepEqual(await commands.execute('/model deepseek-flash'), { outcome: 'done' })
  assert.equal(paletteOpened, 2, '/model (with or without arguments) opens the same palette')

  assert.deepEqual(await commands.execute('/model:lite'), {
    outcome: 'done',
    toastKey: 'agent.commandUnsupported',
    toastParams: { cmd: '/model:lite' },
  })
  assert.deepEqual(await commands.execute('/model:reasoning'), {
    outcome: 'done',
    toastKey: 'agent.commandUnsupported',
    toastParams: { cmd: '/model:reasoning' },
  })
  assert.equal(paletteOpened, 2, '/model:lite and /model:reasoning never open the palette')

  // 其余 CLI 命令照旧透传（公共默认隐藏的 clear/exit/quit 除外）。
  assert.deepEqual(await commands.execute('/compact'), { outcome: 'passthrough' })
  assert.deepEqual(await commands.execute('/goal ship it'), { outcome: 'passthrough' })
})

test('WorkBuddy channel adapter reads, writes, validates and cleans provider rows', () => {
  const stored = {
    id: 'wb-1',
    name: 'GLM',
    url: 'https://open.bigmodel.cn/api/v1',
    key: '',
    hasApiKey: true,
    model: 'GLM-5.4',
    models: [{ id: 'GLM-5.4', custom: 1 }, { id: 'GLM-5.3', custom: 2 }],
    effort: 'high',
    permissionMode: 'auto',
    api: 'openai-responses',
    note: 'note',
    settingsConfig: {
      vendor: 'WorkBuddy',
      extra: 'keep',
      models: [{ id: 'GLM-5.4', custom: 1 }, { id: 'GLM-5.3', custom: 2 }],
    },
  }
  const draft = readCodebuddyChannelProvider(stored)
  assert.equal(draft.model, 'GLM-5.4')
  assert.deepEqual(draft.models, ['GLM-5.4', 'GLM-5.3'])
  assert.equal(draft.otherModels, undefined)
  assert.equal(draft.effort, 'high')
  assert.equal(draft.permissionMode, 'auto')
  assert.equal(draft.api, 'openai-responses')
  assert.equal(draft.settingsConfig.extra, 'keep')

  // 非法的 permissionMode 一律归一为高权限默认 auto。
  assert.equal(readCodebuddyChannelProvider({ permissionMode: 'yolo' }).permissionMode, 'auto')

  const written = writeCodebuddyChannelProvider({
    ...draft,
    model: 'GLM-5.3',
    models: ['GLM-5.3', 'GLM-5.4', 'GLM-5.5'],
    permissionMode: 'bogus',
    effort: 'low',
    api: 'openai-completions',
  }, { provider: stored })
  assert.equal(written.model, 'GLM-5.3')
  assert.deepEqual(written.models, ['GLM-5.3', 'GLM-5.4', 'GLM-5.5'])
  assert.equal(written.permissionMode, 'auto')
  assert.equal(written.effort, 'low')
  assert.equal(written.api, 'openai-completions')
  assert.equal('otherModels' in written, false)
  assert.equal('extras' in written, false)
  // settingsConfig 的未知字段保留，models 条目保留原有其它字段，新模型只有 id。
  assert.equal(written.settingsConfig.vendor, 'WorkBuddy')
  assert.equal(written.settingsConfig.extra, 'keep')
  assert.deepEqual(written.settingsConfig.models, [
    { id: 'GLM-5.3', custom: 2 },
    { id: 'GLM-5.4', custom: 1 },
    { id: 'GLM-5.5' },
  ])
  // 主进程存储形状照这份行保存：api 与 models 都带过去。
  const shape = require('../packages/agent/electron/db/providerStorage/codebuddyShape')
  const normalized = shape.normalizeCodebuddyProviderStorageShape({ provider: written }).config
  assert.equal(normalized.api, 'openai-completions')
  assert.equal(shape.toCodebuddyRuntime(normalized).api, 'openai-completions')
  assert.equal(normalized.model, 'GLM-5.3')

  // 校验：名称 / Key（已有 Key 时可留空）/ 地址（WB 必填）。
  assert.deepEqual(validateCodebuddyChannelDraft({ name: '', key: '', url: '' }, { hadApiKey: false }),
    { key: 'agent.channelNameRequired', params: {} })
  assert.deepEqual(validateCodebuddyChannelDraft({ name: 'x', key: '', url: 'https://a' }, { hadApiKey: false }),
    { key: 'agent.apiKeyRequired', params: {} })
  assert.deepEqual(validateCodebuddyChannelDraft({ name: 'x', key: '', url: '' }, { hadApiKey: true }),
    { key: 'settings.pleaseSetBaseUrl', params: {} })
  assert.equal(validateCodebuddyChannelDraft({ name: 'x', key: 'k', url: 'https://a' }, {}), null)

  const cleaned = cleanCodebuddyChannelProvider({ ...stored, clearApiKey: true, otherModels: ['x'], extras: ['y'], permissionMode: 'weird' })
  assert.equal('clearApiKey' in cleaned, false)
  assert.equal('otherModels' in cleaned, false)
  assert.equal('extras' in cleaned, false)
  assert.equal(cleaned.permissionMode, 'auto')
  assert.deepEqual(cleaned.models, ['GLM-5.4', 'GLM-5.3'])
  assert.equal(cleaned.settingsConfig.extra, 'keep')
  assert.deepEqual(cleaned.settingsConfig.models.map(model => model.id), ['GLM-5.4', 'GLM-5.3'])

  // 完整行（带真实 Key / settingsConfig）：读、写、清理都原样保留，不把密钥抹掉。
  const fullStored = {
    ...stored,
    key: 'wb-full-secret',
    settingsConfig: { ...stored.settingsConfig, apiKey: 'wb-full-secret' },
  }
  const fullDraft = readCodebuddyChannelProvider(fullStored)
  assert.equal(fullDraft.key, 'wb-full-secret')
  assert.equal(fullDraft.settingsConfig.apiKey, 'wb-full-secret')
  const fullWritten = writeCodebuddyChannelProvider({
    ...fullDraft,
    model: 'GLM-5.3',
    otherModels: ['GLM-5.4'],
  }, { provider: fullStored })
  assert.equal(fullWritten.key, 'wb-full-secret')
  assert.equal(fullWritten.settingsConfig.apiKey, 'wb-full-secret')
  assert.equal(fullWritten.settingsConfig.extra, 'keep')
  const fullCleaned = cleanCodebuddyChannelProvider(fullStored)
  assert.equal(fullCleaned.key, 'wb-full-secret')
  assert.equal(fullCleaned.settingsConfig.apiKey, 'wb-full-secret')
  assert.equal(fullCleaned.settingsConfig.extra, 'keep')

  // 新渠道（channelDefaults 为空模型）：草稿从渠道默认值开始，权限档默认 auto。
  const newDraft = readCodebuddyChannelProvider({ model: '', models: [], permissionMode: 'readonly' })
  assert.equal(newDraft.model, '')
  assert.deepEqual(newDraft.models, [])
  assert.equal(newDraft.otherModels, undefined)
  assert.equal(newDraft.permissionMode, 'readonly')
})

test('WorkBuddy settings page uses the shared settings components and channel slots', () => {
  const wrapper = read(WB_WRAPPER)
  assert.match(wrapper, /<CliAgentPanelShell/)
  assert.match(wrapper, /:profile="profile"/)
  assert.match(wrapper, /:settings-component="APISetting"/)
  assert.doesNotMatch(wrapper, /switchToClaude|InputToolbar|SelectModel|SlashPopup|MentionPopup/)

  const source = read(WB_API_SETTING)
  for (const shared of [
    'SettingsPageShell',
    'SettingsOptionsSection',
    'UsageMethodSection',
    'AccountLoginSection',
    'CliEnvironmentSetting',
    'ProviderChannelsSettings',
    'ChannelFieldSelect',
    'codebuddyChannelAdapter',
  ]) {
    assert.ok(source.includes(shared), `APISetting should use ${shared}`)
  }
  assert.match(source, /:list-policy="codeBuddyPanelProfile\.listPolicy"/)
  assert.match(source, /:channel-defaults="codeBuddyPanelProfile\.channelDefaults"/)
  assert.match(source, /get:\s*\(\)\s*=>\s*window\.electronAPI\?\.codebuddyGetProviders\?\.\(\)/)
  assert.match(source, /getFull:\s*\(\)\s*=>\s*window\.electronAPI\?\.codebuddyGetProviders\?\.\(\{\s*includeSecrets:\s*true\s*\}\)/)
  assert.match(source, /:adapter="codebuddyChannelAdapter"/)
  assert.match(source, /:copy="channelCopy"/)
  assert.match(source, /api-base-type="codebuddy"/)
  assert.doesNotMatch(source, /kind="codebuddy"/, 'legacy kind prop is no longer used')
  assert.match(source, /<UsageMethodSection[\s\S]*?@change="switchAuthMode"/)
  assert.match(source, /<template #account>/)
  assert.match(source, /<AccountLoginSection/)
  assert.doesNotMatch(source, /session-models|sessionModels|endpoint-models-read-only/)
  assert.match(source, /#fields-extra="\{ draft \}"/)
  assert.match(source, /agent\.cbDefaultRunMode/)
  assert.match(source, /permissionOptions/)
  assert.match(source, /const defaultAuthMode = codeBuddyPanelProfile\.channelDefaults\?\.defaultAuthMode === 'apiKey' \? 'apiKey' : 'account'/)
  assert.match(source, /const authMode = ref\(defaultAuthMode\)/)
  // 账号登录逻辑仍在本家（loginStatusModel 保留）。
  assert.match(source, /resolveAlreadyRunningLoginState\(result\)/)
  assert.match(source, /restoreInProgressLogin\(status\?\.loginProgress\)/)
  assert.match(source, /computeLoginFailureText/)
  assert.doesNotMatch(source, /ProviderForm/)

  // 表单模板可以编译（公共件组合后的真实模板语法无误）。
  const filename = WB_API_SETTING
  const { descriptor, errors } = parse(source, { filename })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id: 'wb-api-setting-test' })
  const template = compileTemplate({
    source: descriptor.template.content,
    filename,
    id: 'wb-api-setting-test',
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(template.errors, [])
})


test('WorkBuddy account mode exposes the real CLI catalog as model options; signed-out and API-key expose none', () => {
  const MODELS = ['hy4std', 'hy4flash-free', 'hy4flash', 'glm-5.3']
  const config = {
    authMode: 'account',
    loggedIn: true,
    model: 'hy4flash-free',
    modelOptions: ['hy4flash-free', ...MODELS],
    modelDetails: [
      { id: 'hy4flash-free', name: 'Hy4 Flash Free', credits: 'x0.00', free: true },
      { id: 'glm-5.3', name: 'GLM 5.3', credits: 'x2.00', free: false },
    ],
  }
  const signedIn = codeBuddyPanelProfile.getAccountModelOptions({ defaults: config })
  assert.deepEqual(signedIn.map(option => option.id), ['hy4flash-free', 'hy4std', 'hy4flash', 'glm-5.3'])
  assert.deepEqual(signedIn[0], { id: 'hy4flash-free', name: 'Hy4 Flash Free', desc: 'x0.00' })
  assert.deepEqual(signedIn[1], { id: 'hy4std' })
  assert.equal(signedIn[3].name, 'GLM 5.3')

  for (const defaults of [
    { ...config, loggedIn: false },
    { ...config, loggedIn: undefined },
    { ...config, authMode: 'apiKey' },
    { ...config, modelOptions: [] },
    null,
    undefined,
  ]) {
    assert.deepEqual(codeBuddyPanelProfile.getAccountModelOptions({ defaults }), [], JSON.stringify(defaults))
  }
  assert.equal(codeBuddyPanelProfile.settings.accountLogin.ipc.logout, 'codebuddyLogout')
})

test('WorkBuddy account mode exposes per-model supported efforts from the CLI catalog and marks unsupported models', () => {
  const config = {
    authMode: 'account',
    loggedIn: true,
    model: 'hy4flash-free',
    modelDetails: [
      { id: 'hy4flash-free', supportedEfforts: ['high'], defaultEffort: 'high' },
      { id: 'minimax-m4', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high' },
      { id: 'glm-5.2', supportedEfforts: [], defaultEffort: '' },
      { id: 'legacy-no-meta' },
    ],
  }
  assert.deepEqual(
    codeBuddyPanelProfile.getAccountEffortOptions({ defaults: config }).map(option => option.id),
    ['high'],
    'hy4flash-free only supports high',
  )
  assert.deepEqual(
    codeBuddyPanelProfile.getAccountEffortOptions({ defaults: config, selectedModel: 'minimax-m4' }).map(option => option.id),
    ['low', 'medium', 'high', 'xhigh', 'max'],
    'minimax-m4 narrows to its catalog-supported levels in profile order',
  )
  assert.deepEqual(
    codeBuddyPanelProfile.getAccountEffortOptions({ defaults: config, selectedModel: 'glm-5.2' }),
    [],
    'a model with empty supportedEfforts gets no fabricated levels',
  )

  // 未登录 / API Key / 无目录：不提供任何档位
  for (const defaults of [
    { ...config, loggedIn: false },
    { ...config, loggedIn: undefined },
    { ...config, authMode: 'apiKey' },
    { ...config, modelDetails: [] },
    null,
    undefined,
  ]) {
    assert.deepEqual(codeBuddyPanelProfile.getAccountEffortOptions({ defaults, selectedModel: 'minimax-m4' }), [], JSON.stringify(defaults))
  }

  // 旧目录里完全没有 reasoning 元数据：有目录时按 CLI 全局支持的六档提供
  const legacy = {
    authMode: 'account',
    loggedIn: true,
    model: 'glm-5.3',
    modelDetails: [{ id: 'glm-5.3' }],
  }
  assert.deepEqual(
    codeBuddyPanelProfile.getAccountEffortOptions({ defaults: legacy }).map(option => option.id),
    ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  )
  assert.equal(codeBuddyPanelProfile.effort.accountUnsupportedNote, 'agent.cbModelNoEffort')
})

test('WorkBuddy account status card exposes official credits/plans link and opens it externally safely', async () => {
  const action = codeBuddyPanelProfile.settings.accountLogin.officialAction
  assert.deepEqual(action, {
    id: 'credits',
    labelKey: 'agent.cbCreditsAction',
    hintKey: 'agent.cbCreditsActionHint',
    url: 'https://www.codebuddy.cn/profile/plan',
    testId: 'account-login-credits-action',
  })
  const zh = JSON.parse(read('src/locales/zh-CN.json'))
  const en = JSON.parse(read('src/locales/en.json'))
  assert.equal(zh.agent.cbCreditsActionHint, '积分余额、明细与充值由 WorkBuddy 官方账号中心提供')
  for (const key of ['cbCreditsAction', 'cbCreditsActionHint', 'cbCreditsOpenFailed']) {
    assert.ok(zh.agent[key], `zh ${key}`)
    assert.ok(en.agent[key], `en ${key}`)
  }

  const source = read(WB_API_SETTING)
  assert.match(source, /<AccountLoginSection[\s\S]{0,1600}:account-action="accountAction"/)
  assert.match(source, /@action="openAccountAction"/)
  const normalized = source.replace(/\r\n/g, '\n')
  const start = normalized.indexOf('function openAccountAction(')
  const end = normalized.indexOf('\n}\n', start) + 2
  assert.ok(start >= 0 && end > start)
  const fnSource = normalized.slice(start, end)
  const makeHandler = ({ windowObj, errors, t = key => `T:${key}` }) => new Function(
    'accountAction', 'window', 'ElMessage', 't',
    `${fnSource}\nreturn openAccountAction;`,
  )(action, windowObj, { error: message => errors.push(message) }, t)

  const opened = []
  const errors = []
  const handler = makeHandler({
    windowObj: { electronAPI: { openExternalWindow: url => { opened.push(url) } } },
    errors,
  })
  handler(action)
  assert.deepEqual(opened, ['https://www.codebuddy.cn/profile/plan'])
  assert.deepEqual(errors, [])

  // API 缺失 / 抛异常 / Promise 拒绝时给出错误提示且不崩溃
  const missingErrors = []
  makeHandler({ windowObj: {}, errors: missingErrors })(action)
  assert.deepEqual(missingErrors, ['T:agent.cbCreditsOpenFailed'])
  const throwingErrors = []
  makeHandler({
    windowObj: { electronAPI: { openExternalWindow: () => { throw new Error('open failed') } } },
    errors: throwingErrors,
  })(action)
  assert.deepEqual(throwingErrors, ['T:agent.cbCreditsOpenFailed'])
  const rejectedErrors = []
  makeHandler({
    windowObj: { electronAPI: { openExternalWindow: () => Promise.resolve({ ok: false, error: 'no-handler' }) } },
    errors: rejectedErrors,
  })(action)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(rejectedErrors, ['T:agent.cbCreditsOpenFailed'])
})

test('WorkBuddy preserves user model order when default model is not index 0 across adapter and composer runtime', async () => {
  const written = writeCodebuddyChannelProvider({
    name: 'Ordered WB',
    url: 'https://api.example.invalid/v1',
    key: 'sk-wb',
    model: 'GLM-5.4',
    models: ['GLM-5.3', 'GLM-5.4', 'GLM-5.5'],
    effort: 'high',
    permissionMode: 'auto',
    api: 'openai-responses',
    settingsConfig: {
      vendor: 'WorkBuddy',
      models: [{ id: 'GLM-5.3', custom: 1 }, { id: 'GLM-5.4', custom: 2 }],
    },
  }, { provider: null })
  assert.equal(written.model, 'GLM-5.4')
  assert.deepEqual(written.models, ['GLM-5.3', 'GLM-5.4', 'GLM-5.5'])
  assert.deepEqual(written.settingsConfig.models.map(item => item.id), ['GLM-5.3', 'GLM-5.4', 'GLM-5.5'])

  const reopened = readCodebuddyChannelProvider(written)
  assert.equal(reopened.model, 'GLM-5.4')
  assert.deepEqual(reopened.models, ['GLM-5.3', 'GLM-5.4', 'GLM-5.5'])

  // WorkBuddy 不应劫持 getModelRuntime（否则会屏蔽未显式选模型会话的 metrics 型号跟随），
  // 由共享壳 availableModelOptions 优先按 modelOptions/models 保序并在未配置时返回空。
  assert.equal(codeBuddyPanelProfile.getModelRuntime, undefined)
  const { resolveComposerOptions } = await import('../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs')
  const ordered = resolveComposerOptions({
    configured: ['GLM-5.3', 'GLM-5.4', 'GLM-5.5', 'GLM-5.4', ''],
    unavailable: false,
  })
  assert.deepEqual(ordered.map(opt => opt.id), ['GLM-5.3', 'GLM-5.4', 'GLM-5.5'])
  assert.deepEqual(resolveComposerOptions({
    configured: ['GLM-5.3', 'GLM-5.4', 'GLM-5.4'],
    unavailable: true,
  }), [])
})
