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
    { field: 'runMode', requested: 'auto', used: 'default' },
    { field: 'model', requested: 'gemini-removed', used: 'model-a' },
  ])
  assert.ok(client.calls.some(call => call[0] === 'config' && call[1].configId === 'thought_level' && call[1].value === 'future-ultra'), 'offered items are still applied')
  assert.equal(client.calls.some(call => call[0] === 'mode'), false, 'an unoffered mode is not sent')
  assert.equal(client.calls.some(call => call[0] === 'config' && call[1].configId === 'model'), false, 'an unoffered model is not sent')
  assert.equal(client.calls.some(call => call[0] === 'model'), false, 'the legacy setModel path is not used as a workaround')
  assert.equal(result.configOptions.find(option => option.id === 'model').currentValue, 'model-a', 'the session keeps its own current value')
  await assert.rejects(transport.applySelections({ model: 'gemini-removed' }), error => error.code === 'AGY_INVALID_SELECTION', 'the default stays strict')
  const applied = await transport.applySelections({ model: 'model-b' })
  assert.deepEqual(applied.ignored, [])
})

test('transport: default, accept-edits and plan pass through verbatim without auto or write-policy fabrication', async () => {
  const client = createFakeClient()
  const transport = transportWith(client)
  await transport.start({ cwd: '/workspace', readiness: { ready: true } })
  for (const modeId of ['default', 'accept-edits', 'plan']) {
    await transport.applySelections({ runMode: modeId })
  }
  assert.deepEqual(
    client.calls.filter(call => call[0] === 'mode').map(call => call[1].modeId),
    ['default', 'accept-edits', 'plan'],
  )
  await assert.rejects(transport.applySelections({ runMode: 'auto' }), error => error.code === 'AGY_INVALID_SELECTION')
  assert.equal(client.calls.some(call => call[0] === 'mode' && call[1].modeId === 'auto'), false)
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
