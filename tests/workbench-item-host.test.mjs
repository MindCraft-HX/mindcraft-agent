import test from 'node:test'
import assert from 'node:assert/strict'

import {
  closeItem,
  createDefaultLayout,
  hideItem,
  moveItem,
  openItem,
  PRIMARY_GROUP_ID,
  SECONDARY_GROUP_ID,
} from '../src/workbench/layoutModel.mjs'
import {
  anchorIdForGroup,
  KNOWN_ANCHOR_IDS,
  PARKING_ANCHOR_ID,
  resolveItemHostPlan,
} from '../src/workbench/workbenchItemHostModel.mjs'

const NOTE = { type: 'chat', resourceId: 'D:/repo/README.md' }
const CHAT = { type: 'chat', singleton: true }

test('anchors are stable ids for both groups plus parking', () => {
  assert.equal(anchorIdForGroup(PRIMARY_GROUP_ID), 'wb-anchor-group-primary')
  assert.equal(anchorIdForGroup(SECONDARY_GROUP_ID), 'wb-anchor-group-secondary')
  assert.equal(PARKING_ANCHOR_ID, 'wb-anchor-parking')
  assert.deepEqual([...KNOWN_ANCHOR_IDS], [
    'wb-anchor-group-primary',
    'wb-anchor-group-secondary',
    'wb-anchor-parking',
  ])
})

test('agent mounts eagerly; other items mount lazily on first activation', () => {
  const layout = openItem(createDefaultLayout(), 'note:readme', NOTE)
  // 默认布局 agent 是 active tab；open note 后 note 成为 active
  const plan = resolveItemHostPlan(layout, [])
  assert.deepEqual(plan.mounted.sort(), ['agent:codehub', 'note:readme'])
  assert.deepEqual(plan.mountQueue.sort(), ['agent:codehub', 'note:readme'])
  assert.deepEqual(plan.unmountQueue, [])

  // chat 加入布局但从未成为 active tab → 不挂载
  const withChat = openItem(
    openItem(createDefaultLayout(), 'note:readme', NOTE),
    'chat:simple',
    CHAT,
  )
  // 打开 chat 后 chat 是 active；改回 note active 的场景：先激活 note
  const docActive = openItem(withChat, 'note:readme', NOTE)
  const plan2 = resolveItemHostPlan(docActive, ['agent:codehub', 'note:readme'])
  assert.equal(plan2.mounted.includes('chat:simple'), false)
})

test('once mounted, covered tabs and parked layout modes keep the instance', () => {
  let layout = openItem(createDefaultLayout(), 'note:readme', NOTE)
  let plan = resolveItemHostPlan(layout, [])
  assert.ok(plan.mounted.includes('note:readme'))
  // 强不变式：内容模块落 secondary
  assert.equal(plan.states['note:readme'].anchorId, 'wb-anchor-group-secondary')
  assert.equal(plan.states['note:readme'].active, true)

  // 激活 agent：强不变式下仍在 split 分栏，两侧都可见；note 保持挂载但不 active
  layout = openItem(layout, 'agent:codehub', { type: 'agent', singleton: true })
  plan = resolveItemHostPlan(layout, plan.mounted)
  assert.ok(plan.mounted.includes('note:readme'))
  assert.deepEqual(plan.unmountQueue, [])
  const noteState = plan.states['note:readme']
  assert.equal(noteState.anchorId, 'wb-anchor-group-secondary')
  assert.equal(noteState.visible, true)
  assert.equal(noteState.active, false)

  // 同组其他 tab 覆盖（chat 成为 secondary active）→ 保持挂载，visible=false
  layout = openItem(layout, 'chat:simple', CHAT)
  plan = resolveItemHostPlan(layout, plan.mounted)
  assert.deepEqual(plan.unmountQueue, [])
  const covered = plan.states['note:readme']
  assert.equal(covered.groupId, SECONDARY_GROUP_ID)
  assert.equal(covered.anchorId, 'wb-anchor-group-secondary')
  assert.equal(covered.visible, false)
  assert.equal(covered.active, false)
})

test('close unmounts non-resident items; hide keeps resident singletons parked', () => {
  // 与生产一致：每个快照推进一次 plan（chat 打开时曾是 active tab → 挂载）
  let plan = resolveItemHostPlan(openItem(createDefaultLayout(), 'chat:simple', CHAT), [])
  plan = resolveItemHostPlan(openItem(openItem(createDefaultLayout(), 'chat:simple', CHAT), 'note:readme', NOTE), plan.mounted)
  assert.deepEqual(plan.mounted.sort(), ['agent:codehub', 'chat:simple', 'note:readme'])

  // hide chat：保留挂载，落 parking anchor，surfaceState 全 false
  const hiddenLayout = hideItem(openItem(openItem(createDefaultLayout(), 'chat:simple', CHAT), 'note:readme', NOTE), 'chat:simple')
  plan = resolveItemHostPlan(hiddenLayout, plan.mounted)
  assert.ok(plan.mounted.includes('chat:simple'))
  assert.deepEqual(plan.unmountQueue, [])
  const parked = plan.states['chat:simple']
  assert.equal(parked.groupId, null)
  assert.equal(parked.anchorId, PARKING_ANCHOR_ID)
  assert.equal(parked.visible, false)
  assert.equal(parked.active, false)

  // close note：从布局移除且非 resident → unmount
  const closedLayout = closeItem(hiddenLayout, 'note:readme')
  plan = resolveItemHostPlan(closedLayout, plan.mounted)
  assert.deepEqual(plan.unmountQueue, ['note:readme'])
  assert.equal(plan.mounted.includes('note:readme'), false)
  assert.equal(plan.states['note:readme'], undefined)
})

test('shellVisible=false hides every surface without unmounting', () => {
  const layout = openItem(createDefaultLayout(), 'note:readme', NOTE)
  const plan = resolveItemHostPlan(layout, [], { shellVisible: false })
  assert.deepEqual(plan.mounted.sort(), ['agent:codehub', 'note:readme'])
  for (const state of Object.values(plan.states)) {
    assert.equal(state.visible, false)
    assert.equal(state.active, false)
  }
})

test('active surface is unique: only active group + active tab', () => {
  // 逐快照推进：note 在 secondary 曾是 active（挂载），chat 随后成为 secondary active
  const withNote = openItem(createDefaultLayout(), 'note:readme', NOTE, { target: 'beside' })
  let plan = resolveItemHostPlan(withNote, [])
  const layout = openItem(withNote, 'chat:simple', CHAT) // 落 secondary 并成为其 active
  plan = resolveItemHostPlan(layout, plan.mounted)
  const actives = Object.values(plan.states).filter(state => state.active)
  assert.equal(actives.length, 1)
  // openItem 把 activeGroup 切到 chat 所在 group
  assert.equal(actives[0].itemId, 'chat:simple')
  // note 已挂载但被同组 chat 覆盖：不可见不 active
  const noteState = plan.states['note:readme']
  assert.equal(noteState.visible, false)
  assert.equal(noteState.active, false)
  // primary 的 agent 可见但不 active
  const agentState = plan.states['agent:codehub']
  assert.equal(agentState.visible, true)
  assert.equal(agentState.active, false)
})

test('parked group surfaces go invisible without unmount or anchor rewrite', () => {
  // 窄屏 parked（设计 717）：secondary item visible/active=false，归属与
  // anchor 不改写；primary 不受影响；恢复（parkedGroupId=null）原位可见
  const withNote = openItem(createDefaultLayout(), 'note:readme', NOTE, { target: 'beside' })
  let plan = resolveItemHostPlan(withNote, [])
  const layout = openItem(withNote, 'chat:simple', CHAT) // secondary active=chat
  plan = resolveItemHostPlan(layout, plan.mounted)

  const parked = resolveItemHostPlan(layout, plan.mounted, { parkedGroupId: 'group-secondary' })
  assert.deepEqual(parked.mounted, plan.mounted) // 不卸载
  for (const itemId of ['chat:simple', 'note:readme']) {
    assert.equal(parked.states[itemId].visible, false)
    assert.equal(parked.states[itemId].active, false)
    assert.equal(parked.states[itemId].groupId, 'group-secondary') // 归属不改写
    assert.equal(parked.states[itemId].anchorId, 'wb-anchor-group-secondary')
  }
  // primary 的 agent 保持可见
  assert.equal(parked.states['agent:codehub'].visible, true)

  // 宽度恢复：原位展开，secondary active tab 重新可见
  const restored = resolveItemHostPlan(layout, parked.mounted, { parkedGroupId: null })
  assert.equal(restored.states['chat:simple'].visible, true)
  assert.equal(restored.states['chat:simple'].active, true)
})

test('plan is deterministic against dirty mounted input', () => {
  const layout = createDefaultLayout()
  const plan = resolveItemHostPlan(layout, ['ghost:item', 'agent:codehub', 'agent:codehub'])
  // ghost:item 不在布局且非 resident → unmount；agent 去重
  assert.deepEqual(plan.unmountQueue, ['ghost:item'])
  assert.deepEqual(plan.mounted, ['agent:codehub'])
  // 非迭代输入防御
  const empty = resolveItemHostPlan(layout, null)
  assert.deepEqual(empty.mounted, ['agent:codehub'])
})
