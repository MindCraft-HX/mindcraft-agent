'use strict'

/**
 * 启动自愈：SQLite 里已有激活的 Kimi Coding Plan，但 ~/.codex/config.toml 还残留
 * 旧版写入的 deepseek/MindCraft provider。registerAgentIPCs 后主进程应自动把激活
 * provider 投影回 config.toml（保留 projects/tui/其它 provider），无需用户手动修复。
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-codex-config-startup-heal-'))
const USER_DATA = path.join(SANDBOX, 'userData')
const HOME_DIR = path.join(SANDBOX, 'home')
fs.mkdirSync(USER_DATA, { recursive: true })
fs.mkdirSync(HOME_DIR, { recursive: true })
process.env.HOME = HOME_DIR
process.env.USERPROFILE = HOME_DIR

const handlers = new Map()
const ipcMain = {
  handle(channel, handler) {
    if (!handlers.has(channel)) handlers.set(channel, handler)
  },
  on() {},
  once() {},
  removeHandler() {},
}
const electronStub = {
  app: {
    getPath: () => USER_DATA,
    getName: () => 'mindcraft-codex-config-startup-heal-test',
    getVersion: () => '0.0.0',
    isReady: () => true,
    on() {},
    whenReady: () => Promise.resolve(),
  },
  ipcMain,
  BrowserWindow: { getAllWindows: () => [] },
  webContents: { getAllWebContents: () => [] },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: {},
  nativeTheme: {},
}
const electronResolved = require.resolve('electron')
require.cache[electronResolved] = {
  id: electronResolved, filename: electronResolved, loaded: true, exports: electronStub, children: [], parent: null, path: electronResolved, isPreloading: false,
}
class MemoryConf {
  constructor() { this.values = new Map() }
  get(key, fallback) { return this.values.has(key) ? this.values.get(key) : fallback }
  set(key, value) { this.values.set(key, value) }
  delete(key) { this.values.delete(key) }
}
const confResolved = require.resolve('electron-conf')
require.cache[confResolved] = {
  id: confResolved, filename: confResolved, loaded: true, exports: { Conf: MemoryConf }, children: [], parent: null, path: confResolved, isPreloading: false,
}

const CONFIG_FILE = path.join(HOME_DIR, '.codex', 'config.toml')

function waitFor(check, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    const poll = () => {
      if (check()) return resolve()
      if (Date.now() >= deadline) return reject(new Error('timed out waiting for startup self-heal'))
      setTimeout(poll, 25)
    }
    poll()
  })
}

test.before(async () => {
  const { getDb, persistDb } = require('../packages/agent/electron/db')
  const { setProviders } = require('../packages/agent/electron/db/providerStorage')
  const db = await getDb({ userDataDir: USER_DATA })
  const kimi = {
    id: 'kimi-row',
    name: 'kimi-coding-plan',
    key: 'placeholder-kimi-heal-key',
    url: 'https://api.kimi.com/coding/v1',
    model: 'k3.1-pro',
    reasoningEffort: 'high',
    contextWindow: 0,
    apiFormat: 'responses',
    authJson: { OPENAI_API_KEY: 'placeholder-kimi-heal-key' },
    tomlText: '',
    alternativeModels: ['kimi-k3', 'kimi-k2.7-code', 'kimi-for-coding'],
  }
  const mindcraft = {
    id: 'mc-row',
    name: 'deepseek',
    key: 'placeholder-mindcraft-heal-key',
    url: 'https://api.mindcraft.com.cn/v1',
    model: 'deepseek-flash',
    reasoningEffort: 'high',
    contextWindow: 0,
    apiFormat: 'responses',
    authJson: { OPENAI_API_KEY: 'placeholder-mindcraft-heal-key' },
    tomlText: '',
    alternativeModels: ['gpt-6-astra', '', ''],
  }
  setProviders(db, 'codex', { providers: [kimi, mindcraft], activeIdx: 0 })
  await persistDb()

  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true })
  fs.writeFileSync(CONFIG_FILE, [
    'model = "deepseek-flash"',
    'model_provider = "deepseek"',
    '',
    '[model_providers.deepseek]',
    'name = "deepseek"',
    'base_url = "https://api.mindcraft.com.cn/v1"',
    'wire_api = "responses"',
    'experimental_bearer_token = "placeholder-stale-key"',
    '',
    '[model_providers.keep]',
    'name = "keep"',
    'base_url = "https://keep.invalid/v1"',
    '',
    '[tui]',
    'notifications = true',
    '',
  ].join('\n'), 'utf8')

  const productionEntry = require('../packages/agent/electron/index')
  productionEntry.registerAgentIPCs(ipcMain, {
    onWorkspaceOpened() {},
    isWorkspaceAuthorized: () => true,
    getParentWindow: () => null,
  })
  await waitFor(() => {
    const text = fs.readFileSync(CONFIG_FILE, 'utf8')
    return /^model_provider = "kimi-coding-plan"$/m.test(text)
  })
})

test.after(() => {
  try { require('../packages/agent/electron/index').resetAllProviderRuntimes('codex-config-startup-heal-test') } catch (_) {}
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }) } catch (_) {}
})

test('startup self-heal projects the active DB provider into dirty config.toml', () => {
  const written = fs.readFileSync(CONFIG_FILE, 'utf8')
  assert.match(written, /^model = "k3\.1-pro"$/m)
  assert.match(written, /^model_provider = "kimi-coding-plan"$/m)
  assert.match(written, /^\[model_providers\.kimi-coding-plan\]$/m)
  assert.match(written, /^\s*base_url = "https:\/\/api\.kimi\.com\/coding\/v1"$/m)
  assert.match(written, /^\s*wire_api = "responses"$/m)
  assert.match(written, /^\s*experimental_bearer_token = "placeholder-kimi-heal-key"$/m)

  // 保留无关段；旧激活 provider 段被替换
  assert.match(written, /^\[model_providers\.keep\]$/m)
  assert.match(written, /^\[tui\]$/m)
  assert.match(written, /^notifications = true$/m)
  assert.doesNotMatch(written, /^\[model_providers\.deepseek\]$/m)
  assert.doesNotMatch(written, /api\.mindcraft\.com\.cn\/v1/)
  assert.doesNotMatch(written, /placeholder-stale-key/)
})
