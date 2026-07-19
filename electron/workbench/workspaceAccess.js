'use strict'

/**
 * workspace registry 的 main 进程唯一入口（单例持有者）。
 *
 * 设计约束（docs/workbench-split-and-terminal.md）：workspaceKey → cwd 的
 * 授权表只存在于 main；renderer 自报的 cwd/workspaceKey 只有在项目被打开
 * 过（注册过）才视为已授权。注册只来自可信流程：
 * - select-directory：原生目录选择对话框（用户手势，main 侧）；
 * - agent 项目扫描通道（SCANNER_PROJECTS_SESSIONS / SCAN_CLI_SESSIONS /
 *   LIST_SESSIONS_BY_CWD）：项目激活时由 main 记录。
 *
 * 消费方（git workspace 通道、Phase 4 terminal broker）经
 * isWorkspaceAuthorizedCwd 判定，不直接持有 registry 实例。
 * packages/agent 不 import 本模块——经 registerAgentIPCs 注入回调接线。
 */

const { createWorkspaceRegistry } = require('./workspaceRegistry')
const { workspaceKeyFromCwd } = require('./workspaceKey.cjs')

let registry = null

function initWorkspaceAccess(options = {}) {
  registry = createWorkspaceRegistry(options)
  return registry
}

function getWorkspaceRegistry() {
  return registry
}

/**
 * 项目打开时登记授权（upsert，LRU 有界）。cwd 非法时静默忽略。
 * @returns 注册后的 entry；未初始化或 cwd 非法时为 null
 */
function registerOpenedWorkspace({ cwd, label = '', source = 'unknown' } = {}) {
  if (!registry) return null
  return registry.registerWorkspace({ cwd, label, source })
}

/** renderer 自报的 cwd 是否属于已打开（已授权）项目。 */
function isWorkspaceAuthorizedCwd(cwd) {
  if (!registry) return false
  const workspaceKey = workspaceKeyFromCwd(cwd)
  return workspaceKey ? registry.isAuthorized(workspaceKey) : false
}

module.exports = {
  initWorkspaceAccess,
  getWorkspaceRegistry,
  registerOpenedWorkspace,
  isWorkspaceAuthorizedCwd,
}
