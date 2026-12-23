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
  registerChatDirectIpc,
} = require('../packages/agent/electron/chat/chatDirectIpc.js')

const {
  getDb: getRealSharedDb,
  closeMindCraftDb,
} = require('../packages/agent/electron/db/index.js')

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
  assert.ok(inputArea.includes('chatQueryQuota'), 'InputArea must query channel quota via chatQueryQuota')
  assert.ok(inputArea.includes('ModelPalette'), 'InputArea must reuse shared ModelPalette')
  assert.ok(inputArea.includes('ComposerQuotaPopover'), 'InputArea must reuse shared ComposerQuotaPopover')
  assert.ok(inputArea.includes('data-testid="chat-input-actions"'), 'InputArea must reserve chat-input-actions container')
  assert.ok(inputArea.includes('data-testid="chat-channel-btn"'), 'InputArea must render independent channel selector capsule')
  assert.ok(inputArea.includes('data-testid="chat-web-search-btn"') && inputArea.includes('web-search-icon'), 'InputArea must render upgraded globe SVG web search capsule')
  assert.ok(!inputArea.includes('cycleThinkingLevel'), 'Legacy cycleThinkingLevel button must be removed')
  assert.ok(!inputArea.includes('THINKING_CYCLE'), 'Legacy THINKING_CYCLE constant must be removed')
})

// ---------------------------------------------------------------------------
// 8. Real getDb({ userDataDir }) wiring into registerChatDirectIpc + AGY bridged Claude 5.5 stream
// ---------------------------------------------------------------------------

test('registerChatDirectIpc: works with real getDb({ userDataDir }) signature AND zero-arg test stubs, streaming AGY codingplan_v1 claude-sonnet-5-5 end-to-end', async () => {
  const os = require('node:os')
  const tmpUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-chat-direct-db-'))

  try {
    // Seed real on-disk MindCraft SQLite DB via production getDb({ userDataDir })
    const realDb = await getRealSharedDb({ userDataDir: tmpUserDataDir })
    upsertProviders(realDb, [
      {
        id: 'ch-agy-codingplan',
        agentType: 'antigravity',
        name: 'MindCraft AGY Relay',
        config: {
          key: 'AIzaSyRealDbTestKey_9876543210',
          url: 'https://api.mindcraft.com.cn/codingplan_v1',
          model: 'gemini-4-carbon',
          models: ['gemini-4-carbon', 'gemini-4-neon'],
        },
        isActive: true,
      },
    ])

    let capturedUrl = ''
    let capturedHeaders = null
    const sentEvents = []
    const handlers = new Map()
    const fakeIpcMain = {
      handle: (channel, fn) => handlers.set(channel, fn),
    }

    // Wire production getDb (length === 1: async function getDb({ userDataDir })) + userDataDir
    registerChatDirectIpc(fakeIpcMain, {
      getDb: getRealSharedDb,
      userDataDir: tmpUserDataDir,
      fetchImpl: async (url, init) => {
        capturedUrl = url
        capturedHeaders = init.headers
        return makeSseResponse([
          'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"Thinking via AGY..."}]}}]}\n\n',
          'data: {"candidates":[{"content":{"parts":[{"text":"Bridged Claude 5.5 OK"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":50,"candidatesTokenCount":12,"thoughtsTokenCount":8}}\n\n',
        ])
      },
    })

    // 1) CHAT_LIST_CHANNELS must not throw Cannot destructure property 'userDataDir' of 'undefined'
    const catalog = await handlers.get('chat-list-channels')()
    assert.equal(catalog.error, undefined)
    assert.equal(catalog.channels.length, 1)
    assert.equal(catalog.channels[0].id, 'ch-agy-codingplan')
    assert.equal(catalog.channels[0].agentType, 'antigravity')
    // Relay channel automatically includes bridged Claude 5.5 clean model IDs
    assert.ok(catalog.channels[0].models.includes('claude-sonnet-5-5'))
    assert.ok(catalog.channels[0].models.includes('claude-opus-5-5'))

    // 2) CHAT_DIRECT_STREAM streams claude-sonnet-5-5 via Gemini :streamGenerateContent on /antigravity
    const fakeEvent = {
      sender: {
        isDestroyed: () => false,
        send: (channel, payload) => sentEvents.push({ channel, payload }),
      },
    }
    const streamRes = await handlers.get('chat-direct-stream')(fakeEvent, {
      chatId: 'sideask-stream-1',
      providerId: 'ch-agy-codingplan',
      provider: 'antigravity',
      model: 'claude-sonnet-5-5',
      effort: '',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Explain this bug' }] }],
    })

    assert.equal(
      capturedUrl,
      'https://api.mindcraft.com.cn/antigravity/v1beta/models/claude-sonnet-5-5-high:streamGenerateContent?alt=sse',
    )
    assert.equal(capturedHeaders['x-goog-api-key'], 'AIzaSyRealDbTestKey_9876543210')
    assert.equal(streamRes.text, 'Bridged Claude 5.5 OK')
    assert.equal(streamRes.thinking, 'Thinking via AGY...')
    assert.equal(streamRes.providerId, 'ch-agy-codingplan')
    assert.equal(streamRes.provider, 'antigravity')
    assert.ok(sentEvents.some(e => e.channel === 'chat-stream-chunk' && e.payload.text === 'Bridged Claude 5.5 OK'))
    assert.ok(sentEvents.some(e => e.channel === 'chat-stream-thinking' && e.payload.text === 'Thinking via AGY...'))

    // 3) Zero-arg stub () => mockDb remains 100% compatible
    const stubHandlers = new Map()
    registerChatDirectIpc(
      { handle: (ch, fn) => stubHandlers.set(ch, fn) },
      { getDb: () => realDb },
    )
    const stubCatalog = await stubHandlers.get('chat-list-channels')()
    assert.equal(stubCatalog.channels.length, 1)
    assert.equal(stubCatalog.channels[0].id, 'ch-agy-codingplan')

    closeMindCraftDb(realDb)
  } finally {
    try { fs.rmSync(tmpUserDataDir, { recursive: true, force: true }) } catch (_) {}
  }
})

// ---------------------------------------------------------------------------
// 9. CHAT_QUERY_QUOTA main-process channel+model quota lookup & zero secret leakage
// ---------------------------------------------------------------------------

test('CHAT_QUERY_QUOTA & preload chatQueryQuota: queries quota for selected providerId + model without leaking API keys and preserves user-ordered models', async () => {
  const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels.js')
  const { createAgentBridge } = require('../packages/agent/preload/index.js')

  assert.equal(CORE_CHANNELS.CHAT_QUERY_QUOTA, 'chat-query-quota')

  const bridgeInvocations = []
  const bridge = createAgentBridge({
    invoke: async (channel, payload) => {
      bridgeInvocations.push([channel, payload])
      return { ok: true }
    },
    send: () => {},
    sendSync: () => null,
    on: () => {},
    removeListener: () => {},
    removeAllListeners: () => {},
  })
  assert.equal(typeof bridge.chatQueryQuota, 'function')
  await bridge.chatQueryQuota({ providerId: 'ch-1', provider: 'antigravity', model: 'claude-sonnet-5-5', forceRefresh: true })
  assert.deepEqual(bridgeInvocations.at(-1), [
    'chat-query-quota',
    { providerId: 'ch-1', provider: 'antigravity', model: 'claude-sonnet-5-5', forceRefresh: true },
  ])

  const db = await createTestDb()
  const agySecret = 'sk-agp-chat-quota-secret-999888777666'
  const dsSecret = 'sk-ds-chat-quota-secret-111222333444'

  try {
    // 1) Empty DB returns not_configured snapshot cleanly
    const emptyHandlers = new Map()
    registerChatDirectIpc(
      { handle: (ch, fn) => emptyHandlers.set(ch, fn) },
      { getDb: () => db },
    )
    const emptySnap = await emptyHandlers.get('chat-query-quota')(null, { provider: 'claude' })
    assert.equal(emptySnap.ok, false)
    assert.equal(emptySnap.reason, 'not_configured')

    // 2) Seed ordered Claude channel + AGY CodingPlan channel + non-active DeepSeek channel
    upsertProviders(db, [
      {
        id: 'ch-claude-ordered',
        agentType: 'claude',
        name: 'Ordered Claude',
        config: { key: 'sk-ant-ordered-key-5555555', url: 'https://api.anthropic.com' },
        metadata: {
          model: 'claude-sonnet-4-20250514',
          models: [
            'claude-haiku-4-5-20251001',
            'claude-sonnet-4-20250514',
            'claude-opus-4-20250514',
          ],
        },
        isActive: true,
      },
      {
        id: 'ch-agy-quota',
        agentType: 'antigravity',
        name: 'AGY Quota Relay',
        config: {
          key: agySecret,
          url: 'https://api.mindcraft.com.cn/codingplan_v1',
          model: 'gemini-4-carbon',
          models: ['gemini-4-carbon', 'claude-sonnet-5-5'],
        },
        isActive: false,
      },
      {
        id: 'ch-ds-quota',
        agentType: 'codex',
        name: 'DeepSeek Balance',
        config: {
          key: dsSecret,
          url: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          apiFormat: 'chat',
        },
        isActive: false,
      },
      {
        id: 'ch-moonshot-bad',
        agentType: 'codebuddy',
        name: 'Bad Moonshot Key',
        config: {
          key: dsSecret,
          url: 'https://api.moonshot.cn/v1',
          model: 'kimi-k2',
          api: 'openai-completions',
        },
        isActive: false,
      },
    ])

    // Verify user-ordered enabled models are preserved even when defaultModel is 2nd
    const catalog = listPublicChatChannels(db)
    const orderedClaude = catalog.channels.find(c => c.id === 'ch-claude-ordered')
    assert.deepEqual(orderedClaude.models, [
      'claude-haiku-4-5-20251001',
      'claude-sonnet-4-20250514',
      'claude-opus-4-20250514',
    ])

    const requestedUrls = []
    let failNextWithEchoedSecret = false
    const handlers = new Map()
    registerChatDirectIpc(
      { handle: (ch, fn) => handlers.set(ch, fn) },
      {
        getDb: () => db,
        fetchImpl: async (url, init) => {
          requestedUrls.push({ url, headers: init?.headers || {} })
          if (failNextWithEchoedSecret) {
            const body = JSON.stringify({ error: { message: `Unauthorized token ${dsSecret} rejected` } })
            return {
              ok: false,
              status: 401,
              headers: { get: () => null },
              text: async () => body,
            }
          }
          if (url.includes('/codingplan_v1/quotas')) {
            const body = JSON.stringify({
              plan_tier: 'g1-pro-tier',
              models: {
                'claude-sonnet-5-5': {
                  displayName: 'Claude Sonnet 5.5',
                  quotaInfo: { remainingFraction: 0.72, resetTime: '2026-12-24T00:00:00Z' },
                },
              },
            })
            return {
              ok: true,
              status: 200,
              headers: { get: () => null },
              text: async () => body,
            }
          }
          if (url.includes('api.deepseek.com/user/balance')) {
            const body = JSON.stringify({
              is_available: true,
              balance_infos: [
                { currency: 'CNY', total_balance: '88.50', granted_balance: '10.00', topped_up_balance: '78.50' },
              ],
            })
            return {
              ok: true,
              status: 200,
              headers: { get: () => null },
              text: async () => body,
            }
          }
          return { ok: false, status: 404, headers: { get: () => null }, text: async () => '{}' }
        },
      },
    )

    // 3) Query AGY channel quota by exact providerId + selected model
    const agySnap = await handlers.get('chat-query-quota')(null, {
      providerId: 'ch-agy-quota',
      provider: 'antigravity',
      model: 'claude-sonnet-5-5',
    })
    assert.equal(agySnap.ok, true)
    assert.equal(agySnap.channelName, 'AGY Quota Relay')
    assert.ok(requestedUrls.some(r => r.url === 'https://api.mindcraft.com.cn/codingplan_v1/quotas?model=claude-sonnet-5-5'))
    assert.ok(!JSON.stringify(agySnap).includes(agySecret), 'Quota snapshot must never contain plaintext API key')

    // 4) Query DeepSeek cash balance on non-active channel
    const dsSnap = await handlers.get('chat-query-quota')(null, {
      providerId: 'ch-ds-quota',
      provider: 'codex',
      model: 'deepseek-chat',
    })
    assert.equal(dsSnap.ok, true)
    assert.equal(dsSnap.kind, 'cash_balance')
    assert.equal(dsSnap.channelName, 'DeepSeek Balance')
    assert.equal(dsSnap.balances[0].totalBalance, '88.50')
    assert.ok(!JSON.stringify(dsSnap).includes(dsSecret))

    // 5) Upstream 401 echoing plaintext API key must be scrubbed completely
    failNextWithEchoedSecret = true
    const errSnap = await handlers.get('chat-query-quota')(null, {
      providerId: 'ch-moonshot-bad',
      provider: 'codebuddy',
      model: 'kimi-k2',
      forceRefresh: true,
    })
    assert.equal(errSnap.ok, false)
    const serializedErr = JSON.stringify(errSnap)
    assert.ok(!serializedErr.includes(dsSecret), 'Echoed API key must never leak in error snapshot')
    assert.ok(!serializedErr.includes(dsSecret.slice(0, 10)), 'API key prefix must never leak in error snapshot')
  } finally {
    db.close()
  }
})

// ---------------------------------------------------------------------------
// 10. InputArea SFC compile + interactive Channel -> ModelPalette -> Quota workflow
// ---------------------------------------------------------------------------

test('InputArea SFC compiles with 0 errors and wires Channel Selector, ModelPalette (4 thinking levels), ComposerQuotaPopover, and Globe WebSearch pill', async () => {
  const { createRenderer, h, nextTick, reactive } = await import('vue')
  const { createPinia, setActivePinia } = await import('pinia')
  const { checkStyle, checkTemplate, loadLocales, loadSfc, translateWith } = await import('./helpers/sfc-ssr.mjs')

  // 1) SFC template + script + styles must compile with 0 errors
  const { descriptor } = checkTemplate('packages/agent/src/components/chat/InputArea.vue', 'chk-upgraded-input-area')
  checkStyle(descriptor, path.join(rootDir, 'packages/agent/src/components/chat/InputArea.vue'), 'chk-upgraded-input-area')

  // 2) Mount InputArea with real ModelPalette & real ComposerQuotaPopover to verify end-to-end UI behavior
  const locales = loadLocales()
  const t = translateWith(locales, 'zh')
  const te = (key) => key.split('.').reduce((n, p) => (n == null ? undefined : n[p]), locales.zh) !== undefined
  const pinia = createPinia()
  setActivePinia(pinia)

  const modelDisplayMod = await import('../packages/agent/src/components/agentCommon/utils/modelDisplay.mjs')
  const imageBarMod = loadSfc('packages/agent/src/components/agentCommon/components/ImageAttachmentBar.vue', 'up-img-bar')
  const modelPaletteMod = loadSfc(
    'packages/agent/src/components/agentCommon/components/ModelPalette.vue',
    'up-model-palette',
    { '../utils/modelDisplay.mjs': modelDisplayMod },
  )
  const quotaPopoverMod = loadSfc(
    'packages/agent/src/components/agentCommon/components/ComposerQuotaPopover.vue',
    'up-quota-popover',
    { 'vue-i18n': { useI18n: () => ({ t, te, locale: { value: 'zh-CN' } }) } },
  )
  const attachmentsMod = await import('../packages/agent/src/components/agentCommon/composables/useImageAttachments.js')
  const inputHistoryMod = await import('../packages/agent/src/components/agentCommon/composables/useInputHistory.js')
  const autosizeMod = await import('../packages/agent/src/components/agentCommon/composables/useTextareaAutosize.js')
  const sideAskBusMod = await import('../packages/agent/src/components/agentCommon/utils/sideAskBus.mjs')
  const appPrefsStoreMod = await import('../packages/agent/src/stores/useAppPreferencesStore.js')
  const appPrefsMod = await import('../packages/agent/src/settings/appPreferences.mjs')
  const chatPresetsMod = await import('../packages/agent/src/components/chat/chatPresets.mjs')

  const { component: InputArea } = loadSfc(
    'packages/agent/src/components/chat/InputArea.vue',
    'up-input-area',
    {
      'vue-i18n': { useI18n: () => ({ t, te, locale: { value: 'zh-CN' } }) },
      'element-plus': { ElMessage: { warning() {}, success() {}, info() {}, error() {} } },
      '../agentCommon/components/ImageAttachmentBar.vue': imageBarMod.component,
      '../agentCommon/composables/useImageAttachments.js': attachmentsMod,
      '../agentCommon/composables/useInputHistory.js': inputHistoryMod,
      '../agentCommon/composables/useTextareaAutosize.js': autosizeMod,
      '../agentCommon/utils/sideAskBus.mjs': sideAskBusMod,
      '../../stores/useAppPreferencesStore.js': appPrefsStoreMod,
      '../../settings/appPreferences.mjs': appPrefsMod,
      './chatPresets.mjs': chatPresetsMod,
    },
  )

  function makeEl(tag) {
    return {
      nodeType: 1,
      tag,
      props: {},
      propListeners: {},
      domListeners: {},
      style: {},
      value: '',
      scrollHeight: 24,
      children: [],
      parentNode: null,
      focus() {},
      setSelectionRange() {},
      contains(target) {
        let cur = target
        while (cur) {
          if (cur === this) return true
          cur = cur.parentNode
        }
        return false
      },
      getBoundingClientRect() {
        return { top: 200, bottom: 226, left: 100, right: 240, width: 140, height: 26 }
      },
      addEventListener(type, fn) {
        if (!this.domListeners[type]) this.domListeners[type] = new Set()
        this.domListeners[type].add(fn)
      },
      removeEventListener(type, fn) {
        this.domListeners[type]?.delete(fn)
      },
    }
  }

  const teleportBody = makeEl('body')
  const renderer = createRenderer({
    createElement: makeEl,
    createText: text => ({ nodeType: 3, text: String(text ?? ''), parentNode: null }),
    createComment: text => ({ nodeType: 8, text: String(text ?? ''), parentNode: null }),
    setText(n, text) { n.text = String(text ?? '') },
    setElementText(el, text) { el.children = text ? [{ nodeType: 3, text: String(text), parentNode: el }] : [] },
    insert(child, parent, anchor = null) {
      if (!child || !parent) return
      if (child.parentNode) {
        const old = child.parentNode.children.indexOf(child)
        if (old >= 0) child.parentNode.children.splice(old, 1)
      }
      child.parentNode = parent
      const idx = anchor ? parent.children.indexOf(anchor) : -1
      if (idx >= 0) parent.children.splice(idx, 0, child)
      else parent.children.push(child)
    },
    remove(child) {
      if (!child?.parentNode) return
      const idx = child.parentNode.children.indexOf(child)
      if (idx >= 0) child.parentNode.children.splice(idx, 1)
      child.parentNode = null
    },
    parentNode: n => n?.parentNode || null,
    nextSibling(n) {
      const p = n?.parentNode
      if (!p) return null
      const i = p.children.indexOf(n)
      return i >= 0 && i + 1 < p.children.length ? p.children[i + 1] : null
    },
    querySelector: sel => (sel === 'body' ? teleportBody : null),
    setScopeId(el, id) { el.props[id] = '' },
    cloneNode(el) {
      const copy = makeEl(el.tag || 'div')
      copy.props = { ...el.props }
      return copy
    },
    insertStaticContent(content, parent) {
      const el = makeEl('static')
      const txt = String(content || '').replace(/<[^>]+>/g, ' ').trim()
      if (txt) el.children.push({ nodeType: 3, text: txt, parentNode: el })
      el.parentNode = parent
      parent?.children.push(el)
      return [el, el]
    },
    patchProp(el, key, _prev, next) {
      if (key.startsWith('on') && key.length > 2) {
        const ev = key.slice(2).toLowerCase()
        el.propListeners[ev] = next ? new Set(Array.isArray(next) ? next : [next]) : new Set()
        el.props[key] = next
      } else if (key === 'class') {
        el.props.class = Array.isArray(next)
          ? next.filter(Boolean).join(' ')
          : (typeof next === 'object' && next
              ? Object.entries(next).filter(([, v]) => v).map(([k]) => k).join(' ')
              : String(next || ''))
      } else if (key === 'style' && next && typeof next === 'object') {
        Object.assign(el.style, next)
      } else {
        el.props[key] = next
      }
    },
  })

  const getText = (n) => {
    if (!n) return ''
    if (n.nodeType === 3) return n.text || ''
    if (n.nodeType !== 1) return ''
    return (n.children || []).map(getText).join('')
  }
  const findAll = (n, pred, out = []) => {
    if (!n || n.nodeType !== 1) return out
    if (pred(n)) out.push(n)
    for (const c of n.children || []) findAll(c, pred, out)
    return out
  }
  const fire = (n, type, extra = {}) => {
    const ev = { type, target: n, currentTarget: n, preventDefault() {}, stopPropagation() {}, ...extra }
    for (const fn of n.propListeners?.[type] || []) if (typeof fn === 'function') fn(ev)
    for (const fn of n.domListeners?.[type] || []) if (typeof fn === 'function') fn(ev)
  }
  const flush = async () => {
    await nextTick()
    await Promise.resolve()
    await nextTick()
  }

  const savedGlobals = {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    CustomEvent: Object.getOwnPropertyDescriptor(globalThis, 'CustomEvent'),
    requestAnimationFrame: Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame'),
    cancelAnimationFrame: Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame'),
  }

  const quotaCalls = []
  const openedSettingsTabs = []
  const mockChannels = [
    {
      id: 'ch-claude-1',
      agentType: 'claude',
      name: 'Team Claude',
      defaultModel: 'claude-sonnet-4-20250514',
      models: ['claude-haiku-4-5-20251001', 'claude-sonnet-4-20250514', 'claude-opus-4-20250514'],
      isActive: true,
      hasApiKey: true,
    },
    {
      id: 'ch-agy-1',
      agentType: 'antigravity',
      name: 'AGY Pro',
      defaultModel: 'gemini-4-carbon',
      models: ['gemini-4-carbon', 'claude-sonnet-5-5'],
      isActive: true,
      hasApiKey: true,
    },
  ]

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent(ev) {
        if (ev?.type === 'mindcraft-open-settings') openedSettingsTabs.push(ev.detail?.tab)
        return true
      },
      electronAPI: {
        chatListChannels: async () => ({ channels: mockChannels, totalProviders: 2 }),
        chatQueryQuota: async (payload) => {
          quotaCalls.push(payload)
          return {
            ok: true,
            kind: 'cash_balance',
            channelName: payload.providerId === 'ch-agy-1' ? 'AGY Pro' : 'Team Claude',
            balances: [{ currency: 'CNY', totalBalance: 128, toppedUpBalance: '', grantedBalance: '', isAvailable: true }],
            queriedAt: Date.now(),
          }
        },
      },
    },
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      body: teleportBody,
      addEventListener() {},
      removeEventListener() {},
      querySelector: sel => (sel === 'body' ? teleportBody : null),
    },
  })
  Object.defineProperty(globalThis, 'CustomEvent', {
    configurable: true,
    writable: true,
    value: class FakeCustomEvent {
      constructor(type, init = {}) { this.type = type; this.detail = init.detail }
    },
  })
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, writable: true, value: cb => setTimeout(cb, 0) })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, writable: true, value: id => clearTimeout(id) })

  try {
    const state = reactive({
      sessionId: 'chat-s1',
      providerId: 'ch-claude-1',
      provider: 'claude',
      model: 'claude-sonnet-4-20250514',
      thinkingLevel: 'off',
      webSearchEnabled: false,
      isStreaming: false,
    })

    const root = makeEl('div')
    const app = renderer.createApp({
      render: () => h(InputArea, {
        sessionId: state.sessionId,
        providerId: state.providerId,
        provider: state.provider,
        model: state.model,
        thinkingLevel: state.thinkingLevel,
        webSearchEnabled: state.webSearchEnabled,
        isStreaming: state.isStreaming,
        'onUpdate:providerId': v => { state.providerId = v },
        'onUpdate:provider': v => { state.provider = v },
        'onUpdate:model': v => { state.model = v },
        'onUpdate:thinkingLevel': v => { state.thinkingLevel = v },
        'onUpdate:webSearchEnabled': v => { state.webSearchEnabled = v },
      }),
    })
    app.use(pinia)
    app.config.globalProperties.$t = t
    app.component('ModelPalette', modelPaletteMod.component)
    app.component('ComposerQuotaPopover', quotaPopoverMod.component)
    app.mount(root)
    await flush()

    // (a) Verify shortModelName on model capsule ('claude-sonnet-4-20250514' -> 'sonnet-4') with no thinking badge when 'off'
    const modelBtn = findAll(root, n => n.props?.['data-testid'] === 'chat-model-btn')[0]
    assert.ok(modelBtn, 'Model capsule button must render')
    assert.equal(getText(modelBtn).trim(), 'sonnet-4')

    // (b) Open ModelPalette -> verify ordered enabled models & 4 thinking effort ticks ('关 / 低 / 中 / 高', zero raw keys)
    fire(modelBtn, 'click')
    await flush()
    const palette = findAll(root, n => n.props?.['data-testid'] === 'model-palette')[0]
    assert.ok(palette, 'Clicking model capsule opens ModelPalette')
    const modelRows = findAll(palette, n => n.props?.['data-model-id'])
    assert.deepEqual(
      modelRows.map(r => r.props['data-model-id']),
      ['claude-haiku-4-5-20251001', 'claude-sonnet-4-20250514', 'claude-opus-4-20250514'],
      'ModelPalette must preserve activeChannel ordered enabled models',
    )
    const effortTicks = findAll(palette, n => n.props?.['data-effort-id'])
    assert.deepEqual(effortTicks.map(tk => tk.props['data-effort-id']), ['off', 'low', 'medium', 'high'])
    assert.deepEqual(effortTicks.map(tk => getText(tk).trim()), ['关', '低', '中', '高'])

    // Click 'high' tick -> updates thinkingLevel immediately and shows '· 高' on model pill
    fire(effortTicks[3], 'click')
    await flush()
    assert.equal(state.thinkingLevel, 'high')
    assert.equal(getText(modelBtn).trim(), 'sonnet-4 · 高')

    // Confirm 'claude-opus-4-20250514' row -> updates model and closes ModelPalette
    fire(modelRows[2], 'click')
    await flush()
    assert.equal(state.model, 'claude-opus-4-20250514')
    assert.equal(getText(modelBtn).trim(), 'opus-4 · 高')
    assert.equal(findAll(root, n => n.props?.['data-testid'] === 'model-palette').length, 0)

    // (c) Open Quota Popover -> invokes chatQueryQuota for active channel + model; refresh sends forceRefresh: true
    const quotaBtn = findAll(root, n => n.props?.['data-testid'] === 'chat-quota-btn')[0]
    fire(quotaBtn, 'click')
    await flush()
    assert.equal(quotaCalls.length, 1)
    assert.deepEqual(quotaCalls[0], {
      providerId: 'ch-claude-1',
      provider: 'claude',
      model: 'claude-opus-4-20250514',
      forceRefresh: false,
    })
    const refreshBtn = findAll(root, n => n.props?.['data-testid'] === 'composer-quota-refresh')[0]
    fire(refreshBtn, 'click')
    await flush()
    assert.equal(quotaCalls.length, 2)
    assert.equal(quotaCalls[1].forceRefresh, true)

    // (d) Open independent Channel Selector -> switch to AGY Pro -> auto-updates providerId, provider, AND resets incompatible model to AGY defaultModel ('gemini-4-carbon')
    const channelBtn = findAll(root, n => n.props?.['data-testid'] === 'chat-channel-btn')[0]
    fire(channelBtn, 'click')
    await flush()
    const agyOption = findAll(teleportBody, n => n.props?.['data-channel-id'] === 'ch-agy-1')[0]
    assert.ok(agyOption, 'Channel menu lists AGY Pro')
    assert.ok(getText(teleportBody).includes('Antigravity'))
    fire(agyOption, 'click')
    await flush()
    assert.equal(state.providerId, 'ch-agy-1')
    assert.equal(state.provider, 'antigravity')
    assert.equal(state.model, 'gemini-4-carbon', 'Switching channel must auto-switch incompatible model to new channel defaultModel')

    // Click '⚙ 管理渠道' in channel menu -> dispatches settings open for active channel agentType ('antigravity')
    fire(channelBtn, 'click')
    await flush()
    const manageBtn = findAll(teleportBody, n => n.props?.['data-testid'] === 'chat-manage-channels-btn')[0]
    fire(manageBtn, 'click')
    await flush()
    assert.equal(openedSettingsTabs.at(-1), 'antigravity')

    // (e) Toggle Web Search capsule -> updates webSearchEnabled & renders active dot
    const webSearchBtn = findAll(root, n => n.props?.['data-testid'] === 'chat-web-search-btn')[0]
    assert.equal(webSearchBtn.props['aria-pressed'], 'false')
    fire(webSearchBtn, 'click')
    await flush()
    assert.equal(state.webSearchEnabled, true)
    assert.equal(webSearchBtn.props['aria-pressed'], 'true')

    app.unmount()
  } finally {
    for (const [k, desc] of Object.entries(savedGlobals)) {
      if (desc) Object.defineProperty(globalThis, k, desc)
      else delete globalThis[k]
    }
  }
})
