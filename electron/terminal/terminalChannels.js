'use strict'

/**
 * 终端 wire channel 表（沙箱 preload 可 require 的本目录副本）。
 *
 * 沙箱化 preload 只能 require('electron') 与本目录相对模块，无法跨目录
 * 引用 packages/agent/shared/ipcChannels.js——因此这里保留一份纯常量
 * 镜像。与 CORE_CHANNELS 的一致性由
 * tests/terminal-channels-parity.test.cjs 锁定：改任一侧不改另一侧，
 * 契约测试直接失败。
 */

const TERMINAL_CHANNELS = Object.freeze({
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
  // 主题面（T5）：renderer -> main 控制面设置 / main -> view 单播应用
  TERMINAL_SET_THEME: 'terminal-set-theme',
  TERMINAL_VIEW_THEME: 'terminal-view-theme',
  // 外链面（T5d）：terminal view -> main，Ctrl/Cmd+点击 web-link 打开
  TERMINAL_OPEN_EXTERNAL: 'terminal-open-external',
  // 验收反馈（2026-08-02）：terminal view -> main，Ctrl/Cmd+点击 web-link
  // → app 内浏览器预览模块（localhost/dev server 主场景）
  TERMINAL_OPEN_IN_APP: 'terminal-open-in-app',
})

module.exports = { TERMINAL_CHANNELS }
