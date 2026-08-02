'use strict'

/**
 * previewIpc（计划 5.4）：浏览器预览 IPC 的唯一注册点与 sender 校验闸门。
 *
 * 只有控制面：workbench renderer ↔ main。sender 必须已是注册 role
 * （MAIN_WORKBENCH / STANDALONE_AGENT）；windowId 一律从 sender 推导
 * （win-<webContents.id>），renderer 无法伪造他窗口身份。tabId 由 main
 * 在 openTab 时签发，renderer 只引用。
 *
 * 纯逻辑：ipcMain/roles/resolveWindow 全部注入，node:test 可直接驱动。
 * 预览 view 无数据面通道——页面状态经 webContents 事件在 main 侧采集
 * （见 previewViewManager），页面不暴露任何桥。
 */

const { CORE_CHANNELS } = require('../../packages/agent/shared/ipcChannels')

const MAX_TAB_ID_CHARS = 128

function windowIdFor(sender) {
  return `win-${sender.id}`
}

function toErrorPayload(err) {
  return { status: 'error', code: err && err.code || 'internal', message: String(err && err.message || err).slice(0, 256) }
}

function assertBoundedString(value, name, max = MAX_TAB_ID_CHARS) {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || value.includes('\0')) {
    const error = new Error(`${name} must be a bounded string`)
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

function registerPreviewIpc({ ipcMain, viewManager, roles, controlRoles, resolveWindow, logger = () => {} } = {}) {
  if (!ipcMain) throw new Error('preview ipc requires ipcMain')
  if (!viewManager) throw new Error('preview ipc requires a view manager')
  if (!roles) throw new Error('preview ipc requires a window role registry')
  if (typeof resolveWindow !== 'function') throw new Error('preview ipc requires resolveWindow')
  const allowedControlRoles = new Set(controlRoles || [])
  if (allowedControlRoles.size === 0) throw new Error('preview ipc requires controlRoles')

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

  // ---- 控制面（invoke：workbench renderer） ----

  ipcMain.handle(CORE_CHANNELS.PREVIEW_VIEW_OPEN, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      return viewManager.openTab({
        windowId: windowIdFor(event.sender),
        window: hostWindow(event.sender),
        url: payload.url,
        requestId: payload.requestId,
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.PREVIEW_VIEW_NAVIGATE, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      return viewManager.navigate({
        windowId: windowIdFor(event.sender),
        tabId: assertBoundedString(payload.tabId, 'tabId'),
        url: payload.url,
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.PREVIEW_VIEW_BACK, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      return viewManager.goBack({ windowId: windowIdFor(event.sender), tabId: assertBoundedString(payload.tabId, 'tabId') })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.PREVIEW_VIEW_FORWARD, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      return viewManager.goForward({ windowId: windowIdFor(event.sender), tabId: assertBoundedString(payload.tabId, 'tabId') })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.PREVIEW_VIEW_RELOAD, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      return viewManager.reload({ windowId: windowIdFor(event.sender), tabId: assertBoundedString(payload.tabId, 'tabId') })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.PREVIEW_VIEW_STOP, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      return viewManager.stop({ windowId: windowIdFor(event.sender), tabId: assertBoundedString(payload.tabId, 'tabId') })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.PREVIEW_VIEW_CLOSE_TAB, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      return viewManager.closeTab({ windowId: windowIdFor(event.sender), tabId: assertBoundedString(payload.tabId, 'tabId') })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.PREVIEW_VIEW_DEVTOOLS, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      return viewManager.setDevTools({
        windowId: windowIdFor(event.sender),
        tabId: assertBoundedString(payload.tabId, 'tabId'),
        open: payload.open === true,
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.PREVIEW_VIEW_VISIBILITY, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      assertUint(payload.viewEpoch, 'viewEpoch')
      assertUint(payload.visibilityRevision, 'visibilityRevision')
      return viewManager.submitVisibility({
        windowId: windowIdFor(event.sender),
        tabId: assertBoundedString(payload.tabId, 'tabId'),
        viewEpoch: payload.viewEpoch,
        visibilityRevision: payload.visibilityRevision,
        factors: payload.factors,
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.PREVIEW_VIEW_BOUNDS, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      assertUint(payload.viewEpoch, 'viewEpoch')
      assertUint(payload.visibilityRevision, 'visibilityRevision')
      return viewManager.submitBounds({
        windowId: windowIdFor(event.sender),
        tabId: assertBoundedString(payload.tabId, 'tabId'),
        viewEpoch: payload.viewEpoch,
        visibilityRevision: payload.visibilityRevision,
        bounds: payload.bounds,
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.PREVIEW_VIEW_FOCUS, (event, payload = {}) => {
    try {
      assertControlSender(event.sender)
      assertUint(payload.viewEpoch, 'viewEpoch')
      return viewManager.focusTab({
        windowId: windowIdFor(event.sender),
        tabId: assertBoundedString(payload.tabId, 'tabId'),
        viewEpoch: payload.viewEpoch,
      })
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  ipcMain.handle(CORE_CHANNELS.PREVIEW_VIEW_STATE, (event) => {
    try {
      assertControlSender(event.sender)
      return viewManager.getState(windowIdFor(event.sender))
    } catch (err) {
      return toErrorPayload(err)
    }
  })

  return { status: 'registered' }
}

module.exports = { registerPreviewIpc }
