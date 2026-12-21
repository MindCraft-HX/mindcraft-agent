'use strict';

// 会话编排核心（P0）单元测试：目标解析、自指保护、断环工具集、
// wait 双通道（done 事件 + 轮询兜底）。运行时能力全部 mock，
// 不触 Electron / SDK / SQLite。
//
// 契约见 docs/session-orchestration.md。

const assert = require('node:assert/strict')
const path = require('node:path')
const { test, beforeEach } = require('node:test')

const orchestrator = require(path.join(__dirname, '..', 'packages/agent/electron/claude/orchestrator'))
const { matchSession, isSelfReference, chatKeyTailMatches } = orchestrator._internal

const SESSIONS = [
  { chatKey: 'claude::cmd-aabbccdd-1111', title: '矢量字库算法V3指挥', cliSessionId: 'uuid-cmd', filePath: 'a.jsonl', resumeAllowed: true },
  { chatKey: 'claude::cmd-aabbccdd-2222', title: '矢量算法V3优化2', cliSessionId: 'uuid-w2', filePath: 'w2.jsonl', resumeAllowed: true },
  { chatKey: 'claude::cmd-aabbccdd-3333', title: '矢量算法V3优化3', cliSessionId: 'uuid-w3', filePath: 'w3.jsonl', resumeAllowed: true },
  { chatKey: 'claude::cmd-aabbccdd-4444', title: '矢量算法V3优化4', cliSessionId: 'uuid-w4', filePath: 'w4.jsonl', resumeAllowed: false },
]

// 登记表是模块级状态（beta.30 跨项目编排活动表），用例间显式清空防泄漏
beforeEach(() => {
  orchestrator._internal.clearOrchestratedTargetsForTest()
  orchestrator._internal.clearPendingReportsForTest()
  orchestrator._internal.clearDispatchQueuesForTest()
})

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
  assert.equal(toolsSeen.includes('orchestrate_wait'), false, 'orchestrate_wait 工具必须从模型工具面移除')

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

test('工具目录不再暴露 orchestrate_wait，调用被拒绝，其余编排工具保留', async () => {
  const specs = orchestrator._internal.buildToolSpecs()
  const names = specs.map(t => t.name)
  assert.equal(names.includes('orchestrate_wait'), false, 'buildToolSpecs 不应再含 orchestrate_wait')
  for (const expected of [
    'orchestrate_list_sessions',
    'orchestrate_status',
    'orchestrate_send',
    'orchestrate_stop',
    'orchestrate_rename_session',
    'orchestrate_delete_session',
  ]) {
    assert.ok(names.includes(expected), `缺少编排工具 ${expected}`)
  }
  // 写权限过滤后的对外目录（stdio MCP tools/list 同源）也不得包含 wait
  for (const allowWrite of [true, false]) {
    const described = orchestrator.describeOrchestratorTools(allowWrite).map(t => t.name)
    assert.equal(described.includes('orchestrate_wait'), false, `allowWrite=${allowWrite} 工具目录不应含 wait`)
  }
  // 直接调用已移除工具：按未知工具拒绝（stdin/bridge 分发同一入口）
  const rejected = await orchestrator.dispatchOrchestratorTool('orchestrate_wait', {
    sessions: ['Claude Code 会话 A'],
  }, { cwd: 'D:/proj', provider: 'claude', commander: null })
  assert.equal(rejected.isError, true)
  assert.match(rejected.content[0].text, /未知编排工具 "orchestrate_wait"/)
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
  // 返回体声明 created，且提示后续可用 status 查询 / 完成自动推送（不得再提示 wait 工具）
  const payload = JSON.parse(ok.content[0].text)
  assert.equal(payload.created, true)
  assert.equal(payload.target.title, '字库选型清单')
  assert.match(payload.hint, /orchestrate_status/)
  assert.doesNotMatch(payload.hint, /orchestrate_wait/)
  assert.ok(logs.some(([e]) => e === 'claude:orchestrate-send-create'))
})

test('toolSend: create:true 对 codex provider 同样新建会话并派发（session-orch-cdx- 前缀，不带 runMode）', async () => {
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
    { session: '新worker', prompt: '评估一下', create: true },
    { provider: 'codex', cwd: 'D:/proj', commander: { provider: 'codex', chatKey: 'codex::cmd-1' }, allowWrite: true })
  assert.equal(r.isError, false)
  assert.equal(sent.length, 1)
  // codex 专属前缀（日志/取证区分 provider；功能上无格式约束）
  assert.match(sent[0].sessionId, /^session-orch-cdx-[a-z0-9]{10,}$/)
  assert.equal(sent[0].sessionName, '新worker')
  assert.equal(sent[0]._orchestration.by, 'codex::cmd-1')
  assert.equal(sent[0]._orchestration.target.title, '新worker')
  // runMode 是 claude 专属语义（codex exec 单向模式无 run_mode），不透传
  assert.equal('runMode' in sent[0], false)
  const payload = JSON.parse(r.content[0].text)
  assert.equal(payload.created, true)
  assert.equal(payload.provider, 'codex')
})

test('toolSend: 未传 create 且目标不存在（无近似会话）时自动新建并派发（beta.31 兜底：模型不传 create 不再卡死）', async () => {
  // beta.30 实测（gaotongfont-web 指挥会话七连败取证）：模型拿到 hint 也不传
  // create，重试只换 provider/wait/timeout 排列组合，最后幻觉"schema 过滤"
  // 放弃。兜底：完全无匹配 = 显然要新建 → 服务端自动走 create 路径并标注
  // autoCreated；不能再回到"报错等模型传参"的旧路。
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
  const r = await sendTool.handler({ session: '字库选型清单', prompt: 'x' })
  assert.equal(r.isError, false)
  const payload = JSON.parse(r.content[0].text)
  assert.equal(payload.sent, true)
  assert.equal(payload.created, true)
  assert.equal(payload.autoCreated, true)
  assert.ok(payload.note.includes('未找到会话'))
  // 走的还是 create 链路：全新 chatKey + sessionName 标签
  assert.ok(sent[0].sessionId.startsWith('session-orch-'))
  assert.equal(sent[0].sessionName, '字库选型清单')
  assert.ok(logs.some(([e, d]) => e === 'claude:orchestrate-send-create' && d && d.autoCreated === true))
})

test('toolSend: 多命中歧义（candidates 非空）时不自动新建，仍报错列候选（防打错标题静默建会话）', async () => {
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
  // SESSIONS 里有多个标题含"优化"的会话 → 包含匹配多命中
  const r = await sendTool.handler({ session: '优化', prompt: 'x' })
  assert.equal(r.isError, true)
  const payload = JSON.parse(r.content[0].text)
  assert.ok(Array.isArray(payload.candidates) && payload.candidates.length > 1)
  assert.ok(!payload.created)
})

test('launchQueryWithStartupWindow: 启动窗口三态（pending→成功 / 秒级 resolve→成功 / reject→上报；后台失败落日志）', async () => {
  // beta.31 wait:false 语义修复的单元覆盖：gt-font-factory 实测派发全量
  // "timed out awaiting tools/call after 300s"——runProgrammaticQuery 等整轮
  // turn，codex CLI 300s 硬超时先炸。窗口函数必须：pending 视为派发成功、
  // 启动期 reject 上报错误、窗口后 reject 落 async-error 日志。
  const logs = []
  const rt = {
    // 长任务（远超窗口，但最终会 settle——避免 node:test 悬空 promise 告警）
    runProgrammaticQuery: () => new Promise((resolve) => setTimeout(resolve, 400)),
    log: (e, d) => logs.push([e, d]),
  }
  const pending = await orchestrator._internal.launchQueryWithStartupWindow(rt, 'codex', { sessionId: 'k1' }, 20)
  assert.equal(pending, null, 'pending（窗口超时）= 派发成功，不等整轮')

  const fast = await orchestrator._internal.launchQueryWithStartupWindow({ runProgrammaticQuery: async () => 'done' }, 'codex', {}, 20)
  assert.equal(fast, null, '秒级完成同样算派发成功')

  const fail = await orchestrator._internal.launchQueryWithStartupWindow(
    { runProgrammaticQuery: async () => { throw new Error('spawn 失败') } }, 'codex', {}, 20)
  assert.match(fail, /spawn 失败/, '启动期失败必须上报调用方')

  // 窗口后失败：调用方已拿到 null（派发成功），后台 reject 落日志
  const lateLogs = []
  const lateRt = {
    runProgrammaticQuery: () => new Promise((_, rej) => setTimeout(() => rej(new Error('turn 中途崩溃')), 30)),
    log: (e, d) => lateLogs.push([e, d]),
  }
  const late = await orchestrator._internal.launchQueryWithStartupWindow(lateRt, 'claude', { sessionId: 'k2', _orchestration: { by: 'cmd' } }, 10)
  assert.equal(late, null)
  await new Promise((r) => setTimeout(r, 60))
  assert.ok(lateLogs.some(([e]) => e === 'claude:orchestrate-send-async-error'), '窗口后失败必须落 async-error 日志')
})

test('toolSend: 派发不再等目标整轮（wait:false 秒回，长任务不触发 codex 300s 超时）', async () => {
  const sent = []
  orchestrator.initOrchestrator({
    listProjectSessions: async () => SESSIONS,
    // 模拟真实长任务：promise 长时间不 resolve（handleXxxAgentQuery 等整轮 turn）
    runProgrammaticQuery: (p) => { sent.push(p); return new Promise((resolve) => setTimeout(resolve, 300)) },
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
  const t0 = Date.now()
  const r = await sendTool.handler({ session: '矢量算法V3优化2', prompt: '长任务' })
  const elapsed = Date.now() - t0
  assert.equal(r.isError, false)
  const payload = JSON.parse(r.content[0].text)
  assert.equal(payload.sent, true)
  assert.ok(elapsed < 2500, `send 必须在启动窗口内返回（实测 ${elapsed}ms），不得等目标整轮`)
  // 登记表立即有行（面板"最近激活"即时可见——beta.30 面板空的另一半根因）
  assert.ok(orchestrator._internal.getOrchestratedTargetsForTest().has('claude::cmd-aabbccdd-2222'))
  // beta.32：登记行带最近派发任务摘要（跨项目行的"实质内容"，面板回落展示）
  const entry = orchestrator._internal.getOrchestratedTargetsForTest().get('claude::cmd-aabbccdd-2222')
  assert.equal(entry.lastPrompt, '长任务')
})

// —— beta.30：跨项目编排（登记表 + 解析池 + 面板"最近激活"）——

test('toolSend: 登记表跨项目目标可解析，query/ensure 落目标项目 cwd（beta.30 跨项目指挥）', async () => {
  const sent = []
  const logs = []
  orchestrator.initOrchestrator({
    // 本项目扫描不含"跨项目worker"——只有登记表知道它
    listProjectSessions: async () => SESSIONS,
    runProgrammaticQuery: async (p) => { sent.push(p) },
    getRuntimeState: () => null,
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: (e, d) => logs.push([e, d]),
  })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude',
    chatKey: 'claude::xproj-worker-9999',
    title: '跨项目worker',
    cwd: 'D:/other-project',
    cliSessionId: 'uuid-xp',
    filePath: 'xp.jsonl',
    resumeAllowed: true,
    by: 'claude::cmd-aabbccdd-1111',
  })
  orchestrator.setSdkLoader(async () => ({ createSdkMcpServer: (opts) => ({ tools: opts.tools }) }))
  const server = await orchestrator.buildOrchestratorMcpServer({
    cwd: 'D:/proj', commander: { provider: 'claude', chatKey: 'claude::cmd-aabbccdd-1111' }, orchestrationDriven: false,
  })
  const sendTool = server.tools.find(t => t.name === 'orchestrate_send')
  const ok = await sendTool.handler({ session: '跨项目worker', prompt: '去别的项目干活' })
  assert.equal(ok.isError, false)
  assert.equal(sent.length, 1)
  // 跨项目执行语义：payload.cwd = 目标会话自己的项目目录（transcript/物化落对项目）
  assert.equal(sent[0].cwd, 'D:/other-project')
  assert.equal(sent[0].sessionId, 'claude::xproj-worker-9999')
  assert.equal(sent[0]._orchestration.target.title, '跨项目worker')
  // 日志记录跨项目目标目录（取证）
  assert.ok(logs.some(([, d]) => d && d.targetCwd === 'D:/other-project'))
})

test('resolveSessionPool: 本项目扫描 ∪ 登记表，按 chatKey 去重不产生重复条目', async () => {
  orchestrator.initOrchestrator({
    listProjectSessions: async () => SESSIONS,
    runProgrammaticQuery: async () => {},
    getRuntimeState: () => null,
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: () => {},
  })
  // 本项目已有 2222 + 登记表同 chatKey 条目（跨 provider 也可能同 key 语义）→ 只保留一条
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::cmd-aabbccdd-2222', title: '矢量算法V3优化2', cwd: 'D:/proj', by: 'x',
  })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'codex', chatKey: 'codex::xproj-7777', title: '远端codex会话', cwd: 'D:/far', by: 'x',
  })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::xproj-8888', title: '跨项目claude会话', cwd: 'D:/far', by: 'x',
  })
  const pool = await orchestrator._internal.resolveSessionPool('D:/proj', 'claude')
  const keys = pool.map(s => s.chatKey)
  assert.equal(keys.filter(k => k === 'claude::cmd-aabbccdd-2222').length, 1, '同 chatKey 不得重复')
  assert.ok(keys.includes('claude::cmd-aabbccdd-1111'), '本项目扫描会话在池内')
  // beta.45 池按 provider 隔离：codex 登记条目不得混入 claude 池（真实故障：
  // send(provider:'claude') 命中 codex worker → claude 执行器 resume codex
  // uuid 秒败 + sent:true 假成功）；同 provider 跨项目条目照常补入
  assert.ok(!keys.includes('codex::xproj-7777'), '登记表异 provider 条目不入池（跨 provider 走 beta.41 未命中兜底）')
  assert.ok(keys.includes('claude::xproj-8888'), '同 provider 跨项目条目照常入池（跨项目指挥不受影响）')
})

test('toolListSessions recent:true: 跨项目跨 provider 列登记表会话，带 project/cwd 标注', async () => {
  orchestrator.initOrchestrator({
    listProjectSessions: async () => SESSIONS,
    runProgrammaticQuery: async () => {},
    getRuntimeState: () => null,
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: () => {},
  })
  orchestrator.registerOrchestratorProvider('codex', {
    listProjectSessions: async () => [],
    runProgrammaticQuery: async () => {},
    getRuntimeState: () => null,
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: () => {},
  })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::cmd-aabbccdd-2222', title: '本项目worker', cwd: 'D:/proj', by: 'x',
  })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'codex', chatKey: 'codex::xproj-7777', title: '远端codex会话', cwd: 'D:/far-project', by: 'x',
  })
  const r = await orchestrator.dispatchOrchestratorTool('orchestrate_list_sessions', { recent: true },
    { provider: 'claude', cwd: 'D:/proj', commander: { provider: 'claude', chatKey: 'claude::cmd-aabbccdd-1111' } })
  const payload = JSON.parse(r.content[0].text)
  assert.equal(payload.scope, 'recent-orchestrated')
  assert.equal(payload.sessions.length, 2)
  const far = payload.sessions.find(s => s.chatKey === 'codex::xproj-7777')
  assert.equal(far.provider, 'codex')
  assert.equal(far.project, 'far-project')
  assert.equal(far.cwd, 'D:/far-project')
})

test('toolListSessions 默认列表（beta.37 视野隔离）：本项目 ∪ 本指挥官编排过的目标，其他指挥官/面板/异 provider 的目标不混入', async () => {
  orchestrator.initOrchestrator({
    listProjectSessions: async () => SESSIONS,
    runProgrammaticQuery: async () => {},
    getRuntimeState: () => null,
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: () => {},
  })
  const me = 'claude::cmd-aabbccdd-1111'
  // 本指挥官编排过的跨项目 claude 目标 → 默认列表可见（跨项目指挥能力保留）
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::xproj-mine-0001', title: '我指挥的跨项目worker', cwd: 'D:/other-project', by: me,
  })
  // 其他指挥官编排过的跨项目目标 → 不得混入（用户痛点：无关会话串台）
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::xproj-other-0002', title: '别人指挥的官网切图', cwd: 'D:/mindcraft-web', by: 'claude::cmd-someone-else',
  })
  // 面板分派（by='console'，本项目 cwd 但扫描池缺位）→ 不得混入
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::xproj-console-0003', title: '面板派发会话', cwd: 'D:/proj', by: 'console',
  })
  // 本指挥官的异 provider 目标 → 不得混入 provider=claude 列表
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'codex', chatKey: 'codex::xproj-mine-0004', title: '我指挥的codex目标', cwd: 'D:/far', by: me,
  })
  const r = await orchestrator.dispatchOrchestratorTool('orchestrate_list_sessions', {},
    { provider: 'claude', cwd: 'D:/proj', commander: { provider: 'claude', chatKey: me } })
  const titles = JSON.parse(r.content[0].text).sessions.map(s => s.title)
  assert.ok(titles.includes('矢量算法V3优化2'), '本项目扫描会话在列')
  assert.ok(titles.includes('我指挥的跨项目worker'), '本指挥官编排过的跨项目目标可见')
  assert.ok(!titles.includes('别人指挥的官网切图'), '其他指挥官编排过的目标不得混入')
  assert.ok(!titles.includes('面板派发会话'), '面板分派的目标不得混入')
  assert.ok(!titles.includes('我指挥的codex目标'), '异 provider 登记条目不得混入 claude 列表')
  // recent:true 保持全局视图（跨指挥官目标的发现入口不收窄）
  const rr = await orchestrator.dispatchOrchestratorTool('orchestrate_list_sessions', { recent: true },
    { provider: 'claude', cwd: 'D:/proj', commander: { provider: 'claude', chatKey: me } })
  const recentTitles = JSON.parse(rr.content[0].text).sessions.map(s => s.title)
  assert.ok(recentTitles.includes('别人指挥的官网切图') && recentTitles.includes('面板派发会话'), 'recent:true 仍全局可见')
  // send 解析池（不传隔离键）保持全局：经 recent 发现的目标仍可直接指挥
  const poolTitles = (await orchestrator._internal.resolveSessionPool('D:/proj', 'claude')).map(s => s.title)
  assert.ok(poolTitles.includes('别人指挥的官网切图'), '解析池保持全局（跨指挥官指挥能力不受影响）')
})

test('面板快照（beta.30）：数据源=登记表（跨项目），running 置顶，行带 cwd/projectName/lastPrompt', async () => {
  orchestrator.initOrchestrator({
    listProjectSessions: async () => SESSIONS,
    runProgrammaticQuery: async () => {},
    // 3333 在跑但未登记（本项目扫描会话）→ 快照不得含它；
    // run-0002 已登记且在跑 → 置顶
    getRuntimeState: (chatKey) => {
      if (chatKey === 'claude::cmd-aabbccdd-3333') return { running: true, resultReceived: false, runId: 'r-run' }
      if (chatKey === 'claude::xproj-run-0002') return { running: true, resultReceived: false, runId: 'r2' }
      return null
    },
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: () => {},
  })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::xproj-idle-0001', title: '空闲跨项目worker', cwd: 'D:/other-project', by: 'x',
    byCwd: 'D:/proj', updatedAt: 2000,
  })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::xproj-run-0002', title: '运行中跨项目worker', cwd: 'D:/other-project', by: 'x',
    byCwd: 'D:/proj', updatedAt: 1000,
    // 多行 prompt 摘要单行化 + 截断 90（面板跨项目行"实质内容"）
    lastPrompt: `第一行\n第二行   ${'x'.repeat(100)}`,
  })
  // 别的项目发起的编排 → 不得混入本项目控制台（beta.37 视野隔离）
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::xproj-foreign-0003', title: '别项目指挥的会话', cwd: 'D:/proj', by: 'y',
    byCwd: 'D:/elsewhere', updatedAt: 3000,
  })
  // beta.37：快照按 byCwd=发起项目过滤（数据源仍是登记表，不按项目扫描）
  const rows = await orchestrator.getOrchestratorPanelSnapshot('D:/proj')
  assert.equal(rows.length, 2, '只列本项目发起的编排（含跨项目目标），别项目发起的被过滤')
  assert.ok(!rows.some(r => r.chatKey === 'claude::cmd-aabbccdd-3333'), '未登记的本项目会话不入快照')
  // running 置顶（run-0002 updatedAt 更旧但 running，须排第一）
  assert.equal(rows[0].chatKey, 'claude::xproj-run-0002')
  assert.equal(rows[0].running, true)
  assert.equal(rows[0].lastPrompt, `第一行 第二行 ${'x'.repeat(82)}`, 'lastPrompt 单行化 + 90 截断')
  assert.equal(rows[1].chatKey, 'claude::xproj-idle-0001')
  assert.equal(rows[1].lastPrompt, '', '未传 lastPrompt 的登记行为空串（面板回落不显示）')
  for (const row of rows) {
    assert.ok(['provider', 'title', 'chatKey', 'chatKeyTail', 'running', 'resumeAllowed', 'updatedAt', 'fileSizeBytes', 'cwd', 'projectName', 'lastPrompt'].every(k => k in row),
      `快照行字段完整：${Object.keys(row).join(',')}`)
    assert.equal(row.cwd, 'D:/other-project')
    assert.equal(row.projectName, 'other-project')
  }
})

test('登记表 LRU：上限 30，最旧（lastAt）淘汰', () => {
  for (let i = 0; i < 35; i++) {
    orchestrator._internal.recordOrchestratedTarget({
      provider: 'claude', chatKey: `claude::lru-${String(i).padStart(4, '0')}`, title: `t${i}`, cwd: 'D:/p', by: 'x',
    })
  }
  const table = orchestrator._internal.getOrchestratedTargetsForTest()
  assert.equal(table.size, 30)
  assert.ok(!table.has('claude::lru-0000'), '最早登记的条目被淘汰')
  assert.ok(!table.has('claude::lru-0004'))
  assert.ok(table.has('claude::lru-0005'), '第 6 条起保留')
  assert.ok(table.has('claude::lru-0034'), '最新条目保留')
})

// —— beta.33：完成推送（攒批合并注入指挥会话，不逐条唤醒）——

const CMD = 'claude::cmd-aabbccdd-1111'

function setupReportRuntime({ injected = [], logs = [], runImpl, stateOf } = {}) {
  orchestrator.initOrchestrator({
    listProjectSessions: async () => SESSIONS,
    runProgrammaticQuery: runImpl || (async (p) => { injected.push(p) }),
    getRuntimeState: stateOf || (() => null),
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: (e, d) => logs.push([e, d]),
  })
}

test('完成推送：多个目标完成合并成一条汇报注入指挥会话（攒批）', async () => {
  const injected = []
  const logs = []
  setupReportRuntime({ injected, logs })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::cmd-aabbccdd-2222', title: '矢量算法V3优化2', cwd: 'D:/proj',
    by: CMD, byCwd: 'D:/proj',
  })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'codex', chatKey: 'codex::xproj-worker-9527', title: '跨项目codex工人', cwd: 'D:/other',
    by: CMD, byCwd: 'D:/proj',
  })
  orchestrator.notifyOrchestratorTurnDone({ sessionId: 'claude::cmd-aabbccdd-2222' })
  orchestrator.notifyOrchestratorTurnDone({ sessionId: 'codex::xproj-worker-9527', reason: 'aborted' })
  const pending = orchestrator._internal.getPendingReportsForTest()
  assert.equal(pending.size, 1, '同指挥官合并成一批')
  assert.equal(pending.get(CMD).items.size, 2, '两个目标并入同批')
  await orchestrator._internal.flushOrchReports(CMD)
  assert.equal(injected.length, 1, '必须恰好一次注入（一条合并汇报，不逐条唤醒）')
  const prompt = injected[0].prompt
  assert.ok(prompt.includes('编排汇报'), '汇报标头')
  assert.ok(prompt.includes('矢量算法V3优化2') && prompt.includes('跨项目codex工人'), '两个目标都在')
  assert.ok(prompt.includes('已被停止'), 'aborted 目标标注已停止')
  assert.ok(prompt.includes('未能提取结果摘要'), '摘要提取失败时提示查全文（不丢线索）')
  // 注入目标 = 指挥会话（by 前缀解析 provider），cwd = 指挥会话项目目录
  assert.equal(injected[0].sessionId, CMD)
  assert.equal(injected[0].cwd, 'D:/proj')
  assert.equal(injected[0]._orchestration.report, true, 'report 标记（断环豁免依据）')
  assert.equal(injected[0]._orchestration.targets.length, 2)
  assert.ok(logs.some(([e]) => e === 'claude:orchestrate-report-push'), '推送落取证日志')
})

test('完成推送：指挥会话 busy 时续攒，空闲后合并注入', async () => {
  const injected = []
  let commanderBusy = true
  setupReportRuntime({
    injected,
    stateOf: (chatKey) => (chatKey === CMD && commanderBusy ? { running: true, resultReceived: false, runId: 'r1' } : null),
  })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::cmd-aabbccdd-2222', title: '优化2', cwd: 'D:/proj', by: CMD, byCwd: 'D:/proj',
  })
  orchestrator.notifyOrchestratorTurnDone({ sessionId: 'claude::cmd-aabbccdd-2222' })
  await orchestrator._internal.flushOrchReports(CMD)
  assert.equal(injected.length, 0, 'busy 不得注入')
  assert.ok(orchestrator._internal.getPendingReportsForTest().has(CMD), '批保留续攒')
  // busy 期间又有目标完成 → 并入同批（不丢）
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::cmd-aabbccdd-3333', title: '优化3', cwd: 'D:/proj', by: CMD, byCwd: 'D:/proj',
  })
  orchestrator.notifyOrchestratorTurnDone({ sessionId: 'claude::cmd-aabbccdd-3333' })
  commanderBusy = false
  await orchestrator._internal.flushOrchReports(CMD)
  assert.equal(injected.length, 1)
  assert.ok(injected[0].prompt.includes('优化2') && injected[0].prompt.includes('优化3'), '续攒期间到达的完成并入同批')
})

test('完成推送：面板派活（console）/notify:false 不推送', () => {
  const injected = []
  setupReportRuntime({ injected })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::cmd-aabbccdd-2222', title: '面板派的目标', cwd: 'D:/proj',
    by: 'console', byCwd: 'D:/proj',
  })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::cmd-aabbccdd-3333', title: '关闭推送', cwd: 'D:/proj',
    by: CMD, byCwd: 'D:/proj', notifyDone: false,
  })
  orchestrator.notifyOrchestratorTurnDone({ sessionId: 'claude::cmd-aabbccdd-2222' })
  orchestrator.notifyOrchestratorTurnDone({ sessionId: 'claude::cmd-aabbccdd-3333' })
  assert.equal(orchestrator._internal.getPendingReportsForTest().size, 0, '两种情况均不入批')
})

test('完成推送：摘要读 transcript 尾部（claude/codex 双格式）', async () => {
  const os = require('node:os')
  const fs = require('node:fs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-report-'))
  const claudeFile = path.join(dir, 'w2.jsonl')
  fs.writeFileSync(claudeFile, [
    JSON.stringify({ type: 'user', message: { content: '任务' } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'claude 工人最终结论：压缩到 1.9MB' }] } }),
    '',
  ].join('\n'))
  // 首行是 readTailLines 的半行丢弃位（真实 rollout 结构：session_meta 打头）
  const codexFile = path.join(dir, 'rollout.jsonl')
  fs.writeFileSync(codexFile, [
    JSON.stringify({ type: 'session_meta', payload: { id: 'x', cwd: 'D:/other' } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message: 'codex 工人最终结论：全部 exact' } }),
    '',
  ].join('\n'))
  const injected = []
  setupReportRuntime({ injected })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::cmd-aabbccdd-2222', title: '优化2', cwd: 'D:/proj',
    by: CMD, byCwd: 'D:/proj', filePath: claudeFile,
  })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'codex', chatKey: 'codex::xproj-worker-9527', title: 'codex工人', cwd: 'D:/other',
    by: CMD, byCwd: 'D:/proj', filePath: codexFile,
  })
  orchestrator.notifyOrchestratorTurnDone({ sessionId: 'claude::cmd-aabbccdd-2222', filePath: claudeFile })
  orchestrator.notifyOrchestratorTurnDone({ sessionId: 'codex::xproj-worker-9527', filePath: codexFile })
  await orchestrator._internal.flushOrchReports(CMD)
  assert.equal(injected.length, 1)
  assert.ok(injected[0].prompt.includes('claude 工人最终结论：压缩到 1.9MB'), 'claude 尾部摘要')
  assert.ok(injected[0].prompt.includes('codex 工人最终结论：全部 exact'), 'codex 尾部摘要')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('完成推送：跨 provider 长汇报保留全文且仍只合并注入一次', async () => {
  const os = require('node:os')
  const fs = require('node:fs')
  const { extractLastAssistantSummary } = require('../packages/agent/electron/sessionTitleUtils')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-report-full-'))
  const cases = [
    ['claude', full => ({ type: 'assistant', message: { content: [{ type: 'text', text: full }] } })],
    ['codex', full => ({ type: 'event_msg', payload: { type: 'agent_message', message: full } })],
    ['codebuddy', full => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: full }] })],
    ['antigravity', full => ({ type: 'PLANNER_RESPONSE', content: full })],
  ]
  const injected = []
  const fullByProvider = new Map()
  try {
    setupReportRuntime({ injected })
    for (const [provider, makeRow] of cases) {
      const full = `${provider} 第一段\n${'WB permissionMode '.repeat(45)}完整末尾-${provider}`
      assert.ok(full.length > 500)
      const filePath = path.join(dir, `${provider}.jsonl`)
      fs.writeFileSync(filePath, `${JSON.stringify({ type: 'session_meta' })}\n${JSON.stringify(makeRow(full))}\n`)
      assert.equal(extractLastAssistantSummary(filePath, provider).length, 500,
        '既有短摘要调用方保持原行为')
      assert.equal(extractLastAssistantSummary(filePath, provider, { full: true }), full,
        `${provider} 完整汇报不在提取层截断`)
      const chatKey = `${provider}-session-long-report`
      orchestrator._internal.recordOrchestratedTarget({
        provider, chatKey, title: `${provider} Worker`, cwd: 'D:/proj',
        by: CMD, byCwd: 'D:/proj', filePath,
      })
      orchestrator.notifyOrchestratorTurnDone({ sessionId: chatKey, reason: 'completed', filePath })
      fullByProvider.set(provider, full)
    }
    await orchestrator._internal.flushOrchReports(CMD)
    assert.equal(injected.length, 1, '四个完成仍合并为一次汇报注入')
    assert.equal(injected[0]._orchestration.report, true)
    assert.equal(injected[0]._orchestration.targets.length, 4)
    for (const [provider, full] of fullByProvider) {
      assert.ok(injected[0].prompt.includes(full), `${provider} prompt 含完整原文与末尾`)
      assert.ok(injected[0].prompt.includes(`完整末尾-${provider}`))
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('完成推送：注入失败重入批重试，超限放弃并落日志', async () => {
  let calls = 0
  const logs = []
  setupReportRuntime({
    logs,
    runImpl: () => { calls++; return Promise.reject(new Error('指挥会话已删除')) },
  })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::cmd-aabbccdd-2222', title: '优化2', cwd: 'D:/proj', by: CMD, byCwd: 'D:/proj',
  })
  orchestrator.notifyOrchestratorTurnDone({ sessionId: 'claude::cmd-aabbccdd-2222' })
  await orchestrator._internal.flushOrchReports(CMD)
  await orchestrator._internal.flushOrchReports(CMD)
  await orchestrator._internal.flushOrchReports(CMD)
  assert.equal(calls, 3, '初始 + 重试共 3 次')
  assert.ok(logs.some(([e, d]) => e === 'claude:orchestrate-report-push-error' && d.dropped === true), '超限放弃落日志')
  assert.equal(orchestrator._internal.getPendingReportsForTest().size, 0, '超限后批清空')
})

// —— beta.33：会话排队（when_busy:"queue"，turn done 自动按序发送）——

function setupQueueRuntime({ injected = [], logs = [], runImpl, stateOf, peekOf } = {}) {
  orchestrator.initOrchestrator({
    listProjectSessions: async () => SESSIONS,
    runProgrammaticQuery: runImpl || (async (p) => { injected.push(p) }),
    getRuntimeState: stateOf || (() => null),
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: (e, d) => logs.push([e, d]),
    ...(peekOf ? { peekRunRouting: peekOf } : {}),
  })
  orchestrator.setSdkLoader(async () => ({ createSdkMcpServer: (opts) => ({ tools: opts.tools }) }))
}

async function buildSendTool() {
  const server = await orchestrator.buildOrchestratorMcpServer({
    cwd: 'D:/proj', commander: { provider: 'claude', chatKey: CMD }, orchestrationDriven: false,
  })
  return server.tools.find(t => t.name === 'orchestrate_send')
}

test('排队：busy 时 when_busy:"queue" 入队并返回 position，不立即发送', async () => {
  const injected = []
  const logs = []
  setupQueueRuntime({
    injected, logs,
    stateOf: (chatKey) => (chatKey === 'claude::cmd-aabbccdd-2222' ? { running: true, resultReceived: false, runId: 'r1' } : null),
  })
  const sendTool = await buildSendTool()
  const r = await sendTool.handler({ session: '矢量算法V3优化2', prompt: '第二批任务', when_busy: 'queue' })
  assert.equal(r.isError, false)
  const payload = JSON.parse(r.content[0].text)
  assert.equal(payload.queued, true)
  assert.equal(payload.position, 1)
  assert.equal(injected.length, 0, '排队不立即发送')
  const queues = orchestrator._internal.getDispatchQueuesForTest()
  assert.equal(queues.get('claude::cmd-aabbccdd-2222').length, 1)
  // 登记行 lastPrompt 刷新为排队任务（面板摘要可见最新安排）
  assert.equal(orchestrator._internal.getOrchestratedTargetsForTest().get('claude::cmd-aabbccdd-2222').lastPrompt, '第二批任务')
  assert.ok(logs.some(([e]) => e === 'claude:orchestrate-send-queued'), '入队落日志')
})

test('排队：默认 reject 不回归（busy 仍报错），队列上限满时报错', async () => {
  const logs = []
  setupQueueRuntime({
    logs,
    stateOf: (chatKey) => (chatKey === 'claude::cmd-aabbccdd-2222' ? { running: true, resultReceived: false, runId: 'r1' } : null),
  })
  const sendTool = await buildSendTool()
  const rejected = await sendTool.handler({ session: '矢量算法V3优化2', prompt: 'x' })
  assert.equal(rejected.isError, true, '默认 busy 即报错（不静默排队）')
  assert.ok(JSON.parse(rejected.content[0].text).hint.includes('when_busy'), '报错 hint 引导排队选项')

  for (let i = 0; i < orchestrator._internal.ORCH_DISPATCH_QUEUE_LIMIT; i++) {
    const ok = await sendTool.handler({ session: '矢量算法V3优化2', prompt: `任务${i}`, when_busy: 'queue' })
    assert.equal(ok.isError, false)
  }
  const overflow = await sendTool.handler({ session: '矢量算法V3优化2', prompt: '溢出', when_busy: 'queue' })
  assert.equal(overflow.isError, true, '超上限报错')
  assert.ok(JSON.parse(overflow.content[0].text).error.includes('队列已满'))
})

test('排队：turn done 自动按序发送队首（FIFO，链式消费）', async () => {
  const injected = []
  const logs = []
  let running = true
  setupQueueRuntime({
    injected, logs,
    stateOf: (chatKey) => (chatKey === 'claude::cmd-aabbccdd-2222' && running ? { running: true, resultReceived: false, runId: 'r1' } : null),
  })
  const sendTool = await buildSendTool()
  await sendTool.handler({ session: '矢量算法V3优化2', prompt: '任务A', when_busy: 'queue' })
  await sendTool.handler({ session: '矢量算法V3优化2', prompt: '任务B', when_busy: 'queue' })
  assert.equal(injected.length, 0)
  // 目标 turn 结束（空闲）→ done 消费队首
  running = false
  await orchestrator._internal.drainDispatchQueue('claude::cmd-aabbccdd-2222')
  assert.equal(injected.length, 1, '只发队首一条')
  assert.equal(injected[0].prompt, '任务A', 'FIFO 顺序')
  assert.equal(injected[0]._orchestration.queuedDispatch, true, '排队派发标记')
  assert.equal(orchestrator._internal.getDispatchQueuesForTest().get('claude::cmd-aabbccdd-2222').length, 1, '队尾保留')
  assert.ok(logs.some(([e]) => e === 'claude:orchestrate-queue-dispatch'))
  // 该 turn 的 done 再消费下一条（链式）
  await orchestrator._internal.drainDispatchQueue('claude::cmd-aabbccdd-2222')
  assert.equal(injected.length, 2)
  assert.equal(injected[1].prompt, '任务B')
  assert.ok(!orchestrator._internal.getDispatchQueuesForTest().has('claude::cmd-aabbccdd-2222'), '清空后队列删除')
})

test('排队：done 瞬间仍在跑（竞态）不抢跑，stop 连带清空队列', async () => {
  const injected = []
  const logs = []
  setupQueueRuntime({
    injected, logs,
    stateOf: () => ({ running: true, resultReceived: false, runId: 'r1' }),
  })
  const sendTool = await buildSendTool()
  await sendTool.handler({ session: '矢量算法V3优化2', prompt: '任务A', when_busy: 'queue' })
  await orchestrator._internal.drainDispatchQueue('claude::cmd-aabbccdd-2222')
  assert.equal(injected.length, 0, '仍 running 不得抢跑')
  assert.equal(orchestrator._internal.getDispatchQueuesForTest().get('claude::cmd-aabbccdd-2222').length, 1, '队列保留')
  // stop 清空队列（叫停 = 别再干新活）
  const server = await orchestrator.buildOrchestratorMcpServer({
    cwd: 'D:/proj', commander: { provider: 'claude', chatKey: CMD }, orchestrationDriven: false,
  })
  const stopTool = server.tools.find(t => t.name === 'orchestrate_stop')
  const stopped = await stopTool.handler({ session: '矢量算法V3优化2' })
  const payload = JSON.parse(stopped.content[0].text)
  assert.equal(payload.stopped, true)
  assert.equal(payload.clearedQueue, 1, 'stop 返回清除的队列数')
  assert.ok(!orchestrator._internal.getDispatchQueuesForTest().has('claude::cmd-aabbccdd-2222'))
})

test('排队：status 可见队列长度', async () => {
  setupQueueRuntime({
    stateOf: (chatKey) => (chatKey === 'claude::cmd-aabbccdd-2222' ? { running: true, resultReceived: false, runId: 'r1' } : null),
  })
  const sendTool = await buildSendTool()
  await sendTool.handler({ session: '矢量算法V3优化2', prompt: '任务A', when_busy: 'queue' })
  const server = await orchestrator.buildOrchestratorMcpServer({
    cwd: 'D:/proj', commander: { provider: 'claude', chatKey: CMD }, orchestrationDriven: false,
  })
  const statusTool = server.tools.find(t => t.name === 'orchestrate_status')
  const r = await statusTool.handler({ session: '矢量算法V3优化2' })
  const payload = JSON.parse(r.content[0].text)
  assert.equal(payload.sessions[0].queuedDispatches, 1, 'status 行带排队数')
})

// —— beta.35：运行中插队（when_busy:"interrupt"，claude 专属 streamInput 并入）——

test('插队：busy 的 claude 目标经预检 stream-input 并入当前轮，返回 interrupted', async () => {
  const injected = []
  const logs = []
  setupQueueRuntime({
    injected, logs,
    stateOf: (chatKey) => (chatKey === 'claude::cmd-aabbccdd-2222' ? { running: true, resultReceived: false, runId: 'r1' } : null),
    peekOf: (chatKey) => (chatKey === 'claude::cmd-aabbccdd-2222' ? { action: 'stream-input' } : { action: 'idle' }),
  })
  const sendTool = await buildSendTool()
  const r = await sendTool.handler({ session: '矢量算法V3优化2', prompt: '补充：顺带检查边界', when_busy: 'interrupt' })
  assert.equal(r.isError, false)
  const payload = JSON.parse(r.content[0].text)
  assert.equal(payload.interrupted, true)
  assert.equal(payload.mode, 'stream-input')
  assert.ok(payload.hint.includes('不打断'), '返回说明不打断语义')
  assert.equal(injected.length, 1, '立即走派发（底层 streamInput 并入运行轮）')
  assert.equal(injected[0]._orchestration.interrupt, 'stream-input', '派发 payload 带插队取证标记')
  assert.ok(!orchestrator._internal.getDispatchQueuesForTest().has('claude::cmd-aabbccdd-2222'), '不进队列')
  assert.ok(logs.some(([e, d]) => e === 'claude:orchestrate-send-interrupt' && d.interrupt === 'stream-input'), '插队落独立日志事件')
})

test('插队：预检不可安全注入（replace/reject）如实报错并引导 queue/wait，不发送', async () => {
  const injected = []
  setupQueueRuntime({
    injected,
    stateOf: () => ({ running: true, resultReceived: false, runId: 'r1' }),
    peekOf: () => ({ action: 'replace' }),
  })
  const sendTool = await buildSendTool()
  const r = await sendTool.handler({ session: '矢量算法V3优化2', prompt: '插', when_busy: 'interrupt' })
  assert.equal(r.isError, true)
  const payload = JSON.parse(r.content[0].text)
  assert.ok(payload.error.includes('routing=replace'), '报错带 routing 原因')
  assert.ok(payload.hint.includes('queue'), 'hint 引导排队回落')
  assert.equal(injected.length, 0, '不可注入时不得发送')
})

test('插队：codex 目标明确报错不支持（exec 单轮串行），引导 queue', async () => {
  setupQueueRuntime({
    stateOf: () => ({ running: true, resultReceived: false, runId: 'r1' }),
  })
  orchestrator.registerOrchestratorProvider('codex', {
    listProjectSessions: async () => [{ chatKey: 'codex::xproj-worker-9527', title: 'codex工人', cliSessionId: 'uuid-cx', filePath: 'cx.jsonl', resumeAllowed: true }],
    runProgrammaticQuery: async () => { throw new Error('不得触达 codex 派发') },
    getRuntimeState: () => ({ running: true, resultReceived: false, runId: 'r9' }),
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: () => {},
  })
  const sendTool = await buildSendTool()
  const r = await sendTool.handler({ session: 'codex::xproj-worker-9527', prompt: '插队尝试', when_busy: 'interrupt', provider: 'codex' })
  assert.equal(r.isError, true)
  const payload = JSON.parse(r.content[0].text)
  assert.ok(payload.error.includes('codex 不支持'), '明确 codex 不支持')
  assert.ok(payload.hint.includes('queue'), '引导排队')
})

test('插队：busy 检查与预检之间目标恰好空闲（idle 竞态）按普通发送送达', async () => {
  const injected = []
  setupQueueRuntime({
    injected,
    // busy=true 后 peek 已 idle（turn 恰好结束）：不报错，直接发送
    stateOf: () => ({ running: true, resultReceived: false, runId: 'r1' }),
    peekOf: () => ({ action: 'idle' }),
  })
  const sendTool = await buildSendTool()
  const r = await sendTool.handler({ session: '矢量算法V3优化2', prompt: '刚好空闲', when_busy: 'interrupt' })
  assert.equal(r.isError, false)
  const payload = JSON.parse(r.content[0].text)
  assert.equal(payload.sent, true)
  assert.ok(!('interrupted' in payload), '未并入运行轮（目标已空闲）')
  assert.ok(payload.hint.includes('直接发送'), 'note 说明降级为直接发送')
  assert.equal(injected.length, 1)
})

// —— beta.36：图片附件（image_paths，双 provider，排队任务图片随队保留）——

test('图片：合法路径透传 imagePaths 给派发 payload；不存在路径如实报错不发送', async () => {
  const fs = require('node:fs')
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'orch-img-'))
  const img1 = path.join(dir, 'a.png')
  const img2 = path.join(dir, 'b.jpg')
  fs.writeFileSync(img1, Buffer.from('89504e47', 'hex'))
  fs.writeFileSync(img2, Buffer.from('ffd8ffe0', 'hex'))
  try {
    const injected = []
    setupQueueRuntime({ injected })
    const sendTool = await buildSendTool()
    const ok = await sendTool.handler({ session: '矢量算法V3优化2', prompt: '照图改', image_paths: [img1, img2] })
    assert.equal(ok.isError, false)
    assert.equal(injected.length, 1)
    assert.deepEqual(injected[0].imagePaths, [img1, img2], 'imagePaths 原样透传（形状转换在 provider 入口）')

    const bad = await sendTool.handler({ session: '矢量算法V3优化2', prompt: 'x', image_paths: [path.join(dir, 'nope.png')] })
    assert.equal(bad.isError, true, '不存在路径必须报错（不静默丢图）')
    assert.ok(JSON.parse(bad.content[0].text).error.includes('不存在'))
    assert.equal(injected.length, 1, '失败不派发')

    const paths = []
    for (let i = 0; i <= orchestrator._internal.ORCH_IMAGE_ATTACH_LIMIT; i++) paths.push(img1)
    const over = await sendTool.handler({ session: '矢量算法V3优化2', prompt: 'x', image_paths: paths })
    assert.equal(over.isError, true, '超上限报错')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('图片：排队任务图片随队保留，出队派发带 imagePaths', async () => {
  const fs = require('node:fs')
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'orch-imgq-'))
  const img = path.join(dir, 'shot.png')
  fs.writeFileSync(img, Buffer.from('89504e47', 'hex'))
  try {
    const injected = []
    let running = true
    setupQueueRuntime({
      injected,
      stateOf: (chatKey) => (chatKey === 'claude::cmd-aabbccdd-2222' && running ? { running: true, resultReceived: false, runId: 'r1' } : null),
    })
    const sendTool = await buildSendTool()
    await sendTool.handler({ session: '矢量算法V3优化2', prompt: '带图任务', when_busy: 'queue', image_paths: [img] })
    running = false
    await orchestrator._internal.drainDispatchQueue('claude::cmd-aabbccdd-2222')
    assert.equal(injected.length, 1)
    assert.deepEqual(injected[0].imagePaths, [img], '出队派发不丢图')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
