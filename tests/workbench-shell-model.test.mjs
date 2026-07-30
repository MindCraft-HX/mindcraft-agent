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
  // agent slot 无 adapter 快照 → 空 cluster（占位 + add），随后才是普通 item
  assert.deepEqual(
    tabs.map(tab => [tab.kind, tab.itemId]),
    [
      ['agent-placeholder', 'agent:codehub'],
      ['agent-add', 'agent:codehub'],
      ['item', 'chat:simple'],
      ['item', documentItemId('D:/repo/README.md')],
    ],
  )
  const [agentPlaceholder, , chat, doc] = tabs
  assert.deepEqual(
    { closable: agentPlaceholder.closable, closeKind: agentPlaceholder.closeKind, active: agentPlaceholder.active },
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
  assert.equal(titled[3].title, 'Custom')
  assert.deepEqual(projectGroupTabs(layout, 'group-nope'), [])
})

test('projectGroupTabs projects a type icon for item tabs (F3)', () => {
  let layout = openItem(createDefaultLayout(), 'chat:simple', { type: 'chat', singleton: true })
  layout = openItem(layout, 'document:home', { type: 'document-home', singleton: true })
  layout = openItem(layout, documentItemId('D:/repo/README.md'), { type: 'document', resourceId: 'D:/repo/README.md' })
  layout = openItem(layout, documentItemId('D:/repo/main.ts'), { type: 'document', resourceId: 'D:/repo/main.ts' })
  layout = openItem(layout, documentItemId('D:/repo/page.html'), { type: 'document', resourceId: 'D:/repo/page.html' })
  layout = openItem(layout, documentItemId('D:/repo/spec.pdf'), { type: 'document', resourceId: 'D:/repo/spec.pdf' })
  layout = openItem(layout, documentItemId('D:/repo/blob.bin'), { type: 'document', resourceId: 'D:/repo/blob.bin' })

  const tabs = projectGroupTabs(layout, PRIMARY_GROUP_ID)
  const iconByItemId = new Map(tabs.filter(tab => tab.kind === 'item').map(tab => [tab.itemId, tab.icon]))
  assert.equal(iconByItemId.get('chat:simple'), 'chat')
  assert.equal(iconByItemId.get('document:home'), 'docs')
  assert.equal(iconByItemId.get(documentItemId('D:/repo/README.md')), 'markdown')
  assert.equal(iconByItemId.get(documentItemId('D:/repo/main.ts')), 'code')
  assert.equal(iconByItemId.get(documentItemId('D:/repo/page.html')), 'html')
  assert.equal(iconByItemId.get(documentItemId('D:/repo/spec.pdf')), 'pdf')
  // 不可预览类型回落通用文件图标
  assert.equal(iconByItemId.get(documentItemId('D:/repo/blob.bin')), 'file')
  // agent cluster tab 不带 item 图标（走 iconClass 投影）
  assert.equal(tabs.find(tab => tab.kind === 'agent-placeholder').icon, undefined)
})

test('agent slot expands into a continuous project tab cluster', () => {
  const layout = openItem(createDefaultLayout(), 'chat:simple', { type: 'chat', singleton: true })
  const snapshot = {
    activeProjectId: 'p2',
    tabs: [
      { id: 'p1', title: '项目一', running: true, iconClass: 'icon-claude', iconStyle: { color: 'red' } },
      { id: 'p2', title: '项目二', pending: true, notification: true },
    ],
  }
  const tabs = projectGroupTabs(layout, PRIMARY_GROUP_ID, { adapterSnapshots: { 'agent:codehub': snapshot } })
  assert.deepEqual(
    tabs.map(tab => tab.key),
    ['agent-project:p1', 'agent-project:p2', 'agent:codehub:add', 'chat:simple'],
  )
  const [p1, p2, add] = tabs
  // agent 不是 group active tab（chat 是）→ cluster 全部不 active
  assert.equal(p1.active, false)
  assert.equal(p2.active, false)
  // clusterIndex 与 adapter 快照 tabs 数组下标一致（拖拽排序命令的下标空间）
  assert.equal(p1.clusterIndex, 0)
  assert.equal(p2.clusterIndex, 1)
  assert.deepEqual(
    { kind: p1.kind, projectId: p1.projectId, title: p1.title, running: p1.running, iconClass: p1.iconClass, closable: p1.closable, closeKind: p1.closeKind },
    { kind: 'agent-project', projectId: 'p1', title: '项目一', running: true, iconClass: 'icon-claude', closable: true, closeKind: 'agent-project' },
  )
  assert.deepEqual({ pending: p2.pending, notification: p2.notification }, { pending: true, notification: true })
  assert.equal(add.kind, 'agent-add')

  // agent 成为 active tab 后，activeProjectId 对应的项目 tab active
  const agentActiveLayout = openItem(layout, 'agent:codehub', { type: 'agent', singleton: true })
  const tabs2 = projectGroupTabs(agentActiveLayout, PRIMARY_GROUP_ID, { adapterSnapshots: { 'agent:codehub': snapshot } })
  assert.equal(tabs2[0].active, false)
  assert.equal(tabs2[1].active, true)
  assert.equal(tabs2[2].active, false) // add 入口永不 active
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

  // adapter 未绑定（残留 item，宿主域已退役）：无 dirty 事实源可守，
  // 直接摘布局引用——不留关不掉的死 tab（边界6a）
  assert.deepEqual(await requestItemClose({ itemId: docId, registry, store }), { status: 'closed' })
  assert.deepEqual(store.calls, [['close', docId]])

  store.calls.length = 0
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

test('activateTabCommand dispatches by tab kind', async () => {
  const { activateTabCommand } = await import('../src/workbench/workbenchShellModel.mjs')
  const layout = openItem(createDefaultLayout(), 'chat:simple', { type: 'chat', singleton: true })
  const calls = []
  const store = { open: (...args) => calls.push(['open', ...args]) }
  const adapter = {
    activate: context => calls.push(['activate', context]),
    showAgentPicker: () => calls.push(['picker']),
  }

  // 普通 item：store.open 幂等激活
  assert.deepEqual(
    activateTabCommand({ tab: { kind: 'item', itemId: 'chat:simple' }, store, layout, adapter }),
    { status: 'activated' },
  )
  assert.deepEqual(calls[0], ['open', 'chat:simple', { type: 'chat', singleton: true }, { target: 'active' }])

  // agent 项目 tab：先把 agent slot 激活，再委托 adapter.activate
  calls.length = 0
  assert.deepEqual(
    activateTabCommand({ tab: { kind: 'agent-project', itemId: 'agent:codehub', projectId: 'p1' }, store, layout, adapter }),
    { status: 'activated' },
  )
  assert.deepEqual(calls, [
    ['open', 'agent:codehub', { type: 'agent', singleton: true }, { target: 'active' }],
    ['activate', { projectId: 'p1' }],
  ])

  // "+"：激活 agent slot 并打开现有 picker，不创建第二个选择器
  calls.length = 0
  assert.deepEqual(
    activateTabCommand({ tab: { kind: 'agent-add', itemId: 'agent:codehub' }, store, layout, adapter }),
    { status: 'picker-opened' },
  )
  assert.deepEqual(calls, [
    ['open', 'agent:codehub', { type: 'agent', singleton: true }, { target: 'active' }],
    ['picker'],
  ])

  // adapter 缺失 / 非法 tab / 未知 item
  assert.deepEqual(
    activateTabCommand({ tab: { kind: 'agent-project', itemId: 'agent:codehub', projectId: 'p1' }, store, layout, adapter: null }),
    { status: 'adapter-missing' },
  )
  assert.deepEqual(activateTabCommand({ tab: null, store, layout, adapter }), { status: 'rejected', reason: 'invalid-tab' })
  assert.deepEqual(
    activateTabCommand({ tab: { kind: 'item', itemId: 'document:ghost' }, store, layout, adapter }),
    { status: 'rejected', reason: 'unknown-item' },
  )
})

test('closeTabCommand delegates agent projects and routes items by closeKind', async () => {
  const { closeTabCommand } = await import('../src/workbench/workbenchShellModel.mjs')
  const registry = createWorkbenchRegistry()
  const calls = []
  const store = {
    hide: itemId => calls.push(['hide', itemId]),
    close: itemId => calls.push(['close', itemId]),
  }
  const adapter = { closeProject: async projectId => { calls.push(['closeProject', projectId]); return true } }

  // agent 项目 tab：委托 CodeHub adapter（项目 tab 事实源）
  assert.deepEqual(
    await closeTabCommand({ tab: { kind: 'agent-project', itemId: 'agent:codehub', projectId: 'p1' }, registry, store, adapter }),
    { status: 'closed' },
  )
  assert.deepEqual(calls, [['closeProject', 'p1']])

  // 占位 / add 不可关闭
  assert.deepEqual(
    await closeTabCommand({ tab: { kind: 'agent-placeholder', itemId: 'agent:codehub' }, registry, store, adapter }),
    { status: 'rejected', reason: 'not-closable' },
  )
  assert.deepEqual(
    await closeTabCommand({ tab: { kind: 'agent-add', itemId: 'agent:codehub' }, registry, store, adapter }),
    { status: 'rejected', reason: 'not-closable' },
  )

  // adapter 缺失 → adapter-missing，不动布局
  assert.deepEqual(
    await closeTabCommand({ tab: { kind: 'agent-project', itemId: 'agent:codehub', projectId: 'p1' }, registry, store, adapter: null }),
    { status: 'adapter-missing' },
  )

  // 普通 item 回落 requestItemClose（hide 三分发）
  assert.deepEqual(
    await closeTabCommand({ tab: { kind: 'item', itemId: 'chat:simple' }, registry, store, adapter }),
    { status: 'closed' },
  )
  assert.deepEqual(calls[calls.length - 1], ['hide', 'chat:simple'])
})

test('reorderTabCommand 仅对 agent-project 组合委托 adapter.reorderProjects', async () => {
  const { reorderTabCommand } = await import('../src/workbench/workbenchShellModel.mjs')
  const calls = []
  const adapter = {
    reorderProjects: (fromIndex, toIndex) => { calls.push([fromIndex, toIndex]); return fromIndex !== 9 },
  }
  const tab = { kind: 'agent-project', itemId: 'agent:codehub', projectId: 'p1', clusterIndex: 0 }
  const target = { kind: 'agent-project', itemId: 'agent:codehub', projectId: 'p2', clusterIndex: 2 }

  // 正常委托：clusterIndex 透传（顺序事实源是 CodeHub，Workbench 不自行排序）
  assert.deepEqual(reorderTabCommand({ tab, targetTab: target, adapter }), { status: 'reordered' })
  assert.deepEqual(calls, [[0, 2]])

  // adapter 返回 false（内部校验拒绝）→ cancelled
  calls.length = 0
  assert.deepEqual(
    reorderTabCommand({ tab: { ...tab, clusterIndex: 9 }, targetTab: target, adapter }),
    { status: 'cancelled' },
  )
  assert.deepEqual(calls, [[9, 2]])

  // 同一 tab / 非 agent-project 组合 / adapter 缺失均拒绝，不触达 adapter
  calls.length = 0
  assert.deepEqual(reorderTabCommand({ tab, targetTab: tab, adapter }), { status: 'rejected', reason: 'same-tab' })
  assert.deepEqual(
    reorderTabCommand({ tab, targetTab: { kind: 'item', itemId: 'chat:simple' }, adapter }),
    { status: 'rejected', reason: 'not-reorderable' },
  )
  assert.deepEqual(
    reorderTabCommand({ tab: { kind: 'agent-placeholder', itemId: 'agent:codehub' }, targetTab: target, adapter }),
    { status: 'rejected', reason: 'not-reorderable' },
  )
  assert.deepEqual(reorderTabCommand({ tab, targetTab: target, adapter: null }), { status: 'adapter-missing' })
  assert.deepEqual(calls, [])
})

test('moveTabCommand 跨栏移动：item 与 agent slot 整体移动，不变式拒绝', async () => {
  const { moveTabCommand } = await import('../src/workbench/workbenchShellModel.mjs')
  const calls = []
  const store = { move: (...args) => calls.push(args) }

  // 双组布局：chat 在 secondary，primary 有 agent + 一个文档
  let layout = openItem(createDefaultLayout(), documentItemId('D:/repo/a.md'), { type: 'document', resourceId: 'D:/repo/a.md' })
  layout = openItem(layout, 'chat:simple', { type: 'chat', singleton: true }, { target: 'beside' })
  const docId = documentItemId('D:/repo/a.md')

  // 普通 item 跨栏移动：委托 store.move（moveItem 的 ensureSecondary/merge 负责分屏与合并）
  assert.deepEqual(
    moveTabCommand({ tab: { kind: 'item', itemId: docId }, targetGroupId: SECONDARY_GROUP_ID, store, layout }),
    { status: 'moved', itemId: docId, targetGroupId: SECONDARY_GROUP_ID },
  )
  assert.deepEqual(calls, [[docId, SECONDARY_GROUP_ID]])

  // agent 项目 tab：cluster 不是独立 item，移动整个 agent:codehub slot
  calls.length = 0
  assert.deepEqual(
    moveTabCommand({ tab: { kind: 'agent-project', itemId: 'agent:codehub', projectId: 'p1' }, targetGroupId: SECONDARY_GROUP_ID, store, layout }),
    { status: 'moved', itemId: 'agent:codehub', targetGroupId: SECONDARY_GROUP_ID },
  )
  assert.deepEqual(calls, [['agent:codehub', SECONDARY_GROUP_ID]])

  // 已在目标组 → no-op；占位/add 不可移动；未知 item / 非法 group 拒绝
  calls.length = 0
  assert.deepEqual(
    moveTabCommand({ tab: { kind: 'item', itemId: 'chat:simple' }, targetGroupId: SECONDARY_GROUP_ID, store, layout }),
    { status: 'already-in-group' },
  )
  assert.deepEqual(
    moveTabCommand({ tab: { kind: 'agent-placeholder', itemId: 'agent:codehub' }, targetGroupId: SECONDARY_GROUP_ID, store, layout }),
    { status: 'rejected', reason: 'not-movable' },
  )
  assert.deepEqual(
    moveTabCommand({ tab: { kind: 'agent-add', itemId: 'agent:codehub' }, targetGroupId: SECONDARY_GROUP_ID, store, layout }),
    { status: 'rejected', reason: 'not-movable' },
  )
  assert.deepEqual(
    moveTabCommand({ tab: { kind: 'item', itemId: 'document:ghost' }, targetGroupId: SECONDARY_GROUP_ID, store, layout }),
    { status: 'rejected', reason: 'unknown-item' },
  )
  assert.deepEqual(
    moveTabCommand({ tab: { kind: 'item', itemId: docId }, targetGroupId: 'group-x', store, layout }),
    { status: 'rejected', reason: 'invalid-group' },
  )
  assert.deepEqual(moveTabCommand({ tab: null, targetGroupId: SECONDARY_GROUP_ID, store, layout }), { status: 'rejected', reason: 'invalid-tab' })
  assert.deepEqual(calls, [])

  // primary 不得为空：单 item 的 primary 拒绝搬空（layoutModel 不变式的显式前置）
  const singlePrimary = createDefaultLayout() // 只有 agent:codehub
  assert.deepEqual(
    moveTabCommand({ tab: { kind: 'agent-project', itemId: 'agent:codehub', projectId: 'p1' }, targetGroupId: SECONDARY_GROUP_ID, store, layout: singlePrimary }),
    { status: 'rejected', reason: 'primary-not-empty' },
  )
  // 但 primary 有第二个 item 时，agent 可以搬走（文档留在 primary）
  assert.equal(
    moveTabCommand({ tab: { kind: 'item', itemId: docId }, targetGroupId: SECONDARY_GROUP_ID, store, layout }).status,
    'moved',
  )
})

test('isParkedSplitWidth 仅在双 group 且宽度不足两个 320 时折叠', async () => {
  const { isParkedSplitWidth, MIN_GROUP_WIDTH_PX } = await import('../src/workbench/workbenchShellModel.mjs')
  assert.equal(MIN_GROUP_WIDTH_PX, 320)
  assert.equal(isParkedSplitWidth(639, true), true)
  assert.equal(isParkedSplitWidth(640, true), false) // 恰好容下两个 320 不折叠
  assert.equal(isParkedSplitWidth(1000, true), false)
  // 单 group 永不 parked（没有 secondary 可折）
  assert.equal(isParkedSplitWidth(300, false), false)
  // 非法宽度（未测量/0）不折叠
  assert.equal(isParkedSplitWidth(0, true), false)
  assert.equal(isParkedSplitWidth(Number.NaN, true), false)
})

test('resolveParkedPromotion 仅提升被激活的 parked secondary item', async () => {
  const { resolveParkedPromotion } = await import('../src/workbench/workbenchShellModel.mjs')
  let layout = openItem(createDefaultLayout(), documentItemId('D:/repo/a.md'), { type: 'document', resourceId: 'D:/repo/a.md' })
  layout = openItem(layout, 'chat:simple', { type: 'chat', singleton: true }, { target: 'beside' })
  // chat 在 secondary 且被激活 → 提升为 primary active
  assert.deepEqual(resolveParkedPromotion(layout), { itemId: 'chat:simple', targetGroupId: PRIMARY_GROUP_ID })

  // activeGroup 是 primary（resize 折叠本身不改归属）→ 不提升
  const primaryActive = openItem(layout, 'agent:codehub', { type: 'agent', singleton: true })
  assert.equal(resolveParkedPromotion(primaryActive), null)

  // 单 group / 空 secondary（无 active item）/ 非法输入 → null
  assert.equal(resolveParkedPromotion(createDefaultLayout()), null)
  const idleSecondary = {
    ...layout,
    groups: layout.groups.map(group => (group.id === SECONDARY_GROUP_ID ? { ...group, activeItemId: null } : group)),
  }
  assert.equal(resolveParkedPromotion(idleSecondary), null)
  assert.equal(resolveParkedPromotion(null), null)
})

test('closeActiveTabCommand 按当前组合 tab kind 路由（设计 729）', async () => {
  const { closeActiveTabCommand } = await import('../src/workbench/workbenchShellModel.mjs')
  const calls = []
  const store = {
    hide: itemId => calls.push(['hide', itemId]),
    close: itemId => calls.push(['close', itemId]),
  }
  const registry = createWorkbenchRegistry()
  const docId = documentItemId('D:/repo/a.md')
  // document adapter：dirty guard 直接 ready
  registry.bindAdapter('document', {
    getSnapshot: () => ({}),
    subscribe: () => () => {},
    activate: () => {},
    deactivate: () => {},
    requestClose: async itemId => { calls.push(['requestClose', itemId]); return { status: 'ready' } },
  })
  const agentAdapter = {
    getSnapshot: () => ({ activeProjectId: 'p1' }),
    closeProject: async projectId => { calls.push(['closeProject', projectId]); return true },
  }

  // active tab = agent slot：关闭 CodeHub 当前项目 tab
  const agentLayout = createDefaultLayout()
  assert.deepEqual(
    await closeActiveTabCommand({ layout: agentLayout, registry, store, adapter: agentAdapter }),
    { status: 'closed' },
  )
  assert.deepEqual(calls, [['closeProject', 'p1']])

  // 空 cluster（无 activeProjectId = 占位 tab）→ 不可关闭
  calls.length = 0
  const emptyCluster = { getSnapshot: () => ({ activeProjectId: '' }), closeProject: async () => true }
  assert.deepEqual(
    await closeActiveTabCommand({ layout: agentLayout, registry, store, adapter: emptyCluster }),
    { status: 'rejected', reason: 'not-closable' },
  )
  assert.deepEqual(calls, [])

  // active tab = chat → hide 三分发
  calls.length = 0
  const chatLayout = openItem(agentLayout, 'chat:simple', { type: 'chat', singleton: true })
  assert.deepEqual(
    await closeActiveTabCommand({ layout: chatLayout, registry, store, adapter: agentAdapter }),
    { status: 'closed' },
  )
  assert.deepEqual(calls, [['hide', 'chat:simple']])

  // active tab = document → dirty guard 后 close
  calls.length = 0
  const docLayout = openItem(chatLayout, docId, { type: 'document', resourceId: 'D:/repo/a.md' })
  assert.deepEqual(
    await closeActiveTabCommand({ layout: docLayout, registry, store, adapter: agentAdapter }),
    { status: 'closed' },
  )
  assert.deepEqual(calls, [['requestClose', docId], ['close', docId]])

  // parked/不存在的 activeGroup → normalize 到 primary，不作用于隐藏 surface
  calls.length = 0
  const besideLayout = openItem(agentLayout, 'chat:simple', { type: 'chat', singleton: true }, { target: 'beside' })
  assert.equal(besideLayout.activeGroupId, SECONDARY_GROUP_ID)
  assert.deepEqual(
    await closeActiveTabCommand({ layout: besideLayout, registry, store, adapter: agentAdapter, parkedGroupId: SECONDARY_GROUP_ID }),
    { status: 'closed' },
  )
  assert.deepEqual(calls, [['closeProject', 'p1']]) // 落在 primary 的 agent，而非 parked 的 chat
  calls.length = 0
  const ghostActive = { ...chatLayout, activeGroupId: 'group-ghost' }
  assert.deepEqual(
    await closeActiveTabCommand({ layout: ghostActive, registry, store, adapter: agentAdapter }),
    { status: 'closed' },
  )
  // chatLayout 的 primary active tab 是 chat → normalize 后作用于 primary 当前 tab
  assert.deepEqual(calls, [['hide', 'chat:simple']])

  // 非法输入
  assert.deepEqual(
    await closeActiveTabCommand({ layout: null, registry, store, adapter: agentAdapter }),
    { status: 'rejected', reason: 'invalid-layout' },
  )
})

test('activateGroupCommand 点击激活 group（回声不 bump，空组拒绝）', async () => {
  const { activateGroupCommand } = await import('../src/workbench/workbenchShellModel.mjs')
  const calls = []
  const store = { open: (...args) => calls.push(args) }

  // 双组布局：chat 在 secondary
  let layout = createDefaultLayout()
  layout = openItem(layout, 'chat:simple', { type: 'chat', singleton: true }, { target: 'beside' })
  assert.equal(layout.activeGroupId, SECONDARY_GROUP_ID)

  // 已 active 的 group：no-op，不触达 store
  assert.deepEqual(
    activateGroupCommand({ store, layout, groupId: SECONDARY_GROUP_ID }),
    { status: 'already-active' },
  )
  assert.deepEqual(calls, [])

  // 非 active group：经 store.open 激活其 activeItemId（回声守卫在 layoutModel）
  assert.deepEqual(
    activateGroupCommand({ store, layout, groupId: PRIMARY_GROUP_ID }),
    { status: 'activated' },
  )
  assert.deepEqual(calls, [['agent:codehub', { type: 'agent', singleton: true }, { target: 'active' }]])

  // 空组 / 未知 item / 非法输入拒绝
  const emptySecondary = { ...layout, groups: [...layout.groups, { id: 'group-x', itemIds: [], activeItemId: null }] }
  assert.deepEqual(
    activateGroupCommand({ store, layout: emptySecondary, groupId: 'group-x' }),
    { status: 'rejected', reason: 'empty-group' },
  )
  assert.deepEqual(activateGroupCommand({ store, layout, groupId: '' }), { status: 'rejected', reason: 'invalid-group' })
})

// ── 边界2：视图模式 project/docs（双视图，同一布局的两种投影）──

test('视图助手：路由派生视图，docs 视图只含文档域 item', async () => {
  const {
    VIEW_MODE,
    viewModeForRoutePath,
    itemInView,
    filterTabsForView,
    groupHasViewItems,
    effectiveActiveItemId,
  } = await import('../src/workbench/workbenchShellModel.mjs')

  assert.deepEqual({ ...VIEW_MODE }, { PROJECT: 'project', DOCS: 'docs' })
  // 路由三元组：mdViewer=docs 全屏文档模式；codeHub/chat=project；未知路由回落 project
  assert.equal(viewModeForRoutePath('/main/mdViewer'), VIEW_MODE.DOCS)
  assert.equal(viewModeForRoutePath('/main/codeHub'), VIEW_MODE.PROJECT)
  assert.equal(viewModeForRoutePath('/main/chat'), VIEW_MODE.PROJECT)
  assert.equal(viewModeForRoutePath('/main/home'), VIEW_MODE.PROJECT)

  const docId = documentItemId('D:/repo/README.md')
  // project 视图：全部分页混排（模块级收敛 边界6a——document:home 是完整
  // 文档模块，正常投影；边界5 的"主页仅 docs 落地页"随文件级分页退役）
  for (const itemId of ['agent:codehub', 'chat:simple', docId, 'document:home']) {
    assert.equal(itemInView(itemId, VIEW_MODE.PROJECT), true)
  }
  // docs 视图只含 document / document-home
  assert.equal(itemInView(docId, VIEW_MODE.DOCS), true)
  assert.equal(itemInView('document:home', VIEW_MODE.DOCS), true)
  assert.equal(itemInView('agent:codehub', VIEW_MODE.DOCS), false)
  assert.equal(itemInView('chat:simple', VIEW_MODE.DOCS), false)

  // filterTabsForView：project 不过滤（混排原样）；docs 按 tab.type
  // 过滤（agent cluster 全部滤掉），且文档模块固定首页（投影层排序，不改布局顺序）
  const tabs = [
    { kind: 'agent-project', type: 'agent' },
    { kind: 'agent-add', type: 'agent' },
    { kind: 'item', type: 'chat' },
    { kind: 'item', type: 'document' },
    { kind: 'item', type: 'document-home' },
  ]
  assert.deepEqual(filterTabsForView(tabs, VIEW_MODE.PROJECT).map(tab => tab.type), ['agent', 'agent', 'chat', 'document', 'document-home'])
  assert.deepEqual(filterTabsForView(tabs, VIEW_MODE.DOCS).map(tab => tab.type), ['document-home', 'document'])
  // 模块本在首位时顺序不变；多文档保持布局相对顺序（sort 稳定）
  const reordered = filterTabsForView([
    { kind: 'item', type: 'document', itemId: 'document:a' },
    { kind: 'item', type: 'document-home', itemId: 'document:home' },
    { kind: 'item', type: 'document', itemId: 'document:b' },
  ], VIEW_MODE.DOCS)
  assert.deepEqual(reordered.map(tab => tab.itemId), ['document:home', 'document:a', 'document:b'])

  // groupHasViewItems / effectiveActiveItemId
  const group = { itemIds: ['agent:codehub', docId], activeItemId: 'agent:codehub' }
  assert.equal(groupHasViewItems(group, VIEW_MODE.PROJECT), true)
  assert.equal(groupHasViewItems(group, VIEW_MODE.DOCS), true)
  assert.equal(groupHasViewItems({ itemIds: ['agent:codehub', 'chat:simple'] }, VIEW_MODE.DOCS), false)
  assert.equal(groupHasViewItems({ itemIds: ['document:home'] }, VIEW_MODE.PROJECT), true)
  assert.equal(groupHasViewItems(null, VIEW_MODE.DOCS), false)
  // 布局 active 被过滤 → 回落组内首个视图内 item；project 视图恒取布局 active
  assert.equal(effectiveActiveItemId(group, VIEW_MODE.DOCS), docId)
  assert.equal(effectiveActiveItemId(group, VIEW_MODE.PROJECT), 'agent:codehub')
  // project 视图下布局 active 是文档模块（模块级投影不过滤）→ 恒取布局 active
  assert.equal(
    effectiveActiveItemId({ itemIds: ['agent:codehub', 'document:home'], activeItemId: 'document:home' }, VIEW_MODE.PROJECT),
    'document:home',
  )
  assert.equal(effectiveActiveItemId({ itemIds: ['chat:simple'], activeItemId: 'chat:simple' }, VIEW_MODE.DOCS), null)
  assert.equal(effectiveActiveItemId(null, VIEW_MODE.DOCS), null)
})

test('activateGroupCommand 在 docs 视图激活视图内有效 active（不激活隐藏的 agent）', async () => {
  const { VIEW_MODE, activateGroupCommand } = await import('../src/workbench/workbenchShellModel.mjs')
  const calls = []
  const store = { open: (...args) => calls.push(args) }
  const docId = documentItemId('D:/repo/a.md')

  // primary=[agent, doc]，布局 active=agent；activeGroup 在 secondary
  let layout = openItem(createDefaultLayout(), docId, { type: 'document', resourceId: 'D:/repo/a.md' })
  layout = openItem(layout, 'agent:codehub', { type: 'agent', singleton: true }) // primary active=agent
  layout = openItem(layout, 'chat:simple', { type: 'chat', singleton: true }, { target: 'beside' })
  assert.equal(layout.activeGroupId, SECONDARY_GROUP_ID)

  // docs 视图点击 primary：激活视图内首个文档，而非布局 active 的 agent
  assert.deepEqual(
    activateGroupCommand({ store, layout, groupId: PRIMARY_GROUP_ID, viewMode: VIEW_MODE.DOCS }),
    { status: 'activated' },
  )
  assert.deepEqual(calls, [[docId, { type: 'document', resourceId: 'D:/repo/a.md' }, { target: 'active' }]])

  // 视图内无任何 item 的 group（纯 agent/chat）→ empty-group 拒绝
  calls.length = 0
  const agentOnly = createDefaultLayout()
  layout = openItem(agentOnly, 'chat:simple', { type: 'chat', singleton: true }, { target: 'beside' })
  assert.deepEqual(
    activateGroupCommand({ store, layout, groupId: PRIMARY_GROUP_ID, viewMode: VIEW_MODE.DOCS }),
    { status: 'rejected', reason: 'empty-group' },
  )
  assert.deepEqual(calls, [])
})

test('closeActiveTabCommand 在 docs 视图只关看得见的 tab（视图内有效 active）', async () => {
  const { VIEW_MODE, closeActiveTabCommand } = await import('../src/workbench/workbenchShellModel.mjs')
  const calls = []
  const store = {
    hide: itemId => calls.push(['hide', itemId]),
    close: itemId => calls.push(['close', itemId]),
  }
  const registry = createWorkbenchRegistry()
  const docId = documentItemId('D:/repo/a.md')
  registry.bindAdapter('document', {
    getSnapshot: () => ({}),
    subscribe: () => () => {},
    activate: () => {},
    deactivate: () => {},
    requestClose: async itemId => { calls.push(['requestClose', itemId]); return { status: 'ready' } },
  })
  const agentAdapter = {
    getSnapshot: () => ({ activeProjectId: 'p1' }),
    closeProject: async projectId => { calls.push(['closeProject', projectId]); return true },
  }

  // primary=[agent, doc]，布局 active=agent；docs 视图 Ctrl+W 必须关 doc，
  // 不得关掉看不见的 agent 项目 tab
  let layout = openItem(createDefaultLayout(), docId, { type: 'document', resourceId: 'D:/repo/a.md' })
  layout = openItem(layout, 'agent:codehub', { type: 'agent', singleton: true })
  assert.deepEqual(
    await closeActiveTabCommand({ layout, registry, store, adapter: agentAdapter, viewMode: VIEW_MODE.DOCS }),
    { status: 'closed' },
  )
  assert.deepEqual(calls, [['requestClose', docId], ['close', docId]])

  // 视图内无 active tab（纯 agent 布局）→ no-active-tab，不动 agent
  calls.length = 0
  assert.deepEqual(
    await closeActiveTabCommand({ layout: createDefaultLayout(), registry, store, adapter: agentAdapter, viewMode: VIEW_MODE.DOCS }),
    { status: 'rejected', reason: 'no-active-tab' },
  )
  assert.deepEqual(calls, [])

  // project 视图行为不变：布局 active=agent → 关 CodeHub 当前项目
  assert.deepEqual(
    await closeActiveTabCommand({ layout, registry, store, adapter: agentAdapter, viewMode: VIEW_MODE.PROJECT }),
    { status: 'closed' },
  )
  assert.deepEqual(calls, [['closeProject', 'p1']])
})

test('splitItemCommand 在 primary/secondary 之间移动（向右拆分/移回左侧）', async () => {
  const { splitItemCommand } = await import('../src/workbench/workbenchShellModel.mjs')
  const calls = []
  const store = { move: (...args) => calls.push(args) }
  const docA = documentItemId('D:/repo/a.md')
  const docB = documentItemId('D:/repo/b.md')

  // 文档在 primary → 移入 secondary（向右拆分；ensureSecondary 由 store.move 负责）
  let layout = openItem(createDefaultLayout(), 'agent:codehub', { type: 'agent', singleton: true })
  layout = openItem(layout, docA, { type: 'document', resourceId: 'D:/repo/a.md' })
  assert.deepEqual(
    splitItemCommand({ itemId: docA, store, layout }),
    { status: 'moved', itemId: docA, targetGroupId: SECONDARY_GROUP_ID },
  )
  assert.deepEqual(calls, [[docA, SECONDARY_GROUP_ID]])

  // 文档已在 secondary → 移回 primary（移回左侧；腾空自动 merge 由 store.move 负责）
  calls.length = 0
  layout = openItem(layout, docB, { type: 'document', resourceId: 'D:/repo/b.md' }, { target: 'beside' })
  assert.deepEqual(
    splitItemCommand({ itemId: docB, store, layout }),
    { status: 'moved', itemId: docB, targetGroupId: PRIMARY_GROUP_ID },
  )
  assert.deepEqual(calls, [[docB, PRIMARY_GROUP_ID]])

  // 未知 item / 缺参 → 拒绝且不触碰 store
  calls.length = 0
  assert.deepEqual(
    splitItemCommand({ itemId: 'document:missing', store, layout }),
    { status: 'rejected', reason: 'unknown-item' },
  )
  assert.deepEqual(splitItemCommand({}), { status: 'rejected', reason: 'invalid-item' })
  assert.deepEqual(splitItemCommand({ itemId: docA }), { status: 'rejected', reason: 'invalid-item' })
  assert.deepEqual(calls, [])

  // primary 仅剩一个 item 时不搬空（不变式经 moveTabCommand 前置校验）
  calls.length = 0
  const solo = {
    ...createDefaultLayout(),
    groups: [{ id: PRIMARY_GROUP_ID, size: 1, activeItemId: docA, itemIds: [docA] }],
    items: { [docA]: { type: 'document', resourceId: 'D:/repo/a.md' } },
  }
  assert.deepEqual(
    splitItemCommand({ itemId: docA, store, layout: solo }),
    { status: 'rejected', reason: 'primary-not-empty' },
  )
  assert.deepEqual(calls, [])
})
