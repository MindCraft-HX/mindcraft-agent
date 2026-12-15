/**
 * useBrowserPreviewController 会话恢复（红线③修订）测试：
 * 重启后浏览器模块自动恢复上次打开的页签——懒加载占位（restore-N，
 * renderer 本地，永不发往 main），激活页签立即加载、其余首次激活时加载。
 *
 * 关键契约：
 * - 冷启动（main getState 无 tab）才恢复；渲染器重载（main 存活有 tabs）
 *   走既有 merge 不恢复；
 * - 恢复占位经 openUrl 原位升级（strip 序保持）；revealed 同 URL 去重
 *   → 丢占位合并（Chrome 式）；
 * - restore-N id 绝不进入任何 main 控制面（navigate/reload/close/
 *   visibility/bounds/focus）；
 * - 恢复期间抑制防抖写入；未恢复（无 payload/未来版本/竞态让位）不覆写存储。
 *
 * node 下跑 Vue 组合式：rAF 桩同步执行；api 注入记录型 mock
 * （previewOpen 按 URL 去重 → created/revealed；settings 为对象存储）。
 */

import assert from 'node:assert/strict'
import { describe, it, beforeEach } from 'node:test'
import { ref } from 'vue'
import { useBrowserPreviewController } from '../src/workbench/preview/useBrowserPreviewController.js'

// ── 最小 DOM 桩（node 无 rAF） ────────────────────────────────────────
let rAFCount = 0
globalThis.requestAnimationFrame = cb => {
  rAFCount += 1
  cb()
  return rAFCount
}
globalThis.cancelAnimationFrame = () => {}

const A_URL = 'https://a.example/'
const B_URL = 'https://b.example/docs'
const C_URL = 'http://c.example:8080/x?y=1'

/** 记录型 api mock：settings 对象存储 + previewOpen 按 URL 去重（created/revealed）。 */
function createHarness({
  store = {},
  mainState = null,
  failUrls = [],
  slowUrls = {},
  getSettingDelayMs = 0,
} = {}) {
  const calls = []
  const settings = { ...store }
  const failSet = new Set(failUrls)
  const slow = { ...slowUrls }
  let tabSeq = 0
  const openedByUrl = new Map()

  const api = {
    previewGetState: async () => mainState,
    getSetting: async key => {
      if (getSettingDelayMs) await new Promise(resolve => setTimeout(resolve, getSettingDelayMs))
      return settings[key]
    },
    setSetting: (key, value) => {
      settings[key] = value
      calls.push({ method: 'setSetting', args: { key, value } })
    },
    previewOpen: async ({ url }) => {
      // 调用即记录（慢 URL 只延迟应答，不延迟调用事实——双击守卫断言依赖）
      calls.push({ method: 'previewOpen', args: { url }, failed: failSet.has(url) })
      if (failSet.has(url)) return { status: 'error', code: 'open-failed', message: 'boom' }
      if (slow[url]) await new Promise(resolve => setTimeout(resolve, slow[url]))
      const existing = openedByUrl.get(url)
      if (existing) return { status: 'revealed', tabId: existing.tabId, viewEpoch: existing.viewEpoch }
      tabSeq += 1
      const identity = { tabId: `t-real-${tabSeq}`, viewEpoch: tabSeq }
      openedByUrl.set(url, identity)
      return { status: 'created', ...identity }
    },
    previewNavigate: async ({ tabId, url }) => {
      calls.push({ method: 'previewNavigate', args: { tabId, url } })
      return { status: 'applied', url }
    },
    previewReload: async ({ tabId }) => {
      calls.push({ method: 'previewReload', args: { tabId } })
      return { status: 'applied' }
    },
    previewBack: async ({ tabId }) => {
      calls.push({ method: 'previewBack', args: { tabId } })
      return { status: 'applied' }
    },
    previewForward: async ({ tabId }) => {
      calls.push({ method: 'previewForward', args: { tabId } })
      return { status: 'applied' }
    },
    previewStop: async ({ tabId }) => {
      calls.push({ method: 'previewStop', args: { tabId } })
      return { status: 'applied' }
    },
    previewDevTools: async ({ tabId }) => {
      calls.push({ method: 'previewDevTools', args: { tabId } })
      return { status: 'opened' }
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

  const surfaceState = ref({ visible: true, active: true })
  const viewportRef = ref({ getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 80 }) })
  const controller = useBrowserPreviewController({ surfaceState, viewportRef, api, persistDelayMs: 0 })
  return { controller, calls, settings }
}

async function settle(ms = 12) {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * 等到页签会话（openPreviewTabs）落盘次数达到 count 为止。
 * 恢复终笔走防抖定时器 setTimeout(persistDelayMs)，而恢复链路靠微任务推进；事件循环在
 * 「排定 settle 定时器」与「微任务排空」之间被换出十几毫秒时（契约门禁并发跑上百个测试
 * 进程就会出现），固定睡眠会在终笔之前醒来——断言读到的是初始存储值。落盘类断言以它为准。
 */
async function waitForTabsPersist(calls, count = 1, timeoutMs = 2000) {
  const persisted = () => calls.filter(call => call.method === 'setSetting' && call.args.key === 'openPreviewTabs').length
  const start = Date.now()
  while (persisted() < count) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`等待页签会话落盘超时：期望 ${count} 次，实际 ${persisted()} 次`)
    }
    await new Promise(resolve => setTimeout(resolve, 2))
  }
}

function openCalls(calls) {
  return calls.filter(call => call.method === 'previewOpen')
}

function tabIdsInMainCalls(calls) {
  const ids = []
  for (const call of calls) {
    if (call.method === 'setSetting') continue
    const id = call.args?.tabId
    if (typeof id === 'string') ids.push(id)
  }
  return ids
}

function savedSession(tabs, activeIndex) {
  return { version: 1, tabs, activeIndex }
}

beforeEach(() => {
  rAFCount = 0
})

describe('会话恢复：冷启动（main 无 tab）', () => {
  it('恢复 3 页签：占位 + 激活页签立即加载（原位替换保序，恰 1 次 previewOpen）', async () => {
    const { controller, calls, settings } = createHarness({
      store: {
        openPreviewTabs: savedSession([
          { url: A_URL, title: 'A' },
          { url: B_URL, title: 'B' },
          { url: C_URL, title: 'C' },
        ], 1),
      },
    })
    await settle()
    // 恢复终笔（归一化会话）落盘后再断言：见 waitForTabsPersist 的说明
    await waitForTabsPersist(calls)

    // strip 序保持恢复序；激活位（index 1）原位升级为真实 tab
    assert.deepEqual(controller.tabs.value.map(tab => tab.tabId), ['restore-1', 't-real-1', 'restore-3'])
    assert.deepEqual(controller.tabs.value.map(tab => tab.restored), [true, false, true])
    assert.deepEqual(controller.tabs.value.map(tab => tab.blank), [false, false, false])
    assert.equal(controller.activeTabId.value, 't-real-1')
    assert.equal(controller.addressInput.value, B_URL)
    // 懒加载：只有激活页签真正 previewOpen
    assert.equal(openCalls(calls).length, 1)
    assert.equal(openCalls(calls)[0].args.url, B_URL)
    // restore-N 永不进入任何 main 控制面
    assert.ok(tabIdsInMainCalls(calls).every(id => !id.startsWith('restore-')))
    // 恢复终笔（归一化会话）：3 条 URL、activeIndex 指向真实激活位
    assert.deepEqual(settings.openPreviewTabs, {
      version: 1,
      tabs: [
        { url: A_URL, title: 'A' },
        { url: B_URL, title: '' },
        { url: C_URL, title: 'C' },
      ],
      activeIndex: 1,
    })
  })

  it('后台恢复页签首次激活才加载（双击/在途 reload 只发一次 previewOpen）', async () => {
    const { controller, calls } = createHarness({
      store: {
        openPreviewTabs: savedSession([
          { url: A_URL, title: 'A' },
          { url: B_URL, title: 'B' },
        ], 0),
        // C 不在会话里，用作慢加载探针
      },
      slowUrls: { 'https://slow.example/': 40 },
    })
    await settle()
    assert.equal(openCalls(calls).length, 1) // 激活页签 A

    // B 为后台占位：激活 → 加载
    controller.activateTab('restore-2')
    assert.equal(openCalls(calls).filter(call => call.args.url === B_URL).length, 1)
    // 在途重复激活（同 tab 二次点击）不二次加载
    controller.activateTab('restore-2')
    await settle()
    assert.equal(openCalls(calls).filter(call => call.args.url === B_URL).length, 1)
    assert.deepEqual(controller.tabs.value.map(tab => tab.tabId), ['t-real-1', 't-real-2'])

    // 已激活真实 tab 上的动作不再走占位分支
    const reloadVerdict = await controller.reload()
    assert.equal(reloadVerdict.ok, true)
  })

  it('占位激活在途时 reload() 语义 = 继续加载（restored-pending），restore-N 不进 previewReload', async () => {
    const { controller, calls } = createHarness({
      store: { openPreviewTabs: savedSession([{ url: 'https://slow.example/', title: 'S' }, { url: A_URL, title: 'A' }], 1) },
      slowUrls: { 'https://slow.example/': 40 },
    })
    await settle()
    assert.equal(openCalls(calls).length, 1) // A（激活页签）已加载

    controller.activateTab('restore-1') // 慢加载在途
    const verdict = await controller.reload() // 占位激活 → restored-pending（语义 = 继续加载）
    assert.deepEqual(verdict, { ok: false, code: 'restored-pending' })
    // 在途 Set 守卫：reload 触发的 loadRestoredTab 不再叠加 previewOpen
    assert.equal(openCalls(calls).filter(call => call.args.url === 'https://slow.example/').length, 1)
    await settle(60)
    // 加载完成后占位已升级
    assert.equal(controller.tabs.value[0].tabId, 't-real-2')
    assert.ok(tabIdsInMainCalls(calls).every(id => !id.startsWith('restore-')))
  })

  it('恢复占位激活在途时地址栏提交新地址 → openUrl 原位升级（不进 previewNavigate）', async () => {
    const { controller, calls } = createHarness({
      store: { openPreviewTabs: savedSession([{ url: 'https://slow.example/', title: 'S' }, { url: A_URL, title: 'A' }], 1) },
      slowUrls: { 'https://slow.example/': 60 },
    })
    await settle()
    // A（激活页签）已加载为 t-real-1；切到慢加载占位 restore-1（60ms 在途）
    controller.activateTab('restore-1')
    // 在途期间地址栏提交另一地址：active 是恢复占位 → submitAddress 走 openUrl
    controller.addressInput.value = 'https://d.example/'
    await controller.submitAddress()
    assert.equal(calls.filter(call => call.method === 'previewNavigate').length, 0)
    // 占位被新真实 tab 原位顶替，restore-1 从 strip 消失
    assert.ok(controller.tabs.value.some(tab => tab.tabId === 't-real-2'))
    assert.ok(controller.tabs.value.every(tab => !tab.tabId.startsWith('restore-')))
    // 对照组：在真实 tab 上提交才走 previewNavigate
    controller.addressInput.value = 'https://nav.example/'
    await controller.submitAddress()
    assert.deepEqual(calls.filter(call => call.method === 'previewNavigate').map(call => call.args.url), ['https://nav.example/'])
  })

  it('恢复激活页签加载失败 → 丢占位回退最右占位；其上提交仍走 openUrl', async () => {
    const { controller, calls } = createHarness({
      store: { openPreviewTabs: savedSession([{ url: A_URL, title: 'A' }, { url: B_URL, title: 'B' }, { url: C_URL, title: 'C' }], 1) },
      failUrls: [B_URL],
    })
    await settle()
    // restore-2（B）加载失败被移除；回退最右 restore-3（仍是占位）
    assert.deepEqual(controller.tabs.value.map(tab => tab.tabId), ['restore-1', 'restore-3'])
    assert.equal(controller.activeTabId.value, 'restore-3')
    // 在占位 active 上提交新地址：走 openUrl（原位升级），不进 previewNavigate
    //（失败的 previewOpen 不签发 tabId，d 是本测试首个成功的 open → t-real-1）
    controller.addressInput.value = 'https://d.example/'
    await controller.submitAddress()
    assert.deepEqual(controller.tabs.value.map(tab => tab.tabId), ['restore-1', 't-real-1'])
    assert.equal(controller.activeTabId.value, 't-real-1')
    assert.equal(calls.filter(call => call.method === 'previewNavigate').length, 0)
    assert.ok(tabIdsInMainCalls(calls).every(id => !id.startsWith('restore-')))
  })

  it('revealed 去重：恢复会话中的重复 URL 合并到既有真实 tab（条数减一）', async () => {
    const { controller, calls } = createHarness({
      store: { openPreviewTabs: savedSession([{ url: A_URL, title: 'A' }, { url: B_URL, title: 'B' }, { url: A_URL, title: 'A' }], 0) },
    })
    await settle()
    assert.equal(openCalls(calls).length, 1) // restore-1（A）加载
    controller.activateTab('restore-3') // 又一个 A → main revealed
    await settle()
    assert.equal(openCalls(calls).length, 2)
    assert.equal(openCalls(calls)[1].args.url, A_URL)
    // 占位被丢弃、聚焦既有 t-real-1；strip 只剩 2 条
    assert.deepEqual(controller.tabs.value.map(tab => tab.tabId), ['t-real-1', 'restore-2'])
    assert.equal(controller.activeTabId.value, 't-real-1')
  })

  it('legacy v0 会话：非法 URL 清洗丢弃 + activeIndex 越界钳最右', async () => {
    const { controller, calls } = createHarness({
      store: {
        openPreviewTabs: {
          tabs: [
            { url: 'ftp://files.example/x', title: 'ftp' },
            { url: A_URL, title: 'A', tabId: 'stale-main-id' },
            { url: 'javascript:alert(1)' },
          ],
          activeIndex: 9,
        },
      },
    })
    await settle()
    assert.equal(controller.tabCount.value, 1)
    assert.equal(openCalls(calls).length, 1)
    assert.equal(openCalls(calls)[0].args.url, A_URL)
    assert.equal(controller.tabs.value[0].tabId, 't-real-1')
  })

  it('空白会话（上次全关）不复活：空白起始可用', async () => {
    const { controller, calls, settings } = createHarness({
      store: { openPreviewTabs: savedSession([], -1) },
    })
    await settle()
    assert.equal(controller.tabCount.value, 0)
    assert.equal(openCalls(calls).length, 0)
    controller.focusBlankStart()
    assert.equal(controller.tabCount.value, 1)
    assert.ok(controller.activeTab.value.blank)
    await settle()
    // 空白 tab 无 URL：终笔仍是空会话（下次启动依旧空白起始）
    assert.deepEqual(settings.openPreviewTabs, { version: 1, tabs: [], activeIndex: -1 })
  })

  it('未来版本 payload：不恢复且不被空会话覆写（存储原样保留）', async () => {
    const futurePayload = { version: 99, tabs: [{ url: A_URL, title: 'A' }], activeIndex: 0 }
    const { controller, calls, settings } = createHarness({ store: { openPreviewTabs: futurePayload } })
    await settle()
    assert.equal(controller.tabCount.value, 0)
    assert.equal(openCalls(calls).length, 0)
    assert.deepEqual(settings.openPreviewTabs, futurePayload, '未来版本 payload 必须原样保留')
    assert.equal(calls.filter(call => call.method === 'setSetting' && call.args.key === 'openPreviewTabs').length, 0)
  })
})

describe('会话恢复：不恢复的场景', () => {
  it('渲染器重载（main 存活有 tabs）→ 走既有 merge，不落 restore 占位', async () => {
    const mainTab = { tabId: 't-a', viewEpoch: 1, url: A_URL, title: 'A', loading: false, canGoBack: false, canGoForward: false, error: null }
    const { controller, calls } = createHarness({
      store: {
        openPreviewTabs: savedSession([
          { url: A_URL, title: 'A' },
          { url: B_URL, title: 'B' },
        ], 1),
      },
      mainState: { tabs: [mainTab], activeTabId: 't-a' },
    })
    await settle()
    assert.deepEqual(controller.tabs.value.map(tab => tab.tabId), ['t-a'])
    assert.equal(controller.activeTabId.value, 't-a')
    assert.equal(controller.addressInput.value, A_URL)
    assert.equal(openCalls(calls).length, 0, '重载场景不新开 view')
  })

  it('恢复读取期间 intent 先到（竞态）→ 恢复让位，不叠 restore 占位', async () => {
    const { controller, calls } = createHarness({
      store: {
        openPreviewTabs: savedSession([{ url: A_URL, title: 'A' }, { url: B_URL, title: 'B' }], 0),
      },
      getSettingDelayMs: 40,
    })
    // getSetting 尚未返回（40ms 延迟），intent 先行打开
    await controller.openUrl('https://race.example/')
    await settle(80)
    assert.equal(controller.tabCount.value, 1)
    assert.equal(controller.activeTabId.value, 't-real-1')
    assert.ok(controller.tabs.value.every(tab => !tab.tabId.startsWith('restore-')))
    assert.ok(tabIdsInMainCalls(calls).every(id => !id.startsWith('restore-')))
  })
})
