import { computed, reactive } from 'vue'
import { buildDynamicSystemPrompt } from '../components/chat/chatPresets.mjs'

const MAX_TOOL_ITERATIONS = 5
/** 前端看门狗：略大于主进程 120s 空闲超时，防止 IPC 异常挂死 */
const STALL_TIMEOUT = 150_000
const IDLE_TIMEOUT_MS = 120_000

const WEB_SEARCH_TOOL = {
  name: 'web_search',
  description: '搜索互联网获取最新信息。当需要查询实时信息、新闻、或用户明确要求搜索时使用。',
  input_schema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '搜索关键词' },
    },
    required: ['query'],
  },
}

/** 上下文自动压缩阈值：200K 窗口的 80% = 160K tokens */
const AUTO_COMPRESS_THRESHOLD = 160000

function estimateTokens(session) {
  let chars = 200
  if (session.contextSummary) chars += session.contextSummary.length
  if (session.contextSnapshot) chars += session.contextSnapshot.length
  if (session.systemPrompt) chars += session.systemPrompt.length
  for (const m of (session.messages || [])) {
    const content = Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content || '') }]
    for (const b of content) {
      if (b.type === 'text' && b.text) chars += b.text.length
      else if (b.type === 'file' && b.content) chars += b.content.length
      else if (b.type === 'tool_use') chars += JSON.stringify(b.input || {}).length
      else if (b.type === 'image' && b.data) chars += Math.round(b.data.length * 0.25)
    }
  }
  return Math.ceil(chars / 1.5)
}

function genChatId() {
  return (crypto.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2, 10))
}

/**
 * 大图压缩：超过 1024px 缩放到 1024px 并转 JPEG 0.8 质量
 */
async function compressLargeImage(data, mediaType) {
  const MAX_DIM = 1024
  const JPEG_QUALITY = 0.8
  if (mediaType === 'image/jpeg') return { data, mediaType }
  if (typeof Image === 'undefined' || typeof document === 'undefined') return { data, mediaType }

  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      if (img.width <= MAX_DIM && img.height <= MAX_DIM) {
        resolve({ data, mediaType })
        return
      }
      const ratio = Math.min(MAX_DIM / img.width, MAX_DIM / img.height)
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(img.width * ratio)
      canvas.height = Math.round(img.height * ratio)
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
      const compressed = canvas.toDataURL('image/jpeg', JPEG_QUALITY).split(',')[1]
      resolve({ data: compressed, mediaType: 'image/jpeg' })
    }
    img.onerror = () => resolve({ data, mediaType })
    img.src = `data:${mediaType};base64,${data}`
  })
}

function extractTextFromBlocks(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.filter(c => c && c.type === 'text').map(c => c.text || '').join('')
  }
  return ''
}

function stripElectronErrorPrefix(err) {
  return String(err?.message || err || '请求失败')
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim()
}

function findLastAssistantInSession(sess) {
  const msgs = sess?.messages || []
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]?.role === 'assistant') return msgs[i]
  }
  return null
}

/**
 * 简易对话 - 按会话隔离的后台四协议直连流式引擎 + Tool Loop
 *
 * 会话内消息格式（与底层协议解耦）：
 * - user:      { role:'user', content:[{type:'image', mediaType, data}..., {type:'file', name, content, size}..., {type:'text', text}] }
 * - assistant: { role:'assistant', content:[{type:'text',text}, {type:'tool_use', id, name, input}], _turnTokens? }
 * - tool:      { role:'tool', toolUseId, toolName, query, resultCount, engine?, warning?, error?, content }
 */
export function useChatStream(chatSession) {
  const runsBySessionId = reactive(new Map())
  const activeRunPromises = new Map()

  const api = () => window.electronAPI || {}

  function normalizeId(sessionId) {
    return typeof sessionId === 'string' ? sessionId.trim() : ''
  }

  function getRunState(sessionId) {
    const key = normalizeId(sessionId)
    if (!key) return null
    return runsBySessionId.get(key) || null
  }

  function getOrCreateRunState(sessionId) {
    const key = normalizeId(sessionId)
    if (!key) return null
    let state = runsBySessionId.get(key)
    if (!state) {
      state = reactive({
        chatId: null,
        isStreaming: false,
        activeToolCall: null,
        streamError: null,
        userAborted: false,
      })
      runsBySessionId.set(key, state)
    }
    return state
  }

  const isStreaming = computed(() => Boolean(getRunState(chatSession.currentSessionId.value)?.isStreaming))
  const activeToolCall = computed(() => getRunState(chatSession.currentSessionId.value)?.activeToolCall || null)
  const streamError = computed({
    get: () => getRunState(chatSession.currentSessionId.value)?.streamError || null,
    set: (val) => {
      const sid = chatSession.currentSessionId.value
      if (sid) {
        const st = getOrCreateRunState(sid)
        if (st) st.streamError = val || null
      }
    },
  })

  const streamingSessionIds = computed(() => {
    const out = []
    for (const [id, st] of runsBySessionId.entries()) {
      if (st?.isStreaming) out.push(id)
    }
    return out
  })

  function isSessionStreaming(sessionId) {
    return Boolean(getRunState(sessionId)?.isStreaming)
  }

  function getSessionError(sessionId) {
    return getRunState(sessionId)?.streamError || null
  }

  function setSessionError(sessionId, errText) {
    const st = getOrCreateRunState(sessionId)
    if (st) st.streamError = errText || null
  }

  function clearSessionError(sessionId = chatSession.currentSessionId.value) {
    const st = getRunState(sessionId)
    if (st) st.streamError = null
  }

  /** 重建指定会话传给主进程 directChatTransport 的规范消息列表（自动净化空消息） */
  function buildTransportMessages(sess) {
    const out = []
    for (const m of (sess?.messages || [])) {
      if (!m || !m.role) continue
      if (m.role === 'user') {
        const blocks = Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content || '') }]
        const clean = []
        for (const b of blocks) {
          if (!b || typeof b !== 'object') continue
          if (b.type === 'image' && (b.data || b.base64)) {
            clean.push({ type: 'image', mediaType: b.mediaType || 'image/png', data: b.data || b.base64 })
          } else if (b.type === 'file' && (b.content != null || b.text != null)) {
            clean.push({ type: 'file', name: b.name || b.filename || 'file.txt', content: String(b.content ?? b.text ?? '') })
          } else if (b.type === 'text' && b.text) {
            clean.push({ type: 'text', text: String(b.text) })
          }
        }
        if (clean.length > 0) out.push({ role: 'user', content: clean })
      } else if (m.role === 'assistant') {
        const blocks = Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content || '') }]
        const clean = []
        for (const b of blocks) {
          if (!b || typeof b !== 'object') continue
          if (b.type === 'text' && b.text) clean.push({ type: 'text', text: String(b.text) })
          else if (b.type === 'tool_use' && b.id && b.name) {
            clean.push({ type: 'tool_use', id: b.id, name: b.name, input: b.input || {} })
          }
        }
        if (clean.length > 0) out.push({ role: 'assistant', content: clean })
      } else if (m.role === 'tool') {
        if (!m.toolUseId) continue
        out.push({
          role: 'user',
          content: [{
            type: 'tool_result',
            tool_use_id: m.toolUseId,
            name: m.toolName || 'web_search',
            content: String(m.content || ''),
          }],
        })
      }
    }
    return out
  }

  function abortRunChat(runState) {
    const id = runState?.chatId
    if (!id) return
    api().chatDirectAbort?.({ chatId: id })
  }

  /** 停止指定会话流式（默认当前会话，绝不影响其他后台流式会话） */
  function stopStreaming(targetSessionId = chatSession.currentSessionId.value) {
    const sid = normalizeId(targetSessionId)
    if (!sid) return Promise.resolve()
    const runState = getRunState(sid)
    if (!runState) return Promise.resolve()
    runState.userAborted = true
    abortRunChat(runState)
    if (!runState.chatId && runState.isStreaming && !activeRunPromises.has(sid)) {
      runState.isStreaming = false
      runState.activeToolCall = null
    }
    return activeRunPromises.get(sid) || Promise.resolve()
  }

  /** 执行绑定在指定会话上的单次直连流式调用 */
  async function doApiCall(targetSessionId, sess, runState) {
    const chatId = genChatId()
    runState.chatId = chatId
    runState.streamError = null

    const systemPrompt = buildDynamicSystemPrompt({
      presetId: sess.presetId,
      customPrompt: sess.systemPrompt,
      contextSummary: sess.contextSummary,
      contextSnapshot: sess.contextSnapshot,
      sourceMeta: sess.sourceMeta,
      webSearchEnabled: !!sess.webSearchEnabled,
      now: new Date(),
    })

    const payload = {
      chatId,
      providerId: sess.providerId || '',
      provider: sess.provider || 'claude',
      model: sess.model || '',
      effort: sess.thinkingLevel && sess.thinkingLevel !== 'off' ? sess.thinkingLevel : '',
      systemPrompt,
      messages: buildTransportMessages(sess),
      tools: sess.webSearchEnabled ? [WEB_SEARCH_TOOL] : [],
      maxTokens: 8192,
      idleTimeoutMs: IDLE_TIMEOUT_MS,
    }

    const assistantMsg = chatSession.addMessageToSession(targetSessionId, reactive({
      role: 'assistant',
      content: [{ type: 'text', text: '' }],
      isStreaming: true,
      thinkingChars: 0,
      thinkingText: '',
    }))

    const disposers = []
    let lastActivity = Date.now()
    let stallTimer = null
    let stalled = false

    try {
      const appendText = (text) => {
        if (!text || !assistantMsg) return
        lastActivity = Date.now()
        const textBlock = Array.isArray(assistantMsg.content)
          ? assistantMsg.content.find(c => c.type === 'text')
          : null
        if (textBlock) textBlock.text += text
      }
      const onThinking = (text) => {
        if (!text || !assistantMsg) return
        lastActivity = Date.now()
        assistantMsg.thinkingChars = (assistantMsg.thinkingChars || 0) + text.length
        assistantMsg.thinkingText = (assistantMsg.thinkingText || '') + text
      }

      const d1 = api().onChatStreamChunk?.((ev) => { if (ev?.chatId === chatId) appendText(ev.text || '') })
      const d2 = api().onChatStreamThinking?.((ev) => { if (ev?.chatId === chatId) onThinking(ev.text || '') })
      const d3 = api().onChatStreamToolStart?.((ev) => {
        if (ev?.chatId !== chatId) return
        lastActivity = Date.now()
        runState.activeToolCall = { id: ev.id || '', name: ev.name || '', input: '' }
      })
      const d4 = api().onChatStreamToolDelta?.((ev) => {
        if (ev?.chatId !== chatId) return
        lastActivity = Date.now()
        if (!runState.activeToolCall) runState.activeToolCall = { id: ev.id || '', name: ev.name || '', input: '' }
        if (ev.delta) runState.activeToolCall.input += ev.delta
      })
      disposers.push(d1, d2, d3, d4)

      stallTimer = setInterval(() => {
        if (Date.now() - lastActivity > STALL_TIMEOUT) {
          stalled = true
          runState.streamError = '响应超时（120s 无数据流），已自动中止'
          abortRunChat(runState)
        }
      }, 5000)

      const invoke = api().chatDirectStream
      if (typeof invoke !== 'function') {
        throw new Error('对话接口不可用（请重启应用后重试）')
      }

      let result
      try {
        result = await invoke(payload)
      } catch (e) {
        if (runState.userAborted) {
          return { result: { stopReason: 'aborted', aborted: true }, assistantMsg }
        }
        runState.streamError = stripElectronErrorPrefix(e)
        return { result: { stopReason: 'error' }, assistantMsg }
      }

      if (stalled && !runState.userAborted) {
        return { result: { stopReason: 'error' }, assistantMsg }
      }

      // Sync final model/providerId onto target session if resolved via fallback
      const hadProviderId = Boolean(sess.providerId)
      if (result?.providerId && !hadProviderId) {
        sess.providerId = result.providerId
        if (result?.provider) sess.provider = result.provider
      } else if (result?.provider && !sess.provider) {
        sess.provider = result.provider
      }

      // Ensure streamed text/thinking matches authoritative result if any final chunk was coalesced
      if (result?.text && assistantMsg) {
        const textBlock = Array.isArray(assistantMsg.content)
          ? assistantMsg.content.find(c => c.type === 'text')
          : null
        if (textBlock && textBlock.text.length < result.text.length) {
          textBlock.text = result.text
        }
      }
      if (result?.thinking && assistantMsg && (assistantMsg.thinkingChars || 0) < result.thinking.length) {
        assistantMsg.thinkingText = result.thinking
        assistantMsg.thinkingChars = result.thinking.length
      }

      return { result: result || { stopReason: 'error' }, assistantMsg }
    } finally {
      if (stallTimer) clearInterval(stallTimer)
      disposers.forEach(d => { if (typeof d === 'function') d() })
      if (assistantMsg) assistantMsg.isStreaming = false
      if (runState.chatId === chatId) runState.chatId = null
    }
  }

  /** 执行工具调用 */
  async function executeTool(tc, runState) {
    if (tc.name !== 'web_search') return null
    const input = tc.input && typeof tc.input === 'object' ? tc.input : {}
    const query = String(input.query || '').trim()
    if (!query) return { input, result: { query: '', results: [], engine: '', error: '缺少搜索关键词' } }

    runState.activeToolCall = { id: tc.id, name: tc.name, input: query }
    try {
      const res = await api().chatWebSearch?.({ query })
      return {
        input,
        result: {
          query,
          results: Array.isArray(res?.results) ? res.results : [],
          engine: res?.engine || '',
          warning: res?.warning || '',
          error: res?.error || '',
        },
      }
    } catch (e) {
      return {
        input,
        result: { query, results: [], engine: '', error: stripElectronErrorPrefix(e) },
      }
    } finally {
      runState.activeToolCall = null
    }
  }

  /** 清理指定会话尾部既无文本也无思考也无 tool_use 的空白 assistant 占位 */
  function removeEmptyTrailingAssistant(sess) {
    const msgs = sess?.messages
    if (!Array.isArray(msgs) || msgs.length === 0) return
    const last = msgs[msgs.length - 1]
    if (
      last?.role === 'assistant'
      && !extractTextFromBlocks(last.content).trim()
      && !(Number(last.thinkingChars) > 0)
      && !String(last.thinkingText || '').trim()
      && !(Array.isArray(last.content) && last.content.some(c => c && c.type === 'tool_use'))
    ) {
      msgs.pop()
    }
  }

  /** 首轮回复完成后异步轻量生成标题（即使已切到其他会话也能正确命名并持久化） */
  function triggerAsyncTitleGeneration(targetSessionId, sess, initialTitle) {
    if (!targetSessionId || !sess || chatSession.isDeletedSession?.(targetSessionId)) return
    const messages = JSON.parse(JSON.stringify(sess.messages || []))
    const userCount = messages.filter(m => m.role === 'user').length
    if (userCount !== 1) return
    if (typeof api().chatGenerateTitle !== 'function') return

    const providerId = sess.providerId || ''
    const provider = sess.provider || 'claude'
    const model = sess.model || ''

    void api().chatGenerateTitle({ messages, providerId, provider, model })
      .then(async (generated) => {
        const nextTitle = String(generated || '').trim()
        if (!nextTitle || nextTitle === initialTitle) return
        if (chatSession.isDeletedSession?.(targetSessionId)) return
        const liveSess = chatSession.getSessionRecord?.(targetSessionId) || sess
        if (liveSess && liveSess.title === initialTitle) {
          liveSess.title = nextTitle
          await chatSession.saveSessionById?.(targetSessionId)
          await chatSession.loadList?.()
        }
      })
      .catch(() => {})
  }

  /** 核心多轮工具循环（全程严格绑定 targetSessionId 与 sess） */
  async function runTurnLoop(targetSessionId, sess, runState, { allowAutoTitle = false, initialTitleSnapshot = '' } = {}) {
    const turnStart = Date.now()
    const turnUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }
    let completedTurn = false
    let lastTurnAssistant = null

    for (let iter = 0; iter < MAX_TOOL_ITERATIONS; iter++) {
      const { result, assistantMsg } = await doApiCall(targetSessionId, sess, runState)
      lastTurnAssistant = assistantMsg

      // 严格消费主进程已归一化的 token 语义（渲染端不解释原始字段）
      if (result?.usage) {
        turnUsage.inputTokens += Number(result.usage.inputTokens) || 0
        turnUsage.outputTokens += Number(result.usage.outputTokens) || 0
        turnUsage.cacheReadTokens += Number(result.usage.cacheReadTokens) || 0
        turnUsage.cacheCreationTokens += Number(result.usage.cacheCreationTokens) || 0
      }

      if (runState.userAborted || result?.aborted || result?.stopReason === 'aborted') {
        removeEmptyTrailingAssistant(sess)
        break
      }
      if (result?.stopReason === 'error') {
        removeEmptyTrailingAssistant(sess)
        break
      }

      const toolCalls = Array.isArray(result?.toolCalls) ? result.toolCalls.filter(t => t && t.id && t.name) : []
      if (toolCalls.length === 0) {
        completedTurn = true
        break
      }

      for (const tc of toolCalls) {
        if (assistantMsg && Array.isArray(assistantMsg.content)) {
          assistantMsg.content.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.input || {} })
        }
      }

      for (const tc of toolCalls) {
        if (runState.userAborted) break
        const exec = await executeTool(tc, runState)
        const resultObj = exec?.result || { query: '', results: [], error: `不支持的工具：${tc.name}` }
        chatSession.addMessageToSession(targetSessionId, {
          role: 'tool',
          toolUseId: tc.id,
          toolName: tc.name,
          query: exec?.input?.query || '',
          resultCount: resultObj.results?.length || 0,
          engine: resultObj.engine || '',
          warning: resultObj.warning || '',
          error: resultObj.error || '',
          content: JSON.stringify(resultObj, null, 2),
        })
      }

      if (runState.userAborted) break
    }

    // 附着完整 per-turn token + 用时 + 完成本机时间戳（供 TokenMetaRow 完整展示）
    const targetAssistant = (lastTurnAssistant && Array.isArray(sess.messages) && sess.messages.includes(lastTurnAssistant))
      ? lastTurnAssistant
      : findLastAssistantInSession(sess)
    if (targetAssistant && (completedTurn || turnUsage.inputTokens > 0 || turnUsage.outputTokens > 0)) {
      const completedAt = Date.now()
      targetAssistant._turnTokens = {
        inputTokens: turnUsage.inputTokens,
        outputTokens: turnUsage.outputTokens,
        cacheReadTokens: turnUsage.cacheReadTokens,
        cacheCreationTokens: turnUsage.cacheCreationTokens,
        durationMs: Math.max(0, completedAt - turnStart),
        completedAt,
      }
    }

    if (completedTurn && allowAutoTitle && !runState.userAborted) {
      triggerAsyncTitleGeneration(targetSessionId, sess, initialTitleSnapshot)
    }
  }

  /** 内部上下文压缩实现（调用方已持有 runState.isStreaming 锁） */
  async function performContextCompression(targetSessionId, sess, runState) {
    const existingSummary = sess.contextSummary || ''
    const history = sess.messages || []
    if (!history.length && !existingSummary) return

    const compressPrompt = '请将以下对话内容压缩为一段简洁的摘要（200字以内），保留关键信息：\n- 用户的核心问题和需求\n- AI 提供的关键结论和发现\n- 重要的上下文信息\n\n仅输出摘要文本，不要加任何前缀。'
    const inputParts = []
    if (existingSummary) inputParts.push(`## 之前的对话摘要\n${existingSummary}`)
    const historyText = history
      .filter(m => m.role === 'user' || m.role === 'assistant')
      .map(m => {
        const role = m.role === 'user' ? '用户' : '助手'
        const text = extractTextFromBlocks(m.content)
        return text.trim() ? `[${role}] ${text}` : ''
      })
      .filter(Boolean)
      .join('\n\n')
    if (historyText) inputParts.push(`## 最近的对话\n${historyText}`)
    if (!inputParts.length) return

    const chatId = genChatId()
    runState.chatId = chatId
    try {
      const result = await api().chatDirectStream?.({
        chatId,
        providerId: sess.providerId || '',
        provider: sess.provider || 'claude',
        model: sess.model || '',
        effort: 'off',
        systemPrompt: '你是一个对话摘要助手。请简洁地总结对话内容。',
        messages: [{ role: 'user', content: `${compressPrompt}\n\n${inputParts.join('\n\n')}` }],
        maxTokens: 1024,
        idleTimeoutMs: 60_000,
      })

      const summary = String(result?.text || '').trim()
      if (!summary || runState.userAborted) {
        if (!runState.userAborted) runState.streamError = '上下文压缩失败：未收到摘要内容'
        return
      }

      const previousSummary = sess.contextSummary
      const previousMessages = [...sess.messages]
      const previousUpdatedAt = sess.updatedAt
      sess.contextSummary = summary
      sess.messages = []
      const saved = await chatSession.saveSessionById(targetSessionId)
      if (!saved) {
        sess.contextSummary = previousSummary
        sess.messages = previousMessages
        sess.updatedAt = previousUpdatedAt
        throw new Error('摘要保存失败')
      }
    } finally {
      if (runState.chatId === chatId) runState.chatId = null
    }
  }

  function trackSessionRun(sessionId, taskPromise) {
    activeRunPromises.set(sessionId, taskPromise)
    taskPromise.finally(() => {
      if (activeRunPromises.get(sessionId) === taskPromise) {
        activeRunPromises.delete(sessionId)
      }
    })
    return taskPromise
  }

  /** 发送新消息（按 targetSessionId 锁定上下文，用户消息零延迟先落盘，后台流式不受切会话影响） */
  async function sendMessage(text, images = [], files = [], opts = {}) {
    let readyNotified = false
    const notifyReady = () => {
      if (!readyNotified) {
        readyNotified = true
        try { opts?.onUserMessageReady?.() } catch (_) {}
      }
    }

    const targetSessionId = normalizeId(opts?.sessionId || chatSession.currentSessionId.value)
    if (!targetSessionId) {
      notifyReady()
      return
    }

    const runState = getOrCreateRunState(targetSessionId)
    if (!runState || runState.isStreaming) {
      notifyReady()
      return
    }

    const sess = await chatSession.ensureSessionRecord(targetSessionId)
    if (!sess || !sess.id || runState.isStreaming || chatSession.isDeletedSession?.(targetSessionId)) {
      notifyReady()
      return
    }

    runState.isStreaming = true
    runState.streamError = null
    runState.activeToolCall = null
    runState.userAborted = false

    const runTask = (async () => {
      try {
        try {
          if (estimateTokens(sess) > AUTO_COMPRESS_THRESHOLD) {
            await performContextCompression(targetSessionId, sess, runState)
            if (runState.userAborted) return
          }
        } catch (_) {}

        const hadUserMessagesBefore = (sess.messages || []).some(m => m.role === 'user')

        const userContent = []
        for (const img of (images || [])) {
          const data = img.data || img.base64 || (typeof img.dataUrl === 'string' ? img.dataUrl.split(',')[1] : '')
          if (!data) continue
          const { data: compressed, mediaType: compressedType } = await compressLargeImage(data, img.mediaType || 'image/png')
          userContent.push({ type: 'image', mediaType: compressedType, data: compressed })
        }
        for (const file of (files || [])) {
          if (!file || file.content == null) continue
          userContent.push({
            type: 'file',
            name: file.name || 'file.txt',
            size: Number(file.size) || String(file.content).length,
            content: String(file.content),
          })
        }
        if (text || userContent.length === 0) {
          userContent.push({ type: 'text', text: text || '' })
        }

        if (runState.userAborted || chatSession.isDeletedSession?.(targetSessionId)) return

        chatSession.addMessageToSession(targetSessionId, { role: 'user', content: userContent })
        const initialTitleSnapshot = sess.title

        // 用户消息即刻落盘：哪怕下一秒切走会话或退出进程，用户提问与自动标题也 100% 已保存
        try {
          await chatSession.saveSessionById(targetSessionId)
          void chatSession.loadList?.()
        } catch (_) {}

        notifyReady()

        if (runState.userAborted || chatSession.isDeletedSession?.(targetSessionId)) return

        await runTurnLoop(targetSessionId, sess, runState, {
          allowAutoTitle: !hadUserMessagesBefore,
          initialTitleSnapshot,
        })
      } catch (e) {
        console.error('[useChatStream] error:', e)
        if (!runState.userAborted) {
          runState.streamError = stripElectronErrorPrefix(e)
        }
      } finally {
        notifyReady()
        runState.isStreaming = false
        runState.activeToolCall = null
        runState.chatId = null
        runState.userAborted = false
        if (chatSession.isDeletedSession?.(targetSessionId)) {
          runsBySessionId.delete(targetSessionId)
        } else {
          try { await chatSession.saveSessionById(targetSessionId) } catch (_) {}
          try { await chatSession.loadList?.() } catch (_) {}
        }
      }
    })()

    return trackSessionRun(targetSessionId, runTask)
  }

  /** 重新生成指定下标的助手消息（截断该条及后续轮次，按 targetSessionId 隔离） */
  async function regenerateAt(assistantIndex, opts = {}) {
    const targetSessionId = normalizeId(opts?.sessionId || chatSession.currentSessionId.value)
    if (!targetSessionId) return
    const runState = getOrCreateRunState(targetSessionId)
    if (!runState || runState.isStreaming) return

    const sess = await chatSession.ensureSessionRecord(targetSessionId)
    if (!sess || !sess.id || runState.isStreaming || chatSession.isDeletedSession?.(targetSessionId)) return

    const msgs = sess.messages || []
    if (assistantIndex < 0 || assistantIndex >= msgs.length) return

    // 回退到该条 assistant 之前（如果前面有同一轮的 tool 调用也一起清理）
    let cutIndex = assistantIndex
    while (cutIndex > 0 && msgs[cutIndex - 1]?.role !== 'user') {
      cutIndex -= 1
    }
    if (cutIndex === 0 && msgs[0]?.role !== 'user') return

    chatSession.truncateSessionMessagesFrom(targetSessionId, cutIndex)

    runState.isStreaming = true
    runState.streamError = null
    runState.activeToolCall = null
    runState.userAborted = false

    const runTask = (async () => {
      try {
        try { await chatSession.saveSessionById(targetSessionId) } catch (_) {}
        await runTurnLoop(targetSessionId, sess, runState, { allowAutoTitle: false })
      } catch (e) {
        if (!runState.userAborted) {
          runState.streamError = stripElectronErrorPrefix(e)
        }
      } finally {
        runState.isStreaming = false
        runState.activeToolCall = null
        runState.chatId = null
        runState.userAborted = false
        if (chatSession.isDeletedSession?.(targetSessionId)) {
          runsBySessionId.delete(targetSessionId)
        } else {
          try { await chatSession.saveSessionById(targetSessionId) } catch (_) {}
          try { await chatSession.loadList?.() } catch (_) {}
        }
      }
    })()

    return trackSessionRun(targetSessionId, runTask)
  }

  /** 编辑用户消息并重发（保留原附件，截断后续轮次重新生成，按 targetSessionId 隔离） */
  async function editAndResend(userIndex, newText, opts = {}) {
    const targetSessionId = normalizeId(opts?.sessionId || chatSession.currentSessionId.value)
    if (!targetSessionId) return
    const runState = getOrCreateRunState(targetSessionId)
    if (!runState || runState.isStreaming) return

    const sess = await chatSession.ensureSessionRecord(targetSessionId)
    if (!sess || !sess.id || runState.isStreaming || chatSession.isDeletedSession?.(targetSessionId)) return

    const msgs = sess.messages || []
    const target = msgs[userIndex]
    if (!target || target.role !== 'user') return

    const trimmed = String(newText || '').trim()
    const existingBlocks = Array.isArray(target.content)
      ? target.content.filter(b => b && (b.type === 'image' || b.type === 'file'))
      : []
    if (!trimmed && existingBlocks.length === 0) return

    const nextContent = [...existingBlocks]
    if (trimmed) nextContent.push({ type: 'text', text: trimmed })
    target.content = nextContent

    chatSession.truncateSessionMessagesFrom(targetSessionId, userIndex + 1)

    runState.isStreaming = true
    runState.streamError = null
    runState.activeToolCall = null
    runState.userAborted = false

    const runTask = (async () => {
      try {
        try {
          await chatSession.saveSessionById(targetSessionId)
          void chatSession.loadList?.()
        } catch (_) {}
        await runTurnLoop(targetSessionId, sess, runState, { allowAutoTitle: false })
      } catch (e) {
        if (!runState.userAborted) {
          runState.streamError = stripElectronErrorPrefix(e)
        }
      } finally {
        runState.isStreaming = false
        runState.activeToolCall = null
        runState.chatId = null
        runState.userAborted = false
        if (chatSession.isDeletedSession?.(targetSessionId)) {
          runsBySessionId.delete(targetSessionId)
        } else {
          try { await chatSession.saveSessionById(targetSessionId) } catch (_) {}
          try { await chatSession.loadList?.() } catch (_) {}
        }
      }
    })()

    return trackSessionRun(targetSessionId, runTask)
  }

  /** 压缩指定会话上下文：用该会话渠道直连生成简洁摘要 */
  async function compressContext(opts = {}) {
    const targetSessionId = normalizeId(opts?.sessionId || chatSession.currentSessionId.value)
    if (!targetSessionId) return
    const runState = getOrCreateRunState(targetSessionId)
    if (!runState || runState.isStreaming) return

    const sess = await chatSession.ensureSessionRecord(targetSessionId)
    if (!sess || !sess.id || runState.isStreaming || chatSession.isDeletedSession?.(targetSessionId)) return
    if (!(sess.messages || []).length && !sess.contextSummary) return

    runState.isStreaming = true
    runState.streamError = null
    runState.userAborted = false

    const runTask = (async () => {
      try {
        await performContextCompression(targetSessionId, sess, runState)
      } catch (e) {
        console.warn('[compressContext] failed:', e)
        if (!runState.userAborted) {
          runState.streamError = '上下文压缩失败：' + stripElectronErrorPrefix(e)
        }
      } finally {
        runState.chatId = null
        runState.isStreaming = false
        runState.userAborted = false
        if (chatSession.isDeletedSession?.(targetSessionId)) {
          runsBySessionId.delete(targetSessionId)
        }
      }
    })()

    return trackSessionRun(targetSessionId, runTask)
  }

  return {
    isStreaming,
    streamError,
    activeToolCall,
    streamingSessionIds,
    isSessionStreaming,
    getSessionError,
    setSessionError,
    clearSessionError,
    sendMessage,
    regenerateAt,
    editAndResend,
    stopStreaming,
    compressContext,
  }
}
