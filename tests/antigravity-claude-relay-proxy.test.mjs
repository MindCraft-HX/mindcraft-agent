import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import zlib from 'node:zlib'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  buildClaudeRelayErrorPayload,
  classifyRelayUpstreamError,
  startClaudeRelayProxy,
} = require('../packages/agent/electron/antigravity/claudeRelayProxy.js')

/**
 * 纯 Node 内存生成临时自签名 ECDSA P-256 证书（含 SAN IP 127.0.0.1 与 DNS localhost），
 * 零外部 openssl 依赖、零仓库静态私钥，支持完整 TLS 证书链校验（rejectUnauthorized: true）。
 */
function generateEphemeralLoopbackTlsCert() {
  const derLen = (n) => {
    if (n < 128) return Buffer.from([n])
    const bytes = []
    let val = n
    while (val > 0) {
      bytes.unshift(val & 0xff)
      val >>= 8
    }
    return Buffer.from([0x80 | bytes.length, ...bytes])
  }
  const tag = (type, ...parts) => {
    const content = Buffer.concat(parts)
    return Buffer.concat([Buffer.from([type]), derLen(content.length), content])
  }
  const seq = (...parts) => tag(0x30, ...parts)
  const set = (...parts) => tag(0x31, ...parts)
  const oid = bytes => tag(0x06, Buffer.from(bytes))
  const utf8 = str => tag(0x0c, Buffer.from(str, 'utf8'))
  const utcTime = str => tag(0x17, Buffer.from(str, 'ascii'))
  const bitStr = buf => tag(0x03, Buffer.concat([Buffer.from([0]), buf]))
  const intBuf = buf => tag(0x02, buf[0] & 0x80 ? Buffer.concat([Buffer.from([0]), buf]) : buf)

  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  const ecdsaWithSha256 = seq(oid([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]))
  const subject = seq(set(seq(oid([0x55, 0x04, 0x03]), utf8('127.0.0.1'))))
  const validity = seq(utcTime('250101000000Z'), utcTime('350101000000Z'))
  const basicConstraints = seq(
    oid([0x55, 0x1d, 0x13]),
    Buffer.from([0x01, 0x01, 0xff]),
    tag(0x04, seq(Buffer.from([0x01, 0x01, 0xff]))),
  )
  const subjectAltName = seq(
    oid([0x55, 0x1d, 0x11]),
    tag(0x04, seq(
      tag(0x87, Buffer.from([127, 0, 0, 1])),
      tag(0x82, Buffer.from('localhost', 'ascii')),
    )),
  )
  const extensions = tag(0xa3, seq(basicConstraints, subjectAltName))
  const tbs = seq(
    tag(0xa0, intBuf(Buffer.from([2]))),
    intBuf(crypto.randomBytes(12)),
    ecdsaWithSha256,
    subject,
    validity,
    subject,
    spki,
    extensions,
  )
  const signature = crypto.sign('sha256', tbs, privateKey)
  const certDer = seq(tbs, ecdsaWithSha256, bitStr(signature))
  const certLines = certDer.toString('base64').match(/.{1,64}/g) || []
  const certPem = `${['-----BEGIN', 'CERTIFICATE-----'].join(' ')}\n${certLines.join('\n')}\n${['-----END', 'CERTIFICATE-----'].join(' ')}\n`
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' })
  return { keyPem, certPem }
}

test('recovers transparently when first upstream attempt resets (ECONNRESET / UND_ERR_SOCKET) or returns 502/503 before SSE stream', async () => {
  // 1) 真实本地 HTTP 上游：第 1 次 ECONNRESET 断开 socket，第 2 次正常返回分块 SSE 流（验证大请求体完整重放）
  const seenRequests = []
  let mode = 'reset_once'
  let attemptCounter = 0

  const upstream = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const bodyText = Buffer.concat(chunks).toString('utf8')
    attemptCounter += 1
    seenRequests.push({
      attempt: attemptCounter,
      url: req.url,
      bodyText,
      connection: req.headers.connection || '',
    })

    if (mode === 'reset_once' && attemptCounter === 1) {
      req.socket.destroy()
      return
    }
    if (mode === 'gateway_502_503' && attemptCounter <= 2) {
      const code = attemptCounter === 1 ? 502 : 503
      res.writeHead(code, { 'content-type': 'text/html' })
      res.end(`<html><head><title>${code} Bad Gateway</title></head></html>`)
      return
    }

    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
    res.write('data: {"candidates":[{"content":{"parts":[{"text":"Hello "}]}}]}\n\n')
    await new Promise(resolve => setTimeout(resolve, 10))
    res.write('data: {"candidates":[{"content":{"parts":[{"text":"World"}]},"finishReason":"STOP"}]}\n\n')
    res.end()
  })

  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const upstreamPort = upstream.address().port
  const retryEvents = []
  const proxy = await startClaudeRelayProxy({
    upstreamUrl: `http://127.0.0.1:${upstreamPort}/antigravity`,
    initialTargetModel: 'claude-opus-5-5-high',
    retryDelaysMs: [15, 30],
    onRetry: info => retryEvents.push(info),
  })

  try {
    const payload = JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: 'long-context-turn-after-19m-tool-call'.repeat(64) }] }],
    })

    // 场景 A：首次 socket reset -> 第二次流式 200 成功
    const res1 = await fetch(`${proxy.baseUrl}/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': 'synthetic-key-1' },
      body: payload,
    })
    assert.equal(res1.status, 200)
    const frames1 = []
    for await (const chunk of res1.body) {
      frames1.push(Buffer.from(chunk).toString('utf8'))
    }
    assert.match(frames1.join(''), /"text":"Hello "[\s\S]*"text":"World"/)
    assert.equal(seenRequests.length, 2)
    assert.equal(seenRequests[0].bodyText, payload)
    assert.equal(seenRequests[1].bodyText, payload, 'cached request body must be replayed identically on retry')
    assert.equal(seenRequests[1].url, '/antigravity/v1beta/models/claude-opus-5-5-high:streamGenerateContent?alt=sse')
    assert.equal(seenRequests[1].connection.toLowerCase(), 'close', 'retry forces fresh connection (agent: false)')
    assert.equal(retryEvents.length, 1)
    assert.equal(retryEvents[0].reason, 'ECONNRESET')

    // 场景 B：首次 502、第二次 503 -> 第三次（第 2 次重试）流式 200 成功
    seenRequests.length = 0
    retryEvents.length = 0
    attemptCounter = 0
    mode = 'gateway_502_503'

    const res2 = await fetch(`${proxy.baseUrl}/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': 'synthetic-key-2' },
      body: payload,
    })
    assert.equal(res2.status, 200)
    const text2 = await res2.text()
    assert.match(text2, /"text":"Hello "[\s\S]*"text":"World"/)
    assert.equal(seenRequests.length, 3)
    assert.deepEqual(retryEvents.map(e => e.reason), ['HTTP_502', 'HTTP_503'])
  } finally {
    await proxy.close()
    await new Promise(resolve => upstream.close(resolve))
  }

  // 2) 自定义 fetchImpl 注入：首次抛出 TypeError('fetch failed', { cause: UND_ERR_SOCKET / other side closed })、或 503 body.cancel 回收，随后无感恢复
  let fetchCalls = 0
  let cancelledFailedBody = false
  const proxyCustomFetch = await startClaudeRelayProxy({
    upstreamUrl: 'https://relay.example.test/antigravity',
    initialTargetModel: 'claude-sonnet-5-5-high',
    retryDelaysMs: [5, 10],
    fetchImpl: async () => {
      fetchCalls += 1
      if (fetchCalls === 1) {
        const cause = new Error('other side closed')
        cause.code = 'UND_ERR_SOCKET'
        throw new TypeError('fetch failed', { cause })
      }
      if (fetchCalls === 2) {
        return {
          status: 503,
          headers: new Headers({ 'content-type': 'text/plain' }),
          body: {
            cancel: async () => { cancelledFailedBody = true },
          },
        }
      }
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"ok":true}\n\n'))
          controller.close()
        },
      })
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    },
  })

  try {
    const okRes = await fetch(`${proxyCustomFetch.baseUrl}/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"contents":[]}',
    })
    assert.equal(okRes.status, 200)
    assert.equal(await okRes.text(), 'data: {"ok":true}\n\n')
    assert.equal(fetchCalls, 3)
    assert.equal(cancelledFailedBody, true, 'failed 503 response body must be cancelled to prevent socket leak')
  } finally {
    await proxyCustomFetch.close()
  }
})

test('returns Google RPC-compatible 502 UNAVAILABLE & 504 DEADLINE_EXCEEDED after retry exhaustion with zero secret leakage, and does not retry 4xx/429', async () => {
  const secretApiKey = ['AIza', 'SyFakeRelaySecretKey9876543210abcdef'].join('')
  const secretBearer = ['sk', 'ant', 'FakeBearerSecret1234567890abcdef'].join('-')
  const observedMeta = []
  const observedRetries = []

  // 1) 连续重试耗尽（UND_ERR_SOCKET，且错误对象内恶意夹带 URL key 与 header 密钥）-> 严格返回脱敏 Google RPC 502 JSON
  let socketErrCalls = 0
  const proxyExhausted = await startClaudeRelayProxy({
    upstreamUrl: 'https://relay.example.test/antigravity',
    retryDelaysMs: [5, 10],
    onRequestMeta: m => observedMeta.push(m),
    onRetry: r => observedRetries.push(r),
    fetchImpl: async (targetUrl, init) => {
      socketErrCalls += 1
      const dirtyCause = new Error(`socket hang up at ${targetUrl} header=${JSON.stringify(init.headers)}`)
      dirtyCause.code = 'UND_ERR_SOCKET'
      throw new TypeError(`fetch failed for key=${secretApiKey}`, { cause: dirtyCause })
    },
  })

  try {
    const res = await fetch(
      `${proxyExhausted.baseUrl}/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse&key=${secretApiKey}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': secretApiKey,
          authorization: `Bearer ${secretBearer}`,
        },
        body: '{}',
      },
    )
    assert.equal(res.status, 502)
    assert.equal(socketErrCalls, 3, '1 initial attempt + 2 retries')
    const rawBody = await res.text()
    assert.equal(rawBody.includes(secretApiKey), false, 'must never leak query/x-goog-api-key')
    assert.equal(rawBody.includes(secretBearer), false, 'must never leak Authorization secret')
    assert.equal(rawBody.includes('AIza'), false, 'must never leak secret prefix')
    assert.equal(rawBody.includes('relay.example.test'), false, 'must never leak full upstream URL')

    const parsed = JSON.parse(rawBody)
    assert.deepEqual(parsed, {
      error: {
        code: 502,
        status: 'UNAVAILABLE',
        type: 'api_error',
        message: 'MindCraft Antigravity relay proxy upstream unavailable (UND_ERR_SOCKET, retried 2x)',
        details: [],
      },
    })

    const serializedObservers = JSON.stringify({ observedMeta, observedRetries })
    assert.equal(serializedObservers.includes(secretApiKey), false)
    assert.equal(serializedObservers.includes(secretBearer), false)
  } finally {
    await proxyExhausted.close()
  }

  // 2) 上游持续返回 502 HTML 耗尽重试 -> 统一转化为标准 502 UNAVAILABLE JSON (HTTP_502, retried 2x)，绝不把原始 HTML 吐给 AGY CLI
  let html502Calls = 0
  const proxy502 = await startClaudeRelayProxy({
    upstreamUrl: 'https://relay.example.test/antigravity',
    retryDelaysMs: [5, 5],
    fetchImpl: async () => {
      html502Calls += 1
      return new Response(`<html><body>502 Bad Gateway debug=${secretBearer}</body></html>`, {
        status: 502,
        headers: { 'content-type': 'text/html' },
      })
    },
  })
  try {
    const res = await fetch(`${proxy502.baseUrl}/v1beta/models/gemini-4-carbon:generateContent`, {
      method: 'POST',
      body: '{}',
    })
    assert.equal(res.status, 502)
    assert.equal(html502Calls, 3)
    const body = await res.json()
    assert.equal(body.error.code, 502)
    assert.equal(body.error.status, 'UNAVAILABLE')
    assert.equal(body.error.message, 'MindCraft Antigravity relay proxy upstream unavailable (HTTP_502, retried 2x)')
    assert.deepEqual(body.error.details, [])
    assert.equal(JSON.stringify(body).includes(secretBearer), false)
  } finally {
    await proxy502.close()
  }

  // 3) 429 / 401 等业务状态码绝不触发回环桥盲目重试，原样流式透传上游 JSON
  let status429Calls = 0
  const proxy429 = await startClaudeRelayProxy({
    upstreamUrl: 'https://relay.example.test/antigravity',
    retryDelaysMs: [5, 5],
    fetchImpl: async () => {
      status429Calls += 1
      return new Response(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'quota limit' } }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  try {
    const res = await fetch(`${proxy429.baseUrl}/v1beta/models/gemini-4-carbon:generateContent`, {
      method: 'POST',
      body: '{}',
    })
    assert.equal(res.status, 429)
    assert.equal(status429Calls, 1, '429 must NOT be retried by relay proxy')
    const json = await res.json()
    assert.equal(json.error.status, 'RESOURCE_EXHAUSTED')
  } finally {
    await proxy429.close()
  }

  // 4) 空闲超时（idleTimeoutMs）触发时立即停止且不重试，返回标准 504 DEADLINE_EXCEEDED JSON
  let timeoutCalls = 0
  const proxyTimeout = await startClaudeRelayProxy({
    upstreamUrl: 'https://relay.example.test/antigravity',
    idleTimeoutMs: 45,
    retryDelaysMs: [5, 5],
    fetchImpl: async (_url, { signal }) => {
      timeoutCalls += 1
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => {
          const err = new Error('The operation was aborted')
          err.name = 'AbortError'
          reject(err)
        }, { once: true })
      })
    },
  })
  try {
    const res = await fetch(`${proxyTimeout.baseUrl}/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse`, {
      method: 'POST',
      body: '{}',
    })
    assert.equal(res.status, 504)
    assert.equal(timeoutCalls, 1, 'idle timeout must NOT trigger retry loop')
    const body = await res.json()
    assert.deepEqual(body, {
      error: {
        code: 504,
        status: 'DEADLINE_EXCEEDED',
        type: 'timeout_error',
        message: 'MindCraft Antigravity relay proxy upstream idle timeout',
        details: [],
      },
    })
  } finally {
    await proxyTimeout.close()
  }

  // 5) classifyRelayUpstreamError & buildClaudeRelayErrorPayload 白名单防注入兜底校验
  const evilErr = new Error(`bad url https://x.test?key=${secretApiKey}`)
  evilErr.code = secretBearer
  const classified = classifyRelayUpstreamError(evilErr)
  assert.equal(classified.safeReason, 'UPSTREAM_REQUEST_FAILED')
  assert.equal(classified.retryable, false)
  const sanitizedPayload = buildClaudeRelayErrorPayload(502, { safeReason: secretApiKey, retriedCount: 2 })
  assert.equal(sanitizedPayload.error.message.includes(secretApiKey), false)
  assert.match(sanitizedPayload.error.message, /\(UPSTREAM_REQUEST_FAILED, retried 2x\)/)
})

test('never retries once response headers and SSE chunks have already started streaming (res.headersSent === true)', async () => {
  let upstreamAttempts = 0
  const upstream = http.createServer((req, res) => {
    upstreamAttempts += 1
    req.resume()
    req.once('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      res.write('data: {"candidates":[{"content":{"parts":[{"text":"partial-frame-1"}]}}]}\n\n', () => {
        // 首帧写出后模拟上游中途断链
        setTimeout(() => {
          res.socket?.destroy()
        }, 20)
      })
    })
  })

  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const port = upstream.address().port
  const retryEvents = []
  const proxy = await startClaudeRelayProxy({
    upstreamUrl: `http://127.0.0.1:${port}/antigravity`,
    initialTargetModel: 'claude-sonnet-5-5-high',
    retryDelaysMs: [10, 20],
    onRetry: r => retryEvents.push(r),
  })

  try {
    const res = await fetch(`${proxy.baseUrl}/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"contents":[]}',
    })
    assert.equal(res.status, 200)
    const received = []
    try {
      for await (const chunk of res.body) {
        received.push(Buffer.from(chunk).toString('utf8'))
      }
    } catch (_) {
      // 中途断流客户端读取可能抛错或提前结束，属预期行为
    }
    assert.match(received.join(''), /partial-frame-1/)
    // 稍等片刻确认后台绝无迟发重试
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(upstreamAttempts, 1, 'must NEVER retry after res.headersSent is true')
    assert.equal(retryEvents.length, 0)
  } finally {
    await proxy.close()
    await new Promise(resolve => upstream.close(resolve))
  }
})

test('real local HTTP and HTTPS servers: recovers seamlessly when remote server destroys idle Keep-Alive socket, and proactively retires idle free sockets without killing slow active streams', async () => {
  // 1) HTTP Keep-Alive 对端强杀空闲连接竞态恢复 + gzip 压缩响应无损透传
  const httpSockets = new Set()
  let httpTurn = 0
  const httpUpstream = http.createServer(async (req, res) => {
    for await (const _ of req) { /* consume */ }
    httpTurn += 1
    if (req.url.endsWith('/v1beta/models')) {
      const gzipped = zlib.gzipSync(Buffer.from(JSON.stringify({ models: [{ name: 'models/gemini-4-carbon' }] })))
      res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' })
      res.end(gzipped)
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
    res.end(`data: {"turn":${httpTurn}}\n\n`)
  })
  httpUpstream.on('connection', socket => {
    httpSockets.add(socket)
    socket.once('close', () => httpSockets.delete(socket))
  })
  await new Promise(resolve => httpUpstream.listen(0, '127.0.0.1', resolve))

  const httpProxy = await startClaudeRelayProxy({
    upstreamUrl: `http://127.0.0.1:${httpUpstream.address().port}/antigravity`,
    initialTargetModel: 'claude-opus-5-5-high',
    retryDelaysMs: [10, 20],
  })

  try {
    // 先验证 gzip 压缩 JSON 经原生 http 传输层透传后客户端正常解压
    const modelsRes = await fetch(`${httpProxy.baseUrl}/v1beta/models`, {
      headers: { 'accept-encoding': 'gzip' },
    })
    assert.equal(modelsRes.status, 200)
    const modelsJson = await modelsRes.json()
    assert.equal(modelsJson.models[0].name, 'models/gemini-4-carbon')

    // 第 1 轮 SSE 请求建立并归还 Keep-Alive socket 到连接池
    const turn1 = await fetch(`${httpProxy.baseUrl}/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"turn":1}',
    })
    assert.equal(turn1.status, 200)
    assert.match(await turn1.text(), /"turn":2/)
    assert.ok(httpSockets.size >= 1, 'keep-alive socket is pooled')

    // 模拟 Nginx keepalive_timeout 到期对端主动销毁空闲 socket，紧接着立刻发起第 2 轮长工具间隔后请求
    for (const sock of [...httpSockets]) {
      sock.destroy()
    }
    const turn2 = await fetch(`${httpProxy.baseUrl}/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"turn":2}',
    })
    assert.equal(turn2.status, 200)
    assert.match(await turn2.text(), /"turn":3/)
  } finally {
    await httpProxy.close()
    await new Promise(resolve => httpUpstream.close(resolve))
  }

  // 2) HTTPS Keep-Alive 对端强杀空闲 TLS 连接竞态恢复（真实 TLS 握手 + CA 校验）
  const { keyPem, certPem } = generateEphemeralLoopbackTlsCert()
  const tlsSockets = new Set()
  let httpsTurn = 0
  const httpsUpstream = https.createServer({ key: keyPem, cert: certPem }, async (req, res) => {
    for await (const _ of req) { /* consume */ }
    httpsTurn += 1
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
    res.end(`data: {"httpsTurn":${httpsTurn}}\n\n`)
  })
  httpsUpstream.on('secureConnection', tlsSock => {
    tlsSockets.add(tlsSock)
    tlsSock.once('close', () => tlsSockets.delete(tlsSock))
  })
  await new Promise(resolve => httpsUpstream.listen(0, '127.0.0.1', resolve))

  const httpsProxy = await startClaudeRelayProxy({
    upstreamUrl: `https://127.0.0.1:${httpsUpstream.address().port}/antigravity`,
    initialTargetModel: 'claude-sonnet-5-5-high',
    retryDelaysMs: [10, 20],
    upstreamTlsOptions: { ca: certPem },
  })

  try {
    const t1 = await fetch(`${httpsProxy.baseUrl}/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"https":1}',
    })
    assert.equal(t1.status, 200)
    assert.match(await t1.text(), /"httpsTurn":1/)
    assert.ok(tlsSockets.size >= 1)

    // 紧跟销毁空闲 TLS 连接并立即发送下一轮请求（触发半关闭 TLS socket 竞态或无感重连）
    for (const tlsSock of [...tlsSockets]) {
      tlsSock.destroy()
    }
    const t2 = await fetch(`${httpsProxy.baseUrl}/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"https":2}',
    })
    assert.equal(t2.status, 200)
    assert.match(await t2.text(), /"httpsTurn":2/)
  } finally {
    await httpsProxy.close()
    await new Promise(resolve => httpsUpstream.close(resolve))
  }

  // 3) 主动空闲连接淘汰（upstreamKeepAliveTimeoutMs=50ms）：
  //    活跃慢请求耗时 110ms（>50ms）绝不被误杀；请求结束后空闲等待 90ms 连接被客户端主动关闭，下一轮零重试直连新 socket！
  const activeSockets = new Set()
  let totalConnections = 0
  const proactiveServer = http.createServer(async (req, res) => {
    for await (const _ of req) { /* consume */ }
    if (req.url.includes('slow')) {
      await new Promise(resolve => setTimeout(resolve, 110))
    }
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
    res.end('data: {"proactive":"ok"}\n\n')
  })
  proactiveServer.on('connection', sock => {
    totalConnections += 1
    activeSockets.add(sock)
    sock.once('close', () => activeSockets.delete(sock))
  })
  await new Promise(resolve => proactiveServer.listen(0, '127.0.0.1', resolve))

  const proactiveRetries = []
  const proactiveProxy = await startClaudeRelayProxy({
    upstreamUrl: `http://127.0.0.1:${proactiveServer.address().port}/antigravity`,
    upstreamKeepAliveTimeoutMs: 50,
    retryDelaysMs: [10, 20],
    onRetry: r => proactiveRetries.push(r),
  })

  try {
    const slowRes = await fetch(`${proactiveProxy.baseUrl}/v1beta/models/gemini-4-carbon:streamGenerateContent?slow=1`, {
      method: 'POST',
      body: '{}',
    })
    assert.equal(slowRes.status, 200)
    assert.match(await slowRes.text(), /"proactive":"ok"/)
    assert.equal(proactiveRetries.length, 0, 'slow active stream > upstreamKeepAliveTimeoutMs must NOT timeout or retry')

    // 空闲超过 50ms 后，RelayHttpAgent 主动回收空闲连接
    await new Promise(resolve => setTimeout(resolve, 95))
    assert.equal(activeSockets.size, 0, 'idle keep-alive socket should be proactively closed before server timeout')

    const nextRes = await fetch(`${proactiveProxy.baseUrl}/v1beta/models/gemini-4-carbon:streamGenerateContent`, {
      method: 'POST',
      body: '{}',
    })
    assert.equal(nextRes.status, 200)
    assert.match(await nextRes.text(), /"proactive":"ok"/)
    assert.equal(proactiveRetries.length, 0, 'fresh socket after proactive idle retirement succeeds on first attempt')
    assert.equal(totalConnections, 2)
  } finally {
    await proactiveProxy.close()
    await new Promise(resolve => proactiveServer.close(resolve))
  }
})
