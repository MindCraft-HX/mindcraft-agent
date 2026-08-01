/**
 * Workbench UI feature flag（设计 10.0：flag 只用于迁移/回滚，必须登记
 * owner/默认值/启用条件/回滚行为/删除阶段，禁止散落 localStorage，不能
 * 成为永久分叉实现）。
 *
 * 本 flag 是 Workbench 正式 UI（WorkbenchShell）的唯一开关：关闭时
 * Main.vue 维持旧路由整页 UI（phase-gate 锁定的稳定行为），开启时挂
 * WorkbenchShell。Phase 3 验收（单层组合 tab + 真实内容接线 + 旧写路径
 * 删除）后移除 flag 与旧分支。
 *
 * 边界15（验收发货）：默认翻转为开启——打包/开发不再需要任何环境变量；
 * 仅显式 VITE_WORKBENCH_UI=0 回退旧 UI（逃生舱，随 flag 移除一并删除）。
 */

export const WORKBENCH_UI_FLAG = Object.freeze({
  key: 'workbench.ui.enabled',
  owner: 'feature/workbench 分支（Phase 3 迁移期）',
  defaultValue: true,
  source: 'build-time env：VITE_WORKBENCH_UI === "0" 显式关闭，其余（含未设置）默认开启（边界15 翻转）',
  enableCondition: '边界15 起默认开启；仅回归旧 UI 时显式 VITE_WORKBENCH_UI=0',
  rollback: '显式 =0 即回退旧路由整页 UI；布局持久化保持 versioned descriptor，旧 UI 不读取、不受影响',
  deleteAfter: 'Phase 3 验收完成（单层 tab、真实内容接线、openDocTabs 旧写路径删除）后移除 flag 与旧路由分支',
})

/** 纯解析：只认显式字符串 "0" 关闭，其余（含 undefined/"1"/"true"/数字）一律默认开启（边界15）。 */
export function resolveWorkbenchUiEnabled(env) {
  return env?.VITE_WORKBENCH_UI !== '0'
}

/** 生产读取：vite 注入 import.meta.env；node/测试环境无 env 时同为默认开启。 */
export function isWorkbenchUiEnabled() {
  try {
    return resolveWorkbenchUiEnabled(import.meta.env)
  } catch (_) {
    return true
  }
}
