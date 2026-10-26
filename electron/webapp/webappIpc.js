'use strict'

/**
 * webappIpc —— 受管应用视图 IPC 的唯一注册点与 sender 校验闸门。
 *
 * 与 previewIpc 同一模式：只有控制面，sender 必须是注册 role；
 * windowId 从 sender 推导（win-<webContents.id>），renderer 无法伪造
 * 他窗口身份；workspaceId 由布局 itemId（webapp:<id>）派生且经
 * viewManager 的策略归一化二次校验。
 *
 * 纯逻辑：ipcMain/roles/resolveWindow 全部注入，node:test 可直接驱动。
 * 受管 view 无数据面通道（不加 preload）。
 */

const { CORE_CHANNELS } = require('../../packages/agent/shared/ipcChannels')

const MAX_WORKSPACE_ID_CHARS = 64

function windowIdFor(sender) {
  return `win-${sender.id}`
}

function toErrorPayload(err) {
  return { status: 'error', code: err && err.code || 'internal', message: String(err && err.message || err).slice(0, 256) }
}

function assertWorkspaceId(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_WORKSPACE_ID_CHARS || value.includes('\0')) {
    const error = new Error('workspaceId must be a bounded string')
    error.code = 'schema'
    throw error
  }
  return value
}

function assertUint(value, name) {
  if (!Number.isInteger(value) || value < 0) {
    const error = new Error(`${name} must be a non-negative integer`)
    error.code = 'schema'
    throw error
  }
  return value
}

function registerWebappIpc({ ipcMain, viewManager, roles, controlRoles, resolveWindow, logger = () => {} } = {}) {
  if (!ipcMain) throw new Error('webapp ipc requires ipcMain')
  if (!viewManager) throw new Error('webapp ipc requires a view manager')
  if (!roles) throw new Error('webapp ipc requires a window role registry')
  if (typeof resolveWindow !== 'function') throw new Error('webapp ipc requires resolveWindow')
  const allowedControlRoles = new Set(controlRoles || [])
  if (allowedControlRoles.size === 0) throw new Error('webapp ipc requires controlRoles')

  function assertControlSender(sender) {
    const role = roles.getRoleForSender(sender)
    if (!role || !allowedControlRoles.has(role)) {
      const error = new Error('sender is not a registered workbench window')
      error.code = 'role'
      throw error
    }
    return role
  }

  function hostWindow(sender) {
    const window = resolveWindow(sender)
    if (!window) {
      const error = new Error('host window not found')
      error.code = 'window-missing'
      throw error
    }
    return window
  }

  ipcMain.handle(CORE_CHANNELS.WEBAPP_VIEW_OPEN, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      return viewManager.openWorkspace({
        windowId: windowIdFor(event.sender),
        window: hostWindow(event.sender),
        manifest: payload.manifest,
        requestId: payload.requestId,
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.WEBAPP_VIEW_NAVIGATE, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      return viewManager.navigate({
        windowId: windowIdFor(event.sender),
        workspaceId: assertWorkspaceId(payload.workspaceId),
        url: payload.url,
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  for (const [channel, method] of [
    [CORE_CHANNELS.WEBAPP_VIEW_BACK, 'goBack'],
    [CORE_CHANNELS.WEBAPP_VIEW_FORWARD, 'goForward'],
    [CORE_CHANNELS.WEBAPP_VIEW_RELOAD, 'reload'],
    [CORE_CHANNELS.WEBAPP_VIEW_STOP, 'stop'],
    [CORE_CHANNELS.WEBAPP_VIEW_CLOSE, 'closeWorkspace'],
  ]) {
    ipcMain.handle(channel, (event, payload = {}) => {
      try {
        assertControlSender(event.sender)
        return viewManager[method]({
          windowId: windowIdFor(event.sender),
          workspaceId: assertWorkspaceId(payload.workspaceId),
        })
      } catch (err) {
        return toErrorPayload(err)
      }
    })
  }

  ipcMain.handle(CORE_CHANNELS.WEBAPP_VIEW_DEVTOOLS, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      return viewManager.setDevTools({
        windowId: windowIdFor(event.sender),
        workspaceId: assertWorkspaceId(payload.workspaceId),
        open: payload.open === true,
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.WEBAPP_VIEW_VISIBILITY, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      assertUint(payload.viewEpoch, 'viewEpoch')
      assertUint(payload.visibilityRevision, 'visibilityRevision')
      return viewManager.submitVisibility({
        windowId: windowIdFor(event.sender),
        workspaceId: assertWorkspaceId(payload.workspaceId),
        viewEpoch: payload.viewEpoch,
        visibilityRevision: payload.visibilityRevision,
        factors: payload.factors,
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.WEBAPP_VIEW_BOUNDS, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      assertUint(payload.viewEpoch, 'viewEpoch')
      assertUint(payload.visibilityRevision, 'visibilityRevision')
      return viewManager.submitBounds({
        windowId: windowIdFor(event.sender),
        workspaceId: assertWorkspaceId(payload.workspaceId),
        viewEpoch: payload.viewEpoch,
        visibilityRevision: payload.visibilityRevision,
        bounds: payload.bounds,
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.WEBAPP_VIEW_FOCUS, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      assertUint(payload.viewEpoch, 'viewEpoch')
      return viewManager.focusWorkspace({
        windowId: windowIdFor(event.sender),
        workspaceId: assertWorkspaceId(payload.workspaceId),
        viewEpoch: payload.viewEpoch,
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.WEBAPP_VIEW_STATE, (event) => {
    try {
      assertControlSender(event.sender)
      return viewManager.getState(windowIdFor(event.sender))
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  return { status: 'registered' }
}

module.exports = { registerWebappIpc }
