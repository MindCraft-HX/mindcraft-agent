import { getLiveAppPreferences } from '../../../settings/appPreferences.mjs'

export const JUMP_TO_SESSION_EVENT = 'mindcraft-jump-to-session'
const DEDUPE_MS = 1500
const _recentBannerAt = new Map()

function pruneRecent(now) {
  for (const [k, ts] of _recentBannerAt) {
    if (now - ts > DEDUPE_MS) _recentBannerAt.delete(k)
  }
}

/**
 * 窗口处于后台/最小化/失焦时发送系统桌面原生横幅通知；
 * 点击横幅自动唤醒主窗口并派发会话跳转事件直达对应项目与会话。
 */
export function sendAgentDesktopNotification({
  kind = 'done',
  agentTitle = '',
  projectName = '',
  sessionTitle = '',
  bodyText = '',
  agentKey = '',
  projectId = '',
  chatId = '',
  chatKey = '',
  onJump = null,
  forceWhenFocused = false,
} = {}) {
  try {
    const prefs = getLiveAppPreferences()
    if (prefs.desktopNotificationEnabled === false) return false
    if (typeof window === 'undefined' || typeof window.Notification !== 'function') return false
    if (window.Notification.permission === 'denied') return false

    const docHidden = typeof document !== 'undefined' ? Boolean(document.hidden) : false
    const winFocused = typeof document !== 'undefined' && typeof document.hasFocus === 'function'
      ? Boolean(document.hasFocus())
      : true
    if (!forceWhenFocused && !docHidden && winFocused) return false

    const now = Date.now()
    pruneRecent(now)
    const dedupeKey = `${kind}:${agentKey}:${chatKey || projectId}`
    const prevAt = _recentBannerAt.get(dedupeKey)
    if (typeof prevAt === 'number' && now - prevAt <= DEDUPE_MS) return false
    _recentBannerAt.set(dedupeKey, now)

    const titleParts = []
    if (agentTitle) titleParts.push(`[${agentTitle}]`)
    if (projectName) titleParts.push(projectName)
    const title = titleParts.join(' ') || 'MindCraft-Agent'

    const body = [sessionTitle, bodyText].filter(Boolean).join(' · ') || bodyText || sessionTitle

    const notification = new window.Notification(title, {
      body,
      silent: true,
    })

    notification.onclick = () => {
      try { window.electronAPI?.focusMainWindow?.() } catch (_) {}
      try { if (typeof onJump === 'function') onJump() } catch (_) {}
      try {
        window.dispatchEvent(new CustomEvent(JUMP_TO_SESSION_EVENT, {
          detail: {
            agentKey,
            projectId,
            chatId,
            chatKey,
          },
        }))
      } catch (_) {}
    }
    return true
  } catch (_) {
    return false
  }
}

export function _resetDesktopNotificationDedupeForTest() {
  _recentBannerAt.clear()
}
