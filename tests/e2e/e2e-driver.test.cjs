'use strict'

/**
 * E2E 驱动 helper 单测（线 B E1）：
 * 用注入的假 webContents 驱动全部方法（driver 不 require electron，
 * 纯 node 可测——计划 §6.1 / §7 E1 gate = npm test）。
 */

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const {
  capturePage,
  evalInPage,
  evaluate,
  findRect,
  click,
  input,
  type,
  waitFor,
  consoleCollect,
} = require('./e2e-driver.cjs')

/** 假 webContents：capturePage / executeJavaScript / sendInputEvent / console-message。 */
function createFakeWebContents() {
  const listeners = new Map()
  const state = {
    captureResult: null,
    jsResults: new Map(), // needle → result | fn
    sentInputs: [],
  }
  const wc = {
    state,
    on(channel, fn) { listeners.set(channel, fn) },
    removeListener(channel, fn) { if (listeners.get(channel) === fn) listeners.delete(channel) },
    emit(channel, ...args) { listeners.get(channel)?.(...args) },
    async capturePage() { return state.captureResult },
    async executeJavaScript(source) {
      for (const [needle, result] of state.jsResults) {
        if (source.includes(needle)) return typeof result === 'function' ? result() : result
      }
      return undefined
    },
    sendInputEvent(event) { state.sentInputs.push(event) },
  }
  return wc
}

function withTmpDir(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-driver-'))
  try {
    return run(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('capturePage：Buffer 结果写 PNG 并返回绝对路径 + 字节数', async () => {
  await withTmpDir(async dir => {
    const wc = createFakeWebContents()
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02, 0x03])
    wc.state.captureResult = png
    const out = path.join(dir, 'shots', 'a.png')
    const result = await capturePage(wc, out)
    assert.equal(result.outPath, path.resolve(out))
    assert.equal(result.bytes, png.length)
    assert.deepEqual(fs.readFileSync(result.outPath), png)
    assert.ok(fs.existsSync(path.join(dir, 'shots')))
  })
})

test('capturePage：Electron NativeImage 形态（toPNG() + isEmpty()）', async () => {
  await withTmpDir(async dir => {
    const wc = createFakeWebContents()
    const png = Buffer.from('png-bytes')
    wc.state.captureResult = { isEmpty: () => false, toPNG: () => png }
    const result = await capturePage(wc, path.join(dir, 'native.png'))
    assert.equal(result.bytes, png.length)
    assert.deepEqual(fs.readFileSync(result.outPath), png)
  })
})

test('capturePage：null 结果 / 空图像 / 缺方法 → 明确抛错', async () => {
  const wcNull = createFakeWebContents()
  wcNull.state.captureResult = null
  await assert.rejects(capturePage(wcNull, 'x.png'), /returned null/)

  const wcEmpty = createFakeWebContents()
  wcEmpty.state.captureResult = { isEmpty: () => true, toPNG: () => Buffer.from('x') }
  await assert.rejects(capturePage(wcEmpty, 'x.png'), /empty image/)

  await assert.rejects(capturePage({}, 'x.png'), /capturePage missing/)
  await assert.rejects(capturePage(null, 'x.png'), /capturePage missing/)
})

test('evalInPage / evaluate：executeJavaScript 结果透传', async () => {
  const wc = createFakeWebContents()
  wc.state.jsResults.set('window.title', 'Hello')
  assert.equal(await evalInPage(wc, 'window.title'), 'Hello')
  assert.equal(await evaluate(wc, 'window.title'), 'Hello')
  assert.equal(evaluate, evalInPage)

  await assert.rejects(evalInPage({}, 'x'), /executeJavaScript missing/)
})

test('findRect：getBoundingClientRect DIP 矩形；缺失抛错', async () => {
  const wc = createFakeWebContents()
  const rect = { x: 10, y: 20, top: 20, left: 10, right: 210, bottom: 120, width: 200, height: 100 }
  wc.state.jsResults.set('.bp-address', rect)
  assert.deepEqual(await findRect(wc, '.bp-address'), rect)

  const missing = createFakeWebContents()
  wc.state.jsResults.set('.nope', null)
  await assert.rejects(findRect(missing, '.nope'), /not found/)
})

test('click：默认 element.click()（DOM）；缺失抛错；坐标模式经 sendInputEvent', async () => {
  const wcDom = createFakeWebContents()
  wcDom.state.jsResults.set('.btn', true)
  assert.deepEqual(await click(wcDom, '.btn'), { method: 'dom' })

  const wcMissing = createFakeWebContents()
  wcMissing.state.jsResults.set('.btn', false)
  await assert.rejects(click(wcMissing, '.btn'), /not found/)

  const wcReal = createFakeWebContents()
  wcReal.state.jsResults.set('.btn', { x: 100, y: 50, width: 20, height: 30 })
  const result = await click(wcReal, '.btn', { coordinates: true })
  assert.equal(result.method, 'input')
  assert.deepEqual(result, { method: 'input', x: 110, y: 65 })
  // Electron sendInputEvent 的事件类型名必须是 mouseDown/mouseUp（CDP 的
  // mousePressed/mouseReleased 会被真 Electron 拒绝："Invalid event object"）
  assert.deepEqual(wcReal.state.sentInputs, [
    { type: 'mouseDown', x: 110, y: 65, button: 'left', clickCount: 1 },
    { type: 'mouseUp', x: 110, y: 65, button: 'left', clickCount: 1 },
  ])
})

test('input / type：sendInputEvent 原样透传；type 逐字符 keyDown/char/keyUp', async () => {
  const wc = createFakeWebContents()
  assert.equal(await input(wc, { type: 'keyDown', keyCode: 'A' }), 1)
  assert.deepEqual(wc.state.sentInputs, [{ type: 'keyDown', keyCode: 'A' }])

  const wcType = createFakeWebContents()
  const sent = await type(wcType, 'Hi')
  assert.equal(sent, 6)
  assert.deepEqual(wcType.state.sentInputs, [
    { type: 'keyDown', keyCode: 'H' },
    { type: 'char', keyCode: 'H' },
    { type: 'keyUp', keyCode: 'H' },
    { type: 'keyDown', keyCode: 'i' },
    { type: 'char', keyCode: 'i' },
    { type: 'keyUp', keyCode: 'i' },
  ])

  await assert.rejects(input({}, []), /sendInputEvent missing/)
})

test('waitFor：真值返回；超时报错含 message；fn 抛错不中断轮询', async () => {
  let calls = 0
  const value = await waitFor(() => { calls += 1; return calls >= 3 ? 'done' : false }, { timeout: 500, interval: 10 })
  assert.equal(value, 'done')

  await assert.rejects(
    waitFor(() => false, { timeout: 60, interval: 20, message: 'spinner hide' }),
    /timed out after 60ms waiting for spinner hide/,
  )

  let failing = 0
  const recovered = await waitFor(
    () => { failing += 1; if (failing < 3) throw new Error('boom'); return true },
    { timeout: 500, interval: 10, message: 'recover' },
  )
  assert.equal(recovered, true)
  assert.equal(failing, 3)

  // 一直抛错 → 超时信息带最后一次错误
  await assert.rejects(
    waitFor(() => { throw new Error('stuck') }, { timeout: 60, interval: 20, message: 'render' }),
    /timed out after 60ms waiting for render.*last error: stuck/,
  )
})

test('consoleCollect：Electron 36 新签名与旧签名归一化；clear/dispose/waitFor', async () => {
  const wc = createFakeWebContents()
  const collector = consoleCollect(wc)

  // 旧签名：(event, level, message, line, sourceId)
  wc.emit('console-message', {}, 'error', 'boom msg', 42, 'frame-1')
  // 新签名：(event, details)
  wc.emit('console-message', {}, { level: 'warning', message: 'deprecated', lineNumber: 7, sourceId: 'frame-2' })

  const entries = collector.entries()
  assert.equal(entries.length, 2)
  assert.deepEqual(entries[0], { level: 'error', message: 'boom msg', line: 42, sourceId: 'frame-1' })
  assert.deepEqual(entries[1], { level: 'warning', message: 'deprecated', line: 7, sourceId: 'frame-2' })

  // waitFor 命中条目
  const hit = await collector.waitFor(e => e.message === 'deprecated', { timeout: 500 })
  assert.equal(hit.level, 'warning')

  // clear 后快照为空
  collector.clear()
  assert.equal(collector.entries().length, 0)

  // dispose 后不再收集
  collector.dispose()
  wc.emit('console-message', {}, 'log', 'after-dispose', 1)
  assert.equal(collector.entries().length, 0)

  assert.throws(() => consoleCollect({}), /webContents.on missing/)
})
