'use strict'

/**
 * E2E 驱动 helper（线 B E1 · 计划 §6.1）
 *
 * 零依赖：本模块不 require('electron')，所有能力只依赖注入的
 * webContents-like 对象（真实 Electron WebContents 或测试桩），
 * 因此可在纯 node 下单测。
 *
 * 对齐 open-design desktop runtime 模式：
 *   executeJavaScript + capturePage + sendInputEvent（零新增依赖，P 决议 §6.3）。
 *
 * 典型接线（E2）：e2eSmokeHook 在 main 侧把目标 webContents 暴露给测试侧，
 * 测试侧 require 本模块并注入。
 */

const fs = require('node:fs')
const path = require('node:path')

const DEFAULT_TIMEOUT_MS = 5000
const DEFAULT_INTERVAL_MS = 50

/**
 * capturePage(webContents, outPath, options) → { outPath, bytes }
 * - webContents.capturePage() 返回 Electron NativeImage（有 toPNG()）或测试桩
 *   直接返回 Buffer。
 * - 输出到 outPath（自动建父目录），返回解析后的绝对路径 + PNG 字节数。
 * - options.rect 透传给 capturePage(rect)（Electron 支持局部截图）。
 */
async function capturePage(webContents, outPath, options = {}) {
  if (!webContents || typeof webContents.capturePage !== 'function') {
    throw new Error('[e2e-driver] capturePage: webContents.capturePage missing')
  }
  const image = await webContents.capturePage(options.rect)
  if (image == null) throw new Error('[e2e-driver] capturePage: capturePage() returned null')
  // Electron NativeImage：isEmpty() 守卫 + toPNG() → Buffer
  if (typeof image.isEmpty === 'function' && image.isEmpty()) {
    throw new Error('[e2e-driver] capturePage: empty image (view not paintable)')
  }
  const png = typeof image.toPNG === 'function' ? image.toPNG() : image
  if (!Buffer.isBuffer(png)) {
    throw new Error('[e2e-driver] capturePage: unexpected capturePage() result type')
  }
  const absolute = path.resolve(outPath)
  fs.mkdirSync(path.dirname(absolute), { recursive: true })
  fs.writeFileSync(absolute, png)
  return { outPath: absolute, bytes: png.length }
}

/**
 * evalInPage(webContents, expression) → executeJavaScript 结果
 * - 统一 Promise 化；webContents 缺 executeJavaScript 时明确报错。
 */
async function evalInPage(webContents, expression) {
  if (!webContents || typeof webContents.executeJavaScript !== 'function') {
    throw new Error('[e2e-driver] evalInPage: webContents.executeJavaScript missing')
  }
  return webContents.executeJavaScript(expression)
}

/** 别名：与计划 §6.1 的 eval(webContents, expr) 语义一致。 */
const evaluate = evalInPage

/**
 * findRect(webContents, selector) → getBoundingClientRect（DIP）
 * - 返回 { x, y, top, left, right, bottom, width, height }；元素缺失报错。
 */
async function findRect(webContents, selector) {
  const rect = await evalInPage(webContents, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
  })()`)
  if (!rect) throw new Error(`[e2e-driver] findRect: selector not found: ${selector}`)
  return rect
}

/**
 * click(webContents, selector, options)
 * - 默认（options.coordinates !== true）：优先 element.click()（DOM 事件）——
 *   对 Vue/按钮 handler 足够且不依赖真实坐标；元素缺失抛错。
 * - options.coordinates === true：真实坐标点击，经 sendInputEvent 下发
 *   mouseDown + mouseUp（Electron sendInputEvent 的事件类型名，不是 CDP 的
 *   mousePressed/mouseReleased —— 用错名 Electron 直接抛 "Invalid event object"）。
 * - 返回 { method: 'dom' | 'input', x?, y? }。
 */
async function click(webContents, selector, options = {}) {
  if (options.coordinates !== true) {
    const clicked = await evalInPage(webContents, `(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return false
      el.click()
      return true
    })()`)
    if (!clicked) throw new Error(`[e2e-driver] click: selector not found: ${selector}`)
    return { method: 'dom' }
  }
  const rect = await findRect(webContents, selector)
  const x = Math.round(rect.x + rect.width / 2)
  const y = Math.round(rect.y + rect.height / 2)
  await input(webContents, [
    { type: 'mouseDown', x, y, button: 'left', clickCount: 1 },
    { type: 'mouseUp', x, y, button: 'left', clickCount: 1 },
  ])
  return { method: 'input', x, y }
}

/**
 * input(webContents, events) → sendInputEvent 序列
 * - events: [{ type, keyCode?, x?, y?, button?, ... }] 原样透传。
 * - 返回发送条数。
 */
async function input(webContents, events) {
  if (!webContents || typeof webContents.sendInputEvent !== 'function') {
    throw new Error('[e2e-driver] input: webContents.sendInputEvent missing')
  }
  const list = Array.isArray(events) ? events : [events]
  // await 每次 sendInputEvent：真实 wc 返回 undefined（无操作），E2E 代理
  // 返回 Promise（HTTP 串行转发），保证 keyDown/char/keyUp 与 mouseDown/
  // mouseUp 的顺序不被打乱。
  for (const event of list) await webContents.sendInputEvent(event)
  return list.length
}

/**
 * type(webContents, text, options) → 逐字符 keyDown/char/keyUp
 * - 对齐计划 §6.1 type/input；options.beforeEach 可注入修饰键序列。
 */
async function type(webContents, text, options = {}) {
  const events = []
  for (const ch of String(text)) {
    if (options.beforeEach) events.push(...options.beforeEach)
    events.push({ type: 'keyDown', keyCode: ch })
    events.push({ type: 'char', keyCode: ch })
    events.push({ type: 'keyUp', keyCode: ch })
  }
  return input(webContents, events)
}

/**
 * waitFor(fn, options) → 轮询直到 fn() 真值
 * - options: { timeout, interval, message }；超时抛出含 message + 最后一次
 *   抛错原因；fn 抛错不中断轮询（记录为 lastError）。
 */
async function waitFor(fn, options = {}) {
  const timeout = options.timeout ?? DEFAULT_TIMEOUT_MS
  const interval = options.interval ?? DEFAULT_INTERVAL_MS
  const message = options.message || 'condition'
  const deadline = Date.now() + timeout
  let lastError
  // eslint-disable-next-line no-unmodified-loop-condition
  for (;;) {
    try {
      const value = await fn()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    if (Date.now() >= deadline) {
      const suffix = lastError ? ` (last error: ${lastError.message})` : ''
      throw new Error(`[e2e-driver] waitFor: timed out after ${timeout}ms waiting for ${message}${suffix}`)
    }
    await new Promise(resolve => setTimeout(resolve, interval))
  }
}

/**
 * consoleCollect(webContents) → console 收集句柄
 * - 兼容 Electron 36 新签名 (event, details) 与旧签名 (event, level, message, line, sourceId)。
 * - 返回 { entries(), clear(), dispose(), waitFor(predicate, waitOptions) }。
 * - 条目形状: { level, message, line, sourceId }（归一化）。
 */
function consoleCollect(webContents) {
  if (!webContents || typeof webContents.on !== 'function') {
    throw new Error('[e2e-driver] consoleCollect: webContents.on missing')
  }
  const entries = []
  const handler = (...args) => entries.push(normalizeConsoleArgs(args))
  webContents.on('console-message', handler)
  return {
    /** 快照：后续追加不影响已返回数组。 */
    entries: () => entries.slice(),
    clear: () => { entries.length = 0 },
    dispose: () => { webContents.removeListener?.('console-message', handler) },
    /** 轮询等待匹配条目（见 waitFor 语义）。 */
    waitFor: (predicate, waitOptions) =>
      waitFor(() => entries.find(predicate) || null, waitOptions),
  }
}

function normalizeConsoleArgs(args) {
  const [first, second] = args
  // Electron 36：console-message 回调 (event, details)，details 含 message 字段
  if (first && typeof first === 'object' && second && typeof second === 'object'
    && typeof second.message === 'string') {
    return {
      level: second.level ?? 'log',
      message: second.message,
      line: second.lineNumber,
      sourceId: second.sourceId,
    }
  }
  // 旧签名：console-message (event, level, message, line, sourceId)
  return {
    level: args[1],
    message: args[2],
    line: args[3],
    sourceId: args[4],
  }
}

module.exports = {
  capturePage,
  evalInPage,
  evaluate,
  findRect,
  click,
  input,
  type,
  waitFor,
  consoleCollect,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_INTERVAL_MS,
}
