import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createDefaultLayout,
  openItem,
  PRIMARY_GROUP_ID,
  SECONDARY_GROUP_ID,
} from '../src/workbench/layoutModel.mjs'
import {
  WORKBENCH_ROUTE_PATHS,
  documentTitleFromItemId,
  isWorkbenchRoutePath,
  projectGroupTabs,
  requestItemClose,
  splitterSizesAfterDrag,
  titleForItem,
} from '../src/workbench/workbenchShellModel.mjs'
import { createWorkbenchRegistry, documentItemId } from '../src/workbench/workbenchRegistry.mjs'

test('workbench route triad covers the legacy surfaces and nothing else', () => {
  assert.deepEqual([...WORKBENCH_ROUTE_PATHS], ['/main/codeHub', '/main/mdViewer', '/main/chat'])
  assert.equal(isWorkbenchRoutePath('/main/codeHub'), true)
  assert.equal(isWorkbenchRoutePath('/main/chat'), true)
  assert.equal(isWorkbenchRoutePath('/main/home'), false)
  assert.equal(isWorkbenchRoutePath('/main/pluginMarket'), false)
  assert.equal(isWorkbenchRoutePath(''), false)
})

test('document title is the resource basename for both separator styles', () => {
  assert.equal(documentTitleFromItemId(documentItemId('D:/repo/docs/README.md')), 'README.md')
  assert.equal(documentTitleFromItemId(documentItemId('D:\\repo\\docs\\note.md')), 'note.md')
  assert.equal(documentTitleFromItemId('document:home'), '')
  assert.equal(documentTitleFromItemId('agent:codehub'), '')
})

test('titleForItem prefers adapter title, then document basename, then empty for singletons', () => {
  const docId = documentItemId('D:/repo/README.md')
  assert.equal(titleForItem(docId, { title: '未保存 · README.md' }), '未保存 · README.md')
  assert.equal(titleForItem(docId, null), 'README.md')
  assert.equal(titleForItem('agent:codehub', null), '')
  assert.equal(titleForItem('chat:simple', null), '')
  assert.equal(titleForItem('document:home', null), '')
  // adapter 标题为空串时仍回落 basename
  assert.equal(titleForItem(docId, { title: '' }), 'README.md')
})

test('projectGroupTabs projects closability and closeKind from the registry', () => {
  let layout = openItem(createDefaultLayout(), 'chat:simple', { type: 'chat', singleton: true })
  layout = openItem(layout, documentItemId('D:/repo/README.md'), { type: 'document', resourceId: 'D:/repo/README.md' })

  const tabs = projectGroupTabs(layout, PRIMARY_GROUP_ID)
  assert.deepEqual(tabs.map(tab => tab.itemId), ['agent:codehub', 'chat:simple', documentItemId('D:/repo/README.md')])
  const [agent, chat, doc] = tabs
  assert.deepEqual(
    { closable: agent.closable, closeKind: agent.closeKind, active: agent.active },
    { closable: false, closeKind: 'none', active: false },
  )
  assert.deepEqual(
    { closable: chat.closable, closeKind: chat.closeKind, title: chat.title },
    { closable: true, closeKind: 'hide', title: '' },
  )
  assert.deepEqual(
    { closable: doc.closable, closeKind: doc.closeKind, title: doc.title, active: doc.active },
    { closable: true, closeKind: 'dirty', title: 'README.md', active: true },
  )

  // adapter 快照注入标题；未知 group 投影为空
  const titled = projectGroupTabs(layout, PRIMARY_GROUP_ID, {
    adapterSnapshots: { [doc.itemId]: { title: 'Custom' } },
  })
  assert.equal(titled[2].title, 'Custom')
  assert.deepEqual(projectGroupTabs(layout, 'group-nope'), [])
})

test('splitter math clamps to ratio band and per-side minimum pixels', () => {
  // 容器 1000px，minPx 320 → min ratio 0.32，max ratio 0.68
  assert.ok(Math.abs(splitterSizesAfterDrag(0.5, -500, 1000) - 0.32) < 1e-9)
  assert.ok(Math.abs(splitterSizesAfterDrag(0.5, 500, 1000) - 0.68) < 1e-9)
  assert.ok(Math.abs(splitterSizesAfterDrag(0.5, 100, 1000) - 0.6) < 1e-9)
  // 比例带 0.2–0.8 兜底（极大容器）
  assert.equal(splitterSizesAfterDrag(0.5, -100000, 100000), 0.2)
  assert.equal(splitterSizesAfterDrag(0.5, 100000, 100000), 0.8)
  // 容器太窄（约束自相矛盾）→ 不改尺寸
  assert.equal(splitterSizesAfterDrag(0.5, 50, 500), 0.5)
  // 非法输入 → no-op
  assert.equal(splitterSizesAfterDrag(0.5, Number.NaN, 1000), 0.5)
  assert.equal(splitterSizesAfterDrag(0.5, 10, 0), 0.5)
})

function stubStore(layout) {
  const calls = []
  return {
    calls,
    hide(itemId) { calls.push(['hide', itemId]) },
    close(itemId) { calls.push(['close', itemId]) },
  }
}

test('requestItemClose rejects the non-closable agent surface', async () => {
  const store = stubStore()
  const registry = createWorkbenchRegistry()
  const result = await requestItemClose({ itemId: 'agent:codehub', registry, store })
  assert.deepEqual(result, { status: 'rejected', reason: 'not-closable' })
  assert.deepEqual(store.calls, [])
})

test('requestItemClose routes hide-kind items through store.hide without an adapter', async () => {
  const store = stubStore()
  const registry = createWorkbenchRegistry()
  for (const itemId of ['chat:simple', 'document:home']) {
    const result = await requestItemClose({ itemId, registry, store })
    assert.deepEqual(result, { status: 'closed' })
  }
  assert.deepEqual(store.calls, [['hide', 'chat:simple'], ['hide', 'document:home']])
})

test('requestItemClose consults the dirty guard before closing a document', async () => {
  const docId = documentItemId('D:/repo/README.md')
  const registry = createWorkbenchRegistry()
  const store = stubStore()

  // adapter 未绑定 → adapter-missing，不动布局
  assert.deepEqual(await requestItemClose({ itemId: docId, registry, store }), { status: 'adapter-missing' })
  assert.deepEqual(store.calls, [])

  const seen = []
  // 资源型绑定：一个 document adapter 按 type 服务全部 document:* item
  registry.bindAdapter('document', {
    getSnapshot: () => ({}),
    subscribe: () => () => {},
    activate: () => {},
    deactivate: () => {},
    requestClose: async (itemId, reason) => {
      seen.push([itemId, reason])
      return seen.length === 1 ? { status: 'cancelled' } : { status: 'ready' }
    },
  })

  // 第一次：guard 取消 → 不 close
  assert.deepEqual(await requestItemClose({ itemId: docId, registry, store, reason: 'tab-close' }), { status: 'cancelled' })
  assert.deepEqual(store.calls, [])
  // 第二次：guard ready → store.close
  assert.deepEqual(await requestItemClose({ itemId: docId, registry, store, reason: 'tab-close' }), { status: 'closed' })
  assert.deepEqual(store.calls, [['close', docId]])
  assert.deepEqual(seen, [[docId, 'tab-close'], [docId, 'tab-close']])
})

test('requestItemClose rejects unknown item ids', async () => {
  const result = await requestItemClose({ itemId: 'mystery:item', registry: createWorkbenchRegistry(), store: stubStore() })
  assert.equal(result.status, 'rejected')
})

test('openItem activation echo does not bump revision (tab click idempotence)', () => {
  const layout = openItem(createDefaultLayout(), 'chat:simple', { type: 'chat', singleton: true })
  const echo = openItem(layout, 'chat:simple', { type: 'chat', singleton: true })
  assert.equal(echo.revision, layout.revision)
  // 切换到别的 item 再回来：真激活，revision 单调递增
  const switched = openItem(layout, 'agent:codehub', { type: 'agent', singleton: true })
  assert.equal(switched.revision, layout.revision + 1)
})
