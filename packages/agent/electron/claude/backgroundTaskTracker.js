'use strict'

const TERMINAL_NOTIFICATION_STATUSES = new Set(['completed', 'failed', 'stopped'])
const TERMINAL_UPDATED_STATUSES = new Set(['completed', 'failed', 'killed'])
const DEFAULT_POST_TASK_DRAIN_MS = 350

function normalizeStatus(value) {
  return String(value || '').toLowerCase()
}

function isClaudeBackgroundCleanupResult(msg) {
  return msg?.type === 'result' &&
    msg?.origin?.kind === 'task-notification' &&
    msg?.num_turns === 0 &&
    msg?.result === ''
}

function isClaudeSidechainSdkMessage(msg) {
  if (!msg || typeof msg !== 'object') return false
  if (msg.isSidechain === true) return true
  return typeof msg.parent_tool_use_id === 'string' && msg.parent_tool_use_id.length > 0
}

/**
 * 主 turn 首个 result 到达之后，判定一条 SDK 消息是否标志着 CLI 在同一子进程内
 * 自动开启/推进了新的主链轮次（例如出队 `<task-notification>` 或 `<agent-message>`
 * 触发指挥会话汇总轮次）。侧链子代理自身的流式消息（带 `parent_tool_use_id` /
 * `isSidechain`）不构成主链新轮次。
 */
function isClaudePostResultMainTurnStart(msg) {
  if (!msg || typeof msg !== 'object') return false
  if (msg.type === 'system') {
    return msg.subtype === 'session_state_changed' && msg.state === 'running'
  }
  if (isClaudeSidechainSdkMessage(msg)) return false
  if (msg.type === 'assistant' || msg.type === 'stream_event') return true
  if (msg.type === 'user') {
    if (msg.isReplay === true || msg.shouldQuery === false) return false
    return true
  }
  return false
}

function isClaudeSessionIdleStateMessage(msg) {
  return msg?.type === 'system' &&
    msg?.subtype === 'session_state_changed' &&
    msg?.state === 'idle'
}

function createClaudeBackgroundTaskTracker({
  postTaskDrainMs = DEFAULT_POST_TASK_DRAIN_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const activeTasks = new Map()
  let pendingDonePayload = null
  let postResultTurnInFlight = false
  let postTaskDrainTimer = null

  function clearPostTaskDrain() {
    if (postTaskDrainTimer !== null) {
      clearTimer(postTaskDrainTimer)
      postTaskDrainTimer = null
    }
  }

  function updateFromSdkMessage(msg) {
    if (msg?.type !== 'system') return activeTasks.size
    const subtype = String(msg.subtype || '')

    if (subtype === 'background_tasks_changed') {
      activeTasks.clear()
      for (const task of Array.isArray(msg.tasks) ? msg.tasks : []) {
        const taskId = String(task?.task_id || '')
        if (!taskId) continue
        activeTasks.set(taskId, {
          toolUseId: '',
          description: task.description || '',
        })
      }
      if (activeTasks.size > 0) clearPostTaskDrain()
      return activeTasks.size
    }

    const taskId = String(msg.task_id || '')
    if (!taskId) return activeTasks.size

    if (subtype === 'task_started') {
      activeTasks.set(taskId, {
        toolUseId: msg.tool_use_id || '',
        description: msg.description || '',
      })
      clearPostTaskDrain()
      return activeTasks.size
    }

    if (subtype === 'task_notification') {
      if (TERMINAL_NOTIFICATION_STATUSES.has(normalizeStatus(msg.status))) {
        activeTasks.delete(taskId)
      }
      return activeTasks.size
    }

    if (subtype === 'task_updated') {
      if (TERMINAL_UPDATED_STATUSES.has(normalizeStatus(msg.patch?.status))) {
        activeTasks.delete(taskId)
      }
      return activeTasks.size
    }

    return activeTasks.size
  }

  function schedulePostTaskDrain(onDrain) {
    if (typeof onDrain !== 'function') return false
    if (activeTasks.size > 0 || postResultTurnInFlight || !pendingDonePayload) {
      clearPostTaskDrain()
      return false
    }
    if (postTaskDrainTimer !== null) return true
    postTaskDrainTimer = setTimer(() => {
      postTaskDrainTimer = null
      if (activeTasks.size > 0 || postResultTurnInFlight || !pendingDonePayload) return
      onDrain()
    }, postTaskDrainMs)
    postTaskDrainTimer?.unref?.()
    return true
  }

  return {
    updateFromSdkMessage,
    getActiveCount: () => activeTasks.size,
    hasActiveTasks: () => activeTasks.size > 0,
    setPendingDonePayload: (payload) => {
      pendingDonePayload = payload || null
    },
    hasPendingDonePayload: () => Boolean(pendingDonePayload),
    takePendingDonePayload: () => {
      const payload = pendingDonePayload
      pendingDonePayload = null
      return payload
    },
    clearPendingDonePayload: () => {
      pendingDonePayload = null
    },
    isPostResultTurnInFlight: () => postResultTurnInFlight,
    markPostResultTurnStarted: () => {
      postResultTurnInFlight = true
      clearPostTaskDrain()
    },
    markTurnResultSettled: () => {
      postResultTurnInFlight = false
      clearPostTaskDrain()
    },
    schedulePostTaskDrain,
    clearPostTaskDrain,
    hasPendingDrainTimer: () => postTaskDrainTimer !== null,
  }
}

module.exports = {
  DEFAULT_POST_TASK_DRAIN_MS,
  createClaudeBackgroundTaskTracker,
  isClaudeBackgroundCleanupResult,
  isClaudePostResultMainTurnStart,
  isClaudeSessionIdleStateMessage,
  isClaudeSidechainSdkMessage,
}
