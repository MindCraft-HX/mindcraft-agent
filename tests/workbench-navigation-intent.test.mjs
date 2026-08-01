import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createIntentDispatcher,
  createIntentQueue,
  createLegacyNavigationAdapter,
  documentPayloadToIntent,
  LEGACY_DOCUMENT_HOME_RESOURCE_ID,
  normalizeWorkbenchIntent,
  previewLinkEventToIntent,
  resolveIntentRoute,
  WORKBENCH_WORKSPACE_PATH,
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

test('open-preview 归一化 URL（P8：消息 URL → 浏览器模块）；非法 scheme 拒（P5）', () => {
  // 显式 http(s) 原样保留；无 scheme 的 localhost/域名补 http://
  const normalized = normalizeWorkbenchIntent({
    requestId: 'pv-1', type: 'open-preview', source: 'agent-message', url: 'localhost:5173',
  })
  assert.equal(normalized.type, 'open-preview')
  assert.equal(normalized.url, 'http://localhost:5173/')
  assert.equal(normalized.target, 'active')
  assert.equal(normalized.source, 'agent-message')

  const https = normalizeWorkbenchIntent({ requestId: 'pv-2', type: 'open-preview', url: 'https://example.com/a' })
  assert.equal(https.url, 'https://example.com/a')

  // 非 http(s)/内嵌凭证/空 → intent 无效（安全边界在导航层前置拦截）
  assert.equal(normalizeWorkbenchIntent({ requestId: 'pv-3', type: 'open-preview', url: 'file:///C:/x.html' }), null)
  assert.equal(normalizeWorkbenchIntent({ requestId: 'pv-4', type: 'open-preview', url: 'javascript:alert(1)' }), null)
  assert.equal(normalizeWorkbenchIntent({ requestId: 'pv-5', type: 'open-preview', url: 'http://user:pass@example.com' }), null)
  assert.equal(normalizeWorkbenchIntent({ requestId: 'pv-6', type: 'open-preview', url: '' }), null)
})

test('open-preview url 可选（P1/P4：侧栏"浏览器"入口空白起始页，不携带 URL）', () => {
  // 未传 url → intent 有效，无 url 字段（模块以空白起始页打开）
  const blank = normalizeWorkbenchIntent({ requestId: 'pv-blank', type: 'open-preview', source: 'sidebar' })
  assert.equal(blank.type, 'open-preview')
  assert.equal(blank.url, undefined)
  assert.equal(blank.source, 'sidebar')
  // 显式传 null 同样视为未携带（侧栏入口可能统一传 null 占位）
  const nullUrl = normalizeWorkbenchIntent({ requestId: 'pv-null', type: 'open-preview', url: null })
  assert.equal(nullUrl.type, 'open-preview')
  assert.equal(nullUrl.url, undefined)
})

test('queue is idempotent by request id and bounded', () => {
  const queue = createIntentQueue({ limit: 2 })
  assert.equal(queue.push({ requestId: 'a', type: 'focus-agent' }), true)
  assert.equal(queue.push({ requestId: 'a', type: 'focus-agent' }), false)
  assert.equal(queue.push({ requestId: 'b', type: 'focus-chat' }), true)
  assert.equal(queue.push({ requestId: 'c', type: 'focus-agent' }), true)
  assert.deepEqual(queue.drain().map(intent => intent.requestId), ['b', 'c'])
})

test('previewLinkEventToIntent（P8/B4）：消息链接事件 → open-preview intent，target 恒 beside', () => {
  const intent = previewLinkEventToIntent({
    url: 'https://example.com/page',
    __previewRequestId: 'pv-link-1',
  })
  assert.deepEqual(intent, {
    requestId: 'pv-link-1',
    type: 'open-preview',
    target: 'beside',
    source: 'agent-message-link',
    url: 'https://example.com/page',
  })

  // 无 scheme 的 localhost 补 http://（与 open-preview 同一 URL 政策）
  const local = previewLinkEventToIntent({ url: 'localhost:5173', __previewRequestId: 'pv-link-2' })
  assert.equal(local.url, 'http://localhost:5173/')
  assert.equal(local.target, 'beside')

  // P5：非法 scheme / 空 url → 拒绝（不触达导航）
  assert.equal(previewLinkEventToIntent({ url: 'file:///C:/x.html', __previewRequestId: 'pv-link-3' }), null)
  assert.equal(previewLinkEventToIntent({ url: 'javascript:alert(1)' }), null)
  assert.equal(previewLinkEventToIntent({ url: '' }), null)
  assert.equal(previewLinkEventToIntent({}), null)
  assert.equal(previewLinkEventToIntent(null), null)

  // 未提供 requestId 时自生成（Main.vue 可省），格式与 dispatcher 同族
  const auto = previewLinkEventToIntent({ url: 'https://example.com' })
  assert.match(auto.requestId, /^preview-link-\d+-\d+$/)
})

test('document payload becomes a bounded open-document intent', () => {
  assert.deepEqual(documentPayloadToIntent({
    __mdRequestId: 'md-1',
    filePath: 'D:/repo/README.md',
    source: 'file-association',
  }), {
    requestId: 'md-1',
    type: 'open-document',
    // 边界7：agent 消息点文档链接 = 对话旁分屏打开（已在布局时 reveal）
    target: 'beside',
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

test('路由词汇：单一工作区路径与 document-home 占位 resourceId 由 navigationIntent 导出（边界6b）', () => {
  assert.equal(WORKBENCH_WORKSPACE_PATH, '/main/codeHub')
  assert.equal(LEGACY_DOCUMENT_HOME_RESOURCE_ID, 'legacy://document-viewer')
})

test('resolveIntentRoute 单一工作区：workspace 模式所有 intent 恒映射 /main/codeHub（边界6b）', () => {
  const doc = { requestId: 'r1', type: 'open-document', resourceId: 'D:/repo/a.md' }

  // workspace 未提供（legacy 调用方）：历史映射不变
  assert.deepEqual(resolveIntentRoute(doc), { path: '/main/mdViewer' })
  assert.deepEqual(resolveIntentRoute({ requestId: 'r0', type: 'focus-chat' }), { path: '/main/chat' })

  // workspace 模式：真实文档与"文档"入口占位同一语义——恒跳工作区，
  // 模块聚焦由 workbench adapter 经 store.open 完成，导航层不经手文件
  assert.deepEqual(resolveIntentRoute(doc, { workspace: true }), { path: '/main/codeHub' })
  const home = { requestId: 'r2', type: 'open-document', resourceId: LEGACY_DOCUMENT_HOME_RESOURCE_ID }
  assert.deepEqual(resolveIntentRoute(home, { workspace: true }), { path: '/main/codeHub' })

  // focus-chat 同样收敛到工作区（chat 模块 tab 聚焦由 adapter 完成）
  assert.deepEqual(
    resolveIntentRoute({ requestId: 'r3', type: 'focus-chat', chatTarget: { sessionId: 's1' } }, { workspace: true }),
    { path: '/main/codeHub' },
  )

  // focus-agent 保持 /main/codeHub + query 透传（两种模式一致）
  assert.deepEqual(
    resolveIntentRoute({ requestId: 'r4', type: 'focus-agent', agentTarget: { agent: 'codex', projectId: 'p1' } }, { workspace: true }),
    { path: '/main/codeHub', query: { agent: 'codex', projectId: 'p1' } },
  )

  // open-preview：浏览器预览模块只存在于 Workbench，恒映射工作区（P8）
  const preview = { requestId: 'r5', type: 'open-preview', url: 'http://localhost:5173' }
  assert.deepEqual(resolveIntentRoute(preview, { workspace: true }), { path: '/main/codeHub' })
  assert.deepEqual(resolveIntentRoute(preview), { path: '/main/codeHub' })
})
