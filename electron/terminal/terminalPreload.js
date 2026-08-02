'use strict'

/**
 * 终端视图（沙箱化 WebContentsView）的 preload——最小桥。
 *
 * 沙箱 preload 的 require 能力仅限 electron 模块本身（Electron 36
 * 实测：相对模块一律 module not found），因此 channel 常量全部内联，
 * 与 main/renderer 侧的一致性由 parity 契约测试逐条锁定。
 *
 * 红线（设计 6.4）：本桥只暴露 terminalBridge，不暴露任何文件系统、
 * shell、settings 能力；数据面（输入/输出字节）只走这里，
 * 绝不经过主 renderer。
 */

const { contextBridge, ipcRenderer } = require('electron')

// 沙箱 preload 的 require 只支持 'electron'（Electron 36 实测：相对模块
// 一律 module not found）——channel 常量必须内联。与
// electron/terminal/terminalChannels.js 镜像的一致性由
// tests/terminal-channels-parity.test.cjs 逐条锁定，改任一侧不改另一侧
// 契约测试直接失败。
const CORE_CHANNELS = Object.freeze({
  // 控制面（workbench renderer -> main，invoke）
  TERMINAL_VIEW_ENSURE: 'terminal-view-ensure',
  TERMINAL_VIEW_VISIBILITY: 'terminal-view-visibility',
  TERMINAL_VIEW_BOUNDS: 'terminal-view-bounds',
  TERMINAL_VIEW_FOCUS: 'terminal-view-focus',
  TERMINAL_VIEW_NEW: 'terminal-view-new',
  TERMINAL_VIEW_SELECT: 'terminal-view-select',
  TERMINAL_VIEW_KILL_ACTIVE: 'terminal-view-kill-active',
  TERMINAL_VIEW_ACTIVATE_WORKSPACE: 'terminal-view-activate-workspace',
  TERMINAL_VIEW_REAP_WORKSPACE: 'terminal-view-reap-workspace',
  // 投影（main -> workbench renderer）
  TERMINAL_VIEW_STATE: 'terminal-view-state',
  TERMINAL_VIEW_ERROR: 'terminal-view-error',
  // 数据面（terminal view -> main）
  TERMINAL_VIEW_READY: 'terminal-view-ready',
  TERMINAL_CREATE: 'terminal-create',
  TERMINAL_ATTACH: 'terminal-attach',
  TERMINAL_WRITE: 'terminal-write',
  TERMINAL_RESIZE: 'terminal-resize',
  TERMINAL_KILL: 'terminal-kill',
  // 事件面（main -> terminal view，单播）
  TERMINAL_CREATE_GRANT: 'terminal-create-grant',
  TERMINAL_ACTIVATE: 'terminal-activate',
  TERMINAL_DATA: 'terminal-data',
  TERMINAL_EXIT: 'terminal-exit',
  TERMINAL_HOST_CRASHED: 'terminal-host-crashed',
  // 主题面（T5）：TERMINAL_SET_THEME 是主 renderer 控制面 invoke，
  // 本页只收 main 单播的 TERMINAL_VIEW_THEME
  TERMINAL_SET_THEME: 'terminal-set-theme',
  TERMINAL_VIEW_THEME: 'terminal-view-theme',
  // 外链面（T5d）：view -> main，main 校验协议后 shell.openExternal
  TERMINAL_OPEN_EXTERNAL: 'terminal-open-external',
  // 验收反馈（2026-08-02）：view -> main，web-link → app 内浏览器预览模块
  TERMINAL_OPEN_IN_APP: 'terminal-open-in-app',
})

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

contextBridge.exposeInMainWorld('terminalBridge', {
  // 生命周期
  ready: () => ipcRenderer.send(CORE_CHANNELS.TERMINAL_VIEW_READY),

  // 数据面（view -> main -> host）
  create: payload => ipcRenderer.invoke(CORE_CHANNELS.TERMINAL_CREATE, payload),
  attach: payload => ipcRenderer.send(CORE_CHANNELS.TERMINAL_ATTACH, payload),
  write: payload => ipcRenderer.send(CORE_CHANNELS.TERMINAL_WRITE, payload),
  resize: payload => ipcRenderer.send(CORE_CHANNELS.TERMINAL_RESIZE, payload),
  kill: payload => ipcRenderer.send(CORE_CHANNELS.TERMINAL_KILL, payload),

  // 外链面（T5d）：仅 { url }；main 侧 sanitizeExternalUrl 校验后才打开
  openExternal: payload => ipcRenderer.send(CORE_CHANNELS.TERMINAL_OPEN_EXTERNAL, payload),
  // 验收反馈（2026-08-02）：web-link → app 内浏览器（仅 { url }；main 侧
  // sanitizeExternalUrl 校验后路由到宿主窗口的 workbench 浏览器模块）
  openInApp: payload => ipcRenderer.send(CORE_CHANNELS.TERMINAL_OPEN_IN_APP, payload),

  // 事件面（main -> view，单播）
  onCreateGrant: callback => subscribe(CORE_CHANNELS.TERMINAL_CREATE_GRANT, callback),
  onActivate: callback => subscribe(CORE_CHANNELS.TERMINAL_ACTIVATE, callback),
  onData: callback => subscribe(CORE_CHANNELS.TERMINAL_DATA, callback),
  onExit: callback => subscribe(CORE_CHANNELS.TERMINAL_EXIT, callback),
  onHostCrashed: callback => subscribe(CORE_CHANNELS.TERMINAL_HOST_CRASHED, callback),
  onTheme: callback => subscribe(CORE_CHANNELS.TERMINAL_VIEW_THEME, callback),
})
