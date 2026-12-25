/**
 * useChatScrollState 单元测试 — T170 Phase 3 (refined v2)
 *
 * 测试纯逻辑层：不依赖 Vue/DOM，使用 mock element 模拟 scroll 行为。
 * 覆盖：atBottom 保存/恢复（200px 阈值与 useScrollBottom 对齐）、
 *       scrollTop clamp、真实 maxScroll（替换魔法数 999999）、syncLayout 回调。
 * 运行：node --test tests/chat-scroll-state.test.mjs
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

const { useChatScrollState } = await import('../packages/agent/src/components/agentCommon/composables/useChatScrollState.js')

function mockScrollEl(scrollTop = 0, scrollHeight = 2000, clientHeight = 600) {
  return {
    scrollTop,
    scrollHeight,
    clientHeight,
    _lastScrollTo: null,
    scrollTo(opts) {
      this.scrollTop = opts.top
      this._lastScrollTo = opts
    },
  }
}

function makeApi(els, opts) {
  let syncCalled = false
  const api = useChatScrollState({
    getScrollEl: (key) => els[key],
    syncLayout: () => { syncCalled = true },
    ...opts,
  })
  api._syncCalled = () => syncCalled
  api._resetSync = () => { syncCalled = false }
  return api
}

describe('useChatScrollState', () => {
  it('restoreScroll scrolls to bottom when no saved state (real maxScroll)', () => {
    const els = { chat1: mockScrollEl(0) }
    const { restoreScroll } = makeApi(els)
    restoreScroll('chat1')
    // 不再用魔法数 999999，而是真正的 maxScroll = scrollHeight - clientHeight
    assert.strictEqual(els.chat1.scrollTop, 1400) // 2000 - 600
    assert.strictEqual(els.chat1._lastScrollTo, null) // 直接设值，不调 scrollTo
  })

  it('restoreScroll restores saved scrollTop when not at bottom (threshold=200)', () => {
    const els = { chat1: mockScrollEl(500, 2000, 600) }
    const { saveScroll, restoreScroll } = makeApi(els)

    // 用户在中间位置（距底部 900px > threshold 200，非 atBottom）
    els.chat1.scrollTop = 500
    saveScroll('chat1')

    restoreScroll('chat1')
    assert.strictEqual(els.chat1.scrollTop, 500)
    assert.strictEqual(els.chat1._lastScrollTo, null) // 直接设值，不调 scrollTo
  })

  it('restoreScroll scrolls to bottom when saved atBottom=true (threshold=200)', () => {
    // maxScroll = 2000-600 = 1400, scrollTop=1300 → 1300 >= 1400-200=1200 → atBottom=true
    const els = { chat1: mockScrollEl(1300, 2000, 600) }
    const { saveScroll, restoreScroll } = makeApi(els)

    els.chat1.scrollTop = 1300
    saveScroll('chat1')

    // 重置位置
    els.chat1.scrollTop = 0

    restoreScroll('chat1')
    // atBottom → 滚到真实 maxScroll
    assert.strictEqual(els.chat1.scrollTop, 1400)
    assert.strictEqual(els.chat1._lastScrollTo, null)
  })

  it('atBottom threshold aligns with useScrollBottom default (200px)', () => {
    // scrollHeight=2000, clientHeight=600 → maxScroll=1400
    const els = { chat1: mockScrollEl(0, 2000, 600) }
    const { saveScroll, restoreScroll } = makeApi(els)

    // 距底部 50px → 应记 atBottom
    els.chat1.scrollTop = 1350
    saveScroll('chat1')
    els.chat1.scrollTop = 0
    restoreScroll('chat1')
    assert.strictEqual(els.chat1.scrollTop, 1400, '1350 (50px from bottom) → atBottom')

    // 距底部 200px（边界）→ 应记 atBottom
    els.chat1.scrollTop = 1200
    saveScroll('chat1')
    els.chat1.scrollTop = 0
    restoreScroll('chat1')
    assert.strictEqual(els.chat1.scrollTop, 1400, '1200 (200px from bottom) → atBottom')

    // 距底部 250px → 应记非 atBottom
    els.chat1.scrollTop = 1150
    saveScroll('chat1')
    els.chat1.scrollTop = 0
    restoreScroll('chat1')
    assert.strictEqual(els.chat1.scrollTop, 1150, '1150 (250px from bottom) → not atBottom')
  })

  it('restoreScroll clamps scrollTop to max scrollable range', () => {
    const els = { chat1: mockScrollEl(500, 800, 600) }
    const { saveScroll, restoreScroll } = makeApi(els)

    // 保存时 scrollHeight=2000, scrollTop=500（距底部 900px > 200，非 atBottom）
    els.chat1.scrollTop = 500
    els.chat1.scrollHeight = 2000
    saveScroll('chat1')

    // 恢复时 scrollHeight 已经缩减到 800（trimMessages 场景）
    els.chat1.scrollHeight = 800
    els.chat1.scrollTop = 0

    restoreScroll('chat1')
    // maxScroll = 800 - 600 = 200 → clamped to 200
    assert.strictEqual(els.chat1.scrollTop, 200)
  })

  it('restoreScroll handles empty container (maxScroll = 0)', () => {
    const els = { chat1: mockScrollEl(50, 600, 600) }
    const { saveScroll, restoreScroll } = makeApi(els)

    // 空的容器 maxScroll=0 时，_calcAtBottom 返回 true（maxScroll <= 0）
    // 所以 atBottom=true → scrollTop 设为 maxScroll = 0
    els.chat1.scrollTop = 50
    saveScroll('chat1')

    restoreScroll('chat1')
    assert.strictEqual(els.chat1.scrollTop, 0)
  })

  it('syncLayout is called after restoreScroll', () => {
    const els = { chat1: mockScrollEl(500, 2000, 600) }
    const { saveScroll, restoreScroll, _syncCalled } = makeApi(els)

    els.chat1.scrollTop = 500
    saveScroll('chat1')

    restoreScroll('chat1')
    assert.strictEqual(_syncCalled(), true)
  })

  it('saveScroll is no-op for missing element', () => {
    const els = {}
    const { saveScroll } = makeApi(els)
    saveScroll('nonexistent')
    // 不应抛出
  })

  it('restoreScroll is no-op for missing element', () => {
    const els = {}
    const { restoreScroll } = makeApi(els)
    restoreScroll('nonexistent')
    // 不应抛出
  })

  it('clearScroll removes saved state', () => {
    const els = { chat1: mockScrollEl(300) }
    const { saveScroll, clearScroll, restoreScroll } = makeApi(els)

    els.chat1.scrollTop = 300
    saveScroll('chat1')
    clearScroll('chat1')

    restoreScroll('chat1')
    // 无保存 → atBottom 路径 → 真实 maxScroll
    assert.strictEqual(els.chat1.scrollTop, 1400)
  })

  it('multiple chats maintain independent scroll states', () => {
    const els = { a: mockScrollEl(100, 2000, 600), b: mockScrollEl(200, 2000, 600), c: mockScrollEl(300, 2000, 600) }
    const { saveScroll, restoreScroll, clearScroll } = makeApi(els)

    saveScroll('a')
    saveScroll('b')
    saveScroll('c')

    els.a.scrollTop = 0
    els.b.scrollTop = 0
    els.c.scrollTop = 0

    restoreScroll('a')
    assert.strictEqual(els.a.scrollTop, 100)
    restoreScroll('b')
    assert.strictEqual(els.b.scrollTop, 200)
    restoreScroll('c')
    assert.strictEqual(els.c.scrollTop, 300)

    clearScroll('b')
    els.b.scrollTop = 0
    restoreScroll('b')
    // 无保存 → atBottom → 真实 maxScroll
    assert.strictEqual(els.b.scrollTop, 1400)
  })

  it('saveScroll with null/undefined key is no-op', () => {
    const { saveScroll } = makeApi({ chat1: mockScrollEl(100) })
    saveScroll(null)
    saveScroll(undefined)
  })

  it('restoreScroll with null/undefined key is no-op', () => {
    const { restoreScroll } = makeApi({ chat1: mockScrollEl(100) })
    restoreScroll(null)
    restoreScroll(undefined)
  })

  it('custom threshold is respected', () => {
    const els = { chat1: mockScrollEl(0, 2000, 600) }
    const { saveScroll, restoreScroll } = makeApi(els, { threshold: 500 })

    // maxScroll=1400, threshold=500 → atBottom when scrollTop >= 900
    // scrollTop=1000 >= 900 → atBottom=true
    els.chat1.scrollTop = 1000
    saveScroll('chat1')
    els.chat1.scrollTop = 0
    restoreScroll('chat1')
    assert.strictEqual(els.chat1.scrollTop, 1400, '1000 >= 900 → atBottom with threshold=500')

    // scrollTop=800 < 900 → atBottom=false
    els.chat1.scrollTop = 800
    saveScroll('chat1')
    els.chat1.scrollTop = 0
    restoreScroll('chat1')
    assert.strictEqual(els.chat1.scrollTop, 800, '800 < 900 → not atBottom with threshold=500')
  })

  it('very tall session reaches real bottom', () => {
    // 模拟几十 MB session：scrollHeight 远超 999999
    const els = { chat1: mockScrollEl(0, 5000000, 600) }
    const { restoreScroll } = makeApi(els)

    restoreScroll('chat1')
    // 不再被 999999 截断
    assert.strictEqual(els.chat1.scrollTop, 5000000 - 600) // 4,999,400
  })

  it('saveScroll ignores hidden 0x0 element (v-show=false) and preserves saved mid-way position', () => {
    const els = { chat1: mockScrollEl(420, 2000, 600) }
    const { saveScroll, restoreScroll, getSavedScroll, _syncCalled, _resetSync } = makeApi(els)

    // 先在可见态保存半路阅读位置
    saveScroll('chat1')
    const snapshot = getSavedScroll('chat1')
    assert.deepStrictEqual(snapshot, { scrollTop: 420, atBottom: false })
    // 返回浅拷贝，外部修改不得污染内部 Map
    snapshot.scrollTop = 9999
    snapshot.atBottom = true
    assert.deepStrictEqual(getSavedScroll('chat1'), { scrollTop: 420, atBottom: false })

    // 模拟 v-show="false" 隐藏态（0x0，scrollTop 被浏览器清零）
    els.chat1.clientHeight = 0
    els.chat1.scrollHeight = 0
    els.chat1.scrollTop = 0
    saveScroll('chat1')
    assert.deepStrictEqual(getSavedScroll('chat1'), { scrollTop: 420, atBottom: false })

    // 隐藏态调 restoreScroll 也必须早退，不得误刷 syncLayout
    _resetSync()
    restoreScroll('chat1')
    assert.strictEqual(_syncCalled(), false)

    // 恢复可见后，必须精准恢复到 420，而非跳回底部
    els.chat1.clientHeight = 600
    els.chat1.scrollHeight = 2000
    els.chat1.scrollTop = 0
    restoreScroll('chat1')
    assert.strictEqual(els.chat1.scrollTop, 420)
    assert.strictEqual(_syncCalled(), true)
    assert.strictEqual(getSavedScroll('nonexistent'), null)
  })
})

describe('useScrollBottom hidden-guard & split-width bottom pinning', () => {
  it('preserves state when hidden (0x0) and pins to bottom when width shrinks while at bottom', async () => {
    const { createRenderer, h, nextTick, ref, shallowRef } = await import('vue')
    const { useScrollBottom } = await import('../packages/agent/src/components/agentCommon/composables/useScrollBottom.js')

    const originalRO = globalThis.ResizeObserver
    const observedTargets = []
    const roCallbacks = []
    globalThis.ResizeObserver = class FakeResizeObserver {
      constructor(cb) { this.cb = cb; roCallbacks.push(cb) }
      observe(target) { observedTargets.push(target) }
      disconnect() {}
    }

    const innerChild = { tagName: 'DIV' }
    const el = {
      scrollTop: 1400,
      scrollHeight: 2000,
      clientHeight: 600,
      clientWidth: 1400,
      firstElementChild: innerChild,
      scrollTo({ top }) { this.scrollTop = top },
    }
    const containerRef = shallowRef(el)
    const atBottomRef = ref(true)
    let api = null

    const renderer = createRenderer({
      createElement: type => ({ type, children: [] }),
      createText: text => ({ text }),
      createComment: text => ({ text }),
      setText() {},
      setElementText() {},
      insert() {},
      remove() {},
      patchProp() {},
      parentNode: () => null,
      nextSibling: () => null,
    })
    const app = renderer.createApp({
      setup() {
        api = useScrollBottom(containerRef, { threshold: 200, atBottomRef })
        return () => h('div')
      },
    })

    try {
      app.mount({ type: 'root', children: [] })
      await nextTick()
      assert.ok(observedTargets.includes(el), 'must observe scroll container')
      assert.ok(observedTargets.includes(innerChild), 'must observe firstElementChild for reflow')

      // 初始在底部
      roCallbacks.forEach(cb => cb())
      assert.strictEqual(api.show.value, false)
      assert.strictEqual(atBottomRef.value, true)

      // 场景 A：全屏置底 -> 切分栏收窄宽度，内容折行导致 scrollHeight 暴涨，浏览器保持旧 scrollTop=1400
      el.clientWidth = 480
      el.scrollHeight = 3600
      roCallbacks.forEach(cb => cb())
      assert.strictEqual(el.scrollTop, 3000, '分栏收窄后必须立刻贴底（3600 - 600）')
      assert.strictEqual(api.show.value, false, '分栏贴底后不应弹出回底按钮')
      assert.strictEqual(atBottomRef.value, true)

      // 场景 B：紧随其后的内层重排再次增高（无新宽度变化），仍保持贴底
      el.scrollHeight = 3900
      roCallbacks.forEach(cb => cb())
      assert.strictEqual(el.scrollTop, 3300, '宽度变化后的延迟折行重排仍须贴底')
      assert.strictEqual(api.show.value, false)

      // 场景 C：用户向上滚动到半路阅读（scrollTop = 500 -> show = true）
      el.scrollTop = 500
      api.onScroll()
      assert.strictEqual(api.show.value, true)
      assert.strictEqual(atBottomRef.value, false)

      // 场景 D：切走触发 v-show="false"（0x0），ResizeObserver / onScroll / syncLayout 绝不得改写 show
      el.clientHeight = 0
      el.scrollHeight = 0
      el.clientWidth = 0
      el.scrollTop = 0
      roCallbacks.forEach(cb => cb())
      api.onScroll()
      api.syncLayout()
      assert.strictEqual(api.show.value, true, 'v-show=false 隐藏态不得将 show 错改回 false')
      assert.strictEqual(atBottomRef.value, false)

      // 场景 E：半路阅读时宽度变化，绝不自动滚到底部
      el.clientHeight = 600
      el.scrollHeight = 3900
      el.clientWidth = 960
      el.scrollTop = 500
      roCallbacks.forEach(cb => cb())
      assert.strictEqual(el.scrollTop, 500, '非置底态切分栏不得强制跳底')
      assert.strictEqual(api.show.value, true)
    } finally {
      app.unmount()
      globalThis.ResizeObserver = originalRO
    }
  })

  it('CliAgentPanelShell & simple chat MessageList wire scroll retention and split pinning', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
    const shell = fs.readFileSync(path.join(root, 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'), 'utf8')
    const chatList = fs.readFileSync(path.join(root, 'packages/agent/src/components/chat/MessageList.vue'), 'utf8')

    // CliAgentPanelShell: switchProject 先保存滚动、优先恢复 lastViewed、isPanelActive 恢复滚动
    assert.match(shell, /function switchProject\(id, preferredChat = null\) \{\s*if \(activeChatId\.value\) saveChatScroll\(activeChatId\.value\)\s*closeSplitSidebarDrawer\(\)/)
    assert.match(shell, /const targetId = lastViewed\?\.id \|\| running\?\.id \|\| getLatestChatId\(p\?\.chats \|\| \[\]\)/)
    assert.match(shell, /getSavedScroll: getSavedChatScroll/)
    assert.match(shell, /watch\(isPanelActive, \(active, prevActive\) => \{[\s\S]*if \(!prevActive && activeChatId\.value\) \{[\s\S]*restoreChatScroll\(activeChatId\.value\)/)

    // 简易对话 MessageList: 0x0 守卫、sessionId 滚动 Map、ResizeObserver 监听 listRef 与 innerRef
    assert.match(chatList, /function isHiddenEl\(el\) \{\s*return !el \|\| el\.clientHeight <= 0 \|\| el\.scrollHeight <= 0\s*\}/)
    assert.match(chatList, /const sessionScrollStates = new Map\(\)/)
    assert.match(chatList, /resizeObserver\.observe\(el\)/)
    assert.match(chatList, /if \(innerRef\.value\) resizeObserver\.observe\(innerRef\.value\)/)
    assert.match(chatList, /resizeObserver\?\.disconnect\(\)/)
  })
})
