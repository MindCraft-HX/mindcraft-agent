'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const {
  AntigravityAcpTransport,
  AntigravityTransportManager,
  buildAntigravityAcpEnv,
  publicTransportError,
} = require('../packages/agent/electron/antigravity/acpTransport')
const {
  ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL,
  antigravityBaseModelName,
  antigravityEndpointKind,
  filterSessionCapabilities,
  filterSessionUpdate,
  hiddenSessionModels,
} = require('../packages/agent/electron/antigravity/sessionModels')

function fakeSession() {
  return {
    sessionId: '11111111-1111-4111-8111-111111111111',
    models: { currentModelId: 'model-a-low', availableModels: [{ modelId: 'model-a-low', name: 'A low' }, { modelId: 'model-b-high', name: 'B high' }] },
    modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'accept-edits' }, { id: 'plan' }] },
    configOptions: [
      { id: 'model', currentValue: 'model-a', options: [{ value: 'model-a' }, { value: 'model-b' }] },
      { id: 'thought_level', currentValue: 'low', options: [{ value: 'low' }, { value: 'future-ultra' }] },
    ],
  }
}

function createFakeClient({ loadError = null, authMethods = [] } = {}) {
  class FakeClient extends EventEmitter {
    constructor() {
      super()
      this.connection = Object.assign(new EventEmitter(), {
        child: { stderr: new EventEmitter() },
        terminateCalls: 0,
        terminate() { this.terminateCalls += 1; return true },
      })
      this.permission = { cancelAll: () => 0 }
      this.state = fakeSession()
      this.calls = []
      this.loadError = loadError
    }
    async initialize() { this.calls.push(['initialize']); return { protocolVersion: 1, agentInfo: { version: '1.5.31' }, agentCapabilities: { promptCapabilities: { image: true } }, authMethods } }
    async authenticate(params) { this.calls.push(['authenticate', params]); return {} }
    async newSession(params) { this.calls.push(['new', params]); return this.state }
    async loadSession(params) {
      this.calls.push(['load', params])
      if (this.loadError) throw this.loadError
      this.emit('sessionUpdate', { sessionId: params.sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'history' } }, replay: true, phase: 'replay' })
      return this.state
    }
    getSessionState() { return this.state }
    async setMode(params) { this.calls.push(['mode', params]); return {} }
    async setModel(params) { this.calls.push(['model', params]); return {} }
    async setConfigOption(params) { this.calls.push(['config', params]); return { configOptions: this.state.configOptions } }
    async prompt(params, options) {
      this.calls.push(['prompt', params])
      return new Promise((resolve, reject) => {
        this.promptResolve = resolve
        options.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'ACP_ABORTED' })), { once: true })
      })
    }
    async cancelSession(sessionId) {
      this.calls.push(['cancel', sessionId])
      this.promptResolve?.({ stopReason: 'cancelled' })
    }
    async listSessions() { return { sessions: [{ sessionId: 'a', cwd: '/D:/workspace/a' }, { sessionId: 'b', cwd: '/D:/workspace/b' }] } }
    async close() { this.calls.push(['close']); this.connection.emit('close', {}) }
  }
  return new FakeClient()
}

function transportWith(client, options = {}) {
  return new AntigravityAcpTransport({
    executablePath: '/agy', runtime: { apiKey: 'secret', baseUrl: 'https://proxy.invalid/antigravity' },
    clientFactory: () => client,
    ...options,
  })
}

test('transport: no ACP process is constructed before readiness; env is injected without logging secrets', async () => {
  let constructions = 0
  const transport = new AntigravityAcpTransport({
    executablePath: '/agy', runtime: { apiKey: 'never-print', baseUrl: 'https://proxy/antigravity' },
    clientFactory: () => { constructions += 1; return createFakeClient() },
  })
  await assert.rejects(transport.start({ cwd: '/workspace', readiness: { ready: false, reason: 'endpoint_unavailable' } }), error => error.code === 'AGY_NOT_READY')
  assert.equal(constructions, 0)
  const env = buildAntigravityAcpEnv({ apiKey: 'never-print', baseUrl: 'https://proxy/antigravity/v1beta' }, { PATH: '/bin' })
  assert.equal(env.GEMINI_API_KEY, 'never-print')
  assert.equal(env.GOOGLE_GEMINI_BASE_URL, 'https://proxy/antigravity')
  assert.equal(env.NO_PROXY, '127.0.0.1,localhost')
})

test('transport: account env removes inherited Gemini credentials case-insensitively', () => {
  const env = buildAntigravityAcpEnv({ authMode: 'account', apiKey: '', baseUrl: '' }, {
    gemini_api_key: 'lowercase-secret', Google_Gemini_Base_Url: 'https://inherited.invalid', PATH: '/bin',
  })
  for (const key of Object.keys(env)) assert.doesNotMatch(key, /^(gemini_api_key|google_gemini_base_url)$/i)
  assert.equal(env.PATH, '/bin')
})

test('transport: proxy environment changes invalidate the cached transport fingerprint', () => {
  const base = { authMode: 'apiKey', apiKey: 'secret', baseUrl: 'https://proxy.invalid' }
  const direct = new AntigravityAcpTransport({ executablePath: '/agy', runtime: { ...base, noProxy: true }, clientFactory: () => createFakeClient() })
  const proxied = new AntigravityAcpTransport({ executablePath: '/agy', runtime: { ...base, noProxy: false }, clientFactory: () => createFakeClient() })
  assert.notEqual(direct.fingerprint, proxied.fingerprint)
})

test('transport: fresh API-key sessions explicitly authenticate without borrowing account OAuth', async () => {
  const authMethods = [
    { id: 'oauth-personal', name: 'Continue with Google' },
    { id: 'gemini-api-key', name: 'Gemini API key' },
  ]
  const apiClient = createFakeClient({ authMethods })
  const apiTransport = transportWith(apiClient, {
    runtime: { authMode: 'apiKey', apiKey: 'secret', baseUrl: 'https://proxy.invalid/antigravity' },
  })
  await apiTransport.start({ cwd: '/workspace', readiness: { ready: true } })
  assert.deepEqual(apiClient.calls.slice(0, 3).map(call => call[0]), ['initialize', 'authenticate', 'new'])
  assert.deepEqual(apiClient.calls[1][1], { methodId: 'gemini-api-key' })

  const accountClient = createFakeClient({ authMethods })
  const accountTransport = transportWith(accountClient, {
    runtime: { authMode: 'account', apiKey: '', baseUrl: '' },
  })
  await accountTransport.start({ cwd: '/workspace', readiness: { ready: true } })
  assert.equal(accountClient.calls.some(call => call[0] === 'authenticate'), false)
})

test('transport: OAuth stderr immediately terminates the process tree and blocks retry', async () => {
  const client = createFakeClient()
  const manager = new AntigravityTransportManager()
  const transport = manager.acquire('chat', {
    executablePath: '/agy', runtime: { apiKey: 'secret', baseUrl: 'https://proxy' }, clientFactory: () => client,
  })
  const connecting = transport.start({ cwd: '/workspace', readiness: { ready: true } })
  client.connection.child.stderr.emit('data', 'Please visit the URL to authenticate')
  await assert.rejects(connecting, error => error.code === 'AGY_OAUTH_REQUIRED')
  assert.equal(client.connection.terminateCalls, 1)
  assert.equal(transport.oauthTriggered, true)
  assert.throws(() => manager.acquire('chat', {
    executablePath: '/agy', runtime: { apiKey: 'secret', baseUrl: 'https://proxy' }, clientFactory: () => createFakeClient(),
  }), error => error.code === 'AGY_OAUTH_REQUIRED')
  assert.equal(publicTransportError(new Error('secret'), { apiKey: 'secret' }).message, '***')
})

test('transport: -32002 fails closed by default and only falls back when explicitly requested', async () => {
  const missing = Object.assign(new Error('Session not found'), { code: -32002 })
  const strictClient = createFakeClient({ loadError: missing })
  const strict = transportWith(strictClient)
  await strict.connect({ ready: true })
  await assert.rejects(strict.start({ cwd: '/workspace', cliSessionId: 'missing', readiness: { ready: true } }), error => error.code === -32002)
  assert.equal(strictClient.calls.filter(call => call[0] === 'new').length, 0)

  const fallbackClient = createFakeClient({ loadError: missing })
  const fallback = transportWith(fallbackClient)
  let notice = null
  fallback.on('resumeFallback', event => { notice = event })
  const result = await fallback.start({ cwd: '/workspace', cliSessionId: 'missing', resumeFallback: 'new', readiness: { ready: true } })
  assert.equal(result.fellBack, true)
  assert.equal(fallbackClient.calls.filter(call => call[0] === 'new').length, 1)
  assert.equal(notice.reason, 'session_not_found')
})

test('transport: load replay subscription is active and models/effort are runtime-driven', async () => {
  const client = createFakeClient()
  const transport = transportWith(client)
  const replayEvents = []
  transport.on('sessionUpdate', event => replayEvents.push(event))
  await transport.start({ cwd: '/workspace', cliSessionId: 'existing', readiness: { ready: true } })
  assert.equal(replayEvents[0].replay, true)
  await transport.applySelections({ model: 'model-b', runMode: 'plan', thoughtLevel: 'future-ultra' })
  assert.ok(client.calls.some(call => call[0] === 'config' && call[1].configId === 'model' && call[1].value === 'model-b'))
  assert.equal(client.calls.some(call => call[0] === 'model'), false, 'configOptions.model owns selection even when legacy availableModels exists')
  await assert.rejects(
    transport.applySelections({ model: 'model-b-high' }),
    error => error.code === 'AGY_INVALID_SELECTION',
    'a stale full legacy id must not bypass the config-option model contract',
  )
  assert.equal(client.calls.some(call => call[0] === 'model'), false)
  assert.ok(client.calls.some(call => call[0] === 'mode' && call[1].modeId === 'plan'))
  assert.ok(client.calls.some(call => call[0] === 'config' && call[1].configId === 'thought_level' && call[1].value === 'future-ultra'))
  await assert.rejects(transport.applySelections({ thoughtLevel: 'hardcoded-max' }), error => error.code === 'AGY_INVALID_SELECTION')
})

test('transport: a chat turn tolerates selections the session does not offer and reports what was kept', async () => {
  const client = createFakeClient()
  const transport = transportWith(client)
  await transport.start({ cwd: '/workspace', readiness: { ready: true } })
  const result = await transport.applySelections(
    { model: 'gemini-removed', thoughtLevel: 'future-ultra', runMode: 'auto' },
    { tolerant: true },
  )
  assert.deepEqual(result.ignored, [
    { field: 'model', requested: 'gemini-removed', used: 'model-a' },
  ])
  assert.ok(client.calls.some(call => call[0] === 'config' && call[1].configId === 'thought_level' && call[1].value === 'future-ultra'), 'offered items are still applied')
  assert.deepEqual(client.calls.filter(call => call[0] === 'mode').map(call => call[1].modeId), ['accept-edits'], 'host auto maps to native accept-edits instead of being rejected or sent verbatim')
  assert.equal(client.calls.some(call => call[0] === 'config' && call[1].configId === 'model'), false, 'an unoffered model is not sent')
  assert.equal(client.calls.some(call => call[0] === 'model'), false, 'the legacy setModel path is not used as a workaround')
  assert.equal(result.configOptions.find(option => option.id === 'model').currentValue, 'model-a', 'the session keeps its own current value')
  await assert.rejects(transport.applySelections({ model: 'gemini-removed' }), error => error.code === 'AGY_INVALID_SELECTION', 'the default stays strict')
  const applied = await transport.applySelections({ model: 'model-b' })
  assert.deepEqual(applied.ignored, [])
})

/** CLI 1.5.31 API Key 模式下 session/new 的型号部分（AGY 默认型号查证报告 §1.1）：8 个基名、25 个“基名-档位”。 */
function geminiSession() {
  const entries = (base, levels) => levels.map(level => ({ modelId: `${base}-${level}` }))
  const models = ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-argon', 'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.1-pro']
  return {
    sessionId: '33333333-3333-4333-8333-333333333333',
    models: {
      currentModelId: 'gemini-3.1-pro-low',
      availableModels: [
        ...entries('gemini-4-neon', ['high', 'xhigh', 'medium', 'low']), ...entries('gemini-4-carbon', ['high', 'medium', 'low']),
        ...entries('gemini-4-hydrogen', ['high', 'xhigh', 'medium', 'low']), ...entries('gemini-4-argon', ['high', 'medium', 'low']),
        ...entries('gemini-3.8-flash', ['high', 'medium', 'low']), ...entries('gemini-3.7-flash', ['high', 'medium', 'low']),
        ...entries('gemini-3.6-flash', ['high', 'medium', 'low']), ...entries('gemini-3.1-pro', ['high', 'low']),
      ],
    },
    modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] },
    configOptions: [
      { id: 'model', currentValue: 'gemini-3.1-pro', options: models.map(value => ({ value, name: value })) },
      { id: 'thought_level', currentValue: 'low', options: [{ value: 'low' }, { value: 'high' }] },
    ],
  }
}

const offeredModels = capabilities => capabilities.configOptions.find(option => option.id === 'model').options.map(option => option.value)

test('transport: without a chosen thought level a default is sent only when the new model offers it; a chosen level always wins', async () => {
  const callsOf = (client, configId) => client.calls.filter(call => call[0] === 'config' && call[1].configId === configId).map(call => call[1].value)
  // 没给默认值：行为与原来一样，不动档位
  const plain = createFakeClient()
  const plainTransport = transportWith(plain)
  await plainTransport.start({ cwd: '/workspace', readiness: { ready: true } })
  assert.deepEqual((await plainTransport.applySelections({ model: 'model-b' }, { tolerant: true })).ignored, [])
  assert.deepEqual(callsOf(plain, 'thought_level'), [])

  // 给了默认值、会话提供：换型号之后下发（新会话 CLI 默认 gemini-3.1-pro · low，只换型号会停在 low）
  const defaulted = createFakeClient()
  const defaultedTransport = transportWith(defaulted)
  await defaultedTransport.start({ cwd: '/workspace', readiness: { ready: true } })
  const result = await defaultedTransport.applySelections({ model: 'model-b', defaultThoughtLevel: 'low' }, { tolerant: true })
  assert.deepEqual(callsOf(defaulted, 'model'), ['model-b'])
  assert.deepEqual(callsOf(defaulted, 'thought_level'), ['low'])
  assert.deepEqual(result.ignored, [])
  assert.deepEqual(defaulted.calls.filter(call => call[0] === 'config').map(call => call[1].configId), ['model', 'thought_level'], 'the model is set first, the level is validated against the new model')

  // 给了默认值、新型号不提供：不下发，也不进 ignored（不是用户的选择，不出“未生效”提示）
  const unoffered = createFakeClient()
  const unofferedTransport = transportWith(unoffered)
  await unofferedTransport.start({ cwd: '/workspace', readiness: { ready: true } })
  const skipped = await unofferedTransport.applySelections({ model: 'model-a', defaultThoughtLevel: 'hardcoded-max' }, { tolerant: true })
  assert.deepEqual(callsOf(unoffered, 'thought_level'), [])
  assert.deepEqual(skipped.ignored, [])
  // 严格模式也不会因为这个默认值而失败
  const strict = await unofferedTransport.applySelections({ model: 'model-a', defaultThoughtLevel: 'hardcoded-max' })
  assert.deepEqual(callsOf(unoffered, 'thought_level'), [])
  assert.deepEqual(strict.ignored, [])

  // 用户自己选过：用用户的，默认值不参与
  const chosen = createFakeClient()
  const chosenTransport = transportWith(chosen)
  await chosenTransport.start({ cwd: '/workspace', readiness: { ready: true } })
  await chosenTransport.applySelections({ model: 'model-b', thoughtLevel: 'future-ultra', defaultThoughtLevel: 'low' }, { tolerant: true })
  assert.deepEqual(callsOf(chosen, 'thought_level'), ['future-ultra'])
})

test('transport: the model list handed to the renderer is filtered by the channel endpoint; stored values are still applied', async () => {
  // MindCraft 反代：argon / 3.7-flash / 3.6-flash 请求 400，CLI 却当成普通助手消息返回——只从清单里隐藏
  const relay = createFakeClient()
  relay.state = geminiSession()
  const relayTransport = transportWith(relay, { runtime: { authMode: 'apiKey', apiKey: 'secret', baseUrl: 'https://api.mindcraft.com.cn/antigravity' } })
  const updates = []
  relayTransport.on('sessionUpdate', event => updates.push(event))
  await relayTransport.start({ cwd: '/workspace', readiness: { ready: true } })
  assert.deepEqual(offeredModels(relayTransport.getCapabilities()), ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.1-pro'])
  assert.equal(relayTransport.getCapabilities().models.availableModels.length, 16)
  // 会话推上来的配置选项同样过滤后才离开 transport
  relay.emit('sessionUpdate', { sessionId: relay.state.sessionId, update: { sessionUpdate: 'config_options_update', configOptions: geminiSession().configOptions } })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(offeredModels({ configOptions: updates.at(-1).update.configOptions }), ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.1-pro'])
  // 已经在用被隐藏型号的旧渠道：存的值照旧下发（CLI 认这些名字），只是清单里不列
  const kept = await relayTransport.applySelections({ model: 'gemini-4-argon' })
  assert.ok(relay.calls.some(call => call[0] === 'config' && call[1].configId === 'model' && call[1].value === 'gemini-4-argon'))
  assert.deepEqual(offeredModels(kept).includes('gemini-4-argon'), false)
  // 会话报告的当前值（哪怕是清单里不列的型号）原样带出去，不被过滤改写
  relay.state.configOptions[0].currentValue = 'gemini-4-argon'
  assert.equal(relayTransport.getCapabilities().configOptions.find(option => option.id === 'model').currentValue, 'gemini-4-argon')

  // Gemini 官方（含基址留空）：只不列 argon
  for (const baseUrl of ['', 'https://generativelanguage.googleapis.com']) {
    const official = createFakeClient()
    official.state = geminiSession()
    const officialTransport = transportWith(official, { runtime: { authMode: 'apiKey', apiKey: 'secret', baseUrl } })
    await officialTransport.start({ cwd: '/workspace', readiness: { ready: true } })
    assert.deepEqual(offeredModels(officialTransport.getCapabilities()), ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.1-pro'], String(baseUrl))
    assert.equal(officialTransport.getCapabilities().models.availableModels.length, 22)
  }

  // 其他自定义端点：不过滤
  const custom = createFakeClient()
  custom.state = geminiSession()
  const customTransport = transportWith(custom, { runtime: { authMode: 'apiKey', apiKey: 'secret', baseUrl: 'http://127.0.0.1:9000/antigravity' } })
  await customTransport.start({ cwd: '/workspace', readiness: { ready: true } })
  assert.equal(offeredModels(customTransport.getCapabilities()).length, 8)
  assert.equal(customTransport.getCapabilities().models.availableModels.length, 25)
})

test('transport: native modes pass verbatim and host auto maps to accept-edits without ACP auto', async () => {
  const client = createFakeClient()
  const transport = transportWith(client)
  await transport.start({ cwd: '/workspace', readiness: { ready: true } })
  for (const modeId of ['default', 'accept-edits', 'plan', 'auto']) {
    await transport.applySelections({ runMode: modeId })
  }
  assert.deepEqual(
    client.calls.filter(call => call[0] === 'mode').map(call => call[1].modeId),
    ['default', 'accept-edits', 'plan', 'accept-edits'],
  )
  assert.equal(client.calls.some(call => call[0] === 'mode' && call[1].modeId === 'auto'), false, 'ACP never receives host auto')
})

test('transport: startup watchdog settings reach the shared client and turn idle watchdog kills the tree', async () => {
  const client = createFakeClient()
  let receivedOptions
  const transport = new AntigravityAcpTransport({
    executablePath: '/agy', runtime: {},
    startupTimeoutMs: 2345,
    turnIdleTimeoutMs: 10,
    clientFactory: options => { receivedOptions = options; return client },
  })
  await transport.start({ cwd: '/workspace', readiness: { ready: true } })
  assert.equal(receivedOptions.startupTimeoutMs, 2345)
  const keepAlive = setTimeout(() => {}, 100) // 假进程没有真实句柄；防止 unref 看门狗成为唯一计时器。
  await assert.rejects(transport.prompt([{ type: 'text', text: 'wait' }]), error => error.code === 'ACP_ABORTED')
  clearTimeout(keepAlive)
  assert.equal(transport.idleTimedOut, true)
  assert.equal(client.connection.terminateCalls, 1)
  assert.equal(publicTransportError(new Error('aborted'), { idleTimedOut: true }).code, 'AGY_TURN_IDLE_TIMEOUT')
})

test('transport: AGY default idle is 10 minutes; ACP activity resets it and permission waits pause it', async t => {
  const { DEFAULT_TURN_IDLE_TIMEOUT_MS } = require('../packages/agent/electron/shared/turnIdleTimeout')
  assert.equal(DEFAULT_TURN_IDLE_TIMEOUT_MS, 10 * 60 * 1000)
  const defaultTransport = transportWith(createFakeClient())
  assert.equal(defaultTransport.turnIdleTimeoutMs, DEFAULT_TURN_IDLE_TIMEOUT_MS)

  t.mock.timers.enable({ apis: ['setTimeout'] })
  const client = createFakeClient()
  let clientOptions = null
  const permissionRequests = []
  const transport = new AntigravityAcpTransport({
    executablePath: '/agy', runtime: {}, turnIdleTimeoutMs: 100,
    onPermissionRequest(request) { permissionRequests.push(request) },
    clientFactory(options) { clientOptions = options; return client },
  })
  await transport.start({ cwd: '/workspace', readiness: { ready: true } })
  const prompting = transport.prompt([{ type: 'text', text: 'long interactive turn' }])
  const settled = prompting.then(value => ({ value }), error => ({ error }))
  const emit = update => client.emit('sessionUpdate', { sessionId: transport.sessionId, update, phase: 'live' })

  t.mock.timers.tick(90)
  emit({ sessionUpdate: 'agent_thought_chunk', messageId: 'thought-1', content: { type: 'text', text: 'thinking' } })
  t.mock.timers.tick(90)
  emit({ sessionUpdate: 'tool_call', toolCallId: 'mcp-1', name: 'call_mcp_tool', status: 'in_progress' })
  t.mock.timers.tick(90)
  emit({ sessionUpdate: 'tool_call', toolCallId: 'child-1', name: 'send_message', status: 'in_progress', rawInput: { Recipient: 'child' } })
  t.mock.timers.tick(90)
  assert.equal(transport.idleTimedOut, false, 'thought, MCP and native child activity each restart the full idle window')

  const request = {
    id: 'permission-1', sessionId: transport.sessionId,
    toolCall: { toolCallId: 'mcp-1', name: 'call_mcp_tool', rawInput: { ServerName: 'mindcraft-orchestrator', ToolName: 'orchestrate_list_sessions' } },
    options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
    respond() { return true },
    cancel() { return true },
  }
  clientOptions.onPermissionRequest(request)
  assert.equal(permissionRequests.length, 1)
  assert.equal(transport.pendingPermissionRequests.size, 1)
  t.mock.timers.tick(1000)
  assert.equal(transport.idleTimedOut, false, 'waiting for a permission decision is not a dead process')
  assert.equal(client.connection.terminateCalls, 0)

  request.respond('allow')
  assert.equal(transport.pendingPermissionRequests.size, 0)
  t.mock.timers.tick(90)
  emit({ sessionUpdate: 'usage_update', used: 10, size: 100 })
  t.mock.timers.tick(90)
  assert.equal(transport.idleTimedOut, false, 'permission settlement and subsequent activity re-arm the watchdog')
  t.mock.timers.tick(10)
  const result = await settled
  assert.equal(result.error?.code, 'ACP_ABORTED')
  assert.equal(transport.idleTimedOut, true, 'a genuinely silent process is still killed after the full idle window')
  assert.equal(client.connection.terminateCalls, 1)
})

test('transport: connection close emits transportClose and evicts the manager entry', async () => {
  const client = createFakeClient()
  const manager = new AntigravityTransportManager()
  const transport = manager.acquire('chat-close', {
    executablePath: '/agy', runtime: {}, clientFactory: () => client,
  })
  await transport.start({ cwd: '/workspace', readiness: { ready: true } })
  let closeEvent = null
  transport.once('transportClose', event => { closeEvent = event })
  client.connection.emit('close', { code: 1 })
  assert.deepEqual(closeEvent, { code: 1 })
  assert.equal(manager.get('chat-close'), null)
})

test('transport: cancel returns cancelled and close/list paths are bounded by shared client', async () => {
  const client = createFakeClient()
  const transport = transportWith(client)
  await transport.start({ cwd: '/workspace', readiness: { ready: true } })
  const prompting = transport.prompt([{ type: 'text', text: 'cancel me' }])
  await new Promise(resolve => setImmediate(resolve))
  await transport.cancelSession()
  assert.equal((await prompting).stopReason, 'cancelled')
  const listed = await transport.listSessions('D:\\workspace\\a')
  assert.deepEqual(listed.map(row => row.sessionId), ['a'])
  await transport.close()
  assert.ok(client.calls.some(call => call[0] === 'close'))
})

// ---------------------------------------------------------------------------
// 会话型号清单按端点过滤、默认档位（antigravity/sessionModels.js）
// ---------------------------------------------------------------------------

const GEMINI4 = ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-argon', 'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.1-pro']

/** CLI 1.5.31 在 API Key 模式下 session/new 的形状（AGY 默认型号查证报告 §1.1）。 */
function sessionCapabilities() {
  const entries = (base, levels) => levels.map(level => ({ modelId: `${base}-${level}` }))
  return {
    sessionId: 'session-1',
    models: {
      currentModelId: 'gemini-3.1-pro-low',
      availableModels: [
        ...entries('gemini-4-neon', ['high', 'xhigh', 'medium', 'low']),
        ...entries('gemini-4-carbon', ['high', 'medium', 'low']),
        ...entries('gemini-4-hydrogen', ['high', 'xhigh', 'medium', 'low']),
        ...entries('gemini-4-argon', ['high', 'medium', 'low']),
        ...entries('gemini-3.8-flash', ['high', 'medium', 'low']),
        ...entries('gemini-3.7-flash', ['high', 'medium', 'low']),
        ...entries('gemini-3.6-flash', ['high', 'medium', 'low']),
        ...entries('gemini-3.1-pro', ['high', 'low']),
      ],
    },
    modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }] },
    configOptions: [
      { id: 'model', currentValue: 'gemini-3.1-pro', options: GEMINI4.map(value => ({ value, name: value })) },
      { id: 'thought_level', currentValue: 'low', options: [{ value: 'low' }, { value: 'high' }] },
      { id: 'mode', currentValue: 'default', options: [{ id: 'default' }, { id: 'plan' }] },
    ],
  }
}

const modelValues = capabilities => capabilities.configOptions.find(option => option.id === 'model').options.map(option => option.value)
const availableIds = capabilities => capabilities.models.availableModels.map(item => item.modelId)

test('session models: the endpoint kind follows the channel base URL (relay / official / custom)', () => {
  for (const url of ['https://api.mindcraft.com.cn/antigravity', 'https://api.mindcraft.com.cn/antigravity/', 'https://api.mindcraft.com.cn/antigravity/v1beta', ' https://API.MINDCRAFT.COM.CN/antigravity ']) {
    assert.equal(antigravityEndpointKind(url), 'relay', url)
  }
  // 基址留空 = Google 官方端点（表单说明：“只填 Google API Key 时可留空”）
  for (const url of ['', '   ', null, undefined, 'https://generativelanguage.googleapis.com', 'https://generativelanguage.googleapis.com/v1beta']) {
    assert.equal(antigravityEndpointKind(url), 'official', String(url))
  }
  // 其他自定义端点不过滤：本机转发层、别的网关、同一个域名下的别的路径、解析不了的文本
  for (const url of ['http://127.0.0.1:9000/antigravity', 'https://gateway.example/antigravity', 'https://api.mindcraft.com.cn/other', 'https://api.mindcraft.com.cn', 'ftp://api.mindcraft.com.cn/antigravity', 'not a url']) {
    assert.equal(antigravityEndpointKind(url), 'custom', url)
  }
})

test('session models: the relay hides argon / 3.7-flash / 3.6-flash, the official endpoint hides argon only, custom endpoints hide nothing', () => {
  assert.deepEqual(hiddenSessionModels('https://api.mindcraft.com.cn/antigravity'), ['gemini-4-argon', 'gemini-3.7-flash', 'gemini-3.6-flash'])
  assert.deepEqual(hiddenSessionModels(''), ['gemini-4-argon'])
  assert.deepEqual(hiddenSessionModels('https://generativelanguage.googleapis.com'), ['gemini-4-argon'])
  assert.deepEqual(hiddenSessionModels('http://127.0.0.1:9000/antigravity'), [])
  // 默认档位：五个可用型号都有 high
  assert.equal(ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL, 'high')
})

test('session models: filtering removes the models from both lists of the capabilities and leaves every stored value alone', () => {
  const relay = filterSessionCapabilities(sessionCapabilities(), 'https://api.mindcraft.com.cn/antigravity')
  assert.deepEqual(modelValues(relay), ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.1-pro'])
  assert.equal(availableIds(relay).some(id => /argon|3\.7-flash|3\.6-flash/.test(id)), false)
  assert.equal(availableIds(relay).length, 16, '25 个“基名-档位”去掉三族的 9 个')
  // 存着的值不动：当前型号、当前档位、其它选项原样
  assert.equal(relay.configOptions.find(option => option.id === 'model').currentValue, 'gemini-3.1-pro')
  assert.equal(relay.models.currentModelId, 'gemini-3.1-pro-low')
  assert.deepEqual(relay.configOptions.find(option => option.id === 'thought_level'), { id: 'thought_level', currentValue: 'low', options: [{ value: 'low' }, { value: 'high' }] })
  assert.deepEqual(relay.configOptions.find(option => option.id === 'mode').options.map(option => option.id), ['default', 'plan'])

  const official = filterSessionCapabilities(sessionCapabilities(), '')
  assert.deepEqual(modelValues(official), GEMINI4.filter(id => id !== 'gemini-4-argon'))
  assert.equal(availableIds(official).length, 22)

  const custom = filterSessionCapabilities(sessionCapabilities(), 'http://127.0.0.1:9000/antigravity')
  assert.deepEqual(modelValues(custom), GEMINI4)
  assert.equal(availableIds(custom).length, 25)

  // 会话当前正用着被隐藏的型号：清单里不列，当前值照旧带出去（旧渠道存的值不动）
  const usingArgon = sessionCapabilities()
  usingArgon.configOptions[0].currentValue = 'gemini-4-argon'
  usingArgon.models.currentModelId = 'gemini-4-argon-high'
  const relayCurrent = filterSessionCapabilities(usingArgon, 'https://api.mindcraft.com.cn/antigravity')
  assert.equal(modelValues(relayCurrent).includes('gemini-4-argon'), false)
  assert.equal(relayCurrent.configOptions[0].currentValue, 'gemini-4-argon')
  assert.equal(relayCurrent.models.currentModelId, 'gemini-4-argon-high')
})

test('session models: filtering tolerates other capability shapes and returns the same object when there is nothing to hide', () => {
  const original = sessionCapabilities()
  assert.equal(filterSessionCapabilities(original, 'http://127.0.0.1:9000/antigravity'), original, 'nothing hidden: the same object')
  assert.equal(filterSessionCapabilities(null, ''), null)
  assert.deepEqual(filterSessionCapabilities({}, ''), {})
  // 只返回 availableModels 的旧形态运行时：也按基名过滤
  const legacy = { models: { currentModelId: 'gemini-4-argon-high', availableModels: [{ modelId: 'gemini-4-argon-high' }, { modelId: 'gemini-4-carbon-low' }] } }
  assert.deepEqual(filterSessionCapabilities(legacy, '').models.availableModels, [{ modelId: 'gemini-4-carbon-low' }])
  // 清单里的条目是基名：带后缀的 id 不在隐藏之列
  assert.deepEqual(filterSessionCapabilities({ configOptions: [{ id: 'model', options: [{ value: 'gemini-4-argon-high' }] }] }, '').configOptions[0].options, [{ value: 'gemini-4-argon-high' }])
})

test('session models: base name strips an effort suffix, preferring the levels the session itself reports', () => {
  assert.equal(antigravityBaseModelName('gemini-4-carbon-high', ['low', 'high']), 'gemini-4-carbon')
  assert.equal(antigravityBaseModelName('gemini-4-carbon-xhigh', ['low', 'high']), 'gemini-4-carbon', 'falls back to the built-in level words')
  assert.equal(antigravityBaseModelName('gemini-4-carbon', ['low', 'high']), 'gemini-4-carbon')
  assert.equal(antigravityBaseModelName('gemini-3.1-pro-preview', ['low', 'high']), 'gemini-3.1-pro-preview')
  assert.equal(antigravityBaseModelName('', []), '')
})

test('session models: config_options updates pushed by the session are filtered before they leave the transport', () => {
  const configOptions = sessionCapabilities().configOptions
  const update = { sessionId: 'session-1', update: { sessionUpdate: 'config_options_update', configOptions } }
  const relay = filterSessionUpdate(update, 'https://api.mindcraft.com.cn/antigravity')
  assert.deepEqual(modelValues({ configOptions: relay.update.configOptions }), ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.1-pro'])
  assert.equal(update.update.configOptions[0].options.length, 8, 'the original event is not mutated')
  assert.equal(filterSessionUpdate(update, 'http://127.0.0.1:9000/antigravity'), update, 'nothing hidden: the same event')
  const chunk = { sessionId: 'session-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } } }
  assert.equal(filterSessionUpdate(chunk, ''), chunk)
  assert.equal(filterSessionUpdate(null, ''), null)
})

// ---------------------------------------------------------------------------
// Claude 5.5 反代回环透明映射（claudeRelayProxy.js + acpTransport.js + sessionModels.js）
// ---------------------------------------------------------------------------

test('claude relay proxy: rewrites only carrier models/gemini-4-carbon, leaves gemini-3.1-flash-lite & /v1beta/models untouched, streams SSE without buffering, and closes cleanly with zero secret reflection', async () => {
  const http = require('node:http')
  const { startClaudeRelayProxy } = require('../packages/agent/electron/antigravity/claudeRelayProxy')

  const seenAtUpstream = []
  const upstream = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    seenAtUpstream.push({
      method: req.method,
      url: req.url,
      hasApiKey: Boolean(req.headers['x-goog-api-key']),
      body: Buffer.concat(chunks).toString('utf8'),
    })
    if (req.url.includes('/fail')) {
      res.destroy()
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
    res.write('data: {"candidates":[{"content":{"parts":[{"text":"O"}]}}]}\n\n')
    await new Promise(resolve => setTimeout(resolve, 15))
    res.write('data: {"candidates":[{"content":{"parts":[{"text":"K"}]},"finishReason":"STOP"}]}\n\n')
    res.end()
  })
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const upstreamPort = upstream.address().port
  const upstreamBase = `http://127.0.0.1:${upstreamPort}/antigravity`
  const observedMeta = []
  const proxy = await startClaudeRelayProxy({
    upstreamUrl: upstreamBase,
    onRequestMeta: meta => observedMeta.push(meta),
  })
  try {
    assert.equal(proxy.baseUrl, `http://127.0.0.1:${proxy.port}/antigravity`)
    proxy.setTargetModel('claude-sonnet-5-5-high')
    assert.equal(proxy.getTargetModel(), 'claude-sonnet-5-5-high')

    // 1) 载体模型 gemini-4-carbon 被精准改写为 claude-sonnet-5-5-high，且流式分块到达（非整包缓冲）
    const fakeSecret = 'fake-test-secret-never-echo'
    const streamRes = await fetch(`${proxy.baseUrl}/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': fakeSecret },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'OK' }] }], generationConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } } }),
    })
    assert.equal(streamRes.status, 200)
    const receivedFrames = []
    for await (const chunk of streamRes.body) {
      receivedFrames.push(Buffer.from(chunk).toString('utf8'))
    }
    assert.ok(receivedFrames.length >= 2, 'SSE chunks arrive progressively without full-response buffering')
    assert.match(receivedFrames.join(''), /"text":"O"[\s\S]*"text":"K"/)
    assert.equal(seenAtUpstream[0].url, '/antigravity/v1beta/models/claude-sonnet-5-5-high:streamGenerateContent?alt=sse')
    assert.equal(seenAtUpstream[0].hasApiKey, true)

    // 2) 首轮自动生成标题发出的 gemini-3.1-flash-lite 与 /v1beta/models 探测请求绝不被误改写！
    await fetch(`${proxy.baseUrl}/v1beta/models/gemini-3.1-flash-lite:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': fakeSecret },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'title' }] }] }),
    })
    await fetch(`${proxy.baseUrl}/v1beta/models?pageSize=100`, {
      method: 'GET',
      headers: { 'x-goog-api-key': fakeSecret },
    })
    assert.equal(seenAtUpstream[1].url, '/antigravity/v1beta/models/gemini-3.1-flash-lite:generateContent')
    assert.equal(seenAtUpstream[2].url, '/antigravity/v1beta/models?pageSize=100')

    // 3) 切回原生 gemini-4-carbon（清空 targetModel = ''）时，载体请求原样透传！
    proxy.setTargetModel('')
    await fetch(`${proxy.baseUrl}/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': fakeSecret },
      body: '{}',
    })
    assert.equal(seenAtUpstream[3].url, '/antigravity/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse')

    // 4) 上游异常断开时返回干净 502，零密钥/前缀/长度泄露
    const errRes = await fetch(`${proxy.baseUrl}/v1beta/models/gemini-4-carbon/fail?key=${fakeSecret}`, {
      method: 'POST',
      headers: { 'x-goog-api-key': fakeSecret },
      body: '{}',
    })
    const errText = await errRes.text()
    assert.equal(errRes.status, 502)
    assert.equal(errText.includes(fakeSecret), false)
    assert.equal(JSON.stringify(observedMeta).includes(fakeSecret), false)
  } finally {
    await proxy.close()
    await new Promise(resolve => upstream.close(resolve))
  }
  assert.equal(proxy.closed, true)
  await assert.rejects(fetch(`${proxy.baseUrl}/v1beta/models`), 'proxy server is closed cleanly')
})

test('transport + sessionModels: bridged Claude maps to carrier gemini-4-carbon, clamps xhigh -> high, normalizes legacy suffix, prevents carrier currentValue pollution, and normalizes relay probe catalog', async () => {
  const {
    normalizeAntigravityEndpointModels,
  } = require('../packages/agent/electron/antigravity/sessionModels')

  // 1) 反代 /v1beta/models 探测把 6 个带后缀变体归并为两个干净基名选项
  const normalizedCatalog = normalizeAntigravityEndpointModels([
    { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
    { id: 'claude-sonnet-5-5-low', name: '' },
    { id: 'claude-sonnet-5-5-medium', name: '' },
    { id: 'claude-sonnet-5-5-high', name: '' },
    { id: 'claude-opus-5-5-high', name: '' },
    { id: 'claude-opus-5-5-medium', name: '' },
    { id: 'claude-opus-5-5-low', name: '' },
  ], 'https://api.mindcraft.com.cn/antigravity')
  assert.deepEqual(normalizedCatalog, [
    { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
    { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
    { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
  ])

  // 2) Transport 在 relay 模式下注入本地回环桥 GOOGLE_GEMINI_BASE_URL，映射载体并防止 gemini-4-carbon 回写污染
  const client = createFakeClient()
  client.state = geminiSession()
  client.state.configOptions[1].options = [{ value: 'low' }, { value: 'medium' }, { value: 'high' }]
  client.setConfigOption = async (params) => {
    client.calls.push(['config', params])
    const opt = client.state.configOptions.find(item => item.id === params.configId)
    if (opt) opt.currentValue = params.value
    return { configOptions: client.state.configOptions }
  }
  let spawnedEnv = null
  const transport = new AntigravityAcpTransport({
    executablePath: '/agy',
    runtime: { authMode: 'apiKey', apiKey: 'test-secret', baseUrl: 'https://api.mindcraft.com.cn/antigravity' },
    clientFactory: (opts) => { spawnedEnv = opts.env; return client },
  })
  const updates = []
  transport.on('sessionUpdate', ev => updates.push(ev))
  try {
    await transport.start({ cwd: '/workspace', readiness: { ready: true } })
    assert.match(spawnedEnv.GOOGLE_GEMINI_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+\/antigravity$/)
    assert.ok(spawnedEnv.NO_PROXY.includes('127.0.0.1'))
    assert.deepEqual(
      transport.getCapabilities().bridgedClaudeModels.map(item => [item.id, item.name]),
      [['claude-sonnet-5-5', 'Claude Sonnet 5.5'], ['claude-opus-5-5', 'Claude Opus 5.5']],
    )

    // 选 claude-sonnet-5-5 + xhigh：自动夹紧到 high，向 CLI 下发 gemini-4-carbon + high，回环桥目标为 claude-sonnet-5-5-high
    const applied = await transport.applySelections({ model: 'claude-sonnet-5-5', thoughtLevel: 'xhigh' })
    assert.deepEqual(applied.ignored, [])
    assert.equal(transport.claudeRelayProxy.getTargetModel(), 'claude-sonnet-5-5-high')
    assert.equal(client.state.configOptions[0].currentValue, 'gemini-4-carbon', 'CLI 底层收到载体 gemini-4-carbon')
    assert.equal(applied.configOptions.find(o => o.id === 'model').currentValue, 'claude-sonnet-5-5', '对外能力屏蔽载体名，保持真实 claude-sonnet-5-5')
    assert.equal(applied.configOptions.find(o => o.id === 'thought_level').currentValue, 'high')

    // CLI 异步推送 config_options_update（currentValue = gemini-4-carbon）时，transport 出口仍保持 claude-sonnet-5-5
    client.emit('sessionUpdate', {
      sessionId: client.state.sessionId,
      update: { sessionUpdate: 'config_options_update', configOptions: structuredClone(client.state.configOptions) },
    })
    assert.equal(updates.at(-1).update.configOptions.find(o => o.id === 'model').currentValue, 'claude-sonnet-5-5')

    // 旧配置兼容：直接下发 claude-opus-5-5-medium 自动拆出基名 claude-opus-5-5 + 档位 medium
    const legacyApplied = await transport.applySelections({ model: 'claude-opus-5-5-medium' })
    assert.equal(transport.claudeRelayProxy.getTargetModel(), 'claude-opus-5-5-medium')
    assert.equal(legacyApplied.configOptions.find(o => o.id === 'model').currentValue, 'claude-opus-5-5')
    assert.equal(legacyApplied.configOptions.find(o => o.id === 'thought_level').currentValue, 'medium')

    // 会话运行中通过 setConfigOption 改档位到 low，联动更新回环桥目标
    await transport.setConfigOption('thought_level', 'low')
    assert.equal(transport.claudeRelayProxy.getTargetModel(), 'claude-opus-5-5-low')

    // 切回原生 gemini-4-carbon：立即清空回环桥 targetModel = ''
    const backToGemini = await transport.applySelections({ model: 'gemini-4-carbon', thoughtLevel: 'high' })
    assert.equal(transport.claudeRelayProxy.getTargetModel(), '')
    assert.equal(backToGemini.configOptions.find(o => o.id === 'model').currentValue, 'gemini-4-carbon')
  } finally {
    await transport.close()
  }
  assert.equal(transport.claudeRelayProxy, null)
})

test('codingplan_v1 unified gateway: recognized as relay, rewrites Gemini runtime/proxy upstream to /antigravity, and keeps stored provider url intact', async () => {
  const {
    normalizeAntigravityEndpointModels,
    resolveAntigravityGeminiBaseUrl,
  } = require('../packages/agent/electron/antigravity/sessionModels')
  const {
    buildClaudeRelayUpstreamUrl,
    parseUpstreamBaseUrl,
  } = require('../packages/agent/electron/antigravity/claudeRelayProxy')
  const { createAntigravityRuntimeConfig } = require('../packages/agent/electron/antigravity/runtimeConfig')
  const { probeAntigravityEndpoint } = require('../packages/agent/electron/antigravity/readiness')

  // 1) /codingplan_v1 及末尾斜杠、/v1、/v1beta 变体均识别为 relay 并重写 Gemini 基址为同域 /antigravity
  for (const variant of [
    'https://api.mindcraft.com.cn/codingplan_v1',
    'https://api.mindcraft.com.cn/codingplan_v1/',
    'https://api.mindcraft.com.cn/codingplan_v1/v1',
    'https://api.mindcraft.com.cn/codingplan_v1/v1beta',
    'https://API.MINDCRAFT.COM.CN/CodingPlan_V1/',
  ]) {
    assert.equal(antigravityEndpointKind(variant), 'relay', variant)
    assert.equal(resolveAntigravityGeminiBaseUrl(variant), 'https://api.mindcraft.com.cn/antigravity', variant)
    assert.deepEqual(hiddenSessionModels(variant), ['gemini-4-argon', 'gemini-3.7-flash', 'gemini-3.6-flash'], variant)
  }

  // 2) claudeRelayProxy 将 /codingplan_v1 上游重写为 /antigravity：原生 Gemini、标题生成与桥接 Claude 5.5 全部打到 /antigravity/v1beta/models/...
  const parsedProxy = parseUpstreamBaseUrl('https://api.mindcraft.com.cn/codingplan_v1/')
  assert.equal(parsedProxy.basePath, '/antigravity')
  assert.equal(parsedProxy.normalizedUrl, 'https://api.mindcraft.com.cn/antigravity')

  const bridgedTarget = buildClaudeRelayUpstreamUrl(
    'https://api.mindcraft.com.cn/codingplan_v1',
    '/antigravity/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse',
    'claude-sonnet-5-5-high',
  )
  assert.equal(bridgedTarget.targetUrl, 'https://api.mindcraft.com.cn/antigravity/v1beta/models/claude-sonnet-5-5-high:streamGenerateContent?alt=sse')

  const titleTarget = buildClaudeRelayUpstreamUrl(
    'https://api.mindcraft.com.cn/codingplan_v1/v1',
    '/v1beta/models/gemini-3.1-flash-lite:generateContent',
    'claude-sonnet-5-5-high',
  )
  assert.equal(titleTarget.targetUrl, 'https://api.mindcraft.com.cn/antigravity/v1beta/models/gemini-3.1-flash-lite:generateContent')

  // 3) buildAntigravityAcpEnv & readiness 探活重写为 /antigravity
  const directEnv = buildAntigravityAcpEnv({
    apiKey: 'synthetic-test-token',
    baseUrl: 'https://api.mindcraft.com.cn/codingplan_v1/',
  }, { PATH: '/bin' })
  assert.equal(directEnv.GOOGLE_GEMINI_BASE_URL, 'https://api.mindcraft.com.cn/antigravity')

  let probedTarget = ''
  const probeRes = await probeAntigravityEndpoint('https://api.mindcraft.com.cn/codingplan_v1', {
    requestImpl: (target, _opts, cb) => {
      probedTarget = target.toString()
      const res = Object.assign(new EventEmitter(), { statusCode: 200, resume() {} })
      process.nextTick(() => cb(res))
      return Object.assign(new EventEmitter(), { end() {}, destroy() {} })
    },
  })
  assert.equal(probeRes.ok, true)
  assert.equal(probedTarget, 'https://api.mindcraft.com.cn/antigravity')

  // 4) runtimeConfig: 运行时 baseUrl 重写为 /antigravity，但存储行与公开展示配置仍保留用户填写的 /codingplan_v1
  const store = new Map()
  const conf = {
    get: (k, d = '') => (store.has(k) ? store.get(k) : d),
    set: (k, v) => store.set(k, v),
  }
  let storedPayload = {
    activeIdx: 0,
    providers: [{
      id: 'cp-v1',
      name: 'MindCraft CodingPlan',
      key: 'synthetic-test-token',
      url: 'https://api.mindcraft.com.cn/codingplan_v1',
      model: 'claude-sonnet-5-5-high',
      models: ['claude-sonnet-5-5-high', 'claude-opus-5-5-low', 'gemini-4-carbon'],
      thoughtLevel: '',
    }],
  }
  const rtConfig = createAntigravityRuntimeConfig({
    conf,
    repository: {
      read: async () => storedPayload,
      write: async (next) => { storedPayload = next; return { ok: true } },
    },
  })
  const reqRt = await rtConfig.readRequestRuntime()
  assert.equal(reqRt.baseUrl, 'https://api.mindcraft.com.cn/antigravity')
  assert.equal(reqRt.configuredBaseUrl, 'https://api.mindcraft.com.cn/codingplan_v1')
  assert.equal(reqRt.model, 'claude-sonnet-5-5')
  assert.equal(reqRt.thoughtLevel, 'high')

  const pubCfg = await rtConfig.readPublicConfig()
  assert.equal(pubCfg.baseUrl, 'https://api.mindcraft.com.cn/codingplan_v1', 'public/UI baseUrl preserves codingplan_v1')
  assert.equal(storedPayload.providers[0].url, 'https://api.mindcraft.com.cn/codingplan_v1', 'DB stored url remains untouched')

  assert.deepEqual(
    normalizeAntigravityEndpointModels([
      { id: 'claude-sonnet-5-5-low', name: '' },
      { id: 'claude-sonnet-5-5-high', name: '' },
      { id: 'claude-opus-5-5-medium', name: '' },
    ], 'https://api.mindcraft.com.cn/codingplan_v1'),
    [
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
    ],
  )
})
