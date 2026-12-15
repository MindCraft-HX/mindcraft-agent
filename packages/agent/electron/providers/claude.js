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
  // providerStorage shape（M3）：DAO 行 ↔ legacy provider 对象。
  storage: {
    shape: {
      daoToLegacy: (row, base) => {
        const { normalizeClaudeTierData } = require('../db/providerStorage/claudeShape')
        const env = row.config && typeof row.config.env === 'object' ? row.config.env : {}
        const tierData = normalizeClaudeTierData(row.config || {}, row.metadata || {})
        return {
          ...base,
          key: base.key || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || '',
          url: base.url || env.ANTHROPIC_BASE_URL || '',
          config: row.config || { env: {} },
          website: row.metadata?.website || '',
          note: row.metadata?.note || '',
          language: row.metadata?.appLanguage || 'zh-CN',
          permissionPolicy: row.metadata?.permissionPolicy || 'ask',
          effortLevel: row.config?.effortLevel !== undefined ? row.config.effortLevel : 'medium',
          tierModels: tierData.tierModels,
          selectedTier: tierData.selectedTier,
        }
      },
      legacyToDao: (legacyProvider) => {
        const { normalizeClaudeProviderStorageShape } = require('../db/providerStorage/claudeShape')
        const { config, metadata } = normalizeClaudeProviderStorageShape({
          config: legacyProvider.config || {}, metadata: {}, provider: legacyProvider,
        })
        return { name: legacyProvider.name, config, metadata }
      },
    },
  },
  setupHandlers: ({ onWorkspaceOpened }) => require('../claudeAgent').setupClaudeHandlers({ onWorkspaceOpened }),
  resetRuntime: (reason) => require('../claudeAgent').resetClaudeRuntime(reason),
})
