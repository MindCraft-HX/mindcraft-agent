import { ref } from 'vue'
import { perfStart } from '../../agentCommon/utils/rendererPerfProbe.mjs'
import { getActivationId } from '../../agentCommon/utils/activationContext.js'
import { log as debugLog } from '../../agentCommon/utils/rendererDebug.mjs'
import { resolveClaudeSessionModel } from '../../../../shared/providerModelGuard.mjs'
import { restoreClaudeActiveRuns } from './claudeRuntimeState.mjs'
import { getClaudeChatKey, getClaudeCliSessionId } from './claudeSessionIdentity.mjs'

/**
 * Claude Code 面板运行时桥接状态（模块单例）。
 * 公共壳只处理通用流程；Claude 专属能力（transcript 扫描/加载、payload 转换、metrics 主动查询、
 * 模型对齐、任务栏、本地命令）经这里与壳捕获的 composable 衔接。
 */
export const claudeRuntime = {
  history: null,
  tabs: null,
  stream: null,
  getShellExposed: null,
  openSettings: null,
  t: null,
  lastDefaults: {},
  metricsCallback: null,
  metricsInFlight: new Map(),
  metricsLastSent: new Map(),
  doneMetricsRetryTimers: new Map(),
  metricsDedupTracker: null,
  slashByCwd: new Map(),
  supportedModels: null,
  supportedModelsPromise: null,
  scanSummaryStash: new Map(),
  scanGeneratedSessionIds: new Map(),
  activeRunsReconciling: false,
  managerRefs: { plugins: null, skills: null },
  lastAlignedModel: '',
}

export const claudeModelCatalogVersion = ref(0)
/** 兼容旧代码/测试读取全局模型名。 */
export const claudeModelState = { model: '', effort: 'medium', tier: 'sonnet' }

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const TIERS = ['haiku', 'sonnet', 'opus', 'fable']

export function bindClaudeRuntime(patch = {}) {
  if (!patch || typeof patch !== 'object') return
  for (const [key, value] of Object.entries(patch)) {
    if (key in claudeRuntime) claudeRuntime[key] = value
  }
}

export function normalizeClaudeEffort(value) {
  const effort = String(value || '').trim().toLowerCase()
  return EFFORTS.includes(effort) ? effort : ''
}

export function normalizeClaudeModelTier(value) {
  const tier = String(value || '').trim().toLowerCase()
  return TIERS.includes(tier) ? tier : ''
}

function normalizeModelId(value) {
  return String(value || '').trim().toLowerCase()
}

/**
 * Resolve the SDK/CLI model tier for a session's current model.
 *
 * The SDK `supportedModels()` catalog is the source for per-tier `supportedEffortLevels`; the channel's
 * `tierModels` mapping tells us which catalog slot a custom channel model id belongs to. When the model id
 * cannot be matched to a catalog tier we return null and the caller keeps the conservative static fallback.
 */
export function resolveClaudeModelTier({ tab, defaults, model } = {}) {
  const resolvedDefaults = defaults && typeof defaults === 'object'
    ? defaults
    : (claudeRuntime.lastDefaults || {})
  const requested = normalizeModelId(model ?? tab?.model ?? resolvedDefaults.model ?? claudeModelState.model ?? '')
  if (!requested) return null
  const tiers = Array.isArray(claudeRuntime.supportedModels?.tiers) ? claudeRuntime.supportedModels.tiers : []
  const tierModels = resolvedDefaults.tierModels && typeof resolvedDefaults.tierModels === 'object'
    ? resolvedDefaults.tierModels
    : {}
  const explicitTier = normalizeClaudeModelTier(tab?.modelTier)
  if (explicitTier) {
    const mapped = normalizeModelId(tierModels[explicitTier])
    if (mapped && mapped === requested) return explicitTier
  }
  for (const tierKey of TIERS) {
    if (normalizeModelId(tierModels[tierKey]) === requested) return tierKey
  }
  const selectedTier = normalizeClaudeModelTier(resolvedDefaults.selectedTier || resolvedDefaults.modelTier)
  if (selectedTier && normalizeModelId(tierModels[selectedTier]) === requested) return selectedTier
  // SDK alias names (`sonnet`, `haiku`, …) and concrete `resolvedModel` values.
  for (const tier of tiers) {
    const value = normalizeModelId(tier?.value)
    const resolvedModel = normalizeModelId(tier?.resolvedModel)
    if (value && value === requested) return value
    if (resolvedModel && resolvedModel === requested) return value || null
  }
  return null
}

/**
 * Effort ids the current model is documented to support.
 *
 * - `source === 'cli'` (or a test fixture without an explicit static source): trust the matching tier's
 *   `supportedEffortLevels`. Missing/empty or unmatched capability data falls back to the static five levels.
 * - `source === 'static'` (main process fallback when CLI/SDK probe failed): do not pretend the fallback tiers
 *   carry real per-model limits; keep the existing static five-level contract.
 */
export function resolveClaudeSupportedEffortIds({ tab, defaults, model } = {}) {
  // Read the version ref so a shell computed that calls this re-evaluates when the catalog finishes loading.
  void claudeModelCatalogVersion.value
  const fallbackIds = EFFORTS.slice()
  const catalog = claudeRuntime.supportedModels
  if (!catalog || catalog.source === 'static' || !Array.isArray(catalog.tiers) || !catalog.tiers.length) {
    return { ids: fallbackIds, tier: null, source: 'fallback' }
  }
  const tierKey = resolveClaudeModelTier({ tab, defaults, model })
  if (!tierKey) return { ids: fallbackIds, tier: null, source: 'fallback' }
  const tier = catalog.tiers.find(item => normalizeModelId(item?.value) === normalizeModelId(tierKey))
  if (!tier) return { ids: fallbackIds, tier: tierKey, source: 'fallback' }
  const reported = Array.isArray(tier.supportedEffortLevels)
    ? tier.supportedEffortLevels
      .map(level => String(level || '').trim().toLowerCase())
      .filter(level => EFFORTS.includes(level))
    : []
  if (!reported.length) return { ids: fallbackIds, tier: tierKey, source: 'fallback' }
  return {
    ids: EFFORTS.filter(level => reported.includes(level)),
    tier: tierKey,
    source: 'model',
  }
}

/** Clamp an effort id to an allowed list, preferring the closest supported level (ties go higher). */
export function nearestClaudeEffortId(current, ids, preferred = '') {
  const allowed = Array.isArray(ids) ? ids.filter(id => EFFORTS.includes(id)) : []
  if (!allowed.length) return ''
  const currentId = normalizeClaudeEffort(current)
  if (currentId && allowed.includes(currentId)) return currentId
  const preferredId = normalizeClaudeEffort(preferred)
  const rank = id => EFFORTS.indexOf(id)
  if (currentId) {
    const currentRank = rank(currentId)
    let best = ''
    let bestDistance = Infinity
    for (const id of allowed) {
      const distance = Math.abs(rank(id) - currentRank)
      if (distance < bestDistance || (distance === bestDistance && rank(id) > rank(best))) {
        best = id
        bestDistance = distance
      }
    }
    if (best) return best
  }
  if (preferredId && allowed.includes(preferredId)) return preferredId
  return allowed.includes('medium') ? 'medium' : allowed[0]
}

export function normalizeCwd(value) {
  return String(value || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export function getProjects() {
  return claudeRuntime.history?.projects?.value || []
}

export function findChatById(id) {
  if (!id) return null
  for (const project of getProjects()) {
    const chat = (project?.chats || []).find(c => c.id === id)
    if (chat) return chat
  }
  return null
}

export function findChatBySessionId(sessionId) {
  if (!sessionId) return null
  for (const project of getProjects()) {
    const chat = (project?.chats || []).find(c => c.sessionId === sessionId)
    if (chat) return chat
  }
  return null
}

export function findChatByCliSessionId(cliSessionId) {
  if (!cliSessionId) return null
  for (const project of getProjects()) {
    const chat = (project?.chats || []).find(c => c.cliSessionId === cliSessionId)
    if (chat) return chat
  }
  return null
}

export function findProjectForChat(chat) {
  if (!chat) return null
  return getProjects().find(p => (p.chats || []).some(c => c.id === chat.id || (chat.sessionId && c.sessionId === chat.sessionId))) || null
}

export function getActiveTab() {
  const id = claudeRuntime.tabs?.activeId?.value
  return findChatById(id) || null
}

export function getActiveProject() {
  const tab = getActiveTab()
  if (tab) return findProjectForChat(tab)
  const id = claudeRuntime.tabs?.activeId?.value
  if (!id) {
    const exposed = claudeRuntime.getShellExposed?.()
    const activeProjectId = exposed?.activeProjectId
    const found = getProjects().find(p => p.id === activeProjectId)
    if (found) return found
  }
  const projects = getProjects()
  return projects[projects.length - 1] || null
}

export function getClaudeTabModel(tab) {
  return String(tab?.model || claudeRuntime.lastDefaults?.model || claudeModelState.model || '').trim()
}

export function getClaudeTabEffort(tab) {
  return normalizeClaudeEffort(tab?.effort) || normalizeClaudeEffort(claudeRuntime.lastDefaults?.effort) || 'medium'
}

export function getInheritedClaudeRunMode(project = getActiveProject()) {
  const activeChat = project?.chats?.find(c => c.id === (claudeRuntime.tabs?.activeId?.value || '')) || null
  return activeChat?.runMode || 'edit_automatically'
}

export function nextMessageId() {
  const history = claudeRuntime.history
  if (history?.getMsgId && history?.setMsgId) {
    const next = Number(history.getMsgId() || 0) + 1
    history.setMsgId(next)
    return next
  }
  return Date.now() + Math.floor(Math.random() * 1000)
}

export function touchTab(tab) {
  if (tab) tab.updatedAt = Date.now()
}

export function pushSystemMessage(tab, text, extra = {}) {
  if (!tab || !text) return null
  const msg = { id: nextMessageId(), role: 'system', text, ...extra }
  if (!Array.isArray(tab.messages)) tab.messages = []
  tab.messages.push(msg)
  touchTab(tab)
  claudeRuntime.tabs?.scrollBottom?.(tab.id)
  return msg
}

export function saveHistoryNow(options) {
  try {
    return claudeRuntime.history?.saveHistory?.(options)
  } catch (_) {
    return undefined
  }
}

export function registerCliSessions(projects = getProjects()) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  const apiFn = api?.claudeRegisterCliSessions
  if (typeof apiFn !== 'function') return
  const map = {}
  for (const project of projects || []) {
    for (const chat of project?.chats || []) {
      const chatKey = getClaudeChatKey(chat)
      const cliSessionId = getClaudeCliSessionId(chat)
      if (chatKey && cliSessionId && chat._resumeAllowed !== false) map[chatKey] = cliSessionId
    }
  }
  if (Object.keys(map).length) apiFn(map)
}

export async function reconcileClaudeActiveRuns() {
  if (claudeRuntime.activeRunsReconciling) return
  claudeRuntime.activeRunsReconciling = true
  try {
    const api = typeof window !== 'undefined' ? window.electronAPI : null
    const activeRuns = await api?.claudeGetActiveRuns?.() || []
    const restored = restoreClaudeActiveRuns(getProjects().flatMap(p => p.chats || []), activeRuns)
    if (restored > 0) debugLog('sessionRefresh', 'active-runs reconciled', { restored })
  } catch (e) {
    debugLog('sessionRefresh', 'active-runs reconcile failed', { error: e?.message || String(e) })
  } finally {
    claudeRuntime.activeRunsReconciling = false
  }
}

export function persistClaudeTabMeta(tab, project = findProjectForChat(tab) || getActiveProject()) {
  if (!tab || !project?.cwd || !tab.cliSessionId) return
  window.electronAPI?.claudeWriteSessionMeta?.({
    cwd: project.cwd,
    cliSessionId: tab.cliSessionId,
    filePath: tab.filePath || '',
    chatKey: tab.sessionId,
    data: {
      model: getClaudeTabModel(tab),
      effort: getClaudeTabEffort(tab),
      modelTier: normalizeClaudeModelTier(tab.modelTier) || null,
    },
  })
}

// ── 默认值 ─────────────────────────────────────────────────────────────

/** 从 claudeGetPublicProviders 公开载荷中取当前激活渠道行（与主进程 activeIdx 判定一致）。 */
export function getActiveClaudePublicProvider(publicProviders) {
  const providerRows = Array.isArray(publicProviders?.providers) ? publicProviders.providers : []
  const activeIdx = Number.isInteger(publicProviders?.activeIdx) ? publicProviders.activeIdx : -1
  return activeIdx >= 0 && activeIdx < providerRows.length ? providerRows[activeIdx] : null
}

/**
 * 渠道声明/配置好的全部模型：默认模型(model) + 其他模型(models) + 已映射的档位模型(tierModels)。
 * 与主进程 normalizeClaudeTierData 的 model/models 归一口径一致（去重保序）。
 */
export function collectClaudeProviderModelIds(provider) {
  const ids = []
  const pushModel = (value) => {
    const raw = value && typeof value === 'object' ? (value.id ?? value.model ?? value.value ?? '') : value
    const id = String(raw || '').trim()
    if (id && !ids.includes(id)) ids.push(id)
  }
  if (!provider || typeof provider !== 'object') return ids
  pushModel(provider.model)
  for (const value of Array.isArray(provider.models) ? provider.models : []) pushModel(value)
  const tierModels = provider.tierModels && typeof provider.tierModels === 'object' ? provider.tierModels : {}
  for (const tier of TIERS) pushModel(tierModels[tier])
  if (provider.selectedTier) pushModel(tierModels[provider.selectedTier])
  return ids
}

export async function loadClaudeModelDefaults(invoke = null, api = (typeof window !== 'undefined' ? window.electronAPI : null)) {
  // 壳传入的 invoke(key) 走 profile.ipc 映射；直接调用时回退到 preload 桥名。
  const call = (key, bridgeName, ...args) => {
    if (typeof invoke === 'function') return invoke(key, ...args)
    return api?.[bridgeName]?.(...args)
  }
  const safe = async (fn, fallback) => {
    try { const v = await fn(); return v ?? fallback } catch (_) { return fallback }
  }
  const [apiConfig, model, effort, tier, tierModels, permissionPolicy, thinkingEnabled, publicProviders] = await Promise.all([
    safe(() => call('getApiConfig', 'claudeGetApiConfig'), null),
    safe(() => call('getModel', 'claudeGetModel'), ''),
    safe(() => call('getEffortLevel', 'claudeGetEffortLevel'), 'medium'),
    safe(() => call('getSelectedTier', 'claudeGetSelectedTier'), 'sonnet'),
    safe(() => call('getTierModels', 'claudeGetTierModels'), {}),
    safe(() => call('getPermissionPolicy', 'claudeGetPermissionPolicy'), null),
    safe(() => call('getThinkingEnabled', 'claudeGetThinkingEnabled'), true),
    safe(() => call('getPublicProviders', 'claudeGetPublicProviders'), null),
  ])
  const normalizedEffort = normalizeClaudeEffort(effort) || 'medium'
  const normalizedTier = normalizeClaudeModelTier(tier) || 'sonnet'
  const normalizedModel = String(model || '').trim()
  claudeModelState.model = normalizedModel
  claudeModelState.effort = normalizedEffort
  claudeModelState.tier = normalizedTier
  // 模型选择统一为渠道的「默认模型 + 其他模型 + 已映射的档位模型」：收集当前激活渠道
  // 公开行声明的模型，并用 claudeGetTierModels / claudeGetModel 补齐旧形状缺口。
  const activeProvider = getActiveClaudePublicProvider(publicProviders)
  const models = []
  const pushModel = (value) => {
    const raw = value && typeof value === 'object' ? (value.id ?? value.model ?? value.value ?? '') : value
    const id = String(raw || '').trim()
    if (id && !models.includes(id)) models.push(id)
  }
  if (activeProvider) {
    for (const id of collectClaudeProviderModelIds(activeProvider)) pushModel(id)
    const normalizedTierModels = tierModels && typeof tierModels === 'object' ? tierModels : {}
    for (const tierKey of TIERS) pushModel(normalizedTierModels[tierKey])
    pushModel(normalizedModel)
    if (!models.length) pushModel(normalizedModel)
  } else {
    // 旧系统设置 / 环境变量兼容路径（无渠道行）：只有当前生效的主模型可作为候选，不混入 SDK 槽位。
    pushModel(normalizedModel)
  }
  const defaults = {
    model: normalizedModel,
    models,
    modelOptions: [],
    effort: normalizedEffort,
    thoughtLevel: normalizedEffort,
    modelTier: normalizedTier,
    selectedTier: normalizedTier,
    tierModels: tierModels && typeof tierModels === 'object' ? { ...tierModels } : {},
    hasApiKey: Boolean(apiConfig?.hasApiKey),
    authMode: 'apiKey',
    permissionPolicy: ['ask', 'allow_all', 'read_only'].includes(permissionPolicy) ? permissionPolicy : 'ask',
    thinking: thinkingEnabled !== false,
    runMode: 'edit_automatically',
    providerId: apiConfig?.providerId || apiConfig?.source || '',
    baseUrl: apiConfig?.baseUrl || '',
  }
  claudeRuntime.lastDefaults = defaults
  return defaults
}

export async function loadClaudeSupportedModels({ force = false, api = (typeof window !== 'undefined' ? window.electronAPI : null) } = {}) {
  if (!force && claudeRuntime.supportedModels) return claudeRuntime.supportedModels
  if (!force && claudeRuntime.supportedModelsPromise) return claudeRuntime.supportedModelsPromise
  const fn = api?.claudeGetSupportedModels
  if (typeof fn !== 'function') return null
  const promise = Promise.resolve()
    .then(() => fn())
    .then(result => {
      if (result && Array.isArray(result.tiers) && result.tiers.length) {
        claudeRuntime.supportedModels = result
        claudeModelCatalogVersion.value += 1
      }
      return result || null
    })
    .catch(() => null)
    .finally(() => { claudeRuntime.supportedModelsPromise = null })
  claudeRuntime.supportedModelsPromise = promise
  return promise
}

export function getClaudeModelOptionsRuntime({ tab } = {}) {
  const defaults = claudeRuntime.lastDefaults || {}
  const ids = []
  const pushModel = (id, extra = {}) => {
    const value = String(id || '').trim()
    if (!value || ids.some(item => item.id === value)) return
    ids.push({ id: value, ...extra })
  }
  // 未配置渠道（无 Key）时不提供任何候选：壳的 resolveComposerOptions 以非空 runtime 为准，
  // 这里若返回旧配置/静态值会绕过 unavailable 判定并让模型按钮保持可选。
  if (defaults.hasApiKey !== false) {
    pushModel(defaults.model)
    for (const value of Array.isArray(defaults.models) ? defaults.models : []) pushModel(value)
  }
  void claudeModelCatalogVersion.value
  return {
    options: ids,
    currentValue: String(tab?.model || defaults.model || '').trim(),
  }
}

export async function alignClaudeModelForTab(tab) {
  return alignChatModelToActiveProvider(tab)
}

/**
 * beta.51：激活会话时把“属于切换前 provider 的模型”对齐到当前激活 provider 的默认档。
 * 与旧 claudeCode/index.vue 的实现保持一致（静默对齐 + 持久化）。
 */
export async function alignChatModelToActiveProvider(chat) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (!chat || !api?.claudeGetTierModels) return
  if (!chat.cliSessionId && !chat.filePath) return
  const requestedModel = String(chat.model || '').trim()
  if (!requestedModel) return

  let tierModels
  let selectedTier
  let fallbackModel
  let publicProviders
  try {
    ;[tierModels, selectedTier, fallbackModel, publicProviders] = await Promise.all([
      api.claudeGetTierModels(),
      api.claudeGetSelectedTier?.() || Promise.resolve(''),
      api.claudeGetModel?.() || Promise.resolve(''),
      api.claudeGetPublicProviders?.() || Promise.resolve(null),
    ])
  } catch (_) {
    return
  }
  const activeProvider = getActiveClaudePublicProvider(publicProviders)
  const resolved = resolveClaudeSessionModel({
    requestedModel,
    requestedTier: normalizeClaudeModelTier(chat.modelTier),
    activeTierModels: tierModels,
    activeSelectedTier: selectedTier,
    fallbackModel,
    activeModel: String(activeProvider?.model || '').trim(),
    activeModels: collectClaudeProviderModelIds(activeProvider),
  })
  if (!resolved.remapped) return
  if (getActiveTab() !== chat || chat.thinking) return
  if (String(chat.model || '').trim() !== requestedModel) return

  chat.model = resolved.model
  chat.modelTier = normalizeClaudeModelTier(resolved.tier) || chat.modelTier || null
  const project = findProjectForChat(chat)
  if (project) persistClaudeTabMeta(chat, project)
  claudeModelState.model = resolved.model
  claudeRuntime.lastAlignedModel = resolved.model
  saveHistoryNow()
}

// ── metrics 主动查询 + done 重试 ────────────────────────────────────────

const METRICS_RETRY_DELAYS = [0, 250, 1000]
const METRICS_DEDUP_TTL_MS = 300

export async function refreshMetricsForChat(chat, reason = 'unknown') {
  const stop = perfStart('claude.refreshMetricsForChat')
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (!chat?.cliSessionId || typeof api?.claudeAgentQueryMetrics !== 'function') {
    stop({ activationId: getActivationId() })
    return
  }
  const dedupKey = chat.cliSessionId
  const isInteraction = reason === 'switch-chat' || reason === 'active-tab-state-watch'
  const forceGitRefresh = String(reason).startsWith('done-retry:')
  if (reason !== 'switch-chat' && !forceGitRefresh && dedupKey) {
    const sent = claudeRuntime.metricsLastSent.get(dedupKey)
    if (sent && Date.now() - sent < METRICS_DEDUP_TTL_MS) { stop({ activationId: getActivationId() }); return }
  }
  if (dedupKey) claudeRuntime.metricsLastSent.set(dedupKey, Date.now())
  if (claudeRuntime.metricsInFlight.has(dedupKey)) { stop({ activationId: getActivationId() }); return }
  const tracker = claudeRuntime.metricsDedupTracker
  if (tracker?.has?.(dedupKey)) { stop({ activationId: getActivationId() }); return }

  const ipcPromise = api.claudeAgentQueryMetrics({
    cliSessionId: chat.cliSessionId,
    model: getClaudeTabModel(chat),
    forceGitRefresh,
  })
  claudeRuntime.metricsInFlight.set(dedupKey, ipcPromise)
  tracker?.track?.(dedupKey, ipcPromise)

  const deliver = (result, target) => {
    if (!result || !target) return
    if (!result.model) result.model = getClaudeTabModel(target)
    result.thinking = Boolean(target.thinking)
    claudeRuntime.metricsCallback?.({
      ...result,
      sessionId: target.sessionId,
      _claudeMetricOrigin: target.thinking ? 'live' : 'query',
    })
  }

  if (isInteraction) {
    const requestChatId = chat.id
    ipcPromise.then(result => {
      const tab = findChatById(requestChatId)
      deliver(result, tab)
    }).catch(() => {}).finally(() => {
      if (claudeRuntime.metricsInFlight.get(dedupKey) === ipcPromise) claudeRuntime.metricsInFlight.delete(dedupKey)
      stop({ activationId: getActivationId() })
    })
    return
  }

  try {
    const result = await ipcPromise
    deliver(result, chat)
  } catch (_) {
    // IPC 失败不清除已有显示
  } finally {
    if (claudeRuntime.metricsInFlight.get(dedupKey) === ipcPromise) claudeRuntime.metricsInFlight.delete(dedupKey)
    stop({ activationId: getActivationId() })
  }
}

export function clearClaudeDoneMetricsRetry(sessionId = '') {
  if (!sessionId) return
  const timers = claudeRuntime.doneMetricsRetryTimers.get(sessionId)
  if (Array.isArray(timers)) {
    for (const timer of timers) clearTimeout(timer)
  }
  claudeRuntime.doneMetricsRetryTimers.delete(sessionId)
}

export function scheduleClaudeDoneMetricsRefresh(sessionId = '') {
  if (!sessionId) return
  clearClaudeDoneMetricsRetry(sessionId)
  const timers = METRICS_RETRY_DELAYS.map((delay, index) => setTimeout(() => {
    const tab = findChatBySessionId(sessionId)
    if (!tab) {
      clearClaudeDoneMetricsRetry(sessionId)
      return
    }
    void refreshMetricsForChat(tab, `done-retry:${delay}`)
    if (index === METRICS_RETRY_DELAYS.length - 1) clearClaudeDoneMetricsRetry(sessionId)
  }, delay))
  claudeRuntime.doneMetricsRetryTimers.set(sessionId, timers)
}

// ── slash 命令（CLI 报告 + 本地 skills）──────────────────────────────────

export async function loadClaudeSlashCommandsFor({ cwd, tab = null, t = null } = {}) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (!api || !cwd) return []
  const translate = typeof t === 'function' ? t : (claudeRuntime.t || ((key) => key))
  const merged = []
  const seen = new Set()
  const push = (cmd, desc) => {
    const name = String(cmd || '').trim()
    if (!name) return
    const normalized = name.startsWith('/') ? name : `/${name}`
    if (normalized === '/clear') return
    const key = normalized.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    merged.push({ cmd: normalized, desc })
  }
  try {
    const sid = tab?.sessionId || undefined
    const remote = await api.claudeListSlashCommands?.({ cwd, sessionId: sid }) || []
    for (const item of remote) {
      const name = String(item?.name || '').trim()
      if (!name) continue
      push(name, item?.description || translate('agent.claudeCommand'))
    }
    const localSkills = await api.claudeListLocalSkills?.({ cwd }) || {}
    for (const skill of [...(localSkills.system || []), ...(localSkills.project || [])]) {
      const name = String(skill?.name || '').trim()
      if (!name) continue
      push(name, translate('agent.skillPrefix') + (skill?.description || name))
    }
  } catch (_) {}
  claudeRuntime.slashByCwd.set(cwd, merged)
  return merged
}

export function getCachedClaudeSlashCommands(cwd = '') {
  return claudeRuntime.slashByCwd.get(cwd) || []
}

export async function refreshClaudeSlashCommands(ctx = {}) {
  const project = ctx.project || getActiveProject()
  const tab = ctx.tab || getActiveTab()
  const cwd = project?.cwd || tab?.cwd || ''
  if (!cwd) return []
  return loadClaudeSlashCommandsFor({ cwd, tab, t: ctx.t })
}

// ── 扫描摘要暂存（壳 buildChatFromSessionSummary → makeRestoredChat 时恢复 Claude 字段）──

function stashKeyForSummary(summary) {
  const sid = summary?.cliSessionId || summary?.providerSessionId || summary?.id || ''
  return sid ? `sid:${sid}` : ''
}

export function stashClaudeScanSummary(summary) {
  if (!summary) return
  const keys = []
  if (summary.chatKey) keys.push(`key:${summary.chatKey}`)
  const sidKey = stashKeyForSummary(summary)
  if (sidKey) keys.push(sidKey)
  if (summary.filePath) keys.push(`file:${String(summary.filePath).replace(/\\/g, '/')}`)
  for (const key of keys) claudeRuntime.scanSummaryStash.set(key, summary)
}

export function findStashedClaudeScanSummary(c) {
  if (!c) return null
  const candidates = [
    c.cliSessionId ? `sid:${c.cliSessionId}` : '',
    c.cliSessionId ? `key:${c.cliSessionId}` : '',
    c.sessionId ? `key:${c.sessionId}` : '',
    c.filePath ? `file:${String(c.filePath).replace(/\\/g, '/')}` : '',
  ].filter(Boolean)
  for (const key of candidates) {
    if (claudeRuntime.scanSummaryStash.has(key)) return claudeRuntime.scanSummaryStash.get(key)
  }
  return null
}

export function clearClaudeScanStash() {
  claudeRuntime.scanSummaryStash.clear()
  claudeRuntime.scanGeneratedSessionIds.clear()
}

export const CLAUDE_TIER_KEYS = TIERS
export { EFFORTS as CLAUDE_EFFORT_LEVELS }
