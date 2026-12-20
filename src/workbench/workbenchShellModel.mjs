/**
 * workbenchShellModel — WorkbenchShell 的纯逻辑层（设计 3.2 / 7.1）。
 *
 * Vue 组件（WorkbenchShell/Group/Tabs）保持薄模板：tab 投影、关闭命令
 * 分发、splitter 数学全部在此纯函数中，node 下可测。
 */

import {
  AGENT_ITEM_ID,
  DOCUMENT_HOME_ITEM_ID,
  capabilitiesForItem,
  descriptorForItem,
  typeForItem,
  CLOSE_KIND,
} from './workbenchRegistry.mjs'
import { PRIMARY_GROUP_ID, SECONDARY_GROUP_ID, effectiveSplitMode, openItemBlockReason } from './layoutModel.mjs'
import { notifyWorkbenchLimit } from './workbenchNotices.mjs'

/**
 * tab 标题：adapter 快照标题优先；否则返回 '' 由 Vue 层走 i18n
 *（nav.agent / nav.chat / nav.documents）。
 */
export function titleForItem(itemId, adapterSnapshot) {
  const snapshotTitle = adapterSnapshot && typeof adapterSnapshot.title === 'string' ? adapterSnapshot.title : ''
  return snapshotTitle
}

/**
 * tab 类型图标（设计 3.2 strip 可辨识性）：singleton 模块用固定语义图标。
 * 返回 '' 表示无图标（agent slot 走 cluster 投影）。
 */
export function iconForItem(itemId) {
  const type = typeForItem(itemId)
  if (type === 'chat') return 'chat'
  if (type === 'document-home') return 'docs'
  if (type === 'web-preview') return 'browser'
  return ''
}

/**
 * group 的 tab strip 投影：只含轻量视图字段，不读业务正文/messages。
 * adapterSnapshots: { [itemId]: snapshot }（可选，未绑定时退化为 id 投影）。
 *
 * agent:codehub 的 slot 展开为项目 tab cluster（设计 3.2）：CodeHub 项目 tab
 * 不是 Workbench item，不写入 layout；cluster 在 strip 中始终连续，对应单个
 * agent:codehub slot。空 cluster 显示不可关闭的 Agent 占位 tab；cluster 尾部
 * 永远跟 "+" add 入口（点击打开现有 Agent picker，命令委托 adapter）。
 */
export function projectGroupTabs(layout, groupId, { adapterSnapshots = {} } = {}) {
  const group = layout?.groups?.find(candidate => candidate.id === groupId)
  if (!group) return []
  const tabs = []
  for (const itemId of group.itemIds) {
    if (itemId === AGENT_ITEM_ID) {
      tabs.push(...projectAgentCluster(group, adapterSnapshots[itemId]))
      continue
    }
    const type = typeForItem(itemId)
    const caps = capabilitiesForItem(itemId)
    const snapshot = adapterSnapshots[itemId] || null
    tabs.push({
      key: itemId,
      kind: 'item',
      itemId,
      type,
      title: titleForItem(itemId, snapshot),
      icon: iconForItem(itemId),
      dirty: Boolean(snapshot?.dirty),
      closable: Boolean(caps?.canClose),
      closeKind: caps?.closeKind || CLOSE_KIND.NONE,
      active: group.activeItemId === itemId,
    })
  }
  return tabs
}

function projectAgentCluster(group, snapshot) {
  const agentActive = group.activeItemId === AGENT_ITEM_ID
  const projects = Array.isArray(snapshot?.tabs) ? snapshot.tabs : []
  const cluster = projects.map((project, clusterIndex) => ({
    key: `agent-project:${project.id}`,
    kind: 'agent-project',
    itemId: AGENT_ITEM_ID,
    type: 'agent',
    projectId: project.id,
    clusterIndex,
    title: project.title || '',
    iconClass: project.iconClass || '',
    iconStyle: project.iconStyle || null,
    running: Boolean(project.running),
    pending: Boolean(project.pending),
    notification: Boolean(project.notification),
    closable: true,
    closeKind: 'agent-project',
    active: agentActive && String(project.id) === String(snapshot?.activeProjectId || ''),
  }))
  if (!cluster.length) {
    // 空 cluster：不可关闭的 Agent 占位 tab（空项目不得让 agent:codehub 消失）
    cluster.push({
      key: 'agent:codehub:placeholder',
      kind: 'agent-placeholder',
      itemId: AGENT_ITEM_ID,
      type: 'agent',
      title: '', // i18n: workbench.agentPlaceholder
      closable: false,
      closeKind: CLOSE_KIND.NONE,
      active: agentActive,
    })
  }
  cluster.push({
    key: 'agent:codehub:add',
    kind: 'agent-add',
    itemId: AGENT_ITEM_ID,
    type: 'agent',
    title: '',
    closable: false,
    closeKind: CLOSE_KIND.NONE,
    active: false,
  })
  return cluster
}

/**
 * splitter 拖动数学：返回拖动后的 primary 比例。
 * - 默认（标准分屏）比例带 0.2–0.8 与每侧最小 minPx 共同钳制；
 * - 专注分栏传入 minRatio 0.15 / maxRatio 0.75（且可传 minPx: 0 让 15%–75%
 *   的显式区间在任意容器宽度生效）；
 * - 容器太窄（minPx 约束自相矛盾）时不改尺寸——窄屏 parked 折叠由 UI 层负责。
 */
export function splitterSizesAfterDrag(
  startPrimarySize,
  deltaPx,
  containerWidthPx,
  { minPx = 320, minRatio: explicitMinRatio = 0.2, maxRatio: explicitMaxRatio = 0.8 } = {},
) {
  if (!Number.isFinite(startPrimarySize) || !Number.isFinite(deltaPx)) return startPrimarySize
  if (!Number.isFinite(containerWidthPx) || containerWidthPx <= 0) return startPrimarySize
  const minRatio = Math.max(explicitMinRatio, minPx / containerWidthPx)
  const maxRatio = Math.min(explicitMaxRatio, 1 - minPx / containerWidthPx)
  if (minRatio > maxRatio) return startPrimarySize
  const size = startPrimarySize + deltaPx / containerWidthPx
  return Math.min(maxRatio, Math.max(minRatio, size))
}

const SPLIT_MODE_IDS = new Set(['single', 'focus', 'standard'])

/**
 * 显式选择分屏模式命令（顶栏分段控件 / 键盘命令）：
 * - single/focus/standard 统一经 store.setSplitMode 落盘 ui.splitMode；
 *   store 负责双 group 单屏的运行时整窗展示与退出单屏；
 * - 单组布局只允许 single（focus/standard 无 secondary 可展示，拒绝）。
 */
export function setSplitModeCommand({ store, layout, mode } = {}) {
  if (!store || !layout) return { status: 'rejected', reason: 'invalid-layout' }
  if (!SPLIT_MODE_IDS.has(mode)) return { status: 'rejected', reason: 'invalid-mode' }
  const groups = Array.isArray(layout.groups) ? layout.groups : []
  if (groups.length < 2 && mode !== 'single') return { status: 'rejected', reason: 'no-secondary' }
  if (typeof store.setSplitMode !== 'function') return { status: 'rejected', reason: 'split-mode-unsupported' }
  const targetMode = groups.length < 2 ? 'single' : mode
  store.setSplitMode(targetMode)
  return { status: 'selected', mode: targetMode }
}

/**
 * 分屏模式循环命令（保留兼容入口）：focus → standard → single → focus。
 * single 现在也是显式持久化模式（由 store.setSplitMode('single') 写入 layout.ui）。
 * 单组布局：已是单屏，无 second group 可切换，返回 noop。
 */
export function cycleSplitModeCommand({ store, layout, maximizedGroupId = null } = {}) {
  if (!store || !layout) return { status: 'rejected', reason: 'invalid-layout' }
  const groups = Array.isArray(layout.groups) ? layout.groups : []
  if (groups.length < 2) return { status: 'noop', mode: 'single' }
  if (typeof store.setSplitMode !== 'function') return { status: 'rejected', reason: 'split-mode-unsupported' }
  const current = effectiveSplitMode(layout, { maximizedGroupId })
  const next = current === 'focus' ? 'standard' : current === 'standard' ? 'single' : 'focus'
  store.setSplitMode(next)
  return { status: 'toggled', mode: next }
}

/**
 * 关闭命令按 closeKind 分发（设计 3.2：Ctrl+W / tab 关闭按 tab kind 路由，
 * 不存在统一"删除 item"函数）：
 * - none：拒绝（agent:codehub 不提供关闭）
 * - hide：仅从布局移除引用（chat:simple / document:home），实例保留
 * （文件级 document 的 dirty guard 分发已随模块级收敛退役——文档 dirty
 * 由嵌入的 mdViewer 模块内部自持，workbench 不再按文件粒度关闭）
 */
export function requestItemClose({ itemId, store } = {}) {
  const caps = capabilitiesForItem(itemId)
  if (!caps) return { status: 'rejected', reason: 'unknown-item' }
  if (!caps.canClose || caps.closeKind === CLOSE_KIND.NONE) return { status: 'rejected', reason: 'not-closable' }
  store.hide(itemId)
  return { status: 'closed' }
}

const AGENT_ITEM_DESCRIPTOR = Object.freeze({ type: 'agent', singleton: true })

/**
 * group 内容区 pointerdown → 激活该 group（设计 3.3 显式激活：点击即焦点
 * 归属）。复用 openItem 激活回声语义：已 active 时不 bump revision。
 * group 无 activeItemId（空 secondary fallback）时 no-op。
 */
export function activateGroupCommand({ store, layout, groupId } = {}) {
  if (!store || !layout || !groupId) return { status: 'rejected', reason: 'invalid-group' }
  if (layout.activeGroupId === groupId) return { status: 'already-active' }
  const group = layout.groups?.find(candidate => candidate.id === groupId)
  const itemId = group?.activeItemId || null
  if (!itemId) return { status: 'rejected', reason: 'empty-group' }
  const item = layout.items?.[itemId]
  if (!item) return { status: 'rejected', reason: 'unknown-item' }
  store.open(itemId, item, { target: 'active' })
  return { status: 'activated' }
}

/**
 * tab 激活命令按 kind 分发（设计 3.2：组合 strip 的命令按 tab kind 路由）：
 * - agent-project：委托 adapter.activate({projectId})；若 agent 不是 group
 *   active tab，同时 store.open(agent) 让 surface 可见
 * - agent-add：打开现有 Agent picker（adapter.showAgentPicker），不创建第二个选择器
 * - agent-placeholder：激活 agent slot 本身
 * - item：store.open 幂等激活（激活回声不 bump revision，见 layoutModel）
 */
export function activateTabCommand({ tab, store, layout, adapter } = {}) {
  if (!tab || !store) return { status: 'rejected', reason: 'invalid-tab' }
  if (tab.kind === 'agent-add') {
    // 打开现有 Agent picker（host 不得自建选择器）
    if (!adapter || typeof adapter.showAgentPicker !== 'function') return { status: 'adapter-missing' }
    store.open(AGENT_ITEM_ID, layout?.items?.[AGENT_ITEM_ID] || AGENT_ITEM_DESCRIPTOR, { target: 'active' })
    adapter.showAgentPicker()
    return { status: 'picker-opened' }
  }
  if (tab.kind === 'agent-project' || tab.kind === 'agent-placeholder') {
    store.open(AGENT_ITEM_ID, layout?.items?.[AGENT_ITEM_ID] || AGENT_ITEM_DESCRIPTOR, { target: 'active' })
    if (tab.kind === 'agent-project') {
      if (!adapter || typeof adapter.activate !== 'function') return { status: 'adapter-missing' }
      adapter.activate({ projectId: tab.projectId })
    }
    return { status: 'activated' }
  }
  const item = layout?.items?.[tab.itemId]
  if (!item) return { status: 'rejected', reason: 'unknown-item' }
  store.open(tab.itemId, item, { target: 'active' })
  return { status: 'activated' }
}

/**
 * cluster 拖拽排序命令（设计 3.2：项目 tab 顺序的事实源是 CodeHub，
 * Workbench 只委托）：双方均为 agent-project 时按 clusterIndex 委托
 * adapter.reorderProjects；其余组合拒绝。
 */
export function reorderTabCommand({ tab, targetTab, adapter } = {}) {
  if (tab?.kind !== 'agent-project' || targetTab?.kind !== 'agent-project') {
    return { status: 'rejected', reason: 'not-reorderable' }
  }
  if (tab.projectId === targetTab.projectId) return { status: 'rejected', reason: 'same-tab' }
  if (!adapter || typeof adapter.reorderProjects !== 'function') return { status: 'adapter-missing' }
  const reordered = adapter.reorderProjects(tab.clusterIndex, targetTab.clusterIndex)
  return reordered ? { status: 'reordered' } : { status: 'cancelled' }
}

/**
 * 窄屏 parked 折叠（设计 717）：shell 自身宽度容不下两个 320px group 时，
 * secondary 变为非可见 parked group，primary 占满。侧栏在 shell 容器之外，
 * 阈值只按 shell 宽度 2×minGroupPx 判定。item 归属不改写，恢复后原位展开。
 */
export const MIN_GROUP_WIDTH_PX = 320

export function isParkedSplitWidth(containerWidthPx, twoGroups, { minGroupPx = MIN_GROUP_WIDTH_PX } = {}) {
  if (!twoGroups) return false
  if (!Number.isFinite(containerWidthPx) || containerWidthPx <= 0) return false
  return containerWidthPx < minGroupPx * 2
}

/**
 * parked 提升（设计 717 选项一：导航命中 parked item 时把它提升为 primary
 * active）。仅在 parked 状态由 shell 调用：secondary 被激活（导航/命令路径）
 * 时返回应移动到 primary 的 itemId；其余情况返回 null。resize 本身不产生
 * store 快照，不会因折叠被动改写归属。
 */
export function resolveParkedPromotion(layout) {
  if (!layout || layout.activeGroupId !== SECONDARY_GROUP_ID) return null
  const secondary = layout.groups?.find(group => group.id === SECONDARY_GROUP_ID)
  const itemId = secondary?.activeItemId
  return itemId ? { itemId, targetGroupId: PRIMARY_GROUP_ID } : null
}

/**
 * 跨栏移动命令（设计 3.1/3.2：移动 tab 只改 Teleport target，唯一 surface
 * 整体移动；拖入尚无引用的 group 即显式分屏——moveItem 的 ensureSecondary
 * 创建 secondary，腾空时 mergeSecondary 自动合并）。
 * - kind 'item'：移动该 item
 * - kind 'agent-project'：cluster 不是独立 item，移动整个 agent:codehub slot
 * - agent-placeholder / agent-add：不可拖（strip 不挂 draggable），双保险拒绝
 */
export function moveTabCommand({ tab, targetGroupId, store, layout } = {}) {
  if (!tab || !store || !layout) return { status: 'rejected', reason: 'invalid-tab' }
  if (targetGroupId !== PRIMARY_GROUP_ID && targetGroupId !== SECONDARY_GROUP_ID) {
    return { status: 'rejected', reason: 'invalid-group' }
  }
  let itemId = null
  if (tab.kind === 'item') itemId = tab.itemId
  else if (tab.kind === 'agent-project') itemId = AGENT_ITEM_ID
  else return { status: 'rejected', reason: 'not-movable' }

  const source = layout.groups?.find(group => group.itemIds.includes(itemId))
  if (!source) return { status: 'rejected', reason: 'unknown-item' }
  if (source.id === targetGroupId) return { status: 'already-in-group' }
  // primary 不得为空（layoutModel 不变式）：只剩一个 item 时拒绝搬空
  if (source.id === PRIMARY_GROUP_ID && source.itemIds.length === 1) {
    return { status: 'rejected', reason: 'primary-not-empty' }
  }
  store.move(itemId, targetGroupId)
  return { status: 'moved', itemId, targetGroupId }
}

/**
 * 向右拆分命令（设计 126：文档工具栏"向右拆分"图标，moveItem 复用）：
 * item 在 primary → 移入 secondary（无 secondary 时 moveItem ensureSecondary
 * 即分屏）；item 在 secondary → 全屏 = 所在 group 临时最大化（整窗接管，
 * 布局不动；再点退出最大化原样恢复——见 maximizeSecondaryCommand）。
 * 不变式（primary 不搬空等）由 moveTabCommand 前置校验兜底。
 */
export function splitItemCommand({ itemId, store, layout } = {}) {
  if (!itemId || !store || !layout) return { status: 'rejected', reason: 'invalid-item' }
  const source = layout.groups?.find(group => group.itemIds.includes(itemId))
  if (!source) return { status: 'rejected', reason: 'unknown-item' }
  if (source.id === SECONDARY_GROUP_ID && typeof store.setMaximizedGroup === 'function') {
    return maximizeSecondaryCommand({ itemId, store })
  }
  const targetGroupId = source.id === PRIMARY_GROUP_ID ? SECONDARY_GROUP_ID : PRIMARY_GROUP_ID
  return moveTabCommand({ tab: { kind: 'item', itemId }, targetGroupId, store, layout })
}

/**
 * 模块全屏（用户定稿 2026-08-10）：全屏 = secondary 临时最大化——整窗接管、
 * 布局不动（同组其他分页、分屏比例全部保留），再点退出最大化原样恢复。
 * 旧语义"移入 primary 等腾空 merge"在共享右栏时退化为左右挪动（对话与文档
 * 共栏时永远进不了全屏），已废弃；primary 的 item 维持"分页 = 移回
 * secondary"不变。最大化态在 workbenchStore 运行时（不持久化），跨组激活
 * 自动解除。测试 fake 无 setMaximizedGroup 时调用方回退 legacy move 语义。
 */
function maximizeSecondaryCommand({ itemId, store } = {}) {
  const maximized = typeof store.getSnapshot === 'function'
    ? store.getSnapshot().maximizedGroupId || null
    : null
  if (maximized === SECONDARY_GROUP_ID) {
    store.setMaximizedGroup(null)
    return { status: 'toggled', maximizedGroupId: null }
  }
  // 先把激活归属同步到 secondary（toggle 谓词只看 group 内 active tab，
  // activeGroupId 可能在 primary）——最大化后 Ctrl+W 等命令作用于可见 group
  const descriptor = descriptorForItem(itemId)
  if (descriptor) store.open(itemId, descriptor, { target: 'active' })
  store.setMaximizedGroup(SECONDARY_GROUP_ID)
  return { status: 'toggled', maximizedGroupId: SECONDARY_GROUP_ID }
}

/**
 * tab 关闭命令按 kind 分发：
 * - agent-project：委托 adapter.closeProject（CodeHub 仍是项目 tab 事实源）
 * - agent-placeholder / agent-add：不可关闭
 * - item：走 requestItemClose 的 closeKind 分发
 */
export async function closeTabCommand({ tab, store, adapter } = {}) {
  if (!tab) return { status: 'rejected', reason: 'invalid-tab' }
  if (tab.kind === 'agent-project') {
    if (!adapter || typeof adapter.closeProject !== 'function') return { status: 'adapter-missing' }
    const closed = await adapter.closeProject(tab.projectId)
    return closed ? { status: 'closed' } : { status: 'cancelled' }
  }
  if (tab.kind === 'agent-placeholder' || tab.kind === 'agent-add') {
    return { status: 'rejected', reason: 'not-closable' }
  }
  return requestItemClose({ itemId: tab.itemId, store })
}

/**
 * Ctrl+W 按当前组合 tab kind 路由（设计 729）：active group 的 active tab
 * - agent slot：当前 tab = CodeHub active project → adapter.closeProject；
 *   空 cluster（占位 tab）不可关闭
 * - 其余 item：复用 closeTabCommand 的 closeKind 分发（chat·document-home hide）
 * activeGroupId 指向不存在的 group 或 parked group 时先 normalize 到
 * primary（设计 729：焦点位于 parked/不存在 group 不得作用于隐藏 surface）。
 */
export async function closeActiveTabCommand({ layout, store, adapter, parkedGroupId = null } = {}) {
  if (!layout || !store) return { status: 'rejected', reason: 'invalid-layout' }
  let groupId = layout.activeGroupId
  if (groupId === parkedGroupId || !layout.groups?.some(group => group.id === groupId)) {
    groupId = PRIMARY_GROUP_ID
  }
  const group = layout.groups?.find(candidate => candidate.id === groupId)
  const itemId = group?.activeItemId || null
  if (!itemId) return { status: 'rejected', reason: 'no-active-tab' }

  if (itemId === AGENT_ITEM_ID) {
    const activeProjectId = adapter?.getSnapshot?.()?.activeProjectId
    if (!activeProjectId) return { status: 'rejected', reason: 'not-closable' }
    return closeTabCommand({
      tab: { kind: 'agent-project', itemId: AGENT_ITEM_ID, projectId: activeProjectId },
      store,
      adapter,
    })
  }
  return closeTabCommand({ tab: { kind: 'item', itemId }, store })
}

/**
 * 模块全屏/分页 toggle（边界8d 状态机，边界11 抽出共享，边界12 收口
 * reveal 分支；浏览器模块全屏/分页 toggle（验收 Q1）复用同一泛化命令）：
 * 侧栏模块入口（navigation adapter）与主栏 strip 分页按钮 / 模块内页
 * 共用同一状态机——同一手势同一结果。
 * - item 是所在 group 的 active tab（模块正在展示）→ 在 primary（全屏
 *   合并态）↔ secondary（分页）之间移动，返回 'toggled'。判定只看 group 内
 *   activeItemId、不看 activeGroupId（评审 边界12-①）：strip 按钮位于
 *   primary group 内，点击的 pointerdown capture 会先同步激活 primary——
 *   谓词若依赖 activeGroupId，回全屏方向永远退化为 reveal（永久失效）。
 * - 否则 reveal/open（评审 边界12-② 与侧栏同一预检：openItemBlockReason +
 *   上限提示，超限明确告知不静默）：beside 语义——未打开则落 secondary
 *   （分页）；已在布局中则 reveal 聚焦（openItem 既有 group 路径）。
 * itemId 须为 registry 已知 singleton（未知返回 rejected，调用方安全丢弃；
 * 文档/浏览器等所有可分页模块统一经此命令，不再按 item 各写一份）。
 */
export function toggleItemPagedCommand({ itemId, store, layout } = {}) {
  if (!itemId) return { status: 'rejected', reason: 'invalid-item' }
  const group = layout?.groups?.find(candidate => candidate.itemIds.includes(itemId))
  if (group && group.activeItemId === itemId) {
    // secondary 的 active tab → 全屏 = 临时最大化（布局不动，见
    // maximizeSecondaryCommand）；primary 的 active tab → 分页 = 移回 secondary
    if (group.id === SECONDARY_GROUP_ID && typeof store.setMaximizedGroup === 'function') {
      return maximizeSecondaryCommand({ itemId, store })
    }
    const targetGroupId = group.id === PRIMARY_GROUP_ID ? SECONDARY_GROUP_ID : PRIMARY_GROUP_ID
    store.move(itemId, targetGroupId)
    return { status: 'toggled', targetGroupId }
  }
  const descriptor = descriptorForItem(itemId)
  if (!descriptor) return { status: 'rejected', reason: 'unknown-item' }
  const blockReason = openItemBlockReason(layout, itemId, descriptor)
  if (blockReason) {
    notifyWorkbenchLimit(blockReason)
    return { status: 'blocked', reason: blockReason }
  }
  store.open(itemId, descriptor, { target: 'beside' })
  return { status: 'revealed' }
}

/** 文档模块专用包装：侧栏"文档"入口与主栏 strip 分页按钮沿用同一手势。 */
export function toggleDocumentHomePagedCommand({ store, layout } = {}) {
  return toggleItemPagedCommand({ itemId: DOCUMENT_HOME_ITEM_ID, store, layout })
}

/**
 * Ctrl+Tab 到底跨界命令（边界16，"分页时 tab 到底直接切到下一个"）：
 * 模块内部 tab 循环到边界（末位再向前 / 首位再向后）时，焦点迁往 strip
 * 顺序的下/上一个 item——落点 item 置为其 group 的 active tab 且该 group
 * 成为焦点 group（复用 openItem target:'active' 既有语义）。
 *
 * strip 顺序 = layout.groups 数组序 × group.itemIds 序（primary 在前）。
 * 当前位置 = 焦点 group（activeGroupId）的 activeItemId；activeGroupId 指向
 * 不存在的 group 时 normalize 到 primary（同 closeActiveTabCommand）。
 * 落点命中窄屏 parked item 时由 shell 既有 parked 提升机制接管
 * （resolveParkedPromotion），命令本身不特判。
 *
 * 单 item（无可循环落点）返回 'noop'——调用方回退模块内循环。
 */
export function cycleWorkbenchItemCommand({ store, layout, direction = 1 } = {}) {
  if (!store || !layout) return { status: 'rejected', reason: 'invalid-layout' }
  const stops = []
  for (const group of layout.groups || []) {
    for (const itemId of group.itemIds) stops.push({ groupId: group.id, itemId })
  }
  if (stops.length < 2) return { status: 'noop' }
  const groupIds = new Set((layout.groups || []).map(group => group.id))
  const focusGroupId = groupIds.has(layout.activeGroupId) ? layout.activeGroupId : PRIMARY_GROUP_ID
  const focusItemId = layout.groups.find(group => group.id === focusGroupId)?.activeItemId
  const currentIndex = stops.findIndex(stop => stop.groupId === focusGroupId && stop.itemId === focusItemId)
  const step = direction < 0 ? -1 : 1
  const next = stops[(Math.max(currentIndex, 0) + step + stops.length) % stops.length]
  const item = layout.items?.[next.itemId]
  if (!item) return { status: 'rejected', reason: 'unknown-item' }
  store.open(next.itemId, item, { target: 'active' })
  return { status: 'cycled', itemId: next.itemId, groupId: next.groupId }
}
