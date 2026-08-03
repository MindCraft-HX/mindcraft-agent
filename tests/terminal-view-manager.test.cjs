'use strict'

/**
 * terminalViewManager 生命周期契约（设计 6.2）：
 * absent → loading → ready-hidden → visible；crash/超时回收 + PTY 随
 * 视图销毁；viewEpoch 单调；keep-last 新建意图在 ready 后兑现。
 * 全部用注入的假 view/window/broker/coordinator 驱动。
 */

const assert = require('node:assert/strict')
const test = require('node:test')

const { createTerminalViewManager } = require('../electron/terminal/terminalViewManager')
const { createSurfaceCoordinator } = require('../electron/surfaces/nativeSurfaceCoordinator')

let nextWebContentsId = 1000

function createFakeView() {
  const listeners = new Map()
  const wc = {
    id: ++nextWebContentsId,
    sent: [],
    loadedFiles: [],
    destroyed: false,
    on(channel, fn) { listeners.set(channel, fn) },
    emit(channel, ...args) { listeners.get(channel)?.(...args) },
    send(channel, payload) { this.sent.push([channel, payload]) },
    loadFile(p) { this.loadedFiles.push(p) },
    isDestroyed() { return this.destroyed },
    close() { this.destroyed = true },
    focus() { this.focused = true },
    focused: false,
    isFocused() { return this.focused },
  }
  const view = {
    webContents: wc,
    visible: null,
    bounds: null,
    setVisible(v) { this.visible = v },
    setBounds(b) { this.bounds = b },
  }
  return view
}

function createFakeWindow() {
  const children = []
  return {
    children,
    contentView: {
      addChildView(v) { children.push(v) },
      removeChildView(v) {
        const i = children.indexOf(v)
        if (i >= 0) children.splice(i, 1)
      },
    },
    webContents: {
      focusCount: 0,
      focus() { this.focusCount += 1 },
    },
  }
}

function createHarness({ readyTimeoutMs = 100 } = {}) {
  const timers = []
  const brokerCalls = []
  const rendererPushes = []
  const grants = []
  const activateCalls = []
  const coordinator = createSurfaceCoordinator()
  const broker = {
    registerView(input) { brokerCalls.push(['registerView', input]) },
    destroyView(viewId) { brokerCalls.push(['destroyView', viewId]) },
    requestCreateGrant(input) { grants.push(input) },
    activateWorkspace(input) { activateCalls.push(input); return { status: 'selected', terminalId: 't-1' } },
  }
  const manager = createTerminalViewManager({
    createView: () => createFakeView(),
    coordinator,
    broker,
    preloadPath: '/fake/preload.js',
    rendererPath: '/fake/index.html',
    readyTimeoutMs,
    pushToRenderer: (windowId, payload) => rendererPushes.push({ windowId, payload }),
    setTimeoutFn: fn => { timers.push(fn); return timers.length },
    clearTimeoutFn: () => {},
  })
  const win = createFakeWindow()
  return {
    manager, coordinator, broker, brokerCalls, rendererPushes, grants, activateCalls, win,
    runTimers() { timers.splice(0).forEach(fn => fn()) },
    viewOf(windowId) { return win.children[0] },
  }
}

const W = 'win-1'

test('ensureView 创建沙箱视图：默认隐藏、加载 renderer、状态 loading', () => {
  const h = createHarness()
  const result = h.manager.ensureView({ windowId: W, window: h.win })
  assert.equal(result.status, 'created')
  assert.equal(result.viewEpoch, 1)
  assert.equal(h.win.children.length, 1)
  const view = h.viewOf(W)
  assert.equal(view.visible, false)
  assert.deepEqual(view.webContents.loadedFiles, ['/fake/index.html'])
  assert.deepEqual(h.manager.getState(W), { windowId: W, viewId: result.viewId, viewEpoch: 1, state: 'loading' })
  // 重复 ensure 不重建
  assert.equal(h.manager.ensureView({ windowId: W, window: h.win }).status, 'loading')
  assert.equal(h.win.children.length, 1)
})

test('markReady：registerView + 状态 ready-hidden；非当前视图 sender 忽略', () => {
  const h = createHarness()
  const { viewId } = h.manager.ensureView({ windowId: W, window: h.win })
  assert.equal(h.manager.markReady(999999).status, 'ignored')
  const wcId = h.viewOf(W).webContents.id
  const ready = h.manager.markReady(wcId)
  assert.deepEqual(ready, { status: 'ready', viewId, viewEpoch: 1 })
  assert.deepEqual(h.brokerCalls, [['registerView', { viewId, viewEpoch: 1, ownerHostWindowId: W }]])
  assert.equal(h.manager.getState(W).state, 'ready-hidden')
})

test('visibility/bounds 经 coordinator 合成；stale revision/epoch 被拒', () => {
  const h = createHarness()
  h.manager.ensureView({ windowId: W, window: h.win })
  h.manager.markReady(h.viewOf(W).webContents.id)
  const r1 = h.manager.submitVisibility({ windowId: W, viewEpoch: 1, visibilityRevision: 1, factors: { dockOpen: true } })
  assert.deepEqual(r1, { applied: true, visible: true })
  assert.equal(h.manager.getState(W).state, 'visible')
  assert.equal(h.viewOf(W).visible, true)

  const r2 = h.manager.submitBounds({ windowId: W, viewEpoch: 1, visibilityRevision: 2, bounds: { x: 0, y: 400, width: 900, height: 300 } })
  assert.equal(r2.applied, true)
  assert.deepEqual(h.viewOf(W).bounds, { x: 0, y: 400, width: 900, height: 300 })

  assert.equal(h.manager.submitVisibility({ windowId: W, viewEpoch: 1, visibilityRevision: 3, factors: { dockOpen: false } }).applied, true)
  assert.equal(h.viewOf(W).visible, false)
  assert.equal(h.manager.submitVisibility({ windowId: W, viewEpoch: 0, visibilityRevision: 9, factors: { dockOpen: true } }).reason, 'stale-epoch')
  assert.equal(h.manager.submitVisibility({ windowId: W, viewEpoch: 1, visibilityRevision: 1, factors: { dockOpen: true } }).reason, 'stale-revision')
})

test('loading 期间 submitVisibility 不置 ready 状态、viewReady factor 强制隐藏', () => {
  const h = createHarness()
  h.manager.ensureView({ windowId: W, window: h.win })
  const r = h.manager.submitVisibility({ windowId: W, viewEpoch: 1, visibilityRevision: 1, factors: { dockOpen: true } })
  assert.deepEqual(r, { applied: true, visible: false }) // viewReady=false
  assert.equal(h.manager.getState(W).state, 'loading')
  assert.equal(h.viewOf(W).visible, false)
})

test('requestNewTerminal（A2-4）：loading 时逐个排队，ready 后全部兑现不覆盖', () => {
  const h = createHarness()
  h.manager.ensureView({ windowId: W, window: h.win })
  assert.equal(h.manager.requestNewTerminal({ windowId: W, requestId: 'r1', workspaceKey: 'ws-a' }).status, 'queued')
  assert.equal(h.manager.requestNewTerminal({ windowId: W, requestId: 'r2', workspaceKey: 'ws-a' }).status, 'queued')
  assert.equal(h.grants.length, 0)
  h.manager.markReady(h.viewOf(W).webContents.id)
  // 两个请求都拿到 grant（此前 keep-last 覆盖，r1 静默丢弃）
  assert.deepEqual(h.grants, [
    { viewId: 'terminal-view-win-1', requestId: 'r1', workspaceKey: 'ws-a' },
    { viewId: 'terminal-view-win-1', requestId: 'r2', workspaceKey: 'ws-a' },
  ])
  // ready 后直接签发
  assert.equal(h.manager.requestNewTerminal({ windowId: W, requestId: 'r3', workspaceKey: 'ws-b' }).status, 'granted')
  assert.equal(h.grants.length, 3)
})

test('view 不存在时 requestNewTerminal 抛 view-absent', () => {
  const h = createHarness()
  assert.throws(() => h.manager.requestNewTerminal({ windowId: W, requestId: 'r1', workspaceKey: 'ws-a' }), /view-absent|ensure/)
})

// ── E 线：每项目终端激活（ready 直通 / loading 排队 / 超限 / view-absent）──

test('E：activateWorkspace ready 时直通 broker，携带 viewId/workspaceKey/autoCreate', () => {
  const h = createHarness()
  h.manager.ensureView({ windowId: W, window: h.win })
  h.manager.markReady(h.viewOf(W).webContents.id)
  const result = h.manager.activateWorkspace({ windowId: W, workspaceKey: 'ws-b', autoCreate: true })
  assert.deepEqual(result, { status: 'selected', terminalId: 't-1' })
  assert.deepEqual(h.activateCalls, [
    { viewId: 'terminal-view-win-1', workspaceKey: 'ws-b', autoCreate: true },
  ])
  // autoCreate 默认 true（renderer 省略字段时语义保持）
  h.manager.activateWorkspace({ windowId: W, workspaceKey: 'ws-a' })
  assert.deepEqual(h.activateCalls.at(-1), { viewId: 'terminal-view-win-1', workspaceKey: 'ws-a', autoCreate: true })
})

test('E：activateWorkspace loading 时排队，ready 后经 broker.activateWorkspace 兑现', () => {
  const h = createHarness()
  h.manager.ensureView({ windowId: W, window: h.win })
  const queued = h.manager.activateWorkspace({ windowId: W, workspaceKey: 'ws-b', autoCreate: false })
  assert.deepEqual(queued, { status: 'queued', workspaceKey: 'ws-b' })
  assert.equal(h.activateCalls.length, 0, 'loading 期间不得直通 broker')
  h.manager.markReady(h.viewOf(W).webContents.id)
  assert.deepEqual(h.activateCalls, [
    { viewId: 'terminal-view-win-1', workspaceKey: 'ws-b', autoCreate: false },
  ])
})

test('E：activateWorkspace 与 requestNewTerminal 同一排队队列，ready 后按序兑现', () => {
  const h = createHarness()
  h.manager.ensureView({ windowId: W, window: h.win })
  h.manager.requestNewTerminal({ windowId: W, requestId: 'r1', workspaceKey: 'ws-a' })
  h.manager.activateWorkspace({ windowId: W, workspaceKey: 'ws-b' })
  h.manager.requestNewTerminal({ windowId: W, requestId: 'r2', workspaceKey: 'ws-c' })
  assert.equal(h.grants.length, 0)
  assert.equal(h.activateCalls.length, 0)
  h.manager.markReady(h.viewOf(W).webContents.id)
  // 队列按到达顺序逐个兑现：grant、activate、grant
  assert.deepEqual(h.grants, [
    { viewId: 'terminal-view-win-1', requestId: 'r1', workspaceKey: 'ws-a' },
    { viewId: 'terminal-view-win-1', requestId: 'r2', workspaceKey: 'ws-c' },
  ])
  assert.deepEqual(h.activateCalls, [
    { viewId: 'terminal-view-win-1', workspaceKey: 'ws-b', autoCreate: true },
  ])
})

test('E：activateWorkspace view 不存在抛 view-absent；排队超限返回 limit', () => {
  const h = createHarness()
  assert.throws(() => h.manager.activateWorkspace({ windowId: W, workspaceKey: 'ws-a' }), /view-absent|ensure/)
  // loading 排队超过窗口限额 → limit error（不直通 broker）
  h.manager.ensureView({ windowId: W, window: h.win })
  for (let i = 0; i < 8; i += 1) {
    h.manager.requestNewTerminal({ windowId: W, requestId: `r-${i}`, workspaceKey: 'ws-a' })
  }
  const result = h.manager.activateWorkspace({ windowId: W, workspaceKey: 'ws-b' })
  assert.equal(result.status, 'error')
  assert.equal(result.code, 'limit')
  assert.equal(h.activateCalls.length, 0)
})

test('ready 超时：回收视图、销毁 PTY（broker.destroyView）、投影错误', () => {
  const h = createHarness()
  const { viewId } = h.manager.ensureView({ windowId: W, window: h.win })
  h.runTimers()
  assert.equal(h.manager.getState(W), null)
  assert.deepEqual(h.brokerCalls, [['destroyView', viewId]])
  assert.equal(h.win.children.length, 0)
  assert.deepEqual(h.rendererPushes.at(-1).payload.error, { code: 'view-crashed', reason: 'ready-timeout' })
  // 重建 epoch 单调
  const again = h.manager.ensureView({ windowId: W, window: h.win })
  assert.equal(again.viewEpoch, 2)
})

test('render-process-gone：回收 + 错误投影；旧视图迟到事件不影响新视图', () => {
  const h = createHarness()
  h.manager.ensureView({ windowId: W, window: h.win })
  h.manager.markReady(h.viewOf(W).webContents.id)
  const oldView = h.viewOf(W)
  oldView.webContents.emit('render-process-gone')
  assert.equal(h.manager.getState(W), null)
  assert.deepEqual(h.brokerCalls.at(-1), ['destroyView', 'terminal-view-win-1'])
  assert.deepEqual(h.rendererPushes.at(-1).payload.error, { code: 'view-crashed', reason: 'render-process-gone' })

  h.manager.ensureView({ windowId: W, window: h.win })
  assert.equal(h.manager.getState(W).viewEpoch, 2)
  // 旧 webContents 的迟到 destroyed 事件不得命中新 record
  oldView.webContents.emit('destroyed')
  assert.equal(h.manager.getState(W).viewEpoch, 2)
})

test('destroyWindow：回收视图与 PTY；重复调用幂等', () => {
  const h = createHarness()
  h.manager.ensureView({ windowId: W, window: h.win })
  h.manager.markReady(h.viewOf(W).webContents.id)
  assert.equal(h.manager.destroyWindow(W).status, 'destroyed')
  assert.deepEqual(h.brokerCalls.at(-1), ['destroyView', 'terminal-view-win-1'])
  assert.equal(h.win.children.length, 0)
  assert.equal(h.manager.destroyWindow(W).status, 'noop')
})

test('sendToView / viewIdForSender 按 record 寻址', () => {
  const h = createHarness()
  const { viewId } = h.manager.ensureView({ windowId: W, window: h.win })
  const wcId = h.viewOf(W).webContents.id
  assert.equal(h.manager.viewIdForSender(wcId), viewId)
  assert.equal(h.manager.viewIdForSender(42), null)
  assert.equal(h.manager.sendToView(viewId, { channel: 'terminal-data', data: 'x' }), true)
  assert.deepEqual(h.viewOf(W).webContents.sent, [['terminal-data', { channel: 'terminal-data', data: 'x' }]])
  assert.equal(h.manager.sendToView('terminal-view-nope', { channel: 'c' }), false)
})

test('windowIdForSender（#6）：按 webContents id 反向寻址宿主窗口；未知 sender 返回 null', () => {
  const h = createHarness()
  h.manager.ensureView({ windowId: W, window: h.win })
  const wcId = h.viewOf(W).webContents.id
  assert.equal(h.manager.windowIdForSender(wcId), W)
  assert.equal(h.manager.windowIdForSender(42), null)
  // 视图销毁后反向寻址失效（不残留）
  h.manager.destroyWindow(W)
  assert.equal(h.manager.windowIdForSender(wcId), null)
})

test('setTheme（T5）：view 缺席/loading 时缓存延迟应用；ready 时立即单播；重建后 markReady 重放', () => {
  const h = createHarness()
  const theme = { background: '#141414', foreground: '#e0e0e0' }
  // view 缺席：缓存，标记 deferred
  assert.deepEqual(h.manager.setTheme({ windowId: W, theme }), { applied: true, deferred: 'view-absent' })
  // loading：缓存但不发送
  h.manager.ensureView({ windowId: W, window: h.win })
  assert.deepEqual(h.manager.setTheme({ windowId: W, theme }), { applied: true, deferred: 'view-loading' })
  assert.equal(h.viewOf(W).webContents.sent.length, 0)
  // markReady 重放缓存主题（设计：主题不绑 viewEpoch，跨重建存活）
  h.manager.markReady(h.viewOf(W).webContents.id)
  assert.deepEqual(h.viewOf(W).webContents.sent, [
    ['terminal-view-theme', { channel: 'terminal-view-theme', theme }],
  ])
  // ready 后立即单播
  const dark = { background: '#000000', foreground: '#ffffff' }
  assert.deepEqual(h.manager.setTheme({ windowId: W, theme: dark }), { applied: true })
  assert.deepEqual(h.viewOf(W).webContents.sent.at(-1), ['terminal-view-theme', { channel: 'terminal-view-theme', theme: dark }])
  // 坏载荷不缓存不发送
  assert.deepEqual(h.manager.setTheme({ windowId: W, theme: null }), { applied: false, reason: 'bad-theme' })
})

test('focusView（T5c）：view 不可见时排队 one-shot pendingFocus，转可见时兑现且不重复', () => {
  const h = createHarness()
  h.manager.ensureView({ windowId: W, window: h.win })
  h.manager.markReady(h.viewOf(W).webContents.id)
  let focusCalls = 0
  h.viewOf(W).webContents.focus = () => { focusCalls += 1 }
  // 不可见：focus 被拒但排队（进入终端模式的 focus/visibility 竞态）
  const queued = h.manager.focusView({ windowId: W, viewEpoch: 1 })
  assert.equal(queued.applied, false)
  assert.equal(queued.reason, 'not-visible')
  assert.equal(queued.queued, true)
  assert.equal(focusCalls, 0)
  // 提交可见因子 → 转可见 → 兑现恰好一次
  const visibleFactors = { hostVisible: true, windowVisible: true, terminalMode: true, unoccluded: true }
  const result = h.manager.submitVisibility({ windowId: W, viewEpoch: 1, visibilityRevision: 1, factors: visibleFactors })
  assert.equal(result.visible, true)
  assert.equal(focusCalls, 1)
  // one-shot：后续提交不重复兑现
  h.manager.submitVisibility({ windowId: W, viewEpoch: 1, visibilityRevision: 2, factors: visibleFactors })
  assert.equal(focusCalls, 1)
  // 已可见时 focusView 直接生效
  assert.deepEqual(h.manager.focusView({ windowId: W, viewEpoch: 1 }), { applied: true })
  assert.equal(focusCalls, 2)
})

test('焦点归还：持焦 view 被隐藏/移除时焦点还给主窗口；未持焦不打扰', () => {
  const h = createHarness()
  h.manager.ensureView({ windowId: W, window: h.win })
  const view = h.viewOf(W)
  h.manager.markReady(view.webContents.id)
  const visibleFactors = { hostVisible: true, windowVisible: true, terminalMode: true, unoccluded: true }
  const hiddenFactors = { ...visibleFactors, terminalMode: false }

  // 可见且持焦 → 隐藏 → 焦点归还主窗口（否则主页面 document.hasFocus()
  // 持续 false，navigator.clipboard 等需焦点 API 被静默拒绝）
  h.manager.submitVisibility({ windowId: W, viewEpoch: 1, visibilityRevision: 1, factors: visibleFactors })
  assert.equal(view.visible, true)
  view.webContents.focus()
  h.manager.submitVisibility({ windowId: W, viewEpoch: 1, visibilityRevision: 2, factors: hiddenFactors })
  assert.equal(view.visible, false)
  assert.equal(h.win.webContents.focusCount, 1)

  // 未持焦时隐藏 → 不打扰（用户已自行点回主页面）
  h.manager.submitVisibility({ windowId: W, viewEpoch: 1, visibilityRevision: 3, factors: visibleFactors })
  view.webContents.focused = false
  h.manager.submitVisibility({ windowId: W, viewEpoch: 1, visibilityRevision: 4, factors: hiddenFactors })
  assert.equal(h.win.webContents.focusCount, 1)

  // removeView 路径（teardown 回收）：持焦被回收同样归还
  h.manager.submitVisibility({ windowId: W, viewEpoch: 1, visibilityRevision: 5, factors: visibleFactors })
  view.webContents.focus()
  h.manager.destroyWindow(W)
  assert.equal(h.win.webContents.focusCount, 2)
})
