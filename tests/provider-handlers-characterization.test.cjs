'use strict'

/**
 * Claude Code / Codex 的 Provider 设置 IPC handler：行为基线（迁移阶段 0）。
 *
 * 迁移方案第 3 节把“Provider CRUD 改语义命令”列为对两家核心 Agent 的高风险改动。
 * 在此之前，两家的 GET_PROVIDERS / SET_PROVIDERS / ACTIVATE_PROVIDER 没有任何行为测试，
 * 只有源码正则。这里通过生产入口 registerAgentIPCs 挂上真实 handler，把**现在的行为**
 * 逐条固定下来，包括与 ui-contract 4.2 目标不一致的地方。阶段 4 迁移某一家时，
 * 这些用例失败就说明行为变了；有意改变时应当同步修改这里并写明原因。
 *
 * 被固定的现状（2026-12-17，工作区；Codex 的两条于 2026-12-18 按附录 H.1 改写）：
 *   - 两家 GET_PROVIDERS 在没有渠道时返回 null；有渠道时 key 以明文返回渲染端
 *     （Antigravity / WorkBuddy 走 publicPayload 脱敏，两家核心 Agent 没有）。
 *   - Claude：SET_PROVIDERS 不能改变“使用中”的渠道（必须走 ACTIVATE）；列表里没有
 *     使用中的渠道时可以任意增删；编辑时 key 留空则保留原秘密。
 *   - Codex（附录 H.1，与 shared/providerChannelHandlers.js 对齐）：SET_PROVIDERS 不改变
 *     使用中的渠道，那一行按 id 跟踪；旧设置页没有 ACTIVATE 通道，载荷里显式、落在范围内
 *     的 activeIdx 就是启用（保留的旧 IPC 适配）；编辑时 key 留空保留原秘密。GET_PROVIDERS
 *     仍以明文回传 key，等换设置页时再切到 publicPayload。
 *   - Claude 激活渠道会把 model、effortLevel 与 env 写进官方 ~/.claude/settings.json；
 *     Codex 的 SET/ACTIVATE 会把激活 provider 同步到 ~/.codex/config.toml，
 *     并保留其它 provider/projects/tui 等非托管配置（cf0048e 起，修复渠道路由）。
 *
 * 隔离：userData 与 HOME 都在临时目录；凭据全部是占位字符串，不会发出任何请求。
 * 做法与 tests/e2e/smoke-provider-live.cjs 相同——用桩替换 electron 与 electron-conf。
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// ── 隔离环境：必须先于任何主进程模块加载 ──────────────────────────────
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-provider-handlers-'))
const USER_DATA = path.join(SANDBOX, 'userData')
fs.mkdirSync(USER_DATA, { recursive: true })
process.env.HOME = SANDBOX
process.env.USERPROFILE = SANDBOX
process.on('exit', () => {
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }) } catch { /* best-effort */ }
})

const handlers = new Map()
const listeners = new Map()
const emit = (channel, payload) => {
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
  once() {},
  removeHandler(channel) { handlers.delete(channel) },
}
// 真实的 handler 会检查 sender.isDestroyed()，桩必须带上有响应的方法。
const sender = { send: emit, isDestroyed: () => false }
const invoke = (channel, ...args) => Promise.resolve().then(() => {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`no handler for ${channel}`)
  return handler({ sender }, ...args)
})

const electronStub = {
  app: {
    getPath: () => USER_DATA,
    getName: () => 'mindcraft-provider-handlers-test',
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

const { CLAUDE_CHANNELS, CODEX_CHANNELS } = require('../packages/agent/shared/ipcChannels')
const productionEntry = require('../packages/agent/electron/index')

test.before(() => {
  productionEntry.registerAgentIPCs(ipcMain, {
    onWorkspaceOpened() {},
    isWorkspaceAuthorized: () => true,
    getParentWindow: () => null,
  })
})

test.after(() => {
  productionEntry.resetAllProviderRuntimes('provider-handlers-characterization')
})

// 占位渠道：全部是假凭据。
const tierModels = { haiku: 'claude-haiku-4-5', sonnet: 'claude-sonnet-4-5', opus: 'claude-opus-4-1', fable: '' }
const claudeA = { name: 'Baseline A', key: 'baseline-claude-a', url: 'https://claude-a.invalid', selectedTier: 'sonnet', effortLevel: 'medium', tierModels }
const claudeB = { name: 'Baseline B', key: 'baseline-claude-b', url: 'https://claude-b.invalid', note: 'phase-0', selectedTier: 'opus', effortLevel: 'high', tierModels }
const codexA = { name: 'Baseline Codex A', key: 'baseline-codex-a', url: 'https://codex-a.invalid/v1', model: 'gpt-a', reasoningEffort: 'medium', contextWindow: 0, apiFormat: 'responses', authJson: {}, tomlText: '' }
const codexB = { name: 'Baseline Codex B', key: 'baseline-codex-b', url: 'https://codex-b.invalid/v1', model: 'gpt-b', reasoningEffort: 'high', contextWindow: 0, apiFormat: 'responses', authJson: {}, tomlText: '' }

const claudeGet = () => invoke(CLAUDE_CHANNELS.GET_PROVIDERS)
const codexGet = () => invoke(CODEX_CHANNELS.GET_PROVIDERS)
const officialClaudeSettings = () => JSON.parse(fs.readFileSync(path.join(SANDBOX, '.claude', 'settings.json'), 'utf8'))

// ── Claude Code ──────────────────────────────────────────────────────

test('Claude：没有渠道时 GET_PROVIDERS 返回 null', async () => {
  assert.equal(await claudeGet(), null)
})

test('Claude：SET_PROVIDERS 写入渠道但不激活，GET_PROVIDERS 保留旧形状（key 明文）、SET 返回公开形状', async () => {
  const result = await invoke(CLAUDE_CHANNELS.SET_PROVIDERS, { providers: [claudeA, claudeB], activeIdx: 0 })
  assert.equal(result.ok, true)
  assert.equal(result.providers[0].key, '')
  assert.equal(result.providers[0].hasApiKey, true)
  assert.ok(!JSON.stringify(result).includes('baseline-claude-a'))

  const state = await claudeGet()
  assert.equal(state.providers.length, 2)
  assert.equal(state.activeIdx, -1, '传入的 activeIdx 不生效：SET 从不改变使用中的渠道')
  assert.deepEqual(state.providers.map(provider => provider.key), ['baseline-claude-a', 'baseline-claude-b'])
  for (const provider of state.providers) {
    assert.match(provider.id, /^[0-9a-f-]{36}$/, '每条渠道得到一个 UUID id')
    assert.equal(provider.language, 'zh-CN')
    assert.equal(provider.permissionPolicy, 'ask')
    assert.equal(provider.website, '')
  }
  assert.deepEqual(state.providers[1].config, {
    key: 'baseline-claude-b',
    url: 'https://claude-b.invalid',
    effortLevel: 'high',
    env: {
      ANTHROPIC_AUTH_TOKEN: 'baseline-claude-b',
      ANTHROPIC_BASE_URL: 'https://claude-b.invalid',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-4-5',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-4-5',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-4-1',
      ANTHROPIC_MODEL: 'claude-opus-4-1',
    },
    model: 'claude-opus-4-1',
  })
  assert.equal(state.providers[1].note, 'phase-0')
  assert.equal(state.providers[1].selectedTier, 'opus')
  assert.deepEqual(state.providers[1].tierModels, tierModels)
})

test('Claude：没有使用中的渠道时，SET_PROVIDERS 可以任意增删', async () => {
  assert.equal((await invoke(CLAUDE_CHANNELS.SET_PROVIDERS, { providers: [claudeA], activeIdx: -1 })).ok, true)
  assert.deepEqual((await claudeGet()).providers.map(provider => provider.name), ['Baseline A'])
  assert.equal((await invoke(CLAUDE_CHANNELS.SET_PROVIDERS, { providers: [claudeA, claudeB], activeIdx: -1 })).ok, true)
  assert.equal((await claudeGet()).providers.length, 2)
})

test('Claude：ACTIVATE_PROVIDER 切换使用中的渠道，并把 model / effortLevel / env 写进官方 settings.json', async () => {
  const providers = (await claudeGet()).providers
  const result = await invoke(CLAUDE_CHANNELS.ACTIVATE_PROVIDER, {
    providers,
    activeIdx: 1,
    selectedTier: 'opus',
    tierModels,
    model: 'claude-opus-4-1',
    effortLevel: 'high',
  })
  assert.deepEqual(result, { ok: true, model: 'claude-opus-4-1', effortLevel: 'high' })

  const state = await claudeGet()
  assert.equal(state.activeIdx, 1)
  assert.equal(state.providers[1].selectedTier, 'opus')
  assert.equal(state.providers[1].effortLevel, 'high')

  assert.deepEqual(officialClaudeSettings(), {
    skipWebFetchPreflight: true,
    model: 'claude-opus-4-1',
    effortLevel: 'high',
    env: {
      ANTHROPIC_AUTH_TOKEN: 'baseline-claude-b',
      ANTHROPIC_BASE_URL: 'https://claude-b.invalid/',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-4-5',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-4-5',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-4-1',
      ANTHROPIC_MODEL: 'claude-opus-4-1',
    },
  })
})

test('Claude：SET_PROVIDERS 不能移除使用中的渠道，列表保持不变', async () => {
  const before = await claudeGet()
  const result = await invoke(CLAUDE_CHANNELS.SET_PROVIDERS, { providers: [before.providers[0]], activeIdx: -1 })
  assert.deepEqual(result, { ok: false, error: 'Active provider changes require activation' })
  const after = await claudeGet()
  assert.deepEqual(after, before)
})

test('Claude：编辑渠道时 key 留空，保留原有秘密', async () => {
  const before = await claudeGet()
  const edited = JSON.parse(JSON.stringify(before.providers))
  edited[1].name = 'Baseline B edited'
  edited[1].key = ''
  assert.equal((await invoke(CLAUDE_CHANNELS.SET_PROVIDERS, { providers: edited, activeIdx: before.activeIdx })).ok, true)

  const after = await claudeGet()
  assert.equal(after.providers[1].name, 'Baseline B edited')
  assert.equal(after.providers[1].key, 'baseline-claude-b', '留空的 key 没有覆盖已保存的秘密')
  assert.equal(after.activeIdx, 1)
})

test('Claude：GET_PROVIDERS_PUBLIC 脱敏 key 与 env 凭据，保留其他字段；公开行保存保留秘密', async () => {
  assert.equal(typeof handlers.get(CLAUDE_CHANNELS.GET_SUPPORTED_MODELS), 'function')
  assert.equal(typeof handlers.get(CLAUDE_CHANNELS.PROBE_CHANNEL), 'function')
  const pub = await invoke(CLAUDE_CHANNELS.GET_PROVIDERS_PUBLIC)
  assert.equal(pub.providers.length, 2)
  for (const provider of pub.providers) {
    assert.equal(provider.key, '')
    assert.equal(provider.hasApiKey, true)
    assert.equal(provider.config.env.ANTHROPIC_AUTH_TOKEN, '')
    assert.equal(provider.config.env.ANTHROPIC_BASE_URL.startsWith('https://claude-'), true)
    assert.deepEqual(Object.keys(provider.tierModels).sort(), ['fable', 'haiku', 'opus', 'sonnet'])
    assert.ok(Array.isArray(provider.models))
  }
  assert.ok(!JSON.stringify(pub).includes('baseline-claude-'))

  assert.equal((await invoke(CLAUDE_CHANNELS.SET_PROVIDERS, { providers: pub.providers })).ok, true)
  const state = await claudeGet()
  assert.equal(state.activeIdx, 1, '公开形状更新不改变使用中的渠道')
  assert.deepEqual(state.providers.map(provider => provider.key), ['baseline-claude-a', 'baseline-claude-b'])
  assert.equal(state.providers[1].config.env.ANTHROPIC_AUTH_TOKEN, 'baseline-claude-b')

  const probe = await invoke(CLAUDE_CHANNELS.PROBE_CHANNEL, {})
  assert.equal(probe.ok, false)
  assert.equal(probe.error, 'missing_key')
})

// ── Codex ────────────────────────────────────────────────────────────

test('Codex：没有渠道时 GET_PROVIDERS 返回 null', async () => {
  assert.equal(await codexGet(), null)
})

test('Codex：SET_PROVIDERS 写入渠道；显式 activeIdx 即启用（旧 IPC 适配，附录 H.1），key 以明文回传', async () => {
  const result = await invoke(CODEX_CHANNELS.SET_PROVIDERS, { providers: [codexA, codexB], activeIdx: 1 })
  assert.equal(result.ok, true)
  assert.equal(result.error, null)
  assert.equal(result.providers[0].key, '')
  assert.equal(result.providers[0].hasApiKey, true)
  assert.ok(!JSON.stringify(result).includes('baseline-codex'))

  const state = await codexGet()
  assert.equal(state.activeIdx, 1, '附录 H.1 适配：Codex 没有 ACTIVATE 通道，旧设置页经显式 activeIdx 启用')
  assert.deepEqual(state.providers.map(provider => provider.key), ['baseline-codex-a', 'baseline-codex-b'])
  for (const provider of state.providers) assert.match(provider.id, /^[0-9a-f-]{36}$/)
  assert.deepEqual(state.providers[1], {
    id: state.providers[1].id,
    name: 'Baseline Codex B',
    key: 'baseline-codex-b',
    url: 'https://codex-b.invalid/v1',
    model: 'gpt-b',
    reasoningEffort: 'high',
    contextWindow: 0,
    apiFormat: 'responses',
    authJson: {},
    tomlText: '',
    models: [],
    alternativeModels: [],
  })
})

test('Codex：编辑渠道时 key 留空，保留原有秘密（附录 H.1）', async () => {
  const before = await codexGet()
  const edited = JSON.parse(JSON.stringify(before.providers))
  edited[1].name = 'Baseline Codex B edited'
  edited[1].key = ''
  const editResult = await invoke(CODEX_CHANNELS.SET_PROVIDERS, { providers: edited, activeIdx: before.activeIdx })
  assert.equal(editResult.ok, true)
  assert.equal(editResult.error, null)
  assert.ok(!JSON.stringify(editResult).includes('baseline-codex'))

  const after = await codexGet()
  assert.equal(after.providers[1].name, 'Baseline Codex B edited')
  assert.equal(after.providers[1].key, 'baseline-codex-b', '附录 H.1：留空的 key 不覆盖已保存的秘密，与 Claude 相同')
})

test('Codex：SET_PROVIDERS 同步激活渠道到官方 config.toml，并保留非托管配置', async () => {
  const configFile = path.join(SANDBOX, '.codex', 'config.toml')
  // 前面的 SET 已启用 Baseline Codex B，并在编辑名称后再次同步；cf0048e 起这是有意行为。
  assert.equal(fs.existsSync(configFile), true)
  const initial = fs.readFileSync(configFile, 'utf8')
  assert.match(initial, /^model = "gpt-b"$/m)
  assert.match(initial, /^model_provider = "Baseline Codex B edited"$/m)
  assert.match(initial, /^\[model_providers\."Baseline Codex B edited"\]$/m)
  assert.match(initial, /^\s*base_url = "https:\/\/codex-b\.invalid\/v1"$/m)

  // 预置不应被托管投影覆盖的用户配置；随后保存激活行的新模型（Key 留空仍按源行保留）。
  fs.writeFileSync(configFile, [
    'model_context_window = 524288',
    initial.trimEnd(),
    '[model_providers.keep]',
    'name = "keep"',
    'base_url = "https://keep.invalid/v1"',
    'wire_api = "responses"',
    '',
    "[projects.'D:\\\\repo']",
    'trust_level = "trusted"',
    '',
    '[tui]',
    'notifications = true',
    '',
  ].join('\n'), 'utf8')
  const before = await codexGet()
  const edited = before.providers.map(provider => ({ ...provider }))
  edited[before.activeIdx].model = 'gpt-b-synced'
  edited[before.activeIdx].key = ''
  const result = await invoke(CODEX_CHANNELS.SET_PROVIDERS, {
    providers: edited,
    activeIdx: before.activeIdx,
  })
  assert.equal(result.ok, true)

  const written = fs.readFileSync(configFile, 'utf8')
  assert.match(written, /^model_reasoning_effort = "high"$/m)
  assert.match(written, /^model = "gpt-b-synced"$/m)
  assert.match(written, /^model_provider = "Baseline Codex B edited"$/m)
  assert.match(written, /^api_format = "responses"$/m)
  assert.match(written, /^\[model_providers\."Baseline Codex B edited"\]$/m)
  assert.match(written, /^\s*name = "Baseline Codex B edited"$/m)
  assert.match(written, /^\s*base_url = "https:\/\/codex-b\.invalid\/v1"$/m)
  assert.match(written, /^\s*wire_api = "responses"$/m)
  assert.match(written, /^\s*experimental_bearer_token = "baseline-codex-b"$/m)

  // managed provider 之外的根级设置、其它 provider、projects 与 tui 均原样保留。
  assert.match(written, /^model_context_window = 524288$/m)
  assert.match(written, /^\[model_providers\.keep\]$/m)
  assert.match(written, /^\s*base_url = "https:\/\/keep\.invalid\/v1"$/m)
  assert.match(written, /^\[projects\.'D:\\\\repo'\]$/m)
  assert.match(written, /^trust_level = "trusted"$/m)
  assert.match(written, /^\[tui\]$/m)
  assert.match(written, /^notifications = true$/m)
})
