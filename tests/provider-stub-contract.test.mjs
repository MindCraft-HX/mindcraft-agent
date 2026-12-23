/**
 * 桩 Provider 契约测试（Wave 3 D1）
 *
 * 只靠 `createCliAgentPanelProfile()` 的声明，就能渲染公共底座的每个 UI 能力：
 * 顶栏 / 模型弹窗 / 命令 / 会话选项 / 加号菜单 / 设置区 / 渠道列表与表单 / 状态栏短名。
 * 测试里不出现任何内建 Provider 的名字，也不依赖任何 Provider 目录：声明即渲染，
 * 不声明即不渲染、不灰显占位（契约 §1.2 / §1.3 / §2）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import {
  createCliAgentPanelProfile,
  resolveEffortOptions,
} from '../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs'
import { useComposerCommands } from '../packages/agent/src/components/agentCommon/composables/useComposerCommands.js'
import { useSessionInstruction } from '../packages/agent/src/components/agentCommon/composables/useSessionInstruction.js'
import { shortModelName, effortLabelKey } from '../packages/agent/src/components/agentCommon/utils/modelDisplay.mjs'
import * as channelFormModel from '../packages/agent/src/components/agentCommon/utils/channelFormModel.mjs'
import * as channelFormDraft from '../packages/agent/src/components/agentCommon/utils/channelFormDraft.mjs'
import * as channelListModel from '../packages/agent/src/components/agentCommon/utils/channelListModel.mjs'
import * as apiBaseCatalog from '../packages/agent/src/components/agentCommon/utils/apiBaseCatalog.mjs'
import * as modelDisplay from '../packages/agent/src/components/agentCommon/utils/modelDisplay.mjs'
import { loadLocales, translateWith } from './helpers/sfc-ssr.mjs'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileStyle } = require('vue/compiler-sfc')

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const COMPONENTS = path.join(ROOT, 'packages/agent/src/components/agentCommon/components')
const locales = loadLocales()

const MODULES = {
  'packages/agent/src/components/agentCommon/utils/channelFormModel.mjs': channelFormModel,
  'packages/agent/src/components/agentCommon/utils/channelFormDraft.mjs': channelFormDraft,
  'packages/agent/src/components/agentCommon/utils/channelListModel.mjs': channelListModel,
  'packages/agent/src/components/agentCommon/utils/apiBaseCatalog.mjs': apiBaseCatalog,
  'packages/agent/src/components/agentCommon/utils/modelDisplay.mjs': modelDisplay,
}

function createRuntime(lang = 'zh') {
  const runtime = { messages: { success: [], error: [], info: [] }, cache: new Map(), counter: 0 }
  runtime.t = translateWith(locales, lang)
  runtime.mocks = {
    'vue-i18n': { useI18n: () => ({ t: (key, values) => runtime.t(key, values) }) },
    'element-plus': {
      ElMessage: {
        success: (message) => runtime.messages.success.push(message),
        error: (message) => runtime.messages.error.push(message),
        info: (message) => runtime.messages.info.push(message),
      },
    },
  }
  runtime.modules = Object.fromEntries(
    Object.entries(MODULES).map(([file, ns]) => [path.resolve(ROOT, file), ns]),
  )
  return runtime
}

function transformImports(code, filename) {
  let out = code
  const namedFrom = (source) => new RegExp(`import\\s*\\{([\\s\\S]*?)\\}\\s*from\\s*["']${source}["'];?`, 'g')
  const bindingsOf = (names) => names.replace(/\s+as\s+/g, ': ').replace(/\s+/g, ' ').trim()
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
  return out.replace(/export default/, 'module.exports =')
}

function loadComponent(runtime, filename) {
  const key = path.resolve(filename)
  if (runtime.cache.has(key)) return runtime.cache.get(key)
  const source = fs.readFileSync(key, 'utf8')
  const { descriptor, errors } = parse(source, { filename: key })
  assert.deepEqual(errors, [], `${key} SFC 解析无错`)
  const id = `stub-${++runtime.counter}`
  const script = compileScript(descriptor, { id, inlineTemplate: true })
  const code = transformImports(script.content, key)
  const module = { exports: {} }
  const load = (target) => loadComponent(runtime, target)
  new Function('__require', '__runtime', '__loadComponent', 'module', `${code}\nreturn module.exports;`)(
    require, runtime, load, module,
  )
  runtime.cache.set(key, module.exports)
  return module.exports
}

async function render(runtime, component, props = {}, slots = {}, lang = 'zh') {
  const { createSSRApp, h } = require('vue')
  const app = createSSRApp({ render: () => h(component, props, slots) })
  app.config.globalProperties.$t = translateWith(locales, lang)
  const html = require('vue/server-renderer').renderToString
  return (await html(app)).replace(/<!--.*?-->/gs, '')
}

const textOf = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

function loadCommon(name, runtime = createRuntime()) {
  const filename = path.join(COMPONENTS, `${name}.vue`)
  const source = fs.readFileSync(filename, 'utf8')
  const { descriptor, errors } = parse(source, { filename })
  assert.deepEqual(errors, [], `${name} 解析无错`)
  for (const style of descriptor.styles) {
    const result = compileStyle({
      source: style.content,
      filename,
      id: `stub-style-${name}`,
      scoped: Boolean(style.scoped),
      preprocessLang: style.lang || 'css',
    })
    assert.deepEqual(result.errors, [], `${name} 样式编译通过`)
  }
  return { component: loadComponent(runtime, filename), runtime, source, descriptor, filename }
}

// ── 只有声明、没有任何 Provider 专属分支的桩 profile ─────────────────────────────

const stubProfile = createCliAgentPanelProfile({
  provider: 'stub',
  agentKey: 'stub',
  sessionPrefix: 'stub-session-',
  runtimeField: '_stubRuntime',
  title: 'Stub',
  placeholderName: 'Stub',
  capabilities: {
    images: true,
    approvals: true,
    plan: true,
    compact: true,
    sessionModel: true,
    topBar: true,
    sessionInstruction: true,
    thinking: true,
  },
  runModes: [
    { id: 'ask', semantic: 'ask' },
    { id: 'auto', semantic: 'auto' },
    { id: 'plan', semantic: 'plan' },
  ],
  defaultRunMode: 'auto',
  effort: { source: 'static', options: ['low', 'medium', 'high'] },
  entries: {
    plugins: { apiPrefix: 'stubPlugins' },
    skills: { apiPrefix: 'stubSkills', cwdFromActive: true },
    sessionInstruction: { showToggle: true },
  },
  sessionControls: {
    controls: [
      {
        id: 'networkAccess',
        kind: 'toggle',
        labelKey: 'agent.networkAccess',
        get: (ctx) => ctx.tab.networkAccess ?? true,
        set: (ctx, value) => { ctx.tab.networkAccess = Boolean(value) },
      },
      {
        id: 'sandboxMode',
        kind: 'select',
        labelKey: 'agent.fileAccess',
        get: (ctx) => ctx.tab.sandboxMode ?? 'read-only',
        set: (ctx, value) => { ctx.tab.sandboxMode = value },
        options: [
          { id: 'read-only', labelKey: 'settings.sandbox.readOnlyShort' },
          { id: 'workspace-write', labelKey: 'settings.sandbox.workspaceWriteShort' },
          { id: 'danger-full-access', labelKey: 'settings.sandbox.fullAccessShort' },
        ],
      },
      {
        id: 'permissionPolicy',
        kind: 'readonly',
        labelKey: 'settings.permissionPolicy',
        hintKey: 'agent.permissionPolicyFromChannel',
        get: (ctx) => ctx.defaults.permissionPolicy || 'ask',
        valueLabelKey: 'settings.permAsk',
      },
    ],
  },
  commands: {
    local: [{ cmd: '/stub', descKey: 'slashCmd.model' }],
    hidden: ['clear'],
    unsupported: [{ cmd: '/stub-nope', messageKey: 'agent.commandUnsupported' }],
    dispatch: (input) => {
      switch (input.cmd) {
        case '/stub': return { outcome: 'done', toastKey: 'agent.commandUnsupported', toastParams: { cmd: input.cmd } }
        case '/stub-inject': return { outcome: 'inject', prompt: 'INJECTED' }
        case '/stub-async': return { outcome: 'inject_async', handler: async () => 'ASYNC' }
        case '/stub-pass': return { outcome: 'passthrough', text: '/rewritten' }
        default: return null
      }
    },
  },
  slashPopup: { visible: 'always', loading: true },
  modelPalette: { showThinking: true },
  thinking: { get: () => true, set: () => {} },
  taskSurface: {
    getView: () => ({ visible: true, phase: 'idle', planItems: [], executionItems: [] }),
    dismiss: () => {},
    toggleCollapsed: () => {},
  },
  statusBar: { modelDisplay: 'short', showDuration: true, backgroundTaskCount: () => 2 },
  history: {
    formatTitle: (session) => session.title,
    deferred: { isDeferred: () => false, load: async () => {} },
  },
  projectSettings: true,
  projectSettingsHooks: { add: () => {}, remove: () => {} },
  planOverview: { enabled: true, derive: () => ({ items: [] }), dismiss: () => {} },
  firstUseCheck: { run: async () => {} },
  avatarLetter: 'S',
  listPolicy: { onDeleteActive: 'activate-adjacent' },
  channelDefaults: { defaultAuthMode: 'account', model: 'stub-model-a', models: ['stub-model-a', 'stub-model-b'] },
  channel: { apiFormats: ['stub-format-a', 'stub-format-b'] },
  channelAdapter: {
    read: channelFormDraft.genericRead,
    write: channelFormDraft.genericWrite,
    validate: channelFormDraft.validateChannelDraft,
    clean: channelFormDraft.genericWrite,
    name: (provider) => provider.name,
    rowDetail: (provider) => provider.url,
  },
  keyApplyUrl: 'https://example.com/keys',
  ipc: {
    getProviders: 'stubGetProviders',
    setProviders: 'stubSetProviders',
    activateProvider: 'stubActivateProvider',
    probeChannel: 'stubProbeChannel',
    getAuthMode: 'stubGetAuthMode',
    setAuthMode: 'stubSetAuthMode',
    getLoginStatus: 'stubGetLoginStatus',
    startLogin: 'stubStartLogin',
    cancelLogin: 'stubCancelLogin',
    submitLogin: 'stubSubmitLogin',
    onLoginState: 'stubOnLoginState',
    openAuthWindow: 'stubOpenAuthWindow',
    getThinkingEnabled: 'stubGetThinkingEnabled',
    setThinkingEnabled: 'stubSetThinkingEnabled',
    getSupportedModels: 'stubGetSupportedModels',
    getSessionInstruction: 'stubGetSessionInstruction',
    setSessionInstruction: 'stubSetSessionInstruction',
  },
  settings: {
    usageMethod: { enabled: true, defaultAuthMode: 'account' },
    accountLogin: {
      enabled: true,
      ipc: {
        getStatus: 'stubGetLoginStatus',
        start: 'stubStartLogin',
        cancel: 'stubCancelLogin',
        onState: 'stubOnLoginState',
      },
    },
    options: { enabled: true },
    channelRepair: { enabled: true, labelKey: 'settings.applyApiKey' },
    environment: {
      cliName: 'Stub CLI',
      supportsInstall: true,
      supportsUpdates: true,
      ipc: {
        check: 'stubCheckEnvironment',
        install: 'stubInstall',
        update: 'stubUpdate',
        setExecutablePath: 'stubSetExecutablePath',
        getExecutablePath: 'stubGetExecutablePath',
        installProgress: 'stubInstallProgress',
        cancelInstall: 'stubCancelInstall',
      },
      i18n: {
        cliCheck: 'settings.cliCheck',
        manualPath: 'settings.manualPath',
        note: 'settings.applyApiKey',
        installErrors: {},
      },
      showPathRow: true,
      showNpm: true,
      forceRefreshOnManual: true,
    },
  },
})

const bareProfile = createCliAgentPanelProfile({
  provider: 'bare',
  agentKey: 'bare',
  sessionPrefix: 'bare-session-',
  runtimeField: '_bareRuntime',
  ipc: {},
})

// ── profile 声明归一与默认值 ────────────────────────────────────────────────────

test('stub profile declares every public capability and normalizes without provider defaults', () => {
  assert.equal(stubProfile.capabilities.topBar, true)
  assert.equal(stubProfile.capabilities.sessionInstruction, true)
  assert.equal(stubProfile.capabilities.thinking, true)
  assert.deepEqual(stubProfile.toolbar, { runMode: true, effort: true, sessionOptions: true })
  assert.equal(stubProfile.defaultRunMode, 'auto')
  assert.equal(stubProfile.entries.plugins.apiPrefix, 'stubPlugins')
  assert.equal(stubProfile.entries.skills.cwdFromActive, true)
  assert.equal(stubProfile.entries.sessionInstruction.showToggle, true)
  assert.deepEqual(stubProfile.sessionControls.controls.map((c) => c.id), ['networkAccess', 'sandboxMode', 'permissionPolicy'])
  assert.equal(stubProfile.slashPopup.visible, 'always')
  assert.equal(stubProfile.slashPopup.loading, true)
  assert.equal(stubProfile.modelPalette.showThinking, true)
  assert.equal(stubProfile.statusBar.modelDisplay, 'short')
  assert.equal(stubProfile.statusBar.showDuration, true)
  assert.equal(stubProfile.listPolicy.onDeleteActive, 'activate-adjacent')
  assert.deepEqual(stubProfile.channelDefaults, {
    defaultAuthMode: 'account', model: 'stub-model-a', models: ['stub-model-a', 'stub-model-b'],
  })
  assert.equal(stubProfile.keyApplyUrl, 'https://example.com/keys')
  assert.equal(stubProfile.avatarLetter, 'S')
  assert.deepEqual(resolveEffortOptions(stubProfile).map((o) => o.id), ['low', 'medium', 'high'])
  assert.equal(stubProfile.settings.usageMethod.defaultAuthMode, 'account')
  assert.equal(stubProfile.settings.accountLogin.enabled, true)
  assert.equal(stubProfile.settings.options.enabled, true)
  assert.equal(stubProfile.settings.channelRepair.enabled, true)
  assert.equal(stubProfile.settings.environment.showNpm, true)
  assert.equal(stubProfile.settings.environment.showPathRow, true)
  assert.equal(stubProfile.settings.environment.forceRefreshOnManual, true)
})

test('bare profile renders nothing it did not declare (no grayed-out placeholders)', () => {
  assert.equal(bareProfile.capabilities.topBar, false)
  assert.equal(bareProfile.capabilities.sessionInstruction, false)
  assert.equal(bareProfile.capabilities.thinking, false)
  assert.equal(bareProfile.capabilities.compact, false)
  assert.deepEqual(bareProfile.runModes, [])
  assert.equal(bareProfile.defaultRunMode, '')
  assert.deepEqual(bareProfile.toolbar, { runMode: false, effort: false, sessionOptions: false })
  assert.deepEqual(bareProfile.entries, {})
  assert.deepEqual(bareProfile.sessionControls.controls, [])
  assert.deepEqual(bareProfile.commands.local, [])
  assert.deepEqual(bareProfile.slashPopup, { visible: 'always', loading: false })
  assert.equal(bareProfile.modelPalette.showThinking, false)
  assert.equal(bareProfile.taskSurface, null)
  assert.equal(bareProfile.projectSettings, false)
  assert.equal(bareProfile.planOverview.enabled, false)
  assert.equal(bareProfile.firstUseCheck, null)
  assert.equal(bareProfile.avatarLetter, undefined)
  assert.equal(bareProfile.listPolicy.onDeleteActive, 'none')
  assert.deepEqual(bareProfile.channelDefaults, { defaultAuthMode: 'apiKey', model: '', models: [] })
  assert.equal(bareProfile.settings.usageMethod.enabled, false)
  assert.equal(bareProfile.settings.accountLogin.enabled, false)
  assert.equal(bareProfile.settings.options.enabled, false)
  assert.equal(bareProfile.settings.channelRepair, null)
  assert.equal(bareProfile.settings.environment, undefined)
  assert.equal(bareProfile.statusBar.modelDisplay, 'short')
  assert.equal(bareProfile.statusBar.showDuration, true)
  assert.equal(bareProfile.statusBar.backgroundTaskCount, undefined)
  assert.equal(bareProfile.history?.formatTitle, undefined)
  assert.equal(bareProfile.history?.deferred, undefined)
})

// ── 工具栏：顶栏 / 模型弹窗 / 会话选项 / 加号菜单 / `/` 弹窗 ─────────────────────

test('declared toolbar capabilities render from profile data alone', async () => {
  const runtime = createRuntime()

  // 顶栏（capabilities.topBar）
  const topBar = loadCommon('PanelTopBar', runtime)
  const topBarHtml = await render(runtime, topBar.component, {
    cwd: '', locked: false, placeholderKey: 'agent.clickSelectFolder',
  })
  assert.match(topBarHtml, /data-testid="panel-top-bar"/)
  assert.match(textOf(topBarHtml), /点击选择工作目录/)

  // 模型与思考强度弹窗（模型按钮恒有；档位来自 profile.effort；思考行来自 profile.modelPalette.showThinking）
  const palette = loadCommon('ModelPalette', runtime)
  const modelIds = stubProfile.channelDefaults.models
  const paletteHtml = await render(runtime, palette.component, {
    visible: true,
    titleKey: stubProfile.modelPalette.titleKey,
    models: modelIds.map((id) => ({ id })),
    currentModel: modelIds[0],
    efforts: resolveEffortOptions(stubProfile),
    currentEffort: 'medium',
    showThinking: stubProfile.modelPalette.showThinking,
    thinking: true,
  })
  assert.match(paletteHtml, /data-testid="model-palette"/)
  assert.match(paletteHtml, /模型与思考强度/)
  assert.match(textOf(paletteHtml), /stub-model-a/)
  assert.match(textOf(paletteHtml), /stub-model-b/)
  assert.match(paletteHtml, /data-testid="model-palette-thinking"/)
  assert.match(textOf(paletteHtml), /低|中|高/)
  const barePalette = await render(runtime, palette.component, {
    visible: true, models: [], efforts: [], showThinking: bareProfile.modelPalette.showThinking,
  })
  assert.match(barePalette, /data-testid="model-palette-empty"/)
  assert.doesNotMatch(barePalette, /data-testid="model-palette-thinking"/)

  // 会话选项弹层（控件来自 profile.sessionControls）
  const popover = loadCommon('SessionOptionsPopover', runtime)
  const ctx = { tab: {}, defaults: { permissionPolicy: 'ask' }, t: runtime.t }
  const viewControls = stubProfile.sessionControls.controls.map((spec) => {
    const value = spec.get(ctx)
    return {
      id: spec.id,
      kind: spec.kind,
      labelKey: spec.labelKey,
      hintKey: spec.hintKey,
      value,
      options: (spec.options || []).map((option) => ({ id: option.id, labelKey: option.labelKey })),
      valueLabelKey: spec.valueLabelKey || '',
    }
  })
  const popoverHtml = await render(runtime, popover.component, {
    visible: true, titleKey: stubProfile.sessionControls.titleKey, controls: viewControls,
  })
  assert.match(popoverHtml, /data-control-id="networkAccess"/)
  assert.match(popoverHtml, /data-control-id="sandboxMode"/)
  assert.match(popoverHtml, /data-control-id="permissionPolicy"/)
  assert.match(textOf(popoverHtml), /权限策略/)
  // 声明的 set() 能写回 tab
  const sandbox = stubProfile.sessionControls.controls.find((c) => c.id === 'sandboxMode')
  sandbox.set(ctx, 'workspace-write')
  assert.equal(ctx.tab.sandboxMode, 'workspace-write')
  // 不声明（bare）时没有控件，壳不渲染按钮（见矩阵门控测试）
  assert.equal(bareProfile.sessionControls.controls.length, 0)

  // 加号菜单（entries.plugins/skills/sessionInstruction）
  const plusMenu = loadCommon('ComposerPlusMenu', runtime)
  const plusEntries = []
  if (stubProfile.entries.plugins?.apiPrefix) plusEntries.push({ id: 'plugins', labelKey: 'agent.plugins' })
  if (stubProfile.entries.skills?.apiPrefix) plusEntries.push({ id: 'skills', labelKey: 'agent.skills' })
  if (stubProfile.entries.sessionInstruction && stubProfile.capabilities.sessionInstruction) {
    plusEntries.push({
      id: 'sessionInstruction',
      labelKey: 'agent.sessionInstruction',
      toggle: { checked: false, titleOnKey: 'agent.sessionInstructionActive', titleOffKey: 'agent.sessionInstructionInactive' },
    })
  }
  const plusHtml = await render(runtime, plusMenu.component, { entries: plusEntries })
  assert.match(plusHtml, /data-testid="composer-plus"/)
  assert.equal(plusEntries.length, 3)
  const barePlus = await render(runtime, plusMenu.component, { entries: [] })
  assert.equal(barePlus.trim(), '')

  // `/` 弹窗：只列命令（公共 /model + profile.commands.local + CLI），不内嵌模型组
  const slash = loadCommon('ComposerSlashPopup', runtime)
  const commandSetup = useComposerCommands({
    profile: stubProfile,
    getCliCommands: [{ cmd: '/stub-cli', desc: 'CLI' }, '/clear'],
    getActiveTab: () => ({ sessionId: 's1' }),
    getActiveProject: () => ({ cwd: 'D:/stub' }),
    openModelPalette: () => {},
    t: runtime.t,
  })
  const suggestions = commandSetup.mergedCommands.value.map((item) => ({
    cmd: item.cmd, desc: item.desc || item.cmd, input: item.input,
  }))
  const slashHtml = await render(runtime, slash.component, {
    suggestions, activeIdx: 0, loading: stubProfile.slashPopup.loading,
  })
  assert.match(slashHtml, /role="listbox"/)
  assert.match(slashHtml, /\/model/)
  assert.match(slashHtml, /\/stub-cli/)
  assert.equal(slashHtml.includes('/clear'), false)
  assert.match(textOf(slashHtml), /正在加载/)
  assert.doesNotMatch(slashHtml, /model-group|openModelPicker|setEffortLevel/)
})

// ── 命令分派与四种结果 ──────────────────────────────────────────────────────────

test('local commands dispatch by declaration: /model, done, inject, inject_async, passthrough, hidden/unsupported', async () => {
  const opened = []
  const dispatched = []
  const profile = createCliAgentPanelProfile({
    provider: 'stub',
    agentKey: 'stub',
    sessionPrefix: 'stub-session-',
    runtimeField: '_stubRuntime',
    ipc: {},
    commands: {
      local: [{ cmd: '/stub', descKey: 'slashCmd.model' }],
      hidden: ['clear'],
      unsupported: [{ cmd: '/stub-nope', messageKey: 'agent.commandUnsupported' }],
      dispatch: (input) => {
        dispatched.push(input.cmd)
        switch (input.cmd) {
          case '/stub': return { outcome: 'done', toastKey: 'agent.commandUnsupported', toastParams: { cmd: input.cmd } }
          case '/stub-inject': return { outcome: 'inject', prompt: 'INJECTED' }
          case '/stub-async': return { outcome: 'inject_async', handler: async () => 'ASYNC' }
          case '/stub-pass': return { outcome: 'passthrough', text: '/rewritten' }
          default: return null
        }
      },
    },
  })
  const commands = useComposerCommands({
    profile,
    getCliCommands: ['/stub-cli', '/clear'],
    getActiveTab: () => ({ sessionId: 's1' }),
    getActiveProject: () => ({ cwd: 'D:/stub' }),
    openModelPalette: (payload) => opened.push(payload),
    t: (key) => key,
    getCtx: () => ({ tab: { sessionId: 's1' } }),
  })
  assert.deepEqual(commands.mergedCommands.value.map((item) => item.cmd), ['/model', '/btw', '/stub', '/stub-cli'])
  assert.deepEqual(await commands.execute('/model stub-model-b'), { outcome: 'done' })
  assert.equal(opened.length, 1)
  assert.equal(dispatched.length, 0, '/model never reaches profile.commands.dispatch')
  assert.deepEqual(await commands.execute('/stub now'), {
    outcome: 'done', toastKey: 'agent.commandUnsupported', toastParams: { cmd: '/stub' },
  })
  assert.deepEqual(await commands.execute('/stub-inject'), { outcome: 'inject', prompt: 'INJECTED' })
  const asyncResult = await commands.execute('/stub-async')
  assert.equal(asyncResult.outcome, 'inject_async')
  assert.equal(await asyncResult.handler(), 'ASYNC')
  assert.deepEqual(await commands.execute('/stub-pass'), { outcome: 'passthrough', text: '/rewritten' })
  assert.deepEqual(await commands.execute('/stub-nope'), {
    outcome: 'done', toastKey: 'agent.commandUnsupported', toastParams: { cmd: '/stub-nope' },
  })
  assert.deepEqual(await commands.execute('/clear'), {
    outcome: 'done', toastKey: 'agent.commandUnsupported', toastParams: { cmd: '/clear' },
  })
  assert.deepEqual(await commands.execute('/stub-cli arg'), { outcome: 'passthrough' })

  // bare profile：只有公共 /model 与 /btw，隐藏集合仍生效
  const bare = useComposerCommands({
    profile: bareProfile,
    getCliCommands: ['/goal', '/exit'],
    t: (key) => key,
  })
  assert.deepEqual(bare.mergedCommands.value.map((item) => item.cmd), ['/model', '/btw', '/goal'])
})

test('session instruction state is driven only by profile.ipc bridges', async () => {
  const calls = []
  let stored = { enabled: true, content: 'STUB INSTRUCTION' }
  const invoke = async (key, ...args) => {
    calls.push([key, ...args])
    if (key === 'getSessionInstruction') return stored
    if (key === 'setSessionInstruction') {
      stored = { ...args[0].instruction }
      return { ok: true }
    }
    return null
  }
  const tab = { sessionId: 's1' }
  const state = useSessionInstruction({ getActiveTab: () => tab, invoke, profile: stubProfile })
  assert.equal(await state.refreshActiveSessionInstructionState(), true)
  assert.equal(calls[0][0], 'getSessionInstruction')
  const loaded = await state.loadSessionInstructionForTab(tab)
  assert.equal(loaded.content, 'STUB INSTRUCTION')
  assert.equal(await state.setActiveSessionInstructionEnabled(false), false)
  assert.ok(calls.some((call) => call[0] === 'setSessionInstruction'))
  assert.equal(stored.enabled, false)
  assert.equal(state.activeSessionInstructionEnabled.value, false)
})

// ── 设置区：设置页骨架 / 使用方式 / 账号登录 / 选项区 / 环境区声明 ─────────────────

test('settings section components render according to profile declarations', async () => {
  const runtime = createRuntime()

  const shell = loadCommon('SettingsPageShell', runtime)
  const shellHtml = await render(runtime, shell.component, { embedded: true }, {
    default: () => require('vue').h('section', { class: 'stub-body' }, 'BODY'),
  })
  assert.match(shellHtml, /class="settings-panel"/)
  assert.match(shellHtml, /stub-body/)
  assert.doesNotMatch(shellHtml, /class="settings-header"/)

  const usage = loadCommon('UsageMethodSection', runtime)
  const usageHtml = await render(runtime, usage.component, {
    enabled: stubProfile.settings.usageMethod.enabled,
    modelValue: stubProfile.settings.usageMethod.defaultAuthMode,
  }, {
    account: () => require('vue').h('div', { class: 'stub-account-slot' }, 'ACCOUNT'),
    'api-key': () => require('vue').h('div', { class: 'stub-apikey-slot' }, 'APIKEY'),
  })
  assert.match(usageHtml, /data-mode="account"/)
  assert.match(usageHtml, /stub-account-slot/)
  assert.doesNotMatch(usageHtml, /stub-apikey-slot/)
  const noUsage = await render(runtime, usage.component, {
    enabled: bareProfile.settings.usageMethod.enabled, modelValue: 'apiKey',
  }, {
    account: () => require('vue').h('div', 'ACCOUNT'),
  })
  assert.equal(noUsage.trim(), '')

  const account = loadCommon('AccountLoginSection', runtime)
  const loginConfig = stubProfile.settings.accountLogin
  assert.equal(loginConfig.enabled, true)
  assert.ok(loginConfig.ipc.getStatus && loginConfig.ipc.start && loginConfig.ipc.cancel && loginConfig.ipc.onState)
  const accountHtml = await render(runtime, account.component, {
    title: runtime.t('agent.accountLogin'),
    badgeClass: 'warn',
    badgeText: runtime.t('agent.cbLoginStart'),
    hint: runtime.t('agent.cbLoginHint'),
    url: 'https://example.com/auth',
    urlHint: runtime.t('agent.cbLoginUrlHint'),
    showPaste: true,
    pasteLabel: '粘贴授权码',
    pasteValue: '',
  })
  assert.match(accountHtml, /https:\/\/example\.com\/auth/)
  assert.match(textOf(accountHtml), /账号登录/)
  assert.match(textOf(accountHtml), /应用内登录|开始登录|账号登录/)
  assert.match(textOf(accountHtml), /粘贴/)

  const options = loadCommon('SettingsOptionsSection', runtime)
  const optionsHtml = await render(runtime, options.component, {
    enabled: stubProfile.settings.options.enabled,
  }, {
    default: () => require('vue').h('div', { class: 'stub-option-row' }, 'ROW'),
  })
  assert.match(optionsHtml, /class="settings-section settings-options-section"/)
  assert.match(optionsHtml, /stub-option-row/)
  const noOptions = await render(runtime, options.component, {
    enabled: bareProfile.settings.options.enabled,
  }, {
    default: () => require('vue').h('div', 'ROW'),
  })
  assert.equal(noOptions.trim(), '')

  // 环境区：路径行 / npm / 强制刷新 / note / 安装进度全部来自 settings.environment
  const env = stubProfile.settings.environment
  assert.equal(env.showPathRow, true)
  assert.equal(env.showNpm, true)
  assert.equal(env.forceRefreshOnManual, true)
  assert.ok(env.ipc.installProgress && env.ipc.cancelInstall && env.i18n.installErrors)
  assert.ok(env.i18n.note)
})

// ── 渠道列表与表单：adapter / listPolicy / channelDefaults / 插槽全部来自声明 ──────

test('channel manager and form render from declared adapter, listPolicy and defaults', async () => {
  const runtime = createRuntime()
  const manager = loadCommon('ProviderChannelsSettings', runtime)
  const form = loadCommon('ProviderChannelForm', runtime)

  const api = {
    get: async () => ({ providers: [], activeIdx: -1 }),
    set: async () => ({ ok: true }),
    activate: async () => ({ ok: true }),
    probe: async () => ({ ok: true, models: [] }),
  }

  // 列表：标题右侧插槽（修复配置只按声明提供）+ 空态 + 添加按钮
  const managerHtml = await render(runtime, manager.component, {
    api,
    adapter: stubProfile.channelAdapter,
    listPolicy: stubProfile.listPolicy,
    channelDefaults: stubProfile.channelDefaults,
    avatarLetter: stubProfile.avatarLetter || '',
    keyApplyUrl: stubProfile.keyApplyUrl,
    apiFormats: stubProfile.channel.apiFormats,
  }, {
    'title-actions': () => require('vue').h('button', { class: 'stub-repair-btn' }, 'REPAIR'),
    'row-actions': ({ provider }) => require('vue').h('span', { class: 'stub-row-action' }, provider.name || ''),
  })
  assert.match(managerHtml, /stub-repair-btn/)
  assert.match(managerHtml, /sp-empty/)
  assert.match(managerHtml, /还没有配置渠道/)
  assert.match(textOf(managerHtml), /渠道/)
  assert.match(textOf(managerHtml), /\+ 添加/)

  // 列表语义纯函数按 profile 声明工作
  assert.equal(channelListModel.resolveAvatarLetter({}, { fallback: stubProfile.avatarLetter }), 'S')
  assert.deepEqual(
    channelListModel.nextActiveIndexAfterDelete(0, 2, stubProfile.listPolicy.onDeleteActive),
    0,
  )
  assert.equal(
    channelListModel.nextActiveIndexAfterDelete(0, 2, bareProfile.listPolicy.onDeleteActive),
    -1,
  )
  const row = stubProfile.channelAdapter.read({
    id: 'r1', name: 'Stub Channel', url: 'https://stub.example/v1', key: '',
    model: 'stub-model-a', models: ['stub-model-a', 'stub-model-b'], customFlag: 'keep-me',
  })
  assert.equal(row.model, 'stub-model-a')
  assert.deepEqual(row.models, ['stub-model-a', 'stub-model-b'])
  assert.equal(row.otherModels, undefined)
  assert.equal(row.customFlag, 'keep-me')
  const written = stubProfile.channelAdapter.write(
    { ...row, name: 'Stub Channel 2', key: '' },
    { provider: { id: 'r1', customFlag: 'keep-me' } },
  )
  assert.equal(written.customFlag, 'keep-me')
  assert.equal(written.model, 'stub-model-a')
  assert.deepEqual(written.models, ['stub-model-a', 'stub-model-b'])
  assert.deepEqual(
    stubProfile.channelAdapter.validate({ name: '', key: 'k' }),
    { key: 'agent.channelNameRequired', params: {} },
  )

  // 表单：字段与文案全部来自 props / profile 声明（含 API 格式、申请 Key 链接、模型 chips）
  const draft = stubProfile.channelAdapter.read({
    id: 'r1', name: 'Stub Channel', url: 'https://stub.example/v1', key: '',
    model: 'stub-model-a', models: ['stub-model-a', 'stub-model-b'],
  })
  const formHtml = await render(runtime, form.component, {
    visible: true,
    provider: draft,
    isNew: false,
    hadApiKey: true,
    api,
    adapter: stubProfile.channelAdapter,
    copy: { urlLabelKey: 'agent.cbBaseUrl' },
    keyApplyUrl: stubProfile.keyApplyUrl,
    apiBaseType: 'stub',
    apiFormats: stubProfile.channel.apiFormats,
    effortOptions: resolveEffortOptions(stubProfile),
    modelOptions: ['stub-model-a', 'stub-model-b'],
  })
  assert.match(formHtml, /data-testid="channel-form"/)
  assert.match(formHtml, /data-testid="channel-name"/)
  assert.match(formHtml, /data-testid="channel-api-key"/)
  assert.match(formHtml, /data-testid="channel-api-format"/)
  assert.match(formHtml, /href="https:\/\/example\.com\/keys"/)
  assert.match(formHtml, /Base URL/)
  assert.match(textOf(formHtml), /stub-model-b/)
  assert.match(textOf(formHtml), /保存/)

  // 弹窗标题用词统一为“渠道”
  const addFormHtml = await render(runtime, form.component, {
    visible: true, provider: {}, isNew: true, api,
    keyApplyUrl: stubProfile.keyApplyUrl,
  })
  assert.match(textOf(addFormHtml), /新增渠道/)

  // 声明了 apiFormats 才出现“API 格式”；bare profile 不声明 → 不渲染
  const noFormatForm = await render(runtime, form.component, {
    visible: true, provider: {}, isNew: true, api,
  })
  assert.doesNotMatch(noFormatForm, /data-testid="channel-api-format"/)
})

// ── 状态栏短名与标签映射 ────────────────────────────────────────────────────────

test('status bar model pills use the shared short-name rule for any declared model id', () => {
  assert.equal(shortModelName('stub-model-a'), 'stub-model-a')
  assert.equal(shortModelName('vendor-model-4-1-20250805'), 'vendor-model-4-1')
  assert.equal(shortModelName('very-long-model-name-exceeding-limit'), 'very-long-model-name')
  assert.equal(effortLabelKey('xhigh'), 'slashCmd.effortXHigh')
  assert.equal(effortLabelKey('high', 'fallback.key'), 'slashCmd.effortHigh')
  assert.equal(effortLabelKey('unknown', 'fallback.key'), 'fallback.key')
})
