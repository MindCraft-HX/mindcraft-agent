'use strict'

/**
 * webappIpc 闸门契约（W5）：
 * - 控制面只收已注册 role 的 sender；windowId 由 sender 推导
 *   （win-<webContents.id>），renderer 无法伪造他窗口身份；
 * - workspaceId 有界字符串校验；viewEpoch/visibilityRevision 非负整数；
 * - 受管 view 无数据面通道（页面状态经 webContents 事件采集单播）；
 * - 全通道错误统一 { status:'error', code, message } 载荷。
 */

const assert = require('node:assert/strict')
const test = require('node:test')

const { registerWebappIpc } = require('../electron/webapp/webappIpc')
const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels')

function createFakeIpcMain() {
  const handlers = new Map()
  return {
    handlers,
    handle(channel, fn) { handlers.set(channel, fn) },
    invoke(channel, event, payload) { return handlers.get(channel)(event, payload) },
  }
}

function createHarness({ role = 'main-workbench' } = {}) {
  const ipcMain = createFakeIpcMain()
  const managerCalls = []
  const viewManager = {
    openWorkspace: input => { managerCalls.push(['openWorkspace', input]); return { status: 'created', workspaceId: 'zhijiang-erp', viewEpoch: 1, requestId: input.requestId } },
    navigate: input => { managerCalls.push(['navigate', input]); return { status: 'applied', workspaceId: input.workspaceId } },
    goBack: input => { managerCalls.push(['goBack', input]); return { status: 'applied', workspaceId: input.workspaceId } },
    goForward: input => { managerCalls.push(['goForward', input]); return { status: 'noop', workspaceId: input.workspaceId } },
    reload: input => { managerCalls.push(['reload', input]); return { status: 'applied', workspaceId: input.workspaceId } },
    stop: input => { managerCalls.push(['stop', input]); return { status: 'applied', workspaceId: input.workspaceId } },
    closeWorkspace: input => { managerCalls.push(['closeWorkspace', input]); return { status: 'closed', workspaceId: input.workspaceId } },
    setDevTools: input => { managerCalls.push(['setDevTools', input]); return { status: 'opened', workspaceId: input.workspaceId } },
    submitVisibility: input => { managerCalls.push(['submitVisibility', input]); return { applied: true, visible: true } },
    submitBounds: input => { managerCalls.push(['submitBounds', input]); return { applied: true, visible: true } },
    focusWorkspace: input => { managerCalls.push(['focusWorkspace', input]); return { applied: true } },
    getState: windowId => { managerCalls.push(['getState', windowId]); return { workspaces: [] } },
  }
  const roles = { getRoleForSender: () => role }
  registerWebappIpc({
    ipcMain,
    viewManager,
    roles,
    controlRoles: ['main-workbench', 'standalone-agent'],
    resolveWindow: sender => (sender.id === 1 ? { contentView: {} } : null),
  })
  return { ipcMain, managerCalls }
}

const CONTROL_SENDER = { id: 1 }

const ALL_CONTROL_CHANNELS = [
  CORE_CHANNELS.WEBAPP_VIEW_OPEN,
  CORE_CHANNELS.WEBAPP_VIEW_NAVIGATE,
  CORE_CHANNELS.WEBAPP_VIEW_BACK,
  CORE_CHANNELS.WEBAPP_VIEW_FORWARD,
  CORE_CHANNELS.WEBAPP_VIEW_RELOAD,
  CORE_CHANNELS.WEBAPP_VIEW_STOP,
  CORE_CHANNELS.WEBAPP_VIEW_CLOSE,
  CORE_CHANNELS.WEBAPP_VIEW_DEVTOOLS,
  CORE_CHANNELS.WEBAPP_VIEW_VISIBILITY,
  CORE_CHANNELS.WEBAPP_VIEW_BOUNDS,
  CORE_CHANNELS.WEBAPP_VIEW_FOCUS,
  CORE_CHANNELS.WEBAPP_VIEW_STATE,
]

test('控制面：未注册 role 的 sender 全通道被拒（不执行任何动作）', () => {
  const h = createHarness({ role: null })
  for (const channel of ALL_CONTROL_CHANNELS) {
    const r = h.ipcMain.invoke(channel, { sender: CONTROL_SENDER }, {})
    assert.equal(r.status, 'error', channel)
    assert.equal(r.code, 'role', channel)
  }
  assert.equal(h.managerCalls.length, 0)
})

test('openWorkspace：合法 sender → windowId 由 sender 推导 + requestId 回显', () => {
  const h = createHarness()
  const r = h.ipcMain.invoke(
    CORE_CHANNELS.WEBAPP_VIEW_OPEN,
    { sender: CONTROL_SENDER },
    { manifest: { workspaceId: 'zhijiang-erp' }, requestId: 'req-9' },
  )
  assert.equal(r.status, 'created')
  assert.equal(r.requestId, 'req-9')
  assert.equal(h.managerCalls.length, 1)
  const [method, input] = h.managerCalls[0]
  assert.equal(method, 'openWorkspace')
  assert.equal(input.windowId, 'win-1')
  assert.equal(input.manifest.workspaceId, 'zhijiang-erp')
})

test('openWorkspace：host 窗口缺失 → window-missing', () => {
  const h = createHarness()
  const r = h.ipcMain.invoke(
    CORE_CHANNELS.WEBAPP_VIEW_OPEN,
    { sender: { id: 404 } },
    { manifest: { workspaceId: 'zhijiang-erp' } },
  )
  assert.equal(r.status, 'error')
  assert.equal(r.code, 'window-missing')
  assert.equal(h.managerCalls.length, 0)
})

test('workspaceId 校验：空/超长/含 NUL → schema 错误', () => {
  const h = createHarness()
  for (const bad of ['', 'x'.repeat(65), 'bad\0id', null, 42]) {
    const r = h.ipcMain.invoke(
      CORE_CHANNELS.WEBAPP_VIEW_NAVIGATE,
      { sender: CONTROL_SENDER },
      { workspaceId: bad, url: 'https://erp-test.mindcraft.example/' },
    )
    assert.equal(r.status, 'error')
    assert.equal(r.code, 'schema')
  }
  assert.equal(h.managerCalls.length, 0)
})

test('visibility/bounds/focus：viewEpoch/visibilityRevision 非负整数校验', () => {
  const h = createHarness()
  const cases = [
    [CORE_CHANNELS.WEBAPP_VIEW_VISIBILITY, { workspaceId: 'zhijiang-erp', viewEpoch: -1, visibilityRevision: 1, factors: {} }],
    [CORE_CHANNELS.WEBAPP_VIEW_VISIBILITY, { workspaceId: 'zhijiang-erp', viewEpoch: 1, visibilityRevision: 1.5, factors: {} }],
    [CORE_CHANNELS.WEBAPP_VIEW_VISIBILITY, { workspaceId: 'zhijiang-erp', visibilityRevision: 0, factors: {} }],
    [CORE_CHANNELS.WEBAPP_VIEW_BOUNDS, { workspaceId: 'zhijiang-erp', viewEpoch: 1, visibilityRevision: NaN, bounds: {} }],
    [CORE_CHANNELS.WEBAPP_VIEW_FOCUS, { workspaceId: 'zhijiang-erp', viewEpoch: '1' }],
  ]
  for (const [channel, payload] of cases) {
    const r = h.ipcMain.invoke(channel, { sender: CONTROL_SENDER }, payload)
    assert.equal(r.status, 'error', `${channel}: ${JSON.stringify(payload)}`)
    assert.equal(r.code, 'schema')
  }
  assert.equal(h.managerCalls.length, 0)
})

test('back/forward/reload/stop/close：通道-方法表分发 + windowId 推导', () => {
  const h = createHarness()
  const matrix = [
    [CORE_CHANNELS.WEBAPP_VIEW_BACK, 'goBack'],
    [CORE_CHANNELS.WEBAPP_VIEW_FORWARD, 'goForward'],
    [CORE_CHANNELS.WEBAPP_VIEW_RELOAD, 'reload'],
    [CORE_CHANNELS.WEBAPP_VIEW_STOP, 'stop'],
    [CORE_CHANNELS.WEBAPP_VIEW_CLOSE, 'closeWorkspace'],
  ]
  for (const [channel, method] of matrix) {
    const r = h.ipcMain.invoke(channel, { sender: CONTROL_SENDER }, { workspaceId: 'zhijiang-erp' })
    assert.notEqual(r.status, 'error', channel)
    const call = h.managerCalls.find(([m]) => m === method)
    assert.ok(call, `${method} dispatched`)
    assert.equal(call[1].windowId, 'win-1')
    assert.equal(call[1].workspaceId, 'zhijiang-erp')
  }
})

test('注册防线：缺 ipcMain/viewManager/roles/resolveWindow/controlRoles 抛错', () => {
  assert.throws(() => registerWebappIpc({}))
  assert.throws(() => registerWebappIpc({ ipcMain: createFakeIpcMain() }))
  assert.throws(() => registerWebappIpc({ ipcMain: createFakeIpcMain(), viewManager: {} }))
  assert.throws(() => registerWebappIpc({ ipcMain: createFakeIpcMain(), viewManager: {}, roles: {} }))
  assert.throws(() => registerWebappIpc({ ipcMain: createFakeIpcMain(), viewManager: {}, roles: {}, resolveWindow: () => null }))
  assert.throws(() => registerWebappIpc({ ipcMain: createFakeIpcMain(), viewManager: {}, roles: {}, resolveWindow: () => null, controlRoles: [] }))
})
