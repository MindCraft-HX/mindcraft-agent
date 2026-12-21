#!/usr/bin/env node
'use strict'

// 编排 stdio MCP server（CodeX CLI 侧触发面）。
//
// 由 codex CLI 按 mcp_servers 配置 spawn（每个 turn 一个进程），生命周期与
// codex 子进程一致。工具目录与调用全部经 HTTP bridge 转发到主进程编排核心
// （orchestrator.js 的 describeOrchestratorTools / dispatchOrchestratorTool），
// 本文件不包含任何工具逻辑。
//
// 环境（由 cliTransport 按 threadOptions.extraEnv 注入）：
//   ORCH_BRIDGE_PORT  主进程 bridge 端口
//   ORCH_BRIDGE_TOKEN 鉴权 token
//   ORCH_CTX          JSON：{ provider, cwd, commander: { provider, chatKey }, allowWrite }
//
// MCP 协议：JSON-RPC 2.0 over line-delimited JSON（stdio），
// 支持 initialize / notifications/initialized / tools/list / tools/call。
// 兼容协议版本 2024-11-05 / 2025-03-26 / 2025-06-18（原样回显客户端请求的版本）。

const http = require('http')
const readline = require('readline')

const PORT = Number(process.env.ORCH_BRIDGE_PORT || 0)
const TOKEN = process.env.ORCH_BRIDGE_TOKEN || ''
let CTX = { allowWrite: false }
try {
  const parsed = JSON.parse(process.env.ORCH_CTX || '{}')
  CTX = { ...parsed, allowWrite: parsed?.allowWrite === true }
} catch (_) { CTX = { allowWrite: false } }

if (!PORT || !TOKEN) {
  // bridge 信息缺失：保持协议可用但工具为空（codex 侧不会因此崩溃）。
  process.stderr.write('[mindcraft-orchestrator] missing ORCH_BRIDGE_PORT/ORCH_BRIDGE_TOKEN env\n')
}

function bridgeCall(payload) {
  return new Promise((resolve) => {
    if (!PORT || !TOKEN) {
      resolve({ content: [{ type: 'text', text: 'orchestrator bridge not configured' }], isError: true })
      return
    }
    const body = JSON.stringify(payload)
    const req = http.request({
      host: '127.0.0.1',
      port: PORT,
      path: '/rpc',
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        'x-orchestrator-token': TOKEN,
      },
      timeout: 60 * 60 * 1000,
    }, (res) => {
      let data = ''
      res.on('data', (c) => { data += c })
      res.on('end', () => {
        try { resolve(JSON.parse(data)) } catch (_) {
          resolve({ content: [{ type: 'text', text: `bridge invalid response: ${data.slice(0, 200)}` }], isError: true })
        }
      })
    })
    req.on('error', (err) => {
      resolve({ content: [{ type: 'text', text: `bridge error: ${err?.message || err}` }], isError: true })
    })
    req.on('timeout', () => {
      req.destroy()
      resolve({ content: [{ type: 'text', text: 'bridge timeout' }], isError: true })
    })
    req.end(body)
  })
}

const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18'])
let negotiatedProtocol = '2024-11-05'
let toolsCache = null
let instructionsCache = null

function fallbackInstructions(allowWrite) {
  if (!allowWrite) {
    return 'MindCraft 会话编排（只读断环模式）：当前轮次由上级指挥会话编排驱动，仅开放 orchestrate_list_sessions 与 orchestrate_status 只读状态查询，写操作工具已禁用。请直接完成本会话任务，不要递归派发其他 MindCraft 会话。'
  }
  return 'MindCraft 宿主会话编排工具（mindcraft-orchestrator）：在 MindCraft-Agent 桌面宿主中驱动同项目或跨项目的其他会话并行执行任务，目标会话在宿主侧栏与面板实时展示执行过程。\n' +
    '- 语义区分（重要）：用户提到“开新会话 / 多开几个会话 / 开子会话并行处理 / 派发给其他会话”时，指通过本 MCP 编排 MindCraft 宿主会话（先 orchestrate_list_sessions，再用 orchestrate_send 派发或传 create:true 按指定名称新建会话），而不是调用 CLI 内置子智能体（如 invoke_subagent / spawn_agent / Task），除非用户明确要求使用内置 subagent。\n' +
    '- 推荐工作流：orchestrate_send 默认 wait:false 异步返回、notify:true 在子会话完成后自动合并汇报回推到本指挥会话；create:true 新建会话的 session 名称作为用户级标题锁定；随时可用 orchestrate_status、orchestrate_stop、orchestrate_rename_session、orchestrate_delete_session 管理会话。'
}

async function resolveInstructions() {
  if (instructionsCache !== null) return instructionsCache
  if (PORT && TOKEN) {
    const res = await bridgeCall({ op: '__instructions', ctx: CTX })
    const remote = !res?.isError ? String(res?.content?.[0]?.text || '').trim() : ''
    if (remote) {
      instructionsCache = remote
      return instructionsCache
    }
  }
  instructionsCache = fallbackInstructions(CTX.allowWrite === true)
  return instructionsCache
}

async function listTools() {
  if (toolsCache) return toolsCache
  const res = await bridgeCall({ op: '__list_tools', allowWrite: CTX.allowWrite === true })
  try {
    const parsed = JSON.parse(res?.content?.[0]?.text || '[]')
    toolsCache = Array.isArray(parsed) ? parsed : []
  } catch (_) {
    toolsCache = []
  }
  return toolsCache
}

const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n')

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', async (line) => {
  const text = line.trim()
  if (!text) return
  let msg = null
  try { msg = JSON.parse(text) } catch (_) { return }
  if (!msg || typeof msg !== 'object') return

  if (msg.method === 'initialize') {
    const requested = String(msg.params?.protocolVersion || '')
    if (SUPPORTED_PROTOCOL_VERSIONS.has(requested)) negotiatedProtocol = requested
    const instructions = await resolveInstructions()
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: negotiatedProtocol,
        capabilities: { tools: {} },
        serverInfo: { name: 'mindcraft-orchestrator', version: '1.3.3' },
        instructions,
      },
    })
    return
  }
  if (msg.method === 'notifications/initialized' || msg.method === 'initialized') return
  if (msg.id === undefined || msg.id === null) return // 其余通知忽略

  if (msg.method === 'tools/list') {
    const tools = await listTools()
    send({ jsonrpc: '2.0', id: msg.id, result: { tools } })
    return
  }
  if (msg.method === 'tools/call') {
    const name = String(msg.params?.name || '')
    const args = msg.params?.arguments || {}
    const result = await bridgeCall({ op: 'call_tool', tool: name, args, ctx: CTX })
    send({ jsonrpc: '2.0', id: msg.id, result: { content: result?.content || [], ...(result?.isError ? { isError: true } : {}) } })
    return
  }
  if (msg.method === 'ping') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} })
    return
  }
  send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } })
})

// stdin 关闭即退出（codex 子进程结束时会关闭管道）。
rl.on('close', () => { setImmediate(() => process.exit(0)) })
