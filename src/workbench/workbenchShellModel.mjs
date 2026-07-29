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

/** 旧公开路由三元组：Workbench 正式 UI 的宿主路由（设计 4.4）。 */
export const WORKBENCH_ROUTE_PATHS = Object.freeze(['/main/codeHub', '/main/mdViewer', '/main/chat'])

export function isWorkbenchRoutePath(path) {
  return WORKBENCH_ROUTE_PATHS.includes(path)
}

/** document item 的显示名：resourceId 的 basename（兼容两种分隔符）。 */
export function documentTitleFromItemId(itemId) {
  const resourceId = parseDocumentItemId(itemId)
  if (!resourceId) return ''
  const segments = resourceId.split(/[\\/]/)
  return segments[segments.length - 1] || resourceId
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
 * group 的 tab strip 投影：只含轻量视图字段，不读业务正文/messages。
 * adapterSnapshots: { [itemId]: snapshot }（可选，未绑定时退化为 id 投影）。
 */
export function projectGroupTabs(layout, groupId, { adapterSnapshots = {} } = {}) {
  const group = layout?.groups?.find(candidate => candidate.id === groupId)
  if (!group) return []
  return group.itemIds.map(itemId => {
    const caps = capabilitiesForItem(itemId)
    return {
      itemId,
      type: typeForItem(itemId),
      title: titleForItem(itemId, adapterSnapshots[itemId]),
      closable: Boolean(caps?.canClose),
      closeKind: caps?.closeKind || CLOSE_KIND.NONE,
      active: group.activeItemId === itemId,
    }
  })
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
  if (!adapter) return { status: 'adapter-missing' }
  const result = await adapter.requestClose(itemId, reason)
  if (result?.status === 'ready') {
    store.close(itemId)
    return { status: 'closed' }
  }
  return { status: 'cancelled' }
}
