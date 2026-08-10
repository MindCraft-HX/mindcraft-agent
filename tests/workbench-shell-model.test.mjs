import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createDefaultLayout,
  moveItem,
  openItem,
  PRIMARY_GROUP_ID,
  SECONDARY_GROUP_ID,
} from '../src/workbench/layoutModel.mjs'
import { setWorkbenchNotifier } from '../src/workbench/workbenchNotices.mjs'
import {
  projectGroupTabs,
  requestItemClose,
  splitterSizesAfterDrag,
  titleForItem,
  cycleWorkbenchItemCommand,
  toggleDocumentHomePagedCommand,
  toggleItemPagedCommand,
} from '../src/workbench/workbenchShellModel.mjs'
import { WEB_PREVIEW_ITEM_ID } from '../src/workbench/workbenchRegistry.mjs'

test('titleForItem prefers the adapter title and stays empty otherwise (i18n by the Vue layer)', () => {
  assert.equal(titleForItem('chat:simple', { title: '未保存的会话' }), '未保存的会话')
  assert.equal(titleForItem('agent:codehub', null), '')
  assert.equal(titleForItem('chat:simple', null), '')
  assert.equal(titleForItem('document:home', null), '')
  // adapter 标题为空串时不造标题（模块 tab 名走 i18n）
  assert.equal(titleForItem('document:home', { title: '' }), '')
})

test('projectGroupTabs projects closability and closeKind from the registry', () => {
  let layout = openItem(createDefaultLayout(), 'chat:simple', { type: 'chat', singleton: true })
  layout = openItem(layout, 'document:home', { type: 'document-home', singleton: true })

  const tabs = projectGroupTabs(layout, PRIMARY_GROUP_ID)
  // agent slot 无 adapter 快照 → 空 cluster（占位 + add），随后才是普通 item
  assert.deepEqual(
    tabs.map(tab => [tab.kind, tab.itemId]),
    [
      ['agent-placeholder', 'agent:codehub'],
      ['agent-add', 'agent:codehub'],
      ['item', 'chat:simple'],
      ['item', 'document:home'],
    ],
  )
  const [agentPlaceholder, , chat, home] = tabs
  assert.deepEqual(
    { closable: agentPlaceholder.closable, closeKind: agentPlaceholder.closeKind, active: agentPlaceholder.active },
    { closable: false, closeKind: 'none', active: false },
  )
  assert.deepEqual(
    { closable: chat.closable, closeKind: chat.closeKind, title: chat.title },
    { closable: true, closeKind: 'hide', title: '' },
  )
  assert.deepEqual(
    { closable: home.closable, closeKind: home.closeKind, title: home.title, active: home.active },
    { closable: true, closeKind: 'hide', title: '', active: true },
  )

  // adapter 快照注入标题；未知 group 投影为空
  const titled = projectGroupTabs(layout, PRIMARY_GROUP_ID, {
    adapterSnapshots: { 'document:home': { title: 'Custom' } },
  })
  assert.equal(titled[3].title, 'Custom')
  assert.deepEqual(projectGroupTabs(layout, 'group-nope'), [])
})

test('projectGroupTabs projects a type icon for item tabs (F3)', () => {
  let layout = openItem(createDefaultLayout(), 'chat:simple', { type: 'chat', singleton: true })
  layout = openItem(layout, 'document:home', { type: 'document-home', singleton: true })

  const tabs = projectGroupTabs(layout, PRIMARY_GROUP_ID)
  const iconByItemId = new Map(tabs.filter(tab => tab.kind === 'item').map(tab => [tab.itemId, tab.icon]))
  // singleton 模块固定语义图标（文件级 viewer 图标随 document 类型退役）
  assert.equal(iconByItemId.get('chat:simple'), 'chat')
  assert.equal(iconByItemId.get('document:home'), 'docs')
  // agent cluster tab 不带 item 图标（走 iconClass 投影）
  assert.equal(tabs.find(tab => tab.kind === 'agent-placeholder').icon, undefined)
})

test('iconForItem maps web-preview to the browser icon (B6 G5/C3)', async () => {
  const { iconForItem } = await import('../src/workbench/workbenchShellModel.mjs')
  assert.equal(iconForItem('web:preview'), 'browser')
  assert.equal(iconForItem('chat:simple'), 'chat')
  assert.equal(iconForItem('document:home'), 'docs')
  // agent slot 走 cluster 投影，无 item 图标
  assert.equal(iconForItem('agent:codehub'), '')
  assert.equal(iconForItem('unknown:id'), '')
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

test('requestItemClose rejects the non-closable agent surface', () => {
  const store = stubStore()
  const result = requestItemClose({ itemId: 'agent:codehub', store })
  assert.deepEqual(result, { status: 'rejected', reason: 'not-closable' })
  assert.deepEqual(store.calls, [])
})

test('requestItemClose routes hide-kind items through store.hide without an adapter', () => {
  const store = stubStore()
  for (const itemId of ['chat:simple', 'document:home']) {
    const result = requestItemClose({ itemId, store })
    assert.deepEqual(result, { status: 'closed' })
  }
  assert.deepEqual(store.calls, [['hide', 'chat:simple'], ['hide', 'document:home']])
})

test('requestItemClose rejects unknown item ids', () => {
  const result = requestItemClose({ itemId: 'mystery:item', store: stubStore() })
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
    activateTabCommand({ tab: { kind: 'item', itemId: 'note:ghost' }, store, layout, adapter }),
    { status: 'rejected', reason: 'unknown-item' },
  )
})

test('closeTabCommand delegates agent projects and routes items by closeKind', async () => {
  const { closeTabCommand } = await import('../src/workbench/workbenchShellModel.mjs')
  const calls = []
  const store = {
    hide: itemId => calls.push(['hide', itemId]),
    close: itemId => calls.push(['close', itemId]),
  }
  const adapter = { closeProject: async projectId => { calls.push(['closeProject', projectId]); return true } }

  // agent 项目 tab：委托 CodeHub adapter（项目 tab 事实源）
  assert.deepEqual(
    await closeTabCommand({ tab: { kind: 'agent-project', itemId: 'agent:codehub', projectId: 'p1' }, store, adapter }),
    { status: 'closed' },
  )
  assert.deepEqual(calls, [['closeProject', 'p1']])

  // 占位 / add 不可关闭
  assert.deepEqual(
    await closeTabCommand({ tab: { kind: 'agent-placeholder', itemId: 'agent:codehub' }, store, adapter }),
    { status: 'rejected', reason: 'not-closable' },
  )
  assert.deepEqual(
    await closeTabCommand({ tab: { kind: 'agent-add', itemId: 'agent:codehub' }, store, adapter }),
    { status: 'rejected', reason: 'not-closable' },
  )

  // adapter 缺失 → adapter-missing，不动布局
  assert.deepEqual(
    await closeTabCommand({ tab: { kind: 'agent-project', itemId: 'agent:codehub', projectId: 'p1' }, store, adapter: null }),
    { status: 'adapter-missing' },
  )

  // 普通 item 回落 requestItemClose（hide 分发）
  assert.deepEqual(
    await closeTabCommand({ tab: { kind: 'item', itemId: 'chat:simple' }, store, adapter }),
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

  // 双组布局：chat 在 secondary，primary 有 agent + 文档模块
  let layout = openItem(createDefaultLayout(), 'document:home', { type: 'document-home', singleton: true })
  layout = openItem(layout, 'chat:simple', { type: 'chat', singleton: true }, { target: 'beside' })
  const homeId = 'document:home'

  // 普通 item 跨栏移动：委托 store.move（moveItem 的 ensureSecondary/merge 负责分屏与合并）
  assert.deepEqual(
    moveTabCommand({ tab: { kind: 'item', itemId: homeId }, targetGroupId: SECONDARY_GROUP_ID, store, layout }),
    { status: 'moved', itemId: homeId, targetGroupId: SECONDARY_GROUP_ID },
  )
  assert.deepEqual(calls, [[homeId, SECONDARY_GROUP_ID]])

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
    moveTabCommand({ tab: { kind: 'item', itemId: 'note:ghost' }, targetGroupId: SECONDARY_GROUP_ID, store, layout }),
    { status: 'rejected', reason: 'unknown-item' },
  )
  assert.deepEqual(
    moveTabCommand({ tab: { kind: 'item', itemId: homeId }, targetGroupId: 'group-x', store, layout }),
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
  // 但 primary 有第二个 item 时，agent 可以搬走（文档模块留在 primary）
  assert.equal(
    moveTabCommand({ tab: { kind: 'item', itemId: homeId }, targetGroupId: SECONDARY_GROUP_ID, store, layout }).status,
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
  let layout = openItem(createDefaultLayout(), 'document:home', { type: 'document-home', singleton: true })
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
  const agentAdapter = {
    getSnapshot: () => ({ activeProjectId: 'p1' }),
    closeProject: async projectId => { calls.push(['closeProject', projectId]); return true },
  }

  // active tab = agent slot：关闭 CodeHub 当前项目 tab
  const agentLayout = createDefaultLayout()
  assert.deepEqual(
    await closeActiveTabCommand({ layout: agentLayout, store, adapter: agentAdapter }),
    { status: 'closed' },
  )
  assert.deepEqual(calls, [['closeProject', 'p1']])

  // 空 cluster（无 activeProjectId = 占位 tab）→ 不可关闭
  calls.length = 0
  const emptyCluster = { getSnapshot: () => ({ activeProjectId: '' }), closeProject: async () => true }
  assert.deepEqual(
    await closeActiveTabCommand({ layout: agentLayout, store, adapter: emptyCluster }),
    { status: 'rejected', reason: 'not-closable' },
  )
  assert.deepEqual(calls, [])

  // active tab = chat → hide 分发
  calls.length = 0
  const chatLayout = openItem(agentLayout, 'chat:simple', { type: 'chat', singleton: true })
  assert.deepEqual(
    await closeActiveTabCommand({ layout: chatLayout, store, adapter: agentAdapter }),
    { status: 'closed' },
  )
  assert.deepEqual(calls, [['hide', 'chat:simple']])

  // active tab = document:home → 同样 hide（模块级收敛后 workbench 不按文件粒度关闭）
  calls.length = 0
  const homeLayout = openItem(chatLayout, 'document:home', { type: 'document-home', singleton: true })
  assert.deepEqual(
    await closeActiveTabCommand({ layout: homeLayout, store, adapter: agentAdapter }),
    { status: 'closed' },
  )
  assert.deepEqual(calls, [['hide', 'document:home']])

  // parked/不存在的 activeGroup → normalize 到 primary，不作用于隐藏 surface
  calls.length = 0
  const besideLayout = openItem(agentLayout, 'chat:simple', { type: 'chat', singleton: true }, { target: 'beside' })
  assert.equal(besideLayout.activeGroupId, SECONDARY_GROUP_ID)
  assert.deepEqual(
    await closeActiveTabCommand({ layout: besideLayout, store, adapter: agentAdapter, parkedGroupId: SECONDARY_GROUP_ID }),
    { status: 'closed' },
  )
  assert.deepEqual(calls, [['closeProject', 'p1']]) // 落在 primary 的 agent，而非 parked 的 chat
  calls.length = 0
  const ghostActive = { ...chatLayout, activeGroupId: 'group-ghost' }
  assert.deepEqual(
    await closeActiveTabCommand({ layout: ghostActive, store, adapter: agentAdapter }),
    { status: 'closed' },
  )
  // chatLayout 的 primary active tab 是 chat → normalize 后作用于 primary 当前 tab
  assert.deepEqual(calls, [['hide', 'chat:simple']])

  // 非法输入
  assert.deepEqual(
    await closeActiveTabCommand({ layout: null, store, adapter: agentAdapter }),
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

// ── 边界6b：单一工作区——视图投影机械已删除，命令恒作用于布局 active ──

test('activateGroupCommand 激活布局 activeItemId（无视图投影，边界6b）', async () => {
  const { activateGroupCommand } = await import('../src/workbench/workbenchShellModel.mjs')
  const calls = []
  const store = { open: (...args) => calls.push(args) }

  // primary=[agent, document:home]，布局 active=agent；activeGroup 在 secondary
  let layout = openItem(createDefaultLayout(), 'document:home', { type: 'document-home', singleton: true })
  layout = openItem(layout, 'agent:codehub', { type: 'agent', singleton: true }) // primary active=agent
  layout = openItem(layout, 'chat:simple', { type: 'chat', singleton: true }, { target: 'beside' })
  assert.equal(layout.activeGroupId, SECONDARY_GROUP_ID)

  // 点击 primary：激活布局 active 的 agent（单一工作区无视图过滤）
  assert.deepEqual(
    activateGroupCommand({ store, layout, groupId: PRIMARY_GROUP_ID }),
    { status: 'activated' },
  )
  assert.deepEqual(calls, [['agent:codehub', { type: 'agent', singleton: true }, { target: 'active' }]])
})

test('closeActiveTabCommand 作用于布局 active tab（无视图投影，边界6b）', async () => {
  const { closeActiveTabCommand } = await import('../src/workbench/workbenchShellModel.mjs')
  const calls = []
  const store = {
    hide: itemId => calls.push(['hide', itemId]),
    close: itemId => calls.push(['close', itemId]),
  }
  const agentAdapter = {
    getSnapshot: () => ({ activeProjectId: 'p1' }),
    closeProject: async projectId => { calls.push(['closeProject', projectId]); return true },
  }

  // primary=[agent, document:home]，布局 active=document:home → Ctrl+W 隐藏文档模块
  let layout = openItem(createDefaultLayout(), 'document:home', { type: 'document-home', singleton: true })
  assert.deepEqual(
    await closeActiveTabCommand({ layout, store, adapter: agentAdapter }),
    { status: 'closed' },
  )
  assert.deepEqual(calls, [['hide', 'document:home']])

  // 布局 active=agent → 关 CodeHub 当前项目
  calls.length = 0
  layout = openItem(layout, 'agent:codehub', { type: 'agent', singleton: true })
  assert.deepEqual(
    await closeActiveTabCommand({ layout, store, adapter: agentAdapter }),
    { status: 'closed' },
  )
  assert.deepEqual(calls, [['closeProject', 'p1']])
})

test('splitItemCommand 在 primary/secondary 之间移动（向右拆分/移回左侧）', async () => {
  const { splitItemCommand } = await import('../src/workbench/workbenchShellModel.mjs')
  const calls = []
  const store = { move: (...args) => calls.push(args) }
  const homeId = 'document:home'
  const chatId = 'chat:simple'

  // 文档模块在 primary → 移入 secondary（向右拆分；ensureSecondary 由 store.move 负责）
  let layout = openItem(createDefaultLayout(), 'agent:codehub', { type: 'agent', singleton: true })
  layout = openItem(layout, homeId, { type: 'document-home', singleton: true })
  assert.deepEqual(
    splitItemCommand({ itemId: homeId, store, layout }),
    { status: 'moved', itemId: homeId, targetGroupId: SECONDARY_GROUP_ID },
  )
  assert.deepEqual(calls, [[homeId, SECONDARY_GROUP_ID]])

  // chat 已在 secondary → 移回 primary（移回左侧；腾空自动 merge 由 store.move 负责）
  // ——fake store 无 setMaximizedGroup：legacy move 回退路径
  calls.length = 0
  layout = openItem(layout, chatId, { type: 'chat', singleton: true }, { target: 'beside' })
  assert.deepEqual(
    splitItemCommand({ itemId: chatId, store, layout }),
    { status: 'moved', itemId: chatId, targetGroupId: PRIMARY_GROUP_ID },
  )
  assert.deepEqual(calls, [[chatId, PRIMARY_GROUP_ID]])

  // 真实 store 路径（setMaximizedGroup 可用）：chat 在 secondary → 全屏 = 临时
  // 最大化（布局不动、无 move）；再点 = 退出最大化
  const capableCalls = []
  const capable = {
    _max: null,
    getSnapshot() { return { maximizedGroupId: this._max } },
    open(...args) { capableCalls.push(['open', ...args]) },
    move(...args) { capableCalls.push(['move', ...args]) },
    setMaximizedGroup(id) { capableCalls.push(['maximize', id]); this._max = id },
  }
  assert.deepEqual(
    splitItemCommand({ itemId: chatId, store: capable, layout }),
    { status: 'toggled', maximizedGroupId: SECONDARY_GROUP_ID },
  )
  assert.deepEqual(capableCalls, [
    ['open', chatId, { type: 'chat', singleton: true }, { target: 'active' }],
    ['maximize', SECONDARY_GROUP_ID],
  ])
  capableCalls.length = 0
  assert.deepEqual(
    splitItemCommand({ itemId: chatId, store: capable, layout }),
    { status: 'toggled', maximizedGroupId: null },
  )
  assert.deepEqual(capableCalls, [['maximize', null]])

  // 未知 item / 缺参 → 拒绝且不触碰 store
  calls.length = 0
  assert.deepEqual(
    splitItemCommand({ itemId: 'note:missing', store, layout }),
    { status: 'rejected', reason: 'unknown-item' },
  )
  assert.deepEqual(splitItemCommand({}), { status: 'rejected', reason: 'invalid-item' })
  assert.deepEqual(splitItemCommand({ itemId: homeId }), { status: 'rejected', reason: 'invalid-item' })
  assert.deepEqual(calls, [])

  // primary 仅剩一个 item 时不搬空（不变式经 moveTabCommand 前置校验）
  calls.length = 0
  const solo = {
    ...createDefaultLayout(),
    groups: [{ id: PRIMARY_GROUP_ID, size: 1, activeItemId: homeId, itemIds: [homeId] }],
    items: { [homeId]: { type: 'document-home', singleton: true } },
  }
  assert.deepEqual(
    splitItemCommand({ itemId: homeId, store, layout: solo }),
    { status: 'rejected', reason: 'primary-not-empty' },
  )
  assert.deepEqual(calls, [])
})

test('toggleDocumentHomePagedCommand: 文档模块是所在组 active tab 时全屏=最大化/分页=移动，否则 reveal/open (边界11/12)', () => {
  const calls = []
  const store = {
    _max: null,
    move(itemId, targetGroupId) { calls.push(['move', itemId, targetGroupId]) },
    open(itemId, item, opts) { calls.push(['open', itemId, opts]) },
    getSnapshot() { return { maximizedGroupId: this._max } },
    setMaximizedGroup(id) { calls.push(['maximize', id]); this._max = id },
  }
  const home = 'document:home'
  const docItem = { type: 'document-home', singleton: true }

  // 文档模块不在布局 → revealed：命令直接 beside 打开（边界12 收口 reveal 分支，
  // 不再由调用方各自实现）
  let layout = createDefaultLayout()
  assert.deepEqual(toggleDocumentHomePagedCommand({ store, layout }), { status: 'revealed' })
  assert.deepEqual(calls, [['open', home, { target: 'beside' }]])

  // 在 secondary 但 active tab 是 chat → revealed（reveal 聚焦，不移动）
  calls.length = 0
  layout = openItem(layout, home, docItem, { target: 'beside' })
  layout = openItem(layout, 'chat:simple', { type: 'chat', singleton: true }, { target: 'beside' })
  assert.deepEqual(toggleDocumentHomePagedCommand({ store, layout }), { status: 'revealed' })
  assert.deepEqual(calls, [['open', home, { target: 'beside' }]])

  // 在 secondary 且是 active tab → 全屏 = secondary 临时最大化（布局不动，无 move）。
  // 谓词只看 activeItemId 不看 activeGroupId（评审 边界12-①）：strip 按钮所在
  // primary group 的 pointerdown capture 会先同步激活 primary——即使
  // activeGroupId 已被翻成 primary，回全屏 toggle 依然成立（修复前此场景
  // 永远退化为 reveal，按钮一个方向永久失效）
  calls.length = 0
  layout = openItem(layout, home, docItem, { target: 'active' }) // doc 成为 secondary active tab
  assert.equal(layout.groups[1].activeItemId, home)
  layout = openItem(layout, 'agent:codehub', { type: 'agent', singleton: true }, { target: 'active' })
  assert.equal(layout.activeGroupId, PRIMARY_GROUP_ID) // 模拟 pointerdown 抢先激活 primary
  assert.equal(layout.groups[1].activeItemId, home)
  assert.deepEqual(
    toggleDocumentHomePagedCommand({ store, layout }),
    { status: 'toggled', maximizedGroupId: SECONDARY_GROUP_ID },
  )
  // 激活归属同步 secondary（open active）后最大化；布局不动（无 move）
  assert.deepEqual(calls, [['open', home, { target: 'active' }], ['maximize', SECONDARY_GROUP_ID]])

  // 全屏态再点 = 退出最大化（原样恢复，无 move）
  calls.length = 0
  assert.deepEqual(
    toggleDocumentHomePagedCommand({ store, layout }),
    { status: 'toggled', maximizedGroupId: null },
  )
  assert.deepEqual(calls, [['maximize', null]])

  // 在 primary 且是 active tab → 移到 secondary（分页）
  calls.length = 0
  layout = moveItem(layout, home, PRIMARY_GROUP_ID) // doc 回 primary（chat 留 secondary）
  assert.equal(layout.groups[0].activeItemId, home)
  assert.deepEqual(
    toggleDocumentHomePagedCommand({ store, layout }),
    { status: 'toggled', targetGroupId: SECONDARY_GROUP_ID },
  )
  assert.deepEqual(calls, [['move', home, SECONDARY_GROUP_ID]])
})

test('toggleDocumentHomePagedCommand: 20 上限时 reveal 被阻断并明确提示，不静默 (边界12-②)', () => {
  const notices = []
  setWorkbenchNotifier(reason => notices.push(reason))
  try {
    const calls = []
    const store = {
      move(...args) { calls.push(['move', ...args]) },
      open(...args) { calls.push(['open', ...args]) },
    }
    // agent + 19 个 chat 分页 = 20 item 上限，document:home 不在其中
    let layout = createDefaultLayout()
    for (let index = 0; index < 19; index += 1) {
      layout = openItem(layout, `note:${index}`, { type: 'chat', resourceId: `/repo/${index}.md` })
    }
    assert.equal(Object.keys(layout.items).length, 20)

    assert.deepEqual(
      toggleDocumentHomePagedCommand({ store, layout }),
      { status: 'blocked', reason: 'items-limit' },
    )
    assert.deepEqual(notices, ['items-limit']) // 与侧栏入口同一提示路径
    assert.deepEqual(calls, []) // 阻断不触碰 store
  } finally {
    setWorkbenchNotifier(null)
  }
})

test('toggleItemPagedCommand: 浏览器模块复用同一状态机（验收 Q1：全屏=最大化/分页=移动 / reveal / 未知拒绝）', () => {
  const calls = []
  const store = {
    _max: null,
    move(itemId, targetGroupId) { calls.push(['move', itemId, targetGroupId]) },
    open(itemId, item, opts) { calls.push(['open', itemId, opts]) },
    getSnapshot() { return { maximizedGroupId: this._max } },
    setMaximizedGroup(id) { calls.push(['maximize', id]); this._max = id },
  }
  const preview = WEB_PREVIEW_ITEM_ID
  const previewItem = { type: 'web-preview', singleton: true }

  // 浏览器不在布局 → revealed：beside 打开（与文档同一 reveal 分支收口）
  let layout = createDefaultLayout()
  assert.deepEqual(toggleItemPagedCommand({ itemId: preview, store, layout }), { status: 'revealed' })
  assert.deepEqual(calls, [['open', preview, { target: 'beside' }]])

  // 在 secondary 且是 active tab → 全屏 = secondary 临时最大化（布局不动，无 move）
  calls.length = 0
  layout = openItem(layout, preview, previewItem, { target: 'beside' })
  assert.equal(layout.groups[1].activeItemId, preview)
  assert.deepEqual(
    toggleItemPagedCommand({ itemId: preview, store, layout }),
    { status: 'toggled', maximizedGroupId: SECONDARY_GROUP_ID },
  )
  assert.deepEqual(calls, [['open', preview, { target: 'active' }], ['maximize', SECONDARY_GROUP_ID]])

  // 全屏态再点 = 退出最大化（原样恢复）
  calls.length = 0
  assert.deepEqual(
    toggleItemPagedCommand({ itemId: preview, store, layout }),
    { status: 'toggled', maximizedGroupId: null },
  )
  assert.deepEqual(calls, [['maximize', null]])

  // 在 primary 且是 active tab → 移到 secondary（分页）
  calls.length = 0
  layout = moveItem(layout, preview, PRIMARY_GROUP_ID)
  assert.equal(layout.groups[0].activeItemId, preview)
  assert.deepEqual(
    toggleItemPagedCommand({ itemId: preview, store, layout }),
    { status: 'toggled', targetGroupId: SECONDARY_GROUP_ID },
  )
  assert.deepEqual(calls, [['move', preview, SECONDARY_GROUP_ID]])

  // 未知 itemId → rejected，不触碰 store（命令不自造 descriptor）
  calls.length = 0
  assert.deepEqual(
    toggleItemPagedCommand({ itemId: 'unknown:item', store, layout }),
    { status: 'rejected', reason: 'unknown-item' },
  )
  assert.deepEqual(calls, [])
})

test('cycleWorkbenchItemCommand: Ctrl+Tab 到底跨界（边界16）', () => {
  const calls = []
  const store = { open(itemId, item, opts) { calls.push(['open', itemId, opts]) } }
  const doc = { type: 'document-home', singleton: true }
  const chat = { type: 'chat', singleton: true }

  // 分页：agent 在 primary、文档在 secondary；焦点 agent → 向前跨界到文档
  let layout = openItem(createDefaultLayout(), 'document:home', doc, { target: 'beside' })
  layout = openItem(layout, 'agent:codehub', { type: 'agent', singleton: true }, { target: 'active' })
  assert.equal(layout.activeGroupId, PRIMARY_GROUP_ID)
  calls.length = 0
  assert.deepEqual(
    cycleWorkbenchItemCommand({ store, layout, direction: 1 }),
    { status: 'cycled', itemId: 'document:home', groupId: SECONDARY_GROUP_ID },
  )
  assert.deepEqual(calls, [['open', 'document:home', { target: 'active' }]])

  // 焦点文档（strip 末尾）→ 向前回绕到 agent；向后则回到文档
  calls.length = 0
  layout = openItem(layout, 'document:home', doc, { target: 'active' })
  assert.equal(layout.activeGroupId, SECONDARY_GROUP_ID)
  assert.deepEqual(
    cycleWorkbenchItemCommand({ store, layout, direction: 1 }),
    { status: 'cycled', itemId: 'agent:codehub', groupId: PRIMARY_GROUP_ID },
  )
  assert.deepEqual(
    cycleWorkbenchItemCommand({ store, layout, direction: -1 }),
    { status: 'cycled', itemId: 'agent:codehub', groupId: PRIMARY_GROUP_ID },
  )

  // 同 group 多 item：primary [agent, chat]、secondary [doc]——
  // agent → chat（栏内下一个）→ doc（跨栏）→ chat（向后回绕）
  calls.length = 0
  layout = openItem(createDefaultLayout(), 'chat:simple', chat)
  layout = openItem(layout, 'document:home', doc, { target: 'beside' })
  layout = openItem(layout, 'agent:codehub', { type: 'agent', singleton: true }, { target: 'active' })
  assert.deepEqual(
    cycleWorkbenchItemCommand({ store, layout, direction: 1 }),
    { status: 'cycled', itemId: 'chat:simple', groupId: PRIMARY_GROUP_ID },
  )
  layout = openItem(layout, 'chat:simple', chat, { target: 'active' })
  assert.deepEqual(
    cycleWorkbenchItemCommand({ store, layout, direction: 1 }),
    { status: 'cycled', itemId: 'document:home', groupId: SECONDARY_GROUP_ID },
  )
  layout = openItem(layout, 'document:home', doc, { target: 'active' })
  assert.deepEqual(
    cycleWorkbenchItemCommand({ store, layout, direction: -1 }),
    { status: 'cycled', itemId: 'chat:simple', groupId: PRIMARY_GROUP_ID },
  )

  // 单 item 无落点 → noop（调用方回退模块内循环），不触碰 store
  calls.length = 0
  layout = createDefaultLayout()
  assert.deepEqual(cycleWorkbenchItemCommand({ store, layout, direction: 1 }), { status: 'noop' })
  assert.deepEqual(calls, [])

  // activeGroupId 指向不存在的 group → normalize 到 primary 再循环
  calls.length = 0
  layout = openItem(createDefaultLayout(), 'document:home', doc, { target: 'beside' })
  layout = { ...layout, activeGroupId: 'group:gone' }
  assert.deepEqual(
    cycleWorkbenchItemCommand({ store, layout, direction: 1 }),
    { status: 'cycled', itemId: 'document:home', groupId: SECONDARY_GROUP_ID },
  )

  // 落点 item 不在 items 表 → rejected，不触碰 store
  calls.length = 0
  const corrupt = {
    version: 2,
    activeGroupId: PRIMARY_GROUP_ID,
    items: { 'agent:codehub': { type: 'agent', singleton: true } },
    groups: [
      { id: PRIMARY_GROUP_ID, size: 1, itemIds: ['agent:codehub', 'ghost'], activeItemId: 'agent:codehub' },
    ],
  }
  assert.deepEqual(
    cycleWorkbenchItemCommand({ store, layout: corrupt, direction: 1 }),
    { status: 'rejected', reason: 'unknown-item' },
  )
  assert.deepEqual(calls, [])
})
