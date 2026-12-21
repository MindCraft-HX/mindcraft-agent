'use strict'

// 编排 HTTP bridge（主进程侧）：CodeX CLI 的 stdio MCP server 子进程 → 主进程编排核心。
//
// 安全边界：仅监听 127.0.0.1、随机端口、随机 token（经 env 注入子进程），
// 请求体上限 1MB。bridge 由 packages/agent/electron/index.js 在共享入口启动一次。
//
// 协议（POST /rpc，JSON body）：
//   { op: '__list_tools', allowWrite }        → CallToolResult 形式的工具目录
//   { op: '__instructions', ctx }             → CallToolResult 形式的 MCP instructions
//   { op: 'call_tool', tool, args, ctx }      → CallToolResult

const http = require('http')
const crypto = require('crypto')

const MAX_BODY_BYTES = 1024 * 1024

function startOrchestratorHttpBridge({ dispatch, describeTools, describeInstructions, log = () => {} } = {}) {
  if (typeof dispatch !== 'function' || typeof describeTools !== 'function') {
    throw new Error('orchestrator bridge requires dispatch and describeTools')
  }
  const token = crypto.randomBytes(24).toString('hex')

  function handleRpc(body, res) {
    Promise.resolve().then(async () => {
      if (body.op === '__list_tools') {
        return { content: [{ type: 'text', text: JSON.stringify(describeTools(body.allowWrite !== false)) }] }
      }
      if (body.op === '__instructions') {
        const text = typeof describeInstructions === 'function'
          ? String(describeInstructions({
              provider: body.ctx?.provider,
              allowWrite: body.ctx?.allowWrite === true,
            }) || '')
          : ''
        return { content: [{ type: 'text', text }] }
      }
      if (body.op === 'call_tool' && body.tool) {
        return await dispatch(body.tool, body.args || {}, body.ctx || {})
      }
      return { content: [{ type: 'text', text: `unknown op: ${body.op}` }], isError: true }
    }).then((result) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(result ?? { content: [], isError: true }))
    }).catch((err) => {
      // 工具内部错误也按 CallToolResult 返回，让模型看到可读的错误文本。
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ content: [{ type: 'text', text: `orchestrator error: ${err?.message || err}` }], isError: true }))
    })
  }

  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/rpc') {
      res.writeHead(404)
      res.end()
      return
    }
    if ((req.headers['x-orchestrator-token'] || '') !== token) {
      res.writeHead(403)
      res.end()
      return
    }
    let body = ''
    let overflow = false
    req.on('data', (chunk) => {
      body += chunk
      if (body.length > MAX_BODY_BYTES) {
        overflow = true
        req.destroy()
      }
    })
    req.on('end', () => {
      if (overflow) return
      let parsed = null
      try { parsed = JSON.parse(body) } catch (_) {}
      if (!parsed || typeof parsed !== 'object') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ content: [{ type: 'text', text: 'invalid json body' }], isError: true }))
        return
      }
      handleRpc(parsed, res)
    })
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      // bridge 是进程内辅助服务，不应单独阻止进程退出（测试里未显式 stop 也不挂起事件循环）。
      server.unref?.()
      const port = server.address().port
      log(`orchestrator bridge listening on 127.0.0.1:${port}`)
      resolve({
        port,
        token,
        stop: () => new Promise((r) => server.close(() => r(true))),
      })
    })
  })
}

module.exports = { startOrchestratorHttpBridge }
