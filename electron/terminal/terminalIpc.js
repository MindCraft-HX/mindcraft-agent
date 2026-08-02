'use strict'

/**
 * terminalIpc（设计 6.3/6.4）：终端 IPC 的唯一注册点与 sender 校验闸门。
 *
 * 两个平面，两套信任规则：
 * - 控制面（workbench renderer ↔ main）：只允许已注册 role
 *   （MAIN_WORKBENCH / STANDALONE_AGENT）的 sender；windowId 一律从
 *   sender 推导（win-<webContents.id>），renderer 无法伪造他窗口身份。
 * - 数据面（terminal view ↔ main）：sender 必须是某个已注册终端视图的
 *   webContents（viewIdForSender 命中），viewId 由 main 侧推导——
 *   视图无法冒用别的视图身份操作他人 PTY。
 *
 * 纯逻辑：ipcMain/roles/resolveWindow 全部注入，node:test 可直接驱动。
 */

const { CORE_CHANNELS } = require('../../packages/agent/shared/ipcChannels')
const { TerminalProtocolError } = require('./terminalHostProtocol')
const { validateRequestId, validateWorkspaceKey, sanitizeExternalUrl } = require('./terminalValidation')
const { sanitizeTerminalTheme } = require('./terminalTheme')

function windowIdFor(sender) {
  return `win-${sender.id}`
}

function toErrorPayload(err) {
  if (err instanceof TerminalProtocolError) {
    return { status: 'error', code: err.code, message: err.message }
  }
  return { status: 'error', code: 'internal', message: String(err && err.message || err).slice(0, 256) }
}

function assertUint(value, name, max) {
  if (!Number.isInteger(value) || value < 0 || (max && value > max)) {
    throw new TerminalProtocolError('schema', `${name} must be a non-negative integer`)
  }
  return value
}

function registerTerminalIpc({ ipcMain, broker, viewManager, roles, controlRoles, resolveWindow, openExternal, openInApp, logger = () => {} } = {}) {
  if (!ipcMain) throw new Error('terminal ipc requires ipcMain')
  if (!broker) throw new Error('terminal ipc requires a broker')
  if (!viewManager) throw new Error('terminal ipc requires a view manager')
  if (!roles) throw new Error('terminal ipc requires a window role registry')
  if (typeof resolveWindow !== 'function') throw new Error('terminal ipc requires resolveWindow')
  const allowedControlRoles = new Set(controlRoles || [])
  if (allowedControlRoles.size === 0) throw new Error('terminal ipc requires controlRoles')

  function assertControlSender(sender) {
    const role = roles.getRoleForSender(sender)
    if (!role || !allowedControlRoles.has(role)) {
      throw new TerminalProtocolError('role', 'sender is not a registered workbench window')
    }
    return role
  }

  function viewIdForWindow(windowId) {
    const state = viewManager.getState(windowId)
    if (!state) throw new TerminalProtocolError('view-absent', 'terminal view not created for this window')
    return state.viewId
  }

  // ---- 控制面（invoke：workbench renderer） ----

  ipcMain.handle(CORE_CHANNELS.TERMINAL_VIEW_ENSURE, event => {
    try {
      assertControlSender(event.sender)
      const window = resolveWindow(event.sender)
      if (!window) throw new TerminalProtocolError('window-missing', 'host window not found')
      return viewManager.ensureView({ windowId: windowIdFor(event.sender), window })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.TERMINAL_VIEW_VISIBILITY, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      assertUint(payload.viewEpoch, 'viewEpoch')
      assertUint(payload.visibilityRevision, 'visibilityRevision')
      return viewManager.submitVisibility({
        windowId: windowIdFor(event.sender),
        viewEpoch: payload.viewEpoch,
        visibilityRevision: payload.visibilityRevision,
        factors: payload.factors,
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.TERMINAL_VIEW_BOUNDS, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      assertUint(payload.viewEpoch, 'viewEpoch')
      assertUint(payload.visibilityRevision, 'visibilityRevision')
      return viewManager.submitBounds({
        windowId: windowIdFor(event.sender),
        viewEpoch: payload.viewEpoch,
        visibilityRevision: payload.visibilityRevision,
        bounds: payload.bounds,
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.TERMINAL_VIEW_FOCUS, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      assertUint(payload.viewEpoch, 'viewEpoch')
      return viewManager.focusView({
        windowId: windowIdFor(event.sender),
        viewEpoch: payload.viewEpoch,
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.TERMINAL_VIEW_NEW, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      return viewManager.requestNewTerminal({
        windowId: windowIdFor(event.sender),
        requestId: validateRequestId(payload.requestId),
        workspaceKey: validateWorkspaceKey(payload.workspaceKey),
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.TERMINAL_VIEW_SELECT, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      const viewId = viewIdForWindow(windowIdFor(event.sender))
      return broker.selectTerminal({ viewId, terminalId: payload.terminalId })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.TERMINAL_VIEW_KILL_ACTIVE, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      const viewId = viewIdForWindow(windowIdFor(event.sender))
      return broker.killActive({
        viewId,
        // E 线：kill 只对当前项目生效（renderer 报当前 workspaceKey；缺省
        // 保持旧行为——e2e 裸调用、无项目上下文时杀当前 active）
        workspaceKey: payload.workspaceKey == null ? undefined : validateWorkspaceKey(payload.workspaceKey),
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  // E 线（每项目独立终端）：切到某项目 → 恢复其会话/自动建首个。走
  // viewManager.activateWorkspace（视图加载中排队，ready 后兑现）。
  ipcMain.handle(CORE_CHANNELS.TERMINAL_VIEW_ACTIVATE_WORKSPACE, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      return viewManager.activateWorkspace({
        windowId: windowIdFor(event.sender),
        workspaceKey: validateWorkspaceKey(payload.workspaceKey),
        autoCreate: payload.autoCreate !== false,
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  // E 线（项目关闭回收）：杀掉并移除该项目在本窗口的全部终端，释放上限。
  ipcMain.handle(CORE_CHANNELS.TERMINAL_VIEW_REAP_WORKSPACE, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      const viewId = viewIdForWindow(windowIdFor(event.sender))
      return broker.reapWorkspace({ viewId, workspaceKey: validateWorkspaceKey(payload.workspaceKey) })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  // T5：主题不绑 viewEpoch——per-window 缓存跨 view 重建存活（viewManager
  // 在 markReady 重放），renderer 无需等 ready 即可设置
  ipcMain.handle(CORE_CHANNELS.TERMINAL_SET_THEME, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      const sanitized = sanitizeTerminalTheme(payload.theme)
      if (!sanitized.ok) {
        throw new TerminalProtocolError(sanitized.reason, 'invalid terminal theme payload')
      }
      return viewManager.setTheme({ windowId: windowIdFor(event.sender), theme: sanitized.theme })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  // ---- 数据面（terminal view，sender 必须是已注册视图） ----

  ipcMain.on(CORE_CHANNELS.TERMINAL_VIEW_READY, event => {
    try {
      viewManager.markReady(event.sender.id)
    } catch (err) {
      logger({ kind: 'terminal-ipc-error', channel: CORE_CHANNELS.TERMINAL_VIEW_READY, message: String(err && err.message || err) })
    }
  })

  ipcMain.handle(CORE_CHANNELS.TERMINAL_CREATE, (event, payload = {}) => {
    try {
      const viewId = viewManager.viewIdForSender(event.sender.id)
      if (!viewId) throw new TerminalProtocolError('unknown-view', 'sender is not a registered terminal view')
      return broker.handleViewCreate({
        viewId,
        requestId: payload.requestId,
        cwdToken: payload.cwdToken,
        cols: payload.cols,
        rows: payload.rows,
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  function dataPlane(channel, handler) {
    ipcMain.on(channel, (event, payload = {}) => {
      try {
        const viewId = viewManager.viewIdForSender(event.sender.id)
        if (!viewId) return // 非注册视图：静默丢弃（设计 6.4：不回应 = 不泄露存在性）
        handler(viewId, payload)
      } catch (err) {
        logger({ kind: 'terminal-ipc-error', channel, code: err && err.code, message: String(err && err.message || err) })
      }
    })
  }

  dataPlane(CORE_CHANNELS.TERMINAL_ATTACH, (viewId, payload) => {
    broker.handleViewAttach({ viewId, terminalId: payload.terminalId, lastSeq: payload.lastSeq })
  })
  dataPlane(CORE_CHANNELS.TERMINAL_WRITE, (viewId, payload) => {
    broker.handleViewWrite({ viewId, terminalId: payload.terminalId, data: payload.data })
  })
  dataPlane(CORE_CHANNELS.TERMINAL_RESIZE, (viewId, payload) => {
    broker.handleViewResize({ viewId, terminalId: payload.terminalId, cols: payload.cols, rows: payload.rows })
  })
  dataPlane(CORE_CHANNELS.TERMINAL_KILL, (viewId, payload) => {
    broker.handleViewKill({ viewId, terminalId: payload.terminalId })
  })

  // T5d：终端 web-link 外链打开（Ctrl/Cmd+点击）。URL 完全来自 PTY 输出
  // （不可信），sanitizeExternalUrl 只放行 http/https；shell.openExternal
  // 由 main.js 注入，本模块不 require electron（边界红线）。
  ipcMain.on(CORE_CHANNELS.TERMINAL_OPEN_EXTERNAL, (event, payload = {}) => {
    try {
      const viewId = viewManager.viewIdForSender(event.sender.id)
      if (!viewId) return // 非注册视图：静默丢弃
      const url = sanitizeExternalUrl(payload && payload.url)
      if (!url.ok) return
      if (typeof openExternal === 'function') openExternal(url.url)
    } catch {
      // 竞态忽略
    }
  })

  // 验收反馈（2026-08-02）：终端 web-link → app 内浏览器预览模块。同一
  // sanitizeExternalUrl 校验面（只放行 http/https）；openInApp(url, windowId)
  // 由 main.js 注入，向终端所属 windowId 的 workbench renderer 发 OPEN_PREVIEW。
  ipcMain.on(CORE_CHANNELS.TERMINAL_OPEN_IN_APP, (event, payload = {}) => {
    try {
      const viewId = viewManager.viewIdForSender(event.sender.id)
      if (!viewId) return // 非注册视图：静默丢弃
      const url = sanitizeExternalUrl(payload && payload.url)
      if (!url.ok) return
      const windowId = typeof viewManager.windowIdForSender === 'function'
        ? viewManager.windowIdForSender(event.sender.id)
        : null
      if (!windowId) return
      if (typeof openInApp === 'function') openInApp(url.url, windowId)
    } catch {
      // 竞态忽略
    }
  })

  return { status: 'registered' }
}

module.exports = { registerTerminalIpc }
