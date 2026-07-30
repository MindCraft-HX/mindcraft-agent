/**
 * workbenchItemHostModel — WorkbenchItemHost 的纯逻辑层（设计 3.1 / 3.3）。
 *
 * 职责：
 * - 计算每个 item 的稳定 host 状态：Teleport target anchor、surfaceState
 *   {visible, active, groupId}。
 * - 懒挂载生命周期：item 第一次成为所在 group 的 active tab 时才 mount；
 *   一旦 mount，移动/park/被同组其他 tab 覆盖都保持实例，直到真正 close
 *   （hide 的 resident singleton 不 unmount，落 parking anchor）。
 * - merge secondary 安全：两个 group anchor 与 parking anchor 在 DOM 中常驻
 *   （v-show 隐藏而非 v-if 销毁），Teleport 只切 target，不重建组件。
 *
 * mounted 集合是 UI 运行时状态（不进 workbench store——布局 descriptor 只
 * 存轻量引用，见设计 4.1 红线）。每次 store 快照到达时以
 * `resolveItemHostPlan(layout, mountedIds, opts)` 纯函数推进。
 */

import { normalizeLayout, PRIMARY_GROUP_ID, SECONDARY_GROUP_ID } from './layoutModel.mjs'
import { AGENT_ITEM_ID, isSingletonItem } from './workbenchRegistry.mjs'

/** parking anchor：无 group 引用的 resident singleton（hidden chat/document-home）的栖身锚点。 */
export const PARKING_ANCHOR_ID = 'wb-anchor-parking'

/** item host 向内容组件注入 surfaceState 的 provide/inject 键（设计 3.3 显式激活协议）。 */
export const SURFACE_STATE_INJECT_KEY = 'workbenchSurfaceState'

/** 真实宿主绑定/解绑 adapter 后通知 shell 刷新订阅的 provide/inject 键。 */
export const ADAPTER_RUNTIME_INJECT_KEY = 'workbenchAdapterRuntime'

export function anchorIdForGroup(groupId) {
  return `wb-anchor-${groupId}`
}

export const KNOWN_ANCHOR_IDS = Object.freeze([
  anchorIdForGroup(PRIMARY_GROUP_ID),
  anchorIdForGroup(SECONDARY_GROUP_ID),
  PARKING_ANCHOR_ID,
])

function isResidentSingleton(itemId) {
  // agent 恒在布局；chat:simple / document:home hide 后仍保留实例
  return itemId !== AGENT_ITEM_ID && isSingletonItem(itemId)
}

/**
 * 推进 host 计划。
 * @param layout 当前布局（任意来源，内部 normalize）
 * @param mountedItemIds 已挂载 itemId 迭代器（Set/Array）
 * @param opts.shellVisible WorkbenchShell 是否处于可见路由（离开 Home/Plugin 时全部 visible=false）
 * @param opts.parkedGroupId 窄屏折叠的 group（设计 717：secondary parked 时其 item
 *   visible/active 均为 false——不持焦点、不抢快捷键；group 归属与 Teleport
 *   target 不改写，宽度恢复后原位展开）
 * @param opts.viewFilter 视图模式过滤（双视图：docs 视图只显示文档域 item）。
 *   提供时：visible 只落在"视图内有效 active tab"（布局 active 被过滤则回落
 *   组内首个视图内 item）；被过滤的 item 保持挂载、visible=false——实例保活，
 *   stream/草稿不断。纯投影，不改写布局。
 * @returns {{
 *   mounted: string[],            // 推进后的完整挂载集合（有序、去重）
 *   mountQueue: string[],         // 本轮新增挂载（首次成为 active tab）
 *   unmountQueue: string[],       // 本轮应销毁（真正 close：布局移除且非 resident singleton）
 *   states: Record<string, {itemId: string, groupId: string|null, anchorId: string, visible: boolean, active: boolean}>
 * }}
 */
export function resolveItemHostPlan(layout, mountedItemIds, { shellVisible = true, parkedGroupId = null, viewFilter = null } = {}) {
  const normalized = normalizeLayout(layout)
  const previous = new Set(
    typeof mountedItemIds?.[Symbol.iterator] === 'function' ? mountedItemIds : [],
  )
  const inView = typeof viewFilter === 'function' ? viewFilter : () => true

  const groupOf = new Map()
  const activeOf = new Map()
  for (const group of normalized.groups) {
    for (const itemId of group.itemIds) {
      if (!groupOf.has(itemId)) groupOf.set(itemId, group.id)
    }
    // 视图内有效 active：布局 active 被过滤时回落组内首个视图内 item
    const effectiveActive = group.activeItemId && inView(group.activeItemId)
      ? group.activeItemId
      : group.itemIds.find(itemId => inView(itemId)) || null
    if (effectiveActive) activeOf.set(effectiveActive, group.id)
  }

  // unmount：不在任何 group 且不是 resident singleton → 真正 close，销毁实例
  const unmountQueue = []
  for (const itemId of previous) {
    if (!groupOf.has(itemId) && !isResidentSingleton(itemId)) unmountQueue.push(itemId)
  }

  // mount：已挂载（未 unmount）∪ 本轮首次成为 group active tab 的 item
  const unmountSet = new Set(unmountQueue)
  const mountQueue = []
  const mounted = []
  const seen = new Set()
  for (const itemId of previous) {
    if (unmountSet.has(itemId) || seen.has(itemId)) continue
    seen.add(itemId)
    mounted.push(itemId)
  }
  for (const [itemId] of activeOf) {
    if (seen.has(itemId)) continue
    seen.add(itemId)
    mounted.push(itemId)
    mountQueue.push(itemId)
  }
  // agent:codehub eager mount（设计 3.1 生命周期表：Workbench 首次创建即挂载，
  // 不等首次激活；其余 item 懒挂载）
  if (!seen.has(AGENT_ITEM_ID)) {
    seen.add(AGENT_ITEM_ID)
    mounted.push(AGENT_ITEM_ID)
    mountQueue.push(AGENT_ITEM_ID)
  }

  // states：只对已挂载 item 产出；找不到 group 的 resident singleton 落 parking anchor
  const states = {}
  for (const itemId of mounted) {
    const groupId = groupOf.get(itemId) || null
    const group = groupId ? normalized.groups.find(candidate => candidate.id === groupId) : null
    const effectiveActive = group
      ? (group.activeItemId && inView(group.activeItemId)
        ? group.activeItemId
        : group.itemIds.find(candidate => inView(candidate)) || null)
      : null
    const isActiveTab = Boolean(group) && effectiveActive === itemId
    const visible = Boolean(shellVisible && group && isActiveTab && groupId !== parkedGroupId && inView(itemId))
    const active = Boolean(visible && normalized.activeGroupId === groupId)
    states[itemId] = {
      itemId,
      groupId,
      anchorId: groupId ? anchorIdForGroup(groupId) : PARKING_ANCHOR_ID,
      visible,
      active,
    }
  }

  return { mounted, mountQueue, unmountQueue, states }
}
