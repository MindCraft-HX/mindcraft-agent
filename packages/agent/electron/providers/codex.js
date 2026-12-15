'use strict'

// CodeX 注册项（CLI 型，stream-json）。
// 通道组沿用既有字面量表：不改名，CODEX_CHANNELS 保留为兼容别名（缺口 N5 注记）。
const { CODEX_CHANNELS } = require('../../shared/ipcChannels')
const { registerProvider } = require('./registry')

module.exports = registerProvider({
  id: 'codex',
  rendererKey: 'codex',
  displayName: 'CodeX',
  aliases: ['codex', 'codexcode', 'code-x'],
  runtime: { confName: 'mindcraft-codex', executablePathKey: 'codexExecutablePath' },
  // 与 codex/environment.js 的探测参数一致（候选名顺序即探测顺序）。
  environment: {
    candidateNames: { win32: ['codex.cmd', 'codex.exe', 'codex.bat'], posix: ['codex'] },
  },
  channels: CODEX_CHANNELS,
  setupHandlers: ({ onWorkspaceOpened }) => require('../codexAgent').setupCodexCliHandlers({ onWorkspaceOpened }),
  resetRuntime: (reason) => require('../codexAgent').resetCodexRuntime(reason),
})
