'use strict'

// MindCraft 的 Claude 三档运行模式：
// - `edit_automatically`（UI 语义 auto = 自动模式）：采用“SDK acceptEdits + 宿主 canUseTool 自动放行”。
//   Claude CLI 2.1.306 的原生 `permissionMode: 'auto'` 依赖官方一等模型分类器，在第三方模型/自定义
//   Base URL（触发 unrecognized_model）下启动即被 CLI 降级回 default，运行时 setPermissionMode('auto')
//   还会报错拒绝；也不能用 bypassPermissions（会绕过 canUseTool，导致 AskUserQuestion、ExitPlanMode 与
//   渠道 read_only 策略失效）。
// - `ask_before_edits`（UI 语义 ask = 编辑前询问）：SDK `default`，编辑、终端与 MCP 均按策略走审批。
// - `plan_mode`（UI 语义 plan = 计划模式）：SDK `plan`。
const CLAUDE_PERMISSION_MODES = Object.freeze({
  edit_automatically: 'acceptEdits',
  ask_before_edits: 'default',
  plan_mode: 'plan',
})
const CLAUDE_RUN_MODES = new Set(Object.keys(CLAUDE_PERMISSION_MODES))

function normalizeClaudeRunMode(runMode) {
  if (runMode === 'auto') return 'edit_automatically'
  if (runMode === 'plan') return 'plan_mode'
  return CLAUDE_RUN_MODES.has(runMode) ? runMode : 'edit_automatically'
}

function resolveClaudePermissionMode(runMode, options = {}) {
  const normalized = normalizeClaudeRunMode(runMode)
  if (options?.permissionPolicy === 'read_only' && normalized !== 'plan_mode') {
    return 'default'
  }
  return CLAUDE_PERMISSION_MODES[normalized]
}

module.exports = {
  normalizeClaudeRunMode,
  resolveClaudePermissionMode,
}
