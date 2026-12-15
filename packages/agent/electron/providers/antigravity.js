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
  // P3 才声明 orchestration/sessionIndex/homeMetrics，避免提前把 P1 会话暴露给横向链路。
  setupHandlers: () => require('../antigravityAgent').setupAntigravityHandlers(),
  resetRuntime: reason => require('../antigravityAgent').resetAntigravityRuntime(reason),
})
