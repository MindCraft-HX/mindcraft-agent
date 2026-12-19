import { ref } from 'vue'

function readActiveTab(getActiveTab) {
  if (typeof getActiveTab === 'function') return getActiveTab()
  if (getActiveTab && typeof getActiveTab === 'object' && 'value' in getActiveTab) return getActiveTab.value
  return getActiveTab || null
}

/**
 * 会话指令状态（当前会话启用、读写、发送前读取）。
 * 只做状态与桥调用，不依赖任何 provider 目录；桥名由 profile.ipc 注入
 * （`getSessionInstruction` / `setSessionInstruction`，缺省回退到这两个既有 preload 桥）。
 *
 * deps:
 *   getActiveTab  返回当前会话（函数或 ref）；chatKey 取 `tab.sessionId`
 *   invoke        (bridgeName, payload) => Promise，壳经 profile.ipc 解析后的调用器
 *   ipc           profile.ipc（读 getSessionInstruction / setSessionInstruction 桥名）
 *   getInstruction / setInstruction  可直接注入的读写函数（优先于 invoke/ipc；便于测试）
 */
export function useSessionInstruction({
  getActiveTab,
  invoke,
  ipc = {},
  getInstruction,
  setInstruction,
} = {}) {
  const activeSessionInstructionEnabled = ref(false)

  const api = () => (typeof window !== 'undefined' ? window.electronAPI : undefined)

  async function readInstruction(chatKey) {
    if (typeof getInstruction === 'function') return getInstruction(chatKey)
    if (typeof invoke === 'function' && ipc && ipc.getSessionInstruction) {
      return invoke(ipc.getSessionInstruction, chatKey)
    }
    return api()?.getSessionInstruction?.(chatKey)
  }

  async function writeInstruction(payload) {
    if (typeof setInstruction === 'function') return setInstruction(payload)
    if (typeof invoke === 'function' && ipc && ipc.setSessionInstruction) {
      return invoke(ipc.setSessionInstruction, payload)
    }
    return api()?.setSessionInstruction?.(payload)
  }

  async function refreshActiveSessionInstructionState() {
    const chatKey = readActiveTab(getActiveTab)?.sessionId
    if (!chatKey) {
      activeSessionInstructionEnabled.value = false
      return false
    }
    try {
      const instruction = await readInstruction(chatKey)
      activeSessionInstructionEnabled.value = Boolean(instruction?.enabled)
    } catch (_) {
      activeSessionInstructionEnabled.value = false
    }
    return activeSessionInstructionEnabled.value
  }

  async function setActiveSessionInstructionEnabled(enabled) {
    const chatKey = readActiveTab(getActiveTab)?.sessionId
    if (!chatKey) return false
    activeSessionInstructionEnabled.value = Boolean(enabled)
    try {
      const current = await readInstruction(chatKey)
      await writeInstruction({
        chatKey,
        instruction: {
          ...(current || {}),
          enabled: Boolean(enabled),
        },
      })
      await refreshActiveSessionInstructionState()
    } catch (_) {
      await refreshActiveSessionInstructionState()
    }
    return activeSessionInstructionEnabled.value
  }

  async function loadSessionInstructionForTab(tab) {
    if (!tab?.sessionId) return null
    try {
      const instruction = await readInstruction(tab.sessionId)
      if (!instruction?.enabled || !String(instruction.content || '').trim()) return null
      return instruction
    } catch (_) {
      return null
    }
  }

  return {
    activeSessionInstructionEnabled,
    refreshActiveSessionInstructionState,
    setActiveSessionInstructionEnabled,
    loadSessionInstructionForTab,
  }
}
