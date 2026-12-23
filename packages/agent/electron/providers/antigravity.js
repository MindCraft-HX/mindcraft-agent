'use strict'

const { registerProvider } = require('./registry')
const { ANTIGRAVITY_CHANNELS } = require('../antigravity/channels')

module.exports = registerProvider({
  id: 'antigravity',
  rendererKey: 'antigravity',
  displayName: 'Antigravity',
  aliases: ['antigravity', 'agy'],
  runtime: { confName: 'mindcraft-antigravity', executablePathKey: 'antigravityExecutablePath' },
  environment: { candidateNames: { win32: ['agy.exe', 'agy.cmd'], posix: ['agy'] } },
  channels: ANTIGRAVITY_CHANNELS,
  sessionKeyPrefix: 'antigravity-session-',
  storage: {
    shape: {
      daoToLegacy: (row, base) => {
        const { normalizeAntigravityProviderStorageShape } = require('../db/providerStorage/antigravityShape')
        const { toLegacyCcSwitchMeta } = require('../db/providerStorage/ccSwitchCodec')
        const { config, metadata } = normalizeAntigravityProviderStorageShape({
          config: row.config || {}, metadata: row.metadata || {},
        })
        return {
          ...base,
          key: config.key,
          url: config.url,
          model: config.model,
          thoughtLevel: config.thoughtLevel,
          runMode: config.runMode,
          noProxy: config.noProxy,
          settingsConfig: config.settingsConfig,
          ccSwitchAppType: config.ccSwitchAppType,
          models: config.models,
          meta: toLegacyCcSwitchMeta(metadata),
          website: metadata.website || '',
          note: metadata.note || '',
        }
      },
      legacyToDao: legacyProvider => {
        const { normalizeAntigravityProviderStorageShape } = require('../db/providerStorage/antigravityShape')
        const { config, metadata } = normalizeAntigravityProviderStorageShape({
          provider: legacyProvider, metadata: legacyProvider.meta || {},
        })
        return { name: legacyProvider.name, config, metadata }
      },
    },
  },
  usage: {
    normalize: (usage, { toSafeInt }) => require('../antigravity/usageNormalizer').normalizeAntigravityUsage(usage, {
      channel: usage.channel === 'headless' || usage.input_tokens !== undefined ? 'headless' : 'acp',
      usageUpdate: usage.usageUpdate || null,
      toSafeInt,
    }),
  },
  title: {
    extractTextFromRow: row => row?.type === 'PLANNER_RESPONSE' && typeof row.content === 'string' ? row.content : '',
  },
  orchestration: {
    legacyFallback: false,
    fallbackScope: 'all',
    createPrefix: 'session-orch-ag-',
    startupWindowMs: 8000,
    launchResult: 'accepted',
    runMode: {
      values: ['auto', 'default', 'plan'],
      aliases: ['accept-edits'],
      default: 'auto',
      payloadField: 'runMode',
      intentMap: { auto: 'auto', ask: 'default', plan: 'plan' },
      descriptions: {
        auto: '宿主自动批准 ACP 权限，自动执行编辑、命令与 MCP',
        default: '按会话权限策略确认写入与命令',
        plan: '先规划，不直接执行修改',
      },
    },
    supportsInterrupt: false,
    effortPayloadField: 'thoughtLevel',
    interruptUnsupportedReason: 'ACP session/prompt 单轮串行，运行中的会话拒绝新输入（session_already_running）',
    label: 'Antigravity 会话',
    displayName: 'Antigravity',
    deps: () => require('../antigravityAgent').getAntigravityOrchestrationDeps(),
  },
  sessionIndex: {
    panelStateFile: userDataDir => require('../antigravity/panelState')
      .getAntigravityPanelStatePath(userDataDir || require('../userDataPath').getMindCraftUserDataDir()),
  },
  homeMetrics: {
    transcript: {
      root: () => require('../antigravity/historyReader').getAntigravityBrainRoot(),
      depth: 3,
      scanMode: 'tail',
      isUsageCandidate: (buf, s, e) => {
        const { rangeHas } = require('../shared/jsonlScan')
        return rangeHas(buf, s, e, '"PLANNER_RESPONSE"') && rangeHas(buf, s, e, '"input_tokens"')
      },
      readUsageRow: row => require('../antigravity/usageNormalizer').readAntigravityTranscriptUsage(row),
    },
    trend: { includeCacheCreation: true },
    estimateCost: () => 0,
    recentProject: {
      stateFiles: () => [require('../antigravity/panelState')
        .getAntigravityPanelStatePath(require('../userDataPath').getMindCraftUserDataDir({ app: require('electron')?.app }))],
      agentType: 'antigravity',
      agentName: 'Antigravity',
      agentColor: '#5B7CFA',
      projectName: (proj) => proj.cwd ? proj.cwd.replace(/\\/g, '/').split('/').filter(Boolean).pop() || '' : '',
    },
  },
  // 配置导入导出（H10/H11）：P2 声明的 Gemini 原生端点 + ACP 运行时选择。
  importExport: {
    ccSwitchType: 'agy',
    ccSwitchAliases: ['antigravity', 'antigravity-cli'],
    order: 3,
    sqlOrder: 3,
    createDeps: () => {
      const { readAntigravityRequestRuntime, writeAntigravityRequestRuntime } = require('../antigravity/runtimeConfig')
      return { readRuntime: readAntigravityRequestRuntime, writeRuntime: writeAntigravityRequestRuntime }
    },
    adaptLegacyDeps: (deps) => ({
      readRuntime: deps.readAntigravityRuntime,
      writeRuntime: deps.writeAntigravityRuntime,
    }),
    buildRuntimeProvider: async (readRuntime) => {
      if (typeof readRuntime !== 'function') return null
      let runtime = null
      try { runtime = await readRuntime() } catch (_) { return null }
      const key = String(runtime?.apiKey || '').trim()
      const url = String(runtime?.baseUrl || '').trim()
      if (!key && !url) return null
      return {
        name: 'Antigravity',
        key,
        url,
        model: String(runtime?.model || '').trim(),
        thoughtLevel: String(runtime?.thoughtLevel || '').trim(),
        runMode: String(runtime?.runMode || 'auto'),
        noProxy: runtime?.noProxy !== false,
        website: '',
        note: '',
      }
    },
    isIncomplete: (provider) => !provider.key && !provider.url,
    providerHasSecrets: (provider) => Boolean(
      require('../db/providerStorage/antigravityShape').readAntigravityConnection(provider).key,
    ),
    toExistingConfig: (provider) => require('../db/providerStorage/antigravityShape')
      .normalizeAntigravityProviderStorageShape({ provider, metadata: provider.meta || {} }).config,
    toRuntime: (config) => require('../db/providerStorage/antigravityShape').toAntigravityRuntime(config),
    toProviderSql: (provider, sortIndex, { includeSecrets = true, isActive = false } = {}) => {
      const { buildProviderInsertRow } = require('../db/export/providerSql')
      const { buildAntigravitySettingsConfig, readAntigravityConnection } = require('../db/providerStorage/antigravityShape')
      const { buildCcSwitchMeta } = require('../db/providerStorage/ccSwitchCodec')
      const connection = readAntigravityConnection(provider)
      return buildProviderInsertRow({
        appType: 'agy',
        name: provider.name || '',
        settingsConfig: buildAntigravitySettingsConfig(provider, { includeSecrets }),
        website: provider.website || null,
        note: provider.note || null,
        meta: buildCcSwitchMeta(provider, {
          thoughtLevel: connection.thoughtLevel,
          runMode: connection.runMode,
          noProxy: connection.noProxy,
        }, { apiFormat: 'gemini', source: 'mindcraft' }, { includeSecrets }),
        sortIndex,
        isActive,
      })
    },
    fromProviderRow: ({ row, settings, meta }) => {
      const { normalizeAntigravityProviderStorageShape } = require('../db/providerStorage/antigravityShape')
      return normalizeAntigravityProviderStorageShape({
        config: {
          ...settings,
          settingsConfig: settings,
          ccSwitchAppType: String(row.app_type || 'agy').trim().toLowerCase(),
        },
        metadata: {
          ...meta,
          website: String(meta.website || row.website_url || '').trim(),
          note: String(meta.note || row.notes || '').trim(),
        },
      })
    },
  },
  setupHandlers: () => require('../antigravityAgent').setupAntigravityHandlers(),
  resetRuntime: reason => require('../antigravityAgent').resetAntigravityRuntime(reason),
})
