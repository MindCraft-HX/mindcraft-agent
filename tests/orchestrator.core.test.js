'use strict';

// 会话编排核心（P0）单元测试：目标解析、自指保护、断环工具集、
// wait 双通道（done 事件 + 轮询兜底）。运行时能力全部 mock，
// 不触 Electron / SDK / SQLite。
//
// 契约见 docs/session-orchestration.md。

const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')

const orchestrator = require(path.join(__dirname, '..', 'packages/agent/electron/claude/orchestrator'))
const { matchSession, isSelfReference, chatKeyTailMatches } = orchestrator._internal

const SESSIONS = [
  { chatKey: 'claude::cmd-aabbccdd-1111', title: '矢量字库算法V3指挥', cliSessionId: 'uuid-cmd', filePath: 'a.jsonl', resumeAllowed: true },
  { chatKey: 'claude::cmd-aabbccdd-2222', title: '矢量算法V3优化2', cliSessionId: 'uuid-w2', filePath: 'w2.jsonl', resumeAllowed: true },
  { chatKey: 'claude::cmd-aabbccdd-3333', title: '矢量算法V3优化3', cliSessionId: 'uuid-w3', filePath: 'w3.jsonl', resumeAllowed: true },
  { chatKey: 'claude::cmd-aabbccdd-4444', title: '矢量算法V3优化4', cliSessionId: 'uuid-w4', filePath: 'w4.jsonl', resumeAllowed: false },
]

test('matchSession: title 精确匹配（忽略大小写）', () => {
  const r = matchSession('矢量算法V3优化2', SESSIONS)
  assert.ok(r.session)
  assert.equal(r.session.chatKey, 'claude::cmd-aabbccdd-2222')
})

test('matchSession: title 唯一前缀匹配', () => {
  const r = matchSession('优化4', SESSIONS)
  assert.ok(r.session)
  assert.equal(r.session.chatKey, 'claude::cmd-aabbccdd-4444')
})

test('matchSession: chatKey 尾号匹配（≥6 位）', () => {
  const r = matchSession('dd-3333', SESSIONS)
  assert.ok(r.session)
  assert.equal(r.session.chatKey, 'claude::cmd-aabbccdd-3333')
})

test('matchSession: chatKey 完整匹配', () => {
  const r = matchSession('claude::cmd-aabbccdd-2222', SESSIONS)
  assert.ok(r.session)
  assert.equal(r.session.chatKey, 'claude::cmd-aabbccdd-2222')
})

test('matchSession: cliSessionId 匹配', () => {
  const r = matchSession('uuid-w3', SESSIONS)
  assert.ok(r.session)
  assert.equal(r.session.chatKey, 'claude::cmd-aabbccdd-3333')
})

test('matchSession: 歧义前缀返回错误与候选', () => {
  const r = matchSession('矢量算法', SESSIONS)
  assert.ok(r.error)
  assert.ok(/命中/.test(r.error))
  // "矢量字库算法V3指挥" 不以 "矢量算法" 开头，前缀命中 3 个工作会话
  assert.equal(r.candidates.length, 3)
})

test('matchSession: 过短尾号不匹配', () => {
  assert.ok(chatKeyTailMatches('dd-3333', 'claude::cmd-aabbccdd-3333'))
  assert.equal(chatKeyTailMatches('3333', 'claude::cmd-aabbccdd-3333'), false)
})

test('matchSession: 无命中与空输入', () => {
  assert.ok(matchSession('不存在的会话', SESSIONS).error)
  assert.ok(matchSession('', SESSIONS).error)
})

test('isSelfReference: 指挥会话不可作为目标（同 provider 且同 chatKey）', () => {
  const commander = { provider: 'claude', chatKey: 'claude::cmd-aabbccdd-1111' }
  assert.equal(isSelfReference(commander, { provider: 'claude' }, SESSIONS[0]), true)
  assert.equal(isSelfReference(commander, { provider: 'claude' }, SESSIONS[1]), false)
  // 跨 provider：同名 chatKey 不算自指（chatKey 前缀不同，此为语义演示）
  assert.equal(isSelfReference(commander, { provider: 'codex' }, SESSIONS[0]), false)
  assert.equal(isSelfReference(null, { provider: 'claude' }, SESSIONS[1]), false)
})

test('chatKeyTailMatches: 完整等于也命中', () => {
  assert.equal(chatKeyTailMatches('claude::cmd-aabbccdd-3333', 'claude::cmd-aabbccdd-3333'), true)
})

test('buildOrchestratorMcpServer: 断环——编排驱动的 turn 不含写工具', async () => {
  const toolsSeen = []
  const fakeCreate = (opts) => {
    toolsSeen.push(...opts.tools.map(t => t.name))
    return { fake: 'server', tools: opts.tools }
  }
  const restore = orchestrator._internal
  // 临时替换 SDK loader
  const loader = async () => ({ createSdkMcpServer: fakeCreate })
  orchestrator.setSdkLoader(loader)

  const normal = await orchestrator.buildOrchestratorMcpServer({
    cwd: 'D:/proj', commander: { provider: 'claude', chatKey: 'claude::cmd-aabbccdd-1111' }, orchestrationDriven: false,
  })
  assert.ok(normal)
  assert.ok(toolsSeen.includes('orchestrate_send'))
  assert.ok(toolsSeen.includes('orchestrate_stop'))
  assert.ok(toolsSeen.includes('orchestrate_wait'))

  toolsSeen.length = 0
  const driven = await orchestrator.buildOrchestratorMcpServer({
    cwd: 'D:/proj', commander: { provider: 'claude', chatKey: 'claude::cmd-aabbccdd-2222' }, orchestrationDriven: true,
  })
  assert.ok(driven)
  assert.equal(toolsSeen.includes('orchestrate_send'), false)
  assert.equal(toolsSeen.includes('orchestrate_stop'), false)
  assert.equal(toolsSeen.includes('orchestrate_list_sessions'), true)
  assert.equal(toolsSeen.includes('orchestrate_status'), true)
  void restore
})

test('waitOnce: done 事件解除等待', async () => {
  const chatKey = 'claude::wait-ev'
  orchestrator.initOrchestrator({
    // 轮询兜底：保持 running=true，证明退出靠的是 done 事件
    getRuntimeState: () => ({ running: true, resultReceived: false, runId: 'r1' }),
  })
  const p = orchestrator._internal.waitForChatKeys([chatKey], 5000)
  setTimeout(() => orchestrator.notifyOrchestratorTurnDone({ sessionId: chatKey, reason: 'completed' }), 50)
  const [r] = await p
  assert.equal(r.done, true)
  assert.equal(r.reason, 'completed')
})

test('waitOnce: 轮询兜底在 runtime 消失时解除（AGENT_DONE 不保证触发）', async () => {
  const chatKey = 'claude::wait-crash'
  let alive = true
  orchestrator.initOrchestrator({
    getRuntimeState: () => (alive ? { running: true, resultReceived: false, runId: 'r2' } : null),
  })
  const p = orchestrator._internal.waitForChatKeys([chatKey], 5000)
  setTimeout(() => { alive = false }, 30)
  const [r] = await p
  assert.equal(r.done, true)
})

test('toolSend: 忙碌会话返回 busy 而不是替换运行', async () => {
  const sent = []
  const logs = []
  orchestrator.initOrchestrator({
    listProjectSessions: async () => SESSIONS,
    runProgrammaticQuery: async (p) => { sent.push(p) },
    getRuntimeState: (chatKey) => chatKey === 'claude::cmd-aabbccdd-3333'
      ? { running: true, resultReceived: false, runId: 'busy-run' }
      : null,
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: (e, d) => logs.push([e, d]),
  })
  orchestrator.setSdkLoader(async () => ({ createSdkMcpServer: (opts) => ({ tools: opts.tools }) }))
  const server = await orchestrator.buildOrchestratorMcpServer({
    cwd: 'D:/proj', commander: { provider: 'claude', chatKey: 'claude::cmd-aabbccdd-1111' }, orchestrationDriven: false,
  })
  const sendTool = server.tools.find(t => t.name === 'orchestrate_send')
  const busy = await sendTool.handler({ session: '优化3', prompt: 'x' })
  assert.equal(busy.isError, true)
  assert.ok(/正在运行中/.test(busy.content[0].text))
  assert.equal(sent.length, 0)
})

test('toolSend: 空闲会话成功发送并携带 _orchestration 标记与 runMode', async () => {
  const sent = []
  orchestrator.initOrchestrator({
    listProjectSessions: async () => SESSIONS,
    runProgrammaticQuery: async (p) => { sent.push(p) },
    getRuntimeState: () => null,
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: () => {},
  })
  orchestrator.setSdkLoader(async () => ({ createSdkMcpServer: (opts) => ({ tools: opts.tools }) }))
  const server = await orchestrator.buildOrchestratorMcpServer({
    cwd: 'D:/proj', commander: { provider: 'claude', chatKey: 'claude::cmd-aabbccdd-1111' }, orchestrationDriven: false,
  })
  const sendTool = server.tools.find(t => t.name === 'orchestrate_send')
  const ok = await sendTool.handler({ session: '优化2', prompt: '复跑实验', run_mode: 'ask_before_edits' })
  assert.equal(ok.isError, false)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].sessionId, 'claude::cmd-aabbccdd-2222')
  assert.equal(sent[0].runMode, 'ask_before_edits')
  assert.equal(sent[0]._orchestration.by, 'claude::cmd-aabbccdd-1111')
  // 目标元数据随 _orchestration 下发（渲染端预激活 ORCHESTRATE_ENSURE_SESSION 用）
  assert.equal(sent[0]._orchestration.target.title, '矢量算法V3优化2')
  assert.equal(sent[0]._orchestration.target.cliSessionId, 'uuid-w2')
  assert.equal(typeof sent[0]._orchestration.target.filePath, 'string')
})

test('toolSend: scan 未认领会话先 claim 再发送', async () => {
  const claims = []
  const sent = []
  orchestrator.initOrchestrator({
    listProjectSessions: async () => SESSIONS,
    runProgrammaticQuery: async (p) => { sent.push(p) },
    getRuntimeState: () => null,
    claimSession: async (chatKey, cliSessionId, filePath) => {
      claims.push({ chatKey, cliSessionId, filePath })
      return { ok: true }
    },
    abortSession: () => true,
    log: () => {},
  })
  orchestrator.setSdkLoader(async () => ({ createSdkMcpServer: (opts) => ({ tools: opts.tools }) }))
  const server = await orchestrator.buildOrchestratorMcpServer({
    cwd: 'D:/proj', commander: { provider: 'claude', chatKey: 'claude::cmd-aabbccdd-1111' }, orchestrationDriven: false,
  })
  const sendTool = server.tools.find(t => t.name === 'orchestrate_send')
  const ok = await sendTool.handler({ session: '优化4', prompt: '干活' })
  assert.equal(ok.isError, false)
  assert.equal(claims.length, 1)
  assert.equal(claims[0].cliSessionId, 'uuid-w4')
  assert.equal(sent.length, 1)
})

test('toolSend: 自指被拒绝', async () => {
  orchestrator.initOrchestrator({
    listProjectSessions: async () => SESSIONS,
    runProgrammaticQuery: async () => { throw new Error('should not send') },
    getRuntimeState: () => null,
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: () => {},
  })
  orchestrator.setSdkLoader(async () => ({ createSdkMcpServer: (opts) => ({ tools: opts.tools }) }))
  const server = await orchestrator.buildOrchestratorMcpServer({
    cwd: 'D:/proj', commander: { provider: 'claude', chatKey: 'claude::cmd-aabbccdd-1111' }, orchestrationDriven: false,
  })
  const sendTool = server.tools.find(t => t.name === 'orchestrate_send')
  const r = await sendTool.handler({ session: '矢量字库算法V3指挥', prompt: 'x' })
  assert.equal(r.isError, true)
  assert.ok(/自指/.test(r.content[0].text))
})
