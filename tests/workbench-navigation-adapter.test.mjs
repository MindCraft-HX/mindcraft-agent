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
} from '../src/workbench/workbenchRegistry.mjs'
import {
  createDefaultLayout,
  MAX_WORKBENCH_ITEMS,
  openItem,
} from '../src/workbench/layoutModel.mjs'
import { setWorkbenchNotifier } from '../src/workbench/workbenchNotices.mjs'

function createHarness({ openDocumentResult = { ok: true, itemId: 'document:x' }, layout = null } = {}) {
  const calls = { push: [], open: [], agentActivate: [], chatActivate: [], openDocument: [], notify: [] }
  const router = {
    async push(route) { calls.push.push(route) },
  }
  const store = {
    getSnapshot() { return { layout: layout || createDefaultLayout() } },
    open(itemId, item, opts) { calls.open.push({ itemId, item, opts }) },
  }
  const registry = {
    resolveAdapter(itemId) {
      if (itemId === AGENT_ITEM_ID) return { activate: context => calls.agentActivate.push(context) }
      if (itemId === CHAT_ITEM_ID) return { activate: async context => { calls.chatActivate.push(context) } }
      return null
    },
  }
  const openDocument = async (payload, opts) => {
    calls.openDocument.push({ payload, opts })
    return openDocumentResult
  }
  const adapter = createWorkbenchNavigationAdapter({ router, store, registry, openDocument })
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
  assert.deepEqual(calls.push, [{ path: '/main/chat', query: { sessionId: 'chat-9' } }])
  assert.deepEqual(calls.open, [{
    itemId: CHAT_ITEM_ID,
    item: { type: 'chat', singleton: true },
    opts: { target: 'active' },
  }])
  assert.deepEqual(calls.chatActivate, [{ chatTarget: { sessionId: 'chat-9' } }])
})

test('open-document legacy 占位 resourceId → document:home', async () => {
  const { adapter, calls } = createHarness()
  const result = await adapter.dispatch(intent({
    type: 'open-document',
    resourceId: LEGACY_DOCUMENT_HOME_RESOURCE_ID,
  }))
  assert.equal(result.accepted, true)
  assert.deepEqual(calls.push, [{ path: '/main/mdViewer' }])
  assert.deepEqual(calls.open, [{
    itemId: DOCUMENT_HOME_ITEM_ID,
    item: { type: 'document-home', singleton: true },
    opts: { target: 'active' },
  }])
  assert.deepEqual(calls.openDocument, [])
})

test('open-document 真实路径 → openDocument（文档域运行时），失败传播', async () => {
  const ok = createHarness()
  const okResult = await ok.adapter.dispatch(intent({ type: 'open-document', resourceId: 'D:/repo/a.md' }))
  assert.equal(okResult.accepted, true)
  assert.deepEqual(ok.calls.openDocument, [{ payload: { filePath: 'D:/repo/a.md' }, opts: { target: 'active' } }])

  const failing = createHarness({ openDocumentResult: { ok: false, reason: 'identity-unavailable' } })
  const failResult = await failing.adapter.dispatch(intent({ type: 'open-document', resourceId: 'D:/repo/a.md' }))
  assert.equal(failResult.accepted, false)
  assert.equal(failResult.reason, 'identity-unavailable')
})

test('双视图（边界3）：真实文档打开原地留在当前视图，跳过冗余导航', async () => {
  function harnessAt(currentPath) {
    const calls = { push: [], open: [], openDocument: [] }
    const router = {
      currentRoute: { value: { path: currentPath, fullPath: currentPath } },
      async push(route) { calls.push.push(route) },
    }
    const store = {
      getSnapshot() { return { layout: createDefaultLayout() } },
      open(itemId, item, opts) { calls.open.push({ itemId, item, opts }) },
    }
    const openDocument = async (payload, opts) => {
      calls.openDocument.push({ payload, opts })
      return { ok: true, itemId: 'document:x' }
    }
    return { adapter: createWorkbenchNavigationAdapter({ router, store, openDocument }), calls }
  }

  // project 视图：分页嵌入——不跳路由，直接打开文档 tab
  const project = harnessAt('/main/codeHub')
  assert.equal((await project.adapter.dispatch(intent({ type: 'open-document', resourceId: 'D:/repo/a.md' }))).accepted, true)
  assert.deepEqual(project.calls.push, [])
  assert.equal(project.calls.openDocument.length, 1)

  // docs 视图：新开文档留在 docs 视图——不跳路由
  const docs = harnessAt('/main/mdViewer')
  assert.equal((await docs.adapter.dispatch(intent({ type: 'open-document', resourceId: 'D:/repo/a.md' }))).accepted, true)
  assert.deepEqual(docs.calls.push, [])
  assert.equal(docs.calls.openDocument.length, 1)

  // 非三元组路由（Home）：回落 project 视图
  const home = harnessAt('/main/home')
  assert.equal((await home.adapter.dispatch(intent({ type: 'open-document', resourceId: 'D:/repo/a.md' }))).accepted, true)
  assert.deepEqual(home.calls.push, [{ path: '/main/codeHub' }])

  // "文档"导航入口：即使当前在三元组也进入全屏 docs 视图
  const nav = harnessAt('/main/codeHub')
  assert.equal((await nav.adapter.dispatch(intent({ type: 'open-document', resourceId: LEGACY_DOCUMENT_HOME_RESOURCE_ID }))).accepted, true)
  assert.deepEqual(nav.calls.push, [{ path: '/main/mdViewer' }])
})

test('openDocument 未注入 → adapter-missing', async () => {
  const { adapter } = createHarness()
  const bare = createWorkbenchNavigationAdapter({
    router: { async push() {} },
    store: { getSnapshot: () => ({ layout: createDefaultLayout() }), open() {} },
  })
  const result = await bare.dispatch(intent({ type: 'open-document', resourceId: 'D:/repo/a.md' }))
  assert.equal(result.accepted, false)
  assert.equal(result.reason, 'adapter-missing')
  void adapter
})

test('达到 20 item 上限：singleton 打开被阻断并明确提示，不触达 store.open', async () => {
  // 填满 20 个 item：1 agent（默认）+ 16 document（文档上限）+ 3 chat
  let layout = createDefaultLayout()
  for (let index = 0; index < 16; index += 1) {
    layout = openItem(layout, `document:%2Frepo%2F${index}.md`, { type: 'document', resourceId: `/repo/${index}.md` })
  }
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

test('openDocument 抛错 / chat activate 抛错：dispatch 归一为 accepted:false，不 reject（R5）', async () => {
  const throwingDoc = createWorkbenchNavigationAdapter({
    router: { async push() {} },
    store: { getSnapshot: () => ({ layout: createDefaultLayout() }), open() {} },
    openDocument: async () => { throw new Error('ipc-dead') },
  })
  const docResult = await throwingDoc.dispatch(intent({ type: 'open-document', resourceId: 'D:/repo/a.md' }))
  assert.equal(docResult.accepted, false)
  assert.equal(docResult.reason, 'ipc-dead')

  const throwingChat = createWorkbenchNavigationAdapter({
    router: { async push() {} },
    store: { getSnapshot: () => ({ layout: createDefaultLayout() }), open() {} },
    registry: {
      resolveAdapter(itemId) {
        if (itemId === CHAT_ITEM_ID) return { activate: async () => { throw new Error('session-gone') } }
        return null
      },
    },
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
