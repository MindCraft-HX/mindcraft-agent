import { reactive, ref } from 'vue'
import { buildHistoryLoadGuard } from './historyLoadSafety.mjs'
import { normalizeCodexReasoningEffort } from './normalizeReasoningEffort.mjs'
import { migrateSandboxValue } from '../../agentCommon/utils/sandboxHelpers.js'
import { resolveCodexSessionModel } from '../../../../shared/providerModelGuard.mjs'
import { restoreCodexActiveRuns } from './codexRuntimeState.mjs'

/**
 * Codex 面板运行时桥接状态（模块单例）。
 * 公共壳只管通用流程；Codex 专属能力（会话扫描、transcript 加载、payload 补字段、
 * metrics 查询、安全模式、计划总览等）经这里与壳的 composable 捕获值衔接。
 */
export const codexRuntime = {
  // 由 shellAdapters 包装公共壳传入的 composable 参数后捕获
  history: null,
  tabs: null,
  stream: null,
  // 壳的只读接口（index.vue 传入）
  getShellExposed: null,
  loadSafeMode: null,
  // 运行期状态
  safeModeEnabled: false,
  cliVersion: '',
  configDefaults: {
    defaultNetworkAccess: true,
    defaultWebSearch: 'disabled',
    defaultSandboxMode: 'danger-full-access',
  },
  optionsOverride: null,
  lastDefaults: {},
  planModeActive: false,
  suppressPlanInjection: false,
  planDismissedSourceMessageId: ref(null),
  lastPlanSourceMessageId: null,
  slashByCwd: reactive({}),
  metricsCallback: null,
  doneMetricsRetryTimers: new Map(),
  metricsInFlight: new Map(),
  metricsLastSent: new Map(),
  activeRunsReconciling: false,
  scanSummaryStash: new Map(),
  scanGeneratedSessionIds: new Map(),
  managerRefs: { plugins: null, skills: null },
  t: null,
}

const METRICS_RETRY_DELAYS = [0, 250, 1000]
const METRICS_DEDUP_TTL_MS = 300

export function bindCodexRuntime(patch = {}) {
  if (!patch || typeof patch !== 'object') return
  for (const [key, value] of Object.entries(patch)) {
    if (key in codexRuntime) codexRuntime[key] = value
  }
}

export function normalizeCwd(value) {
  return String(value || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export function getProjects() {
  return codexRuntime.history?.projects?.value || []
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

export function findProjectForChat(chat) {
  if (!chat) return null
  return getProjects().find(p => (p.chats || []).some(c => c.id === chat.id || c.sessionId === chat.sessionId)) || null
}

export function getActiveTab() {
  const id = codexRuntime.tabs?.activeId?.value
  return findChatById(id) || null
}

export function getActiveProject() {
  const tab = getActiveTab()
  if (tab) return findProjectForChat(tab)
  const id = codexRuntime.tabs?.activeId?.value
  if (!id) {
    const exposed = codexRuntime.getShellExposed?.()
    const activeProjectId = exposed?.activeProjectId
    const found = getProjects().find(p => p.id === activeProjectId)
    if (found) return found
  }
  const projects = getProjects()
  return projects[projects.length - 1] || null
}

export function nextMessageId() {
  const history = codexRuntime.history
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
  codexRuntime.tabs?.scrollBottom?.(tab.id)
  return msg
}

export function saveHistoryNow(options) {
  try {
    return codexRuntime.history?.saveHistory?.(options)
  } catch (_) {
    return undefined
  }
}

export function registerCliSessions(projects = getProjects()) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (!api?.codexRegisterCliSessions) return
  const map = {}
  for (const project of projects || []) {
    for (const chat of project?.chats || []) {
      if (chat?.sessionId && chat?.cliSessionId && chat._resumeAllowed !== false) {
        map[chat.sessionId] = chat.cliSessionId
      }
    }
  }
  if (Object.keys(map).length) api.codexRegisterCliSessions(map)
}

export async function reconcileCodexActiveRuns() {
  if (codexRuntime.activeRunsReconciling) return
  codexRuntime.activeRunsReconciling = true
  try {
    const api = typeof window !== 'undefined' ? window.electronAPI : null
    const activeRuns = await api?.codexGetActiveRuns?.() || []
    const restored = restoreCodexActiveRuns(getProjects().flatMap(project => project.chats || []), activeRuns)
    if (restored > 0) {
      try {
        const dlog = await import('../../agentCommon/utils/rendererDebug.mjs')
        dlog.log('sessionRefresh', 'active-runs reconciled', { restored })
      } catch (_) {}
    }
  } catch (_) {
  } finally {
    codexRuntime.activeRunsReconciling = false
  }
}

export async function loadProjectSettings(project) {
  if (!project?.cwd) return
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (!api?.codexGetProjectSettings) return
  try {
    const settings = await api.codexGetProjectSettings(project.cwd)
    if (!settings) return
    if (Array.isArray(settings.additionalDirectories) && settings.additionalDirectories.length) {
      project.additionalDirectories = settings.additionalDirectories
    }
  } catch (_) {}
}

export function createNewCodexChat(project = null) {
  const t = codexRuntime.t || ((key) => key)
  const nextTabId = codexRuntime.tabs?.nextTabId
  const id = typeof nextTabId === 'function' ? nextTabId() : `chat-${Date.now()}`
  const defaults = codexRuntime.lastDefaults || {}
  const configDefaults = codexRuntime.configDefaults || {}
  const effort = normalizeCodexReasoningEffort(defaults.effort || defaults.reasoningEffort || defaults.thoughtLevel) || null
  const sandboxMode = migrateSandboxValue(configDefaults.defaultSandboxMode) === 'read-only'
    ? 'read-only'
    : 'danger-full-access'
  return {
    id,
    name: t('chat.newChat'),
    sessionId: `codex-session-${id}-${Date.now()}`,
    cwd: project?.cwd || getActiveProject()?.cwd || '',
    createdAt: Date.now(),
    draftText: '',
    inputHistory: [],
    thinking: false,
    messages: [],
    currentAssistantId: null,
    metrics: null,
    model: String(defaults.model || '').trim() || null,
    reasoningEffort: effort,
    effort,
    runMode: sandboxMode,
    sandboxMode,
    networkAccessEnabled: configDefaults.defaultNetworkAccess !== false,
    webSearchMode: ['disabled', 'cached', 'live'].includes(configDefaults.defaultWebSearch) ? configDefaults.defaultWebSearch : 'disabled',
    _thinkingStart: null,
    _awaitingDone: false,
    cliSessionId: '',
    filePath: '',
    hasMoreHistory: false,
    currentPage: 0,
    pageSize: 60,
    _messagesLoaded: true,
    historyLoadGuard: buildHistoryLoadGuard(),
    _historyLoadDeferred: false,
    _historyLoadRequested: false,
  }
}

export function pushNewCodexChat(project = null) {
  const targetProject = project || getActiveProject()
  if (!targetProject) return null
  const chat = createNewCodexChat(targetProject)
  if (!Array.isArray(targetProject.chats)) targetProject.chats = []
  targetProject.chats.unshift(chat)
  if (codexRuntime.tabs?.activeId) codexRuntime.tabs.activeId.value = chat.id
  saveHistoryNow()
  codexRuntime.tabs?.scrollBottom?.(chat.id)
  return chat
}

// ── slash commands（CLI 报告 + 本地 skills）────────────────────────────────

export async function loadCodexSlashCommandsFor({ cwd, tab = null, t = null } = {}) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (!api || !cwd) return []
  const translate = typeof t === 'function' ? t : (codexRuntime.t || ((key) => key))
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
    const sid = tab?.cliSessionId || tab?.sessionId || undefined
    const remote = await api.codexListSlashCommands?.({ cwd, sessionId: sid }) || []
    for (const item of remote) {
      const name = String(item?.name || '').trim()
      if (!name) continue
      push(name, item?.description || translate('agent.codexCommand'))
    }
    const localSkills = await api.codexListLocalSkills?.({ cwd }) || {}
    for (const skill of [...(localSkills.system || []), ...(localSkills.project || [])]) {
      const name = String(skill?.name || '').trim()
      if (!name) continue
      push(name, translate('agent.skillPrefix') + (skill?.description || name))
    }
  } catch (_) {}
  codexRuntime.slashByCwd[cwd] = merged
  return merged
}

export function getCachedCodexSlashCommands(cwd = '') {
  return codexRuntime.slashByCwd[cwd] || []
}

export async function refreshCodexSlashCommands(ctx = {}) {
  const project = ctx.project || getActiveProject()
  const tab = ctx.tab || ctx.activeTab || getActiveTab()
  const cwd = project?.cwd || tab?.cwd || ''
  if (!cwd) return []
  return loadCodexSlashCommandsFor({ cwd, tab, t: ctx.t })
}

// ── metrics（仅推送；Codex 需要主动查询）────────────────────────────────────

export function getMetricsCallback() {
  return codexRuntime.metricsCallback
}

export async function refreshMetricsForChat(chat, reason = 'unknown') {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (!chat || !api?.codexAgentQueryMetrics) return
  const dedupKey = chat.cliSessionId || chat.sessionId
  const forceGitRefresh = String(reason).startsWith('done-retry:')
  if (dedupKey && !forceGitRefresh) {
    const sent = codexRuntime.metricsLastSent.get(dedupKey)
    if (sent && Date.now() - sent < METRICS_DEDUP_TTL_MS) return
    if (codexRuntime.metricsInFlight.has(dedupKey)) return
  }
  if (dedupKey) codexRuntime.metricsLastSent.set(dedupKey, Date.now())
  const requestSessionId = chat.sessionId
  const requestThinking = Boolean(chat.thinking)
  const project = findProjectForChat(chat) || getActiveProject()
  const promise = api.codexAgentQueryMetrics({
    sessionId: chat.sessionId,
    cliSessionId: chat.cliSessionId,
    filePath: chat.filePath,
    model: chat.model || chat.metrics?.model || codexRuntime.lastDefaults?.model || '',
    cwd: project?.cwd || chat.cwd || '',
    thinking: requestThinking,
    thinkingStart: chat._thinkingStart || 0,
    forceGitRefresh,
  })
  if (dedupKey) codexRuntime.metricsInFlight.set(dedupKey, promise)
  try {
    const result = await promise
    if (!result) return
    const tab = findChatBySessionId(requestSessionId)
    if (!tab) return
    const sameThinkingCycle = requestThinking === Boolean(tab.thinking)
    if (!sameThinkingCycle) return
    codexRuntime.metricsCallback?.({
      ...result,
      sessionId: tab.sessionId,
      thinking: Boolean(tab.thinking),
      // 旧实现只在查询结果且回合不在 thinking 时挂页脚（并顶替旧页脚）；标记来源供 adapter 判定。
      _codexMetricOrigin: tab.thinking ? 'live' : 'query',
    })
  } catch (_) {
  } finally {
    if (dedupKey && codexRuntime.metricsInFlight.get(dedupKey) === promise) {
      codexRuntime.metricsInFlight.delete(dedupKey)
    }
  }
}

export function clearCodexDoneMetricsRetry(sessionId = '') {
  if (!sessionId) return
  const timers = codexRuntime.doneMetricsRetryTimers.get(sessionId)
  if (Array.isArray(timers)) {
    for (const timer of timers) clearTimeout(timer)
  }
  codexRuntime.doneMetricsRetryTimers.delete(sessionId)
}

export function scheduleCodexDoneMetricsRefresh(sessionId = '') {
  if (!sessionId) return
  clearCodexDoneMetricsRetry(sessionId)
  const timers = METRICS_RETRY_DELAYS.map((delay, index) => setTimeout(() => {
    const tab = findChatBySessionId(sessionId)
    if (!tab) {
      clearCodexDoneMetricsRetry(sessionId)
      return
    }
    void refreshMetricsForChat(tab, `done-retry:${delay}`)
    if (index === METRICS_RETRY_DELAYS.length - 1) clearCodexDoneMetricsRetry(sessionId)
  }, delay))
  codexRuntime.doneMetricsRetryTimers.set(sessionId, timers)
}

// ── 激活会话时把模型对齐到当前 provider（beta.51）────────────────────────────

export async function alignCodexTabModelToActiveProvider(tab) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (!tab || !api) return
  if (!tab.cliSessionId && !tab.filePath) return
  const requestedModel = String(tab.model || tab.metrics?.model || '').trim()
  if (!requestedModel) return
  let stored
  let runtimeModel
  try {
    const getProviders = api.codexGetPublicProviders || api.codexGetProviders
    ;[stored, runtimeModel] = await Promise.all([
      getProviders?.() || Promise.resolve(null),
      api.codexGetModel?.() || Promise.resolve(''),
    ])
  } catch (_) {
    return
  }
  const providers = Array.isArray(stored) ? stored : (Array.isArray(stored?.providers) ? stored.providers : [])
  const activeIdx = Array.isArray(stored) ? 0 : (Number.isInteger(stored?.activeIdx) ? stored.activeIdx : 0)
  const activeProvider = activeIdx >= 0 && activeIdx < providers.length ? providers[activeIdx] : providers[0]
  const alternativeModels = Array.isArray(activeProvider?.alternativeModels)
    ? activeProvider.alternativeModels
    : (Array.isArray(activeProvider?.models) ? activeProvider.models.slice(1) : [])
  const resolved = resolveCodexSessionModel({
    requestedModel,
    activeModel: String(activeProvider?.model || '').trim(),
    alternativeModels,
    runtimeModel,
  })
  if (!resolved.remapped) return
  const current = getActiveTab()
  if (current !== tab || tab.thinking) return
  if (String(tab.model || tab.metrics?.model || '').trim() !== requestedModel) return
  tab.model = resolved.model
  tab.metrics = { ...(tab.metrics || {}), model: resolved.model }
  saveHistoryNow()
}

// ── 扫描摘要暂存（供壳的 buildChatFromSessionSummary → makeRestoredChat 恢复 Codex 字段）──

function stashKeyForSummary(summary) {
  return `sid:${summary?.cliSessionId || summary?.providerSessionId || summary?.id || ''}`
}

export function stashCodexScanSummary(summary) {
  if (!summary) return
  const keys = []
  if (summary.chatKey) keys.push(`key:${summary.chatKey}`)
  if (summary.cliSessionId || summary.providerSessionId || summary.id) {
    keys.push(stashKeyForSummary(summary))
  }
  if (summary.filePath) keys.push(`file:${String(summary.filePath).replace(/\\/g, '/')}`)
  for (const key of keys) codexRuntime.scanSummaryStash.set(key, summary)
}

export function findStashedScanSummary(c) {
  if (!c) return null
  const candidates = [
    c.cliSessionId ? `sid:${c.cliSessionId}` : '',
    c.cliSessionId ? `key:${c.cliSessionId}` : '',
    c.filePath ? `file:${String(c.filePath).replace(/\\/g, '/')}` : '',
  ].filter(Boolean)
  for (const key of candidates) {
    if (codexRuntime.scanSummaryStash.has(key)) return codexRuntime.scanSummaryStash.get(key)
  }
  return null
}

export function clearCodexScanStash() {
  codexRuntime.scanSummaryStash.clear()
  codexRuntime.scanGeneratedSessionIds.clear()
}
