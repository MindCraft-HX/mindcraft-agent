'use strict'

// Claude Code 注册项（SDK 型）。
// 通道组沿用既有字面量表：不改名，CLAUDE_CHANNELS 保留为兼容别名（缺口 N5 注记）。
const { CLAUDE_CHANNELS } = require('../../shared/ipcChannels')
const { registerProvider } = require('./registry')

function buildClaudeSettingsConfig(provider, { includeSecrets }) {
  const {
    CLAUDE_TIER_KEYS,
    CLAUDE_TIER_ENV_KEYS,
    MINDCRAFT_APP_LOCALES,
    normalizeClaudeTierData,
  } = require('../db/providerStorage/claudeShape')
  const existingConfig = provider.config || {}
  const existingEnv = existingConfig.env || {}
  const apiKey = includeSecrets ? (provider.key || '') : ''
  const baseUrl = provider.url || ''
  const tierData = normalizeClaudeTierData(existingConfig, {
    tierModels: provider.tierModels,
    selectedTier: provider.selectedTier,
    model: provider.model,
    models: provider.models,
  })
  const selectedTier = tierData.selectedTier
  const effortLevel = provider.effortLevel || ''
  const tierModels = tierData.tierModels
  const env = { ...existingEnv }
  const hasApiKey = typeof env.ANTHROPIC_API_KEY === 'string' && env.ANTHROPIC_API_KEY.length > 0
  if (hasApiKey || (apiKey && !env.ANTHROPIC_AUTH_TOKEN)) {
    env.ANTHROPIC_API_KEY = apiKey || env.ANTHROPIC_API_KEY || ''
  }
  if (!hasApiKey) env.ANTHROPIC_AUTH_TOKEN = apiKey || env.ANTHROPIC_AUTH_TOKEN || ''
  if (baseUrl) env.ANTHROPIC_BASE_URL = baseUrl
  if (!includeSecrets) {
    for (const key of Object.keys(env)) env[key] = ''
  }
  delete env.ANTHROPIC_REASONING_MODEL
  for (const tier of CLAUDE_TIER_KEYS) {
    const envKey = CLAUDE_TIER_ENV_KEYS[tier]
    const modelId = tierModels[tier]
    if (modelId && typeof modelId === 'string' && modelId.trim()) env[envKey] = modelId.trim()
    else delete env[envKey]
  }
  const unifiedModel = tierData.model && !CLAUDE_TIER_KEYS.includes(tierData.model) && String(tierData.model).toLowerCase() !== 'reasoning'
    ? tierData.model
    : ''
  const primaryModel = tierModels[selectedTier] || unifiedModel || ''
  if (primaryModel) {
    env.ANTHROPIC_MODEL = primaryModel
  } else if (String(env.ANTHROPIC_MODEL || '').trim().toLowerCase() === 'reasoning') {
    delete env.ANTHROPIC_MODEL
  }
  const config = {}
  for (const [key, value] of Object.entries(existingConfig || {})) {
    if (key === 'env') continue
    if (key === 'model') continue
    if (key === 'key' || key === 'url' || key === 'apiKey' || key === 'primaryApiKey') continue
    if (key === 'baseURL' || key === 'apiBaseUrl') continue
    if (key === 'permissionPolicy') continue
    if (key === 'language' && MINDCRAFT_APP_LOCALES.includes(value)) continue
    if (key === 'reasoningEffort' || key === 'apiFormat') continue
    config[key] = value
  }
  config.env = env
  if (primaryModel) config.model = primaryModel
  else delete config.model
  if (effortLevel) config.effortLevel = effortLevel
  return config
}

function buildClaudeMeta(provider) {
  const existingEnv = provider.config?.env || {}
  const hasApiKey = typeof existingEnv.ANTHROPIC_API_KEY === 'string' && existingEnv.ANTHROPIC_API_KEY.length > 0
  return {
    apiFormat: 'anthropic',
    apiKeyField: hasApiKey ? 'ANTHROPIC_API_KEY' : 'ANTHROPIC_AUTH_TOKEN',
    source: 'mindcraft',
  }
}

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
        const {
          CLAUDE_TIER_KEYS,
          CLAUDE_TIER_ENV_KEYS,
          normalizeClaudeTierData,
        } = require('../db/providerStorage/claudeShape')
        const rawConfig = row.config && typeof row.config === 'object' ? row.config : {}
        const rawEnv = rawConfig.env && typeof rawConfig.env === 'object' ? rawConfig.env : {}
        const env = { ...rawEnv }
        const tierData = normalizeClaudeTierData(rawConfig, {
          tierModels: row.metadata?.tierModels,
          selectedTier: row.metadata?.selectedTier,
          model: row.metadata?.model,
          models: row.metadata?.models,
        })
        delete env.ANTHROPIC_REASONING_MODEL
        for (const tier of CLAUDE_TIER_KEYS) {
          const envKey = CLAUDE_TIER_ENV_KEYS[tier]
          if (tierData.tierModels[tier]) env[envKey] = tierData.tierModels[tier]
          else delete env[envKey]
        }
        if (String(env.ANTHROPIC_MODEL || '').trim().toLowerCase() === 'reasoning') delete env.ANTHROPIC_MODEL
        const config = row.config && typeof row.config === 'object' ? { ...rawConfig } : { env: {} }
        if (row.config?.env || Object.keys(env).length || Object.keys(rawConfig).length === 0) config.env = env
        return {
          ...base,
          key: base.key || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || '',
          url: base.url || env.ANTHROPIC_BASE_URL || '',
          config,
          website: row.metadata?.website || '',
          note: row.metadata?.note || '',
          language: row.metadata?.appLanguage || 'zh-CN',
          permissionPolicy: row.metadata?.permissionPolicy || 'ask',
          effortLevel: row.config?.effortLevel !== undefined ? row.config.effortLevel : 'medium',
          model: tierData.model,
          models: tierData.models,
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
  // 编排（H7，指南 4.5）：编排核心只消费这些声明，不写 provider 分支。
  // 运行时 dep 仍由 claudeAgent 在 setup 时经 registerOrchestratorProvider 注入。
  orchestration: {
    default: true,               // 未传 provider / chatKey 前缀无法识别时的回落
    inProcessMcp: true,          // 承载编排的进程内 MCP 触发面（SDK 型）
    legacyFallback: true,        // 属于 legacy 回退池：指挥会话只在池内 provider 之间回退
    fallbackScope: 'legacy',
    createPrefix: 'session-orch-',
    startupWindowMs: 3000,
    launchResult: 'exitCode',    // handleClaudeAgentQuery resolve(exitCode)
    runMode: {
      values: ['edit_automatically', 'ask_before_edits', 'plan'],
      aliases: ['auto', 'plan_mode', 'accept-edits'],
      default: 'edit_automatically',
      payloadField: 'runMode',
      intentMap: { auto: 'edit_automatically', ask: 'ask_before_edits', plan: 'plan' },
      descriptions: {
        edit_automatically: '默认自动执行（含编辑、命令与 MCP）',
        ask_before_edits: '目标会话内逐步确认',
        plan: '先规划，不直接执行修改',
      },
    },
    supportsInterrupt: true,
    supportsTierAliases: true,
    tierPayloadField: 'modelTier',
    label: '编程会话',
    displayName: 'ClaudeCode',
  },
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
  // 首页用量（H16）：扫描布局、独立请求行解析、成本与最近项目展示均在本注册项声明。
  homeMetrics: {
    transcript: {
      root: () => require('path').join(require('os').homedir(), '.claude', 'projects'),
      depth: 2,
      scanMode: 'tail',
      isUsageCandidate: (buf, s, e) => require('../claude/transcriptRows').isAssistantUsageCandidateRange(buf, s, e),
      readUsageRow: (parsed) => {
        if (parsed.type !== 'assistant' || !parsed.message?.usage) return null
        const usage = parsed.message.usage
        const model = parsed.model_name || parsed.model || parsed.message?.model || ''
        const normalized = require('../claudeMetrics').normalizeClaudeUsageForUi(usage, model)
        return {
          ts: parsed.timestamp,
          input: normalized.inputTokens || 0,
          output: usage.output_tokens || 0,
          cacheRead: normalized.cacheReadTokens || 0,
          cacheCreation: normalized.cacheCreationTokens || 0,
          stop: Boolean(parsed.message.stop_reason),
        }
      },
      requestMetadata: true,
    },
    trend: { includeCacheCreation: false },
    estimateCost: (input, output, cacheRead, cacheCreation) => {
      const regularInput = Math.max(0, input - cacheCreation)
      return (regularInput / 1e6) * 3.0 + (output / 1e6) * 15.0 + (cacheRead / 1e6) * 0.3 + (cacheCreation / 1e6) * 3.75
    },
    recentProject: {
      stateFiles: () => [require('path').join(require('electron').app.getPath('userData'), 'claude-panel-state.json')],
      agentType: 'claudeCode',
      agentName: 'Claude Code',
      agentColor: '#D97757',
      projectName: (proj) => proj.cwd ? proj.cwd.split(/[\\/]/).pop() || '' : '',
    },
    legacyTestExports: {
      parseLines: 'parseClaudeLines',
      estimateCost: 'estimateClaudeCost',
      getDateMap: 'getClaudeDateMap',
    },
  },
  // 配置导入导出（H10/H11）：CC Switch 的 Claude 差异只在本注册项解释。
  importExport: {
    ccSwitchType: 'claude',
    order: 1,
    sqlOrder: 0,
    sqlHelpers: { buildClaudeSettingsConfig },
    createDeps: () => {
      const storage = require('../claudeAgent').getClaudeProviderStorage()
      if (!storage) return null
      return {
        userDataDir: storage.getMindCraftUserDataDir(),
        readProviders: () => storage.confGet('claudeProviders', { providers: [], activeIdx: -1 }),
        readLocalCliConfig: () => {
          const fromFile = storage.readRuntimeConfigFromUserSettingsFile?.() || {}
          return {
            ANTHROPIC_AUTH_TOKEN: fromFile.apiKey || '',
            ANTHROPIC_BASE_URL: fromFile.baseURL || '',
          }
        },
      }
    },
    adaptLegacyDeps: (deps) => ({
      readProviders: () => deps.claudeGetConfig?.('claudeProviders', { providers: [], activeIdx: -1 }),
      readLocalCliConfig: () => {
        const fromFile = deps.readClaudeRuntimeConfig?.() || {}
        return {
          ANTHROPIC_AUTH_TOKEN: fromFile.apiKey || '',
          ANTHROPIC_BASE_URL: fromFile.baseURL || '',
        }
      },
    }),
    providerHasSecrets: (provider) => {
      if (provider.key) return true
      const env = provider.config?.env || {}
      return (typeof env.ANTHROPIC_AUTH_TOKEN === 'string' && env.ANTHROPIC_AUTH_TOKEN.length > 0)
        || (typeof env.ANTHROPIC_API_KEY === 'string' && env.ANTHROPIC_API_KEY.length > 0)
    },
    isIncomplete: (provider) => !provider.key && (!provider.config || !provider.config.env),
    toExistingConfig: (provider) => ({ key: provider.key || '', url: provider.url || '', model: '', reasoningEffort: '', apiFormat: '' }),
    toProviderSql: (provider, sortIndex, { includeSecrets = true, isActive = false } = {}) => {
      const { buildProviderInsertRow } = require('../db/export/providerSql')
      return buildProviderInsertRow({
        appType: 'claude',
        name: provider.name || '',
        settingsConfig: buildClaudeSettingsConfig(provider, { includeSecrets }),
        website: provider.website || null,
        note: provider.note || null,
        meta: buildClaudeMeta(provider),
        sortIndex,
        isActive,
      })
    },
    fromProviderRow: ({ row, settings }) => {
      const {
        CLAUDE_TIER_KEYS,
        CLAUDE_TIER_ENV_KEYS,
        MINDCRAFT_APP_LOCALES,
        normalizeClaudeTierData,
      } = require('../db/providerStorage/claudeShape')
      const env = settings.env || {}
      const apiKey = env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || ''
      const baseUrl = env.ANTHROPIC_BASE_URL || ''
      const tierData = normalizeClaudeTierData(settings || {}, {})
      const tierModels = tierData.tierModels
      const selectedTier = tierData.selectedTier
      const language = MINDCRAFT_APP_LOCALES.includes(settings.language) ? settings.language : ''
      const permissionPolicy = settings.permissionPolicy || ''
      const effortLevel = settings.effortLevel || ''
      const website = String(row.website_url || '').trim()
      const note = String(row.notes || '').trim()
      const runtimeConfig = {
        ...settings,
        env: {
          ...env,
          ANTHROPIC_AUTH_TOKEN: apiKey,
          ANTHROPIC_BASE_URL: baseUrl,
        },
      }
      delete runtimeConfig.permissionPolicy
      if (MINDCRAFT_APP_LOCALES.includes(runtimeConfig.language)) delete runtimeConfig.language
      if (effortLevel) runtimeConfig.effortLevel = effortLevel
      delete runtimeConfig.env.ANTHROPIC_REASONING_MODEL
      for (const tier of CLAUDE_TIER_KEYS) {
        const envKey = CLAUDE_TIER_ENV_KEYS[tier]
        if (tierModels[tier]) runtimeConfig.env[envKey] = tierModels[tier]
        else delete runtimeConfig.env[envKey]
      }
      const primaryModel = tierModels[selectedTier] || tierData.model || env.ANTHROPIC_MODEL || ''
      if (primaryModel) {
        runtimeConfig.env.ANTHROPIC_MODEL = primaryModel
        runtimeConfig.model = primaryModel
      } else {
        delete runtimeConfig.model
      }
      return {
        config: { ...runtimeConfig, key: apiKey, url: baseUrl },
        tierModels,
        selectedTier,
        model: tierData.model,
        models: tierData.models,
        language,
        permissionPolicy,
        effortLevel,
        website,
        note,
        runtimeConfig,
      }
    },
  },
  setupHandlers: ({ onWorkspaceOpened }) => require('../claudeAgent').setupClaudeHandlers({ onWorkspaceOpened }),
  resetRuntime: (reason) => require('../claudeAgent').resetClaudeRuntime(reason),
})
