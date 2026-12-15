'use strict'

// WorkBuddy 注册项（CLI 型，stream-json；内部标识 codebuddy——官方 CLI 仍叫 codebuddy）。
// 通道组沿用既有字面量表：CODEBUDDY_CHANNELS 保留为兼容别名（缺口 N5 注记）。
const { CODEBUDDY_CHANNELS } = require('../../shared/ipcChannels')
const { registerProvider } = require('./registry')

module.exports = registerProvider({
  id: 'codebuddy',
  rendererKey: 'codeBuddy',
  displayName: 'WorkBuddy',
  aliases: ['codebuddy', 'code-buddy', 'cbc'],
  runtime: { confName: 'mindcraft-codebuddy', executablePathKey: 'codebuddyExecutablePath' },
  // 与 codebuddy/environment.js 交给 createCliEnvironment 的参数一致。
  environment: {
    candidateNames: {
      win32: ['codebuddy.cmd', 'codebuddy.exe', 'codebuddy.bat', 'cbc.cmd', 'cbc.exe', 'cbc.bat'],
      posix: ['codebuddy', 'cbc'],
    },
  },
  channels: CODEBUDDY_CHANNELS,
  // providerStorage shape（M3）：DAO 行 ↔ legacy provider 对象。
  storage: {
    shape: {
      daoToLegacy: (row, base) => ({
        ...base,
        model: row.config?.model || '',
        permissionMode: row.config?.permissionMode || 'readonly',
        website: row.metadata?.website || '',
        note: row.metadata?.note || '',
      }),
      legacyToDao: (legacyProvider) => {
        const { normalizeCodebuddyProviderStorageShape } = require('../db/providerStorage/codebuddyShape')
        const { config, metadata } = normalizeCodebuddyProviderStorageShape({
          config: {
            key: legacyProvider.key || '',
            url: legacyProvider.url || '',
            model: legacyProvider.model || '',
            permissionMode: legacyProvider.permissionMode,
          },
          metadata: {},
          provider: legacyProvider,
        })
        return { name: legacyProvider.name, config, metadata }
      },
    },
  },
  setupHandlers: ({ getParentWindow }) => require('../codebuddyAgent').setupCodebuddyCliHandlers({ getParentWindow }),
  resetRuntime: (reason) => require('../codebuddyAgent').resetCodebuddyRuntime(reason),
})
