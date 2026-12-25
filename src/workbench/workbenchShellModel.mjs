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
import { LAYOUT_MODES, PRIMARY_GROUP_ID, SECONDARY_GROUP_ID, normalizeLayout, openItemBlockReason } from './layoutModel.mjs'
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
    // 顶栏 title 路径提示与右键「用其他智能体打开此目录」：透传 adapter 快照里的轻量字符串
    // （空串 = 项目尚未选定目录，菜单据此不展示目录类操作）
    agentType: project.agentType || '',
    cwd: project.cwd || '',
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
 * 顶栏项目页签弹性分区的尺寸参数（px）：非激活 / 激活页签最小宽度、尾部 "+"、溢出收纳
 * 按钮的占位。取值略大于 WorkbenchTabs 的 CSS 最小宽度（68 / 116 / 28 + 边框），
 * 保证按此分区后可见页签在容器里放得下、不需要裁剪。
 * cramped* / iconlessBelowPx 与 is-cramped / is-iconless 态的 CSS 同步：
 * 紧凑态 "+" 26、收纳按钮 34（隐藏 ▸ 箭头）；页签均宽不足 36 时连图标都放不下。
 */
export const AGENT_TAB_PARTITION_PX = Object.freeze({
  minTabPx: 74,
  activeMinTabPx: 122,
  addBtnPx: 30,
  overflowBtnPx: 46,
  crampedAddBtnPx: 26,
  crampedOverflowBtnPx: 34,
  iconlessBelowPx: 36,
})

function isAgentProjectKind(tab) {
  return tab?.kind === 'agent-project' || tab?.kind === 'agent-placeholder'
}

function minVisibleWidthFor(tabs, { minTabPx, activeMinTabPx }) {
  return tabs.reduce((sum, tab) => sum + (tab.active ? activeMinTabPx : minTabPx), 0)
}

/**
 * 可见区是否只剩激活页签这一个弹性项。此时激活页签的 flex-shrink（0.6）之和小于 1，
 * 按 flex 规范负空闲只按该比例分配——页签不会收缩到贴紧 "+" / "▾"，按钮会被裁掉；
 * 调用方据此让激活页签改为可完全收缩。
 */
function isLoneActive(tabs) {
  return tabs.length === 1 && Boolean(tabs[0]?.active)
}

/** 分区结果的公共字段：收纳区状态聚合 + cramped / loneActive / iconless 布局提示 */
function partitionResult(visible, overflow, addTab, width, px, sizes) {
  const { addBtnPx, overflowBtnPx, crampedAddBtnPx, crampedOverflowBtnPx, iconlessBelowPx } = sizes
  const hasOverflow = overflow.length > 0
  const cramped = minVisibleWidthFor(visible, px) + addBtnPx + (hasOverflow ? overflowBtnPx : 0) > width
  // 紧凑态下每个可见页签实际可得的宽度（扣除按钮后均分）
  const perTab = (width - crampedAddBtnPx - (hasOverflow ? crampedOverflowBtnPx : 0)) / Math.max(1, visible.length)
  return {
    visibleProjectTabs: visible,
    overflowProjectTabs: overflow,
    addTab,
    overflowHasRunning: overflow.some(tab => Boolean(tab.running)),
    overflowHasPending: overflow.some(tab => Boolean(tab.pending)),
    overflowHasNotification: overflow.some(tab => Boolean(tab.notification)),
    cramped,
    loneActive: isLoneActive(visible),
    // 连"图标 + 内边距"（≈ 32px）都放不下：页签退化为纯色块，避免不可收缩的图标压到按钮上
    iconless: cramped && perTab < iconlessBelowPx,
  }
}

/**
 * 浏览器式弹性压缩 + 溢出收纳（纯函数；WorkbenchTabs 用 ResizeObserver 量得的 agent 区
 * clientWidth 驱动，不读 DOM）：
 * - 分离项目页签（agent-project / agent-placeholder）与尾部 agent-add（"+"）；
 * - 容器宽度未知（非有限 / ≤0）或项目页签 ≤ 1：全部留在 visibleProjectTabs，不收纳；
 * - 全部放得下（激活页签按 activeMinTabPx、其余按 minTabPx、再加 "+"）：不收纳；
 * - 放不下：扣除 "+" 与 "▾ +N" 收纳按钮后按 minTabPx 计算容量，取前 capacity 个；
 *   若当前激活页签落在 capacity 之后，与可见区末位（必为非激活）页签置换——
 *   激活项目页签 100% 留在主栏可见区；被换出的页签进入收纳区（保持 cluster 顺序）。
 * 返回：
 *   { visibleProjectTabs, overflowProjectTabs, addTab,
 *     overflowHasRunning, overflowHasPending, overflowHasNotification, cramped, loneActive, iconless }
 *   - overflow* 标志聚合收纳区的后台状态（运行 / 待确认 / 完成），供 "▾ +N" 亮静态圆点；
 *   - cramped：可见集合按最小宽度仍放不下（极窄窗口）→ 调用方让页签继续压缩，保证
 *     "+" / "▾" 不被裁掉；
 *   - loneActive：可见区只剩激活页签 → 调用方让它可完全收缩（见 isLoneActive）；
 *   - iconless：紧凑态下页签均宽不足 iconlessBelowPx → 页签退化为纯色块（图标不可收缩，
 *     会溢出压到按钮上）。
 * 不修改入参。
 */
export function partitionOverflowAgentTabs(
  agentTabs,
  containerWidthPx,
  {
    minTabPx = AGENT_TAB_PARTITION_PX.minTabPx,
    activeMinTabPx = AGENT_TAB_PARTITION_PX.activeMinTabPx,
    addBtnPx = AGENT_TAB_PARTITION_PX.addBtnPx,
    overflowBtnPx = AGENT_TAB_PARTITION_PX.overflowBtnPx,
    crampedAddBtnPx = AGENT_TAB_PARTITION_PX.crampedAddBtnPx,
    crampedOverflowBtnPx = AGENT_TAB_PARTITION_PX.crampedOverflowBtnPx,
    iconlessBelowPx = AGENT_TAB_PARTITION_PX.iconlessBelowPx,
  } = {},
) {
  const tabs = Array.isArray(agentTabs) ? agentTabs : []
  const px = { minTabPx, activeMinTabPx }
  const sizes = { addBtnPx, overflowBtnPx, crampedAddBtnPx, crampedOverflowBtnPx, iconlessBelowPx }
  const addTab = tabs.find(tab => tab?.kind === 'agent-add') || null
  const projectTabs = tabs.filter(isAgentProjectKind)
  const width = Number(containerWidthPx)
  if (!Number.isFinite(width) || width <= 0) {
    // 宽度未知（未挂载 / 隐藏态）：全部可见，不做任何压缩提示
    return partitionResult(projectTabs, [], addTab, Infinity, px, sizes)
  }
  if (projectTabs.length <= 1 || minVisibleWidthFor(projectTabs, px) + addBtnPx <= width) {
    return partitionResult(projectTabs, [], addTab, width, px, sizes)
  }

  const capacity = Math.min(
    projectTabs.length,
    Math.max(1, 1 + Math.floor(Math.max(0, width - addBtnPx - overflowBtnPx - activeMinTabPx) / minTabPx)),
  )
  const activeIndex = projectTabs.findIndex(tab => tab.active)
  const overflow = projectTabs.slice(capacity)
  if (!overflow.length) {
    return partitionResult(projectTabs, [], addTab, width, px, sizes)
  }
  if (activeIndex < capacity) {
    return partitionResult(projectTabs.slice(0, capacity), overflow, addTab, width, px, sizes)
  }
  // 激活页签在收纳区：与可见区末位页签置换（末位此时必为非激活）
  const activeTab = projectTabs[activeIndex]
  const displaced = projectTabs[capacity - 1]
  const visible = [...projectTabs.slice(0, capacity - 1), activeTab]
  // 被换出的页签按 cluster 顺序排在收纳区首位
  const hidden = [displaced, ...overflow.filter(tab => tab !== activeTab)]
  return partitionResult(visible, hidden, addTab, width, px, sizes)
}

/**
 * 项目页签右键菜单的可用态（纯函数，WorkbenchTabs 据此渲染菜单）：
 * - canCloseOthers：除当前页签外还有可收起的闲置项目（非运行中、非等待确认）；
 * - canCloseAll：存在任一可收起的闲置项目（含当前页签自身）；
 * - otherAgents：当前页签已锁定目录时可接手该目录的其他已注册智能体（adapter 的轻量清单）。
 * 闲置判定与 CodeHub closeIdleTabs 同口径：runningCount > 0 或 hasPendingTool 不算闲置。
 */
export function agentProjectContextMenuState(tab, { tabs = [], agents = [] } = {}) {
  if (!tab || tab.kind !== 'agent-project') {
    return { canCloseOthers: false, canCloseAll: false, otherAgents: [] }
  }
  const isIdle = candidate => Boolean(candidate)
    && candidate.kind === 'agent-project'
    && !candidate.running
    && !candidate.pending
  const others = (Array.isArray(tabs) ? tabs : []).filter(
    candidate => candidate?.kind === 'agent-project' && candidate.projectId !== tab.projectId,
  )
  const otherAgents = tab.cwd
    ? (Array.isArray(agents) ? agents : []).filter(
      agent => agent && agent.key && agent.key !== tab.agentType,
    )
    : []
  return {
    canCloseOthers: others.some(isIdle),
    canCloseAll: others.some(isIdle) || isIdle(tab),
    otherAgents,
  }
}

/**
 * splitter 拖动数学：返回拖动后的 primary 比例。
 * - 默认比例带 0.2–0.8 与每侧最小 minPx 共同钳制（兼容旧调用）；
 * - 专注分栏（唯一双栏模式）传入 minRatio 0.15 / maxRatio 0.75 且 minPx: 0，
 *   让 15%–75% 的显式区间在任意容器宽度生效；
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

const LAYOUT_MODE_IDS = new Set(Object.values(LAYOUT_MODES))

/**
 * 三态布局模式命令（右上角三键分段控件）：
 * - agent：仅左侧 Agent 整窗；始终可用；
 * - split：左 Agent + 右内容分栏；无 secondary 时自动打开文档主页到右侧；
 * - content：仅右侧内容整窗；无 secondary 时自动打开文档主页到右侧；
 * - 窄屏 parked 下 split 仍禁用（too-narrow）；同一状态重复点击为 no-op。
 */
export function setLayoutModeCommand({ store, layout, mode, narrowParked = false } = {}) {
  if (!store || !layout) return { status: 'rejected', reason: 'invalid-layout' }
  if (!LAYOUT_MODE_IDS.has(mode)) return { status: 'rejected', reason: 'invalid-mode' }
  if (mode === LAYOUT_MODES.SPLIT && narrowParked) return { status: 'rejected', reason: 'too-narrow' }
  if (typeof store.setLayoutMode !== 'function') return { status: 'rejected', reason: 'layout-mode-unsupported' }
  store.setLayoutMode(mode)
  return { status: 'selected', mode }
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
 * 窄屏 parked 下不再把 secondary item 搬入 primary（强不变式：左侧永远
 * 只有 Agent）；导航/侧栏入口命中内容时统一经三态命令进入分栏或内容全屏。
 * 保留函数作兼容查询：恒返回 null。
 */
export function resolveParkedPromotion() {
  return null
}

/**
 * 跨栏移动命令（v5 强不变式：左侧永远只有 Agent、内容统一在 secondary）：
 * - kind 'item'：内容 item 已在 secondary，跨栏移动一律拒绝
 * - kind 'agent-project'：cluster 映射 agent:codehub，agent 固定在 primary
 * - agent-placeholder / agent-add：不可拖，双保险拒绝
 * 保留命令/校验形状供 strip 拖拽协议与拒绝提示复用；layoutModel.moveItem
 * 同样为 no-op。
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
  // 强不变式：左侧永远只有 Agent，内容统一在右侧 → 跨组移动一律拒绝。
  if (itemId === AGENT_ITEM_ID) return { status: 'rejected', reason: 'agent-fixed-primary' }
  if (targetGroupId === PRIMARY_GROUP_ID) return { status: 'rejected', reason: 'content-fixed-secondary' }
  return { status: 'rejected', reason: 'pane-role-fixed' }
}

/**
 * 模块内“全屏模式 / 分页”按钮命令（文档/浏览器/对话工具栏共用）：
 * 内容 item 恒在 secondary；split ↔ content 之间切换布局模式（可持久化），
 * 触发前先把该 item 设为 secondary active。不再使用运行时最大化。
 */
export function splitItemCommand({ itemId, store, layout } = {}) {
  if (!itemId || !store || !layout) return { status: 'rejected', reason: 'invalid-item' }
  const normalized = normalizeLayout(layout)
  const source = normalized.groups.find(group => group.itemIds.includes(itemId))
  if (!source) return { status: 'rejected', reason: 'unknown-item' }
  if (source.id !== SECONDARY_GROUP_ID) return { status: 'rejected', reason: 'content-fixed-secondary' }
  const descriptor = descriptorForItem(itemId)
  if (!descriptor) return { status: 'rejected', reason: 'unknown-item' }
  store.open(itemId, descriptor, { target: 'active' })
  const snap = typeof store.getSnapshot === 'function' ? store.getSnapshot() : null
  const currentLayout = snap?.layout || layout
  const currentMode = currentLayout?.ui?.layoutMode || LAYOUT_MODES.SPLIT
  const nextMode = currentMode === LAYOUT_MODES.CONTENT ? LAYOUT_MODES.SPLIT : LAYOUT_MODES.CONTENT
  const result = setLayoutModeCommand({ store, layout: currentLayout, mode: nextMode })
  if (result.status !== 'selected') return result
  return { status: 'toggled', layoutMode: nextMode }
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
 * 侧栏/导航内容入口的统一手势（文档/浏览器/对话）：
 * - 内容 item 已是 secondary active → split ↔ content 切换（content 下再点回
 *   分栏；split/agent 下点击进入内容全屏）；
 * - 否则 reveal/open：未打开则 openItem beside 落 secondary（agent→split），
 *   已打开则激活为 secondary active（content 保持 content，split 保持 split，
 *   agent 进入 split）。
 */
export function toggleItemPagedCommand({ itemId, store, layout } = {}) {
  if (!itemId) return { status: 'rejected', reason: 'invalid-item' }
  const normalized = normalizeLayout(layout)
  const group = normalized.groups.find(candidate => candidate.itemIds.includes(itemId))
  const currentMode = normalized.ui.layoutMode
  if (group && group.id === SECONDARY_GROUP_ID && group.activeItemId === itemId) {
    const nextMode = currentMode === LAYOUT_MODES.CONTENT ? LAYOUT_MODES.SPLIT : LAYOUT_MODES.CONTENT
    const result = setLayoutModeCommand({ store, layout: normalized, mode: nextMode })
    if (result.status !== 'selected') return result
    return { status: 'toggled', layoutMode: nextMode }
  }
  const descriptor = descriptorForItem(itemId)
  if (!descriptor) return { status: 'rejected', reason: 'unknown-item' }
  const blockReason = openItemBlockReason(normalized, itemId, descriptor)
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
 * 落点命中 secondary item 时按三态 openItem 语义（content 保持 content）。
 * 强不变式下 parked 不再把内容搬入 primary。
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
