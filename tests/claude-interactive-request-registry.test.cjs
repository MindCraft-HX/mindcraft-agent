const test = require('node:test')
const assert = require('node:assert/strict')

const {
  CANCELLED_INTERACTIVE_REQUEST,
  createClaudeInteractiveRequestRegistry,
} = require('../packages/agent/electron/claude/interactiveRequestRegistry')

test('Claude interactive request resolves only for its live run and sender', () => {
  const liveRuns = new Map([['chat-1', 'run-1']])
  const registry = createClaudeInteractiveRequestRegistry({
    ownsRun: (chatKey, runId) => liveRuns.get(chatKey) === runId,
  })
  let resolved
  registry.register({
    requestId: 'request-1',
    chatKey: 'chat-1',
    runId: 'run-1',
    kind: 'ask-question',
    senderId: 7,
    resolve: value => { resolved = value },
  })

  assert.deepEqual(registry.respond({
    requestId: 'request-1',
    chatKey: 'chat-1',
    kind: 'ask-question',
    senderId: 8,
    value: { q: 'wrong window' },
  }), { ok: false, error: 'stale-request' })
  assert.equal(resolved, undefined)

  assert.deepEqual(registry.respond({
    requestId: 'request-1',
    chatKey: 'chat-1',
    kind: 'ask-question',
    senderId: 7,
    value: { q: 'accepted' },
  }), { ok: true })
  assert.deepEqual(resolved, { q: 'accepted' })
  assert.equal(registry.size(), 0)
})

test('replacement run makes an old response stale and owned cleanup cancels it', () => {
  const liveRuns = new Map([['chat-1', 'run-1']])
  const registry = createClaudeInteractiveRequestRegistry({
    ownsRun: (chatKey, runId) => liveRuns.get(chatKey) === runId,
  })
  let resolved
  registry.register({
    requestId: 'request-old',
    chatKey: 'chat-1',
    runId: 'run-1',
    kind: 'ask-question',
    senderId: 7,
    resolve: value => { resolved = value },
  })
  liveRuns.set('chat-1', 'run-2')

  assert.deepEqual(registry.respond({
    requestId: 'request-old',
    chatKey: 'chat-1',
    kind: 'ask-question',
    senderId: 7,
    value: {},
  }), { ok: false, error: 'stale-request' })
  assert.equal(registry.cancelRun('chat-1', 'run-1'), 1)
  assert.equal(resolved, CANCELLED_INTERACTIVE_REQUEST)
})

test('duplicate request ids fail closed instead of leaving the second waiter hanging', () => {
  const registry = createClaudeInteractiveRequestRegistry({ ownsRun: () => true })
  registry.register({
    requestId: 'request-1',
    chatKey: 'chat-1',
    runId: 'run-1',
    kind: 'ask-question',
    senderId: 7,
    resolve: () => {},
  })
  let duplicateResult

  assert.equal(registry.register({
    requestId: 'request-1',
    chatKey: 'chat-1',
    runId: 'run-1',
    kind: 'ask-question',
    senderId: 7,
    resolve: value => { duplicateResult = value },
  }), false)
  assert.equal(duplicateResult, CANCELLED_INTERACTIVE_REQUEST)
})

test('timeout settles once, rejects a late click, and logs only request metadata', async () => {
  const events = []
  const registry = createClaudeInteractiveRequestRegistry({
    ownsRun: () => true,
    requestTimeoutMs: 10,
    log: event => events.push(event),
  })
  let resolveCount = 0
  let resolved
  let timeoutCount = 0
  registry.register({
    requestId: 'request-timeout',
    chatKey: 'chat-1',
    runId: 'run-1',
    kind: 'permission',
    toolName: 'Edit',
    senderId: 7,
    onTimeout: () => { timeoutCount += 1 },
    resolve: value => { resolveCount += 1; resolved = value },
  })
  await new Promise(resolve => setTimeout(resolve, 30))

  assert.equal(resolveCount, 1)
  assert.equal(timeoutCount, 1)
  assert.equal(resolved, CANCELLED_INTERACTIVE_REQUEST)
  assert.deepEqual(registry.respond({
    requestId: 'request-timeout', chatKey: 'chat-1', kind: 'permission', senderId: 7, value: true,
  }), { ok: false, error: 'stale-request' })
  assert.equal(resolveCount, 1)
  assert.ok(events.some(event => event.requestId === 'request-timeout' && event.status === 'timed-out'))
  const serialized = JSON.stringify(events)
  assert.ok(!serialized.includes('chat-1'))
  assert.ok(!serialized.includes('run-1'))
  assert.ok(!serialized.includes('questions'))
})

test('SDK abort signal and run cancellation cannot double settle a pending request', () => {
  const registry = createClaudeInteractiveRequestRegistry({ ownsRun: () => true })
  const controller = new AbortController()
  let resolveCount = 0
  registry.register({
    requestId: 'request-abort', chatKey: 'chat-1', runId: 'run-1', kind: 'ask-question', senderId: 7,
    signal: controller.signal,
    resolve: () => { resolveCount += 1 },
  })
  controller.abort()
  assert.equal(registry.cancelRun('chat-1', 'run-1'), 0)
  assert.deepEqual(registry.respond({
    requestId: 'request-abort', chatKey: 'chat-1', kind: 'ask-question', senderId: 7, value: {},
  }), { ok: false, error: 'stale-request' })
  assert.equal(resolveCount, 1)
})
