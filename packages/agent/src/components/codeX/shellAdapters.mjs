import { watch } from 'vue'
import { useCodexAgentStream } from './composables/useCodexAgentStream.js'
import { useCodexTabs } from './composables/useCodexTabs.js'
import { useCodexHistory } from './composables/useCodexHistory.js'
import {
  codexRuntime,
  findChatById,
  findChatBySessionId,
  findProjectForChat,
  findStashedScanSummary,
  getActiveProject,
  getActiveTab,
  getProjects,
  loadProjectSettings,
  normalizeCwd,
  reconcileCodexActiveRuns,
  refreshMetricsForChat,
  registerCliSessions,
  scheduleCodexDoneMetricsRefresh,
  alignCodexTabModelToActiveProvider,
  stashCodexScanSummary,
} from './utils/codexPanelRuntime.mjs'
import { claimCodexSessionForSend } from './utils/codexRuntimeState.mjs'
import { buildHistoryLoadGuard } from './utils/historyLoadSafety.mjs'
import { normalizeCodexReasoningEffort } from './utils/normalizeReasoningEffort.mjs'
import { migrateSandboxValue } from '../agentCommon/utils/sandboxHelpers.js'
import {
  loadCodexChatMessages,
  normalizeCodexFileChangeMessages,
} from './utils/codexHistoryMessages.mjs'
import { PLAN_MODE_INSTRUCTIONS } from './utils/codexPrompts.mjs'
import { findLatestActiveUpdatePlan } from './components/messages/tools/updatePlanOverview.mjs'
import { resolvePlanOverviewDismissedState } from './components/messages/tools/currentPlanOverviewState.mjs'

const SESSION_PREFIX = 'codex-session-'

function validWebSearch(value) {
  return ['disabled', 'cached', 'live'].includes(value) ? value : ''
}

function effectiveDefaults(overrides = {}) {
  const base = codexRuntime.configDefaults || {}
  const override = codexRuntime.optionsOverride || {}
  return { ...base, ...override, ...(overrides || {}) }
}

// ── 壳传参包装：捕获壳内部 refs/composables 并补齐 Codex 语义 ────────────────

export function useCodexShellHistory(opts = {}) {
  const shellMakeRestoredChat = opts.makeRestoredChat
  const wrappedMakeRestoredChat = (rawChat, messages) => (
    restoreCodexChat(rawChat, messages, shellMakeRestoredChat)
  )
  const result = useCodexHistory({
    ...opts,
    makeRestoredChat: wrappedMakeRestoredChat,
  })

  const syncEffortFields = () => {
    for (const project of getProjects()) {
      for (const chat of project?.chats || []) {
        if (!chat) continue
        if (chat.effort) {
          const normalized = normalizeCodexReasoningEffort(chat.effort)
          if (normalized && normalized !== chat.reasoningEffort) chat.reasoningEffort = normalized
        }
      }
    }
  }
  const saveHistory = (args) => {
    syncEffortFields()
    return result.saveHistory(args)
  }
  const flushOnUnload = () => {
    syncEffortFields()
    return result.flushOnUnload()
  }
  const loadHistory = async () => {
    const restored = await result.loadHistory()
    registerCliSessions()
    return restored
  }
  const returned = { ...result, saveHistory, flushOnUnload, loadHistory }
  codexRuntime.history = { ...opts, ...result, ...returned }
  return returned
}

export function useCodexShellTabs(opts = {}) {
  const result = useCodexTabs(opts)
  codexRuntime.tabs = { ...opts, ...result }
  const activeId = opts.activeId
  if (activeId) {
    watch(
      () => activeId.value || '',
      (id) => {
        if (!id) return
        const tab = findChatById(id)
        if (!tab) return
        requestAnimationFrame(() => {
          if (codexRuntime.tabs?.activeId?.value === id) {
            void alignCodexTabModelToActiveProvider(tab)
            void refreshMetricsForChat(tab, 'switch-chat')
          }
        })
      },
      { immediate: true },
    )
    watch(
      () => {
        const tab = findChatById(activeId.value)
        return [
          activeId.value || '',
          tab?.sessionId || '',
          tab?.cliSessionId || '',
          Boolean(tab?.thinking),
          tab?._thinkingStart || 0,
        ].join('\u0000')
      },
      () => {
        const tab = getActiveTab()
        if (!tab) return
        requestAnimationFrame(() => { void refreshMetricsForChat(tab, 'active-tab-state-watch') })
      },
      { immediate: true },
    )
    watch(
      () => {
        const tab = getActiveTab()
        const raw = findLatestActiveUpdatePlan(tab?.messages || [])
        return raw?.sourceMessageId ?? null
      },
      (nextSourceMessageId) => {
        codexRuntime.planDismissedSourceMessageId.value = resolvePlanOverviewDismissedState({
          previousDismissedSourceMessageId: codexRuntime.planDismissedSourceMessageId.value,
          nextSourceMessageId,
        })
      },
      { immediate: true },
    )
  }
  return result
}

export function useCodexShellStream(opts = {}) {
  const stream = useCodexAgentStream({
    ...opts,
    onCompactBoundary(postTokens) {
      const tab = getActiveTab()
      if (!tab) return
      tab.metrics = { ...(tab.metrics || {}), contextUsage: postTokens }
      codexRuntime.metricsCallback?.({ sessionId: tab.sessionId, contextUsage: postTokens, _codexMetricOrigin: 'push' })
    },
  })
  const onAgentDone = (payload) => {
    const result = stream.onAgentDone(payload)
    scheduleCodexDoneMetricsRefresh(payload?.sessionId || '')
    return result
  }
  codexRuntime.stream = { ...opts, ...stream }
  return {
    onAgentMessage: stream.onAgentMessage,
    onAgentDone,
    onAgentPermission: () => false,
    dispose() {},
  }
}

// ── 恢复/扫描时补齐 Codex 专属字段 ───────────────────────────────────────────

function applyRestoredCodexFields(chat, rawChat, summary, { isSummaryBuild }) {
  const c = rawChat || {}
  if (summary) {
    const providerSessionId = summary.providerSessionId || summary.cliSessionId || summary.id || c.cliSessionId || ''
    const summaryChatKey = String(summary.chatKey || '')
    if (summaryChatKey) {
      chat.sessionId = summaryChatKey
      chat.id = `chat-${summaryChatKey}`
    } else {
      const key = `sid:${providerSessionId}`
      let generated = codexRuntime.scanGeneratedSessionIds.get(key)
      if (!generated) {
        const next = codexRuntime.tabs?.nextTabId?.() || `${Date.now()}`
        generated = `codex-session-${next}-${Date.now()}`
        codexRuntime.scanGeneratedSessionIds.set(key, generated)
      }
      chat.sessionId = generated
      chat.id = `chat-${providerSessionId || Date.now()}`
    }
    chat.cliSessionId = providerSessionId || chat.cliSessionId
    chat.name = summary.name || summary.title || chat.name
    chat.titleSource = summary.titleSource || (summary._isCustomTitle ? 'provider' : '')
    chat._userRenamed = summary.titleSource === 'user' || Boolean(summary._userRenamed)
    chat.createdAt = summary.createdAt ?? c.createdAt ?? null
    chat.updatedAt = summary.updatedAt ?? c.updatedAt ?? null
    chat.filePath = summary.filePath || c.filePath || ''
    chat.cwd = summary.cwd || c.cwd || ''
    chat.fileSize = summary.fileSize ?? c.fileSize ?? null
    chat.model = summary.model || c.model || chat.model || null
  } else if (isSummaryBuild) {
    let sessionId = String(c.sessionId || chat.sessionId || '')
    if (sessionId.startsWith(SESSION_PREFIX)) sessionId = sessionId.slice(SESSION_PREFIX.length)
    if (sessionId) {
      chat.sessionId = sessionId
      if (c.id) chat.id = c.id
    }
    chat.cliSessionId = c.cliSessionId || chat.cliSessionId || ''
  }

  const effortSource = summary?.reasoningEffort || c.reasoningEffort || c.effort || ''
  const effort = normalizeCodexReasoningEffort(effortSource) || ''
  chat.reasoningEffort = effort || null
  chat.effort = effort || normalizeCodexReasoningEffort(chat.effort) || null

  const defaults = effectiveDefaults()
  chat.sandboxMode = migrateSandboxValue(c.sandboxMode || c.sandboxLevel)
    || migrateSandboxValue(defaults.defaultSandboxMode)
    || 'danger-full-access'
  chat.networkAccessEnabled = typeof c.networkAccessEnabled === 'boolean'
    ? c.networkAccessEnabled
    : defaults.defaultNetworkAccess !== false
  chat.webSearchMode = validWebSearch(c.webSearchMode) || validWebSearch(defaults.defaultWebSearch) || 'disabled'

  const historyLoadGuard = buildHistoryLoadGuard({
    fileSize: c.fileSize ?? summary?.fileSize,
    ...(summary?.historyLoadGuard || c.historyLoadGuard || {}),
  })
  chat.historyLoadGuard = historyLoadGuard
  chat._historyLoadRequested = false
  chat._historyLoadDeferred = Boolean(chat.filePath)
    && codexRuntime.safeModeEnabled
    && historyLoadGuard.shouldDefer

  const summaryResumeAllowed = summary ? summary.resumeAllowed !== false : null
  const baseAllowed = summary
    ? summaryResumeAllowed
    : (c._resumeAllowed !== false && c.resumeAllowed !== false)
  const scanClaimed = String(chat.sessionId || '').startsWith('codex::scan-')
  const claimed = summary
    ? Boolean(summaryResumeAllowed && scanClaimed)
    : Boolean(c._resumeClaimed)
  chat._resumeClaimed = claimed
  chat._resumeAllowed = baseAllowed && (!scanClaimed || claimed)

  chat.hasMoreHistory = Boolean(chat.filePath) || Boolean(c.hasMoreHistory)
  chat.currentPage = 0
  chat.pageSize = 60
  if (Array.isArray(chat.messages)) normalizeCodexFileChangeMessages(chat.messages)
  return chat
}

function restoreCodexChat(rawChat, messages, shellMakeRestoredChat) {
  const c = rawChat || {}
  const chat = shellMakeRestoredChat(rawChat, messages)
  const isSummaryBuild = !Array.isArray(c.messages) && !Array.isArray(c.inputHistory)
  const summary = isSummaryBuild ? findStashedScanSummary(c) : null
  return applyRestoredCodexFields(chat, c, summary, { isSummaryBuild })
}

// ── 壳的 IPC 桥（公共壳经 window.electronAPI[profile.ipc[name]] 查找）──────────

const BRIDGE_NAMES = [
  'codexShellScanSessions',
  'codexShellGetSession',
  'codexShellAgentQuery',
  'codexShellOnAgentMetrics',
]
let installedBridges = []

export function buildCodexShellProfile(baseProfile) {
  const hiddenRunMode = {
    id: 'default',
    labelKey: 'agent.execMode',
    queryValue: 'danger-full-access',
  }
  return {
    ...baseProfile,
    runModes: [hiddenRunMode],
    defaultRunMode: 'default',
    toolbar: { ...(baseProfile.toolbar || {}), runMode: false },
    query: { ...(baseProfile.query || {}), runModeField: 'sandboxMode' },
  }
}

function findSummaryForChat(chat, scanned) {
  if (!chat) return null
  const sid = chat.cliSessionId || ''
  const normalizedPath = String(chat.filePath || '').replace(/\\/g, '/')
  for (const summary of scanned || []) {
    if (sid && (summary.providerSessionId === sid || summary.cliSessionId === sid || summary.id === sid)) return summary
    if (normalizedPath && String(summary.filePath || '').replace(/\\/g, '/') === normalizedPath) return summary
    if (chat.sessionId && summary.chatKey === chat.sessionId) return summary
  }
  return null
}

function schedulePostScan(project, scanned) {
  setTimeout(async () => {
    let changed = false
    for (const chat of project?.chats || []) {
      const summary = findSummaryForChat(chat, scanned)
      if (!summary) continue
      if (!chat.model && summary.model) { chat.model = summary.model; changed = true }
      const effort = normalizeCodexReasoningEffort(summary.reasoningEffort || chat.reasoningEffort)
      if (effort && chat.reasoningEffort !== effort) {
        chat.reasoningEffort = effort
        chat.effort = effort
        changed = true
      }
      const guard = buildHistoryLoadGuard({
        fileSize: summary.fileSize ?? summary.fileSize ?? chat.fileSize,
        ...(summary.historyLoadGuard || {}),
      })
      const prevGuard = chat.historyLoadGuard || {}
      if (prevGuard.shouldDefer !== guard.shouldDefer || prevGuard.fileSize !== guard.fileSize) {
        chat.historyLoadGuard = guard
        changed = true
      }
      if (!chat._historyLoadRequested) {
        const deferred = Boolean(chat.filePath) && codexRuntime.safeModeEnabled && guard.shouldDefer
        if (chat._historyLoadDeferred !== deferred) {
          chat._historyLoadDeferred = deferred
          changed = true
        }
      }
      if (summary.resumeAllowed === false && chat._resumeAllowed !== false) {
        chat._resumeAllowed = false
        changed = true
      }
    }
    registerCliSessions()
    if (project && !project._settingsLoaded) {
      project._settingsLoaded = true
      void loadProjectSettings(project)
    }
    await reconcileCodexActiveRuns()
    const active = getActiveTab()
    if (active) void refreshMetricsForChat(active, 'session-scan')
    if (active && active.filePath && !active._messagesLoaded && !active._loadingMessages
      && !(active.messages || []).length && !active._historyLoadDeferred) {
      active._loadingMessages = true
      try {
        const loaded = await loadCodexChatMessages(active)
        if (loaded) void refreshMetricsForChat(active, 'history-loaded')
      } catch (_) {
      } finally {
        active._loadingMessages = false
      }
    }
    if (changed) codexRuntime.history?.saveHistory?.()
  }, 0)
}

async function handleScanSessions({ cwd } = {}) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (!api?.codexListSessionsByCwd) return {}
  const targetCwd = normalizeCwd(cwd)
  const project = getProjects().find(p => normalizeCwd(p.cwd) === targetCwd)
  if (!project) return {}
  let scanned
  try {
    scanned = await api.codexListSessionsByCwd(cwd) || []
  } catch (_) {
    return {}
  }
  if (!Array.isArray(scanned)) return {}
  for (const summary of scanned) stashCodexScanSummary(summary)
  const summaries = scanned.map(summary => ({
    chatKey: summary.chatKey || '',
    cliSessionId: summary.providerSessionId || summary.cliSessionId || summary.id || '',
    filePath: summary.filePath || '',
    cwd: summary.cwd || cwd,
    title: summary.name || summary.title || '',
    updatedAt: summary.updatedAt || summary.createdAt || null,
    size: summary.fileSize || null,
  }))
  schedulePostScan(project, scanned)
  return { sessions: summaries }
}

async function handleGetSession({ cliSessionId, filePath } = {}) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (!api?.codexReadSessionFileRange) return { exists: false }
  let path = String(filePath || '').trim()
  let chat = null
  for (const project of getProjects()) {
    chat = (project.chats || []).find(c => (cliSessionId && c.cliSessionId === cliSessionId)
      || (filePath && c.filePath === filePath)) || null
    if (chat) break
  }
  if (!path && chat?.filePath) path = chat.filePath
  if (!path) return { exists: false }
  try {
    const raw = await api.codexReadSessionFileRange({ filePath: path, page: 0, pageSize: 60 })
    if (!raw?.messages?.length) return { exists: false }
    setTimeout(() => {
      const tab = (cliSessionId && findChatBySessionId(cliSessionId))
        || chat
        || getProjects().flatMap(p => p.chats || []).find(c => c.filePath === path)
      if (tab) void refreshMetricsForChat(tab, 'history-loaded')
    }, 0)
    return { exists: true, events: raw.messages, meta: { truncated: false } }
  } catch (_) {
    return { exists: false }
  }
}

function imageDataUrl(img) {
  if (img?.dataUrl) return img.dataUrl
  if (img?.base64) {
    const mediaType = img.mediaType || 'image/png'
    return `data:${mediaType};base64,${img.base64}`
  }
  return ''
}

async function handleAgentQuery(payload = {}) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (!api?.codexAgentQuery) return { accepted: false, reason: 'codex_query_unavailable' }
  const tab = findChatBySessionId(payload.sessionId)
  if (!tab) return { accepted: false, reason: 'no_session' }
  const project = findProjectForChat(tab) || getActiveProject()
  const defaults = effectiveDefaults()

  if (!tab.sandboxMode) {
    tab.sandboxMode = migrateSandboxValue(defaults.defaultSandboxMode) || 'danger-full-access'
  }
  if (typeof tab.networkAccessEnabled !== 'boolean') {
    tab.networkAccessEnabled = defaults.defaultNetworkAccess !== false
  }
  if (!tab.webSearchMode) {
    tab.webSearchMode = validWebSearch(defaults.defaultWebSearch) || 'disabled'
  }
  if (!tab.model) tab.model = String(codexRuntime.lastDefaults?.model || '').trim() || null
  if (!tab.reasoningEffort) {
    tab.reasoningEffort = normalizeCodexReasoningEffort(tab.effort || codexRuntime.lastDefaults?.effort) || null
  }

  const claim = await claimCodexSessionForSend(tab, api.codexClaimCliSession)
  if (!claim.ok) {
    const fallback = codexRuntime.t?.('agent.codexSessionClaimFailed') || '无法接管该 Codex 会话'
    return { accepted: false, reason: 'session_claim_failed', error: claim.error || fallback }
  }
  if (tab.sessionId && tab.cliSessionId) {
    try { api.codexRegisterCliSessions?.({ [tab.sessionId]: tab.cliSessionId }) } catch (_) {}
  }

  let finalPrompt = String(payload.prompt || '')
  if (tab._carryCompactSummary) {
    finalPrompt = `以下是上一会话压缩后的上下文摘要，请作为当前会话背景：\n${tab._carryCompactSummary}\n\n用户当前问题：\n${finalPrompt}`
    tab._carryCompactSummary = ''
  }
  const suppressPlan = codexRuntime.suppressPlanInjection
  codexRuntime.suppressPlanInjection = false
  if (codexRuntime.planModeActive && !suppressPlan) {
    finalPrompt = `${PLAN_MODE_INSTRUCTIONS}\n\n---\n\n${finalPrompt}`
  }
  const instruction = payload.sessionInstruction
  if (instruction?.enabled) {
    try {
      const block = await api.buildSessionInstructionPrompt?.(instruction)
      if (block) finalPrompt = [block, '', '用户当前请求：', finalPrompt].join('\n')
    } catch (_) {}
  }

  const images = (Array.isArray(payload.images) ? payload.images : [])
    .map(img => ({
      dataUrl: imageDataUrl(img),
      mediaType: img?.mediaType || 'image/png',
      path: img?.path || '',
      name: img?.name || '',
      size: img?.size || 0,
    }))
    .filter(img => img.dataUrl || img.path)

  // contextBridge 只能结构化克隆纯对象；projects/chats 来自 Vue 响应式数组，
  // 直接传 project.additionalDirectories（Proxy）会在 IPC 前抛 "An object could not be cloned"，
  // 发送静默失败（主进程收不到 codexAgentQuery）。逐字段拷成纯值再发给主进程。
  const additionalDirectories = Array.isArray(project?.additionalDirectories)
    ? project.additionalDirectories.map(item => String(item || '')).filter(Boolean)
    : []
  const codexPayload = {
    prompt: finalPrompt,
    images,
    cwd: String(project?.cwd || payload.cwd || ''),
    sessionId: String(payload.sessionId || ''),
    sessionName: typeof tab.name === 'string' ? tab.name : '',
    sandboxMode: String(tab.sandboxMode || ''),
    networkAccessEnabled: Boolean(tab.networkAccessEnabled),
    webSearchMode: String(tab.webSearchMode || ''),
    model: String(tab.model || ''),
    reasoningEffort: normalizeCodexReasoningEffort(tab.effort || tab.reasoningEffort),
    additionalDirectories,
    cliSessionId: String(tab.cliSessionId || payload.cliSessionId || ''),
  }
  const result = await api.codexAgentQuery(codexPayload)
  return result
}

export function installCodexShellBridges() {
  if (typeof window === 'undefined' || !window.electronAPI) return
  const api = window.electronAPI
  const bridges = {
    codexShellScanSessions: handleScanSessions,
    codexShellGetSession: handleGetSession,
    codexShellAgentQuery: handleAgentQuery,
    codexShellOnAgentMetrics: (callback) => {
      codexRuntime.metricsCallback = typeof callback === 'function' ? callback : null
      try {
        return api.onCodexAgentMetrics?.((data) => {
          // 推送载荷统一标注来源；壳/adapter 据此不在推送时挂页脚。
          const payload = data && typeof data === 'object' ? { ...data, _codexMetricOrigin: 'push' } : data
          codexRuntime.metricsCallback?.(payload)
        })
      } catch (_) {
        return undefined
      }
    },
  }
  for (const name of BRIDGE_NAMES) {
    const fn = bridges[name]
    try {
      if (Object.prototype.hasOwnProperty.call(api, name) && typeof api[name] === 'function') continue
      // 公共壳没有可注入的 invoke/listen 钩子（profile.ipc 只放桥名，壳直接查 window.electronAPI），
      // contextBridge 暴露的 electronAPI 又是 frozen/non-extensible：这是绕开限制的临时桥，
      // Wave 3/D 阶段应在公共壳/profile 提供桥工厂或原生 Codex IPC 声明后移除。
      const target = Object.isExtensible(api) ? api : Object.getPrototypeOf(api)
      if (!target || !Object.isExtensible(target)) continue
      if (Object.prototype.hasOwnProperty.call(target, name)) continue
      if (target !== api && typeof api[name] === 'function') continue
      Object.defineProperty(target, name, { value: fn, configurable: true, writable: true, enumerable: false })
      installedBridges.push({ target, name, value: fn })
    } catch (_) {}
  }
}

export function uninstallCodexShellBridges() {
  for (const { target, name, value } of installedBridges) {
    try {
      if (target[name] === value) delete target[name]
    } catch (_) {}
  }
  installedBridges = []
  codexRuntime.metricsCallback = null
}
