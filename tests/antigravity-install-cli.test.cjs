'use strict'

/**
 * 应用内“安装 / 更新 Antigravity CLI”的 handler 级用例：进度事件、取消、错误归类。
 *
 * 走的是真的 handler（antigravityAgent.js 的 INSTALL_CLI / CANCEL_INSTALL）和真的
 * installAntigravityCli（antigravity/release.js），只把 https 换成假的，不联网。
 *
 * handler 调用 installAntigravityCli 时不传 executablePath，写的是官方默认位置
 * %LOCALAPPDATA%\agy\bin\agy.exe。所以本文件在加载任何项目模块之前把 LOCALAPPDATA 指到一个临时目录，
 * 并在每条用例里先断言默认路径确实落在临时目录里——没有任何一条用例有机会碰到本机真实的安装位置。
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { EventEmitter } = require('node:events')
const { Readable } = require('node:stream')

// ── 沙箱：LOCALAPPDATA → 临时目录（必须早于任何读取它的项目模块）──────────────────────
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-install-cli-'))
const realLocalAppData = process.env.LOCALAPPDATA
process.env.LOCALAPPDATA = sandbox
const tempDirs = []
const cleanup = () => {
  process.env.LOCALAPPDATA = realLocalAppData
  for (const dir of [sandbox, ...tempDirs]) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch (_) {}
  }
}
process.on('exit', cleanup)

const handlers = new Map()
const ipcMain = {
  handle(channel, fn) { handlers.set(channel, fn) },
  on(channel, fn) { handlers.set(`on:${channel}`, fn) },
}
const electronPath = require.resolve('electron')
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true, path: electronPath, isPreloading: false,
  exports: { ipcMain, dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) } }, children: [], parent: null,
}

const { createAntigravityAgent } = require('../packages/agent/electron/antigravityAgent')
const { ANTIGRAVITY_CHANNELS } = require('../packages/agent/electron/antigravity/channels')
const { createAntigravityRuntimeConfig } = require('../packages/agent/electron/antigravity/runtimeConfig')
const { getDefaultAntigravityExecutablePath, isInstallingAntigravity } = require('../packages/agent/electron/antigravity/environment')
const { MANIFEST_BASE } = require('../packages/agent/electron/antigravity/release')
const { t: lt } = require('../packages/agent/electron/localeHelper')

const DEFAULT_EXECUTABLE = getDefaultAntigravityExecutablePath()
const KiB = 1024
const MiB = 1024 * 1024

// ── 假 https ────────────────────────────────────────────────────────────────────────

/** 清单这类一次给完的响应体。 */
function bufferBody(body, statusCode = 200) {
  const response = new Readable({ read() { this.push(body); this.push(null) } })
  response.statusCode = statusCode
  response.headers = {}
  return response
}

/**
 * 二进制的响应体：每 intervalMs 出一块（内容由序号决定），接口与真实的 IncomingMessage 一致。
 * stallAfter 块之后停住不再出数据；第 dropAt 块时连接被重置。
 */
class StreamedBody extends Readable {
  constructor({ count, bytes, intervalMs = 5, stallAfter = null, dropAt = null, statusCode = 200, headers = {} }) {
    super()
    this.statusCode = statusCode
    this.headers = headers
    this.count = count
    this.bytes = bytes
    this.intervalMs = intervalMs
    this.stallAfter = stallAfter
    this.dropAt = dropAt
    this.index = 0
    this.pushed = 0
  }

  _read() {
    if (this.destroyed) return
    if (this.stallAfter !== null && this.index >= this.stallAfter) return
    if (this.index >= this.count) {
      this.push(null)
      return
    }
    const index = this.index
    this.index += 1
    setTimeout(() => {
      if (this.destroyed) return
      if (this.dropAt !== null && index === this.dropAt) {
        this.destroy(Object.assign(new Error('aborted'), { code: 'ECONNRESET' }))
        return
      }
      this.pushed += 1
      this.push(Buffer.alloc(this.bytes, index & 0xff))
    }, this.intervalMs)
  }
}

function payloadSha512({ count, bytes }) {
  const hash = crypto.createHash('sha512')
  for (let index = 0; index < count; index += 1) hash.update(Buffer.alloc(bytes, index & 0xff))
  return hash.digest('hex')
}

/**
 * 假 https，注入方式与 tests/antigravity-release.test.cjs 相同：get(url, onResponse) 返回 request。
 * manifest / manifestNeverResponds 管清单；其余选项管二进制（binaryShape 传给 StreamedBody）。
 */
function fakeHttps({
  version = '1.6.1', sha512 = 'a'.repeat(128), manifest = null, manifestNeverResponds = false,
  binaryNeverResponds = false, binaryShape = {},
} = {}) {
  const downloadUrl = 'https://download.example/agy.exe'
  const calls = []
  const fixture = {
    calls,
    downloadUrl,
    manifestUrl: `${MANIFEST_BASE}/windows_amd64.json`,
    get(url, onResponse) {
      const request = new EventEmitter()
      const record = { url, request, response: null }
      calls.push(record)
      // 真实的连接是活跃句柄：请求没结束前测试进程不会因为“无事可做”而收工，这里用一个定时器模拟。
      const connection = setTimeout(() => {}, 60000)
      const closed = () => clearTimeout(connection)
      request.destroyed = false
      request.destroy = error => {
        request.destroyed = true
        closed()
        // 与真实的 ClientRequest 一致：响应还没结束时请求被销毁，响应以错误结束；没收到响应头时请求自己报错。
        if (record.response && !record.response.destroyed) record.response.destroy(error || Object.assign(new Error('aborted'), { code: 'ECONNRESET' }))
        else if (error) process.nextTick(() => request.emit('error', error))
      }
      const isManifest = url === fixture.manifestUrl
      process.nextTick(() => {
        if (request.destroyed) return
        if (isManifest && manifestNeverResponds) return
        if (!isManifest && binaryNeverResponds) return
        const response = isManifest
          ? bufferBody(manifest || Buffer.from(JSON.stringify({ version, url: downloadUrl, sha512 })))
          : new StreamedBody(binaryShape)
        record.response = response
        response.once('close', closed)
        onResponse(response)
      })
      return request
    },
  }
  return fixture
}

async function waitFor(predicate, { timeout = 3000, message = 'condition' } = {}) {
  const deadline = Date.now() + timeout
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${message}`)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

// ── handler 测试台 ──────────────────────────────────────────────────────────────────

function memoryConf() {
  const values = new Map()
  return { get: (key, fallback) => values.has(key) ? values.get(key) : fallback, set: (key, value) => values.set(key, value) }
}

function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

/** 建一个 agent 并注册 handler。install 是传给 installAntigravityCli 的额外参数（假 https、短超时）。 */
function harness({ install = {} } = {}) {
  const userDir = tempDir('agy-install-user-')
  const events = []
  const runtimeConfig = createAntigravityRuntimeConfig({
    conf: memoryConf(), repository: { read: async () => null, write: async () => ({ ok: true }) }, userDataDir: userDir,
  })
  const agent = createAntigravityAgent({
    manager: { closeAll: async () => {} },
    runtimeConfig,
    findExecutable: async () => '/agy',
    userDataDir: () => userDir,
    finalizeLimitMs: 30,
    installCliOptions: install,
    broadcast: (channel, payload) => events.push({ channel, payload }),
  })
  agent.setupAntigravityHandlers({ ipcMain })
  const invoke = (channel, ...args) => handlers.get(channel)({}, ...args)
  return {
    agent, events, invoke,
    userDir,
    stagingDir: path.join(userDir, 'antigravity', 'staging'),
    install: () => invoke(ANTIGRAVITY_CHANNELS.INSTALL_CLI),
    cancel: () => invoke(ANTIGRAVITY_CHANNELS.CANCEL_INSTALL),
    downloads: () => events.filter(event => event.payload.phase === 'download'),
    ends: () => events.filter(event => event.payload.phase === 'end'),
  }
}

/** 一份装到一半的流：声明 8 MiB，每 5 ms 出一块 256 KiB，够等到进度再取消。 */
function endlessBinary(overrides = {}) {
  return {
    statusCode: 200,
    headers: { 'content-length': String(8 * MiB) },
    count: 100000, bytes: 256 * KiB, intervalMs: 5,
    ...overrides,
  }
}

function assertNoStagingFiles(h) {
  assert.deepEqual(fs.existsSync(h.stagingDir) ? fs.readdirSync(h.stagingDir) : [], [], 'staging 目录里没有残留文件')
}

/** 用例之间互不依赖：每条用例从“沙箱里还没有可执行文件”开始（路径已经在第 1 条里确认落在沙箱内）。 */
function resetDefaultExecutable() {
  assert.equal(DEFAULT_EXECUTABLE, path.join(sandbox, 'agy', 'bin', 'agy.exe'))
  fs.rmSync(path.join(sandbox, 'agy'), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  assert.equal(fs.existsSync(DEFAULT_EXECUTABLE), false)
}

function assertInstallIdle() {
  assert.equal(isInstallingAntigravity(), false, '安装标记已经复位，下一次安装不会被拦成“正在安装中”')
}

// ── 用例 ────────────────────────────────────────────────────────────────────────────

test('install handler: the sandbox owns the default executable path', () => {
  assert.ok(realLocalAppData, '本机有 LOCALAPPDATA')
  assert.equal(DEFAULT_EXECUTABLE, path.join(sandbox, 'agy', 'bin', 'agy.exe'))
  assert.notEqual(DEFAULT_EXECUTABLE, path.join(realLocalAppData, 'agy', 'bin', 'agy.exe'))
})

test('install handler: channels and preload bridges are declared for progress and cancel', () => {
  assert.equal(ANTIGRAVITY_CHANNELS.INSTALL_CLI, 'antigravity:install-cli')
  assert.equal(ANTIGRAVITY_CHANNELS.INSTALL_PROGRESS, 'antigravity:install-progress')
  assert.equal(ANTIGRAVITY_CHANNELS.CANCEL_INSTALL, 'antigravity:cancel-install')
  const declaration = fs.readFileSync('packages/agent/shared/channels/antigravity.js', 'utf8')
  assert.match(declaration, /INSTALL_PROGRESS: \{ api: 'onAntigravityInstallProgress', kind: 'on' \}/)
  assert.match(declaration, /CANCEL_INSTALL: \{ api: 'antigravityCancelInstall' \}/)

  // 真的 preload 工厂 + 最小 ipcRenderer：取消走 invoke，进度订阅返回只摘自己的解绑函数。
  const { createAgentBridge } = require('../packages/agent/preload/index.js')
  const listeners = new Map()
  const calls = []
  const bridge = createAgentBridge({
    invoke: (...args) => { calls.push(['invoke', ...args]); return Promise.resolve({ ok: true }) },
    on: (channel, fn) => { if (!listeners.has(channel)) listeners.set(channel, new Set()); listeners.get(channel).add(fn) },
    removeListener: (channel, fn) => listeners.get(channel)?.delete(fn),
    removeAllListeners: (channel) => listeners.delete(channel),
    send: () => {}, sendSync: () => undefined,
  })
  const seen = []
  const off = bridge.onAntigravityInstallProgress(data => seen.push(data))
  assert.equal(typeof off, 'function')
  for (const fn of listeners.get('antigravity:install-progress')) fn({}, { phase: 'download', received: 1, total: 2 })
  assert.deepEqual(seen, [{ phase: 'download', received: 1, total: 2 }])
  off()
  assert.equal(listeners.get('antigravity:install-progress').size, 0)
  return bridge.antigravityCancelInstall().then(() => {
    assert.deepEqual(calls, [['invoke', 'antigravity:cancel-install']])
  })
})

test('install handler: broadcasts throttled download progress to every window and ends with success', { timeout: 20000 }, async () => {
  resetDefaultExecutable()
  const shape = { count: 60, bytes: 64 * KiB, intervalMs: 10, headers: { 'content-length': String(60 * 64 * KiB) } }
  const h = harness({ install: { https: fakeHttps({ sha512: payloadSha512(shape), binaryShape: shape }) } })
  const startedAt = Date.now()
  const result = await h.install()
  const elapsed = Date.now() - startedAt

  assert.deepEqual(result, { success: true, path: DEFAULT_EXECUTABLE, version: '1.6.1' })
  assert.ok(fs.existsSync(DEFAULT_EXECUTABLE), '落地在官方默认位置（沙箱里的 LOCALAPPDATA）')
  assert.equal(fs.statSync(DEFAULT_EXECUTABLE).size, 60 * 64 * KiB)
  assertNoStagingFiles(h)
  assertInstallIdle()

  const downloads = h.downloads()
  for (const event of h.events) assert.equal(event.channel, 'antigravity:install-progress', '事件走声明的通道')
  assert.ok(downloads.length >= 2 && downloads.length <= Math.floor(elapsed / 400) + 2, `throttled at 400 ms (got ${downloads.length} in ${elapsed} ms)`)
  const received = downloads.map(event => event.payload.received)
  assert.deepEqual(received, [...received].sort((a, b) => a - b), '已下载字节只增不减')
  assert.equal(downloads[0].payload.received, 64 * KiB)
  assert.equal(downloads.at(-1).payload.received, 60 * 64 * KiB)
  for (const event of downloads) assert.equal(event.payload.total, 60 * 64 * KiB, '总量取自 Content-Length')
  assert.deepEqual(h.ends().map(event => event.payload), [{ phase: 'end', outcome: 'success' }])
  assert.equal(h.events.at(-1).payload.phase, 'end', '结束事件在最后一个')
})

test('install handler: cancel aborts the download, returns cancelled and leaves nothing behind', { timeout: 20000 }, async () => {
  resetDefaultExecutable()
  const h = harness({ install: { https: fakeHttps({ binaryShape: endlessBinary() }), progressIntervalMs: 10 } })
  fs.mkdirSync(path.dirname(DEFAULT_EXECUTABLE), { recursive: true })
  fs.writeFileSync(DEFAULT_EXECUTABLE, 'previous-agy-binary')
  const install = h.install()
  await waitFor(() => h.downloads().length >= 2, { message: 'progress events' })

  assert.deepEqual(await h.cancel(), { ok: true })
  assert.deepEqual(await install, { success: false, cancelled: true, reason: 'cancelled' })
  assert.equal(isInstallingAntigravity(), false)
  assert.equal(fs.readFileSync(DEFAULT_EXECUTABLE).toString(), 'previous-agy-binary', '已有的可执行文件原样保留')
  assertNoStagingFiles(h)

  assert.deepEqual(h.ends().map(event => event.payload), [{ phase: 'end', outcome: 'cancelled' }])
  // 取消之后不再有进度事件。
  const settled = h.downloads().length
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(h.downloads().length, settled)
  assert.ok(h.downloads().at(-1).payload.received < 8 * MiB)
  assert.deepEqual(await h.cancel(), { ok: false }, '安装结束后没有可取消的对象')
})

test('install handler: a cancel while the manifest is still pending cancels before the binary is requested', { timeout: 20000 }, async () => {
  resetDefaultExecutable()
  const https = fakeHttps({ manifestNeverResponds: true, binaryShape: endlessBinary() })
  const h = harness({ install: { https } })
  const install = h.install()
  await waitFor(() => https.calls.length === 1, { message: 'manifest request' })
  assert.deepEqual(await h.cancel(), { ok: true })
  assert.deepEqual(await install, { success: false, cancelled: true, reason: 'cancelled' })
  assert.equal(https.calls.some(call => call.url === https.downloadUrl), false, '二进制没有被请求')
  assert.equal(https.calls[0].request.destroyed, true, '清单请求被销毁')
  assert.equal(fs.existsSync(DEFAULT_EXECUTABLE), false)
  assert.equal(fs.existsSync(h.stagingDir), false)
  assertInstallIdle()
  assert.deepEqual(h.ends().map(event => event.payload), [{ phase: 'end', outcome: 'cancelled' }])
})

test('install handler: a second install while one is running reports inProgress and the running one continues', { timeout: 20000 }, async () => {
  const h = harness({ install: { https: fakeHttps({ binaryShape: endlessBinary() }), progressIntervalMs: 10 } })
  const first = h.install()
  await waitFor(() => h.downloads().length >= 1, { message: 'first progress event' })
  const second = await h.install()
  assert.deepEqual(second, { success: false, inProgress: true, message: lt('install.inProgress') })
  assert.equal(h.ends().length, 0, '被拦下的那一次不发结束事件')
  assert.ok(h.downloads().length >= 1, '进行中的那一次没有被打断')
  assert.deepEqual(await h.cancel(), { ok: true })
  assert.deepEqual(await first, { success: false, cancelled: true, reason: 'cancelled' })
  assertInstallIdle()
  assertNoStagingFiles(h)
})

test('install handler: active runs still block the install and there is nothing to cancel', { timeout: 20000 }, async () => {
  const https = fakeHttps({ binaryShape: endlessBinary() })
  const h = harness({ install: { https } })
  h.agent.__state.runs.set('antigravity-session-busy', { chatKey: 'antigravity-session-busy', streamClosed: false })
  assert.deepEqual(await h.install(), { success: false, message: lt('antigravity.activeRunsInstall') })
  assert.equal(https.calls.length, 0, '没有发出任何请求')
  assert.deepEqual(h.events, [], '没有进度事件，也没有结束事件')
  assert.deepEqual(await h.cancel(), { ok: false })
  assertInstallIdle()
  h.agent.__state.runs.delete('antigravity-session-busy')
})

test('install handler: a failure is reported with a reason, the raw code and message, and nothing is left behind', { timeout: 30000 }, async t => {
  const scenarios = [
    {
      name: 'first-byte timeout',
      https: fakeHttps({ binaryNeverResponds: true }),
      install: { firstByteTimeoutMs: 40, idleTimeoutMs: 5000 },
      reason: 'firstByteTimeout', code: 'ETIMEDOUT', message: 'Request timed out after 40ms',
    },
    {
      name: 'idle timeout',
      https: fakeHttps({ binaryShape: endlessBinary({ stallAfter: 2 }) }),
      install: { firstByteTimeoutMs: 5000, idleTimeoutMs: 40 },
      reason: 'idleTimeout', code: 'ETIMEDOUT', message: 'Request timed out after 40ms',
    },
    {
      name: 'body too large',
      https: fakeHttps({ binaryShape: endlessBinary() }),
      install: { maxBinaryBytes: MiB },
      reason: 'tooLarge', code: 'ERR_BODY_TOO_LARGE', message: 'Response exceeds the allowed size',
    },
    {
      name: 'HTTP status',
      https: fakeHttps({ binaryShape: { statusCode: 404, count: 1, bytes: 16 } }),
      install: {},
      reason: 'httpStatus', code: 'ERR_HTTP_STATUS', message: 'HTTP 404',
    },
    {
      name: 'checksum mismatch',
      https: fakeHttps({ sha512: '0'.repeat(128), binaryShape: { count: 4, bytes: 64 * KiB } }),
      install: {},
      reason: 'checksumMismatch', code: 'AGY_CHECKSUM_MISMATCH', message: 'Antigravity CLI checksum verification failed',
    },
    {
      name: 'connection reset',
      https: fakeHttps({ binaryShape: endlessBinary({ dropAt: 2 }) }),
      install: {},
      reason: 'connectionReset', code: 'ECONNRESET', message: 'aborted',
    },
    {
      name: 'unknown (manifest is not JSON)',
      https: fakeHttps({ manifest: Buffer.from('<html>upstream error</html>') }),
      install: {},
      reason: 'unknown', code: 'ERR_PARSE', message: 'Antigravity release manifest is not valid JSON',
    },
  ]
  for (const scenario of scenarios) {
    await t.test(scenario.name, async () => {
      const h = harness({ install: { https: scenario.https, ...scenario.install } })
      resetDefaultExecutable()
      fs.mkdirSync(path.dirname(DEFAULT_EXECUTABLE), { recursive: true })
      fs.writeFileSync(DEFAULT_EXECUTABLE, 'previous-agy-binary')
      const result = await h.install()
      assert.deepEqual(result, {
        success: false, reason: scenario.reason, code: scenario.code, message: scenario.message,
      })
      assert.equal(fs.readFileSync(DEFAULT_EXECUTABLE).toString(), 'previous-agy-binary')
      assertNoStagingFiles(h)
      assertInstallIdle()
      // 旁观的设置实例拿不到 IPC 返回值：失败原因随结束事件广播出去，内容与返回值一致。
      assert.deepEqual(h.ends().map(event => event.payload), [{
        phase: 'end', outcome: 'failed', reason: scenario.reason, code: scenario.code, message: scenario.message,
      }])
    })
  }
})

test('install handler: progress is still reported before a failure', { timeout: 20000 }, async () => {
  resetDefaultExecutable()
  const h = harness({
    install: { https: fakeHttps({ sha512: '0'.repeat(128), binaryShape: { count: 30, bytes: 64 * KiB, intervalMs: 5 } }), progressIntervalMs: 10 },
  })
  const result = await h.install()
  assert.equal(result.reason, 'checksumMismatch')
  assert.ok(h.downloads().length >= 2, '下载期间照常报进度')
  assert.deepEqual(h.events.at(-1).payload, {
    phase: 'end', outcome: 'failed', reason: 'checksumMismatch',
    code: 'AGY_CHECKSUM_MISMATCH', message: 'Antigravity CLI checksum verification failed',
  }, '失败也以结束事件收尾并带上原因，观察进度的实例据此收起进度并显示失败文案')
  assertInstallIdle()
})
