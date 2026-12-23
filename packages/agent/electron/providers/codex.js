'use strict'

// CodeX 注册项（CLI 型，stream-json）。
// 通道组沿用既有字面量表：不改名，CODEX_CHANNELS 保留为兼容别名（缺口 N5 注记）。
const { CODEX_CHANNELS } = require('../../shared/ipcChannels')
const { registerProvider } = require('./registry')

// 首页的累计用量解析：full-session 合计取最后一个 total_token_usage；按日小计取相邻差分。
// total 缺失时保持旧的 last_token_usage 累加回退，且一旦出现 total 就以 total 口径为准。
function createHomeUsageAccumulator({ addToDate, formatDateLocal, hasUsageFields }) {
  const normalizeUsage = require('../tokenMetrics/normalizer').normalizeCodexUsage
  const state = {
    hasTokens: false,
    sawTotalUsage: false,
    lastInp: 0,
    lastOut: 0,
    lastCr: 0,
    lastCc: 0,
    previousTotalNorm: null,
    dateMap: new Map(),
    fallbackInput: 0,
    fallbackOutput: 0,
    fallbackCacheRead: 0,
    fallbackCacheCreation: 0,
    fallbackDateMap: new Map(),
  }

  function pushParsed(parsed) {
    if (parsed.type !== 'event_msg' || parsed.payload?.type !== 'token_count') return false
    const ts = parsed.timestamp ? (typeof parsed.timestamp === 'number' ? parsed.timestamp : Date.parse(parsed.timestamp)) : null
    const info = parsed.payload?.info || parsed.info || {}
    const usage = info.total_token_usage || {}
    const lastUsage = info.last_token_usage || {}
    state.hasTokens = true
    if (hasUsageFields(usage)) {
      state.sawTotalUsage = true
      const norm = normalizeUsage(usage)
      const previous = state.previousTotalNorm
      const delta = previous
        ? {
            inputTokens: Math.max(0, norm.inputTokens - previous.inputTokens),
            outputTokens: Math.max(0, norm.outputTokens - previous.outputTokens),
            cacheReadTokens: Math.max(0, norm.cacheReadTokens - previous.cacheReadTokens),
            cacheCreationTokens: Math.max(0, norm.cacheCreationTokens - previous.cacheCreationTokens),
          }
        : norm
      state.lastInp = norm.inputTokens
      state.lastOut = norm.outputTokens
      state.lastCr = norm.cacheReadTokens
      state.lastCc = norm.cacheCreationTokens
      addToDate(state.dateMap, ts, delta.inputTokens, delta.outputTokens, delta.cacheReadTokens, delta.cacheCreationTokens)
      state.previousTotalNorm = norm
    } else if (!state.sawTotalUsage && hasUsageFields(lastUsage)) {
      const norm = normalizeUsage(lastUsage)
      state.fallbackInput += norm.inputTokens
      state.fallbackOutput += norm.outputTokens
      state.fallbackCacheRead += norm.cacheReadTokens
      state.fallbackCacheCreation += norm.cacheCreationTokens
      if (ts) {
        const d = formatDateLocal(ts)
        const cur = state.fallbackDateMap.get(d) || { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 }
        cur.input += norm.inputTokens
        cur.output += norm.outputTokens
        cur.cacheRead += norm.cacheReadTokens
        cur.cacheCreation += norm.cacheCreationTokens
        state.fallbackDateMap.set(d, cur)
      }
    }
    return true
  }

  function result() {
    // result 只读：累加器会继续接收新增字节，不能把回退小计写回主 dateMap。
    let input = 0
    let output = 0
    let cacheRead = 0
    let cacheCreation = 0
    let dateMap = state.dateMap
    if (state.sawTotalUsage) {
      input = state.lastInp
      output = state.lastOut
      cacheRead = state.lastCr
      cacheCreation = state.lastCc
    } else if (state.hasTokens) {
      input = state.fallbackInput
      output = state.fallbackOutput
      cacheRead = state.fallbackCacheRead
      cacheCreation = state.fallbackCacheCreation
      if (state.fallbackDateMap.size) {
        dateMap = new Map(state.dateMap)
        for (const [date, vals] of state.fallbackDateMap) dateMap.set(date, vals)
      }
    }
    return { input, output, cacheRead, cacheCreation, dateMap, hasTokens: state.hasTokens }
  }

  return { pushParsed, result }
}

function buildCodexToml({ name, url, model, reasoningEffort, contextWindow = 0, apiFormat }) {
  const { escapeTomlValue } = require('../db/export/providerSql')
  const wireApi = apiFormat === 'chat' ? 'chat' : 'responses'
  const lines = []
  lines.push('model_provider = "custom"')
  if (model) lines.push(`model = "${escapeTomlValue(model)}"`)
  if (reasoningEffort) lines.push(`model_reasoning_effort = "${escapeTomlValue(reasoningEffort)}"`)
  if (contextWindow > 0) lines.push(`model_context_window = ${contextWindow}`)
  lines.push('')
  lines.push('[model_providers.custom]')
  lines.push(`name = "${escapeTomlValue(name)}"`)
  lines.push(`base_url = "${escapeTomlValue(url)}"`)
  lines.push(`wire_api = "${wireApi}"`)
  lines.push('requires_openai_auth = true')
  lines.push('')
  return lines.join('\n')
}

function buildCodexMeta({ apiFormat, reasoningEffort }) {
  const meta = {
    apiFormat: apiFormat === 'chat' ? 'openai_chat' : 'openai_responses',
    source: 'mindcraft',
  }
  if (reasoningEffort) {
    meta.codexChatReasoning = { effort: reasoningEffort, summary: reasoningEffort }
  }
  return meta
}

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
          models: Array.isArray(row.config?.models) ? row.config.models : [],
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
            models: Array.isArray(legacyProvider.models) ? legacyProvider.models : [],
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
    effortPayloadField: 'reasoningEffort',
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
  // 首页用量（H16）：rollout 累计 token_count 顺序差分；扫描深度覆盖 <年>/<月>/<日>。
  homeMetrics: {
    transcript: {
      root: () => require('path').join(require('os').homedir(), '.codex', 'sessions'),
      depth: 3,
      scanMode: 'forward',
      isUsageCandidate: (buf, s, e) => require('../shared/jsonlScan').rangeHas(buf, s, e, 'token_count'),
      createAccumulator: (helpers) => createHomeUsageAccumulator(helpers),
    },
    trend: { includeCacheCreation: true },
    estimateCost: (input, output, cacheRead) =>
      (input / 1e6) * 1.25 + (output / 1e6) * 10.0 + (cacheRead / 1e6) * 0.125,
    recentProject: {
      stateFiles: () => {
        const { primary, legacy } = require('../codexPanelStatePaths').getCodexPanelStatePaths()
        return [...new Set([primary, legacy].filter(Boolean))]
      },
      agentType: 'codex',
      agentName: 'GPT Codex',
      agentColor: '#74AA9C',
      projectName: (proj) => proj.cwd ? proj.cwd.replace(/\\/g, '/').split('/').filter(Boolean).pop() || '' : '',
    },
    legacyTestExports: {
      parseLines: 'parseCodexLines',
      estimateCost: 'estimateCodexCost',
      getDateMap: 'getCodexDateMap',
    },
  },
  // 配置导入导出（H10/H11）：CC Switch 的 auth + TOML 形态只在本注册项解释。
  importExport: {
    ccSwitchType: 'codex',
    order: 0,
    sqlOrder: 1,
    sqlHelpers: { buildCodexToml },
    createDeps: () => {
      const storage = require('../codexAgent').getCodexProviderStorage()
      if (!storage) return null
      return {
        readProviders: storage.readProviders,
        readLocalCliConfig: () => {
          const raw = storage.readCodexConfigTomlRaw?.() || ''
          if (!raw) return {}
          try {
            return require('../codex/configManager').parseSimpleTomlContent(raw)
          } catch (_) {
            return {}
          }
        },
      }
    },
    adaptLegacyDeps: (deps) => ({
      readProviders: deps.readCodexProviders,
      readLocalCliConfig: () => {
        const raw = deps.readCodexConfigTomlRaw?.() || ''
        if (!raw) return {}
        try {
          return require('../codex/configManager').parseSimpleTomlContent(raw)
        } catch (_) {
          return {}
        }
      },
    }),
    isIncomplete: (provider) => !provider.key,
    toExistingConfig: (provider) => ({
      key: provider.key || '',
      url: provider.url || '',
      model: provider.model || '',
      reasoningEffort: provider.reasoningEffort || '',
      contextWindow: provider.contextWindow || 0,
      apiFormat: provider.apiFormat || '',
      authJson: provider.authJson || {},
      models: Array.isArray(provider.models) ? provider.models : [],
      alternativeModels: Array.isArray(provider.alternativeModels) ? provider.alternativeModels : [],
      tomlText: provider.tomlText || '',
    }),
    toProviderSql: (provider, sortIndex, { includeSecrets = true, isActive = false } = {}) => {
      const { buildProviderInsertRow } = require('../db/export/providerSql')
      const name = provider.name || ''
      const model = provider.model || ''
      const reasoningEffort = provider.reasoningEffort || ''
      const rawContextWindow = Number(provider.contextWindow)
      const contextWindow = Number.isSafeInteger(rawContextWindow) && rawContextWindow > 0 ? rawContextWindow : 0
      const apiFormat = provider.apiFormat || 'responses'
      const settingsConfig = {
        auth: { OPENAI_API_KEY: includeSecrets ? (provider.key || '') : '' },
        config: buildCodexToml({
          name,
          url: provider.url || '',
          model,
          reasoningEffort,
          contextWindow,
          apiFormat,
        }),
      }
      return buildProviderInsertRow({
        appType: 'codex',
        name,
        settingsConfig,
        meta: buildCodexMeta({ apiFormat, reasoningEffort }),
        sortIndex,
        isActive,
      })
    },
    fromProviderRow: ({ settings, meta }) => {
      const auth = settings.auth || {}
      const apiKey = auth.OPENAI_API_KEY || Object.values(auth).find((v) => typeof v === 'string' && v.length > 0) || ''
      let baseUrl = ''
      let model = ''
      let reasoningEffort = ''
      let contextWindow = 0
      let apiFormat = ''
      const configStr = settings.config || ''
      if (configStr) {
        let modelProvider = ''
        for (const rawLine of configStr.split('\n')) {
          const line = rawLine.trim()
          if (!line || line.startsWith('#')) continue
          const sectionMatch = line.match(/^\[model_providers\.(\w+)\]/i)
          if (sectionMatch) {
            modelProvider = sectionMatch[1]
            continue
          }
          if (line.startsWith('[') && line.endsWith(']')) {
            modelProvider = ''
            continue
          }
          const kv = line.match(/^(\w+)\s*=\s*"([^"]*)"$/)
          if (!kv) {
            const kv2 = line.match(/^(\w+)\s*=\s*(.+)$/)
            if (!kv2) continue
            if (modelProvider) continue
            const k = kv2[1].trim()
            const v = kv2[2].trim().replace(/^"|"$/g, '')
            if (k === 'model') model = v || model
            if (k === 'model_reasoning_effort') reasoningEffort = v || reasoningEffort
            if (k === 'model_context_window') contextWindow = Number(v) || contextWindow
            if (k === 'wire_api') apiFormat = v || apiFormat
            continue
          }
          const k = kv[1]
          const v = kv[2]
          if (modelProvider) {
            if (k === 'base_url') baseUrl = v || baseUrl
            if (k === 'wire_api') apiFormat = v || apiFormat
          } else {
            if (k === 'model') model = v || model
            if (k === 'model_reasoning_effort') reasoningEffort = v || reasoningEffort
            if (k === 'base_url') baseUrl = v || baseUrl
            if (k === 'wire_api') apiFormat = v || apiFormat
          }
        }
      }
      if (!model) model = settings.model || ''
      if (!apiFormat) apiFormat = meta.apiFormat || settings.api_format || settings.apiFormat || 'openai'
      return {
        config: { key: apiKey, url: baseUrl, model, reasoningEffort, contextWindow, apiFormat },
      }
    },
  },
  setupHandlers: ({ onWorkspaceOpened }) => require('../codexAgent').setupCodexCliHandlers({ onWorkspaceOpened }),
  resetRuntime: (reason) => require('../codexAgent').resetCodexRuntime(reason),
})
