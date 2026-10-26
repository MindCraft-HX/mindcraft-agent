const test = require('node:test')
const assert = require('node:assert/strict')

const {
  openMdInMain,
  setMainWindow,
  __test__,
} = require('../electron/mdRouting')

function createFakeWindow() {
  const sent = []
  return {
    sent,
    shown: false,
    focused: false,
    restored: false,
    webContents: {
      on() {},
      send(channel, payload) {
        sent.push({ channel, payload })
      },
    },
    isDestroyed() { return false },
    isMinimized() { return false },
    restore() { this.restored = true },
    show() { this.shown = true },
    focus() { this.focused = true },
    on() {},
  }
}

test('openMdInMain queues payloads before mdViewer is ready', () => {
  __test__.resetForTest()
  const win = createFakeWindow()
  setMainWindow(win)

  openMdInMain({ filePath: 'D:/repo/docs/A.md', name: 'A.md' })

  assert.deepEqual(win.sent.map(item => item.channel), ['open-md-viewer'])
  assert.equal(__test__.getState().pendingPayloads.length, 1)
  assert.equal(__test__.getState().pendingPayloads[0].filePath, 'D:/repo/docs/A.md')
  assert.ok(__test__.getState().pendingPayloads[0].__mdRequestId)
  assert.equal(win.shown, true)
  assert.equal(win.focused, true)
})

test('openMdInMain directly sends ready payloads and keeps a queued fallback', () => {
  __test__.resetForTest()
  const win = createFakeWindow()
  setMainWindow(win)
  __test__.setReady(true)

  openMdInMain({ filePath: 'D:/repo/docs/B.md', name: 'B.md' })

  assert.deepEqual(win.sent.map(item => item.channel), ['md-content', 'open-md-viewer'])
  const sentPayload = win.sent[0].payload
  const pendingPayload = __test__.getState().pendingPayloads[0]
  assert.equal(sentPayload.filePath, 'D:/repo/docs/B.md')
  assert.equal(pendingPayload.filePath, 'D:/repo/docs/B.md')
  assert.equal(sentPayload.__mdRequestId, pendingPayload.__mdRequestId)
  assert.equal(win.sent[1].payload.__mdRequestId, sentPayload.__mdRequestId)
})

test('pending payloads older than TTL are evicted on push and drain', () => {
  __test__.resetForTest()
  const win = createFakeWindow()
  setMainWindow(win)

  const t0 = Date.now()
  // 注入一个已过期（>60s）和一个未过期的 payload
  __test__.pushPendingPayload({ filePath: 'D:/repo/docs/old.md' }, t0 - 61_000)
  __test__.pushPendingPayload({ filePath: 'D:/repo/docs/fresh.md' }, t0 - 1_000)

  // 入队时驱逐过期项：old.md 已被清掉，只剩 fresh.md
  assert.deepEqual(
    __test__.getState().pendingPayloads.map(p => p.filePath),
    ['D:/repo/docs/fresh.md']
  )

  // drain 同样只返回未过期项
  const drained = __test__.drainPendingPayloads()
  assert.deepEqual(drained.map(p => p.filePath), ['D:/repo/docs/fresh.md'])
  assert.equal(__test__.getState().pendingPayloads.length, 0)
})

test('drain evicts payloads that expired while waiting for mdViewer ready', () => {
  __test__.resetForTest()
  const win = createFakeWindow()
  setMainWindow(win)

  // 模拟：payload 入队后 mdViewer 很久才 ready（如窗口长时间未加载完成）
  const t0 = Date.now()
  __test__.pushPendingPayload({ filePath: 'D:/repo/docs/stale.md' }, t0 - 120_000)

  const drained = __test__.drainPendingPayloads()
  assert.equal(drained.length, 0)
  assert.equal(__test__.getState().pendingPayloads.length, 0)
})

test('openMdInMain rejects payloads without a bounded filePath', () => {
  __test__.resetForTest()
  const win = createFakeWindow()
  setMainWindow(win)

  assert.equal(openMdInMain(null), false)
  assert.equal(openMdInMain('D:/repo/docs/A.md'), false)
  assert.equal(openMdInMain({}), false)
  assert.equal(openMdInMain({ filePath: '' }), false)
  assert.equal(openMdInMain({ filePath: 42 }), false)
  assert.equal(openMdInMain({ filePath: 'x'.repeat(1025) }), false)

  assert.equal(win.sent.length, 0)
  assert.equal(__test__.getState().pendingPayloads.length, 0)
  assert.equal(win.shown, false)
})

test('normalizeMdPayload keeps whitelisted fields and drops invalid ones', () => {
  __test__.resetForTest()

  const normalized = __test__.normalizeMdPayload({
    filePath: 'D:/repo/docs/A.md',
    name: 'A.md',
    content: '# hello',
    source: 'agent-file-link',
    openMode: 'mdViewer',
    size: 128,
    evil: 'dropped',
    __mdRequestId: 'spoofed-id',
  })

  assert.deepEqual(normalized, {
    filePath: 'D:/repo/docs/A.md',
    name: 'A.md',
    content: '# hello',
    source: 'agent-file-link',
    openMode: 'mdViewer',
    size: 128,
  })
})

test('normalizeMdPayload drops oversized content and invalid openMode/size', () => {
  __test__.resetForTest()

  const normalized = __test__.normalizeMdPayload({
    filePath: 'D:/repo/docs/big.md',
    content: 'x'.repeat(2_000_001),
    openMode: 'rm-rf',
    size: -1,
  })

  assert.deepEqual(normalized, { filePath: 'D:/repo/docs/big.md' })
})

// ── 行号定位（app.js:42）：line 字段白名单 ──
test('normalizeMdPayload keeps integer line 1..9_999_999 and floors it', () => {
  __test__.resetForTest()

  assert.equal(__test__.normalizeMdPayload({ filePath: 'D:/a.js', line: 42 }).line, 42)
  assert.equal(__test__.normalizeMdPayload({ filePath: 'D:/a.js', line: 1 }).line, 1)
  assert.equal(__test__.normalizeMdPayload({ filePath: 'D:/a.js', line: 9_999_999 }).line, 9999999)
  assert.equal(__test__.normalizeMdPayload({ filePath: 'D:/a.js', line: 7.9 }).line, 7)
})

test('normalizeMdPayload drops invalid line values entirely', () => {
  __test__.resetForTest()

  // 1.5 属于合法数值（floor 为 1 透传），不属于"非法丢弃"集合
  for (const bad of ['42', 0, -5, NaN, Infinity, 1e9, null, undefined, { line: 42 }, [42]]) {
    const normalized = __test__.normalizeMdPayload({ filePath: 'D:/a.js', line: bad })
    assert.equal('line' in normalized, false, `line=${JSON.stringify(bad)} must be dropped`)
  }
})

test('openMdInMain forwards line through the md-content payload', () => {
  __test__.resetForTest()
  const win = createFakeWindow()
  setMainWindow(win)
  __test__.setReady(true)

  openMdInMain({ filePath: 'D:/repo/src/app.js', line: 120, openMode: 'textViewer' })

  assert.deepEqual(win.sent.map(item => item.channel), ['md-content', 'open-md-viewer'])
  assert.equal(win.sent[0].payload.line, 120)
  assert.equal(__test__.getState().pendingPayloads[0].line, 120)
})

// ── ready 标志的重置信号（T060-D hash 路由回归）──
// hash 路由跳转是 in-place 同文档导航，也会触发 did-start-loading；
// 重置信号必须是 did-start-navigation 且 mainFrame && !isInPlace，
// 否则应用内每次路由切换都把 ready 永久打回 false（mdViewer 已挂载
// 不会重新 onMounted drain），后续文件链接点击只入队无人消费。

function createNavFakeWindow() {
  const handlers = {}
  return {
    sent: [],
    webContents: {
      on(channel, fn) { (handlers[channel] ||= []).push(fn) },
      send(channel, payload) { this.sent?.push?.({ channel, payload }) },
    },
    fireNav(url, isInPlace, isMainFrame) {
      for (const fn of handlers['did-start-navigation'] || []) fn({}, url, isInPlace, isMainFrame)
    },
    isDestroyed() { return false },
    isMinimized() { return false },
    restore() {},
    show() {},
    focus() {},
    on() {},
  }
}

test('hash 路由跳转（in-place 同文档导航）不重置 mdViewerReady', () => {
  __test__.resetForTest()
  const win = createNavFakeWindow()
  setMainWindow(win)
  __test__.setReady(true)

  // 应用内路由切换：#/main/home → #/main/codeHub（同文档 in-place）
  win.fireNav('file:///app/index.html#/main/home', true, true)
  win.fireNav('file:///app/index.html#/main/codeHub', true, true)

  assert.equal(__test__.getState().mdViewerReady, true)
})

test('真实跨文档加载（刷新/loadURL）重置 mdViewerReady', () => {
  __test__.resetForTest()
  const win = createNavFakeWindow()
  setMainWindow(win)
  __test__.setReady(true)

  win.fireNav('file:///app/index.html#/main/home', false, true)
  assert.equal(__test__.getState().mdViewerReady, false)

  // 子 frame 的跨文档导航不影响主 ready 标志
  __test__.setReady(true)
  win.fireNav('https://example.com/frame', false, false)
  assert.equal(__test__.getState().mdViewerReady, true)
})
