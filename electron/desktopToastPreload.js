'use strict'

/**
 * 桌面右下角自绘悬浮通知窗口专用沙箱 preload。
 *
 * Electron 36 沙箱 preload 仅支持 require('electron')，因此内联所需通道常量；
 * 与 packages/agent/shared/ipcChannels.js CORE_CHANNELS 逐项对齐并由单测守卫。
 */

const { contextBridge, ipcRenderer } = require('electron')

const CORE_CHANNELS = Object.freeze({
  DESKTOP_TOAST_ACTION: 'desktop-toast-action',
  DESKTOP_TOAST_PUSH: 'desktop-toast-push',
  DESKTOP_TOAST_THEME: 'desktop-toast-theme',
})

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

contextBridge.exposeInMainWorld('toastBridge', {
  ready: () => ipcRenderer.send(CORE_CHANNELS.DESKTOP_TOAST_ACTION, { action: 'ready' }),
  clickCard: (id) => ipcRenderer.send(CORE_CHANNELS.DESKTOP_TOAST_ACTION, { action: 'click', id: String(id || '') }),
  dismissCard: (id) => ipcRenderer.send(CORE_CHANNELS.DESKTOP_TOAST_ACTION, { action: 'dismiss', id: String(id || '') }),
  reportHeight: (height, visibleCount) => ipcRenderer.send(CORE_CHANNELS.DESKTOP_TOAST_ACTION, {
    action: 'resize',
    height: Number(height) || 0,
    visibleCount: Number(visibleCount) || 0,
  }),
  onPush: (callback) => subscribe(CORE_CHANNELS.DESKTOP_TOAST_PUSH, callback),
  onTheme: (callback) => subscribe(CORE_CHANNELS.DESKTOP_TOAST_THEME, callback),
})
