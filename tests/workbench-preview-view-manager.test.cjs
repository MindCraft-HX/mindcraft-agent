'use strict'

/**
 * previewViewManager 生命周期契约（计划 5.x）：
 * - openTab：沙箱 view 创建、coordinator 注册、默认隐藏、loadURL 归一化 URL；
 * - 同一 URL reveal / tabs-limit 上限 / file:// 拒绝；
 * - 可见性/边界经 coordinator 因子合成；stale epoch 拒；
 * - closeTab/destroyWindow/崩溃回收；页面状态事件采集；外链鉴权。
 * 全部用注入的假 view/window/coordinator/openExternal 驱动（不 require electron）。
 */

const assert = require('node:assert/strict')
const test = require('node:test')

const { createPreviewViewManager, LIMITS } = require('../electron/browser-preview/previewViewManager')
const { createSurfaceCoordinator } = require('../electron/surfaces/nativeSurfaceCoordinator')
const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels')

let nextWebContentsId = 5000

function createFakeView() {
  const listeners = new Map()
  const wc = {
    id: ++nextWebContentsId,
    destroyed: false,
    loadedUrls: [],
    canGoBackValue: false,
    canGoForwardValue: false,
    devToolsOpened: false,
    windowOpenHandler: null,
    focusCount: 0,
    on(channel, fn) { listeners.set(channel, fn) },
    emit(channel, ...args) { listeners.get(channel)?.(...args) },
    isDestroyed() { return this.destroyed },
    close() { this.destroyed = true },
    focus() { this.focusCount += 1 },
    loadURL(url) {
      this.loadedUrls.push(url)
      return Promise.resolve()
    },
    goBack() { return this.canGoBackValue },
    goForward() { return this.canGoForwardValue },
    reload() {},
    stop() {},
    canGoBack() { return this.canGoBackValue },
    canGoForward() { return this.canGoForwardValue },
    isDevToolsOpened() { return this.devToolsOpened },
    openDevTools() { this.devToolsOpened = true },
    closeDevTools() { this.devToolsOpened = false },
    setWindowOpenHandler(handler) { this.windowOpenHandler = handler },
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
  }
}

function createHarness({ maxTabsPerWindow } = {}) {
  const coordinator = createSurfaceCoordinator()
  const openExternalCalls = []
  const rendererPushes = []
  const manager = createPreviewViewManager({
    createView: () => createFakeView(),
    coordinator,
    openExternal: url => { openExternalCalls.push(url) },
    pushToRenderer: (windowId, payload) => rendererPushes.push({ windowId, payload }),
    maxTabsPerWindow,
  })
  const win = createFakeWindow()
  return {
    manager, coordinator, openExternalCalls, rendererPushes, win,
  }
}

const W = 'win-1'

test('openTab：创建沙箱 view、注册 surface、默认隐藏、loadURL 归一化 URL', () => {
  const h = createHarness()
  const r = h.manager.openTab({ windowId: W, window: h.win, url: 'localhost:5173' })
  assert.equal(r.status, 'created')
  assert.equal(r.tabId, 'preview-1')
  assert.equal(r.viewEpoch, 1)
  assert.equal(h.win.children.length, 1)
  const view = h.win.children[0]
  assert.equal(view.visible, false)
  assert.deepEqual(view.webContents.loadedUrls, ['http://localhost:5173/'])
  // surface 已注册且初始隐藏
  assert.equal(h.coordinator.describe().length, 1)
  assert.equal(h.coordinator.describe()[0].visible, false)
  // getState 反映初始加载态
  const state = h.manager.getState(W)
  assert.equal(state.tabs.length, 1)
  assert.equal(state.tabs[0].url, 'http://localhost:5173/')
  assert.equal(state.tabs[0].loading, true)
})

test('openTab：file:// 等非法 URL 拒绝，不创建 view（P5）', () => {
  const h = createHarness()
  const r = h.manager.openTab({ windowId: W, window: h.win, url: 'file:///C:/x.html' })
  assert.equal(r.status, 'error')
  assert.equal(r.code, 'url-rejected')
  assert.equal(h.win.children.length, 0)
  assert.deepEqual(h.manager.getState(W), null)
})

test('openTab：同一 URL 已存在 → reveal 复用，不新建 tab', () => {
  const h = createHarness()
  h.manager.openTab({ windowId: W, window: h.win, url: 'http://localhost:5173/' })
  const again = h.manager.openTab({ windowId: W, window: h.win, url: 'localhost:5173' })
  assert.equal(again.status, 'revealed')
  assert.equal(again.tabId, 'preview-1')
  assert.equal(h.win.children.length, 1)
})

test('openTab：达到上限（默认 8）明确拒绝，不静默丢弃', () => {
  const h = createHarness()
  for (let i = 0; i < LIMITS.MAX_TABS_PER_WINDOW; i += 1) {
    const r = h.manager.openTab({ windowId: W, window: h.win, url: `http://localhost:${9000 + i}/` })
    assert.equal(r.status, 'created', `tab ${i} should be created`)
  }
  assert.equal(h.win.children.length, LIMITS.MAX_TABS_PER_WINDOW)
  const ninth = h.manager.openTab({ windowId: W, window: h.win, url: 'http://example.com/' })
  assert.equal(ninth.status, 'error')
  assert.equal(ninth.code, 'tabs-limit')
})

test('navigate：非法 URL 拒绝；合法 URL 归一化后 loadURL', () => {
  const h = createHarness()
  h.manager.openTab({ windowId: W, window: h.win, url: 'http://localhost:5173/' })
  const bad = h.manager.navigate({ windowId: W, tabId: 'preview-1', url: 'file:///C:/x.html' })
  assert.equal(bad.status, 'error')
  assert.equal(bad.code, 'url-rejected')
  assert.equal(h.win.children[0].webContents.loadedUrls.length, 1) // 未新增导航

  const ok = h.manager.navigate({ windowId: W, tabId: 'preview-1', url: 'example.com/path' })
  assert.equal(ok.status, 'applied')
  assert.equal(ok.url, 'http://example.com/path')
  assert.deepEqual(h.win.children[0].webContents.loadedUrls.slice(-1), ['http://example.com/path'])
})

test('visible 因子合成：全部 true 才可见；非 active tab 恒隐藏', () => {
  const h = createHarness()
  h.manager.openTab({ windowId: W, window: h.win, url: 'http://a.test/' })
  h.manager.openTab({ windowId: W, window: h.win, url: 'http://b.test/' })
  const [tabA, tabB] = ['preview-1', 'preview-2'].map(id => h.manager.getState(W).tabs.find(t => t.tabId === id))

  // tabA active + module visible → 可见
  const r1 = h.manager.submitVisibility({ windowId: W, tabId: 'preview-1', viewEpoch: tabA.viewEpoch, visibilityRevision: 1, factors: { moduleVisible: true, tabActive: true } })
  assert.deepEqual(r1, { applied: true, visible: true })
  assert.equal(h.win.children[0].visible, true)
  // tabB 非 active → 隐藏
  const r2 = h.manager.submitVisibility({ windowId: W, tabId: 'preview-2', viewEpoch: tabB.viewEpoch, visibilityRevision: 1, factors: { moduleVisible: true, tabActive: false } })
  assert.equal(r2.applied, true)
  assert.equal(r2.visible, false)
  assert.equal(h.win.children[1].visible, false)
  // 缺因子 → 不可见（A3-2 守卫）
  const r3 = h.manager.submitVisibility({ windowId: W, tabId: 'preview-1', viewEpoch: tabA.viewEpoch, visibilityRevision: 2, factors: { moduleVisible: false, tabActive: true } })
  assert.equal(r3.visible, false)
  assert.equal(h.win.children[0].visible, false)
})

test('stale epoch / 坏因子拒绝且不污染上次因子基线', () => {
  const h = createHarness()
  h.manager.openTab({ windowId: W, window: h.win, url: 'http://a.test/' })
  h.manager.submitVisibility({ windowId: W, tabId: 'preview-1', viewEpoch: 1, visibilityRevision: 1, factors: { moduleVisible: true, tabActive: true } })
  const stale = h.manager.submitVisibility({ windowId: W, tabId: 'preview-1', viewEpoch: 99, visibilityRevision: 2, factors: { moduleVisible: false } })
  assert.equal(stale.reason, 'stale-epoch')
  const bad = h.manager.submitVisibility({ windowId: W, tabId: 'preview-1', viewEpoch: 1, visibilityRevision: 2, factors: null })
  assert.equal(bad.reason, 'bad-factors')
  // 拒绝的提交不改变已生效的可见状态
  assert.equal(h.coordinator.describe()[0].visible, true)
})

test('bounds 提交经 coordinator；focus 排队在可见后兑现', () => {
  const h = createHarness()
  h.manager.openTab({ windowId: W, window: h.win, url: 'http://a.test/' })
  const wc = h.win.children[0].webContents
  // 先 focus（不可见）→ queued
  const queued = h.manager.focusTab({ windowId: W, tabId: 'preview-1', viewEpoch: 1 })
  assert.equal(queued.queued, true)
  assert.equal(wc.focusCount, 0)
  const r = h.manager.submitBounds({ windowId: W, tabId: 'preview-1', viewEpoch: 1, visibilityRevision: 1, bounds: { x: 0, y: 0, width: 100, height: 100 } })
  assert.equal(r.applied, true)
  // 未可见（无因子）→ focus 仍未兑现
  assert.equal(h.win.children[0].bounds.width, 100)
  assert.equal(wc.focusCount, 0)
  const vis = h.manager.submitVisibility({ windowId: W, tabId: 'preview-1', viewEpoch: 1, visibilityRevision: 2, factors: { moduleVisible: true, tabActive: true } })
  assert.equal(vis.visible, true)
  // 转可见后兑现排队的 one-shot focus
  assert.equal(wc.focusCount, 1)
})

test('页面状态事件：did-navigate/title/loading/canGoBack 采集并单播', () => {
  const h = createHarness()
  h.manager.openTab({ windowId: W, window: h.win, url: 'http://a.test/' })
  const wc = h.win.children[0].webContents

  wc.canGoBackValue = true
  wc.emit('did-navigate', {}, 'http://a.test/hello')
  wc.emit('page-title-updated', {}, 'Hello')
  wc.emit('did-stop-loading')

  const pushes = h.rendererPushes.filter(p => p.payload.channel === CORE_CHANNELS.PREVIEW_VIEW_STATE)
  assert.ok(pushes.length >= 3)
  const last = pushes[pushes.length - 1].payload.state
  assert.equal(last.url, 'http://a.test/hello')
  assert.equal(last.title, 'Hello')
  assert.equal(last.loading, false)
  assert.equal(last.canGoBack, true)
  assert.equal(last.tabId, 'preview-1')
})

test('did-fail-load（非 ERR_ABORTED）→ error 状态；ERR_ABORTED 忽略', () => {
  const h = createHarness()
  h.manager.openTab({ windowId: W, window: h.win, url: 'http://a.test/' })
  const wc = h.win.children[0].webContents
  wc.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'http://a.test/')
  let state = h.rendererPushes.filter(p => p.payload.channel === CORE_CHANNELS.PREVIEW_VIEW_STATE).pop().payload.state
  assert.equal(state.error.code, -105)
  // 主动 stop（ERR_ABORTED）不算错误
  wc.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'http://a.test/')
  state = h.rendererPushes.filter(p => p.payload.channel === CORE_CHANNELS.PREVIEW_VIEW_STATE).pop().payload.state
  assert.equal(state.error.code, -105) // 错误保持，未被 abort 覆盖
})

test('closeTab：移除 view + 注销 surface；destroyWindow 清空全部', () => {
  const h = createHarness()
  h.manager.openTab({ windowId: W, window: h.win, url: 'http://a.test/' })
  h.manager.openTab({ windowId: W, window: h.win, url: 'http://b.test/' })
  assert.equal(h.win.children.length, 2)
  const closed = h.manager.closeTab({ windowId: W, tabId: 'preview-1' })
  assert.equal(closed.status, 'closed')
  assert.equal(h.win.children.length, 1)
  assert.equal(h.coordinator.describe().length, 1)
  assert.equal(h.manager.closeTab({ windowId: W, tabId: 'preview-1' }).status, 'noop')
  h.manager.destroyWindow(W)
  assert.equal(h.win.children.length, 0)
  assert.equal(h.coordinator.describe().length, 0)
  assert.equal(h.manager.destroyWindow(W).status, 'noop')
})

test('getTabWebContents：E2 探针按 windowId/tabId 取沙箱 webContents；缺失/关闭返回 null', () => {
  const h = createHarness()
  h.manager.openTab({ windowId: W, window: h.win, url: 'http://a.test/' })
  assert.equal(h.manager.getTabWebContents(W, 'preview-1'), h.win.children[0].webContents)
  // 未知 tab / 未注册窗口 → null
  assert.equal(h.manager.getTabWebContents(W, 'preview-99'), null)
  assert.equal(h.manager.getTabWebContents('win-nope', 'preview-1'), null)
  // 关闭后 → null（record 已移除）
  h.manager.closeTab({ windowId: W, tabId: 'preview-1' })
  assert.equal(h.manager.getTabWebContents(W, 'preview-1'), null)
})

test('render-process-gone：回收视图 + 单播 PREVIEW_VIEW_ERROR；迟到事件不误伤', () => {
  const h = createHarness()
  h.manager.openTab({ windowId: W, window: h.win, url: 'http://a.test/' })
  const wc = h.win.children[0].webContents
  wc.emit('render-process-gone', {}, { reason: 'crashed' })
  assert.equal(h.win.children.length, 0)
  const err = h.rendererPushes.filter(p => p.payload.channel === CORE_CHANNELS.PREVIEW_VIEW_ERROR).pop().payload
  assert.equal(err.tabId, 'preview-1')
  assert.equal(err.error.code, 'view-crashed')
})

test('will-navigate：同源放行；异源转 openExternal；file:// deny', () => {
  const h = createHarness()
  h.manager.openTab({ windowId: W, window: h.win, url: 'http://a.test/' })
  const wc = h.win.children[0].webContents
  // 同源：不 preventDefault
  let prevented = false
  wc.emit('will-navigate', { preventDefault() { prevented = true } }, 'http://a.test/other')
  assert.equal(prevented, false)
  assert.equal(h.openExternalCalls.length, 0)
  // 异源 http(s)：preventDefault + openExternal
  prevented = false
  wc.emit('will-navigate', { preventDefault() { prevented = true } }, 'https://evil.test/x')
  assert.equal(prevented, true)
  assert.deepEqual(h.openExternalCalls, ['https://evil.test/x'])
  // file://：preventDefault，不 openExternal
  prevented = false
  wc.emit('will-navigate', { preventDefault() { prevented = true } }, 'file:///C:/x.html')
  assert.equal(prevented, true)
  assert.equal(h.openExternalCalls.length, 1)
})

test('will-redirect：与服务端 302/307 同一鉴权口径（B6 A3，异源不得被页内跟随）', () => {
  const h = createHarness()
  h.manager.openTab({ windowId: W, window: h.win, url: 'http://a.test/' })
  const wc = h.win.children[0].webContents
  // 同源重定向：放行
  let prevented = false
  wc.emit('will-redirect', { preventDefault() { prevented = true } }, 'http://a.test/other')
  assert.equal(prevented, false)
  assert.equal(h.openExternalCalls.length, 0)
  // 异源重定向：preventDefault + openExternal（修复前 302 被页内跟随）
  prevented = false
  wc.emit('will-redirect', { preventDefault() { prevented = true } }, 'https://evil.test/x')
  assert.equal(prevented, true)
  assert.deepEqual(h.openExternalCalls, ['https://evil.test/x'])
  // file:// 重定向：preventDefault，不 openExternal
  prevented = false
  wc.emit('will-redirect', { preventDefault() { prevented = true } }, 'file:///C:/x.html')
  assert.equal(prevented, true)
  assert.equal(h.openExternalCalls.length, 1)
})

test('openTab requestId 回显：created/revealed/url-rejected/tabs-limit/window-id 全路径一致 (B6 C2)', () => {
  const h = createHarness()
  // created：成功路径回显
  const created = h.manager.openTab({ windowId: W, window: h.win, url: 'http://a.test/', requestId: 'req-1' })
  assert.equal(created.status, 'created')
  assert.equal(created.requestId, 'req-1')
  // revealed：复用已有 URL
  const revealed = h.manager.openTab({ windowId: W, window: h.win, url: 'http://a.test/', requestId: 'req-2' })
  assert.equal(revealed.status, 'revealed')
  assert.equal(revealed.requestId, 'req-2')
  // url-rejected
  const rejected = h.manager.openTab({ windowId: W, window: h.win, url: 'file:///C:/x.html', requestId: 'req-3' })
  assert.equal(rejected.code, 'url-rejected')
  assert.equal(rejected.requestId, 'req-3')
  // tabs-limit
  const full = createHarness()
  for (let i = 0; i < LIMITS.MAX_TABS_PER_WINDOW; i += 1) {
    full.manager.openTab({ windowId: W, window: full.win, url: `http://localhost:${8000 + i}/` })
  }
  const limited = full.manager.openTab({ windowId: W, window: full.win, url: 'http://example.com/', requestId: 'req-4' })
  assert.equal(limited.code, 'tabs-limit')
  assert.equal(limited.requestId, 'req-4')
  // window-id 错误路径（修复前缺回显）
  const badWin = h.manager.openTab({ windowId: '', window: h.win, url: 'http://a.test/', requestId: 'req-5' })
  assert.equal(badWin.code, 'window-id')
  assert.equal(badWin.requestId, 'req-5')
  // window-missing 路径（新 harness：未注册 window 时才触发 ensureWindow 校验）
  const missing = createHarness().manager.openTab({ windowId: W, window: null, url: 'http://a.test/', requestId: 'req-6' })
  assert.equal(missing.code, 'window-missing')
  assert.equal(missing.requestId, 'req-6')
})

test('window.open handler：http(s) 转 openExternal + deny；file:// 仅 deny', () => {
  const h = createHarness()
  h.manager.openTab({ windowId: W, window: h.win, url: 'http://a.test/' })
  const handler = h.win.children[0].webContents.windowOpenHandler
  assert.equal(typeof handler, 'function')
  const opened = handler({ url: 'https://example.com/new' })
  assert.deepEqual(opened, { action: 'deny' })
  assert.deepEqual(h.openExternalCalls, ['https://example.com/new'])
  const denied = handler({ url: 'file:///C:/x.html' })
  assert.deepEqual(denied, { action: 'deny' })
  assert.equal(h.openExternalCalls.length, 1)
})

test('setDevTools：open/close 切换（detached）', () => {
  const h = createHarness()
  h.manager.openTab({ windowId: W, window: h.win, url: 'http://a.test/' })
  const wc = h.win.children[0].webContents
  assert.equal(h.manager.setDevTools({ windowId: W, tabId: 'preview-1', open: true }).status, 'opened')
  assert.equal(wc.devToolsOpened, true)
  assert.equal(h.manager.setDevTools({ windowId: W, tabId: 'preview-1', open: false }).status, 'closed')
  assert.equal(wc.devToolsOpened, false)
})

test('windowId/窗口校验：无窗口 → window-missing，不创建 view', () => {
  const h = createHarness()
  const r = h.manager.openTab({ windowId: W, window: null, url: 'http://a.test/' })
  assert.equal(r.status, 'error')
  assert.equal(r.code, 'window-missing')
  const r2 = h.manager.openTab({ windowId: '', window: h.win, url: 'http://a.test/' })
  assert.equal(r2.code, 'window-id')
})
