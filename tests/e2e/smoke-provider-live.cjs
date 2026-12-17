#!/usr/bin/env node
'use strict'

/**
 * Opt-in live smoke for the new active-provider runtime. Uses the existing
 * internal test key without printing it, isolated HOME/userData, real CLIs,
 * and no account login/status/start IPC.
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

const ROOT = path.resolve(__dirname, '../..')
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-live-user-'))
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-live-home-'))
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-live-work-'))
process.env.HOME = home
process.env.USERPROFILE = home
const DEBUG = process.env.PROVIDER_LIVE_DEBUG === '1'
const WORKBUDDY_ONLY = process.env.PROVIDER_LIVE_WORKBUDDY_ONLY === '1'

if (DEBUG) {
  const childProcess = require('node:child_process')
  const originalSpawn = childProcess.spawn
  childProcess.spawn = function debugSpawn(command, args, options) {
    const child = originalSpawn.call(this, command, args, options)
    const signature = [command, ...(args || [])].join(' ')
    if (!/codebuddy|cbc(?:\.cmd|\.exe)?/i.test(signature)) return child
    console.log('[live-debug] WorkBuddy process spawned')
    let stdoutBuffer = ''
    let stderrBytes = 0
    child.stdout?.on('data', chunk => {
      stdoutBuffer += chunk.toString()
      const lines = stdoutBuffer.split(/\r?\n/)
      stdoutBuffer = lines.pop() || ''
      for (const line of lines) {
        if (!line.trim()) continue
        try {
          const event = JSON.parse(line)
          console.log('[live-debug] CLI stdout event', JSON.stringify({ type: event.type || '', subtype: event.subtype || '', isError: event.is_error === true }))
        } catch {
          console.log('[live-debug] CLI stdout non-JSON line')
        }
      }
    })
    child.stderr?.on('data', chunk => { stderrBytes += chunk.length })
    child.once('exit', (code, signal) => {
      console.log('[live-debug] WorkBuddy process exit', JSON.stringify({ code, signal, stderrBytes }))
    })
    return child
  }
}

const handlers = new Map()
const listeners = new Map()
const emit = (channel, payload) => {
  if (DEBUG && /codebuddy/i.test(channel)) {
    console.log('[live-debug] IPC event', JSON.stringify({
      channel,
      type: payload?.msg?.type || '',
      subtype: payload?.msg?.subtype || '',
      reason: payload?.reason || '',
      hasSessionId: Boolean(payload?.sessionId),
    }))
  }
  for (const listener of listeners.get(channel) || []) listener({}, payload)
}
const ipcMain = {
  handle(channel, handler) {
    if (handlers.has(channel)) throw new Error(`duplicate handler: ${channel}`)
    handlers.set(channel, handler)
  },
  on(channel, handler) {
    if (!listeners.has(channel)) listeners.set(channel, new Set())
    listeners.get(channel).add(handler)
  },
  once() {}, removeHandler(channel) { handlers.delete(channel) },
}
const renderer = {
  invoke: (channel, ...args) => Promise.resolve().then(() => handlers.get(channel)({ sender: { send: emit, isDestroyed: () => false } }, ...args)),
  send() {}, sendSync: () => undefined,
  on(channel, listener) {
    if (!listeners.has(channel)) listeners.set(channel, new Set())
    listeners.get(channel).add(listener)
    return () => renderer.removeListener(channel, listener)
  },
  removeListener(channel, listener) { listeners.get(channel)?.delete(listener) },
  removeAllListeners(channel) { listeners.delete(channel) },
}
const electronStub = {
  app: {
    getPath: () => userData,
    getName: () => 'mindcraft-provider-live-smoke', getVersion: () => '0.0.0',
    isReady: () => true, on() {}, whenReady: () => Promise.resolve(),
  },
  ipcMain,
  BrowserWindow: { getAllWindows: () => [] },
  webContents: { getAllWebContents: () => [] },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: {}, nativeTheme: {},
}
const electronResolved = require.resolve('electron')
require.cache[electronResolved] = { id: electronResolved, filename: electronResolved, loaded: true, exports: electronStub, children: [], parent: null, path: electronResolved, isPreloading: false }
class MemoryConf {
  constructor() { this.values = new Map() }
  get(key, fallback) { return this.values.has(key) ? this.values.get(key) : fallback }
  set(key, value) { this.values.set(key, value) }
  delete(key) { this.values.delete(key) }
}
const confResolved = require.resolve('electron-conf')
require.cache[confResolved] = { id: confResolved, filename: confResolved, loaded: true, exports: { Conf: MemoryConf }, children: [], parent: null, path: confResolved, isPreloading: false }

const req = relative => require(path.join(ROOT, 'packages/agent', relative))
for (const [relative, setupName, resetName] of [
  ['electron/claudeAgent.js', 'setupClaudeHandlers', 'resetClaudeRuntime'],
  ['electron/codexAgent.js', 'setupCodexCliHandlers', 'resetCodexRuntime'],
]) {
  const module = req(relative)
  module[setupName] = () => {}
  module[resetName] = () => {}
}
req('electron/claudeAgent.js').getClaudeProviderStorage = () => ({
  confGet: async () => null, confSet: async () => {}, getMindCraftUserDataDir: () => userData,
  readRuntimeConfigFromUserSettingsFile: () => ({}),
})
req('electron/codexAgent.js').getCodexProviderStorage = () => ({ readProviders: async () => [], readCodexConfigTomlRaw: () => '' })

const productionEntry = req('electron/index.js')
const { ANTIGRAVITY_CHANNELS: AGY, CODEBUDDY_CHANNELS: WB } = req('shared/ipcChannels.js')
const { createAgentBridge } = req('preload/index.js')
const bridge = createAgentBridge(renderer)
const pushed = []
const offs = [
  bridge.onAntigravityAgentMessage(payload => pushed.push({ family: 'agy', channel: AGY.AGENT_MESSAGE, payload })),
  bridge.onAntigravityAgentDone(payload => pushed.push({ family: 'agy', channel: AGY.AGENT_DONE, payload })),
  bridge.onCodebuddyAgentMessage(payload => pushed.push({ family: 'wb', channel: WB.AGENT_MESSAGE, payload })),
  bridge.onCodebuddyAgentDone(payload => pushed.push({ family: 'wb', channel: WB.AGENT_DONE, payload })),
]
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let liveSecret = ''
function safeError(error) {
  const text = JSON.stringify({
    code: error?.code || '', message: String(error?.message || ''), reason: error?.reason || '',
    data: error?.data && typeof error.data === 'object' ? {
      code: error.data.code || '', reason: error.data.reason || '', message: String(error.data.message || ''),
    } : undefined,
  })
  return liveSecret ? text.split(liveSecret).join('[redacted]') : text
}

async function waitDone(family, doneChannel, sessionId, runId) {
  const deadline = Date.now() + 120000
  let nextDebugAt = 0
  while (Date.now() < deadline) {
    const done = pushed.find(item => item.family === family && item.channel === doneChannel
      && item.payload.sessionId === sessionId && (family === 'wb' || item.payload.runId === runId))
    if (done) return done.payload
    if (DEBUG && family === 'wb' && Date.now() >= nextDebugAt) {
      nextDebugAt = Date.now() + 10000
      const active = await bridge.codebuddyGetActiveRuns()
      console.log('[live-debug] active WorkBuddy runs', JSON.stringify({ count: active.length, hasCliSession: active.some(run => run.cliSessionId) }))
    }
    await sleep(150)
  }
  const stages = pushed.filter(item => item.family === family && item.payload?.sessionId === sessionId).map(item => ({
    channel: item.channel.split(':').pop(),
    type: item.payload?.msg?.type || '',
    subtype: item.payload?.msg?.subtype || item.payload?.msg?.item?.type || '',
    reason: item.payload?.reason || '',
    hasRunId: Boolean(item.payload?.runId),
  }))
  console.log(`[live] ${family} timeout stages ${JSON.stringify(stages.slice(-20))}`)
  throw new Error(`${family}_done_timeout`)
}

function assistantText(family, messageChannel, sessionId, runId) {
  return pushed.filter(item => item.family === family && item.channel === messageChannel
    && item.payload.sessionId === sessionId && item.payload.msg?._runId === runId
    && item.payload.msg?.type === 'assistant')
    .flatMap(item => item.payload.msg.message?.content || [])
    .map(block => block.text || '').join('')
}

async function main() {
  const keyFile = path.join(ROOT, 'docs/local/antigravity-proxy/runtime/server-keys.json')
  const apiKey = String(JSON.parse(fs.readFileSync(keyFile, 'utf8')).key_user || '').trim()
  liveSecret = apiKey
  assert.ok(apiKey, 'internal test key is required')
  const baseUrl = 'https://api.mindcraft.com.cn/antigravity'
  const model = 'gemini-3.1-pro'

  productionEntry.registerAgentIPCs(ipcMain, {
    onWorkspaceOpened() {}, isWorkspaceAuthorized: () => true, getParentWindow: () => null,
  })

  if (!WORKBUDDY_ONLY) {
  const agyEnvironment = await bridge.antigravityCheckEnvironment(false)
  assert.equal(agyEnvironment.antigravity?.installed, true, 'agy CLI must be installed')
  assert.equal(agyEnvironment.antigravity?.compatible, true, 'agy CLI must be compatible')
  console.log(`[live] agy CLI ${agyEnvironment.antigravity.version}`)

  const agyProvider = { name: 'Isolated Live AGY', key: apiKey, url: baseUrl, model, thoughtLevel: 'low', runMode: 'default', noProxy: true }
  const agyStored = await bridge.antigravityActivateProvider({ providers: [agyProvider], activeIdx: 0 })
  console.log('[live] agy provider state', JSON.stringify({ activeIdx: agyStored.activeIdx, hasApiKey: agyStored.providers?.[0]?.hasApiKey === true, publicKeyRedacted: agyStored.providers?.[0]?.key === '' }))
  assert.equal(agyStored.activeIdx, 0)
  assert.equal(agyStored.providers[0].hasApiKey, true)
  assert.equal(agyStored.providers[0].key, '')
  const agyRuntime = await req('electron/antigravity/runtimeConfig').readAntigravityRequestRuntime()
  console.log('[live] agy runtime projection', JSON.stringify({ authMode: agyRuntime.authMode, source: agyRuntime.source, hasApiKey: Boolean(agyRuntime.apiKey), baseUrl: agyRuntime.baseUrl, model: agyRuntime.model, thoughtLevel: agyRuntime.thoughtLevel }))
  let agyCapabilities
  try {
    agyCapabilities = await bridge.antigravityGetSessionCapabilities({ cwd: workDir })
  } catch (error) {
    console.log(`[live] agy capability error ${safeError(error)}`)
    throw error
  }
  console.log('[live] agy capability state', JSON.stringify({ ok: agyCapabilities.ok === true, reason: agyCapabilities.reason || '', modelCount: agyCapabilities.models?.availableModels?.length || 0 }))
  assert.equal(agyCapabilities.ok, true)
  assert.ok(agyCapabilities.models?.availableModels?.length > 0)
  console.log('[live] Antigravity active provider + capabilities PASS')

  const agySession = `agy-live-${Date.now()}`
  const agyQuery = await bridge.antigravityAgentQuery({
    sessionId: agySession, cwd: workDir, runMode: 'default', thoughtLevel: 'low',
    prompt: '不要调用任何工具，只回复 AGY_LIVE_OK。',
  })
  assert.equal(agyQuery.accepted, true)
  const agyDone = await waitDone('agy', AGY.AGENT_DONE, agySession, agyQuery.runId)
  const agyText = assistantText('agy', AGY.AGENT_MESSAGE, agySession, agyQuery.runId)
  assert.equal(agyDone.reason, 'completed')
  assert.ok(agyText.includes('AGY_LIVE_OK'))
  console.log('[live] Antigravity real model turn PASS')
  }

  let wbEnvironment
  for (let attempt = 0; attempt < 3; attempt += 1) {
    wbEnvironment = await bridge.codebuddyCheckEnvironment(attempt > 0)
    if (wbEnvironment.codebuddy?.compatible) break
    await sleep(1000)
  }
  console.log('[live] WorkBuddy environment', JSON.stringify({
    installed: wbEnvironment.codebuddy?.installed === true,
    compatible: wbEnvironment.codebuddy?.compatible === true,
    version: wbEnvironment.codebuddy?.version || '',
    capabilities: wbEnvironment.codebuddy?.capabilities || null,
    missing: wbEnvironment.codebuddy?.missing || [],
  }))
  assert.equal(wbEnvironment.codebuddy?.installed, true, 'WorkBuddy CLI must be installed')
  assert.equal(wbEnvironment.codebuddy?.compatible, true, 'WorkBuddy CLI must be compatible')
  console.log(`[live] WorkBuddy CLI ${wbEnvironment.codebuddy.version}`)

  // Use the existing active Codex API channel read-only for the WorkBuddy
  // port/runtime path. The original DB is never opened for writes.
  const SQL = await require('sql.js')()
  const sourceDb = new SQL.Database(fs.readFileSync(path.join(process.env.APPDATA, 'mindcraft-agent-dev', 'mindcraft.db')))
  const sourceRows = sourceDb.exec("SELECT config_json FROM providers WHERE agent_type='codex' AND is_active=1 LIMIT 1")
  const sourceConfig = JSON.parse(sourceRows[0]?.values?.[0]?.[0] || '{}')
  sourceDb.close()
  const wbApiKey = String(sourceConfig.key || '').trim()
  assert.ok(wbApiKey, 'an active Codex API channel is required for WorkBuddy live smoke')
  liveSecret = wbApiKey
  const wbIsChat = String(sourceConfig.apiFormat || '').toLowerCase() === 'chat'
  const wbUrl = wbIsChat && !/\/chat\/completions$/i.test(sourceConfig.url)
    ? `${String(sourceConfig.url).replace(/\/+$/, '')}/chat/completions`
    : sourceConfig.url
  const wbProvider = {
    name: 'Isolated Live WB', key: wbApiKey, url: wbUrl, model: sourceConfig.model,
    api: wbIsChat ? 'openai-completions' : 'openai-responses',
    effort: 'low', permissionMode: 'readonly',
  }
  const wbStored = await bridge.codebuddyActivateProvider({ providers: [wbProvider], activeIdx: 0 })
  assert.equal(wbStored.activeIdx, 0)
  assert.equal(wbStored.providers[0].hasApiKey, true)
  assert.equal(wbStored.providers[0].key, '')

  const wbSession = `wb-live-${Date.now()}`
  const wbQuery = await bridge.codebuddyAgentQuery({
    sessionId: wbSession, cwd: workDir, permissionMode: 'readonly', effort: 'low',
    prompt: '不要调用任何工具，只回复 WB_LIVE_OK。',
  })
  assert.equal(wbQuery.accepted, true)
  if (DEBUG) console.log('[live-debug] WorkBuddy query accepted', JSON.stringify({ hasRunId: Boolean(wbQuery.runId), sessionId: wbSession }))
  const wbDone = await waitDone('wb', WB.AGENT_DONE, wbSession, wbQuery.runId)
  const wbText = assistantText('wb', WB.AGENT_MESSAGE, wbSession, wbQuery.runId)
  assert.equal(wbDone.reason, 'completed')
  assert.ok(wbText.includes('WB_LIVE_OK'))
  console.log('[live] WorkBuddy real model turn PASS')
  console.log('[live] PASS: isolated active API providers, real CLIs, real model responses, no account login IPC')
}

main().catch(error => {
  // Do not print arbitrary upstream errors: they can contain request headers.
  console.error(`[live] FAIL: ${safeError(error)}`)
  process.exitCode = 1
}).finally(async () => {
  for (const off of offs) if (typeof off === 'function') off()
  try { productionEntry.resetAllProviderRuntimes('provider-live-smoke') } catch {}
  await sleep(200)
  for (const dir of [userData, home, workDir]) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})
