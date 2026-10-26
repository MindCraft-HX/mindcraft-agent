/**
 * useBrowserPreviewController 浏览历史（红线③修订）测试：
 * 「记录浏览历史」默认开、可关可清（settings 键 previewHistoryEnabled /
 * previewHistory，上限 200）。两个记录钩子：openUrl 成功后 + applyState
 * 的 url 变化（地址栏导航/页内跳转/重定向统一覆盖）；相邻同 URL 去重在
 * 契约层（browserPreviewPersistence）吸收双发。
 *
 * 关键契约：
 * - 开关关 → 两个钩子都不记录（数据保留，清空才删）；
 * - 设置页开关经 window 事件 mindcraft-preview-history-changed 即时刷新
 *  （设置弹窗遮罩下无可见性变化）；
 * - removeHistoryEntry / clearHistory 立即落盘（不走防抖）；
 * - URL 绝不落日志；持久化只有 previewHistory / previewHistoryEnabled 两个键。
 */

import assert from 'node:assert/strict'
import { describe, it, beforeEach, afterEach } from 'node:test'
import { ref } from 'vue'
import { useBrowserPreviewController } from '../src/workbench/preview/useBrowserPreviewController.js'
import { PREVIEW_HISTORY_LIMITS } from '../src/workbench/preview/browserPreviewPersistence.mjs'

// ── 最小 DOM 桩（node 无 rAF） ────────────────────────────────────────
globalThis.requestAnimationFrame = cb => {
  cb()
  return 1
}
globalThis.cancelAnimationFrame = () => {}

// ── window 桩：捕获设置页事件监听（node 无 window） ────────────────────
const windowListeners = new Map()
globalThis.window = {
  addEventListener: (name, handler) => {
    const list = windowListeners.get(name) || []
    list.push(handler)
    windowListeners.set(name, list)
  },
  removeEventListener: (name, handler) => {
    const list = (windowListeners.get(name) || []).filter(item => item !== handler)
    windowListeners.set(name, list)
  },
}
function dispatchWindowEvent(name) {
  for (const handler of windowListeners.get(name) || []) handler()
}

const HISTORY_CHANGED_EVENT = 'mindcraft-preview-history-changed'
const A_URL = 'https://a.example/'
const B_URL = 'https://b.example/docs'

function createHarness({ store = {} } = {}) {
  const calls = []
  const settings = { ...store }
  let tabSeq = 0
  let stateHandler = null
  const api = {
    previewGetState: async () => null,
    getSetting: async key => settings[key],
    setSetting: (key, value) => {
      settings[key] = value
      calls.push({ method: 'setSetting', args: { key, value } })
    },
    onPreviewViewState: handler => {
      stateHandler = handler
      return () => { stateHandler = null }
    },
    onPreviewViewError: () => () => {},
    previewOpen: async ({ url }) => {
      tabSeq += 1
      calls.push({ method: 'previewOpen', args: { url } })
      return { status: 'created', tabId: `t-real-${tabSeq}`, viewEpoch: tabSeq }
    },
    previewNavigate: async ({ tabId, url }) => {
      calls.push({ method: 'previewNavigate', args: { tabId, url } })
      return { status: 'applied', url }
    },
    previewSetVisibility: () => {},
    previewSetBounds: () => {},
    previewFocus: () => {},
    previewCloseTab: async () => ({ status: 'closed' }),
  }
  const surfaceState = ref({ visible: true, active: true })
  const viewportRef = ref({ getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 80 }) })
  const controller = useBrowserPreviewController({ surfaceState, viewportRef, api, persistDelayMs: 0 })
  return {
    controller,
    calls,
    settings,
    /** 模拟 main 下发的 STATE 单播 */
    pushState: state => stateHandler?.({ state }),
  }
}

async function settle(ms = 12) {
  await new Promise(resolve => setTimeout(resolve, ms))
}

function historyWriteCalls(calls) {
  return calls.filter(call => call.method === 'setSetting' && call.args.key === 'previewHistory')
}

function storedEntries(settings) {
  return settings.previewHistory?.entries || []
}

beforeEach(() => {
  windowListeners.clear()
})

afterEach(() => {
  windowListeners.clear()
})

describe('浏览历史记录钩子', () => {
  it('openUrl 记录规范化 URL（空标题，STATE 稍后补齐）并防抖落盘', async () => {
    const { controller, settings } = createHarness()
    await settle()
    await controller.openUrl('https://a.example')
    await settle()
    assert.equal(storedEntries(settings).length, 1)
    assert.equal(storedEntries(settings)[0].url, A_URL)
    assert.equal(storedEntries(settings)[0].title, '')
    assert.ok(storedEntries(settings)[0].visitedAt > 0)
  })

  it('STATE url 变化记录新导航；同 URL STATE 不重复；仅 title 变 → 补齐栈顶', async () => {
    const { controller, settings, pushState } = createHarness()
    await settle()
    await controller.openUrl('https://a.example')
    await settle()
    assert.equal(storedEntries(settings).length, 1)

    // 同 URL 的 STATE（did-navigate 重放）：不重复记录
    pushState({ tabId: 't-real-1', url: A_URL })
    // 标题晚到：仅补齐栈顶条目标题
    pushState({ tabId: 't-real-1', url: A_URL, title: 'Page A' })
    await settle()
    assert.equal(storedEntries(settings).length, 1)
    assert.equal(storedEntries(settings)[0].title, 'Page A')

    // 页内跳转（url 变）→ 新条目
    pushState({ tabId: 't-real-1', url: 'https://a.example/page2', title: 'Page A' })
    await settle()
    assert.equal(storedEntries(settings).length, 2)
    assert.equal(storedEntries(settings)[0].url, 'https://a.example/page2')

    // 未知 tab 的 STATE（renderer 无记录）→ 只种本地记录，不写历史
    pushState({ tabId: 't-unknown', url: 'https://z.example/' })
    await settle()
    assert.equal(storedEntries(settings).length, 2)
  })

  it('200 上限截断最旧', async () => {
    const entries = []
    for (let i = 0; i < PREVIEW_HISTORY_LIMITS.MAX_ENTRIES; i += 1) {
      entries.push({ url: `https://h${i}.example/`, title: `T${i}`, visitedAt: 1000 + i })
    }
    const { controller, settings } = createHarness({ store: { previewHistory: { version: 1, entries } } })
    await settle()
    await controller.openUrl('https://cap.example')
    await settle()
    assert.equal(storedEntries(settings).length, PREVIEW_HISTORY_LIMITS.MAX_ENTRIES)
    assert.equal(storedEntries(settings)[0].url, 'https://cap.example/')
    assert.equal(storedEntries(settings)[199].url, 'https://h198.example/')
  })

  it('historyList 投影给空白页（最新在前，host 兜底标题）', async () => {
    const { controller } = createHarness({
      store: {
        previewHistory: {
          version: 1,
          entries: [
            { url: B_URL, title: 'B 文档', visitedAt: 200 },
            { url: A_URL, title: '', visitedAt: 100 },
          ],
        },
      },
    })
    await settle()
    const list = controller.historyList.value
    assert.deepEqual(list.map(item => [item.url, item.title, item.host]), [
      [B_URL, 'B 文档', 'b.example'],
      [A_URL, 'a.example', 'a.example'],
    ])
    assert.equal(list[0].path, '/docs')
    assert.ok(list.every(item => item.visitedAt > 0))
  })
})

describe('「记录浏览历史」开关', () => {
  it('预设关（previewHistoryEnabled=false）：两个钩子均不记录，已存数据保留', async () => {
    const seeded = {
      version: 1,
      entries: [
        { url: B_URL, title: 'B', visitedAt: 200 },
        { url: A_URL, title: 'A', visitedAt: 100 },
      ],
    }
    const { controller, calls, settings, pushState } = createHarness({
      store: { previewHistory: seeded, previewHistoryEnabled: false },
    })
    await settle()
    assert.equal(controller.historyEnabled.value, false)

    await controller.openUrl('https://off.example')
    await settle()
    pushState({ tabId: 't-real-1', url: 'https://off.example/x' })
    await settle()
    // 冻结：不新增、不改写、无任何 previewHistory 落盘
    assert.deepEqual(settings.previewHistory, seeded)
    assert.equal(historyWriteCalls(calls).length, 0)
  })

  it('设置页事件即时刷新：关 → 停止记录；开回 → 恢复记录', async () => {
    const { controller, settings } = createHarness()
    await settle()
    assert.equal(controller.historyEnabled.value, true)

    // 设置页关闭开关 → 派发事件 → 模块即时感知
    settings.previewHistoryEnabled = false
    dispatchWindowEvent(HISTORY_CHANGED_EVENT)
    await settle()
    assert.equal(controller.historyEnabled.value, false)
    await controller.openUrl('https://paused.example')
    await settle()
    assert.equal(storedEntries(settings).length, 0)

    // 开回 → 恢复记录
    settings.previewHistoryEnabled = true
    dispatchWindowEvent(HISTORY_CHANGED_EVENT)
    await settle()
    assert.equal(controller.historyEnabled.value, true)
    await controller.openUrl('https://resumed.example')
    await settle()
    assert.equal(storedEntries(settings).length, 1)
    assert.equal(storedEntries(settings)[0].url, 'https://resumed.example/')
  })
})

describe('历史删除入口（立即落盘，不走防抖）', () => {
  it('removeHistoryEntry(url) 同步删除该 URL 全部条目', async () => {
    const { controller, settings } = createHarness({
      store: {
        previewHistory: {
          version: 1,
          entries: [
            { url: B_URL, title: 'B', visitedAt: 300 },
            { url: A_URL, title: 'A 新', visitedAt: 200 },
            { url: A_URL, title: 'A 旧', visitedAt: 100 },
          ],
        },
      },
    })
    await settle()
    controller.removeHistoryEntry(A_URL)
    // 立即（无 settle）：同 URL 两条全删
    assert.deepEqual(storedEntries(settings).map(entry => entry.url), [B_URL])
    assert.equal(controller.historyList.value.length, 1)
  })

  it('clearHistory() 同步清空', async () => {
    const { controller, settings } = createHarness({
      store: { previewHistory: { version: 1, entries: [{ url: B_URL, title: 'B', visitedAt: 1 }] } },
    })
    await settle()
    controller.clearHistory()
    assert.deepEqual(settings.previewHistory, { version: 1, entries: [] })
    assert.equal(controller.historyList.value.length, 0)
  })
})
