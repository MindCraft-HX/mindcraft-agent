import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MAX_WORKBENCH_ITEMS,
  PRIMARY_GROUP_ID,
  SECONDARY_GROUP_ID,
  closeItem,
  createDefaultLayout,
  hideItem,
  mergeSecondaryGroup,
  moveItem,
  normalizeLayout,
  openItem,
  openItemBlockReason,
  resizeGroups,
  resolveSurfaceStates,
} from '../src/workbench/layoutModel.mjs'

test('openItemBlockReason 与 openItem 同口径：上限/非法/再激活', () => {
  const note = index => [`note:${index}`, { type: 'chat', resourceId: `/repo/${index}.md` }]

  // 非法输入
  assert.equal(openItemBlockReason(createDefaultLayout(), '', { type: 'chat' }), 'invalid-item')
  assert.equal(openItemBlockReason(createDefaultLayout(), 'note:x', { type: 'nope' }), 'invalid-item')
  // 已存在 item 的再激活永不阻断
  assert.equal(openItemBlockReason(createDefaultLayout(), 'agent:codehub', { type: 'agent', singleton: true }), null)
  // 已存在 item 类型不符
  assert.equal(openItemBlockReason(createDefaultLayout(), 'agent:codehub', { type: 'chat' }), 'invalid-item')
  // 已退役的 document 类型（模块级收敛，边界6c）一律 invalid-item
  assert.equal(openItemBlockReason(createDefaultLayout(), 'document:x', { type: 'document' }), 'invalid-item')

  // 填满总上限：任何新 item items-limit（1 agent + 19 通用 item = 20）
  let layout = createDefaultLayout()
  for (let index = 0; Object.keys(layout.items).length < MAX_WORKBENCH_ITEMS; index += 1) {
    const [itemId, item] = note(index)
    assert.equal(openItemBlockReason(layout, itemId, item), null)
    layout = openItem(layout, itemId, item)
  }
  assert.equal(Object.keys(layout.items).length, MAX_WORKBENCH_ITEMS)
  const [blockedId, blockedItem] = note(MAX_WORKBENCH_ITEMS)
  assert.equal(openItemBlockReason(layout, blockedId, blockedItem), 'items-limit')
  // openItem 同口径：超限 no-op
  const afterBlocked = openItem(layout, blockedId, blockedItem)
  assert.equal(afterBlocked.items[blockedId], undefined)
})

test('default layout owns one agent surface in the primary group', () => {
  const layout = createDefaultLayout()
  assert.equal(layout.groups.length, 1)
  assert.deepEqual(layout.groups[0].itemIds, ['agent:codehub'])
  assert.equal(layout.activeGroupId, PRIMARY_GROUP_ID)
})

test('opening beside creates one secondary group and deduplicates existing item', () => {
  const note = { type: 'chat', resourceId: 'D:/repo/README.md' }
  let layout = openItem(createDefaultLayout(), 'note:readme', note, { target: 'beside' })
  assert.equal(layout.groups.length, 2)
  assert.deepEqual(layout.groups[1].itemIds, ['note:readme'])

  layout = openItem(layout, 'note:readme', note, { target: 'active' })
  assert.equal(layout.groups.flatMap(group => group.itemIds).filter(id => id === 'note:readme').length, 1)
  assert.equal(layout.activeGroupId, SECONDARY_GROUP_ID)
})

test('moveItem is a no-op under the strong invariant (content stays in secondary)', () => {
  const note = { type: 'chat', resourceId: 'D:/repo/README.md' }
  const layout = openItem(createDefaultLayout(), 'note:readme', note, { target: 'beside' })
  const moved = moveItem(layout, 'note:readme', PRIMARY_GROUP_ID)
  assert.equal(moved.groups.length, 2)
  assert.deepEqual(moved.groups[0].itemIds, ['agent:codehub'])
  assert.deepEqual(moved.groups[1].itemIds, ['note:readme'])
  assert.equal(moved.items['note:readme'].resourceId, 'D:/repo/README.md')
  // agent 也不能搬到 secondary
  const agentMoved = moveItem(layout, 'agent:codehub', SECONDARY_GROUP_ID)
  assert.deepEqual(agentMoved.groups[0].itemIds, ['agent:codehub'])
  assert.deepEqual(agentMoved.groups[1].itemIds, ['note:readme'])
})

test('primary group cannot become empty and singleton items cannot be closed', () => {
  const layout = createDefaultLayout()
  assert.deepEqual(closeItem(layout, 'agent:codehub'), layout)
})

test('merging a non-empty secondary is a no-op and never destroys content tabs', () => {
  const layout = openItem(createDefaultLayout(), 'chat:simple', { type: 'chat', singleton: true }, { target: 'beside' })
  const merged = mergeSecondaryGroup(layout)
  assert.equal(merged.groups.length, 2)
  assert.deepEqual(merged.groups[0].itemIds, ['agent:codehub'])
  assert.deepEqual(merged.groups[1].itemIds, ['chat:simple'])
  assert.equal(merged.items['chat:simple'].type, 'chat')
})

test('parked secondary item is retained but cannot be active or visible', () => {
  const layout = openItem(createDefaultLayout(), 'chat:simple', { type: 'chat', singleton: true }, { target: 'beside' })
  const surfaces = resolveSurfaceStates(layout, { isParked: true })
  assert.equal(surfaces['chat:simple'].groupId, SECONDARY_GROUP_ID)
  assert.equal(surfaces['chat:simple'].visible, false)
  assert.equal(surfaces['chat:simple'].active, false)
})

test('normalization strips invalid payloads and drops retired document items (边界6c)', () => {
  const items = JSON.parse('{"agent:codehub":{"type":"agent","singleton":true},"__proto__":{"type":"chat"}}')
  // 旧持久化布局（模块级收敛前）里的文件级 document:* item
  for (let index = 0; index < 3; index += 1) {
    items[`document:${index}`] = { type: 'document', resourceId: `D:/repo/${index}.md` }
  }
  items['chat:simple'] = { type: 'chat', singleton: true }
  const layout = normalizeLayout({
    version: 1,
    revision: 3,
    activeGroupId: SECONDARY_GROUP_ID,
    groups: [{ id: PRIMARY_GROUP_ID, itemIds: ['agent:codehub', 'document:0', 'unknown', 'chat:simple'] }],
    items,
    inputDock: { expandedSizePx: 99999 },
  })
  // 退役类型按未知类型整体丢弃，group 里的引用同步清除；旧 primary 内的
  // 内容 tab 迁移到 secondary（强不变式：左侧永远只有 Agent）
  assert.deepEqual(Object.keys(layout.items).sort(), ['agent:codehub', 'chat:simple'])
  assert.equal(layout.groups.length, 2)
  assert.deepEqual(layout.groups[0].itemIds, ['agent:codehub'])
  assert.deepEqual(layout.groups[1].itemIds, ['chat:simple'])
  assert.equal(layout.groups[0].activeItemId, 'agent:codehub')
  assert.equal(layout.inputDock.expandedSizePx, 900)
  assert.equal(Object.hasOwn(layout.items, '__proto__'), false)
  assert.equal(Object.prototype.polluted, undefined)
})

test('normalizeItem 白名单只保留声明字段（已退役的 filePath 一并丢弃）', () => {
  const layout = openItem(
    createDefaultLayout(),
    'note:readme',
    {
      type: 'chat',
      resourceId: 'r',
      workspaceKey: 'cwd:D:/',
      filePath: 'D:\\Repo\\README.md', // 文件级 document 的字段，随类型退役不再白名单
      injected: 'must-be-dropped',
    },
  )
  assert.deepEqual(layout.items['note:readme'], { type: 'chat', resourceId: 'r', workspaceKey: 'cwd:D:/' })

  // normalizeLayout（持久化恢复路径）同一条白名单
  const restored = normalizeLayout(JSON.parse(JSON.stringify(layout)))
  assert.deepEqual(restored.items['note:readme'], { type: 'chat', resourceId: 'r', workspaceKey: 'cwd:D:/' })
})

test('强不变式：左侧 primary 永远只有 Agent，旧 primary 内容迁入 secondary', () => {
  const note = index => [`note:${index}`, { type: 'chat', resourceId: `/repo/${index}.md` }]

  // 新操作：所有内容模块只落 secondary，primary 恒为 [agent:codehub]
  let layout = createDefaultLayout()
  const [doc0Id, doc0Item] = note(0)
  const [doc1Id, doc1Item] = note(1)
  layout = openItem(layout, doc1Id, doc1Item)
  layout = openItem(layout, doc0Id, doc0Item, { target: 'beside' })
  assert.equal(layout.activeGroupId, SECONDARY_GROUP_ID)
  assert.deepEqual(layout.groups[0].itemIds, ['agent:codehub'])
  assert.equal(layout.groups[0].activeItemId, 'agent:codehub')
  assert.deepEqual(layout.groups[1].itemIds, [doc1Id, doc0Id])

  // 旧持久化布局：primary 同时含 agent 与内容 tab，agent 也不在首位。
  // normalize 时内容迁入 secondary、保持相对顺序、不丢 tab/资源。
  const restored = normalizeLayout({
    version: 4,
    revision: 1,
    activeGroupId: PRIMARY_GROUP_ID,
    groups: [{
      id: PRIMARY_GROUP_ID,
      size: 0.62,
      activeItemId: doc0Id,
      itemIds: [doc0Id, 'agent:codehub', doc1Id],
    }],
    items: {
      'agent:codehub': { type: 'agent', singleton: true },
      [doc0Id]: { type: 'chat', resourceId: '/repo/0.md' },
      [doc1Id]: { type: 'chat', resourceId: '/repo/1.md' },
    },
  })
  assert.equal(restored.version, 5)
  assert.deepEqual(restored.groups[0].itemIds, ['agent:codehub'])
  assert.equal(restored.groups[0].activeItemId, 'agent:codehub')
  assert.deepEqual(restored.groups[1].itemIds, [doc0Id, doc1Id])
  assert.equal(restored.groups[1].activeItemId, doc0Id) // 旧 primary active 内容保持激活
  assert.equal(restored.ui.layoutMode, 'content') // 旧 single 可见内容 → 右侧全屏
  assert.equal(restored.items[doc0Id].resourceId, '/repo/0.md')
  assert.equal(restored.items[doc1Id].resourceId, '/repo/1.md')

  // 旧 primary 内容但无 secondary：内容迁入新建 secondary，自动套用 30/70 分栏基线
  const created = normalizeLayout({
    version: 4,
    revision: 1,
    activeGroupId: PRIMARY_GROUP_ID,
    groups: [{
      id: PRIMARY_GROUP_ID,
      size: 0.62,
      activeItemId: doc0Id,
      itemIds: ['agent:codehub', doc0Id],
    }],
    items: {
      'agent:codehub': { type: 'agent', singleton: true },
      [doc0Id]: { type: 'chat', resourceId: '/repo/0.md' },
    },
  })
  assert.equal(created.groups.length, 2)
  assert.deepEqual(created.groups[0].itemIds, ['agent:codehub'])
  assert.deepEqual(created.groups[1].itemIds, [doc0Id])
  assert.equal(created.groups[1].activeItemId, doc0Id)
  assert.equal(created.groups[0].size, 0.3)
  assert.equal(created.groups[1].size, 0.7)

  // 隐藏 secondary 最后一项 → secondary 合并移除，agent 独占 primary
  const emptied = hideItem(created, doc0Id)
  assert.equal(emptied.groups.length, 1)
  assert.deepEqual(emptied.groups[0].itemIds, ['agent:codehub'])
  assert.equal(emptied.ui.layoutMode, 'agent')
})

test('resizeGroups splits sizes within the focus clamp band 15%–75% and is a no-op for a single group', () => {
  const single = createDefaultLayout()
  assert.deepEqual(resizeGroups(single, 0.5), single)

  let layout = openItem(single, 'note:readme', { type: 'chat', resourceId: 'D:/repo/README.md' }, { target: 'beside' })
  layout = resizeGroups(layout, 0.7)
  const [primary, secondary] = layout.groups
  assert.equal(primary.size, 0.7)
  assert.ok(Math.abs(primary.size + secondary.size - 1) < 1e-9)

  const clampedLow = resizeGroups(layout, 0.05)
  assert.equal(clampedLow.groups[0].size, 0.15)
  const clampedHigh = resizeGroups(layout, 0.95)
  assert.equal(clampedHigh.groups[0].size, 0.75)

  assert.deepEqual(resizeGroups(layout, Number.NaN), layout)
})

test('normalizeLayout migrates persisted legacy default sizes 0.62/0.38 to 0.5/0.5 baseline (边界9/12)', () => {
  // 边界8 前 ensureSecondary 写盘的 0.62/0.38 在 clamp 带内会被原样保留，
  // v1 载荷迁移到 0.5/0.5 历史基线（两种模式后普通对话右侧落 single，
  // 保留 secondary 布局与比例；文档/浏览器右侧落 focus 30/70 另测）。
  // 边界12-③ 起迁移只认 version 1 载荷（版本=来源证明），不再用值相等推断"从未手动调整"
  const pairPayload = version => ({
    version,
    revision: 3,
    activeGroupId: 'group-secondary',
    groups: [
      { id: 'group-primary', size: 0.62, activeItemId: 'agent:codehub', itemIds: ['agent:codehub'] },
      // chat:simple（普通右侧内容）验证旧默认比例迁移；文档/浏览器的专注分栏迁移另测
      { id: 'group-secondary', size: 0.38, activeItemId: 'chat:simple', itemIds: ['chat:simple'] },
    ],
    items: {
      'agent:codehub': { type: 'agent', singleton: true },
      'chat:simple': { type: 'chat', singleton: true },
    },
  })

  // v1 旧默认对 → 迁移到 0.5/0.5 基线（v4 single 保留双组布局）
  const legacy = normalizeLayout(pairPayload(1))
  assert.equal(legacy.groups[0].size, 0.5)
  assert.equal(legacy.groups[1].size, 0.5)
  assert.equal(legacy.version, 5)

  // v2 起精确 0.62/0.38 是用户手动拖的（浮点可达：0.5+120/1000===0.62、
  // 1-0.62===0.38）——原样保留，不再被误判为旧默认静默弹回（评审 边界12-③）
  const manualPair = normalizeLayout(pairPayload(2))
  assert.equal(manualPair.groups[0].size, 0.62)
  assert.equal(manualPair.groups[1].size, 0.38)

  // splitter 手动拖过的比例（任意浮点）不迁移，原样保留（v1/v2 同口径）
  const dragged = normalizeLayout({
    version: 1,
    revision: 4,
    activeGroupId: 'group-primary',
    groups: [
      { id: 'group-primary', size: 0.617234, activeItemId: 'agent:codehub', itemIds: ['agent:codehub'] },
      { id: 'group-secondary', size: 0.382766, activeItemId: 'document:home', itemIds: ['document:home'] },
    ],
    items: {
      'agent:codehub': { type: 'agent', singleton: true },
      'document:home': { type: 'document-home', singleton: true },
    },
  })
  assert.equal(dragged.groups[0].size, 0.617234)
  assert.equal(dragged.groups[1].size, 0.382766)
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
