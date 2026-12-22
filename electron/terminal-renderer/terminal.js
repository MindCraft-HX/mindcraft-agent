'use strict'

/**
 * 终端视图渲染逻辑（沙箱化 WebContentsView 内）。
 *
 * 职责：xterm 实例管理 + 数据面收发。终端的新建意图来自主 renderer
 * dock（控制面），broker 签发一次性 cwdToken 后本页才真正 create；
 * attach 用 lastSeq 幂等回放（设计 6.3）。
 *
 * 竞态处理：host 在 spawned 后立刻推 data，而 create 的 invoke 返回值
 * （requestId -> terminalId 映射）可能后到——早到的 data 按 terminalId
 * 暂存（有上限），映射建立后回放。
 */

/* global Terminal, FitAddon, WebLinksAddon */

const bridge = window.terminalBridge
const root = document.getElementById('terminal-root')
const banner = document.getElementById('terminal-banner')

/** Map<terminalId, instance> */
const instances = new Map()
/** Map<requestId, instance> create 响应到达前的暂挂 */
const pendingByRequest = new Map()
/** Map<terminalId, Array<{seq, data}>> 早到 data 缓冲 */
const earlyData = new Map()
const EARLY_DATA_CAP = 256
// E5：早到缓冲的内存上限——256 块 + 256KB 双阈值，超限丢弃最旧（不按块数
// 无限膨胀，也不为已废弃 terminalId 无限留存）
const EARLY_DATA_BYTES = 256 * 1024
let earlyDataBytes = 0

let activeId = null

// 最近输出的页内环形缓冲（上限 8KB）——供 e2e 探针与人工诊断读取，
// 不新增 IPC、不出本页。
const RECENT_OUTPUT_CAP = 8192
window.__terminalRecentOutput = ''
function recordOutput(data) {
  window.__terminalRecentOutput = (window.__terminalRecentOutput + String(data)).slice(-RECENT_OUTPUT_CAP)
}

function showBanner(text) {
  banner.textContent = text
  banner.hidden = !text
}

// 主题（T5）：默认仅是首帧占位——main 会在 view ready 后单播
// TERMINAL_VIEW_THEME（四主题 --cc-* 映射，设计 7.2）；之后新建实例
// 与存量实例一律吃 currentTheme，不再硬编码 dark-only 背景。
let currentTheme = {
  background: '#1e1e1e',
  foreground: '#d4d4d4',
  cursor: '#d4d4d4',
}
let currentFontSize = 13
let currentFontFamily = 'Consolas, "Cascadia Mono", monospace'

function applyTheme(payload) {
  if (!payload || typeof payload !== 'object') return
  const { fontSize, fontFamily, ...theme } = payload
  currentTheme = theme
  let fontChanged = false
  if (typeof fontSize === 'number' && fontSize >= 10 && fontSize <= 20 && fontSize !== currentFontSize) {
    currentFontSize = fontSize
    fontChanged = true
  }
  if (typeof fontFamily === 'string' && fontFamily && fontFamily !== currentFontFamily) {
    currentFontFamily = fontFamily
    fontChanged = true
  }
  // T5b：body 背景跟随主题底色——xterm 单元格取整填不满的缝隙/未激活
  // 区域露的是 body，硬编码深色在浅主题下是一圈黑框（验收反馈）
  if (typeof theme.background === 'string') {
    document.body.style.background = theme.background
  }
  for (const instance of instances.values()) {
    instance.term.options.theme = theme
    if (fontChanged) {
      instance.term.options.fontSize = currentFontSize
      instance.term.options.fontFamily = currentFontFamily
    }
  }
  for (const instance of pendingByRequest.values()) {
    instance.term.options.theme = theme
    if (fontChanged) {
      instance.term.options.fontSize = currentFontSize
      instance.term.options.fontFamily = currentFontFamily
    }
  }
  if (fontChanged && activeId) {
    const activeInstance = instances.get(activeId)
    if (activeInstance) {
      const dims = proposeSize(activeInstance)
      bridge.resize({ terminalId: activeId, cols: dims.cols, rows: dims.rows })
    }
  }
}

function createInstance(requestId) {
  const el = document.createElement('div')
  el.className = 'terminal-pane'
  root.appendChild(el)
  const term = new Terminal({
    fontFamily: currentFontFamily,
    fontSize: currentFontSize,
    cursorBlink: true,
    theme: currentTheme,
    allowProposedApi: false,
  })
  const fit = new FitAddon.FitAddon()
  term.loadAddon(fit)
  // T5d：URL 识别 + 点击在 app 内浏览器打开。验收（D1）：普通单击即打开——
  // 联动开发主场景（终端跑 npm run dev → 点 URL → 浏览器模块分屏打开）。
  // xterm 的 WebLinksAddon 已区分 click 与拖拽选中（拖拽选择不触发链接）；
  // 正在选中文本（term.hasSelection()）也不触发，避免误开。Ctrl/Cmd+点击
  // 同样打开。沙箱 view 无 shell 能力，经 terminalBridge.openInApp 上报，
  // main 侧 sanitizeExternalUrl 校验后路由到宿主窗口的 workbench 浏览器
  // 预览模块（localhost/dev server 主场景）。浏览器模块内的异源外链仍按
  // 预览 URL 政策转系统浏览器，故不另设系统外链。
  if (typeof WebLinksAddon !== 'undefined' && typeof bridge.openInApp === 'function') {
    term.loadAddon(new WebLinksAddon.WebLinksAddon((event, uri) => {
      if (term.hasSelection()) return
      bridge.openInApp({ url: uri })
    }))
  }
  term.open(el)
  const instance = {
    requestId,
    terminalId: null,
    term,
    fit,
    el,
    lastSeq: 0,
    exited: false,
  }
  pendingByRequest.set(requestId, instance)
  return instance
}

function proposeSize(instance) {
  try {
    instance.fit.fit()
  } catch {
    // 隐藏态 fit 可能失败，回落默认尺寸
  }
  const dims = instance.fit.proposeDimensions()
  if (dims && dims.cols >= 2 && dims.rows >= 1) return dims
  return { cols: 80, rows: 24 }
}

function setActive(terminalId) {
  activeId = terminalId
  for (const [id, instance] of instances) {
    instance.el.classList.toggle('is-active', id === terminalId)
  }
  const instance = instances.get(terminalId)
  if (!instance) return
  const dims = proposeSize(instance)
  bridge.resize({ terminalId, cols: dims.cols, rows: dims.rows })
  instance.term.focus()
}

async function handleCreateGrant(payload) {
  if (!payload || typeof payload.requestId !== 'string' || typeof payload.cwdToken !== 'string') return
  const instance = createInstance(payload.requestId)
  const dims = proposeSize(instance)
  let response
  try {
    response = await bridge.create({
      requestId: payload.requestId,
      cwdToken: payload.cwdToken,
      cols: dims.cols,
      rows: dims.rows,
    })
  } catch (err) {
    response = { status: 'error', code: 'ipc-failed', message: String(err && err.message || err) }
  }
  pendingByRequest.delete(payload.requestId)
  if (!response || response.status !== 'creating' || typeof response.terminalId !== 'string') {
    // A3-1：创建失败不得留下永久孤儿 pane（带 is-active 且永不进 instances）
    instance.term.write(`\r\n[终端创建失败: ${response && response.code || 'unknown'}]\r\n`)
    instance.exited = true
    instance.el.classList.add('is-active')
    const el = instance.el
    setTimeout(() => el.remove(), 4000)
    return
  }
  const terminalId = response.terminalId
  instance.terminalId = terminalId
  instances.set(terminalId, instance)

  instance.term.onData(data => {
    if (instance.exited) return
    bridge.write({ terminalId, data })
  })

  bridge.attach({ terminalId, lastSeq: 0 })

  // 回放早到的 data（spawned 后、invoke 返回前到达的输出）
  const early = earlyData.get(terminalId)
  if (early) {
    earlyData.delete(terminalId)
    for (const chunk of early) earlyDataBytes -= chunk.data.length
    if (earlyDataBytes < 0) earlyDataBytes = 0
    // A3-3：回放与正常收流同语义——跳过 stale seq、计入最近输出缓冲
    for (const chunk of early) {
      if (typeof chunk.seq === 'number' && chunk.seq <= instance.lastSeq) continue
      instance.lastSeq = chunk.seq
      recordOutput(chunk.data)
      instance.term.write(chunk.data)
    }
  }

  setActive(terminalId)
}

function handleData(payload) {
  if (!payload || typeof payload.terminalId !== 'string') return
  const instance = instances.get(payload.terminalId)
  if (!instance) {
    let queue = earlyData.get(payload.terminalId)
    if (!queue) {
      queue = []
      earlyData.set(payload.terminalId, queue)
    }
    // E5：块数 + 字节双阈值，满则丢弃新块（防止单个 terminalId 的内存失控）
    if (queue.length < EARLY_DATA_CAP && earlyDataBytes + payload.data.length <= EARLY_DATA_BYTES) {
      queue.push({ seq: payload.seq, data: payload.data })
      earlyDataBytes += payload.data.length
    }
    return
  }
  if (typeof payload.seq === 'number' && payload.seq <= instance.lastSeq) return
  instance.lastSeq = payload.seq
  recordOutput(payload.data)
  instance.term.write(payload.data)
}

function handleActivate(payload) {
  if (!payload || typeof payload.terminalId !== 'string') return
  if (!instances.has(payload.terminalId)) return
  setActive(payload.terminalId)
}

function handleExit(payload) {
  if (!payload || typeof payload.terminalId !== 'string') return
  const instance = instances.get(payload.terminalId)
  if (!instance) return
  instance.exited = true
  const code = payload.exitCode === null || payload.exitCode === undefined ? '' : ` (${payload.exitCode})`
  instance.term.write(`\r\n\x1b[90m[进程已退出${code}]\x1b[0m\r\n`)
}

function handleHostCrashed() {
  showBanner('终端宿主进程已崩溃，所属终端已停止。关闭后重新打开终端可重试。')
  for (const instance of instances.values()) {
    instance.exited = true
  }
}

let resizeTimer = null
function scheduleResize() {
  if (resizeTimer) clearTimeout(resizeTimer)
  resizeTimer = setTimeout(() => {
    resizeTimer = null
    if (!activeId) return
    const instance = instances.get(activeId)
    if (!instance || instance.exited) return
    const dims = proposeSize(instance)
    bridge.resize({ terminalId: activeId, cols: dims.cols, rows: dims.rows })
  }, 80)
}

function boot() {
  if (!bridge) {
    showBanner('terminalBridge 不可用（preload 加载失败）')
    return
  }
  bridge.onCreateGrant(handleCreateGrant)
  bridge.onData(handleData)
  bridge.onActivate(handleActivate)
  bridge.onExit(handleExit)
  bridge.onHostCrashed(handleHostCrashed)
  // main 单播的载荷是 { channel, theme } 信封——取 theme 字段（applyTheme
  // 自身还有一层对象校验兜底）
  if (typeof bridge.onTheme === 'function') bridge.onTheme(payload => applyTheme(payload && payload.theme))

  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(scheduleResize)
    observer.observe(root)
  }

  bridge.ready()
}

boot()
