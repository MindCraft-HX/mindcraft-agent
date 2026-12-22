'use strict'

/**
 * Antigravity (AGY) 本地 127.0.0.1 轻量流式回环桥：
 * AGY CLI v1.5.31 在 gemini-api-key 模式的 ACP 会话中仅白名单放行内置 gemini-* 基名；
 * 而 MindCraft 反代网关原生支持用 Gemini :generateContent / :streamGenerateContent 协议调用
 * claude-sonnet-5-5-{low,medium,high} 与 claude-opus-5-5-{low,medium,high}。
 *
 * 当会话处于桥接 Claude 模型态时，ACP 层向 CLI 下发同为三档的载体模型 gemini-4-carbon，
 * 回环桥仅在请求路径命中载体模型段 `models/gemini-4-carbon` 时改写为 `models/<targetModel>`；
 * 首轮标题生成（models/gemini-3.1-flash-lite）与模型探测（/v1beta/models）等请求原样透传。
 *
 * 安全红线：严禁打印、落盘或在错误消息中回显任何 API Key、请求头密钥、前缀或长度。
 */

const http = require('http')
const { DEFAULT_TURN_IDLE_TIMEOUT_MS } = require('../shared/turnIdleTimeout')
const { toGeminiRuntimeBaseUrl } = require('../shared/channelProbe')

const BRIDGED_CLAUDE_CARRIER_MODEL = 'gemini-4-carbon'
const CARRIER_MODEL_PATH_RE = /(^|\/)models\/gemini-4-carbon(?=$|:|\/)/

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

function parseUpstreamBaseUrl(upstreamUrl) {
  const normalized = toGeminiRuntimeBaseUrl(upstreamUrl)
  if (!normalized) throw new Error('Antigravity Claude relay proxy requires an upstream URL')
  let parsed
  try {
    parsed = new URL(normalized)
  } catch (_) {
    throw new Error('Antigravity Claude relay proxy upstream URL is invalid')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Antigravity Claude relay proxy requires an http(s) upstream URL')
  }
  const basePath = parsed.pathname.replace(/\/+$/, '')
  return {
    origin: parsed.origin,
    basePath: basePath === '/' ? '' : basePath,
    normalizedUrl: `${parsed.origin}${basePath === '/' ? '' : basePath}`,
  }
}

function splitRequestUrl(requestUrl) {
  const raw = String(requestUrl || '/')
  const queryIdx = raw.indexOf('?')
  const rawPath = queryIdx >= 0 ? raw.slice(0, queryIdx) : raw
  const search = queryIdx >= 0 ? raw.slice(queryIdx) : ''
  const pathname = rawPath.startsWith('/') ? rawPath : `/${rawPath}`
  return { pathname, search }
}

/**
 * 仅用于无密钥元数据观测回调（单测/冒烟诊断），剥离任何 query 参数，避免潜在 ?key= 暴露。
 */
function sanitizeObservedPath(pathname) {
  return String(pathname || '/')
}

/**
 * 仅当 targetModel 非空且路径中的模型段精确匹配载体模型 `models/gemini-4-carbon` 时改写路径。
 */
function rewriteClaudeRelayPath(pathname, targetModel = '') {
  const cleanPath = String(pathname || '/')
  const target = String(targetModel || '').trim()
  if (!target || !CARRIER_MODEL_PATH_RE.test(cleanPath)) {
    return { pathname: cleanPath, rewritten: false, modelFromPath: extractModelFromPath(cleanPath) }
  }
  const nextPath = cleanPath.replace(CARRIER_MODEL_PATH_RE, `$1models/${target}`)
  return { pathname: nextPath, rewritten: nextPath !== cleanPath, modelFromPath: target }
}

function extractModelFromPath(pathname) {
  const match = /(?:^|\/)models\/([^/:?]+)/.exec(String(pathname || ''))
  return match ? match[1] : ''
}

function buildClaudeRelayUpstreamUrl(upstreamUrl, requestUrl, targetModel = '') {
  const { origin, basePath } = parseUpstreamBaseUrl(upstreamUrl)
  const { pathname, search } = splitRequestUrl(requestUrl)
  const { pathname: rewrittenPath, rewritten } = rewriteClaudeRelayPath(pathname, targetModel)
  const hasBasePrefix = !basePath
    || rewrittenPath === basePath
    || rewrittenPath.startsWith(`${basePath}/`)
  const fullPath = hasBasePrefix ? rewrittenPath : `${basePath}${rewrittenPath}`
  return {
    targetUrl: `${origin}${fullPath}${search}`,
    incomingPath: sanitizeObservedPath(pathname),
    targetPath: sanitizeObservedPath(fullPath),
    rewritten,
  }
}

function copyRequestHeaders(req, contentLength) {
  const headers = {}
  for (const [key, value] of Object.entries(req.headers || {})) {
    const lower = key.toLowerCase()
    if (lower === 'host' || lower === 'content-length' || HOP_BY_HOP_HEADERS.has(lower)) continue
    if (value !== undefined) headers[key] = value
  }
  if (Number.isFinite(contentLength)) headers['content-length'] = String(contentLength)
  return headers
}

function copyResponseHeaders(upstreamRes) {
  const headers = {}
  upstreamRes.headers.forEach((value, key) => {
    const lower = key.toLowerCase()
    if (lower === 'content-length' || lower === 'content-encoding' || HOP_BY_HOP_HEADERS.has(lower)) return
    headers[key] = value
  })
  return headers
}

const MAX_REQUEST_BODY_BYTES = 64 * 1024 * 1024

async function readRequestBody(req, onChunk) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > MAX_REQUEST_BODY_BYTES) {
      throw new Error('Request body exceeds Antigravity relay proxy limit')
    }
    chunks.push(buf)
    if (typeof onChunk === 'function') onChunk()
  }
  return Buffer.concat(chunks, total)
}

async function forwardClaudeRelayRequest(req, res, {
  upstreamUrl,
  getTargetModel = () => '',
  fetchImpl = globalThis.fetch,
  idleTimeoutMs = DEFAULT_TURN_IDLE_TIMEOUT_MS,
  activeControllers = null,
  onRequestMeta = null,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('Fetch is unavailable')
  const currentTargetModel = String(getTargetModel?.() || '').trim()
  const resolved = buildClaudeRelayUpstreamUrl(upstreamUrl, req.url, currentTargetModel)
  if (typeof onRequestMeta === 'function') {
    try {
      onRequestMeta({
        method: String(req.method || 'GET').toUpperCase(),
        incomingPath: resolved.incomingPath,
        targetPath: resolved.targetPath,
        targetModel: currentTargetModel,
        rewritten: resolved.rewritten,
      })
    } catch (_) {}
  }

  const method = String(req.method || 'GET').toUpperCase()
  const hasBody = method !== 'GET' && method !== 'HEAD'
  const abortController = new AbortController()
  activeControllers?.add(abortController)

  let idleTimer = null
  let idleTimedOut = false
  const clearIdle = () => {
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }
  const resetIdle = () => {
    clearIdle()
    if (idleTimeoutMs > 0) {
      idleTimer = setTimeout(() => {
        idleTimedOut = true
        abortController.abort()
      }, idleTimeoutMs)
      idleTimer.unref?.()
    }
  }

  const abortOnDisconnect = () => {
    if (!res.writableEnded) abortController.abort()
  }
  res.once('close', abortOnDisconnect)
  req.once('aborted', abortOnDisconnect)
  resetIdle()

  try {
    let body
    let contentLength
    if (hasBody) {
      body = await readRequestBody(req, resetIdle)
      contentLength = body.length
    }
    const upstreamRes = await fetchImpl(resolved.targetUrl, {
      method,
      headers: copyRequestHeaders(req, contentLength),
      ...(hasBody ? { body } : {}),
      redirect: 'manual',
      signal: abortController.signal,
    })
    resetIdle()
    res.writeHead(upstreamRes.status, copyResponseHeaders(upstreamRes))
    res.flushHeaders?.()
    if (!upstreamRes.body) {
      if (!res.writableEnded) res.end()
      return
    }
    for await (const chunk of upstreamRes.body) {
      resetIdle()
      if (res.writableEnded || res.destroyed) break
      res.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    if (!res.writableEnded) res.end()
  } catch (error) {
    if (idleTimedOut && !res.headersSent && !res.writableEnded) {
      res.writeHead(504, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({
        error: { type: 'timeout_error', message: 'MindCraft Antigravity relay proxy upstream idle timeout' },
      }))
      return
    }
    throw error
  } finally {
    clearIdle()
    activeControllers?.delete(abortController)
    res.off('close', abortOnDisconnect)
    req.off('aborted', abortOnDisconnect)
  }
}

async function startClaudeRelayProxy({
  upstreamUrl,
  initialTargetModel = '',
  fetchImpl = globalThis.fetch,
  idleTimeoutMs = DEFAULT_TURN_IDLE_TIMEOUT_MS,
  keepAliveTimeoutMs = 65000,
  onRequestMeta = null,
} = {}) {
  const parsed = parseUpstreamBaseUrl(upstreamUrl)
  let targetModel = String(initialTargetModel || '').trim()
  let closed = false
  const sockets = new Set()
  const activeControllers = new Set()

  const server = http.createServer((req, res) => {
    req.socket?.setNoDelay?.(true)
    forwardClaudeRelayRequest(req, res, {
      upstreamUrl: parsed.normalizedUrl,
      getTargetModel: () => targetModel,
      fetchImpl,
      idleTimeoutMs,
      activeControllers,
      onRequestMeta,
    }).catch(() => {
      if (res.headersSent) {
        if (!res.writableEnded) {
          try { res.end() } catch (_) {}
        }
        return
      }
      if (!res.writableEnded) {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({
          error: { type: 'api_error', message: 'MindCraft Antigravity relay proxy request failed' },
        }))
      }
    })
  })

  // 禁用 Node 默认 5 分钟整请求硬超时，改由流式活动看门狗（idleTimeoutMs）与连接保活共同管理长思考流。
  server.requestTimeout = 0
  server.keepAliveTimeout = keepAliveTimeoutMs
  server.headersTimeout = Math.max(keepAliveTimeoutMs + 5000, idleTimeoutMs > 0 ? idleTimeoutMs : 60000)

  server.on('connection', socket => {
    socket.setNoDelay?.(true)
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  server.on('clientError', (_, socket) => {
    try { socket.destroy() } catch (_) {}
  })

  await new Promise((resolve, reject) => {
    const onError = err => reject(err)
    server.once('error', onError)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', onError)
      resolve()
    })
  })
  // 不让空闲监听句柄在假客户端单元测试中阻止 Node 进程退出；活跃请求与子进程句柄仍正常保活。
  server.unref?.()

  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}${parsed.basePath}`

  let closePromise = null
  function close() {
    if (closePromise) return closePromise
    closed = true
    targetModel = ''
    for (const controller of [...activeControllers]) {
      try { controller.abort() } catch (_) {}
    }
    activeControllers.clear()
    closePromise = new Promise(resolve => {
      server.close(() => resolve())
      server.closeAllConnections?.()
      for (const socket of [...sockets]) {
        try { socket.destroy() } catch (_) {}
      }
      sockets.clear()
    })
    return closePromise
  }

  return {
    port,
    baseUrl,
    upstreamUrl: parsed.normalizedUrl,
    get closed() { return closed },
    getTargetModel() { return targetModel },
    setTargetModel(nextTargetModel = '') {
      if (closed) return ''
      targetModel = String(nextTargetModel || '').trim()
      return targetModel
    },
    close,
  }
}

module.exports = {
  BRIDGED_CLAUDE_CARRIER_MODEL,
  CARRIER_MODEL_PATH_RE,
  buildClaudeRelayUpstreamUrl,
  forwardClaudeRelayRequest,
  parseUpstreamBaseUrl,
  rewriteClaudeRelayPath,
  startClaudeRelayProxy,
}
