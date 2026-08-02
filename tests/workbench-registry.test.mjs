import test from 'node:test'
import assert from 'node:assert/strict'

import {
  AGENT_ITEM_ID,
  CHAT_ITEM_ID,
  CLOSE_KIND,
  DOCUMENT_HOME_ITEM_ID,
  ITEM_TYPE,
  WEB_PREVIEW_ITEM_ID,
  capabilitiesForItem,
  createWorkbenchRegistry,
  isSingletonItem,
  typeForItem,
  validateAdapterPort,
} from '../src/workbench/workbenchRegistry.mjs'
import { closeItem, createDefaultLayout, openItem } from '../src/workbench/layoutModel.mjs'

function createStubAdapter(overrides = {}) {
  return {
    getSnapshot: () => ({}),
    subscribe: () => () => {},
    activate: () => {},
    deactivate: () => {},
    requestClose: () => Promise.resolve({ status: 'ready' }),
    ...overrides,
  }
}

test('typeForItem covers singletons and rejects unknown or retired ids (边界6c)', () => {
  assert.equal(typeForItem(AGENT_ITEM_ID), ITEM_TYPE.AGENT)
  assert.equal(typeForItem(CHAT_ITEM_ID), ITEM_TYPE.CHAT)
  assert.equal(typeForItem(DOCUMENT_HOME_ITEM_ID), ITEM_TYPE.DOCUMENT_HOME)
  assert.equal(typeForItem(WEB_PREVIEW_ITEM_ID), ITEM_TYPE.WEB_PREVIEW)
  // 文件级 document 类型已随模块级收敛退役：历史 document:* id 一律未知
  assert.equal(typeForItem('document:D:/a.md'), null)
  assert.equal(typeForItem('plugin:foo'), null)
  assert.equal(typeForItem(''), null)
  assert.equal(typeForItem(null), null)
})

test('per-type capabilities match the design close semantics', () => {
  assert.deepEqual(capabilitiesForItem(AGENT_ITEM_ID), { canSplit: true, canClose: false, canMove: true, closeKind: CLOSE_KIND.NONE })
  assert.deepEqual(capabilitiesForItem(CHAT_ITEM_ID), { canSplit: true, canClose: true, canMove: true, closeKind: CLOSE_KIND.HIDE })
  assert.deepEqual(capabilitiesForItem(DOCUMENT_HOME_ITEM_ID), { canSplit: true, canClose: true, canMove: true, closeKind: CLOSE_KIND.HIDE })
  assert.deepEqual(capabilitiesForItem(WEB_PREVIEW_ITEM_ID), { canSplit: true, canClose: true, canMove: true, closeKind: CLOSE_KIND.HIDE })
  assert.equal(capabilitiesForItem('plugin:foo'), null)
})

test('singleton set stays in parity with layoutModel close semantics', () => {
  // layoutModel 拒绝关闭的 item 集合必须正好是 registry 的 singleton 集合
  const layout = createDefaultLayout()
  for (const id of [AGENT_ITEM_ID, CHAT_ITEM_ID, DOCUMENT_HOME_ITEM_ID, WEB_PREVIEW_ITEM_ID]) {
    assert.equal(isSingletonItem(id), true)
    assert.deepEqual(closeItem(layout, id), layout, `${id} must be unclosable in layoutModel`)
  }
  assert.equal(isSingletonItem('document:D:/a.md'), false)
})

test('validateAdapterPort enforces the minimal port surface', () => {
  assert.equal(validateAdapterPort(null), 'adapter-missing')
  assert.equal(validateAdapterPort({}), 'adapter-missing-getSnapshot')
  assert.equal(validateAdapterPort(createStubAdapter({ requestClose: undefined })), 'adapter-missing-requestClose')
  assert.equal(validateAdapterPort(createStubAdapter()), null)
})

test('bindAdapter resolves singleton bindings with symmetric dispose', () => {
  const registry = createWorkbenchRegistry()
  const agentAdapter = createStubAdapter()
  const chatAdapter = createStubAdapter()

  const unbindAgent = registry.bindAdapter(AGENT_ITEM_ID, agentAdapter)
  registry.bindAdapter(CHAT_ITEM_ID, chatAdapter)

  assert.equal(registry.resolveAdapter(AGENT_ITEM_ID), agentAdapter)
  assert.equal(registry.resolveAdapter(CHAT_ITEM_ID), chatAdapter)
  assert.equal(registry.resolveAdapter(DOCUMENT_HOME_ITEM_ID), null) // 未绑定 → null 而非崩溃
  assert.equal(registry.resolveAdapter('plugin:foo'), null)

  unbindAgent()
  assert.equal(registry.resolveAdapter(AGENT_ITEM_ID), null)

  // disposer 只解绑自己：后绑定的同名 adapter 不被误删
  const first = createStubAdapter()
  const second = createStubAdapter()
  const unbindFirst = registry.bindAdapter(CHAT_ITEM_ID, first)
  registry.bindAdapter(CHAT_ITEM_ID, second)
  unbindFirst()
  assert.equal(registry.resolveAdapter(CHAT_ITEM_ID), second)
})

test('activateWhenBound（B4/P8 竞态修复）：未绑定时排队，绑定后排空交付', async () => {
  const registry = createWorkbenchRegistry()
  const activated = []

  // 未绑定（首次打开模块）：立即返回 deferred，URL 不丢失
  const first = await registry.activateWhenBound(WEB_PREVIEW_ITEM_ID, { url: 'https://example.com/a' })
  assert.equal(first.accepted, true)
  assert.equal(first.deferred, true)
  assert.deepEqual(activated, [])

  // 绑定后排空：排队的激活上下文确定性交付（drain 走微任务链，B6 B2）
  const previewAdapter = createStubAdapter({
    activate: async context => { activated.push(context) },
  })
  registry.bindAdapter(WEB_PREVIEW_ITEM_ID, previewAdapter)
  await Promise.resolve() // flush fire-and-forget drain 的微任务
  assert.deepEqual(activated, [{ url: 'https://example.com/a' }])

  // 已绑定：立即激活（deferred:false），不排队
  const second = await registry.activateWhenBound(WEB_PREVIEW_ITEM_ID, { url: 'https://example.com/b' })
  assert.equal(second.accepted, true)
  assert.equal(second.deferred, false)
  assert.deepEqual(activated, [{ url: 'https://example.com/a' }, { url: 'https://example.com/b' }])
})

test('activateWhenBound：pending 队列溢出明确拒绝，不静默丢弃 (B6 B1)', async () => {
  const registry = createWorkbenchRegistry()
  // 未绑定模块，连续压入超过 MAX_PENDING_ACTIVATIONS 的激活
  const results = []
  for (let i = 0; i < 18; i += 1) {
    results.push(await registry.activateWhenBound(WEB_PREVIEW_ITEM_ID, { url: `https://example.com/${i}` }))
  }
  for (let i = 0; i < 16; i += 1) {
    assert.deepEqual(results[i], { accepted: true, deferred: true }, `queue slot ${i}`)
  }
  // 第 17、18 个溢出：明确拒绝（修复前静默丢弃却回 accepted:true）
  assert.deepEqual(results[16], { accepted: false, reason: 'pending-overflow', deferred: true })
  assert.deepEqual(results[17], { accepted: false, reason: 'pending-overflow', deferred: true })

  // 绑定后：仅前 16 个交付，溢出的 2 个不进入队列
  const activated = []
  const adapter = createStubAdapter({ activate: async context => { activated.push(context) } })
  registry.bindAdapter(WEB_PREVIEW_ITEM_ID, adapter)
  await Promise.resolve() // flush fire-and-forget drain 的微任务
  assert.equal(activated.length, 16)
})

test('activateWhenBound：未知 item 拒绝；activate 抛错归一 accepted:false 不 reject', async () => {
  const registry = createWorkbenchRegistry()
  assert.deepEqual(await registry.activateWhenBound('plugin:foo', {}), { accepted: false, reason: 'unknown-item' })

  const throwing = createStubAdapter({
    activate: async () => { throw new Error('boom') },
  })
  registry.bindAdapter(CHAT_ITEM_ID, throwing)
  const result = await registry.activateWhenBound(CHAT_ITEM_ID, { chatTarget: { sessionId: 's-1' } })
  assert.equal(result.accepted, false)
  assert.equal(result.reason, 'boom')
  assert.equal(result.deferred, false)

  // 激活返回自己的 verdict 时原样透传（url-rejected 等 code）
  const rejecting = createStubAdapter({
    activate: async () => ({ ok: false, code: 'url-rejected' }),
  })
  registry.bindAdapter(AGENT_ITEM_ID, rejecting)
  const verdict = await registry.activateWhenBound(AGENT_ITEM_ID, { url: 'file:///C:/x' })
  assert.equal(verdict.accepted, false)
  assert.equal(verdict.code, 'url-rejected')
})

test('bindAdapter rejects non-singleton keys and invalid adapters (边界6c)', () => {
  const registry = createWorkbenchRegistry()
  // 模块级分页后只有 singleton 绑定键：资源型/类型键一律拒绝
  assert.throws(() => registry.bindAdapter('document:D:/a.md', createStubAdapter()), /unknown binding key/)
  assert.throws(() => registry.bindAdapter('document', createStubAdapter()), /unknown binding key/)
  assert.throws(() => registry.bindAdapter('chat', createStubAdapter()), /unknown binding key/)
  assert.throws(() => registry.bindAdapter('plugin:foo', createStubAdapter()), /unknown binding key/)
  assert.throws(() => registry.bindAdapter(AGENT_ITEM_ID, {}), /invalid adapter/)
})

test('serializeItem reuses the layout allowlist and enforces id/type consistency', () => {
  const registry = createWorkbenchRegistry()

  // 白名单字段 + singleton 强制标记
  const chat = registry.serializeItem(CHAT_ITEM_ID, {
    type: 'chat',
    resourceId: 'D:/a.md',
    workspaceKey: 'cwd:D:/',
    filePath: 'D:/retired.md', // 已退役字段，随 document 类型一并丢出白名单
    evil: 'dropped',
  })
  assert.deepEqual(chat, { type: 'chat', singleton: true, resourceId: 'D:/a.md', workspaceKey: 'cwd:D:/' })

  // itemId 推导的 type 与声明不一致 → 拒绝
  assert.equal(registry.serializeItem(AGENT_ITEM_ID, { type: 'chat' }), null)
  assert.equal(registry.serializeItem(CHAT_ITEM_ID, { type: 'document-home' }), null)

  // 已退役的 document 类型按白名单丢弃（旧持久化 document:* item 的迁移路径）
  assert.equal(registry.serializeItem('document:D:/a.md', { type: 'document', resourceId: 'D:/a.md' }), null)

  // 恢复走同一条路径；未知类型/原型污染键安全丢弃
  assert.equal(registry.restoreItem('__proto__', { type: 'chat' }), null)
  assert.equal(registry.restoreItem(CHAT_ITEM_ID, { type: 'unknown' }), null)
  assert.deepEqual(registry.restoreItem(CHAT_ITEM_ID, chat), chat)
})

test('registry-serialized items are accepted by layoutModel open/normalize', () => {
  const registry = createWorkbenchRegistry()
  const layout = openItem(
    createDefaultLayout(),
    CHAT_ITEM_ID,
    registry.serializeItem(CHAT_ITEM_ID, { type: 'chat' }),
    { target: 'beside' }
  )
  assert.equal(layout.groups.length, 2)
  assert.deepEqual(layout.items[CHAT_ITEM_ID], { type: 'chat', singleton: true })
})
