'use strict'

// Claude Code 注册项（SDK 型）。
// 通道组沿用既有字面量表：不改名，CLAUDE_CHANNELS 保留为兼容别名（缺口 N5 注记）。
const { CLAUDE_CHANNELS } = require('../../shared/ipcChannels')
const { registerProvider } = require('./registry')

module.exports = registerProvider({
  id: 'claude',
  rendererKey: 'claudeCode',
  displayName: 'Claude',
  aliases: ['claude', 'claudecode', 'claude-code'],
  // SDK 型：环境检测是自有实现（claude/environment.js findSystemClaude），不走 CLI 候选名探测。
  runtime: { executablePathKey: 'claudeExecutablePath' },
  channels: CLAUDE_CHANNELS,
  setupHandlers: ({ onWorkspaceOpened }) => require('../claudeAgent').setupClaudeHandlers({ onWorkspaceOpened }),
  resetRuntime: (reason) => require('../claudeAgent').resetClaudeRuntime(reason),
})
