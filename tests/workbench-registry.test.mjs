import test from 'node:test'
import assert from 'node:assert/strict'

import {
  AGENT_ITEM_ID,
  CHAT_ITEM_ID,
  CLOSE_KIND,
  DOCUMENT_HOME_ITEM_ID,
  ITEM_TYPE,
  capabilitiesForItem,
  createWorkbenchRegistry,
  documentItemId,
  isSingletonItem,
  parseDocumentItemId,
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

test('document itemId rules roundtrip and reject unsafe input', () => {
  assert.equal(documentItemId('D:/repo/README.md'), 'document:D:/repo/README.md')
  assert.equal(parseDocumentItemId('document:D:/repo/README.md'), 'D:/repo/README.md')
  assert.equal(parseDocumentItemId(documentItemId('a'.repeat(200))), 'a'.repeat(200))

  assert.equal(documentItemId(''), '')
  assert.equal(documentItemId('x'.repeat(1025)), '')
  assert.equal(documentItemId(null), '')
  assert.equal(parseDocumentItemId('chat:simple'), null)
  assert.equal(parseDocumentItemId('document:'), null)
  // document:home 是 singleton，不按资源型 document 解析
  assert.equal(parseDocumentItemId(DOCUMENT_HOME_ITEM_ID), null)
  assert.equal(typeForItem(DOCUMENT_HOME_ITEM_ID), ITEM_TYPE.DOCUMENT_HOME)
})

test('typeForItem covers singletons and documents, rejects unknown ids', () => {
  assert.equal(typeForItem(AGENT_ITEM_ID), ITEM_TYPE.AGENT)
  assert.equal(typeForItem(CHAT_ITEM_ID), ITEM_TYPE.CHAT)
  assert.equal(typeForItem(DOCUMENT_HOME_ITEM_ID), ITEM_TYPE.DOCUMENT_HOME)
  assert.equal(typeForItem('document:D:/a.md'), ITEM_TYPE.DOCUMENT)
  assert.equal(typeForItem('plugin:foo'), null)
  assert.equal(typeForItem(''), null)
  assert.equal(typeForItem(null), null)
})

test('per-type capabilities match the design close semantics', () => {
  assert.deepEqual(capabilitiesForItem(AGENT_ITEM_ID), { canSplit: true, canClose: false, canMove: true, closeKind: CLOSE_KIND.NONE })
  assert.deepEqual(capabilitiesForItem(CHAT_ITEM_ID), { canSplit: true, canClose: true, canMove: true, closeKind: CLOSE_KIND.HIDE })
  assert.deepEqual(capabilitiesForItem(DOCUMENT_HOME_ITEM_ID), { canSplit: true, canClose: true, canMove: true, closeKind: CLOSE_KIND.HIDE })
  assert.deepEqual(capabilitiesForItem('document:D:/a.md'), { canSplit: true, canClose: true, canMove: true, closeKind: CLOSE_KIND.DIRTY })
  assert.equal(capabilitiesForItem('plugin:foo'), null)
})

test('singleton set stays in parity with layoutModel close semantics', () => {
  // layoutModel 拒绝关闭的 item 集合必须正好是 registry 的 singleton 集合
  const layout = createDefaultLayout()
  for (const id of [AGENT_ITEM_ID, CHAT_ITEM_ID, DOCUMENT_HOME_ITEM_ID]) {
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

test('bindAdapter resolves singleton and typed bindings with symmetric dispose', () => {
  const registry = createWorkbenchRegistry()
  const agentAdapter = createStubAdapter()
  const documentAdapter = createStubAdapter()

  const unbindAgent = registry.bindAdapter(AGENT_ITEM_ID, agentAdapter)
  registry.bindAdapter(ITEM_TYPE.DOCUMENT, documentAdapter)

  assert.equal(registry.resolveAdapter(AGENT_ITEM_ID), agentAdapter)
  assert.equal(registry.resolveAdapter('document:D:/a.md'), documentAdapter)
  assert.equal(registry.resolveAdapter('document:D:/b.md'), documentAdapter) // 同类型多 item 共享 adapter
  assert.equal(registry.resolveAdapter(CHAT_ITEM_ID), null) // 未绑定 → null 而非崩溃
  assert.equal(registry.resolveAdapter('plugin:foo'), null)

  unbindAgent()
  assert.equal(registry.resolveAdapter(AGENT_ITEM_ID), null)

  // disposer 只解绑自己：后绑定的同名 adapter 不被误删
  const first = createStubAdapter()
  const second = createStubAdapter()
  const unbindFirst = registry.bindAdapter(ITEM_TYPE.DOCUMENT, first)
  registry.bindAdapter(ITEM_TYPE.DOCUMENT, second)
  unbindFirst()
  assert.equal(registry.resolveAdapter('document:D:/a.md'), second)
})

test('bindAdapter rejects invalid keys and invalid adapters', () => {
  const registry = createWorkbenchRegistry()
  assert.throws(() => registry.bindAdapter('document:D:/a.md', createStubAdapter()), /unknown binding key/)
  assert.throws(() => registry.bindAdapter('plugin:foo', createStubAdapter()), /unknown binding key/)
  assert.throws(() => registry.bindAdapter(AGENT_ITEM_ID, {}), /invalid adapter/)
})

test('serializeItem reuses the layout allowlist and enforces id/type consistency', () => {
  const registry = createWorkbenchRegistry()

  // 白名单字段 + 长度上限与 layoutModel 一致
  const doc = registry.serializeItem('document:D:/a.md', {
    type: 'document',
    resourceId: 'D:/a.md',
    workspaceKey: 'cwd:D:/',
    evil: 'dropped',
  })
  assert.deepEqual(doc, { type: 'document', resourceId: 'D:/a.md', workspaceKey: 'cwd:D:/' })

  // itemId 推导的 type 与声明不一致 → 拒绝
  assert.equal(registry.serializeItem('document:D:/a.md', { type: 'chat' }), null)
  assert.equal(registry.serializeItem(AGENT_ITEM_ID, { type: 'document' }), null)

  // singleton 强制 singleton 标记
  assert.deepEqual(registry.serializeItem(CHAT_ITEM_ID, { type: 'chat' }), { type: 'chat', singleton: true })

  // 恢复走同一条路径；未知类型/原型污染键安全丢弃
  assert.equal(registry.restoreItem('__proto__', { type: 'document' }), null)
  assert.equal(registry.restoreItem('document:D:/a.md', { type: 'unknown' }), null)
  assert.deepEqual(registry.restoreItem('document:D:/a.md', doc), doc)
})

test('registry-serialized items are accepted by layoutModel open/normalize', () => {
  const registry = createWorkbenchRegistry()
  const layout = openItem(
    createDefaultLayout(),
    'document:D:/a.md',
    registry.serializeItem('document:D:/a.md', { type: 'document', resourceId: 'D:/a.md' }),
    { target: 'beside' }
  )
  assert.equal(layout.groups.length, 2)
  assert.deepEqual(layout.items['document:D:/a.md'], { type: 'document', resourceId: 'D:/a.md' })
})
