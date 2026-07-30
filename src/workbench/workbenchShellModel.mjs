/**
 * workbenchShellModel — WorkbenchShell 的纯逻辑层（设计 3.2 / 7.1）。
 *
 * Vue 组件（WorkbenchShell/Group/Tabs）保持薄模板：tab 投影、关闭命令
 * 分发、splitter 数学全部在此纯函数中，node 下可测。
 */

import {
  AGENT_ITEM_ID,
  capabilitiesForItem,
  parseDocumentItemId,
  typeForItem,
  CLOSE_KIND,
} from './workbenchRegistry.mjs'
import { PRIMARY_GROUP_ID, SECONDARY_GROUP_ID } from './layoutModel.mjs'
import { resolveDocumentViewerType } from '../components/mdViewer/viewerRegistry.mjs'

// 路由词汇唯一事实源在 navigationIntent（边界3 起；此处 re-export 兼容既有引用）
export { WORKBENCH_ROUTE_PATHS, isWorkbenchRoutePath } from './navigationIntent.mjs'

// ── 视图模式（双视图：同一布局的两种投影，分页只有一批）──
// project：agent 为主，文档/对话模块分页混排（主辅分区）；docs：全屏文档模式，
// strip 只投影文档域分页，agent/chat host v-show 隐藏保活（会话不断）。
// 模块级收敛（边界6a）：document:home 是完整文档模块（mdViewer 嵌入），
// 在 project 视图正常投影——边界5 的"主页仅 docs 落地页"已随文件级分页退役。
// 视图由路由派生（导航 intent 已按域映射路由），不落布局持久化。
export const VIEW_MODE = Object.freeze({ PROJECT: 'project', DOCS: 'docs' })

export function viewModeForRoutePath(path) {
  return path === '/main/mdViewer' ? VIEW_MODE.DOCS : VIEW_MODE.PROJECT
}

export function itemInView(itemId, viewMode) {
  if (viewMode !== VIEW_MODE.DOCS) return true
  const type = typeForItem(itemId)
  return type === 'document' || type === 'document-home'
}

export function filterTabsForView(tabs, viewMode) {
  // project 视图：全部分页混排原样（模块级，无过滤）
  if (viewMode !== VIEW_MODE.DOCS) return tabs
  const filtered = tabs.filter(tab => tab.type === 'document' || tab.type === 'document-home')
  // 文档模块固定 docs 视图首页（投影层排序，不改布局顺序；sort 稳定）
  const rank = tab => (tab.type === 'document-home' ? 0 : 1)
  return filtered.sort((a, b) => rank(a) - rank(b))
}

export function groupHasViewItems(group, viewMode) {
  if (!group) return false
  return group.itemIds.some(itemId => itemInView(itemId, viewMode))
}

/**
 * 视图内的有效 active tab：布局的 activeItemId 被视图过滤时（如 docs 视图
 * 下 active 是 agent），回落到该组第一个在视图内的 item。纯投影，不改布局。
 */
export function effectiveActiveItemId(group, viewMode) {
  if (!group) return null
  if (group.activeItemId && itemInView(group.activeItemId, viewMode)) return group.activeItemId
  return group.itemIds.find(itemId => itemInView(itemId, viewMode)) || null
}

/** document item 的显示名：resourceId 的 basename（兼容两种分隔符）。
 *  真实 itemId 的 resourceId 经 createDocumentItemId URL 编码，先解码再取 basename。 */
export function documentTitleFromItemId(itemId) {
  const resourceId = parseDocumentItemId(itemId)
  if (!resourceId) return ''
  let decoded = resourceId
  try { decoded = decodeURIComponent(resourceId) } catch (_) { /* 保留原样 */ }
  const segments = decoded.split(/[\\/]/)
  return segments[segments.length - 1] || decoded
}

/**
 * tab 标题：adapter 快照标题优先；document 用 basename；singleton 返回 ''
 * 由 Vue 层走 i18n（nav.agent / nav.chat / nav.documents）。
 */
export function titleForItem(itemId, adapterSnapshot) {
  const snapshotTitle = adapterSnapshot && typeof adapterSnapshot.title === 'string' ? adapterSnapshot.title : ''
  if (snapshotTitle) return snapshotTitle
  if (itemId === AGENT_ITEM_ID || typeForItem(itemId) === 'chat' || typeForItem(itemId) === 'document-home') return ''
  return documentTitleFromItemId(itemId)
}

/**
 * tab 类型图标（设计 3.2 strip 可辨识性）：document 按扩展名归并到
 * viewer 类型（markdown/code/html/pdf，不可预览回落 file），singleton
 * 用固定语义图标。返回 '' 表示无图标（agent slot 走 cluster 投影）。
 */
export function iconForItem(itemId) {
  const type = typeForItem(itemId)
  if (type === 'document') {
    const viewerType = resolveDocumentViewerType({ filePath: documentTitleFromItemId(itemId) })
    return viewerType === 'unsupported' ? 'file' : viewerType
  }
  if (type === 'chat') return 'chat'
  if (type === 'document-home') return 'docs'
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
    // document:* 的 adapter 按类型绑定：快照是数组，按 itemId 取条目投影标题/脏标
    const documentEntry = type === 'document' && Array.isArray(adapterSnapshots.document)
      ? adapterSnapshots.document.find(entry => entry && entry.itemId === itemId) || null
      : null
    tabs.push({
      key: itemId,
      kind: 'item',
      itemId,
      type,
      title: titleForItem(itemId, documentEntry || adapterSnapshots[itemId]),
      icon: iconForItem(itemId),
      dirty: Boolean(documentEntry?.dirty),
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
 * - 比例带 0.2–0.8 与每侧最小 minPx 共同钳制；
 * - 容器太窄（minPx 约束自相矛盾）时不改尺寸——窄屏 parked 折叠由 UI 层负责。
 */
export function splitterSizesAfterDrag(startPrimarySize, deltaPx, containerWidthPx, { minPx = 320 } = {}) {
  if (!Number.isFinite(startPrimarySize) || !Number.isFinite(deltaPx)) return startPrimarySize
  if (!Number.isFinite(containerWidthPx) || containerWidthPx <= 0) return startPrimarySize
  const minRatio = Math.max(0.2, minPx / containerWidthPx)
  const maxRatio = Math.min(0.8, 1 - minPx / containerWidthPx)
  if (minRatio > maxRatio) return startPrimarySize
  const size = startPrimarySize + deltaPx / containerWidthPx
  return Math.min(maxRatio, Math.max(minRatio, size))
}

/**
 * 关闭命令按 closeKind 分发（设计 3.2：Ctrl+W / tab 关闭按 tab kind 路由，
 * 不存在统一"删除 item"函数）：
 * - none：拒绝（agent:codehub 不提供关闭）
 * - hide：仅从布局移除引用（chat:simple / document:home），实例保留
 * - dirty：经 adapter 的 dirty guard，ready 后才从布局移除（document:*）
 */
export async function requestItemClose({ itemId, registry, store, reason } = {}) {
  const caps = capabilitiesForItem(itemId)
  if (!caps) return { status: 'rejected', reason: 'unknown-item' }
  if (!caps.canClose || caps.closeKind === CLOSE_KIND.NONE) return { status: 'rejected', reason: 'not-closable' }

  if (caps.closeKind === CLOSE_KIND.HIDE) {
    store.hide(itemId)
    return { status: 'closed' }
  }

  const adapter = registry?.resolveAdapter(itemId)
  if (!adapter) {
    // 残留 item（宿主域已退役，如边界6a 前的 document:*）：无 dirty 事实源
    // 可守，直接摘布局引用让用户能关掉占位 tab，而不是卡成关不掉的死 tab
    store.close(itemId)
    return { status: 'closed' }
  }
  const result = await adapter.requestClose(itemId, reason)
  if (result?.status === 'ready') {
    store.close(itemId)
    return { status: 'closed' }
  }
  return { status: 'cancelled' }
}

const AGENT_ITEM_DESCRIPTOR = Object.freeze({ type: 'agent', singleton: true })

/**
 * group 内容区 pointerdown → 激活该 group（设计 3.3 显式激活：点击即焦点
 * 归属）。复用 openItem 激活回声语义：已 active 时不 bump revision。
 * group 无 activeItemId（空 secondary fallback）时 no-op。
 * viewMode 下激活的是视图内有效 active tab——布局 active 被过滤（如 docs
 * 视图下是 agent）时不能把隐藏 item 激活成 active tab（否则可见 surface
 * 与布局 active 脱节）。
 */
export function activateGroupCommand({ store, layout, groupId, viewMode = VIEW_MODE.PROJECT } = {}) {
  if (!store || !layout || !groupId) return { status: 'rejected', reason: 'invalid-group' }
  if (layout.activeGroupId === groupId) return { status: 'already-active' }
  const group = layout.groups?.find(candidate => candidate.id === groupId)
  const itemId = effectiveActiveItemId(group, viewMode)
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
 * 即分屏）；已在 secondary → 移回 primary（腾空 secondary 自动 merge）。
 * 不变式（primary 不搬空等）由 moveTabCommand 前置校验兜底。
 */
export function splitItemCommand({ itemId, store, layout } = {}) {
  if (!itemId || !store || !layout) return { status: 'rejected', reason: 'invalid-item' }
  const source = layout.groups?.find(group => group.itemIds.includes(itemId))
  if (!source) return { status: 'rejected', reason: 'unknown-item' }
  const targetGroupId = source.id === PRIMARY_GROUP_ID ? SECONDARY_GROUP_ID : PRIMARY_GROUP_ID
  return moveTabCommand({ tab: { kind: 'item', itemId }, targetGroupId, store, layout })
}

/**
 * tab 关闭命令按 kind 分发：
 * - agent-project：委托 adapter.closeProject（CodeHub 仍是项目 tab 事实源）
 * - agent-placeholder / agent-add：不可关闭
 * - item：走 requestItemClose 的 closeKind 三分发
 */
export async function closeTabCommand({ tab, registry, store, adapter, reason } = {}) {
  if (!tab) return { status: 'rejected', reason: 'invalid-tab' }
  if (tab.kind === 'agent-project') {
    if (!adapter || typeof adapter.closeProject !== 'function') return { status: 'adapter-missing' }
    const closed = await adapter.closeProject(tab.projectId)
    return closed ? { status: 'closed' } : { status: 'cancelled' }
  }
  if (tab.kind === 'agent-placeholder' || tab.kind === 'agent-add') {
    return { status: 'rejected', reason: 'not-closable' }
  }
  return requestItemClose({ itemId: tab.itemId, registry, store, reason })
}

/**
 * Ctrl+W 按当前组合 tab kind 路由（设计 729）：active group 的 active tab
 * - agent slot：当前 tab = CodeHub active project → adapter.closeProject；
 *   空 cluster（占位 tab）不可关闭
 * - 其余 item：复用 closeTabCommand 的 closeKind 三分发（document dirty
 *   guard / chat·document-home hide）
 * activeGroupId 指向不存在的 group 或 parked group 时先 normalize 到
 * primary（设计 729：焦点位于 parked/不存在 group 不得作用于隐藏 surface）。
 * viewMode 下作用于视图内有效 active tab——布局 active 被过滤时（docs
 * 视图下是 agent）不得关掉看不见的 tab。
 */
export async function closeActiveTabCommand({ layout, registry, store, adapter, parkedGroupId = null, viewMode = VIEW_MODE.PROJECT, reason = 'shortcut-close' } = {}) {
  if (!layout || !store || !registry) return { status: 'rejected', reason: 'invalid-layout' }
  let groupId = layout.activeGroupId
  if (groupId === parkedGroupId || !layout.groups?.some(group => group.id === groupId)) {
    groupId = PRIMARY_GROUP_ID
  }
  const group = layout.groups?.find(candidate => candidate.id === groupId)
  const itemId = effectiveActiveItemId(group, viewMode)
  if (!itemId) return { status: 'rejected', reason: 'no-active-tab' }

  if (itemId === AGENT_ITEM_ID) {
    const activeProjectId = adapter?.getSnapshot?.()?.activeProjectId
    if (!activeProjectId) return { status: 'rejected', reason: 'not-closable' }
    return closeTabCommand({
      tab: { kind: 'agent-project', itemId: AGENT_ITEM_ID, projectId: activeProjectId },
      registry,
      store,
      adapter,
      reason,
    })
  }
  return closeTabCommand({ tab: { kind: 'item', itemId }, registry, store, reason })
}
