import assert from 'node:assert/strict'
import test from 'node:test'

import {
  canonicalKeyFromItemId,
  editModeProjection,
  editStateForDocument,
  loadingTabDescriptor,
  snapshotEntryForItem,
  tabDescriptorForDocument,
} from '../src/documents/documentWorkbenchRuntimeModel.mjs'
import { createDocumentItemId } from '../src/documents/documentIdentity.mjs'
import { createWorkbenchRegistry, ITEM_TYPE } from '../src/workbench/workbenchRegistry.mjs'
import { createDefaultLayout, openItem } from '../src/workbench/layoutModel.mjs'
import { projectGroupTabs } from '../src/workbench/workbenchShellModel.mjs'

function fakeDocument(overrides = {}) {
  return {
    itemId: createDocumentItemId('d:/repo/readme.md'),
    identity: {
      filePath: 'D:/repo/README.md',
      canonicalDocumentKey: 'd:/repo/readme.md',
      lexicalDocumentKey: 'D:/repo/README.md',
      signature: { mtimeMs: 1720000000000, size: 1234, ino: 42 },
    },
    title: 'README.md',
    status: 'ready',
    baseText: '# hello',
    draftText: '# hello',
    ...overrides,
  }
}

test('canonicalKeyFromItemId 是 createDocumentItemId 的逆运算', () => {
  const key = 'd:/repo/some dir/README.md'
  const itemId = createDocumentItemId(key)
  assert.ok(itemId.startsWith('document:'))
  assert.equal(canonicalKeyFromItemId(itemId), key)
})

test('canonicalKeyFromItemId 拒绝非 document item 与 document:home', () => {
  assert.equal(canonicalKeyFromItemId('document:home'), '')
  assert.equal(canonicalKeyFromItemId('chat:simple'), '')
  assert.equal(canonicalKeyFromItemId('agent:codehub'), '')
  assert.equal(canonicalKeyFromItemId(''), '')
  assert.equal(canonicalKeyFromItemId(null), '')
})

test('loadingTabDescriptor 投影懒挂载骨架（viewer 形状对齐 legacy tab）', () => {
  const itemId = createDocumentItemId('d:/repo/notes.md')
  const tab = loadingTabDescriptor(itemId)
  assert.equal(tab.id, itemId)
  assert.equal(tab.name, 'notes.md')
  assert.equal(tab.ext, 'md')
  assert.equal(tab.viewerType, 'markdown')
  assert.equal(tab.isLoading, true)
  assert.equal(tab.isLoadError, false)
  assert.equal(tab.text, '')
  assert.equal(tab.canonicalDocumentKey, 'd:/repo/notes.md')
})

test('tabDescriptorForDocument 映射 controller 文档为 tab descriptor', () => {
  const tab = tabDescriptorForDocument(fakeDocument({ draftText: '# changed' }))
  assert.equal(tab.name, 'README.md')
  assert.equal(tab.filePath, 'D:/repo/README.md')
  assert.equal(tab.ext, 'md')
  assert.equal(tab.viewerType, 'markdown')
  assert.equal(tab.text, '# changed')
  assert.equal(tab.size, 1234)
  assert.equal(tab.isLoading, false)
  assert.equal(tab.isLoadError, false)
  assert.equal(tab.canonicalDocumentKey, 'd:/repo/readme.md')
  assert.equal(tab.documentItemId, fakeDocument().itemId)
  // 状态投影
  assert.equal(tabDescriptorForDocument(fakeDocument({ status: 'loading' })).isLoading, true)
  assert.equal(tabDescriptorForDocument(fakeDocument({ status: 'error' })).isLoadError, true)
  assert.equal(tabDescriptorForDocument(null), null)
})

test('editStateForDocument 只为可编辑文件产出投影，dirty 取自 draft/base 比较', () => {
  const clean = editStateForDocument(fakeDocument())
  assert.deepEqual(clean, { text: '# hello', isDirty: false })
  const dirty = editStateForDocument(fakeDocument({ draftText: '# edited' }))
  assert.deepEqual(dirty, { text: '# edited', isDirty: true })
  // pdf/二进制 viewerType 不可编辑 → undefined（与 legacy shell 语义一致）
  const pdf = fakeDocument({
    identity: {
      filePath: 'D:/repo/spec.pdf',
      canonicalDocumentKey: 'd:/repo/spec.pdf',
      lexicalDocumentKey: 'D:/repo/spec.pdf',
      signature: { mtimeMs: 1, size: 10, ino: 0 },
    },
  })
  assert.equal(editStateForDocument(pdf), undefined)
})

test('editModeProjection 保留 raw 通道并按 viewerType 回落默认', () => {
  assert.deepEqual(editModeProjection({ viewerType: 'markdown' }, ''), {
    editMode: 'preview-only', editModeRaw: '',
  })
  assert.deepEqual(editModeProjection({ viewerType: 'html' }, ''), {
    editMode: 'edit-only', editModeRaw: '',
  })
  assert.deepEqual(editModeProjection({ viewerType: 'markdown' }, 'split'), {
    editMode: 'split', editModeRaw: 'split',
  })
})

test('snapshotEntryForItem 在 typed 快照数组中按 itemId 查条目', () => {
  const snapshot = [
    { itemId: 'document:a', title: 'a.md', dirty: false },
    { itemId: 'document:b', title: 'b.md', dirty: true },
  ]
  assert.equal(snapshotEntryForItem(snapshot, 'document:b').title, 'b.md')
  assert.equal(snapshotEntryForItem(snapshot, 'document:c'), null)
  assert.equal(snapshotEntryForItem(null, 'document:a'), null)
  assert.equal(snapshotEntryForItem(undefined, 'document:a'), null)
})

test('registry.resolveTypedAdapter 按类型键解析资源型 adapter', () => {
  const registry = createWorkbenchRegistry()
  assert.equal(registry.resolveTypedAdapter(ITEM_TYPE.DOCUMENT), null)
  const adapter = {
    getSnapshot: () => [],
    subscribe: () => () => {},
    activate: () => {},
    deactivate: () => {},
    requestClose: () => Promise.resolve({ status: 'ready' }),
  }
  registry.bindAdapter(ITEM_TYPE.DOCUMENT, adapter)
  assert.equal(registry.resolveTypedAdapter(ITEM_TYPE.DOCUMENT), adapter)
  // itemId 路径同样解析到同一个 typed adapter
  assert.equal(registry.resolveAdapter('document:d%3A%2Frepo%2Fa.md'), adapter)
  assert.equal(registry.resolveTypedAdapter('not-a-type'), null)
})

test('projectGroupTabs 用 typed document 快照投影标题与脏标', () => {
  const docItemId = createDocumentItemId('d:/repo/readme.md')
  let layout = createDefaultLayout()
  layout = openItem(layout, docItemId, { type: 'document', resourceId: 'd:/repo/readme.md' })

  // 无 adapter 快照：退化 basename 投影，无脏标
  let tabs = projectGroupTabs(layout, 'group-primary')
  const fallback = tabs.find(tab => tab.itemId === docItemId)
  assert.equal(fallback.title, 'readme.md')
  assert.equal(fallback.dirty, false)
  assert.equal(fallback.closable, true)

  // typed 快照（数组）：标题取 adapter，dirty 透传到 tab strip
  tabs = projectGroupTabs(layout, 'group-primary', {
    adapterSnapshots: {
      document: [{ itemId: docItemId, title: 'README.md', dirty: true }],
    },
  })
  const projected = tabs.find(tab => tab.itemId === docItemId)
  assert.equal(projected.title, 'README.md')
  assert.equal(projected.dirty, true)
})
