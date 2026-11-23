const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const test = require('node:test')

const {
  buildUpstreamTarget,
  shouldTransformRequest,
  startServerMcpHistoryProxy,
  transformServerMcpHistoryPayload,
} = require('../packages/agent/electron/claude/serverMcpHistoryProxy')

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
}

function close(server) {
  return new Promise(resolve => {
    server.close(() => resolve())
    server.closeAllConnections?.()
  })
}

test('converts only canonical server MCP history blocks without mutating the request', () => {
  const payload = {
    model: 'k3.1-pro',
    thinking: { type: 'adaptive' },
    messages: [
      { role: 'user', content: 'The prose mcp_tool_use stays unchanged.' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Reading the page.' },
          {
            type: 'mcp_tool_use', id: 'call_1', name: 'webReader', server_name: 'web_reader',
            input: { url: 'https://example.com' }, cache_control: { type: 'ephemeral' },
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'mcp_tool_result', tool_use_id: 'call_1', is_error: false,
            content: [{ type: 'text', text: 'Example page' }],
          },
          { type: 'tool_result', tool_use_id: 'ordinary', content: 'unchanged' },
        ],
      },
    ],
  }
  const result = transformServerMcpHistoryPayload(payload)
  assert.equal(result.transformedBlocks, 2)
  assert.equal(payload.messages[1].content[1].type, 'mcp_tool_use')
  assert.equal(result.payload.messages[1].content[1].type, 'text')
  assert.match(result.payload.messages[1].content[1].text, /web_reader\.webReader/)
  assert.match(result.payload.messages[1].content[1].text, /https:\/\/example\.com/)
  assert.deepEqual(result.payload.messages[1].content[1].cache_control, { type: 'ephemeral' })
  assert.equal(result.payload.messages[2].content[0].type, 'text')
  assert.match(result.payload.messages[2].content[0].text, /call_1/)
  assert.match(result.payload.messages[2].content[0].text, /Example page/)
  assert.equal(result.payload.messages[2].content[1], payload.messages[2].content[1])
  assert.equal(result.payload.thinking, payload.thinking)
  assert.equal(transformServerMcpHistoryPayload({ messages: [] }).transformedBlocks, 0)
})

test('converts real assistant-role MCP results without creating invalid tool_result roles', () => {
  const result = transformServerMcpHistoryPayload({
    messages: [{
      role: 'assistant',
      content: [
        { type: 'mcp_tool_use', id: 'srv_1', server_name: '4_5v_mcp', name: 'analyze_image', input: { filePath: 'image.png' } },
        { type: 'mcp_tool_result', tool_use_id: 'srv_1', is_error: false, content: [{ type: 'text', text: 'Analysis' }] },
      ],
    }],
  })
  assert.equal(result.transformedBlocks, 2)
  assert.ok(result.payload.messages[0].content.every(block => block.type === 'text'))
  assert.match(result.payload.messages[0].content[0].text, /4_5v_mcp\.analyze_image/)
  assert.match(result.payload.messages[0].content[1].text, /Analysis/)
})

test('routes only Messages API POST requests through the JSON transformer', () => {
  assert.equal(shouldTransformRequest('POST', '/v1/messages'), true)
  assert.equal(shouldTransformRequest('POST', '/v1/messages/count_tokens?beta=1'), true)
  assert.equal(shouldTransformRequest('POST', '/anthropic/v1/messages'), true)
  assert.equal(shouldTransformRequest('GET', '/v1/messages'), false)
  assert.equal(shouldTransformRequest('POST', '/v1/models'), false)
  assert.equal(
    buildUpstreamTarget('https://example.test/anthropic/', '/v1/messages'),
    'https://example.test/anthropic/v1/messages',
  )
})

test('injects the proxy through highest-priority SDK flag settings, not only process env', () => {
  const source = fs.readFileSync(path.join(__dirname, '../packages/agent/electron/claudeAgent.js'), 'utf8')
  assert.match(source, /settings:\s*\{\s*env:\s*\{\s*ANTHROPIC_BASE_URL:\s*serverMcpHistoryProxyBaseUrl\s*\}\s*\}/)
  assert.match(source, /settingSources:\s*\['user'\]/)
})

test('loopback proxy transforms history, forwards auth, and streams the upstream response', async t => {
  let received
  const upstream = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      received = {
        url: req.url,
        authorization: req.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: {"type":"message_start"}\n\n')
      setTimeout(() => {
        res.end('data: {"type":"message_stop"}\n\n')
      }, 15)
    })
  })
  const upstreamPort = await listen(upstream)
  const proxy = await startServerMcpHistoryProxy({ upstreamUrl: `http://127.0.0.1:${upstreamPort}/anthropic` })
  t.after(async () => {
    await proxy.close()
    await close(upstream)
  })

  const response = await fetch(`${proxy.baseUrl}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer fake-test-token' },
    body: JSON.stringify({
      messages: [
        { role: 'assistant', content: [{ type: 'mcp_tool_use', id: 'call_1', name: 'webReader', server_name: 'web_reader', input: {} }] },
        { role: 'user', content: [{ type: 'mcp_tool_result', tool_use_id: 'call_1', content: 'ok' }] },
      ],
    }),
  })
  const text = await response.text()
  assert.equal(response.status, 200)
  assert.match(text, /message_start/)
  assert.match(text, /message_stop/)
  assert.equal(received.url, '/anthropic/v1/messages')
  assert.equal(received.authorization, 'Bearer fake-test-token')
  assert.equal(received.body.messages[0].content[0].type, 'text')
  assert.match(received.body.messages[0].content[0].text, /web_reader\.webReader/)
  assert.equal(received.body.messages[1].content[0].type, 'text')
  assert.match(received.body.messages[1].content[0].text, /ok/)
})

test('proxy passes non-message requests and non-MCP message bodies through unchanged', async t => {
  const receivedBodies = []
  const upstream = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      receivedBodies.push({ url: req.url, body: Buffer.concat(chunks).toString('utf8') })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
    })
  })
  const upstreamPort = await listen(upstream)
  const proxy = await startServerMcpHistoryProxy({ upstreamUrl: `http://127.0.0.1:${upstreamPort}` })
  t.after(async () => {
    await proxy.close()
    await close(upstream)
  })

  const rawBody = '{ "messages": [ { "role": "user", "content": "mcp_tool_use in prose" } ] }'
  await fetch(`${proxy.baseUrl}/v1/messages`, { method: 'POST', body: rawBody })
  await fetch(`${proxy.baseUrl}/v1/models/test`, { method: 'POST', body: '{"probe":true}' })
  assert.deepEqual(receivedBodies, [
    { url: '/v1/messages', body: rawBody },
    { url: '/v1/models/test', body: '{"probe":true}' },
  ])
})
