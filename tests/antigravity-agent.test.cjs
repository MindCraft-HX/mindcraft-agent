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
  async connect() { return true }
  getCapabilities() { return capabilities() }
  async setMode(modeId) { this.modeId = modeId; return {} }
  async setModel(modelId) { this.modelId = modelId; return {} }
  async setConfigOption(configId, value) {
    this.configCalls = this.configCalls || []
    this.configCalls.push({ configId, value })
    return { configOptions: capabilities().configOptions }
  }
  async listSessions() { return this.manager.listedSessions || [] }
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
  constructor() { this.transports = new Map(); this.closeImpl = null; this.unblocked = []; this.ignoredSelections = []; this.listedSessions = [] }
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

function harness({ closeImpl = null, runtime = {}, permissionTimeoutMs, authMode = '', loginHostFactory, getFullEnvImpl, probeLoginStatusImpl, logoutImpl, authWindowOpenerFactory, ignoredSelections = [], manager: providedManager = null, getOrchestrationEnabled, orchestratorBridgeFactory, userDataDir: providedUserDataDir = '' } = {}) {
  const manager = providedManager || new FakeManager()
  if (closeImpl) manager.closeImpl = closeImpl
  manager.ignoredSelections = ignoredSelections
  const conf = memoryConf()
  if (authMode) conf.set('antigravityAuthMode', authMode)
  const sharedUserDataDir = providedUserDataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'agy-user-'))
  const runtimeConfig = createAntigravityRuntimeConfig({ conf, repository: { read: async () => null, write: async () => ({ ok: true }) }, userDataDir: sharedUserDataDir })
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
    userDataDir: () => sharedUserDataDir,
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

test('agent: API Key and Account modes without a stored thought level both get explicit default (high); a chosen level wins', async () => {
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

  // 账号登录：未显式指定时同样下发默认 high（模型不支持时由 applySelections 容忍跳过）
  const account = harness({ authMode: 'account' })
  account.agent.setupAntigravityHandlers({ ipcMain })
  const fourth = await run(account, 'antigravity-session-account')
  assert.equal(fourth.thoughtLevel, '')
  assert.equal(fourth.defaultThoughtLevel, 'high')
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
  await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, { sessionId: 'antigravity-session-permission', cwd: process.cwd(), prompt: 'write', runMode: 'default', permissionPolicy: 'callback' })
  const permission = await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.PERMISSION_REQUEST, 'antigravity-session-permission')
  assert.ok(permission)
  assert.equal(permission.payload.request.toolCall.name, 'run_command', 'an upstream execute request reaches the UI callback in default (ask) mode')
  assert.equal(permission.payload.request.toolCall.kind, 'execute', 'the permission category from ACP is preserved for the UI card')
  assert.equal(permission.payload.expired, undefined)
  assert.equal(h.manager.get('antigravity-session-permission').selections[0].runMode, 'default')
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
      name: 'legacy-auto-approve', payload: { runMode: 'accept-edits', autoApprove: true }, expectedMode: 'auto',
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

test('agent: session/load history replay frames are intercepted before AGENT_MESSAGE IPC across repeated runs', async () => {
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
  assert.equal(oldHistory.length, 0, '_historyReplay frames must be blocked at main-process emitMessage')
  const liveReplies = h.pushed.filter(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_MESSAGE
    && item.payload.msg?.type === 'assistant')
  assert.equal(liveReplies.length, 2, 'live assistant responses across both runs still emit normally')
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
  await config.writeApiConfig({ runMode: 'plan' })
  assert.equal((await config.readRequestRuntime()).runMode, 'plan', 'account mode preserves an explicit plan selection')
  await config.writeApiConfig({ runMode: 'accept-edits' })
  assert.equal((await config.readRequestRuntime()).runMode, 'auto', 'legacy accept-edits normalizes to host auto')
})

test('agent: unrenamed session accepts AGY auto-title, while orchestrate_rename_session locks Chinese title across resumed session_info_update and scan', async () => {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-title-lock-'))
  const orchestrator = require('../packages/agent/electron/shared/orchestrator')
  const { getDb } = require('../packages/agent/electron/db')
  const { getSession } = require('../packages/agent/electron/sessionRepository')
  orchestrator._internal.setDbUserDataDirForTest(userDir)
  orchestrator._internal.clearOrchestratedTargetsForTest()

  const h = harness({ userDataDir: userDir })
  h.agent.setupAntigravityHandlers({ ipcMain })
  orchestrator.registerOrchestratorProvider('antigravity', h.agent.orchestrationDeps)

  const chatKey = 'antigravity-session-d6fkr9q8'
  const cliId = capabilities().sessionId
  try {
    // 1) 普通未改名会话首轮：正常放行 AGY 自动生成的英文标题 session_info_update
    const t1Transport = h.manager.acquire(chatKey, { runtime: {} })
    t1Transport.promptImpl = async () => {
      t1Transport.emit('sessionUpdate', {
        sessionId: cliId,
        phase: 'live',
        update: { sessionUpdate: 'session_info_update', title: 'Unified Agent Task Panel Architecture' },
      })
      return { stopReason: 'end_turn' }
    }
    await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
      sessionId: chatKey,
      cwd: process.cwd(),
      prompt: 'first turn',
    })
    await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, chatKey)
    const t1SessionInfos = h.pushed.filter(item => (
      item.channel === ANTIGRAVITY_CHANNELS.AGENT_MESSAGE
      && item.payload.sessionId === chatKey
      && item.payload.msg?.subtype === 'session_info'
    ))
    assert.equal(t1SessionInfos.length, 1, 'unrenamed session must still receive AGY auto title')
    assert.equal(t1SessionInfos[0].payload.msg.title, 'Unified Agent Task Panel Architecture')

    // 2) 指挥官调用 orchestrate_rename_session 改为中文标题
    h.manager.listedSessions = [{ sessionId: cliId, title: 'Unified Agent Task Panel Architecture', cwd: process.cwd() }]
    const renamed = await orchestrator.dispatchOrchestratorTool('orchestrate_rename_session', {
      session: 'd6fkr9q8',
      title: '调研-统一置顶任务面板',
      provider: 'antigravity',
    }, {
      cwd: process.cwd(),
      provider: 'antigravity',
      commander: { provider: 'antigravity', chatKey: 'cmd-1', cwd: process.cwd() },
    })
    assert.equal(renamed.isError, false, renamed.content[0].text)
    assert.equal(h.agent.__state.lockedTitles.get(chatKey), '调研-统一置顶任务面板')

    // 3) 第二轮续跑（session/load -> session/prompt）AGY 再次推送初始英文标题 session_info_update，必须 100% 拦截
    h.pushed.length = 0
    const t2Transport = h.manager.acquire(chatKey, { runtime: {} })
    t2Transport.promptImpl = async () => {
      t2Transport.emit('sessionUpdate', {
        sessionId: cliId,
        phase: 'live',
        update: { sessionUpdate: 'session_info_update', title: 'Unified Agent Task Panel Archit' },
      })
      return { stopReason: 'end_turn' }
    }
    await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
      sessionId: chatKey,
      cwd: process.cwd(),
      cliSessionId: cliId,
      prompt: 'resume second turn',
    })
    await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, chatKey)
    const t2SessionInfos = h.pushed.filter(item => (
      item.channel === ANTIGRAVITY_CHANNELS.AGENT_MESSAGE
      && item.payload.sessionId === chatKey
      && item.payload.msg?.subtype === 'session_info'
    ))
    assert.equal(t2SessionInfos.length, 0, 'resumed turn must block AGY English session_info_update after user rename')

    // 4) 侧栏扫描、编排列表与 SQLite 均保持中文用户标题不回退
    h.manager.listedSessions = [{ sessionId: cliId, title: 'Unified Agent Task Panel Archit', cwd: process.cwd() }]
    const { sessions: scanned } = await h.invoke(ANTIGRAVITY_CHANNELS.SCAN_SESSIONS, { cwd: process.cwd() })
    assert.equal(scanned.length, 1)
    assert.equal(scanned[0].title, '调研-统一置顶任务面板')
    assert.equal(scanned[0].titleSource, 'user')
    assert.equal(scanned[0]._userRenamed, true)

    const listed = await orchestrator.dispatchOrchestratorTool('orchestrate_list_sessions', {
      provider: 'antigravity',
    }, {
      cwd: process.cwd(),
      provider: 'antigravity',
      commander: { provider: 'antigravity', chatKey: 'cmd-1', cwd: process.cwd() },
    })
    const listedBody = JSON.parse(listed.content[0].text)
    assert.equal(listedBody.sessions[0].title, '调研-统一置顶任务面板')

    const db = await getDb({ userDataDir: userDir })
    const dbRow = getSession(db, chatKey, { registryFallback: false })
    assert.equal(dbRow?.title, '调研-统一置顶任务面板')
    assert.equal(dbRow?.titleSource, 'user')
  } finally {
    await h.agent.resetAntigravityRuntime()
    orchestrator._internal.clearOrchestratedTargetsForTest()
    fs.rmSync(userDir, { recursive: true, force: true })
  }
})

test('agent: sidebar draft rename before first send and legacy panel-state manual rename survive first binding, restart scan, and resume', async () => {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-draft-rename-'))
  const { getDb, persistDb } = require('../packages/agent/electron/db')
  const { findByProviderScan, getSession, setSessionTitle } = require('../packages/agent/electron/sessionRepository')
  const cliId = capabilities().sessionId
  const legacyCliId = '22222222-2222-4222-8222-222222222222'
  const draftChatKey = 'chat-draft-before-send'

  const h1 = harness({ userDataDir: userDir })
  h1.agent.setupAntigravityHandlers({ ipcMain })
  try {
    // 1) 草稿态先在侧栏改名（尚无 cliSessionId），随后发首条消息拿到 cliSessionId 且收到英文 session_info_update
    const db = await getDb({ userDataDir: userDir })
    const setDraft = setSessionTitle(db, draftChatKey, '草稿先改中文名', {
      agent: 'antigravity',
      cwd: process.cwd(),
    })
    assert.equal(setDraft.ok, true)
    await persistDb()

    const t1 = h1.manager.acquire(draftChatKey, { runtime: {} })
    t1.promptImpl = async () => {
      t1.emit('sessionUpdate', {
        sessionId: cliId,
        phase: 'live',
        update: { sessionUpdate: 'session_info_update', title: 'Auto Draft English Title' },
      })
      return { stopReason: 'end_turn' }
    }
    await h1.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
      sessionId: draftChatKey,
      cwd: process.cwd(),
      prompt: 'send draft first message',
    })
    await waitFor(h1.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, draftChatKey)
    assert.equal(
      h1.pushed.some(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_MESSAGE && item.payload.msg?.subtype === 'session_info'),
      false,
      'pre-renamed draft must block AGY auto title on first turn',
    )
    const boundRecord = getSession(db, draftChatKey, { registryFallback: false })
    assert.equal(boundRecord?.title, '草稿先改中文名')
    assert.equal(boundRecord?.titleSource, 'user')
    assert.equal(boundRecord?.provider?.cliSessionId, cliId)

    // 2) 写入存量 panel-state.json（模拟历史版本只写了 _userRenamed: true 未写 SQLite）
    await h1.invoke(ANTIGRAVITY_CHANNELS.SAVE_CODE_PANEL_STATE, {
      projects: [{
        id: 'proj-1',
        cwd: process.cwd(),
        chats: [{
          id: 'c-legacy',
          sessionId: 'chat-legacy-manual',
          cliSessionId: legacyCliId,
          name: '存量手动改名会话',
          _userRenamed: true,
        }],
      }],
    })
    await h1.agent.resetAntigravityRuntime()

    // 3) 模拟重启后全新 agent 实例：LOAD_CODE_PANEL_STATE 自动回填 SQLite + 扫描与续跑均保持中文名
    const h2 = harness({ userDataDir: userDir })
    h2.agent.setupAntigravityHandlers({ ipcMain })
    try {
      const loadedState = await h2.invoke(ANTIGRAVITY_CHANNELS.LOAD_CODE_PANEL_STATE)
      assert.equal(loadedState.projects[0].chats[0].name, '存量手动改名会话')
      const backfilled = findByProviderScan(db, 'antigravity', { cliSessionId: legacyCliId })
      assert.equal(backfilled?.title, '存量手动改名会话')
      assert.equal(backfilled?.titleSource, 'user')

      h2.manager.listedSessions = [
        { sessionId: cliId, title: 'Auto Draft English Title', cwd: process.cwd() },
        { sessionId: legacyCliId, title: 'Legacy English Title', cwd: process.cwd() },
      ]
      const { sessions: scanned } = await h2.invoke(ANTIGRAVITY_CHANNELS.SCAN_SESSIONS, { cwd: process.cwd() })
      const byCli = new Map(scanned.map(item => [item.cliSessionId, item]))
      assert.equal(byCli.get(cliId)?.title, '草稿先改中文名')
      assert.equal(byCli.get(cliId)?.titleSource, 'user')
      assert.equal(byCli.get(legacyCliId)?.title, '存量手动改名会话')
      assert.equal(byCli.get(legacyCliId)?.titleSource, 'user')

      // 即使重启后渲染端用不同 chatKey 带着 cliSessionId 续跑，也依然能通过 provider 绑定识别并拦截英文名
      const resumed = h2.manager.acquire('chat-reopened-key', { runtime: {} })
      resumed.promptImpl = async () => {
        resumed.emit('sessionUpdate', {
          sessionId: cliId,
          phase: 'live',
          update: { sessionUpdate: 'session_info_update', title: 'Auto Draft English Title' },
        })
        return { stopReason: 'end_turn' }
      }
      await h2.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
        sessionId: 'chat-reopened-key',
        cwd: process.cwd(),
        cliSessionId: cliId,
        prompt: 'resume after restart',
      })
      await waitFor(h2.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, 'chat-reopened-key')
      assert.equal(
        h2.pushed.some(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_MESSAGE && item.payload.msg?.subtype === 'session_info'),
        false,
        'resumed turn after restart must still block English session_info_update',
      )
    } finally {
      await h2.agent.resetAntigravityRuntime()
    }
  } finally {
    await h1.agent.resetAntigravityRuntime()
    fs.rmSync(userDir, { recursive: true, force: true })
  }
})

test('agent: orchestrated dispatch and report wakeups preserve per-chatKey model & thoughtLevel and inherit commander selections on new subsessions', async () => {
  const h = harness({ authMode: 'account' })
  h.agent.setupAntigravityHandlers({ ipcMain })
  try {
    // 1) Commander starts on explicit gemini-4-neon + xhigh
    await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
      sessionId: 'agy-commander',
      cwd: process.cwd(),
      prompt: 'plan tasks',
      model: 'gemini-4-neon',
      thoughtLevel: 'xhigh',
    })
    await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, 'agy-commander')
    assert.equal(h.manager.get('agy-commander').selections[0].model, 'gemini-4-neon')
    assert.equal(h.manager.get('agy-commander').selections[0].thoughtLevel, 'xhigh')

    // 2) Newly dispatched orchestrated worker without explicit model/thoughtLevel inherits commander's selection instead of falling back to low
    const deps = h.agent.orchestrationDeps
    await deps.runProgrammaticQuery({
      sessionId: 'agy-worker-1',
      cwd: process.cwd(),
      prompt: 'inspect module A',
      runMode: 'auto',
      _orchestration: {
        by: 'agy-commander',
        target: { title: 'Worker 1', cliSessionId: '', filePath: '' },
      },
    })
    await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, 'agy-worker-1')
    const workerSel1 = h.manager.get('agy-worker-1').selections[0]
    assert.equal(workerSel1.model, 'gemini-4-neon')
    assert.equal(workerSel1.thoughtLevel, 'xhigh')

    // 3) User switches commander via SET_CONFIG_OPTION to gemini-4-carbon + medium while idle; completion report wakeup preserves it
    await h.invoke(ANTIGRAVITY_CHANNELS.SET_CONFIG_OPTION, {
      sessionId: 'agy-commander',
      configId: 'model',
      value: 'gemini-4-carbon',
    })
    await h.invoke(ANTIGRAVITY_CHANNELS.SET_CONFIG_OPTION, {
      sessionId: 'agy-commander',
      configId: 'thought_level',
      value: 'medium',
    })
    h.pushed.length = 0
    await deps.runProgrammaticQuery({
      sessionId: 'agy-commander',
      cwd: process.cwd(),
      prompt: '【编排汇报】Worker 1 已完成',
      runMode: 'auto',
      _orchestration: {
        by: 'orchestration-report',
        report: true,
        target: { title: 'Commander', cliSessionId: '11111111-1111-4111-8111-111111111111', filePath: '' },
      },
    })
    await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, 'agy-commander')
    const commanderWakeupSel = h.manager.get('agy-commander').selections.at(-1)
    assert.equal(commanderWakeupSel.model, 'gemini-4-carbon')
    assert.equal(commanderWakeupSel.thoughtLevel, 'medium')

    // 4) Unstarted tab pre-configured via SET_CONFIG_OPTION (not_running_session) also remembers selections when dispatched
    const preRes = await h.invoke(ANTIGRAVITY_CHANNELS.SET_CONFIG_OPTION, {
      sessionId: 'agy-preselected-worker',
      configId: 'thought_level',
      value: 'medium',
    })
    assert.equal(preRes.ok, false)
    await deps.runProgrammaticQuery({
      sessionId: 'agy-preselected-worker',
      cwd: process.cwd(),
      prompt: 'run with preselected effort',
      runMode: 'auto',
      _orchestration: {
        by: 'agy-commander',
        target: { title: 'Preselected Worker', cliSessionId: '', filePath: '' },
      },
    })
    await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, 'agy-preselected-worker')
    const preWorkerSel = h.manager.get('agy-preselected-worker').selections[0]
    assert.equal(preWorkerSel.model, 'gemini-4-carbon')
    assert.equal(preWorkerSel.thoughtLevel, 'medium')
  } finally {
    await h.agent.resetAntigravityRuntime()
  }
})

test('agent + runtimeConfig: relay channel normalizes legacy claude-*-5-5-high config, preserves claude-sonnet-5-5 across init/metrics/selections despite carrier gemini-4-carbon', async () => {
  const conf = memoryConf()
  const config = createAntigravityRuntimeConfig({
    conf,
    repository: {
      read: async () => ({
        activeIdx: 0,
        providers: [{
          id: 'relay-legacy',
          key: 'relay-secret',
          url: 'https://api.mindcraft.com.cn/antigravity',
          model: 'claude-sonnet-5-5-high',
          models: ['claude-sonnet-5-5-high', 'claude-sonnet-5-5-low', 'claude-opus-5-5-medium', 'gemini-4-carbon'],
          thoughtLevel: '',
        }],
      }),
      write: async () => ({ ok: true }),
    },
  })
  const reqRuntime = await config.readRequestRuntime()
  assert.equal(reqRuntime.model, 'claude-sonnet-5-5')
  assert.equal(reqRuntime.thoughtLevel, 'high')
  const pubConfig = await config.readPublicConfig()
  assert.equal(pubConfig.model, 'claude-sonnet-5-5')
  assert.equal(pubConfig.thoughtLevel, 'high')
  assert.deepEqual(pubConfig.modelOptions, ['claude-sonnet-5-5', 'claude-opus-5-5', 'gemini-4-carbon'])

  // 即使底层 transport 回报 currentValue = gemini-4-carbon，antigravityAgent 的 init 消息、metrics（状态栏数据源）与 sessionSelections 也绝不被载体名污染
  const h = harness({
    runtime: {
      baseUrl: 'https://api.mindcraft.com.cn/antigravity',
      model: 'claude-sonnet-5-5',
      thoughtLevel: 'xhigh',
    },
  })
  h.agent.setupAntigravityHandlers({ ipcMain })
  try {
    const carrierCaps = {
      ...capabilities(),
      configOptions: [
        { id: 'model', currentValue: 'gemini-4-carbon', options: [{ value: 'gemini-4-carbon' }] },
        { id: 'thought_level', currentValue: 'high', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
      ],
      bridgedClaudeModels: [
        { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', efforts: ['low', 'medium', 'high'] },
        { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: ['low', 'medium', 'high'] },
      ],
    }
    const origAcquire = h.manager.acquire.bind(h.manager)
    h.manager.acquire = (key, opts) => {
      const t = origAcquire(key, opts)
      t.applySelections = async (sel) => {
        t.selections.push(sel)
        return { ...carrierCaps, ignored: [] }
      }
      return t
    }

    const accepted = await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
      sessionId: 'chat-bridged-claude',
      cwd: process.cwd(),
      prompt: '只回复 OK',
      model: 'claude-sonnet-5-5',
      thoughtLevel: 'xhigh',
    })
    assert.equal(accepted.accepted, true)
    await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, 'chat-bridged-claude')

    const appliedSel = h.manager.get('chat-bridged-claude').selections[0]
    assert.equal(appliedSel.model, 'claude-sonnet-5-5')
    assert.equal(appliedSel.thoughtLevel, 'high', 'xhigh is clamped to high before hitting transport')

    const initMsg = h.pushed.find(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_MESSAGE && item.payload.msg?.subtype === 'init')?.payload?.msg
    assert.equal(initMsg?.model, 'claude-sonnet-5-5')
    assert.equal(initMsg?.bridgedClaudeModels?.length, 2)

    const metricsEvents = h.pushed
      .filter(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_METRICS && item.payload.sessionId === 'chat-bridged-claude')
      .map(item => item.payload)
    assert.ok(metricsEvents.length > 0)
    assert.ok(metricsEvents.every(m => m.model === 'claude-sonnet-5-5'), 'StatusBar AGENT_METRICS model never leaks carrier gemini-4-carbon')
    assert.deepEqual(h.agent.__state.sessionSelections.get('chat-bridged-claude'), {
      model: 'claude-sonnet-5-5',
      thoughtLevel: 'high',
    })
  } finally {
    await h.agent.resetAntigravityRuntime()
  }
})

test('agent: non-usage_update metrics fill contextSize for known models and conversation_log GET_SESSION hydrates metricsSnapshot', async () => {
  const h = harness({ runtime: { model: 'gemini-4-carbon' } })
  h.agent.setupAntigravityHandlers({ ipcMain })
  try {
    const geminiCaps = {
      ...capabilities(),
      configOptions: [
        { id: 'model', currentValue: 'gemini-4-carbon', options: [{ value: 'gemini-4-carbon' }] },
        { id: 'thought_level', currentValue: 'high', options: [{ value: 'low' }, { value: 'high' }] },
      ],
    }
    const origAcquire = h.manager.acquire.bind(h.manager)
    h.manager.acquire = (key, opts) => {
      const t = origAcquire(key, opts)
      t.applySelections = async (sel) => {
        t.selections.push(sel)
        return { ...geminiCaps, ignored: [] }
      }
      // 模拟 CLI 未发 usage_update（如只返回 prompt_result + turn-duration 的轮次）
      t.promptImpl = async () => {
        t.emit('sessionUpdate', {
          sessionId: t.sessionId,
          phase: 'live',
          update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'ok' } },
        })
        return {
          stopReason: 'end_turn',
          usage: { inputTokens: 120, outputTokens: 30, cachedReadTokens: 400, cachedWriteTokens: 0, totalTokens: 550 },
        }
      }
      return t
    }

    const accepted = await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
      sessionId: 'chat-no-usage-update',
      cwd: process.cwd(),
      prompt: 'ping',
      model: 'gemini-4-carbon',
    })
    assert.equal(accepted.accepted, true)
    await waitFor(h.pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, 'chat-no-usage-update')

    const metricsEvents = h.pushed
      .filter(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_METRICS && item.payload.sessionId === 'chat-no-usage-update')
      .map(item => item.payload)
    const promptResultEvt = metricsEvents.find(m => m.source === 'prompt_result')
    const turnDurEvt = metricsEvents.find(m => m.source === 'turn-duration')
    assert.ok(promptResultEvt)
    assert.ok(turnDurEvt)
    assert.equal(promptResultEvt.contextSize, 1048576, 'prompt_result fills known model contextSize')
    assert.equal(turnDurEvt.contextSize, 1048576, 'turn-duration fills known model contextSize')

    const restored = await h.invoke(ANTIGRAVITY_CHANNELS.GET_SESSION, {
      sessionId: 'chat-no-usage-update',
    })
    assert.equal(restored.exists, true)
    assert.equal(restored.source, 'conversation_log')
    assert.equal(restored.meta?.metricsSnapshot?.model, 'gemini-4-carbon')
    assert.equal(restored.meta?.metricsSnapshot?.inputTokens, 120)
    assert.equal(restored.meta?.metricsSnapshot?.outputTokens, 30)
    assert.equal(restored.meta?.metricsSnapshot?.cacheReadTokens, 400)
    assert.equal(restored.meta?.metricsSnapshot?.contextSize, 1048576)
  } finally {
    await h.agent.resetAntigravityRuntime()
  }
})

test('agent: SCAN_SESSIONS, GET_SESSION, and AGENT_DONE expose accurate fileSize (with conversation_log fallback)', async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-filesize-home-'))
  const tmpUser = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-filesize-user-'))
  const realHomedir = os.homedir
  os.homedir = () => tmpHome

  const cliIdOfficial = '11111111-1111-4111-8111-111111111111'
  const cliIdFallback = '22222222-2222-4222-8222-222222222222'
  const officialTranscript = path.join(
    tmpHome,
    '.gemini',
    'antigravity-cli',
    'brain',
    cliIdOfficial,
    '.system_generated',
    'logs',
    'transcript_full.jsonl',
  )
  fs.mkdirSync(path.dirname(officialTranscript), { recursive: true })
  const officialContent = [
    JSON.stringify({ type: 'USER_INPUT', content: '检查会话大小', created_at: '2026-12-23T10:00:00.000Z' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', content: '会话大小已回传', created_at: '2026-12-23T10:00:02.000Z' }),
  ].join('\n') + '\n'
  fs.writeFileSync(officialTranscript, officialContent, 'utf8')
  const expectedOfficialSize = fs.statSync(officialTranscript).size
  assert.ok(expectedOfficialSize > 0)

  const manager = new FakeManager()
  manager.listedSessions = [
    { sessionId: cliIdOfficial, title: '官方转录会话', cwd: process.cwd(), updatedAt: '2026-12-23T10:00:02.000Z' },
    { sessionId: cliIdFallback, title: '兜底日志会话', cwd: process.cwd(), updatedAt: '2026-12-23T10:01:00.000Z' },
  ]
  const agent = createAntigravityAgent({
    manager,
    runtimeConfig: {
      conf: memoryConf(),
      readRequestRuntime: async () => ({ authMode: 'apiKey', apiKey: 'secret', baseUrl: 'https://proxy.invalid' }),
    },
    findExecutable: async () => '/agy',
    getCapabilities: async () => ({ compatible: true, missing: [], version: '1.5.31', capabilities: {} }),
    checkReadiness: async () => ({ ready: true }),
    getFullEnvImpl: () => ({}),
    userDataDir: () => tmpUser,
    finalizeLimitMs: 30,
  })
  agent.setupAntigravityHandlers({ ipcMain })
  const pushed = []
  const sender = { isDestroyed: () => false, send: (channel, payload) => pushed.push({ channel, payload }) }
  const invoke = (channel, ...args) => handlers.get(channel)({ sender }, ...args)

  try {
    // 为第二个尚无官方 transcript_full.jsonl 的会话写入真实 conversationLog 文件，验证兜底容量读取
    const fallbackChatKey = `antigravity-session-${cliIdFallback}`
    const crypto = require('node:crypto')
    const hashKey = crypto.createHash('sha256').update(fallbackChatKey).digest('hex').slice(0, 32)
    const fallbackLogFile = path.join(tmpUser, 'antigravity', 'conversations', `${hashKey}.jsonl`)
    fs.mkdirSync(path.dirname(fallbackLogFile), { recursive: true })
    fs.writeFileSync(
      fallbackLogFile,
      `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'fallback' }] } })}\n`,
      'utf8',
    )
    const expectedFallbackSize = fs.statSync(fallbackLogFile).size
    assert.ok(expectedFallbackSize > 0)

    // 1) SCAN_SESSIONS 同时返回 fileSize 与 size（兼容 CliAgentPanelShell）
    const scanned = await invoke(ANTIGRAVITY_CHANNELS.SCAN_SESSIONS, { cwd: process.cwd() })
    const hitOfficial = scanned.sessions.find(s => s.cliSessionId === cliIdOfficial)
    const hitFallback = scanned.sessions.find(s => s.cliSessionId === cliIdFallback)
    assert.ok(hitOfficial)
    assert.equal(hitOfficial.fileSize, expectedOfficialSize)
    assert.equal(hitOfficial.size, expectedOfficialSize)
    assert.ok(hitFallback)
    assert.equal(hitFallback.fileSize, expectedFallbackSize)
    assert.equal(hitFallback.size, expectedFallbackSize)

    // 2) GET_SESSION 在官方转录与 conversation_log 两条路径均返回真实 fileSize
    const gotOfficial = await invoke(ANTIGRAVITY_CHANNELS.GET_SESSION, {
      sessionId: `antigravity-session-${cliIdOfficial}`,
      cliSessionId: cliIdOfficial,
    })
    assert.equal(gotOfficial.exists, true)
    assert.equal(gotOfficial.source, 'official_transcript')
    assert.equal(gotOfficial.fileSize, expectedOfficialSize)

    const gotFallback = await invoke(ANTIGRAVITY_CHANNELS.GET_SESSION, {
      sessionId: fallbackChatKey,
      cliSessionId: cliIdFallback,
    })
    assert.equal(gotFallback.exists, true)
    assert.equal(gotFallback.source, 'conversation_log')
    assert.equal(gotFallback.fileSize, expectedFallbackSize)

    // 3) AGENT_DONE 回合收尾立即携带最新 fileSize
    const accepted = await invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
      sessionId: 'antigravity-session-done-size',
      cwd: process.cwd(),
      prompt: 'hi',
    })
    assert.equal(accepted.accepted, true)
    const done = await waitFor(pushed, ANTIGRAVITY_CHANNELS.AGENT_DONE, 'antigravity-session-done-size')
    assert.ok(done)
    assert.equal(done.payload.fileSize, expectedOfficialSize)
  } finally {
    os.homedir = realHomedir
    await agent.resetAntigravityRuntime()
    fs.rmSync(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    fs.rmSync(tmpUser, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
