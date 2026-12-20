import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createWorkbenchNavigationAdapter,
  LEGACY_DOCUMENT_HOME_RESOURCE_ID,
} from '../src/workbench/workbenchNavigationAdapter.mjs'
import {
  AGENT_ITEM_ID,
  CHAT_ITEM_ID,
  DOCUMENT_HOME_ITEM_ID,
  WEB_PREVIEW_ITEM_ID,
  createWorkbenchRegistry,
} from '../src/workbench/workbenchRegistry.mjs'
import {
  createDefaultLayout,
  MAX_WORKBENCH_ITEMS,
  openItem,
  PRIMARY_GROUP_ID,
  SECONDARY_GROUP_ID,
  setLayoutMode,
} from '../src/workbench/layoutModel.mjs'
import { setWorkbenchNotifier } from '../src/workbench/workbenchNotices.mjs'
import { createWorkbenchStore } from '../src/workbench/workbenchStore.mjs'

// 模拟真实 registry 的 activateWhenBound 语义：已绑定 → 转发 activate 并归一
// 结果；未绑定 → deferred:true（真实实现排队，此处 harness 不需要真实队列）。
function forwardingRegistry(resolveAdapter) {
  return {
    resolveAdapter,
    // 与真实 registry.activateWhenBound 同语义：已绑定 → 转发 activate 并归一
    // accepted（兼容 { accepted } 与 controller verdict { ok, code }）；未绑定
    // → deferred:true（真实实现排队，此处 harness 不需要真实队列）。
    activateWhenBound(itemId, context) {
      const adapter = this.resolveAdapter(itemId)
      if (!adapter) return Promise.resolve({ accepted: true, deferred: true })
      return Promise.resolve()
        .then(() => adapter.activate(context))
        .then(result => {
          const verdict = result && typeof result === 'object' ? result : {}
          const accepted = typeof verdict.accepted === 'boolean' ? verdict.accepted
            : typeof verdict.ok === 'boolean' ? verdict.ok
              : true
          return { ...verdict, accepted, deferred: false }
        })
        .catch(error => ({ accepted: false, reason: error?.message || 'activation-failed', deferred: false }))
    },
  }
}

function createHarness({ layout = null } = {}) {
  const calls = { push: [], open: [], agentActivate: [], chatActivate: [], previewActivate: [], notify: [] }
  const router = {
    async push(route) { calls.push.push(route) },
  }
  const store = {
    getSnapshot() { return { layout: layout || createDefaultLayout() } },
    open(itemId, item, opts) { calls.open.push({ itemId, item, opts }) },
  }
  const registry = forwardingRegistry(itemId => {
    if (itemId === AGENT_ITEM_ID) return { activate: context => calls.agentActivate.push(context) }
    if (itemId === CHAT_ITEM_ID) return { activate: async context => { calls.chatActivate.push(context) } }
    if (itemId === WEB_PREVIEW_ITEM_ID) return { activate: async context => { calls.previewActivate.push(context) } }
    return null
  })
  const adapter = createWorkbenchNavigationAdapter({ router, store, registry })
  setWorkbenchNotifier(reason => calls.notify.push(reason))
  return { adapter, calls }
}

let seq = 0
function intent(partial) {
  return { requestId: `test-${Date.now()}-${++seq}`, source: 'test', ...partial }
}

test('focus-agent：router.push 落在 codeHub 且 store.open 激活 agent slot', async () => {
  const { adapter, calls } = createHarness()
  const result = await adapter.dispatch(intent({ type: 'focus-agent' }))
  assert.equal(result.accepted, true)
  assert.deepEqual(calls.push, [{ path: '/main/codeHub' }])
  assert.deepEqual(calls.open, [{
    itemId: AGENT_ITEM_ID,
    item: { type: 'agent', singleton: true },
    opts: { target: 'active' },
  }])
  assert.deepEqual(calls.agentActivate, [])
})

test('focus-agent 带 agentTarget：项目激活委托 agent adapter，target=beside 透传', async () => {
  const { adapter, calls } = createHarness()
  const result = await adapter.dispatch(intent({
    type: 'focus-agent',
    target: 'beside',
    agentTarget: { agent: 'claudeCode', projectId: 'claude:1' },
  }))
  assert.equal(result.accepted, true)
  assert.deepEqual(calls.push, [{ path: '/main/codeHub', query: { agent: 'claudeCode', projectId: 'claude:1' } }])
  assert.equal(calls.open[0].opts.target, 'beside')
  assert.deepEqual(calls.agentActivate, [{
    projectId: 'claude:1',
    agentTarget: { agent: 'claudeCode', projectId: 'claude:1', chatId: '', sessionId: '' },
  }])
})

test('focus-chat：store.open chat + sessionId 经 chat adapter 激活', async () => {
  const { adapter, calls } = createHarness()
  const result = await adapter.dispatch(intent({
    type: 'focus-chat',
    chatTarget: { sessionId: 'chat-9' },
  }))
  assert.equal(result.accepted, true)
  // 单一工作区（边界6b）：侧栏"对话"点击 = 跳回 /main/codeHub 并聚焦 chat 模块 tab
  assert.deepEqual(calls.push, [{ path: '/main/codeHub' }])
  assert.deepEqual(calls.open, [{
    itemId: CHAT_ITEM_ID,
    item: { type: 'chat', singleton: true },
    opts: { target: 'active' },
  }])
  assert.deepEqual(calls.chatActivate, [{ chatTarget: { sessionId: 'chat-9' } }])
})

test('open-document legacy 占位 resourceId → document:home 模块 tab', async () => {
  const { adapter, calls } = createHarness()
  const result = await adapter.dispatch(intent({
    type: 'open-document',
    resourceId: LEGACY_DOCUMENT_HOME_RESOURCE_ID,
  }))
  assert.equal(result.accepted, true)
  // 单一工作区（边界6b）：侧栏"文档"点击 = 跳回 /main/codeHub 并聚焦文档模块 tab
  assert.deepEqual(calls.push, [{ path: '/main/codeHub' }])
  assert.deepEqual(calls.open, [{
    itemId: DOCUMENT_HOME_ITEM_ID,
    item: { type: 'document-home', singleton: true },
    opts: { target: 'beside' },
  }])
})

test('open-document 真实路径 → 聚焦 document:home 模块（边界6a：文件经 md-content 通道交付）', async () => {
  const { adapter, calls } = createHarness()
  const result = await adapter.dispatch(intent({ type: 'open-document', resourceId: 'D:/repo/a.md' }))
  assert.equal(result.accepted, true)
  assert.deepEqual(calls.open, [{
    itemId: DOCUMENT_HOME_ITEM_ID,
    item: { type: 'document-home', singleton: true },
    opts: { target: 'beside' },
  }])
  // target=beside 透传（模块级拆分语义）
  const beside = createHarness()
  const besideResult = await beside.adapter.dispatch(intent({
    type: 'open-document',
    target: 'beside',
    resourceId: 'D:/repo/a.md',
  }))
  assert.equal(besideResult.accepted, true)
  assert.equal(beside.calls.open[0].opts.target, 'beside')
})

test('open-preview（P8）：store.open web:preview + 归一化 URL 经 browser adapter 激活', async () => {
  const { adapter, calls } = createHarness()
  const result = await adapter.dispatch(intent({
    type: 'open-preview',
    target: 'beside',
    url: 'localhost:5173',
  }))
  assert.equal(result.accepted, true)
  // 单一工作区（边界6b）：跳回工作区并聚焦浏览器模块 tab
  assert.deepEqual(calls.push, [{ path: '/main/codeHub' }])
  assert.deepEqual(calls.open, [{
    itemId: WEB_PREVIEW_ITEM_ID,
    item: { type: 'web-preview', singleton: true },
    opts: { target: 'beside' },
  }])
  // URL 已在 intent 层归一化（无 scheme 补 http://），原样交给浏览器模块
  assert.deepEqual(calls.previewActivate, [{ url: 'http://localhost:5173/' }])
})

test('open-preview 非法 URL（P5：file:// 等）→ intent 无效，不触达 store/browser', async () => {
  const { adapter, calls } = createHarness()
  const result = await adapter.dispatch(intent({ type: 'open-preview', url: 'file:///C:/x.html' }))
  assert.equal(result.accepted, false)
  assert.equal(result.reason, 'invalid-intent')
  assert.deepEqual(calls.open, [])
  assert.deepEqual(calls.previewActivate, [])
  assert.deepEqual(calls.push, [])
})

test('open-preview 无 URL（P1/P4：侧栏"浏览器"入口空白起始页）→ 聚焦模块但不激活 URL', async () => {
  const { adapter, calls } = createHarness()
  const result = await adapter.dispatch(intent({ type: 'open-preview', target: 'beside' }))
  assert.equal(result.accepted, true)
  // 只 open 模块 tab（空白起始态，P4），不调用 adapter.activate（无 URL 不建原生 view）
  assert.deepEqual(calls.open, [{
    itemId: WEB_PREVIEW_ITEM_ID,
    item: { type: 'web-preview', singleton: true },
    opts: { target: 'beside' },
  }])
  assert.deepEqual(calls.previewActivate, [])
})

test('open-preview 无 URL + beside（侧栏“浏览器”入口）：split ↔ content 三态切换，未打开时 beside 打开', async () => {
  const calls = { open: [], setLayoutMode: [], previewActivate: [] }
  const router = { async push() {} }
  const store = {
    getSnapshot() { return { layout: this._layout } },
    open(itemId, item, opts) {
      calls.open.push({ itemId, item, opts })
    },
    setLayoutMode(mode) {
      calls.setLayoutMode.push(mode)
      this._layout = setLayoutMode(this._layout, mode)
    },
  }
  store._layout = openItem(createDefaultLayout(), WEB_PREVIEW_ITEM_ID, { type: 'web-preview', singleton: true }, { target: 'beside' })
  const registry = forwardingRegistry(itemId => (
    itemId === WEB_PREVIEW_ITEM_ID
      ? { activate: async context => { calls.previewActivate.push(context) } }
      : null
  ))
  const adapter = createWorkbenchNavigationAdapter({ router, store, registry })
  setWorkbenchNotifier(() => {})

  // 浏览器在 secondary 且是 active tab → content（右侧全屏，持久化三态）
  // 无 URL 不激活 browser adapter
  const result = await adapter.dispatch(intent({ type: 'open-preview', target: 'beside' }))
  assert.equal(result.accepted, true)
  assert.deepEqual(calls.setLayoutMode, ['content'])
  assert.equal(store._layout.ui.layoutMode, 'content')
  assert.deepEqual(calls.open, [])
  assert.deepEqual(calls.previewActivate, [])

  // 全屏态再点 = 回分栏（split）
  calls.setLayoutMode.length = 0
  const second = await adapter.dispatch(intent({ type: 'open-preview', target: 'beside' }))
  assert.equal(second.accepted, true)
  assert.deepEqual(calls.setLayoutMode, ['split'])
  assert.equal(store._layout.ui.layoutMode, 'split')
  assert.deepEqual(calls.open, [])

  // 浏览器不在布局 → beside 打开（reveal/open 分支收口进 toggleItemPagedCommand）
  calls.open.length = 0
  store._layout = createDefaultLayout()
  const fourth = await adapter.dispatch(intent({ type: 'open-preview', target: 'beside' }))
  assert.equal(fourth.accepted, true)
  assert.deepEqual(calls.open, [{
    itemId: WEB_PREVIEW_ITEM_ID,
    item: { type: 'web-preview', singleton: true },
    opts: { target: 'beside' },
  }])
})

test('open-preview 带 URL 不 toggle（验收 Q1：模块在 secondary 时 URL 打开只 reveal + 交付）', async () => {
  const calls = { push: [], open: [], previewActivate: [] }
  // 浏览器在 secondary active 时带 URL 打开：不得 toggle（Q1），也不触发 D3 的
  // 强制回分屏（已在分屏）——move 若被调用即抛错。primary 场景见 D3 用例。
  const storeWithMove = {
    getSnapshot() { return { layout: this._layout } },
    open(itemId, item, opts) { calls.open.push({ itemId, item, opts }) },
    move(itemId, targetGroupId) { throw new Error('带 URL 的 open-preview 不得触发 move') },
  }
  storeWithMove._layout = openItem(createDefaultLayout(), WEB_PREVIEW_ITEM_ID, { type: 'web-preview', singleton: true }, { target: 'beside' })
  const registry = forwardingRegistry(itemId => (
    itemId === WEB_PREVIEW_ITEM_ID
      ? { activate: async context => { calls.previewActivate.push(context) } }
      : null
  ))
  const adapter2 = createWorkbenchNavigationAdapter({ router: { async push() {} }, store: storeWithMove, registry })
  setWorkbenchNotifier(() => {})
  const result = await adapter2.dispatch(intent({ type: 'open-preview', target: 'beside', url: 'https://example.com/p' }))
  assert.equal(result.accepted, true)
  // 已存在 → reveal（beside open），URL 原样交付 adapter
  assert.deepEqual(calls.open, [{
    itemId: WEB_PREVIEW_ITEM_ID,
    item: { type: 'web-preview', singleton: true },
    opts: { target: 'beside' },
  }])
  assert.deepEqual(calls.previewActivate, [{ url: 'https://example.com/p' }])
})

test('open-preview 带 URL（D3）：模块在分栏（split）→ 保持分栏并交付 URL，不触发切换', async () => {
  const calls = { push: [], open: [], setLayoutMode: [], previewActivate: [] }
  const store = {
    getSnapshot() { return { layout: this._layout } },
    open(itemId, item, opts) { calls.open.push({ itemId, item, opts }) },
    setLayoutMode(mode) { calls.setLayoutMode.push(mode); this._layout = setLayoutMode(this._layout, mode) },
  }
  store._layout = openItem(createDefaultLayout(), WEB_PREVIEW_ITEM_ID, { type: 'web-preview', singleton: true }, { target: 'beside' })
  assert.equal(store._layout.ui.layoutMode, 'split')
  const registry = forwardingRegistry(itemId => (
    itemId === WEB_PREVIEW_ITEM_ID
      ? { activate: async context => { calls.previewActivate.push(context) } }
      : null
  ))
  const adapter = createWorkbenchNavigationAdapter({ router: { async push() {} }, store, registry })
  setWorkbenchNotifier(() => {})
  const result = await adapter.dispatch(intent({ type: 'open-preview', target: 'beside', url: 'https://example.com/d3' }))
  assert.equal(result.accepted, true)
  assert.deepEqual(calls.setLayoutMode, [])
  assert.deepEqual(calls.open, [{
    itemId: WEB_PREVIEW_ITEM_ID,
    item: { type: 'web-preview', singleton: true },
    opts: { target: 'beside' },
  }])
  assert.deepEqual(calls.previewActivate, [{ url: 'https://example.com/d3' }])
})

test('open-preview 带 URL（D3）：内容全屏（content）→ 退出右侧全屏回分栏再交付 URL', async () => {
  const calls = { push: [], open: [], setLayoutMode: [], previewActivate: [] }
  const store = {
    getSnapshot() { return { layout: this._layout } },
    open(itemId, item, opts) { calls.open.push({ itemId, item, opts }) },
    setLayoutMode(mode) { calls.setLayoutMode.push(mode); this._layout = setLayoutMode(this._layout, mode) },
  }
  const base = openItem(createDefaultLayout(), WEB_PREVIEW_ITEM_ID, { type: 'web-preview', singleton: true }, { target: 'beside' })
  store._layout = setLayoutMode(base, 'content')
  const registry = forwardingRegistry(itemId => (
    itemId === WEB_PREVIEW_ITEM_ID
      ? { activate: async context => { calls.previewActivate.push(context) } }
      : null
  ))
  const adapter = createWorkbenchNavigationAdapter({ router: { async push() {} }, store, registry })
  setWorkbenchNotifier(() => {})
  const result = await adapter.dispatch(intent({ type: 'open-preview', target: 'beside', url: 'https://example.com/d3-fullscreen' }))
  assert.equal(result.accepted, true)
  assert.deepEqual(calls.setLayoutMode, ['split'], 'D3：全屏打开 URL 必须回到分栏')
  assert.equal(store._layout.ui.layoutMode, 'split')
  assert.deepEqual(calls.previewActivate, [{ url: 'https://example.com/d3-fullscreen' }])
})

test('open-preview 首次打开（B4/P8）：adapter 未绑定 → 激活排队，绑定后排空交付', async () => {
  // 真实 registry：首次打开 web:preview 时组件尚未挂载（adapter 未绑定），
  // URL 不得静默丢失——activateWhenBound 排队，bindAdapter 后排空
  const calls = { push: [], open: [], previewActivate: [] }
  const router = { async push(route) { calls.push.push(route) } }
  const store = {
    getSnapshot() { return { layout: createDefaultLayout() } },
    open(itemId, item, opts) { calls.open.push({ itemId, item, opts }) },
  }
  const registry = createWorkbenchRegistry()
  const adapter = createWorkbenchNavigationAdapter({ router, store, registry })

  // 未绑定（模块首次打开）：dispatch 接受，URL 排队不丢
  const result = await adapter.dispatch(intent({
    type: 'open-preview', target: 'beside', url: 'https://example.com/p',
  }))
  assert.equal(result.accepted, true)
  assert.equal(calls.open[0].itemId, WEB_PREVIEW_ITEM_ID)
  assert.deepEqual(calls.previewActivate, [])

  // 绑定浏览器模块 adapter（模拟 onMounted bindAdapter）→ 排空：URL 确定性交付
  registry.bindAdapter(WEB_PREVIEW_ITEM_ID, {
    getSnapshot: () => ({}),
    subscribe: () => () => {},
    activate: async context => { calls.previewActivate.push(context) },
    deactivate: () => ({ status: 'ok' }),
    requestClose: () => Promise.resolve({ status: 'ok', closeKind: 'hide' }),
  })
  await Promise.resolve() // flush drain 的微任务链（B6 B2：fire-and-forget 归一 async rejection）
  assert.deepEqual(calls.previewActivate, [{ url: 'https://example.com/p' }])
})

test('单一工作区（边界6b）：已在工作区跳过冗余导航，区外恒跳 /main/codeHub', async () => {
  function harnessAt(currentPath) {
    const calls = { push: [], open: [] }
    const router = {
      currentRoute: { value: { path: currentPath, fullPath: currentPath } },
      async push(route) { calls.push.push(route) },
    }
    const store = {
      getSnapshot() { return { layout: createDefaultLayout() } },
      open(itemId, item, opts) { calls.open.push({ itemId, item, opts }) },
    }
    return { adapter: createWorkbenchNavigationAdapter({ router, store }), calls }
  }

  // 已在工作区：不跳路由，直接聚焦文档模块 tab
  const workspace = harnessAt('/main/codeHub')
  assert.equal((await workspace.adapter.dispatch(intent({ type: 'open-document', resourceId: 'D:/repo/a.md' }))).accepted, true)
  assert.deepEqual(workspace.calls.push, [])
  assert.equal(workspace.calls.open[0].itemId, DOCUMENT_HOME_ITEM_ID)

  // 非工作区路由（Home/插件页）：跳回工作区
  const home = harnessAt('/main/home')
  assert.equal((await home.adapter.dispatch(intent({ type: 'open-document', resourceId: 'D:/repo/a.md' }))).accepted, true)
  assert.deepEqual(home.calls.push, [{ path: '/main/codeHub' }])

  // "文档"导航入口与真实路径同一语义：聚焦文档模块 tab，不跳独立整页
  const nav = harnessAt('/main/home')
  assert.equal((await nav.adapter.dispatch(intent({ type: 'open-document', resourceId: LEGACY_DOCUMENT_HOME_RESOURCE_ID }))).accepted, true)
  assert.deepEqual(nav.calls.push, [{ path: '/main/codeHub' }])
  assert.equal(nav.calls.open[0].itemId, DOCUMENT_HOME_ITEM_ID)
})

test('达到 20 item 上限：singleton 打开被阻断并明确提示，不触达 store.open', async () => {
  // 填满 20 个 item：1 agent（默认）+ 19 个通用 chat 类型 item
  let layout = createDefaultLayout()
  for (let index = 0; Object.keys(layout.items).length < MAX_WORKBENCH_ITEMS; index += 1) {
    layout = openItem(layout, `chat:scratch-${index}`, { type: 'chat' })
  }
  assert.equal(Object.keys(layout.items).length, MAX_WORKBENCH_ITEMS)

  try {
    const { adapter, calls } = createHarness({ layout })
    const result = await adapter.dispatch(intent({ type: 'focus-chat' }))
    assert.equal(result.accepted, false)
    assert.equal(result.reason, 'items-limit')
    assert.deepEqual(calls.open, []) // 不静默写入布局
    assert.deepEqual(calls.notify, ['items-limit']) // 明确提示
    assert.deepEqual(calls.chatActivate, []) // 不激活内容

    // 已存在 item 的再激活不受上限阻断（agent 恒在布局）
    const again = await adapter.dispatch(intent({ type: 'focus-agent' }))
    assert.equal(again.accepted, true)
  } finally {
    setWorkbenchNotifier(null)
  }
})

test('非法 intent 拒绝；router.push 失败不触达 store', async () => {
  const { adapter, calls } = createHarness()
  assert.deepEqual(await adapter.dispatch({ type: 'nope' }), { accepted: false, reason: 'invalid-intent' })
  assert.deepEqual(await adapter.dispatch(intent({ type: 'open-document' })), { accepted: false, reason: 'invalid-intent' })

  const failing = createWorkbenchNavigationAdapter({
    router: { async push() { throw new Error('redirect-denied') } },
    store: { open() { calls.open.push('should-not-happen') } },
  })
  const result = await failing.dispatch(intent({ type: 'focus-agent' }))
  assert.equal(result.accepted, false)
  assert.equal(result.reason, 'redirect-denied')
  assert.deepEqual(calls.open, [])
})

test('chat activate 抛错：dispatch 归一为 accepted:false，不 reject（R5）', async () => {
  const throwingChat = createWorkbenchNavigationAdapter({
    router: { async push() {} },
    store: { getSnapshot: () => ({ layout: createDefaultLayout() }), open() {} },
    registry: forwardingRegistry(itemId => {
      if (itemId === CHAT_ITEM_ID) return { activate: async () => { throw new Error('session-gone') } }
      return null
    }),
  })
  const chatResult = await throwingChat.dispatch(intent({ type: 'focus-chat', chatTarget: { sessionId: 's-1' } }))
  assert.equal(chatResult.accepted, false)
  assert.equal(chatResult.reason, 'session-gone')
})

test('booting 期间 dispatch 先等 store.boot()，再写布局（R5）', async () => {
  const order = []
  let booted = false
  const store = {
    async boot() {
      order.push('boot')
      await new Promise(resolve => setTimeout(resolve, 5))
      booted = true
    },
    getSnapshot() { return { layout: createDefaultLayout() } },
    open() {
      order.push('open')
      assert.equal(booted, true, 'store.open 必须发生在 boot 就绪之后')
    },
  }
  const adapter = createWorkbenchNavigationAdapter({ router: { async push() {} }, store })
  const result = await adapter.dispatch(intent({ type: 'focus-agent' }))
  assert.equal(result.accepted, true)
  assert.deepEqual(order, ['boot', 'open'])
})

test('边界7/8d：beside 分屏打开 + reveal + 已聚焦时 toggle 全屏/分页', async () => {
  // 真实 store（degraded memory-only）+ adapter 端到端：侧栏"文档/对话"
  // 的 target:'beside' 语义（VSCode 式分屏——主屏幕一分为二，各自顶部 tab 条）
  const store = createWorkbenchStore({ persistence: null })
  const adapter = createWorkbenchNavigationAdapter({ router: { async push() {} }, store })

  // 侧栏"文档"点击（beside）：文档模块落在 secondary，左栏 agent 不动
  const docResult = await adapter.dispatch(intent({
    type: 'open-document',
    resourceId: LEGACY_DOCUMENT_HOME_RESOURCE_ID,
    target: 'beside',
  }))
  assert.equal(docResult.accepted, true)
  let layout = store.getSnapshot().layout
  assert.equal(layout.groups.length, 2)
  assert.deepEqual(layout.groups[0].itemIds, ['agent:codehub'])
  assert.deepEqual(layout.groups[1].itemIds, ['document:home'])
  assert.equal(layout.groups[1].activeItemId, 'document:home')

  // 侧栏"对话"点击（beside）：chat 作为右栏 tab 条上的第二个分页
  await adapter.dispatch(intent({ type: 'focus-chat', target: 'beside' }))
  layout = store.getSnapshot().layout
  assert.equal(layout.groups.length, 2)
  assert.deepEqual(layout.groups[1].itemIds, ['document:home', 'chat:simple'])
  assert.equal(layout.groups[1].activeItemId, 'chat:simple')

  // 再点"文档"：reveal 已存在的模块 tab——不新建分屏、不复制 item
  await adapter.dispatch(intent({
    type: 'open-document',
    resourceId: LEGACY_DOCUMENT_HOME_RESOURCE_ID,
    target: 'beside',
  }))
  layout = store.getSnapshot().layout
  assert.equal(layout.groups.length, 2)
  assert.deepEqual(layout.groups[1].itemIds, ['document:home', 'chat:simple'])
  assert.equal(layout.groups[1].activeItemId, 'document:home')

  // 文档模块已聚焦时再点侧栏"文档" = 右侧全屏（持久化三态 content：
  // 仅右栏内容整窗显示，布局 group/items 不动）
  await adapter.dispatch(intent({
    type: 'open-document',
    resourceId: LEGACY_DOCUMENT_HOME_RESOURCE_ID,
    target: 'beside',
  }))
  assert.equal(store.getSnapshot().layout.ui.layoutMode, 'content')
  assert.equal('maximizedGroupId' in store.getSnapshot(), false)
  layout = store.getSnapshot().layout
  assert.equal(layout.groups.length, 2, '内容全屏不动布局')
  assert.equal(layout.activeGroupId, SECONDARY_GROUP_ID)
  assert.deepEqual(layout.groups[0].itemIds, ['agent:codehub'])
  assert.deepEqual(layout.groups[1].itemIds, ['document:home', 'chat:simple'])
  assert.equal(layout.groups[1].activeItemId, 'document:home')

  // 全屏态再点 = 回分栏，布局原样恢复
  await adapter.dispatch(intent({
    type: 'open-document',
    resourceId: LEGACY_DOCUMENT_HOME_RESOURCE_ID,
    target: 'beside',
  }))
  assert.equal(store.getSnapshot().layout.ui.layoutMode, 'split')
  layout = store.getSnapshot().layout
  assert.equal(layout.groups.length, 2)
  assert.deepEqual(layout.groups[0].itemIds, ['agent:codehub'])
  assert.deepEqual(layout.groups[1].itemIds, ['document:home', 'chat:simple'])
  assert.equal(layout.groups[1].activeItemId, 'document:home')

  // 真实文件路径 intent 永不 toggle：文档模块已聚焦时也保持 reveal 语义
  await adapter.dispatch(intent({
    type: 'open-document',
    resourceId: 'D:/repo/a.md',
    target: 'beside',
  }))
  layout = store.getSnapshot().layout
  assert.deepEqual(layout.groups[1].itemIds, ['document:home', 'chat:simple'])
  assert.equal(layout.groups[1].activeItemId, 'document:home')
})

test('focus-chat 模块入口（无会话 + beside）：active 时 toggle 全屏/分页，对齐文档/浏览器入口', async () => {
  // 侧栏/首页"对话"入口与"文档/浏览器"同一手势（toggleItemPagedCommand）：
  // 对话模块已聚焦时再点 = 全屏（secondary 临时最大化，布局不动），再点退出
  const store = createWorkbenchStore({ persistence: null })
  const adapter = createWorkbenchNavigationAdapter({ router: { async push() {} }, store })

  // 侧栏"对话"点击（beside）：chat 落在 secondary
  const first = await adapter.dispatch(intent({ type: 'focus-chat', target: 'beside' }))
  assert.equal(first.accepted, true)
  let layout = store.getSnapshot().layout
  assert.equal(layout.groups.length, 2)
  assert.deepEqual(layout.groups[1].itemIds, ['chat:simple'])
  assert.equal(layout.groups[1].activeItemId, 'chat:simple')

  // 对话模块已聚焦时再点 = 右侧全屏（content，布局 group/items 不动）
  await adapter.dispatch(intent({ type: 'focus-chat', target: 'beside' }))
  assert.equal(store.getSnapshot().layout.ui.layoutMode, 'content')
  assert.equal('maximizedGroupId' in store.getSnapshot(), false)
  layout = store.getSnapshot().layout
  assert.equal(layout.groups.length, 2, '内容全屏不动布局')
  assert.deepEqual(layout.groups[0].itemIds, ['agent:codehub'])
  assert.deepEqual(layout.groups[1].itemIds, ['chat:simple'])

  // 全屏态再点 = 回分栏，布局原样恢复
  await adapter.dispatch(intent({ type: 'focus-chat', target: 'beside' }))
  assert.equal(store.getSnapshot().layout.ui.layoutMode, 'split')
  layout = store.getSnapshot().layout
  assert.equal(layout.groups.length, 2)
  assert.deepEqual(layout.groups[1].itemIds, ['chat:simple'])
  assert.equal(layout.groups[1].activeItemId, 'chat:simple')

  // 携带 chatTarget 的 intent 永不 toggle：对话模块已聚焦时也保持 reveal +
  // 会话定位语义（首页会话卡片二次点击不得被吞成纯移动）
  const targeted = await adapter.dispatch(intent({
    type: 'focus-chat',
    target: 'beside',
    chatTarget: { sessionId: 's-1' },
  }))
  assert.equal(targeted.accepted, true)
  layout = store.getSnapshot().layout
  assert.deepEqual(layout.groups[1].itemIds, ['chat:simple'])
  assert.equal(layout.groups[1].activeItemId, 'chat:simple')
})

test('content（右侧全屏）下点击 Agent 入口 → 进入 split 分栏并激活 Agent（不是 agent 全屏）', async () => {
  const store = createWorkbenchStore({ persistence: null })
  const calls = { agentActivate: [] }
  const registry = forwardingRegistry(itemId => (
    itemId === AGENT_ITEM_ID ? { activate: async context => { calls.agentActivate.push(context) } } : null
  ))
  const adapter = createWorkbenchNavigationAdapter({ router: { async push() {} }, store, registry })

  // 先打开对话（split）→ 再点进入 content 右侧全屏
  await adapter.dispatch(intent({ type: 'focus-chat', target: 'beside' }))
  await adapter.dispatch(intent({ type: 'focus-chat', target: 'beside' }))
  assert.equal(store.getSnapshot().layout.ui.layoutMode, 'content')
  assert.equal(store.getSnapshot().layout.activeGroupId, SECONDARY_GROUP_ID)

  // content 下点击 Agent 导航入口：openItem(agent) → split + 激活 Agent
  const agentResult = await adapter.dispatch(intent({ type: 'focus-agent' }))
  assert.equal(agentResult.accepted, true)
  const layout = store.getSnapshot().layout
  assert.equal(layout.ui.layoutMode, 'split')
  assert.equal(layout.activeGroupId, PRIMARY_GROUP_ID)
  assert.equal(layout.groups[0].activeItemId, 'agent:codehub')
  assert.deepEqual(layout.groups[1].itemIds, ['chat:simple'])

  // 不是直接跳到 agent 全屏：左侧全屏必须由三键“左侧全屏”显式切换
  assert.notEqual(layout.ui.layoutMode, 'agent')
})
