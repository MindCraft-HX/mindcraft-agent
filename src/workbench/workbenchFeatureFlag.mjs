/**
 * Workbench UI feature flag（设计 10.0：flag 只用于迁移/回滚，必须登记
 * owner/默认值/启用条件/回滚行为/删除阶段，禁止散落 localStorage，不能
 * 成为永久分叉实现）。
 *
 * 本 flag 是 Workbench 正式 UI（WorkbenchShell）的唯一开关：关闭时
 * Main.vue 维持旧路由整页 UI（phase-gate 锁定的稳定行为），开启时挂
 * WorkbenchShell。Phase 3 验收（单层组合 tab + 真实内容接线 + 旧写路径
 * 删除）后移除 flag 与旧分支。
 */

export const WORKBENCH_UI_FLAG = Object.freeze({
  key: 'workbench.ui.enabled',
  owner: 'feature/workbench 分支（Phase 3 迁移期）',
  defaultValue: false,
  source: 'build-time env：VITE_WORKBENCH_UI === "1"',
  enableCondition: '开发/验收 WorkbenchShell 骨架与真实内容接线时显式开启',
  rollback: '关闭 flag 即回退旧路由整页 UI；布局持久化保持 versioned descriptor，旧 UI 不读取、不受影响',
  deleteAfter: 'Phase 3 验收完成（单层 tab、真实内容接线、openDocTabs 旧写路径删除）后移除 flag 与旧路由分支',
})

/** 纯解析：只认显式字符串 "1"，其余（含 undefined/"true"/"0"/数字 1）一律默认关闭。 */
export function resolveWorkbenchUiEnabled(env) {
  return env?.VITE_WORKBENCH_UI === '1'
}

/** 生产读取：vite 注入 import.meta.env；node/测试环境无 env 时安全为 false。 */
export function isWorkbenchUiEnabled() {
  try {
    return resolveWorkbenchUiEnabled(import.meta.env)
  } catch (_) {
    return false
  }
}
