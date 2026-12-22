import { computed, watch } from 'vue'
import { useClaudeAgentStream } from './composables/useClaudeAgentStream.js'
import { useClaudeTabs } from './composables/useClaudeTabs.js'
import { useClaudeHistory } from './composables/useClaudeHistory.js'
import { analyzeClaudeSessionIntegrity } from './utils/sessionIntegrity.mjs'
import { stripSystemContextTags } from '../agentCommon/utils/helpers.js'
import { playAskSound } from '../agentCommon/utils/playAskSound.js'
import { sendAgentDesktopNotification } from '../agentCommon/utils/desktopNotification.mjs'
import { getCwdBasename } from '../agentCommon/utils/projectTabSummary.mjs'
import {
  claudeRuntime,
  findChatByCliSessionId,
  findChatById,
  findChatBySessionId,
  findProjectForChat,
  findStashedClaudeScanSummary,
  getActiveProject,
  getActiveTab,
  getClaudeTabEffort,
  getClaudeTabModel,
  getInheritedClaudeRunMode,
  getProjects,
  normalizeClaudeModelTier,
  normalizeClaudeEffort,
  normalizeCwd,
  reconcileClaudeActiveRuns,
  refreshMetricsForChat,
  registerCliSessions,
  scheduleClaudeDoneMetricsRefresh,
  stashClaudeScanSummary,
} from './utils/claudePanelRuntime.mjs'
import {
  ensureTaskState,
  prepareTaskStateForUserTurn,
} from './composables/useClaudeTaskState.mjs'
import {
  markClaudeIdle,
  sanitizeClaudePersistedMetrics,
} from './utils/claudeRuntimeState.mjs'
import { makeClaudeToolMessage } from './utils/claudeToolMessage.mjs'
import { configureClaudeHistoryMessages } from './utils/claudeHistoryMessages.mjs'

const SESSION_PREFIX = 'session-'

function stripSessionPrefix(key) {
  const value = String(key || '')
  return value.startsWith(SESSION_PREFIX) ? value.slice(SESSION_PREFIX.length) : value
}

// ── 壳传参包装 ───────────────────────────────────────────────────────────

export function useClaudeShellHistory(opts = {}) {
  const shellMakeRestoredChat = opts.makeRestoredChat
  const wrappedMakeRestoredChat = (rawChat, messages) => (
    restoreClaudeChat(rawChat, messages, shellMakeRestoredChat)
  )
  const result = useClaudeHistory({
    ...opts,
    makeRestoredChat: wrappedMakeRestoredChat,
    getActiveProjectId: () => {
      const tab = getActiveTab()
      const project = findProjectForChat(tab)
      return project?.id || null
    },
    getActiveChatId: () => claudeRuntime.tabs?.activeId?.value || null,
  })
  const loadHistory = async () => {
    const restored = await result.loadHistory()
    registerCliSessions()
    return restored
  }
  claudeRuntime.history = { ...opts, ...result, loadHistory }
  return { ...result, loadHistory, flushOnUnload: result.flushHistoryOnUnload }
}

export function useClaudeShellTabs(opts = {}) {
  const result = useClaudeTabs(opts)
  claudeRuntime.tabs = { ...opts, ...result }
  const activeId = opts.activeId
  if (activeId) {
    watch(
      () => activeId.value || '',
      (id) => {
        if (!id) return
        const tab = findChatById(id)
        if (!tab) return
        requestAnimationFrame(() => {
          if (claudeRuntime.tabs?.activeId?.value !== id) return
          void refreshMetricsForChat(tab, 'switch-chat')
          void alignChatModelToActiveProvider(tab)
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
  }
  return result
}

export function useClaudeShellStream(opts = {}) {
  const allTabs = computed(() => (opts.projects?.value || []).flatMap(p => p?.chats || []))
  const stream = useClaudeAgentStream({
    ...opts,
    tabs: allTabs,
    createToolMessage: makeClaudeToolMessage(opts.nextMsgId || (() => Date.now())),
    onPendingApproval: ({ sessionId } = {}) => {
      const projectsList = opts.projects?.value || []
      const ownerProject = projectsList.find(p => (p?.chats || []).some(c => c.sessionId === sessionId)) || null
      const ownerTab = ownerProject?.chats?.find(c => c.sessionId === sessionId) || null
      const activeProjId = opts.getActiveProjectId?.()
      const activeTabObj = getActiveTab()
      const isBackgroundSession = (opts.isPanelActive?.value === false)
        || (ownerProject ? ownerProject.id !== activeProjId : false)
        || (sessionId ? activeTabObj?.sessionId !== sessionId : false)
      void playAskSound({ isBackgroundSession })
      sendAgentDesktopNotification({
        kind: 'ask',
        agentTitle: 'Claude Code',
        projectName: ownerProject?.name || getCwdBasename(ownerProject?.cwd || '') || '',
        sessionTitle: ownerTab?.title || ownerTab?.name || '',
        bodyText: opts.t ? opts.t('settings.desktopNotifyPendingApproval') : '等待权限确认',
        agentKey: 'claudeCode',
        projectId: ownerProject?.id || '',
        chatId: ownerTab?.id || '',
        chatKey: sessionId || '',
      })
    },
    onRunModeChanged() {
      opts.saveHistory?.()
    },
    onCompactBoundary(postTokens) {
      const tab = getActiveTab()
      if (!tab) return
      tab.metrics = { ...(tab.metrics || {}), contextUsage: postTokens }
      claudeRuntime.metricsCallback?.({
        sessionId: tab.sessionId,
        contextUsage: postTokens,
        thinking: Boolean(tab.thinking),
      })
    },
  })

  const rawOnAgentPermission = stream.onAgentPermission
  const onAgentPermission = (payload) => {
    const tab = payload?.sessionId ? findChatBySessionId(payload.sessionId) : null
    const requestId = payload?.msg?.id || payload?.msg?.request_id || payload?.msg?.requestId || payload?.msg?._requestId || null
    const result = rawOnAgentPermission?.(payload)
    const msg = (result && typeof result === 'object' ? result : null)
      || (requestId ? tab?.messages?.find(item => item?.role === 'tool' && item.requestId === requestId) : null)
      || tab?.messages?.[tab.messages.length - 1]
    if (msg && msg.role === 'tool' && payload?.sessionId && !msg.chatKey) {
      // 公共壳 respondPermission 依赖 message.chatKey
      msg.chatKey = payload.sessionId
    }
    return result
  }

  const rawOnAgentDone = stream.onAgentDone
  const onAgentDone = (payload) => {
    const result = rawOnAgentDone?.(payload)
    scheduleClaudeDoneMetricsRefresh(payload?.sessionId || '')
    return result
  }

  claudeRuntime.stream = { ...opts, ...stream }
  return {
    onAgentMessage: stream.onAgentMessage,
    onAgentDone,
    onAgentPermission,
    dispose() {},
    onAgentAskQuestion: stream.onAgentAskQuestion,
    onEarlyCliSession: stream.onEarlyCliSession,
  }
}

export function buildClaudeShellProfile(baseProfile) {
  return {
    ...baseProfile,
    composables: {
      stream: useClaudeShellStream,
      tabs: useClaudeShellTabs,
      history: useClaudeShellHistory,
    },
  }
}

// ── 恢复/扫描时补齐 Claude 专属字段 ──────────────────────────────────────

function normalizeClaudeShellRunMode(value) {
  if (value === 'ask_before_edits') return 'ask_before_edits'
  if (value === 'plan_mode' || value === 'plan') return 'plan_mode'
  return 'edit_automatically'
}

function applyRestoredClaudeFields(chat, rawChat, summary, { isSummaryBuild }) {
  const c = rawChat || {}
  const defaults = claudeRuntime.lastDefaults || {}

  if (summary) {
    const cliSessionId = summary.cliSessionId || summary.providerSessionId || summary.id || c.cliSessionId || ''
    const rawKey = String(summary.chatKey || '')
    if (rawKey) chat.sessionId = rawKey
    else if (c.sessionId) chat.sessionId = c.sessionId
    chat.cliSessionId = cliSessionId || chat.cliSessionId || ''
    const rawTitle = String(summary.title || summary.name || '')
    if (rawTitle) {
      chat.name = rawTitle.slice(0, 35).trim() + (rawTitle.length > 35 ? '...' : '')
    }
    chat.titleSource = summary.titleSource || (summary.isCustomTitle || summary._isCustomTitle ? 'provider' : '')
    chat._userRenamed = chat.titleSource === 'user' || Boolean(summary._userRenamed)
    chat.createdAt = summary.createdAt ?? c.createdAt ?? null
    chat.updatedAt = summary.updatedAt ?? c.updatedAt ?? null
    chat.filePath = summary.filePath || c.filePath || ''
    chat.cwd = summary.cwd || c.cwd || ''
    chat.fileSize = summary.fileSize ?? c.fileSize ?? null
    chat.model = summary.model || c.model || chat.model || String(defaults.model || '').trim() || null
    chat.effort = normalizeClaudeEffort(summary.effort || c.effort) || normalizeClaudeEffort(defaults.effort) || 'medium'
    chat.modelTier = normalizeClaudeModelTier(summary.modelTier ?? c.modelTier) || null
    chat.runMode = normalizeClaudeShellRunMode(getInheritedClaudeRunMode())
    chat._pendingSessionBinding = false
    chat.metrics = sanitizeClaudePersistedMetrics({}) || {}
    chat._messagesLoaded = false
  } else if (isSummaryBuild) {
    chat.cliSessionId = c.cliSessionId || chat.cliSessionId || ''
    chat.filePath = c.filePath || chat.filePath || ''
    chat.cwd = c.cwd || chat.cwd || ''
    chat.name = c.name || chat.name
    chat.titleSource = c.titleSource || (c._userRenamed ? 'user' : '')
    chat._userRenamed = Boolean(c._userRenamed)
    chat.model = c.model || String(defaults.model || '').trim() || null
    chat.effort = normalizeClaudeEffort(c.effort) || normalizeClaudeEffort(defaults.effort) || 'medium'
    chat.modelTier = normalizeClaudeModelTier(c.modelTier) || null
    chat.runMode = normalizeClaudeShellRunMode(c.runMode || getInheritedClaudeRunMode())
    chat._pendingSessionBinding = false
    chat.metrics = sanitizeClaudePersistedMetrics({}) || {}
    chat._messagesLoaded = !(chat.cliSessionId || chat.filePath)
  } else {
    chat.model = c.model || chat.model || null
    chat.effort = normalizeClaudeEffort(c.effort) || normalizeClaudeEffort(chat.effort) || null
    chat.modelTier = normalizeClaudeModelTier(c.modelTier) || null
    chat.runMode = normalizeClaudeShellRunMode(c.runMode || chat.runMode)
    chat.titleSource = c.titleSource || (c._userRenamed ? 'user' : '')
    chat._userRenamed = Boolean(c._userRenamed)
    chat._pendingSessionBinding = Boolean(c._pendingSessionBinding)
    chat.metrics = sanitizeClaudePersistedMetrics(chat.metrics)
  }

  chat.taskState = ensureTaskState({ taskState: c.taskState })
  chat._taskToolUseIds = new Set()
  return chat
}

function restoreClaudeChat(rawChat, messages, shellMakeRestoredChat) {
  const c = rawChat || {}
  const chat = shellMakeRestoredChat(rawChat, messages)
  const isSummaryBuild = !Array.isArray(c.messages) && !Array.isArray(c.inputHistory)
  const summary = isSummaryBuild ? findStashedClaudeScanSummary(c) : null
  return applyRestoredClaudeFields(chat, c, summary, { isSummaryBuild })
}

// ── 壳的 IPC 桥（公共壳经 window.electronAPI[profile.ipc[name]] 查找）──────────

const BRIDGE_NAMES = [
  'claudeShellScanSessions',
  'claudeShellGetSession',
  'claudeShellAgentQuery',
  'claudeShellOnAgentMetrics',
  'claudeShellRenameSession',
  'claudeShellDeleteSession',
  'claudeShellRespondPermission',
]
let installedBridges = []

function findSummaryForChat(chat, scanned) {
  if (!chat) return null
  const sid = chat.cliSessionId || ''
  const normalizedPath = String(chat.filePath || '').replace(/\\/g, '/')
  for (const summary of scanned || []) {
    if (sid && (summary.providerSessionId === sid || summary.cliSessionId === sid || summary.id === sid)) return summary
    if (normalizedPath && String(summary.filePath || '').replace(/\\/g, '/') === normalizedPath) return summary
    if (chat.sessionId && (summary.chatKey === chat.sessionId || `session-${summary.chatKey || ''}` === chat.sessionId)) return summary
  }
  return null
}

function schedulePostClaudeScan(project, scanned) {
  setTimeout(async () => {
    for (const chat of project?.chats || []) {
      const summary = findSummaryForChat(chat, scanned)
      if (!summary) continue
      if (summary.model && !chat.model) chat.model = summary.model
      if (summary.effort && !normalizeClaudeEffort(chat.effort)) chat.effort = normalizeClaudeEffort(summary.effort) || null
      if (summary.modelTier && !chat.modelTier) chat.modelTier = normalizeClaudeModelTier(summary.modelTier) || null
    }
    registerCliSessions()
    await reconcileClaudeActiveRuns()
    const active = getActiveTab()
    if (active) void refreshMetricsForChat(active, 'session-scan')
  }, 0)
}

async function handleScanSessions({ cwd } = {}) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (typeof api?.claudeScanProjectsSessions !== 'function') return {}
  const targetCwd = normalizeCwd(cwd)
  const project = getProjects().find(p => normalizeCwd(p.cwd) === targetCwd) || null
  let scanned
  try {
    scanned = await api.claudeScanProjectsSessions(cwd) || []
  } catch (_) {
    return {}
  }
  if (!Array.isArray(scanned)) return {}
  for (const summary of scanned) stashClaudeScanSummary(summary)
  const summaries = scanned.map(summary => {
    const cliSessionId = summary.cliSessionId || summary.providerSessionId || summary.id || ''
    const rawChatKey = String(summary.chatKey || '')
    return {
      chatKey: rawChatKey ? stripSessionPrefix(rawChatKey) : '',
      cliSessionId,
      filePath: summary.filePath || '',
      cwd: summary.cwd || cwd || '',
      title: summary.title || summary.name || '',
      updatedAt: summary.updatedAt || summary.createdAt || null,
      size: summary.fileSize || null,
    }
  })
  if (project) schedulePostClaudeScan(project, scanned)
  return { sessions: summaries }
}

async function handleGetSession({ cliSessionId, filePath } = {}) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (typeof api?.claudeReadSessionFileRange !== 'function') return { exists: false }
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
    const raw = await api.claudeReadSessionFileRange({ filePath: path, page: 0, pageSize: 60 })
    if (!raw?.messages?.length) return { exists: false }
    if (chat) {
      const integrity = analyzeClaudeSessionIntegrity(raw.messages)
      chat._sessionIntegrity = integrity
      chat._hasDanglingToolRecovery = Boolean(integrity.hasDanglingToolUse)
      if (integrity.hasDanglingToolUse) {
        markClaudeIdle(chat)
        chat._pendingSessionBinding = false
      }
      chat.hasMoreHistory = Boolean(raw.hasMore)
      chat.currentPage = 0
      chat.pageSize = 60
    }
    setTimeout(() => {
      const tab = (cliSessionId && findChatByCliSessionId(cliSessionId)) || chat
      if (tab) void refreshMetricsForChat(tab, 'history-loaded')
    }, 0)
    return { exists: true, events: raw.messages, meta: { truncated: false } }
  } catch (_) {
    return { exists: false }
  }
}

function imageDataUrl(img) {
  if (img?.dataUrl) return img.dataUrl
  if (img?.base64) return `data:${img.mediaType || 'image/png'};base64,${img.base64}`
  return ''
}

async function handleAgentQuery(payload = {}) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (typeof api?.claudeAgentQuery !== 'function') return { accepted: false, reason: 'claude_query_unavailable' }
  const tab = findChatBySessionId(payload.sessionId)
  if (!tab) return { accepted: false, reason: 'no_session' }
  const project = findProjectForChat(tab) || getActiveProject()
  prepareTaskStateForUserTurn(tab, { now: Date.now() })

  let finalPrompt = String(payload.prompt || '')
  const compactPart = tab._carryCompactSummary
  if (finalPrompt && !finalPrompt.startsWith('/') && compactPart) {
    finalPrompt = [
      '以下是上一会话压缩后的上下文摘要，请作为当前会话背景：',
      compactPart,
      '',
      '用户当前问题：',
      finalPrompt,
    ].join('\n')
    tab._carryCompactSummary = ''
  }

  const images = (Array.isArray(payload.images) ? payload.images : [])
    .map(img => ({
      dataUrl: imageDataUrl(img),
      mediaType: img?.mediaType || 'image/png',
      path: img?.path || '',
      name: img?.name || '',
      size: img?.size || 0,
    }))
    .filter(img => img.dataUrl)

  const claudePayload = {
    prompt: finalPrompt,
    images,
    cwd: project?.cwd || payload.cwd || '',
    sessionId: payload.sessionId,
    // MindCraft 会话名：主进程拼标签落盘 transcript，标题提取最优先读它
    sessionName: typeof tab.name === 'string' ? tab.name : '',
    model: payload.model || getClaudeTabModel(tab),
    effort: payload.effort || getClaudeTabEffort(tab),
    modelTier: normalizeClaudeModelTier(tab.modelTier) || undefined,
    runMode: normalizeClaudeShellRunMode(payload.runMode || tab.runMode),
    sessionInstruction: payload.sessionInstruction,
  }
  const result = await api.claudeAgentQuery(claudePayload)
  return result && typeof result === 'object' ? result : { accepted: true }
}

async function handleRenameSession({ sessionId, title } = {}) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (typeof api?.claudeRenameSession !== 'function') return { success: false, error: 'rename unavailable' }
  const chat = findChatByCliSessionId(sessionId)
  const project = findProjectForChat(chat) || getActiveProject()
  try {
    return await api.claudeRenameSession({
      sessionId,
      title,
      cwd: project?.cwd || chat?.cwd || '',
    })
  } catch (e) {
    return { success: false, error: e?.message || String(e) }
  }
}

async function handleDeleteSession({ chatKey, filePath, cliSessionId } = {}) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (typeof api?.claudeDeleteSessionFile !== 'function') return { ok: true }
  let path = String(filePath || '').trim()
  if (!path) {
    const chat = (chatKey && findChatBySessionId(chatKey))
      || (cliSessionId && findChatByCliSessionId(cliSessionId))
      || null
    path = chat?.filePath || ''
  }
  if (!path) return { ok: true }
  try {
    const result = await api.claudeDeleteSessionFile(path)
    if (result?.success === false || result?.ok === false) {
      return { ok: false, error: result?.error || result?.message || '' }
    }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e?.message || String(e) }
  }
}

async function handleRespondPermission({ sessionId, requestId, optionId } = {}) {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (typeof api?.claudePermissionResponse !== 'function') return { ok: false }
  const allowed = optionId === 'allow'
  try {
    const result = await api.claudePermissionResponse({ sessionId, requestId, allowed })
    const ok = result?.ok !== false && result?.success !== false
    const tab = findChatBySessionId(sessionId)
    const msg = (tab?.messages || []).find(
      m => m?.role === 'tool' && (m.requestId === requestId || m._lastPermissionRequestId === requestId),
    )
    if (msg) {
      msg.requestId = ''
      if (!ok) {
        msg.status = 'error'
        msg.toolError = msg.toolError || '权限请求已失效或会话已结束，请重新发送消息。'
        msg.expanded = true
      } else if (allowed) {
        msg.status = msg.toolUseId ? 'running' : 'done'
        if (!msg.toolUseId) msg.expanded = false
      } else if (msg.status === 'pending') {
        msg.status = 'denied'
        msg.expanded = false
      }
    }
    claudeRuntime.history?.saveHistory?.()
    return { ok }
  } catch (_) {
    return { ok: false }
  }
}

export function installClaudeShellBridges() {
  if (typeof window === 'undefined' || !window.electronAPI) return
  const api = window.electronAPI
  if (typeof window !== 'undefined') {
    configureClaudeHistoryMessages({
      getCwd: () => getActiveProject()?.cwd || '',
    })
  }
  const bridges = {
    claudeShellScanSessions: handleScanSessions,
    claudeShellGetSession: handleGetSession,
    claudeShellAgentQuery: handleAgentQuery,
    claudeShellOnAgentMetrics: (callback) => {
      claudeRuntime.metricsCallback = typeof callback === 'function' ? callback : null
      try {
        return api.onClaudeAgentMetrics?.((data) => {
          claudeRuntime.metricsCallback?.(data)
        })
      } catch (_) {
        return undefined
      }
    },
    claudeShellRenameSession: handleRenameSession,
    claudeShellDeleteSession: handleDeleteSession,
    claudeShellRespondPermission: handleRespondPermission,
  }
  for (const name of BRIDGE_NAMES) {
    const fn = bridges[name]
    try {
      if (Object.prototype.hasOwnProperty.call(api, name) && typeof api[name] === 'function') continue
      // 公共壳没有可注入的 invoke/listen 钩子（profile.ipc 只放桥名，壳直接查 window.electronAPI），
      // contextBridge 暴露的 electronAPI 是 frozen/non-extensible：这是绕开限制的临时桥，
      // Wave 3/D 阶段应在公共壳/profile 提供桥工厂后移除。
      const target = Object.isExtensible(api) ? api : Object.getPrototypeOf(api)
      if (!target || !Object.isExtensible(target)) continue
      if (Object.prototype.hasOwnProperty.call(target, name)) continue
      if (target !== api && typeof api[name] === 'function') continue
      Object.defineProperty(target, name, { value: fn, configurable: true, writable: true, enumerable: false })
      installedBridges.push({ target, name, value: fn })
    } catch (_) {}
  }
}

export function uninstallClaudeShellBridges() {
  for (const { target, name, value } of installedBridges) {
    try {
      if (target[name] === value) delete target[name]
    } catch (_) {
      // ignore
    }
  }
  installedBridges = []
  claudeRuntime.metricsCallback = null
}
