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
  // 会话 chatKey 前缀（H14）。
  sessionKeyPrefix: 'codebuddy-session-',
  // 编排（H7，指南 4.5）。运行时 dep 仍由 codebuddyAgent 在 setup 时经 registerOrchestratorProvider 注入。
  orchestration: {
    legacyFallback: false,
    // 显式 provider:"codebuddy" 时才参与；其指挥会话的回退范围是全部 provider
    fallbackScope: 'all',
    createPrefix: 'session-orch-cbb-',
    // 首次派发前有 CLI 能力探测（冷缓存单次上限 5s），窗口放宽到覆盖探测上限
    startupWindowMs: 8000,
    launchResult: 'accepted',    // AGENT_QUERY 立即 resolve({ accepted, runId, reason?, error? })
    supportsInterrupt: false,
    interruptUnsupportedReason: 'codebuddy CLI 无运行中注入通道，运行中的会话拒绝新输入（session_already_running）',
    label: 'WorkBuddy 会话',
    displayName: 'WorkBuddy',
  },
  // 会话控制台统一索引（H12）：panel-state 路径取 codebuddy/panelState.js（存储权威）。
  sessionIndex: {
    panelStateFile: (userDataDir) => require('../codebuddy/panelState')
      .getCodebuddyPanelStatePath(userDataDir || require('../userDataPath').getMindCraftUserDataDir()),
  },
  // token 用量归一（H19）：CLI 上报即 input/output/cached 四字段，原值透传。
  usage: {
    normalize: (usage, { toSafeInt }) => ({
      inputTokens: toSafeInt(usage.input_tokens),
      outputTokens: toSafeInt(usage.output_tokens),
      cacheReadTokens: toSafeInt(usage.cache_read_input_tokens || usage.cached_input_tokens),
      cacheCreationTokens: toSafeInt(usage.cache_creation_input_tokens),
    }),
  },
  // 标题提取（H15）：Responses 风格 message 行（historyReader transcriptRowToEvent 同源）。
  title: {
    extractTextFromRow: (row) => {
      if (row.type !== 'message' || row.role !== 'assistant') return ''
      const content = Array.isArray(row.content) ? row.content : []
      return content.map((item) => (item && typeof item.text === 'string') ? item.text : '').join('\n')
    },
  },
  // 首页用量（H16）：assistant 行 message.usage 四字段直接读取，逐行累加；第三方渠道不估算成本。
  homeMetrics: {
    transcript: {
      root: () => require('path').join(require('os').homedir(), '.codebuddy', 'projects'),
      depth: 2,
      scanMode: 'tail',
      isUsageCandidate: (buf, s, e) => require('../codebuddy/transcriptRows').isCodebuddyAssistantRowCandidate(buf, s, e),
      readUsageRow: (parsed) => require('../codebuddy/transcriptRows').readCodebuddyAssistantUsage(parsed),
    },
    trend: { includeCacheCreation: true },
    estimateCost: () => 0,
    legacyTestExports: {
      parseLines: 'parseCodebuddyLines',
      getDateMap: 'getCodebuddyDateMap',
    },
  },
  // 配置导入导出（H10/H11）：settings_config 平铺，website/note 放 meta。
  importExport: {
    ccSwitchType: 'codebuddy',
    fromProviderRow: ({ row, settings, meta }) => {
      const website = String(meta.website || row.website_url || '').trim()
      const note = String(meta.note || row.notes || '').trim()
      return {
        config: {
          key: String(settings.key || ''),
          url: String(settings.url || ''),
          model: String(settings.model || ''),
          permissionMode: String(settings.permissionMode || 'readonly'),
        },
        metadata: { website, note },
      }
    },
  },
  setupHandlers: ({ getParentWindow }) => require('../codebuddyAgent').setupCodebuddyCliHandlers({ getParentWindow }),
  resetRuntime: (reason) => require('../codebuddyAgent').resetCodebuddyRuntime(reason),
})
