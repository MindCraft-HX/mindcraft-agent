import { getLiveAppPreferences } from '../../../settings/appPreferences.mjs'
import { AGENT_DEFINITIONS, getAgent } from '../../../registry/agentRegistry.js'
import { getCwdBasename } from './projectTabSummary.mjs'

export const JUMP_TO_SESSION_EVENT = 'mindcraft-jump-to-session'

const DEDUPE_MS = 2000
const MAX_RECENT_KEYS = 64
const MAX_JUMP_CALLBACKS = 32
const _recentBannerAt = new Map()
const _jumpCallbacksByToastId = new Map()
let _boundApiRef = null
let _unsubToastClick = null

const PLACEHOLDER_PROJECT_NAMES = new Set([
  '新项目',
  'new project',
  '未选择文件夹',
  'no folder selected',
  'untitled',
  'untitled project',
])

const PLACEHOLDER_SESSION_TITLES = new Set([
  '新项目',
  'new project',
])

function pruneRecent(now) {
  for (const [k, ts] of _recentBannerAt) {
    if (now - ts > DEDUPE_MS) _recentBannerAt.delete(k)
  }
  while (_recentBannerAt.size > MAX_RECENT_KEYS) {
    const oldest = _recentBannerAt.keys().next().value
    _recentBannerAt.delete(oldest)
  }
}

function registerJumpCallback(toastId, onJump) {
  if (!toastId || typeof onJump !== 'function') return
  _jumpCallbacksByToastId.set(toastId, onJump)
  while (_jumpCallbacksByToastId.size > MAX_JUMP_CALLBACKS) {
    const oldest = _jumpCallbacksByToastId.keys().next().value
    _jumpCallbacksByToastId.delete(oldest)
  }
}

function handleToastClickedPayload(payload = {}) {
  const toastId = payload?.toastId || ''
  if (toastId && _jumpCallbacksByToastId.has(toastId)) {
    const fn = _jumpCallbacksByToastId.get(toastId)
    _jumpCallbacksByToastId.delete(toastId)
    try { fn() } catch (_) {}
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    const detail = {
      agentKey: payload?.agentKey || '',
      projectId: payload?.projectId || '',
      chatId: payload?.chatId || '',
      chatKey: payload?.chatKey || '',
    }
    if (payload?.cwd) detail.cwd = payload.cwd
    try {
      const EventCtor = typeof CustomEvent === 'function'
        ? CustomEvent
        : class { constructor(type, init) { this.type = type; this.detail = init?.detail } }
      window.dispatchEvent(new EventCtor(JUMP_TO_SESSION_EVENT, { detail }))
    } catch (_) {}
  }
}

function ensureToastClickSubscription() {
  if (typeof window === 'undefined') return
  const api = window.electronAPI
  if (!api || typeof api.onDesktopToastClicked !== 'function') return
  if (_boundApiRef === api && typeof _unsubToastClick === 'function') return
  if (typeof _unsubToastClick === 'function') {
    try { _unsubToastClick() } catch (_) {}
  }
  _boundApiRef = api
  _unsubToastClick = api.onDesktopToastClicked((payload) => {
    handleToastClickedPayload(payload)
  })
}

/**
 * 提取真实项目目录名（优先取 basename(cwd)，彻底屏蔽无区分度的 "新项目" / "New Project"）。
 */
export function resolveNotificationProjectName({ cwd = '', projectName = '' } = {}) {
  const folderName = getCwdBasename(String(cwd || '').trim())
  if (folderName) return folderName
  const trimmed = String(projectName || '').trim()
  if (!trimmed) return ''
  if (PLACEHOLDER_PROJECT_NAMES.has(trimmed.toLowerCase())) return ''
  return trimmed
}

/**
 * 提取可读会话标题（过滤空白与误回退的 "新项目"）。
 */
export function resolveNotificationSessionTitle({
  sessionTitle = '',
  fallbackTitle = '',
} = {}) {
  const candidate = String(sessionTitle || '').replace(/\s+/g, ' ').trim()
  if (candidate && !PLACEHOLDER_SESSION_TITLES.has(candidate.toLowerCase())) {
    return candidate
  }
  return String(fallbackTitle || '').replace(/\s+/g, ' ').trim()
}

/**
 * 从消息列表提取单行高价值摘要（去除系统标签、代码块头、Markdown 符号与多余换行）。
 */
export function cleanNotificationSummaryText(raw = '', maxLen = 78) {
  let text = String(raw || '')
  if (!text) return ''
  // 剥离 <system-reminder> / <ide_...> 等系统注入块
  text = text
    .replace(/<(system-reminder|ide_[a-z0-9_]+|user-prompt-submit-hook)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/```[a-zA-Z0-9_-]*\n?/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*[-*>]\s+/gm, '')

  const lines = text
    .split(/\r?\n/)
    .map(line => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  if (!lines.length) return ''

  // 若首行仅是短短两三字小标题（如“总结”），拼接下一句形成完整信息
  let picked = lines[0]
  if (picked.length <= 6 && lines.length > 1) {
    picked = `${picked.replace(/[：:]+$/, '')}：${lines[1]}`
  }
  return picked.length > maxLen ? `${picked.slice(0, maxLen - 1)}…` : picked
}

export function extractLatestTurnSummary(messages = [], kind = 'done') {
  if (!Array.isArray(messages) || messages.length === 0) return ''
  if (kind === 'error') {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (!m) continue
      if (m.role === 'system' && m.text) {
        return cleanNotificationSummaryText(String(m.text).replace(/^⚠️\s*/, ''))
      }
      if (m.role === 'tool' && m.toolError) {
        return cleanNotificationSummaryText(m.toolError)
      }
    }
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (!m) continue
    if (m.role === 'assistant') {
      const rawText = typeof m.text === 'string' && m.text.trim()
        ? m.text
        : (Array.isArray(m.content)
            ? m.content.filter(b => b?.type === 'text' && b.text).map(b => b.text).join('\n')
            : '')
      const cleaned = cleanNotificationSummaryText(rawText)
      if (cleaned) return cleaned
    }
  }
  return ''
}

export function formatPermissionSummary({
  toolName = '',
  bashCmd = '',
  filePath = '',
  description = '',
  isZh = true,
} = {}) {
  const cleanTool = String(toolName || '').trim()
  const cmd = cleanNotificationSummaryText(bashCmd, 54)
  const fileBase = getCwdBasename(filePath)
  if (cleanTool && cmd) {
    return isZh ? `请求执行 ${cleanTool}：${cmd}` : `Requesting ${cleanTool}: ${cmd}`
  }
  if (cleanTool && fileBase) {
    return isZh ? `请求操作 ${cleanTool}：${fileBase}` : `Requesting ${cleanTool}: ${fileBase}`
  }
  if (description) {
    return cleanNotificationSummaryText(description, 76)
  }
  if (cleanTool) {
    return isZh ? `请求执行 ${cleanTool}` : `Requesting ${cleanTool}`
  }
  return ''
}

/**
 * 构造幂等去重键：同一会话同一轮次/请求防重，但不同子会话并发完成绝不误吞。
 */
export function buildNotificationEventKey({
  eventKey = '',
  kind = 'done',
  subKind = '',
  agentKey = '',
  chatKey = '',
  projectId = '',
  turnId = '',
  runId = '',
  requestId = '',
} = {}) {
  const explicit = String(eventKey || '').trim()
  if (explicit) return explicit
  const k = String(subKind || kind || 'done').trim()
  const agent = String(agentKey || 'agent').trim()
  const session = String(chatKey || projectId || 'global').trim()
  const token = String(requestId || turnId || runId || '').trim()
  return token ? `${k}::${agent}::${session}::${token}` : `${k}::${agent}::${session}`
}

/**
 * 判断当前路由 hash 是否处于智能体会话工作区。
 */
export function isAgentSessionRouteHash(routeHash = '') {
  const hash = String(routeHash || '').trim()
  if (!hash) return true
  const pathPart = hash.replace(/^#/, '').split('?')[0]
  if (!pathPart || pathPart === '/' || pathPart === '/main') return true
  if (pathPart === '/main/codeHub') return true
  for (const def of AGENT_DEFINITIONS) {
    if (def?.routeAlias && pathPart === `/main/${def.routeAlias}`) return true
  }
  return false
}

function detectCurrentTheme() {
  if (typeof document === 'undefined') return ''
  try {
    const el = document.querySelector?.('.cc-theme-dark, .cc-theme-blue, .cc-theme-brown, .cc-theme-light')
      || document.documentElement
      || document.body
    const cls = String(el?.className || '')
    const m = cls.match(/cc-theme-(dark|blue|brown|light)/)
    if (m) return m[1]
  } catch (_) {}
  try {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('claude-theme') : ''
    if (saved && ['dark', 'blue', 'brown', 'light'].includes(saved)) return saved
  } catch (_) {}
  return ''
}

function detectSettingsOverlayOpen() {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return false
  try {
    return Boolean(document.querySelector('.shared-settings-overlay'))
  } catch (_) {
    return false
  }
}

/**
 * 100% 稳定可控的桌面通知触发判定：
 * - 设置关闭且非强制预览 -> 不弹；
 * - ① 主窗口最小化 / 隐藏到托盘 / 失焦（不在前台） -> 必弹；
 * - ② 主窗口虽在前台聚焦，但触发会话不是用户当前正盯着看的活跃会话
 *     （isBackgroundSession / 切到了别的智能体 / 停留在首页或插件页 / 打开了设置弹窗） -> 必弹；
 * - 仅当主窗口聚焦 且 用户正停留在该会话画面内时免打扰不弹。
 */
export function shouldShowDesktopNotification({
  desktopNotificationEnabled = true,
  force = false,
  isBackgroundSession = false,
  agentKey = '',
  activeAgentKey = '',
  routeHash = '',
  isSettingsOverlayOpen = false,
  documentHidden = false,
  windowFocused = true,
} = {}) {
  if (force) return true
  if (desktopNotificationEnabled === false) return false
  if (documentHidden || !windowFocused) return true
  if (isBackgroundSession) return true
  if (isSettingsOverlayOpen) return true
  if (agentKey && activeAgentKey && agentKey !== activeAgentKey) return true
  if (routeHash && !isAgentSessionRouteHash(routeHash)) return true
  return false
}

function resolveDefaultStatusLabel(kind, subKind) {
  const sk = String(subKind || kind || 'done').toLowerCase()
  if (sk === 'question') return '💬 等待回答问题'
  if (sk === 'plan') return '📋 等待方案审批'
  if (sk === 'ask' || sk === 'permission') return '⏳ 等待权限确认'
  if (sk === 'error' || sk === 'failed' || sk === 'interrupted') return '⚠ 执行异常'
  return '✓ 任务已完成'
}

/**
 * 发送桌面右下角高颜值悬浮通知卡（主进程 desktopToastWindow 托管）；
 * 在无 Electron preload 的纯单元测试环境下兼容回退到 window.Notification mock。
 */
export function sendAgentDesktopNotification({
  kind = 'done',
  subKind = '',
  agentTitle = '',
  projectName = '',
  cwd = '',
  sessionTitle = '',
  statusLabel = '',
  summaryText = '',
  bodyText = '',
  agentKey = '',
  projectId = '',
  chatId = '',
  chatKey = '',
  turnId = '',
  runId = '',
  requestId = '',
  eventKey = '',
  durationMs = undefined,
  theme = '',
  onJump = null,
  isBackgroundSession = false,
  forceWhenFocused = false,
  isPreview = false,
  now = Date.now,
} = {}) {
  try {
    const prefs = getLiveAppPreferences()
    const force = Boolean(forceWhenFocused || isPreview)
    if (!isPreview && prefs.desktopNotificationEnabled === false) return false
    if (typeof window === 'undefined') return false

    const docHidden = typeof document !== 'undefined' ? Boolean(document.hidden) : false
    const winFocused = typeof document !== 'undefined' && typeof document.hasFocus === 'function'
      ? Boolean(document.hasFocus())
      : true
    const activeAgentKey = typeof window.__mindcraftActiveAgentKey === 'string'
      ? window.__mindcraftActiveAgentKey
      : ''
    const routeHash = typeof window.location?.hash === 'string' ? window.location.hash : ''
    const isSettingsOverlayOpen = detectSettingsOverlayOpen()

    const allowed = shouldShowDesktopNotification({
      desktopNotificationEnabled: prefs.desktopNotificationEnabled,
      force,
      isBackgroundSession: Boolean(isBackgroundSession),
      agentKey,
      activeAgentKey,
      routeHash,
      isSettingsOverlayOpen,
      documentHidden: docHidden,
      windowFocused: winFocused,
    })
    if (!allowed) return false

    const ts = typeof now === 'function' ? Number(now()) : Date.now()
    pruneRecent(ts)
    const dedupeKey = buildNotificationEventKey({
      eventKey,
      kind,
      subKind,
      agentKey,
      chatKey,
      projectId,
      turnId,
      runId,
      requestId,
    })
    if (!isPreview) {
      const prevAt = _recentBannerAt.get(dedupeKey)
      if (typeof prevAt === 'number' && ts - prevAt <= DEDUPE_MS) return false
      _recentBannerAt.set(dedupeKey, ts)
    }

    const agentMeta = agentKey ? getAgent(agentKey) : null
    const resolvedAgentTitle = String(agentTitle || agentMeta?.name || 'MindCraft').trim()
    const resolvedAgentColor = String(agentMeta?.iconStyle?.color || '').trim()
    const resolvedProjectName = resolveNotificationProjectName({ cwd, projectName })
    const resolvedSessionTitle = resolveNotificationSessionTitle({
      sessionTitle,
      fallbackTitle: resolvedProjectName || resolvedAgentTitle,
    })
    const resolvedStatusLabel = String(statusLabel || '').trim() || resolveDefaultStatusLabel(kind, subKind)
    const rawSummary = String(summaryText || '').trim()
    // 兼容旧调用点只传 bodyText（如“任务已完成”）：若与状态胶囊语义重复则不重复渲染副行
    const cleanBody = String(bodyText || '').trim()
    const resolvedSummary = rawSummary || (
      cleanBody && !resolvedStatusLabel.includes(cleanBody) ? cleanNotificationSummaryText(cleanBody) : ''
    )

    const showDesktopToast = window.electronAPI?.showDesktopToast
    if (typeof showDesktopToast === 'function') {
      ensureToastClickSubscription()
      const resolvedTheme = theme || detectCurrentTheme() || ''
      Promise.resolve(showDesktopToast({
        kind,
        agentKey,
        agentTitle: resolvedAgentTitle,
        agentColor: resolvedAgentColor,
        projectName: resolvedProjectName,
        cwd: String(cwd || ''),
        sessionTitle: resolvedSessionTitle,
        statusLabel: resolvedStatusLabel,
        summaryText: resolvedSummary,
        projectId,
        chatId,
        chatKey,
        eventKey: dedupeKey,
        durationMs,
        theme: resolvedTheme,
        isPreview: Boolean(isPreview),
      })).then((res) => {
        if (res?.ok && res?.id && typeof onJump === 'function') {
          registerJumpCallback(res.id, onJump)
        }
      }).catch(() => {})
      return true
    }

    // 纯 Web / 旧单测 mock 回退路径（仅当不存在 electronAPI.showDesktopToast 时使用）
    if (typeof window.Notification !== 'function') return false
    if (window.Notification.permission === 'denied') return false

    const titleParts = []
    if (resolvedAgentTitle) titleParts.push(`[${resolvedAgentTitle}]`)
    if (resolvedProjectName) titleParts.push(resolvedProjectName)
    const title = titleParts.join(' ') || 'MindCraft-Agent'
    const body = [resolvedSessionTitle, cleanBody || resolvedStatusLabel].filter(Boolean).join(' · ')

    const notification = new window.Notification(title, {
      body,
      silent: true,
    })

    notification.onclick = () => {
      try { window.electronAPI?.focusMainWindow?.() } catch (_) {}
      try { if (typeof onJump === 'function') onJump() } catch (_) {}
      handleToastClickedPayload({
        agentKey,
        projectId,
        cwd,
        chatId,
        chatKey,
      })
    }
    return true
  } catch (_) {
    return false
  }
}

export function _resetDesktopNotificationDedupeForTest() {
  _recentBannerAt.clear()
  _jumpCallbacksByToastId.clear()
}
