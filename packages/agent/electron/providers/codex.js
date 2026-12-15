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
  // 会话 chatKey 前缀（H14）。
  sessionKeyPrefix: 'codex-session-',
  // 编排（H7，指南 4.5）。运行时 dep 仍由 codexAgent 在 setup 时经 registerOrchestratorProvider 注入。
  orchestration: {
    legacyFallback: true,
    fallbackScope: 'legacy',
    createPrefix: 'session-orch-cdx-',
    startupWindowMs: 3000,
    launchResult: 'ok',          // handleCodexAgentQuery resolve({ ok, error })
    supportsInterrupt: false,
    interruptUnsupportedReason: 'exec 单轮串行，注入消息会被 CLI 丢弃',
    label: 'CodeX 会话',
    displayName: 'CodeX',
  },
  // 会话库（sessionRegistry）差异：runtime 只记 model / reasoningEffort；空本地草稿不入库。
  sessionRegistry: {
    normalizeRuntime: (chat, { normalizeString }) => ({
      model: normalizeString(chat.model),
      effort: null,
      reasoningEffort: normalizeString(chat.reasoningEffort),
    }),
    shouldPersistPanelChat: (chat) => require('../../src/components/agentCommon/utils/codexEmptyDraft.cjs')
      .isMeaningfulCodexLocalDraft(chat, chat.messages),
  },
  // 会话控制台统一索引（H12）：panel-state 文件位置取 codexPanelStatePaths（profile 作用域，不读 ~/.codex）。
  sessionIndex: {
    panelStateFile: (userDataDir) => require('../codexPanelStatePaths')
      .getCodexPanelStatePaths(userDataDir ? { userDataDir } : undefined).primary,
  },
  // token 用量归一（H19）：cached_input_tokens 是 input_tokens 的子集（cache read）。
  usage: {
    normalize: (usage, { toSafeInt }) => {
      if (!usage || typeof usage !== 'object') {
        return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }
      }
      const rawInput = toSafeInt(usage.input_tokens)
      let cacheRead = toSafeInt(usage.cache_read_input_tokens)
      if (!cacheRead) cacheRead = toSafeInt(usage.cached_input_tokens)
      if (!cacheRead) cacheRead = toSafeInt(usage.input_tokens_details?.cached_tokens)
      const cacheCreation = toSafeInt(usage.cache_creation_input_tokens)
      return {
        inputTokens: Math.max(0, rawInput - cacheRead) + cacheCreation,
        outputTokens: toSafeInt(usage.output_tokens),
        cacheReadTokens: cacheRead,
        cacheCreationTokens: cacheCreation,
      }
    },
  },
  // 标题提取（H15）。
  title: {
    extractTextFromRow: (row) => {
      if (row.type === 'event_msg' && row.payload?.type === 'agent_message') {
        return String(row.payload.message || '')
      }
      if (row.type === 'response_item' && row.payload?.type === 'message' && row.payload.role === 'assistant') {
        const content = Array.isArray(row.payload.content) ? row.payload.content : []
        return content.map((item) => (item && typeof item.text === 'string') ? item.text : '').join('\n')
      }
      return ''
    },
  },
  setupHandlers: ({ onWorkspaceOpened }) => require('../codexAgent').setupCodexCliHandlers({ onWorkspaceOpened }),
  resetRuntime: (reason) => require('../codexAgent').resetCodexRuntime(reason),
})
