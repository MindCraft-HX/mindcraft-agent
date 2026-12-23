'use strict'

/**
 * Stateless four-protocol SSE streaming direct chat transport.
 *
 * Designed to be directly callable from any main-process module — including
 * Simple Chat ("对话") and future `/btw` side-question quick answers — without
 * depending on Electron, SQLite, or CLI child processes.
 *
 * Supported wire protocols:
 *   - 'anthropic'               POST {base}/v1/messages (x-api-key + anthropic-version)
 *   - 'openai-responses'        POST {base}/responses (Authorization: Bearer)
 *   - 'openai-chat-completions' POST {base}/chat/completions (Authorization: Bearer)
 *   - 'gemini'                  POST {base}/v1beta/models/{model}:streamGenerateContent?alt=sse (x-goog-api-key)
 *
 * Guarantees:
 *   - Idle/stall timeout (default 120s) reset on response headers and every stream chunk.
 *   - Token usage normalized strictly to MindCraft UI semantics:
 *       inputTokens = regularInput + cacheCreationTokens
 *       outputTokens = output
 *       cacheReadTokens = cacheRead
 *   - Zero secret leakage: API keys (including prefixes/lengths) are never logged or
 *     included in thrown error messages.
 */

const {
  ANTHROPIC_DEFAULT_BASE_URL,
  ANTHROPIC_VERSION,
  GEMINI_DEFAULT_BASE_URL,
  toAnthropicRuntimeBaseUrl,
  toGeminiRuntimeBaseUrl,
  toProbeBaseUrl,
} = require('../shared/channelProbe')

const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1'
const DEFAULT_IDLE_TIMEOUT_MS = 120_000
const DEFAULT_MAX_TOKENS = 8192

const DIRECT_PROTOCOLS = Object.freeze({
  ANTHROPIC: 'anthropic',
  OPENAI_RESPONSES: 'openai-responses',
  OPENAI_CHAT_COMPLETIONS: 'openai-chat-completions',
  GEMINI: 'gemini',
})

const BRIDGED_CLAUDE_EFFORTS = Object.freeze(['low', 'medium', 'high'])
const BRIDGED_CLAUDE_ID_RE = /^(claude-(?:sonnet|opus)-5-5)(?:-(minimal|low|medium|high|xhigh|max|ultra))?$/i

const ANTHROPIC_THINKING_BUDGETS = Object.freeze({
  low: 4000,
  medium: 10000,
  high: 16000,
  xhigh: 16000,
  max: 16000,
})

function normalizeProtocol(raw = '') {
  const value = String(raw || '').trim().toLowerCase()
  if (value === 'anthropic' || value === 'anthropic-messages' || value === 'claude') {
    return DIRECT_PROTOCOLS.ANTHROPIC
  }
  if (value === 'gemini' || value === 'google' || value === 'genai' || value === 'antigravity') {
    return DIRECT_PROTOCOLS.GEMINI
  }
  if (
    value === 'openai-chat-completions'
    || value === 'openai-completions'
    || value === 'chat'
    || value === 'chat_completions'
    || value === 'chat-completions'
  ) {
    return DIRECT_PROTOCOLS.OPENAI_CHAT_COMPLETIONS
  }
  if (value === 'openai-responses' || value === 'responses' || value === 'codex' || value === 'openai') {
    return DIRECT_PROTOCOLS.OPENAI_RESPONSES
  }
  return DIRECT_PROTOCOLS.ANTHROPIC
}

function normalizeEffort(raw = '') {
  const value = String(raw || '').trim().toLowerCase()
  if (!value || value === 'off' || value === 'none') return ''
  if (value === 'minimal' || value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh' || value === 'max') {
    return value
  }
  return ''
}

function resolveBridgedClaudeTargetModel(model = '', effort = '') {
  const trimmed = String(model || '').trim()
  const match = BRIDGED_CLAUDE_ID_RE.exec(trimmed)
  if (!match) return trimmed
  const baseModel = match[1].toLowerCase()
  const suffixEffort = match[2] ? match[2].toLowerCase() : ''
  const raw = String(effort || suffixEffort || 'high').trim().toLowerCase()
  let clamped = 'high'
  if (BRIDGED_CLAUDE_EFFORTS.includes(raw)) clamped = raw
  else if (raw === 'minimal') clamped = 'low'
  else if (raw === 'xhigh' || raw === 'max' || raw === 'ultra') clamped = 'high'
  return `${baseModel}-${clamped}`
}

/**
 * Scrub secrets from error text before surfacing to callers or renderer.
 * Never logs or exposes API key prefixes or lengths.
 */
function redactSecrets(text, secrets = []) {
  let out = String(text ?? '')
  for (const secret of Array.isArray(secrets) ? secrets : [secrets]) {
    const s = String(secret || '').trim()
    if (s.length >= 4) {
      out = out.split(s).join('[REDACTED]')
    }
  }
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]{8,}/gi, '$1[REDACTED]')
  out = out.replace(/((?:x-api-key|x-goog-api-key|api[_-]?key|authorization)["']?\s*[:=]\s*["']?)[A-Za-z0-9._\-+/=]{8,}/gi, '$1[REDACTED]')
  out = out.replace(/([?&](?:key|api_key)=)[^&\s]+/gi, '$1[REDACTED]')
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
  out = out.replace(/\bAIza[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]')
  return out
}

function toSafeInt(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
}

/**
 * Normalize raw provider usage into MindCraft canonical semantics:
 *   inputTokens = regularInput + cacheCreationTokens
 *   outputTokens = output
 *   cacheReadTokens = cacheRead
 */
function normalizeDirectUsage(protocol, raw) {
  if (!raw || typeof raw !== 'object') return null
  const proto = normalizeProtocol(protocol)

  if (proto === DIRECT_PROTOCOLS.ANTHROPIC) {
    const regularInput = toSafeInt(raw.input_tokens ?? raw.inputTokens)
    const cacheCreationTokens = toSafeInt(raw.cache_creation_input_tokens ?? raw.cacheCreationTokens)
    const cacheReadTokens = toSafeInt(raw.cache_read_input_tokens ?? raw.cacheReadTokens)
    const outputTokens = toSafeInt(raw.output_tokens ?? raw.outputTokens)
    const inputTokens = regularInput + cacheCreationTokens
    if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0 && cacheCreationTokens === 0) {
      return null
    }
    return { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens }
  }

  if (proto === DIRECT_PROTOCOLS.OPENAI_RESPONSES) {
    const totalInput = toSafeInt(raw.input_tokens ?? raw.prompt_tokens)
    const cacheReadTokens = toSafeInt(
      raw.input_tokens_details?.cached_tokens
      ?? raw.prompt_tokens_details?.cached_tokens
      ?? raw.cached_tokens,
    )
    const cacheCreationTokens = toSafeInt(raw.cache_creation_input_tokens)
    const regularInput = Math.max(0, totalInput - cacheReadTokens)
    const inputTokens = regularInput + cacheCreationTokens
    const outputTokens = toSafeInt(raw.output_tokens ?? raw.completion_tokens)
    if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0) return null
    return { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens }
  }

  if (proto === DIRECT_PROTOCOLS.OPENAI_CHAT_COMPLETIONS) {
    const totalInput = toSafeInt(raw.prompt_tokens ?? raw.input_tokens)
    const cacheReadTokens = toSafeInt(
      raw.prompt_tokens_details?.cached_tokens
      ?? raw.prompt_cache_hit_tokens
      ?? raw.cached_tokens,
    )
    const cacheCreationTokens = toSafeInt(raw.cache_creation_input_tokens)
    const regularInput = Math.max(0, totalInput - cacheReadTokens)
    const inputTokens = regularInput + cacheCreationTokens
    const outputTokens = toSafeInt(raw.completion_tokens ?? raw.output_tokens)
    if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0) return null
    return { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens }
  }

  if (proto === DIRECT_PROTOCOLS.GEMINI) {
    const totalInput = toSafeInt(raw.promptTokenCount ?? raw.prompt_token_count)
    const cacheReadTokens = toSafeInt(raw.cachedContentTokenCount ?? raw.cached_content_token_count)
    const regularInput = Math.max(0, totalInput - cacheReadTokens)
    const candidatesOut = toSafeInt(raw.candidatesTokenCount ?? raw.candidates_token_count)
    const thoughtsOut = toSafeInt(raw.thoughtsTokenCount ?? raw.thoughts_token_count)
    const outputTokens = candidatesOut + thoughtsOut
    if (regularInput === 0 && outputTokens === 0 && cacheReadTokens === 0) return null
    return {
      inputTokens: regularInput,
      outputTokens,
      cacheReadTokens,
      cacheCreationTokens: 0,
    }
  }

  return null
}

// ---------------------------------------------------------------------------
// Message & content block helpers
// ---------------------------------------------------------------------------

function formatFileAttachmentBlock(block) {
  const name = String(block?.name || block?.filename || block?.source?.filename || 'attachment.txt').trim()
  const content = String(block?.content ?? block?.text ?? '')
  return `[Attached file: ${name}]\n\`\`\`\n${content}\n\`\`\``
}

function extractImageInfo(block) {
  if (!block || typeof block !== 'object') return null
  if (block.source && typeof block.source === 'object' && block.source.data) {
    return {
      mediaType: block.source.media_type || block.source.mediaType || 'image/png',
      data: String(block.source.data),
    }
  }
  if (block.data) {
    return {
      mediaType: block.mediaType || block.media_type || 'image/png',
      data: String(block.data),
    }
  }
  return null
}

function normalizeOpenAiBaseUrl(baseUrl) {
  const cleaned = toProbeBaseUrl(baseUrl)
  if (!cleaned) return OPENAI_DEFAULT_BASE_URL
  try {
    const parsed = new URL(cleaned)
    if (parsed.hostname.toLowerCase() === 'api.openai.com' && (!parsed.pathname || parsed.pathname === '/')) {
      return `${parsed.origin}/v1`
    }
  } catch (_) {}
  return cleaned
}

function buildAnthropicMessages(messages = []) {
  const out = []
  for (const msg of Array.isArray(messages) ? messages : []) {
    if (!msg || !msg.role) continue
    if (typeof msg.content === 'string') {
      out.push({ role: msg.role, content: msg.content })
      continue
    }
    if (!Array.isArray(msg.content)) continue
    const blocks = []
    for (const block of msg.content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'text') {
        blocks.push({ type: 'text', text: String(block.text ?? '') })
      } else if (block.type === 'file') {
        blocks.push({ type: 'text', text: formatFileAttachmentBlock(block) })
      } else if (block.type === 'image') {
        const img = extractImageInfo(block)
        if (img) {
          blocks.push({
            type: 'image',
            source: { type: 'base64', media_type: img.mediaType, data: img.data },
          })
        }
      } else if (block.type === 'tool_use') {
        blocks.push({
          type: 'tool_use',
          id: block.id,
          name: block.name,
          input: block.input || {},
        })
      } else if (block.type === 'tool_result') {
        blocks.push({
          type: 'tool_result',
          tool_use_id: block.tool_use_id,
          content: typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? ''),
        })
      }
    }
    if (blocks.length > 0) out.push({ role: msg.role, content: blocks })
  }
  return out
}

function buildOpenAiResponsesInput(messages = []) {
  const input = []
  for (const msg of Array.isArray(messages) ? messages : []) {
    if (!msg || !msg.role) continue
    if (typeof msg.content === 'string') {
      input.push({ role: msg.role, content: msg.content })
      continue
    }
    if (!Array.isArray(msg.content)) continue

    if (msg.role === 'assistant') {
      const textParts = []
      const toolUses = []
      for (const block of msg.content) {
        if (!block || typeof block !== 'object') continue
        if (block.type === 'text' && block.text) textParts.push(block.text)
        else if (block.type === 'tool_use') toolUses.push(block)
      }
      if (textParts.length > 0) {
        input.push({ role: 'assistant', content: textParts.join('\n') })
      }
      for (const tu of toolUses) {
        input.push({
          type: 'function_call',
          call_id: tu.id,
          name: tu.name,
          arguments: typeof tu.input === 'string' ? tu.input : JSON.stringify(tu.input || {}),
        })
      }
      continue
    }

    // User messages: may contain text, image, file, or tool_result blocks
    const userContent = []
    for (const block of msg.content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'tool_result') {
        input.push({
          type: 'function_call_output',
          call_id: block.tool_use_id,
          output: typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? ''),
        })
      } else if (block.type === 'text') {
        userContent.push({ type: 'input_text', text: String(block.text ?? '') })
      } else if (block.type === 'file') {
        userContent.push({ type: 'input_text', text: formatFileAttachmentBlock(block) })
      } else if (block.type === 'image') {
        const img = extractImageInfo(block)
        if (img) {
          userContent.push({
            type: 'input_image',
            image_url: `data:${img.mediaType};base64,${img.data}`,
          })
        }
      }
    }
    if (userContent.length > 0) {
      input.push({ role: 'user', content: userContent })
    }
  }
  return input
}

function buildOpenAiChatMessages(messages = [], systemPrompt = '') {
  const out = []
  if (systemPrompt) {
    out.push({ role: 'system', content: String(systemPrompt) })
  }
  for (const msg of Array.isArray(messages) ? messages : []) {
    if (!msg || !msg.role) continue
    if (typeof msg.content === 'string') {
      out.push({ role: msg.role, content: msg.content })
      continue
    }
    if (!Array.isArray(msg.content)) continue

    if (msg.role === 'assistant') {
      const textParts = []
      const toolCalls = []
      for (const block of msg.content) {
        if (!block || typeof block !== 'object') continue
        if (block.type === 'text' && block.text) textParts.push(block.text)
        else if (block.type === 'tool_use') {
          toolCalls.push({
            id: block.id,
            type: 'function',
            function: {
              name: block.name,
              arguments: typeof block.input === 'string' ? block.input : JSON.stringify(block.input || {}),
            },
          })
        }
      }
      const assistantMsg = { role: 'assistant', content: textParts.join('\n') || null }
      if (toolCalls.length > 0) assistantMsg.tool_calls = toolCalls
      out.push(assistantMsg)
      continue
    }

    const parts = []
    for (const block of msg.content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'tool_result') {
        out.push({
          role: 'tool',
          tool_call_id: block.tool_use_id,
          content: typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? ''),
        })
      } else if (block.type === 'text') {
        parts.push({ type: 'text', text: String(block.text ?? '') })
      } else if (block.type === 'file') {
        parts.push({ type: 'text', text: formatFileAttachmentBlock(block) })
      } else if (block.type === 'image') {
        const img = extractImageInfo(block)
        if (img) {
          parts.push({
            type: 'image_url',
            image_url: { url: `data:${img.mediaType};base64,${img.data}` },
          })
        }
      }
    }
    if (parts.length > 0) {
      if (parts.every(p => p.type === 'text')) {
        out.push({ role: 'user', content: parts.map(p => p.text).join('\n\n') })
      } else {
        out.push({ role: 'user', content: parts })
      }
    }
  }
  return out
}

function buildGeminiContents(messages = []) {
  const contents = []
  const toolNameById = new Map()
  for (const msg of Array.isArray(messages) ? messages : []) {
    if (!msg || !msg.role) continue
    const geminiRole = msg.role === 'assistant' ? 'model' : 'user'
    if (typeof msg.content === 'string') {
      contents.push({ role: geminiRole, parts: [{ text: msg.content }] })
      continue
    }
    if (!Array.isArray(msg.content)) continue
    const parts = []
    for (const block of msg.content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'text') {
        parts.push({ text: String(block.text ?? '') })
      } else if (block.type === 'file') {
        parts.push({ text: formatFileAttachmentBlock(block) })
      } else if (block.type === 'image') {
        const img = extractImageInfo(block)
        if (img) {
          parts.push({ inlineData: { mimeType: img.mediaType, data: img.data } })
        }
      } else if (block.type === 'tool_use') {
        if (block.id && block.name) toolNameById.set(block.id, block.name)
        parts.push({
          functionCall: {
            name: block.name,
            args: block.input && typeof block.input === 'object' ? block.input : {},
          },
        })
      } else if (block.type === 'tool_result') {
        const fnName = block.name || toolNameById.get(block.tool_use_id) || 'tool'
        parts.push({
          functionResponse: {
            name: fnName,
            response: {
              result: typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? ''),
            },
          },
        })
      }
    }
    if (parts.length > 0) contents.push({ role: geminiRole, parts })
  }
  return contents
}

function buildOpenAiTools(tools = [], format = 'chat') {
  if (!Array.isArray(tools) || tools.length === 0) return undefined
  if (format === 'responses') {
    return tools.map(t => ({
      type: 'function',
      name: t.name,
      description: t.description || '',
      parameters: t.input_schema || t.parameters || { type: 'object', properties: {} },
    }))
  }
  return tools.map(t => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description || '',
      parameters: t.input_schema || t.parameters || { type: 'object', properties: {} },
    },
  }))
}

function buildGeminiTools(tools = []) {
  if (!Array.isArray(tools) || tools.length === 0) return undefined
  return [{
    functionDeclarations: tools.map(t => ({
      name: t.name,
      description: t.description || '',
      parameters: t.input_schema || t.parameters || { type: 'object', properties: {} },
    })),
  }]
}

/**
 * Pure request builder for all 4 protocols.
 */
function resolveProtocolRequest({
  protocol = DIRECT_PROTOCOLS.ANTHROPIC,
  baseUrl = '',
  apiKey = '',
  model = '',
  effort = '',
  systemPrompt = '',
  messages = [],
  tools = [],
  maxTokens = DEFAULT_MAX_TOKENS,
} = {}) {
  const proto = normalizeProtocol(protocol)
  const normalizedEffort = normalizeEffort(effort)
  const cleanModel = String(model || '').trim()
  const limitTokens = Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0
    ? Math.round(Number(maxTokens))
    : DEFAULT_MAX_TOKENS

  if (proto === DIRECT_PROTOCOLS.ANTHROPIC) {
    const runtimeBase = toProbeBaseUrl(toAnthropicRuntimeBaseUrl(baseUrl), { anthropic: true }) || ANTHROPIC_DEFAULT_BASE_URL
    const resolvedModel = cleanModel || 'claude-sonnet-4-20250514'
    const budget = normalizedEffort ? (ANTHROPIC_THINKING_BUDGETS[normalizedEffort] || 0) : 0
    const effectiveMaxTokens = budget > 0 ? Math.max(limitTokens, budget + 4096) : limitTokens
    const body = {
      model: resolvedModel,
      max_tokens: effectiveMaxTokens,
      stream: true,
      messages: buildAnthropicMessages(messages),
    }
    if (systemPrompt) body.system = String(systemPrompt)
    if (budget > 0) {
      body.thinking = { type: 'enabled', budget_tokens: budget }
    }
    if (Array.isArray(tools) && tools.length > 0) {
      body.tools = tools
    }
    return {
      protocol: proto,
      resolvedModel,
      url: `${runtimeBase}/v1/messages`,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': String(apiKey || ''),
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body,
    }
  }

  if (proto === DIRECT_PROTOCOLS.OPENAI_RESPONSES) {
    const runtimeBase = normalizeOpenAiBaseUrl(baseUrl)
    const resolvedModel = cleanModel || 'gpt-4o'
    const body = {
      model: resolvedModel,
      input: buildOpenAiResponsesInput(messages),
      stream: true,
      store: false,
    }
    if (systemPrompt) body.instructions = String(systemPrompt)
    if (normalizedEffort) {
      const mapped = normalizedEffort === 'minimal' ? 'low' : (normalizedEffort === 'max' ? 'high' : normalizedEffort)
      body.reasoning = { effort: mapped }
    }
    const mappedTools = buildOpenAiTools(tools, 'responses')
    if (mappedTools) body.tools = mappedTools
    return {
      protocol: proto,
      resolvedModel,
      url: `${runtimeBase}/responses`,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${String(apiKey || '')}`,
      },
      body,
    }
  }

  if (proto === DIRECT_PROTOCOLS.OPENAI_CHAT_COMPLETIONS) {
    const runtimeBase = normalizeOpenAiBaseUrl(baseUrl)
    const resolvedModel = cleanModel || 'gpt-4o'
    const body = {
      model: resolvedModel,
      messages: buildOpenAiChatMessages(messages, systemPrompt),
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: limitTokens,
    }
    if (normalizedEffort) {
      const mapped = normalizedEffort === 'minimal' ? 'low' : (normalizedEffort === 'xhigh' || normalizedEffort === 'max' ? 'high' : normalizedEffort)
      body.reasoning_effort = mapped
    }
    const mappedTools = buildOpenAiTools(tools, 'chat')
    if (mappedTools) body.tools = mappedTools
    return {
      protocol: proto,
      resolvedModel,
      url: `${runtimeBase}/chat/completions`,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${String(apiKey || '')}`,
      },
      body,
    }
  }

  // Gemini GenerateContent SSE
  const runtimeBase = toGeminiRuntimeBaseUrl(toProbeBaseUrl(baseUrl)) || GEMINI_DEFAULT_BASE_URL
  const isBridged = BRIDGED_CLAUDE_ID_RE.test(cleanModel)
  const resolvedModel = isBridged
    ? resolveBridgedClaudeTargetModel(cleanModel, normalizedEffort)
    : (cleanModel || 'gemini-2.5-flash')
  const body = {
    contents: buildGeminiContents(messages),
    generationConfig: {
      maxOutputTokens: limitTokens,
    },
  }
  if (systemPrompt) {
    body.systemInstruction = { parts: [{ text: String(systemPrompt) }] }
  }
  if (!isBridged && normalizedEffort) {
    const budget = ANTHROPIC_THINKING_BUDGETS[normalizedEffort] || 8192
    body.generationConfig.thinkingConfig = {
      includeThoughts: true,
      thinkingBudget: budget,
    }
  }
  const geminiTools = buildGeminiTools(tools)
  if (geminiTools) body.tools = geminiTools

  return {
    protocol: DIRECT_PROTOCOLS.GEMINI,
    resolvedModel,
    url: `${runtimeBase}/v1beta/models/${encodeURIComponent(resolvedModel)}:streamGenerateContent?alt=sse`,
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': String(apiKey || ''),
    },
    body,
  }
}

// ---------------------------------------------------------------------------
// SSE Stream Parsers (one clean state machine per protocol)
// ---------------------------------------------------------------------------

function createProtocolStreamParser(protocol, callbacks = {}) {
  const proto = normalizeProtocol(protocol)
  const { onDelta, onThinking, onToolStart, onToolDelta, onUsage } = callbacks

  let fullText = ''
  let fullThinking = ''
  let stopReason = 'end_turn'
  let normalizedUsage = null
  const toolCalls = []

  // Anthropic tracking
  const anthropicBlocks = new Map()
  const anthropicRawUsage = {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  }
  let hasAnthropicUsage = false

  // OpenAI Chat Completions tool tracking by index
  const openAiChatTools = new Map()

  // OpenAI Responses tool tracking by item id / output_index
  const openAiRespTools = new Map()

  function emitUsage(nextUsage) {
    if (!nextUsage) return
    normalizedUsage = nextUsage
    onUsage?.(nextUsage)
  }

  function handleEvent(eventName, dataStr) {
    if (!dataStr || dataStr === '[DONE]') return
    let parsed
    try {
      parsed = JSON.parse(dataStr)
    } catch (_) {
      return
    }

    if (proto === DIRECT_PROTOCOLS.ANTHROPIC) {
      const type = parsed.type || eventName
      if (type === 'message_start') {
        const u = parsed.message?.usage
        if (u && typeof u === 'object') {
          hasAnthropicUsage = true
          if (u.input_tokens != null) anthropicRawUsage.input_tokens = toSafeInt(u.input_tokens)
          if (u.output_tokens != null) anthropicRawUsage.output_tokens = toSafeInt(u.output_tokens)
          if (u.cache_read_input_tokens != null) anthropicRawUsage.cache_read_input_tokens = toSafeInt(u.cache_read_input_tokens)
          if (u.cache_creation_input_tokens != null) anthropicRawUsage.cache_creation_input_tokens = toSafeInt(u.cache_creation_input_tokens)
          emitUsage(normalizeDirectUsage(proto, anthropicRawUsage))
        }
      } else if (type === 'content_block_start') {
        const idx = parsed.index ?? 0
        const cb = parsed.content_block
        if (cb?.type === 'tool_use') {
          const tc = { id: cb.id || `tool_${idx}`, name: cb.name || '', inputJson: '' }
          anthropicBlocks.set(idx, { type: 'tool_use', tc })
          onToolStart?.({ id: tc.id, name: tc.name })
        } else if (cb?.type === 'thinking') {
          anthropicBlocks.set(idx, { type: 'thinking' })
        } else {
          anthropicBlocks.set(idx, { type: 'text' })
        }
      } else if (type === 'content_block_delta') {
        const delta = parsed.delta
        if (!delta) return
        if (delta.type === 'text_delta' && delta.text) {
          fullText += delta.text
          onDelta?.(delta.text)
        } else if (delta.type === 'thinking_delta' && delta.thinking) {
          fullThinking += delta.thinking
          onThinking?.(delta.thinking)
        } else if (delta.type === 'input_json_delta' && delta.partial_json) {
          const entry = anthropicBlocks.get(parsed.index ?? 0)
          if (entry?.tc) {
            entry.tc.inputJson += delta.partial_json
            onToolDelta?.({ id: entry.tc.id, name: entry.tc.name, delta: delta.partial_json })
          }
        }
      } else if (type === 'content_block_stop') {
        const entry = anthropicBlocks.get(parsed.index ?? 0)
        if (entry?.type === 'tool_use' && entry.tc) {
          let input = {}
          try { input = JSON.parse(entry.tc.inputJson || '{}') } catch (_) {}
          toolCalls.push({ id: entry.tc.id, name: entry.tc.name, input })
        }
      } else if (type === 'message_delta') {
        if (parsed.delta?.stop_reason) stopReason = parsed.delta.stop_reason
        const u = parsed.usage
        if (u && typeof u === 'object') {
          hasAnthropicUsage = true
          if (u.input_tokens != null && u.input_tokens > 0) anthropicRawUsage.input_tokens = toSafeInt(u.input_tokens)
          if (u.output_tokens != null) anthropicRawUsage.output_tokens = toSafeInt(u.output_tokens)
          if (u.cache_read_input_tokens != null && u.cache_read_input_tokens > 0) {
            anthropicRawUsage.cache_read_input_tokens = toSafeInt(u.cache_read_input_tokens)
          }
          if (u.cache_creation_input_tokens != null && u.cache_creation_input_tokens > 0) {
            anthropicRawUsage.cache_creation_input_tokens = toSafeInt(u.cache_creation_input_tokens)
          }
          emitUsage(normalizeDirectUsage(proto, anthropicRawUsage))
        }
      } else if (type === 'error') {
        const errMsg = parsed.error?.message || parsed.message || 'Anthropic stream error'
        throw new Error(errMsg)
      }
      return
    }

    if (proto === DIRECT_PROTOCOLS.OPENAI_RESPONSES) {
      const type = parsed.type || eventName
      if (type === 'response.output_text.delta' && parsed.delta) {
        fullText += parsed.delta
        onDelta?.(parsed.delta)
      } else if ((type === 'response.reasoning_text.delta' || type === 'response.reasoning_summary_text.delta') && parsed.delta) {
        fullThinking += parsed.delta
        onThinking?.(parsed.delta)
      } else if (type === 'response.output_item.added' && parsed.item?.type === 'function_call') {
        const item = parsed.item
        const key = item.id || String(parsed.output_index ?? openAiRespTools.size)
        const tc = {
          id: item.call_id || item.id || `call_${openAiRespTools.size}`,
          name: item.name || '',
          inputJson: item.arguments || '',
        }
        openAiRespTools.set(key, tc)
        onToolStart?.({ id: tc.id, name: tc.name })
      } else if (type === 'response.function_call_arguments.delta') {
        const key = parsed.item_id || String(parsed.output_index ?? 0)
        const tc = openAiRespTools.get(key)
        if (tc && parsed.delta) {
          tc.inputJson += parsed.delta
          onToolDelta?.({ id: tc.id, name: tc.name, delta: parsed.delta })
        }
      } else if (type === 'response.output_item.done' && parsed.item?.type === 'function_call') {
        const item = parsed.item
        const key = item.id || String(parsed.output_index ?? 0)
        const tc = openAiRespTools.get(key) || {
          id: item.call_id || item.id || `call_${toolCalls.length}`,
          name: item.name || '',
          inputJson: item.arguments || '',
        }
        const argsStr = item.arguments || tc.inputJson || '{}'
        let input = {}
        try { input = JSON.parse(argsStr) } catch (_) {}
        toolCalls.push({ id: tc.id, name: tc.name, input })
        stopReason = 'tool_use'
      } else if (type === 'response.completed' || type === 'response.done') {
        const resp = parsed.response || parsed
        if (resp.usage) {
          emitUsage(normalizeDirectUsage(proto, resp.usage))
        }
        if (toolCalls.length > 0) stopReason = 'tool_use'
      } else if (type === 'response.failed' || type === 'error') {
        const errMsg = parsed.response?.error?.message || parsed.error?.message || parsed.message || 'OpenAI Responses stream error'
        throw new Error(errMsg)
      }
      return
    }

    if (proto === DIRECT_PROTOCOLS.OPENAI_CHAT_COMPLETIONS) {
      if (parsed.error) {
        const errMsg = parsed.error.message || JSON.stringify(parsed.error)
        throw new Error(errMsg)
      }
      if (parsed.usage) {
        emitUsage(normalizeDirectUsage(proto, parsed.usage))
      }
      const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : null
      if (!choice) return
      const delta = choice.delta || {}
      const reasoningChunk = delta.reasoning_content ?? delta.reasoning
      if (typeof reasoningChunk === 'string' && reasoningChunk) {
        fullThinking += reasoningChunk
        onThinking?.(reasoningChunk)
      }
      if (typeof delta.content === 'string' && delta.content) {
        fullText += delta.content
        onDelta?.(delta.content)
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tcDelta of delta.tool_calls) {
          const idx = tcDelta.index ?? 0
          let tc = openAiChatTools.get(idx)
          if (!tc) {
            tc = {
              id: tcDelta.id || `call_${idx}`,
              name: tcDelta.function?.name || '',
              inputJson: '',
            }
            openAiChatTools.set(idx, tc)
            if (tc.name) onToolStart?.({ id: tc.id, name: tc.name })
          } else {
            if (tcDelta.id) tc.id = tcDelta.id
            if (tcDelta.function?.name && !tc.name) {
              tc.name = tcDelta.function.name
              onToolStart?.({ id: tc.id, name: tc.name })
            }
          }
          const argPart = tcDelta.function?.arguments
          if (typeof argPart === 'string' && argPart) {
            tc.inputJson += argPart
            onToolDelta?.({ id: tc.id, name: tc.name, delta: argPart })
          }
        }
      }
      if (choice.finish_reason) {
        if (choice.finish_reason === 'tool_calls') stopReason = 'tool_use'
        else if (choice.finish_reason === 'length') stopReason = 'max_tokens'
        else stopReason = 'end_turn'
      }
      return
    }

    if (proto === DIRECT_PROTOCOLS.GEMINI) {
      if (parsed.error) {
        const errMsg = parsed.error.message || JSON.stringify(parsed.error)
        throw new Error(errMsg)
      }
      if (parsed.usageMetadata) {
        emitUsage(normalizeDirectUsage(proto, parsed.usageMetadata))
      }
      const candidate = Array.isArray(parsed.candidates) ? parsed.candidates[0] : null
      if (!candidate) return
      const parts = candidate.content?.parts
      if (Array.isArray(parts)) {
        for (const part of parts) {
          if (!part || typeof part !== 'object') continue
          if (part.thought === true && typeof part.text === 'string' && part.text) {
            fullThinking += part.text
            onThinking?.(part.text)
          } else if (typeof part.text === 'string' && part.text) {
            fullText += part.text
            onDelta?.(part.text)
          } else if (part.functionCall && part.functionCall.name) {
            const tcId = `gemini_call_${toolCalls.length}`
            const tc = {
              id: tcId,
              name: part.functionCall.name,
              input: part.functionCall.args && typeof part.functionCall.args === 'object'
                ? part.functionCall.args
                : {},
            }
            onToolStart?.({ id: tc.id, name: tc.name })
            toolCalls.push(tc)
            stopReason = 'tool_use'
          }
        }
      }
      if (candidate.finishReason && toolCalls.length === 0) {
        if (candidate.finishReason === 'MAX_TOKENS') stopReason = 'max_tokens'
        else stopReason = 'end_turn'
      }
    }
  }

  function finalize() {
    if (proto === DIRECT_PROTOCOLS.OPENAI_CHAT_COMPLETIONS && openAiChatTools.size > 0) {
      const sorted = [...openAiChatTools.entries()].sort((a, b) => a[0] - b[0])
      for (const [, tc] of sorted) {
        let input = {}
        try { input = JSON.parse(tc.inputJson || '{}') } catch (_) {}
        toolCalls.push({ id: tc.id, name: tc.name, input })
      }
      if (toolCalls.length > 0) stopReason = 'tool_use'
    }
    if (proto === DIRECT_PROTOCOLS.ANTHROPIC && hasAnthropicUsage && !normalizedUsage) {
      normalizedUsage = normalizeDirectUsage(proto, anthropicRawUsage)
    }
    return {
      text: fullText,
      thinking: fullThinking,
      toolCalls,
      stopReason,
      usage: normalizedUsage,
    }
  }

  return { handleEvent, finalize }
}

/**
 * Stateless streaming direct chat call across all 4 protocols.
 *
 * @param {object} options
 * @param {'anthropic'|'openai-responses'|'openai-chat-completions'|'gemini'} options.protocol
 * @param {string} [options.baseUrl]
 * @param {string} options.apiKey
 * @param {string} [options.model]
 * @param {string} [options.effort]
 * @param {string} [options.systemPrompt]
 * @param {Array} options.messages
 * @param {Array} [options.tools]
 * @param {number} [options.maxTokens]
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.idleTimeoutMs=120000]
 * @param {Function} [options.onDelta]
 * @param {Function} [options.onThinking]
 * @param {Function} [options.onToolStart]
 * @param {Function} [options.onToolDelta]
 * @param {Function} [options.onUsage]
 * @param {Function} [options.fetchImpl]
 */
async function streamDirectChat(options = {}) {
  const {
    protocol = DIRECT_PROTOCOLS.ANTHROPIC,
    baseUrl = '',
    apiKey = '',
    model = '',
    effort = '',
    systemPrompt = '',
    messages = [],
    tools = [],
    maxTokens = DEFAULT_MAX_TOKENS,
    signal,
    idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
    onDelta,
    onThinking,
    onToolStart,
    onToolDelta,
    onUsage,
    fetchImpl = globalThis.fetch,
  } = options

  const secretKey = String(apiKey || '').trim()
  if (!secretKey) {
    throw new Error('API key is required for direct chat request')
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch implementation is not available')
  }

  const req = resolveProtocolRequest({
    protocol,
    baseUrl,
    apiKey: secretKey,
    model,
    effort,
    systemPrompt,
    messages,
    tools,
    maxTokens,
  })

  const startedAt = Date.now()
  const effectiveIdleMs = Number.isFinite(Number(idleTimeoutMs)) && Number(idleTimeoutMs) > 0
    ? Number(idleTimeoutMs)
    : DEFAULT_IDLE_TIMEOUT_MS

  const controller = new AbortController()
  let timedOut = false
  let idleTimer = null

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }

  const resetIdleTimer = () => {
    clearIdleTimer()
    idleTimer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, effectiveIdleMs)
  }

  const onExternalAbort = () => {
    clearIdleTimer()
    controller.abort()
  }

  if (signal) {
    if (signal.aborted) {
      const abortErr = new Error('Request aborted')
      abortErr.name = 'AbortError'
      throw abortErr
    }
    signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  resetIdleTimer()

  try {
    const res = await fetchImpl(req.url, {
      method: 'POST',
      headers: req.headers,
      body: JSON.stringify(req.body),
      signal: controller.signal,
    })

    resetIdleTimer()

    if (!res.ok) {
      let errBody = ''
      try { errBody = await res.text() } catch (_) {}
      const safeBody = redactSecrets(errBody, [secretKey]).slice(0, 1200)
      const err = new Error(`HTTP ${res.status}: ${safeBody || res.statusText || 'Request failed'}`)
      err.status = res.status
      throw err
    }

    if (!res.body || typeof res.body.getReader !== 'function') {
      throw new Error('Streaming response body is unavailable')
    }

    const parser = createProtocolStreamParser(req.protocol, {
      onDelta,
      onThinking,
      onToolStart,
      onToolDelta,
      onUsage,
    })

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let currentEvent = ''
    let dataLines = []

    const flushEvent = () => {
      if (dataLines.length === 0) {
        currentEvent = ''
        return
      }
      const payload = dataLines.join('\n').trim()
      const ev = currentEvent
      currentEvent = ''
      dataLines = []
      if (payload) {
        parser.handleEvent(ev, payload)
      }
    }

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      resetIdleTimer()
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() || ''

      for (const line of lines) {
        if (line === '') {
          flushEvent()
        } else if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim()
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart())
        }
      }
    }

    // Flush trailing buffered line / event
    if (buffer.trim()) {
      if (buffer.startsWith('data:')) {
        dataLines.push(buffer.slice(5).trimStart())
      }
    }
    flushEvent()

    const result = parser.finalize()
    return {
      ...result,
      durationMs: Math.max(0, Date.now() - startedAt),
      completedAt: Date.now(),
      model: req.resolvedModel,
      protocol: req.protocol,
    }
  } catch (err) {
    if (timedOut) {
      const secs = Math.max(1, Math.round(effectiveIdleMs / 1000))
      const timeoutErr = new Error(`Stream idle timeout after ${secs}s (no data received)`)
      timeoutErr.code = 'IDLE_TIMEOUT'
      throw timeoutErr
    }
    if (signal?.aborted || err?.name === 'AbortError') {
      const abortErr = new Error('Request aborted')
      abortErr.name = 'AbortError'
      throw abortErr
    }
    const safeMsg = redactSecrets(err?.message || String(err), [secretKey])
    const wrapped = new Error(safeMsg)
    if (err?.status) wrapped.status = err.status
    if (err?.code) wrapped.code = err.code
    throw wrapped
  } finally {
    clearIdleTimer()
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort)
    }
  }
}

module.exports = {
  DEFAULT_IDLE_TIMEOUT_MS,
  DEFAULT_MAX_TOKENS,
  DIRECT_PROTOCOLS,
  normalizeProtocol,
  normalizeEffort,
  resolveBridgedClaudeTargetModel,
  redactSecrets,
  normalizeDirectUsage,
  resolveProtocolRequest,
  createProtocolStreamParser,
  streamDirectChat,
}
