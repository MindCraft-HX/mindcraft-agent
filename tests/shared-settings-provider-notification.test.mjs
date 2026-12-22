import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import { AGENT_DEFINITIONS, getRegisteredProviders } from '../packages/agent/src/registry/agentRegistry.js'

test('shared settings maps UI tab keys to runtime provider types', () => {
  const claude = AGENT_DEFINITIONS.find(agent => agent.key === 'claudeCode')
  const codex = AGENT_DEFINITIONS.find(agent => agent.key === 'codex')

  assert.equal(claude?.runtime?.provider, 'claude')
  assert.equal(codex?.runtime?.provider, 'codex')
})

test('CodeBuddy tab providerType routes to the codebuddy runtime provider', () => {
  // SharedSettings tabs 的 providerType = a.runtime?.provider——codebuddy
  // 页签切渠道后通知能否发出取决于该值与监听侧匹配
  const codeBuddy = AGENT_DEFINITIONS.find(agent => agent.key === 'codeBuddy')
  assert.equal(codeBuddy?.runtime?.provider, 'codebuddy')
})

test('shared settings notifies every registered provider after activation', () => {
  // 契约升级：不再锁三家白名单表达式，直接执行组件通知函数并验证每个注册项。
  const source = fs.readFileSync(
    new URL('../packages/agent/src/components/codeHub/SharedSettings.vue', import.meta.url),
    'utf8',
  )
  const start = source.indexOf('function notifyProviderActivated(agentType) {')
  const end = source.indexOf('\n}', start)
  assert.ok(start >= 0 && end > start, 'notifyProviderActivated must remain inspectable')
  const fnSource = source.slice(start, end + 2)
  const events = []
  const notify = new Function(
    'window',
    'getRegisteredProviders',
    'CustomEvent',
    `${fnSource}\nreturn notifyProviderActivated;`,
  )(
    { dispatchEvent: event => events.push(event) },
    getRegisteredProviders,
    class { constructor(type, options) { this.type = type; this.detail = options.detail } },
  )

  for (const provider of getRegisteredProviders()) notify(provider)
  assert.deepEqual(
    events.map(event => [event.type, event.detail.agentType]),
    AGENT_DEFINITIONS.map(agent => ['mindcraft-provider-activated', agent.runtime.provider]),
  )

  const panel = fs.readFileSync(
    new URL('../packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', import.meta.url),
    'utf8',
  )
  assert.match(panel, /event\?\.detail\?\.agentType !== profile\.provider/)
  assert.match(panel, /addEventListener\('mindcraft-provider-activated', onMindCraftProviderActivated\)/)
  assert.match(panel, /removeEventListener\('mindcraft-provider-activated', onMindCraftProviderActivated\)/)
})

test('shared settings opens on the requested provider tab; without an argument the current tab is kept', () => {
  // 回归（2026-12-18 真机，regression-report 第 6 节第 1 条）：从 Antigravity / WorkBuddy 输入框点
  // 「去配置」，设置框落在 Claude Code 标签页。现在 open() 接受可选的标签页键；不传时行为不变。
  const source = fs.readFileSync(
    new URL('../packages/agent/src/components/codeHub/SharedSettings.vue', import.meta.url),
    'utf8',
  )
  const start = source.indexOf('function open(tabKey')
  const end = source.indexOf('\n}', start)
  assert.ok(start >= 0 && end > start, 'open must remain inspectable')
  const fnSource = source.slice(start, end + 2)
  const AGENT_KEYS = new Set(['claudeCode', 'codex', 'antigravity', 'codeBuddy'])
  const TABS = ['claudeCode', 'codex', 'antigravity', 'codeBuddy', 'general', 'notifications', 'workspace', 'shortcuts', 'import', 'system']
  const build = new Function(
    'tabs', 'active', 'agentsExpanded', 'visible', 'nextTick', 'loadCurrentTab',
    `${fnSource}\nreturn open;`,
  )
  for (const [initial, requested, expected] of [
    ['claudeCode', 'antigravity', 'antigravity'],
    ['claudeCode', 'codeBuddy', 'codeBuddy'],
    ['codex', 'codex', 'codex'],
    ['codeBuddy', 'claudeCode', 'claudeCode'],
    ['claudeCode', 'notifications', 'notifications'],
    ['codex', undefined, 'codex'],
    ['codex', '', 'codex'],
    ['codex', 'no-such-tab', 'codex'],
  ]) {
    const active = { value: initial }
    const agentsExpanded = { value: false }
    const visible = { value: false }
    const loaded = []
    const open = build(
      { value: TABS.map(key => ({ key, group: AGENT_KEYS.has(key) ? 'agents' : 'platform' })) },
      active,
      agentsExpanded,
      visible,
      fn => fn(),
      () => loaded.push(active.value),
    )
    open(requested)
    assert.equal(active.value, expected, `from ${initial} with ${JSON.stringify(requested)}`)
    if (requested && AGENT_KEYS.has(requested)) {
      assert.equal(agentsExpanded.value, true, 'requesting an agent tab expands the Agents group')
    }
    assert.equal(visible.value, true)
    assert.deepEqual(loaded, [expected], 'the requested tab is loaded once the overlay is visible')
  }

  // codeHub 透传参数；共用壳传 profile.agentKey（与设置页的标签键相同）。
  const codeHub = fs.readFileSync(
    new URL('../packages/agent/src/components/codeHub/index.vue', import.meta.url),
    'utf8',
  )
  assert.match(codeHub, /function openSharedSettings\(tabKey\) \{\r?\n(?:[^\n]*\r?\n){0,2}  sharedSettingsRef\.value\?\.open\(tabKey\)\r?\n\}/)

  const shell = fs.readFileSync(CODEBUDDY_PANEL_URL, 'utf8')
  const shellStart = shell.indexOf('function openSettings() {')
  const shellEnd = shell.indexOf('\n}', shellStart)
  assert.ok(shellStart >= 0 && shellEnd > shellStart, 'openSettings must remain inspectable')
  const body = shell.slice(shellStart, shellEnd + 2)
  assert.match(body, /openSharedSettings\?\.\(profile\.agentKey\)/)
  assert.doesNotMatch(body, /'claudeCode'|'codex'/, 'the tab comes from the profile, never a literal')
  assert.match(body, /apiSettingRef\.value\?\.openSettings\?\.\(\)/, 'the non-embedded panel keeps its own entry')
  for (const [file, agentKey] of [
    ['antigravity/panelProfile.mjs', 'antigravity'],
    ['codeBuddy/panelProfile.mjs', 'codeBuddy'],
  ]) {
    const profile = fs.readFileSync(
      new URL(`../packages/agent/src/components/${file}`, import.meta.url),
      'utf8',
    )
    assert.match(profile, new RegExp(`agentKey: '${agentKey}'`))
    assert.ok(AGENT_DEFINITIONS.some(agent => agent.key === agentKey), `${agentKey} is a settings tab`)
  }

  // Claude Code 也经共用壳传 profile.agentKey（profile.agentKey === 设置页标签键）。
  const claudeWrapper = fs.readFileSync(
    new URL('../packages/agent/src/components/claudeCode/index.vue', import.meta.url),
    'utf8',
  )
  assert.match(claudeWrapper, /<CliAgentPanelShell/)
  const claudeProfile = fs.readFileSync(
    new URL('../packages/agent/src/components/claudeCode/panelProfile.mjs', import.meta.url),
    'utf8',
  )
  assert.match(claudeProfile, /agentKey: 'claudeCode'/)
  assert.ok(AGENT_DEFINITIONS.some(agent => agent.key === 'claudeCode'))
  const codexWrapper = fs.readFileSync(
    new URL('../packages/agent/src/components/codeX/index.vue', import.meta.url),
    'utf8',
  )
  assert.match(codexWrapper, /<CliAgentPanelShell/)
  assert.match(shell, /openSharedSettings\?\.\(profile\.agentKey\)/)
})

test('embedded Claude panel consumes shared provider activation notifications', () => {
  const shell = fs.readFileSync(
    new URL('../packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', import.meta.url),
    'utf8',
  )
  const wrapper = fs.readFileSync(
    new URL('../packages/agent/src/components/claudeCode/index.vue', import.meta.url),
    'utf8',
  )
  const profile = fs.readFileSync(
    new URL('../packages/agent/src/components/claudeCode/panelProfile.mjs', import.meta.url),
    'utf8',
  )
  assert.match(wrapper, /<CliAgentPanelShell/)
  assert.match(profile, /provider: 'claude'/)
  assert.match(shell, /event\?\.detail\?\.agentType !== profile\.provider/)
  assert.match(shell, /addEventListener\('mindcraft-provider-activated', onMindCraftProviderActivated\)/)
  assert.match(shell, /removeEventListener\('mindcraft-provider-activated', onMindCraftProviderActivated\)/)
})

test('embedded CodeX panel consumes shared provider activation notifications', () => {
  const shell = fs.readFileSync(
    new URL('../packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', import.meta.url),
    'utf8',
  )
  const wrapper = fs.readFileSync(
    new URL('../packages/agent/src/components/codeX/index.vue', import.meta.url),
    'utf8',
  )

  assert.match(wrapper, /<CliAgentPanelShell/)
  assert.match(shell, /event\?\.detail\?\.agentType !== profile\.provider/)
  assert.match(shell, /addEventListener\('mindcraft-provider-activated', onMindCraftProviderActivated\)/)
  assert.match(shell, /removeEventListener\('mindcraft-provider-activated', onMindCraftProviderActivated\)/)
})

test('CodeX renderer updates eligible chats after provider activation through the shared shell', async () => {
  const shell = fs.readFileSync(
    new URL('../packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', import.meta.url),
    'utf8',
  )
  const start = shell.indexOf('async function handleProviderActivated()')
  const end = shell.indexOf('\nfunction onMindCraftProviderActivated', start)
  const body = shell.slice(start, end)

  assert.ok(start >= 0 && end > start, 'handleProviderActivated must remain inspectable')
  assert.match(body, /await loadModelDefaults\(\)/)
  assert.match(body, /applyCliAgentDefaultSelections\(chat, \{/)
  assert.match(body, /locked: runtime\.isTurnLocked\(chat\)/)
  assert.match(body, /clearModelWhenEmpty: true/)
  assert.match(body, /sessionModel: Boolean\(profile\.capabilities\.sessionModel\)/)
  assert.doesNotMatch(body, /agentAbort/)

  const { codexPanelProfile } = await import('../packages/agent/src/components/codeX/panelProfile.mjs')
  assert.equal(codexPanelProfile.provider, 'codex')
  assert.equal(codexPanelProfile.capabilities.sessionModel, false)
})

test('Claude renderer provider refresh never aborts the newly activated runtime', () => {
  const shell = fs.readFileSync(
    new URL('../packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', import.meta.url),
    'utf8',
  )
  const start = shell.indexOf('async function handleProviderActivated()')
  const end = shell.indexOf('\nfunction onMindCraftProviderActivated', start)
  const body = shell.slice(start, end)

  assert.ok(start >= 0 && end > start, 'handleProviderActivated must remain inspectable')
  assert.match(body, /await loadModelDefaults\(\)/)
  assert.doesNotMatch(
    body,
    /claudeAgentAbort|agentAbort/,
    'main-process resetAgentRuntime already stops old queries; a late renderer abort can kill the first new-provider turn',
  )
})

test('Claude activation rechecks runtime auth so missing and valid providers update promptly', () => {
  const shell = fs.readFileSync(
    new URL('../packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', import.meta.url),
    'utf8',
  )
  const start = shell.indexOf('async function handleProviderActivated()')
  const end = shell.indexOf('\nfunction onMindCraftProviderActivated', start)
  const body = shell.slice(start, end)
  assert.ok(start >= 0 && end > start, 'handleProviderActivated must remain inspectable')
  assert.match(body, /void runFirstUseCheck\(\)/,
    'shared settings and direct activation both reach this handler; it must refresh runtime auth warnings')
  const profile = fs.readFileSync(
    new URL('../packages/agent/src/components/claudeCode/panelProfile.mjs', import.meta.url),
    'utf8',
  )
  assert.match(profile, /firstUseCheck:\s*\{/)
})

// ---------------------------------------------------------------------------
// 上线前审查 S1/S2：codeBuddy 面板复用 codeX 的 HistorySidebar 与全局高亮样式
// ---------------------------------------------------------------------------

const CODEX_SIDEBAR_URL = new URL('../packages/agent/src/components/agentCommon/components/HistorySidebar.vue', import.meta.url)
const CODEBUDDY_PANEL_URL = new URL('../packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', import.meta.url)
const HISTORY_ACTIONS = ['history.nextSession', 'history.prevSession', 'history.openSession']
// 与 packages/agent/src/settings/defaultShortcuts.js 的 history.* 默认绑定一致
const HISTORY_KEY = {
  'history.prevSession': 'ArrowUp',
  'history.nextSession': 'ArrowDown',
  'history.openSession': 'Enter',
}

/** 逐字取出 HistorySidebar 的门禁函数源码（不手抄逻辑，组件怎么写就怎么跑） */
function extractSidebarGate(source) {
  const fn = source.match(/function isPanelActive\(\) \{[\s\S]*?\n\}/)
  assert.ok(fn, 'HistorySidebar.isPanelActive must remain inspectable')
  const prop = source.match(/agentKey:\s*\{\s*type:\s*String,\s*default:\s*'([^']+)'/)
  assert.ok(prop, 'HistorySidebar must declare an agentKey String prop with a default')
  return { gateSource: fn[0], defaultAgentKey: prop[1] }
}

test('HistorySidebar shortcut gate is keyed by the mounting panel agent, not a hardcoded agent', async () => {
  const sidebarSource = fs.readFileSync(CODEX_SIDEBAR_URL, 'utf8')
  const { gateSource, defaultAgentKey } = extractSidebarGate(sidebarSource)

  // codeX 面板不传 agent-key → 默认 'codex'，与写死时的行为逐字一致
  assert.equal(defaultAgentKey, 'codex')
  assert.match(gateSource, /codehubActiveAgent\.value === props\.agentKey/)
  assert.doesNotMatch(gateSource, /===\s*'(codex|codeBuddy|claudeCode)'/)

  // 复用方必须显式传自己的 key；codeX 自己不传（保持默认）
  const codebuddySource = fs.readFileSync(CODEBUDDY_PANEL_URL, 'utf8')
  assert.match(codebuddySource, /<HistorySidebar[\s\S]*?:agent-key="profile\.agentKey"/)
  const codebuddyProfile = fs.readFileSync(
    new URL('../packages/agent/src/components/codeBuddy/panelProfile.mjs', import.meta.url),
    'utf8',
  )
  assert.match(codebuddyProfile, /agentKey: 'codeBuddy'/)
  const codexSource = fs.readFileSync(
    new URL('../packages/agent/src/components/codeX/index.vue', import.meta.url),
    'utf8',
  )
  assert.doesNotMatch(codexSource, /agent-key=/)

  // 行为验证：真实 useShortcutStore + 逐字取出的门禁函数。回归场景是
  // 「codeBuddy 面板先挂载、当前激活 codex」——两个侧栏实例同时 enabled 时
  // store 取先注册的那个，codex 的历史会话快捷键被隐藏的 codeBuddy 侧栏抢走。
  // 先加载 vue / pinia（此时 document 未定义，runtime-dom 走 Node 分支），
  // 再装最小 window/document/localStorage 桩给 store 的全局 keydown 监听用
  const { createPinia, setActivePinia } = await import('pinia')
  const { ref } = await import('vue')

  const keydownListeners = []
  const prevGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    localStorage: globalThis.localStorage,
  }
  globalThis.window = {
    addEventListener(type, fn) { if (type === 'keydown') keydownListeners.push(fn) },
  }
  globalThis.document = { activeElement: null, querySelector: () => null, addEventListener() {} }
  globalThis.localStorage = { getItem: () => null, setItem() {} }

  try {
    const { useShortcutStore } = await import('../packages/agent/src/stores/useShortcutStore.js')
    setActivePinia(createPinia())
    const store = useShortcutStore()

    const activeAgent = ref('codex')
    const fired = []
    const buildGate = new Function('props', 'codehubActiveAgent', 'codehubSurfaceState', `${gateSource}\nreturn isPanelActive;`)

    /** 模拟一个面板里的 <HistorySidebar> 实例：onMounted 注册三个 history.* 快捷键 */
    const mountSidebar = (label, props) => {
      const isPanelActive = buildGate(props, activeAgent, null)
      const unregisters = HISTORY_ACTIONS.map((actionId) => store.register(
        actionId,
        () => { fired.push(`${label}:${actionId}`) },
        { priority: 100, enabled: isPanelActive },
      ))
      return () => unregisters.forEach((fn) => fn())
    }

    const dispatch = (actionId) => {
      fired.length = 0
      assert.equal(keydownListeners.length, 1, 'shortcut store mounts exactly one global keydown listener')
      keydownListeners[0]({ key: HISTORY_KEY[actionId], ctrlKey: true, preventDefault() {}, stopPropagation() {} })
      return [...fired]
    }

    for (const mountOrder of [
      ['codeX-panel', 'codeBuddy-panel'], // 常规顺序
      ['codeBuddy-panel', 'codeX-panel'], // 回归触发顺序
    ]) {
      const unmounts = mountOrder.map((label) => mountSidebar(
        label,
        label === 'codeX-panel' ? { agentKey: defaultAgentKey } : { agentKey: 'codeBuddy' },
      ))
      try {
        for (const actionId of HISTORY_ACTIONS) {
          activeAgent.value = 'codex'
          assert.deepEqual(dispatch(actionId), [`codeX-panel:${actionId}`], `${mountOrder.join(' → ')} / active=codex / ${actionId}`)
          activeAgent.value = 'codeBuddy'
          assert.deepEqual(dispatch(actionId), [`codeBuddy-panel:${actionId}`], `${mountOrder.join(' → ')} / active=codeBuddy / ${actionId}`)
        }
      } finally {
        unmounts.forEach((fn) => fn())
      }
    }

    // 都没启用时（激活的是别的 agent）不得触发任何侧栏
    const unmount = mountSidebar('codeX-panel', { agentKey: defaultAgentKey })
    try {
      activeAgent.value = 'claudeCode'
      assert.deepEqual(dispatch('history.nextSession'), [])
    } finally {
      unmount()
    }
  } finally {
    globalThis.window = prevGlobals.window
    globalThis.document = prevGlobals.document
    globalThis.localStorage = prevGlobals.localStorage
  }
})

test('codeBuddy panel global highlight rules only use theme-defined variables', () => {
  // 三个面板的 <style> 都非 scoped 且带 !important：变量名写错会让声明在
  // computed-value time 失效，codeBuddy 样式块（懒加载、排在最后）经级联把
  // claude/codex 代码块的高亮色压成正文色。
  const panelSource = fs.readFileSync(CODEBUDDY_PANEL_URL, 'utf8')
  const used = [...panelSource.matchAll(/var\((--cc-hljs-[A-Za-z_-]+)\)/g)].map((m) => m[1])
  assert.ok(used.length > 0)
  assert.ok(used.includes('--cc-hljs-built-in'))

  const defined = new Set()
  for (const theme of ['blue', 'brown', 'dark', 'light']) {
    const css = fs.readFileSync(new URL(`../src/styles/cc-theme-${theme}.css`, import.meta.url), 'utf8')
    for (const m of css.matchAll(/(--cc-hljs-[A-Za-z_-]+)\s*:/g)) defined.add(m[1])
  }
  for (const variable of used) {
    assert.ok(defined.has(variable), `codeBuddy/index.vue references undefined theme variable ${variable}`)
  }
})
