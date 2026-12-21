'use strict'

const CLAUDE_PERMISSION_MODES = Object.freeze({
  auto: 'auto',
  edit_automatically: 'acceptEdits',
  ask_before_edits: 'default',
  plan_mode: 'plan',
})
const CLAUDE_RUN_MODES = new Set(Object.keys(CLAUDE_PERMISSION_MODES))

function normalizeClaudeRunMode(runMode) {
  return CLAUDE_RUN_MODES.has(runMode) ? runMode : 'auto'
}

function resolveClaudePermissionMode(runMode) {
  return CLAUDE_PERMISSION_MODES[normalizeClaudeRunMode(runMode)]
}

module.exports = {
  normalizeClaudeRunMode,
  resolveClaudePermissionMode,
}
