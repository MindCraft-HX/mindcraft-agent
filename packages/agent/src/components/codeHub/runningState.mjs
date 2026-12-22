import { ref } from 'vue'

/**
 * 统计 CodeHub 全局（跨所有项目、所有已注册 Provider）的活跃运行会话总数。
 * - 已就绪面板：由 unifiedTabs 中各项目 tab 的 runningCount 求和。
 * - 刚因后台编排唤醒、正在静默挂载中的未就绪面板（wakingAgentKeys）：
 *   在该 Provider 尚未向 unifiedTabs 产出 runningCount > 0 前计入占位运行态，
 *   消除挂载窗口期的空档，面板 ready 对账后立即交棒给 unifiedTabs。
 *
 * @param {Array<{ agentType?: string, runningCount?: number }>} tabs
 * @param {Iterable<string>|null} [wakingAgentKeys]
 * @returns {number}
 */
export function computeCodeHubRunningCount(tabs = [], wakingAgentKeys = null) {
  let total = 0
  const runningAgents = new Set()
  for (const tab of Array.isArray(tabs) ? tabs : []) {
    const count = Math.max(0, Number(tab?.runningCount) || 0)
    if (count > 0) {
      total += count
      if (tab?.agentType) runningAgents.add(tab.agentType)
    }
  }
  if (wakingAgentKeys) {
    for (const agentKey of wakingAgentKeys) {
      if (agentKey && !runningAgents.has(agentKey)) {
        total += 1
      }
    }
  }
  return total
}

/**
 * 判断全局是否仍有 ≥1 个会话处于运行中。
 *
 * @param {Array<{ agentType?: string, runningCount?: number }>} tabs
 * @param {Iterable<string>|null} [wakingAgentKeys]
 * @returns {boolean}
 */
export function hasCodeHubRunning(tabs = [], wakingAgentKeys = null) {
  return computeCodeHubRunningCount(tabs, wakingAgentKeys) > 0
}

/** 侧边栏数字徽标的显示上限，超过时显示 `99+`。 */
export const RUNNING_BADGE_MAX = 99

/**
 * 把全局运行会话数映射为侧边栏「项目」入口的指示形态（与项目 Tab 的
 * running-dot / running-badge 口径一致）：
 * - 0：none（无指示）
 * - 1：dot（保留原呼吸亮点）
 * - ≥2：badge（数字徽标，超过 99 显示 `99+`）
 *
 * @param {number} count
 * @returns {{ mode: 'none'|'dot'|'badge', count: number, text: string }}
 */
export function resolveRunningIndicator(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0))
  if (n === 0) return { mode: 'none', count: 0, text: '' }
  if (n === 1) return { mode: 'dot', count: 1, text: '' }
  return { mode: 'badge', count: n, text: n > RUNNING_BADGE_MAX ? `${RUNNING_BADGE_MAX}+` : String(n) }
}

/**
 * 管理未挂载 Provider 被后台编排（ORCHESTRATE_ENSURE_SESSION）或主进程存活 run 唤醒时的
 * 静默挂载、挂载期载荷暂存回放与运行态无缝交接。
 *
 * @param {Object} opts
 * @param {(agentKey: string) => boolean} opts.canMountAgent - 该 agent 是否有可挂载面板
 * @param {(agentKey: string) => boolean} opts.isPanelListening - 该 agent 面板是否已完成监听/排空
 * @param {(agentKey: string) => void} opts.mountAgent - 触发静默挂载（置 mountedMap[agentKey] = true）
 */
export function createOrchestrationWakeTracker({
  canMountAgent = () => true,
  isPanelListening = () => false,
  mountAgent = () => {},
} = {}) {
  const pendingEnsures = new Map()
  const listeningAgents = new Set()
  const wakingAgents = ref(new Set())

  function addWakingAgent(agentKey) {
    if (!agentKey || wakingAgents.value.has(agentKey)) return
    const next = new Set(wakingAgents.value)
    next.add(agentKey)
    wakingAgents.value = next
  }

  function removeWakingAgent(agentKey) {
    if (!agentKey || !wakingAgents.value.has(agentKey)) return
    const next = new Set(wakingAgents.value)
    next.delete(agentKey)
    wakingAgents.value = next
  }

  function isLive(agentKey) {
    return listeningAgents.has(agentKey) || Boolean(isPanelListening(agentKey))
  }

  function onEnsureSession(agentKey, payload) {
    if (!agentKey || isLive(agentKey)) return false
    if (!canMountAgent(agentKey)) return false
    if (payload != null) {
      const queue = pendingEnsures.get(agentKey) || []
      queue.push(payload)
      pendingEnsures.set(agentKey, queue)
    }
    addWakingAgent(agentKey)
    mountAgent(agentKey)
    return true
  }

  function onActiveRunsDetected(agentKey, runs) {
    if (!agentKey || isLive(agentKey)) return false
    if (!Array.isArray(runs) || runs.length === 0) return false
    if (!canMountAgent(agentKey)) return false
    addWakingAgent(agentKey)
    mountAgent(agentKey)
    return true
  }

  function drainPendingEnsures(agentKey) {
    if (!agentKey) return []
    listeningAgents.add(agentKey)
    const queued = pendingEnsures.get(agentKey) || []
    pendingEnsures.delete(agentKey)
    return queued
  }

  function markAgentRuntimeSynced(agentKey) {
    if (!agentKey) return
    listeningAgents.add(agentKey)
    removeWakingAgent(agentKey)
  }

  function reset() {
    pendingEnsures.clear()
    listeningAgents.clear()
    if (wakingAgents.value.size > 0) wakingAgents.value = new Set()
  }

  return {
    wakingAgents,
    onEnsureSession,
    onActiveRunsDetected,
    drainPendingEnsures,
    markAgentRuntimeSynced,
    reset,
  }
}
