import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { computed, ref } from 'vue'

import {
  isConfigurationSendRejection,
  resolveComposerOptions,
  resolveEffortOptions,
} from '../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs'
import { antigravityPanelProfile } from '../packages/agent/src/components/antigravity/panelProfile.mjs'
import { presentRunModes } from '../packages/agent/src/components/agentCommon/utils/runModePresentation.mjs'
import { codeBuddyPanelProfile } from '../packages/agent/src/components/codeBuddy/panelProfile.mjs'
import { codexPanelProfile } from '../packages/agent/src/components/codeX/panelProfile.mjs'
import { resolveAntigravitySendRejection } from '../packages/agent/src/components/antigravity/utils/sendRejectionModel.mjs'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc')
const SHELL = 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'

function resolveShellComposer(profile, { defaults = {}, loadFailed = false, tab = {} } = {}) {
  const source = fs.readFileSync(SHELL, 'utf8')
  // 面板级能力状态 → 模型 / 档位 / 运行模式的可选项 → 占位文案：输入框这一段的全部派生状态。
  const start = source.indexOf('const panelCapabilities = ref(null)')
  const end = source.indexOf('async function sendMessage(', start)
  assert.ok(start >= 0 && end > start, 'composer option declarations must remain inspectable')
  const activeTab = ref(tab)
  const providerDefaults = ref(defaults)
  const defaultModel = ref(defaults.model || '')
  const modelDefaultsLoadFailed = ref(loadFailed)
  return new Function(
    'profile', 'activeTab', 'providerDefaults', 'defaultModel', 'modelDefaultsLoadFailed',
    'computed', 'ref', 'resolveEffortOptions', 'resolveComposerOptions', 'presentRunModes', 't',
    `${source.slice(start, end)}\nreturn {
      panelCapabilities, availableModelOptions, availableEffortOptions, availableRunModes,
      runtimeModelValue, composerUsesFallbackOptions, composerPlaceholderKey,
      modelSelectorPlaceholder, effortSelectorPlaceholder,
    };`,
  )(
    profile, activeTab, providerDefaults, defaultModel, modelDefaultsLoadFailed,
    computed, ref, resolveEffortOptions, resolveComposerOptions, presentRunModes, key => key,
  )
}

test('runtime options stay authoritative; configured and static choices are fallback-only', () => {
  assert.deepEqual(resolveComposerOptions({
    runtime: [{ id: 'runtime-model', name: 'Runtime' }],
    configured: ['configured-model'],
    fallback: ['static-model'],
  }), [{ id: 'runtime-model', name: 'Runtime' }])

  const fallback = resolveComposerOptions({
    runtime: [],
    configured: ['configured-model', 'configured-model', ''],
    fallback: [{ id: 'configured-model' }, { id: 'static-model' }, { id: '', labelKey: 'agent.cbModelDefault' }],
  })
  assert.deepEqual(fallback.map(option => option.id), ['configured-model', 'static-model', ''])
  assert.equal(fallback[2].labelKey, 'agent.cbModelDefault', 'an explicit empty CLI-default option remains visible')
})

test('the request model matches runtime, then session, then configured, and never a fabricated static model', () => {
  const source = fs.readFileSync(SHELL, 'utf8')
  const start = source.indexOf('function modelForTab(tab) {')
  const end = source.indexOf('\n}', start)
  assert.ok(start >= 0 && end > start)
  const defaultModel = { value: '' }
  const profile = {
    // Declared on purpose: the shell must not reach for a hard-coded choice when nothing is configured.
    fallbackModelOptions: [{ id: 'static-model' }],
    getModelRuntime: () => ({ currentValue: '' }),
  }
  const modelForTab = new Function(
    'profile', 'defaultModel', 'panelCapabilities',
    `${source.slice(start, end + 2)}\nreturn modelForTab;`,
  )(profile, defaultModel, ref(null))
  assert.equal(modelForTab({ model: '' }), '')
  defaultModel.value = 'configured-model'
  assert.equal(modelForTab({ model: '' }), 'configured-model')
  assert.equal(modelForTab({ model: 'session-model' }), 'session-model')
  profile.getModelRuntime = () => ({ currentValue: 'runtime-model' })
  assert.equal(modelForTab({ model: 'session-model' }), 'runtime-model')
})

test('Antigravity exposes configured/static model, effort, and run-mode choices without fabricating runtime capabilities', () => {
  const tab = { model: '', _sessionCapabilities: null }
  const modelRuntime = antigravityPanelProfile.getModelRuntime({ tab })
  const effortRuntime = antigravityPanelProfile.getEffortRuntime({ tab })
  const runModeRuntime = antigravityPanelProfile.getRunModeRuntime({ tab })

  const models = resolveComposerOptions({
    runtime: modelRuntime.options,
    configured: ['gemini-configured'],
    fallback: antigravityPanelProfile.fallbackModelOptions,
  })
  assert.deepEqual(models.map(option => option.id), [
    'gemini-configured', 'gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.1-pro',
  ])

  const staticModels = resolveComposerOptions({ runtime: [], fallback: antigravityPanelProfile.fallbackModelOptions })
  assert.deepEqual(staticModels.map(option => option.id), ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.1-pro'])
  const efforts = resolveComposerOptions({
    runtime: effortRuntime.options,
    configured: ['high'],
    fallback: antigravityPanelProfile.fallbackEffortOptions,
  })
  assert.deepEqual(efforts.map(option => option.id), ['high', 'low', 'medium'])
  const modes = resolveComposerOptions({ runtime: runModeRuntime.options, fallback: antigravityPanelProfile.runModes })
  assert.deepEqual(modes.map(option => option.id), ['auto', 'default', 'plan'])

  assert.equal(tab._sessionCapabilities, null, 'fallback resolution never marks ACP capabilities as loaded')
  assert.deepEqual(modelRuntime.options, [])
  assert.deepEqual(effortRuntime.options, [])
  assert.deepEqual(runModeRuntime.options, [])
})

test('Antigravity defaults to Gemini 4 Carbon with Gemini 4 Neon / Hydrogen and 3.8 Flash beside it, by the base names the CLI session offers', () => {
  // 主会话 2026-12-19 决定（AGY 默认型号查证报告 §4.1，test-results/agy-models/report.md）：默认型号 gemini-4-carbon；
  // 其他型号 gemini-4-neon、gemini-4-hydrogen、gemini-3.8-flash；gemini-3.1-pro 只保留为兼容项——不当默认、默认不勾选。
  // 型号名一律用会话清单里的基名（configOptions.model 认的就是它）。
  const { hiddenSessionModels, antigravityBaseModelName, ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL } = require('../packages/agent/electron/antigravity/sessionModels')
  const options = antigravityPanelProfile.fallbackModelOptions
  const ids = options.map(option => option.id)
  assert.deepEqual(ids, ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.1-pro'])
  assert.deepEqual(options.map(option => option.name), ['Gemini 4 Carbon', 'Gemini 4 Neon', 'Gemini 4 Hydrogen', 'Gemini 3.8 Flash', 'Gemini 3.1 Pro'])
  assert.deepEqual(options.map(option => option.labelKey), [undefined, undefined, undefined, undefined, undefined], 'the display names are literal, not i18n keys')

  const defaults = antigravityPanelProfile.channelDefaults
  assert.equal(defaults.defaultAuthMode, 'apiKey')
  assert.equal(defaults.model, 'gemini-4-carbon', 'the default model is Gemini 4 Carbon')
  assert.deepEqual(defaults.models, ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash'])
  assert.equal(defaults.models.includes(defaults.model), false, 'the default model is not listed a second time')
  assert.equal(defaults.models.includes('gemini-3.1-pro'), false, 'the compatibility model is not ticked by default')
  assert.deepEqual([defaults.model, ...defaults.models], ids.slice(0, -1), 'a new channel is exactly the static list minus the compatibility model')
  assert.equal('thoughtLevel' in defaults, false, 'no thought level is stored for a new channel: the main process sends high until the user picks one')

  // 基名：不带档位后缀，主进程“基名-档位”还原后还是它自己
  for (const id of ids) assert.equal(antigravityBaseModelName(id), id)
  // 两个已知端点的会话清单里都不隐藏它们（反代隐藏 argon / 3.7-flash / 3.6-flash，官方只隐藏 argon）
  for (const baseUrl of ['https://api.mindcraft.com.cn/antigravity', '', 'https://generativelanguage.googleapis.com/v1beta']) {
    const hidden = hiddenSessionModels(baseUrl)
    for (const id of ids) assert.equal(hidden.includes(id), false, `${id} must stay selectable at ${baseUrl || 'the official endpoint'}`)
  }
  assert.deepEqual(hiddenSessionModels('https://api.mindcraft.com.cn/antigravity').filter(id => ids.includes(id)), [])

  // 档位：low / medium / high 五个型号都有（neon、hydrogen 另有 xhigh，按会话清单出）；新会话没存档位时主进程下发的 high 在其中
  const levels = antigravityPanelProfile.fallbackEffortOptions.map(option => option.id)
  assert.deepEqual(levels, ['low', 'medium', 'high'])
  assert.equal(ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL, 'high')
  assert.equal(levels.includes(ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL), true)
})

test('the real shell composer never fabricates model choices and explains an empty one instead of hiding the control', () => {
  // Antigravity before any ACP capability data and without configuration. wb.3 offered a hard-coded
  // model here; the contract (migration-plan A.1, ui-contract 3.2) keeps the control and states the reason.
  const antigravity = resolveShellComposer(antigravityPanelProfile, {
    tab: { model: '', effort: null, runMode: 'default', _sessionCapabilities: null },
  })
  assert.deepEqual(antigravity.availableModelOptions.value, [])
  assert.deepEqual(antigravity.availableEffortOptions.value, [])
  assert.deepEqual(antigravity.availableRunModes.value.map(option => option.id), ['auto', 'default', 'plan'])
  assert.equal(antigravity.runtimeModelValue.value, '')
  assert.equal(antigravity.modelSelectorPlaceholder.value, 'agent.composerSelect')
  assert.equal(antigravity.composerUsesFallbackOptions.value, true)

  // A configured channel is offered as configured, and the displayed choice is also the request model.
  const configured = resolveShellComposer(antigravityPanelProfile, {
    defaults: { model: 'gemini-configured', thoughtLevel: 'high' },
    tab: { model: '' },
  })
  assert.deepEqual(configured.availableModelOptions.value.map(option => option.id), ['gemini-configured'])
  assert.deepEqual(configured.availableEffortOptions.value.map(option => option.id), ['high'])
  assert.equal(configured.runtimeModelValue.value, 'gemini-configured')

  // The reason follows the cause: account mode, a missing key, a failed configuration load.
  const account = resolveShellComposer(antigravityPanelProfile, { defaults: { authMode: 'account' } })
  assert.equal(account.modelSelectorPlaceholder.value, 'agent.composerLoginToSelect')
  assert.equal(account.effortSelectorPlaceholder.value, 'agent.composerLoginToSelect')
  const missingKey = resolveShellComposer(antigravityPanelProfile, { defaults: { hasApiKey: false } })
  assert.equal(missingKey.modelSelectorPlaceholder.value, 'agent.composerNotConfigured')

  // WorkBuddy 配置读取失败：档位说“加载失败”、不列出（2026-12-18 用户决定：API Key 渠道下静态六档到不了请求，
  // 按型号配置落地前不再列出，migration-plan 附录 I.4；原来断言的是静态档位照常可选）；运行模式照常可选。
  const workBuddy = resolveShellComposer(codeBuddyPanelProfile, { loadFailed: true, tab: { model: null } })
  assert.deepEqual(workBuddy.availableModelOptions.value, [])
  assert.equal(workBuddy.modelSelectorPlaceholder.value, 'agent.composerLoadFailed')
  assert.deepEqual(workBuddy.availableEffortOptions.value, [])
  assert.equal(workBuddy.effortSelectorPlaceholder.value, 'agent.composerLoadFailed')
  assert.deepEqual(workBuddy.availableRunModes.value.map(option => option.id), ['auto', 'readonly'])
  assert.equal(workBuddy.composerUsesFallbackOptions.value, true)
})

test('Antigravity composer lists only channel-declared models; unsupported extras are marked and unchecked ACP models are hidden', () => {
  const capabilities = {
    models: {
      currentModelId: 'gemini-3.1-pro-low',
      availableModels: [
        { modelId: 'gemini-4-carbon-low' }, { modelId: 'gemini-4-carbon-medium' }, { modelId: 'gemini-4-carbon-high' },
        { modelId: 'gemini-4-neon-low' }, { modelId: 'gemini-4-neon-medium' }, { modelId: 'gemini-4-neon-high' }, { modelId: 'gemini-4-neon-xhigh' },
        { modelId: 'gemini-3.1-pro-low' }, { modelId: 'gemini-3.1-pro-high' },
      ],
    },
    configOptions: [
      {
        id: 'model',
        currentValue: 'gemini-3.1-pro',
        options: [
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
          { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
          { value: 'gemini-4-argon', name: 'Gemini 4 Argon' },
          { value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
          { value: 'gemini-3.7-flash', name: 'Gemini 3.7 Flash' },
          { value: 'gemini-3.6-flash', name: 'Gemini 3.6 Flash' },
          { value: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' },
        ],
      },
      { id: 'thought_level', currentValue: 'low', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }] },
    ],
  }
  const composer = resolveShellComposer(antigravityPanelProfile, {
    defaults: {
      authMode: 'apiKey',
      source: 'provider',
      hasApiKey: true,
      model: 'gemini-4-carbon',
      modelOptions: ['gemini-4-carbon', 'gemini-4-neon', 'claude-sonnet-5-5'],
    },
    tab: { model: '', _sessionCapabilities: capabilities },
  })
  assert.deepEqual(composer.availableModelOptions.value.map(option => option.id),
    ['gemini-4-carbon', 'gemini-4-neon', 'claude-sonnet-5-5'])
  assert.equal(composer.availableModelOptions.value.some(option => option.id === 'gemini-3.1-pro'), false,
    'an unchecked ACP model (gemini-3.1-pro) must not leak into the composer')
  const claude = composer.availableModelOptions.value.find(option => option.id === 'claude-sonnet-5-5')
  assert.equal(claude.unsupported, true)
  assert.equal(claude.disabled, true)
  assert.equal(claude.name, 'claude-sonnet-5-5')
  assert.equal(claude.desc, 'claude-sonnet-5-5')
  assert.equal(claude.labelKey, undefined, 'the disabled reason is a badge, not a replacement for the real model ID')
  assert.equal(claude.disabledLabelKey, 'agent.modelSessionSwitchUnavailable')
  assert.equal(claude.disabledTitleKey, 'agent.antigravityModelSessionUnavailable')
  assert.equal(composer.runtimeModelValue.value, 'gemini-4-carbon', 'channel default model is used when no explicit pick exists')
  assert.deepEqual(composer.availableEffortOptions.value.map(option => option.id), ['low', 'medium', 'high'])

  // MindCraft relay endpoint unlocks bridged Claude 5.5 base models with Low / Medium / High 3-level thoughts.
  const relayComposer = resolveShellComposer(antigravityPanelProfile, {
    defaults: {
      authMode: 'apiKey',
      source: 'provider',
      hasApiKey: true,
      baseUrl: 'https://api.mindcraft.com.cn/antigravity',
      model: 'claude-sonnet-5-5',
      modelOptions: ['claude-sonnet-5-5', 'claude-opus-5-5', 'gemini-4-carbon'],
    },
    tab: { model: '', _sessionCapabilities: capabilities },
  })
  const relayClaude = relayComposer.availableModelOptions.value.find(option => option.id === 'claude-sonnet-5-5')
  assert.equal(relayClaude.unsupported, false)
  assert.equal(relayClaude.disabled, false)
  assert.equal(relayClaude.name, 'Claude Sonnet 5.5')
  assert.equal(relayComposer.runtimeModelValue.value, 'claude-sonnet-5-5')
  assert.deepEqual(relayComposer.availableEffortOptions.value.map(option => option.id), ['low', 'medium', 'high'])

  // Account mode keeps the ACP catalog (no channel model list filter).
  const account = resolveShellComposer(antigravityPanelProfile, {
    defaults: { authMode: 'account', source: 'account', model: 'gemini-3.1-pro', modelOptions: ['gemini-3.1-pro'] },
    tab: { model: '', _sessionCapabilities: capabilities },
  })
  assert.equal(account.availableModelOptions.value.length, 8)
  assert.equal(account.availableModelOptions.value.some(option => option.id === 'gemini-3.1-pro'), true)
})

test('WorkBuddy keeps model and declared static controls even before login/configuration loads', () => {
  const models = resolveComposerOptions({
    runtime: [],
    configured: [''],
    fallback: codeBuddyPanelProfile.fallbackModelOptions,
  })
  assert.deepEqual(models.map(option => option.id), [''])
  assert.equal(models[0].labelKey, 'agent.cbModelDefault')
  assert.ok(codeBuddyPanelProfile.runModes.length >= 2)
  assert.ok(codeBuddyPanelProfile.effort.options.length > 0)
  const shell = fs.readFileSync(SHELL, 'utf8')
  assert.match(shell, /data-testid="composer-model"/)
  const palette = fs.readFileSync('packages/agent/src/components/agentCommon/components/ModelPalette.vue', 'utf8')
  assert.match(palette, /item\.labelKey \? \$t\(item\.labelKey\) : \(item\.name \|\| item\.id\)/,
    'the empty CLI-default model option must render its localized label, not a blank row')
})

test('Antigravity channel editor loads runtime capabilities and retains declared fallbacks', () => {
  const source = fs.readFileSync('packages/agent/src/components/antigravity/components/APISetting.vue', 'utf8')
  assert.match(source, /selectors\.value\.model\.options\.length[\s\S]*?: antigravityPanelProfile\.fallbackModelOptions/)
  assert.match(source, /selectors\.value\.effort\.options\.length[\s\S]*?: antigravityPanelProfile\.fallbackEffortOptions/)
  assert.match(source, /void loadAuthMode\(\)\.then\(\(\) => \{[\s\S]*?return loadRuntimeCapabilities\(\)/)
  assert.match(source, /async function handleProviderChanged\(\) \{[\s\S]*?await loadRuntimeCapabilities\(\)/)
})

test('configuration guidance is limited to auth, CLI, and readiness send rejections', () => {
  for (const rejection of [
    { reason: 'AGY_NOT_READY', detail: 'api_key_missing' },
    { reason: 'cli_not_found', detail: '' },
    { reason: '', detail: 'subscription_not_logged_in' },
    { reason: 'AGY_CLI_INCOMPATIBLE', detail: '' },
  ]) {
    assert.equal(isConfigurationSendRejection(rejection), true)
  }
  for (const rejection of [
    { busy: true, reason: 'session_already_running' },
    { busy: false, reason: 'invalid_prompt', detail: 'The prompt was rejected' },
    { busy: false, reason: '', detail: 'unknown failure' },
  ]) {
    assert.equal(isConfigurationSendRejection(rejection), false)
  }
})

test('shared composer compiles with declared fallbacks and shows settings help after a readiness rejection', () => {
  const source = fs.readFileSync(SHELL, 'utf8')
  const { descriptor, errors } = parse(source, { filename: SHELL })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id: 'cli-composer-fallback' })
  const template = compileTemplate({
    source: descriptor.template.content,
    filename: SHELL,
    id: 'cli-composer-fallback',
    compilerOptions: { bindingMetadata: script.bindings },
  })
  assert.deepEqual(template.errors, [])

  // 模型与档位没有写死的静态兜底（migration-plan A.1）；拿不到选项时控件保留并说明原因（ui-contract 3.2）。
  assert.match(source, /configured:\s*\[[\s\S]{0,240}providerDefaults\.value\.model/)
  assert.match(source, /configured:\s*\[providerDefaults\.value\.thoughtLevel \|\| providerDefaults\.value\.effort \|\| ''\]/)
  assert.match(source, /fallback:\s*profile\.runModes/)
  assert.doesNotMatch(source, /fallback:\s*profile\.fallback(Model|Effort)Options/, 'the rejected static single-item fallback must not return')
  // 旧的原生模型/档位下拉已移除：模型按钮始终渲染并打开 ModelPalette，档位在弹窗内选择。
  assert.match(source, /data-testid="composer-model"/)
  assert.match(source, /<ModelPalette/)
  assert.match(source, /:models="modelPaletteModels"/)
  assert.match(source, /:efforts="modelPaletteEfforts"/)
  assert.doesNotMatch(source, /<select[\s\S]{0,300}availableModelOptions/)
  assert.match(source, /composerUsesFallbackOptions/)
  assert.match(source, /model:\s*modelForTab\(tab\)/, 'the displayed configured/static model is also the actual request selection')
  assert.match(source, /modelDefaultsLoadFailed\.value = true/)
  assert.match(source, /showSendConfigurationHint\.value = tab\.id === activeChatId\.value && isConfigurationSendRejection\(rejection\)/)
  assert.match(source, /showSendConfigurationHint\.value = false/)
  assert.match(descriptor.template.content, /@click="openSettings"/)

  const rejection = resolveAntigravitySendRejection({
    accepted: false,
    reason: 'AGY_NOT_READY',
    error: 'Antigravity is not ready: api_key_missing',
  })
  assert.equal(rejection.busy, false)
  assert.match(rejection.detail, /api_key_missing/)
  assert.equal(isConfigurationSendRejection(rejection), true)

  const agent = fs.readFileSync('packages/agent/electron/antigravityAgent.js', 'utf8')
  assert.match(agent, /prepared = await prepareRuntime\(\)/)
  assert.match(agent, /return \{ accepted: false, reason: error\.code \|\| 'preflight_failed'/, 'main-process readiness remains the send gate')
})

test('composer fallback and configuration guidance is localized', () => {
  for (const locale of ['zh-CN', 'en']) {
    const dict = JSON.parse(fs.readFileSync(`src/locales/${locale}.json`, 'utf8'))
    for (const key of [
      'composerRuntimeFallback', 'composerConfigureBeforeSend', 'composerOpenSettings',
      'composerNotConfigured', 'composerLoginToSelect', 'composerLoadFailed', 'composerSelect',
    ]) {
      assert.ok(dict.agent[key], `${locale}: agent.${key}`)
    }
  }
})

test('when starred default model is at index 2, new sessions select it while ModelPalette keeps exact user-sorted order', () => {
  // 1) Antigravity
  const agyCapabilities = {
    models: {
      currentModelId: 'gemini-3.1-pro-low',
      availableModels: [
        { modelId: 'gemini-4-carbon-low' }, { modelId: 'gemini-4-carbon-high' },
        { modelId: 'gemini-4-neon-low' }, { modelId: 'gemini-4-neon-high' }, { modelId: 'gemini-4-neon-xhigh' },
        { modelId: 'gemini-4-hydrogen-low' }, { modelId: 'gemini-4-hydrogen-high' },
      ],
    },
    configOptions: [
      {
        id: 'model',
        currentValue: 'gemini-3.1-pro',
        options: [
          { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
        ],
      },
      { id: 'thought_level', currentValue: 'low', options: [{ value: 'low' }, { value: 'high' }, { value: 'xhigh' }] },
    ],
  }
  const agy = resolveShellComposer(antigravityPanelProfile, {
    defaults: {
      authMode: 'apiKey',
      source: 'provider',
      hasApiKey: true,
      model: 'gemini-4-hydrogen',
      modelOptions: ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen'],
    },
    tab: { model: '', _modelExplicit: false, _sessionCapabilities: agyCapabilities },
  })
  assert.deepEqual(
    agy.availableModelOptions.value.map(opt => opt.id),
    ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen'],
  )
  assert.equal(agy.runtimeModelValue.value, 'gemini-4-hydrogen')

  // 2) WorkBuddy (API Key channel)
  const wb = resolveShellComposer(codeBuddyPanelProfile, {
    defaults: {
      authMode: 'apiKey',
      source: 'provider',
      hasApiKey: true,
      model: 'GLM-5.5',
      modelOptions: ['GLM-5.3', 'GLM-5.4', 'GLM-5.5'],
    },
    tab: { model: '' },
  })
  assert.deepEqual(
    wb.availableModelOptions.value.map(opt => opt.id),
    ['GLM-5.3', 'GLM-5.4', 'GLM-5.5'],
  )
  assert.equal(wb.runtimeModelValue.value, 'GLM-5.5')

  // 3) Codex
  const codex = resolveShellComposer(codexPanelProfile, {
    defaults: {
      authMode: 'apiKey',
      source: 'provider',
      hasApiKey: true,
      model: 'o4-mini',
      modelOptions: ['deepseek-flash', 'gpt-6-astra', 'o4-mini'],
    },
    tab: { model: '' },
  })
  assert.deepEqual(
    codex.availableModelOptions.value.map(opt => opt.id),
    ['deepseek-flash', 'gpt-6-astra', 'o4-mini'],
  )
  assert.equal(codex.runtimeModelValue.value, 'o4-mini')
})
