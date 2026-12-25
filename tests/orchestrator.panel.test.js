'use strict';

// 会话编排 P1 单元测试：指挥控制台面板（快照/分派/停止）+ HTTP bridge。
// 面板入口 dispatchOrchestratorPanel* 必须复用 orchestrate_send / orchestrate_stop
// 全链路（busy 互斥、scan 认领、_orchestration 元数据），不允许旁路。
// bridge 安全契约：127.0.0.1 随机端口 + 随机 token 鉴权 + 1MB 体积上限。
//
// 契约见 docs/session-orchestration.md。

const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { test, beforeEach } = require('node:test')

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

// 登记表是模块级状态（beta.30 面板数据源），用例间显式清空防泄漏
beforeEach(() => {
  orchestrator._internal.clearOrchestratedTargetsForTest()
  fixtureState.sent.length = 0
  fixtureState.claims.length = 0
  fixtureState.aborted.length = 0
})

test('panel snapshot（beta.30）: 数据源=登记表，跨项目行带 cwd/projectName，running 置顶', async () => {
  registerFixtureDeps({ runningKeys: ['codex::xproj-8888'] })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::cmd-aabbccdd-2222', title: '优化2',
    cwd: 'D:/proj', cliSessionId: 'uuid-2', filePath: 'w2.jsonl', by: 'console', byCwd: 'D:/proj', updatedAt: 200,
  })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'codex', chatKey: 'codex::xproj-8888', title: '别的项目实验',
    cwd: 'D:/other-project', by: 'console', byCwd: 'D:/proj', updatedAt: 100,
  })
  // 别的项目发起的编排 → 不得混入（beta.37 视野隔离）
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::xproj-foreign-9999', title: '外项目指挥',
    cwd: 'D:/proj', by: 'other', byCwd: 'D:/elsewhere', updatedAt: 300,
  })
  const rows = await orchestrator.getOrchestratorPanelSnapshot('D:/proj')
  assert.equal(rows.length, 2, '只列本项目发起的编排（跨项目目标行保留），外项目发起的被过滤')
  // 轻量字段白名单：不允许携带 messages 等重负载
  // （beta.32 增 lastPrompt：登记时派发 prompt 的单行截断摘要，跨项目行"实质内容"；
  //  beta.39 增 filePath：控制台删除会话需底层 transcript 路径；
  //  Mission Control 增 runStartedAt / eta / lastDurationMs：跨项目行无本地 chat，实时耗时、
  //  预期区间与上轮耗时的唯一来源，均为标量或 { estimatedSeconds, minMinutes, maxMinutes, ... } 轻量对象）
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      assert.ok(
        ['provider', 'title', 'chatKey', 'chatKeyTail', 'running', 'resumeAllowed', 'updatedAt', 'fileSizeBytes', 'cwd', 'projectName', 'lastPrompt', 'filePath', 'model', 'effort', 'runStartedAt', 'eta', 'lastDurationMs'].includes(key),
        `snapshot row 含非白名单字段: ${key}`
      )
    }
  }
  // running 置顶（codex 行 updatedAt 更旧但 running，须排第一）
  const codexRow = rows[0]
  assert.equal(codexRow.provider, 'codex')
  assert.equal(codexRow.running, true)
  assert.equal(codexRow.cwd, 'D:/other-project')
  assert.equal(codexRow.projectName, 'other-project')
  const claudeIdle = rows.find(r => r.chatKey === 'claude::cmd-aabbccdd-2222')
  assert.equal(claudeIdle.running, false)
  assert.equal(claudeIdle.projectName, 'proj')
})

test('panel snapshot（beta.30）: 登记表为空时返回空数组（应用重启后"最近激活"从零开始）', async () => {
  registerFixtureDeps()
  const rows = await orchestrator.getOrchestratorPanelSnapshot('D:/proj')
  assert.deepEqual(rows, [])
})

test('panel send（beta.30）: 发送成功即登记目标，跨项目目标保留其 cwd', async () => {
  registerFixtureDeps()
  const res = await orchestrator.dispatchOrchestratorPanelSend({
    cwd: 'D:/proj',
    session: '优化2',
    prompt: '从面板下发',
    provider: 'claude',
  })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const table = orchestrator._internal.getOrchestratedTargetsForTest()
  assert.equal(table.size, 1)
  const entry = table.get('claude::cmd-aabbccdd-2222')
  assert.equal(entry.cwd, 'D:/proj')
  assert.equal(entry.title, '优化2')
  assert.equal(entry.by, 'console')
  // beta.37：未传 originCwd 时 byCwd 回落 ctx.cwd（目标项目），兼容旧调用
  assert.equal(entry.byCwd, 'D:/proj')
})

test('panel send（beta.37）: originCwd 登记为发起面板项目（跨项目派发时与目标 cwd 分离）', async () => {
  registerFixtureDeps()
  const res = await orchestrator.dispatchOrchestratorPanelSend({
    cwd: 'D:/gaotongfont-web',       // 目标在别的项目（transcript 落目标项目）
    originCwd: 'D:/mindcraft-agent', // 发起面板所在项目
    session: '优化2',
    prompt: '跨项目面板派发',
    provider: 'claude',
  })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const entry = orchestrator._internal.getOrchestratedTargetsForTest().get('claude::cmd-aabbccdd-2222')
  assert.equal(entry.cwd, 'D:/gaotongfont-web', '目标 cwd=跨项目目录')
  assert.equal(entry.byCwd, 'D:/mindcraft-agent', 'byCwd=发起面板项目（控制台过滤依据）')
  // 发起项目的控制台看得到；目标项目/其他项目的控制台看不到
  const mine = await orchestrator.getOrchestratorPanelSnapshot('D:/mindcraft-agent')
  const theirs = await orchestrator.getOrchestratorPanelSnapshot('D:/gaotongfont-web')
  assert.equal(mine.length, 1)
  assert.equal(theirs.length, 0)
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

test('panel rename（beta.39）: 登记表改标题 + 快照立即生效；SQLite 落 title_source=user', async () => {
  registerFixtureDeps()
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::cmd-aabbccdd-2222', title: '优化2',
    cwd: 'D:/proj', cliSessionId: 'uuid-2', filePath: 'w2.jsonl', by: 'console', byCwd: 'D:/proj', updatedAt: 100,
  })
  // db 隔离：sql.js 纯 WASM 在纯 node 可真实加载，不隔离会把测试写进
  // ~/.mindcraft-agent 真实 fallback 库（beta.42 修正的测试卫生问题）
  const tmpDb = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-panel-rename-'))
  orchestrator._internal.setDbUserDataDirForTest(tmpDb)
  let res
  try {
    res = await orchestrator.renameOrchestratorPanelSession({
      provider: 'claude', chatKey: 'claude::cmd-aabbccdd-2222', title: '  新名字带空格  ',
    })
  } finally {
    orchestrator._internal.setDbUserDataDirForTest(null)
  }
  fs.rmSync(tmpDb, { recursive: true, force: true })
  assert.equal(res.ok, true, JSON.stringify(res))
  const rows = await orchestrator.getOrchestratorPanelSnapshot('D:/proj')
  assert.equal(rows[0].title, '新名字带空格', '标题去空格落登记表，快照立即显示')
  // 未登记的会话 / 空标题 → 拒绝
  const miss = await orchestrator.renameOrchestratorPanelSession({ chatKey: 'claude::ghost', title: 'x' })
  assert.equal(miss.ok, false)
  const blank = await orchestrator.renameOrchestratorPanelSession({ chatKey: 'claude::cmd-aabbccdd-2222', title: '   ' })
  assert.equal(blank.ok, false)
})

test('panel delete（beta.39）: 注销登记表行消失；运行中目标拒绝删除；带 filePath 回传', async () => {
  registerFixtureDeps({ runningKeys: ['codex::scan-abc123'] })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::cmd-aabbccdd-2222', title: '优化2',
    cwd: 'D:/proj', cliSessionId: 'uuid-2', filePath: 'w2.jsonl', by: 'console', byCwd: 'D:/proj', updatedAt: 100,
  })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'codex', chatKey: 'codex::scan-abc123', title: 'Codex实验',
    cwd: 'D:/proj', cliSessionId: 'cx-1', filePath: 'cx.jsonl', by: 'console', byCwd: 'D:/proj', updatedAt: 90,
  })
  // 运行中 → 拒绝（渲染层隐藏入口之外的主进程兜底）
  const busy = await Promise.resolve(orchestrator.unregisterOrchestratorPanelSession({ chatKey: 'codex::scan-abc123' }))
  assert.equal(busy.ok, false)
  assert.match(busy.error, /运行中/)
  // 空闲 → 注销成功，回传 provider/filePath（IPC 层广播各窗口清内存 chats 用）
  const ok = await Promise.resolve(orchestrator.unregisterOrchestratorPanelSession({ chatKey: 'claude::cmd-aabbccdd-2222' }))
  assert.equal(ok.ok, true)
  assert.equal(ok.provider, 'claude')
  assert.equal(ok.filePath, 'w2.jsonl')
  const rows = await orchestrator.getOrchestratorPanelSnapshot('D:/proj')
  assert.equal(rows.length, 1, '被删行从快照消失，运行中行保留')
  assert.equal(rows[0].chatKey, 'codex::scan-abc123')
})

test('registry title refresh（beta.40）: 侧栏改名同步登记表，recent 列表/控制台快照/跨项目匹配池立即生效', async () => {
  registerFixtureDeps()
  // 复刻用户场景：codex worker 会话曾被编排（登记快照为旧标题），用户侧栏改名
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'codex', chatKey: 'codex-session-chat-36-1794305064633', title: 'worker4',
    cwd: 'D:/gt-font-factory', by: 'console', byCwd: 'D:/gt-font-factory', updatedAt: 100,
  })
  // 未登记的 key / 空标题 → 静默忽略
  assert.equal(orchestrator.refreshOrchestratedTargetTitle('codex::ghost', '新名'), false)
  assert.equal(orchestrator.refreshOrchestratedTargetTitle('codex-session-chat-36-1794305064633', '   '), false)
  // 命中 → 登记表、控制台快照立即显示新名（去空白）
  assert.equal(orchestrator.refreshOrchestratedTargetTitle('codex-session-chat-36-1794305064633', '  Worker4-复审线  '), true)
  const rows = await orchestrator.getOrchestratorPanelSnapshot('D:/gt-font-factory')
  assert.equal(rows[0].title, 'Worker4-复审线')
  // list_sessions recent:true（跨项目列表）显示新名 —— 用户截图症状的直接回归
  const recent = await orchestrator.dispatchOrchestratorTool('orchestrate_list_sessions', { recent: true }, { cwd: 'D:/gt-font-factory', provider: 'claude', commander: null })
  const parsed = JSON.parse(recent.content[0].text)
  assert.equal(parsed.sessions[0].title, 'Worker4-复审线')
  assert.equal(parsed.sessions[0].chatKey, 'codex-session-chat-36-1794305064633')
  // 跨项目 send 匹配池：目标不在发起项目扫描池时由登记条目补集提供，须按新标题命中
  const pool = await orchestrator._internal.resolveSessionPool('D:/elsewhere', 'codex')
  const hit = orchestrator._internal.matchSession('Worker4-复审线', pool)
  assert.equal(hit.session?.chatKey, 'codex-session-chat-36-1794305064633')
})

// —— 跨 provider 兜底（beta.41）——
// 复刻 gt-font-factory 实测：worker 实为 codex 会话且用户已在侧栏改名（如
// "Worker2-实现线"），指挥官被旧上下文误导传 provider:'claude'——claude 池
// 只有另一批从未改名的 session-orch 会话（"Worker2-R3"），双方各说各话；
// 更糟的是"无命中→自动新建"兜底会按新名在 claude 静默分裂出同名会话。

function registerCrossProviderDeps({ sent, aborted }) {
  const mk = (provider, sessions) => ({
    listProjectSessions: async () => sessions,
    runProgrammaticQuery: async (p) => { sent.push(p) },
    getRuntimeState: (k) => null,
    claimSession: async () => ({ ok: true }),
    abortSession: (k) => { aborted.push(k); return true },
    log: () => {},
  })
  orchestrator.registerOrchestratorProvider('claude', mk('claude', [
    { chatKey: 'session-orch-mwg52gkxgv9e', title: 'Worker2-R3', cliSessionId: 'uuid-w2r3', filePath: 'w2r3.jsonl', resumeAllowed: true, updatedAt: 200 },
  ]))
  orchestrator.registerOrchestratorProvider('codex', mk('codex', [
    { chatKey: 'codex-session-chat-34-1794304236225', title: 'Worker2-实现线', cliSessionId: '01a1c4df', filePath: 'rollout-34.jsonl', resumeAllowed: true, updatedAt: 300 },
  ]))
}

test('跨 provider 兜底（beta.41）: 传错 provider 时按改名后的新标题直接命中另一 provider 目标', async () => {
  const sent = []; const aborted = []
  registerCrossProviderDeps({ sent, aborted })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: 'Worker2-实现线', prompt: '继续实现', provider: 'claude',
  }, { cwd: 'D:/gt-font-factory', provider: 'claude', commander: { provider: 'codex', chatKey: 'cmd-commander' } })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.provider, 'codex', '按目标 provider 路由')
  assert.ok(parsed.crossProvider, '返回 crossProvider 标注')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].sessionId, 'codex-session-chat-34-1794304236225', '指令送达 codex 改名会话')
})

test('跨 provider 兜底（beta.41）: 另一 provider 仅有近似候选时报提示，不自动新建同名会话', async () => {
  const sent = []; const aborted = []
  registerCrossProviderDeps({ sent, aborted })
  // 覆盖 codex 池为两个同前缀"日志审计"的近似会话（prefix 多命中 → 歧义候选）
  orchestrator.registerOrchestratorProvider('codex', {
    listProjectSessions: async () => [
      { chatKey: 'codex-a1', title: '日志审计-主会话', resumeAllowed: true, updatedAt: 1 },
      { chatKey: 'codex-a2', title: '日志审计备份', resumeAllowed: true, updatedAt: 2 },
    ],
    runProgrammaticQuery: async (p) => { sent.push(p) },
    getRuntimeState: () => null, claimSession: async () => ({ ok: true }), abortSession: () => true, log: () => {},
  })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: '日志审计', prompt: 'x', provider: 'claude',
  }, { cwd: 'D:/gt-font-factory', provider: 'claude', commander: null })
  assert.equal(res.isError, true)
  const parsed = JSON.parse(res.content[0].text)
  assert.ok(parsed.crossProviderHint?.includes('codex'), '提示另一 provider 候选')
  assert.equal(sent.length, 0, '近似候选存在时不得自动新建（防同名分裂）')
})

test('跨 provider 兜底（beta.41）: status/stop 同样跟随目标 provider 路由', async () => {
  const sent = []; const aborted = []
  registerCrossProviderDeps({ sent, aborted })
  const st = await orchestrator.dispatchOrchestratorTool('orchestrate_status', {
    session: 'Worker2-实现线', provider: 'claude',
  }, { cwd: 'D:/gt-font-factory', provider: 'claude', commander: null })
  assert.equal(st.isError, false, st.content?.[0]?.text)
  assert.equal(JSON.parse(st.content[0].text).provider, 'codex')
  const stop = await orchestrator.dispatchOrchestratorTool('orchestrate_stop', {
    session: 'Worker2-实现线', provider: 'claude',
  }, { cwd: 'D:/gt-font-factory', provider: 'claude', commander: null })
  assert.equal(stop.isError, false, stop.content?.[0]?.text)
  assert.equal(JSON.parse(stop.content[0].text).stopped, false, '目标空闲返回 not-running（跨路由已生效，无报错）')
})

test('跨 provider 兜底（beta.41）: 显式 create:true 保持新建语义不跨', async () => {
  const sent = []; const aborted = []
  registerCrossProviderDeps({ sent, aborted })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: 'Worker2-实现线', prompt: 'x', provider: 'claude', create: true,
  }, { cwd: 'D:/gt-font-factory', provider: 'claude', commander: null })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.provider, 'claude', '显式 create 在指定 provider 新建')
  assert.equal(parsed.created, true)
  assert.ok(!parsed.crossProvider, '显式新建不跨 provider')
})

// —— orchestrate_rename_session（beta.42）——
// 指挥官 agent 实测反馈"没有暴露重命名会话的 MCP API，只有 list/send/
// status/stop/wait"——改名能力此前只接 UI（侧栏 IPC / 控制台面板），agent
// 无从调用。beta.42 把改名暴露为 MCP 工具：与侧栏改名同链路（SQLite
// title_source='user' + 登记表刷新），目标解析与 send 一致（跨 provider 兜底）。

test('rename 工具（beta.42）: SQLite 落用户级标题 + 登记表同步 + 跨 provider 兜底 + 快照立即生效', async () => {
  const sent = []; const aborted = []
  registerCrossProviderDeps({ sent, aborted })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'codex', chatKey: 'codex-session-chat-34-1794304236225', title: 'Worker2-实现线',
    cwd: 'D:/gt-font-factory', cliSessionId: '01a1c4df', filePath: 'rollout-34.jsonl',
    by: 'cmd-commander', byCwd: 'D:/gt-font-factory', updatedAt: 300,
  })
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-rename-tool-'))
  orchestrator._internal.setDbUserDataDirForTest(tmp)
  try {
    // 指挥官默认 claude（被旧上下文误导）→ 跨 provider 兜底命中 codex 改名目标
    const res = await orchestrator.dispatchOrchestratorTool('orchestrate_rename_session', {
      session: 'Worker2-实现线', title: '  Worker2-前端重构  ',
    }, { cwd: 'D:/gt-font-factory', provider: 'claude', commander: { provider: 'claude', chatKey: 'cmd-commander' } })
    assert.equal(res.isError, false, res.content?.[0]?.text)
    const parsed = JSON.parse(res.content[0].text)
    assert.equal(parsed.renamed, true)
    assert.equal(parsed.provider, 'codex', '跨 provider 兜底跟随目标 provider')
    assert.ok(parsed.crossProvider, '返回 crossProvider 标注')
    assert.equal(parsed.target.title, 'Worker2-前端重构', '标题去首尾空格')
    assert.equal(parsed.target.chatKeyTail, '1794304236225'.slice(-8))
    assert.equal(parsed.previousTitle, 'Worker2-实现线')
    assert.ok(!parsed.degraded, `SQLite 正常落库（got ${parsed.dbError || 'ok'}）`)

    // SQLite：sessions 表新标题 + title_source='user'（扫描合并优先于文件摘要）
    const { getDb } = require(path.join(__dirname, '..', 'packages/agent/electron/db'))
    const db = await getDb({ userDataDir: tmp })
    const rows = db.exec("SELECT title, title_source FROM sessions WHERE chat_key = 'codex-session-chat-34-1794304236225'")
    assert.equal(rows[0].values[0][0], 'Worker2-前端重构')
    assert.equal(rows[0].values[0][1], 'user', '用户级标题（与侧栏手动改名等价）')

    // 登记表同步：recent 列表 / 控制台快照立即显示新名
    const snapshot = await orchestrator.getOrchestratorPanelSnapshot('D:/gt-font-factory')
    assert.ok(snapshot.some(r => r.title === 'Worker2-前端重构'), '快照立即显示新名')
  } finally {
    orchestrator._internal.setDbUserDataDirForTest(null)
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('rename 工具（beta.42）: 参数校验 + 目标不存在报错 + allowWrite=false 拒绝', async () => {
  const sent = []; const aborted = []
  registerCrossProviderDeps({ sent, aborted })
  const ctx = { cwd: 'D:/gt-font-factory', provider: 'claude', commander: null }
  // title 缺失
  const noTitle = await orchestrator.dispatchOrchestratorTool('orchestrate_rename_session', {
    session: 'Worker2-实现线', title: '   ',
  }, ctx)
  assert.equal(noTitle.isError, true)
  // session 缺失
  const noSession = await orchestrator.dispatchOrchestratorTool('orchestrate_rename_session', {
    title: '新名',
  }, ctx)
  assert.equal(noSession.isError, true)
  // 两 provider 均无命中
  const miss = await orchestrator.dispatchOrchestratorTool('orchestrate_rename_session', {
    session: '不存在的会话', title: '新名',
  }, ctx)
  assert.equal(miss.isError, true)
  // write 工具受 allowWrite=false 约束（编排驱动 turn 断环）
  const blocked = await orchestrator.dispatchOrchestratorTool('orchestrate_rename_session', {
    session: 'Worker2-实现线', title: '新名',
  }, { ...ctx, allowWrite: false })
  assert.equal(blocked.isError, true)
})

// —— orchestrate_delete_session（beta.44）——
// 与控制台面板"删除"同链路：1) provider 侧 DELETE_SESSION_FILE 语义（dep
// deleteSessionArtifacts：transcript + 会话库记录 + 运行回收）；2) 注销编排
// 登记表 + 广播各窗口清内存 chats。agent 侧无 UI 两步确认 → confirm:true
// 强制门 + 运行中拒绝。

function registerDeleteDeps({ deletedFiles, runningKeys = [] }) {
  const mk = (provider, sessions) => ({
    listProjectSessions: async () => sessions,
    runProgrammaticQuery: async () => {},
    getRuntimeState: (k) => (runningKeys.includes(k) ? { running: true, runId: 'run-x', resultReceived: false } : null),
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    // 基线池无真实文件；真实删除语义由用例内联覆写（真实 fs + 真实 db）
    deleteSessionArtifacts: async () => { return false },
    log: () => {},
  })
  orchestrator.registerOrchestratorProvider('claude', mk('claude', [
    { chatKey: 'claude::cmd-delete-1111', title: '临时worker', cliSessionId: 'uuid-del', filePath: '', resumeAllowed: true, updatedAt: 50 },
  ]))
  orchestrator.registerOrchestratorProvider('codex', mk('codex', [
    { chatKey: 'codex-session-chat-77-1799999999999', title: '误建Worker', cliSessionId: 'cx-del', filePath: '', resumeAllowed: true, updatedAt: 60 },
  ]))
}

test('delete 工具（beta.44）: confirm 门 + 运行中拒绝 + 真删 transcript/db/登记表 + 跨 provider 跟随', async () => {
  const deletedFiles = []
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-delete-tool-'))
  const transcript = path.join(tmp, 'rollout-77.jsonl')
  fs.writeFileSync(transcript, '{"type":"session_meta"}\n')
  registerDeleteDeps({ deletedFiles })
  // 让 codex 目标携带真实 transcript 路径 + 登记表条目 + db 行
  orchestrator.registerOrchestratorProvider('codex', {
    listProjectSessions: async () => [
      { chatKey: 'codex-session-chat-77-1799999999999', title: '误建Worker', cliSessionId: 'cx-del', filePath: transcript, resumeAllowed: true, updatedAt: 60 },
    ],
    runProgrammaticQuery: async () => {},
    getRuntimeState: () => null,
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    deleteSessionArtifacts: async (fp) => {
      if (!fs.existsSync(fp)) return false
      fs.unlinkSync(fp); deletedFiles.push(fp)
      const { getDb, persistDb } = require(path.join(__dirname, '..', 'packages/agent/electron/db'))
      const { deleteSession } = require(path.join(__dirname, '..', 'packages/agent/electron/sessionRepository'))
      const db = await getDb({ userDataDir: tmp })
      deleteSession(db, 'codex-session-chat-77-1799999999999')
      await persistDb()
      return true
    },
    log: () => {},
  })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'codex', chatKey: 'codex-session-chat-77-1799999999999', title: '误建Worker',
    cwd: 'D:/gt-font-factory', cliSessionId: 'cx-del', filePath: transcript,
    by: 'cmd-commander', byCwd: 'D:/gt-font-factory', updatedAt: 60,
  })
  orchestrator._internal.setDbUserDataDirForTest(tmp)
  const ctx = { cwd: 'D:/gt-font-factory', provider: 'claude', commander: { provider: 'claude', chatKey: 'cmd-commander' } }
  try {
    // 1) confirm 缺失 → 拒绝（等价面板两步确认）
    const unconfirmed = await orchestrator.dispatchOrchestratorTool('orchestrate_delete_session', {
      session: '误建Worker',
    }, ctx)
    assert.equal(unconfirmed.isError, true)
    assert.match(unconfirmed.content[0].text, /confirm/)
    assert.ok(fs.existsSync(transcript), '未确认不得动文件')

    // 2) 运行中 → 拒绝（防孤儿进程；与面板删除同兜底）
    orchestrator.registerOrchestratorProvider('codex', {
      listProjectSessions: async () => [
        { chatKey: 'codex-session-chat-77-1799999999999', title: '误建Worker', cliSessionId: 'cx-del', filePath: transcript, resumeAllowed: true, updatedAt: 60 },
      ],
      runProgrammaticQuery: async () => {},
      getRuntimeState: () => ({ running: true, runId: 'run-99', resultReceived: false }),
      claimSession: async () => ({ ok: true }), abortSession: () => true,
      deleteSessionArtifacts: async () => true, log: () => {},
    })
    const busy = await orchestrator.dispatchOrchestratorTool('orchestrate_delete_session', {
      session: '误建Worker', confirm: true,
    }, ctx)
    assert.equal(busy.isError, true)
    assert.match(busy.content[0].text, /运行中/)
    assert.ok(fs.existsSync(transcript), '运行中不得动文件')

    // 3) 空闲 + confirm → 全链路删除（默认 claude 被误导 → 跨 provider 跟随 codex）
    orchestrator.registerOrchestratorProvider('codex', {
      listProjectSessions: async () => [
        { chatKey: 'codex-session-chat-77-1799999999999', title: '误建Worker', cliSessionId: 'cx-del', filePath: transcript, resumeAllowed: true, updatedAt: 60 },
      ],
      runProgrammaticQuery: async () => {},
      getRuntimeState: () => null,
      claimSession: async () => ({ ok: true }), abortSession: () => true,
      deleteSessionArtifacts: async (fp) => {
        if (!fs.existsSync(fp)) return false
        fs.unlinkSync(fp); deletedFiles.push(fp)
        const { getDb, persistDb } = require(path.join(__dirname, '..', 'packages/agent/electron/db'))
        const { deleteSession } = require(path.join(__dirname, '..', 'packages/agent/electron/sessionRepository'))
        const db = await getDb({ userDataDir: tmp })
        deleteSession(db, 'codex-session-chat-77-1799999999999')
        await persistDb()
        return true
      },
      log: () => {},
    })
    const res = await orchestrator.dispatchOrchestratorTool('orchestrate_delete_session', {
      session: '误建Worker', confirm: true,
    }, ctx)
    assert.equal(res.isError, false, res.content?.[0]?.text)
    const parsed = JSON.parse(res.content[0].text)
    assert.equal(parsed.deleted, true)
    assert.equal(parsed.provider, 'codex', '跨 provider 兜底跟随目标 provider')
    assert.ok(parsed.crossProvider)
    assert.equal(parsed.transcriptFileDeleted, true)
    assert.equal(parsed.registryRemoved, true)
    assert.ok(!fs.existsSync(transcript), 'transcript 文件真删')
    assert.deepEqual(deletedFiles, [transcript], 'deleteSessionArtifacts 恰好调用一次')
    // 登记表同步：快照不再包含该行
    const snapshot = await orchestrator.getOrchestratorPanelSnapshot('D:/gt-font-factory')
    assert.ok(!snapshot.some(r => r.chatKey === 'codex-session-chat-77-1799999999999'), '登记表行消失')
  } finally {
    orchestrator._internal.setDbUserDataDirForTest(null)
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('delete 工具（beta.44）: 参数校验 + 目标不存在报错 + allowWrite=false 拒绝（断环）', async () => {
  const deletedFiles = []
  registerDeleteDeps({ deletedFiles })
  const ctx = { cwd: 'D:/gt-font-factory', provider: 'claude', commander: null }
  // session 缺失
  const noSession = await orchestrator.dispatchOrchestratorTool('orchestrate_delete_session', {
    confirm: true,
  }, ctx)
  assert.equal(noSession.isError, true)
  // 两 provider 均无命中
  const miss = await orchestrator.dispatchOrchestratorTool('orchestrate_delete_session', {
    session: '不存在的会话', confirm: true,
  }, ctx)
  assert.equal(miss.isError, true)
  // write 工具受 allowWrite=false 约束（编排驱动 turn 断环：被编排的 worker 不得再删别人）
  const blocked = await orchestrator.dispatchOrchestratorTool('orchestrate_delete_session', {
    session: '临时worker', confirm: true,
  }, { ...ctx, allowWrite: false })
  assert.equal(blocked.isError, true)
  assert.deepEqual(deletedFiles, [], '任何拒绝路径都不得触碰文件')
})

// —— beta.45：codex 指挥官致盲三连修（汇报推送 provider 前缀 / 解析池隔离 / 派发秒败假成功）——
// 真实故障（2026-11-14，gt-font-factory）：beta.33 起汇报推送把 codex 指挥官
// （chatKey 实为 codex-session-* 前缀）误判为 claude，用 claude 执行器 resume
// codex uuid 秒败 40+ 次 → 指挥官全天收不到 worker 汇报；自救时 send(provider:
// 'claude') 又在"claude 池"命中 codex worker（登记表补池不分 provider）→ 错误
// 执行器 + sent:true 假成功 → 反复重发无果 → 弃 codex 换 claude 新建，全体漂移。
// 教训：本块全部使用真实格式 chatKey（codex-session-* / session-*）——此前的
// `codex::` 假格式恰与 beta.33 笔误互相吻合，导致缺陷逃过全部既有测试。

function registerBeta45Deps({ sent, running = {} } = {}) {
  const mk = (provider, sessions) => ({
    listProjectSessions: async () => sessions,
    // 模拟两侧 handle 的真实返回形状：claude resolve(exitCode)，codex resolve({ok})
    runProgrammaticQuery: async (p) => {
      sent.push({ provider, payload: p })
      return provider === 'claude' ? 0 : { ok: true, sessionId: p?.sessionId }
    },
    getRuntimeState: (k) => running[k] || null,
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: () => {},
  })
  orchestrator.registerOrchestratorProvider('claude', mk('claude', [])) // claude 侧本项目无会话（贴近当天现场）
  orchestrator.registerOrchestratorProvider('codex', mk('codex', [
    { chatKey: 'codex-session-chat-34-1794304236225', title: 'worker2', cliSessionId: '01a1c4df', filePath: 'rollout-34.jsonl', resumeAllowed: true, updatedAt: 300 },
  ]))
}

test('指挥官 provider 判定（beta.45）: codex-session- 前缀 → codex，session- 前缀 → claude', () => {
  const { commanderProviderOf } = orchestrator._internal
  assert.equal(commanderProviderOf('codex-session-chat-72-1792572075712'), 'codex', 'codex UI 建会话 chatKey')
  assert.equal(commanderProviderOf('codex-session-1783266317235-vvbt6l0b'), 'codex', 'codex 程序化 chatKey')
  assert.equal(commanderProviderOf('session-chat-239-1794627607941'), 'claude', 'claude UI 建会话 chatKey')
  assert.equal(commanderProviderOf('session-orch-mwg52gkxgv9e'), 'claude', 'claude 编排建 chatKey')
})

test('汇报推送路由（beta.45）: codex 指挥官的完成汇报走 codex 执行器，不再误入 claude', async () => {
  orchestrator._internal.clearPendingReportsForTest()
  const sent = []
  registerBeta45Deps({ sent })
  const commander = 'codex-session-chat-72-1792572075712'
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'codex', chatKey: 'codex-session-chat-34-1794304236225', title: 'worker2',
    cwd: 'D:/gt-font-factory', by: commander, byCwd: 'D:/gt-font-factory', notifyDone: true,
  })
  orchestrator._internal.queueOrchDoneReport({ sessionId: 'codex-session-chat-34-1794304236225' })
  await orchestrator._internal.flushOrchReports(commander)
  const toCommander = sent.filter(s => s.payload?.sessionId === commander)
  assert.equal(toCommander.length, 1, '汇报注入恰好一次')
  assert.equal(toCommander[0].provider, 'codex', 'codex 指挥官由 codex 执行器唤醒（修复前：claude 执行器 resume codex uuid 必败）')
  assert.equal(toCommander[0].payload?._orchestration?.report, true, 'report turn 断环豁免标记')
  orchestrator._internal.clearPendingReportsForTest()
})

test('解析池隔离（beta.45）: create:true + 显式 provider 不再命中登记表异 provider 同名会话', async () => {
  const sent = []
  registerBeta45Deps({ sent })
  const commander = { provider: 'codex', chatKey: 'codex-session-chat-72-1792572075712' }
  const ctx = { cwd: 'D:/gt-font-factory', provider: 'codex', commander }
  // 登记表预置 codex worker2（模拟此前编排过）——它不得混入"claude 池"
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'codex', chatKey: 'codex-session-chat-34-1794304236225', title: 'worker2',
    cwd: 'D:/gt-font-factory', by: commander.chatKey, byCwd: 'D:/gt-font-factory', notifyDone: true,
  })

  // create:true + 显式 provider:'claude'：模型明确要建 claude worker——池隔离后
  // claude 池无 worker2，直接按名新建 claude 会话（修复前：命中 codex worker2，
  // claude 执行器 resume codex uuid，sent:true 假成功）
  const created = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: 'Worker2', prompt: '你是 Worker2', provider: 'claude', create: true,
  }, ctx)
  assert.equal(created.isError, false, created.content?.[0]?.text)
  const createdBody = JSON.parse(created.content[0].text)
  assert.equal(createdBody.created, true)
  assert.equal(createdBody.provider, 'claude')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].provider, 'claude', '由 claude 执行器新建（不再错发 codex 会话）')
  assert.ok(String(sent[0].payload.sessionId).startsWith('session-orch'), '新建的是 claude chatKey')
  // 登记表旧 codex 条目未被覆盖（两个目标并存，各归各 provider）
  const targets = orchestrator._internal.getOrchestratedTargetsForTest()
  assert.equal(targets.get('codex-session-chat-34-1794304236225')?.provider, 'codex')
})

test('解析池隔离（beta.45）: 池空时跨 provider 兜底仍跟随目标真实 provider 送达', async () => {
  const sent = []
  registerBeta45Deps({ sent })
  const commander = { provider: 'codex', chatKey: 'codex-session-chat-72-1792572075712' }
  const ctx = { cwd: 'D:/gt-font-factory', provider: 'codex', commander }
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'codex', chatKey: 'codex-session-chat-34-1794304236225', title: 'worker2',
    cwd: 'D:/gt-font-factory', by: commander.chatKey, byCwd: 'D:/gt-font-factory', notifyDone: true,
  })

  // create 缺省（false）：claude 池（扫描空 + 无 claude 登记条目）未命中 +
  // codex 侧精确命中 → beta.41 兜底跟随真实 provider，codex 执行器送达
  // （指挥官传错 provider 也能到对的会话；池隔离不影响这条兜底链路）
  const crossed = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: 'worker2', prompt: '继续', provider: 'claude',
  }, ctx)
  assert.equal(crossed.isError, false, crossed.content?.[0]?.text)
  const crossBody = JSON.parse(crossed.content[0].text)
  assert.equal(crossBody.provider, 'codex', '跨 provider 兜底跟随目标真实 provider')
  assert.ok(crossBody.crossProvider, '带 crossProvider 标注')
  assert.equal(sent.filter(s => s.provider === 'codex').length, 1, '由 codex 执行器送达')
  assert.equal(sent.filter(s => s.provider === 'claude').length, 0, 'claude 执行器零调用')
})

test('派发秒败检测（beta.45）: 窗口内 CLI 秒退按失败上报，不再 sent:true 假成功', async () => {
  const { programmaticLaunchFailed, launchQueryWithStartupWindow, ORCH_DISPATCH_STARTUP_WINDOW_MS } = orchestrator._internal
  // 形状判定（claude resolve(exitCode) / codex resolve({ok,error})）
  assert.ok(programmaticLaunchFailed('claude', -1), 'claude exitCode -1 = 秒败（No conversation found 场景）')
  assert.equal(programmaticLaunchFailed('claude', 0), null, 'claude exitCode 0 = 正常秒完成')
  assert.equal(programmaticLaunchFailed('claude', undefined), null, 'interrupt stream-input 立即返回（undefined）不算败')
  assert.ok(programmaticLaunchFailed('codex', { ok: false, error: 'rollout missing' }), 'codex ok:false = 秒败')
  assert.equal(programmaticLaunchFailed('codex', { ok: true }), null, 'codex ok:true = 正常')
  assert.equal(programmaticLaunchFailed('codex', undefined), null, '形状缺失不算败')

  // 启动窗口集成：秒败 resolve 立即返回错误；正常秒完成返回 null；超窗返回 null
  const mkRt = (value) => ({ runProgrammaticQuery: async () => value, log: () => {} })
  assert.ok(await launchQueryWithStartupWindow(mkRt(-1), 'claude', { sessionId: 'x' }), 'claude 秒败 → 错误字符串')
  assert.ok(await launchQueryWithStartupWindow(mkRt({ ok: false, error: 'boom' }), 'codex', { sessionId: 'x' }), 'codex 秒败 → 错误字符串')
  assert.equal(await launchQueryWithStartupWindow(mkRt(0), 'claude', { sessionId: 'x' }), null, '正常秒完成 → null')
  assert.ok(ORCH_DISPATCH_STARTUP_WINDOW_MS > 0, '默认窗口常量在位')

  // 全链路：send 到已有会话，目标 run 秒退 → 指挥官拿到 isError 而非 sent:true
  const sentFail = []
  orchestrator.registerOrchestratorProvider('claude', {
    listProjectSessions: async () => [
      { chatKey: 'session-chat-239-1794627607941', title: '速查工具', cliSessionId: 'e2ba4545', filePath: 'w.jsonl', resumeAllowed: true, updatedAt: 1 },
    ],
    runProgrammaticQuery: async (p) => { sentFail.push(p); return -1 }, // CLI 秒退（resume 找不到会话）
    getRuntimeState: () => null, claimSession: async () => ({ ok: true }), abortSession: () => true, log: () => {},
  })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: '速查工具', prompt: '继续',
  }, { cwd: 'D:/gt-font-factory', provider: 'claude', commander: { provider: 'codex', chatKey: 'codex-session-chat-72-1792572075712' } })
  assert.equal(res.isError, true, '秒败必须如实报错')
  assert.match(res.content[0].text, /发送失败|立即退出/, `错误文本可读：${res.content[0].text.slice(0, 120)}`)
  assert.equal(sentFail.length, 1, '目标 run 确实被启动过一次')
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

    // allowWrite=true → 全量（beta.42 起含 orchestrate_rename_session；orchestrate_wait 已移除）
    const rw = await rpcCall(bridge.port, bridge.token, { op: '__list_tools', allowWrite: true })
    const rwTools = JSON.parse(rw.body.content[0].text)
    assert.equal(rwTools.length, 6)
    assert.ok(rwTools.some(t => t.name === 'orchestrate_rename_session'))
    assert.ok(rwTools.some(t => t.name === 'orchestrate_delete_session'))
    assert.equal(rwTools.some(t => t.name === 'orchestrate_wait'), false)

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

test('panel snapshot: 透传模型与思考强度（运行态优先，否则持久偏好，缺省空串）及面板渲染', async () => {
  orchestrator.registerOrchestratorProvider('claude', {
    listProjectSessions: async () => CLAUDE_SESSIONS,
    runProgrammaticQuery: async () => {},
    getRuntimeState: (k) => (k === 'claude::live-1'
      ? { running: true, resultReceived: false, runId: 'r-live', model: 'claude-opus-4-6', effort: 'max' }
      : null),
    getSessionPreference: async (k) => {
      if (k === 'claude::live-1') return { model: 'claude-sonnet-4-6', effort: 'low' }
      if (k === 'claude::pref-2') return { model: 'claude-haiku-4-5', effort: 'medium' }
      return null
    },
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: () => {},
  })
  orchestrator.registerOrchestratorProvider('codex', {
    listProjectSessions: async () => CODEX_SESSIONS,
    runProgrammaticQuery: async () => {},
    getRuntimeState: () => null,
    getSessionPreference: async () => null,
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: () => {},
  })

  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::live-1', title: '运行中子会话',
    cwd: 'D:/proj', by: 'console', byCwd: 'D:/proj', updatedAt: 300,
  })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'claude', chatKey: 'claude::pref-2', title: '偏好回退子会话',
    cwd: 'D:/proj', by: 'console', byCwd: 'D:/proj', updatedAt: 200,
  })
  orchestrator._internal.recordOrchestratedTarget({
    provider: 'codex', chatKey: 'codex::empty-3', title: '无模型子会话',
    cwd: 'D:/proj', by: 'console', byCwd: 'D:/proj', updatedAt: 100,
  })

  const rows = await orchestrator.getOrchestratorPanelSnapshot('D:/proj')
  assert.equal(rows.length, 3)

  const liveRow = rows.find(r => r.chatKey === 'claude::live-1')
  assert.equal(liveRow.model, 'claude-opus-4-6', '运行态 model 优先于持久化偏好')
  assert.equal(liveRow.effort, 'max', '运行态 effort 优先于持久化偏好')

  const prefRow = rows.find(r => r.chatKey === 'claude::pref-2')
  assert.equal(prefRow.model, 'claude-haiku-4-5', '空闲时回退持久化偏好 model')
  assert.equal(prefRow.effort, 'medium', '空闲时回退持久化偏好 effort')

  const emptyRow = rows.find(r => r.chatKey === 'codex::empty-3')
  assert.equal(emptyRow.model, '', '缺省 model 返回空串')
  assert.equal(emptyRow.effort, '', '缺省 effort 返回空串')

  // Verify OrchestratorPanel SFC compiles cleanly and renders model pill cleanly
  const { checkStyle, checkTemplate } = await import('./helpers/sfc-ssr.mjs')
  const rel = 'packages/agent/src/components/agentCommon/OrchestratorPanel.vue'
  const checked = checkTemplate(rel, 'orchestrator-panel-model-tpl')
  checkStyle(checked.descriptor, checked.descriptor.filename, 'orchestrator-panel-model-style')
  const panelSrc = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8')
  assert.match(panelSrc, /orch-card__model/)
  assert.match(panelSrc, /shortModelName\(row\.model\)/)
  assert.match(panelSrc, /effortLabelKey/)
})
