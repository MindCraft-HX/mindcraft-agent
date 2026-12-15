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
  // 会话 chatKey 前缀（H14：sessionRegistry 建键；编排器按前缀推断 provider）。
  sessionKeyPrefix: 'session-',
  // 会话控制台统一索引（H12）：只声明 panel-state 文件位置，读取与 tab 提取是平台共享逻辑。
  sessionIndex: {
    panelStateFile: (userDataDir) => {
      const path = require('path')
      const { app } = require('electron')
      return path.join(userDataDir || app.getPath('userData'), 'claude-panel-state.json')
    },
  },
  // token 用量归一（H19）：原始 usage → UI 语义，原始字段只在本注册项解释。
  usage: {
    normalize: (usage, { model }) => require('../../src/components/claudeCode/utils/normalizeClaudeUsage.cjs')
      .normalizeClaudeUsage(usage, model),
    isNativeModel: (model) => require('../../src/components/claudeCode/utils/normalizeClaudeUsage.cjs')
      .isNativeClaudeModel(model),
  },
  // 标题提取（H15）：transcript 行 → assistant 文本，供编排完成推送取最后一条回复摘要。
  title: {
    extractTextFromRow: (row) => {
      if (row.type !== 'assistant' || !row.message) return ''
      const content = Array.isArray(row.message.content) ? row.message.content : []
      return content.filter((item) => item && item.type === 'text' && typeof item.text === 'string')
        .map((item) => item.text).join('\n')
    },
  },
  setupHandlers: ({ onWorkspaceOpened }) => require('../claudeAgent').setupClaudeHandlers({ onWorkspaceOpened }),
  resetRuntime: (reason) => require('../claudeAgent').resetClaudeRuntime(reason),
})
