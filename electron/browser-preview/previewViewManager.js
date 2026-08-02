'use strict'

/**
 * previewViewManager（计划 5.1/5.2/5.3）：每个宿主窗口一个浏览器预览模块，
 * 每个预览标签（tab）一个沙箱化 WebContentsView 的生命周期 owner。
 *
 * 与终端的差异：预览 view 不加 preload（加载任意 http(s) 页面时不在页面里
 * 暴露任何桥），页面状态（url/title/loading/错误）全部经 webContents 事件
 * 在 main 侧采集后单播给 renderer；因此没有 ready 握手，状态机简化为
 * absent → created（可见性由 coordinator 因子合成）。
 *
 * 每个 tab 在共享 NativeSurfaceCoordinator 上注册一个 surface：
 *   surfaceId = preview-view-<windowId>-<tabId>
 * renderer 逐个 tab 提交 desired state（{ tabActive, moduleVisible, ... }），
 * 只有 active tab 的因子全 true → 可见；非 active tab 恒 hidden。tab 崩溃
 * 或 webContents destroyed → 立即回收该 tab 视图并上报 error，下一次
 * openTab 以新 tabId + viewEpoch+1 重建；旧 epoch 的迟到回调全部失效。
 *
 * URL 鉴权（红线 P5/计划 5.2）：will-navigate 同源放行 / 异源转
 * openExternal / 其余 deny；window.open 一律不开子窗口（http(s) 转
 * openExternal）。shell.openExternal 由调用方注入，本模块不 require
 * electron。
 */

const { CORE_CHANNELS } = require('../../packages/agent/shared/ipcChannels')
const { normalizePreviewUrl } = require('../workbench/previewUrlPolicy.cjs')
const { decideNavigation, decideWindowOpen } = require('./previewUrlAuth')

const LIMITS = Object.freeze({ MAX_TABS_PER_WINDOW: 8 })
const ERR_ABORTED = -3 // did-fail-load 的 ERR_ABORTED：主动 stop/换页，不算错误

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function createPreviewViewManager({
  createView,
  coordinator,
  openExternal,
  maxTabsPerWindow = LIMITS.MAX_TABS_PER_WINDOW,
  pushToRenderer = () => {},
  logger = () => {},
} = {}) {
  if (typeof createView !== 'function') throw new Error('preview view manager requires a createView factory')
  if (!coordinator) throw new Error('preview view manager requires a surface coordinator')
  if (typeof openExternal !== 'function') throw new Error('preview view manager requires openExternal')

  /** Map<windowId, { window, tabs: Map<tabId, record>, nextTabSeq, lastActiveTabId }> */
  const windows = new Map()
  /** Map<tabKey, number> 跨 tab 重建保持单调（崩溃后同 tabId 不复用，新 tabId 重新计） */
  const epochs = new Map()

  function tabKeyOf(windowId, tabId) {
    return `${windowId}:${tabId}`
  }

  function findTab(windowId, tabId) {
    const windowRecord = windows.get(windowId)
    if (!windowRecord) return null
    return windowRecord.tabs.get(tabId) || null
  }

  function tabState(record) {
    const wc = record.view && record.view.webContents
    let canGoBack = false
    let canGoForward = false
    try {
      if (wc && !wc.isDestroyed()) {
        canGoBack = wc.canGoBack()
        canGoForward = wc.canGoForward()
      }
    } catch {
      // webContents 竞态，保持 false
    }
    return {
      tabId: record.tabId,
      viewEpoch: record.viewEpoch,
      url: record.url,
      title: record.title,
      loading: record.loading,
      canGoBack,
      canGoForward,
      error: record.error,
    }
  }

  function publishState(record) {
    pushToRenderer(record.windowId, {
      channel: CORE_CHANNELS.PREVIEW_VIEW_STATE,
      tabId: record.tabId,
      state: tabState(record),
    })
  }

  function teardownTab(record, { reason }) {
    const windowRecord = windows.get(record.windowId)
    if (!windowRecord) return
    if (!windowRecord.tabs.has(record.tabId)) return
    windowRecord.tabs.delete(record.tabId)
    record.closed = true
    coordinator.unregisterSurface(record.viewId)
    try {
      if (record.view && record.view.webContents && !record.view.webContents.isDestroyed()) {
        record.view.webContents.close()
      }
    } catch {
      // 销毁竞态，忽略
    }
    if (reason) {
      logger({ kind: 'preview-tab-teardown', windowId: record.windowId, tabId: record.tabId, reason })
    }
  }

  function handleCrash(record, reason) {
    // 视图可能已被重建（旧 webContents 的迟到事件）——只对仍在册的 record 生效
    const current = findTab(record.windowId, record.tabId)
    if (current !== record || record.closed) return
    teardownTab(record, { reason })
    pushToRenderer(record.windowId, {
      channel: CORE_CHANNELS.PREVIEW_VIEW_ERROR,
      tabId: record.tabId,
      error: { code: 'view-crashed', reason },
    })
  }

  function attachViewEvents(record) {
    const wc = record.view.webContents
    const publish = () => {
      if (record.closed) return
      publishState(record)
    }
    wc.on('page-title-updated', (_event, title) => {
      if (record.closed) return
      record.title = String(title || '').slice(0, 1024)
      publish()
    })
    wc.on('did-navigate', (_event, url) => {
      if (record.closed) return
      record.url = String(url || '')
      record.error = null
      publish()
    })
    wc.on('did-navigate-in-page', (_event, url) => {
      if (record.closed) return
      record.url = String(url || '')
      publish()
    })
    wc.on('did-start-loading', () => {
      if (record.closed) return
      record.loading = true
      publish()
    })
    wc.on('did-stop-loading', () => {
      if (record.closed) return
      record.loading = false
      publish()
    })
    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
      if (record.closed) return
      if (errorCode === ERR_ABORTED) return // 主动 stop/换页：不算加载错误
      record.loading = false
      record.error = {
        code: errorCode,
        description: String(errorDescription || '').slice(0, 512),
        url: String(validatedURL || ''),
      }
      publish()
    })
    wc.on('render-process-gone', (_event, details) => handleCrash(record, `render-process-gone:${details && details.reason || 'unknown'}`))
    wc.on('destroyed', () => handleCrash(record, 'webcontents-destroyed'))

    // 页面内导航鉴权（计划 5.2）：同源放行；异源 http(s) 转系统浏览器；其余 deny
    wc.on('will-navigate', (event, url) => {
      if (record.closed) return
      const decision = decideNavigation({ currentUrl: record.url, targetUrl: url })
      if (decision.action === 'allow') return
      event.preventDefault()
      if (decision.action === 'open-external') {
        try {
          openExternal(decision.url)
        } catch (err) {
          logger({ kind: 'preview-open-external-error', windowId: record.windowId, message: String(err && err.message || err) })
        }
      }
    })

    // 服务端 302/307 重定向（B6 review A3）：will-redirect 不经 will-navigate，
    // 不拦则异源重定向被页内跟随（偏离"异源转系统浏览器"设计）。与
    // will-navigate 同一鉴权口径。
    wc.on('will-redirect', (event, url) => {
      if (record.closed) return
      const decision = decideNavigation({ currentUrl: record.url, targetUrl: url })
      if (decision.action === 'allow') return
      event.preventDefault()
      if (decision.action === 'open-external') {
        try {
          openExternal(decision.url)
        } catch (err) {
          logger({ kind: 'preview-open-external-error', windowId: record.windowId, message: String(err && err.message || err) })
        }
      }
    })

    // window.open / target=_blank：一律不开子窗口（P7 无多窗口）
    wc.setWindowOpenHandler(({ url }) => {
      const decision = decideWindowOpen({ targetUrl: url })
      if (decision.action === 'open-external') {
        try {
          openExternal(decision.url)
        } catch (err) {
          logger({ kind: 'preview-open-external-error', windowId: record.windowId, message: String(err && err.message || err) })
        }
      }
      return { action: 'deny' }
    })
  }

  function registerSurface(record) {
    const { window, view } = record
    coordinator.registerSurface({
      surfaceId: record.viewId,
      viewEpoch: record.viewEpoch,
      adapter: {
        setVisible(visible) {
          try {
            view.setVisible(visible)
          } catch {
            // 竞态忽略
          }
        },
        setBounds(bounds) {
          try {
            view.setBounds(bounds)
          } catch {
            // 竞态忽略
          }
        },
        removeView() {
          try {
            window.contentView.removeChildView(view)
          } catch {
            // 窗口已销毁，忽略
          }
        },
        focus() {
          try {
            view.webContents.focus()
          } catch {
            // 竞态忽略
          }
        },
      },
    })
  }

  function ensureWindow({ windowId, window }) {
    let record = windows.get(windowId)
    if (record) return record
    if (!window || !window.contentView) {
      throw new Error('preview view manager: host window required')
    }
    record = { windowId, window, tabs: new Map(), nextTabSeq: 0, lastActiveTabId: null }
    windows.set(windowId, record)
    return record
  }

  function createTab(windowRecord, { url }) {
    const tabId = `preview-${++windowRecord.nextTabSeq}`
    const tabKey = tabKeyOf(windowRecord.windowId, tabId)
    const viewEpoch = (epochs.get(tabKey) || 0) + 1
    epochs.set(tabKey, viewEpoch)
    const viewId = `preview-view-${windowRecord.windowId}-${tabId}`

    const view = createView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        webSecurity: true,
        // 预览 view 刻意不加 preload：加载任意 http(s) 页面时不暴露任何桥
      },
    })

    const record = {
      windowId: windowRecord.windowId,
      tabId,
      viewId,
      viewEpoch,
      view,
      window: windowRecord.window,
      state: 'created',
      url,
      title: '',
      loading: true,
      error: null,
      lastFactors: null,
      pendingFocus: false,
      closed: false,
    }
    windowRecord.tabs.set(tabId, record)

    registerSurface(record)
    try {
      windowRecord.window.contentView.addChildView(view)
      view.setVisible(false)
    } catch (err) {
      teardownTab(record, { reason: 'attach-failed' })
      throw err
    }
    attachViewEvents(record)
    navigateTab(record, url)
    return { status: 'created', tabId, viewEpoch }
  }

  function navigateTab(record, url) {
    record.loading = true
    record.error = null
    try {
      // loadURL 返回 Promise；结果经 did-navigate/did-fail-load 事件收敛
      const result = record.view.webContents.loadURL(url)
      if (result && typeof result.catch === 'function') {
        result.catch(err => {
          if (record.closed) return
          record.loading = false
          record.error = { code: 'load-url-rejected', description: String(err && err.message || err).slice(0, 512), url }
          publishState(record)
        })
      }
    } catch (err) {
      if (record.closed) return
      record.loading = false
      record.error = { code: 'load-url-rejected', description: String(err && err.message || err).slice(0, 512), url }
      publishState(record)
    }
  }

  // ---- 公开 API ----

  function openTab({ windowId, window, url, requestId }) {
    if (typeof windowId !== 'string' || windowId.length === 0) {
      // B6 review C2：window-id 错误路径补 requestId 回显（与其余错误一致）
      return { status: 'error', code: 'window-id', requestId }
    }
    const normalized = normalizePreviewUrl(url)
    if (!normalized) {
      return { status: 'error', code: 'url-rejected', requestId }
    }
    let windowRecord
    try {
      windowRecord = ensureWindow({ windowId, window })
    } catch (err) {
      return { status: 'error', code: 'window-missing', requestId }
    }

    // 已有同 URL tab → reveal（避免重复开同一链接）
    for (const record of windowRecord.tabs.values()) {
      if (record.url === normalized) {
        windowRecord.lastActiveTabId = record.tabId
        return { status: 'revealed', tabId: record.tabId, viewEpoch: record.viewEpoch, requestId }
      }
    }

    if (windowRecord.tabs.size >= maxTabsPerWindow) {
      return { status: 'error', code: 'tabs-limit', requestId }
    }
    try {
      // B6 review C2：成功路径补 requestId 回显（reveal/error 已有）
      return { ...createTab(windowRecord, { url: normalized }), requestId }
    } catch (err) {
      logger({ kind: 'preview-open-error', windowId, message: String(err && err.message || err) })
      return { status: 'error', code: 'tab-create-failed', requestId }
    }
  }

  function navigate({ windowId, tabId, url }) {
    const record = findTab(windowId, tabId)
    if (!record || record.closed) return { status: 'error', code: 'tab-absent' }
    const normalized = normalizePreviewUrl(url)
    if (!normalized) return { status: 'error', code: 'url-rejected' }
    record.url = normalized
    navigateTab(record, normalized)
    return { status: 'applied', tabId, url: normalized }
  }

  function goBack({ windowId, tabId }) {
    const record = findTab(windowId, tabId)
    if (!record || record.closed) return { status: 'error', code: 'tab-absent' }
    try {
      return { status: record.view.webContents.goBack() ? 'applied' : 'noop', tabId }
    } catch (err) {
      return { status: 'error', code: 'navigation-failed', tabId }
    }
  }

  function goForward({ windowId, tabId }) {
    const record = findTab(windowId, tabId)
    if (!record || record.closed) return { status: 'error', code: 'tab-absent' }
    try {
      return { status: record.view.webContents.goForward() ? 'applied' : 'noop', tabId }
    } catch (err) {
      return { status: 'error', code: 'navigation-failed', tabId }
    }
  }

  function reload({ windowId, tabId }) {
    const record = findTab(windowId, tabId)
    if (!record || record.closed) return { status: 'error', code: 'tab-absent' }
    try {
      record.view.webContents.reload()
      return { status: 'applied', tabId }
    } catch (err) {
      return { status: 'error', code: 'navigation-failed', tabId }
    }
  }

  function stop({ windowId, tabId }) {
    const record = findTab(windowId, tabId)
    if (!record || record.closed) return { status: 'error', code: 'tab-absent' }
    try {
      record.view.webContents.stop()
      return { status: 'applied', tabId }
    } catch (err) {
      return { status: 'error', code: 'navigation-failed', tabId }
    }
  }

  function setDevTools({ windowId, tabId, open }) {
    const record = findTab(windowId, tabId)
    if (!record || record.closed) return { status: 'error', code: 'tab-absent' }
    const wc = record.view.webContents
    try {
      if (open === true) {
        if (!wc.isDevToolsOpened()) wc.openDevTools({ mode: 'detach' })
        return { status: 'opened', tabId }
      }
      if (wc.isDevToolsOpened()) wc.closeDevTools()
      return { status: 'closed', tabId }
    } catch (err) {
      return { status: 'error', code: 'devtools-failed', tabId }
    }
  }

  function closeTab({ windowId, tabId }) {
    const record = findTab(windowId, tabId)
    if (!record || record.closed) return { status: 'noop' }
    teardownTab(record, { reason: 'tab-closed' })
    // 关闭的是 active tab 时，active 交由 renderer 重新指定（main 不做猜测）
    return { status: 'closed', tabId }
  }

  function submitVisibility({ windowId, tabId, viewEpoch, visibilityRevision, factors }) {
    const record = findTab(windowId, tabId)
    if (!record || record.closed) return { applied: false, reason: 'tab-absent' }
    if (viewEpoch !== record.viewEpoch) return { applied: false, reason: 'stale-epoch' }
    if (!isPlainObject(factors)) return { applied: false, reason: 'bad-factors' }
    const result = coordinator.submitDesiredState({
      surfaceId: record.viewId,
      viewEpoch: record.viewEpoch,
      visibilityRevision,
      factors: { ...factors, viewReady: true },
      bounds: undefined,
    })
    if (result.applied) {
      record.lastFactors = { ...factors }
      if (factors.tabActive === true) {
        const windowRecord = windows.get(windowId)
        if (windowRecord) windowRecord.lastActiveTabId = tabId
      }
    }
    flushPendingFocus(record, result)
    return result
  }

  function submitBounds({ windowId, tabId, viewEpoch, visibilityRevision, bounds }) {
    const record = findTab(windowId, tabId)
    if (!record || record.closed) return { applied: false, reason: 'tab-absent' }
    if (viewEpoch !== record.viewEpoch) return { applied: false, reason: 'stale-epoch' }
    // A2-1：bounds 只更新几何，不自行授权可见性——未经 visibility 提交
    // （lastFactors 为空）的 view 不得因注入 viewReady 而转可见（A3-2 守卫）。
    const base = record.lastFactors || {}
    const factors = Object.keys(base).length > 0 ? { ...base, viewReady: true } : {}
    const result = coordinator.submitDesiredState({
      surfaceId: record.viewId,
      viewEpoch: record.viewEpoch,
      visibilityRevision,
      factors,
      bounds,
    })
    flushPendingFocus(record, result)
    return result
  }

  function focusTab({ windowId, tabId, viewEpoch }) {
    const record = findTab(windowId, tabId)
    if (!record || record.closed) return { applied: false, reason: 'tab-absent' }
    const result = coordinator.focusSurface({ surfaceId: record.viewId, viewEpoch })
    if (!result.applied && result.reason === 'not-visible') {
      record.pendingFocus = true
      return { ...result, queued: true }
    }
    return result
  }

  /** 可见性/边界提交使 tab 转可见后，兑现排队的 one-shot focus。 */
  function flushPendingFocus(record, result) {
    if (!record.pendingFocus || !result.applied || !result.visible) return
    record.pendingFocus = false
    coordinator.focusSurface({ surfaceId: record.viewId, viewEpoch: record.viewEpoch })
  }

  function destroyWindow(windowId) {
    const windowRecord = windows.get(windowId)
    if (!windowRecord) return { status: 'noop' }
    for (const record of [...windowRecord.tabs.values()]) {
      teardownTab(record, { reason: 'window-destroyed' })
      epochs.delete(tabKeyOf(windowId, record.tabId))
    }
    windows.delete(windowId)
    return { status: 'destroyed' }
  }

  function getState(windowId) {
    const windowRecord = windows.get(windowId)
    if (!windowRecord) return null
    return {
      tabs: [...windowRecord.tabs.values()].map(tabState),
      activeTabId: windowRecord.lastActiveTabId,
    }
  }

  /**
   * E2 探针（线 B E2）：按 windowId/tabId 取该 tab 的沙箱 webContents。
   * 仅供 main 侧测试/验收探针使用，不参与控制面；不存在/已关闭返回 null。
   */
  function getTabWebContents(windowId, tabId) {
    const record = findTab(windowId, tabId)
    if (!record || record.closed) return null
    return (record.view && record.view.webContents) || null
  }

  return {
    openTab,
    navigate,
    goBack,
    goForward,
    reload,
    stop,
    setDevTools,
    closeTab,
    submitVisibility,
    submitBounds,
    focusTab,
    destroyWindow,
    getState,
    getTabWebContents,
  }
}

module.exports = { createPreviewViewManager, LIMITS }
