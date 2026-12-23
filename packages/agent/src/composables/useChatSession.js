import { ref, reactive, computed, isReactive } from 'vue'

/**
 * 简易对话 - 会话持久化与按会话隔离内存状态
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
function migrateSessionData(data = {}) {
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

function createPlainSessionData(raw = {}) {
  const migrated = migrateSessionData(raw)
  const messages = Array.isArray(migrated.messages)
    ? migrated.messages.map((m) => {
        if (!m || typeof m !== 'object') return m
        return m.isStreaming ? { ...m, isStreaming: false } : { ...m }
      })
    : []
  return {
    ...SESSION_DEFAULTS,
    ...migrated,
    sourceMeta: migrated.sourceMeta && typeof migrated.sourceMeta === 'object'
      ? { ...migrated.sourceMeta }
      : null,
    messages,
  }
}

function createSessionRecord(raw = {}) {
  return reactive(createPlainSessionData(raw))
}

/**
 * 序列化落盘快照：净化每条消息上的瞬态 `isStreaming: true` 为 `false`，
 * 不篡改内存中的响应式 `msg.isStreaming`，防止异常退出后重启残留假流式光标。
 */
function serializeSessionForSave(sess) {
  const snapshot = JSON.parse(JSON.stringify(sess))
  if (Array.isArray(snapshot.messages)) {
    for (const m of snapshot.messages) {
      if (m && typeof m === 'object' && m.isStreaming) {
        m.isStreaming = false
      }
    }
  }
  return snapshot
}

export function useChatSession() {
  const sessionList = ref([])
  const currentSessionId = ref(null)
  const sessionsById = reactive(new Map())
  const deletedSessionIds = new Set()
  const saveChainsById = new Map()
  const inFlightGetById = new Map()
  const loading = ref(false)
  let switchSeq = 0

  const emptyFallbackSession = reactive(createPlainSessionData())

  function resetEmptyFallback() {
    Object.assign(emptyFallbackSession, createPlainSessionData())
  }

  function getActiveTarget() {
    const id = currentSessionId.value
    return (id && sessionsById.get(id)) || emptyFallbackSession
  }

  // 动态代理：100% 兼容 currentSession.xxx（无 .value）读写，底层按 currentSessionId 隔离存储
  const currentSession = new Proxy({}, {
    get(_target, prop) {
      const active = getActiveTarget()
      return Reflect.get(active, prop, active)
    },
    set(_target, prop, value) {
      const active = getActiveTarget()
      return Reflect.set(active, prop, value, active)
    },
    has(_target, prop) {
      const active = getActiveTarget()
      return Reflect.has(active, prop)
    },
    ownKeys() {
      const active = getActiveTarget()
      return Reflect.ownKeys(active)
    },
    getOwnPropertyDescriptor(_target, prop) {
      const active = getActiveTarget()
      const desc = Reflect.getOwnPropertyDescriptor(active, prop)
      return desc ? { ...desc, configurable: true } : undefined
    },
  })

  const api = () => window.electronAPI || {}

  function normalizeId(id) {
    return typeof id === 'string' ? id.trim() : ''
  }

  function isDeletedSession(id) {
    const key = normalizeId(id)
    return key ? deletedSessionIds.has(key) : false
  }

  /** 获取内存中已加载的指定会话响应式实例（不触发磁盘读取） */
  function getSessionRecord(id) {
    const key = normalizeId(id)
    if (!key || deletedSessionIds.has(key)) return null
    return sessionsById.get(key) || null
  }

  /** 从磁盘水合指定会话（单飞去重；若水合期间内存已创建/流式写入则以内存运行态为准） */
  async function hydrateSessionFromDisk(id) {
    const key = normalizeId(id)
    if (!key || deletedSessionIds.has(key)) return null
    if (sessionsById.has(key)) return sessionsById.get(key)

    if (inFlightGetById.has(key)) {
      return inFlightGetById.get(key)
    }

    const task = (async () => {
      try {
        const data = await api().chatGetSession?.(key)
        if (deletedSessionIds.has(key)) return null
        if (sessionsById.has(key)) return sessionsById.get(key)
        if (!data) return null
        const record = createSessionRecord({ ...data, id: data.id || key })
        sessionsById.set(key, record)
        return record
      } finally {
        if (inFlightGetById.get(key) === task) {
          inFlightGetById.delete(key)
        }
      }
    })()

    inFlightGetById.set(key, task)
    return task
  }

  /** 确保指定会话实例已在内存中就绪 */
  async function ensureSessionRecord(id) {
    const existing = getSessionRecord(id)
    if (existing) return existing
    return hydrateSessionFromDisk(id)
  }

  /** 加载会话列表 */
  async function loadList() {
    try {
      const index = await api().chatListSessions?.()
      sessionList.value = index?.sessions || []
    } catch (e) {
      console.warn('[useChatSession] loadList failed:', e)
    }
  }

  /** 按 sessionId 串行持久化，杜绝并发乱序覆盖与删除后僵尸复活 */
  function saveSessionById(id) {
    const key = normalizeId(id)
    if (!key || deletedSessionIds.has(key)) return Promise.resolve(false)
    const sess = sessionsById.get(key)
    if (!sess || !sess.id) return Promise.resolve(false)

    sess.updatedAt = Date.now()

    const prevChain = saveChainsById.get(key) || Promise.resolve(true)
    const nextChain = prevChain
      .catch(() => false)
      .then(async () => {
        if (deletedSessionIds.has(key)) return false
        const latest = sessionsById.get(key)
        if (!latest || !latest.id) return false
        const save = api().chatSaveSession
        if (typeof save !== 'function') return false
        const payload = serializeSessionForSave(latest)
        try {
          return (await save(key, payload)) !== false
        } catch (e) {
          console.warn('[useChatSession] saveSessionById failed:', e)
          return false
        }
      })

    saveChainsById.set(key, nextChain)
    nextChain.finally(() => {
      if (saveChainsById.get(key) === nextChain) {
        saveChainsById.delete(key)
      }
    })
    return nextChain
  }

  /** 保存当前激活会话（向后兼容委托） */
  function saveSession() {
    const id = currentSessionId.value
    if (!id) return Promise.resolve(false)
    return saveSessionById(id)
  }

  /** 创建新会话（拥有独立响应式实例，绝不覆写旧会话内存对象） */
  async function createSession(opts = {}) {
    const options = typeof opts === 'string' ? { provider: opts } : (opts || {})
    const id = (typeof options.id === 'string' && options.id.trim())
      ? options.id.trim()
      : (crypto.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2, 10))
    const now = Date.now()

    deletedSessionIds.delete(id)
    const record = createSessionRecord({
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

    ++switchSeq
    loading.value = false
    sessionsById.set(id, record)
    currentSessionId.value = id

    await saveSessionById(id)
    await loadList()
    return id
  }

  /** 切换到指定会话（内存已有/后台流式会话秒切，绝不用磁盘旧快照覆盖流式内存） */
  async function switchSession(id) {
    const targetId = normalizeId(id)
    if (!targetId || deletedSessionIds.has(targetId)) return false
    if (targetId === currentSessionId.value && sessionsById.has(targetId)) return true

    const seq = ++switchSeq

    if (sessionsById.has(targetId)) {
      loading.value = false
      currentSessionId.value = targetId
      return true
    }

    loading.value = true
    try {
      const record = await hydrateSessionFromDisk(targetId)
      if (!record || deletedSessionIds.has(targetId)) return false
      if (seq === switchSeq) {
        currentSessionId.value = targetId
      }
      return seq === switchSeq
    } catch (e) {
      console.warn('[useChatSession] switchSession failed:', e)
      return false
    } finally {
      if (seq === switchSeq) {
        loading.value = false
      }
    }
  }

  /** 删除会话 */
  async function deleteSession(id) {
    const targetId = normalizeId(id)
    if (!targetId) return

    deletedSessionIds.add(targetId)
    const pendingSave = saveChainsById.get(targetId)
    saveChainsById.delete(targetId)
    sessionsById.delete(targetId)

    if (targetId === currentSessionId.value) {
      ++switchSeq
      loading.value = false
      currentSessionId.value = null
      resetEmptyFallback()
    }

    try {
      if (pendingSave) {
        try { await pendingSave } catch (_) {}
      }
      await api().chatDeleteSession?.(targetId)
      await loadList()
    } catch (e) {
      console.warn('[useChatSession] deleteSession failed:', e)
    }
  }

  /** 重命名会话（优先修改内存运行态实例，防止覆盖后台流式消息） */
  async function renameSession(id, title) {
    const targetId = normalizeId(id)
    const t = (title || '').trim()
    if (!targetId || !t || deletedSessionIds.has(targetId)) return
    try {
      const rec = await ensureSessionRecord(targetId)
      if (!rec) return
      rec.title = t
      await saveSessionById(targetId)
      await loadList()
    } catch (e) {
      console.warn('[useChatSession] renameSession failed:', e)
    }
  }

  /** 置顶 / 取消置顶会话（优先修改内存运行态实例，防止覆盖后台流式消息） */
  async function togglePinSession(id) {
    const targetId = normalizeId(id)
    if (!targetId || deletedSessionIds.has(targetId)) return
    try {
      const rec = await ensureSessionRecord(targetId)
      if (!rec) return
      rec.pinned = !rec.pinned
      await saveSessionById(targetId)
      await loadList()
    } catch (e) {
      console.warn('[useChatSession] togglePinSession failed:', e)
    }
  }

  /** 按 sessionId 更新会话元数据并保存 */
  async function updateSessionMetaById(id, patch = {}) {
    const targetId = normalizeId(id)
    if (!targetId || deletedSessionIds.has(targetId)) return false
    const rec = await ensureSessionRecord(targetId)
    if (!rec || !rec.id) return false
    Object.assign(rec, patch)
    const ok = await saveSessionById(targetId)
    if (ok) await loadList()
    return ok
  }

  /** 更新当前会话元数据并保存（向后兼容委托） */
  async function updateSessionMeta(patch = {}) {
    const id = currentSessionId.value
    if (!id) return false
    return updateSessionMetaById(id, patch)
  }

  /** 提取消息中的文本 */
  function extractText(msg) {
    if (!msg?.content) return ''
    if (typeof msg.content === 'string') return msg.content
    if (Array.isArray(msg.content)) {
      return msg.content
        .filter(c => c && c.type === 'text')
        .map(c => c.text)
        .join(' ')
        .trim()
    }
    return ''
  }

  /** 按 sessionId 截断指定下标及之后的消息 */
  function truncateSessionMessagesFrom(id, index) {
    const rec = getSessionRecord(id)
    if (!rec) return
    if (!Number.isInteger(index) || index < 0 || index >= rec.messages.length) return
    rec.messages.splice(index)
    rec.updatedAt = Date.now()
  }

  /** 截断当前会话消息（向后兼容委托） */
  function truncateMessagesFrom(index) {
    if (currentSessionId.value) {
      truncateSessionMessagesFrom(currentSessionId.value, index)
    }
  }

  /** 按 sessionId 添加消息（自动将占位标题更新为首条用户消息前 30 字，返回响应式消息引用） */
  function addMessageToSession(id, msg) {
    const rec = getSessionRecord(id)
    if (!rec || !msg) return null
    const reactiveMsg = isReactive(msg) ? msg : reactive(msg)
    rec.messages.push(reactiveMsg)
    rec.updatedAt = Date.now()
    if (isPlaceholderTitle(rec.title) && reactiveMsg.role === 'user') {
      const text = extractText(reactiveMsg)
      if (text) {
        rec.title = text.slice(0, 30)
      }
    }
    return rec.messages[rec.messages.length - 1]
  }

  /** 添加消息到当前会话（向后兼容委托） */
  function addMessage(msg) {
    if (!currentSessionId.value) return null
    return addMessageToSession(currentSessionId.value, msg)
  }

  /** 更新指定或当前会话的最后一条 assistant 消息 */
  function updateLastAssistant(updates, sessionId = currentSessionId.value) {
    const rec = getSessionRecord(sessionId)
    if (!rec) return null
    const msgs = rec.messages
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i]?.role === 'assistant') {
        Object.assign(msgs[i], updates)
        return msgs[i]
      }
    }
    return null
  }

  /** 获取指定或当前会话的最后一条助手消息 */
  function getLastAssistant(sessionId = currentSessionId.value) {
    const rec = getSessionRecord(sessionId)
    if (!rec) return null
    const msgs = rec.messages
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i]?.role === 'assistant') return msgs[i]
    }
    return null
  }

  /** 按 sessionId 清空消息（保留会话和配置） */
  function clearSessionMessages(id) {
    const rec = getSessionRecord(id)
    if (!rec) return
    rec.messages = []
    rec.updatedAt = Date.now()
  }

  /** 清空当前会话消息（向后兼容委托） */
  function clearMessages() {
    if (currentSessionId.value) {
      clearSessionMessages(currentSessionId.value)
    }
  }

  /** 按 sessionId 设置上下文摘要 */
  function setSessionSummary(id, summary) {
    const rec = getSessionRecord(id)
    if (!rec) return
    rec.contextSummary = summary || ''
    rec.updatedAt = Date.now()
  }

  /** 设置当前会话上下文摘要（向后兼容委托） */
  function setSummary(summary) {
    if (currentSessionId.value) {
      setSessionSummary(currentSessionId.value, summary)
    }
  }

  const hasCurrentSession = computed(() => Boolean(currentSession.id))

  return {
    sessionList,
    currentSessionId,
    currentSession,
    loading,
    hasCurrentSession,
    isDeletedSession,
    getSessionRecord,
    ensureSessionRecord,
    loadList,
    createSession,
    switchSession,
    saveSession,
    saveSessionById,
    deleteSession,
    renameSession,
    togglePinSession,
    updateSessionMeta,
    updateSessionMetaById,
    truncateMessagesFrom,
    truncateSessionMessagesFrom,
    addMessage,
    addMessageToSession,
    updateLastAssistant,
    getLastAssistant,
    extractText,
    clearMessages,
    clearSessionMessages,
    setSummary,
    setSessionSummary,
  }
}
