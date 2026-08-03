'use strict'

/**
 * terminalViewManager（设计 6.2/6.3）：每个宿主窗口一个沙箱化
 * WebContentsView 终端视图的生命周期 owner。
 *
 * 状态机：absent → loading → ready-hidden → visible
 *   任何 crash / ready 超时 / webContents destroyed → 立即回收视图
 *   （broker.destroyView 杀掉所属 PTY、coordinator 移除视图），下一次
 *   ensureView 以 viewEpoch+1 重建；旧 epoch 的迟到回调全部失效。
 *
 * 纯逻辑：WebContentsView 构造、计时器、推送端口全部注入，不 require
 * electron。红线：本模块不触碰 PTY（那是 terminalHost 的唯一职责），
 * 只通过 broker 端口发控制指令。
 */

const { CORE_CHANNELS } = require('../../packages/agent/shared/ipcChannels')
const { LIMITS, TerminalProtocolError } = require('./terminalHostProtocol')

function createTerminalViewManager({
  createView,
  coordinator,
  broker,
  preloadPath,
  rendererPath,
  webPreferencesExtra = {},
  readyTimeoutMs = 15_000,
  pushToRenderer = () => {},
  logger = () => {},
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
} = {}) {
  if (typeof createView !== 'function') throw new Error('terminal view manager requires a createView factory')
  if (!coordinator) throw new Error('terminal view manager requires a surface coordinator')
  if (!broker) throw new Error('terminal view manager requires a terminal broker')
  if (typeof preloadPath !== 'string' || preloadPath.length === 0) {
    throw new Error('terminal view manager requires preloadPath')
  }
  if (typeof rendererPath !== 'string' || rendererPath.length === 0) {
    throw new Error('terminal view manager requires rendererPath')
  }

  /** Map<windowId, record> */
  const records = new Map()
  /** Map<windowId, number> 跨重建保持单调 */
  const epochs = new Map()
  /** Map<windowId, theme> T5：主题跨 view 重建存活，ready 时重放 */
  const themes = new Map()

  function viewIdFor(windowId) {
    return `terminal-view-${windowId}`
  }

  function findRecordByWebContentsId(webContentsId) {
    for (const record of records.values()) {
      if (record.view && record.view.webContents && record.view.webContents.id === webContentsId) {
        return record
      }
    }
    return null
  }

  function teardownRecord(record, { reason }) {
    if (!records.has(record.windowId)) return
    records.delete(record.windowId)
    if (record.readyTimer) {
      clearTimeoutFn(record.readyTimer)
      record.readyTimer = null
    }
    try {
      broker.destroyView(record.viewId) // 杀所属 PTY、清 grant
    } catch (err) {
      logger({ kind: 'terminal-view-teardown-error', windowId: record.windowId, message: String(err && err.message || err) })
    }
    coordinator.unregisterSurface(record.viewId)
    try {
      if (record.view && record.view.webContents && !record.view.webContents.isDestroyed()) {
        record.view.webContents.close()
      }
    } catch {
      // 销毁竞态，忽略
    }
    if (reason) {
      logger({ kind: 'terminal-view-teardown', windowId: record.windowId, reason })
    }
  }

  function attachViewEvents(record) {
    const wc = record.view.webContents
    const onCrash = reason => {
      // 视图可能已被重建（旧 webContents 的迟到事件）——只对当前 record 生效
      const current = records.get(record.windowId)
      if (current !== record) return
      teardownRecord(record, { reason })
      pushToRenderer(record.windowId, {
        channel: CORE_CHANNELS.TERMINAL_VIEW_ERROR,
        error: { code: 'view-crashed', reason },
      })
    }
    if (typeof wc.on === 'function') {
      wc.on('render-process-gone', () => onCrash('render-process-gone'))
      wc.on('did-fail-load', () => onCrash('did-fail-load'))
      wc.on('destroyed', () => onCrash('webcontents-destroyed'))
    }
  }

  function ensureView({ windowId, window }) {
    if (typeof windowId !== 'string' || windowId.length === 0) {
      throw new TerminalProtocolError('window-id', 'windowId required')
    }
    if (!window || !window.contentView) {
      throw new TerminalProtocolError('window-missing', 'host window required')
    }
    const existing = records.get(windowId)
    if (existing) {
      return {
        status: existing.state === 'loading' ? 'loading' : 'ready',
        viewId: existing.viewId,
        viewEpoch: existing.viewEpoch,
      }
    }

    const viewEpoch = (epochs.get(windowId) || 0) + 1
    epochs.set(windowId, viewEpoch)
    const viewId = viewIdFor(windowId)

    const view = createView({
      webPreferences: {
        preload: preloadPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        webSecurity: true,
        ...webPreferencesExtra,
      },
    })

    const record = {
      windowId,
      window,
      view,
      viewId,
      viewEpoch,
      state: 'loading',
      readyTimer: null,
      pendingCreates: [],
      lastFactors: null,
    }
    records.set(windowId, record)

    // 焦点归还：view 持焦时被隐藏/移除，焦点会滞留在不可见视图上（主页面
    // document.hasFocus() 持续 false，剪贴板等需焦点的 API 被静默拒绝）。
    // 仅在 view 确实持焦时归还——用户已自行点回主页面（isFocused=false）
    // 或窗口正销毁时不打扰。
    const restoreFocusIfHeld = () => {
      try {
        if (view.webContents.isFocused()) window.webContents.focus()
      } catch {
        // 窗口/视图销毁竞态，忽略
      }
    }

    coordinator.registerSurface({
      surfaceId: viewId,
      viewEpoch,
      adapter: {
        setVisible(visible) {
          try {
            view.setVisible(visible)
          } catch {
            // 竞态忽略
          }
          if (!visible) restoreFocusIfHeld()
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
          restoreFocusIfHeld()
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

    try {
      window.contentView.addChildView(view)
      view.setVisible(false)
    } catch (err) {
      teardownRecord(record, { reason: 'attach-failed' })
      throw new TerminalProtocolError('view-attach-failed', String(err && err.message || err))
    }

    attachViewEvents(record)

    try {
      view.webContents.loadFile(rendererPath)
    } catch (err) {
      teardownRecord(record, { reason: 'load-failed' })
      throw new TerminalProtocolError('view-load-failed', String(err && err.message || err))
    }

    record.readyTimer = setTimeoutFn(() => {
      const current = records.get(windowId)
      if (current !== record || record.state !== 'loading') return
      teardownRecord(record, { reason: 'ready-timeout' })
      pushToRenderer(windowId, {
        channel: CORE_CHANNELS.TERMINAL_VIEW_ERROR,
        error: { code: 'view-crashed', reason: 'ready-timeout' },
      })
    }, readyTimeoutMs)

    return { status: 'created', viewId, viewEpoch }
  }

  /** 终端视图 preload 上报 ready（sender 校验在 terminalIpc 完成）。 */
  function markReady(webContentsId) {
    const record = findRecordByWebContentsId(webContentsId)
    if (!record || record.state !== 'loading') return { status: 'ignored' }
    if (record.readyTimer) {
      clearTimeoutFn(record.readyTimer)
      record.readyTimer = null
    }
    broker.registerView({
      viewId: record.viewId,
      viewEpoch: record.viewEpoch,
      ownerHostWindowId: record.windowId,
    })
    record.state = 'ready-hidden'

    // T5：重建的 view 拿到最近一次主题（载荷已在控制面入口校验）
    const theme = themes.get(record.windowId)
    if (theme) sendToView(record.viewId, { channel: CORE_CHANNELS.TERMINAL_VIEW_THEME, theme })

    // 视图加载期间到达的新建/项目激活请求（排队队列）此时逐个兑现——每个
    // 请求都拿到 grant 或错误，不因 keep-last 覆盖而静默丢弃（A2-4）
    const pending = record.pendingCreates || []
    record.pendingCreates = []
    for (const entry of pending) {
      try {
        if (entry.kind === 'activate-workspace') {
          // E 线：加载期间的项目切换请求在 ready 后兑现（选中或自动建）
          broker.activateWorkspace({ viewId: record.viewId, workspaceKey: entry.workspaceKey, autoCreate: entry.autoCreate !== false })
        } else {
          broker.requestCreateGrant({ viewId: record.viewId, requestId: entry.requestId, workspaceKey: entry.workspaceKey })
        }
      } catch (err) {
        pushToRenderer(record.windowId, {
          channel: CORE_CHANNELS.TERMINAL_VIEW_ERROR,
          error: { code: err && err.code || 'grant-failed', requestId: entry.requestId },
        })
      }
    }
    return { status: 'ready', viewId: record.viewId, viewEpoch: record.viewEpoch }
  }

  function submitVisibility({ windowId, viewEpoch, visibilityRevision, factors }) {
    const record = records.get(windowId)
    if (!record) return { applied: false, reason: 'unknown-window' }
    if (viewEpoch !== record.viewEpoch) return { applied: false, reason: 'stale-epoch' }
    if (!factors || typeof factors !== 'object' || Array.isArray(factors)) {
      return { applied: false, reason: 'bad-factors' }
    }
    // A2-1：coordinator 接受前不得写入 lastFactors——被拒绝的提交（stale
    // epoch/revision、坏载荷）不得污染后续 submitBounds 的因子基线。
    const result = coordinator.submitDesiredState({
      surfaceId: record.viewId,
      viewEpoch: record.viewEpoch,
      visibilityRevision,
      factors: { ...factors, viewReady: record.state !== 'loading' },
      bounds: undefined,
    })
    if (result.applied) {
      record.lastFactors = { ...factors }
      if (record.state !== 'loading') {
        record.state = result.visible ? 'visible' : 'ready-hidden'
      }
    }
    flushPendingFocus(record, result)
    return result
  }

  function submitBounds({ windowId, viewEpoch, visibilityRevision, bounds }) {
    const record = records.get(windowId)
    if (!record) return { applied: false, reason: 'unknown-window' }
    if (viewEpoch !== record.viewEpoch) return { applied: false, reason: 'stale-epoch' }
    const result = coordinator.submitDesiredState({
      surfaceId: record.viewId,
      viewEpoch: record.viewEpoch,
      visibilityRevision,
      factors: { ...(record.lastFactors || {}), viewReady: record.state !== 'loading' },
      bounds,
    })
    if (result.applied) {
      record.state = result.visible ? 'visible' : (record.state === 'loading' ? 'loading' : 'ready-hidden')
    }
    flushPendingFocus(record, result)
    return result
  }

  function focusView({ windowId, viewEpoch }) {
    const record = records.get(windowId)
    if (!record) return { applied: false, reason: 'unknown-window' }
    const result = coordinator.focusSurface({ surfaceId: record.viewId, viewEpoch })
    // T5c：进入终端模式时 focus 与首次可见性提交赛跑——coordinator 对
    // 不可见 surface 拒 focus（not-visible），用户必须手点终端才能输入
    // （验收反馈）。转为 one-shot pendingFocus，下一次提交使 view 转
    // 可见时兑现；转可见前 view 被回收则随 record 消亡，不会复活。
    if (!result.applied && result.reason === 'not-visible') {
      record.pendingFocus = true
      return { ...result, queued: true }
    }
    return result
  }

  /** 可见性/边界提交使 view 转可见后，兑现排队的 one-shot focus。 */
  function flushPendingFocus(record, result) {
    if (!record.pendingFocus || !result.applied || !result.visible) return
    record.pendingFocus = false
    coordinator.focusSurface({ surfaceId: record.viewId, viewEpoch: record.viewEpoch })
  }

  /** 控制面“新建终端”：视图未 ready 时排队，ready 后逐个签发 grant（A2-4）。 */
  function requestNewTerminal({ windowId, requestId, workspaceKey }) {
    const record = records.get(windowId)
    if (!record) throw new TerminalProtocolError('view-absent', 'ensure the terminal view before creating terminals')
    if (record.state === 'loading') {
      // 上限防滥用：排队数超过窗口限额即拒绝新请求（不覆盖、不静默丢弃）
      if (record.pendingCreates.length >= LIMITS.MAX_TERMINALS_PER_WINDOW) {
        return { status: 'error', code: 'limit', message: 'too many queued terminal creates' }
      }
      record.pendingCreates.push({ kind: 'create', requestId, workspaceKey })
      return { status: 'queued', requestId }
    }
    broker.requestCreateGrant({ viewId: record.viewId, requestId, workspaceKey })
    return { status: 'granted', requestId }
  }

  /**
   * E 线（每项目独立终端）：切到某项目时恢复/自动建其终端。视图加载中时
   * 排队，ready 后经 broker.activateWorkspace 兑现（A2-4 同队列）。
   */
  function activateWorkspace({ windowId, workspaceKey, autoCreate = true }) {
    const record = records.get(windowId)
    if (!record) throw new TerminalProtocolError('view-absent', 'ensure the terminal view before activating a workspace terminal')
    if (record.state === 'loading') {
      if (record.pendingCreates.length >= LIMITS.MAX_TERMINALS_PER_WINDOW) {
        return { status: 'error', code: 'limit', message: 'too many queued terminal creates' }
      }
      record.pendingCreates.push({ kind: 'activate-workspace', workspaceKey, autoCreate: autoCreate !== false })
      return { status: 'queued', workspaceKey }
    }
    return broker.activateWorkspace({ viewId: record.viewId, workspaceKey, autoCreate })
  }

  function viewIdForSender(webContentsId) {
    const record = findRecordByWebContentsId(webContentsId)
    return record ? record.viewId : null
  }

  /**
   * 验收反馈（2026-08-02）：终端 web-link → app 内浏览器。数据面 sender
   * 是终端视图 webContents，需反查其宿主窗口 windowId（win-<wc.id>），
   * main 侧才知向哪个 workbench renderer 发 OPEN_PREVIEW。
   */
  function windowIdForSender(webContentsId) {
    const record = findRecordByWebContentsId(webContentsId)
    return record ? record.windowId : null
  }

  /**
   * T5 主题：不带 epoch——主题不是几何/可见性那种对重建敏感的期望态，
   * per-window 缓存跨重建存活，view ready 时重放（markReady）。
   * 载荷已在 terminalIpc 入口过 sanitizeTerminalTheme。
   */
  function setTheme({ windowId, theme }) {
    if (!theme || typeof theme !== 'object') return { applied: false, reason: 'bad-theme' }
    themes.set(windowId, theme)
    const record = records.get(windowId)
    if (!record) return { applied: true, deferred: 'view-absent' }
    if (record.state === 'loading') return { applied: true, deferred: 'view-loading' }
    sendToView(record.viewId, { channel: CORE_CHANNELS.TERMINAL_VIEW_THEME, theme })
    return { applied: true }
  }

  /** broker 数据/控制面单播出口。 */
  function sendToView(viewId, payload) {
    for (const record of records.values()) {
      if (record.viewId !== viewId) continue
      try {
        if (record.view && record.view.webContents && !record.view.webContents.isDestroyed()) {
          record.view.webContents.send(payload.channel, payload)
          return true
        }
      } catch {
        // 竞态忽略
      }
      return false
    }
    return false
  }

  function destroyWindow(windowId) {
    const record = records.get(windowId)
    if (!record) return { status: 'noop' }
    teardownRecord(record, { reason: 'window-destroyed' })
    // 清理跨窗口持久 Map——窗口销毁后不再保留 epoch/主题（review: leak）
    epochs.delete(windowId)
    themes.delete(windowId)
    return { status: 'destroyed' }
  }

  function getState(windowId) {
    const record = records.get(windowId)
    if (!record) return null
    return {
      windowId,
      viewId: record.viewId,
      viewEpoch: record.viewEpoch,
      state: record.state,
    }
  }

  return {
    ensureView,
    markReady,
    submitVisibility,
    submitBounds,
    focusView,
    requestNewTerminal,
    activateWorkspace,
    setTheme,
    viewIdForSender,
    windowIdForSender,
    sendToView,
    destroyWindow,
    getState,
  }
}

module.exports = { createTerminalViewManager }
