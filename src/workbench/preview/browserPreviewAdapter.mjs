/**
 * browserPreviewAdapter（计划 5.3）——web:preview 模块的 adapter port。
 *
 * 与 document adapter 同一契约（registry.validateAdapterPort）：
 * getSnapshot/subscribe/activate/deactivate/requestClose。
 *
 * activate({ url })：P8（消息内 URL"在浏览器中打开"）与侧栏入口共用——
 * 带 URL 交给 controller.openUrl（新建/聚焦预览标签并导航）；无 URL
 * （P4 空白起始页）只聚焦地址栏，不建原生 view。
 *
 * requestClose：closeKind:HIDE（实例驻留 parking anchor），直接放行。
 * 本模块不依赖 Vue，controller 由组合根注入。
 */

export function createBrowserPreviewAdapter({ controller } = {}) {
  if (!controller || typeof controller.openUrl !== 'function') {
    throw new Error('browser preview adapter requires a controller with openUrl')
  }

  const listeners = new Set()

  function getSnapshot() {
    const active = controller.activeTab?.value || null
    return {
      url: active?.url || null,
      title: active?.title || '',
      tabCount: controller.tabCount?.value || 0,
    }
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  // 快照变化的唯一通知点：controller 每次修改 tabs/active 后广播（subscribeChange
  // 在 adapter 创建时接线；controller 卸载时自动退订）。
  function emitChange() {
    const snapshot = getSnapshot()
    for (const listener of listeners) listener(snapshot)
  }
  const unsubscribeChange = controller.subscribeChange?.(emitChange)

  async function activate(context = {}) {
    if (context.url) {
      await controller.openUrl(context.url)
    } else {
      controller.focusBlankStart?.()
    }
    return { accepted: true }
  }

  function deactivate() {
    return { status: 'ok' }
  }

  function requestClose() {
    // closeKind:HIDE——模块实例驻留 parking anchor，隐藏即关闭
    return Promise.resolve({ status: 'ok', closeKind: 'hide' })
  }

  return {
    getSnapshot,
    subscribe,
    activate,
    deactivate,
    requestClose,
    // 组合根（surface 组件）解绑 adapter 时一并释放 controller 变更订阅
    dispose() {
      unsubscribeChange?.()
    },
  }
}
