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

function createHarness({ openDocumentResult = { ok: true, itemId: 'document:x' } } = {}) {
  const calls = { push: [], open: [], agentActivate: [], chatActivate: [], openDocument: [] }
  const router = {
    async push(route) { calls.push.push(route) },
  }
  const store = {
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

test('openDocument 未注入 → adapter-missing', async () => {
  const { adapter } = createHarness()
  const bare = createWorkbenchNavigationAdapter({
    router: { async push() {} },
    store: { open() {} },
  })
  const result = await bare.dispatch(intent({ type: 'open-document', resourceId: 'D:/repo/a.md' }))
  assert.equal(result.accepted, false)
  assert.equal(result.reason, 'adapter-missing')
  void adapter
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
