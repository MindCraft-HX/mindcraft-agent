'use strict'

/** Codex 首屏轻量 defaults 与后台 CLI 能力探测：全部使用合成配置和 CLI 桩。 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-codex-startup-defaults-'))
const USER_DATA = path.join(SANDBOX, 'userData')
fs.mkdirSync(USER_DATA, { recursive: true })
process.env.HOME = SANDBOX
process.env.USERPROFILE = SANDBOX

const handlers = new Map()
const ipcMain = {
  handle(channel, handler) {
    if (handlers.has(channel)) throw new Error(`duplicate handler: ${channel}`)
    handlers.set(channel, handler)
  },
  on() {}, once() {}, removeHandler(channel) { handlers.delete(channel) },
}
const electronResolved = require.resolve('electron')
require.cache[electronResolved] = {
  id: electronResolved, filename: electronResolved, loaded: true,
  exports: {
    app: {
      getPath: () => USER_DATA, getName: () => 'codex-startup-defaults-test', getVersion: () => '0.0.0',
      isReady: () => true, on() {}, whenReady: () => Promise.resolve(),
    },
    ipcMain,
    BrowserWindow: { getAllWindows: () => [] }, webContents: { getAllWebContents: () => [] },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }, shell: {}, nativeTheme: {},
  }, children: [], parent: null, path: electronResolved, isPreloading: false,
}
class MemoryConf {
  constructor() { this.values = new Map() }
  get(key, fallback) { return this.values.has(key) ? this.values.get(key) : fallback }
  set(key, value) { this.values.set(key, value) }
  delete(key) { this.values.delete(key) }
}
const confResolved = require.resolve('electron-conf')
require.cache[confResolved] = {
  id: confResolved, filename: confResolved, loaded: true, exports: { Conf: MemoryConf },
  children: [], parent: null, path: confResolved, isPreloading: false,
}

let mode = 'slow'
let findCalls = 0
let capabilityCalls = 0
let capabilityGate = null
const environmentPath = require.resolve('../packages/agent/electron/codex/environment')
const actualEnvironment = require(environmentPath)
require.cache[environmentPath].exports = {
  ...actualEnvironment,
  findGlobalCodexPath: () => {
    findCalls += 1
    return mode === 'missing' ? null : 'synthetic-codex'
  },
  findGlobalCodexPathAsync: async () => {
    findCalls += 1
    return mode === 'missing' ? null : 'synthetic-codex'
  },
}
const capabilitiesPath = require.resolve('../packages/agent/electron/codex/cliCapabilities')
const actualCapabilities = require(capabilitiesPath)
require.cache[capabilitiesPath].exports = {
  ...actualCapabilities,
  getCodexCliCapabilities: async () => {
    capabilityCalls += 1
    if (capabilityGate) await capabilityGate
    if (mode === 'failure') throw new Error('synthetic CLI failure')
    return {
      version: '0.162.0',
      capabilities: { execJson: true, resume: true },
      compatible: true,
    }
  },
}

const shellPathHelperPath = require.resolve('../packages/agent/electron/shared/shellPathHelper')
const actualShellPathHelper = require(shellPathHelperPath)
const shellProbeCalls = { syncEnv: 0, syncLogin: 0, asyncEnv: 0, asyncLogin: 0 }
require.cache[shellPathHelperPath].exports = {
  ...actualShellPathHelper,
  getFullEnv: () => {
    shellProbeCalls.syncEnv += 1
    return { ...process.env }
  },
  resolveLoginShellPath: () => {
    shellProbeCalls.syncLogin += 1
    return ''
  },
  getFullEnvAsync: async () => {
    shellProbeCalls.asyncEnv += 1
    return { ...process.env }
  },
  resolveLoginShellPathAsync: async () => {
    shellProbeCalls.asyncLogin += 1
    return ''
  },
}

const { CODEX_CHANNELS } = require('../packages/agent/shared/ipcChannels')
const codexAgent = require('../packages/agent/electron/codexAgent')
const invoke = (channel, ...args) => {
  const handler = handlers.get(channel)
  assert.ok(handler, `missing handler ${channel}`)
  return Promise.resolve().then(() => handler({ sender: { send() {}, isDestroyed: () => false } }, ...args))
}

test.before(async () => {
  codexAgent.setupCodexCliHandlers({ onWorkspaceOpened() {} })
  await invoke(CODEX_CHANNELS.SET_PROVIDERS, {
    providers: [{
      name: 'synthetic-provider', key: 'synthetic-placeholder', url: 'https://synthetic.invalid/v1',
      model: 'synthetic-model', reasoningEffort: 'high', contextWindow: 0,
      apiFormat: 'responses', authJson: {}, tomlText: '', alternativeModels: [],
    }],
    activeIdx: 0,
  })
})

test.after(() => {
  try { codexAgent.resetCodexRuntime() } catch (_) {}
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }) } catch (_) {}
})

test.beforeEach(() => {
  mode = 'slow'
  findCalls = 0
  capabilityCalls = 0
  capabilityGate = null
  shellProbeCalls.syncEnv = 0
  shellProbeCalls.syncLogin = 0
  shellProbeCalls.asyncEnv = 0
  shellProbeCalls.asyncLogin = 0
})

test('light GET_API_CONFIG never waits for CLI; deferred success publishes the real version', async () => {
  let release
  capabilityGate = new Promise(resolve => { release = resolve })
  const light = await invoke(CODEX_CHANNELS.GET_API_CONFIG)
  assert.equal(light.model, 'synthetic-model')
  assert.equal(light.cliVersion, '')
  assert.equal(findCalls, 0, 'light config must not even start CLI path probing')
  assert.equal(capabilityCalls, 0)

  let settled = false
  const deferred = invoke(CODEX_CHANNELS.GET_CLI_CAPABILITIES).then(result => {
    settled = true
    return result
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  assert.equal(capabilityCalls, 1)

  const whileSlow = await invoke(CODEX_CHANNELS.GET_API_CONFIG)
  assert.equal(whileSlow.model, 'synthetic-model')
  assert.equal(whileSlow.cliVersion, '')
  assert.equal(settled, false)

  release()
  const capability = await deferred
  assert.equal(shellProbeCalls.syncEnv, 0, 'capability probe must not use sync getFullEnv')
  assert.equal(shellProbeCalls.syncLogin, 0, 'capability probe must not use sync login-shell lookup')
  assert.equal(shellProbeCalls.asyncEnv, 1, 'capability probe reads env through async helper')
  assert.deepEqual(capability, {
    cliVersion: '0.162.0',
    capabilities: { execJson: true, resume: true },
    compatible: true,
  })
  const refreshed = await invoke(CODEX_CHANNELS.GET_API_CONFIG)
  assert.equal(refreshed.cliVersion, '0.162.0')
  assert.equal(refreshed.model, 'synthetic-model')
})

test('CLI failure resolves conservative capabilities without changing saved runtime config', async () => {
  mode = 'failure'
  const result = await invoke(CODEX_CHANNELS.GET_CLI_CAPABILITIES)
  assert.deepEqual(result, { cliVersion: '', capabilities: null, compatible: false })
  const config = await invoke(CODEX_CHANNELS.GET_API_CONFIG)
  assert.equal(config.cliVersion, '')
  assert.equal(config.model, 'synthetic-model')
  assert.equal(config.effort, 'high')
})

test('missing CLI resolves the same conservative result and never rejects the panel request', async () => {
  mode = 'missing'
  const result = await invoke(CODEX_CHANNELS.GET_CLI_CAPABILITIES)
  assert.deepEqual(result, { cliVersion: '', capabilities: null, compatible: false })
  assert.equal(capabilityCalls, 0)
  const config = await invoke(CODEX_CHANNELS.GET_API_CONFIG)
  assert.equal(config.cliVersion, '')
  assert.equal(config.model, 'synthetic-model')
})
