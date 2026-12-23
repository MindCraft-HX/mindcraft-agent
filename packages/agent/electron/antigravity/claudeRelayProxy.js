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
 * 长回合稳定性设计：
 * 1. 默认上游传输采用 Node 原生 http/https + 受控连接池（空闲连接 25s 主动淘汰，短于服务端 Nginx 60s
 *    keepalive_timeout；活跃请求 socket timeout=0，彻底规避内置 undici fetch 默认 300s headers/body 隐藏超时）。
 * 2. 在尚未向本地客户端发送响应头（!res.headersSent）且客户端未断开时，对上游半关闭连接（ECONNRESET /
 *    UND_ERR_SOCKET / socket hang up 等）或瞬时网关 502/503/504 自动退避重试（默认 [300, 900]ms，重试强制新连接）。
 * 3. 错误响应统一输出兼容 Google Cloud RPC 与通用结构的 JSON（含 code / status / type / message / details），
 *    杜绝 AGY CLI Go SDK 解析成 `Error 0, Status: `。
 *
 * 安全红线：严禁打印、落盘或在错误消息中回显任何 API Key、请求头密钥、完整带参 URL、前缀或长度。
 */

const http = require('http')
const https = require('https')
const { DEFAULT_TURN_IDLE_TIMEOUT_MS } = require('../shared/turnIdleTimeout')
const { toGeminiRuntimeBaseUrl } = require('../shared/channelProbe')

const ORIGINAL_GLOBAL_FETCH = globalThis.fetch

const BRIDGED_CLAUDE_CARRIER_MODEL = 'gemini-4-carbon'
const CARRIER_MODEL_PATH_RE = /(^|\/)models\/gemini-4-carbon(?=$|:|\/)/

const DEFAULT_UPSTREAM_KEEP_ALIVE_TIMEOUT_MS = 25_000
const DEFAULT_UPSTREAM_KEEP_ALIVE_MSECS = 15_000
const DEFAULT_UPSTREAM_MAX_FREE_SOCKETS = 4
const DEFAULT_RELAY_RETRY_DELAYS_MS = Object.freeze([300, 900])

const RETRYABLE_UPSTREAM_STATUS = new Set([502, 503, 504])

const RETRYABLE_ERROR_CODES = new Set([
  'ECONNRESET',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'EPIPE',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ECONNABORTED',
  'HPE_INVALID_EOF_STATE',
  'ERR_STREAM_PREMATURE_CLOSE',
])

const NON_RETRYABLE_DNS_CODES = new Set([
  'ENOTFOUND',
  'EAI_NONAME',
  'EAI_FAIL',
])

const SAFE_REASON_ALLOWLIST = new Set([
  ...RETRYABLE_ERROR_CODES,
  ...NON_RETRYABLE_DNS_CODES,
  'HTTP_502',
  'HTTP_503',
  'HTTP_504',
  'SOCKET_HANG_UP',
  'FETCH_FAILED',
  'BODY_TOO_LARGE',
  'TLS_ERROR',
  'ABORTED',
  'UPSTREAM_REQUEST_FAILED',
])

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

function computeFreeSocketTimeoutMs(socket, maxFreeTimeoutMs) {
  if (!Number.isFinite(maxFreeTimeoutMs) || maxFreeTimeoutMs <= 0) return 0
  let targetMs = maxFreeTimeoutMs
  const keepAliveHeader = socket?._httpMessage?.res?.headers?.['keep-alive']
  if (typeof keepAliveHeader === 'string') {
    const match = /(?:^|[,\s])timeout=(\d+)/i.exec(keepAliveHeader)
    if (match) {
      const hintedMs = Number.parseInt(match[1], 10) * 1000 - 1500
      if (hintedMs <= 0) return -1
      if (hintedMs < targetMs) targetMs = hintedMs
    }
  }
  return targetMs
}

class RelayHttpAgent extends http.Agent {
  constructor(freeSocketTimeoutMs = DEFAULT_UPSTREAM_KEEP_ALIVE_TIMEOUT_MS) {
    super({
      keepAlive: true,
      keepAliveMsecs: DEFAULT_UPSTREAM_KEEP_ALIVE_MSECS,
      maxFreeSockets: DEFAULT_UPSTREAM_MAX_FREE_SOCKETS,
      scheduling: 'lifo',
      timeout: 0,
    })
    this.freeSocketTimeoutMs = freeSocketTimeoutMs
  }

  keepSocketAlive(socket) {
    const ok = super.keepSocketAlive(socket)
    if (!ok) return false
    const freeTimeout = computeFreeSocketTimeoutMs(socket, this.freeSocketTimeoutMs)
    if (freeTimeout < 0) return false
    if (freeTimeout > 0) socket.setTimeout(freeTimeout)
    return true
  }

  reuseSocket(socket, req) {
    super.reuseSocket(socket, req)
    socket.setTimeout(0)
    socket.setNoDelay?.(true)
  }
}

class RelayHttpsAgent extends https.Agent {
  constructor(freeSocketTimeoutMs = DEFAULT_UPSTREAM_KEEP_ALIVE_TIMEOUT_MS) {
    super({
      keepAlive: true,
      keepAliveMsecs: DEFAULT_UPSTREAM_KEEP_ALIVE_MSECS,
      maxFreeSockets: DEFAULT_UPSTREAM_MAX_FREE_SOCKETS,
      scheduling: 'lifo',
      timeout: 0,
    })
    this.freeSocketTimeoutMs = freeSocketTimeoutMs
  }

  keepSocketAlive(socket) {
    const ok = super.keepSocketAlive(socket)
    if (!ok) return false
    const freeTimeout = computeFreeSocketTimeoutMs(socket, this.freeSocketTimeoutMs)
    if (freeTimeout < 0) return false
    if (freeTimeout > 0) socket.setTimeout(freeTimeout)
    return true
  }

  reuseSocket(socket, req) {
    super.reuseSocket(socket, req)
    socket.setTimeout(0)
    socket.setNoDelay?.(true)
  }
}

let defaultUpstreamAgents = null
function getDefaultUpstreamAgents() {
  if (!defaultUpstreamAgents) {
    defaultUpstreamAgents = {
      http: new RelayHttpAgent(DEFAULT_UPSTREAM_KEEP_ALIVE_TIMEOUT_MS),
      https: new RelayHttpsAgent(DEFAULT_UPSTREAM_KEEP_ALIVE_TIMEOUT_MS),
    }
  }
  return defaultUpstreamAgents
}

function createUpstreamAgents(freeSocketTimeoutMs = DEFAULT_UPSTREAM_KEEP_ALIVE_TIMEOUT_MS) {
  return {
    http: new RelayHttpAgent(freeSocketTimeoutMs),
    https: new RelayHttpsAgent(freeSocketTimeoutMs),
    destroy() {
      try { this.http.destroy() } catch (_) {}
      try { this.https.destroy() } catch (_) {}
    },
  }
}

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

/**
 * Web Fetch (自定义 fetchImpl) 响应头拷贝：Fetch 已自动解压响应体，必须剥离 content-encoding 与 content-length。
 */
function copyFetchResponseHeaders(upstreamRes) {
  const headers = {}
  const rawHeaders = upstreamRes?.headers
  if (rawHeaders && typeof rawHeaders.forEach === 'function') {
    rawHeaders.forEach((value, key) => {
      const lower = String(key).toLowerCase()
      if (lower === 'content-length' || lower === 'content-encoding' || HOP_BY_HOP_HEADERS.has(lower)) return
      headers[key] = value
    })
    return headers
  }
  if (rawHeaders && typeof rawHeaders === 'object') {
    for (const [key, value] of Object.entries(rawHeaders)) {
      const lower = key.toLowerCase()
      if (lower === 'content-length' || lower === 'content-encoding' || HOP_BY_HOP_HEADERS.has(lower)) continue
      if (value !== undefined) headers[key] = value
    }
  }
  return headers
}

/**
 * Node 原生 http/https 响应头拷贝：字节流原样透传不做二次解压，保留 content-encoding，仅剥离 content-length 与逐跳头。
 */
function copyNodeResponseHeaders(rawHeaders) {
  const headers = {}
  for (const [key, value] of Object.entries(rawHeaders || {})) {
    const lower = key.toLowerCase()
    if (lower === 'content-length' || HOP_BY_HOP_HEADERS.has(lower)) continue
    if (value !== undefined) headers[key] = value
  }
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
      const err = new Error('Request body exceeds Antigravity relay proxy limit')
      err.code = 'RELAY_BODY_TOO_LARGE'
      throw err
    }
    chunks.push(buf)
    if (typeof onChunk === 'function') onChunk()
  }
  return Buffer.concat(chunks, total)
}

function createAbortError() {
  const err = new Error('The operation was aborted')
  err.name = 'AbortError'
  err.code = 'ABORT_ERR'
  return err
}

function isTlsErrorCode(code) {
  if (!code) return false
  return code.startsWith('ERR_TLS_')
    || code.startsWith('CERT_')
    || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
    || code === 'DEPTH_ZERO_SELF_SIGNED_CERT'
    || code === 'SELF_SIGNED_CERT_IN_CHAIN'
    || code === 'HOSTNAME_MISMATCH'
}

function classifyMessagePattern(message) {
  const msg = String(message || '')
  if (!msg) return null
  if (/\bund_err_socket\b|other side closed/i.test(msg)) {
    return { safeReason: 'UND_ERR_SOCKET', retryable: true }
  }
  if (/\bund_err_connect_timeout\b|connect timeout/i.test(msg)) {
    return { safeReason: 'UND_ERR_CONNECT_TIMEOUT', retryable: true }
  }
  if (/\bund_err_headers_timeout\b|headers timeout/i.test(msg)) {
    return { safeReason: 'UND_ERR_HEADERS_TIMEOUT', retryable: true }
  }
  if (/\bund_err_body_timeout\b|body timeout/i.test(msg)) {
    return { safeReason: 'UND_ERR_BODY_TIMEOUT', retryable: true }
  }
  if (/\beconnreset\b|connection reset/i.test(msg)) {
    return { safeReason: 'ECONNRESET', retryable: true }
  }
  if (/\bsocket hang up\b/i.test(msg)) {
    return { safeReason: 'SOCKET_HANG_UP', retryable: true }
  }
  if (/\beconnrefused\b|connection refused/i.test(msg)) {
    return { safeReason: 'ECONNREFUSED', retryable: true }
  }
  if (/\bepipe\b|broken pipe/i.test(msg)) {
    return { safeReason: 'EPIPE', retryable: true }
  }
  if (/\betimedout\b|timed?\s*out/i.test(msg)) {
    return { safeReason: 'ETIMEDOUT', retryable: true }
  }
  if (/\beai_again\b/i.test(msg)) {
    return { safeReason: 'EAI_AGAIN', retryable: true }
  }
  if (/\bpremature close\b/i.test(msg)) {
    return { safeReason: 'ERR_STREAM_PREMATURE_CLOSE', retryable: true }
  }
  if (/\benotfound\b|getaddrinfo enotfound/i.test(msg)) {
    return { safeReason: 'ENOTFOUND', retryable: false }
  }
  return null
}

/**
 * 将任意上游异常归类为严格白名单内的脱敏错误码（绝不拼接任何原始 message / URL / header / key 内容）与可重试标记。
 */
function classifyRelayUpstreamError(error) {
  if (!error) return { safeReason: 'UPSTREAM_REQUEST_FAILED', retryable: false }

  if (error.code === 'RELAY_BODY_TOO_LARGE') {
    return { safeReason: 'BODY_TOO_LARGE', retryable: false }
  }

  if (
    typeof error.safeReason === 'string'
    && SAFE_REASON_ALLOWLIST.has(error.safeReason)
    && typeof error.retryable === 'boolean'
  ) {
    return { safeReason: error.safeReason, retryable: error.retryable }
  }

  const chain = []
  let cursor = error
  for (let depth = 0; cursor && typeof cursor === 'object' && depth < 5; depth += 1) {
    if (chain.includes(cursor)) break
    chain.push(cursor)
    cursor = cursor.cause
  }

  // 1. 优先检查调用链上的显式错误码（由内层真实 socket 根因向外层匹配，确保 fetch failed + cause.code 精准落位）
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const node = chain[i]
    if (node.name === 'AbortError' || node.code === 'ABORT_ERR') {
      return { safeReason: 'ABORTED', retryable: false }
    }
    const rawCode = typeof node.code === 'string' ? node.code.trim().toUpperCase() : ''
    if (!rawCode) continue
    if (NON_RETRYABLE_DNS_CODES.has(rawCode)) {
      return { safeReason: rawCode, retryable: false }
    }
    if (isTlsErrorCode(rawCode)) {
      return { safeReason: 'TLS_ERROR', retryable: false }
    }
    if (RETRYABLE_ERROR_CODES.has(rawCode)) {
      return { safeReason: rawCode, retryable: true }
    }
  }

  // 2. 其次检查具体错误消息模式（先内层 cause 再外层）
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const matched = classifyMessagePattern(chain[i].message)
    if (matched) return matched
  }

  // 3. 兜底识别无具体 cause code 的标准 Web Fetch `fetch failed`
  for (const node of chain) {
    if (/\bfetch failed\b/i.test(String(node.message || ''))) {
      return { safeReason: 'FETCH_FAILED', retryable: true }
    }
  }

  return { safeReason: 'UPSTREAM_REQUEST_FAILED', retryable: false }
}

function buildClaudeRelayErrorPayload(statusCode, {
  safeReason = 'UPSTREAM_REQUEST_FAILED',
  retriedCount = 0,
} = {}) {
  if (statusCode === 504) {
    return {
      error: {
        code: 504,
        status: 'DEADLINE_EXCEEDED',
        type: 'timeout_error',
        message: 'MindCraft Antigravity relay proxy upstream idle timeout',
        details: [],
      },
    }
  }
  const cleanReason = SAFE_REASON_ALLOWLIST.has(safeReason) ? safeReason : 'UPSTREAM_REQUEST_FAILED'
  const cleanRetries = Number.isInteger(retriedCount) && retriedCount >= 0 ? retriedCount : 0
  return {
    error: {
      code: 502,
      status: 'UNAVAILABLE',
      type: 'api_error',
      message: `MindCraft Antigravity relay proxy upstream unavailable (${cleanReason}, retried ${cleanRetries}x)`,
      details: [],
    },
  }
}

function normalizeRetryDelays(retryDelaysMs) {
  if (retryDelaysMs === undefined) return DEFAULT_RELAY_RETRY_DELAYS_MS
  if (!Array.isArray(retryDelaysMs)) return []
  return retryDelaysMs
    .filter(item => Number.isFinite(item))
    .map(item => (item > 0 ? Math.floor(item) : 0))
}

function waitRetryDelay(delayMs, signal) {
  if (signal?.aborted) return Promise.resolve(false)
  if (!Number.isFinite(delayMs) || delayMs <= 0) return Promise.resolve(!signal?.aborted)
  return new Promise(resolve => {
    let timer = null
    const onAbort = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      resolve(false)
    }
    timer = setTimeout(() => {
      timer = null
      signal?.removeEventListener?.('abort', onAbort)
      resolve(!signal?.aborted)
    }, delayMs)
    timer.unref?.()
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

function waitDrainOrClose(res, signal) {
  if (res.writableEnded || res.destroyed || signal?.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const done = () => {
      res.off?.('drain', done)
      res.off?.('close', done)
      res.off?.('error', done)
      signal?.removeEventListener?.('abort', done)
      resolve()
    }
    res.once?.('drain', done)
    res.once?.('close', done)
    res.once?.('error', done)
    signal?.addEventListener?.('abort', done, { once: true })
  })
}

async function discardUpstreamResponse(upstreamRes) {
  if (!upstreamRes) return
  if (upstreamRes.kind === 'node') {
    const raw = upstreamRes.rawResponse
    if (raw) {
      raw.on?.('error', () => {})
      try { raw.resume?.() } catch (_) {}
      try { raw.destroy?.() } catch (_) {}
    }
    return
  }
  const bodyStream = upstreamRes.body
  if (!bodyStream) return
  if (typeof bodyStream.cancel === 'function') {
    try { await bodyStream.cancel() } catch (_) {}
  } else if (typeof bodyStream.destroy === 'function') {
    try { bodyStream.destroy() } catch (_) {}
  } else if (typeof bodyStream.resume === 'function') {
    try { bodyStream.resume() } catch (_) {}
  }
}

function requestViaNodeTransport(targetUrl, {
  method,
  headers,
  body,
  hasBody,
  signal,
  forceNewConnection = false,
  agents = null,
  tlsOptions = null,
} = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError())
      return
    }
    const parsedUrl = new URL(targetUrl)
    const isHttps = parsedUrl.protocol === 'https:'
    const transport = isHttps ? https : http
    const pool = agents || getDefaultUpstreamAgents()
    const agent = forceNewConnection
      ? false
      : (isHttps ? pool.https : pool.http)

    let settled = false
    let upstreamResRef = null

    const upstreamReq = transport.request(parsedUrl, {
      method,
      headers,
      agent,
      ...(isHttps && tlsOptions && typeof tlsOptions === 'object' ? tlsOptions : {}),
    })
    upstreamReq.setNoDelay?.(true)

    const onAbort = () => {
      const abortErr = createAbortError()
      if (upstreamResRef && !upstreamResRef.destroyed) {
        upstreamResRef.destroy(abortErr)
      }
      if (!upstreamReq.destroyed) {
        upstreamReq.destroy(abortErr)
      }
      if (!settled) {
        settled = true
        reject(abortErr)
      }
    }

    const cleanupSignal = () => {
      signal?.removeEventListener?.('abort', onAbort)
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }

    upstreamReq.on('socket', socket => {
      socket.setNoDelay?.(true)
      socket.setTimeout?.(0)
    })

    upstreamReq.on('response', upstreamRes => {
      if (settled) {
        upstreamRes.on('error', () => {})
        upstreamRes.resume()
        upstreamRes.destroy()
        return
      }
      settled = true
      upstreamResRef = upstreamRes
      upstreamRes.once('end', cleanupSignal)
      upstreamRes.once('close', cleanupSignal)
      resolve({
        kind: 'node',
        status: Number(upstreamRes.statusCode) || 0,
        headers: copyNodeResponseHeaders(upstreamRes.headers),
        body: upstreamRes,
        rawResponse: upstreamRes,
      })
    })

    upstreamReq.on('error', err => {
      if (!settled) {
        settled = true
        cleanupSignal()
        reject(err)
      }
    })

    upstreamReq.once('close', () => {
      if (!settled) {
        settled = true
        cleanupSignal()
        const hangup = new Error('socket hang up')
        hangup.code = 'ECONNRESET'
        reject(hangup)
      }
    })

    if (hasBody && body && body.length > 0) {
      upstreamReq.end(body)
    } else {
      upstreamReq.end()
    }
  })
}

async function requestViaCustomFetch(fetchFn, targetUrl, {
  method,
  headers,
  body,
  hasBody,
  signal,
} = {}) {
  const upstreamRes = await fetchFn(targetUrl, {
    method,
    headers,
    ...(hasBody ? { body } : {}),
    redirect: 'manual',
    signal,
  })
  return {
    kind: 'fetch',
    status: Number(upstreamRes?.status) || 0,
    headers: copyFetchResponseHeaders(upstreamRes),
    body: upstreamRes?.body || null,
    rawResponse: upstreamRes,
  }
}

function sendRelayJsonError(res, statusCode, options = {}) {
  if (res.headersSent || res.writableEnded || res.destroyed) return
  const payload = buildClaudeRelayErrorPayload(statusCode, options)
  res.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

async function forwardClaudeRelayRequest(req, res, {
  upstreamUrl,
  getTargetModel = () => '',
  fetchImpl = null,
  idleTimeoutMs = DEFAULT_TURN_IDLE_TIMEOUT_MS,
  retryDelaysMs = DEFAULT_RELAY_RETRY_DELAYS_MS,
  upstreamAgents = null,
  upstreamTlsOptions = null,
  activeControllers = null,
  onRequestMeta = null,
  onRetry = null,
} = {}) {
  if (fetchImpl !== null && fetchImpl !== undefined && typeof fetchImpl !== 'function') {
    throw new Error('Fetch is unavailable')
  }
  const customFetch = typeof fetchImpl === 'function' && fetchImpl !== ORIGINAL_GLOBAL_FETCH
    ? fetchImpl
    : null

  const currentTargetModel = String(getTargetModel?.() || '').trim()
  const resolved = buildClaudeRelayUpstreamUrl(upstreamUrl, req.url, currentTargetModel)
  const method = String(req.method || 'GET').toUpperCase()
  if (typeof onRequestMeta === 'function') {
    try {
      onRequestMeta({
        method,
        incomingPath: resolved.incomingPath,
        targetPath: resolved.targetPath,
        targetModel: currentTargetModel,
        rewritten: resolved.rewritten,
      })
    } catch (_) {}
  }

  const delays = normalizeRetryDelays(retryDelaysMs)
  const hasBody = method !== 'GET' && method !== 'HEAD'
  const abortController = new AbortController()
  activeControllers?.add(abortController)

  let idleTimer = null
  let idleTimedOut = false
  let clientDisconnected = false
  let retriedCount = 0

  const isDownstreamClosed = () => Boolean(
    clientDisconnected
    || req.aborted
    || res.writableEnded
    || res.destroyed
    || req.socket?.destroyed,
  )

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
    if (!res.writableEnded) {
      clientDisconnected = true
      abortController.abort()
    }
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
    const baseHeaders = copyRequestHeaders(req, contentLength)

    let upstreamRes = null
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      if (attempt > 0) {
        retriedCount = attempt
      }
      let attemptFailure = null
      try {
        const candidate = customFetch
          ? await requestViaCustomFetch(customFetch, resolved.targetUrl, {
            method,
            headers: { ...baseHeaders },
            body,
            hasBody,
            signal: abortController.signal,
          })
          : await requestViaNodeTransport(resolved.targetUrl, {
            method,
            headers: { ...baseHeaders },
            body,
            hasBody,
            signal: abortController.signal,
            forceNewConnection: attempt > 0,
            agents: upstreamAgents,
            tlsOptions: upstreamTlsOptions,
          })

        if (RETRYABLE_UPSTREAM_STATUS.has(candidate.status)) {
          await discardUpstreamResponse(candidate)
          const statusErr = new Error('Relay upstream transient HTTP error')
          statusErr.safeReason = `HTTP_${candidate.status}`
          statusErr.retryable = true
          throw statusErr
        }

        upstreamRes = candidate
        break
      } catch (err) {
        attemptFailure = err
      }

      const classified = classifyRelayUpstreamError(attemptFailure)
      const canRetry = !res.headersSent
        && !idleTimedOut
        && !isDownstreamClosed()
        && !abortController.signal.aborted
        && classified.retryable
        && attempt < delays.length

      if (!canRetry) {
        const finalErr = new Error('Relay upstream unavailable')
        finalErr.safeReason = classified.safeReason
        finalErr.retryable = false
        finalErr.retriedCount = retriedCount
        throw finalErr
      }

      const delayMs = delays[attempt]
      if (typeof onRetry === 'function') {
        try {
          onRetry({
            attempt: attempt + 1,
            delayMs,
            reason: classified.safeReason,
            incomingPath: resolved.incomingPath,
            targetPath: resolved.targetPath,
          })
        } catch (_) {}
      }

      const shouldContinue = await waitRetryDelay(delayMs, abortController.signal)
      if (!shouldContinue || res.headersSent || idleTimedOut || isDownstreamClosed()) {
        const interruptedErr = new Error('Relay retry interrupted')
        interruptedErr.safeReason = classified.safeReason
        interruptedErr.retryable = false
        interruptedErr.retriedCount = retriedCount
        throw interruptedErr
      }
    }

    resetIdle()
    res.writeHead(upstreamRes.status, upstreamRes.headers)
    res.flushHeaders?.()
    if (!upstreamRes.body) {
      if (!res.writableEnded) res.end()
      return
    }
    for await (const chunk of upstreamRes.body) {
      resetIdle()
      if (res.writableEnded || res.destroyed || clientDisconnected) break
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (!res.write(buf) && !res.writableEnded && !res.destroyed) {
        await waitDrainOrClose(res, abortController.signal)
      }
    }
    if (!res.writableEnded) res.end()
  } catch (error) {
    if (res.headersSent) {
      if (!res.writableEnded && !res.destroyed) {
        try { res.end() } catch (_) {}
      }
      return
    }
    if (idleTimedOut) {
      sendRelayJsonError(res, 504)
      return
    }
    if (isDownstreamClosed()) {
      return
    }
    const classified = classifyRelayUpstreamError(error)
    const retries = Number.isInteger(error?.retriedCount) ? error.retriedCount : retriedCount
    sendRelayJsonError(res, 502, {
      safeReason: classified.safeReason,
      retriedCount: retries,
    })
  } finally {
    clearIdle()
    activeControllers?.delete(abortController)
    res.off?.('close', abortOnDisconnect)
    req.off?.('aborted', abortOnDisconnect)
  }
}

async function startClaudeRelayProxy({
  upstreamUrl,
  initialTargetModel = '',
  fetchImpl = null,
  idleTimeoutMs = DEFAULT_TURN_IDLE_TIMEOUT_MS,
  keepAliveTimeoutMs = 65000,
  upstreamKeepAliveTimeoutMs = DEFAULT_UPSTREAM_KEEP_ALIVE_TIMEOUT_MS,
  retryDelaysMs = DEFAULT_RELAY_RETRY_DELAYS_MS,
  upstreamTlsOptions = null,
  onRequestMeta = null,
  onRetry = null,
} = {}) {
  const parsed = parseUpstreamBaseUrl(upstreamUrl)
  let targetModel = String(initialTargetModel || '').trim()
  let closed = false
  const sockets = new Set()
  const activeControllers = new Set()
  const upstreamAgents = createUpstreamAgents(upstreamKeepAliveTimeoutMs)

  const server = http.createServer((req, res) => {
    req.socket?.setNoDelay?.(true)
    forwardClaudeRelayRequest(req, res, {
      upstreamUrl: parsed.normalizedUrl,
      getTargetModel: () => targetModel,
      fetchImpl,
      idleTimeoutMs,
      retryDelaysMs,
      upstreamAgents,
      upstreamTlsOptions,
      activeControllers,
      onRequestMeta,
      onRetry,
    }).catch(error => {
      if (res.headersSent) {
        if (!res.writableEnded) {
          try { res.end() } catch (_) {}
        }
        return
      }
      const classified = classifyRelayUpstreamError(error)
      sendRelayJsonError(res, 502, {
        safeReason: classified.safeReason,
        retriedCount: 0,
      })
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
    upstreamAgents.destroy()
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
  DEFAULT_RELAY_RETRY_DELAYS_MS,
  DEFAULT_UPSTREAM_KEEP_ALIVE_TIMEOUT_MS,
  buildClaudeRelayErrorPayload,
  buildClaudeRelayUpstreamUrl,
  classifyRelayUpstreamError,
  forwardClaudeRelayRequest,
  parseUpstreamBaseUrl,
  rewriteClaudeRelayPath,
  startClaudeRelayProxy,
}
