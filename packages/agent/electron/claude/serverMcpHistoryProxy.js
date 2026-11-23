'use strict'

// Kimi 的 Anthropic 兼容接口目前不接受服务端 MCP 历史块。Claude Code
// resume 时会在请求中重放这些块，因此在本机回环代理中把它们转换成携带
// 调用输入/结果的历史文本。真实转录中的 mcp_tool_result 位于 assistant
// 消息，若仅改名为 tool_result 会产生非法角色组合。只转换本次 HTTP 请求，
// 不读取或修改官方转录。

const http = require('http')
const crypto = require('crypto')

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

function serializeHistoryValue(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value.map(item => {
      if (item?.type === 'text') return item.text || ''
      if (item?.type === 'image') return '[Image content in server MCP history]'
      return JSON.stringify(item)
    }).join('\n')
  }
  return JSON.stringify(value)
}

function transformContentBlock(block) {
  if (block?.type === 'mcp_tool_use') {
    const toolName = [block.server_name, block.name].filter(Boolean).join('.')
    return {
      type: 'text',
      text: `[Prior server-side MCP tool call: ${toolName}; id: ${block.id}]\n${serializeHistoryValue(block.input)}`,
      ...(block.cache_control ? { cache_control: block.cache_control } : {}),
    }
  }
  if (block?.type === 'mcp_tool_result') {
    return {
      type: 'text',
      text: `[Prior server-side MCP tool result; tool_use_id: ${block.tool_use_id}; is_error: ${block.is_error === true}]\n${serializeHistoryValue(block.content)}`,
      ...(block.cache_control ? { cache_control: block.cache_control } : {}),
    }
  }
  return block
}

function transformServerMcpHistoryPayload(payload) {
  if (!Array.isArray(payload?.messages)) return { payload, transformedBlocks: 0 }
  let transformedBlocks = 0
  let messagesChanged = false
  const messages = payload.messages.map(message => {
    if (!Array.isArray(message?.content)) return message
    let contentChanged = false
    const content = message.content.map(block => {
      if (block?.type !== 'mcp_tool_use' && block?.type !== 'mcp_tool_result') return block
      transformedBlocks += 1
      contentChanged = true
      return transformContentBlock(block)
    })
    if (!contentChanged) return message
    messagesChanged = true
    return { ...message, content }
  })
  if (!messagesChanged) return { payload, transformedBlocks: 0 }
  return { payload: { ...payload, messages }, transformedBlocks }
}

function normalizeUpstreamUrl(upstreamUrl) {
  return String(upstreamUrl || '').trim().replace(/\/+$/, '')
}

function buildUpstreamTarget(upstreamUrl, requestUrl) {
  const upstream = normalizeUpstreamUrl(upstreamUrl)
  if (!upstream) throw new Error('Server MCP history proxy requires an upstream URL')
  const suffix = String(requestUrl || '/')
  return `${upstream}${suffix.startsWith('/') ? suffix : `/${suffix}`}`
}

function shouldTransformRequest(method, requestUrl) {
  if (String(method || '').toUpperCase() !== 'POST') return false
  const pathname = String(requestUrl || '').split('?')[0]
  return /\/(?:v1\/)?messages(?:\/count_tokens)?$/.test(pathname)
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

async function readRequestBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  return Buffer.concat(chunks)
}

async function forwardRequest(req, res, { upstreamUrl, fetchImpl = globalThis.fetch }) {
  if (typeof fetchImpl !== 'function') throw new Error('Fetch is unavailable')
  const transform = shouldTransformRequest(req.method, req.url)
  let body
  let contentLength
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (transform) {
      const rawBody = await readRequestBody(req)
      body = rawBody
      // 正常请求不做 JSON parse/stringify，避免给大型会话增加无谓开销。
      if (rawBody.includes(Buffer.from('mcp_tool_'))) {
        const parsed = JSON.parse(rawBody.toString('utf8'))
        const converted = transformServerMcpHistoryPayload(parsed)
        if (converted.transformedBlocks > 0) body = Buffer.from(JSON.stringify(converted.payload), 'utf8')
      }
      contentLength = body.length
    } else {
      body = req
    }
  }

  const abortController = new AbortController()
  const abort = () => {
    if (!res.writableEnded) abortController.abort()
  }
  res.once('close', abort)
  try {
    const upstreamRes = await fetchImpl(buildUpstreamTarget(upstreamUrl, req.url), {
      method: req.method,
      headers: copyRequestHeaders(req, contentLength),
      body,
      redirect: 'manual',
      signal: abortController.signal,
      ...(body && !Buffer.isBuffer(body) ? { duplex: 'half' } : {}),
    })
    res.writeHead(upstreamRes.status, copyResponseHeaders(upstreamRes))
    if (!upstreamRes.body) {
      res.end()
      return
    }
    for await (const chunk of upstreamRes.body) res.write(Buffer.from(chunk))
    res.end()
  } finally {
    res.off('close', abort)
  }
}

async function startServerMcpHistoryProxy({ upstreamUrl, fetchImpl = globalThis.fetch } = {}) {
  const upstream = normalizeUpstreamUrl(upstreamUrl)
  if (!upstream) throw new Error('Server MCP history proxy requires an upstream URL')
  const server = http.createServer((req, res) => {
    forwardRequest(req, res, { upstreamUrl: upstream, fetchImpl }).catch(() => {
      if (res.headersSent) {
        if (!res.writableEnded) res.end()
        return
      }
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({
        type: 'error',
        error: { type: 'api_error', message: 'MindCraft compatibility proxy request failed' },
      }))
    })
  })
  await new Promise((resolve, reject) => {
    const onError = err => reject(err)
    server.once('error', onError)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', onError)
      resolve()
    })
  })
  const port = server.address().port
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise(resolve => {
      server.close(() => resolve())
      server.closeAllConnections?.()
    }),
  }
}

const proxyEntries = new Map()

async function ensureServerMcpHistoryProxy(upstreamUrl) {
  const upstream = normalizeUpstreamUrl(upstreamUrl)
  if (!upstream) throw new Error('Server MCP history proxy requires an upstream URL')
  const key = crypto.createHash('sha256').update(upstream).digest('hex')
  let entry = proxyEntries.get(key)
  if (!entry) {
    entry = {
      upstream,
      promise: startServerMcpHistoryProxy({ upstreamUrl: upstream }),
    }
    proxyEntries.set(key, entry)
    entry.promise.catch(() => {
      if (proxyEntries.get(key) === entry) proxyEntries.delete(key)
    })
  }
  const server = await entry.promise
  return { port: server.port, baseUrl: server.baseUrl }
}

async function shutdownServerMcpHistoryProxies() {
  const entries = [...proxyEntries.values()]
  proxyEntries.clear()
  await Promise.allSettled(entries.map(async entry => {
    const server = await entry.promise
    await server.close()
  }))
}

process.on('exit', () => {
  for (const entry of proxyEntries.values()) {
    entry.promise.then(server => { void server.close() }).catch(() => {})
  }
})

module.exports = {
  buildUpstreamTarget,
  ensureServerMcpHistoryProxy,
  forwardRequest,
  shouldTransformRequest,
  shutdownServerMcpHistoryProxies,
  startServerMcpHistoryProxy,
  transformContentBlock,
  transformServerMcpHistoryPayload,
}
