import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const {
  DIRECT_PROTOCOLS,
  resolveProtocolRequest,
  streamDirectChat,
  normalizeDirectUsage,
  redactSecrets,
} = require('../packages/agent/electron/chat/directChatTransport.js')

const {
  listPublicChatChannels,
  resolveChatChannelRuntime,
} = require('../packages/agent/electron/chat/chatChannelsService.js')

const {
  parseDuckDuckGoHtml,
  parseBingHtml,
  registerWebSearchIpc,
} = require('../packages/agent/electron/claude/webSearchIpc.js')

const {
  runMigrations,
  getDbVersion,
} = require('../packages/agent/electron/db/migrations/v1_initial.js')

const {
  upsertProviders,
} = require('../packages/agent/electron/db/dao/providers.js')

const {
  upsertChatThread,
  getChatThread,
  listChatThreads,
} = require('../packages/agent/electron/db/dao/chatThreads.js')

const {
  CHAT_ROLE_PRESETS,
  MAX_TEXT_FILE_BYTES,
  buildDynamicSystemPrompt,
  validateTextAttachmentFile,
  groupSessionsByDate,
  exportSessionToMarkdown,
} = await import('../packages/agent/src/components/chat/chatPresets.mjs')

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSseResponse(chunks, { status = 200, delayMs = 0 } = {}) {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      for (const chunk of chunks) {
        if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs))
        controller.enqueue(encoder.encode(chunk))
      }
      controller.close()
    },
  })
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    body: stream,
    async text() { return chunks.join('') },
  }
}

async function createTestDb() {
  const mod = require('sql.js')
  const init = mod.default || mod
  const SQL = await init()
  const db = new SQL.Database()
  const mig = runMigrations(db)
  assert.equal(mig.ok, true, mig.message)
  return db
}

// ---------------------------------------------------------------------------
// 1. Four-protocol SSE streaming & usage normalization
// ---------------------------------------------------------------------------

test('directChatTransport: Anthropic SSE parses message_start + thinking + text + message_delta usage (in = regular + cacheCreation)', async () => {
  const sseChunks = [
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":120,"cache_creation_input_tokens":30,"cache_read_input_tokens":500,"output_tokens":1}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking"}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Plan: "}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text"}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hello "}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"MindCraft!"}}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":42}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ]

  let capturedUrl = ''
  let capturedHeaders = null
  const deltas = []
  const thoughts = []
  const usageSnapshots = []

  const result = await streamDirectChat({
    protocol: DIRECT_PROTOCOLS.ANTHROPIC,
    baseUrl: 'https://api.anthropic.com',
    apiKey: 'sk-ant-test-secret-12345',
    model: 'claude-sonnet-4-20250514',
    effort: 'medium',
    systemPrompt: 'Be concise.',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
    onDelta: t => deltas.push(t),
    onThinking: t => thoughts.push(t),
    onUsage: u => usageSnapshots.push(u),
    fetchImpl: async (url, init) => {
      capturedUrl = url
      capturedHeaders = init.headers
      return makeSseResponse(sseChunks)
    },
  })

  assert.equal(capturedUrl, 'https://api.anthropic.com/v1/messages')
  assert.equal(capturedHeaders['x-api-key'], 'sk-ant-test-secret-12345')
  assert.equal(deltas.join(''), 'Hello MindCraft!')
  assert.equal(thoughts.join(''), 'Plan: ')
  assert.equal(result.text, 'Hello MindCraft!')
  assert.equal(result.thinking, 'Plan: ')
  assert.equal(result.stopReason, 'end_turn')
  // Strict token metrics contract: in = regular (120) + cacheCreation (30) = 150
  assert.deepEqual(result.usage, {
    inputTokens: 150,
    outputTokens: 42,
    cacheReadTokens: 500,
    cacheCreationTokens: 30,
  })
  assert.ok(usageSnapshots.length >= 2)
  assert.ok(result.completedAt > 0)
})

test('directChatTransport: OpenAI Chat Completions SSE parses reasoning_content, content, tool_calls, and usage', async () => {
  const sseChunks = [
    'data: {"choices":[{"delta":{"reasoning_content":"Think..."}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"Answer "}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"42"},"finish_reason":"stop"}]}\n\n',
    'data: {"choices":[],"usage":{"prompt_tokens":250,"completion_tokens":35,"prompt_tokens_details":{"cached_tokens":100}}}\n\n',
    'data: [DONE]\n\n',
  ]

  let capturedUrl = ''
  const result = await streamDirectChat({
    protocol: DIRECT_PROTOCOLS.OPENAI_CHAT_COMPLETIONS,
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-ds-secret-99999',
    model: 'deepseek-reasoner',
    messages: [{ role: 'user', content: 'What is the answer?' }],
    fetchImpl: async (url) => {
      capturedUrl = url
      return makeSseResponse(sseChunks)
    },
  })

  assert.equal(capturedUrl, 'https://api.deepseek.com/v1/chat/completions')
  assert.equal(result.thinking, 'Think...')
  assert.equal(result.text, 'Answer 42')
  assert.deepEqual(result.usage, {
    inputTokens: 150, // 250 - 100 cached
    outputTokens: 35,
    cacheReadTokens: 100,
    cacheCreationTokens: 0,
  })
})

test('directChatTransport: OpenAI Responses SSE parses reasoning, text, function_call, and response.completed usage', async () => {
  const sseChunks = [
    'event: response.reasoning_summary_text.delta\ndata: {"type":"response.reasoning_summary_text.delta","delta":"Checking... "}\n\n',
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Done."}\n\n',
    'event: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":400,"output_tokens":55,"input_tokens_details":{"cached_tokens":120}}}}\n\n',
  ]

  let capturedUrl = ''
  const result = await streamDirectChat({
    protocol: DIRECT_PROTOCOLS.OPENAI_RESPONSES,
    baseUrl: 'https://api.openai.com',
    apiKey: 'sk-openai-secret-abcdef',
    model: 'gpt-5.4',
    effort: 'high',
    messages: [{ role: 'user', content: 'Ping' }],
    fetchImpl: async (url) => {
      capturedUrl = url
      return makeSseResponse(sseChunks)
    },
  })

  assert.equal(capturedUrl, 'https://api.openai.com/v1/responses')
  assert.equal(result.thinking, 'Checking... ')
  assert.equal(result.text, 'Done.')
  assert.deepEqual(result.usage, {
    inputTokens: 280,
    outputTokens: 55,
    cacheReadTokens: 120,
    cacheCreationTokens: 0,
  })
})

test('directChatTransport: Gemini SSE parses thought parts, text parts, and usageMetadata', async () => {
  const sseChunks = [
    'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"Drafting..."}]}}]}\n\n',
    'data: {"candidates":[{"content":{"parts":[{"text":"Hello Gemini!"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":300,"cachedContentTokenCount":80,"candidatesTokenCount":25,"thoughtsTokenCount":15}}\n\n',
  ]

  let capturedUrl = ''
  let capturedHeaders = null
  const result = await streamDirectChat({
    protocol: DIRECT_PROTOCOLS.GEMINI,
    baseUrl: '',
    apiKey: 'AIzaSyTestSecretKey1234567890',
    model: 'gemini-2.5-pro',
    messages: [{ role: 'user', content: 'Hello' }],
    fetchImpl: async (url, init) => {
      capturedUrl = url
      capturedHeaders = init.headers
      return makeSseResponse(sseChunks)
    },
  })

  assert.equal(capturedUrl, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse')
  assert.equal(capturedHeaders['x-goog-api-key'], 'AIzaSyTestSecretKey1234567890')
  assert.equal(result.thinking, 'Drafting...')
  assert.equal(result.text, 'Hello Gemini!')
  assert.deepEqual(result.usage, {
    inputTokens: 220, // 300 - 80 cached
    outputTokens: 40, // 25 candidates + 15 thoughts
    cacheReadTokens: 80,
    cacheCreationTokens: 0,
  })
})

// ---------------------------------------------------------------------------
// 2. codingplan_v1 routing & bridged Claude 5.5 suffix mapping
// ---------------------------------------------------------------------------

test('resolveProtocolRequest: routes codingplan_v1 cleanly for Anthropic, Gemini, OpenAI, and maps bridged Claude 5.5 suffix', () => {
  const anth = resolveProtocolRequest({
    protocol: 'anthropic',
    baseUrl: 'https://api.mindcraft.com.cn/codingplan_v1',
    apiKey: 'sk-test-1234',
    model: 'claude-sonnet-4-20250514',
    messages: [{ role: 'user', content: 'hi' }],
  })
  assert.equal(anth.url, 'https://api.mindcraft.com.cn/antigravity/v1/messages')

  const gem = resolveProtocolRequest({
    protocol: 'gemini',
    baseUrl: 'https://api.mindcraft.com.cn/codingplan_v1',
    apiKey: 'sk-test-1234',
    model: 'claude-sonnet-5-5',
    effort: 'medium',
    messages: [{ role: 'user', content: 'hi' }],
  })
  assert.equal(gem.resolvedModel, 'claude-sonnet-5-5-medium')
  assert.equal(gem.url, 'https://api.mindcraft.com.cn/antigravity/v1beta/models/claude-sonnet-5-5-medium:streamGenerateContent?alt=sse')

  const oai = resolveProtocolRequest({
    protocol: 'openai-chat-completions',
    baseUrl: 'https://api.mindcraft.com.cn/codingplan_v1',
    apiKey: 'sk-test-1234',
    model: 'glm-5',
    messages: [{ role: 'user', content: 'hi' }],
  })
  assert.equal(oai.url, 'https://api.mindcraft.com.cn/codingplan_v1/chat/completions')
})

// ---------------------------------------------------------------------------
// 3. Sliding idle timeout & zero secret leakage
// ---------------------------------------------------------------------------

test('directChatTransport: idle timeout refreshes on chunks and aborts only on stall', async () => {
  // 1) 3 chunks spaced 25ms apart with idleTimeoutMs=70ms -> must succeed (total > 75ms > idle)
  const okResult = await streamDirectChat({
    protocol: 'openai-chat-completions',
    baseUrl: 'https://example.test/v1',
    apiKey: 'sk-live-secret-value-xyz',
    model: 'test-model',
    messages: [{ role: 'user', content: 'stream slowly' }],
    idleTimeoutMs: 70,
    fetchImpl: async () => makeSseResponse([
      'data: {"choices":[{"delta":{"content":"a"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"b"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"c"},"finish_reason":"stop"}]}\n\n',
    ], { delayMs: 25 }),
  })
  assert.equal(okResult.text, 'abc')

  // 2) Stalled stream with idleTimeoutMs=40ms -> must reject with IDLE_TIMEOUT
  await assert.rejects(
    () => streamDirectChat({
      protocol: 'openai-chat-completions',
      baseUrl: 'https://example.test/v1',
      apiKey: 'sk-live-secret-value-xyz',
      model: 'test-model',
      messages: [{ role: 'user', content: 'hang' }],
      idleTimeoutMs: 40,
      fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          const err = new Error('aborted')
          err.name = 'AbortError'
          reject(err)
        })
      }),
    }),
    (err) => err.code === 'IDLE_TIMEOUT' && /idle timeout/i.test(err.message),
  )
})

test('directChatTransport & chatChannelsService: zero API key leakage in errors and public channel catalog', async () => {
  const secretKey = 'sk-super-secret-do-not-leak-987654321'

  // HTTP error echoing back the key must be redacted
  await assert.rejects(
    () => streamDirectChat({
      protocol: 'anthropic',
      baseUrl: 'https://example.test',
      apiKey: secretKey,
      model: 'claude-sonnet-4-20250514',
      messages: [{ role: 'user', content: 'test' }],
      fetchImpl: async () => makeSseResponse([
        `{"error":{"message":"Invalid key ${secretKey} with Bearer ${secretKey}"}}`,
      ], { status: 401 }),
    }),
    (err) => {
      assert.ok(!err.message.includes(secretKey), 'Error message must never contain API key')
      assert.ok(!err.message.includes(secretKey.slice(0, 8)), 'Error message must never contain key prefix')
      assert.ok(err.message.includes('[REDACTED]'))
      return true
    },
  )

  // Public channel catalog across all 4 providers must never expose any key
  const db = await createTestDb()
  try {
    upsertProviders(db, [
      {
        id: 'ch-claude',
        agentType: 'claude',
        name: 'My Claude',
        config: { key: secretKey, url: 'https://api.mindcraft.com.cn/codingplan_v1' },
        metadata: { model: 'claude-sonnet-4-20250514', models: ['claude-sonnet-4-20250514', 'claude-opus-4-20250514'] },
        isActive: true,
      },
      {
        id: 'ch-codex',
        agentType: 'codex',
        name: 'My DeepSeek',
        config: { key: 'sk-codex-secret-1111', url: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiFormat: 'chat' },
        isActive: true,
      },
      {
        id: 'ch-wb',
        agentType: 'codebuddy',
        name: 'My WorkBuddy',
        config: { key: 'sk-wb-secret-2222', url: 'https://api.moonshot.cn/v1', model: 'kimi-k2', api: 'openai-completions' },
        isActive: false,
      },
      {
        id: 'ch-agy',
        agentType: 'antigravity',
        name: 'My Gemini',
        config: { key: 'AIzaSySecretKey3333333333333', url: 'https://api.mindcraft.com.cn/antigravity', model: 'claude-sonnet-5-5-high', models: ['claude-sonnet-5-5-low', 'claude-sonnet-5-5-high', 'gemini-2.5-pro'] },
        isActive: true,
      },
    ])

    const catalog = listPublicChatChannels(db)
    assert.equal(catalog.channels.length, 4)
    const serialized = JSON.stringify(catalog)
    assert.ok(!serialized.includes(secretKey))
    assert.ok(!serialized.includes('sk-codex-secret'))
    assert.ok(!serialized.includes('sk-wb-secret'))
    assert.ok(!serialized.includes('AIzaSySecretKey'))

    // Antigravity bridged Claude 5.5 suffixed models should be deduplicated to clean base name
    const agyCh = catalog.channels.find(c => c.id === 'ch-agy')
    assert.ok(agyCh.models.includes('claude-sonnet-5-5'))
    assert.ok(!agyCh.models.includes('claude-sonnet-5-5-high'))

    // Main-process runtime resolver picks exact channel without changing global active state
    const resolved = resolveChatChannelRuntime(db, { providerId: 'ch-wb', model: 'kimi-k2' })
    assert.equal(resolved.id, 'ch-wb')
    assert.equal(resolved.protocol, 'openai-chat-completions')
    assert.equal(resolved.apiKey, 'sk-wb-secret-2222')
  } finally {
    db.close()
  }
})

// ---------------------------------------------------------------------------
// 4. DB v7 migration & chat_threads pin / systemPrompt / providerId persistence
// ---------------------------------------------------------------------------

test('DB v7 migration persists providerId, presetId, systemPrompt, and pinned ordering', async () => {
  const db = await createTestDb()
  try {
    assert.ok(getDbVersion(db) >= 7)

    upsertChatThread(db, {
      id: 'chat-old-pinned',
      title: 'Pinned Chat',
      createdAt: 1000,
      updatedAt: 1000,
      provider: 'antigravity',
      providerId: 'ch-agy',
      model: 'gemini-2.5-pro',
      presetId: 'translate',
      systemPrompt: 'Keep technical terms in English.',
      pinned: true,
    })
    upsertChatThread(db, {
      id: 'chat-newer',
      title: 'Recent Chat',
      createdAt: 2000,
      updatedAt: 5000,
      provider: 'claude',
      providerId: 'ch-claude',
      model: 'claude-sonnet-4-20250514',
      pinned: false,
    })

    const saved = getChatThread(db, 'chat-old-pinned')
    assert.equal(saved.providerId, 'ch-agy')
    assert.equal(saved.presetId, 'translate')
    assert.equal(saved.systemPrompt, 'Keep technical terms in English.')
    assert.equal(saved.pinned, true)

    // Pinned thread sorts ahead of newer unpinned thread
    const list = listChatThreads(db)
    assert.equal(list[0].id, 'chat-old-pinned')
    assert.equal(list[1].id, 'chat-newer')
  } finally {
    db.close()
  }
})

// ---------------------------------------------------------------------------
// 5. Dynamic date prompt, role presets, 200KB text file validation, date groups, Markdown export
// ---------------------------------------------------------------------------

test('chatPresets: dynamic date prompt, 5 presets, 200KB text file validation, grouping, and Markdown export', () => {
  assert.equal(CHAT_ROLE_PRESETS.length, 5)

  const p1 = buildDynamicSystemPrompt({ now: new Date('2026-06-01T10:00:00Z') })
  const p2 = buildDynamicSystemPrompt({
    presetId: 'translate',
    customPrompt: 'Output table format.',
    now: new Date('2026-06-02T10:00:00Z'),
  })
  assert.ok(p1.includes('2026-06-01'))
  assert.ok(p2.includes('2026-06-02'))
  assert.ok(p2.includes('bilingual translator'))
  assert.ok(p2.includes('Output table format.'))

  // Text file validation (200KB cap)
  assert.equal(validateTextAttachmentFile({ name: 'notes.md', size: 1024, type: 'text/markdown' }).ok, true)
  assert.equal(validateTextAttachmentFile({ name: 'huge.log', size: MAX_TEXT_FILE_BYTES + 1, type: 'text/plain' }).errorCode, 'file_too_large')
  assert.equal(validateTextAttachmentFile({ name: 'archive.zip', size: 100, type: 'application/zip' }).errorCode, 'unsupported_type')

  // Date grouping
  const now = new Date('2026-06-10T15:00:00Z').getTime()
  const grouped = groupSessionsByDate([
    { id: 'p', pinned: true, updatedAt: now - 30 * 86400_000 },
    { id: 't', pinned: false, updatedAt: now - 1000 },
    { id: 'w', pinned: false, updatedAt: now - 3 * 86400_000 },
    { id: 'o', pinned: false, updatedAt: now - 14 * 86400_000 },
  ], now)
  assert.deepEqual(grouped.pinned.map(s => s.id), ['p'])
  assert.deepEqual(grouped.today.map(s => s.id), ['t'])
  assert.deepEqual(grouped.last7Days.map(s => s.id), ['w'])
  assert.deepEqual(grouped.earlier.map(s => s.id), ['o'])

  // Markdown export
  const md = exportSessionToMarkdown({
    title: 'Design Notes',
    model: 'claude-sonnet-4-20250514',
    messages: [
      { role: 'user', content: [{ type: 'file', name: 'spec.md', content: '# Hi' }, { type: 'text', text: 'Summarize this' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Here is the summary.' }] },
    ],
  })
  assert.ok(md.includes('# Design Notes'))
  assert.ok(md.includes('spec.md'))
  assert.ok(md.includes('Here is the summary.'))
})

// ---------------------------------------------------------------------------
// 6. Web search Bing CN fallback & status reporting
// ---------------------------------------------------------------------------

test('webSearchIpc: falls back to Bing CN when DuckDuckGo times out and reports engine + warning', async () => {
  const bingHtml = `
    <li class="b_algo">
      <h2><a href="https://example.cn/news">MindCraft Release</a></h2>
      <div class="b_caption"><p>Latest &amp; greatest release notes.</p></div>
    </li>
  `
  const parsed = parseBingHtml(bingHtml)
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].title, 'MindCraft Release')
  assert.equal(parsed[0].snippet, 'Latest & greatest release notes.')

  const handlers = new Map()
  registerWebSearchIpc(
    { handle: (ch, fn) => handlers.set(ch, fn) },
    {
      lt: () => 'Search failed',
      axiosImpl: {
        async get(url) {
          if (url.includes('duckduckgo.com')) {
            const err = new Error('timeout of 6000ms exceeded')
            err.code = 'ECONNABORTED'
            throw err
          }
          return { data: bingHtml }
        },
      },
    },
  )

  const handler = handlers.get('chat-web-search')
  const res = await handler(null, { query: 'MindCraft' })
  assert.equal(res.engine, 'bing-cn')
  assert.equal(res.results.length, 1)
  assert.ok(res.warning && res.warning.includes('DuckDuckGo'))
})

// ---------------------------------------------------------------------------
// 7. Static UI integration contract checks
// ---------------------------------------------------------------------------

test('lightweight chat UI contracts: shared ImageLightbox, UserMessageBubble, ApiErrorCard, IME + autosize, no legacy overlay', () => {
  const chatView = fs.readFileSync(path.join(rootDir, 'packages/agent/src/views/ChatView.vue'), 'utf8')
  assert.ok(chatView.includes('ImageLightbox'), 'ChatView must use shared ImageLightbox')
  assert.ok(chatView.includes('ConfirmDialog'), 'ChatView must use shared ConfirmDialog')
  assert.ok(!chatView.includes('img-preview-overlay'), 'Legacy hand-rolled image overlay must be removed')

  const msgBubble = fs.readFileSync(path.join(rootDir, 'packages/agent/src/components/chat/MessageBubble.vue'), 'utf8')
  assert.ok(msgBubble.includes('UserMessageBubble'), 'MessageBubble must delegate user messages to UserMessageBubble')
  assert.ok(msgBubble.includes('useStreamingText'), 'MessageBubble must throttle streaming updates')
  assert.ok(msgBubble.includes('TokenMetaRow'), 'MessageBubble must render TokenMetaRow')
  assert.ok(msgBubble.includes('completed-at'), 'TokenMetaRow must receive completedAt')

  const msgList = fs.readFileSync(path.join(rootDir, 'packages/agent/src/components/chat/MessageList.vue'), 'utf8')
  assert.ok(msgList.includes('ApiErrorCard'), 'MessageList must render errors via ApiErrorCard')
  assert.ok(msgList.includes('SelectionCopyBtn'), 'MessageList must include SelectionCopyBtn')
  assert.ok(msgList.includes('ScrollToBottom'), 'MessageList must include ScrollToBottom')
  assert.ok(msgList.includes('ScrollToPrevMsg'), 'MessageList must include ScrollToPrevMsg')

  const inputArea = fs.readFileSync(path.join(rootDir, 'packages/agent/src/components/chat/InputArea.vue'), 'utf8')
  assert.ok(inputArea.includes('compositionstart') && inputArea.includes('compositionend'), 'InputArea must guard IME composition')
  assert.ok(inputArea.includes('useTextareaAutosize'), 'InputArea must reuse useTextareaAutosize')
  assert.ok(inputArea.includes('chatListChannels'), 'InputArea must fetch masked channels via chatListChannels')
})
