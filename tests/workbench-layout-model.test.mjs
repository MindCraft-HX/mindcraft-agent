import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MAX_DOCUMENT_ITEMS,
  MAX_WORKBENCH_ITEMS,
  PRIMARY_GROUP_ID,
  SECONDARY_GROUP_ID,
  closeItem,
  createDefaultLayout,
  mergeSecondaryGroup,
  moveItem,
  normalizeLayout,
  openItem,
  openItemBlockReason,
  resizeGroups,
  resolveSurfaceStates,
} from '../src/workbench/layoutModel.mjs'

test('openItemBlockReason 与 openItem 同口径：上限/非法/再激活', () => {
  const doc = index => [`document:%2Frepo%2F${index}.md`, { type: 'document', resourceId: `/repo/${index}.md` }]

  // 非法输入
  assert.equal(openItemBlockReason(createDefaultLayout(), '', { type: 'document' }), 'invalid-item')
  assert.equal(openItemBlockReason(createDefaultLayout(), 'document:x', { type: 'nope' }), 'invalid-item')
  // 已存在 item 的再激活永不阻断
  assert.equal(openItemBlockReason(createDefaultLayout(), 'agent:codehub', { type: 'agent', singleton: true }), null)
  // 已存在 item 类型不符
  assert.equal(openItemBlockReason(createDefaultLayout(), 'agent:codehub', { type: 'document' }), 'invalid-item')

  // 填满 document 上限：新文档 documents-limit；非 document item 仍可开
  let layout = createDefaultLayout()
  for (let index = 0; index < MAX_DOCUMENT_ITEMS; index += 1) {
    const [itemId, item] = doc(index)
    assert.equal(openItemBlockReason(layout, itemId, item), null)
    layout = openItem(layout, itemId, item)
  }
  const [blockedId, blockedItem] = doc(MAX_DOCUMENT_ITEMS)
  assert.equal(openItemBlockReason(layout, blockedId, blockedItem), 'documents-limit')
  assert.equal(openItemBlockReason(layout, 'chat:simple', { type: 'chat', singleton: true }), null)
  // openItem 同口径：超限文档 no-op
  const afterBlocked = openItem(layout, blockedId, blockedItem)
  assert.equal(afterBlocked.items[blockedId], undefined)

  // 填满总上限：任何新 item items-limit（1 agent + 16 docs + chat + home + 1 chat = 20）
  layout = openItem(layout, 'chat:simple', { type: 'chat', singleton: true })
  layout = openItem(layout, 'document:home', { type: 'document-home', singleton: true })
  layout = openItem(layout, 'chat:scratch', { type: 'chat' })
  assert.equal(Object.keys(layout.items).length, MAX_WORKBENCH_ITEMS)
  assert.equal(openItemBlockReason(layout, 'chat:another', { type: 'chat' }), 'items-limit')
  assert.equal(openItemBlockReason(layout, blockedId, blockedItem), 'items-limit') // 总上限先于文档上限
  assert.equal(openItem(layout, 'chat:another', { type: 'chat' }).items['chat:another'], undefined)
})

test('default layout owns one agent surface in the primary group', () => {
  const layout = createDefaultLayout()
  assert.equal(layout.groups.length, 1)
  assert.deepEqual(layout.groups[0].itemIds, ['agent:codehub'])
  assert.equal(layout.activeGroupId, PRIMARY_GROUP_ID)
})

test('opening beside creates one secondary group and deduplicates existing item', () => {
  const document = { type: 'document', resourceId: 'D:/repo/README.md' }
  let layout = openItem(createDefaultLayout(), 'document:readme', document, { target: 'beside' })
  assert.equal(layout.groups.length, 2)
  assert.deepEqual(layout.groups[1].itemIds, ['document:readme'])

  layout = openItem(layout, 'document:readme', document, { target: 'active' })
  assert.equal(layout.groups.flatMap(group => group.itemIds).filter(id => id === 'document:readme').length, 1)
  assert.equal(layout.activeGroupId, SECONDARY_GROUP_ID)
})

test('moving a dirty-capable item changes placement without copying or closing it', () => {
  const document = { type: 'document', resourceId: 'D:/repo/README.md' }
  const layout = openItem(createDefaultLayout(), 'document:readme', document, { target: 'beside' })
  const moved = moveItem(layout, 'document:readme', PRIMARY_GROUP_ID)
  assert.equal(moved.groups.length, 1)
  assert.deepEqual(moved.groups[0].itemIds, ['agent:codehub', 'document:readme'])
  assert.equal(moved.items['document:readme'].resourceId, 'D:/repo/README.md')
})

test('primary group cannot become empty and singleton items cannot be closed', () => {
  const layout = createDefaultLayout()
  assert.deepEqual(closeItem(layout, 'agent:codehub'), layout)
})

test('merging secondary keeps all item identities and does not destroy resources', () => {
  let layout = openItem(createDefaultLayout(), 'chat:simple', { type: 'chat', singleton: true }, { target: 'beside' })
  layout = mergeSecondaryGroup(layout)
  assert.equal(layout.groups.length, 1)
  assert.deepEqual(layout.groups[0].itemIds, ['agent:codehub', 'chat:simple'])
})

test('parked secondary item is retained but cannot be active or visible', () => {
  const layout = openItem(createDefaultLayout(), 'chat:simple', { type: 'chat', singleton: true }, { target: 'beside' })
  const surfaces = resolveSurfaceStates(layout, { isParked: true })
  assert.equal(surfaces['chat:simple'].groupId, SECONDARY_GROUP_ID)
  assert.equal(surfaces['chat:simple'].visible, false)
  assert.equal(surfaces['chat:simple'].active, false)
})

test('normalization strips invalid layout payloads and caps document descriptors', () => {
  const items = JSON.parse('{"agent:codehub":{"type":"agent","singleton":true},"__proto__":{"type":"chat"}}')
  for (let index = 0; index < MAX_DOCUMENT_ITEMS + 4; index += 1) {
    items[`document:${index}`] = { type: 'document', resourceId: `D:/repo/${index}.md` }
  }
  const layout = normalizeLayout({
    version: 1,
    revision: 3,
    activeGroupId: SECONDARY_GROUP_ID,
    groups: [{ id: PRIMARY_GROUP_ID, itemIds: ['agent:codehub', 'document:0', 'unknown'] }],
    items,
    inputDock: { expandedSizePx: 99999 },
  })
  assert.equal(Object.values(layout.items).filter(item => item.type === 'document').length, MAX_DOCUMENT_ITEMS)
  assert.equal(layout.groups.length, 1)
  assert.equal(layout.inputDock.expandedSizePx, 900)
  assert.equal(Object.hasOwn(layout.items, '__proto__'), false)
  assert.equal(Object.prototype.polluted, undefined)
})

test('normalizeItem 白名单保留 filePath（布局恢复后 describe 必须用真实路径）', () => {
  // canonical key 是 case-fold 标识符（带 file: 前缀），不能反推真实路径——
  // filePath 必须作为白名单字段持久化进布局，否则恢复/迁移的文档全部加载失败。
  const layout = openItem(
    createDefaultLayout(),
    'document:readme',
    {
      type: 'document',
      resourceId: 'file:d:\\repo\\readme.md',
      filePath: 'D:\\Repo\\README.md',
      injected: 'must-be-dropped',
    },
  )
  const item = layout.items['document:readme']
  assert.equal(item.filePath, 'D:\\Repo\\README.md')
  assert.equal(item.injected, undefined)

  // normalizeLayout（持久化恢复路径）同样保留 filePath
  const restored = normalizeLayout(JSON.parse(JSON.stringify(layout)))
  assert.equal(restored.items['document:readme'].filePath, 'D:\\Repo\\README.md')

  // 超长 filePath 被丢弃（schema 上限 1024）
  const oversized = openItem(
    createDefaultLayout(),
    'document:big',
    { type: 'document', resourceId: 'x', filePath: 'p'.repeat(1025) },
  )
  assert.equal(oversized.items['document:big'].filePath, undefined)
})

test('agent 恒为所在 group 首位（主辅分区）', () => {
  const doc = index => [`document:%2Frepo%2F${index}.md`, { type: 'document', resourceId: `/repo/${index}.md` }]

  // moveItem：agent 移到 secondary 落在首位（即使该组已有辅助分页）
  let layout = createDefaultLayout()
  const [doc0Id, doc0Item] = doc(0)
  const [doc1Id, doc1Item] = doc(1)
  layout = openItem(layout, doc1Id, doc1Item) // primary 留守（primary-not-empty 不变式）
  layout = openItem(layout, doc0Id, doc0Item, { target: 'beside' }) // secondary [doc0]
  layout = moveItem(layout, 'agent:codehub', SECONDARY_GROUP_ID)
  const secondary = layout.groups.find(group => group.id === SECONDARY_GROUP_ID)
  assert.deepEqual(secondary.itemIds, ['agent:codehub', doc0Id])

  // 辅助分页跨组移动仍是追加队尾。注意：agent 只短暂停留 secondary——
  // 任何后续布局操作经 normalizeLayout 都会把它归位 primary 首位
  // （既有"回家"不变式，与 agent 固定主区左侧的分区定位一致）
  const [doc2Id, doc2Item] = doc(2)
  layout = openItem(layout, doc2Id, doc2Item) // active group 此时为 secondary → 队尾
  layout = moveItem(layout, doc2Id, PRIMARY_GROUP_ID)
  layout = moveItem(layout, doc2Id, SECONDARY_GROUP_ID)
  const secondaryAfter = layout.groups.find(group => group.id === SECONDARY_GROUP_ID)
  const primaryAfter = layout.groups.find(group => group.id === PRIMARY_GROUP_ID)
  assert.deepEqual(secondaryAfter.itemIds, [doc0Id, doc2Id])
  assert.equal(primaryAfter.itemIds[0], 'agent:codehub')

  // normalizeLayout：旧持久化布局 agent 不在首位 → 防御归位
  const restored = normalizeLayout({
    version: 1,
    revision: 1,
    groups: [{ id: PRIMARY_GROUP_ID, itemIds: [doc0Id, 'agent:codehub'], activeItemId: doc0Id }],
    items: {
      'agent:codehub': { type: 'agent', singleton: true },
      [doc0Id]: { type: 'document', resourceId: '/repo/0.md' },
    },
  })
  assert.deepEqual(restored.groups[0].itemIds, ['agent:codehub', doc0Id])

  // 回填：agent 在 secondary 时 primary 被清空 → agent 回家且为首位
  let backfill = createDefaultLayout()
  backfill = openItem(backfill, doc0Id, doc0Item)
  backfill = moveItem(backfill, 'agent:codehub', SECONDARY_GROUP_ID)
  backfill = closeItem(backfill, doc0Id) // primary 仅剩的一个非 agent item 被关
  assert.equal(backfill.groups.length, 1)
  assert.deepEqual(backfill.groups[0].itemIds, ['agent:codehub'])

  // mergeSecondaryGroup：agent 从 secondary 合回不落队尾
  let merged = createDefaultLayout()
  merged = openItem(merged, doc0Id, doc0Item)
  merged = moveItem(merged, 'agent:codehub', SECONDARY_GROUP_ID)
  merged = mergeSecondaryGroup(merged)
  assert.equal(merged.groups[0].itemIds[0], 'agent:codehub')
})

test('resizeGroups splits sizes within the clamp band and is a no-op for a single group', () => {
  const single = createDefaultLayout()
  assert.deepEqual(resizeGroups(single, 0.5), single)

  let layout = openItem(single, 'document:readme', { type: 'document', resourceId: 'D:/repo/README.md' }, { target: 'beside' })
  layout = resizeGroups(layout, 0.7)
  const [primary, secondary] = layout.groups
  assert.equal(primary.size, 0.7)
  assert.ok(Math.abs(primary.size + secondary.size - 1) < 1e-9)

  const clampedLow = resizeGroups(layout, 0.05)
  assert.equal(clampedLow.groups[0].size, 0.2)
  const clampedHigh = resizeGroups(layout, 0.95)
  assert.equal(clampedHigh.groups[0].size, 0.8)

  assert.deepEqual(resizeGroups(layout, Number.NaN), layout)
})

test('hideItem removes hide-kind singletons from the layout but never the agent', async () => {
  const { hideItem } = await import('../src/workbench/layoutModel.mjs')
  let layout = openItem(createDefaultLayout(), 'chat:simple', { type: 'chat', singleton: true })
  layout = openItem(layout, 'document:home', { type: 'document-home', singleton: true })

  // 隐藏 document:home：从布局移除，revision 递增
  const hidden = hideItem(layout, 'document:home')
  assert.equal(hidden.groups[0].itemIds.includes('document:home'), false)
  assert.equal(hidden.items['document:home'], undefined)
  assert.equal(hidden.revision, layout.revision + 1)
  // 隐藏后 primary 的 active 回落到剩余首个 item
  assert.equal(hidden.groups[0].activeItemId, 'agent:codehub')

  // agent:codehub 不提供关闭/隐藏入口：no-op，不 bump revision
  assert.deepEqual(hideItem(hidden, 'agent:codehub'), hidden)

  // 隐藏最后剩余的 hide-kind item 时 agent 回填 primary（布局永不为空）
  const emptied = hideItem(hidden, 'chat:simple')
  assert.deepEqual(emptied.groups[0].itemIds, ['agent:codehub'])
  assert.equal(emptied.groups[0].activeItemId, 'agent:codehub')
})

test('hiding the sole secondary-group item merges the group away', async () => {
  const { hideItem } = await import('../src/workbench/layoutModel.mjs')
  let layout = openItem(createDefaultLayout(), 'chat:simple', { type: 'chat', singleton: true }, { target: 'beside' })
  assert.equal(layout.groups.length, 2)
  assert.deepEqual(layout.groups[1].itemIds, ['chat:simple'])

  const hidden = hideItem(layout, 'chat:simple')
  assert.equal(hidden.groups.length, 1)
  assert.equal(hidden.groups[0].size, 1)
  assert.equal(hidden.activeGroupId, PRIMARY_GROUP_ID)
})
