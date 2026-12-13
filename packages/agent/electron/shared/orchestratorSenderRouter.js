'use strict'

/**
 * 编排程序化会话的窗口路由。
 *
 * 普通 UI 发送天然带 event.sender；编排发送没有目标窗口，过去只取
 * BrowserWindow.getAllWindows()[0]，跨窗口/跨 agent 时目标面板可能完全收不到。
 * CodeHub 激活 agent 项目标签时登记 sender，programmatic query 按目标 cwd 找回该窗口。
 * 找不到项目登记时保留旧的 fallback，不改变既有行为。
 */

function normalizeOrchestratorProjectCwd(cwd) {
  return String(cwd || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function isLiveSender(sender) {
  try {
    return Boolean(sender && typeof sender.isDestroyed === 'function' && !sender.isDestroyed())
  } catch (_) {
    return false
  }
}

function createOrchestratorSenderRouter({ getFallbackSender, maxProjects = 128 } = {}) {
  if (typeof getFallbackSender !== 'function') throw new Error('getFallbackSender is required')
  const projectSenders = new Map() // normalized cwd -> webContents（最近激活优先）

  function noteProjectSender(cwd, sender) {
    const key = normalizeOrchestratorProjectCwd(cwd)
    if (!key || !isLiveSender(sender)) return false
    projectSenders.delete(key)
    projectSenders.set(key, sender)
    while (projectSenders.size > maxProjects) {
      projectSenders.delete(projectSenders.keys().next().value)
    }
    return true
  }

  function getSender(cwd) {
    const key = normalizeOrchestratorProjectCwd(cwd)
    const registered = projectSenders.get(key)
    if (isLiveSender(registered)) return registered
    if (registered) projectSenders.delete(key)
    try {
      const fallback = getFallbackSender()
      return isLiveSender(fallback) ? fallback : undefined
    } catch (_) {
      return undefined
    }
  }

  return {
    noteProjectSender,
    getSender,
    get size() { return projectSenders.size },
  }
}

module.exports = {
  createOrchestratorSenderRouter,
  normalizeOrchestratorProjectCwd,
}
