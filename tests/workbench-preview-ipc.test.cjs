'use strict'

/**
 * previewIpc 闸门契约（计划 5.4）：
 * - 控制面只收已注册 role（main-workbench/standalone-agent）的 sender，
 *   windowId 由 sender 推导，renderer 无法伪造；
 * - tabId 是 main 签发的引用，renderer 只可引用不可伪造身份；
 * - schema 校验拒绝坏 viewEpoch/visibilityRevision/tabId；
 * - 预览 view 无数据面通道（页面状态经 webContents 事件采集）。
 */

const assert = require('node:assert/strict')
const test = require('node:test')

const { registerPreviewIpc } = require('../electron/browser-preview/previewIpc')
const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels')

function createFakeIpcMain() {
  const handlers = new Map()
  return {
    handlers,
    handle(channel, fn) { handlers.set(channel, fn) },
    invoke(channel, event, payload) { return handlers.get(channel)(event, payload) },
  }
}

function createHarness({ role = 'main-workbench' } = {}) {
  const ipcMain = createFakeIpcMain()
  const managerCalls = []
  const viewManager = {
    openTab: input => { managerCalls.push(['openTab', input]); return { status: 'created', tabId: 'preview-1', viewEpoch: 1 } },
    navigate: input => { managerCalls.push(['navigate', input]); return { status: 'applied', tabId: input.tabId, url: 'http://x.test/' } },
    goBack: input => { managerCalls.push(['goBack', input]); return { status: 'applied', tabId: input.tabId } },
    goForward: input => { managerCalls.push(['goForward', input]); return { status: 'noop', tabId: input.tabId } },
    reload: input => { managerCalls.push(['reload', input]); return { status: 'applied', tabId: input.tabId } },
    stop: input => { managerCalls.push(['stop', input]); return { status: 'applied', tabId: input.tabId } },
    setDevTools: input => { managerCalls.push(['setDevTools', input]); return { status: 'opened', tabId: input.tabId } },
    closeTab: input => { managerCalls.push(['closeTab', input]); return { status: 'closed', tabId: input.tabId } },
    submitVisibility: input => { managerCalls.push(['submitVisibility', input]); return { applied: true, visible: true } },
    submitBounds: input => { managerCalls.push(['submitBounds', input]); return { applied: true, visible: true } },
    focusTab: input => { managerCalls.push(['focusTab', input]); return { applied: true } },
    getState: windowId => { managerCalls.push(['getState', windowId]); return { tabs: [], activeTabId: null } },
  }
  const roles = { getRoleForSender: () => role }
  registerPreviewIpc({
    ipcMain,
    viewManager,
    roles,
    controlRoles: ['main-workbench', 'standalone-agent'],
    resolveWindow: sender => (sender.id === 1 ? { contentView: {} } : null),
  })
  return { ipcMain, managerCalls }
}

const CONTROL_SENDER = { id: 1 }

test('控制面：未注册 role 的 sender 被拒（role 错误，不执行任何动作）', () => {
  const h = createHarness({ role: null })
  const result = h.ipcMain.invoke(CORE_CHANNELS.PREVIEW_VIEW_OPEN, { sender: CONTROL_SENDER }, { url: 'http://a.test/' })
  assert.equal(result.status, 'error')
  assert.equal(result.code, 'role')
  assert.equal(h.managerCalls.length, 0)

  for (const channel of [
    CORE_CHANNELS.PREVIEW_VIEW_NAVIGATE,
    CORE_CHANNELS.PREVIEW_VIEW_BACK,
    CORE_CHANNELS.PREVIEW_VIEW_FORWARD,
    CORE_CHANNELS.PREVIEW_VIEW_RELOAD,
    CORE_CHANNELS.PREVIEW_VIEW_STOP,
    CORE_CHANNELS.PREVIEW_VIEW_CLOSE_TAB,
    CORE_CHANNELS.PREVIEW_VIEW_DEVTOOLS,
    CORE_CHANNELS.PREVIEW_VIEW_VISIBILITY,
    CORE_CHANNELS.PREVIEW_VIEW_BOUNDS,
    CORE_CHANNELS.PREVIEW_VIEW_FOCUS,
    CORE_CHANNELS.PREVIEW_VIEW_STATE,
  ]) {
    const r = h.ipcMain.invoke(channel, { sender: CONTROL_SENDER }, {})
    assert.equal(r.code, 'role', channel)
  }
  assert.equal(h.managerCalls.length, 0)
})

test('控制面：windowId 从 sender 推导，renderer 传入的伪造字段无效', () => {
  const h = createHarness()
  h.ipcMain.invoke(CORE_CHANNELS.PREVIEW_VIEW_OPEN, { sender: CONTROL_SENDER }, { windowId: 'win-evil', url: 'http://a.test/' })
  assert.deepEqual(h.managerCalls[0], ['openTab', { windowId: 'win-1', window: { contentView: {} }, url: 'http://a.test/', requestId: undefined }])
})

test('standalone-agent role 同样放行；窗口缺失 → window-missing', () => {
  const h = createHarness({ role: 'standalone-agent' })
  const ok = h.ipcMain.invoke(CORE_CHANNELS.PREVIEW_VIEW_OPEN, { sender: CONTROL_SENDER }, { url: 'http://a.test/' })
  assert.equal(ok.status, 'created')
  // sender 无法解析到窗口 → window-missing
  const missing = h.ipcMain.invoke(CORE_CHANNELS.PREVIEW_VIEW_OPEN, { sender: { id: 999 } }, { url: 'http://a.test/' })
  assert.equal(missing.code, 'window-missing')
})

test('schema：坏 viewEpoch/visibilityRevision/tabId 拒绝', () => {
  const h = createHarness()
  const badEpoch = h.ipcMain.invoke(CORE_CHANNELS.PREVIEW_VIEW_VISIBILITY, { sender: CONTROL_SENDER }, { tabId: 'preview-1', viewEpoch: -1, visibilityRevision: 1, factors: {} })
  assert.equal(badEpoch.code, 'schema')
  const badRev = h.ipcMain.invoke(CORE_CHANNELS.PREVIEW_VIEW_BOUNDS, { sender: CONTROL_SENDER }, { tabId: 'preview-1', viewEpoch: 1, visibilityRevision: '1', bounds: {} })
  assert.equal(badRev.code, 'schema')
  const badTab = h.ipcMain.invoke(CORE_CHANNELS.PREVIEW_VIEW_BACK, { sender: CONTROL_SENDER }, { tabId: '' })
  assert.equal(badTab.code, 'schema')
  const nulTab = h.ipcMain.invoke(CORE_CHANNELS.PREVIEW_VIEW_CLOSE_TAB, { sender: CONTROL_SENDER }, { tabId: 'preview-1\0x' })
  assert.equal(nulTab.code, 'schema')
  assert.equal(h.managerCalls.length, 0)
})

test('控制面：URL 载荷原样传 manager（main 侧归一化/鉴权在 manager 内完成）', () => {
  const h = createHarness()
  h.ipcMain.invoke(CORE_CHANNELS.PREVIEW_VIEW_NAVIGATE, { sender: CONTROL_SENDER }, { tabId: 'preview-1', url: 'localhost:5173' })
  assert.deepEqual(h.managerCalls[0], ['navigate', { windowId: 'win-1', tabId: 'preview-1', url: 'localhost:5173' }])
  // getState 无载荷
  h.ipcMain.invoke(CORE_CHANNELS.PREVIEW_VIEW_STATE, { sender: CONTROL_SENDER })
  assert.deepEqual(h.managerCalls[1], ['getState', 'win-1'])
})

test('控制面：全部通道都注册在 CORE_CHANNELS 注册表中（无未注册新通道）', () => {
  // ipc-channel-registry 已覆盖，这里做快速冒烟：每个通道都有 handler
  const h = createHarness()
  for (const channel of [
    CORE_CHANNELS.PREVIEW_VIEW_OPEN,
    CORE_CHANNELS.PREVIEW_VIEW_NAVIGATE,
    CORE_CHANNELS.PREVIEW_VIEW_BACK,
    CORE_CHANNELS.PREVIEW_VIEW_FORWARD,
    CORE_CHANNELS.PREVIEW_VIEW_RELOAD,
    CORE_CHANNELS.PREVIEW_VIEW_STOP,
    CORE_CHANNELS.PREVIEW_VIEW_CLOSE_TAB,
    CORE_CHANNELS.PREVIEW_VIEW_DEVTOOLS,
    CORE_CHANNELS.PREVIEW_VIEW_VISIBILITY,
    CORE_CHANNELS.PREVIEW_VIEW_BOUNDS,
    CORE_CHANNELS.PREVIEW_VIEW_FOCUS,
    CORE_CHANNELS.PREVIEW_VIEW_STATE,
  ]) {
    assert.ok(h.ipcMain.handlers.has(channel), `missing handler for ${channel}`)
  }
  // 预览 view 无数据面通道：P2 页面不暴露桥
  assert.equal(h.ipcMain.handlers.has('preview-view-ready'), false)
})
