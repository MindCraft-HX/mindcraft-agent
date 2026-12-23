import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import { claudePanelProfile } from '../packages/agent/src/components/claudeCode/panelProfile.mjs'
import {
  buildClaudeShellProfile,
  claudeShellIpc,
  disposeClaudeShellAdapters,
} from '../packages/agent/src/components/claudeCode/shellAdapters.mjs'
import { bindClaudeRuntime, claudeRuntime, loadClaudeSupportedModels } from '../packages/agent/src/components/claudeCode/utils/claudePanelRuntime.mjs'
import {
  claudeChannelAdapter,
  readClaudeChannelProvider,
  writeClaudeChannelProvider,
  validateClaudeChannelDraft,
  sanitizeClaudeSettingsConfig,
  syncClaudeConfigFromDraft,
} from '../packages/agent/src/components/claudeCode/utils/channelAdapter.mjs'
import { dispatchClaudeCommand, CLAUDE_LOCAL_COMMANDS } from '../packages/agent/src/components/claudeCode/utils/claudeCommands.mjs'

const read = relative => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8')

test('Claude panel profile declares the shared-shell contract fields', () => {
  const p = claudePanelProfile
  assert.equal(p.provider, 'claude')
  assert.equal(p.agentKey, 'claudeCode')
  assert.equal(p.sessionPrefix, 'session-')
  assert.equal(p.runtimeField, '_claudeRuntimeState')
  assert.equal(p.title, 'Claude Code')
  assert.deepEqual(p.runModes.map(m => m.id), ['edit_automatically', 'ask_before_edits', 'plan_mode'])
  assert.equal(p.defaultRunMode, 'edit_automatically')
  assert.equal(p.query.runModeField, 'runMode')
  assert.equal(p.query.effortField, 'effort')
  assert.deepEqual(p.toolbar, { runMode: true, effort: true, sessionOptions: true })
  assert.deepEqual(p.slashPopup, { visible: 'always', loading: true })
  assert.equal(p.modelPalette.showThinking, true)
  assert.equal(p.capabilities.images, true)
  assert.equal(p.capabilities.topBar, true)
  assert.equal(p.capabilities.sessionInstruction, true)
  assert.equal(p.capabilities.thinking, true)
  assert.equal(p.capabilities.compact, true)
  assert.equal(p.capabilities.sessionModel, false)
  assert.equal(p.capabilities.orchestration, true)
  assert.equal(p.capabilities.git, true)
  assert.deepEqual(Object.keys(p.entries), ['plugins', 'skills', 'sessionInstruction'])
  assert.equal(p.entries.skills.apiPrefix, 'skills')
  assert.equal(p.sessionControls.controls.length, 1)
  assert.equal(p.sessionControls.controls[0].id, 'permissionPolicy')
  assert.equal(p.sessionControls.controls[0].kind, 'readonly')
  assert.equal(p.sessionControls.controls[0].valueLabelKeys.read_only, 'settings.permReadonly')
  assert.equal(p.statusBar.modelDisplay, 'short')
  assert.equal(p.statusBar.showModel, false)
  assert.equal(p.history.maxMessages, 60)
  assert.equal(p.history.pageSize, 60)
  assert.equal(p.history.notAcceptedField, '_claudeNotAccepted')
  assert.equal(p.listPolicy.onDeleteActive, 'activate-adjacent')
  assert.equal(p.projectSettings, false)
  assert.deepEqual(p.navigation.jumpTargets, { codex: 'codex', antigravity: 'antigravity', codeBuddy: 'codeBuddy' })
  assert.equal(p.channelAdapter.read, claudeChannelAdapter.read)
  assert.equal(p.channelAdapter.write, claudeChannelAdapter.write)
  assert.equal(p.channelAdapter.validate, claudeChannelAdapter.validate)
  assert.equal(p.channelAdapter.cleanProvider, claudeChannelAdapter.cleanProvider)
  assert.equal(p.channel.apiFormats.length, 0)
  assert.equal(p.settings.options.enabled, true)
  assert.equal(p.settings.channelRepair.enabled, true)
  assert.equal(p.settings.channelRepair.labelKey, 'settings.claudeRepairConfig')
  assert.equal(p.settings.environment.resultKey, 'claude')
  assert.equal(p.settings.environment.ipc.installCli, 'claudeInstallClaudeCode')
  assert.equal(p.settings.environment.ipc.checkEnvironment, 'claudeCheckEnvironment')
  assert.equal(p.firstUseCheck.run.length >= 0, true)
  assert.equal(typeof p.commands.dispatch, 'function')
  assert.deepEqual(p.commands.hidden, ['clear'])
})

test('Claude shell profile wires composables and direct ipc function adapters', () => {
  const shell = buildClaudeShellProfile(claudePanelProfile)
  assert.equal(shell.composables.stream, claudePanelProfile.composables.stream)
  assert.equal(shell.composables.tabs, claudePanelProfile.composables.tabs)
  assert.equal(shell.composables.history, claudePanelProfile.composables.history)
  assert.equal(claudePanelProfile.ipc.agentQuery, claudeShellIpc.agentQuery)
  assert.equal(claudePanelProfile.ipc.scanSessions, claudeShellIpc.scanSessions)
  assert.equal(claudePanelProfile.ipc.getSession, claudeShellIpc.getSession)
  assert.equal(claudePanelProfile.ipc.renameSession, claudeShellIpc.renameSession)
  assert.equal(claudePanelProfile.ipc.deleteSession, claudeShellIpc.deleteSession)
  assert.equal(claudePanelProfile.ipc.onAgentMetrics, claudeShellIpc.onAgentMetrics)
  assert.equal(claudePanelProfile.ipc.respondPermission, claudeShellIpc.respondPermission)
  assert.equal(claudePanelProfile.ipc.onOrchestrateEnsureSession, 'onClaudeOrchestrateEnsureSession')
  assert.equal(claudePanelProfile.metrics.adapter.finalRank({ inputTokens: 1 }), null)
  assert.equal(claudePanelProfile.metrics.adapter.pickTurnTokens({ inputTokens: 1 }), null)
})

test('Claude permission policy is readonly and thinking toggles via IPC', async () => {
  const control = claudePanelProfile.sessionControls.controls[0]
  assert.equal(control.kind, 'readonly')
  assert.equal(control.set, undefined)
  assert.equal(control.get({ tab: { _permissionPolicy: 'read_only' } }), 'read_only')
  assert.equal(control.get({ defaults: { permissionPolicy: 'allow_all' } }), 'allow_all')
  assert.equal(control.get({}), 'ask')

  const calls = []
  const ctx = { invoke: async (name, value) => { calls.push([name, value]); return { success: true } }, defaults: { thinking: true } }
  assert.equal(claudePanelProfile.thinking.get(ctx), true)
  assert.equal(await claudePanelProfile.thinking.set(ctx, false), true)
  assert.deepEqual(calls, [['setThinkingEnabled', false]])
  assert.equal(ctx.defaults.thinking, false)
  assert.equal(claudePanelProfile.thinking.get(ctx), false)
})

test('Claude local commands follow the dispatch protocol and open managers', async () => {
  assert.deepEqual(CLAUDE_LOCAL_COMMANDS.map(c => c.cmd), ['/memory', '/plugins', '/skills', '/commands'])
  assert.deepEqual(claudePanelProfile.commands.hidden, ['clear'])
  assert.equal(await dispatchClaudeCommand({ cmd: '/model' }, {}), null)
  assert.equal(await dispatchClaudeCommand({ cmd: '/unknown' }, {}), null)

  const tab = { id: 'chat-1', sessionId: 's1', messages: [] }
  const opened = []
  const prevManagerRefs = { ...claudeRuntime.managerRefs }
  const prevHistory = claudeRuntime.history
  claudeRuntime.managerRefs.plugins = { open: () => opened.push('plugins') }
  claudeRuntime.managerRefs.skills = { open: () => opened.push('skills') }
  claudeRuntime.history = { saveHistory: () => {} }
  try {
    const ctx = { tab, project: { cwd: 'D:/proj', chats: [tab] }, t: key => `t:${key}` }
    assert.deepEqual(await dispatchClaudeCommand({ cmd: '/plugins' }, ctx), { outcome: 'done' })
    assert.deepEqual(await dispatchClaudeCommand({ cmd: '/skills' }, ctx), { outcome: 'done' })
    assert.deepEqual(opened, ['plugins', 'skills'])
    assert.equal(tab.messages.at(-1).text, 't:agent.openingSkills')

    const clear = await dispatchClaudeCommand({ cmd: '/clear' }, ctx)
    assert.deepEqual(clear, { outcome: 'done' })
    assert.match(tab.messages.at(-1).text, /\/clear/)

    const compact = await dispatchClaudeCommand({ cmd: '/compact' }, ctx)
    assert.deepEqual(compact, { outcome: 'passthrough' })
    assert.equal(tab._awaitingCompactResult, true)
  } finally {
    claudeRuntime.managerRefs.plugins = prevManagerRefs.plugins ?? null
    claudeRuntime.managerRefs.skills = prevManagerRefs.skills ?? null
    claudeRuntime.history = prevHistory
  }
})

test('Claude channel adapter maps four tiers (haiku/sonnet/opus/fable) and removes reasoning slot', () => {
  const draft = readClaudeChannelProvider({
    id: 'p1',
    name: 'MindCraft',
    key: '',
    hasApiKey: true,
    url: 'https://api.example.com/api',
    model: 'sonnet-model',
    models: ['sonnet-model', 'opus-model'],
    website: 'https://example.com',
    language: 'en-US',
    effortLevel: 'high',
    permissionPolicy: 'allow_all',
    selectedTier: 'opus',
    tierModels: {
      haiku: 'haiku-model',
      sonnet: 'sonnet-model',
      opus: 'opus-model',
      fable: 'fable-model',
      reasoning: 'legacy-reasoning',
    },
    config: {
      env: {
        ANTHROPIC_REASONING_MODEL: 'legacy-reasoning',
        ANTHROPIC_DEFAULT_FABLE_MODEL: 'fable-model',
        CUSTOM_FLAG: '1',
      },
    },
  })
  assert.equal(draft.name, 'MindCraft')
  // 旧版/主档位语义：draft.model 始终是主档位槽位里的真实模型 ID。
  assert.equal(draft.model, 'opus-model')
  assert.deepEqual(draft.tierModels, {
    haiku: 'haiku-model',
    sonnet: 'sonnet-model',
    opus: 'opus-model',
    fable: 'fable-model',
  })
  assert.equal('reasoning' in draft.tierModels, false)
  assert.equal(draft.selectedTier, 'opus')
  assert.equal(draft.language, 'en-US')
  assert.equal(draft.effortLevel, 'high')
  assert.equal(draft.permissionPolicy, 'allow_all')
  // 旧版 Claude 表单不再把档位模型铺成“其他模型”，draft.models 仅保留主档位模型。
  assert.equal(draft.otherModels, undefined)
  assert.deepEqual(draft.models, ['opus-model'])

  const row = writeClaudeChannelProvider({
    ...draft,
    key: 'sk-custom',
    url: 'https://api.example.com/api',
    tierModels: {
      haiku: 'h1',
      sonnet: 's1',
      opus: 'o1',
      fable: 'f1',
      reasoning: 'should-drop',
    },
    selectedTier: 'fable',
    effortLevel: 'max',
  })
  assert.deepEqual(row.tierModels, { haiku: 'h1', sonnet: 's1', opus: 'o1', fable: 'f1' })
  assert.equal(row.tierModels.reasoning, undefined)
  assert.equal(row.config.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'h1')
  assert.equal(row.config.env.ANTHROPIC_DEFAULT_SONNET_MODEL, 's1')
  assert.equal(row.config.env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'o1')
  assert.equal(row.config.env.ANTHROPIC_DEFAULT_FABLE_MODEL, 'f1')
  assert.equal(row.config.env.ANTHROPIC_REASONING_MODEL, undefined)
  // 配置 JSON 的 model / ANTHROPIC_MODEL 都与主档位槽位实际模型 ID 一致。
  assert.equal(row.config.env.ANTHROPIC_MODEL, 'f1')
  assert.equal(row.config.model, 'f1')
  assert.equal(row.model, 'f1')
  assert.equal(row.config.effortLevel, 'max')
  assert.equal(row.effortLevel, 'max')
  assert.equal('effort' in row, false)
  assert.equal(row.selectedTier, 'fable')

  const synced = syncClaudeConfigFromDraft({
    key: 'sk-ant-official',
    url: '',
    selectedTier: 'sonnet',
    tierModels: { fable: 'f1', reasoning: 'old' },
    effortLevel: 'low',
    config: { env: { ANTHROPIC_REASONING_MODEL: 'old', ANTHROPIC_DEFAULT_OPUS_MODEL: 'old-opus' }, custom: true },
  })
  assert.equal(synced.env.ANTHROPIC_DEFAULT_FABLE_MODEL, 'f1')
  assert.equal('ANTHROPIC_REASONING_MODEL' in synced.env, false)
  assert.equal('ANTHROPIC_DEFAULT_OPUS_MODEL' in synced.env, false)
  assert.equal(synced.custom, true)
  // 主档位槽位为空时不再写陈旧 tier 名 sonnet，也不写 ANTHROPIC_MODEL。
  assert.equal(synced.model, undefined)
  assert.equal(synced.env.ANTHROPIC_MODEL, undefined)
  assert.equal(synced.effortLevel, 'low')

  const sanitized = sanitizeClaudeSettingsConfig({ apiKey: 'secret', key: 'secret', language: 'zh-CN', env: { ANTHROPIC_AUTH_TOKEN: 'secret', KEEP: '1' } })
  assert.equal(sanitized.apiKey, undefined)
  assert.equal(sanitized.key, undefined)
  assert.equal(sanitized.language, undefined)
  assert.deepEqual(sanitized.env, { KEEP: '1' })

  assert.deepEqual(validateClaudeChannelDraft({ name: '', key: '', url: '' }, { hadApiKey: false }), { key: 'agent.channelNameRequired', params: {} })
  assert.deepEqual(validateClaudeChannelDraft({ name: 'x', key: '', url: '' }, { hadApiKey: false }), { key: 'agent.apiKeyRequired', params: {} })
  assert.equal(validateClaudeChannelDraft({ name: 'x', key: 'sk-custom', url: '' }, {}).key, 'settings.pleaseSetBaseUrl')
  assert.equal(validateClaudeChannelDraft({ name: 'x', key: 'sk-ant-official', url: '' }, {}), null)
  assert.equal(validateClaudeChannelDraft({ name: 'x', key: 'sk-custom', url: 'https://a', _configError: 'bad' }, {}).key, 'settings.configJsonFormatError')
  assert.equal(validateClaudeChannelDraft({ name: 'x', key: 'sk-custom', url: 'https://a', _configError: '' }, {}), null)

  const cleaned = claudeChannelAdapter.cleanProvider({ ...row, clearApiKey: true, _configError: '', effort: 'high', otherModels: ['x'] })
  assert.equal('clearApiKey' in cleaned, false)
  assert.equal('_configError' in cleaned, false)
  assert.equal('effort' in cleaned, false)
  assert.equal('otherModels' in cleaned, false)
})

test('Claude channel adapter migrates legacy tierModels into declared model candidates and keeps model/models aligned', () => {
  const legacyDraft = readClaudeChannelProvider({
    selectedTier: 'opus',
    tierModels: { sonnet: 'sonnet-legacy', opus: 'opus-legacy', fable: 'fable-legacy' },
    config: { model: 'opus' },
  })
  assert.equal(legacyDraft.model, 'opus-legacy')
  assert.equal(legacyDraft.selectedTier, 'opus')
  assert.equal(legacyDraft.otherModels, undefined)
  assert.deepEqual(legacyDraft.models, ['opus-legacy'])

  const saved = writeClaudeChannelProvider({
    ...legacyDraft,
    name: 'Migrated',
    key: 'sk-ant-migrated',
    url: 'https://api.example.invalid',
    otherModels: ['extra-model'],
  })
  assert.equal(saved.model, 'opus-legacy')
  assert.equal(saved.selectedTier, 'opus')
  // 旧档位映射全部保留；额外历史模型仍保留在 models 里但不作为旧版档位入口。
  assert.deepEqual(saved.models, ['opus-legacy', 'sonnet-legacy', 'fable-legacy', 'extra-model'])
  assert.deepEqual(saved.tierModels, { haiku: '', sonnet: 'sonnet-legacy', opus: 'opus-legacy', fable: 'fable-legacy' })
  assert.equal(saved.config.env.ANTHROPIC_MODEL, 'opus-legacy')
  assert.equal(saved.config.model, 'opus-legacy')
  assert.equal(saved.config.env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'sonnet-legacy')
  assert.equal(saved.config.env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'opus-legacy')
  assert.equal(saved.config.env.ANTHROPIC_DEFAULT_FABLE_MODEL, 'fable-legacy')

  // 只填分档映射的旧渠道：保存时档位模型同样并入 models，主模型取主档位槽位
  const tiersOnly = writeClaudeChannelProvider({
    name: 'TiersOnly',
    key: 'sk-ant-tiers',
    url: 'https://api.example.invalid',
    model: '',
    otherModels: [],
    selectedTier: 'sonnet',
    tierModels: { haiku: 'h-model', sonnet: 's-model', opus: 'o-model', fable: 'f-model' },
    config: {},
  })
  assert.equal(tiersOnly.model, 's-model')
  assert.deepEqual(tiersOnly.models, ['s-model', 'h-model', 'o-model', 'f-model'])
  const reread = readClaudeChannelProvider(tiersOnly)
  assert.equal(reread.model, 's-model')
  assert.equal(reread.selectedTier, 'sonnet')
  assert.equal(reread.otherModels, undefined)
  assert.deepEqual(reread.models, ['s-model'])

  const tierMappingSource = read('packages/agent/src/components/claudeCode/components/ChannelTierMapping.vue')
  assert.match(tierMappingSource, /tier-input-\$\{tier\}/)
  assert.match(tierMappingSource, /tier-main-select/)
  assert.match(tierMappingSource, /const TIER_KEYS = \['haiku', 'sonnet', 'opus', 'fable'\]/)
  assert.match(tierMappingSource, /写入配置 JSON 的 model 与 ANTHROPIC_MODEL/)
})

test('Claude first-use check reports missing CLI/API key and opens settings on confirm', async () => {
  const opened = []
  bindClaudeRuntime({ openSettings: () => opened.push('settings') })
  let confirmPayload = null
  await claudePanelProfile.firstUseCheck.run({
    invoke: async (name) => ({
      checkEnvironment: { claude: { installed: false } },
      getApiConfig: { hasApiKey: false },
    }[name]),
    t: (key, params) => (params ? `${key}:${params.items}` : key),
    confirm: async (payload) => { confirmPayload = payload; return true },
  })
  assert.match(confirmPayload.message, /agent\.claudeNotInstalled/)
  assert.match(confirmPayload.message, /agent\.apiKeyNotConfigured/)
  assert.deepEqual(opened, ['settings'])

  let secondConfirm = false
  await claudePanelProfile.firstUseCheck.run({
    invoke: async (name) => ({
      checkEnvironment: { claude: { installed: true } },
      getApiConfig: { hasApiKey: true },
    }[name]),
    t: key => key,
    confirm: async () => { secondConfirm = true; return true },
  })
  assert.equal(secondConfirm, false)
})

test('Claude wrapper and settings use the shared shell/settings and drop switch-agent remnants', () => {
  const wrapper = read('packages/agent/src/components/claudeCode/index.vue')
  assert.match(wrapper, /<CliAgentPanelShell/)
  assert.match(wrapper, /panelProfile\.mjs/)
  assert.match(wrapper, /shellAdapters\.mjs/)
  assert.match(wrapper, /:settings-component="APISetting"/)
  assert.match(wrapper, /:message-item-component="ClaudeMessageItem"/)
  assert.doesNotMatch(wrapper, /ClaudePanelMessageBridge|PublicMessageList\.props\.messageItemComponent\.default/)
  assert.doesNotMatch(wrapper, /ClaudeTaskBar/, 'sticky TaskPanel is provided by shared CliAgentPanelShell default slot')
  assert.match(wrapper, /#dialogs/)
  assert.doesNotMatch(wrapper, /switchToCodex|emit\('switchAgent'\)|codehubSwitchToAgent/)
  assert.doesNotMatch(wrapper, /InputToolbar|SelectModel|SlashPopup|MentionPopup|ClaudeToolbar|HistorySidebar|ProjectTabs|ConfirmDialog|useSlashCommands/)

  const apiSetting = read('packages/agent/src/components/claudeCode/components/APISetting.vue')
  for (const shared of [
    'SettingsPageShell',
    'CliEnvironmentSetting',
    'SettingsOptionsSection',
    'ProviderChannelsSettings',
    'ChannelTierMapping',
    'ClaudeChannelFields',
  ]) {
    assert.match(apiSetting, new RegExp(shared), `APISetting should use ${shared}`)
  }
  assert.match(apiSetting, /#title-actions/)
  assert.match(apiSetting, /#row-actions/)
  assert.match(apiSetting, /#fields-extra/)
  assert.match(apiSetting, /#permissions/)
  // 旧版 Claude 模型区通过公共表单 #model-slots 插槽整块接管（四档 + 主档位）。
  assert.match(apiSetting, /#model-slots="\{ draft \}"/)
  assert.doesNotMatch(apiSetting, /#model-advanced/)
  assert.doesNotMatch(apiSetting, /ProviderForm/)
  // 编辑已存渠道时取含真实 Key 的完整行。
  assert.match(apiSetting, /getFull:\s*\(\)\s*=>\s*window\.electronAPI\?\.claudeGetProviders\?\.\(\)/)
})

test('Claude shell ipc adapters convert query payloads without mutating electronAPI or Object.prototype', async () => {
  const calls = []
  const protoKeysBefore = Reflect.ownKeys(Object.prototype)
  const api = Object.freeze({
    claudeAgentQuery: async payload => { calls.push(['query', payload]); return { accepted: true } },
    claudePermissionResponse: async payload => { calls.push(['perm', payload]); return { ok: true } },
    claudeRenameSession: async payload => { calls.push(['rename', payload]); return { success: true } },
    claudeDeleteSessionFile: async path => { calls.push(['delete', path]); return { success: true } },
    onClaudeAgentMetrics: () => () => {},
  })
  const prevWindow = globalThis.window
  globalThis.window = { electronAPI: api }
  const tab = {
    id: 'chat-1',
    sessionId: 's1',
    cliSessionId: 'cli-1',
    name: '会话名',
    cwd: 'D:/proj',
    messages: [],
    runMode: 'edit_automatically',
    taskState: undefined,
  }
  claudeRuntime.history = {
    projects: { value: [{ id: 'p1', cwd: 'D:/proj', chats: [tab] }] },
    saveHistory: () => {},
  }
  try {
    for (const slot of [
      'scanSessions', 'getSession', 'agentQuery',
      'onAgentMetrics', 'renameSession', 'deleteSession', 'respondPermission',
    ]) {
      assert.equal(typeof claudePanelProfile.ipc[slot], 'function', `ipc.${slot} is a function adapter`)
    }
    const result = await claudePanelProfile.ipc.agentQuery({
      sessionId: 's1',
      prompt: 'hello',
      images: [{ base64: 'abc', mediaType: 'image/png', name: 'a.png' }],
      model: 'm1',
      effort: 'high',
    })
    assert.deepEqual(result, { accepted: true })
    const payload = calls.find(([kind]) => kind === 'query')[1]
    assert.equal(payload.prompt, 'hello')
    assert.equal(payload.sessionName, '会话名')
    assert.equal(payload.cwd, 'D:/proj')
    assert.equal(payload.sessionId, 's1')
    assert.equal(payload.model, 'm1')
    assert.equal(payload.effort, 'high')
    assert.equal(payload.runMode, 'edit_automatically')
    assert.equal(payload.images[0].dataUrl, 'data:image/png;base64,abc')

    await claudePanelProfile.ipc.renameSession({ sessionId: 'cli-1', title: '新名字' })
    assert.deepEqual(calls.find(([kind]) => kind === 'rename')[1], { sessionId: 'cli-1', title: '新名字', cwd: 'D:/proj' })

    await claudePanelProfile.ipc.respondPermission({ sessionId: 's1', requestId: 'r1', optionId: 'allow' })
    assert.deepEqual(calls.find(([kind]) => kind === 'perm')[1], { sessionId: 's1', requestId: 'r1', allowed: true })

    assert.equal('claudeShellAgentQuery' in api, false)
    assert.deepEqual(Reflect.ownKeys(Object.prototype), protoKeysBefore)
  } finally {
    disposeClaudeShellAdapters()
    globalThis.window = prevWindow
    claudeRuntime.history = null
  }
})

test('Claude model options only expose channel models (no SDK slots) and stay empty when unconfigured', async () => {
  const prevDefaults = claudeRuntime.lastDefaults
  const prevSupported = claudeRuntime.supportedModels
  const prevWindow = globalThis.window
  const sdkTiers = [
    { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: '$3 / $15', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { value: 'fable', resolvedModel: 'claude-fable-5-1', displayName: 'Fable', description: 'Fable', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet', description: 'Sonnet', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: 'Opus', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku', description: 'Haiku', supportedEffortLevels: ['low', 'medium'] },
  ]
  globalThis.window = {
    electronAPI: {
      claudeGetSupportedModels: async () => ({ source: 'cli', ok: true, tiers: sdkTiers }),
    },
  }
  try {
    // SDK 槽位数据仍加载并保留给分档映射 / effort（不会混进模型候选）。
    const sdk = await loadClaudeSupportedModels({ force: true })
    assert.equal(sdk.tiers.length, 5)
    assert.equal(claudeRuntime.supportedModels.tiers[0].resolvedModel, 'claude-opus-5-5')

    const configuredInvoke = async key => ({
      getApiConfig: { hasApiKey: true, source: 'active-provider' },
      getModel: 'claude-sonnet-4-5',
      getEffortLevel: 'high',
      getSelectedTier: 'sonnet',
      getTierModels: { haiku: 'claude-haiku-4-5', sonnet: 'claude-sonnet-4-5', opus: 'claude-opus-4-1', fable: '' },
      getPermissionPolicy: 'ask',
      getThinkingEnabled: true,
      getPublicProviders: {
        providers: [{ model: 'claude-sonnet-4-5', models: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-haiku-4-5'] }],
        activeIdx: 0,
      },
    }[key])
    const defaults = await claudePanelProfile.loadDefaults({ invoke: configuredInvoke })
    assert.equal(defaults.hasApiKey, true)
    // 候选 = 渠道档位槽位映射出的真实模型 ID（haiku/sonnet/opus/fable 顺序），不再混入其他模型。
    assert.deepEqual(defaults.models, ['claude-haiku-4-5', 'claude-sonnet-4-5', 'claude-opus-4-1'])
    const runtime = claudePanelProfile.getModelRuntime({ tab: { model: 'claude-opus-4-1' } })
    assert.deepEqual(runtime.options.map(option => option.id), ['claude-haiku-4-5', 'claude-sonnet-4-5', 'claude-opus-4-1'])
    assert.equal(runtime.options.some(option => /^claude-(opus|sonnet|haiku|fable)-5-5$/.test(option.id)), false, 'SDK resolvedModel must not enter ModelPalette')
    assert.equal(runtime.options.every(option => !option.name && !option.desc), true, 'channel models carry no SDK English description')
    assert.equal(runtime.currentValue, 'claude-opus-4-1')

    // 未配置渠道：即使旧 getModel 仍有值，runtime options 也必须为空，让壳显示“未配置”并禁用。
    const unconfiguredInvoke = async key => ({
      getApiConfig: { hasApiKey: false, source: 'none' },
      getModel: 'claude-sonnet-4-5',
      getEffortLevel: 'medium',
      getSelectedTier: 'sonnet',
      getTierModels: { haiku: 'claude-haiku-4-5', sonnet: 'claude-sonnet-4-5', opus: 'claude-opus-4-1', fable: '' },
      getPermissionPolicy: 'ask',
      getThinkingEnabled: true,
      getPublicProviders: { providers: [], activeIdx: -1 },
    }[key])
    await claudePanelProfile.loadDefaults({ invoke: unconfiguredInvoke })
    assert.deepEqual(claudePanelProfile.getModelRuntime({ tab: {} }).options, [])
    assert.deepEqual(claudePanelProfile.getModelRuntime({ tab: { model: 'claude-sonnet-4-5' } }).options, [])

    // 静态声明仍是五档；但实际给当前模型的可选项按 SDK 每个档位的 supportedEffortLevels 收窄。
    assert.deepEqual(claudePanelProfile.effort.options.map(option => option.id), ['low', 'medium', 'high', 'xhigh', 'max'])
    const opusRuntime = claudePanelProfile.getEffortRuntime({ tab: { model: 'claude-opus-4-1' } })
    assert.deepEqual(opusRuntime.options.map(option => option.id), ['low', 'medium', 'high', 'xhigh', 'max'])
    assert.equal(opusRuntime.tier, 'opus')
    assert.equal(opusRuntime.source, 'model')
    const haikuRuntime = claudePanelProfile.getEffortRuntime({ tab: { model: 'claude-haiku-4-5' } })
    assert.deepEqual(haikuRuntime.options.map(option => option.id), ['low', 'medium'])
    assert.equal(haikuRuntime.tier, 'haiku')
    assert.equal(haikuRuntime.source, 'model')
    assert.deepEqual(haikuRuntime.options.map(option => option.labelKey), ['slashCmd.effortLow', 'slashCmd.effortMedium'])

    // 切到 haiku：当前 max 不在新模型支持列表里 → 夹取到最近的 medium，并保持原始英文值。
    const switched = { model: 'claude-opus-4-1', effort: 'max', modelTier: 'opus' }
    claudePanelProfile.onModelChange({ tab: switched, model: 'claude-haiku-4-5' })
    assert.equal(switched.model, 'claude-haiku-4-5')
    assert.equal(switched.modelTier, 'haiku')
    assert.equal(switched.effort, 'medium')
    // 目标模型不支持的档位即使绕过界面直接写入，也不保留非法值。
    claudePanelProfile.onEffortChange({ tab: switched, effort: 'max' })
    assert.equal(switched.effort, 'medium')
    // 中文只用于展示；中文标签不会被写入会话档位。
    claudePanelProfile.onEffortChange({ tab: switched, effort: '最大' })
    assert.equal(switched.effort, null)

    // 主进程静态兜底（source=static）不冒充各模型真实能力：回退到既有静态五档。
    claudeRuntime.supportedModels = { ok: false, source: 'static', tiers: sdkTiers.map(t => ({ ...t, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] })) }
    const fallbackRuntime = claudePanelProfile.getEffortRuntime({ tab: { model: 'claude-haiku-4-5' } })
    assert.equal(fallbackRuntime.source, 'fallback')
    assert.deepEqual(fallbackRuntime.options.map(option => option.id), ['low', 'medium', 'high', 'xhigh', 'max'])
    claudeRuntime.supportedModels = null
    const noCatalogRuntime = claudePanelProfile.getEffortRuntime({ tab: { model: 'claude-haiku-4-5' } })
    assert.equal(noCatalogRuntime.source, 'fallback')
    assert.deepEqual(noCatalogRuntime.options.map(option => option.id), ['low', 'medium', 'high', 'xhigh', 'max'])
  } finally {
    claudeRuntime.lastDefaults = prevDefaults
    claudeRuntime.supportedModels = prevSupported
    globalThis.window = prevWindow
  }
})
