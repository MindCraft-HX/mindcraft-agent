import { ref } from 'vue'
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

/**
 * 简易对话 - 统一四协议直连流式引擎 + Tool Loop
 *
 * 会话内消息格式（与底层协议解耦）：
 * - user:      { role:'user', content:[{type:'image', mediaType, data}..., {type:'file', name, content, size}..., {type:'text', text}] }
 * - assistant: { role:'assistant', content:[{type:'text',text}, {type:'tool_use', id, name, input}], _turnTokens? }
 * - tool:      { role:'tool', toolUseId, toolName, query, resultCount, engine?, warning?, error?, content }
 */
export function useChatStream(chatSession) {
  const isStreaming = ref(false)
  const activeToolCall = ref(null)
  const streamError = ref(null)

  let currentChatId = null
  let userAborted = false

  const api = () => window.electronAPI || {}

  /** 重建传给主进程 directChatTransport 的规范消息列表（自动净化空消息） */
  function buildTransportMessages() {
    const out = []
    for (const m of (chatSession.currentSession.messages || [])) {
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

  /** 执行单次直连流式调用 */
  async function doApiCall() {
    const sess = chatSession.currentSession
    const chatId = genChatId()
    currentChatId = chatId
    streamError.value = null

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
      messages: buildTransportMessages(),
      tools: sess.webSearchEnabled ? [WEB_SEARCH_TOOL] : [],
      maxTokens: 8192,
      idleTimeoutMs: IDLE_TIMEOUT_MS,
    }

    const assistantMsg = {
      role: 'assistant',
      content: [{ type: 'text', text: '' }],
      isStreaming: true,
      thinkingChars: 0,
      thinkingText: '',
    }
    chatSession.addMessage(assistantMsg)

    const disposers = []
    let lastActivity = Date.now()
    let stallTimer = null

    try {
      const appendText = (text) => {
        if (!text) return
        lastActivity = Date.now()
        const msg = chatSession.getLastAssistant?.()
        if (!msg) return
        const textBlock = Array.isArray(msg.content) ? msg.content.find(c => c.type === 'text') : null
        if (textBlock) textBlock.text += text
      }
      const onThinking = (text) => {
        if (!text) return
        lastActivity = Date.now()
        const msg = chatSession.getLastAssistant?.()
        if (msg) {
          msg.thinkingChars = (msg.thinkingChars || 0) + text.length
          msg.thinkingText = (msg.thinkingText || '') + text
        }
      }

      const d1 = api().onChatStreamChunk?.((ev) => { if (ev?.chatId === chatId) appendText(ev.text || '') })
      const d2 = api().onChatStreamThinking?.((ev) => { if (ev?.chatId === chatId) onThinking(ev.text || '') })
      const d3 = api().onChatStreamToolStart?.((ev) => {
        if (ev?.chatId !== chatId) return
        lastActivity = Date.now()
        activeToolCall.value = { id: ev.id || '', name: ev.name || '', input: '' }
      })
      const d4 = api().onChatStreamToolDelta?.((ev) => {
        if (ev?.chatId !== chatId) return
        lastActivity = Date.now()
        if (!activeToolCall.value) activeToolCall.value = { id: ev.id || '', name: ev.name || '', input: '' }
        if (ev.delta) activeToolCall.value.input += ev.delta
      })
      disposers.push(d1, d2, d3, d4)

      stallTimer = setInterval(() => {
        if (Date.now() - lastActivity > STALL_TIMEOUT) {
          streamError.value = '响应超时（120s 无数据流），已自动中止'
          abortCurrent()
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
        if (userAborted) return { stopReason: 'aborted' }
        streamError.value = stripElectronErrorPrefix(e)
        return { stopReason: 'error' }
      }

      // Sync final model/providerId if resolved via fallback
      const hadProviderId = Boolean(sess.providerId)
      if (result?.providerId && !hadProviderId) {
        sess.providerId = result.providerId
        if (result?.provider) sess.provider = result.provider
      } else if (result?.provider && !sess.provider) {
        sess.provider = result.provider
      }

      // Ensure streamed text matches authoritative result if any final chunk was coalesced
      if (result?.text) {
        const msg = chatSession.getLastAssistant?.()
        const textBlock = Array.isArray(msg?.content) ? msg.content.find(c => c.type === 'text') : null
        if (textBlock && textBlock.text.length < result.text.length) {
          textBlock.text = result.text
        }
      }

      return result || { stopReason: 'error' }
    } finally {
      if (stallTimer) clearInterval(stallTimer)
      disposers.forEach(d => { if (typeof d === 'function') d() })
      const lastMsg = chatSession.getLastAssistant?.()
      if (lastMsg) lastMsg.isStreaming = false
      if (currentChatId === chatId) currentChatId = null
    }
  }

  /** 执行工具调用 */
  async function executeTool(tc) {
    if (tc.name !== 'web_search') return null
    const input = tc.input && typeof tc.input === 'object' ? tc.input : {}
    const query = String(input.query || '').trim()
    if (!query) return { input, result: { query: '', results: [], engine: '', error: '缺少搜索关键词' } }

    activeToolCall.value = { id: tc.id, name: tc.name, input: query }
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
      activeToolCall.value = null
    }
  }

  function removeEmptyTrailingAssistant() {
    const msgs = chatSession.currentSession.messages
    const last = msgs[msgs.length - 1]
    if (
      last?.role === 'assistant'
      && !extractTextFromBlocks(last.content).trim()
      && !(Array.isArray(last.content) && last.content.some(c => c.type === 'tool_use'))
    ) {
      msgs.pop()
    }
  }

  /** 首轮回复完成后异步轻量生成标题（绝不阻塞主对话，失败静默保持截取标题） */
  function triggerAsyncTitleGeneration(sessionId, initialTitle) {
    const sess = chatSession.currentSession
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
        // Only apply if user hasn't manually renamed or switched away
        if (chatSession.currentSessionId.value === sessionId && chatSession.currentSession.title === initialTitle) {
          chatSession.currentSession.title = nextTitle
          await chatSession.saveSession?.()
          await chatSession.loadList?.()
        }
      })
      .catch(() => {})
  }

  /** 核心多轮工具循环（sendMessage / regenerateAt / editAndResend 共用） */
  async function runTurnLoop({ allowAutoTitle = false, initialTitleSnapshot = '' } = {}) {
    const sessionId = chatSession.currentSession.id
    const turnStart = Date.now()
    const turnUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }
    let completedTurn = false

    for (let iter = 0; iter < MAX_TOOL_ITERATIONS; iter++) {
      const result = await doApiCall()

      // 严格消费主进程已归一化的 token 语义（渲染端不解释原始字段）
      if (result?.usage) {
        turnUsage.inputTokens += Number(result.usage.inputTokens) || 0
        turnUsage.outputTokens += Number(result.usage.outputTokens) || 0
        turnUsage.cacheReadTokens += Number(result.usage.cacheReadTokens) || 0
        turnUsage.cacheCreationTokens += Number(result.usage.cacheCreationTokens) || 0
      }

      if (userAborted || result?.aborted || result?.stopReason === 'aborted') break
      if (result?.stopReason === 'error') {
        removeEmptyTrailingAssistant()
        break
      }

      const toolCalls = Array.isArray(result?.toolCalls) ? result.toolCalls.filter(t => t && t.id && t.name) : []
      if (toolCalls.length === 0) {
        completedTurn = true
        break
      }

      const lastMsg = chatSession.getLastAssistant?.()
      for (const tc of toolCalls) {
        if (lastMsg && Array.isArray(lastMsg.content)) {
          lastMsg.content.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.input || {} })
        }
      }

      for (const tc of toolCalls) {
        const exec = await executeTool(tc)
        const resultObj = exec?.result || { query: '', results: [], error: `不支持的工具：${tc.name}` }
        chatSession.addMessage({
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

      if (userAborted) break
    }

    // 附着完整 per-turn token + 用时 + 完成本机时间戳（供 TokenMetaRow 完整展示）
    const lastMsg = chatSession.getLastAssistant?.()
    if (lastMsg && (completedTurn || turnUsage.inputTokens > 0 || turnUsage.outputTokens > 0)) {
      const completedAt = Date.now()
      lastMsg._turnTokens = {
        inputTokens: turnUsage.inputTokens,
        outputTokens: turnUsage.outputTokens,
        cacheReadTokens: turnUsage.cacheReadTokens,
        cacheCreationTokens: turnUsage.cacheCreationTokens,
        durationMs: Math.max(0, completedAt - turnStart),
        completedAt,
      }
    }

    if (completedTurn && allowAutoTitle && !userAborted) {
      triggerAsyncTitleGeneration(sessionId, initialTitleSnapshot)
    }
  }

  /** 发送新消息（支持文本 + 多图 + 轻量纯文本文件附件） */
  async function sendMessage(text, images = [], files = []) {
    if (isStreaming.value) return
    if (!chatSession.currentSession.id) return

    try {
      if (estimateTokens(chatSession.currentSession) > AUTO_COMPRESS_THRESHOLD) {
        await compressContext()
      }
    } catch (_) {}

    const hadUserMessagesBefore = (chatSession.currentSession.messages || []).some(m => m.role === 'user')

    isStreaming.value = true
    streamError.value = null
    activeToolCall.value = null
    userAborted = false

    try {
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
      chatSession.addMessage({ role: 'user', content: userContent })

      const initialTitleSnapshot = chatSession.currentSession.title
      await runTurnLoop({ allowAutoTitle: !hadUserMessagesBefore, initialTitleSnapshot })
    } catch (e) {
      console.error('[useChatStream] error:', e)
      streamError.value = stripElectronErrorPrefix(e)
    } finally {
      isStreaming.value = false
      activeToolCall.value = null
      userAborted = false
      try { await chatSession.saveSession?.() } catch (_) {}
      try { await chatSession.loadList?.() } catch (_) {}
    }
  }

  /** 重新生成指定下标的助手消息（截断该条及后续轮次） */
  async function regenerateAt(assistantIndex) {
    if (isStreaming.value) return
    const msgs = chatSession.currentSession.messages || []
    if (assistantIndex < 0 || assistantIndex >= msgs.length) return

    // 回退到该条 assistant 之前（如果前面有同一轮的 tool 调用也一起清理）
    let cutIndex = assistantIndex
    while (cutIndex > 0 && msgs[cutIndex - 1]?.role !== 'user') {
      cutIndex -= 1
    }
    if (cutIndex === 0 && msgs[0]?.role !== 'user') return

    chatSession.truncateMessagesFrom(cutIndex)

    isStreaming.value = true
    streamError.value = null
    activeToolCall.value = null
    userAborted = false

    try {
      await runTurnLoop({ allowAutoTitle: false })
    } catch (e) {
      streamError.value = stripElectronErrorPrefix(e)
    } finally {
      isStreaming.value = false
      activeToolCall.value = null
      userAborted = false
      try { await chatSession.saveSession?.() } catch (_) {}
    }
  }

  /** 编辑用户消息并重发（保留原附件，截断后续轮次重新生成） */
  async function editAndResend(userIndex, newText) {
    if (isStreaming.value) return
    const msgs = chatSession.currentSession.messages || []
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

    chatSession.truncateMessagesFrom(userIndex + 1)

    isStreaming.value = true
    streamError.value = null
    activeToolCall.value = null
    userAborted = false

    try {
      await runTurnLoop({ allowAutoTitle: false })
    } catch (e) {
      streamError.value = stripElectronErrorPrefix(e)
    } finally {
      isStreaming.value = false
      activeToolCall.value = null
      userAborted = false
      try { await chatSession.saveSession?.() } catch (_) {}
    }
  }

  /** 中止当前主进程流 */
  function abortCurrent() {
    const id = currentChatId
    if (!id) return
    api().chatDirectAbort?.({ chatId: id })
  }

  /** 停止流式 */
  function stopStreaming() {
    userAborted = true
    abortCurrent()
    if (!currentChatId && isStreaming.value) {
      isStreaming.value = false
      activeToolCall.value = null
      streamError.value = null
    }
  }

  /** 压缩上下文：用当前渠道直连生成简洁摘要 */
  async function compressContext() {
    const sess = chatSession.currentSession
    const existingSummary = sess.contextSummary || ''
    const history = sess.messages || []
    if (!history.length && !existingSummary) return

    isStreaming.value = true
    streamError.value = null
    userAborted = false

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
    if (!inputParts.length) {
      isStreaming.value = false
      return
    }

    try {
      const chatId = genChatId()
      currentChatId = chatId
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
      if (!summary || userAborted) {
        if (!userAborted) streamError.value = '上下文压缩失败：未收到摘要内容'
        return
      }

      const previousSummary = sess.contextSummary
      const previousMessages = sess.messages
      const previousUpdatedAt = sess.updatedAt
      sess.contextSummary = summary
      sess.messages = []
      const saved = await chatSession.saveSession?.()
      if (!saved) {
        sess.contextSummary = previousSummary
        sess.messages = previousMessages
        sess.updatedAt = previousUpdatedAt
        throw new Error('摘要保存失败')
      }
    } catch (e) {
      console.warn('[compressContext] failed:', e)
      streamError.value = '上下文压缩失败：' + stripElectronErrorPrefix(e)
    } finally {
      currentChatId = null
      isStreaming.value = false
    }
  }

  return {
    isStreaming,
    streamError,
    activeToolCall,
    sendMessage,
    regenerateAt,
    editAndResend,
    stopStreaming,
    compressContext,
  }
}
