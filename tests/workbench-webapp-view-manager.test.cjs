'use strict'

/**
 * webappViewManager 生命周期契约（W5，镜像 preview view manager 测试）：
 * - openWorkspace：沙箱 view 创建（persist:webapp-<id> 分区）、coordinator
 *   注册、默认隐藏、loadURL startUrl；同 workspace 重开 reveal + 策略更新；
 *   上限拒绝；manifest 破损拒绝；
 * - 可见性/边界经 coordinator 因子合成；stale epoch 拒；bounds 不授权可见性；
 * - navigate 白名单（白名单内 allow / 白名单外 url-not-allowed）；
 * - closeWorkspace/destroyWindow 回收；崩溃 → teardown + ERROR 单播；
 * - 页面状态事件采集（did-navigate/loading）经 STATE 单播推送。
 * 全部用注入的假 view/window/coordinator 驱动（不 require electron）。
 */

const assert = require('node:assert/strict')
const test = require('node:test')

const { createWebappViewManager, LIMITS } = require('../electron/webapp/webappViewManager')
const { createSurfaceCoordinator } = require('../electron/surfaces/nativeSurfaceCoordinator')
const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels')

let nextWebContentsId = 7100

function createFakeView() {
  const listeners = new Map()
  const wc = {
    id: ++nextWebContentsId,
    destroyed: false,
    loadedUrls: [],
    closed: false,
    canGoBackValue: false,
    devToolsOpened: false,
    windowOpenHandler: null,
    loadError: null,
    on(channel, fn) { listeners.set(channel, fn) },
    emit(channel, ...args) { listeners.get(channel)?.(...args) },
    isDestroyed() { return this.destroyed },
    close() { this.destroyed = true; this.closed = true },
    loadURL(url) {
      this.loadedUrls.push(url)
      if (this.loadError) return Promise.reject(this.loadError)
      return Promise.resolve()
    },
    goBack() { return this.canGoBackValue },
    goForward() { return false },
    reload() {},
    stop() {},
    canGoBack() { return this.canGoBackValue },
    canGoForward() { return false },
    isDevToolsOpened() { return this.devToolsOpened },
    openDevTools() { this.devToolsOpened = true },
    closeDevTools() { this.devToolsOpened = false },
    focus() {},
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

const MANIFEST = Object.freeze({
  schemaVersion: 1,
  workspaceId: 'zhijiang-erp',
  displayName: '智匠 ERP',
  startUrl: 'https://erp-test.mindcraft.example/customers',
  allowedOrigins: ['https://erp-test.mindcraft.example'],
  ssoOrigins: ['https://sso-test.mindcraft.example'],
})

function createHarness({ maxWorkspacesPerWindow } = {}) {
  const coordinator = createSurfaceCoordinator()
  const openExternalCalls = []
  const rendererPushes = []
  const views = []
  const manager = createWebappViewManager({
    createView: ({ webPreferences }) => {
      const view = createFakeView()
      view.webPreferences = webPreferences
      views.push(view)
      return view
    },
    coordinator,
    openExternal: url => { openExternalCalls.push(url) },
    pushToRenderer: (windowId, payload) => rendererPushes.push({ windowId, payload }),
    maxWorkspacesPerWindow,
  })
  const win = createFakeWindow()
  return { manager, coordinator, openExternalCalls, rendererPushes, win, views }
}

const W = 'win-1'

test('openWorkspace：持久分区沙箱 view、注册 surface、默认隐藏、loadURL startUrl', () => {
  const h = createHarness()
  const r = h.manager.openWorkspace({ windowId: W, window: h.win, manifest: MANIFEST, requestId: 'req-1' })
  assert.equal(r.status, 'created')
  assert.equal(r.workspaceId, 'zhijiang-erp')
  assert.equal(r.viewEpoch, 1)
  assert.equal(r.requestId, 'req-1')
  assert.equal(h.win.children.length, 1)
  // 沙箱 + 持久会话分区（受管应用登录态保留；无 preload）
  const wp = h.views[0].webPreferences
  assert.equal(wp.sandbox, true)
  assert.equal(wp.contextIsolation, true)
  assert.equal(wp.nodeIntegration, false)
  assert.equal(wp.partition, 'persist:webapp-zhijiang-erp')
  assert.ok(!('preload' in wp))
  // 默认隐藏 + 初始导航
  assert.equal(h.views[0].visible, false)
  assert.deepEqual(h.views[0].webContents.loadedUrls, [MANIFEST.startUrl])
  assert.equal(h.coordinator.describe().length, 1)
  const state = h.manager.getState(W)
  assert.equal(state.workspaces.length, 1)
  assert.equal(state.workspaces[0].loading, true)
  assert.equal(state.workspaces[0].workspaceId, 'zhijiang-erp')
})

test('openWorkspace：manifest 破损拒绝（schema 防线，不建 view）', () => {
  const h = createHarness()
  const r = h.manager.openWorkspace({ windowId: W, window: h.win, manifest: { workspaceId: 'x' } })
  assert.equal(r.status, 'error')
  assert.equal(r.code, 'manifest-rejected')
  assert.equal(h.win.children.length, 0)
})

test('openWorkspace：重开同 workspace → reveal + epoch 不变；startUrl 变化才导航', () => {
  const h = createHarness()
  h.manager.openWorkspace({ windowId: W, window: h.win, manifest: MANIFEST })
  const again = h.manager.openWorkspace({ windowId: W, window: h.win, manifest: MANIFEST })
  assert.equal(again.status, 'revealed')
  assert.equal(again.viewEpoch, 1)
  assert.equal(h.win.children.length, 1)
  assert.equal(h.views[0].webContents.loadedUrls.length, 1)
  // startUrl 变化 → 导航到新起始地址
  const moved = { ...MANIFEST, startUrl: 'https://erp-test.mindcraft.example/receipts' }
  const r3 = h.manager.openWorkspace({ windowId: W, window: h.win, manifest: moved })
  assert.equal(r3.status, 'revealed')
  assert.deepEqual(h.views[0].webContents.loadedUrls, [MANIFEST.startUrl, moved.startUrl])
})

test('openWorkspace：每窗口上限拒绝（LIMITS.MAX_WORKSPACES_PER_WINDOW）', () => {
  const h = createHarness({ maxWorkspacesPerWindow: 1 })
  h.manager.openWorkspace({ windowId: W, window: h.win, manifest: MANIFEST })
  const r = h.manager.openWorkspace({
    windowId: W,
    window: h.win,
    manifest: { ...MANIFEST, workspaceId: 'customer-ops', startUrl: 'https://ops-test.mindcraft.example/x', allowedOrigins: ['https://ops-test.mindcraft.example'] },
  })
  assert.equal(r.status, 'error')
  assert.equal(r.code, 'workspaces-limit')
  assert.equal(LIMITS.MAX_WORKSPACES_PER_WINDOW, 8)
})

test('navigate：白名单内 allow；白名单外 url-not-allowed 不触达 view', () => {
  const h = createHarness()
  h.manager.openWorkspace({ windowId: W, window: h.win, manifest: MANIFEST })
  const ok = h.manager.navigate({ windowId: W, workspaceId: 'zhijiang-erp', url: 'https://erp-test.mindcraft.example/contracts' })
  assert.equal(ok.status, 'applied')
  const sso = h.manager.navigate({ windowId: W, workspaceId: 'zhijiang-erp', url: 'https://sso-test.mindcraft.example/login' })
  assert.equal(sso.status, 'applied')
  const bad = h.manager.navigate({ windowId: W, workspaceId: 'zhijiang-erp', url: 'https://evil.example/x' })
  assert.equal(bad.status, 'error')
  assert.equal(bad.code, 'url-not-allowed')
  assert.equal(h.views[0].webContents.loadedUrls.length, 3)
})

test('submitVisibility：因子合成显示；stale epoch 拒', async () => {
  const h = createHarness()
  await Promise.resolve()
  h.manager.openWorkspace({ windowId: W, window: h.win, manifest: MANIFEST })
  const shown = h.manager.submitVisibility({
    windowId: W, workspaceId: 'zhijiang-erp', viewEpoch: 1, visibilityRevision: 1,
    factors: { surfaceVisible: true, documentVisible: true, modeWork: true, overlayFree: true },
  })
  assert.equal(shown.applied, true)
  assert.equal(shown.visible, true)
  assert.equal(h.views[0].visible, true)
  // 任一因子 false → 隐藏（overlayFree：抽屉/指引覆盖层必须挡住原生 view）
  const hidden = h.manager.submitVisibility({
    windowId: W, workspaceId: 'zhijiang-erp', viewEpoch: 1, visibilityRevision: 2,
    factors: { surfaceVisible: true, documentVisible: true, modeWork: true, overlayFree: false },
  })
  assert.equal(hidden.visible, false)
  assert.equal(h.views[0].visible, false)
  const stale = h.manager.submitVisibility({
    windowId: W, workspaceId: 'zhijiang-erp', viewEpoch: 99, visibilityRevision: 3,
    factors: { surfaceVisible: true },
  })
  assert.equal(stale.applied, false)
  assert.equal(stale.reason, 'stale-epoch')
})

test('submitBounds：只更新几何；未授权可见性时不得显示', () => {
  const h = createHarness()
  h.manager.openWorkspace({ windowId: W, window: h.win, manifest: MANIFEST })
  const r = h.manager.submitBounds({
    windowId: W, workspaceId: 'zhijiang-erp', viewEpoch: 1, visibilityRevision: 1,
    bounds: { x: 10, y: 20, width: 800, height: 600 },
  })
  assert.equal(r.applied, true)
  assert.deepEqual(h.views[0].bounds, { x: 10, y: 20, width: 800, height: 600 })
  assert.equal(r.visible, false) // A2-1：bounds 不自行授权可见性
  assert.equal(h.views[0].visible, false)
})

test('页面事件：did-navigate/loading 经 STATE 单播；崩溃 → teardown + ERROR 单播', () => {
  const h = createHarness()
  h.manager.openWorkspace({ windowId: W, window: h.win, manifest: MANIFEST })
  const wc = h.views[0].webContents
  wc.emit('did-navigate', null, 'https://erp-test.mindcraft.example/customers?page=2')
  wc.emit('did-stop-loading')
  const statePushes = h.rendererPushes.filter(p => p.payload.channel === CORE_CHANNELS.WEBAPP_VIEW_STATE)
  const statePush = statePushes[statePushes.length - 1]
  assert.ok(statePush)
  assert.equal(statePush.payload.workspaceId, 'zhijiang-erp')
  assert.equal(statePush.payload.state.url, 'https://erp-test.mindcraft.example/customers?page=2')
  assert.equal(statePush.payload.state.loading, false)

  wc.emit('render-process-gone', null, { reason: 'oom' })
  const errorPush = h.rendererPushes.find(p => p.payload.channel === CORE_CHANNELS.WEBAPP_VIEW_ERROR)
  assert.ok(errorPush)
  assert.equal(errorPush.payload.error.code, 'view-crashed')
  assert.equal(errorPush.payload.error.reason, 'oom')
  // view 已回收：后续控制面 view-absent
  const r = h.manager.navigate({ windowId: W, workspaceId: 'zhijiang-erp', url: MANIFEST.startUrl })
  assert.equal(r.status, 'error')
  assert.equal(r.code, 'view-absent')
})

test('will-navigate 鉴权：白名单外 http(s) preventDefault + 转系统浏览器', () => {
  const h = createHarness()
  h.manager.openWorkspace({ windowId: W, window: h.win, manifest: MANIFEST })
  const wc = h.views[0].webContents
  let prevented = 0
  const event = { preventDefault() { prevented += 1 } }
  wc.emit('will-navigate', event, 'https://erp-test.mindcraft.example/detail')
  assert.equal(prevented, 0)
  wc.emit('will-navigate', event, 'https://evil.example/phish')
  assert.equal(prevented, 1)
  assert.deepEqual(h.openExternalCalls, ['https://evil.example/phish'])
  // window.open 一律 deny + http(s) 转出
  const verdict = wc.windowOpenHandler({ url: 'https://erp-test.mindcraft.example/ok' })
  assert.equal(verdict.action, 'deny')
  assert.equal(h.openExternalCalls.length, 2)
})

test('openWorkspace：页面已离开 startUrl 后重复 open 不得拉回起始页（W7 回归）', () => {
  const h = createHarness()
  h.manager.openWorkspace({ windowId: W, window: h.win, manifest: MANIFEST })
  const wc = h.views[0].webContents
  // 模拟用户登录后跳到应用内深页（当前 URL 不再是 startUrl）
  wc.emit('did-navigate', null, 'https://erp-test.mindcraft.example/customers/C-001')
  const again = h.manager.openWorkspace({ windowId: W, window: h.win, manifest: MANIFEST })
  assert.equal(again.status, 'revealed')
  // 不发生任何新导航（宿主重建/分页重开保持当前页面）
  assert.equal(wc.loadedUrls.length, 1)
  assert.equal(h.manager.getState(W).workspaces[0].url, 'https://erp-test.mindcraft.example/customers/C-001')
  // 声明的 startUrl 真的变了（manifest 更新）才导航
  const moved = { ...MANIFEST, startUrl: 'https://erp-test.mindcraft.example/receipts' }
  h.manager.openWorkspace({ windowId: W, window: h.win, manifest: moved })
  assert.equal(wc.loadedUrls.length, 2)
  assert.equal(wc.loadedUrls[1], moved.startUrl)
})

test('导航拦截反馈（W7）：拦截事实经 STATE.notice 推送；成功导航清除', () => {
  const h = createHarness()
  h.manager.openWorkspace({ windowId: W, window: h.win, manifest: MANIFEST })
  const wc = h.views[0].webContents
  const lastState = () => {
    const pushes = h.rendererPushes.filter(p => p.payload.channel === CORE_CHANNELS.WEBAPP_VIEW_STATE)
    return pushes[pushes.length - 1]?.payload.state
  }
  const event = { preventDefault() {} }
  // 白名单外页内导航 → 转系统浏览器 + external-opened 提示（带目标 origin，不带完整 URL）
  wc.emit('will-navigate', event, 'https://evil.example/phish?token=secret')
  assert.equal(lastState().notice.code, 'external-opened')
  assert.equal(lastState().notice.origin, 'https://evil.example')
  assert.ok(!JSON.stringify(lastState().notice).includes('token'))
  // SSO 302 重定向被白名单拦截 → redirect-blocked（不转系统浏览器）
  wc.emit('will-redirect', event, 'https://sso-other.example/login')
  assert.equal(lastState().notice.code, 'redirect-blocked')
  assert.equal(lastState().notice.origin, 'https://sso-other.example')
  // 非 http(s) 目标 → navigation-denied，无 origin
  wc.emit('will-navigate', event, 'file:///C:/Windows/win.ini')
  assert.equal(lastState().notice.code, 'navigation-denied')
  assert.equal(lastState().notice.origin, '')
  // 白名单内成功导航 → notice 清除（提示条随状态收敛）
  wc.emit('did-navigate', null, 'https://erp-test.mindcraft.example/customers')
  assert.equal(lastState().notice, null)
  // window.open 转系统浏览器同样给出提示
  wc.windowOpenHandler({ url: 'https://elsewhere.example/x' })
  assert.equal(lastState().notice.code, 'external-opened')
  // did-fail-load → error 状态推送（舞台错误横幅数据源）
  wc.emit('did-fail-load', null, -105, 'NAME_NOT_RESOLVED')
  assert.equal(lastState().error.code, 'load-failed')
  assert.equal(lastState().loading, false)
})

test('closeWorkspace/destroyWindow：surface 注销 + view 从窗口摘除', () => {
  const h = createHarness()
  h.manager.openWorkspace({ windowId: W, window: h.win, manifest: MANIFEST })
  const r = h.manager.closeWorkspace({ windowId: W, workspaceId: 'zhijiang-erp' })
  assert.equal(r.status, 'closed')
  assert.equal(h.coordinator.describe().length, 0)
  assert.equal(h.win.children.length, 0)
  assert.equal(h.views[0].webContents.closed, true)

  h.manager.openWorkspace({ windowId: W, window: h.win, manifest: MANIFEST })
  h.manager.destroyWindow(W)
  assert.equal(h.win.children.length, 0)
  assert.equal(h.manager.getState(W), null)
  assert.equal(h.manager.destroyWindow(W).status, 'noop')
})
