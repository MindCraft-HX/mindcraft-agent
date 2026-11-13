'use strict';

// 会话编排 P1 单元测试：指挥控制台面板（快照/分派/停止）+ HTTP bridge。
// 面板入口 dispatchOrchestratorPanel* 必须复用 orchestrate_send / orchestrate_stop
// 全链路（busy 互斥、scan 认领、_orchestration 元数据），不允许旁路。
// bridge 安全契约：127.0.0.1 随机端口 + 随机 token 鉴权 + 1MB 体积上限。
//
// 契约见 docs/session-orchestration.md。

const assert = require('node:assert/strict')
const http = require('node:http')
const path = require('node:path')
const test = require('node:test')

const orchestrator = require(path.join(__dirname, '..', 'packages/agent/electron/claude/orchestrator'))
const { startOrchestratorHttpBridge } = require(path.join(__dirname, '..', 'packages/agent/electron/orchestratorBridge/httpServer'))

const CLAUDE_SESSIONS = [
  { chatKey: 'claude::cmd-aabbccdd-1111', title: '指挥', cliSessionId: 'uuid-c', filePath: 'c.jsonl', resumeAllowed: true, updatedAt: 200 },
  { chatKey: 'claude::cmd-aabbccdd-2222', title: '优化2', cliSessionId: 'uuid-2', filePath: 'w2.jsonl', resumeAllowed: true, updatedAt: 100 },
]
const CODEX_SESSIONS = [
  { chatKey: 'codex::scan-abc123', title: 'Codex实验', cliSessionId: 'cx-1', filePath: 'cx.jsonl', resumeAllowed: false, updatedAt: 300 },
]

function registerFixtureDeps({ runningKeys = [] } = {}) {
  orchestrator.registerOrchestratorProvider('claude', {
    listProjectSessions: async () => CLAUDE_SESSIONS,
    runProgrammaticQuery: async (p) => { fixtureState.sent.push(p) },
    getRuntimeState: (k) => (runningKeys.includes(k) ? { running: true, resultReceived: false, runId: 'r' } : null),
    claimSession: async (chatKey, cliSessionId, filePath) => {
      fixtureState.claims.push({ chatKey, cliSessionId, filePath })
      return { ok: true }
    },
    abortSession: (k) => { fixtureState.aborted.push(k); return true },
    log: () => {},
  })
  orchestrator.registerOrchestratorProvider('codex', {
    listProjectSessions: async () => CODEX_SESSIONS,
    runProgrammaticQuery: async (p) => { fixtureState.sent.push(p) },
    getRuntimeState: (k) => (runningKeys.includes(k) ? { running: true, resultReceived: false, runId: 'r2' } : null),
    claimSession: async (chatKey, cliSessionId, filePath) => {
      fixtureState.claims.push({ chatKey, cliSessionId, filePath })
      return { ok: true }
    },
    abortSession: (k) => { fixtureState.aborted.push(k); return true },
    log: () => {},
  })
}

const fixtureState = { sent: [], claims: [], aborted: [] }

test('panel snapshot: 双 provider 轻量字段 + running 合并 + 按更新时间排序', async () => {
  registerFixtureDeps({ runningKeys: ['codex::scan-abc123'] })
  const rows = await orchestrator.getOrchestratorPanelSnapshot('D:/proj')
  assert.equal(rows.length, 3)
  // 轻量字段白名单：不允许携带 messages 等重负载
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      assert.ok(
        ['provider', 'title', 'chatKey', 'chatKeyTail', 'running', 'resumeAllowed', 'updatedAt', 'fileSizeBytes'].includes(key),
        `snapshot row 含非白名单字段: ${key}`
      )
    }
  }
  const codexRow = rows.find(r => r.provider === 'codex')
  assert.equal(codexRow.running, true)
  assert.equal(codexRow.resumeAllowed, false)
  const claudeIdle = rows.find(r => r.chatKey === 'claude::cmd-aabbccdd-2222')
  assert.equal(claudeIdle.running, false)
  // updatedAt 降序
  assert.ok(rows[0].updatedAt >= rows[1].updatedAt && rows[1].updatedAt >= rows[2].updatedAt)
})

test('panel snapshot: 未注册的 provider 被跳过且不抛错', async () => {
  // 只注册 claude（codex 覆盖为坏实现会抛错——改为临时不注册不可行，Map 已注册），
  // 此处验证 listProjectSessions 抛错时另一 provider 仍完整返回。
  orchestrator.registerOrchestratorProvider('codex', {
    listProjectSessions: async () => { throw new Error('codex scan down') },
    getRuntimeState: () => null,
    log: () => {},
  })
  const rows = await orchestrator.getOrchestratorPanelSnapshot('D:/proj')
  assert.equal(rows.filter(r => r.provider === 'claude').length, 2)
  assert.equal(rows.filter(r => r.provider === 'codex').length, 0)
  // 恢复双 provider fixture
  registerFixtureDeps()
})

test('panel send: 走 orchestrate_send 全链路，commander=ui/console 永不自指', async () => {
  fixtureState.sent.length = 0
  fixtureState.claims.length = 0
  registerFixtureDeps()
  // 目标 chatKey 与 commander.chatKey 相同也不该被拦（provider 'ui' 不匹配）
  const res = await orchestrator.dispatchOrchestratorPanelSend({
    cwd: 'D:/proj',
    session: 'claude::cmd-aabbccdd-1111',
    prompt: '从面板下发',
    provider: 'claude',
    runMode: 'edit_automatically',
  })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  assert.equal(fixtureState.sent.length, 1)
  const payload = fixtureState.sent[0]
  assert.equal(payload.sessionId, 'claude::cmd-aabbccdd-1111')
  assert.equal(payload.runMode, 'edit_automatically')
  assert.equal(payload._orchestration.by, 'console')
  assert.equal(payload._orchestration.target.title, '指挥')
})

test('panel send: codex 目标不携带 runMode（exec 单向模式无 runMode 语义）', async () => {
  fixtureState.sent.length = 0
  registerFixtureDeps()
  const res = await orchestrator.dispatchOrchestratorPanelSend({
    cwd: 'D:/proj',
    session: 'Codex实验',
    prompt: '跑一轮',
    provider: 'codex',
    runMode: 'edit_automatically',
  })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  assert.equal(fixtureState.sent.length, 1)
  assert.equal('runMode' in fixtureState.sent[0], false)
  // scan 未认领的 codex 会话先 claim
  assert.equal(fixtureState.claims.filter(c => c.chatKey === 'codex::scan-abc123').length, 1)
})

test('panel send: busy 会话被拒（复用互斥，不排队不替换）', async () => {
  fixtureState.sent.length = 0
  registerFixtureDeps({ runningKeys: ['claude::cmd-aabbccdd-2222'] })
  const res = await orchestrator.dispatchOrchestratorPanelSend({
    cwd: 'D:/proj',
    session: '优化2',
    prompt: '再来一次',
    provider: 'claude',
  })
  assert.equal(res.isError, true)
  assert.ok(/正在运行中/.test(res.content[0].text))
  assert.equal(fixtureState.sent.length, 0)
})

test('panel stop: 复用 orchestrate_stop，正确路由到目标 provider', async () => {
  fixtureState.aborted.length = 0
  registerFixtureDeps({ runningKeys: ['codex::scan-abc123'] })
  const res = await orchestrator.dispatchOrchestratorPanelStop({
    cwd: 'D:/proj',
    session: 'codex::scan-abc123',
    provider: 'codex',
  })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.stopped, true)
  assert.deepEqual(fixtureState.aborted, ['codex::scan-abc123'])
})

// —— HTTP bridge（CodeX stdio MCP server → 主进程编排核心）——

function rpcCall(port, token, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body)
    const req = http.request({
      host: '127.0.0.1', port, path: '/rpc', method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(data),
        'x-orchestrator-token': token,
      },
    }, (res) => {
      let buf = ''
      res.on('data', c => { buf += c })
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(buf) }) }
        catch (e) { resolve({ status: res.statusCode, body: buf }) }
      })
    })
    req.on('error', reject)
    req.end(data)
  })
}

test('bridge: token 鉴权 + __list_tools 按 allowWrite 过滤 + call_tool 转发', async () => {
  registerFixtureDeps()
  const bridge = await startOrchestratorHttpBridge({
    describeTools: (allowWrite) => orchestrator.describeOrchestratorTools(allowWrite),
    dispatch: (tool, args, ctx) => orchestrator.dispatchOrchestratorTool(tool, args, ctx),
    log: () => {},
  })
  try {
    // 错 token → 403
    const bad = await rpcCall(bridge.port, 'wrong-token', { op: '__list_tools' })
    assert.equal(bad.status, 403)

    // allowWrite=false → 只读工具
    const ro = await rpcCall(bridge.port, bridge.token, { op: '__list_tools', allowWrite: false })
    const roTools = JSON.parse(ro.body.content[0].text)
    assert.ok(roTools.every(t => !t.name.includes('send') && !t.name.includes('stop')))

    // allowWrite=true → 全量
    const rw = await rpcCall(bridge.port, bridge.token, { op: '__list_tools', allowWrite: true })
    const rwTools = JSON.parse(rw.body.content[0].text)
    assert.equal(rwTools.length, 5)

    // call_tool：ctx.allowWrite=false 时写工具被拒（断环）
    fixtureState.sent.length = 0
    const blocked = await rpcCall(bridge.port, bridge.token, {
      op: 'call_tool',
      tool: 'orchestrate_send',
      args: { session: '优化2', prompt: 'x' },
      ctx: { provider: 'claude', cwd: 'D:/proj', commander: null, allowWrite: false },
    })
    assert.equal(blocked.body.isError, true)
    assert.ok(/被禁用/.test(blocked.body.content[0].text))
    assert.equal(fixtureState.sent.length, 0)

    // call_tool：正常转发（claude provider 经 ctx 指定）
    const ok = await rpcCall(bridge.port, bridge.token, {
      op: 'call_tool',
      tool: 'orchestrate_status',
      args: {},
      ctx: { provider: 'claude', cwd: 'D:/proj', commander: null },
    })
    assert.equal(ok.body.isError, false)

    // 未知 op
    const unknown = await rpcCall(bridge.port, bridge.token, { op: 'nope' })
    assert.equal(unknown.body.isError, true)
    assert.ok(/unknown op/.test(unknown.body.content[0].text))
  } finally {
    await bridge.stop()
  }
})

test('bridge: 非 JSON body 与非法方法返回错误而不崩溃', async () => {
  const bridge = await startOrchestratorHttpBridge({
    describeTools: () => [],
    dispatch: async () => ({ content: [], isError: true }),
    log: () => {},
  })
  try {
    const invalid = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port: bridge.port, path: '/rpc', method: 'POST',
        headers: { 'content-type': 'application/json', 'x-orchestrator-token': bridge.token },
      }, (res) => {
        let buf = ''
        res.on('data', c => { buf += c })
        res.on('end', () => resolve({ status: res.statusCode, body: buf }))
      })
      req.on('error', reject)
      req.end('not-json{')
    })
    assert.equal(invalid.status, 200)
    assert.ok(invalid.body.includes('invalid json body'))

    // 非 POST /rpc → 404
    const nf = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: bridge.port, path: '/other', method: 'GET' }, (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode))
      })
      req.on('error', reject)
      req.end()
    })
    assert.equal(nf, 404)
  } finally {
    await bridge.stop()
  }
})
