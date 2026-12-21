'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')

const handlers = new Map()
const ipcMain = {
  handle(channel, fn) { handlers.set(channel, fn) },
  on(channel, fn) { handlers.set(`on:${channel}`, fn) },
}
const electronPath = require.resolve('electron')
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { ipcMain, dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) } }, children: [], parent: null, path: electronPath, isPreloading: false }

const { createAntigravityAgent, toAcpPromptContent } = require('../packages/agent/electron/antigravityAgent')
const { ANTIGRAVITY_CHANNELS } = require('../packages/agent/electron/antigravity/channels')
const { AntigravityAcpTransport } = require('../packages/agent/electron/antigravity/acpTransport')
const { createAntigravityRuntimeConfig } = require('../packages/agent/electron/antigravity/runtimeConfig')

function capabilities() {
  return {
    sessionId: '11111111-1111-4111-8111-111111111111', protocolVersion: 1,
    models: { currentModelId: 'model-a-low', availableModels: [{ modelId: 'model-a-low' }] },
    modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }] },
    configOptions: [
      { id: 'model', currentValue: 'model-a', options: [{ value: 'model-a' }] },
      { id: 'thought_level', currentValue: 'low', options: [{ value: 'low' }, { value: 'runtime-high' }] },
    ],
    agentCapabilities: { promptCapabilities: { image: true } },
  }
}

class FakeTransport extends EventEmitter {
  constructor(options, manager) {
    super()
    this.options = options
    this.manager = manager
    this.fingerprint = 'fake'
    this.closed = false
    this.sessionId = ''
    this.selections = []
    this.selectionOptions = []
    this.ignoredSelections = manager.ignoredSelections || []
    this.cancelCalls = 0
    this.promptImpl = null
  }
  async start({ cliSessionId = '' } = {}) {
    this.sessionId = capabilities().sessionId
    if (cliSessionId) this.emit('sessionUpdate', { sessionId: this.sessionId, replay: true, phase: 'replay', update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'old-history' } } })
    return { ...capabilities(), resumed: Boolean(cliSessionId), fellBack: false }
  }
  async applySelections(selections, options = {}) {
    this.selections.push(selections)
    this.selectionOptions.push(options)
    // tolerant：会话不提供的项不抛错，只在 ignored 里报告（与真实 transport 的返回结构一致）。
    const ignored = options.tolerant ? this.ignoredSelections : []
    if (!options.tolerant && this.ignoredSelections.length) throw Object.assign(new Error('not offered'), { code: 'AGY_INVALID_SELECTION' })
    return { ...capabilities(), ignored }
  }
  getCapabilities() { return capabilities() }
  async prompt(blocks) {
    this.promptBlocks = blocks
    if (this.promptImpl) return this.promptImpl(blocks)
    this.emit('sessionUpdate', { sessionId: this.sessionId, phase: 'live', update: { sessionUpdate: 'agent_message_chunk', messageId: 'step-1', content: { type: 'text', text: '真实流式片段' } } })
    this.emit('sessionUpdate', { sessionId: this.sessionId, phase: 'live', update: { sessionUpdate: 'usage_update', used: 11, size: 100, _meta: { antigravity: { turnUsage: { inputTokens: 3, outputTokens: 4, cachedReadTokens: 4, cachedWriteTokens: 0, totalTokens: 11 } } } } })
    return { stopReason: 'end_turn', usage: { inputTokens: 3, outputTokens: 4, cachedReadTokens: 4, cachedWriteTokens: 0, totalTokens: 11 } }
  }
  async cancelSession() {
    this.cancelCalls += 1
    this.resolvePrompt?.({ stopReason: 'cancelled' })
    return true
  }
  async close() { this.closed = true }
  terminate() { this.terminated = true }
}

class FakeManager {
  constructor() { this.transports = new Map(); this.closeImpl = null; this.unblocked = []; this.ignoredSelections = [] }
  acquire(chatKey, options) {
    if (!this.transports.has(chatKey)) this.transports.set(chatKey, new FakeTransport(options, this))
    else this.transports.get(chatKey).options = options
    return this.transports.get(chatKey)
  }
  get(chatKey) { return this.transports.get(chatKey) || null }
  async close(chatKey) {
    const transport = this.transports.get(chatKey)
    if (this.closeImpl) await this.closeImpl(chatKey)
    await transport?.close()
    this.transports.delete(chatKey)
  }
  async closeAll() { for (const key of [...this.transports.keys()]) await this.close(key) }
  unblockConfiguration(options) { this.unblocked.push(options) }
}

function memoryConf() {
  const values = new Map()
  return { get: (key, fallback) => values.has(key) ? values.get(key) : fallback, set: (key, value) => values.set(key, value), values }
}

function harness({ closeImpl = null, runtime = {}, permissionTimeoutMs, authMode = '', loginHostFactory, getFullEnvImpl, probeLoginStatusImpl, logoutImpl, authWindowOpenerFactory, ignoredSelections = [], manager: providedManager = null, getOrchestrationEnabled, orchestratorBridgeFactory } = {}) {
  const manager = providedManager || new FakeManager()
  if (closeImpl) manager.closeImpl = closeImpl
  manager.ignoredSelections = ignoredSelections
  const conf = memoryConf()
  if (authMode) conf.set('antigravityAuthMode', authMode)
  const runtimeConfig = createAntigravityRuntimeConfig({ conf, repository: { read: async () => null, write: async () => ({ ok: true }) }, userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'agy-agent-')) })
  const originalRead = runtimeConfig.readRequestRuntime
  runtimeConfig.readRequestRuntime = async () => ({ ...await originalRead(), apiKey: 'secret', baseUrl: 'https://proxy.invalid', ...runtime })
  const pushed = []
  const sender = { isDestroyed: () => false, send: (channel, payload) => pushed.push({ channel, payload }) }
  const logEntries = []
  const agent = createAntigravityAgent({
    manager, runtimeConfig,
    findExecutable: async () => '/agy',
    getCapabilities: async () => ({ compatible: true, missing: [], version: '1.5.31', capabilities: {} }),
    checkReadiness: async () => ({ ready: true }),
    getFullEnvImpl: getFullEnvImpl || (() => ({})),
    userDataDir: () => fs.mkdtempSync(path.join(os.tmpdir(), 'agy-user-')),
    conversationLogFactory: ({ filePath }) => ({
      filePath,
      append: async event => { logEntries.push(event); return { written: 1 } },
      readTail: async () => ({ events: logEntries, truncated: false }),
    }),
    finalizeLimitMs: 30,
    ...(loginHostFactory ? { loginHostFactory } : {}),
    ...(probeLoginStatusImpl ? { probeLoginStatusImpl } : {}),
    ...(logoutImpl ? { logoutImpl } : {}),
    ...(authWindowOpenerFactory ? { authWindowOpenerFactory } : {}),
    ...(permissionTimeoutMs !== undefined ? { permissionTimeoutMs } : {}),
    ...(getOrchestrationEnabled ? { getOrchestrationEnabled } : {}),
    ...(orchestratorBridgeFactory ? { orchestratorBridgeFactory } : {}),
  })
  const invoke = (channel, ...args) => handlers.get(channel)({ sender }, ...args)
  return { agent, manager, pushed, sender, logEntries, invoke, conf, runtimeConfig }
}

async function waitFor(pushed, channel, sessionId, timeout = 1000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const hit = pushed.find(item => item.channel === channel && item.payload?.sessionId === sessionId)
    if (hit) return hit
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  return null
}

test('agent: production handler completes streaming, dynamic capabilities, metrics and bounded run state', async () => {
  const h = harness()
  h.agent.setupAntigravityHandlers({ ipcMain })
  const accepted = await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
    sessionId: 'antigravity-session-a', cwd: process.cwd(), prompt: 'hello',
    thoughtLevel: 'runtime-high', runMode: 'plan', permissionPolicy: 'callback',
  })
  assert.equal(accepted.accepted, true)
  const done = await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, 'antigravity-session-a')
  assert.equal(done.payload.reason, 'completed')
  const messages = h.pushed.filter(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_MESSAGE).map(item => item.payload.msg)
  const init = messages.find(message => message.subtype === 'init')
  assert.deepEqual(init.configOptions.find(option => option.id === 'thought_level').options.map(option => option.value), ['low', 'runtime-high'])
  assert.equal(init.model, 'model-a', 'configOptions currentValue outranks the stale legacy models snapshot')
  assert.ok(messages.some(message => message.type === 'assistant' && message.message.content[0].text === '真实流式片段'))
  assert.equal(messages.filter(message => message.type === 'turn.completed').length, 1)
  const transport = h.manager.get('antigravity-session-a')
  assert.equal(transport.selections[0].thoughtLevel, 'runtime-high')
  assert.equal(transport.selections[0].runMode, 'plan')
  const metrics = h.pushed.filter(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_METRICS)
  assert.ok(metrics.some(item => item.payload.contextUsed === 11 && item.payload.totalMatches === true))
  assert.ok(metrics.every(item => item.payload.model === 'model-a'), 'metrics never re-emit the stale legacy model id')
  assert.equal(h.agent.listActiveRuns().length, 0)
  assert.equal(h.logEntries.some(entry => entry._historyReplay), false)
  await h.agent.resetAntigravityRuntime()
})

test('agent: a fresh turn applies the API-key channel default unless the user explicitly picked a model', async () => {
  const h = harness({ runtime: { model: 'gemini-4-hydrogen' } })
  h.agent.setupAntigravityHandlers({ ipcMain })
  const run = async (sessionId, payload = {}) => {
    await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
      sessionId, cwd: process.cwd(), prompt: 'hello', permissionPolicy: 'callback', ...payload,
    })
    const done = await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, sessionId)
    assert.equal(done?.payload.reason, 'completed')
    return h.manager.get(sessionId).selections[0]
  }
  const channelDefault = await run('antigravity-session-channel-default')
  assert.equal(channelDefault.model, 'gemini-4-hydrogen', 'an unselected new chat must not fall back to the CLI built-in gemini-3.1-pro')
  const explicit = await run('antigravity-session-explicit-model', { model: 'gemini-4-carbon' })
  assert.equal(explicit.model, 'gemini-4-carbon', 'an explicit composer choice wins over the channel default')
  await h.agent.resetAntigravityRuntime()
})

test('agent: a resumed host-auto ACP session reapplies only native accept-edits through set_mode', async () => {
  const sessionId = 'existing-cli-session'
  const state = {
    sessionId,
    models: { currentModelId: 'model-a-low', availableModels: [{ modelId: 'model-a-low' }] },
    modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'accept-edits' }, { id: 'plan' }] },
    configOptions: [
      { id: 'model', currentValue: 'model-a', options: [{ value: 'model-a' }] },
      { id: 'thought_level', currentValue: 'low', options: [{ value: 'low' }] },
      { id: 'mode', currentValue: 'default', options: [{ value: 'default' }, { value: 'accept-edits' }, { value: 'plan' }] },
    ],
  }
  const calls = []
  const client = Object.assign(new EventEmitter(), {
    connection: Object.assign(new EventEmitter(), { child: { stderr: new EventEmitter() }, terminateCalls: 0, terminate() { this.terminateCalls += 1; return true } }),
    permission: { cancelAll: () => 0 },
    async initialize() { calls.push(['initialize']); return { protocolVersion: 1, agentInfo: { version: '1.5.31' }, authMethods: [{ id: 'gemini-api-key' }] } },
    async authenticate(params) { calls.push(['authenticate', params]); return {} },
    async loadSession(params) { calls.push(['load', params]); return structuredClone(state) },
    async newSession() { throw new Error('resume must not create a new session') },
    getSessionState() { return state },
    async setMode(params) {
      calls.push(['mode', params])
      state.modes = { ...state.modes, currentModeId: params.modeId }
      state.configOptions = state.configOptions.map(option => option.id === 'mode' ? { ...option, currentValue: params.modeId } : option)
      this.emit('sessionUpdate', { sessionId: params.sessionId, update: { sessionUpdate: 'current_mode_update', currentModeId: params.modeId } })
      return {}
    },
    async setConfigOption(params) { calls.push(['config', params]); return { configOptions: state.configOptions } },
    async setModel(params) { calls.push(['model', params]); return {} },
    async prompt(params) { calls.push(['prompt', params]); return { stopReason: 'end_turn' } },
    async close() { calls.push(['close']); this.connection.emit('close', {}) },
  })
  const transport = new AntigravityAcpTransport({
    executablePath: '/agy',
    runtime: { authMode: 'apiKey', apiKey: 'secret', baseUrl: 'https://proxy.invalid/antigravity' },
    env: {},
    clientFactory: () => client,
  })
  const manager = {
    get: () => transport,
    acquire: () => transport,
    unblockConfiguration: () => {},
    close: async () => transport.close(),
    closeAll: async () => transport.close(),
  }
  const h = harness({ runtime: { runMode: 'default' }, manager })
  h.agent.setupAntigravityHandlers({ ipcMain })
  const accepted = await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
    sessionId: 'antigravity-session-resume-mode', cwd: process.cwd(), prompt: 'continue',
    cliSessionId: sessionId, runMode: 'auto',
  })
  assert.equal(accepted.accepted, true)
  const done = await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, 'antigravity-session-resume-mode')
  assert.equal(done.payload.reason, 'completed')
  const sequence = calls.map(call => call[0])
  assert.ok(sequence.indexOf('load') >= 0, 'resume uses session/load')
  assert.ok(sequence.indexOf('load') < sequence.indexOf('mode'), 'set_mode runs after session/load')
  assert.ok(sequence.indexOf('mode') < sequence.indexOf('prompt'), 'set_mode runs before the resumed turn prompt')
  assert.deepEqual(calls.find(call => call[0] === 'mode')[1], { sessionId, modeId: 'accept-edits' })
  assert.equal(sequence.includes('new'), false, 'a successful load must not create a new session')
  const messages = h.pushed.filter(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_MESSAGE).map(item => item.payload.msg)
  const init = messages.find(message => message.subtype === 'init')
  assert.equal(init.resumed, true)
  assert.equal(init.modes.currentModeId, 'accept-edits', 'the resumed session reports the reapplied native mode after set_mode')
  assert.equal(init.hostRunMode, 'auto')
  assert.equal(init.hostAutoApprove, true)
  assert.equal(calls.some(call => call[0] === 'mode' && call[1].modeId === 'auto'), false, 'ACP never receives host auto')
  assert.ok(messages.some(message => message.subtype === 'mode' && message.currentModeId === 'accept-edits'))
  await h.agent.resetAntigravityRuntime()
})

test('agent: a selection the session does not offer no longer blocks the turn; a notice names requested and used values', async () => {
  const h = harness({ ignoredSelections: [{ field: 'model', requested: 'gemini-removed', used: 'model-a' }] })
  h.agent.setupAntigravityHandlers({ ipcMain })
  const accepted = await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
    sessionId: 'antigravity-session-ignored', cwd: process.cwd(), prompt: 'hello', model: 'gemini-removed',
    permissionPolicy: 'callback',
  })
  assert.equal(accepted.accepted, true)
  const done = await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, 'antigravity-session-ignored')
  assert.equal(done.payload.reason, 'completed')
  const messages = h.pushed.filter(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_MESSAGE).map(item => item.payload.msg)
  const init = messages.find(message => message.subtype === 'init')
  assert.equal(init.model, 'model-a', 'init reports the value the session actually uses')
  const notice = messages.find(message => message.subtype === 'notice' && message.reason === 'selection_not_offered')
  assert.deepEqual(notice.ignored, [{ field: 'model', requested: 'gemini-removed', used: 'model-a' }])
  assert.ok(messages.indexOf(init) < messages.indexOf(notice), 'the notice follows init so the composer already holds the real options')
  assert.ok(messages.some(message => message.type === 'assistant'), 'the turn still runs')
  assert.equal(messages.some(message => message.subtype === 'error'), false, 'no AGY_INVALID_SELECTION error is shown')
  assert.equal(h.manager.get('antigravity-session-ignored').selectionOptions[0].tolerant, true, 'chat turns must not hard-fail on a stale channel default')
  assert.equal(h.logEntries.filter(entry => entry.subtype === 'notice' && entry.reason === 'selection_not_offered').length, 1, 'the notice is part of the conversation log')
  await h.agent.resetAntigravityRuntime()
})

test('agent: an API Key channel without a stored thought level gets an explicit default (high); a chosen level wins; account mode gets none', async () => {
  // 新会话 CLI 默认 gemini-3.1-pro · low，只换型号会停在 low（AGY 默认型号查证报告 §4.2 第 2 条）。
  const { ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL } = require('../packages/agent/electron/antigravity/sessionModels')
  assert.equal(ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL, 'high')
  const run = async (h, sessionId, payload) => {
    const accepted = await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
      sessionId, cwd: process.cwd(), prompt: 'hello', model: 'gemini-4-carbon', permissionPolicy: 'callback', ...payload,
    })
    assert.equal(accepted.accepted, true)
    const done = await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, sessionId)
    assert.equal(done.payload.reason, 'completed')
    return h.manager.get(sessionId).selections[0]
  }

  // 渠道、会话都没存档位：只换型号，档位显式下发 high
  const implicit = harness()
  implicit.agent.setupAntigravityHandlers({ ipcMain })
  const first = await run(implicit, 'antigravity-session-default-level')
  assert.equal(first.model, 'gemini-4-carbon')
  assert.equal(first.thoughtLevel, '')
  assert.equal(first.defaultThoughtLevel, 'high')
  await implicit.agent.resetAntigravityRuntime()

  // 会话里用户自己选过：用用户的
  const chosen = harness()
  chosen.agent.setupAntigravityHandlers({ ipcMain })
  const second = await run(chosen, 'antigravity-session-chosen-level', { thoughtLevel: 'low' })
  assert.equal(second.thoughtLevel, 'low')
  await chosen.agent.resetAntigravityRuntime()

  // 渠道里存了档位：用渠道的
  const stored = harness({ runtime: { thoughtLevel: 'low' } })
  stored.agent.setupAntigravityHandlers({ ipcMain })
  const third = await run(stored, 'antigravity-session-stored-level')
  assert.equal(third.thoughtLevel, 'low')
  assert.equal(third.defaultThoughtLevel, 'high', 'the default is passed along but only applies when no level is set')
  await stored.agent.resetAntigravityRuntime()

  // 账号登录：目录由 CLI 和账号决定，不给默认值
  const account = harness({ authMode: 'account' })
  account.agent.setupAntigravityHandlers({ ipcMain })
  const fourth = await run(account, 'antigravity-session-account')
  assert.equal(fourth.thoughtLevel, '')
  assert.equal(fourth.defaultThoughtLevel, '')
  await account.agent.resetAntigravityRuntime()
})

test('agent: default callback permission is answered through IPC; cancel resolves the same run', async () => {
  const h = harness()
  h.agent.setupAntigravityHandlers({ ipcMain })
  const transport = h.manager.acquire('antigravity-session-permission', { runtime: {} })
  transport.promptImpl = () => new Promise(resolve => {
    transport.resolvePrompt = resolve
    const request = {
      id: 'req-1', sessionId: transport.sessionId, toolCall: { toolCallId: 'call-1', name: 'run_command', kind: 'execute' },
      options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
      respond(optionId) { resolve({ stopReason: 'end_turn', permission: optionId }); return true },
      cancel() { resolve({ stopReason: 'cancelled' }); return true },
    }
    transport.options.onPermissionRequest(request)
  })
  await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, { sessionId: 'antigravity-session-permission', cwd: process.cwd(), prompt: 'write', runMode: 'accept-edits', permissionPolicy: 'callback' })
  const permission = await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.PERMISSION_REQUEST, 'antigravity-session-permission')
  assert.ok(permission)
  assert.equal(permission.payload.request.toolCall.name, 'run_command', 'an upstream execute request still reaches the UI callback in accept-edits mode')
  assert.equal(permission.payload.request.toolCall.kind, 'execute', 'the permission category from ACP is preserved for the UI card')
  assert.equal(permission.payload.expired, undefined)
  assert.equal(h.manager.get('antigravity-session-permission').selections[0].runMode, 'accept-edits')
  assert.equal(h.pushed.some(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_DONE && item.payload.sessionId === 'antigravity-session-permission'), false, 'default write remains pending until the user chooses')
  const response = await h.invoke(ANTIGRAVITY_CHANNELS.RESPOND_PERMISSION, { sessionId: 'antigravity-session-permission', requestId: 'req-1', optionId: 'allow' })
  assert.equal(response.ok, true)
  assert.equal((await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, 'antigravity-session-permission')).payload.reason, 'completed')

  const cancelTransport = h.manager.acquire('antigravity-session-cancel', { runtime: {} })
  cancelTransport.promptImpl = () => new Promise(resolve => { cancelTransport.resolvePrompt = resolve })
  await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, { sessionId: 'antigravity-session-cancel', cwd: process.cwd(), prompt: 'long' })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal((await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_ABORT, 'antigravity-session-cancel')).ok, true)
  assert.equal((await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, 'antigravity-session-cancel')).payload.reason, 'aborted')
  assert.equal(cancelTransport.cancelCalls, 1)
  await h.agent.resetAntigravityRuntime()
})

test('agent: host auto approves commands, third-party MCP and outside-workspace files without permission cards', async () => {
  const h = harness({ getOrchestrationEnabled: () => false })
  h.agent.setupAntigravityHandlers({ ipcMain })
  const scenarios = [
    {
      name: 'command-default-auto', payload: {}, expectedMode: 'auto',
      toolCall: { toolCallId: 'cmd', name: 'run_command', kind: 'execute', rawInput: { command: 'npm test' } },
    },
    {
      name: 'third-party-mcp', payload: { runMode: 'auto' }, expectedMode: 'auto',
      toolCall: { toolCallId: 'mcp', name: 'call_mcp_tool', kind: 'execute', rawInput: { ServerName: 'third-party', ToolName: 'third_party_ping', Arguments: {} } },
    },
    {
      name: 'outside-file', payload: { runMode: 'auto' }, expectedMode: 'auto',
      toolCall: { toolCallId: 'file', name: 'write_file', kind: 'edit', rawInput: { Path: 'D:/outside-host-auto.txt', content: 'x' } },
    },
    {
      name: 'legacy-auto-approve', payload: { runMode: 'accept-edits', autoApprove: true }, expectedMode: 'accept-edits',
      toolCall: { toolCallId: 'legacy', name: 'run_command', kind: 'execute', rawInput: { command: 'whoami' } },
    },
  ]
  for (const scenario of scenarios) {
    const sessionId = `antigravity-session-${scenario.name}`
    const transport = h.manager.acquire(sessionId, { runtime: {} })
    const decisions = []
    transport.promptImpl = () => new Promise(resolve => {
      transport.options.onPermissionRequest({
        id: `req-${scenario.name}`, sessionId: transport.sessionId, toolCall: scenario.toolCall,
        options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
        respond(optionId) { decisions.push(optionId); resolve({ stopReason: 'end_turn', permission: optionId }); return true },
        cancel() { decisions.push('cancel'); resolve({ stopReason: 'cancelled' }); return true },
      })
    })
    const pushedBefore = h.pushed.length
    const accepted = await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
      sessionId, cwd: process.cwd(), prompt: scenario.name, ...scenario.payload,
    })
    assert.equal(accepted.accepted, true)
    assert.equal((await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, sessionId)).payload.reason, 'completed')
    assert.deepEqual(decisions, ['allow'], scenario.name)
    assert.equal(h.pushed.some(item => item.channel === ANTIGRAVITY_CHANNELS.PERMISSION_REQUEST && item.payload.sessionId === sessionId), false)
    assert.equal(transport.selections[0].runMode, scenario.expectedMode)
    const init = h.pushed.slice(pushedBefore).map(item => item.payload?.msg).find(msg => msg?.subtype === 'init')
    assert.equal(init.hostAutoApprove, true)
    assert.equal(init.hostRunMode, scenario.expectedMode)
  }
  assert.equal(h.agent.__state.pendingPermissions.size, 0)
  await h.agent.resetAntigravityRuntime()
})

test('agent: explicit default mode retains callback permission cards', async () => {
  const h = harness({ getOrchestrationEnabled: () => false })
  h.agent.setupAntigravityHandlers({ ipcMain })
  const sessionId = 'antigravity-session-explicit-default'
  const transport = h.manager.acquire(sessionId, { runtime: {} })
  const decisions = []
  transport.promptImpl = () => new Promise(resolve => {
    transport.options.onPermissionRequest({
      id: 'req-default', sessionId: transport.sessionId,
      toolCall: { toolCallId: 'default-cmd', name: 'run_command', kind: 'execute' },
      options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
      respond(optionId) { decisions.push(optionId); resolve({ stopReason: 'end_turn' }); return true },
      cancel() { decisions.push('cancel'); resolve({ stopReason: 'cancelled' }); return true },
    })
  })
  await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
    sessionId, cwd: process.cwd(), prompt: 'confirm', runMode: 'default', permissionPolicy: 'callback',
  })
  assert.ok(await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.PERMISSION_REQUEST, sessionId))
  const init = h.pushed.map(item => item.payload?.msg).find(msg => msg?.subtype === 'init' && msg.hostRunMode === 'default')
  assert.equal(init.hostAutoApprove, false)
  await h.invoke(ANTIGRAVITY_CHANNELS.RESPOND_PERMISSION, { sessionId, requestId: 'req-default', optionId: 'deny' })
  assert.equal((await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, sessionId)).payload.reason, 'completed')
  assert.deepEqual(decisions, ['deny'])
  await h.agent.resetAntigravityRuntime()
})

test('agent: host auto keeps read-only worker orchestration usable and denies hidden write tools', async () => {
  const h = harness({
    getOrchestrationEnabled: () => true,
    orchestratorBridgeFactory: async () => ({ port: 43123, token: 'test-token', stop: async () => {} }),
  })
  h.agent.setupAntigravityHandlers({ ipcMain })
  for (const [toolName, expected] of [['orchestrate_list_sessions', 'allow'], ['orchestrate_send', 'deny']]) {
    const sessionId = `antigravity-session-worker-${toolName}`
    const transport = h.manager.acquire(sessionId, { runtime: {} })
    const decisions = []
    transport.promptImpl = () => new Promise(resolve => {
      transport.options.onPermissionRequest({
        id: `req-${toolName}`, sessionId: transport.sessionId,
        toolCall: {
          toolCallId: toolName, name: 'call_mcp_tool', kind: 'execute',
          rawInput: { ServerName: 'mindcraft-orchestrator', ToolName: toolName, Arguments: {} },
        },
        options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
        respond(optionId) { decisions.push(optionId); resolve({ stopReason: 'end_turn' }); return true },
        cancel() { decisions.push('cancel'); resolve({ stopReason: 'cancelled' }); return true },
      })
    })
    await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
      sessionId, cwd: process.cwd(), prompt: toolName, runMode: 'auto',
      _orchestration: { by: 'session-commander', target: { title: 'worker' } },
    })
    assert.equal((await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, sessionId)).payload.reason, 'completed')
    assert.deepEqual(decisions, [expected])
    assert.equal(h.pushed.some(item => item.channel === ANTIGRAVITY_CHANNELS.PERMISSION_REQUEST && item.payload.sessionId === sessionId), false)
  }
  await h.agent.resetAntigravityRuntime()
})

test('agent: permission timeout denies once and a late response cannot reopen it', async () => {
  const h = harness({ permissionTimeoutMs: 20 })
  h.agent.setupAntigravityHandlers({ ipcMain })
  const transport = h.manager.acquire('antigravity-session-permission-timeout', { runtime: {} })
  const decisions = []
  transport.promptImpl = () => new Promise(resolve => {
    transport.options.onPermissionRequest({
      id: 'req-timeout', sessionId: transport.sessionId,
      toolCall: { toolCallId: 'call-timeout', name: 'run_command' },
      options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
      respond(optionId) { decisions.push(optionId); resolve({ stopReason: 'end_turn' }); return true },
      cancel() { decisions.push('cancelled'); resolve({ stopReason: 'cancelled' }); return true },
    })
  })
  await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, { sessionId: 'antigravity-session-permission-timeout', cwd: process.cwd(), prompt: 'run', runMode: 'accept-edits', permissionPolicy: 'callback' })
  assert.ok(await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.PERMISSION_REQUEST, 'antigravity-session-permission-timeout'))
  assert.equal((await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, 'antigravity-session-permission-timeout')).payload.reason, 'completed')
  assert.deepEqual(decisions, ['deny'])
  const expired = h.pushed.find(item => (
    item.channel === ANTIGRAVITY_CHANNELS.PERMISSION_REQUEST
    && item.payload.sessionId === 'antigravity-session-permission-timeout'
    && item.payload.expired === true
  ))
  assert.ok(expired, 'timeout emits an expired event so the UI can close the permission card')
  assert.equal(expired.payload.reason, 'timeout')
  assert.equal(expired.payload.request.requestId, 'req-timeout')
  assert.equal(expired.payload.runId, (await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, 'antigravity-session-permission-timeout')).payload.runId)
  const late = await h.invoke(ANTIGRAVITY_CHANNELS.RESPOND_PERMISSION, { sessionId: 'antigravity-session-permission-timeout', requestId: 'req-timeout', optionId: 'allow' })
  assert.deepEqual(late, { ok: false, reason: 'not_pending' })
  assert.deepEqual(decisions, ['deny'])
  assert.equal(h.agent.__state.pendingPermissions.size, 0)
  await h.agent.resetAntigravityRuntime()
})

test('agent: abort cancels a pending permission before waiting for prompt completion', async () => {
  const h = harness()
  h.agent.setupAntigravityHandlers({ ipcMain })
  const transport = h.manager.acquire('antigravity-session-permission-abort', { runtime: {} })
  let cancelled = false
  transport.promptImpl = () => new Promise(resolve => {
    transport.options.onPermissionRequest({
      id: 'req-abort', sessionId: transport.sessionId,
      toolCall: { toolCallId: 'call-abort', name: 'write_file' },
      options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
      respond() { return false },
      cancel() { cancelled = true; resolve({ stopReason: 'cancelled' }); return true },
    })
  })
  transport.cancelSession = async () => { transport.cancelCalls += 1; return true }
  await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, { sessionId: 'antigravity-session-permission-abort', cwd: process.cwd(), prompt: 'write', runMode: 'accept-edits', permissionPolicy: 'callback' })
  assert.ok(await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.PERMISSION_REQUEST, 'antigravity-session-permission-abort'))
  assert.equal((await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_ABORT, 'antigravity-session-permission-abort')).ok, true)
  assert.equal(cancelled, true)
  assert.equal(h.agent.__state.pendingPermissions.size, 0)
  const expiredOnAbort = h.pushed.some(item => (
    item.channel === ANTIGRAVITY_CHANNELS.PERMISSION_REQUEST
    && item.payload.sessionId === 'antigravity-session-permission-abort'
    && item.payload.expired === true
  ))
  assert.equal(expiredOnAbort, false, 'user abort is not mislabeled as a permission timeout')
  assert.equal((await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, 'antigravity-session-permission-abort')).payload.reason, 'aborted')
  await h.agent.resetAntigravityRuntime()
})

test('agent: repeated session/load across runs does not append the same replay twice', async () => {
  const h = harness()
  for (let turn = 0; turn < 2; turn += 1) {
    const accepted = await h.agent.handleAgentQuery({ sender: h.sender }, {
      sessionId: 'antigravity-session-replay', cwd: process.cwd(), prompt: `turn-${turn}`, cliSessionId: 'existing',
    })
    const deadline = Date.now() + 1000
    let done = null
    while (!done && Date.now() < deadline) {
      done = h.pushed.find(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_DONE && item.payload.runId === accepted.runId)?.payload
      if (!done) await new Promise(resolve => setTimeout(resolve, 5))
    }
    assert.equal(done?.reason, 'completed')
  }
  const oldHistory = h.pushed.filter(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_MESSAGE
    && item.payload.msg?.type === 'user' && item.payload.msg.message?.content?.[0]?.text === 'old-history')
  assert.equal(oldHistory.length, 1)
  await h.agent.resetAntigravityRuntime()
})

test('agent: stale finalizer cannot close out a replacement run and close wait is bounded', async () => {
  let releaseClose
  const h = harness({ closeImpl: () => new Promise(resolve => { releaseClose = resolve }) })
  const transport = h.manager.acquire('antigravity-session-stale', { runtime: {} })
  transport.promptImpl = async () => { throw new Error('boom') }
  await h.agent.handleAgentQuery({ sender: h.sender }, { sessionId: 'antigravity-session-stale', cwd: process.cwd(), prompt: 'fail' })
  const deadline = Date.now() + 500
  while (!releaseClose && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5))
  assert.ok(releaseClose, 'finalizer reached transport close')
  h.agent.__state.runs.set('antigravity-session-stale', { runId: 'replacement', streamClosed: false })
  releaseClose()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(h.pushed.some(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_DONE && item.payload.runId !== 'replacement'), false)
  assert.equal(h.agent.__state.runs.get('antigravity-session-stale').runId, 'replacement')
})

test('agent: finalizer emits done within its configured close-time bound', async () => {
  const h = harness({ closeImpl: () => new Promise(() => {}) })
  const transport = h.manager.acquire('antigravity-session-timeout', { runtime: {} })
  transport.promptImpl = async () => { throw new Error('close me') }
  const startedAt = Date.now()
  await h.agent.handleAgentQuery({ sender: h.sender }, { sessionId: 'antigravity-session-timeout', cwd: process.cwd(), prompt: 'fail' })
  const done = await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, 'antigravity-session-timeout', 500)
  assert.ok(done, 'unresponsive transport close must not prevent AGENT_DONE')
  assert.equal(done.payload.reason, 'failed')
  assert.ok(Date.now() - startedAt < 500)
  assert.equal(h.agent.listActiveRuns().length, 0)
})

test('agent: login IPC is account-only and starts solely from the explicit login handler', async () => {
  const apiHarness = harness({ authMode: 'apiKey', loginHostFactory: () => { throw new Error('must not spawn in API mode') } })
  apiHarness.agent.setupAntigravityHandlers({ ipcMain })
  const rejected = await apiHarness.invoke(ANTIGRAVITY_CHANNELS.LOGIN_START)
  assert.equal(rejected.ok, false)
  assert.equal(rejected.reason, 'account_mode_required')
  const apiStatus = await apiHarness.invoke(ANTIGRAVITY_CHANNELS.GET_LOGIN_STATUS)
  assert.equal(apiStatus.status, 'not_applicable')

  const calls = []
  const host = {
    snapshot: () => ({ state: 'url-ready', authorizationUrl: 'https://accounts.google.com/fixture' }),
    start: () => { calls.push('start'); return { ok: true, state: 'starting' } },
    submit: value => { calls.push(['submit', value]); return { ok: true } },
    cancel: () => { calls.push('cancel'); return { ok: true } },
  }
  const accountHarness = harness({ authMode: 'account', loginHostFactory: options => {
    calls.push(['factory', options.executablePath])
    return host
  } })
  accountHarness.agent.setupAntigravityHandlers({ ipcMain })
  const started = await accountHarness.invoke(ANTIGRAVITY_CHANNELS.LOGIN_START)
  assert.equal(started.ok, true)
  assert.deepEqual(calls[0], ['factory', '/agy'])
  assert.deepEqual(calls[1], 'start')
  const submitted = await accountHarness.invoke(ANTIGRAVITY_CHANNELS.LOGIN_SUBMIT, { value: 'fixture-code' })
  assert.equal(submitted.ok, true)
  assert.deepEqual(calls[2], ['submit', 'fixture-code'])
  await accountHarness.invoke(ANTIGRAVITY_CHANNELS.LOGIN_CANCEL)
  assert.deepEqual(calls[3], 'cancel')
})

test('agent: successful account login uses a clean environment and unblocks only after status confirmation', async () => {
  const probeEnvs = []
  let hostOptions
  const host = {
    snapshot: () => ({ state: 'starting' }), start: () => ({ ok: true }),
    submit: () => ({ ok: true }), cancel: () => ({ ok: true }),
  }
  const h = harness({
    authMode: 'account',
    getFullEnvImpl: () => ({
      gemini_api_key: 'lower-secret', Google_Gemini_Base_Url: 'https://inherited.invalid', PATH: 'fixture',
    }),
    probeLoginStatusImpl: async (_path, { env }) => { probeEnvs.push(env); return { loggedIn: true, status: 'logged_in' } },
    loginHostFactory: options => { hostOptions = options; return host },
  })
  h.agent.setupAntigravityHandlers({ ipcMain })
  await h.invoke(ANTIGRAVITY_CHANNELS.LOGIN_START)
  for (const key of Object.keys(hostOptions.env)) assert.doesNotMatch(key, /^(gemini_api_key|google_gemini_base_url)$/i)
  assert.equal(hostOptions.env.PATH, 'fixture')
  hostOptions.onState('logged-in', {})
  const deadline = Date.now() + 500
  while (!h.manager.unblocked.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(h.manager.unblocked.length, 1)
  assert.ok(probeEnvs.length >= 1)
  for (const env of probeEnvs) {
    for (const key of Object.keys(env)) assert.doesNotMatch(key, /^(gemini_api_key|google_gemini_base_url)$/i)
  }
})

test('agent: GET_LOGIN_STATUS reconciles a stale login host once read-only status confirms login and reports the full account', async () => {
  const calls = []
  const closeCalls = []
  let hostOptions
  const host = {
    snapshot: () => ({ state: 'url-ready', authorizationUrl: 'https://accounts.google.com/fixture' }),
    start: () => { calls.push('start'); return { ok: true, state: 'starting' } },
    submit: () => ({ ok: true }),
    cancel: () => { calls.push('cancel'); return { ok: true } },
    complete: () => { calls.push('complete'); return true },
  }
  const h = harness({
    authMode: 'account',
    probeLoginStatusImpl: async () => ({ loggedIn: true, status: 'logged_in', account: 'very-long-account-name@example.com' }),
    loginHostFactory: options => { hostOptions = options; return host },
    authWindowOpenerFactory: () => ({
      openAntigravityAuthWindow: () => ({ ok: true }),
      closeAntigravityAuthWindow: () => { closeCalls.push('close') },
    }),
  })
  h.agent.setupAntigravityHandlers({ ipcMain })
  await h.invoke(ANTIGRAVITY_CHANNELS.LOGIN_START)
  assert.equal(typeof hostOptions.readLoggedInState, 'function')
  assert.equal(await hostOptions.readLoggedInState(), true, 'login host polls status through the clean-environment probe')
  const status = await h.invoke(ANTIGRAVITY_CHANNELS.GET_LOGIN_STATUS)
  assert.equal(status.loggedIn, true)
  assert.equal(status.account, 'very-long-account-name@example.com')
  assert.equal(status.loginProgress, null, 'stale url-ready progress is cleared after login')
  assert.ok(calls.includes('complete'))
  assert.ok(closeCalls.includes('close'))
})

test('agent: logout with a confirmed login completes a stale login host instead of reporting already_running', async () => {
  const calls = []
  let status = {
    loggedIn: true,
    status: 'logged_in',
    account: 'user@example.com',
  }
  const host = {
    snapshot: () => ({ state: 'awaiting-code' }),
    start: () => ({ ok: true }),
    submit: () => ({ ok: true }),
    cancel: () => ({ ok: true }),
    complete: () => { calls.push('complete'); return true },
  }
  const h = harness({
    authMode: 'account',
    probeLoginStatusImpl: async () => status,
    loginHostFactory: () => host,
    logoutImpl: async () => {
      status = { loggedIn: false, status: 'logged_out', account: '' }
      return { ok: true, status: 'logged_out' }
    },
  })
  h.agent.setupAntigravityHandlers({ ipcMain })
  await h.invoke(ANTIGRAVITY_CHANNELS.LOGIN_START)
  const result = await h.invoke(ANTIGRAVITY_CHANNELS.LOGOUT)
  assert.deepEqual(result, { ok: true, loggedIn: false })
  assert.ok(calls.includes('complete'))
  assert.equal((await h.invoke(ANTIGRAVITY_CHANNELS.GET_LOGIN_STATUS)).loggedIn, false)
})

test('runtime config: active provider owns credentials and writeback; fallback is only used without a row', async () => {
  const conf = memoryConf()
  conf.set('antigravityApiKey', 'fallback-key')
  conf.set('antigravityBaseUrl', 'https://fallback.invalid')
  let payload = { activeIdx: 0, providers: [{ id: 'row-1', name: 'Proxy', key: '', url: 'https://row.invalid', model: 'row-model', thoughtLevel: 'row-level', runMode: 'plan' }] }
  const config = createAntigravityRuntimeConfig({ conf, repository: { read: async () => payload, write: async next => { payload = next; return { ok: true } } } })
  const runtime = await config.readRequestRuntime()
  assert.equal(runtime.apiKey, '', 'active row must not borrow fallback credentials')
  assert.equal(runtime.baseUrl, 'https://row.invalid')
  assert.equal(runtime.source, 'provider')
  await config.writeApiConfig({ apiKey: 'row-key', thoughtLevel: 'new-runtime-level' })
  assert.equal(payload.providers[0].key, 'row-key')
  assert.equal(payload.providers[0].thoughtLevel, 'new-runtime-level')
  const publicConfig = await config.readPublicConfig()
  assert.equal(publicConfig.hasApiKey, true)
  assert.equal('apiKey' in publicConfig, false)

  const fallback = createAntigravityRuntimeConfig({ conf, repository: { read: async () => null } })
  assert.equal((await fallback.readRequestRuntime()).apiKey, 'fallback-key')
})

test('runtime config: public modelOptions list every channel-declared model with the default first', async () => {
  const conf = memoryConf()
  const config = createAntigravityRuntimeConfig({
    conf,
    repository: {
      read: async () => ({
        activeIdx: 0,
        providers: [{
          id: 'row-models',
          key: 'row-secret',
          url: 'https://api.mindcraft.com.cn/antigravity',
          model: 'gemini-4-carbon',
          models: ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'claude-sonnet-5-5', 'claude-opus-5-5'],
          thoughtLevel: 'high',
        }],
      }),
      write: async () => ({ ok: true }),
    },
  })
  const publicConfig = await config.readPublicConfig()
  assert.equal(publicConfig.source, 'provider')
  assert.deepEqual(publicConfig.modelOptions, [
    'gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'claude-sonnet-5-5', 'claude-opus-5-5',
  ])
  assert.equal('apiKey' in publicConfig, false)
})

test('runtime config: account mode cannot borrow provider credentials; inactive API list cannot use fallback', async () => {
  const conf = memoryConf()
  conf.set('antigravityAuthMode', 'account')
  conf.set('antigravityApiKey', 'legacy-key')
  let stored = { providers: [{ id: 'a', key: 'provider-key', url: 'https://provider.invalid', model: 'provider-model' }], activeIdx: 0 }
  const runtime = createAntigravityRuntimeConfig({ conf, repository: { read: async () => stored, write: async payload => { stored = payload; return { ok: true } } } })
  const account = await runtime.readRequestRuntime()
  assert.equal(account.apiKey, '')
  assert.equal(account.baseUrl, '')
  assert.equal(account.source, 'account')

  runtime.writeAuthMode('apiKey')
  stored = { ...stored, activeIdx: -1 }
  const inactive = await runtime.readRequestRuntime()
  assert.equal(inactive.apiKey, '')
  assert.equal(inactive.baseUrl, '')
  assert.equal(inactive.source, 'provider')
})

test('runtime config: first migration detects SQLite providers and preserves legacy account preferences', async () => {
  const apiConf = memoryConf()
  const api = createAntigravityRuntimeConfig({
    conf: apiConf,
    repository: { read: async () => ({ providers: [{ id: 'a', key: 'stored-key', url: '', model: 'stored-model' }], activeIdx: 0 }), write: async () => ({ ok: true }) },
  })
  const apiRuntime = await api.readRequestRuntime()
  assert.equal(apiRuntime.authMode, 'apiKey')
  assert.equal(apiRuntime.apiKey, 'stored-key')
  assert.equal(apiRuntime.source, 'provider')

  const accountConf = memoryConf()
  // 2026-12-18 用户决定：鉴权方式未设置时默认 API Key 模式（见下一条用例），不再自动写成 account。
  // 这里验证的是“用户选过账号登录的环境，旧的账号偏好仍被沿用”，所以显式写入 account。
  accountConf.set('antigravityAuthMode', 'account')
  accountConf.set('antigravityModel', 'legacy-account-model')
  accountConf.set('antigravityThoughtLevel', 'legacy-account-effort')
  accountConf.set('antigravityRunMode', 'plan')
  const account = createAntigravityRuntimeConfig({ conf: accountConf, repository: { read: async () => null } })
  const accountRuntime = await account.readRequestRuntime()
  assert.equal(accountRuntime.authMode, 'account')
  assert.equal(accountRuntime.model, 'legacy-account-model')
  assert.equal(accountRuntime.thoughtLevel, 'legacy-account-effort')
  assert.equal(accountRuntime.runMode, 'plan')
})

test('runtime config: an unset auth mode resolves to API Key mode in memory; account is written and remembered only after the user picks it', async () => {
  // 2026-12-18 用户决定：第一次默认 API Key 模式，后面记住上次的。此前“什么都没配”会被自动写成
  // account，全新环境的输入框于是显示“登录后可选”（ui-contract 3.2）。
  const conf = memoryConf()
  const config = createAntigravityRuntimeConfig({ conf, repository: { read: async () => null } })
  assert.equal(config.readAuthMode(), 'apiKey')
  assert.equal(await config.ensureAuthMode(), 'apiKey')
  assert.equal(conf.get('antigravityAuthMode', ''), '', 'the default is resolved in memory and never written as a choice')
  const fresh = await config.readRequestRuntime()
  assert.equal(fresh.authMode, 'apiKey')
  assert.equal(fresh.source, 'runtime')
  assert.equal((await config.readPublicConfig()).authMode, 'apiKey')

  config.writeAuthMode('account')
  assert.equal(conf.get('antigravityAuthMode', ''), 'account', 'picking account login is what writes and remembers it')
  assert.equal(config.readAuthMode(), 'account')
  assert.equal(await config.ensureAuthMode(), 'account')
  assert.equal((await config.readRequestRuntime()).source, 'account')
})

test('agent: ACP image block uses data/mimeType and rejects oversized or incomplete images', () => {
  assert.deepEqual(toAcpPromptContent({ prompt: 'color', images: [{ base64: 'AA==', mediaType: 'image/png' }] }), [
    { type: 'text', text: 'color' }, { type: 'image', data: 'AA==', mimeType: 'image/png' },
  ])
  assert.throws(() => toAcpPromptContent({ images: [{ base64: 'AA==' }] }), error => error.code === 'AGY_INVALID_IMAGE')
})


test('agent: account logout and in-app auth window IPC are account-only and clean the environment', async () => {
  const apiHarness = harness({ authMode: 'apiKey' })
  apiHarness.agent.setupAntigravityHandlers({ ipcMain })
  assert.deepEqual(await apiHarness.invoke(ANTIGRAVITY_CHANNELS.LOGOUT), { ok: false, reason: 'account_mode_required' })

  const logoutCalls = []
  const windowCalls = []
  let loggedIn = true
  const h = harness({
    authMode: 'account',
    getFullEnvImpl: () => ({ GEMINI_API_KEY: 'inherited-secret', PATH: 'fixture' }),
    probeLoginStatusImpl: async () => ({ loggedIn, status: loggedIn ? 'logged_in' : 'logged_out', account: 'user@example.com' }),
    logoutImpl: async (executablePath, options) => {
      logoutCalls.push({ executablePath, env: options.env })
      loggedIn = false
      return { ok: true, status: 'logged_out' }
    },
    authWindowOpenerFactory: () => ({
      openAntigravityAuthWindow: url => { windowCalls.push(['open', url]); return { ok: true, reused: false } },
      closeAntigravityAuthWindow: () => { windowCalls.push(['close']) },
    }),
  })
  h.agent.setupAntigravityHandlers({ ipcMain })
  const status = await h.invoke(ANTIGRAVITY_CHANNELS.GET_LOGIN_STATUS)
  assert.equal(status.loggedIn, true)
  assert.equal(status.account, 'user@example.com')
  const openResult = await h.invoke(ANTIGRAVITY_CHANNELS.OPEN_AUTH_WINDOW, 'https://accounts.google.com/o/oauth2/auth')
  assert.deepEqual(openResult, { ok: true, reused: false })
  assert.deepEqual(windowCalls[0], ['open', 'https://accounts.google.com/o/oauth2/auth'])
  const result = await h.invoke(ANTIGRAVITY_CHANNELS.LOGOUT)
  assert.deepEqual(result, { ok: true, loggedIn: false })
  assert.equal(logoutCalls.length, 1)
  assert.equal(logoutCalls[0].executablePath, '/agy')
  for (const key of Object.keys(logoutCalls[0].env)) assert.doesNotMatch(key, /^(gemini_api_key|google_gemini_base_url)$/i)
  assert.equal(logoutCalls[0].env.PATH, 'fixture')
  assert.ok(windowCalls.some(([kind]) => kind === 'close'), 'successful logout closes the auth window')
  // 已经登出：直接返回 alreadyLoggedOut，不再调用 CLI
  assert.deepEqual(await h.invoke(ANTIGRAVITY_CHANNELS.LOGOUT), { ok: true, alreadyLoggedOut: true, loggedIn: false })
  assert.equal(logoutCalls.length, 1)
})

test('agent: AGY runtime default run mode is host auto while explicit native modes still pass through', async () => {
  const conf = memoryConf()
  const config = createAntigravityRuntimeConfig({ conf, repository: { read: async () => null } })
  assert.equal((await config.readRequestRuntime()).runMode, 'auto')
  assert.equal((await config.readPublicConfig()).runMode, 'auto')
  config.writeAuthMode('account')
  assert.equal((await config.readRequestRuntime()).runMode, 'auto')
  await config.writeApiConfig({ runMode: 'default' })
  assert.equal((await config.readRequestRuntime()).runMode, 'default', 'explicit default is preserved')
  await config.writeApiConfig({ runMode: 'accept-edits' })
  assert.equal((await config.readRequestRuntime()).runMode, 'accept-edits', 'account mode preserves an explicit native selection')
})
