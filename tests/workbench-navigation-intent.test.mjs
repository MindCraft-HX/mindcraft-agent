import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createIntentDispatcher,
  createIntentQueue,
  createLegacyNavigationAdapter,
  documentPayloadToIntent,
  isWorkbenchRoutePath,
  LEGACY_DOCUMENT_HOME_RESOURCE_ID,
  normalizeWorkbenchIntent,
  resolveIntentRoute,
  WORKBENCH_ROUTE_PATHS,
} from '../src/workbench/navigationIntent.mjs'

test('normalizes a bounded document open intent', () => {
  const intent = normalizeWorkbenchIntent({
    requestId: 'open-1',
    type: 'open-document',
    target: 'beside',
    source: 'file-association',
    resourceId: 'D:/repo/README.md',
    workspaceKey: 'cwd:D:/repo',
  })
  assert.deepEqual(intent, {
    requestId: 'open-1',
    type: 'open-document',
    target: 'beside',
    source: 'file-association',
    resourceId: 'D:/repo/README.md',
    workspaceKey: 'cwd:D:/repo',
  })
})

test('rejects malformed intent payloads', () => {
  assert.equal(normalizeWorkbenchIntent({ requestId: 'x', type: 'open-document' }), null)
  assert.equal(normalizeWorkbenchIntent({ requestId: '', type: 'focus-agent' }), null)
  assert.equal(normalizeWorkbenchIntent({ requestId: 'x', type: 'unknown' }), null)
})

test('queue is idempotent by request id and bounded', () => {
  const queue = createIntentQueue({ limit: 2 })
  assert.equal(queue.push({ requestId: 'a', type: 'focus-agent' }), true)
  assert.equal(queue.push({ requestId: 'a', type: 'focus-agent' }), false)
  assert.equal(queue.push({ requestId: 'b', type: 'focus-chat' }), true)
  assert.equal(queue.push({ requestId: 'c', type: 'focus-agent' }), true)
  assert.deepEqual(queue.drain().map(intent => intent.requestId), ['b', 'c'])
})

test('document payload becomes a bounded open-document intent', () => {
  assert.deepEqual(documentPayloadToIntent({
    __mdRequestId: 'md-1',
    filePath: 'D:/repo/README.md',
    source: 'file-association',
  }), {
    requestId: 'md-1',
    type: 'open-document',
    target: 'active',
    source: 'file-association',
    resourceId: 'D:/repo/README.md',
  })
  assert.equal(documentPayloadToIntent({ filePath: 'D:/repo/README.md' }), null)
})

test('legacy navigation adapter maps typed intents without exposing domain state', async () => {
  const routes = []
  const adapter = createLegacyNavigationAdapter({ router: { push: route => { routes.push(route) } } })

  const agentResult = await adapter.dispatch({
    requestId: 'agent-1', type: 'focus-agent', agentTarget: { agent: 'codex', projectId: 'project-1' },
  })
  const chatResult = await adapter.dispatch({
    requestId: 'chat-1', type: 'focus-chat', chatTarget: { sessionId: 'session-1' },
  })
  const documentResult = await adapter.dispatch({
    requestId: 'doc-1', type: 'open-document', resourceId: 'D:/repo/a.md', target: 'beside',
  })

  assert.equal(agentResult.accepted, true)
  assert.equal(chatResult.accepted, true)
  assert.equal(documentResult.accepted, true)
  // query keys mirror what CodeHub consumes: agent / projectId / chatId / sessionId
  assert.deepEqual(routes, [
    { path: '/main/codeHub', query: { agent: 'codex', projectId: 'project-1' } },
    { path: '/main/chat', query: { sessionId: 'session-1' } },
    { path: '/main/mdViewer' },
  ])
})

test('focus-agent carries chatId/sessionId through to the CodeHub query', async () => {
  const routes = []
  const adapter = createLegacyNavigationAdapter({ router: { push: route => { routes.push(route) } } })

  await adapter.dispatch({
    requestId: 'agent-2',
    type: 'focus-agent',
    agentTarget: { agent: 'claude', projectId: 'p1', chatId: 'c1', sessionId: 's1' },
  })
  await adapter.dispatch({ requestId: 'agent-3', type: 'focus-agent' })

  assert.deepEqual(routes, [
    { path: '/main/codeHub', query: { agent: 'claude', projectId: 'p1', chatId: 'c1', sessionId: 's1' } },
    { path: '/main/codeHub' },
  ])
})

test('focus-chat without a session target routes to the plain chat surface', async () => {
  const routes = []
  const adapter = createLegacyNavigationAdapter({ router: { push: route => { routes.push(route) } } })
  const result = await adapter.dispatch({ requestId: 'chat-2', type: 'focus-chat' })
  assert.equal(result.accepted, true)
  assert.deepEqual(routes, [{ path: '/main/chat' }])
})

test('legacy navigation adapter reports router failures instead of throwing', async () => {
  const result = await createLegacyNavigationAdapter({
    router: { push: () => Promise.reject(new Error('route failed')) },
  }).dispatch({ requestId: 'fail-1', type: 'focus-chat' })
  assert.deepEqual(result, { accepted: false, requestId: 'fail-1', reason: 'route failed' })
})

test('intent dispatcher centralizes requestId generation and source labeling', () => {
  const dispatched = []
  const dispatchNavIntent = createIntentDispatcher({
    adapter: { dispatch: raw => { dispatched.push(raw); return Promise.resolve({ accepted: true }) } },
    source: 'home',
  })

  dispatchNavIntent({ type: 'focus-chat' })
  dispatchNavIntent({ type: 'focus-chat', chatTarget: { sessionId: 's1' } })

  assert.equal(dispatched.length, 2)
  for (const raw of dispatched) {
    assert.equal(raw.source, 'home')
    assert.match(raw.requestId, /^home-\d+-\d+$/)
  }
  // 同一 dispatcher 内 requestId 单调唯一（queue 幂等去重可直接依赖）
  assert.notEqual(dispatched[0].requestId, dispatched[1].requestId)
  // 业务字段原样透传
  assert.deepEqual(dispatched[1].chatTarget, { sessionId: 's1' })

  assert.throws(() => createIntentDispatcher({}), /adapter\.dispatch is required/)
})

test('queue evicts expired pending intents and seen records past the TTL window', () => {
  let clock = 1_000
  const queue = createIntentQueue({ limit: 10, ttlMs: 60_000, now: () => clock })
  assert.equal(queue.push({ requestId: 'old', type: 'focus-agent' }), true)
  clock += 61_000
  // 过期 pending 在 push 时被驱逐；旧 requestId 的去重窗口同样过期，可再入队
  assert.equal(queue.push({ requestId: 'old', type: 'focus-agent' }), true)
  assert.equal(queue.push({ requestId: 'fresh', type: 'focus-chat' }), true)
  assert.equal(queue.size, 2)
  assert.deepEqual(queue.drain().map(intent => intent.requestId), ['old', 'fresh'])
  // drain 后 seen 仍保留（窗口内幂等）；越过窗口后过期
  clock += 61_000
  assert.equal(queue.push({ requestId: 'fresh', type: 'focus-chat' }), true)
})

test('queue deduplicates by requestId inside the TTL window only', () => {
  let clock = 0
  const queue = createIntentQueue({ ttlMs: 100, now: () => clock })
  assert.equal(queue.push({ requestId: 'a', type: 'focus-agent' }), true)
  clock += 50
  assert.equal(queue.push({ requestId: 'a', type: 'focus-agent' }), false)
  clock += 100
  assert.equal(queue.push({ requestId: 'a', type: 'focus-agent' }), true)
  assert.equal(queue.size, 1)
})

test('Main.vue routes pushed document intents through the intent queue', async () => {
  const { readFileSync } = await import('node:fs')
  const { resolve } = await import('node:path')
  const source = readFileSync(resolve(process.cwd(), 'src/Main.vue'), 'utf8')
  assert.ok(source.includes('createIntentQueue'), 'Main.vue must import the intent queue')
  assert.ok(source.includes('pushedIntentQueue.push(intent)'), 'pushed intents must enter the queue for idempotency')
  assert.ok(source.includes('pushedIntentQueue.drain()'), 'pushed intents must be drained through the queue')
})

test('路由词汇：三元组与 document-home 占位 resourceId 由 navigationIntent 导出（边界3）', () => {
  assert.deepEqual([...WORKBENCH_ROUTE_PATHS], ['/main/codeHub', '/main/mdViewer', '/main/chat'])
  assert.equal(isWorkbenchRoutePath('/main/codeHub'), true)
  assert.equal(isWorkbenchRoutePath('/main/mdViewer'), true)
  assert.equal(isWorkbenchRoutePath('/main/chat'), true)
  assert.equal(isWorkbenchRoutePath('/main/home'), false)
  assert.equal(LEGACY_DOCUMENT_HOME_RESOURCE_ID, 'legacy://document-viewer')
})

test('resolveIntentRoute 双视图：真实文档打开原地留在当前视图（边界3）', () => {
  const doc = { requestId: 'r1', type: 'open-document', resourceId: 'D:/repo/a.md' }

  // currentPath 未提供（legacy 调用方）：历史映射 /main/mdViewer 不变
  assert.deepEqual(resolveIntentRoute(doc), { path: '/main/mdViewer' })

  // 已在三元组路由：原地留当前视图（project 分页嵌入 / docs 全屏文档不动）
  assert.deepEqual(resolveIntentRoute(doc, { currentPath: '/main/codeHub' }), { path: '/main/codeHub' })
  assert.deepEqual(resolveIntentRoute(doc, { currentPath: '/main/mdViewer' }), { path: '/main/mdViewer' })
  assert.deepEqual(resolveIntentRoute(doc, { currentPath: '/main/chat' }), { path: '/main/chat' })

  // 不在三元组（Home/插件页）：回落 project 视图
  assert.deepEqual(resolveIntentRoute(doc, { currentPath: '/main/home' }), { path: '/main/codeHub' })
  assert.deepEqual(resolveIntentRoute(doc, { currentPath: '/main/pluginMarket' }), { path: '/main/codeHub' })

  // "文档"导航入口（document-home 占位）始终进入全屏 docs 视图，不受 currentPath 影响
  const home = { requestId: 'r2', type: 'open-document', resourceId: LEGACY_DOCUMENT_HOME_RESOURCE_ID }
  assert.deepEqual(resolveIntentRoute(home, { currentPath: '/main/codeHub' }), { path: '/main/mdViewer' })
  assert.deepEqual(resolveIntentRoute(home, { currentPath: '/main/mdViewer' }), { path: '/main/mdViewer' })

  // focus-agent / focus-chat 不受 currentPath 影响
  assert.deepEqual(resolveIntentRoute({ requestId: 'r3', type: 'focus-agent' }, { currentPath: '/main/mdViewer' }), { path: '/main/codeHub' })
  assert.deepEqual(resolveIntentRoute({ requestId: 'r4', type: 'focus-chat' }, { currentPath: '/main/mdViewer' }), { path: '/main/chat' })
})
