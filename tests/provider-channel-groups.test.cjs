'use strict'

/**
 * 通道组工厂与声明式 preload 桥（P0.5c，指南 4.3 / M10）。
 *
 * 新 provider 不再手写 preload：通道组由 defineChannelGroup 生成 `<id>:<verb>-<noun>`，
 * 每个条目声明桥接方式，createAgentBridge 据此生成 window.electronAPI 方法。
 * 这里用 mock ipcRenderer 真执行生成的桥，核对通道值、ipc 方法、参数形状、
 * 订阅解绑语义、整组清理，以及「声明与手写同名」的创建期报错。
 */

const test = require('node:test')
const assert = require('node:assert/strict')

const channels = require('../packages/agent/shared/ipcChannels')
const preloadPath = require.resolve('../packages/agent/preload/index.js')
const channelsPath = require.resolve('../packages/agent/shared/ipcChannels')

function mockIpcRenderer() {
  const calls = []
  const listeners = new Map()
  return {
    calls,
    listeners,
    invoke: (...args) => { calls.push(['invoke', ...args]); return Promise.resolve('ok') },
    send: (...args) => { calls.push(['send', ...args]) },
    sendSync: (...args) => { calls.push(['sendSync', ...args]); return 'sync' },
    on: (ch, fn) => {
      if (!listeners.has(ch)) listeners.set(ch, new Set())
      listeners.get(ch).add(fn)
    },
    removeListener: (ch, fn) => { listeners.get(ch)?.delete(fn) },
    removeAllListeners: (ch) => { calls.push(['removeAllListeners', ch]); listeners.delete(ch) },
    listenerCount: (ch) => listeners.get(ch)?.size || 0,
  }
}

test('defineChannelGroup 按 <id>:<verb>-<noun> 生成通道名并派生桥接声明', () => {
  const group = channels.defineChannelGroup('acme', {
    CHECK_ENVIRONMENT: { api: 'acmeCheckEnvironment' },
    VALIDATE_KEY: { api: 'acmeValidateKey', payload: (key, baseURL, model) => [{ key, baseURL, model }] },
    SAVE_PANEL_STATE_SYNC: { api: 'acmeSavePanelStateSync', kind: 'sendSync', name: 'acme:save-panel-state' },
    NOTIFY: { api: 'acmeNotify', kind: 'send' },
    AGENT_MESSAGE: { api: 'onAcmeAgentMessage', kind: 'on' },
    LOGIN_STATE: { api: 'onAcmeLoginState', kind: 'on', map: (data) => data?.state },
    ORCHESTRATE_ACTIVE_PROJECT: { api: 'acmeOrchestratorNoteActiveProject', payload: (cwd) => [{ cwd }] },
    INTERNAL_ONLY: {},
  })
  assert.ok(Object.isFrozen(group))
  assert.equal(group.CHECK_ENVIRONMENT, 'acme:check-environment')
  assert.equal(group.VALIDATE_KEY, 'acme:validate-key')
  assert.equal(group.SAVE_PANEL_STATE_SYNC, 'acme:save-panel-state')
  assert.equal(group.INTERNAL_ONLY, 'acme:internal-only')
  // 尚未登记：对通道注册表不可见
  assert.equal(channels.getChannelGroup('acme'), null)
  assert.equal(channels.ALL_CHANNELS.has(group.AGENT_MESSAGE), false)

  channels.registerChannelGroup('acme', group)
  assert.equal(channels.getChannelGroup('acme'), group)
  assert.equal(channels.ALL_CHANNELS.has(group.AGENT_MESSAGE), true)
  const registered = channels.getChannelGroups().find((entry) => entry.id === 'acme')
  assert.equal(registered.bridges.length, 7, '未声明 api 的条目不生成桥')
  assert.equal(registered.offApi, 'offAcmeAgentListeners')
})

test('通道组工厂在定义期拒绝不合法的声明', () => {
  assert.throws(() => channels.defineChannelGroup('Bad-Id', { A: {} }), /lowercase/)
  assert.throws(() => channels.defineChannelGroup('acme2', { 'lower-case': {} }), /UPPER_SNAKE_CASE/)
  assert.throws(() => channels.defineChannelGroup('acme3', { A: 'not-a-channel-name' }), /is not <provider>/)
  // 通道名前缀必须是本 provider：不得占用别家（含 core）的命名空间
  assert.throws(() => channels.defineChannelGroup('acme3', { A: { name: 'core:get-setting' } }), /with provider 'acme3'/)
  assert.throws(() => channels.defineChannelGroup('acme3', { A: 'claude-get-key' }), /with provider 'acme3'/)
  assert.throws(() => channels.defineChannelGroup('acme4', { A: { api: 'NotCamel' } }), /camelCase identifier/)
  assert.throws(() => channels.defineChannelGroup('acme5', { A: { api: 'a', kind: 'emit' } }), /unsupported kind/)
  assert.throws(() => channels.defineChannelGroup('acme6', { A: { api: 'a', kind: 'on', payload: () => [] } }), /take a callback/)
  assert.throws(() => channels.defineChannelGroup('acme7', { A: { api: 'same' }, B: { api: 'same' } }), /declared twice/)
  assert.throws(() => channels.createChannelGroup({ A: 'x:a' }, { bridges: [{ api: 'a', kind: 'invoke', channel: 'MISSING' }] }), /unknown channel key/)
})

test('registerChannelGroup：重复 id 与跨组重复通道值报错，含 core', () => {
  const group = channels.defineChannelGroup('acme8', { A: {} })
  assert.equal(channels.registerChannelGroup('acme8', group), group)
  assert.equal(channels.registerChannelGroup('acme8', group), group, '同一张表重复登记是幂等的')
  assert.throws(() => channels.registerChannelGroup('acme8', channels.defineChannelGroup('acme8', { B: {} })), /already registered/)
  assert.throws(
    // 用原始工厂造一张与 core 撞名的表（defineChannelGroup 的前缀约束本身造不出跨 provider 撞名）
    () => channels.registerChannelGroup('acme9', channels.createChannelGroup({ A: 'get-setting' })),
    /duplicate IPC channel get-setting in acme9 and core/,
  )
  assert.equal(channels.getChannelGroup('acme9'), null, '登记失败不留下半成品')
})

test('声明式桥：mock ipcRenderer 真执行，通道值、ipc 方法与参数形状逐项核对', () => {
  const { createAgentBridge } = require(preloadPath)
  const before = Object.keys(createAgentBridge(mockIpcRenderer()))
  const group = channels.defineChannelGroup('acme10', {
    AGENT_QUERY: { api: 'acme10AgentQuery' },
    VALIDATE_KEY: { api: 'acme10ValidateKey', payload: (key, baseURL, model) => [{ key, baseURL, model }] },
    SAVE_PANEL_STATE_SYNC: { api: 'acme10SavePanelStateSync', kind: 'sendSync' },
    NOTIFY: { api: 'acme10Notify', kind: 'send' },
    AGENT_MESSAGE: { api: 'onAcme10AgentMessage', kind: 'on' },
    LOGIN_STATE: { api: 'onAcme10LoginState', kind: 'on', map: (data) => data?.state },
    ORCHESTRATE_ACTIVE_PROJECT: { api: 'acme10OrchestratorNoteActiveProject', payload: (cwd) => [{ cwd }] },
    INTERNAL_ONLY: {},
  })
  channels.registerChannelGroup('acme10', group)

  const ipc = mockIpcRenderer()
  const bridge = createAgentBridge(ipc)
  const added = Object.keys(bridge).filter((name) => !before.includes(name))
  assert.deepEqual(added.sort(), [
    'acme10AgentQuery', 'acme10Notify', 'acme10OrchestratorNoteActiveProject', 'acme10SavePanelStateSync',
    'acme10ValidateKey', 'offAcme10AgentListeners', 'onAcme10AgentMessage', 'onAcme10LoginState',
  ])
  // 既有手写桥不受影响
  for (const name of before) assert.equal(typeof bridge[name], 'function', `${name} 仍存在`)

  bridge.acme10AgentQuery({ prompt: 'hi' })
  bridge.acme10ValidateKey('k', 'https://u', 'm')
  bridge.acme10SavePanelStateSync({ projects: [] })
  bridge.acme10Notify({ reason: 'x' })
  bridge.acme10OrchestratorNoteActiveProject('D:/proj')
  assert.deepEqual(ipc.calls, [
    ['invoke', 'acme10:agent-query', { prompt: 'hi' }],
    ['invoke', 'acme10:validate-key', { key: 'k', baseURL: 'https://u', model: 'm' }],
    ['sendSync', 'acme10:save-panel-state-sync', { projects: [] }],
    ['send', 'acme10:notify', { reason: 'x' }],
    ['invoke', 'acme10:orchestrate-active-project', { cwd: 'D:/proj' }],
  ])
})

test('声明式桥：on 返回只摘自己监听的解绑函数，off<Provider>AgentListeners 清整组', () => {
  const { createAgentBridge } = require(preloadPath)
  const ipc = mockIpcRenderer()
  const bridge = createAgentBridge(ipc)
  const seen = []
  const seenMapped = []
  const offA = bridge.onAcme10AgentMessage((data) => seen.push(data))
  bridge.onAcme10AgentMessage(() => seen.push('other'))
  const offLogin = bridge.onAcme10LoginState((state) => seenMapped.push(state))

  assert.equal(ipc.listenerCount('acme10:agent-message'), 2)
  assert.equal(ipc.listenerCount('acme10:login-state'), 1)
  for (const fn of ipc.listeners.get('acme10:agent-message')) fn({}, { text: 'hello' })
  for (const fn of ipc.listeners.get('acme10:login-state')) fn({}, { state: 'loggedIn' })
  assert.deepEqual(seen, [{ text: 'hello' }, 'other'])
  assert.deepEqual(seenMapped, ['loggedIn'], 'map 在回调前转换事件载荷')

  assert.equal(typeof offA, 'function')
  offA()
  assert.equal(ipc.listenerCount('acme10:agent-message'), 1, '解绑只摘自己这个监听器')
  offLogin()
  assert.equal(ipc.listenerCount('acme10:login-state'), 0)

  bridge.onAcme10AgentMessage(() => {})
  bridge.onAcme10LoginState(() => {})
  bridge.offAcme10AgentListeners()
  assert.equal(ipc.listenerCount('acme10:agent-message'), 0)
  assert.equal(ipc.listenerCount('acme10:login-state'), 0)
  assert.deepEqual(ipc.calls.filter((c) => c[0] === 'removeAllListeners').map((c) => c[1]).sort(),
    ['acme10:agent-message', 'acme10:login-state'])
})

test('声明与手写同名：创建期报错，不静默覆盖', () => {
  // 在隔离的模块实例上制造冲突，不把冲突组留在后续用例共享的注册表状态里
  const realChannels = require.cache[channelsPath]
  const realPreload = require.cache[preloadPath]
  try {
    delete require.cache[channelsPath]
    delete require.cache[preloadPath]
    const fresh = require(channelsPath)
    fresh.registerChannelGroup('acme11', fresh.defineChannelGroup('acme11', { GET_KEY: { api: 'claudeGetKey' } }))
    const { createAgentBridge } = require(preloadPath)
    assert.throws(() => createAgentBridge(mockIpcRenderer()), /claudeGetKey is both handwritten and declared/)
  } finally {
    require.cache[channelsPath] = realChannels
    delete require.cache[preloadPath]
    if (realPreload) require.cache[preloadPath] = realPreload
  }
})

test('桥与通道组一一对应：每条声明的通道都已登记进 ALL_CHANNELS', () => {
  for (const { id, channels: group, bridges } of channels.getChannelGroups()) {
    for (const declaration of bridges) {
      const value = group[declaration.channel]
      assert.ok(typeof value === 'string' && value.length > 0, `${id}.${declaration.channel} 有通道值`)
      assert.ok(channels.ALL_CHANNELS.has(value), `${id}.${declaration.channel} 的通道 ${value} 已登记`)
    }
  }
})

test('ipcChannels 加载失败时的 fallback：推送通道仍可订阅，且不产生声明式桥', () => {
  const { createAgentBridge } = require(preloadPath)
  const realChannels = require.cache[channelsPath]
  const realPreload = require.cache[preloadPath]
  const throwing = new Proxy({}, { get: (_target, prop) => { throw new Error(`boom:${String(prop)}`) } })
  try {
    require.cache[channelsPath] = { id: channelsPath, filename: channelsPath, loaded: true, exports: throwing }
    delete require.cache[preloadPath]
    const fallback = require(preloadPath)
    const ipc = mockIpcRenderer()
    const bridge = fallback.createAgentBridge(ipc)
    // 手写兼容桥里这一条沿用 Electron ipcRenderer.on 的返回值（不是解绑函数），只核对订阅落到了字面量通道
    bridge.onCodebuddyAgentDone(() => {})
    assert.equal(ipc.listenerCount('codebuddy:agent-done'), 1, 'fallback 保留推送通道字面量')
    const off = bridge.onCodebuddyLoginState(() => {})
    assert.equal(ipc.listenerCount('codebuddy:login-state'), 1)
    off()
    assert.equal(ipc.listenerCount('codebuddy:login-state'), 0)
    assert.equal(bridge.acme10AgentQuery, undefined, '注册表不可用时没有声明式桥')
  } finally {
    require.cache[channelsPath] = realChannels
    delete require.cache[preloadPath]
    if (realPreload) require.cache[preloadPath] = realPreload
  }
  // 还原后恢复
  assert.equal(typeof require(preloadPath).createAgentBridge(mockIpcRenderer()).acme10AgentQuery, 'function')
})
