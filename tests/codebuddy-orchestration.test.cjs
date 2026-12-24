'use strict'

/**
 * WorkBuddy/CodeBuddy 作为编排指挥官的接入测试：
 * - MCP 配置形状 / ORCH_CTX / allowWrite 矩阵（普通 / worker / report）
 * - 临时配置生命周期（运行中存在、结束/异常/reset 后清理、不含模型 API Key）
 * - CLI 参数序列化（--mcp-config，不带 --strict-mcp-config，不影响既有参数）
 * - 进程级 mcpStdioServer（真实 bridge + 配置里的 env，工具列表与写操作断环、缺失 ctx fail-closed）
 * - 总开关关闭不注入且不启动 bridge；bridge 故障时降级不阻断聊天
 *
 * 不启动真实 CodeBuddy CLI、不发真实模型请求、不登录。
 */

const test = require('node:test')
const { beforeEach, afterEach, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const ELECTRON_DIR = path.join(__dirname, '..', 'packages', 'agent', 'electron')
const { CODEBUDDY_CHANNELS } = require('../packages/agent/shared/ipcChannels')
const {
  PERMISSION_MODES,
  isResponsesApi,
  RESPONSES_API,
  RESPONSES_SUPPORTED_EFFORTS,
  CodebuddyCliClient,
  buildCodebuddyCliArgs,
  ACC_PRODUCT_CONFIG_ENV,
} = require('../packages/agent/electron/codebuddy/cliTransport')
const { startOrchestratorHttpBridge } = require('../packages/agent/electron/orchestratorBridge/httpServer')
const {
  buildCodebuddyOrchestratorMcpConfig,
  orchestrationAllowsWrite,
  resolveOrchestratorServerScript,
  writeCodebuddyOrchestratorMcpConfig,
  TEMP_DIR_PREFIX,
} = require('../packages/agent/electron/codebuddy/orchestratorMcp')

const realHomedir = os.homedir
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-cb-orch-home-'))
os.homedir = () => tmpHome
process.on('exit', () => {
  os.homedir = realHomedir
  try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch (_) {}
})

// ---------------------------------------------------------------------------
// stubs（真实 codebuddyAgent + 真实 HTTP bridge + 真实 mcpStdioServer 子进程）
// ---------------------------------------------------------------------------

const handlers = {}
function stubModule(resolvedPath, exports) {
  require.cache[resolvedPath] = { id: resolvedPath, filename: resolvedPath, loaded: true, exports, children: [], paths: [] }
  return exports
}

const windows = []
try {
  stubModule(require.resolve('electron', { paths: [ELECTRON_DIR] }), {
    ipcMain: {
      handle(channel, fn) { handlers[channel] = fn },
      on() {},
    },
    BrowserWindow: { getAllWindows: () => windows },
  })
} catch (_) { /* 由后续 require 暴露 */ }

const orchestratorDeps = {}
const orchCalls = { lists: [], dispatches: [] }
stubModule(path.join(ELECTRON_DIR, 'shared', 'orchestrator.js'), {
  ORCHESTRATOR_MCP_SERVER_NAME: 'mindcraft-orchestrator',
  registerOrchestratorProvider(provider, dep) { orchestratorDeps[provider] = dep },
  notifyOrchestratorTurnDone() {},
  buildOrchestrationUserMessageFields(payload) {
    const source = payload?._orchestration || {}
    return {
      orchestrationReport: source.report === true,
      orchestratedBy: String(source.by || ''),
      orchestrationMeta: { kind: source.kind === 'console' ? 'console' : 'dispatch', targets: [] },
    }
  },
  describeOrchestratorTools(allowWrite) {
    orchCalls.lists.push(allowWrite)
    return [
      { name: 'orchestrate_list_sessions', description: 'list sessions', inputSchema: { type: 'object', properties: {} } },
      { name: 'orchestrate_status', description: 'status', inputSchema: { type: 'object', properties: {} } },
      ...(allowWrite ? [{ name: 'orchestrate_send', description: 'send', inputSchema: { type: 'object', properties: {} } }] : []),
    ]
  },
  async dispatchOrchestratorTool(tool, args, ctx) {
    orchCalls.dispatches.push({ tool, args, ctx })
    if (tool === 'orchestrate_send' && ctx?.allowWrite === false) {
      return { content: [{ type: 'text', text: `工具 "${tool}" 在当前上下文被禁用（编排驱动的 turn 不允许再次编排）` }], isError: true }
    }
    return { content: [{ type: 'text', text: JSON.stringify({ tool, ctx }) }] }
  },
})
stubModule(path.join(ELECTRON_DIR, 'userDataPath.js'), { getMindCraftUserDataDir: () => tmpHome })
stubModule(path.join(ELECTRON_DIR, 'db', 'index.js'), { getDb: async () => null, persistDb: async () => {} })
let providerPayload = { providers: [], activeIdx: -1 }
stubModule(path.join(ELECTRON_DIR, 'db', 'providerStorage', 'index.js'), {
  getProviders: () => providerPayload,
  setProviders: (_db, _provider, payload) => { providerPayload = JSON.parse(JSON.stringify(payload)); return { ok: true } },
})
stubModule(path.join(ELECTRON_DIR, 'shared', 'shellPathHelper.js'), { getFullEnv: () => ({
  CODEBUDDY_API_KEY: 'inherited-fixture-key',
  CODEBUDDY_BASE_URL: 'https://inherited.invalid',
  PATH: 'fixture',
}) })
stubModule(path.join(ELECTRON_DIR, 'codebuddy', 'environmentIpc.js'), { registerCodebuddyEnvironmentIpc() {} })
stubModule(path.join(ELECTRON_DIR, 'codebuddy', 'panelState.js'), {
  createCodebuddyPanelStateStore: () => ({ readPanelState: () => null, writePanelState: () => ({ ok: true, error: '' }) }),
})
stubModule(path.join(ELECTRON_DIR, 'codebuddy', 'authWindow.js'), {
  createCodebuddyAuthWindowOpener: () => ({ openCodebuddyAuthWindow: () => ({ ok: true }), closeCodebuddyAuthWindow() {} }),
})
const realLoginHost = require(path.join(ELECTRON_DIR, 'codebuddy', 'loginHost.js'))
stubModule(path.join(ELECTRON_DIR, 'codebuddy', 'loginHost.js'), {
  LOGIN_HOST_STATES: realLoginHost.LOGIN_HOST_STATES,
  createCodebuddyLoginHost: () => ({ cancel() {} }),
  createCodebuddyLogoutHost: () => ({ cancel() {} }),
  probeCodebuddyLoginChannel: async () => ({ ok: false }),
})
stubModule(path.join(ELECTRON_DIR, 'codebuddy', 'environment.js'), {
  findGlobalCodebuddyPath: () => 'C:/fake/codebuddy.cmd',
  findGlobalCodebuddyPathAsync: async () => 'C:/fake/codebuddy.cmd',
  getConfiguredCodebuddyPath: () => '',
  isExecutableHealthy: () => true,
  isExecutableHealthyAsync: async () => true,
  clearGlobalCodebuddyPathCache() {},
  setCodebuddyConfRef() {},
  isInstallingCodebuddy: () => false,
  setInstallingCodebuddy() {},
})
stubModule(path.join(ELECTRON_DIR, 'codebuddy', 'cliCapabilities.js'), {
  getCodebuddyCliCapabilities: async () => ({ compatible: true, capabilities: {}, version: '2.191.3-fake' }),
})

let script = []
const cliCalls = []
const clientConfigs = []
function makeThread(threadId, options) {
  const thread = {
    id: threadId || null,
    options,
    lastInput: null,
    async runStreamed(input) {
      thread.lastInput = input
      const events = script
      script = []
      return {
        events: (async function* () {
          for (const ev of events) {
            if (typeof ev === 'function') { await ev(thread); continue }
            if (ev instanceof Error) throw ev
            if (ev?.type === 'system' && ev.subtype === 'init' && ev.session_id) thread.id = ev.session_id
            yield ev
          }
        })(),
      }
    },
    cancel() {},
    forceCloseAfterTerminal() { return false },
  }
  return thread
}
class FakeCliClient {
  constructor(options) { clientConfigs.push(options) }
  startThread(options) { cliCalls.push({ kind: 'start', options }); return makeThread(null, options) }
  resumeThread(id, options) { cliCalls.push({ kind: 'resume', id, options }); return makeThread(id, options) }
}
stubModule(path.join(ELECTRON_DIR, 'codebuddy', 'cliTransport.js'), {
  CodebuddyCliClient: FakeCliClient,
  PERMISSION_MODES,
  isResponsesApi,
  RESPONSES_API,
  RESPONSES_SUPPORTED_EFFORTS,
})

const codebuddyAgent = require(path.join(ELECTRON_DIR, 'codebuddyAgent.js'))

let orchestrationEnabled = true
let bridgeFactoryShouldFail = false
let bridgeStartCalls = 0
let bridgeStopCalls = 0
async function orchestratorBridgeFactory(options) {
  bridgeStartCalls += 1
  if (bridgeFactoryShouldFail) throw Object.assign(new Error('bridge factory failed'), { code: 'BRIDGE_TEST_FAIL' })
  const bridge = await startOrchestratorHttpBridge(options)
  const stop = bridge.stop
  bridge.stop = async () => { bridgeStopCalls += 1; return stop() }
  return bridge
}

codebuddyAgent.setupCodebuddyCliHandlers({
  getParentWindow: () => null,
  getOrchestrationEnabled: () => orchestrationEnabled,
  orchestratorBridgeFactory,
})
const agentQuery = handlers[CODEBUDDY_CHANNELS.AGENT_QUERY]
const setAuthMode = handlers[CODEBUDDY_CHANNELS.SET_AUTH_MODE]
assert.ok(agentQuery && setAuthMode, 'AGENT_QUERY / SET_AUTH_MODE handlers must be registered')

const FIXTURE_PROVIDER_KEY = 'sk-fixture-codebuddy-provider-key'
const workdir = path.join(tmpHome, 'workspace')
fs.mkdirSync(workdir, { recursive: true })

beforeEach(async () => {
  orchestrationEnabled = true
  bridgeFactoryShouldFail = false
  providerPayload = {
    providers: [{
      id: 'p1', name: 'Fixture', key: FIXTURE_PROVIDER_KEY,
      url: 'https://api.example.invalid/v1', model: 'm1', models: ['m1'],
      api: 'openai-completions', permissionMode: 'auto',
    }],
    activeIdx: 0,
  }
  await setAuthMode(null, { authMode: 'apiKey' })
})

afterEach(() => {
  codebuddyAgent.resetCodebuddyRuntime()
  orchCalls.lists.length = 0
  orchCalls.dispatches.length = 0
  cliCalls.length = 0
  clientConfigs.length = 0
})

after(() => {
  try { os.homedir = realHomedir } catch (_) {}
})

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const init = (sessionId) => ({ type: 'system', subtype: 'init', session_id: sessionId, model: 'm1' })
const result = () => ({ type: 'result', subtype: 'success', is_error: false, session_id: 'x' })

function makeSender() {
  const sent = []
  return {
    sent,
    isDestroyed: () => false,
    send(channel, payload) { sent.push({ channel, payload }) },
  }
}

function waitFor(check, what, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    const poll = () => {
      const hit = check()
      if (hit) return resolve(hit)
      if (Date.now() >= deadline) return reject(new Error(`timed out waiting for ${what}`))
      setImmediate(poll)
    }
    poll()
  })
}

const doneOf = (sender) => sender.sent.find(m => m.channel === CODEBUDDY_CHANNELS.AGENT_DONE)?.payload
let seq = 0

async function runTurn({ orchestration = null, events, permissionMode = PERMISSION_MODES.READONLY } = {}) {
  const sender = makeSender()
  const sessionId = `codebuddy-session-orch-${++seq}`
  let captured = null
  const inspector = async (thread) => {
    const configPath = thread.options.mcpConfigPath || ''
    captured = {
      options: thread.options,
      configPath,
      existsDuringRun: Boolean(configPath && fs.existsSync(configPath)),
      dirPath: configPath ? path.dirname(configPath) : '',
      config: configPath && fs.existsSync(configPath)
        ? JSON.parse(fs.readFileSync(configPath, 'utf8'))
        : null,
    }
  }
  script = [inspector, ...(events || [init(`cli-${sessionId}`), result()])]
  const accepted = await agentQuery({ sender }, {
    prompt: 'hi',
    cwd: workdir,
    sessionId,
    model: 'm1',
    permissionMode,
    ...(orchestration ? { _orchestration: orchestration } : {}),
  })
  assert.equal(accepted.accepted, true)
  const done = await waitFor(() => doneOf(sender), 'AGENT_DONE')
  return { sender, sessionId, done, captured, call: cliCalls[0] }
}

function spawnMcpStdio(env) {
  return spawn(process.execPath, [resolveOrchestratorServerScript()], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
}

function createStdioClient(child) {
  let buffer = ''
  const pending = new Map()
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (!line) continue
      let message
      try { message = JSON.parse(line) } catch (_) { continue }
      if (message.id != null && pending.has(message.id)) {
        const resolve = pending.get(message.id)
        pending.delete(message.id)
        resolve(message)
      }
    }
  })
  return {
    request(message) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`mcp stdio request timed out: ${message.method}`)), 5000)
        pending.set(message.id, (response) => { clearTimeout(timer); resolve(response) })
        child.stdin.write(`${JSON.stringify(message)}\n`)
      })
    },
  }
}

async function withConfigStdio(env, fn) {
  const child = spawnMcpStdio(env)
  try {
    const client = createStdioClient(child)
    const initialized = await client.request({
      jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' },
    })
    assert.equal(initialized.result?.serverInfo?.name, 'mindcraft-orchestrator')
    return await fn(client)
  } finally {
    try { child.stdin.end() } catch (_) {}
    try { child.kill() } catch (_) {}
  }
}

// ---------------------------------------------------------------------------
// 1. 配置形状 / ORCH_CTX / 权限矩阵
// ---------------------------------------------------------------------------

test('CodeBuddy MCP config: stdio shape, defer_loading:false, codebuddy ORCH_CTX and no model API key', () => {
  const bridge = { port: 43123, token: 'bridge-test-token' }
  const config = buildCodebuddyOrchestratorMcpConfig({
    bridge,
    cwd: 'D:/proj-cb',
    chatKey: 'codebuddy-session-cmd',
    orchestration: null,
  })
  assert.deepEqual(Object.keys(config.mcpServers), ['mindcraft-orchestrator'])
  const server = config.mcpServers['mindcraft-orchestrator']
  assert.equal(server.type, 'stdio')
  assert.equal(server.command, process.execPath)
  assert.deepEqual(server.args, [resolveOrchestratorServerScript()])
  assert.equal(server.defer_loading, false, 'deferred MCP tools are blocked by DeferExecuteTool in readonly headless turns')
  assert.equal('strict' in server, false)
  assert.ok(Array.isArray(server.args))
  assert.ok(server.args.every(arg => !String(arg).includes('--strict-mcp-config')), 'must not disable user MCP configs')
  assert.ok(server.env && typeof server.env === 'object' && !Array.isArray(server.env))
  assert.deepEqual(Object.keys(server.env).sort(), [
    'ELECTRON_RUN_AS_NODE', 'ORCH_BRIDGE_PORT', 'ORCH_BRIDGE_TOKEN', 'ORCH_CTX',
  ])
  assert.equal(server.env.ELECTRON_RUN_AS_NODE, '1')
  assert.equal(server.env.ORCH_BRIDGE_PORT, '43123')
  assert.equal(server.env.ORCH_BRIDGE_TOKEN, 'bridge-test-token')
  const ctx = JSON.parse(server.env.ORCH_CTX)
  assert.deepEqual(ctx, {
    provider: 'codebuddy',
    cwd: 'D:/proj-cb',
    commander: { provider: 'codebuddy', chatKey: 'codebuddy-session-cmd' },
    allowWrite: true,
  })
  const text = JSON.stringify(config)
  assert.equal(text.includes(FIXTURE_PROVIDER_KEY), false)
  assert.equal(text.includes('CODEBUDDY_API_KEY'), false)
  assert.equal('default_tools_approval_mode' in server, false, 'CodeX-only field must not leak')
})

test('CodeBuddy MCP config: ordinary/worker/report allowWrite matrix and fail on incomplete identity', () => {
  const bridge = { port: 1, token: 't' }
  const allowWriteOf = (orchestration) => {
    const config = buildCodebuddyOrchestratorMcpConfig({
      bridge, cwd: 'D:/p', chatKey: 'k', orchestration,
    })
    return JSON.parse(config.mcpServers['mindcraft-orchestrator'].env.ORCH_CTX).allowWrite
  }
  assert.equal(allowWriteOf(null), true, 'ordinary user turn can orchestrate')
  assert.equal(allowWriteOf(undefined), true)
  assert.equal(allowWriteOf({ by: 'claude-commander', target: {} }), false, 'orchestrated worker must not recurse')
  assert.equal(allowWriteOf({ by: 'orchestration-report', report: true, targets: [] }), true, 'report wake restores write tools')
  assert.equal(orchestrationAllowsWrite({ by: 'x', report: false }), false)
  assert.equal(orchestrationAllowsWrite({ by: 'x', report: true }), true)
  assert.throws(() => buildCodebuddyOrchestratorMcpConfig({ bridge: null, cwd: 'D:/p', chatKey: 'k' }), /bridge/)
  assert.throws(() => buildCodebuddyOrchestratorMcpConfig({ bridge, cwd: '', chatKey: 'k' }), /identity/)
  assert.throws(() => buildCodebuddyOrchestratorMcpConfig({ bridge, cwd: 'D:/p', chatKey: '' }), /identity/)
})

test('temp MCP config file is created in a private temp dir and cleaned up idempotently', () => {
  const config = buildCodebuddyOrchestratorMcpConfig({
    bridge: { port: 2, token: 'tok' }, cwd: 'D:/p', chatKey: 'k',
  })
  const written = writeCodebuddyOrchestratorMcpConfig(config)
  try {
    assert.equal(fs.existsSync(written.filePath), true)
    assert.equal(path.basename(path.dirname(written.filePath)).startsWith(TEMP_DIR_PREFIX), true)
    assert.deepEqual(JSON.parse(fs.readFileSync(written.filePath, 'utf8')), config)
    assert.equal(fs.readFileSync(written.filePath, 'utf8').includes(FIXTURE_PROVIDER_KEY), false)
  } finally {
    written.cleanup()
  }
  assert.equal(fs.existsSync(written.dirPath), false, 'cleanup removes the whole temp dir')
  assert.doesNotThrow(() => written.cleanup(), 'cleanup is idempotent')
})

test('temp MCP config write failure cleans up the temp dir', () => {
  let createdDir = ''
  const fsImpl = {
    ...fs,
    mkdtempSync(prefix) { createdDir = fs.mkdtempSync(prefix); return createdDir },
    writeFileSync() { throw new Error('disk full') },
  }
  assert.throws(() => writeCodebuddyOrchestratorMcpConfig({ mcpServers: {} }, { fsImpl }), /disk full/)
  assert.notEqual(createdDir, '')
  assert.equal(fs.existsSync(createdDir), false)
})

// ---------------------------------------------------------------------------
// 2. CLI 参数序列化 / transport
// ---------------------------------------------------------------------------

test('CLI args serialize --mcp-config without --strict-mcp-config and keep existing flags intact', () => {
  const configPath = path.join(tmpHome, 'mcp-test.json')
  const full = buildCodebuddyCliArgs({
    threadId: 'sess-1',
    model: 'm1',
    effort: 'high',
    contextWindow: 'max',
    permissionMode: PERMISSION_MODES.AUTO,
    additionalDirectories: ['C:/shared'],
    inputFormat: 'stream-json',
    mcpConfigPath: configPath,
    capabilities: { effort: true, contextWindow: true, additionalDirectories: true },
  })
  assert.deepEqual(full.slice(0, 3), ['-p', '--output-format', 'stream-json'])
  assert.equal(full[full.indexOf('--model') + 1], 'm1')
  assert.equal(full[full.indexOf('--effort') + 1], 'high')
  assert.equal(full[full.indexOf('--context-window') + 1], 'max')
  assert.equal(full[full.indexOf('-r') + 1], 'sess-1')
  assert.ok(full.includes('-y'))
  assert.equal(full[full.indexOf('--add-dir') + 1], 'C:/shared')
  assert.equal(full[full.indexOf('--input-format') + 1], 'stream-json')
  assert.equal(full[full.indexOf('--mcp-config') + 1], configPath)
  assert.equal(full.includes('--strict-mcp-config'), false)
  const positional = full.filter(arg => !arg.startsWith('-'))
  assert.equal(positional.includes('prompt'), false, 'prompt stays off argv')
  assert.equal(positional.length, 8, 'only option values and the mcp config path are non-option tokens')

  assert.deepEqual(
    buildCodebuddyCliArgs({ permissionMode: PERMISSION_MODES.READONLY }),
    ['-p', '--output-format', 'stream-json'],
    'without MCP path the legacy argv is byte-identical',
  )
  assert.equal(
    buildCodebuddyCliArgs({ mcpConfigPath: configPath }).includes('--strict-mcp-config'),
    false,
  )
})

test('CodebuddyCliClient prepareInput carries mcpConfigPath into argv without touching auth env', () => {
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    apiKey: '',
    baseUrl: '',
    env: { PATH: 'preserved' },
  })
  const configPath = 'C:/temp/mindcraft-cb-orchestrator-x/mcp.json'
  const thread = client.startThread({ workingDirectory: workdir, permissionMode: PERMISSION_MODES.READONLY, mcpConfigPath: configPath })
  const prepared = client.prepareInput({ input: 'hello', threadId: '', threadOptions: thread.threadOptions, client })
  assert.equal(prepared.args[prepared.args.indexOf('--mcp-config') + 1], configPath)
  assert.equal(prepared.args.includes('--strict-mcp-config'), false)
  assert.equal(prepared.args.includes('-y'), false)
  assert.equal('CODEBUDDY_API_KEY' in prepared.env, false, 'account mode does not inject a key')
  assert.equal(prepared.env.PATH, 'preserved')
})

test('mcpConfigPath leaves Responses product config, permission mode and other args untouched', () => {
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    apiKey: 'sk-test-mcp-responses',
    baseUrl: 'https://gateway.example/v1',
    api: 'openai-responses',
    env: { PATH: 'preserved' },
  })
  const thread = client.startThread({
    workingDirectory: workdir,
    model: 'resp-model',
    effort: 'high',
    contextWindow: 'max',
    permissionMode: PERMISSION_MODES.AUTO,
    additionalDirectories: ['C:/shared'],
    mcpConfigPath: 'C:/temp/mcp.json',
  })
  const prepared = client.prepareInput({ input: 'hello', threadId: 'thread-1', threadOptions: thread.threadOptions, client })
  assert.ok(prepared.args.includes('-y'))
  assert.equal(prepared.args[prepared.args.indexOf('-r') + 1], 'thread-1')
  assert.equal(prepared.args[prepared.args.indexOf('--effort') + 1], 'high')
  assert.equal(prepared.args[prepared.args.indexOf('--context-window') + 1], 'max')
  assert.equal(prepared.args[prepared.args.indexOf('--add-dir') + 1], 'C:/shared')
  assert.equal(prepared.args[prepared.args.indexOf('--mcp-config') + 1], 'C:/temp/mcp.json')
  assert.equal(prepared.args.includes('--strict-mcp-config'), false)
  const productConfig = JSON.parse(prepared.env[ACC_PRODUCT_CONFIG_ENV])
  assert.equal(productConfig.models[0].api, 'openai-responses')
  assert.equal(productConfig.models[0].url, 'https://gateway.example/v1')
  assert.equal(prepared.env.CODEBUDDY_API_KEY, 'sk-test-mcp-responses', 'model API key stays in env, not in MCP config')
})

// ---------------------------------------------------------------------------
// 3. Agent 接线：临时文件生命周期 / 权限矩阵 / 进程级 MCP server
// ---------------------------------------------------------------------------

test('ordinary CodeBuddy turn injects writable orchestrator MCP, cleans temp file, and stdio tools reach the bridge', async () => {
  const startCallsBefore = bridgeStartCalls
  const { sessionId, captured, done } = await runTurn({ orchestration: null })
  assert.equal(done.reason, 'completed')
  assert.equal(bridgeStartCalls, startCallsBefore + 1, 'bridge is started lazily once')
  assert.equal(captured.existsDuringRun, true, 'config file exists while the CLI turn runs')
  assert.equal(captured.options.permissionMode, PERMISSION_MODES.READONLY)
  assert.ok(captured.configPath)
  const server = captured.config.mcpServers['mindcraft-orchestrator']
  assert.equal(server.defer_loading, false)
  const ctx = JSON.parse(server.env.ORCH_CTX)
  assert.deepEqual(ctx, {
    provider: 'codebuddy',
    cwd: workdir,
    commander: { provider: 'codebuddy', chatKey: sessionId },
    allowWrite: true,
  })
  assert.equal(captured.configPath.includes(FIXTURE_PROVIDER_KEY), false)
  assert.equal(JSON.stringify(captured.config).includes(FIXTURE_PROVIDER_KEY), false, 'provider API key is never written to MCP config')
  assert.equal(fs.existsSync(captured.configPath), false, 'per-turn config file removed after AGENT_DONE')
  assert.equal(fs.existsSync(captured.dirPath), false, 'temp dir removed after turn')

  // 真实 mcpStdioServer 子进程用配置里的 env 经真实 HTTP bridge 返回工具。
  await withConfigStdio(server.env, async (client) => {
    const list = await client.request({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.deepEqual(list.result.tools.map(t => t.name), [
      'orchestrate_list_sessions', 'orchestrate_status', 'orchestrate_send',
    ])
    assert.equal(orchCalls.lists.includes(true), true)
    const call = await client.request({
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'orchestrate_send', arguments: { session: 'target', prompt: 'do it' } },
    })
    assert.equal(call.result.isError, undefined)
    const dispatched = orchCalls.dispatches.at(-1)
    assert.equal(dispatched.tool, 'orchestrate_send')
    assert.equal(dispatched.ctx.provider, 'codebuddy')
    assert.equal(dispatched.ctx.cwd, workdir)
    assert.deepEqual(dispatched.ctx.commander, { provider: 'codebuddy', chatKey: sessionId })
    assert.equal(dispatched.ctx.allowWrite, true)
  })
})

test('orchestrated worker turn is read-only: no write tools listed, direct write call rejected by core, temp cleaned', async () => {
  const { sessionId, captured, done } = await runTurn({
    orchestration: { by: 'claude-commander', target: { cliSessionId: 'cli-worker' } },
  })
  assert.equal(done.reason, 'completed')
  const server = captured.config.mcpServers['mindcraft-orchestrator']
  const ctx = JSON.parse(server.env.ORCH_CTX)
  assert.equal(ctx.provider, 'codebuddy')
  assert.equal(ctx.commander.chatKey, sessionId)
  assert.equal(ctx.allowWrite, false, 'worker turn must not write orchestrate recursively')
  assert.equal(fs.existsSync(captured.configPath), false)

  await withConfigStdio(server.env, async (client) => {
    const list = await client.request({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.deepEqual(list.result.tools.map(t => t.name), ['orchestrate_list_sessions', 'orchestrate_status'])
    const call = await client.request({
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'orchestrate_send', arguments: { session: 'other', prompt: 'recursive' } },
    })
    assert.equal(call.result.isError, true, 'direct hidden write tool call is rejected')
    const dispatched = orchCalls.dispatches.at(-1)
    assert.equal(dispatched.tool, 'orchestrate_send')
    assert.equal(dispatched.ctx.allowWrite, false, 'bridge must receive worker ctx even for hidden tool calls')
  })
})

test('report wake turn restores write tools', async () => {
  const { captured, done } = await runTurn({
    orchestration: { by: 'orchestration-report', report: true, targets: [] },
  })
  assert.equal(done.reason, 'completed')
  const server = captured.config.mcpServers['mindcraft-orchestrator']
  assert.equal(JSON.parse(server.env.ORCH_CTX).allowWrite, true)
  assert.equal(fs.existsSync(captured.configPath), false)
  await withConfigStdio(server.env, async (client) => {
    const list = await client.request({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.deepEqual(list.result.tools.map(t => t.name), [
      'orchestrate_list_sessions', 'orchestrate_status', 'orchestrate_send',
    ])
  })
})

test('programmatic orchestration dispatch forwards _orchestration so worker turn stays read-only', async () => {
  const sender = makeSender()
  windows.length = 0
  windows.push({ isDestroyed: () => false, webContents: sender })
  let captured = null
  const sessionId = `codebuddy-session-prog-${++seq}`
  script = [
    async (thread) => {
      const configPath = thread.options.mcpConfigPath || ''
      captured = configPath && fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : null
    },
    init(`cli-${sessionId}`),
    result(),
  ]
  const accepted = await orchestratorDeps.codebuddy.runProgrammaticQuery({
    prompt: 'worker task',
    cwd: workdir,
    sessionId,
    model: 'm1',
    permissionMode: PERMISSION_MODES.READONLY,
    _orchestration: { by: 'codex-commander', target: { cliSessionId: 'cli-worker' } },
  })
  assert.equal(accepted.accepted, true)
  const done = await waitFor(() => doneOf(sender), 'AGENT_DONE')
  assert.equal(done.reason, 'completed')
  const server = captured.mcpServers['mindcraft-orchestrator']
  assert.equal(JSON.parse(server.env.ORCH_CTX).allowWrite, false)
  assert.equal(JSON.parse(server.env.ORCH_CTX).commander.chatKey, sessionId)
  windows.length = 0
})

test('CLI error path still cleans up the per-turn MCP config file', async () => {
  const { captured, done } = await runTurn({ events: [new Error('CodeBuddy CLI exited with code 1: boom')] })
  assert.equal(done.reason, 'failed')
  assert.equal(captured.existsDuringRun, true)
  assert.equal(fs.existsSync(captured.configPath), false)
  assert.equal(fs.existsSync(captured.dirPath), false)
})

test('orchestration switch off: no MCP config injected and no bridge started', async () => {
  codebuddyAgent.resetCodebuddyRuntime()
  await new Promise(resolve => setTimeout(resolve, 20))
  orchestrationEnabled = false
  const startCallsBefore = bridgeStartCalls
  const { captured, done } = await runTurn({ orchestration: null })
  assert.equal(done.reason, 'completed')
  assert.equal(captured.options.mcpConfigPath, undefined)
  assert.equal(bridgeStartCalls, startCallsBefore, 'no bridge started while switch is off')
  // 下一轮即使在同一进程恢复开关，也能重新懒启动
  orchestrationEnabled = true
  const second = await runTurn({ orchestration: null })
  assert.equal(second.done.reason, 'completed')
  assert.equal(bridgeStartCalls, startCallsBefore + 1)
  assert.equal(second.captured.existsDuringRun, true)
  assert.equal(fs.existsSync(second.captured.configPath), false)
})

test('bridge failure degrades to chat without orchestrator tools and leaks no bridge token/ctx', async () => {
  codebuddyAgent.resetCodebuddyRuntime()
  await new Promise(resolve => setTimeout(resolve, 20))
  bridgeFactoryShouldFail = true
  const warnings = []
  const originalWarn = console.warn
  console.warn = (...args) => { warnings.push(args.map(String).join(' ')) }
  try {
    const { captured, done } = await runTurn({ orchestration: null })
    assert.equal(done.reason, 'completed')
    assert.equal(captured.options.mcpConfigPath, undefined)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /BRIDGE_TEST_FAIL/)
    assert.equal(warnings[0].includes('bridge-test-token'), false)
  } finally {
    console.warn = originalWarn
  }
  bridgeFactoryShouldFail = false
  const retry = await runTurn({ orchestration: null })
  assert.equal(retry.captured.existsDuringRun, true, 'bridge can be retried after an injection failure')
  assert.equal(fs.existsSync(retry.captured.configPath), false)
})

test('resetCodebuddyRuntime stops the bridge and removes any tracked temp config', async () => {
  // 先触发一轮让 bridge 启动
  const first = await runTurn({ orchestration: null })
  assert.equal(fs.existsSync(first.captured.configPath), false)
  const stopCallsBefore = bridgeStopCalls
  codebuddyAgent.resetCodebuddyRuntime()
  await waitFor(() => bridgeStopCalls === stopCallsBefore + 1, 'bridge stop')
  // 再次 reset 不再重复 stop 已释放的 bridge
  codebuddyAgent.resetCodebuddyRuntime()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(bridgeStopCalls, stopCallsBefore + 1)
})

test('reset during an in-flight turn removes its tracked temp config file immediately', async () => {
  let markStarted
  const started = new Promise(resolve => { markStarted = resolve })
  let release
  const gate = new Promise(resolve => { release = resolve })
  let activePath = ''
  let activeDir = ''
  script = [
    async (thread) => {
      activePath = thread.options.mcpConfigPath || ''
      activeDir = activePath ? path.dirname(activePath) : ''
      markStarted()
      await gate
    },
    init('cli-reset-active'),
    result(),
  ]
  const sender = makeSender()
  const sessionId = `codebuddy-session-reset-active-${++seq}`
  const accepted = await agentQuery({ sender }, {
    prompt: 'hi', cwd: workdir, sessionId, model: 'm1', permissionMode: PERMISSION_MODES.READONLY,
  })
  assert.equal(accepted.accepted, true)
  try {
    await started
    assert.equal(fs.existsSync(activePath), true)
    const stopCallsBefore = bridgeStopCalls
    codebuddyAgent.resetCodebuddyRuntime()
    assert.equal(fs.existsSync(activePath), false, 'reset cleans pending per-turn config even before CLI settles')
    assert.equal(fs.existsSync(activeDir), false)
    await waitFor(() => bridgeStopCalls === stopCallsBefore + 1, 'bridge stop after reset')
  } finally {
    release()
  }
  await new Promise(resolve => setTimeout(resolve, 20))
})

// ---------------------------------------------------------------------------
// 4. 进程级 fail-closed：缺失 ORCH_CTX
// ---------------------------------------------------------------------------

test('stdio MCP server: missing ORCH_CTX fails closed to read-only tools', async () => {
  const bridge = await startOrchestratorHttpBridge({
    dispatch: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    describeTools: allowWrite => [
      { name: 'orchestrate_list_sessions', description: 'list' },
      ...(allowWrite ? [{ name: 'orchestrate_send', description: 'send' }] : []),
    ],
    log: () => {},
  })
  try {
    const env = {
      ORCH_BRIDGE_PORT: String(bridge.port),
      ORCH_BRIDGE_TOKEN: bridge.token,
    }
    await withConfigStdio(env, async (client) => {
      const list = await client.request({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
      assert.deepEqual(list.result.tools.map(t => t.name), ['orchestrate_list_sessions'])
    })
  } finally {
    await bridge.stop()
  }
})
