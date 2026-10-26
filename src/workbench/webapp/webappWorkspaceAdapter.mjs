/**
 * webappWorkspaceAdapter —— webapp:<workspaceId> 工作区实例的 adapter port。
 *
 * 与 browserPreviewAdapter 同一契约（registry.validateAdapterPort）：
 * getSnapshot/subscribe/activate/deactivate/requestClose。区别在于绑定
 * 键：webapp 是多实例 item，按 itemId（= workspaceKey）逐实例绑定，
 * 而不是 singleton 固定键。
 *
 * activate(context)：V1 支持 { mode }（外部意图直达某舞台模式，如
 * 导航"打开报告"）与 { focusEvidenceId }（外部证据定位）；无上下文
 * 只接受激活（幂等）。本模块不依赖 Vue，controller 由组合根注入。
 *
 * requestClose：closeKind:REMOVE——受管应用实例从布局移除即关闭
 * （V1 舞台数据为虚拟数据集，可随时重建；真实会话/任务持久化在
 * Phase 4 引入后再升级为需确认的关闭）。
 */

export function createWebappWorkspaceAdapter({ controller } = {}) {
  if (!controller || typeof controller.setMode !== 'function' || typeof controller.focusEvidence !== 'function') {
    throw new Error('webapp workspace adapter requires a controller with setMode/focusEvidence')
  }

  const listeners = new Set()

  function getSnapshot() {
    const state = controller.state?.value || null
    return {
      workspaceId: state?.workspaceId || '',
      // tab strip 标题经 titleForItem 的快照 title 字段（与 preview adapter 同口径）
      title: state?.displayName || '',
      displayName: state?.displayName || '',
      mode: state?.mode || 'work',
      activeTaskId: state?.activeTaskId || '',
      taskStatus: controller.taskStatus?.value || 'none',
      taskCount: state?.tasks?.length || 0,
    }
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  function emitChange() {
    const snapshot = getSnapshot()
    for (const listener of listeners) listener(snapshot)
  }
  const unsubscribeChange = controller.subscribeChange?.(emitChange)

  function activate(context = {}) {
    if (context.mode) controller.setMode(context.mode)
    if (context.focusEvidenceId) controller.focusEvidence(context.focusEvidenceId)
    return Promise.resolve({ accepted: true })
  }

  function deactivate() {
    return { status: 'ok' }
  }

  function requestClose() {
    // closeKind:REMOVE——布局移除即关闭，实例数据随 item 释放
    return Promise.resolve({ status: 'ok', closeKind: 'remove' })
  }

  return {
    getSnapshot,
    subscribe,
    activate,
    deactivate,
    requestClose,
    dispose() {
      unsubscribeChange?.()
    },
  }
}
