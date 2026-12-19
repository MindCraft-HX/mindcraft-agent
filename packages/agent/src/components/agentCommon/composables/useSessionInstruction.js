import { ref } from 'vue'

function readActiveTab(getActiveTab) {
  if (typeof getActiveTab === 'function') return getActiveTab()
  if (getActiveTab && typeof getActiveTab === 'object' && 'value' in getActiveTab) return getActiveTab.value
  return getActiveTab || null
}

/**
 * 会话指令状态（当前会话启用、读写、发送前读取）。
 * 只做状态与桥调用，不依赖任何 provider 目录。
 *
 * deps:
 *   getActiveTab / getTab / getActiveChat  返回当前会话（函数或 ref）；chatKey 取 `tab.sessionId`
 *   invoke        壳的统一调用器：invoke(逻辑键, ...args) → 经 profile.ipc[逻辑键] 解析 preload 桥
 *   ipc / profile profile.ipc：声明了 `getSessionInstruction` / `setSessionInstruction` 时走 invoke
 *   getInstruction / setInstruction  可直接注入的读写函数（优先于 invoke；便于测试）
 *   未声明桥或未提供 invoke 时回退到既有公共 preload 桥 `window.electronAPI.getSessionInstruction`
 *   / `setSessionInstruction`。
 */
export function useSessionInstruction({
  getActiveTab,
  getTab,
  getActiveChat,
  invoke,
  ipc,
  profile,
  getInstruction,
  setInstruction,
} = {}) {
  const activeSessionInstructionEnabled = ref(false)
  const tabGetter = getActiveTab || getTab || getActiveChat
  const bridges = (ipc && Object.keys(ipc).length) ? ipc : (profile?.ipc || {})

  const api = () => (typeof window !== 'undefined' ? window.electronAPI : undefined)

  async function readInstruction(chatKey) {
    if (typeof getInstruction === 'function') return getInstruction(chatKey)
    if (typeof invoke === 'function' && bridges.getSessionInstruction) {
      return invoke('getSessionInstruction', chatKey)
    }
    return api()?.getSessionInstruction?.(chatKey)
  }

  async function writeInstruction(payload) {
    if (typeof setInstruction === 'function') return setInstruction(payload)
    if (typeof invoke === 'function' && bridges.setSessionInstruction) {
      return invoke('setSessionInstruction', payload)
    }
    return api()?.setSessionInstruction?.(payload)
  }

  async function refreshActiveSessionInstructionState() {
    const chatKey = readActiveTab(tabGetter)?.sessionId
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
    const chatKey = readActiveTab(tabGetter)?.sessionId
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
