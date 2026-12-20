'use strict'

/**
 * Codex 渠道 handler 的三个语义（docs/codehub/migration-plan.md 附录 H.1），经生产入口
 * registerAgentIPCs 挂上真实 handler 验证：
 *   1. 编辑时 key 留空，保留这一行已存的秘密；
 *   2. 复制由主进程按来源 id 取秘密（copyFromId / copyFromIndex），路由字段不落盘；
 *   3. SET_PROVIDERS 不改变使用中的渠道：使用中的行按 id 跟踪；旧设置页经显式 activeIdx
 *      启用，是保留的旧 IPC 适配（Codex 没有 ACTIVATE_PROVIDER 通道）。
 * 另外锁定：SET 的返回值和主进程日志里不出现 key。
 *
 * 隔离方式与 tests/provider-handlers-characterization.test.cjs 相同：userData 与 HOME 都在
 * 临时目录，electron 与 electron-conf 用桩替换；凭据全部是占位字符串，不会发出任何请求。
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { inspect } = require('node:util')

// ── 隔离环境：必须先于任何主进程模块加载 ──────────────────────────────
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-codex-channel-handlers-'))
const USER_DATA = path.join(SANDBOX, 'userData')
fs.mkdirSync(USER_DATA, { recursive: true })
process.env.HOME = SANDBOX
process.env.USERPROFILE = SANDBOX

// 主进程日志全部收进来，最后一个用例断言里面没有 key。
const logged = []
const originalConsole = {}
function captureConsole() {
  for (const level of ['log', 'info', 'warn', 'error']) {
    originalConsole[level] = console[level]
    console[level] = (...args) => {
      logged.push(args.map(arg => (typeof arg === 'string' ? arg : inspect(arg))).join(' '))
    }
  }
}
function restoreConsole() {
  for (const [level, original] of Object.entries(originalConsole)) console[level] = original
}
captureConsole()
console.log('[capture] armed')
process.on('exit', () => {
  restoreConsole()
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }) } catch { /* best-effort */ }
})

const handlers = new Map()
const listeners = new Map()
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
const sender = { send() {}, isDestroyed: () => false }
const invoke = (channel, ...args) => Promise.resolve().then(() => {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`no handler for ${channel}`)
  return handler({ sender }, ...args)
})

const electronStub = {
  app: {
    getPath: () => USER_DATA,
    getName: () => 'mindcraft-codex-channel-handlers-test',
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

const { CODEX_CHANNELS } = require('../packages/agent/shared/ipcChannels')
const { getDb } = require('../packages/agent/electron/db')
const { getProviders: readStoredProviders } = require('../packages/agent/electron/db/providerStorage')
const { createCodexProviderChannelHandlers } = require('../packages/agent/electron/codex/providerChannels')
const productionEntry = require('../packages/agent/electron/index')

// 占位渠道：全部是假凭据。
const KEY_A = 'placeholder-codex-key-a'
const KEY_B = 'placeholder-codex-key-b'
const KEY_C = 'placeholder-codex-key-c'
const KEY_A_ROTATED = 'placeholder-codex-key-a-rotated'
const channel = (name, key, model) => ({
  name, key, url: `https://${model}.invalid/v1`, model, reasoningEffort: 'medium',
  contextWindow: 0, apiFormat: 'responses', authJson: {}, tomlText: '',
})
const rowA = channel('Channel A', KEY_A, 'gpt-a')
const rowB = channel('Channel B', KEY_B, 'gpt-b')
const rowC = channel('Channel C', KEY_C, 'gpt-c')

const codexGet = () => invoke(CODEX_CHANNELS.GET_PROVIDERS)
const set = payload => invoke(CODEX_CHANNELS.SET_PROVIDERS, payload)
const expectSetOk = async (payload) => {
  const result = await set(payload)
  assert.equal(result.ok, true)
  assert.equal(result.error, null)
  assert.ok(!JSON.stringify(result).includes('placeholder-codex-key'))
  return result
}
/** 已存的渠道，不经 GET 的投影直接读存储。 */
async function readStored() {
  return readStoredProviders(await getDb({ userDataDir: USER_DATA }), 'codex')
}
/** 旧设置页第一次保存的形态：两条渠道，显式启用第一条。 */
async function seed() {
  await expectSetOk({ providers: [rowA, rowB], activeIdx: 0 })
}

test.before(() => {
  productionEntry.registerAgentIPCs(ipcMain, {
    onWorkspaceOpened() {},
    isWorkspaceAuthorized: () => true,
    getParentWindow: () => null,
  })
})

test.after(() => {
  productionEntry.resetAllProviderRuntimes('codex-provider-channel-handlers')
  restoreConsole()
})

// ── 起点 ────────────────────────────────────────────────────────────

test('没有渠道时 GET 返回 null；第一条渠道由显式 activeIdx 启用', async () => {
  assert.equal(await codexGet(), null)
  await seed()
  const stored = await readStored()
  assert.equal(stored.providers.length, 2)
  assert.equal(stored.activeIdx, 0)
})

// ── 语义 1：编辑时 key 留空，保留原秘密 ────────────────────────────────

test('留空保留：编辑渠道时 key 留空，保留这一行已存的秘密', async () => {
  await seed()
  const before = await readStored()
  const edited = before.providers.map((provider, index) => (
    index === 1 ? { ...provider, name: 'Channel B edited', key: '' } : provider
  ))
  await expectSetOk({ providers: edited, activeIdx: before.activeIdx })

  const after = await readStored()
  assert.equal(after.providers[1].name, 'Channel B edited')
  assert.equal(after.providers[1].key, KEY_B)
})

test('留空保留：填了新 key 就替换；没有已存秘密的行留空仍是空串', async () => {
  await seed()
  const { providers } = await readStored()
  await set({
    providers: [{ ...providers[0], key: KEY_A_ROTATED }, providers[1], { ...rowC, key: '' }],
    activeIdx: 0,
  })

  const after = await readStored()
  assert.deepEqual(after.providers.map(provider => provider.key), [KEY_A_ROTATED, KEY_B, ''])
})

test('留空保留：按行 id 对位，id 对不上的行拿不到别的行的秘密', async () => {
  await seed()
  const { providers } = await readStored()
  await set({ providers: [{ ...providers[0], id: 'not-a-stored-id', key: '' }, { ...providers[1], key: '' }], activeIdx: 1 })

  const after = await readStored()
  assert.deepEqual(after.providers.map(provider => provider.key), ['', KEY_B])
})

test('留空保留：公共渠道列表的行只带 hasApiKey、key 为空时同样保留，hasApiKey 不落盘', async () => {
  await seed()
  const { providers, activeIdx } = await readStored()
  const publicRows = providers.map(({ key, ...rest }) => ({ ...rest, key: '', hasApiKey: Boolean(key) }))
  await set({ providers: publicRows, activeIdx })

  const after = await readStored()
  assert.deepEqual(after.providers.map(provider => provider.key), [KEY_A, KEY_B])
  assert.ok(after.providers.every(provider => !('hasApiKey' in provider)))
})

// ── 语义 2：复制由主进程按来源 id 取秘密 ────────────────────────────────

test('复制：新行带 copyFromId，主进程按来源行复制 key，路由字段不落盘', async () => {
  await seed()
  const { providers, activeIdx } = await readStored()
  const source = providers[1]
  const copy = { ...source, id: undefined, key: '', name: 'Channel B copy', copyFromId: source.id }
  await expectSetOk({ providers: [...providers, copy], activeIdx })

  const after = await readStored()
  assert.equal(after.providers.length, 3)
  assert.equal(after.providers[2].name, 'Channel B copy')
  assert.equal(after.providers[2].key, KEY_B, '复制品拿到来源行的秘密')
  assert.notEqual(after.providers[2].id, source.id, '复制品是独立的一行')
  assert.equal('copyFromId' in after.providers[2], false, '路由字段只用于这一次合并')
  assert.equal(after.activeIdx, activeIdx, '复制不改变使用中的渠道')
})

test('复制：来源行没有 id 时按 copyFromIndex 取秘密', async () => {
  await seed()
  const { providers } = await readStored()
  const copy = { ...providers[0], id: undefined, key: '', name: 'Channel A copy', copyFromIndex: 0 }
  await set({ providers: [...providers, copy] })

  const after = await readStored()
  assert.equal(after.providers[2].key, KEY_A)
  assert.equal('copyFromIndex' in after.providers[2], false)
})

test('复制：copyFromId 指向不存在的行时不复制任何秘密', async () => {
  await seed()
  const { providers } = await readStored()
  const copy = { ...providers[1], id: undefined, key: '', name: 'Orphan copy', copyFromId: 'not-a-stored-id' }
  await set({ providers: [...providers, copy] })

  const after = await readStored()
  assert.equal(after.providers[2].key, '')
})

test('复制（旧设置页的路径）：整行带着 key 复制、不带路由字段，按发来的内容保存', async () => {
  // codeX/components/APISetting.vue 的 copyProvider：深拷贝一行、去掉 id、改名字后写回。
  await seed()
  await set({ providers: (await readStored()).providers, activeIdx: 1 })
  const { providers, activeIdx } = await codexGet()
  const copy = JSON.parse(JSON.stringify(providers[1]))
  delete copy.id
  copy.name = 'Channel B legacy copy'
  await expectSetOk({ providers: [providers[0], providers[1], copy], activeIdx })

  const after = await readStored()
  assert.equal(after.providers[2].key, KEY_B)
  assert.equal(after.activeIdx, activeIdx)
})

// ── 语义 3：SET 不改变使用中的渠道 ────────────────────────────────────

test('SET 不改变使用中：不带 activeIdx 时，使用中的行按 id 跟踪，前面插入新行也不会换', async () => {
  await seed()
  const { providers } = await readStored()
  await expectSetOk({ providers: [rowC, ...providers] })

  const after = await readStored()
  assert.equal(after.activeIdx, 1, 'A 还是使用中的那一行；整表直写会把它换成插在前面的 C')
  assert.equal(after.providers[after.activeIdx].name, 'Channel A')
})

test('SET 不改变使用中：删掉使用中的那一行且没有指定启用，就是不使用任何渠道', async () => {
  await seed()
  const { providers } = await readStored()
  await set({ providers: [providers[1]] })

  const after = await readStored()
  assert.deepEqual(after.providers.map(provider => provider.name), ['Channel B'])
  assert.equal(after.activeIdx, -1, '不回落到剩下的那一行')
})

test('SET 不改变使用中：负数或越界的 activeIdx 不当作启用', async () => {
  await seed()
  const { providers } = await readStored()
  await set({ providers, activeIdx: -1 })
  assert.equal((await readStored()).activeIdx, 0)
  await set({ providers, activeIdx: providers.length + 5 })
  assert.equal((await readStored()).activeIdx, 0)
})

test('旧式启用适配：显式 activeIdx 指向另一行就是启用该行', async () => {
  // CODEX_CHANNELS 没有 ACTIVATE_PROVIDER：现有设置页的 activateProviderByIdx 只能把启用
  // 放进 SET_PROVIDERS 的 activeIdx。
  await seed()
  const { providers } = await readStored()
  await expectSetOk({ providers, activeIdx: 1 })

  const after = await readStored()
  assert.equal(after.activeIdx, 1)
  assert.equal(after.providers[after.activeIdx].name, 'Channel B')
})

test('旧式启用适配：删除使用中的那一行时，由相邻行接上', async () => {
  // codeX/components/APISetting.vue 的 removeProvider：删掉使用中的行后把 activeIdx 指向相邻行。
  await seed()
  const { providers } = await readStored()
  await set({ providers: [providers[1]], activeIdx: 0 })

  const after = await readStored()
  assert.equal(after.activeIdx, 0)
  assert.equal(after.providers[0].name, 'Channel B')
})

test('不带载荷的 SET 清空渠道列表（沿用旧行为）', async () => {
  await seed()
  await expectSetOk(undefined)
  assert.equal((await readStored()).providers.length, 0)
})

// ── 秘密不外泄 ────────────────────────────────────────────────────────

test('已存状态读不到时不写入，返回失败且不带渠道内容', async () => {
  let written = false
  const handlers = createCodexProviderChannelHandlers({
    readProviders: async () => { throw new Error(`storage unavailable for ${KEY_A}`) },
    writeProviders: async () => { written = true; return true },
  })
  assert.deepEqual(await handlers.setProviders({}, { providers: [rowA], activeIdx: 0 }), { ok: false, error: 'DB write failed' })
  assert.equal(written, false, '读不到已存状态时写入会把留空的秘密冲成空串')
})

test('写入失败时沿用旧的失败返回', async () => {
  const handlers = createCodexProviderChannelHandlers({
    readProviders: async () => null,
    writeProviders: async () => false,
  })
  assert.deepEqual(await handlers.setProviders({}, { providers: [rowA], activeIdx: 0 }), { ok: false, error: 'DB write failed' })
})

test('公开渠道形状脱敏 key 与 tomlText 内嵌 bearer token，并保留未知字段', async () => {
  const { publicCodexPayload } = require('../packages/agent/electron/codex/providerChannels')
  const shaped = publicCodexPayload({
    activeIdx: 0,
    providers: [{
      id: 'row-x',
      name: 'X',
      key: KEY_A,
      tomlText: '[model_providers.custom]\nexperimental_bearer_token = "placeholder-toml-token"\nbase_url = "https://probe.invalid/v1"\n',
      extraField: 'keep-me',
    }],
  })
  assert.equal(shaped.providers[0].key, '')
  assert.equal(shaped.providers[0].hasApiKey, true)
  assert.equal(shaped.providers[0].extraField, 'keep-me')
  assert.match(shaped.providers[0].tomlText, /experimental_bearer_token = ""/)
  assert.ok(!JSON.stringify(shaped).includes(KEY_A))
  assert.ok(!JSON.stringify(shaped).includes('placeholder-toml-token'))

  await seed()
  const { providers } = await readStored()
  const withToml = {
    ...providers[0],
    key: KEY_A,
    tomlText: '[model_providers.custom]\nexperimental_bearer_token = "placeholder-toml-token"\nbase_url = "https://probe.invalid/v1"\n',
  }
  await expectSetOk({ providers: [withToml, providers[1]], activeIdx: 0 })
  const pub = await invoke(CODEX_CHANNELS.GET_PROVIDERS_PUBLIC)
  assert.equal(pub.providers.length, 2)
  assert.equal(pub.providers[0].key, '')
  assert.equal(pub.providers[0].hasApiKey, true)
  assert.match(pub.providers[0].tomlText, /experimental_bearer_token = ""/)
  assert.ok(!JSON.stringify(pub).includes(KEY_A))
  assert.ok(!JSON.stringify(pub).includes('placeholder-toml-token'))

  // 公开形状原样保存：已存 key 与 tomlText 里的 token 不被脱敏后的空串冲掉
  await expectSetOk({ providers: [pub.providers[0], pub.providers[1]] })
  const stored = await readStored()
  assert.equal(stored.providers[0].key, KEY_A)
  assert.match(stored.providers[0].tomlText, /placeholder-toml-token/)
})

test('公共形状经表单 read/write/main merge 往返 DB：编辑其它字段（Key 留空）不丢 key/authJson/toml token 与字段', async () => {
  const {
    readCodexChannelProvider,
    writeCodexChannelProvider,
    validateCodexChannelDraft,
    cleanCodexChannelProvider,
  } = await import('../packages/agent/src/components/codeX/utils/channelAdapter.mjs')
  const { buildManagedProviderToml, mergeManagedProviderToml } = await import('../packages/agent/src/components/codeX/utils/providerToml.mjs')

  const tomlWithToken = [
    'model = "gpt-a"',
    'model_provider = "Channel A"',
    '',
    '[model_providers.Channel A]',
    'name = "Channel A"',
    'base_url = "https://gpt-a.invalid/v1"',
    'wire_api = "responses"',
    'experimental_bearer_token = "placeholder-toml-token-a"',
    '',
  ].join('\n')
  const seededA = {
    ...rowA,
    authJson: { OPENAI_API_KEY: KEY_A, extra: 'keep-me' },
    tomlText: tomlWithToken,
    alternativeModels: ['gpt-a2', 'gpt-a3'],
    contextWindow: 300000,
  }
  await expectSetOk({ providers: [seededA, rowB], activeIdx: 0 })

  const pub = await invoke(CODEX_CHANNELS.GET_PROVIDERS_PUBLIC)
  assert.equal(pub.providers[0].key, '')
  assert.equal(pub.providers[0].hasApiKey, true)
  assert.equal(pub.providers[0].authJson.OPENAI_API_KEY, '')
  assert.match(pub.providers[0].tomlText, /experimental_bearer_token = ""/)
  assert.ok(!JSON.stringify(pub).includes(KEY_A))
  assert.ok(!JSON.stringify(pub).includes('placeholder-toml-token-a'))

  // 表单：打开编辑（公开形状 → 草稿），改名字/推理强度，提交时 Key 留空
  const draft = readCodexChannelProvider(pub.providers[0])
  assert.equal(draft.key, '')
  assert.deepEqual(draft.otherModels, ['gpt-a2', 'gpt-a3'])
  draft.name = 'Channel A renamed'
  draft.reasoningEffort = 'high'
  // 模拟 CodexChannelFields 表单联动：按可见字段重建 managed TOML（Key 留空 → 丢掉 token 行）
  const managed = buildManagedProviderToml({
    name: draft.name,
    model: draft.model,
    url: draft.url,
    reasoningEffort: draft.reasoningEffort,
    contextWindow: draft.contextWindow,
    apiFormat: draft.api,
    apiKey: draft.key,
  })
  draft.tomlText = mergeManagedProviderToml(draft.tomlText, managed)
  assert.doesNotMatch(draft.tomlText, /placeholder-toml-token-a/)

  assert.equal(validateCodexChannelDraft(draft, { hadApiKey: pub.providers[0].hasApiKey }), null)
  const written = writeCodexChannelProvider(draft, { provider: pub.providers[0], isNew: false, hadApiKey: true })
  const row = cleanCodexChannelProvider(written)

  await expectSetOk({ providers: [row, pub.providers[1]] })

  const stored = await readStored()
  const saved = stored.providers[0]
  assert.equal(saved.name, 'Channel A renamed')
  assert.equal(saved.key, KEY_A, 'Key 留空保存保留已存 key')
  assert.equal(saved.authJson.OPENAI_API_KEY, KEY_A, 'authJson.OPENAI_API_KEY 不被脱敏空串冲掉')
  assert.equal(saved.authJson.extra, 'keep-me', 'authJson 非秘密字段保留')
  assert.ok(saved.tomlText.includes('placeholder-toml-token-a'), '编辑其它字段后 tomlText token 仍保留')
  assert.match(saved.tomlText, /\[model_providers\."Channel A renamed"\]/)
  assert.match(saved.tomlText, /experimental_bearer_token = "placeholder-toml-token-a"/)
  assert.equal(saved.model, 'gpt-a')
  assert.equal(saved.url, 'https://gpt-a.invalid/v1')
  assert.equal(saved.reasoningEffort, 'high')
  assert.equal(saved.contextWindow, 300000)
  assert.equal(saved.apiFormat, 'responses')
  assert.deepEqual(saved.alternativeModels, ['gpt-a2', 'gpt-a3'])
  assert.equal(saved.hasApiKey, undefined, 'hasApiKey 不落盘')

  // 启用（公共形状整表提交）同样保留秘密与字段
  const pubAfter = await invoke(CODEX_CHANNELS.GET_PROVIDERS_PUBLIC)
  const activated = await invoke(CODEX_CHANNELS.ACTIVATE_PROVIDER, { providers: pubAfter.providers, activeIdx: 1 })
  assert.equal(activated.ok, true)
  assert.equal(activated.activeIdx, 1)
  const afterActivate = await readStored()
  assert.equal(afterActivate.providers[0].key, KEY_A)
  assert.equal(afterActivate.providers[0].authJson.OPENAI_API_KEY, KEY_A)
  assert.match(afterActivate.providers[0].tomlText, /placeholder-toml-token-a/)
  assert.equal(afterActivate.providers[1].key, KEY_B)
})

test('已存 Key 的编辑器占位往返：不动/改名称模型保留秘密，填新 Key 覆盖，clearApiKey 清空', async () => {
  const {
    SAVED_SECRET_SENTINEL,
    readCodexChannelProvider,
    writeCodexChannelProvider,
    cleanCodexChannelProvider,
  } = await import('../packages/agent/src/components/codeX/utils/channelAdapter.mjs')
  const {
    buildManagedProviderToml,
    extractProviderDraftFromToml,
    mergeManagedProviderToml,
  } = await import('../packages/agent/src/components/codeX/utils/providerToml.mjs')

  const tomlWithToken = [
    'model = "gpt-a"',
    'model_provider = "Channel A"',
    '',
    '[model_providers.Channel A]',
    'name = "Channel A"',
    'base_url = "https://gpt-a.invalid/v1"',
    'wire_api = "responses"',
    'experimental_bearer_token = "placeholder-toml-token-display"',
    '',
  ].join('\n')
  const seededA = {
    ...rowA,
    authJson: { OPENAI_API_KEY: KEY_A, extra: 'keep-me' },
    tomlText: tomlWithToken,
    alternativeModels: ['gpt-a2', 'gpt-a3'],
    contextWindow: 300000,
  }
  await expectSetOk({ providers: [seededA, rowB], activeIdx: 0 })
  const sentinelRe = new RegExp(SAVED_SECRET_SENTINEL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const syncDraftToml = (draft) => {
    const existingTomlKey = draft.key ? '' : extractProviderDraftFromToml(draft.tomlText || '').apiKey
    const managed = buildManagedProviderToml({
      name: draft.name,
      model: draft.model,
      url: draft.url,
      reasoningEffort: draft.reasoningEffort,
      contextWindow: draft.contextWindow,
      apiFormat: draft.api,
      apiKey: draft.key || existingTomlKey || '',
    })
    draft.tomlText = mergeManagedProviderToml(draft.tomlText, managed)
  }

  // 1) 什么都没碰直接保存：编辑器显示占位，提交态还原空串，DB 秘密原样保留
  let pub = await invoke(CODEX_CHANNELS.GET_PROVIDERS_PUBLIC)
  let draft = readCodexChannelProvider(pub.providers[0])
  assert.equal(draft.key, '')
  assert.match(draft.authJsonText, sentinelRe)
  assert.doesNotMatch(draft.authJsonText, /"OPENAI_API_KEY": ""/)
  assert.match(draft.tomlText, sentinelRe)
  assert.doesNotMatch(draft.tomlText, /experimental_bearer_token = ""/)
  let written = cleanCodexChannelProvider(writeCodexChannelProvider(JSON.parse(JSON.stringify(draft)), {
    provider: pub.providers[0], isNew: false, hadApiKey: true,
  }))
  assert.equal(written.key, '')
  assert.equal(written.authJson.OPENAI_API_KEY, '')
  assert.doesNotMatch(written.tomlText, sentinelRe)
  await expectSetOk({ providers: [written, pub.providers[1]] })
  let stored = await readStored()
  assert.equal(stored.providers[0].key, KEY_A)
  assert.equal(stored.providers[0].authJson.OPENAI_API_KEY, KEY_A)
  assert.equal(stored.providers[0].authJson.extra, 'keep-me')
  assert.match(stored.providers[0].tomlText, /placeholder-toml-token-display/)
  assert.equal(stored.providers[0].model, 'gpt-a')
  assert.deepEqual(stored.providers[0].alternativeModels, ['gpt-a2', 'gpt-a3'])

  // 2) 只改名称/模型：managed 段按新名重建，仍保留已存 token 与 key
  pub = await invoke(CODEX_CHANNELS.GET_PROVIDERS_PUBLIC)
  draft = readCodexChannelProvider(pub.providers[0])
  draft.name = 'Channel A renamed display'
  draft.model = 'gpt-a-renamed'
  syncDraftToml(draft)
  assert.match(draft.tomlText, sentinelRe)
  assert.doesNotMatch(draft.tomlText, /experimental_bearer_token = ""/)
  written = cleanCodexChannelProvider(writeCodexChannelProvider(JSON.parse(JSON.stringify(draft)), {
    provider: pub.providers[0], isNew: false, hadApiKey: true,
  }))
  await expectSetOk({ providers: [written, pub.providers[1]] })
  stored = await readStored()
  assert.equal(stored.providers[0].name, 'Channel A renamed display')
  assert.equal(stored.providers[0].model, 'gpt-a-renamed')
  assert.equal(stored.providers[0].key, KEY_A)
  assert.equal(stored.providers[0].authJson.OPENAI_API_KEY, KEY_A)
  assert.match(stored.providers[0].tomlText, /placeholder-toml-token-display/)
  assert.match(stored.providers[0].tomlText, /\[model_providers\."Channel A renamed display"\]/)

  // 3) 主动填写新 Key：覆盖 key / authJson / toml token
  pub = await invoke(CODEX_CHANNELS.GET_PROVIDERS_PUBLIC)
  draft = readCodexChannelProvider(pub.providers[0])
  draft.key = 'placeholder-new-key-display'
  const parsedAuth = JSON.parse(draft.authJsonText)
  parsedAuth.OPENAI_API_KEY = draft.key
  draft.authJsonText = JSON.stringify(parsedAuth, null, 2)
  syncDraftToml(draft)
  written = cleanCodexChannelProvider(writeCodexChannelProvider(JSON.parse(JSON.stringify(draft)), {
    provider: pub.providers[0], isNew: false, hadApiKey: true,
  }))
  assert.equal(written.key, 'placeholder-new-key-display')
  assert.equal(written.authJson.OPENAI_API_KEY, 'placeholder-new-key-display')
  assert.match(written.tomlText, /placeholder-new-key-display/)
  await expectSetOk({ providers: [written, pub.providers[1]] })
  stored = await readStored()
  assert.equal(stored.providers[0].key, 'placeholder-new-key-display')
  assert.equal(stored.providers[0].authJson.OPENAI_API_KEY, 'placeholder-new-key-display')
  assert.match(stored.providers[0].tomlText, /experimental_bearer_token = "placeholder-new-key-display"/)
  assert.ok(!stored.providers[0].tomlText.includes('placeholder-toml-token-display'))

  // 4) clearApiKey：清空意图仍按主进程 clearApiKey 语义清掉 key/authJson/toml token
  pub = await invoke(CODEX_CHANNELS.GET_PROVIDERS_PUBLIC)
  await expectSetOk({ providers: [{ ...pub.providers[0], clearApiKey: true }, pub.providers[1]] })
  stored = await readStored()
  assert.equal(stored.providers[0].key, '')
  assert.equal(stored.providers[0].authJson.OPENAI_API_KEY, '')
  assert.doesNotMatch(stored.providers[0].tomlText, /placeholder-new-key-display/)
  assert.match(stored.providers[0].tomlText, /experimental_bearer_token = ""/)
})

test('authJson 缺 OPENAI_API_KEY 且 Key 留空时按来源行补回', async () => {
  const seededA = { ...rowA, authJson: { OPENAI_API_KEY: KEY_A, extra: 'keep-me' } }
  await expectSetOk({ providers: [seededA], activeIdx: 0 })
  const pub = await invoke(CODEX_CHANNELS.GET_PROVIDERS_PUBLIC)
  await expectSetOk({ providers: [{ ...pub.providers[0], authJson: { extra: 'keep-me' } }] })
  const stored = await readStored()
  assert.equal(stored.providers[0].key, KEY_A)
  assert.equal(stored.providers[0].authJson.OPENAI_API_KEY, KEY_A)
  assert.equal(stored.providers[0].authJson.extra, 'keep-me')
})

test('restoreTomlSecrets 恢复空值与 Bearer 占位符，保留用户新填的非空值', () => {
  const { restoreTomlSecrets } = require('../packages/agent/electron/codex/providerChannels')
  const source = [
    'model_provider = "p"',
    '[model_providers.p]',
    'base_url = "https://x.invalid/v1"',
    'experimental_bearer_token = "placeholder-token"',
    'authorization = "Bearer placeholder-bearer"',
    '',
  ].join('\n')

  const redacted = source
    .replace('placeholder-token', '')
    .replace('Bearer placeholder-bearer', 'Bearer ***')
  const restored = restoreTomlSecrets(redacted, source)
  assert.match(restored, /experimental_bearer_token = "placeholder-token"/)
  assert.match(restored, /authorization = "Bearer placeholder-bearer"/)

  // managed 段被按新名字重建且丢了 token：注入到新段
  const rebuilt = [
    'model = "m"',
    'model_provider = "renamed"',
    '',
    '[model_providers.renamed]',
    'name = "renamed"',
    'base_url = "https://x.invalid/v1"',
    'wire_api = "responses"',
    '',
  ].join('\n')
  const injected = restoreTomlSecrets(rebuilt, source)
  assert.match(injected, /experimental_bearer_token = "placeholder-token"/)
  assert.match(injected, /authorization = "Bearer placeholder-bearer"/)

  // 用户主动填写的新值优先
  const rewritten = rebuilt.replace('[model_providers.renamed]', '[model_providers.p]')
    .replace('wire_api = "responses"', 'wire_api = "responses"\nexperimental_bearer_token = "new-token"')
  const kept = restoreTomlSecrets(rewritten, source)
  assert.match(kept, /experimental_bearer_token = "new-token"/)
  assert.doesNotMatch(kept, /placeholder-token/)
})

test('ACTIVATE_PROVIDER 显式切换使用中渠道，按公开形状返回且保留秘密', async () => {
  await seed()
  const pub = await invoke(CODEX_CHANNELS.GET_PROVIDERS_PUBLIC)
  const activated = await invoke(CODEX_CHANNELS.ACTIVATE_PROVIDER, { providers: pub.providers, activeIdx: 1 })
  assert.equal(activated.ok, true)
  assert.equal(activated.activeIdx, 1)
  assert.ok(activated.providers.every(provider => provider.key === '' && provider.hasApiKey === true))
  assert.ok(!JSON.stringify(activated).includes(KEY_B))
  const stored = await readStored()
  assert.equal(stored.activeIdx, 1)
  assert.deepEqual(stored.providers.map(provider => provider.key), [KEY_A, KEY_B])
  const invalid = await invoke(CODEX_CHANNELS.ACTIVATE_PROVIDER, { providers: pub.providers, activeIdx: 9 })
  assert.deepEqual(invalid, { ok: false, error: 'invalid_active_provider' })
})

test('PROBE_CHANNEL 缺 Key 时不发请求，返回 missing_key', async () => {
  const result = await invoke(CODEX_CHANNELS.PROBE_CHANNEL, { url: '', key: '' })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'missing_key')
  assert.deepEqual(result.models, [])
})

test('GET_API_CONFIG 返回壳与表单所需的公开配置与默认值', async () => {
  await seed()
  const cfg = await invoke(CODEX_CHANNELS.GET_API_CONFIG)
  assert.equal(cfg.hasApiKey, true)
  assert.equal(cfg.model, 'gpt-a')
  assert.equal(cfg.authMode, 'apiKey')
  assert.equal(cfg.apiFormat, 'responses')
  assert.equal(typeof cfg.cliVersion, 'string')
  assert.equal(cfg.defaultNetworkAccess, true)
  assert.equal(cfg.defaultWebSearch, 'disabled')
  assert.equal(cfg.defaultSandboxMode, 'danger-full-access')
  assert.ok(cfg.modelOptions.includes('gpt-a'))
  assert.ok(!JSON.stringify(cfg).includes(KEY_A))
})

test('主进程日志里不出现 key', () => {
  assert.ok(logged.includes('[capture] armed'), '日志捕获已生效')
  for (const line of logged) assert.doesNotMatch(line, /placeholder-codex-key/)
})
