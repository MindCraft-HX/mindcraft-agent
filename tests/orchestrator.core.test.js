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

test('toolSend: create:true 目标不存在时新建会话并派发（beta.29 worker 按需扩张）', async () => {
  const sent = []
  const logs = []
  orchestrator.initOrchestrator({
    listProjectSessions: async () => SESSIONS,
    runProgrammaticQuery: async (p) => { sent.push(p) },
    getRuntimeState: () => null,
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: (e, d) => logs.push([e, d]),
  })
  orchestrator.setSdkLoader(async () => ({ createSdkMcpServer: (opts) => ({ tools: opts.tools }) }))
  const server = await orchestrator.buildOrchestratorMcpServer({
    cwd: 'D:/proj', commander: { provider: 'claude', chatKey: 'claude::cmd-aabbccdd-1111' }, orchestrationDriven: false,
  })
  const sendTool = server.tools.find(t => t.name === 'orchestrate_send')
  const ok = await sendTool.handler({ session: '字库选型清单', prompt: '技术评估任务书…', create: true })
  assert.equal(ok.isError, false)
  assert.equal(sent.length, 1)
  // 全新 chatKey：session-orch- 前缀 + 唯一尾段（渲染端物化对格式无假设）
  assert.match(sent[0].sessionId, /^session-orch-[a-z0-9]{10,}$/)
  // sessionName 透传：transcript 落会话名标签，次日扫描标题可读
  assert.equal(sent[0].sessionName, '字库选型清单')
  assert.equal(sent[0]._orchestration.by, 'claude::cmd-aabbccdd-1111')
  assert.equal(sent[0]._orchestration.target.title, '字库选型清单')
  assert.equal(sent[0]._orchestration.target.cliSessionId, '')
  // 返回体声明 created，且提示后续 status/wait 可跟进
  const payload = JSON.parse(ok.content[0].text)
  assert.equal(payload.created, true)
  assert.equal(payload.target.title, '字库选型清单')
  assert.ok(/orchestrate_wait|orchestrate_status/.test(payload.hint))
  assert.ok(logs.some(([e]) => e === 'claude:orchestrate-send-create'))
})

test('toolSend: create:true 对 codex provider 明确拒绝（暂不支持按需建会话）', async () => {
  const sent = []
  const codexDeps = {
    listProjectSessions: async () => [],
    runProgrammaticQuery: async (p) => { sent.push(p) },
    getRuntimeState: () => null,
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: () => {},
  }
  orchestrator.initOrchestrator(codexDeps)
  orchestrator.registerOrchestratorProvider('codex', codexDeps)
  // codex 指挥会话经 HTTP bridge（dispatchOrchestratorTool）分发，ctx 带 provider；
  // buildOrchestratorMcpServer 是 ClaudeCode 进程内入口，恒为 claude 身份。
  const r = await orchestrator.dispatchOrchestratorTool('orchestrate_send',
    { session: '新worker', prompt: 'x', create: true },
    { provider: 'codex', cwd: 'D:/proj', commander: { provider: 'codex', chatKey: 'codex::cmd-1' }, allowWrite: true })
  assert.equal(r.isError, true)
  assert.ok(/暂不支持编排时创建新会话/.test(r.content[0].text))
  assert.equal(sent.length, 0)
})

test('toolSend: 未传 create 且目标不存在时，错误提示 create 通路（AI 一步重试不再落盘等建）', async () => {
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
  const r = await sendTool.handler({ session: '字库选型清单', prompt: 'x' })
  assert.equal(r.isError, true)
  const payload = JSON.parse(r.content[0].text)
  assert.equal(payload.error, '未找到会话 "字库选型清单"')
  assert.ok(/"create":\s*true/.test(payload.hint))
})
