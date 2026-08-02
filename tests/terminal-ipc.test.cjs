'use strict'

/**
 * terminalIpc 闸门契约（设计 6.4）：
 * - 控制面只收已注册 role（main-workbench/standalone-agent）的 sender，
 *   windowId 由 sender 推导，renderer 无法伪造；
 * - 数据面只收已注册终端视图（viewIdForSender 命中），viewId 由 main
 *   推导；未注册 sender 静默丢弃；
 * - broker 抛出的 TerminalProtocolError 映射为 {status:'error', code}。
 */

const assert = require('node:assert/strict')
const test = require('node:test')

const { registerTerminalIpc } = require('../electron/terminal/terminalIpc')
const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels')
const { TerminalProtocolError } = require('../electron/terminal/terminalHostProtocol')

function createFakeIpcMain() {
  const handlers = new Map()
  const listeners = new Map()
  return {
    handlers,
    listeners,
    handle(channel, fn) { handlers.set(channel, fn) },
    on(channel, fn) { listeners.set(channel, fn) },
    invoke(channel, event, payload) { return handlers.get(channel)(event, payload) },
    emit(channel, event, payload) { return listeners.get(channel)(event, payload) },
  }
}

function createHarness({ role = 'main-workbench', viewId = 'view-1' } = {}) {
  const ipcMain = createFakeIpcMain()
  const brokerCalls = []
  const managerCalls = []
  const roles = {
    getRoleForSender: () => role,
  }
  const viewManager = {
    ensureView: input => { managerCalls.push(['ensureView', input]); return { status: 'created', viewId, viewEpoch: 1 } },
    submitVisibility: input => { managerCalls.push(['submitVisibility', input]); return { applied: true, visible: true } },
    submitBounds: input => { managerCalls.push(['submitBounds', input]); return { applied: true, visible: true } },
    focusView: input => { managerCalls.push(['focusView', input]); return { applied: true } },
    requestNewTerminal: input => { managerCalls.push(['requestNewTerminal', input]); return { status: 'granted', requestId: input.requestId } },
    activateWorkspace: input => { managerCalls.push(['activateWorkspace', input]); return { status: 'selected', terminalId: 't-1' } },
    setTheme: input => { managerCalls.push(['setTheme', input]); return { applied: true } },
    markReady: id => { managerCalls.push(['markReady', id]); return { status: 'ready' } },
    viewIdForSender: id => (id === 777 ? viewId : null),
    windowIdForSender: id => (id === 777 ? 'win-1' : null),
    getState: windowId => (windowId === 'win-1' ? { viewId } : null),
  }
  const broker = {
    selectTerminal: input => { brokerCalls.push(['selectTerminal', input]); return { status: 'selected' } },
    killActive: input => { brokerCalls.push(['killActive', input]); return { status: 'kill-requested', terminalId: 't-1' } },
    reapWorkspace: input => { brokerCalls.push(['reapWorkspace', input]); return { status: 'reaped', count: 0 } },
    handleViewCreate: input => { brokerCalls.push(['handleViewCreate', input]); return { status: 'creating', terminalId: 't-1' } },
    handleViewAttach: input => { brokerCalls.push(['handleViewAttach', input]) },
    handleViewWrite: input => { brokerCalls.push(['handleViewWrite', input]) },
    handleViewResize: input => { brokerCalls.push(['handleViewResize', input]) },
    handleViewKill: input => { brokerCalls.push(['handleViewKill', input]) },
  }
  const openExternalCalls = []
  const openInAppCalls = []
  registerTerminalIpc({
    ipcMain,
    broker,
    viewManager,
    roles,
    controlRoles: ['main-workbench', 'standalone-agent'],
    resolveWindow: sender => (sender.id === 1 ? { contentView: {} } : null),
    openExternal: url => { openExternalCalls.push(url) },
    openInApp: (url, windowId) => { openInAppCalls.push({ url, windowId }) },
  })
  return { ipcMain, brokerCalls, managerCalls, openExternalCalls, openInAppCalls }
}

const CONTROL_SENDER = { id: 1 }
const VIEW_SENDER = { id: 777 }

test('控制面：未注册 role 的 sender 被拒（role 错误，不执行任何动作）', () => {
  const h = createHarness({ role: null })
  const result = h.ipcMain.invoke(CORE_CHANNELS.TERMINAL_VIEW_ENSURE, { sender: CONTROL_SENDER })
  assert.equal(result.status, 'error')
  assert.equal(result.code, 'role')
  assert.equal(h.managerCalls.length, 0)

  for (const channel of [
    CORE_CHANNELS.TERMINAL_VIEW_VISIBILITY,
    CORE_CHANNELS.TERMINAL_VIEW_NEW,
    CORE_CHANNELS.TERMINAL_VIEW_SELECT,
    CORE_CHANNELS.TERMINAL_VIEW_KILL_ACTIVE,
  ]) {
    const r = h.ipcMain.invoke(channel, { sender: CONTROL_SENDER }, {})
    assert.equal(r.code, 'role', channel)
  }
  assert.equal(h.brokerCalls.length, 0)
})

test('控制面：windowId 从 sender 推导，renderer 传入的伪造字段无效', () => {
  const h = createHarness()
  h.ipcMain.invoke(CORE_CHANNELS.TERMINAL_VIEW_ENSURE, { sender: CONTROL_SENDER }, { windowId: 'win-evil' })
  assert.deepEqual(h.managerCalls[0], ['ensureView', { windowId: 'win-1', window: { contentView: {} } }])

  h.ipcMain.invoke(CORE_CHANNELS.TERMINAL_VIEW_SELECT, { sender: CONTROL_SENDER }, { viewId: 'view-evil', terminalId: 't-9' })
  assert.deepEqual(h.brokerCalls[0], ['selectTerminal', { viewId: 'view-1', terminalId: 't-9' }])
})

test('控制面：standalone-agent role 同样放行；schema 校验拒绝坏 epoch', () => {
  const h = createHarness({ role: 'standalone-agent' })
  const ok = h.ipcMain.invoke(CORE_CHANNELS.TERMINAL_VIEW_ENSURE, { sender: CONTROL_SENDER })
  assert.equal(ok.status, 'created')

  const bad = h.ipcMain.invoke(CORE_CHANNELS.TERMINAL_VIEW_VISIBILITY, { sender: CONTROL_SENDER }, { viewEpoch: -1, visibilityRevision: 1, factors: {} })
  assert.equal(bad.code, 'schema')
})

test('控制面：NEW 校验 requestId/workspaceKey；管理器错误映射为 error payload', () => {
  const h = createHarness()
  const bad = h.ipcMain.invoke(CORE_CHANNELS.TERMINAL_VIEW_NEW, { sender: CONTROL_SENDER }, { requestId: '', workspaceKey: 'ws-a' })
  assert.equal(bad.code, 'request-id')
  assert.equal(h.managerCalls.length, 0)

  // viewManager 抛 TerminalProtocolError（如 view-absent）→ error payload
  const ipcMain = createFakeIpcMain()
  registerTerminalIpc({
    ipcMain,
    broker: {},
    viewManager: {
      requestNewTerminal: () => { throw new TerminalProtocolError('view-absent', 'ensure first') },
    },
    roles: { getRoleForSender: () => 'main-workbench' },
    controlRoles: ['main-workbench'],
    resolveWindow: () => ({}),
  })
  const r = ipcMain.invoke(CORE_CHANNELS.TERMINAL_VIEW_NEW, { sender: CONTROL_SENDER }, { requestId: 'r1', workspaceKey: 'ws-a' })
  assert.equal(r.status, 'error')
  assert.equal(r.code, 'view-absent')
})

test('控制面：SET_THEME（T5）净化后按 sender 推导 windowId；role/坏主题被拒', () => {
  const h = createHarness()
  // 合法主题：未知键被净化丢弃，windowId 由 sender 推导（伪造字段无效）
  const ok = h.ipcMain.invoke(CORE_CHANNELS.TERMINAL_SET_THEME, { sender: CONTROL_SENDER }, {
    windowId: 'win-evil',
    theme: { background: '#141414', foreground: '#e0e0e0', evil: '#123456' },
  })
  assert.deepEqual(ok, { applied: true })
  assert.deepEqual(h.managerCalls.at(-1), ['setTheme', {
    windowId: 'win-1',
    theme: { background: '#141414', foreground: '#e0e0e0' },
  }])
  // 缺基础色 → error payload（TerminalProtocolError 映射）
  const bad = h.ipcMain.invoke(CORE_CHANNELS.TERMINAL_SET_THEME, { sender: CONTROL_SENDER }, { theme: { background: '#000' } })
  assert.equal(bad.status, 'error')
  assert.equal(bad.code, 'missing-base-colors')
  // 未注册 role 被拒，不触达 viewManager
  const denied = createHarness({ role: null })
  const r = denied.ipcMain.invoke(CORE_CHANNELS.TERMINAL_SET_THEME, { sender: CONTROL_SENDER }, { theme: { background: '#000', foreground: '#fff' } })
  assert.equal(r.code, 'role')
  assert.equal(denied.managerCalls.length, 0)
})

test('数据面：CREATE 需要已注册视图 sender，viewId 由 main 推导', () => {
  const h = createHarness()
  const ok = h.ipcMain.invoke(CORE_CHANNELS.TERMINAL_CREATE, { sender: VIEW_SENDER }, { requestId: 'r1', cwdToken: 'tok', cols: 80, rows: 24 })
  assert.deepEqual(ok, { status: 'creating', terminalId: 't-1' })
  assert.deepEqual(h.brokerCalls[0], ['handleViewCreate', { viewId: 'view-1', requestId: 'r1', cwdToken: 'tok', cols: 80, rows: 24 }])

  const stranger = h.ipcMain.invoke(CORE_CHANNELS.TERMINAL_CREATE, { sender: { id: 1234 } }, { requestId: 'r1', cwdToken: 'tok', cols: 80, rows: 24 })
  assert.equal(stranger.code, 'unknown-view')
  assert.equal(h.brokerCalls.length, 1)
})

test('数据面：write/resize/kill/attach 未注册 sender 静默丢弃，注册 sender 转发', () => {
  const h = createHarness()
  for (const channel of [CORE_CHANNELS.TERMINAL_WRITE, CORE_CHANNELS.TERMINAL_RESIZE, CORE_CHANNELS.TERMINAL_KILL, CORE_CHANNELS.TERMINAL_ATTACH]) {
    h.ipcMain.emit(channel, { sender: { id: 1234 } }, { terminalId: 't-1', data: 'x' })
  }
  assert.equal(h.brokerCalls.length, 0)

  h.ipcMain.emit(CORE_CHANNELS.TERMINAL_WRITE, { sender: VIEW_SENDER }, { terminalId: 't-1', data: 'dir\r' })
  assert.deepEqual(h.brokerCalls[0], ['handleViewWrite', { viewId: 'view-1', terminalId: 't-1', data: 'dir\r' }])
  h.ipcMain.emit(CORE_CHANNELS.TERMINAL_ATTACH, { sender: VIEW_SENDER }, { terminalId: 't-1', lastSeq: 0 })
  assert.deepEqual(h.brokerCalls[1], ['handleViewAttach', { viewId: 'view-1', terminalId: 't-1', lastSeq: 0 }])
})

test('数据面：broker 抛 TerminalProtocolError 不炸 IPC 层（记日志、不抛）', () => {
  const ipcMain = createFakeIpcMain()
  registerTerminalIpc({
    ipcMain,
    broker: {
      handleViewWrite: () => { throw new TerminalProtocolError('not-owner', 'nope') },
      handleViewAttach: () => {},
      handleViewResize: () => {},
      handleViewKill: () => {},
    },
    viewManager: { viewIdForSender: () => 'view-1', markReady: () => ({}) },
    roles: { getRoleForSender: () => null },
    controlRoles: ['main-workbench'],
    resolveWindow: () => null,
    logger: () => {},
  })
  assert.doesNotThrow(() => {
    ipcMain.emit(CORE_CHANNELS.TERMINAL_WRITE, { sender: VIEW_SENDER }, { terminalId: 't-1', data: 'x' })
  })
})

test('VIEW_READY 驱动 markReady（sender.id 寻址）', () => {
  const h = createHarness()
  h.ipcMain.emit(CORE_CHANNELS.TERMINAL_VIEW_READY, { sender: VIEW_SENDER })
  assert.deepEqual(h.managerCalls, [['markReady', 777]])
})

test('外链面（T5d）：未注册 sender / 非 http(s) URL 静默丢弃，合法 https 打开一次', () => {
  const h = createHarness()
  // 非注册视图 sender：不打开
  h.ipcMain.emit(CORE_CHANNELS.TERMINAL_OPEN_EXTERNAL, { sender: { id: 1234 } }, { url: 'https://example.com' })
  assert.equal(h.openExternalCalls.length, 0)
  // 协议/形状非法：不打开（file://、javascript:、空、超长、非字符串）
  for (const url of ['file:///c:/windows/system32', 'javascript:alert(1)', '', 'x'.repeat(3000), 42]) {
    h.ipcMain.emit(CORE_CHANNELS.TERMINAL_OPEN_EXTERNAL, { sender: VIEW_SENDER }, { url })
  }
  assert.equal(h.openExternalCalls.length, 0)
  // 合法 http/https 从注册视图 sender 打开
  h.ipcMain.emit(CORE_CHANNELS.TERMINAL_OPEN_EXTERNAL, { sender: VIEW_SENDER }, { url: 'https://example.com/docs' })
  h.ipcMain.emit(CORE_CHANNELS.TERMINAL_OPEN_EXTERNAL, { sender: VIEW_SENDER }, { url: 'http://localhost:5173' })
  assert.deepEqual(h.openExternalCalls, ['https://example.com/docs', 'http://localhost:5173'])
})

test('内链面（#6）：web-link 经 TERMINAL_OPEN_IN_APP 路由到宿主窗口 windowId', () => {
  const h = createHarness()
  // 非注册视图 sender：不路由
  h.ipcMain.emit(CORE_CHANNELS.TERMINAL_OPEN_IN_APP, { sender: { id: 1234 } }, { url: 'https://example.com' })
  assert.equal(h.openInAppCalls.length, 0)
  // 协议/形状非法：不路由（file://、javascript:、空、超长、非字符串）
  for (const url of ['file:///c:/windows/system32', 'javascript:alert(1)', '', 'x'.repeat(3000), 42]) {
    h.ipcMain.emit(CORE_CHANNELS.TERMINAL_OPEN_IN_APP, { sender: VIEW_SENDER }, { url })
  }
  assert.equal(h.openInAppCalls.length, 0)
  // 合法 http/https 从注册视图 sender 路由到其宿主窗口（windowId 由 main 推导）
  h.ipcMain.emit(CORE_CHANNELS.TERMINAL_OPEN_IN_APP, { sender: VIEW_SENDER }, { url: 'https://example.com/docs' })
  h.ipcMain.emit(CORE_CHANNELS.TERMINAL_OPEN_IN_APP, { sender: VIEW_SENDER }, { url: 'http://localhost:5173' })
  assert.deepEqual(h.openInAppCalls, [
    { url: 'https://example.com/docs', windowId: 'win-1' },
    { url: 'http://localhost:5173', windowId: 'win-1' },
  ])
})

// ── E 线：每项目终端（activate-workspace / reap-workspace 控制面）──

test('E：ACTIVATE_WORKSPACE 控制面转发，autoCreate 默认 true、windowId 由 sender 推导', () => {
  const h = createHarness()
  const ok = h.ipcMain.invoke(CORE_CHANNELS.TERMINAL_VIEW_ACTIVATE_WORKSPACE, { sender: CONTROL_SENDER }, {
    windowId: 'win-evil', // 伪造字段无效
    workspaceKey: 'ws-a',
  })
  assert.deepEqual(ok, { status: 'selected', terminalId: 't-1' })
  assert.deepEqual(h.managerCalls, [['activateWorkspace', { windowId: 'win-1', workspaceKey: 'ws-a', autoCreate: true }]])

  h.ipcMain.invoke(CORE_CHANNELS.TERMINAL_VIEW_ACTIVATE_WORKSPACE, { sender: CONTROL_SENDER }, { workspaceKey: 'ws-b', autoCreate: false })
  assert.deepEqual(h.managerCalls.at(-1), ['activateWorkspace', { windowId: 'win-1', workspaceKey: 'ws-b', autoCreate: false }])
})

test('E：ACTIVATE_WORKSPACE role/坏 workspaceKey 被拒，不触达 viewManager', () => {
  const denied = createHarness({ role: null })
  const r = denied.ipcMain.invoke(CORE_CHANNELS.TERMINAL_VIEW_ACTIVATE_WORKSPACE, { sender: CONTROL_SENDER }, { workspaceKey: 'ws-a' })
  assert.equal(r.code, 'role')
  assert.equal(denied.managerCalls.length, 0)

  const h = createHarness()
  for (const bad of ['', '\0', 'x'.repeat(2048), 42]) {
    const result = h.ipcMain.invoke(CORE_CHANNELS.TERMINAL_VIEW_ACTIVATE_WORKSPACE, { sender: CONTROL_SENDER }, { workspaceKey: bad })
    assert.equal(result.code, 'workspace-key', JSON.stringify(bad))
  }
  assert.equal(h.managerCalls.length, 0)
})

test('E：REAP_WORKSPACE 控制面转发，viewId 由 sender 推导；role/坏 key 被拒', () => {
  const h = createHarness()
  const ok = h.ipcMain.invoke(CORE_CHANNELS.TERMINAL_VIEW_REAP_WORKSPACE, { sender: CONTROL_SENDER }, {
    viewId: 'view-evil', // 伪造字段无效
    workspaceKey: 'ws-a',
  })
  assert.deepEqual(ok, { status: 'reaped', count: 0 })
  assert.deepEqual(h.brokerCalls, [['reapWorkspace', { viewId: 'view-1', workspaceKey: 'ws-a' }]])

  const denied = createHarness({ role: null })
  const r = denied.ipcMain.invoke(CORE_CHANNELS.TERMINAL_VIEW_REAP_WORKSPACE, { sender: CONTROL_SENDER }, { workspaceKey: 'ws-a' })
  assert.equal(r.code, 'role')
  assert.equal(denied.brokerCalls.length, 0)

  const bad = h.ipcMain.invoke(CORE_CHANNELS.TERMINAL_VIEW_REAP_WORKSPACE, { sender: CONTROL_SENDER }, { workspaceKey: '' })
  assert.equal(bad.code, 'workspace-key')
  // 坏 key 未触达 broker
  assert.equal(h.brokerCalls.length, 1)
})
