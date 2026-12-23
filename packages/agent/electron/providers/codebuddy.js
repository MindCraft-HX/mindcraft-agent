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
      daoToLegacy: (row, base) => {
        const { normalizeCodebuddyProviderStorageShape } = require('../db/providerStorage/codebuddyShape')
        const { toLegacyCcSwitchMeta } = require('../db/providerStorage/ccSwitchCodec')
        const { config, metadata } = normalizeCodebuddyProviderStorageShape({
          config: row.config || {}, metadata: row.metadata || {},
        })
        return {
          ...base,
          key: config.key,
          url: config.url,
          model: config.model,
          // 渠道的 API 格式（openai-completions / openai-responses）：设置页表单按它显示和保存
          api: config.api,
          permissionMode: config.permissionMode,
          effort: config.effort,
          authMode: config.authMode,
          settingsConfig: config.settingsConfig,
          ccSwitchAppType: config.ccSwitchAppType,
          ccSwitchId: config.ccSwitchId || '',
          models: config.models,
          meta: toLegacyCcSwitchMeta(metadata),
          website: metadata.website || '',
          note: metadata.note || '',
        }
      },
      legacyToDao: (legacyProvider) => {
        const { normalizeCodebuddyProviderStorageShape } = require('../db/providerStorage/codebuddyShape')
        const { config, metadata } = normalizeCodebuddyProviderStorageShape({
          metadata: legacyProvider.meta || {},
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
    runMode: {
      values: ['auto', 'readonly'],
      default: 'auto',
      payloadField: 'permissionMode',
      intentMap: { auto: 'auto', ask: 'readonly', plan: 'readonly' },
      descriptions: { auto: '自动执行（CLI -y）', readonly: '只读/逐步确认（plan 也映射为此项）' },
    },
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
    recentProject: {
      stateFiles: () => [require('../codebuddy/panelState')
        .getCodebuddyPanelStatePath(require('../userDataPath').getMindCraftUserDataDir({ app: require('electron')?.app }))],
      agentType: 'codeBuddy',
      agentName: 'WorkBuddy',
      agentColor: '#2E90FA',
      projectName: (proj) => proj.cwd ? proj.cwd.replace(/\\/g, '/').split('/').filter(Boolean).pop() || '' : '',
    },
    legacyTestExports: {
      parseLines: 'parseCodebuddyLines',
      getDateMap: 'getCodebuddyDateMap',
    },
  },
  // 配置导入导出（H10/H11）：settings_config 平铺，website/note 放 meta。
  importExport: {
    ccSwitchType: 'workbuddy',
    ccSwitchAliases: ['codebuddy', 'work-buddy', 'work_buddy'],
    order: 2,
    sqlOrder: 2,
    createDeps: () => {
      const { readCodebuddyRequestRuntime, writeCodebuddyRequestRuntime } = require('../codebuddyAgent')
      return { readRuntime: readCodebuddyRequestRuntime, writeRuntime: writeCodebuddyRequestRuntime }
    },
    adaptLegacyDeps: (deps) => ({
      readRuntime: deps.readCodebuddyRuntime,
      writeRuntime: deps.writeCodebuddyRuntime,
    }),
    buildRuntimeProvider: async (readRuntime) => {
      if (typeof readRuntime !== 'function') return null
      let runtime = null
      try { runtime = await readRuntime() } catch (_) { return null }
      const key = String(runtime?.apiKey || '').trim()
      const url = String(runtime?.baseUrl || '').trim()
      if (!key && !url) return null
      return {
        name: 'WorkBuddy',
        key,
        url,
        model: String(runtime?.model || '').trim(),
        permissionMode: runtime?.permissionMode === 'readonly' ? 'readonly' : 'auto',
        effort: String(runtime?.effort || '').trim(),
        authMode: String(runtime?.authMode || '').trim(),
        models: Array.isArray(runtime?.models) ? runtime.models : [],
        website: '',
        note: '',
      }
    },
    // 与启动闸同一判据（codebuddy/cliTransport.js 的 isUsableApiBaseUrl）：有 Key 而基址为空、或基址
    // 不是合法的 http / https 地址的渠道不能用——主进程会拒绝启动，所以算不完整
    // （docs/codehub/migration-plan.md 附录 I.5 第 2 条、附录 B“主进程加闸”）。
    isIncomplete: (provider) => {
      const { readCodebuddyConnection } = require('../db/providerStorage/codebuddyShape')
      const { isUsableApiBaseUrl } = require('../codebuddy/cliTransport')
      const url = readCodebuddyConnection(provider).url || String(provider.url || '').trim()
      return !isUsableApiBaseUrl(url)
    },
    providerHasSecrets: (provider) => Boolean(
      require('../db/providerStorage/codebuddyShape').readCodebuddyConnection(provider).key,
    ),
    toExistingConfig: (provider) => require('../db/providerStorage/codebuddyShape')
      .normalizeCodebuddyProviderStorageShape({ provider, metadata: provider.meta || {} }).config,
    toRuntime: (config) => require('../db/providerStorage/codebuddyShape').toCodebuddyRuntime(config),
    toProviderSql: (provider, sortIndex, { includeSecrets = true, isActive = false } = {}) => {
      const { buildProviderInsertRow } = require('../db/export/providerSql')
      const { buildCodebuddySettingsConfig, readCodebuddyConnection } = require('../db/providerStorage/codebuddyShape')
      const { buildCcSwitchMeta } = require('../db/providerStorage/ccSwitchCodec')
      const connection = readCodebuddyConnection(provider)
      const appType = String(provider.ccSwitchAppType || '').trim().toLowerCase() === 'codebuddy'
        ? 'codebuddy'
        : 'workbuddy'
      return buildProviderInsertRow({
        ...(appType === 'codebuddy' ? { id: provider.ccSwitchId || provider.model || undefined } : {}),
        appType,
        name: provider.name || '',
        settingsConfig: buildCodebuddySettingsConfig(provider, { includeSecrets, appType }),
        website: provider.website || null,
        note: provider.note || null,
        meta: buildCcSwitchMeta(provider, {
          permissionMode: connection.permissionMode,
          effort: connection.effort,
          authMode: connection.authMode,
        }, { apiFormat: 'openai', source: 'mindcraft' }, { includeSecrets }),
        sortIndex,
        isActive,
      })
    },
    fromProviderRow: ({ row, settings, meta }) => {
      const { normalizeCodebuddyProviderStorageShape } = require('../db/providerStorage/codebuddyShape')
      return normalizeCodebuddyProviderStorageShape({
        config: {
          ...settings,
          settingsConfig: settings,
          ccSwitchAppType: String(row.app_type || 'workbuddy').trim().toLowerCase(),
          ccSwitchId: String(row.id || ''),
        },
        metadata: {
          ...meta,
          website: String(meta.website || row.website_url || '').trim(),
          note: String(meta.note || row.notes || '').trim(),
        },
      })
    },
  },
  setupHandlers: ({ getParentWindow }) => require('../codebuddyAgent').setupCodebuddyCliHandlers({ getParentWindow }),
  resetRuntime: (reason) => require('../codebuddyAgent').resetCodebuddyRuntime(reason),
})
