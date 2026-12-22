'use strict'

/**
 * Electron 主进程自绘桌面右下角悬浮通知窗口管理器（desktopToastWindow）。
 *
 * 核心保障：
 * 1. 懒创建（Lazy Creation）：应用启动时绝不预创建第二个 BrowserWindow，仅在第一条通知
 *    真正需要弹出时按需创建，确保 E2E 单窗口查找与首屏启动零影响。
 * 2. 绝不抢焦点：focusable: false + alwaysOnTop('pop-up-menu') + showInactive()，
 *    无阴影黑框伪影（transparent + hasShadow: false + thickFrame: false）。
 * 3. 空闲 0 CPU：队列清空后立即 hide()，前端 rAF 同步停止；主窗口 closed / before-quit
 *    时同步 destroy()，绝不阻塞应用退出。
 * 4. 精确幂等去重：按 eventKey 去重（防同一轮重复弹两次），不同 chatKey / requestId
 *    并发完成绝不误吞；最多叠放 3 张卡片。
 * 5. 安全防 XSS：禁用 nodeIntegration + 开启 sandbox/contextIsolation + 严格清洗文本。
 */

const path = require('path')
const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels')

const TOAST_WINDOW_WIDTH = 388 // 364px 卡片 + 左右各 12px 阴影透明留白
const TOAST_SHADOW_GUTTER = 12 // HTML 内边距留给圆角阴影
const TOAST_EDGE_MARGIN = 16   // 卡片视觉边缘距屏幕 workArea 右/底 16px
const TOAST_SINGLE_EST_HEIGHT = 126
const TOAST_MAX_HEIGHT = 460
const MAX_VISIBLE_TOASTS = 3
const EVENT_DEDUPE_TTL_MS = 2500
const MAX_DEDUPE_ENTRIES = 64

const VALID_THEMES = new Set(['dark', 'blue', 'brown', 'light'])

const DEFAULT_DURATIONS = Object.freeze({
  done: 5500,
  ask: 10000,
  error: 7000,
})

function escapeToastText(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function cleanPlainText(raw, maxLen = 140) {
  const normalized = String(raw ?? '')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!normalized) return ''
  return normalized.length > maxLen ? `${normalized.slice(0, maxLen - 1)}…` : normalized
}

function resolveTone(kind = 'done') {
  const k = String(kind || 'done').toLowerCase()
  if (k === 'ask' || k === 'permission' || k === 'question' || k === 'plan') return 'ask'
  if (k === 'error' || k === 'failed' || k === 'interrupted') return 'error'
  return 'done'
}

function sanitizeToastPayload(raw = {}, { fallbackTheme = 'dark', id = '' } = {}) {
  const tone = resolveTone(raw.kind || raw.tone)
  const theme = VALID_THEMES.has(raw.theme) ? raw.theme : (VALID_THEMES.has(fallbackTheme) ? fallbackTheme : 'dark')
  const rawDuration = Number(raw.durationMs)
  const durationMs = Number.isFinite(rawDuration) && rawDuration >= 1500
    ? Math.min(30000, Math.round(rawDuration))
    : DEFAULT_DURATIONS[tone]
  const agentColor = /^#[0-9a-fA-F]{3,8}$/.test(String(raw.agentColor || '')) ? String(raw.agentColor) : ''

  return {
    id: cleanPlainText(id || raw.id, 80),
    kind: cleanPlainText(raw.kind || tone, 24),
    tone,
    theme,
    durationMs,
    agentKey: cleanPlainText(raw.agentKey, 40),
    agentTitle: cleanPlainText(raw.agentTitle || 'MindCraft', 48),
    agentColor,
    projectName: cleanPlainText(raw.projectName, 64),
    sessionTitle: cleanPlainText(raw.sessionTitle, 80),
    statusLabel: cleanPlainText(raw.statusLabel, 40),
    summaryText: cleanPlainText(raw.summaryText || raw.bodyText, 120),
    eventKey: cleanPlainText(raw.eventKey, 180),
    isPreview: Boolean(raw.isPreview),
    jump: {
      agentKey: cleanPlainText(raw.agentKey, 40),
      projectId: cleanPlainText(raw.projectId, 120),
      cwd: cleanPlainText(raw.cwd, 520),
      chatId: cleanPlainText(raw.chatId, 120),
      chatKey: cleanPlainText(raw.chatKey, 160),
    },
  }
}

/**
 * 计算右下角悬浮窗坐标（扣除卡片周围 12px 阴影留白，使卡片视觉边缘精确距 workArea 右/底 16px）。
 */
function computeToastWindowBounds(workArea, contentHeight) {
  const area = workArea && typeof workArea === 'object'
    ? workArea
    : { x: 0, y: 0, width: 1920, height: 1040 }
  const height = Math.max(88, Math.min(TOAST_MAX_HEIGHT, Math.ceil(Number(contentHeight) || TOAST_SINGLE_EST_HEIGHT)))
  const width = TOAST_WINDOW_WIDTH
  const visualOffset = Math.max(0, TOAST_EDGE_MARGIN - TOAST_SHADOW_GUTTER)
  const x = Math.round(area.x + area.width - width - visualOffset)
  const y = Math.round(area.y + area.height - height - visualOffset)
  return { x, y, width, height }
}

function wakeAndFocusWindow(targetWin, platform = process.platform) {
  if (!targetWin || targetWin.isDestroyed?.()) return false
  if (targetWin.isMinimized?.()) targetWin.restore()
  if (!targetWin.isVisible?.()) targetWin.show()
  else targetWin.show?.()
  try { targetWin.moveTop?.() } catch (_) {}
  // Windows 10/11 跨进程前台唤醒加固：从无焦点悬浮窗点击切回主窗时，短暂置顶脉冲确保不被系统拦截到后台闪烁
  if (platform === 'win32' && typeof targetWin.isAlwaysOnTop === 'function' && !targetWin.isAlwaysOnTop()) {
    try {
      targetWin.setAlwaysOnTop(true)
      targetWin.focus()
      targetWin.setAlwaysOnTop(false)
      return true
    } catch (_) {}
  }
  targetWin.focus?.()
  return true
}

function createDesktopToastManager({
  BrowserWindow,
  screen,
  ipcMain,
  getMainWindow = () => null,
  getTheme = () => 'dark',
  isEnabled = () => true,
  htmlPath = path.join(__dirname, 'desktopToast.html'),
  preloadPath = path.join(__dirname, 'desktopToastPreload.js'),
  now = () => Date.now(),
} = {}) {
  let toastWin = null
  let toastRendererReady = false
  let destroyed = false
  let toastSeq = 0
  let currentHeight = TOAST_SINGLE_EST_HEIGHT
  const pendingPayloads = []
  const activeToasts = new Map() // id -> { sender, jump }
  const recentEventKeys = new Map() // eventKey -> timestamp

  function pruneEventKeys(ts) {
    for (const [k, seenAt] of recentEventKeys) {
      if (ts - seenAt > EVENT_DEDUPE_TTL_MS) recentEventKeys.delete(k)
    }
    while (recentEventKeys.size > MAX_DEDUPE_ENTRIES) {
      const oldest = recentEventKeys.keys().next().value
      recentEventKeys.delete(oldest)
    }
  }

  function getWorkArea() {
    try {
      const primary = screen?.getPrimaryDisplay?.()
      if (primary?.workArea) return primary.workArea
    } catch (_) {}
    return { x: 0, y: 0, width: 1920, height: 1040 }
  }

  function repositionWindow(height = currentHeight) {
    if (!toastWin || toastWin.isDestroyed?.()) return
    currentHeight = Math.max(88, Math.min(TOAST_MAX_HEIGHT, Math.ceil(Number(height) || TOAST_SINGLE_EST_HEIGHT)))
    const bounds = computeToastWindowBounds(getWorkArea(), currentHeight)
    try {
      toastWin.setBounds(bounds, false)
    } catch (_) {}
  }

  function onDisplayChanged() {
    if (toastWin && !toastWin.isDestroyed?.() && toastWin.isVisible?.()) {
      repositionWindow(currentHeight)
    }
  }

  function ensureToastWindow() {
    if (destroyed || !BrowserWindow) return null
    if (toastWin && !toastWin.isDestroyed?.()) return toastWin

    toastRendererReady = false
    const initialBounds = computeToastWindowBounds(getWorkArea(), currentHeight)
    const win = new BrowserWindow({
      ...initialBounds,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      thickFrame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      show: false,
      title: 'MindCraft Notification',
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        devTools: false,
        spellcheck: false,
      },
    })

    // 标记为辅助窗口：避免 BrowserWindow.getAllWindows() 查找主窗口 / 编排 fallback 误命中
    win.__mindcraftAuxiliaryWindow = true

    try { win.setMenu?.(null) } catch (_) {}
    try { win.setAlwaysOnTop?.(true, 'pop-up-menu') } catch (_) {
      try { win.setAlwaysOnTop?.(true) } catch (__) {}
    }
    try { win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true }) } catch (_) {}

    if (win.webContents) {
      win.webContents.on?.('will-navigate', (event) => event.preventDefault())
      win.webContents.on?.('will-redirect', (event) => event.preventDefault())
      win.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }))
    }

    win.on?.('closed', () => {
      if (toastWin === win) {
        toastWin = null
        toastRendererReady = false
      }
    })

    toastWin = win
    try {
      screen?.on?.('display-metrics-changed', onDisplayChanged)
    } catch (_) {}

    try {
      Promise.resolve(win.loadFile(htmlPath)).catch(() => {})
    } catch (_) {}

    return win
  }

  function flushPendingToRenderer() {
    if (!toastWin || toastWin.isDestroyed?.() || !toastRendererReady) return
    const theme = getTheme?.() || 'dark'
    try {
      toastWin.webContents.send(CORE_CHANNELS.DESKTOP_TOAST_THEME, {
        theme: VALID_THEMES.has(theme) ? theme : 'dark',
      })
    } catch (_) {}

    while (pendingPayloads.length > 0) {
      const next = pendingPayloads.shift()
      try {
        toastWin.webContents.send(CORE_CHANNELS.DESKTOP_TOAST_PUSH, next)
      } catch (_) {}
    }

    repositionWindow(currentHeight)
    if (!toastWin.isVisible?.()) {
      try { toastWin.showInactive() } catch (_) {}
    }
  }

  function showToast(rawPayload = {}, sender = null) {
    if (destroyed) return { ok: false, reason: 'destroyed' }
    if (!rawPayload || typeof rawPayload !== 'object') return { ok: false, reason: 'invalid-payload' }
    if (!rawPayload.isPreview && isEnabled && isEnabled() === false) {
      return { ok: false, reason: 'disabled' }
    }

    const ts = Number(now())
    pruneEventKeys(ts)

    const id = `mc-toast-${ts}-${++toastSeq}`
    const card = sanitizeToastPayload(rawPayload, {
      fallbackTheme: getTheme?.() || 'dark',
      id,
    })

    if (!card.isPreview && card.eventKey) {
      const prevAt = recentEventKeys.get(card.eventKey)
      if (typeof prevAt === 'number' && ts - prevAt <= EVENT_DEDUPE_TTL_MS) {
        return { ok: false, reason: 'duplicate', eventKey: card.eventKey }
      }
      recentEventKeys.set(card.eventKey, ts)
    }

    const win = ensureToastWindow()
    if (!win) return { ok: false, reason: 'no-window' }

    activeToasts.set(card.id, {
      sender,
      jump: card.jump,
    })
    // 防止极端未回调累积造成 Map 无限增长
    while (activeToasts.size > 32) {
      const oldestId = activeToasts.keys().next().value
      activeToasts.delete(oldestId)
    }

    if (!toastRendererReady) {
      pendingPayloads.push(card)
      while (pendingPayloads.length > MAX_VISIBLE_TOASTS) {
        const dropped = pendingPayloads.shift()
        if (dropped?.id) activeToasts.delete(dropped.id)
      }
    } else {
      try {
        win.webContents.send(CORE_CHANNELS.DESKTOP_TOAST_PUSH, card)
      } catch (_) {}
      if (!win.isVisible?.()) {
        repositionWindow(currentHeight)
        try { win.showInactive() } catch (_) {}
      }
    }

    return { ok: true, id: card.id }
  }

  function handleToastAction(event, payload = {}) {
    if (!toastWin || toastWin.isDestroyed?.()) return
    if (event?.sender && toastWin.webContents && event.sender !== toastWin.webContents) return

    const action = payload?.action
    if (action === 'ready') {
      toastRendererReady = true
      if (pendingPayloads.length > 0) flushPendingToRenderer()
      return
    }

    if (action === 'resize') {
      const visibleCount = Number(payload?.visibleCount) || 0
      const height = Number(payload?.height) || 0
      if (visibleCount <= 0 || height <= 0) {
        activeToasts.clear()
        try {
          if (toastWin.isVisible?.()) toastWin.hide()
        } catch (_) {}
        return
      }
      repositionWindow(height)
      if (!toastWin.isVisible?.()) {
        try { toastWin.showInactive() } catch (_) {}
      }
      return
    }

    if (action === 'dismiss') {
      const id = String(payload?.id || '')
      if (id) activeToasts.delete(id)
      return
    }

    if (action === 'click') {
      const id = String(payload?.id || '')
      const entry = id ? activeToasts.get(id) : null
      if (id) activeToasts.delete(id)

      let targetWin = null
      if (entry?.sender && !entry.sender.isDestroyed?.()) {
        try {
          const candidate = BrowserWindow?.fromWebContents?.(entry.sender)
          if (candidate && !candidate.isDestroyed?.() && !candidate.__mindcraftAuxiliaryWindow) {
            targetWin = candidate
          }
        } catch (_) {}
      }
      if (!targetWin) {
        const mainWin = getMainWindow?.()
        if (mainWin && !mainWin.isDestroyed?.()) targetWin = mainWin
      }

      if (targetWin) {
        wakeAndFocusWindow(targetWin)
        try {
          if (targetWin.webContents && !targetWin.webContents.isDestroyed?.()) {
            targetWin.webContents.send(CORE_CHANNELS.DESKTOP_TOAST_CLICKED, {
              toastId: id,
              ...(entry?.jump || {}),
            })
          }
        } catch (_) {}
      }
    }
  }

  function setTheme(themeName) {
    if (!VALID_THEMES.has(themeName)) return false
    if (!toastWin || toastWin.isDestroyed?.() || !toastRendererReady) return false
    try {
      toastWin.webContents.send(CORE_CHANNELS.DESKTOP_TOAST_THEME, { theme: themeName })
      return true
    } catch (_) {
      return false
    }
  }

  function registerIpc() {
    if (!ipcMain) return
    ipcMain.handle(CORE_CHANNELS.DESKTOP_TOAST_SHOW, (event, payload) => {
      return showToast(payload, event?.sender || null)
    })
    ipcMain.on(CORE_CHANNELS.DESKTOP_TOAST_ACTION, handleToastAction)
  }

  function closeWindow() {
    pendingPayloads.length = 0
    activeToasts.clear()
    try { screen?.removeListener?.('display-metrics-changed', onDisplayChanged) } catch (_) {}
    if (toastWin && !toastWin.isDestroyed?.()) {
      try { toastWin.destroy() } catch (_) {}
    }
    toastWin = null
    toastRendererReady = false
  }

  function destroy() {
    destroyed = true
    recentEventKeys.clear()
    closeWindow()
  }

  return {
    showToast,
    setTheme,
    registerIpc,
    closeWindow,
    destroy,
    hasWindow: () => Boolean(toastWin && !toastWin.isDestroyed?.()),
    isWindowVisible: () => Boolean(toastWin && !toastWin.isDestroyed?.() && toastWin.isVisible?.()),
  }
}

module.exports = {
  createDesktopToastManager,
  sanitizeToastPayload,
  computeToastWindowBounds,
  escapeToastText,
  wakeAndFocusWindow,
  DEFAULT_DURATIONS,
  MAX_VISIBLE_TOASTS,
  TOAST_WINDOW_WIDTH,
}
