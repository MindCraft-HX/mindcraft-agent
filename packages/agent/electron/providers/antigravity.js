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
      daoToLegacy: (row, base) => ({
        ...base,
        model: row.config?.model || '',
        thoughtLevel: row.config?.thoughtLevel || '',
        runMode: row.config?.runMode || 'default',
        noProxy: row.config?.noProxy !== false,
        website: row.metadata?.website || '',
        note: row.metadata?.note || '',
      }),
      legacyToDao: legacyProvider => {
        const { normalizeAntigravityProviderStorageShape } = require('../db/providerStorage/antigravityShape')
        const { config, metadata } = normalizeAntigravityProviderStorageShape({ provider: legacyProvider, metadata: {} })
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
      values: ['default', 'accept-edits', 'plan'],
      default: 'default',
      descriptions: {
        default: '按会话权限策略确认写入与命令',
        'accept-edits': '自动接受工作区文件修改',
        plan: '先规划，不直接执行修改',
      },
    },
    supportsInterrupt: false,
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
      isUsageCandidate: (buf, s, e) => buf.includes('"PLANNER_RESPONSE"', s) && buf.includes('"input_tokens"', s),
      readUsageRow: row => require('../antigravity/usageNormalizer').readAntigravityTranscriptUsage(row),
    },
    trend: { includeCacheCreation: true },
    estimateCost: () => 0,
  },
  // 配置导入导出（H10/H11）：P2 声明的 Gemini 原生端点 + ACP 运行时选择。
  importExport: {
    ccSwitchType: 'antigravity',
    fromProviderRow: ({ row, settings, meta }) => {
      const website = String(meta.website || row.website_url || '').trim()
      const note = String(meta.note || row.notes || '').trim()
      return {
        config: {
          key: String(settings.key || ''),
          url: String(settings.url || ''),
          model: String(settings.model || ''),
          thoughtLevel: String(settings.thoughtLevel || ''),
          runMode: String(settings.runMode || 'default'),
          noProxy: settings.noProxy !== false,
        },
        metadata: { website, note },
      }
    },
  },
  setupHandlers: () => require('../antigravityAgent').setupAntigravityHandlers(),
  resetRuntime: reason => require('../antigravityAgent').resetAntigravityRuntime(reason),
})
