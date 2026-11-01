'use strict'

/**
 * webappViewManager —— 受管 Web 应用视图生命周期（交接 §4）。
 *
 * 与 previewViewManager 同一骨架（surface coordinator + epoch + 状态单播），
 * 关键差异：
 * - 键是 (windowId, workspaceId)：一个受管应用一个 view，无 tab 概念；
 * - 持久会话分区 persist:webapp-<workspaceId>（受管应用登录态保留；
 *   临时网页仍走 preview 的非持久分区，两不相干）；
 * - 导航鉴权按 openWorkspace 提交的 manifest 白名单（webappPolicy.cjs）：
 *   白名单内 allow、白名单外 http(s) 转系统浏览器、其余 deny；
 * - 同样不注入 preload：受管页面不获得任何特权桥，业务交互走 MCP
 *   连接器（Phase 4），信任边界不因"受管"而放宽。
 *
 * 页面状态经 webContents 事件在 main 侧采集（URL/标题不落日志——日志只
 * 记错误码与 reason）。
 */

const { CORE_CHANNELS } = require('../../packages/agent/shared/ipcChannels')
const { normalizeManagedAppPolicy, decideManagedNavigation, decideManagedWindowOpen } = require('./webappPolicy.cjs')

const LIMITS = Object.freeze({ MAX_WORKSPACES_PER_WINDOW: 8 })
const ERR_ABORTED = -3

function createWebappViewManager({
  createView,
  coordinator,
  openExternal,
  maxWorkspacesPerWindow = LIMITS.MAX_WORKSPACES_PER_WINDOW,
  pushToRenderer = () => {},
  logger = () => {},
} = {}) {
  if (typeof createView !== 'function') throw new Error('webapp view manager requires a createView factory')
  if (!coordinator) throw new Error('webapp view manager requires a surface coordinator')
  if (typeof openExternal !== 'function') throw new Error('webapp view manager requires openExternal')

  /** Map<windowId, { window, views: Map<workspaceId, record>, epochs: Map<workspaceId, number> }> */
  const windows = new Map()

  function findRecord(windowId, workspaceId) {
    const windowRecord = windows.get(windowId)
    if (!windowRecord) return null
    return windowRecord.views.get(workspaceId) || null
  }

  function recordState(record) {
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
      workspaceId: record.workspaceId,
      viewEpoch: record.viewEpoch,
      url: record.url,
      loading: record.loading,
      canGoBack,
      canGoForward,
      error: record.error,
      notice: record.notice,
    }
  }

  function publishState(record) {
    pushToRenderer(record.windowId, {
      channel: CORE_CHANNELS.WEBAPP_VIEW_STATE,
      workspaceId: record.workspaceId,
      state: recordState(record),
    })
  }

  function teardownRecord(record, { reason }) {
    const windowRecord = windows.get(record.windowId)
    if (!windowRecord || !windowRecord.views.has(record.workspaceId)) return
    windowRecord.views.delete(record.workspaceId)
    record.closed = true
    coordinator.unregisterSurface(record.viewId)
    try {
      if (record.view?.webContents && !record.view.webContents.isDestroyed()) {
        record.view.webContents.close()
      }
    } catch {
      // 销毁竞态，忽略
    }
    if (reason) {
      logger({ kind: 'webapp-view-teardown', windowId: record.windowId, workspaceId: record.workspaceId, reason })
    }
  }

  function attachViewEvents(record) {
    const wc = record.view.webContents
    const publish = () => {
      if (record.closed) return
      publishState(record)
    }

    // 导航拦截的用户可见反馈（W7）：白名单外跳转被静默 prevent 时页面
    // 看似"空白/卡住"，必须把拦截事实经 STATE 推给舞台提示条。notice 只
    // 带 code + 目标 origin（域名级，与既有 state.url 同一暴露面），完整
    // URL 仍不进日志。
    const setNotice = (code, targetUrl) => {
      if (record.closed) return
      let origin = ''
      try {
        const parsed = new URL(targetUrl)
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') origin = parsed.origin
      } catch {
        // 畸形 URL 不带 origin
      }
      record.notice = { code, origin }
      publish()
    }

    wc.on('did-navigate', (_event, url) => {
      if (record.closed) return
      record.url = url
      record.notice = null
      publish()
    })
    wc.on('did-navigate-in-page', (_event, url) => {
      if (record.closed) return
      record.url = url
      record.notice = null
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
    wc.on('did-fail-load', (_event, errorCode, errorDescription) => {
      if (record.closed || errorCode === ERR_ABORTED) return
      record.loading = false
      // 红线：URL 不落日志；错误描述截断（不含 URL）
      record.error = { code: 'load-failed', description: String(errorDescription || '').slice(0, 256), errorCode }
      publish()
    })
    wc.on('render-process-gone', (_event, details) => {
      if (record.closed) return
      teardownRecord(record, { reason: `render-process-gone:${details?.reason || 'unknown'}` })
      pushToRenderer(record.windowId, {
        channel: CORE_CHANNELS.WEBAPP_VIEW_ERROR,
        workspaceId: record.workspaceId,
        error: { code: 'view-crashed', reason: String(details?.reason || 'unknown').slice(0, 128) },
      })
    })

    // 导航鉴权：受管应用白名单（allow / open-external / deny）
    wc.on('will-navigate', (event, url) => {
      if (record.closed) {
        event.preventDefault()
        return
      }
      const verdict = decideManagedNavigation({ policy: record.policy, targetUrl: url })
      if (verdict.action === 'allow') return
      event.preventDefault()
      if (verdict.action === 'open-external') {
        try {
          openExternal(verdict.url)
        } catch (err) {
          logger({ kind: 'webapp-open-external-error', windowId: record.windowId, workspaceId: record.workspaceId, message: String(err && err.message || err) })
        }
        setNotice('external-opened', url)
      } else {
        setNotice('navigation-denied', url)
      }
    })
    wc.on('will-redirect', (event, url) => {
      if (record.closed) {
        event.preventDefault()
        return
      }
      const verdict = decideManagedNavigation({ policy: record.policy, targetUrl: url })
      if (verdict.action === 'allow') return
      event.preventDefault()
      // 重定向链（典型 SSO 登录 302）被白名单拦截：不转系统浏览器（会把
      // 登录流程扯出受管视图），但给出可见提示指引补充 SSO 白名单。
      setNotice(verdict.action === 'open-external' ? 'redirect-blocked' : 'navigation-denied', url)
    })

    wc.setWindowOpenHandler(({ url }) => {
      const verdict = decideManagedWindowOpen({ targetUrl: url })
      if (verdict.action === 'open-external') {
        try {
          openExternal(verdict.url)
        } catch (err) {
          logger({ kind: 'webapp-open-external-error', windowId: record.windowId, workspaceId: record.workspaceId, message: String(err && err.message || err) })
        }
        setNotice('external-opened', url)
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
      throw new Error('webapp view manager: host window required')
    }
    record = { windowId, window, views: new Map(), epochs: new Map() }
    windows.set(windowId, record)
    return record
  }

  function createRecord(windowRecord, { policy }) {
    const { workspaceId } = policy
    const epoch = (windowRecord.epochs.get(workspaceId) || 0) + 1
    windowRecord.epochs.set(workspaceId, epoch)
    const viewId = `webapp-view-${windowRecord.windowId}-${workspaceId}`

    // 受管应用持久会话分区：登录态/存储跨重启保留（临时网页仍走 preview
    // 的非持久分区）。sandbox/contextIsolation/无 preload 与 preview 同防线。
    const view = createView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        webSecurity: true,
        partition: `persist:webapp-${workspaceId}`,
      },
    })

    const record = {
      windowId: windowRecord.windowId,
      workspaceId,
      viewId,
      viewEpoch: epoch,
      view,
      window: windowRecord.window,
      policy,
      url: policy.startUrl,
      startUrl: policy.startUrl,
      loading: true,
      error: null,
      notice: null,
      lastFactors: null,
      pendingFocus: false,
      closed: false,
    }
    windowRecord.views.set(workspaceId, record)

    registerSurface(record)
    try {
      windowRecord.window.contentView.addChildView(view)
      view.setVisible(false)
    } catch (err) {
      teardownRecord(record, { reason: 'attach-failed' })
      throw err
    }
    attachViewEvents(record)
    navigateRecord(record, policy.startUrl)
    return { status: 'created', workspaceId, viewEpoch: epoch }
  }

  function navigateRecord(record, url) {
    record.loading = true
    record.error = null
    record.notice = null
    try {
      const result = record.view.webContents.loadURL(url)
      if (result && typeof result.catch === 'function') {
        result.catch(err => {
          if (record.closed) return
          record.loading = false
          record.error = { code: 'load-url-rejected', description: String(err && err.message || err).slice(0, 512) }
          publishState(record)
        })
      }
    } catch (err) {
      if (record.closed) return
      record.loading = false
      record.error = { code: 'load-url-rejected', description: String(err && err.message || err).slice(0, 512) }
      publishState(record)
    }
  }

  // ---- 公开 API ----

  function openWorkspace({ windowId, window, manifest, requestId } = {}) {
    if (typeof windowId !== 'string' || windowId.length === 0) {
      return { status: 'error', code: 'window-id', requestId }
    }
    const policy = normalizeManagedAppPolicy(manifest)
    if (!policy) {
      return { status: 'error', code: 'manifest-rejected', requestId }
    }
    let windowRecord
    try {
      windowRecord = ensureWindow({ windowId, window })
    } catch {
      return { status: 'error', code: 'window-missing', requestId }
    }

    const existing = windowRecord.views.get(policy.workspaceId)
    if (existing && !existing.closed) {
      // 策略可更新（受管应用声明变更后重开同一工作区）；只有声明的
      // startUrl 本身变化才导航——不能拿"当前页面 URL !== startUrl"当
      // 条件：登录/分页后当前 URL 早已离开起始页，重复 open（布局重建、
      // 宿主重挂载）会把用户强行拉回起始页，看起来就是"又要重来"（W7）。
      existing.policy = policy
      if (existing.startUrl !== policy.startUrl) {
        existing.startUrl = policy.startUrl
        existing.url = policy.startUrl
        navigateRecord(existing, policy.startUrl)
      }
      return { status: 'revealed', workspaceId: policy.workspaceId, viewEpoch: existing.viewEpoch, requestId }
    }

    if (windowRecord.views.size >= maxWorkspacesPerWindow) {
      return { status: 'error', code: 'workspaces-limit', requestId }
    }
    try {
      return { ...createRecord(windowRecord, { policy }), requestId }
    } catch (err) {
      logger({ kind: 'webapp-open-error', windowId, workspaceId: policy.workspaceId, message: String(err && err.message || err) })
      return { status: 'error', code: 'view-create-failed', requestId }
    }
  }

  function requireRecord(windowId, workspaceId) {
    const record = findRecord(windowId, workspaceId)
    if (!record || record.closed) return null
    return record
  }

  function navigate({ windowId, workspaceId, url }) {
    const record = requireRecord(windowId, workspaceId)
    if (!record) return { status: 'error', code: 'view-absent' }
    const verdict = decideManagedNavigation({ policy: record.policy, targetUrl: url })
    if (verdict.action !== 'allow') return { status: 'error', code: 'url-not-allowed' }
    record.url = url
    navigateRecord(record, url)
    return { status: 'applied', workspaceId }
  }

  function goBack({ windowId, workspaceId }) {
    const record = requireRecord(windowId, workspaceId)
    if (!record) return { status: 'error', code: 'view-absent' }
    try {
      return { status: record.view.webContents.goBack() ? 'applied' : 'noop', workspaceId }
    } catch {
      return { status: 'error', code: 'navigation-failed', workspaceId }
    }
  }

  function goForward({ windowId, workspaceId }) {
    const record = requireRecord(windowId, workspaceId)
    if (!record) return { status: 'error', code: 'view-absent' }
    try {
      return { status: record.view.webContents.goForward() ? 'applied' : 'noop', workspaceId }
    } catch {
      return { status: 'error', code: 'navigation-failed', workspaceId }
    }
  }

  function reload({ windowId, workspaceId }) {
    const record = requireRecord(windowId, workspaceId)
    if (!record) return { status: 'error', code: 'view-absent' }
    try {
      record.view.webContents.reload()
      return { status: 'applied', workspaceId }
    } catch {
      return { status: 'error', code: 'navigation-failed', workspaceId }
    }
  }

  function stop({ windowId, workspaceId }) {
    const record = requireRecord(windowId, workspaceId)
    if (!record) return { status: 'error', code: 'view-absent' }
    try {
      record.view.webContents.stop()
      return { status: 'applied', workspaceId }
    } catch {
      return { status: 'error', code: 'navigation-failed', workspaceId }
    }
  }

  function setDevTools({ windowId, workspaceId, open }) {
    const record = requireRecord(windowId, workspaceId)
    if (!record) return { status: 'error', code: 'view-absent' }
    const wc = record.view.webContents
    try {
      if (open === true) {
        if (!wc.isDevToolsOpened()) wc.openDevTools({ mode: 'detach' })
        return { status: 'opened', workspaceId }
      }
      if (wc.isDevToolsOpened()) wc.closeDevTools()
      return { status: 'closed', workspaceId }
    } catch {
      return { status: 'error', code: 'devtools-failed', workspaceId }
    }
  }

  function closeWorkspace({ windowId, workspaceId }) {
    const record = findRecord(windowId, workspaceId)
    if (!record || record.closed) return { status: 'noop' }
    teardownRecord(record, { reason: 'workspace-closed' })
    return { status: 'closed', workspaceId }
  }

  function submitVisibility({ windowId, workspaceId, viewEpoch, visibilityRevision, factors }) {
    const record = requireRecord(windowId, workspaceId)
    if (!record) return { applied: false, reason: 'view-absent' }
    if (viewEpoch !== record.viewEpoch) return { applied: false, reason: 'stale-epoch' }
    if (!factors || typeof factors !== 'object' || Array.isArray(factors)) return { applied: false, reason: 'bad-factors' }
    const result = coordinator.submitDesiredState({
      surfaceId: record.viewId,
      viewEpoch: record.viewEpoch,
      visibilityRevision,
      factors: { ...factors, viewReady: true },
      bounds: undefined,
    })
    if (result.applied) record.lastFactors = { ...factors }
    flushPendingFocus(record, result)
    return result
  }

  function submitBounds({ windowId, workspaceId, viewEpoch, visibilityRevision, bounds }) {
    const record = requireRecord(windowId, workspaceId)
    if (!record) return { applied: false, reason: 'view-absent' }
    if (viewEpoch !== record.viewEpoch) return { applied: false, reason: 'stale-epoch' }
    // bounds 只更新几何，不自行授权可见性（A2-1 同款守卫）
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

  function focusWorkspace({ windowId, workspaceId, viewEpoch }) {
    const record = requireRecord(windowId, workspaceId)
    if (!record) return { applied: false, reason: 'view-absent' }
    const result = coordinator.focusSurface({ surfaceId: record.viewId, viewEpoch })
    if (!result.applied && result.reason === 'not-visible') {
      record.pendingFocus = true
      return { ...result, queued: true }
    }
    return result
  }

  function flushPendingFocus(record, result) {
    if (!record.pendingFocus || !result.applied || !result.visible) return
    record.pendingFocus = false
    coordinator.focusSurface({ surfaceId: record.viewId, viewEpoch: record.viewEpoch })
  }

  function destroyWindow(windowId) {
    const windowRecord = windows.get(windowId)
    if (!windowRecord) return { status: 'noop' }
    for (const record of [...windowRecord.views.values()]) {
      teardownRecord(record, { reason: 'window-destroyed' })
    }
    windowRecord.epochs.clear()
    windows.delete(windowId)
    return { status: 'destroyed' }
  }

  function getState(windowId) {
    const windowRecord = windows.get(windowId)
    if (!windowRecord) return null
    return {
      workspaces: [...windowRecord.views.values()].map(recordState),
    }
  }

  return {
    openWorkspace,
    navigate,
    goBack,
    goForward,
    reload,
    stop,
    setDevTools,
    closeWorkspace,
    submitVisibility,
    submitBounds,
    focusWorkspace,
    destroyWindow,
    getState,
  }
}

module.exports = { createWebappViewManager, LIMITS }
