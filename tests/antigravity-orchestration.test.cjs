'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { spawn } = require('node:child_process')

const {
  AntigravityAcpTransport,
  AntigravityTransportManager,
} = require('../packages/agent/electron/antigravity/acpTransport')
const {
  buildAntigravityOrchestratorMcpServers,
  buildAntigravityOrchestratorSystemPrompt,
  isOrchestratorMcpServerName,
  orchestrationAllowsWrite,
  identifyOrchestratorMcpPermission,
  shouldAutoAllowOrchestratorPermission,
  ORCHESTRATOR_READ_TOOLS,
  ORCHESTRATOR_WRITE_TOOLS,
} = require('../packages/agent/electron/antigravity/orchestratorMcp')
const { buildOrchestratorInstructions } = require('../packages/agent/electron/shared/orchestrator')
const { startOrchestratorHttpBridge } = require('../packages/agent/electron/orchestratorBridge/httpServer')
const { createAcpSessionTransformer } = require('../packages/agent/electron/antigravity/acpSessionTransform')

const SERVER_SCRIPT = path.join(__dirname, '..', 'packages', 'agent', 'electron', 'orchestratorBridge', 'mcpStdioServer.js')

// ── 1. ACP stdio MCP 配置构造 ────────────────────────────────────────────────

test('orchestrator MCP server: ACP stdio uses {name,value}[] env and correct commander context', () => {
  const bridge = { port: 43123, token: 'test-token' }
  const servers = buildAntigravityOrchestratorMcpServers({ bridge, cwd: 'D:/proj-ag', chatKey: 'antigravity-session-cmd', orchestration: null })
  assert.equal(servers.length, 1)
  const server = servers[0]
  assert.equal(server.name, 'mindcraft-orchestrator')
  assert.equal(server.command, process.execPath)
  assert.deepEqual(server.args, [SERVER_SCRIPT])
  assert.ok(Array.isArray(server.env), 'ACP McpServerStdio.env must be an EnvVariable[] array')
  assert.ok(server.env.every(item => typeof item.name === 'string' && typeof item.value === 'string'))
  const env = Object.fromEntries(server.env.map(item => [item.name, item.value]))
  assert.equal(env.ELECTRON_RUN_AS_NODE, '1')
  assert.equal(env.ORCH_BRIDGE_PORT, '43123')
  assert.equal(env.ORCH_BRIDGE_TOKEN, 'test-token')
  const ctx = JSON.parse(env.ORCH_CTX)
  assert.deepEqual(ctx, {
    provider: 'antigravity',
    cwd: 'D:/proj-ag',
    commander: { provider: 'antigravity', chatKey: 'antigravity-session-cmd' },
    allowWrite: true,
    modelControl: true,
  })
  assert.equal('default_tools_approval_mode' in server, false, 'CodeX-only field must not leak into ACP')
})

test('orchestrator MCP server: worker turn allowWrite=false uses isolated readonly serverName, report turn restores write, ordinary turn writes', () => {
  const bridge = { port: 1, token: 't' }
  const buildServer = orchestration => {
    const [server] = buildAntigravityOrchestratorMcpServers({ bridge, cwd: 'D:/p', chatKey: 'k', orchestration })
    const ctx = JSON.parse(server.env.find(item => item.name === 'ORCH_CTX').value)
    return { server, ctx }
  }
  const ordinary = buildServer(null)
  assert.equal(ordinary.ctx.allowWrite, true)
  assert.equal(ordinary.server.name, 'mindcraft-orchestrator')

  const worker = buildServer({ by: 'claude-commander', target: {} })
  assert.equal(worker.ctx.allowWrite, false, 'orchestrated AGY worker must not write-dispatch recursively')
  assert.equal(worker.server.name, 'mindcraft-orchestrator-readonly', 'worker must isolate its lazy MCP schema directory from commander write tools')

  const report = buildServer({ by: 'orchestration-report', report: true, targets: [] })
  assert.equal(report.ctx.allowWrite, true)
  assert.equal(report.server.name, 'mindcraft-orchestrator')

  assert.equal(isOrchestratorMcpServerName('mindcraft-orchestrator'), true)
  assert.equal(isOrchestratorMcpServerName('mindcraft-orchestrator-readonly'), true)
  assert.equal(isOrchestratorMcpServerName('third-party'), false)
  assert.equal(orchestrationAllowsWrite({ by: 'x', report: false }), false)
  assert.equal(orchestrationAllowsWrite({ by: 'x', report: true }), true)
})

function mcpPermissionRequest({ serverName = 'mindcraft-orchestrator', toolName = 'orchestrate_list_sessions', name = 'call_mcp_tool', argsField = 'rawInput' } = {}) {
  const input = { ServerName: serverName, ToolName: toolName, Arguments: {} }
  return {
    id: 'perm-1',
    sessionId: 's-1',
    toolCall: {
      sessionUpdate: 'tool_call', toolCallId: 'call-1', name, status: 'pending', kind: 'execute',
      title: `MCP Tool ${toolName}`, [argsField]: input,
    },
    options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
    params: { _meta: { antigravity: { autoReview: { decision: 'escalated', mode: 'accept-edits', trigger: { type: 'default_fallback' } } } } },
  }
}

test('built-in orchestrator MCP permission identification is strict and never matches third-party tools', () => {
  assert.deepEqual(ORCHESTRATOR_READ_TOOLS, ['orchestrate_list_sessions', 'orchestrate_status'])
  assert.deepEqual(ORCHESTRATOR_WRITE_TOOLS, ['orchestrate_send', 'orchestrate_stop', 'orchestrate_rename_session', 'orchestrate_delete_session'])
  for (const serverName of ['mindcraft-orchestrator', 'mindcraft-orchestrator-readonly']) {
    for (const toolName of ORCHESTRATOR_READ_TOOLS) {
      const identified = identifyOrchestratorMcpPermission(mcpPermissionRequest({ serverName, toolName }))
      assert.deepEqual(identified, { serverName, toolName, write: false })
      assert.equal(shouldAutoAllowOrchestratorPermission(mcpPermissionRequest({ serverName, toolName }), { orchestrationMcpInjected: true, allowWrite: false }), true)
      assert.equal(shouldAutoAllowOrchestratorPermission(mcpPermissionRequest({ serverName, toolName }), { orchestrationMcpInjected: true, allowWrite: true }), true)
      assert.equal(shouldAutoAllowOrchestratorPermission(mcpPermissionRequest({ serverName, toolName }), { orchestrationMcpInjected: false, allowWrite: true }), false)
    }
    for (const toolName of ORCHESTRATOR_WRITE_TOOLS) {
      const identified = identifyOrchestratorMcpPermission(mcpPermissionRequest({ serverName, toolName }))
      assert.equal(identified?.write, true)
      assert.equal(shouldAutoAllowOrchestratorPermission(mcpPermissionRequest({ serverName, toolName }), { orchestrationMcpInjected: true, allowWrite: true }), true)
      assert.equal(shouldAutoAllowOrchestratorPermission(mcpPermissionRequest({ serverName, toolName }), { orchestrationMcpInjected: true, allowWrite: false }), false, 'worker turns must not auto-allow write orchestration')
    }
  }
  // 实际 CLI payload 用 rawInput 或 args 均可识别；_meta 缺失也不影响。
  assert.equal(identifyOrchestratorMcpPermission(mcpPermissionRequest({ argsField: 'args' }))?.write, false)
  const withoutMeta = mcpPermissionRequest(); delete withoutMeta.params
  assert.equal(shouldAutoAllowOrchestratorPermission(withoutMeta, { orchestrationMcpInjected: true, allowWrite: false }), true)
  // 第三方 MCP、未知工具、伪造 ServerName/缺少字段、非 call_mcp_tool 一律不识别。
  assert.equal(identifyOrchestratorMcpPermission(mcpPermissionRequest({ serverName: 'third-party' })), null)
  assert.equal(identifyOrchestratorMcpPermission(mcpPermissionRequest({ toolName: 'third_party_ping' })), null)
  assert.equal(identifyOrchestratorMcpPermission(mcpPermissionRequest({ toolName: 'orchestrate_unknown' })), null)
  assert.equal(identifyOrchestratorMcpPermission(mcpPermissionRequest({ name: 'orchestrate_list_sessions' })), null)
  const missing = mcpPermissionRequest(); delete missing.toolCall.rawInput.ServerName
  assert.equal(identifyOrchestratorMcpPermission(missing), null)
  const malformed = mcpPermissionRequest(); malformed.toolCall.rawInput = { ServerName: 'mindcraft-orchestrator' }
  assert.equal(identifyOrchestratorMcpPermission(malformed), null)
  assert.equal(shouldAutoAllowOrchestratorPermission({ toolCall: { name: 'call_mcp_tool' } }, { orchestrationMcpInjected: true, allowWrite: true }), false)
})

// ── 2. stdio MCP server 进程级协议与 fail-closed ────────────────────────────

async function startBridgeRecorder() {
  const calls = []
  const bridge = await startOrchestratorHttpBridge({
    dispatch: async (tool, args, ctx) => {
      calls.push({ tool, args, ctx })
      return { content: [{ type: 'text', text: JSON.stringify({ tool, allowWrite: ctx.allowWrite }) }] }
    },
    describeTools: allowWrite => [
      { name: 'orchestrate_list_sessions', write: false },
      { name: 'orchestrate_status', write: false },
      ...(allowWrite ? [{ name: 'orchestrate_send', write: true }] : []),
    ],
    describeInstructions: buildOrchestratorInstructions,
    log: () => {},
  })
  return { bridge, calls }
}

function spawnStdioServer(env) {
  return spawn(process.execPath, [SERVER_SCRIPT], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
}

function createStdioClient(child) {
  let buffer = ''
  const pending = new Map()
  const waiters = []
  child.stdout.on('data', chunk => {
    buffer += chunk
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (!line) continue
      const message = JSON.parse(line)
      if (message.id != null && pending.has(message.id)) {
        const resolve = pending.get(message.id)
        pending.delete(message.id)
        resolve(message)
      } else {
        waiters.forEach(fn => fn(message))
      }
    }
  })
  function request(message) {
    return new Promise(resolve => {
      pending.set(message.id, resolve)
      child.stdin.write(`${JSON.stringify(message)}\n`)
    })
  }
  return { request, waiters }
}

test('stdio MCP server: allowWrite=false lists only read tools and forwards worker ctx', async () => {
  const { bridge, calls } = await startBridgeRecorder()
  const child = spawnStdioServer({
    ORCH_BRIDGE_PORT: String(bridge.port),
    ORCH_BRIDGE_TOKEN: bridge.token,
    ORCH_CTX: JSON.stringify({
      provider: 'antigravity', cwd: 'D:/proj-ag',
      commander: { provider: 'antigravity', chatKey: 'antigravity-session-worker' },
      allowWrite: false,
    }),
  })
  try {
    const client = createStdioClient(child)
    const init = await client.request({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } })
    assert.equal(init.result.protocolVersion, '2024-11-05')
    assert.equal(init.result.serverInfo.name, 'mindcraft-orchestrator')
    assert.match(init.result.instructions, /只读/)
    assert.match(init.result.instructions, /orchestrate_list_sessions/)
    const list = await client.request({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.deepEqual(list.result.tools.map(tool => tool.name), ['orchestrate_list_sessions', 'orchestrate_status'])
    const call = await client.request({
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'orchestrate_send', arguments: { session: 'other', prompt: 'recursive' } },
    })
    assert.equal(call.result.isError, undefined)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].tool, 'orchestrate_send')
    assert.equal(calls[0].ctx.provider, 'antigravity')
    assert.equal(calls[0].ctx.allowWrite, false, 'hidden write tool direct call must still carry allowWrite=false')
    const parsed = JSON.parse(call.result.content[0].text)
    assert.equal(parsed.allowWrite, false)
  } finally {
    child.stdin.end()
    child.kill()
    await bridge.stop()
  }
})

test('stdio MCP server: missing ORCH_CTX fails closed to read-only tools', async () => {
  const { bridge } = await startBridgeRecorder()
  const env = {
    ORCH_BRIDGE_PORT: String(bridge.port),
    ORCH_BRIDGE_TOKEN: bridge.token,
  }
  delete env.ORCH_CTX
  const child = spawnStdioServer(env)
  try {
    const client = createStdioClient(child)
    await client.request({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })
    const list = await client.request({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.deepEqual(list.result.tools.map(tool => tool.name), ['orchestrate_list_sessions', 'orchestrate_status'])
  } finally {
    child.stdin.end()
    child.kill()
    await bridge.stop()
  }
})

test('stdio MCP server: allowWrite=true lists write tools for user-driven AGY commander', async () => {
  const { bridge } = await startBridgeRecorder()
  const child = spawnStdioServer({
    ORCH_BRIDGE_PORT: String(bridge.port),
    ORCH_BRIDGE_TOKEN: bridge.token,
    ORCH_CTX: JSON.stringify({
      provider: 'antigravity', cwd: 'D:/proj-ag',
      commander: { provider: 'antigravity', chatKey: 'antigravity-session-user' },
      allowWrite: true,
    }),
  })
  try {
    const client = createStdioClient(child)
    const init = await client.request({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
    assert.match(init.result.instructions, /mindcraft-orchestrator/)
    assert.match(init.result.instructions, /orchestrate_send/)
    assert.match(init.result.instructions, /invoke_subagent/)
    const list = await client.request({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.deepEqual(list.result.tools.map(tool => tool.name), ['orchestrate_list_sessions', 'orchestrate_status', 'orchestrate_send'])
  } finally {
    child.stdin.end()
    child.kill()
    await bridge.stop()
  }
})

// ── 3. transport: mcpServers 透传、上下文指纹、普通 idle 看门狗 ──────────────

function transportSession() {
  return {
    sessionId: '11111111-1111-4111-8111-111111111111',
    models: { currentModelId: 'model-a-low', availableModels: [{ modelId: 'model-a-low' }] },
    modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] },
    configOptions: [
      { id: 'model', currentValue: 'model-a', options: [{ value: 'model-a' }] },
      { id: 'thought_level', currentValue: 'low', options: [{ value: 'low' }] },
    ],
  }
}

function createTransportClient({ loadError = null, agentCapabilities = {} } = {}) {
  class FakeClient extends EventEmitter {
    constructor() {
      super()
      this.connection = Object.assign(new EventEmitter(), {
        child: { stderr: new EventEmitter() },
        terminateCalls: 0,
        terminate() { this.terminateCalls += 1; return true },
      })
      this.permission = { cancelAll: () => 0 }
      this.state = transportSession()
      this.calls = []
      this.loadError = loadError
    }
    async initialize() { return { protocolVersion: 1, authMethods: [], agentCapabilities } }
    async authenticate() { return {} }
    async newSession(params) { this.calls.push(['new', params]); return this.state }
    async loadSession(params) {
      this.calls.push(['load', params])
      if (this.loadError) throw this.loadError
      return this.state
    }
    getSessionState() { return this.state }
    async prompt(params, options) {
      this.calls.push(['prompt', params])
      return new Promise((resolve, reject) => {
        this.promptResolve = resolve
        options.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError', code: 'ACP_ABORTED' })), { once: true })
      })
    }
    async cancelSession() { this.promptResolve?.({ stopReason: 'cancelled' }) }
    async close() { this.connection.emit('close', {}) }
  }
  return new FakeClient()
}

function makeTransport(client, options = {}) {
  return new AntigravityAcpTransport({
    executablePath: '/agy',
    runtime: { authMode: 'apiKey', apiKey: 'secret', baseUrl: 'https://proxy.invalid' },
    env: {},
    clientFactory: () => client,
    ...options,
  })
}

function mcpConfig(allowWrite) {
  return [{
    name: 'mindcraft-orchestrator',
    command: process.execPath,
    args: [SERVER_SCRIPT],
    env: [
      { name: 'ORCH_BRIDGE_PORT', value: '1234' },
      { name: 'ORCH_BRIDGE_TOKEN', value: 'token' },
      { name: 'ORCH_CTX', value: JSON.stringify({ provider: 'antigravity', cwd: '/w', commander: { provider: 'antigravity', chatKey: 'k' }, allowWrite }) },
    ],
  }]
}

test('transport: mcpServers pass verbatim through session/new, session/load and fallback new; default stays []', async () => {
  const freshClient = createTransportClient()
  const fresh = makeTransport(freshClient)
  await fresh.start({ cwd: '/w', readiness: { ready: true }, mcpServers: mcpConfig(true) })
  assert.deepEqual(freshClient.calls.find(call => call[0] === 'new')[1].mcpServers, mcpConfig(true))
  assert.equal(fresh.orchestrationMcpEnabled, true)

  const loadClient = createTransportClient()
  const resumed = makeTransport(loadClient)
  await resumed.start({ cwd: '/w', cliSessionId: 'existing', readiness: { ready: true }, mcpServers: mcpConfig(false) })
  assert.deepEqual(loadClient.calls.find(call => call[0] === 'load')[1].mcpServers, mcpConfig(false))
  assert.equal(loadClient.calls.some(call => call[0] === 'new'), false)

  const fallbackClient = createTransportClient({ loadError: Object.assign(new Error('gone'), { code: -32002 }) })
  const fallback = makeTransport(fallbackClient)
  await fallback.start({ cwd: '/w', cliSessionId: 'missing', resumeFallback: 'new', readiness: { ready: true }, mcpServers: mcpConfig(false) })
  assert.deepEqual(fallbackClient.calls.find(call => call[0] === 'new')[1].mcpServers, mcpConfig(false))

  const plainClient = createTransportClient()
  const plain = makeTransport(plainClient)
  await plain.start({ cwd: '/w', readiness: { ready: true } })
  assert.deepEqual(plainClient.calls.find(call => call[0] === 'new')[1].mcpServers, [])
})

test('transport: injects _meta.antigravity.systemPrompt.append only when ACP advertises capability and orchestration MCP is enabled', async () => {
  const cap = { _meta: { antigravity: { systemPrompt: { append: true } } } }
  const expectedPrompt = buildAntigravityOrchestratorSystemPrompt()
  assert.match(expectedPrompt, /mindcraft-orchestrator/)
  assert.match(expectedPrompt, /orchestrate_send/)
  assert.match(expectedPrompt, /invoke_subagent/)

  const newClient = createTransportClient({ agentCapabilities: cap })
  const fresh = makeTransport(newClient)
  await fresh.start({ cwd: '/w', readiness: { ready: true }, mcpServers: mcpConfig(true) })
  assert.deepEqual(newClient.calls.find(call => call[0] === 'new')[1]._meta, {
    antigravity: { systemPrompt: { append: expectedPrompt } },
  })

  const readonlyServers = [{ ...mcpConfig(false)[0], name: 'mindcraft-orchestrator-readonly' }]
  const loadClient = createTransportClient({ agentCapabilities: cap })
  const resumed = makeTransport(loadClient)
  await resumed.start({ cwd: '/w', cliSessionId: 'existing', readiness: { ready: true }, mcpServers: readonlyServers })
  assert.deepEqual(loadClient.calls.find(call => call[0] === 'load')[1]._meta, {
    antigravity: { systemPrompt: { append: expectedPrompt } },
  })
  assert.equal(resumed.orchestrationMcpEnabled, true)

  const disabledClient = createTransportClient({ agentCapabilities: cap })
  const disabled = makeTransport(disabledClient)
  await disabled.start({ cwd: '/w', readiness: { ready: true }, mcpServers: [] })
  assert.equal('_meta' in disabledClient.calls.find(call => call[0] === 'new')[1], false)
})

test('transport: MCP context changes replace the transport; OAuth block survives MCP context changes and clears on config update', async () => {
  const manager = new AntigravityTransportManager()
  const base = { executablePath: '/agy', runtime: { apiKey: 'secret', baseUrl: 'https://proxy' }, clientFactory: () => createTransportClient() }
  const first = manager.acquire('chat', { ...base, mcpServers: mcpConfig(true) })
  const same = manager.acquire('chat', { ...base, mcpServers: mcpConfig(true) })
  assert.equal(same, first, 'identical MCP context reuses the process')
  const changed = manager.acquire('chat', { ...base, mcpServers: mcpConfig(false) })
  assert.notEqual(changed, first, 'allowWrite change must not reuse the old stdio MCP process')
  assert.equal(first.closed, true)

  // OAuth 阻断不应因下一轮换了 MCP 上下文（或没有 MCP）就被绕过
  changed.emit('oauthRequired', { fingerprint: changed.fingerprint })
  assert.throws(() => manager.acquire('chat-2', { ...base, mcpServers: mcpConfig(true) }), error => error.code === 'AGY_OAUTH_REQUIRED')
  assert.throws(() => manager.acquire('chat-3', base), error => error.code === 'AGY_OAUTH_REQUIRED')
  manager.unblockConfiguration({ executablePath: base.executablePath, runtime: base.runtime })
  assert.doesNotThrow(() => manager.acquire('chat-4', { ...base, mcpServers: mcpConfig(true) }))
})

test('transport: MCP and native tool activity both use the ordinary idle watchdog (no 65min wait grace)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const client = createTransportClient()
  const transport = makeTransport(client, {
    turnIdleTimeoutMs: 100,
    mcpServers: mcpConfig(true),
  })
  await transport.start({ cwd: '/w', readiness: { ready: true }, mcpServers: mcpConfig(true) })
  const prompting = transport.prompt([{ type: 'text', text: 'long tool' }])
  const settled = prompting.then(value => ({ value }), error => ({ error }))
  // 即使 CLI 侧仍上报旧的 wait 工具名，也不存在长 idle 宽限；原生子 Agent 工具同样按普通 idle 处理。
  client.emit('sessionUpdate', {
    sessionId: transport.sessionId,
    update: { sessionUpdate: 'tool_call', toolCallId: 'wait-1', name: 'mindcraft-orchestrator/orchestrate_wait', status: 'in_progress' },
  })
  client.emit('sessionUpdate', {
    sessionId: transport.sessionId,
    update: { sessionUpdate: 'tool_call', toolCallId: 'child-1', name: 'send_message', rawInput: { Recipient: 'child' }, status: 'in_progress' },
  })
  client.emit('sessionUpdate', {
    sessionId: transport.sessionId,
    update: { sessionUpdate: 'tool_call', toolCallId: 'list-1', name: 'manage_subagents', rawInput: { Action: 'list' }, status: 'in_progress' },
  })
  t.mock.timers.tick(100)
  const result = await settled
  assert.equal(result.error?.name, 'AbortError')
  assert.equal(transport.idleTimedOut, true)
  assert.equal(client.connection.terminateCalls, 1)
})

// ── 4. 原生子 Agent 工具卡：事件转换不中断/不丢卡 ─────────────────────────────

test('transform: native send_message + manage_subagents(list) cards complete without closing the turn', () => {
  const events = []
  const transformer = createAcpSessionTransformer({ onEvent: event => events.push(event) })
  const sessionId = 'parent-session'
  const updates = [
    { sessionUpdate: 'tool_call', toolCallId: 'send-1', name: 'send_message', status: 'in_progress', rawInput: { Recipient: 'child-1', Message: 'wake up' } },
    { sessionUpdate: 'tool_call_update', toolCallId: 'send-1', name: 'send_message', status: 'completed' },
    { sessionUpdate: 'tool_call', toolCallId: 'list-1', name: 'manage_subagents', status: 'in_progress', rawInput: { Action: 'list' } },
    { sessionUpdate: 'tool_call_update', toolCallId: 'list-1', name: 'manage_subagents', status: 'completed' },
    { sessionUpdate: 'agent_message_chunk', messageId: 'final', content: { type: 'text', text: 'child status listed' } },
  ]
  for (const update of updates) transformer.write({ sessionId, update, phase: 'live' })
  const terminal = transformer.complete({ stopReason: 'end_turn' }, { sessionId })
  assert.equal(terminal.success, true)
  const completed = events.filter(event => event.type === 'item.completed').map(event => event.item)
  assert.equal(completed.filter(item => item.name === 'send_message').length, 1)
  assert.equal(completed.filter(item => item.name === 'manage_subagents').length, 1)
  assert.equal(events.some(event => event.type === 'system' && event.subtype === 'error'), false)
  assert.ok(events.some(event => event.type === 'assistant' && event.message.content[0].text === 'child status listed'))
})

// ── 5. agent 层：MCP 注入、idle 分类、AGENT_DONE 不丢 ─────────────────────────

const handlers = new Map()
const ipcMain = {
  handle(channel, fn) { handlers.set(channel, fn) },
  on(channel, fn) { handlers.set(`on:${channel}`, fn) },
}
const testWindows = []
const electronPath = require.resolve('electron')
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: {
    ipcMain,
    BrowserWindow: { getAllWindows: () => testWindows },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  },
  children: [], parent: null, path: electronPath, isPreloading: false,
}

const { createAntigravityAgent } = require('../packages/agent/electron/antigravityAgent')
const { ANTIGRAVITY_CHANNELS } = require('../packages/agent/electron/antigravity/channels')
const { createAntigravityRuntimeConfig } = require('../packages/agent/electron/antigravity/runtimeConfig')

function agentCapabilities() {
  return {
    sessionId: '22222222-2222-4222-8222-222222222222',
    protocolVersion: 1,
    models: { currentModelId: 'model-a-low', availableModels: [{ modelId: 'model-a-low' }] },
    modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] },
    configOptions: [
      { id: 'model', currentValue: 'model-a', options: [{ value: 'model-a' }] },
      { id: 'thought_level', currentValue: 'low', options: [{ value: 'low' }] },
    ],
    agentCapabilities: {},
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
    this.idleTimedOut = false
    this.oauthTriggered = false
    this.cancelCalls = 0
    this.promptImpl = null
  }
  async start(params = {}) {
    this.startParams = params
    this.sessionId = agentCapabilities().sessionId
    return { ...agentCapabilities(), resumed: Boolean(params.cliSessionId), fellBack: false }
  }
  async connect() { return {} }
  async listSessions() { return typeof this.manager.listSessionsImpl === 'function' ? this.manager.listSessionsImpl() : [] }
  async applySelections() { return { ...agentCapabilities(), ignored: [] } }
  getCapabilities() { return agentCapabilities() }
  async prompt(blocks) {
    this.promptBlocks = blocks
    if (this.promptImpl) return this.promptImpl(blocks)
    return { stopReason: 'end_turn' }
  }
  async cancelSession() { this.cancelCalls += 1; this.resolvePrompt?.({ stopReason: 'cancelled' }); return true }
  async close() { this.closed = true }
  terminate() { this.terminated = true }
}

class FakeManager {
  constructor() { this.transports = new Map(); this.acquireCalls = [] }
  acquire(chatKey, options) {
    this.acquireCalls.push({ chatKey, options })
    if (!this.transports.has(chatKey)) this.transports.set(chatKey, new FakeTransport(options, this))
    else this.transports.get(chatKey).options = options
    return this.transports.get(chatKey)
  }
  get(chatKey) { return this.transports.get(chatKey) || null }
  async close(chatKey) {
    const transport = this.transports.get(chatKey)
    await transport?.close()
    this.transports.delete(chatKey)
  }
  async closeAll() { for (const key of [...this.transports.keys()]) await this.close(key) }
  unblockConfiguration() {}
}

function createAgentHarness({ orchestrationEnabled = true, bridgeFactory = null } = {}) {
  const manager = new FakeManager()
  const values = new Map()
  const conf = { get: (key, fallback) => values.has(key) ? values.get(key) : fallback, set: (key, value) => values.set(key, value) }
  const runtimeConfig = createAntigravityRuntimeConfig({
    conf,
    repository: { read: async () => null, write: async () => ({ ok: true }) },
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'agy-orch-user-')),
  })
  const originalRead = runtimeConfig.readRequestRuntime
  runtimeConfig.readRequestRuntime = async () => ({ ...await originalRead(), apiKey: 'secret', baseUrl: 'https://proxy.invalid' })
  const pushed = []
  const sender = { isDestroyed: () => false, send: (channel, payload) => pushed.push({ channel, payload }) }
  const bridgeCalls = []
  const agent = createAntigravityAgent({
    manager,
    runtimeConfig,
    findExecutable: async () => '/agy',
    getCapabilities: async () => ({ compatible: true, missing: [], version: '1.5.31', capabilities: {} }),
    checkReadiness: async () => ({ ready: true }),
    getFullEnvImpl: () => ({}),
    userDataDir: () => fs.mkdtempSync(path.join(os.tmpdir(), 'agy-orch-data-')),
    conversationLogFactory: () => ({ append: async () => ({}), readTail: async () => ({ events: [], truncated: false }) }),
    finalizeLimitMs: 30,
    getOrchestrationEnabled: () => orchestrationEnabled,
    orchestratorBridgeFactory: bridgeFactory || (async opts => {
      bridgeCalls.push(opts)
      return { port: 45678, token: 'bridge-secret', stop: async () => true }
    }),
  })
  agent.setupAntigravityHandlers({ ipcMain })
  const invoke = (channel, ...args) => handlers.get(channel)({ sender }, ...args)
  return { agent, manager, pushed, sender, invoke, bridgeCalls }
}

async function waitForDone(pushed, sessionId, timeout = 1000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const hit = pushed.find(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_DONE && item.payload?.sessionId === sessionId)
    if (hit) return hit.payload
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  return null
}

test('agent: ordinary AGY turn gets writable orchestrator MCP; worker turn gets read-only; report and disable are honored', async () => {
  const h = createAgentHarness()
  const runTurn = async (sessionId, extra = {}) => {
    const accepted = await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
      sessionId, cwd: process.cwd(), prompt: 'do work', ...extra,
    })
    assert.equal(accepted.accepted, true)
    const done = await waitForDone(h.pushed, sessionId)
    assert.equal(done?.reason, 'completed')
    return h.manager.get(sessionId)
  }

  const normal = await runTurn('antigravity-session-normal')
  const normalServer = normal.startParams.mcpServers[0]
  assert.equal(normalServer.name, 'mindcraft-orchestrator')
  const normalCtx = JSON.parse(normalServer.env.find(item => item.name === 'ORCH_CTX').value)
  assert.equal(normalCtx.provider, 'antigravity')
  assert.equal(normalCtx.commander.provider, 'antigravity')
  assert.equal(normalCtx.commander.chatKey, 'antigravity-session-normal')
  assert.equal(normalCtx.allowWrite, true)

  const worker = await runTurn('antigravity-session-worker', { _orchestration: { by: 'claude-commander' } })
  assert.equal(worker.startParams.mcpServers[0].name, 'mindcraft-orchestrator-readonly')
  const workerCtx = JSON.parse(worker.startParams.mcpServers[0].env.find(item => item.name === 'ORCH_CTX').value)
  assert.equal(workerCtx.allowWrite, false, 'orchestrated AGY worker turn must not recurse into write orchestration')

  const report = await runTurn('antigravity-session-report', { _orchestration: { by: 'orchestration-report', report: true, targets: [] } })
  assert.equal(report.startParams.mcpServers[0].name, 'mindcraft-orchestrator')
  const reportCtx = JSON.parse(report.startParams.mcpServers[0].env.find(item => item.name === 'ORCH_CTX').value)
  assert.equal(reportCtx.allowWrite, true)

  const disabled = createAgentHarness({ orchestrationEnabled: false })
  await disabled.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, { sessionId: 'antigravity-session-disabled', cwd: process.cwd(), prompt: 'plain' })
  assert.equal((await waitForDone(disabled.pushed, 'antigravity-session-disabled'))?.reason, 'completed')
  assert.deepEqual(disabled.manager.get('antigravity-session-disabled').startParams.mcpServers, [])
  assert.equal(disabled.bridgeCalls.length, 0, 'disabled orchestration must not start the bridge')

  await h.agent.resetAntigravityRuntime()
  await disabled.agent.resetAntigravityRuntime()
})

test('agent: built-in orchestrator MCP tools auto-allow without permission cards; third-party MCP and commands still ask', async () => {
  const h = createAgentHarness()
  const permissionEvents = sessionId => h.pushed.filter(item => item.channel === ANTIGRAVITY_CHANNELS.PERMISSION_REQUEST && item.payload?.sessionId === sessionId)
  const waitForPermission = async (sessionId, timeout = 1000) => {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      const hit = permissionEvents(sessionId).find(item => item.payload?.expired !== true)
      if (hit) return hit
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    return null
  }

  async function runAutoAllowed(sessionId, request, extra = {}) {
    const decisions = []
    const transport = h.manager.acquire(sessionId, { runtime: {} })
    transport.promptImpl = () => new Promise(resolve => {
      transport.options.onPermissionRequest({
        ...request,
        sessionId: transport.sessionId,
        respond(optionId) { decisions.push(optionId); resolve({ stopReason: 'end_turn' }); return true },
        cancel() { decisions.push('cancelled'); resolve({ stopReason: 'cancelled' }); return true },
      })
    })
    const accepted = await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
      sessionId, cwd: process.cwd(), prompt: 'orchestrate', runMode: 'accept-edits', permissionPolicy: 'callback', ...extra,
    })
    assert.equal(accepted.accepted, true)
    const done = await waitForDone(h.pushed, sessionId)
    assert.equal(done?.reason, 'completed')
    assert.deepEqual(decisions, ['allow'])
    assert.deepEqual(permissionEvents(sessionId), [], 'auto-allowed internal orchestration tool must not create a permission card')
  }

  await runAutoAllowed('antigravity-session-orch-read', mcpPermissionRequest({ toolName: 'orchestrate_list_sessions' }))
  await runAutoAllowed('antigravity-session-orch-send', mcpPermissionRequest({ toolName: 'orchestrate_send' }))
  await runAutoAllowed(
    'antigravity-session-orch-worker-read',
    mcpPermissionRequest({ serverName: 'mindcraft-orchestrator-readonly', toolName: 'orchestrate_list_sessions' }),
    { _orchestration: { by: 'claude-commander' } },
  )

  // worker turn allowWrite=false：隐藏写工具即使被直接调用也不自动放行，仍进入 UI 权限卡。
  const workerDecision = []
  const workerSession = 'antigravity-session-orch-worker-send'
  const workerTransport = h.manager.acquire(workerSession, { runtime: {} })
  workerTransport.promptImpl = () => new Promise(resolve => {
    workerTransport.options.onPermissionRequest({
      ...mcpPermissionRequest({ toolName: 'orchestrate_send' }),
      sessionId: workerTransport.sessionId,
      respond(optionId) { workerDecision.push(optionId); resolve({ stopReason: 'end_turn' }); return true },
      cancel() { workerDecision.push('cancelled'); resolve({ stopReason: 'cancelled' }); return true },
    })
  })
  await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
    sessionId: workerSession, cwd: process.cwd(), prompt: 'recursive', runMode: 'accept-edits', permissionPolicy: 'callback',
    _orchestration: { by: 'claude-commander' },
  })
  const workerPermission = await waitForPermission(workerSession)
  assert.ok(workerPermission, 'worker hidden write tool must still go through the permission card')
  assert.deepEqual(workerDecision, [])
  assert.equal((await h.invoke(ANTIGRAVITY_CHANNELS.RESPOND_PERMISSION, {
    sessionId: workerSession, requestId: workerPermission.payload.request.requestId, optionId: 'deny',
  })).ok, true)
  assert.deepEqual(workerDecision, ['deny'])
  assert.equal((await waitForDone(h.pushed, workerSession))?.reason, 'completed')

  // 第三方 MCP 仍弹权限卡。
  const thirdSession = 'antigravity-session-third-party-mcp'
  const thirdDecision = []
  const thirdTransport = h.manager.acquire(thirdSession, { runtime: {} })
  thirdTransport.promptImpl = () => new Promise(resolve => {
    thirdTransport.options.onPermissionRequest({
      ...mcpPermissionRequest({ serverName: 'third-party', toolName: 'third_party_ping' }),
      sessionId: thirdTransport.sessionId,
      respond(optionId) { thirdDecision.push(optionId); resolve({ stopReason: 'end_turn' }); return true },
      cancel() { thirdDecision.push('cancelled'); resolve({ stopReason: 'cancelled' }); return true },
    })
  })
  await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
    sessionId: thirdSession, cwd: process.cwd(), prompt: 'ping', runMode: 'accept-edits', permissionPolicy: 'callback',
  })
  const thirdPermission = await waitForPermission(thirdSession)
  assert.ok(thirdPermission)
  assert.equal(thirdPermission.payload.request.toolCall.rawInput.ServerName, 'third-party')
  assert.equal((await h.invoke(ANTIGRAVITY_CHANNELS.RESPOND_PERMISSION, {
    sessionId: thirdSession, requestId: thirdPermission.payload.request.requestId, optionId: 'deny',
  })).ok, true)
  assert.deepEqual(thirdDecision, ['deny'])
  assert.equal((await waitForDone(h.pushed, thirdSession))?.reason, 'completed')

  await h.agent.resetAntigravityRuntime()
})

test('agent: idle watchdog AbortError after native child cards is reported failed with AGY_TURN_IDLE_TIMEOUT, not aborted, and AGENT_DONE is sent', async () => {
  const h = createAgentHarness()
  const sessionId = 'antigravity-session-idle'
  const transport = h.manager.acquire(sessionId, { runtime: {} })
  transport.promptImpl = () => new Promise((_, reject) => {
    // 与真实 CLI 一样：原生子 Agent 工具均已完成，最终 assistant 回复后 session/prompt 不回包；
    // idle 看门狗 terminate + abort 产生带 name=AbortError 的真实错误。
    transport.emit('sessionUpdate', {
      sessionId: transport.sessionId, phase: 'live',
      update: { sessionUpdate: 'tool_call', toolCallId: 'send-1', name: 'send_message', status: 'in_progress', rawInput: { Recipient: 'child', Message: 'wake' } },
    })
    transport.emit('sessionUpdate', {
      sessionId: transport.sessionId, phase: 'live',
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'send-1', name: 'send_message', status: 'completed' },
    })
    transport.emit('sessionUpdate', {
      sessionId: transport.sessionId, phase: 'live',
      update: { sessionUpdate: 'tool_call', toolCallId: 'list-1', name: 'manage_subagents', status: 'in_progress', rawInput: { Action: 'list' } },
    })
    transport.emit('sessionUpdate', {
      sessionId: transport.sessionId, phase: 'live',
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'list-1', name: 'manage_subagents', status: 'completed' },
    })
    transport.idleTimedOut = true
    reject(Object.assign(new Error('aborted'), { name: 'AbortError', code: 'ACP_ABORTED' }))
  })
  const accepted = await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, { sessionId, cwd: process.cwd(), prompt: 'list children' })
  assert.equal(accepted.accepted, true)
  const done = await waitForDone(h.pushed, sessionId)
  assert.ok(done, 'AGENT_DONE must not be lost after idle timeout')
  assert.equal(done.reason, 'failed', 'idle timeout is a failed turn, not user aborted')
  const messages = h.pushed.filter(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_MESSAGE).map(item => item.payload.msg)
  assert.equal(messages.some(msg => msg.type === 'system' && msg.subtype === 'abort'), false, 'must not append a user-abort marker')
  const error = messages.find(msg => msg.type === 'system' && msg.subtype === 'error')
  assert.ok(error, 'real idle error must be shown')
  assert.equal(error.code, 'AGY_TURN_IDLE_TIMEOUT')
  assert.match(error.message.content[0].text, /idle timeout/i)
  const completedTools = messages.filter(msg => msg.type === 'item.completed').map(msg => msg.item?.name)
  assert.ok(completedTools.includes('send_message'))
  assert.ok(completedTools.includes('manage_subagents'))
  assert.equal(h.agent.listActiveRuns().length, 0)
  await h.agent.resetAntigravityRuntime()
})

test('agent: user abort still reports aborted even when the prompt rejects with AbortError', async () => {
  const h = createAgentHarness()
  const sessionId = 'antigravity-session-user-abort'
  const transport = h.manager.acquire(sessionId, { runtime: {} })
  transport.promptImpl = () => new Promise((_, reject) => {
    transport.rejectPrompt = reject
  })
  await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, { sessionId, cwd: process.cwd(), prompt: 'long task' })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal((await h.invoke(ANTIGRAVITY_CHANNELS.AGENT_ABORT, sessionId)).ok, true)
  transport.rejectPrompt(Object.assign(new Error('aborted'), { name: 'AbortError' }))
  const done = await waitForDone(h.pushed, sessionId)
  assert.equal(done.reason, 'aborted')
  assert.equal(h.pushed.some(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_MESSAGE && item.payload.msg?.subtype === 'error'), false)
  await h.agent.resetAntigravityRuntime()
})

test('orchestrator report: failed/oauth turns are reported as failed, completed and aborted keep their wording', () => {
  const orchestrator = require('../packages/agent/electron/shared/orchestrator')
  const core = orchestrator._internal
  const text = core.formatOrchReport([{
    targetChatKey: 'antigravity-session-failed01', title: 'AGY Worker', provider: 'antigravity',
    cwd: 'D:/p', reason: 'failed', doneAt: Date.now(), summary: '',
  }], [])
  assert.match(text, /\[antigravity\] AGY Worker/)
  assert.match(text, /执行失败/)
  assert.doesNotMatch(text, /已完成/)

  core.clearPendingReportsForTest?.()
  core.clearOrchestratedTargetsForTest?.()
  core.recordOrchestratedTarget({
    provider: 'antigravity', chatKey: 'antigravity-session-failed02', title: 'AGY Worker',
    cwd: 'D:/p', by: 'antigravity-session-commander', byCwd: 'D:/p', notifyDone: true,
  })
  core.queueOrchDoneReport({ sessionId: 'antigravity-session-failed02', reason: 'failed' })
  const batch = core.getPendingReportsForTest().get('antigravity-session-commander')
  assert.equal(batch?.items.get('antigravity-session-failed02')?.reason, 'failed')
  core.clearPendingReportsForTest()
  core.clearOrchestratedTargetsForTest()
})

test('agent: orchestrate_send(create:true, session:"中文名") locks user title against AGY auto English session_info_update and persists to SQLite', async () => {
  const sharedDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-title-lock-'))
  const workdir = path.join(sharedDataDir, 'workspace')
  fs.mkdirSync(workdir, { recursive: true })
  const manager = new FakeManager()
  const values = new Map()
  const conf = { get: (key, fallback) => values.has(key) ? values.get(key) : fallback, set: (key, value) => values.set(key, value) }
  const runtimeConfig = createAntigravityRuntimeConfig({
    conf,
    repository: { read: async () => null, write: async () => ({ ok: true }) },
    userDataDir: sharedDataDir,
  })
  const origRead = runtimeConfig.readRequestRuntime
  runtimeConfig.readRequestRuntime = async () => ({ ...await origRead(), apiKey: 'secret', baseUrl: 'https://proxy.invalid' })
  const pushed = []
  const sender = { isDestroyed: () => false, send: (channel, payload) => pushed.push({ channel, payload }) }
  testWindows.length = 0
  testWindows.push({ isDestroyed: () => false, webContents: sender })

  const makeAgent = (mgr) => createAntigravityAgent({
    manager: mgr,
    runtimeConfig,
    findExecutable: async () => '/agy',
    getCapabilities: async () => ({ compatible: true, missing: [], version: '1.5.31', capabilities: {} }),
    checkReadiness: async () => ({ ready: true }),
    getFullEnvImpl: () => ({}),
    userDataDir: () => sharedDataDir,
    conversationLogFactory: () => ({ append: async () => ({}), readTail: async () => ({ events: [], truncated: false }) }),
    finalizeLimitMs: 30,
    getOrchestrationEnabled: () => true,
    orchestratorBridgeFactory: async () => ({ port: 45679, token: 'bridge-secret', stop: async () => true }),
  })

  const agent = makeAgent(manager)
  const createdChatKey = 'session-orch-ag-locktitle01'
  const chineseTitle = '修复-Claude权限卡死'
  const autoEnglishTitle = 'Fix Claude Code Tool Hang'

  try {
    const transport = manager.acquire(createdChatKey, { runtime: {} })
    transport.promptImpl = async () => {
      transport.emit('sessionUpdate', {
        sessionId: transport.sessionId,
        phase: 'live',
        update: { sessionUpdate: 'session_info_update', title: autoEnglishTitle },
      })
      return { stopReason: 'end_turn' }
    }

    const outcome = await agent.orchestrationDeps.runProgrammaticQuery({
      sessionId: createdChatKey,
      sessionName: chineseTitle,
      cwd: workdir,
      prompt: '排查 Claude Code 权限弹窗卡死问题',
      runMode: 'auto',
      _orchestration: {
        by: 'antigravity-session-commander',
        target: { chatKey: createdChatKey, title: chineseTitle, titleSource: 'user', cwd: workdir },
      },
    })
    assert.equal(outcome.accepted, true)
    const done = await waitForDone(pushed, createdChatKey)
    assert.equal(done?.reason, 'completed')

    const ensureMsg = pushed.find(item => item.channel === ANTIGRAVITY_CHANNELS.ORCHESTRATE_ENSURE_SESSION)
    assert.ok(ensureMsg, 'ORCHESTRATE_ENSURE_SESSION must materialize created session')
    assert.equal(ensureMsg.payload.title, chineseTitle)
    assert.equal(ensureMsg.payload.titleSource, 'user', 'renderer must lock created session title as user-renamed')

    const leakedSessionInfo = pushed.find(item =>
      item.channel === ANTIGRAVITY_CHANNELS.AGENT_MESSAGE
      && item.payload?.sessionId === createdChatKey
      && item.payload?.msg?.subtype === 'session_info')
    assert.equal(leakedSessionInfo, undefined, 'auto-generated English session_info must not overwrite locked Chinese title')

    manager.listSessionsImpl = () => [{
      sessionId: agentCapabilities().sessionId,
      title: autoEnglishTitle,
      cwd: workdir,
    }]
    const scanned = await agent.orchestrationDeps.listProjectSessions(workdir)
    assert.equal(scanned.length, 1)
    assert.equal(scanned[0].chatKey, createdChatKey)
    assert.equal(scanned[0].title, chineseTitle)
    assert.equal(scanned[0].titleSource, 'user')

    // 模拟应用重启：全新 agent 实例内存无 bindings / lockedTitles，仍从 SQLite 恢复锁定标题与 chatKey
    const restartedManager = new FakeManager()
    restartedManager.listSessionsImpl = manager.listSessionsImpl
    const restartedAgent = makeAgent(restartedManager)
    const scannedAfterRestart = await restartedAgent.orchestrationDeps.listProjectSessions(workdir)
    assert.equal(scannedAfterRestart.length, 1)
    assert.equal(scannedAfterRestart[0].chatKey, createdChatKey)
    assert.equal(scannedAfterRestart[0].title, chineseTitle)
    assert.equal(scannedAfterRestart[0].titleSource, 'user')
    await restartedAgent.resetAntigravityRuntime()
  } finally {
    testWindows.length = 0
    await agent.resetAntigravityRuntime()
    fs.rmSync(sharedDataDir, { recursive: true, force: true })
  }
})
