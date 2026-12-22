'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { EventEmitter } = require('events')
const { Readable } = require('stream')

const {
  MANIFEST_BASE,
  MAX_BINARY_BYTES,
  manifestPlatform,
  fetchAntigravityLatestVersion,
  installAntigravityCli,
} = require('../packages/agent/electron/antigravity/release')

const MiB = 1024 * 1024
// 修复前的上限；官方 1.6.1 是 325,098,784 字节（2026-12-19 对清单所指地址发 HEAD 得到的 Content-Length）。
const OLD_MAX_BINARY_BYTES = 256 * MiB
const OFFICIAL_161_BYTES = 325098784
const MANIFEST_URL = `${MANIFEST_BASE}/windows_amd64.json`
const DOWNLOAD_URL = 'https://download.example/agy.exe'
const VERSION = '1.6.1'
const abortError = () => Object.assign(new Error('aborted'), { code: 'ECONNRESET' })

/**
 * 按脚本出数据的响应，接口与真实的 IncomingMessage 一致：statusCode、headers、可读流。
 * script 是生成器，每一步是 { chunk, afterMs }（过 afterMs 毫秒推一块）、{ error }（中断）
 * 或 { hold }（不再出数据也不结束）；生成器走完即结束响应。数据只在被读到时才产出，
 * 背压由被测实现这一侧决定，测试自己不会把整块载荷攒在内存里。
 */
class ScriptedResponse extends Readable {
  constructor({ statusCode = 200, headers = {}, script } = {}) {
    super()
    this.statusCode = statusCode
    this.headers = headers
    this.script = script || (function* empty() {})()
    this.pending = null
    this.held = false
    this.pushed = 0
  }

  _read() {
    // 停住之后一直停住：不论实现在什么时候再次请求数据，都不结束响应。
    if (this.held) return
    const step = this.script.next()
    if (step.done) {
      this.push(null)
      return
    }
    const { chunk, error, hold, afterMs = 0 } = step.value
    if (hold) {
      this.held = true
      return
    }
    this.pending = setTimeout(() => {
      this.pending = null
      if (error) this.destroy(error)
      else {
        this.pushed += 1
        this.push(chunk)
      }
    }, afterMs)
  }

  _destroy(error, callback) {
    clearTimeout(this.pending)
    callback(error)
  }
}

function createResponse(spec) {
  if (Buffer.isBuffer(spec) || typeof spec === 'string') {
    return new ScriptedResponse({ script: (function* once() { yield { chunk: spec } })() })
  }
  return new ScriptedResponse(spec || {})
}

/** 第 index 块的内容由 index 决定，这样文件里每一块都能对上位置；before(index) 在产出这一块之前调用。 */
function* chunkSequence({ count, bytes, gapMs = 0, before = null }) {
  for (let index = 0; index < count; index += 1) {
    if (before) before(index)
    yield { chunk: Buffer.alloc(bytes, index & 0xff), afterMs: gapMs }
  }
}

function sequenceSha512({ count, bytes }) {
  const hash = crypto.createHash('sha512')
  for (let index = 0; index < count; index += 1) hash.update(Buffer.alloc(bytes, index & 0xff))
  return hash.digest('hex')
}

/**
 * 假 https，与现有用例相同的注入方式：get(url, onResponse) 返回 request。
 * responses[url] 是 Buffer（一次给完的 200 响应体）、{ statusCode, headers, script }
 * 或 { neverRespond: true }（请求发出后服务端一直不响应）。
 */
function httpsFixture(responses) {
  const fixture = {
    requests: [],
    get(url, onResponse) {
      const request = new EventEmitter()
      const record = { url, request, response: null }
      fixture.requests.push(record)
      // 真实的连接是活跃句柄，请求没结束前测试进程不会因为“无事可做”而收工。这只定时器把这一点模拟出来：
      // 被测实现若卡住，用例会走到自己的超时再被掐断，而不是把同文件里后面的用例一并判掉。
      const connection = setTimeout(() => {}, 60000)
      const closed = () => clearTimeout(connection)
      request.destroyed = false
      request.destroy = error => {
        request.destroyed = true
        closed()
        // 与真实的 ClientRequest 一致：响应还没结束时请求被销毁，响应以错误结束；没收到响应头时请求自己报错。
        if (record.response && !record.response.done) record.response.destroy(error || abortError())
        else if (error) process.nextTick(() => request.emit('error', error))
      }
      const spec = responses[url]
      process.nextTick(() => {
        if (request.destroyed || spec?.neverRespond) return
        record.response = createResponse(spec)
        record.response.on('close', () => { record.response.done = true; closed() })
        onResponse(record.response)
      })
      return request
    },
  }
  /** 掐断所有还没结束的请求。被测实现卡在某一步时（比如超时逻辑回归）用它收尾。 */
  fixture.abortAll = () => {
    for (const { request, response } of fixture.requests) {
      if (!request.destroyed && !response?.done) request.destroy(abortError())
    }
  }
  return fixture
}

function manifestResponse(sha512, { url = DOWNLOAD_URL, version = VERSION } = {}) {
  return Buffer.from(JSON.stringify({ version, url, sha512 }))
}

/** 每次安装都落在自己的临时目录里；executablePath 由这里给出，用例没有机会碰到真实安装位置。 */
function tempInstall(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-release-'))
  const stagingDir = path.join(root, 'staging')
  const executablePath = path.join(root, 'install', 'agy.exe')
  const previous = Buffer.from('previous-agy-binary')
  let lastFixture = null
  const install = (https, overrides = {}) => {
    lastFixture = https
    return installAntigravityCli({
      https, platform: 'win32', arch: 'x64', executablePath, stagingDir, ...overrides,
    })
  }
  const abortPending = () => {
    // 把还没结束的请求全部掐断，挂着的安装随之落地。
    if (typeof lastFixture?.abortAll === 'function') lastFixture.abortAll()
  }
  // 被测实现卡在某一步时（比如超时逻辑回归），用例到点失败，但此时用例体的 finally 还执行不到；
  // t.signal 在到点或被取消时 abort，借它掐断，否则测试进程会一直等那个不会结束的安装。
  t.signal?.addEventListener('abort', abortPending)
  return {
    stagingDir, executablePath, install,
    /** 预置一份“已经装好的旧版本”，失败路径用它确认旧文件原样保留。 */
    seedPrevious: () => {
      fs.mkdirSync(path.dirname(executablePath), { recursive: true })
      fs.writeFileSync(executablePath, previous)
    },
    cleanup: () => {
      abortPending()
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    },
  }
}

/** 失败之后的状态：没有新的可执行文件（或旧的原样保留）、staging 里没有文件、临时目录能整个删掉。 */
function assertNothingLeftBehind({ executablePath, stagingDir, cleanup }, { expectPrevious = false } = {}) {
  if (expectPrevious) assert.deepEqual(fs.readFileSync(executablePath), Buffer.from('previous-agy-binary'))
  else assert.equal(fs.existsSync(executablePath), false)
  assert.deepEqual(fs.readdirSync(stagingDir), [])
  cleanup()
}

function fileSha512(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512')
    fs.createReadStream(file).on('data', chunk => hash.update(chunk)).on('error', reject)
      .on('end', () => resolve(hash.digest('hex')))
  })
}

function listen(server) {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
}

function close(server) {
  return new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()) })
}

/**
 * 用真实的 http.get 与本机 HTTP 服务走一遍流的路径。清单要求下载地址是 https://，
 * 所以地址保持原样，只把主机名改指到本机；服务端按路径区分清单与二进制。
 */
async function localServer(sha512, serveBinary) {
  const body = manifestResponse(sha512)
  const server = http.createServer((request, response) => {
    if (request.url.endsWith('.json')) {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(body)
      return
    }
    response.on('error', () => {})
    serveBinary(response)
  })
  const port = await listen(server)
  return {
    // agent: false：每个请求用自己的连接、用完即关，不留 keep-alive 的空闲连接拖住测试进程退出。
    https: {
      get: (url, onResponse) => http.get(
        url.replace(/^https:\/\/[^/]+/i, `http://127.0.0.1:${port}`), { agent: false }, onResponse),
      /** 掐断所有连接：用例到点时由 tempInstall 调用。 */
      abortAll: () => server.closeAllConnections(),
    },
    close: () => close(server),
  }
}

test('release: official manifest exposes the latest Windows version', async () => {
  assert.equal(manifestPlatform('win32', 'x64'), 'windows_amd64')
  assert.equal(manifestPlatform('darwin', 'arm64'), '')
  const version = '1.5.31'
  const https = httpsFixture({
    [`${MANIFEST_BASE}/windows_amd64.json`]: Buffer.from(JSON.stringify({
      version, url: 'https://download.example/agy.exe', sha512: 'a'.repeat(128),
    })),
  })
  assert.deepEqual(await fetchAntigravityLatestVersion({ https, platform: 'win32', arch: 'x64' }), { ok: true, version })
})

test('release: install verifies SHA-512 and writes only the verified executable', async () => {
  const payload = Buffer.from('signed-antigravity-fixture-binary')
  const sha512 = crypto.createHash('sha512').update(payload).digest('hex')
  const https = httpsFixture({
    [`${MANIFEST_BASE}/windows_amd64.json`]: Buffer.from(JSON.stringify({
      version: '1.5.31', url: 'https://download.example/agy.exe', sha512,
    })),
    'https://download.example/agy.exe': payload,
  })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-release-'))
  const executablePath = path.join(root, 'install', 'agy.exe')
  try {
    const result = await installAntigravityCli({
      https, platform: 'win32', arch: 'x64', executablePath,
      stagingDir: path.join(root, 'staging'),
    })
    assert.equal(result.success, true)
    assert.equal(result.version, '1.5.31')
    assert.deepEqual(fs.readFileSync(executablePath), payload)
    assert.deepEqual(fs.readdirSync(path.join(root, 'staging')), [])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('release: checksum mismatch never creates the target executable', async () => {
  const https = httpsFixture({
    [`${MANIFEST_BASE}/windows_amd64.json`]: Buffer.from(JSON.stringify({
      version: '1.5.31', url: 'https://download.example/agy.exe', sha512: '0'.repeat(128),
    })),
    'https://download.example/agy.exe': Buffer.from('tampered'),
  })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-release-bad-'))
  const executablePath = path.join(root, 'install', 'agy.exe')
  try {
    await assert.rejects(installAntigravityCli({
      https, platform: 'win32', arch: 'x64', executablePath,
      stagingDir: path.join(root, 'staging'),
    }), error => error.code === 'AGY_CHECKSUM_MISMATCH')
    assert.equal(fs.existsSync(executablePath), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('release: a failed checksum leaves no staging file and does not create the install directory', { timeout: 15000 }, async t => {
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse('0'.repeat(128)),
    [DOWNLOAD_URL]: { script: chunkSequence({ count: 3, bytes: 64 * 1024 }) },
  })
  const state = tempInstall(t)
  try {
    await assert.rejects(state.install(https), error => error.code === 'AGY_CHECKSUM_MISMATCH')
    assert.equal(fs.existsSync(path.dirname(state.executablePath)), false)
    assertNothingLeftBehind(state)
  } finally {
    state.cleanup()
  }
})

test('release: a failed checksum keeps an already installed executable byte for byte', { timeout: 15000 }, async t => {
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse('0'.repeat(128)),
    [DOWNLOAD_URL]: { script: chunkSequence({ count: 3, bytes: 64 * 1024 }) },
  })
  const state = tempInstall(t)
  try {
    state.seedPrevious()
    await assert.rejects(state.install(https), error => error.code === 'AGY_CHECKSUM_MISMATCH')
    assertNothingLeftBehind(state, { expectPrevious: true })
  } finally {
    state.cleanup()
  }
})

test('release: a payload above the old 256 MiB cap installs under the default cap', { timeout: 60000 }, async t => {
  assert.ok(MAX_BINARY_BYTES > OFFICIAL_161_BYTES, 'the default cap has to admit the official 1.6.1 binary')
  const chunkBytes = 4 * MiB
  const count = Math.ceil((OLD_MAX_BINARY_BYTES + 8 * MiB) / chunkBytes)
  const sha512 = sequenceSha512({ count, bytes: chunkBytes })
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse(sha512),
    [DOWNLOAD_URL]: { script: chunkSequence({ count, bytes: chunkBytes }) },
  })
  const state = tempInstall(t)
  try {
    const result = await state.install(https)
    assert.equal(result.success, true)
    assert.equal(result.version, VERSION)
    assert.equal(fs.statSync(state.executablePath).size, chunkBytes * count)
    assert.equal(await fileSha512(state.executablePath), sha512)
    assert.deepEqual(fs.readdirSync(state.stagingDir), [])
  } finally {
    state.cleanup()
  }
})

test('release: a payload over the cap fails with ERR_BODY_TOO_LARGE and leaves nothing behind', { timeout: 15000 }, async t => {
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse('a'.repeat(128)),
    [DOWNLOAD_URL]: { script: chunkSequence({ count: 6, bytes: 512 * 1024, gapMs: 5 }) },
  })
  const state = tempInstall(t)
  try {
    state.seedPrevious()
    await assert.rejects(state.install(https, { maxBinaryBytes: MiB }), error => error.code === 'ERR_BODY_TOO_LARGE')
    assertNothingLeftBehind(state, { expectPrevious: true })
  } finally {
    state.cleanup()
  }
})

test('release: a declared Content-Length over the cap is rejected before any body is read', { timeout: 15000 }, async t => {
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse('a'.repeat(128)),
    [DOWNLOAD_URL]: {
      headers: { 'content-length': String(3 * MiB) },
      script: chunkSequence({ count: 6, bytes: 512 * 1024 }),
    },
  })
  const state = tempInstall(t)
  try {
    await assert.rejects(state.install(https, { maxBinaryBytes: MiB }), error => error.code === 'ERR_BODY_TOO_LARGE')
    assert.equal(https.requests.find(entry => entry.url === DOWNLOAD_URL).response.pushed, 0)
    assertNothingLeftBehind(state)
  } finally {
    state.cleanup()
  }
})

test('release: a slow but steady stream is not cut off by a total deadline', { timeout: 15000 }, async t => {
  const count = 40
  const sha512 = sequenceSha512({ count, bytes: 64 * 1024 })
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse(sha512),
    [DOWNLOAD_URL]: { script: chunkSequence({ count, bytes: 64 * 1024, gapMs: 20 }) },
  })
  const state = tempInstall(t)
  try {
    // 流至少要走 800 ms，两个计时值都是 350 ms：哪一个被当成整个请求的总时限，这条都会超时；同时留足并发 I/O 抖动余量。
    const result = await state.install(https, { firstByteTimeoutMs: 350, idleTimeoutMs: 350 })
    assert.equal(result.success, true)
    assert.equal(await fileSha512(state.executablePath), sha512)
  } finally {
    state.cleanup()
  }
})

test('release: bytes reach the staging file while the response is still streaming', { timeout: 15000 }, async t => {
  const count = 30
  const bytes = 64 * 1024
  const state = tempInstall(t)
  // 钩子在流内部被调用，所以这里只记下观察到的值；断言留在用例主体里做。
  const observed = []
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse(sequenceSha512({ count, bytes })),
    [DOWNLOAD_URL]: {
      script: chunkSequence({
        count, bytes, gapMs: 10,
        before: index => {
          if (index !== 20) return
          observed.push(fs.readdirSync(state.stagingDir).map(name => ({
            size: fs.statSync(path.join(state.stagingDir, name)).size,
          })))
        },
      }),
    },
  })
  try {
    assert.equal((await state.install(https)).success, true)
    assert.equal(observed.length, 1)
    const staged = observed[0]
    assert.equal(staged.length, 1, 'one staging file exists before the response ends')
    assert.ok(staged[0].size > 0 && staged[0].size < count * bytes, `staging file is partially written (${staged[0].size} bytes)`)
    assert.deepEqual(fs.readdirSync(state.stagingDir), [])
  } finally {
    state.cleanup()
  }
})

test('release: the idle timeout still fires when the stream stops delivering data', { timeout: 15000 }, async t => {
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse('a'.repeat(128)),
    [DOWNLOAD_URL]: {
      script: (function* stall() {
        yield { chunk: Buffer.alloc(1024, 1) }
        yield { chunk: Buffer.alloc(1024, 2) }
        yield { hold: true }
      })(),
    },
  })
  const state = tempInstall(t)
  try {
    state.seedPrevious()
    await assert.rejects(state.install(https, { firstByteTimeoutMs: 5000, idleTimeoutMs: 40 }), error => {
      assert.equal(error.code, 'ETIMEDOUT')
      // 是 40 ms 的空闲计时器到的点，不是 5000 ms 的首字节计时器。
      assert.equal(error.message, 'Request timed out after 40ms')
      return true
    })
    assertNothingLeftBehind(state, { expectPrevious: true })
  } finally {
    state.cleanup()
  }
})

test('release: the first-byte timeout fires when the server never answers', { timeout: 15000 }, async t => {
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse('a'.repeat(128)),
    [DOWNLOAD_URL]: { neverRespond: true },
  })
  const state = tempInstall(t)
  try {
    state.seedPrevious()
    await assert.rejects(state.install(https, { firstByteTimeoutMs: 40, idleTimeoutMs: 5000 }), error => {
      assert.equal(error.code, 'ETIMEDOUT')
      assert.equal(error.message, 'Request timed out after 40ms')
      return true
    })
    assertNothingLeftBehind(state, { expectPrevious: true })
  } finally {
    state.cleanup()
  }
})

test('release: a connection dropped mid-download leaves no partial file and keeps the old executable', { timeout: 15000 }, async t => {
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse('a'.repeat(128)),
    [DOWNLOAD_URL]: {
      script: (function* dropped() {
        yield { chunk: Buffer.alloc(256 * 1024, 1) }
        yield { chunk: Buffer.alloc(256 * 1024, 2) }
        yield { error: abortError() }
      })(),
    },
  })
  const state = tempInstall(t)
  try {
    state.seedPrevious()
    await assert.rejects(state.install(https), error => error.code === 'ECONNRESET')
    assertNothingLeftBehind(state, { expectPrevious: true })
  } finally {
    state.cleanup()
  }
})

test('release: a failing staging write removes the half-written file and keeps the old executable', { timeout: 15000 }, async t => {
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse('a'.repeat(128)),
    [DOWNLOAD_URL]: { script: chunkSequence({ count: 8, bytes: 256 * 1024 }) },
  })
  const state = tempInstall(t)
  const realCreateWriteStream = fs.createWriteStream
  // 第一块写进去之后模拟磁盘写满。
  fs.createWriteStream = (...args) => {
    const stream = realCreateWriteStream(...args)
    const write = stream.write.bind(stream)
    let writes = 0
    stream.write = (...writeArgs) => {
      const ok = write(...writeArgs)
      if ((writes += 1) === 1) process.nextTick(() => stream.destroy(Object.assign(new Error('disk full'), { code: 'ENOSPC' })))
      return ok
    }
    return stream
  }
  try {
    state.seedPrevious()
    await assert.rejects(state.install(https), error => error.code === 'ENOSPC')
    assertNothingLeftBehind(state, { expectPrevious: true })
  } finally {
    fs.createWriteStream = realCreateWriteStream
    state.cleanup()
  }
})

test('release: a response that cannot be streamed fails without leaving an open file handle', { timeout: 15000 }, async t => {
  // 修复前测试用的假响应（EventEmitter，不是可读流）：实现必须报错、关掉已经打开的写文件流、不留文件。
  const https = {
    get(url, onResponse) {
      const request = new EventEmitter()
      request.destroy = () => {}
      process.nextTick(() => {
        if (url === MANIFEST_URL) {
          onResponse(createResponse(manifestResponse('a'.repeat(128))))
          return
        }
        const response = new EventEmitter()
        response.statusCode = 200
        response.resume = () => {}
        onResponse(response)
      })
      return request
    },
  }
  const state = tempInstall(t)
  try {
    await assert.rejects(state.install(https))
    assertNothingLeftBehind(state)
  } finally {
    state.cleanup()
  }
})

test('release: a non-200 download still fails with ERR_HTTP_STATUS', { timeout: 15000 }, async t => {
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse('a'.repeat(128)),
    [DOWNLOAD_URL]: { statusCode: 404, script: (function* notFound() { yield { chunk: Buffer.from('not found') } })() },
  })
  const state = tempInstall(t)
  try {
    await assert.rejects(state.install(https), error => error.code === 'ERR_HTTP_STATUS' && error.message === 'HTTP 404')
    assertNothingLeftBehind(state)
  } finally {
    state.cleanup()
  }
})

test('release: a manifest the server refuses to serve is still reported as a network error', { timeout: 15000 }, async t => {
  const https = httpsFixture({
    [MANIFEST_URL]: { statusCode: 500, script: (function* boom() { yield { chunk: Buffer.from('boom') } })() },
  })
  assert.deepEqual(await fetchAntigravityLatestVersion({ https, platform: 'win32', arch: 'x64' }), {
    ok: false, reason: 'network', error: 'HTTP 500',
  })
})

test('release: a slow response from a real HTTP server installs successfully', { timeout: 15000 }, async t => {
  const count = 30
  const bytes = 64 * 1024
  const server = await localServer(sequenceSha512({ count, bytes }), response => {
    response.writeHead(200)
    let index = 0
    const timer = setInterval(() => {
      if (index >= count) {
        clearInterval(timer)
        response.end()
        return
      }
      response.write(Buffer.alloc(bytes, index))
      index += 1
    }, 10)
    response.on('close', () => clearInterval(timer))
  })
  const state = tempInstall(t)
  try {
    // 300 ms 的流，计时值 100 ms：与真实 socket 配合，首字节与空闲两个计时器都不是总时限。
    const result = await state.install(server.https, { firstByteTimeoutMs: 100, idleTimeoutMs: 100 })
    assert.equal(result.success, true)
    assert.equal(await fileSha512(state.executablePath), sequenceSha512({ count, bytes }))
  } finally {
    // 先关服务：连接随之销毁，即使安装卡着也会落地，之后才删临时目录。
    await server.close()
    state.cleanup()
  }
})

test('release: a server that goes silent mid-download trips the idle timeout over a real socket', { timeout: 15000 }, async t => {
  const server = await localServer('a'.repeat(128), response => {
    response.writeHead(200)
    response.write(Buffer.alloc(1024, 1))
    // 客户端 40 ms 的空闲超时到了之后才结束，服务端自己先不动。
    const timer = setTimeout(() => response.end(), 800)
    response.on('close', () => clearTimeout(timer))
  })
  const state = tempInstall(t)
  try {
    state.seedPrevious()
    await assert.rejects(state.install(server.https, { firstByteTimeoutMs: 5000, idleTimeoutMs: 40 }), error => {
      assert.equal(error.code, 'ETIMEDOUT')
      assert.equal(error.message, 'Request timed out after 40ms')
      return true
    })
    assertNothingLeftBehind(state, { expectPrevious: true })
  } finally {
    // 先关服务：连接随之销毁，即使安装卡着也会落地，之后才删临时目录。
    await server.close()
    state.cleanup()
  }
})

test('release: a server that drops the connection mid-download leaves nothing behind', { timeout: 15000 }, async t => {
  const server = await localServer('a'.repeat(128), response => {
    // 声明 10 块，发 1 块就断开。
    response.writeHead(200, { 'content-length': String(10 * 64 * 1024) })
    response.write(Buffer.alloc(64 * 1024, 1))
    setTimeout(() => response.destroy(), 20)
  })
  const state = tempInstall(t)
  try {
    state.seedPrevious()
    await assert.rejects(state.install(server.https), error => (
      error.code === 'ECONNRESET' || error.code === 'ERR_STREAM_PREMATURE_CLOSE'
    ))
    assertNothingLeftBehind(state, { expectPrevious: true })
  } finally {
    // 先关服务：连接随之销毁，即使安装卡着也会落地，之后才删临时目录。
    await server.close()
    state.cleanup()
  }
})

// ── 下载进度（onProgress）与取消（signal）────────────────────────────────────────────
// 上面 20 条是 ebd531b 留下的，保持原样；下面是进度与取消的用例。

const { PROGRESS_INTERVAL_MS, installFailureReason } = require('../packages/agent/electron/antigravity/release')

async function waitForCondition(predicate, timeout = 2000) {
  const deadline = Date.now() + timeout
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition not met in time')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

test('release: the default progress interval is 400 ms and installFailureReason classifies every failure', () => {
  assert.equal(PROGRESS_INTERVAL_MS, 400)
  const cancelled = Object.assign(new Error('cancelled'), { code: 'AGY_INSTALL_CANCELLED' })
  const cases = [
    [cancelled, 'cancelled'],
    [Object.assign(new Error('Request timed out after 30000ms'), { code: 'ETIMEDOUT', phase: 'first-byte' }), 'firstByteTimeout'],
    [Object.assign(new Error('Request timed out after 15000ms'), { code: 'ETIMEDOUT' }), 'firstByteTimeout'],
    [Object.assign(new Error('Request timed out after 60000ms'), { code: 'ETIMEDOUT', phase: 'idle' }), 'idleTimeout'],
    [Object.assign(new Error('Response exceeds the allowed size'), { code: 'ERR_BODY_TOO_LARGE' }), 'tooLarge'],
    [Object.assign(new Error('HTTP 404'), { code: 'ERR_HTTP_STATUS' }), 'httpStatus'],
    [Object.assign(new Error('Antigravity CLI checksum verification failed'), { code: 'AGY_CHECKSUM_MISMATCH' }), 'checksumMismatch'],
    [abortError(), 'connectionReset'],
    [Object.assign(new Error('aborted'), { name: 'AbortError' }), 'connectionReset'],
    [Object.assign(new Error('aborted'), {}), 'connectionReset'],
    [Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }), 'connectionReset'],
    [Object.assign(new Error('premature close'), { code: 'ERR_STREAM_PREMATURE_CLOSE' }), 'connectionReset'],
    [Object.assign(new Error('getaddrinfo ENOTFOUND download.example'), { code: 'ENOTFOUND' }), 'connectionReset'],
    [Object.assign(new Error('disk full'), { code: 'ENOSPC' }), 'unknown'],
    [Object.assign(new Error('Antigravity release manifest is incomplete'), { code: 'ERR_PARSE' }), 'unknown'],
    [new Error('anything else'), 'unknown'],
  ]
  for (const [error, reason] of cases) assert.equal(installFailureReason(error), reason, error.message)
  assert.equal(installFailureReason(cancelled), 'cancelled')
  assert.equal(installFailureReason(null), 'unknown')
})

test('release: progress reports are monotonic, throttled and end with the exact byte count', { timeout: 15000 }, async t => {
  const count = 40
  const bytes = 64 * 1024
  const total = count * bytes
  const reports = []
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse(sequenceSha512({ count, bytes })),
    [DOWNLOAD_URL]: {
      headers: { 'content-length': String(total) },
      script: chunkSequence({ count, bytes, gapMs: 15 }),
    },
  })
  const state = tempInstall(t)
  try {
    const startedAt = Date.now()
    const result = await state.install(https, {
      onProgress: progress => reports.push({ at: Date.now(), ...progress }),
    })
    const elapsed = Date.now() - startedAt
    assert.equal(result.success, true)
    // 首块立即报一次，之后每 400 ms 至多一次，结束补报一次。
    assert.ok(reports.length >= 2, `at least the first and the final report (got ${reports.length})`)
    assert.ok(reports.length <= Math.floor(elapsed / 400) + 2, `no more than one report per interval (got ${reports.length} in ${elapsed} ms)`)
    const received = reports.map(report => report.received)
    assert.deepEqual(received, [...received].sort((a, b) => a - b), 'received only grows')
    for (const report of reports) assert.equal(report.total, total, 'total is the declared Content-Length')
    assert.equal(reports[0].received, bytes, 'the first report comes with the first chunk')
    assert.equal(reports.at(-1).received, total, 'the final report carries the exact byte count')
    for (let index = 1; index < reports.length - 1; index += 1) {
      assert.ok(reports[index].at - reports[index - 1].at >= 400, 'throttled reports are at least one interval apart')
    }
  } finally {
    state.cleanup()
  }
})

test('release: the final report is not throttled', { timeout: 15000 }, async t => {
  // 间隔设成 60 秒：流中间不会再有第二次上报。结束时的那一次若也受节流，就只会有第一报。
  const count = 20
  const bytes = 64 * 1024
  const reports = []
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse(sequenceSha512({ count, bytes })),
    [DOWNLOAD_URL]: { script: chunkSequence({ count, bytes, gapMs: 2 }) },
  })
  const state = tempInstall(t)
  try {
    await state.install(https, { progressIntervalMs: 60000, onProgress: progress => reports.push(progress) })
    assert.deepEqual(reports.map(report => report.received), [bytes, count * bytes], 'exactly the first and the final report')
  } finally {
    state.cleanup()
  }
})

test('release: total is null without Content-Length; a throwing progress callback does not affect the download', { timeout: 15000 }, async t => {
  // 注入 20 ms 的间隔：150 ms 的流里只有个位数的上报。
  const count = 30
  const bytes = 64 * 1024
  const reports = []
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse(sequenceSha512({ count, bytes })),
    [DOWNLOAD_URL]: { script: chunkSequence({ count, bytes, gapMs: 5 }) },
  })
  const state = tempInstall(t)
  try {
    const startedAt = Date.now()
    await state.install(https, {
      progressIntervalMs: 20,
      onProgress: progress => {
        reports.push(progress)
        if (progress.received === 5 * bytes) throw new Error('the listener went away')
      },
    })
    const elapsed = Date.now() - startedAt
    assert.ok(reports.length >= 2, `at least the first and the final report (got ${reports.length})`)
    assert.ok(reports.length <= Math.floor(elapsed / 20) + 2, `no more than one report per interval (got ${reports.length} in ${elapsed} ms)`)
    assert.equal(reports.at(-1).received, count * bytes)
    assert.equal(reports.at(-1).total, null, 'total is null when the server declares no Content-Length')
    assert.equal(await fileSha512(state.executablePath), sequenceSha512({ count, bytes }), 'the download itself is untouched')
  } finally {
    state.cleanup()
  }
})

test('release: cancelling mid-download leaves no staging file, keeps the old executable and reports no further progress', { timeout: 15000 }, async t => {
  const controller = new AbortController()
  const reports = []
  const count = 200
  const bytes = 64 * 1024
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse(sequenceSha512({ count, bytes })),
    [DOWNLOAD_URL]: {
      headers: { 'content-length': String(count * bytes) },
      script: chunkSequence({
        count, bytes, gapMs: 5,
        before: index => { if (index === 4) controller.abort() },
      }),
    },
  })
  const state = tempInstall(t)
  try {
    state.seedPrevious()
    await assert.rejects(state.install(https, { signal: controller.signal, onProgress: progress => reports.push(progress) }), error => {
      assert.equal(error.code, 'AGY_INSTALL_CANCELLED')
      assert.equal(installFailureReason(error), 'cancelled')
      return true
    })
    assertNothingLeftBehind(state, { expectPrevious: true })
    // 取消之后流已经被销毁：再等一会儿也不该有新的进度回调，之前的每一报也都没到过总量。
    const settled = reports.length
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.equal(reports.length, settled)
    assert.ok(reports.length >= 1, 'progress was reported before the cancel')
    for (const report of reports) assert.ok(report.received < count * bytes, `no report may claim the whole file (${report.received})`)
  } finally {
    state.cleanup()
  }
})

test('release: cancelling from inside the progress callback stops the download immediately', { timeout: 15000 }, async t => {
  const controller = new AbortController()
  const reports = []
  const count = 100
  const bytes = 256 * 1024
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse(sequenceSha512({ count, bytes })),
    [DOWNLOAD_URL]: { script: chunkSequence({ count, bytes, gapMs: 5 }) },
  })
  const state = tempInstall(t)
  try {
    await assert.rejects(state.install(https, {
      signal: controller.signal,
      progressIntervalMs: 1,
      onProgress: progress => {
        reports.push(progress)
        controller.abort()
      },
    }), error => error.code === 'AGY_INSTALL_CANCELLED')
    assert.equal(reports.length, 1, 'the callback that cancelled is the last one')
    const download = https.requests.find(entry => entry.url === DOWNLOAD_URL)
    assert.equal(download.response.pushed, 1, 'the stream is destroyed right after the cancelling chunk')
    assert.equal(fs.existsSync(state.executablePath), false)
    assert.deepEqual(fs.readdirSync(state.stagingDir), [])
  } finally {
    state.cleanup()
  }
})

test('release: a cancel that arrives with the final progress report still does not install', { timeout: 15000 }, async t => {
  const controller = new AbortController()
  const count = 6
  const bytes = 64 * 1024
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse(sequenceSha512({ count, bytes })),
    [DOWNLOAD_URL]: { script: chunkSequence({ count, bytes }) },
  })
  const state = tempInstall(t)
  try {
    state.seedPrevious()
    await assert.rejects(state.install(https, {
      signal: controller.signal,
      onProgress: progress => { if (progress.received === count * bytes) controller.abort() },
    }), error => error.code === 'AGY_INSTALL_CANCELLED')
    assertNothingLeftBehind(state, { expectPrevious: true })
  } finally {
    state.cleanup()
  }
})

test('release: an already-cancelled signal fails before any request is made', { timeout: 15000 }, async t => {
  const controller = new AbortController()
  controller.abort()
  const https = httpsFixture({ [MANIFEST_URL]: manifestResponse('a'.repeat(128)) })
  const state = tempInstall(t)
  try {
    await assert.rejects(state.install(https, { signal: controller.signal }), error => error.code === 'AGY_INSTALL_CANCELLED')
    assert.equal(https.requests.length, 0, 'neither the manifest nor the binary is requested')
    assert.equal(fs.existsSync(state.stagingDir), false, 'the staging directory is not even created')
  } finally {
    state.cleanup()
  }
})

test('release: cancelling while the manifest is still being fetched never requests the binary', { timeout: 15000 }, async t => {
  const controller = new AbortController()
  const https = httpsFixture({
    [MANIFEST_URL]: { neverRespond: true },
    [DOWNLOAD_URL]: Buffer.from('never-reached'),
  })
  const state = tempInstall(t)
  try {
    const install = state.install(https, { signal: controller.signal })
    await waitForCondition(() => https.requests.length === 1)
    controller.abort()
    await assert.rejects(install, error => error.code === 'AGY_INSTALL_CANCELLED')
    assert.equal(https.requests.some(entry => entry.url === DOWNLOAD_URL), false)
    assert.equal(https.requests[0].request.destroyed, true, 'the pending manifest request is destroyed')
    assert.equal(fs.existsSync(state.stagingDir), false)
  } finally {
    state.cleanup()
  }
})

test('release: cancelling while waiting for the response headers ends as cancelled, not as a timeout', { timeout: 15000 }, async t => {
  const controller = new AbortController()
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse('a'.repeat(128)),
    [DOWNLOAD_URL]: { neverRespond: true },
  })
  const state = tempInstall(t)
  try {
    const install = state.install(https, { signal: controller.signal, firstByteTimeoutMs: 5000 })
    await waitForCondition(() => https.requests.some(entry => entry.url === DOWNLOAD_URL))
    controller.abort()
    await assert.rejects(install, error => {
      assert.equal(error.code, 'AGY_INSTALL_CANCELLED')
      return true
    })
    assertNothingLeftBehind(state)
  } finally {
    state.cleanup()
  }
})

test('release: cancelling a download from a real HTTP server leaves nothing behind', { timeout: 15000 }, async t => {
  const controller = new AbortController()
  const reports = []
  const count = 60
  const bytes = 64 * 1024
  const server = await localServer('a'.repeat(128), response => {
    response.writeHead(200, { 'content-length': String(count * bytes) })
    let index = 0
    const timer = setInterval(() => {
      if (index >= count) {
        clearInterval(timer)
        response.end()
        return
      }
      response.write(Buffer.alloc(bytes, index))
      index += 1
    }, 10)
    response.on('close', () => clearInterval(timer))
  })
  const state = tempInstall(t)
  try {
    state.seedPrevious()
    await assert.rejects(state.install(server.https, {
      signal: controller.signal,
      onProgress: progress => { reports.push(progress); if (reports.length === 2) controller.abort() },
    }), error => error.code === 'AGY_INSTALL_CANCELLED')
    assertNothingLeftBehind(state, { expectPrevious: true })
    // 服务端每 10 ms 一块、进度每 400 ms 一报：取消发生在流的中途，不是开头也不是结尾。
    assert.ok(reports.at(-1).received > bytes && reports.at(-1).received < count * bytes, `cancelled mid-stream (received ${reports.at(-1).received})`)
  } finally {
    // 先关服务：连接随之销毁，即使安装卡着也会落地，之后才删临时目录。
    await server.close()
    state.cleanup()
  }
})

test('release: cancelling a stalled stream ends right away instead of waiting for the idle timeout', { timeout: 15000 }, async t => {
  // 流停住之后不会再有数据块：取消只能靠 abort 监听器去断开请求，而不是等到下一块才被发现。
  const controller = new AbortController()
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse('a'.repeat(128)),
    [DOWNLOAD_URL]: {
      script: (function* stalled() {
        yield { chunk: Buffer.alloc(1024, 1) }
        yield { hold: true }
      })(),
    },
  })
  const state = tempInstall(t)
  try {
    state.seedPrevious()
    const startedAt = Date.now()
    const install = state.install(https, { signal: controller.signal, firstByteTimeoutMs: 5000, idleTimeoutMs: 5000 })
    await waitForCondition(() => https.requests.find(entry => entry.url === DOWNLOAD_URL)?.response?.pushed === 1)
    controller.abort()
    await assert.rejects(install, error => {
      assert.equal(error.code, 'AGY_INSTALL_CANCELLED')
      return true
    })
    assert.ok(Date.now() - startedAt < 3000, `ended right away, long before the 5 s idle timeout (${Date.now() - startedAt} ms)`)
    assert.equal(https.requests.find(entry => entry.url === DOWNLOAD_URL).request.destroyed, true, 'the stalled request is destroyed')
    assertNothingLeftBehind(state, { expectPrevious: true })
  } finally {
    state.cleanup()
  }
})

test('release: a cancel that lands after the last byte but before the stream is torn down cancels without a final progress report', { timeout: 15000 }, async t => {
  const controller = new AbortController()
  const reports = []
  const count = 6
  const bytes = 64 * 1024
  const https = httpsFixture({
    [MANIFEST_URL]: manifestResponse(sequenceSha512({ count, bytes })),
    [DOWNLOAD_URL]: { script: chunkSequence({ count, bytes, gapMs: 30 }) },
  })
  const state = tempInstall(t)
  try {
    state.seedPrevious()
    const install = state.install(https, { signal: controller.signal, onProgress: progress => reports.push(progress) })
    await waitForCondition(() => https.requests.find(entry => entry.url === DOWNLOAD_URL)?.response)
    const response = https.requests.find(entry => entry.url === DOWNLOAD_URL).response
    // 响应体收完、流被销毁的那一刻才取消：文件已经完整，但用户要的是取消，不落地也不再报进度。
    response.once('close', () => controller.abort())
    await assert.rejects(install, error => error.code === 'AGY_INSTALL_CANCELLED')
    assert.ok(reports.length >= 1)
    for (const report of reports) assert.ok(report.received < count * bytes, `no progress report after the cancel (received ${report.received})`)
    assertNothingLeftBehind(state, { expectPrevious: true })
  } finally {
    state.cleanup()
  }
})
