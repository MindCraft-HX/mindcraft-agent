/**
 * useBrowserPreviewController 特征测试（验收反馈 #5）。
 *
 * 覆盖"+"新建 tab 语义：点击立即在 strip 落可见"新标签页"伪 tab（renderer
 * 本地占位，无原生 view），输入 URL 回车升级为真实 tab；空白 tab 不产生
 * 任何 viewEpoch 控制面噪声（visibility/bounds/focus/close 全跳过）。
 *
 * node 下跑 Vue 组合式：rAF/document/ResizeObserver 做最小桩；api 注入
 * 记录型 mock（previewOpen 按调用签发唯一 tabId/viewEpoch）。红线②（主
 * renderer 不接触预览 view DOM）不在此测——那是组件/驱动层契约。
 */

import assert from 'node:assert/strict'
import { describe, it, beforeEach } from 'node:test'
import { ref } from 'vue'
import { useBrowserPreviewController } from '../src/workbench/preview/useBrowserPreviewController.js'
import { isBlankPreviewTab } from '../src/workbench/preview/browserPreviewModel.mjs'

// ── 最小 DOM/定时桩（node 无 rAF/ResizeObserver） ────────────────────
let rAFCount = 0
globalThis.requestAnimationFrame = cb => {
  rAFCount += 1
  cb()
  return rAFCount
}
globalThis.cancelAnimationFrame = () => {}

// ── electronAPI mock（记录型；previewOpen 签发唯一 tabId） ────────────
function createApiMock() {
  const calls = []
  let tabSeq = 0
  const api = {
    previewOpen: async ({ url }) => {
      tabSeq += 1
      calls.push({ method: 'previewOpen', args: { url } })
      return { status: 'created', tabId: `t-real-${tabSeq}`, viewEpoch: tabSeq }
    },
    previewNavigate: async ({ tabId, url }) => {
      calls.push({ method: 'previewNavigate', args: { tabId, url } })
      return { status: 'applied', url }
    },
    previewSetVisibility: payload => {
      calls.push({ method: 'previewSetVisibility', args: payload })
      return { applied: true }
    },
    previewSetBounds: payload => {
      calls.push({ method: 'previewSetBounds', args: payload })
      return { applied: true }
    },
    previewFocus: payload => {
      calls.push({ method: 'previewFocus', args: payload })
      return { applied: true }
    },
    previewCloseTab: async ({ tabId }) => {
      calls.push({ method: 'previewCloseTab', args: { tabId } })
      return { status: 'closed' }
    },
  }
  return { api, calls }
}

function createHarness() {
  const { api, calls } = createApiMock()
  const surfaceState = ref({ visible: true, active: true })
  const viewportRef = ref({ getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 80 }) })
  const controller = useBrowserPreviewController({ surfaceState, viewportRef, api })
  return { controller, calls }
}

async function openUrlOnBlank(controller, url) {
  controller.addressInput.value = url
  return controller.submitAddress()
}

beforeEach(() => {
  rAFCount = 0
})

describe('验收反馈 #5："+" 立即建可见"新标签页"伪 tab', () => {
  it('newTab() 立即在 strip 落一个空白伪 tab 并激活', () => {
    const { controller, calls } = createHarness()
    assert.equal(controller.tabCount.value, 0)

    controller.newTab()

    assert.equal(controller.tabCount.value, 1)
    const tab = controller.activeTab.value
    assert.ok(tab.blank, '空白 tab 应带 blank 标记')
    assert.equal(tab.viewEpoch, null, '空白 tab 无原生 view（viewEpoch 缺失）')
    assert.equal(tab.url, '')
    assert.equal(controller.activeTabId.value, tab.tabId)
    // strip 投影：blank 标记跟随（2026-10-14 会话恢复功能为投影新增 restored 字段）
    assert.deepEqual(controller.tabs.value[0], {
      tabId: tab.tabId,
      viewEpoch: 0,
      blank: true,
      restored: false,
      url: '',
      title: '',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      error: null,
    })
    // 空白 tab 无原生 view：visibility/bounds/focus 控制面零提交
    assert.equal(calls.filter(c => c.method === 'previewSetVisibility').length, 0)
    assert.equal(calls.filter(c => c.method === 'previewSetBounds').length, 0)
    assert.equal(calls.filter(c => c.method === 'previewFocus').length, 0)
  })

  it('已在空白 tab 上重复 newTab() 不叠空白（仍 1 个 tab）', () => {
    const { controller } = createHarness()
    controller.newTab()
    controller.newTab()
    controller.newTab()
    assert.equal(controller.tabCount.value, 1)
  })

  it('submitAddress() 把空白 tab 升级为真实 tab（不残留空 tab）', async () => {
    const { controller, calls } = createHarness()
    controller.newTab()
    const blankId = controller.activeTabId.value

    const verdict = await openUrlOnBlank(controller, 'https://example.com')

    assert.equal(verdict.ok, true)
    assert.equal(calls.filter(c => c.method === 'previewOpen').length, 1)
    // 空白占位被移除，真实 tab 顶替
    assert.equal(controller.tabCount.value, 1)
    assert.equal(controller.activeTabId.value, 't-real-1')
    assert.equal(isBlankPreviewTab(controller.activeTab.value), false)
    assert.equal(controller.activeTab.value.viewEpoch, 1)
    assert.equal(controller.activeTab.value.url, 'https://example.com/')
    // 升级后对真实 tab 提交 visibility/bounds/focus（viewEpoch=1），无 viewEpoch=0 噪声
    const visCalls = calls.filter(c => c.method === 'previewSetVisibility')
    assert.ok(visCalls.length > 0, '真实 tab 应提交 visibility')
    assert.ok(visCalls.every(c => c.args.viewEpoch > 0), '空白 tab 不得提交 visibility')
    assert.ok(calls.filter(c => c.method === 'previewSetBounds').every(c => c.args.viewEpoch > 0))
    assert.ok(calls.filter(c => c.method === 'previewFocus').every(c => c.args.viewEpoch > 0))
    assert.notEqual(blankId, 't-real-1')
  })

  it('closeTab() 关闭空白 tab 不触达 previewCloseTab（main 无对应 view）', async () => {
    const { controller, calls } = createHarness()
    controller.newTab()
    const blankId = controller.activeTabId.value

    await controller.closeTab(blankId)

    assert.equal(calls.filter(c => c.method === 'previewCloseTab').length, 0)
    assert.equal(controller.tabCount.value, 1)
    // 全部关完回空白起始：strip 不空，落一个新的"新标签页"伪 tab
    assert.ok(controller.activeTab.value.blank)
  })

  it('closeTab() 关闭真实 tab 才调用 previewCloseTab', async () => {
    const { controller, calls } = createHarness()
    controller.newTab()
    await openUrlOnBlank(controller, 'https://example.com')
    const realId = controller.activeTabId.value

    await controller.closeTab(realId)

    assert.deepEqual(calls.filter(c => c.method === 'previewCloseTab').map(c => c.args.tabId), [realId])
  })

  it('focusBlankStart() 在空模块创建空白 tab；已有空白则复用', () => {
    const { controller } = createHarness()
    controller.focusBlankStart()
    assert.equal(controller.tabCount.value, 1)
    const firstId = controller.activeTabId.value
    controller.focusBlankStart()
    assert.equal(controller.tabCount.value, 1, '已有空白 tab 时不新建')
    assert.equal(controller.activeTabId.value, firstId)
  })

  it('8 上限：达限 newTab() 拒绝并提示（不叠第 9 个）', async () => {
    const { controller } = createHarness()
    for (let i = 0; i < 7; i += 1) {
      controller.newTab()
      await openUrlOnBlank(controller, `https://x${i}.example`)
    }
    assert.equal(controller.tabCount.value, 7)
    controller.newTab() // 7 真实 + 1 空白 = 8（空白允许，作为待输入占位）
    assert.equal(controller.tabCount.value, 8)
    // 切回真实 tab 后再点 +：达限拒绝并提示
    controller.activateTab('t-real-1')
    controller.newTab()
    assert.equal(controller.tabCount.value, 8)
    assert.equal(controller.statusMessage.value, 'preview.error.tabsLimit')
  })
})
