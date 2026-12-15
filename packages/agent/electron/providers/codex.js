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
  // providerStorage shape（M3）：DAO 行 ↔ legacy provider 对象。
  storage: {
    shape: {
      daoToLegacy: (row, base) => {
        const { normalizeCodexContextWindow } = require('../codex/configManager')
        return {
          ...base,
          model: row.config?.model || '',
          reasoningEffort: row.config?.reasoningEffort || '',
          contextWindow: normalizeCodexContextWindow(row.config?.contextWindow),
          apiFormat: row.config?.apiFormat || 'responses',
          authJson: row.config?.authJson || { OPENAI_API_KEY: row.config?.key || '' },
          tomlText: row.config?.tomlText || '',
          alternativeModels: Array.isArray(row.config?.alternativeModels) ? row.config.alternativeModels : [],
        }
      },
      legacyToDao: (legacyProvider) => {
        const { normalizeCodexContextWindow } = require('../codex/configManager')
        return {
          name: legacyProvider.name,
          config: {
            key: legacyProvider.key || '',
            url: legacyProvider.url || '',
            model: legacyProvider.model || '',
            reasoningEffort: legacyProvider.reasoningEffort || '',
            contextWindow: normalizeCodexContextWindow(legacyProvider.contextWindow),
            apiFormat: legacyProvider.apiFormat || 'responses',
            authJson: legacyProvider.authJson || {},
            tomlText: legacyProvider.tomlText || '',
            alternativeModels: Array.isArray(legacyProvider.alternativeModels) ? legacyProvider.alternativeModels : [],
          },
          metadata: {},
        }
      },
    },
  },
  setupHandlers: ({ onWorkspaceOpened }) => require('../codexAgent').setupCodexCliHandlers({ onWorkspaceOpened }),
  resetRuntime: (reason) => require('../codexAgent').resetCodexRuntime(reason),
})
