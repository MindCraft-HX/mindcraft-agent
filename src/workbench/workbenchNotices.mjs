/**
 * workbenchNotices — Workbench 上限提示的注入点（设计 290/905：达到
 * 20/16 上限必须明确提示用户关闭已有 item，不做静默拒绝）。
 *
 * 纯分发：WorkbenchShell 挂载时注册 ElMessage 实现（i18n 文案在 shell 侧），
 * 导航 adapter / 文档运行时等打开路径在 openItemBlockReason 阻断时调用
 * notifyWorkbenchLimit。未注册（测试/装配顺序）时降级 console.warn，
 * 绝不静默吞掉。
 */

let notifier = null

export function setWorkbenchNotifier(fn) {
  notifier = typeof fn === 'function' ? fn : null
}

export function notifyWorkbenchLimit(reason) {
  if (notifier) {
    notifier(reason)
    return
  }
  console.warn(`[workbench] open blocked: ${reason}`)
}
