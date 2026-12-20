export const DEFAULT_SURFACE_STATE = Object.freeze({
  visible: true,
  active: true,
  groupId: 'route',
})

export function normalizeSurfaceState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...DEFAULT_SURFACE_STATE }
  const visible = value.visible !== false
  const state = {
    visible,
    active: visible && value.active !== false,
    groupId: typeof value.groupId === 'string' && value.groupId ? value.groupId : DEFAULT_SURFACE_STATE.groupId,
  }
  // 专注分栏（内容优先）/ 单屏 UI 提示：host 下发，provider 只看不含 host 状态。
  if (value.focusSplit === true) state.focusSplit = true
  if (value.singlePane === true) state.singlePane = true
  if (value.sidebarMode === 'auto' || value.sidebarMode === 'collapsed' || value.sidebarMode === 'expanded') {
    state.sidebarMode = value.sidebarMode
  }
  return state
}
