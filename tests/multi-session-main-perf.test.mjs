import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

// Mock Electron before requiring main-process modules
const ipcHandlers = new Map()
let mockElectronUserDataDir = os.tmpdir()
const electronMock = {
  app: {
    getPath(name) {
      if (name === 'userData') return mockElectronUserDataDir
      return os.tmpdir()
    },
  },
  ipcMain: {
    handle(channel, fn) { ipcHandlers.set(channel, fn) },
    on(channel, fn) { ipcHandlers.set(`on:${channel}`, fn) },
  },
  BrowserWindow: {
    getAllWindows: () => [],
    getFocusedWindow: () => null,
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
  },
  session: {},
  shell: {},
}
const electronPath = require.resolve('electron')
require.cache[electronPath] = {
  id: electronPath,
  filename: electronPath,
  loaded: true,
  exports: electronMock,
  children: [],
  parent: null,
  path: electronPath,
  isPreloading: false,
}

const sessionRegistry = require('../packages/agent/electron/sessionRegistry')
const sessionRepository = require('../packages/agent/electron/sessionRepository')
const { getDb } = require('../packages/agent/electron/db')
const claudeAgent = require('../packages/agent/electron/claudeAgent')
const { createConversationLog } = require('../packages/agent/electron/shared/conversationLog')
const {
  AntigravityAcpTransport,
  AntigravityTransportManager,
} = require('../packages/agent/electron/antigravity/acpTransport')
const {
  acpToolUpdateToItem,
} = require('../packages/agent/electron/antigravity/acpSessionTransform')
const {
  buildAntigravityOrchestratorMcpServers,
} = require('../packages/agent/electron/antigravity/orchestratorMcp')
const {
  buildCodebuddyOrchestratorMcpConfig,
} = require('../packages/agent/electron/codebuddy/orchestratorMcp')
const {
  parseNodeMajorVersion,
  probeSystemNodeExecutableAsync,
  resolveMcpNodeRunner,
  setMcpNodeRunnerCacheForTest,
  resetMcpNodeRunnerCacheForTest,
} = require('../packages/agent/electron/orchestratorBridge/nodeRunner')
const { createAntigravityAgent } = require('../packages/agent/electron/antigravityAgent')
const { ANTIGRAVITY_CHANNELS } = require('../packages/agent/electron/antigravity/channels')
const { createAntigravityRuntimeConfig } = require('../packages/agent/electron/antigravity/runtimeConfig')

const tempDirs = []
function makeTempDir(prefix = 'mc-multi-perf-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

process.on('exit', () => {
  for (const dir of tempDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}
  }
})

// ---------------------------------------------------------------------------
// 1. 486 legacy session-registry files: 1 initial load, 0 readFileSync on 99 misses
// ---------------------------------------------------------------------------

test('perf 1a: 486 legacy session-registry files incur 1 initial load and strictly 0 fs.readFileSync / fs.readdirSync across 99 subsequent miss queries', async () => {
  const userDataDir = makeTempDir('mc-reg-486-')
  const sessionsDir = path.join(userDataDir, 'session-registry', 'sessions')
  fs.mkdirSync(sessionsDir, { recursive: true })

  const indexData = { schemaVersion: 2, sessions: {}, providers: {} }
  for (let i = 0; i < 486; i += 1) {
    const chatKey = `legacy-chat-${i}`
    const cliSessionId = `legacy-cli-${i}`
    const filePath = `C:/Users/demo/.claude/projects/repo/${cliSessionId}.jsonl`
    const record = {
      schemaVersion: 1,
      chatKey,
      agent: i % 2 === 0 ? 'claude' : 'codex',
      projectId: 'proj-legacy',
      cwd: 'D:/repo',
      title: `Legacy Session ${i}`,
      titleSource: 'provider',
      provider: { cliSessionId, filePath },
      runtime: { model: 'claude-sonnet-4-5' },
      createdAt: 1700000000000 + i,
      updatedAt: 1700000000000 + i,
    }
    fs.writeFileSync(path.join(sessionsDir, `${encodeURIComponent(chatKey)}.json`), JSON.stringify(record))
    indexData.sessions[chatKey] = {
      agent: record.agent,
      cliSessionId,
      filePath,
      updatedAt: record.updatedAt,
      path: `sessions/${encodeURIComponent(chatKey)}.json`,
    }
    indexData.providers[`${record.agent}:session:${cliSessionId}`] = chatKey
  }
  fs.writeFileSync(path.join(userDataDir, 'session-registry', 'index.json'), JSON.stringify(indexData))
  sessionRegistry.clearSessionRegistryMemoryCache({ userDataDir })

  const origReadFileSync = fs.readFileSync
  const origReaddirSync = fs.readdirSync
  let readFileCalls = 0
  let readdirCalls = 0

  fs.readFileSync = function patchedReadFileSync(...args) {
    readFileCalls += 1
    return origReadFileSync.apply(this, args)
  }
  fs.readdirSync = function patchedReaddirSync(...args) {
    readdirCalls += 1
    return origReaddirSync.apply(this, args)
  }

  try {
    // Query #1 (miss): lazy initialization reads index.json + 486 legacy files once
    const firstMiss = sessionRegistry.findSessionRecordByProvider({
      agent: 'claude',
      cliSessionId: 't201-sqlite-only-0',
      filePath: 'C:/Users/demo/.claude/projects/repo/t201-sqlite-only-0.jsonl',
    }, { userDataDir })
    assert.equal(firstMiss, null)
    assert.equal(readdirCalls, 1, 'initial lazy load reads sessions directory once')
    assert.equal(readFileCalls, 487, 'initial lazy load reads index.json + 486 session json files once')

    // Reset counters for subsequent 99 miss queries
    readFileCalls = 0
    readdirCalls = 0

    for (let i = 1; i < 100; i += 1) {
      const miss = sessionRegistry.findSessionRecordByProvider({
        agent: 'claude',
        cliSessionId: `t201-sqlite-only-${i}`,
        filePath: `C:/Users/demo/.claude/projects/repo/t201-sqlite-only-${i}.jsonl`,
      }, { userDataDir })
      assert.equal(miss, null)
    }

    assert.equal(readFileCalls, 0, 'subsequent 99 miss queries must execute strictly 0 fs.readFileSync calls')
    assert.equal(readdirCalls, 0, 'subsequent 99 miss queries must execute strictly 0 fs.readdirSync calls')

    // O(1) hit queries & listSessionRecords also perform 0 disk reads
    const hit = sessionRegistry.findSessionRecordByProvider({
      agent: 'claude',
      cliSessionId: 'legacy-cli-484',
    }, { userDataDir })
    assert.equal(hit?.chatKey, 'legacy-chat-484')
    assert.equal(sessionRegistry.getSessionRecord('legacy-chat-12', { userDataDir })?.title, 'Legacy Session 12')
    assert.equal(sessionRegistry.listSessionRecords({ userDataDir }).length, 486)
    assert.equal(readFileCalls, 0, 'O(1) hit & list queries must execute 0 fs.readFileSync calls')
    assert.equal(readdirCalls, 0, 'O(1) hit & list queries must execute 0 fs.readdirSync calls')

    // Incremental upsert & delete update memory index in-place with 0 directory rescans
    sessionRegistry.upsertSessionRecord({
      chatKey: 'new-incremental-chat',
      agent: 'claude',
      cwd: 'D:/repo',
      title: 'Incremental',
      provider: { cliSessionId: 'inc-cli-1', filePath: 'C:/repo/inc-cli-1.jsonl' },
    }, { userDataDir })
    assert.equal(readdirCalls, 0, 'upsertSessionRecord must not rescan sessions directory')
    assert.equal(sessionRegistry.findSessionRecordByProvider({ agent: 'claude', cliSessionId: 'inc-cli-1' }, { userDataDir })?.chatKey, 'new-incremental-chat')

    sessionRegistry.deleteSessionRecordsByProvider({ agent: 'claude', cliSessionId: 'inc-cli-1' }, { userDataDir })
    assert.equal(readdirCalls, 0, 'deleteSessionRecordsByProvider must not rescan sessions directory')
    assert.equal(sessionRegistry.findSessionRecordByProvider({ agent: 'claude', cliSessionId: 'inc-cli-1' }, { userDataDir }), null)
  } finally {
    fs.readFileSync = origReadFileSync
    fs.readdirSync = origReaddirSync
  }
})

test('perf 1b: claudeAgent stops SQLite→registry penetration for T201 rows and caches static .jsonl summaries per (filePath, mtimeMs, size)', async () => {
  const userDataDir = makeTempDir('mc-claude-scan-')
  const fakeCwd = path.join(userDataDir, 'workspace-proj')
  fs.mkdirSync(fakeCwd, { recursive: true })
  claudeAgent.__test__.setSessionRegistryOptionsForTest({ userDataDir })

  const projectJsonlDir = claudeAgent.__test__.getClaudeProjectsRootDir(fakeCwd)
  fs.mkdirSync(projectJsonlDir, { recursive: true })

  try {
    // Create 17 .jsonl files (simulating 16 static transcripts + 1 actively streaming transcript)
    const filePaths = []
    for (let i = 0; i < 17; i += 1) {
      const fp = path.join(projectJsonlDir, `claude-sess-${i}.jsonl`)
      const row = JSON.stringify({
        type: 'user',
        uuid: `u-${i}`,
        message: { role: 'user', content: `Task number ${i}` },
      })
      fs.writeFileSync(fp, `${row}\n`, 'utf8')
      filePaths.push(fp)
    }

    // First scan populates SQLite rows (with default empty runtime) and per-file summary cache
    const firstScan = await claudeAgent.__test__.scanCliSessionsForProject(fakeCwd)
    assert.equal(firstScan.length, 17)

    // Verify readClaudeSessionMetaByFilePath & readClaudeSessionMeta do NOT penetrate to legacy session-registry
    // when the session already exists in SQLite (even with empty runtime).
    // Seed a legacy registry record with a conflicting stale model to prove SQLite short-circuits before registry!
    sessionRegistry.upsertSessionRecord({
      chatKey: 'stale-legacy-row',
      agent: 'claude',
      cwd: fakeCwd,
      provider: { cliSessionId: 'claude-sess-0', filePath: filePaths[0] },
      runtime: { model: 'stale-legacy-model-should-not-leak' },
    }, { userDataDir })

    const metaByFile = await claudeAgent.__test__.readClaudeSessionMetaByFilePath(filePaths[0])
    assert.deepEqual(metaByFile, {}, 'T201 SQLite row with empty runtime must short-circuit and return {} without falling through to legacy registry')
    const metaByCli = await claudeAgent.__test__.readClaudeSessionMeta(fakeCwd, 'claude-sess-0')
    assert.deepEqual(metaByCli, {}, 'readClaudeSessionMeta must short-circuit on existing T201 SQLite row')

    // Append to ONLY file #16 (simulating active streaming), invalidating composite directory signature
    const futureTime = new Date(Date.now() + 5000)
    fs.appendFileSync(filePaths[16], `${JSON.stringify({ type: 'assistant', uuid: 'a-16', message: { role: 'assistant', content: 'streaming reply' } })}\n`)
    fs.utimesSync(filePaths[16], futureTime, futureTime)

    // Count reads of the 16 untouched static .jsonl files during second scan
    const staticFileSet = new Set(filePaths.slice(0, 16).map(p => path.resolve(p).toLowerCase()))
    const origOpenSync = fs.openSync
    const origReadFileSync = fs.readFileSync
    let staticFileReads = 0
    fs.openSync = function patchedOpenSync(targetPath, ...rest) {
      if (typeof targetPath === 'string' && staticFileSet.has(path.resolve(targetPath).toLowerCase())) {
        staticFileReads += 1
      }
      return origOpenSync.call(this, targetPath, ...rest)
    }
    fs.readFileSync = function patchedReadFileSync(targetPath, ...rest) {
      if (typeof targetPath === 'string' && staticFileSet.has(path.resolve(targetPath).toLowerCase())) {
        staticFileReads += 1
      }
      return origReadFileSync.call(this, targetPath, ...rest)
    }

    try {
      const secondScan = await claudeAgent.__test__.scanCliSessionsForProject(fakeCwd)
      assert.equal(secondScan.length, 17)
      assert.equal(staticFileReads, 0, 'the 16 unchanged .jsonl files must hit per-file summary cache with 0 disk reads')
    } finally {
      fs.openSync = origOpenSync
      fs.readFileSync = origReadFileSync
    }

    // Verify sessionRepository.getSession registryFallback uses O(1) getSessionRecord
    const db = await getDb({ userDataDir })
    const legacyFallback = sessionRepository.getSession(db, 'stale-legacy-row', { registryFallback: true, userDataDir })
    assert.equal(legacyFallback?.chatKey, 'stale-legacy-row')
  } finally {
    claudeAgent.__test__.setSessionRegistryOptionsForTest(null)
    try { fs.rmSync(projectJsonlDir, { recursive: true, force: true }) } catch (_) {}
  }
})

// ---------------------------------------------------------------------------
// 2. acpTransport + antigravityAgent: skip second-turn loadSession & never swallow live reply
// ---------------------------------------------------------------------------

function createRealisticFakeAcpClient(sessionId = 'agy-keepalive-session-1') {
  class RealisticFakeClient extends EventEmitter {
    constructor() {
      super()
      this.connection = Object.assign(new EventEmitter(), {
        closed: false,
        closing: false,
        child: { stderr: new EventEmitter() },
        terminateCalls: 0,
        terminate() { this.terminateCalls += 1; this.closed = true; return true },
      })
      this.permission = { cancelAll: () => 0 }
      this.calls = []
      this.turnIndex = 0
      this.state = {
        sessionId,
        models: { currentModelId: 'gemini-4-carbon-high', availableModels: [{ modelId: 'gemini-4-carbon-high' }] },
        modes: { currentModeId: 'accept-edits', availableModes: [{ id: 'default' }, { id: 'accept-edits' }, { id: 'plan' }] },
        configOptions: [
          { id: 'model', currentValue: 'gemini-4-carbon', options: [{ value: 'gemini-4-carbon' }] },
          { id: 'thought_level', currentValue: 'high', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
          { id: 'mode', currentValue: 'accept-edits', options: [{ id: 'default' }, { id: 'accept-edits' }, { id: 'plan' }] },
        ],
      }
    }
    async initialize() {
      this.calls.push('initialize')
      return { protocolVersion: 1, agentInfo: { version: '1.5.31' }, authMethods: [{ id: 'gemini-api-key' }], agentCapabilities: {} }
    }
    async authenticate() {
      this.calls.push('authenticate')
      return {}
    }
    async newSession() {
      this.calls.push('newSession')
      return this.state
    }
    async loadSession(params) {
      this.calls.push('loadSession')
      // Simulate real session/load spraying historical replay chunks
      this.emit('sessionUpdate', {
        sessionId: params.sessionId,
        replay: true,
        phase: 'replay',
        update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'historical question' } },
      })
      this.emit('sessionUpdate', {
        sessionId: params.sessionId,
        replay: true,
        phase: 'replay',
        update: { sessionUpdate: 'agent_message_chunk', messageId: 'hist-1', content: { type: 'text', text: 'OK' } },
      })
      return this.state
    }
    getSessionState() { return this.state }
    async setMode() { return {} }
    async setModel() { return {} }
    async setConfigOption() { return { configOptions: this.state.configOptions } }
    async listSessions() {
      this.calls.push('listSessions')
      return { sessions: [{ sessionId, title: 'Keepalive Session', cwd: process.cwd(), updatedAt: '2026-01-01T00:00:00.000Z' }] }
    }
    async prompt() {
      this.calls.push('prompt')
      this.turnIndex += 1
      // Deliberately emit 'OK' on turn 2 as well (identical to replay text 'OK') to prove
      // beginReplay / replaySeen NEVER misclassifies or swallows the new turn's first live reply!
      const replyText = this.turnIndex === 1 ? 'First turn live answer' : 'OK'
      this.emit('sessionUpdate', {
        sessionId,
        replay: false,
        phase: 'live',
        update: { sessionUpdate: 'agent_message_chunk', messageId: `live-msg-${this.turnIndex}`, content: { type: 'text', text: replyText } },
      })
      return { stopReason: 'end_turn' }
    }
    async cancelSession() {}
    async close() {
      this.calls.push('close')
      this.connection.closed = true
      this.connection.emit('close', {})
    }
  }
  return new RealisticFakeClient()
}

function makeMemoryConf() {
  const map = new Map()
  return {
    get: (k, d) => (map.has(k) ? map.get(k) : d),
    set: (k, v) => map.set(k, v),
  }
}

async function waitForDoneEvent(pushed, sessionId, runId, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const hit = pushed.find(item => (
      item.channel === ANTIGRAVITY_CHANNELS.AGENT_DONE
      && item.payload?.sessionId === sessionId
      && (!runId || item.payload?.runId === runId)
    ))
    if (hit) return hit.payload
    await new Promise(r => setTimeout(r, 5))
  }
  throw new Error(`Timed out waiting for AGENT_DONE on ${sessionId}`)
}

test('perf 2: acpTransport skips redundant session/load on second turn for same sessionId + cwd, preserves first live reply, and reuses idle transport for scan', async () => {
  const userDataDir = makeTempDir('mc-agy-reuse-')
  const sessionId = 'agy-keepalive-session-1'
  let clientSpawnCount = 0
  const fakeClient = createRealisticFakeAcpClient(sessionId)

  const manager = new AntigravityTransportManager()
  const origAcquire = manager.acquire.bind(manager)
  manager.acquire = (chatKey, options) => origAcquire(chatKey, {
    ...options,
    clientFactory: () => {
      clientSpawnCount += 1
      return fakeClient
    },
  })

  const conf = makeMemoryConf()
  const runtimeConfig = createAntigravityRuntimeConfig({
    conf,
    repository: { read: async () => null, write: async () => ({ ok: true }) },
    userDataDir,
  })
  runtimeConfig.readRequestRuntime = async () => ({
    authMode: 'apiKey',
    providerId: 'p-test',
    apiKey: 'test-secret',
    baseUrl: 'http://127.0.0.1:9000/antigravity',
    model: 'gemini-4-carbon',
    thoughtLevel: 'high',
    runMode: 'auto',
    source: 'provider',
  })

  const pushed = []
  const sender = {
    isDestroyed: () => false,
    send: (channel, payload) => pushed.push({ channel, payload }),
  }

  const agent = createAntigravityAgent({
    manager,
    runtimeConfig,
    userDataDir: () => userDataDir,
    findExecutable: async () => 'C:/fake/agy.exe',
    getCapabilities: async () => ({ compatible: true, missing: [], version: '1.5.31' }),
    checkReadiness: async () => ({ ready: true }),
    getFullEnvImpl: () => ({}),
    getOrchestrationEnabled: () => false,
  })
  agent.setupAntigravityHandlers({ ipcMain: electronMock.ipcMain })

  try {
    // Turn 1: Resume existing sessionId -> runs loadSession once (1 time)
    const t1 = await agent.handleAgentQuery({ sender }, {
      sessionId: 'chat-keepalive',
      cwd: process.cwd(),
      cliSessionId: sessionId,
      prompt: 'Turn 1 question',
    })
    assert.equal(t1.accepted, true)
    const d1 = await waitForDoneEvent(pushed, 'chat-keepalive', t1.runId)
    assert.equal(d1.reason, 'completed')
    assert.equal(fakeClient.calls.filter(c => c === 'loadSession').length, 1, 'Turn 1 calls loadSession once')
    assert.equal(clientSpawnCount, 1, 'single agy.exe transport spawned')

    // Replay chunks from Turn 1 loadSession must NEVER leak to AGENT_MESSAGE IPC
    const replayLeaks = pushed.filter(item => (
      item.channel === ANTIGRAVITY_CHANNELS.AGENT_MESSAGE
      && (item.payload.msg?._historyReplay || item.payload.msg?.message?.content?.[0]?.text === 'historical question')
    ))
    assert.equal(replayLeaks.length, 0, 'session/load replay chunks must be blocked before IPC')

    const turn1Assistant = pushed
      .filter(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_MESSAGE && item.payload.msg?.type === 'assistant')
      .map(item => item.payload.msg.message.content[0].text)
      .join('')
    assert.equal(turn1Assistant, 'First turn live answer')

    // Turn 2 on SAME chatKey + sessionId + cwd: must skip loadSession and emit 'OK' 100% intact!
    pushed.length = 0
    const t2 = await agent.handleAgentQuery({ sender }, {
      sessionId: 'chat-keepalive',
      cwd: process.cwd(),
      cliSessionId: sessionId,
      prompt: 'Turn 2 question',
    })
    assert.equal(t2.accepted, true)
    const d2 = await waitForDoneEvent(pushed, 'chat-keepalive', t2.runId)
    assert.equal(d2.reason, 'completed')

    assert.equal(fakeClient.calls.filter(c => c === 'loadSession').length, 1, 'Turn 2 MUST skip redundant session/load')
    assert.equal(fakeClient.calls.filter(c => c === 'prompt').length, 2, 'Turn 2 executes prompt directly')

    const turn2Assistant = pushed
      .filter(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_MESSAGE && item.payload.msg?.type === 'assistant')
      .map(item => item.payload.msg.message.content[0].text)
      .join('')
    assert.equal(turn2Assistant, 'OK', 'Turn 2 first live streaming reply must NOT be swallowed by beginReplay')

    // Scan while transport is idle: reuses the alive transport with 0 ephemeral process spawns!
    const spawnsBeforeScan = clientSpawnCount
    const scanRes = await ipcHandlers.get(ANTIGRAVITY_CHANNELS.SCAN_SESSIONS)({ sender }, { cwd: process.cwd() })
    assert.equal(scanRes.sessions.length, 1)
    assert.equal(clientSpawnCount, spawnsBeforeScan, 'SCAN_SESSIONS must reuse idle connected transport instead of spawning ephemeral agy.exe')
    assert.ok(Date.parse(scanRes.sessions[0].updatedAt) > Date.parse('2026-01-01T00:00:00.000Z'), 'scan merges latest in-memory turn activity timestamp')
  } finally {
    await agent.resetAntigravityRuntime()
  }
})

// ---------------------------------------------------------------------------
// 3. 45ms streaming IPC coalescing, strict boundary flush ordering & zero item.updated log writes
// ---------------------------------------------------------------------------

test('perf 3: 100 item.updated + 100 assistant chunks within 45ms coalesce, flush strictly in-order before boundaries, write 0 item.updated to conversationLog, strip redundant tool fields, and auto-truncate >8MB logs', async () => {
  // 3a) Verify acpToolUpdateToItem strips bulky content / rawOutput duplicates while retaining aggregated_output & changes
  const bigText = 'X'.repeat(50 * 1024)
  const readItem = acpToolUpdateToItem({
    toolCallId: 'read-50k',
    name: 'read_file',
    kind: 'read',
    status: 'completed',
    rawInput: { Path: 'D:/big.txt' },
    rawOutput: bigText,
    content: [{ type: 'content', content: { type: 'text', text: bigText } }],
  })
  assert.equal(readItem.aggregated_output, bigText)
  assert.equal('rawOutput' in readItem, false, 'rawOutput duplicate stripped from item')
  assert.equal('content' in readItem, false, 'raw content array duplicate stripped from item')
  assert.ok(Buffer.byteLength(JSON.stringify(readItem)) < 60 * 1024, 'single 50KB output no longer bloats 3x to 150KB')

  // 3b) Verify 45ms streaming coalescing, boundary flush ordering, conversationLog filtering & >8MB auto-truncation
  const userDataDir = makeTempDir('mc-agy-batch-')
  const chatKey = 'chat-stream-coalesce'

  class BurstFakeTransport extends EventEmitter {
    constructor() {
      super()
      this.sessionId = 'sess-burst-1'
      this.closed = false
    }
    async start() {
      return {
        sessionId: this.sessionId,
        protocolVersion: 1,
        resumed: false,
        fellBack: false,
        configOptions: [
          { id: 'model', currentValue: 'gemini-4-carbon', options: [{ value: 'gemini-4-carbon' }] },
          { id: 'thought_level', currentValue: 'high', options: [{ value: 'high' }] },
        ],
      }
    }
    async applySelections() {
      return {
        sessionId: this.sessionId,
        protocolVersion: 1,
        configOptions: [
          { id: 'model', currentValue: 'gemini-4-carbon', options: [{ value: 'gemini-4-carbon' }] },
          { id: 'thought_level', currentValue: 'high', options: [{ value: 'high' }] },
        ],
        ignored: [],
      }
    }
    getCapabilities() { return {} }
    async prompt() {
      // 1) Emit 100 agent_thought_chunk updates (produces 100 item.updated events) within < 45ms
      for (let i = 0; i < 100; i += 1) {
        this.emit('sessionUpdate', {
          sessionId: this.sessionId,
          phase: 'live',
          update: { sessionUpdate: 'agent_thought_chunk', messageId: 'th-1', content: { type: 'text', text: `T${i};` } },
        })
      }
      // 2) Transition to 100 assistant text chunks (flushActiveThought emits item.completed for th-1 first!)
      for (let i = 0; i < 100; i += 1) {
        this.emit('sessionUpdate', {
          sessionId: this.sessionId,
          phase: 'live',
          update: { sessionUpdate: 'agent_message_chunk', messageId: 'msg-a', content: { type: 'text', text: `A${i};` } },
        })
      }
      // 3) Emit a tool_call boundary (item.started) + 50 tool_call_update (item.updated) + completion (item.completed)
      this.emit('sessionUpdate', {
        sessionId: this.sessionId,
        phase: 'live',
        update: { sessionUpdate: 'tool_call', toolCallId: 'cmd-1', name: 'run_command', kind: 'execute', status: 'in_progress', rawInput: { CommandLine: 'echo ok' } },
      })
      for (let i = 0; i < 50; i += 1) {
        this.emit('sessionUpdate', {
          sessionId: this.sessionId,
          phase: 'live',
          update: { sessionUpdate: 'tool_call_update', toolCallId: 'cmd-1', kind: 'execute', status: 'in_progress', rawOutput: `line-${i}` },
        })
      }
      this.emit('sessionUpdate', {
        sessionId: this.sessionId,
        phase: 'live',
        update: { sessionUpdate: 'tool_call_update', toolCallId: 'cmd-1', kind: 'execute', status: 'completed', rawOutput: 'done-out' },
      })
      // 4) Emit final 20 assistant chunks right before turn completion
      for (let i = 0; i < 20; i += 1) {
        this.emit('sessionUpdate', {
          sessionId: this.sessionId,
          phase: 'live',
          update: { sessionUpdate: 'agent_message_chunk', messageId: 'msg-b', content: { type: 'text', text: `B${i};` } },
        })
      }
      return {
        stopReason: 'end_turn',
        usage: { inputTokens: 10, outputTokens: 20, cachedReadTokens: 0, cachedWriteTokens: 0, totalTokens: 30 },
      }
    }
    async close() { this.closed = true }
  }

  const burstTransport = new BurstFakeTransport()
  const fakeManager = {
    transports: new Map([[chatKey, burstTransport]]),
    acquire: () => burstTransport,
    get: () => burstTransport,
    close: async () => {},
    closeAll: async () => {},
    unblockConfiguration: () => {},
  }

  const conf = makeMemoryConf()
  const runtimeConfig = createAntigravityRuntimeConfig({
    conf,
    repository: { read: async () => null, write: async () => ({ ok: true }) },
    userDataDir,
  })
  runtimeConfig.readRequestRuntime = async () => ({
    authMode: 'apiKey',
    apiKey: 'secret',
    baseUrl: 'https://proxy.invalid',
    model: 'gemini-4-carbon',
    thoughtLevel: 'high',
    runMode: 'auto',
    source: 'provider',
  })

  let createdLog = null
  const pushed = []
  const sender = {
    isDestroyed: () => false,
    send: (channel, payload) => pushed.push({ channel, payload }),
  }

  const agent = createAntigravityAgent({
    manager: fakeManager,
    runtimeConfig,
    streamBatchIntervalMs: 45,
    userDataDir: () => userDataDir,
    conversationLogFactory: (opts) => {
      createdLog = createConversationLog(opts)
      // Pre-seed > 8.2 MB legacy bloated file to verify finalizeRun auto-truncation!
      fs.mkdirSync(path.dirname(opts.filePath), { recursive: true })
      const fillerLine = `${JSON.stringify({ type: 'legacy_filler', pad: 'Z'.repeat(8000) })}\n`
      fs.writeFileSync(opts.filePath, fillerLine.repeat(1060), 'utf8')
      assert.ok(fs.statSync(opts.filePath).size > 8 * 1024 * 1024)
      return createdLog
    },
    findExecutable: async () => 'C:/fake/agy.exe',
    getCapabilities: async () => ({ compatible: true, missing: [], version: '1.5.31' }),
    checkReadiness: async () => ({ ready: true }),
    getFullEnvImpl: () => ({}),
    getOrchestrationEnabled: () => false,
  })

  try {
    const accepted = await agent.handleAgentQuery({ sender }, {
      sessionId: chatKey,
      cwd: process.cwd(),
      prompt: 'run burst',
    })
    assert.equal(accepted.accepted, true)
    await waitForDoneEvent(pushed, chatKey, accepted.runId)

    const ipcMsgs = pushed
      .filter(item => item.channel === ANTIGRAVITY_CHANNELS.AGENT_MESSAGE)
      .map(item => item.payload.msg)

    // 100 thought item.updated -> coalesced to 1 before thought item.completed
    // 50 tool item.updated -> coalesced to 1 before tool item.completed
    const itemUpdatedMsgs = ipcMsgs.filter(m => m.type === 'item.updated')
    assert.equal(itemUpdatedMsgs.length, 2, '150 item.updated events in <45ms coalesce down to 2 latest snapshots (1 thought + 1 tool)')

    // 100 assistant A chunks -> coalesced to 1 before cmd-1 item.started
    // 20 assistant B chunks -> coalesced to 1 before turn.completed
    const assistantMsgs = ipcMsgs.filter(m => m.type === 'assistant')
    assert.equal(assistantMsgs.length, 2, '120 assistant delta chunks coalesce down to 2 segment deltas')

    const expectedA = Array.from({ length: 100 }, (_, i) => `A${i};`).join('')
    const expectedB = Array.from({ length: 20 }, (_, i) => `B${i};`).join('')
    assert.equal(assistantMsgs[0].message.content[0].text, expectedA, 'no assistant chunk lost in segment A')
    assert.equal(assistantMsgs[1].message.content[0].text, expectedB, 'no assistant chunk lost in segment B')

    // Strict ordering check across boundaries:
    // thought item.updated < thought item.completed < assistant A < cmd-1 item.started < cmd-1 item.updated < cmd-1 item.completed < assistant B < turn.completed < AGENT_DONE
    const idxThoughtUpd = ipcMsgs.findIndex(m => m.type === 'item.updated' && m.item?.id === 'thought:th-1')
    const idxThoughtDone = ipcMsgs.findIndex(m => m.type === 'item.completed' && m.item?.id === 'thought:th-1')
    const idxAssistA = ipcMsgs.indexOf(assistantMsgs[0])
    const idxCmdStart = ipcMsgs.findIndex(m => m.type === 'item.started' && m.item?.call_id === 'cmd-1')
    const idxCmdUpd = ipcMsgs.findIndex(m => m.type === 'item.updated' && m.item?.call_id === 'cmd-1')
    const idxCmdDone = ipcMsgs.findIndex(m => m.type === 'item.completed' && m.item?.call_id === 'cmd-1')
    const idxAssistB = ipcMsgs.indexOf(assistantMsgs[1])
    const idxTurnDone = ipcMsgs.findIndex(m => m.type === 'turn.completed')

    assert.ok(idxThoughtUpd >= 0 && idxThoughtUpd < idxThoughtDone, 'thought item.updated flushes before thought item.completed')
    assert.ok(idxThoughtDone < idxAssistA, 'thought completes before assistant segment A')
    assert.ok(idxAssistA < idxCmdStart, 'assistant segment A flushes before tool item.started')
    assert.ok(idxCmdStart < idxCmdUpd && idxCmdUpd < idxCmdDone, 'tool item.updated flushes between item.started and item.completed')
    assert.ok(idxCmdDone < idxAssistB && idxAssistB < idxTurnDone, 'assistant segment B flushes before turn.completed')

    // Wait briefly for serialized conversationLog append + async >8MB auto-truncate to settle
    const truncateDeadline = Date.now() + 1500
    while (Date.now() < truncateDeadline && fs.statSync(createdLog.filePath).size > 2 * 1024 * 1024) {
      await new Promise(r => setTimeout(r, 15))
    }
    const finalLogSize = fs.statSync(createdLog.filePath).size
    assert.ok(finalLogSize <= 2 * 1024 * 1024, `>8MB legacy conversationLog auto-truncated to ${finalLogSize} bytes (<= 2MB)`)

    const tail = await createdLog.readTail({ maxEvents: 500, maxBytes: 4 * 1024 * 1024 })
    const currentRunEvents = tail.events.filter(e => e._runId === accepted.runId)
    assert.equal(currentRunEvents.filter(e => e.type === 'item.updated').length, 0, 'strictly 0 item.updated written to conversationLog')
    const loggedAssistants = currentRunEvents.filter(e => e.type === 'assistant')
    assert.equal(loggedAssistants.length, 2, 'only 2 aggregated assistant segments written to conversationLog instead of 120 token lines')
    assert.equal(loggedAssistants[0].message.content[0].text, expectedA)
    assert.equal(loggedAssistants[1].message.content[0].text, expectedB)
  } finally {
    await agent.resetAntigravityRuntime()
  }
})

// ---------------------------------------------------------------------------
// 4. AntigravityTransportManager Idle Reaper + nodeRunner lightweight Node MCP bridge
// ---------------------------------------------------------------------------

test('perf 4a: AntigravityTransportManager Idle Reaper evicts LRU transports above maxIdleTransports and past idleTtlMs while never killing busy or permission-waiting instances', async () => {
  let fakeClock = 1_000_000
  const closedKeys = []

  function makeDummyClient(key) {
    const client = new EventEmitter()
    client.connection = Object.assign(new EventEmitter(), {
      closed: false,
      closing: false,
      child: { stderr: new EventEmitter() },
      terminate: () => true,
    })
    client.permission = { cancelAll: () => 0 }
    client.initialize = async () => ({ protocolVersion: 1, authMethods: [] })
    client.newSession = async () => ({ sessionId: `sid-${key}` })
    client.getSessionState = () => ({ sessionId: `sid-${key}` })
    client.prompt = () => new Promise(resolve => { client.resolvePrompt = resolve })
    client.close = async () => {
      closedKeys.push(key)
      client.connection.closed = true
      client.connection.emit('close', {})
    }
    return client
  }

  const manager = new AntigravityTransportManager({
    idleTtlMs: 240_000, // 4 minutes
    maxIdleTransports: 3,
    reapIntervalMs: 600_000, // manual deterministic reapIdle in test
    now: () => fakeClock,
  })

  try {
    const acquireAndStart = async (key) => {
      fakeClock += 100
      const client = makeDummyClient(key)
      const t = manager.acquire(key, {
        executablePath: 'C:/fake/agy.exe',
        runtime: { authMode: 'account' },
        clientFactory: () => client,
      })
      await t.start({ cwd: process.cwd(), readiness: { ready: true } })
      return { transport: t, client }
    }

    // 1) Start 'busy-running' with an active in-flight prompt, and 'busy-perm' waiting on user permission
    const running = await acquireAndStart('busy-running')
    const runningPrompt = running.transport.prompt([{ type: 'text', text: 'working' }])
    manager.markBusy('busy-running')

    const permWaiting = await acquireAndStart('busy-perm')
    permWaiting.transport.pendingPermissionRequests.add({ id: 'perm-1' })

    // 2) Create 4 idle transports in chronological order: idle-1 (oldest), idle-2, idle-3, idle-4 (newest)
    await acquireAndStart('idle-1')
    await acquireAndStart('idle-2')
    await acquireAndStart('idle-3')
    await acquireAndStart('idle-4')

    await manager.reapIdle()

    // maxIdleTransports = 3 -> 'idle-1' (oldest LRU idle) evicted, 'idle-2'..'idle-4' + both busy kept!
    assert.equal(manager.get('idle-1'), null, 'oldest LRU idle transport evicted when idle count > 3')
    assert.ok(manager.get('idle-2'), 'idle-2 retained')
    assert.ok(manager.get('idle-3'), 'idle-3 retained')
    assert.ok(manager.get('idle-4'), 'idle-4 retained')
    assert.ok(manager.get('busy-running'), 'running transport MUST NEVER be reaped')
    assert.ok(manager.get('busy-perm'), 'permission-waiting transport MUST NEVER be reaped')

    // Touch 'idle-2' so 'idle-3' becomes oldest idle, then add 'idle-5'
    fakeClock += 100
    manager.touch('idle-2')
    await acquireAndStart('idle-5')
    await manager.reapIdle()
    assert.equal(manager.get('idle-3'), null, 'LRU order respected after touch: idle-3 evicted before touched idle-2')
    assert.ok(manager.get('idle-2'))

    // 3) Advance clock by 4 minutes + 1s (past idleTtlMs): all idle transports expire, busy ones STILL survive!
    fakeClock += 241_000
    await manager.reapIdle()
    assert.equal(manager.get('idle-2'), null)
    assert.equal(manager.get('idle-4'), null)
    assert.equal(manager.get('idle-5'), null)
    assert.ok(manager.get('busy-running'), 'active prompt transport survives TTL sweep')
    assert.ok(manager.get('busy-perm'), 'permission-waiting transport survives TTL sweep')

    // Finish busy prompt
    running.client.resolvePrompt({ stopReason: 'end_turn' })
    await runningPrompt
    permWaiting.transport.pendingPermissionRequests.clear()
    manager.markIdle('busy-running')
  } finally {
    await manager.closeAll()
  }
})

test('perf 4b: nodeRunner prefers verified system node >= 18 without ELECTRON_RUN_AS_NODE in Electron, and falls back to process.execPath when Node is absent', async () => {
  assert.equal(parseNodeMajorVersion('v22.11.0\n'), 22)
  assert.equal(parseNodeMajorVersion('v16.20.2'), 16)
  assert.equal(parseNodeMajorVersion('invalid'), 0)

  const fakeBinDir = makeTempDir('mc-fake-node-')
  const fakeNodeExe = path.join(fakeBinDir, process.platform === 'win32' ? 'node.exe' : 'node')
  fs.writeFileSync(fakeNodeExe, 'stub')

  try {
    // Probe accepts Node >= 18
    const foundModern = await probeSystemNodeExecutableAsync({
      env: { PATH: fakeBinDir },
      execPath: 'C:/Program Files/MindCraft/MindCraft-Agent.exe',
      execFileImpl: (_cmd, _args, _opts, cb) => cb(null, 'v20.15.0\n', ''),
    })
    assert.equal(foundModern, fakeNodeExe)

    // Probe rejects Node < 18
    const rejectedOld = await probeSystemNodeExecutableAsync({
      env: { PATH: fakeBinDir },
      execPath: 'C:/Program Files/MindCraft/MindCraft-Agent.exe',
      execFileImpl: (_cmd, _args, _opts, cb) => cb(null, 'v16.19.1\n', ''),
    })
    assert.equal(rejectedOld, '')

    // Inside Electron with cached modern system Node: uses node.exe & omits ELECTRON_RUN_AS_NODE
    setMcpNodeRunnerCacheForTest(fakeNodeExe)
    const bridge = { port: 43210, token: 'tok' }
    const [agyServer] = buildAntigravityOrchestratorMcpServers({
      bridge,
      cwd: 'D:/proj',
      chatKey: 'agy-1',
      nodeRunnerOptions: {
        electronVersion: '33.2.0',
        execPath: 'C:/Program Files/MindCraft/MindCraft-Agent.exe',
      },
    })
    assert.equal(agyServer.command, fakeNodeExe)
    assert.equal(agyServer.env.some(e => e.name === 'ELECTRON_RUN_AS_NODE'), false, 'system node must not set ELECTRON_RUN_AS_NODE')

    const cbConfig = buildCodebuddyOrchestratorMcpConfig({
      bridge,
      cwd: 'D:/proj',
      chatKey: 'cb-1',
      nodeRunnerOptions: {
        electronVersion: '33.2.0',
        execPath: 'C:/Program Files/MindCraft/MindCraft-Agent.exe',
      },
    })
    assert.equal(cbConfig.mcpServers['mindcraft-orchestrator'].command, fakeNodeExe)
    assert.equal('ELECTRON_RUN_AS_NODE' in cbConfig.mcpServers['mindcraft-orchestrator'].env, false)

    // Inside Electron WITHOUT system Node: seamlessly falls back to Electron execPath + ELECTRON_RUN_AS_NODE='1'
    setMcpNodeRunnerCacheForTest('')
    const fallbackRunner = resolveMcpNodeRunner({
      electronVersion: '33.2.0',
      execPath: 'C:/Program Files/MindCraft/MindCraft-Agent.exe',
    })
    assert.equal(fallbackRunner.command, 'C:/Program Files/MindCraft/MindCraft-Agent.exe')
    assert.equal(fallbackRunner.useElectronRunAsNode, true)

    const [agyFallback] = buildAntigravityOrchestratorMcpServers({
      bridge,
      cwd: 'D:/proj',
      chatKey: 'agy-2',
      nodeRunnerOptions: {
        electronVersion: '33.2.0',
        execPath: 'C:/Program Files/MindCraft/MindCraft-Agent.exe',
      },
    })
    assert.equal(agyFallback.command, 'C:/Program Files/MindCraft/MindCraft-Agent.exe')
    assert.equal(agyFallback.env.find(e => e.name === 'ELECTRON_RUN_AS_NODE')?.value, '1')

    // Verify async compact panel state write in claudeAgent
    mockElectronUserDataDir = userDataDirForPanelTest()
    const ok = await claudeAgent.__test__.writeClaudeCodePanelStateAsync({
      lastCwd: 'D:/proj',
      activeProjectId: 'p1',
      activeChatId: 'c1',
      projects: [{ id: 'p1', cwd: 'D:/proj', chats: [{ id: 'c1', name: 'Chat 1' }] }],
    })
    assert.equal(ok, true)
    const savedRaw = fs.readFileSync(path.join(mockElectronUserDataDir, 'claude-panel-state.json'), 'utf8')
    assert.equal(savedRaw.includes('\n  '), false, 'async panel state uses compact JSON without pretty-print bloat')
    assert.equal(JSON.parse(savedRaw).activeChatId, 'c1')
  } finally {
    resetMcpNodeRunnerCacheForTest()
  }
})

function userDataDirForPanelTest() {
  return makeTempDir('mc-claude-panel-async-')
}
