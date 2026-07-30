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

const DOC = { type: 'document', resourceId: 'D:/repo/README.md' }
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
  const layout = openItem(createDefaultLayout(), 'document:readme', DOC)
  // 默认布局 agent 是 active tab；open document 后 document 成为 active
  const plan = resolveItemHostPlan(layout, [])
  assert.deepEqual(plan.mounted.sort(), ['agent:codehub', 'document:readme'])
  assert.deepEqual(plan.mountQueue.sort(), ['agent:codehub', 'document:readme'])
  assert.deepEqual(plan.unmountQueue, [])

  // chat 加入布局但从未成为 active tab → 不挂载
  const withChat = openItem(
    openItem(createDefaultLayout(), 'document:readme', DOC),
    'chat:simple',
    CHAT,
  )
  // 打开 chat 后 chat 是 active；改回 document active 的场景：先激活 document
  const docActive = openItem(withChat, 'document:readme', DOC)
  const plan2 = resolveItemHostPlan(docActive, ['agent:codehub', 'document:readme'])
  assert.equal(plan2.mounted.includes('chat:simple'), false)
})

test('once mounted, covered tabs and cross-group moves keep the instance', () => {
  let layout = openItem(createDefaultLayout(), 'document:readme', DOC)
  let plan = resolveItemHostPlan(layout, [])
  assert.ok(plan.mounted.includes('document:readme'))

  // document 被同组其他 tab 覆盖（激活 agent）→ 保持挂载，visible=false
  layout = openItem(layout, 'agent:codehub', { type: 'agent', singleton: true })
  plan = resolveItemHostPlan(layout, plan.mounted)
  assert.ok(plan.mounted.includes('document:readme'))
  assert.deepEqual(plan.unmountQueue, [])
  const docState = plan.states['document:readme']
  assert.equal(docState.visible, false)
  assert.equal(docState.active, false)
  assert.equal(docState.anchorId, 'wb-anchor-group-primary')

  // 跨栏移动：anchor 切到 secondary，不 unmount（Teleport 只切 target）
  layout = moveItem(layout, 'document:readme', SECONDARY_GROUP_ID)
  plan = resolveItemHostPlan(layout, plan.mounted)
  assert.deepEqual(plan.unmountQueue, [])
  const moved = plan.states['document:readme']
  assert.equal(moved.groupId, SECONDARY_GROUP_ID)
  assert.equal(moved.anchorId, 'wb-anchor-group-secondary')
  assert.equal(moved.visible, true)
  assert.equal(moved.active, true) // moveItem 会激活目标 group
})

test('close unmounts documents; hide keeps resident singletons parked', () => {
  // 与生产一致：每个快照推进一次 plan（chat 打开时曾是 active tab → 挂载）
  let plan = resolveItemHostPlan(openItem(createDefaultLayout(), 'chat:simple', CHAT), [])
  plan = resolveItemHostPlan(openItem(openItem(createDefaultLayout(), 'chat:simple', CHAT), 'document:readme', DOC), plan.mounted)
  assert.deepEqual(plan.mounted.sort(), ['agent:codehub', 'chat:simple', 'document:readme'])

  // hide chat：保留挂载，落 parking anchor，surfaceState 全 false
  const hiddenLayout = hideItem(openItem(openItem(createDefaultLayout(), 'chat:simple', CHAT), 'document:readme', DOC), 'chat:simple')
  plan = resolveItemHostPlan(hiddenLayout, plan.mounted)
  assert.ok(plan.mounted.includes('chat:simple'))
  assert.deepEqual(plan.unmountQueue, [])
  const parked = plan.states['chat:simple']
  assert.equal(parked.groupId, null)
  assert.equal(parked.anchorId, PARKING_ANCHOR_ID)
  assert.equal(parked.visible, false)
  assert.equal(parked.active, false)

  // close document：从布局移除且非 resident → unmount
  const closedLayout = closeItem(hiddenLayout, 'document:readme')
  plan = resolveItemHostPlan(closedLayout, plan.mounted)
  assert.deepEqual(plan.unmountQueue, ['document:readme'])
  assert.equal(plan.mounted.includes('document:readme'), false)
  assert.equal(plan.states['document:readme'], undefined)
})

test('shellVisible=false hides every surface without unmounting', () => {
  const layout = openItem(createDefaultLayout(), 'document:readme', DOC)
  const plan = resolveItemHostPlan(layout, [], { shellVisible: false })
  assert.deepEqual(plan.mounted.sort(), ['agent:codehub', 'document:readme'])
  for (const state of Object.values(plan.states)) {
    assert.equal(state.visible, false)
    assert.equal(state.active, false)
  }
})

test('active surface is unique: only active group + active tab', () => {
  // 逐快照推进：document 在 secondary 曾是 active（挂载），chat 随后成为 secondary active
  const withDoc = openItem(createDefaultLayout(), 'document:readme', DOC, { target: 'beside' })
  let plan = resolveItemHostPlan(withDoc, [])
  const layout = openItem(withDoc, 'chat:simple', CHAT) // 落 secondary 并成为其 active
  plan = resolveItemHostPlan(layout, plan.mounted)
  const actives = Object.values(plan.states).filter(state => state.active)
  assert.equal(actives.length, 1)
  // openItem 把 activeGroup 切到 chat 所在 group
  assert.equal(actives[0].itemId, 'chat:simple')
  // document 已挂载但被同组 chat 覆盖：不可见不 active
  const docState = plan.states['document:readme']
  assert.equal(docState.visible, false)
  assert.equal(docState.active, false)
  // primary 的 agent 可见但不 active
  const agentState = plan.states['agent:codehub']
  assert.equal(agentState.visible, true)
  assert.equal(agentState.active, false)
})

test('parked group surfaces go invisible without unmount or anchor rewrite', () => {
  // 窄屏 parked（设计 717）：secondary item visible/active=false，归属与
  // anchor 不改写；primary 不受影响；恢复（parkedGroupId=null）原位可见
  const withDoc = openItem(createDefaultLayout(), 'document:readme', DOC, { target: 'beside' })
  let plan = resolveItemHostPlan(withDoc, [])
  const layout = openItem(withDoc, 'chat:simple', CHAT) // secondary active=chat
  plan = resolveItemHostPlan(layout, plan.mounted)

  const parked = resolveItemHostPlan(layout, plan.mounted, { parkedGroupId: 'group-secondary' })
  assert.deepEqual(parked.mounted, plan.mounted) // 不卸载
  for (const itemId of ['chat:simple', 'document:readme']) {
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

test('viewFilter（docs 视图）：被过滤 item 保持挂载但不可见，视图内首个 item 成为有效 active', () => {
  // docs 视图过滤：只放行文档域 item（与 workbenchShellModel.itemInView 同口径）
  const docsOnly = itemId => itemId.startsWith('document:')

  // 布局 active=agent，同组有一个文档（布局层面 doc 不是 active tab）
  let layout = openItem(createDefaultLayout(), 'document:readme', DOC)
  layout = openItem(layout, 'agent:codehub', { type: 'agent', singleton: true })

  const plan = resolveItemHostPlan(layout, [], { viewFilter: docsOnly })
  // agent 恒 eager 挂载；doc 作为"视图内有效 active"本轮挂载（不等布局激活）
  assert.deepEqual(plan.mounted.sort(), ['agent:codehub', 'document:readme'])
  assert.deepEqual(plan.mountQueue.sort(), ['agent:codehub', 'document:readme'])
  // agent 被过滤：挂载保留、visible/active 全 false（会话保活，纯投影不改布局）
  const agentState = plan.states['agent:codehub']
  assert.equal(agentState.visible, false)
  assert.equal(agentState.active, false)
  assert.equal(agentState.anchorId, 'wb-anchor-group-primary') // anchor 不改写
  // doc 是视图内有效 active → 可见
  const docState = plan.states['document:readme']
  assert.equal(docState.visible, true)
  assert.equal(docState.active, true)

  // 切回 project 视图（viewFilter 移除）：布局 active=agent 重新可见，
  // doc 被覆盖但仍挂载（实例不重建）
  const project = resolveItemHostPlan(layout, plan.mounted)
  assert.deepEqual(project.unmountQueue, [])
  assert.equal(project.states['agent:codehub'].visible, true)
  assert.equal(project.states['document:readme'].visible, false)
})

test('viewFilter：整组无视图内 item 时不产生可见 surface（secondary 只装 chat）', () => {
  const docsOnly = itemId => itemId.startsWith('document:')
  // secondary 只装 chat（docs 视图整组被过滤）；primary 有文档
  let layout = openItem(createDefaultLayout(), 'document:readme', DOC)
  layout = openItem(layout, 'chat:simple', CHAT, { target: 'beside' })

  const plan = resolveItemHostPlan(layout, [], { viewFilter: docsOnly })
  // chat 的布局 active 被过滤且组内无视图内 item → 不挂载、不可见
  assert.equal(plan.mounted.includes('chat:simple'), false)
  assert.equal(plan.states['chat:simple'], undefined)
  // primary 的 doc 可见；agent 挂载但不可见
  assert.equal(plan.states['document:readme'].visible, true)
  assert.equal(plan.states['agent:codehub'].visible, false)
})
