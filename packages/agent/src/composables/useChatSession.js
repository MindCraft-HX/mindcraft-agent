import { ref, reactive, computed } from 'vue'

/**
 * 简易对话 - 会话持久化
 * 元数据保存在 SQLite chat_threads，消息体保存在 {userData}/simple-chat/threads/<id>/messages.jsonl
 */

const SESSION_DEFAULTS = {
  id: null,
  title: '',
  createdAt: null,
  updatedAt: null,
  provider: 'claude',
  providerId: '',
  model: '',
  thinkingLevel: 'off', // off | low | medium | high
  webSearchEnabled: false,
  messages: [],
  contextSummary: '', // 上下文压缩后的摘要
  systemPrompt: '',
  presetId: 'default',
  pinned: false,
  sourceMeta: null,
  contextSnapshot: '',
}

export function isPlaceholderTitle(title) {
  const t = String(title || '').trim()
  return !t || t === '新对话' || t === 'New Chat'
}

/** 旧版字段迁移：thinkingEnabled + thinkingBudget → thinkingLevel */
function migrateSessionData(data) {
  const d = { ...data }
  if (!d.thinkingLevel) {
    if (d.thinkingEnabled) {
      const budget = d.thinkingBudget || 4000
      d.thinkingLevel = budget >= 12000 ? 'high' : (budget >= 6000 ? 'medium' : 'low')
    } else {
      d.thinkingLevel = 'off'
    }
  }
  if (!d.presetId) d.presetId = 'default'
  if (d.systemPrompt == null) d.systemPrompt = ''
  if (d.providerId == null) d.providerId = ''
  if (d.contextSnapshot == null) d.contextSnapshot = ''
  if (!d.sourceMeta || typeof d.sourceMeta !== 'object') d.sourceMeta = null
  d.pinned = !!d.pinned
  delete d.thinkingEnabled
  delete d.thinkingBudget
  return d
}

export function useChatSession() {
  const sessionList = ref([])
  const currentSessionId = ref(null)
  const currentSession = reactive({ ...SESSION_DEFAULTS, messages: [] })
  const loading = ref(false)

  const api = () => window.electronAPI || {}

  /** 加载会话列表 */
  async function loadList() {
    try {
      const index = await api().chatListSessions?.()
      sessionList.value = index?.sessions || []
    } catch (e) {
      console.warn('[useChatSession] loadList failed:', e)
    }
  }

  /** 创建新会话（可继承当前渠道/模型以便无缝开新对话） */
  async function createSession(opts = {}) {
    const options = typeof opts === 'string' ? { provider: opts } : (opts || {})
    const id = (typeof options.id === 'string' && options.id.trim())
      ? options.id.trim()
      : (crypto.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2, 10))
    const now = Date.now()
    currentSessionId.value = id
    Object.assign(currentSession, { ...SESSION_DEFAULTS }, {
      id,
      title: options.title || '',
      createdAt: now,
      updatedAt: now,
      provider: options.provider || 'claude',
      providerId: options.providerId || '',
      model: options.model || '',
      thinkingLevel: options.thinkingLevel || 'off',
      webSearchEnabled: !!options.webSearchEnabled,
      presetId: options.presetId || 'default',
      systemPrompt: options.systemPrompt || '',
      pinned: false,
      sourceMeta: options.sourceMeta && typeof options.sourceMeta === 'object' ? options.sourceMeta : null,
      contextSnapshot: String(options.contextSnapshot || ''),
      messages: [],
    })
    await saveSession()
    await loadList()
    return id
  }

  /** 切换到指定会话 */
  async function switchSession(id) {
    if (id === currentSessionId.value) return
    loading.value = true
    try {
      if (currentSessionId.value && currentSession.messages.length > 0) {
        await saveSession()
      }

      const data = await api().chatGetSession?.(id)
      if (data) {
        currentSessionId.value = id
        Object.assign(currentSession, { ...SESSION_DEFAULTS, messages: [] }, migrateSessionData(data))
      }
    } catch (e) {
      console.warn('[useChatSession] switchSession failed:', e)
    } finally {
      loading.value = false
    }
  }

  /** 保存当前会话 */
  async function saveSession() {
    if (!currentSession.id) return false
    currentSession.updatedAt = Date.now()
    try {
      const save = api().chatSaveSession
      if (typeof save !== 'function') return false
      return (await save(currentSession.id, JSON.parse(JSON.stringify(currentSession)))) !== false
    } catch (e) {
      console.warn('[useChatSession] saveSession failed:', e)
      return false
    }
  }

  /** 删除会话 */
  async function deleteSession(id) {
    try {
      await api().chatDeleteSession?.(id)
      if (id === currentSessionId.value) {
        currentSessionId.value = null
        Object.assign(currentSession, { ...SESSION_DEFAULTS, messages: [] })
      }
      await loadList()
    } catch (e) {
      console.warn('[useChatSession] deleteSession failed:', e)
    }
  }

  /** 重命名会话（支持当前会话和列表中其他会话） */
  async function renameSession(id, title) {
    const t = (title || '').trim()
    if (!id || !t) return
    try {
      if (id === currentSessionId.value) {
        currentSession.title = t
        await saveSession()
      } else {
        const data = await api().chatGetSession?.(id)
        if (data) {
          data.title = t
          await api().chatSaveSession?.(id, data)
        }
      }
      await loadList()
    } catch (e) {
      console.warn('[useChatSession] renameSession failed:', e)
    }
  }

  /** 置顶 / 取消置顶会话 */
  async function togglePinSession(id) {
    if (!id) return
    try {
      if (id === currentSessionId.value) {
        currentSession.pinned = !currentSession.pinned
        await saveSession()
      } else {
        const data = await api().chatGetSession?.(id)
        if (data) {
          data.pinned = !data.pinned
          await api().chatSaveSession?.(id, data)
        }
      }
      await loadList()
    } catch (e) {
      console.warn('[useChatSession] togglePinSession failed:', e)
    }
  }

  /** 更新当前会话元数据并保存 */
  async function updateSessionMeta(patch = {}) {
    if (!currentSession.id) return false
    Object.assign(currentSession, patch)
    const ok = await saveSession()
    if (ok) await loadList()
    return ok
  }

  /** 截断指定下标及之后的消息（用于重新生成 / 编辑重发） */
  function truncateMessagesFrom(index) {
    if (!Number.isInteger(index) || index < 0 || index >= currentSession.messages.length) return
    currentSession.messages.splice(index)
    currentSession.updatedAt = Date.now()
  }

  /** 添加消息到当前会话（仅内存，不立即持久化） */
  function addMessage(msg) {
    currentSession.messages.push(msg)
    currentSession.updatedAt = Date.now()
    if (isPlaceholderTitle(currentSession.title) && msg.role === 'user') {
      const text = extractText(msg)
      if (text) {
        currentSession.title = text.slice(0, 30)
      }
    }
  }

  /** 更新最后一条 assistant 消息 */
  function updateLastAssistant(updates) {
    const msgs = currentSession.messages
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'assistant') {
        Object.assign(msgs[i], updates)
        return msgs[i]
      }
    }
    return null
  }

  /** 获取最后一条助手消息 */
  function getLastAssistant() {
    const msgs = currentSession.messages
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'assistant') return msgs[i]
    }
    return null
  }

  /** 提取消息中的文本 */
  function extractText(msg) {
    if (!msg?.content) return ''
    if (typeof msg.content === 'string') return msg.content
    if (Array.isArray(msg.content)) {
      return msg.content
        .filter(c => c.type === 'text')
        .map(c => c.text)
        .join(' ')
        .trim()
    }
    return ''
  }

  /** 清空消息（保留会话和配置） */
  function clearMessages() {
    currentSession.messages = []
    currentSession.updatedAt = Date.now()
  }

  /** 设置上下文摘要 */
  function setSummary(summary) {
    currentSession.contextSummary = summary || ''
    currentSession.updatedAt = Date.now()
  }

  const hasCurrentSession = computed(() => !!currentSession.id)

  return {
    sessionList,
    currentSessionId,
    currentSession,
    loading,
    hasCurrentSession,
    loadList,
    createSession,
    switchSession,
    saveSession,
    deleteSession,
    renameSession,
    togglePinSession,
    updateSessionMeta,
    truncateMessagesFrom,
    addMessage,
    updateLastAssistant,
    getLastAssistant,
    extractText,
    clearMessages,
    setSummary,
  }
}
