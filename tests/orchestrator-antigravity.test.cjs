'use strict'

// Antigravity P3：orchestrator 层只注入 mock dep，不触真实 agy / Electron / SQLite。
// 真实 ACP 与生产入口由 tests/e2e/smoke-antigravity-p3.cjs 验证。

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test, beforeEach, after } = require('node:test')

const orchestrator = require('../packages/agent/electron/shared/orchestrator')
const {
  PROVIDERS,
  _internal: core,
} = orchestrator
const { extractLastAssistantSummary } = require('../packages/agent/electron/sessionTitleUtils')
const provider = require('../packages/agent/electron/providers/antigravity')
const { readAntigravityTranscriptUsage } = require('../packages/agent/electron/antigravity/usageNormalizer')
const { buildCodebuddyCliArgs } = require('../packages/agent/electron/codebuddy/cliTransport')

const DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-orch-db-'))
core.setDbUserDataDirForTest(DB_DIR)

beforeEach(() => {
  core.clearOrchestratedTargetsForTest()
  core.clearPendingReportsForTest()
  core.clearDispatchQueuesForTest()
})

after(() => {
  core.clearPendingReportsForTest()
  core.clearDispatchQueuesForTest()
  fs.rmSync(DB_DIR, { recursive: true, force: true })
})

const AG_SESSION = {
  chatKey: 'antigravity-session-11111111-1111-4111-8111-111111111111',
  title: 'Antigravity Worker',
  cliSessionId: '11111111-1111-4111-8111-111111111111',
  filePath: 'ag-worker.jsonl',
  cwd: 'D:/proj-ag',
  updatedAt: 500,
}

function registerAntigravityDep({ sessions = [], runtime = null, launched = [], aborted = [], deleted = [], renamed = [] } = {}) {
  orchestrator.registerOrchestratorProvider('antigravity', {
    listProjectSessions: async () => sessions.map(item => ({ resumeAllowed: true, ...item })),
    runProgrammaticQuery: async payload => {
      launched.push(payload)
      return { accepted: true, runId: 'ag-mock-1' }
    },
    getRuntimeState: chatKey => (typeof runtime === 'function' ? runtime(chatKey) : runtime),
    claimSession: async () => ({ ok: true }),
    abortSession: chatKey => { aborted.push(chatKey); return true },
    deleteSessionArtifacts: async filePath => { deleted.push(filePath); return true },
    onSessionRenamed: info => { renamed.push(info) },
    log: () => {},
  })
  return { launched, aborted, deleted, renamed }
}

function registerFallbackDeps({ claude = [], codex = [], codebuddy = [], antigravity = [] } = {}) {
  const calls = { claude: [], codex: [], codebuddy: [], antigravity: [] }
  const listed = { claude: 0, codex: 0, codebuddy: 0, antigravity: 0 }
  const sessions = { claude, codex, codebuddy, antigravity }
  for (const id of PROVIDERS) {
    orchestrator.registerOrchestratorProvider(id, {
      listProjectSessions: async () => {
        listed[id] += 1
        return (sessions[id] || []).map(item => ({ resumeAllowed: true, ...item }))
      },
      runProgrammaticQuery: async payload => { calls[id].push(payload); return { accepted: true } },
      getRuntimeState: () => null,
      claimSession: async () => ({ ok: true }),
      log: () => {},
    })
  }
  return { calls, listed }
}

const ctx = (providerId = 'antigravity') => ({
  cwd: 'D:/proj-ag', provider: providerId,
  commander: { provider: 'claude', chatKey: 'session-ag-commander', cwd: 'D:/proj-ag' },
})
const body = result => JSON.parse(result.content[0].text)

test('注册项派生 PROVIDERS、zod enum、工具目录与 dep loader', () => {
  assert.deepEqual(PROVIDERS, ['claude', 'codex', 'codebuddy', 'antigravity'])
  assert.equal(provider.orchestration.legacyFallback, false)
  assert.equal(provider.orchestration.fallbackScope, 'all')
  assert.equal(provider.orchestration.startupWindowMs, 8000)
  assert.equal(typeof provider.orchestration.deps, 'function')
  const specs = core.buildToolSpecs()
  const send = specs.find(item => item.name === 'orchestrate_send')
  assert.equal(send.inputSchema.provider.safeParse('antigravity').success, true)
  assert.equal(send.inputSchema.provider.safeParse('unknown-provider').success, false)
  for (const mode of ['default', 'accept-edits', 'auto', 'plan']) {
    assert.equal(send.inputSchema.run_mode.safeParse(mode).success, true)
  }
  assert.equal(send.inputSchema.run_mode.safeParse('auto').success, true)
  assert.equal(send.inputSchema.run_mode.safeParse('plan_mode').success, true, 'Claude 面板计划档别名也可跨 provider 映射')
  assert.match(send.description, /claude\/codex\/codebuddy\/antigravity/)
  assert.match(send.description, /auto/)
  assert.match(specs[0].inputSchema.provider.description, /antigravity=Antigravity 会话/)
})

test('chatKey 前缀与编排新建中缀闭环', () => {
  const key = core.createChatKeyForOrchestration('antigravity')
  assert.match(key, /^session-orch-ag-[0-9a-z]{12,}$/)
  assert.equal(core.inferProviderFromChatKey(key), 'antigravity')
  assert.equal(core.inferProviderFromChatKey(AG_SESSION.chatKey), 'antigravity')
  assert.equal(core.inferProviderFromChatKey('session-orch-cbb-abc123'), 'codebuddy', '旧前缀不混淆')
  assert.equal(core.commanderProviderOf(key), 'antigravity')
})

test('accepted 返回形状与 8 秒启动窗口沿用 WorkBuddy 档位', async t => {
  assert.equal(core.programmaticLaunchFailed('antigravity', { accepted: true }), null)
  assert.match(core.programmaticLaunchFailed('antigravity', {
    accepted: false, reason: 'AGY_NOT_READY', error: 'proxy unavailable',
  }), /AGY_NOT_READY — proxy unavailable/)
  assert.match(core.programmaticLaunchFailed('antigravity', {
    accepted: false, reason: 'session_already_running',
  }), /会话已在运行中/)
  assert.equal(core.startupWindowMsOf('antigravity'), 8000)
  assert.equal(core.startupWindowMsOf('claude'), 3000)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = core.launchQueryWithStartupWindow({
    log() {},
    runProgrammaticQuery: () => new Promise(resolve => setTimeout(
      () => resolve({ accepted: false, reason: 'AGY_NOT_READY', error: 'not ready' }), 4000)),
  }, 'antigravity', { sessionId: AG_SESSION.chatKey })
  t.mock.timers.tick(4100)
  assert.equal(await pending, '目标会话拒绝接收指令：AGY_NOT_READY — not ready')
})

test('toolSend 缺省 run_mode 取 antigravity 默认宿主 auto 并登记目标', async () => {
  const { launched } = registerAntigravityDep({ sessions: [AG_SESSION] })
  const result = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: AG_SESSION.title, prompt: '实现 P3', provider: 'antigravity',
  }, ctx())
  assert.equal(result.isError, false, result.content[0].text)
  assert.equal(body(result).provider, 'antigravity')
  assert.equal(launched.length, 1)
  assert.equal(launched[0].runMode, 'auto')
  assert.equal(launched[0].cliSessionId, undefined, '身份只经 _orchestration.target 传递')
  assert.equal(launched[0]._orchestration.target.cliSessionId, AG_SESSION.cliSessionId)
  assert.equal(core.getOrchestratedTargetsForTest().get(AG_SESSION.chatKey).provider, 'antigravity')
})

test('编排意图统一映射到 Claude / AGY / WorkBuddy 三档与两档原生字段', () => {
  const cases = [
    ['edit_automatically', 'auto'], ['auto', 'auto'], ['accept-edits', 'auto'],
    ['ask_before_edits', 'ask'], ['default', 'ask'], ['readonly', 'ask'],
    ['plan', 'plan'], ['plan_mode', 'plan'],
  ]
  for (const [value, intent] of cases) assert.equal(core.runModeIntent(value), intent)
  for (const value of ['edit_automatically', 'auto', 'accept-edits']) {
    assert.deepEqual(core.mapOrchestrationRunMode('claude', value), { payload: { runMode: 'edit_automatically' } })
    assert.deepEqual(core.mapOrchestrationRunMode('antigravity', value).payload, { runMode: 'auto' })
    assert.deepEqual(core.mapOrchestrationRunMode('codebuddy', value), { payload: { permissionMode: 'auto' } })
  }
  for (const value of ['ask_before_edits', 'default', 'readonly']) {
    assert.deepEqual(core.mapOrchestrationRunMode('claude', value), { payload: { runMode: 'ask_before_edits' } })
    assert.deepEqual(core.mapOrchestrationRunMode('antigravity', value), { payload: { runMode: 'default' } })
    assert.deepEqual(core.mapOrchestrationRunMode('codebuddy', value), { payload: { permissionMode: 'readonly' } })
  }
  assert.deepEqual(core.mapOrchestrationRunMode('claude', 'plan'), { payload: { runMode: 'plan' } })
  assert.deepEqual(core.mapOrchestrationRunMode('claude', 'plan_mode'), { payload: { runMode: 'plan' } })
  assert.deepEqual(core.mapOrchestrationRunMode('antigravity', 'plan'), { payload: { runMode: 'plan' } })
  assert.deepEqual(core.mapOrchestrationRunMode('codebuddy', 'plan'), { payload: { permissionMode: 'readonly' } })
})

test('未知执行模式明确报错，不静默回退默认档位', () => {
  for (const providerId of ['claude', 'antigravity', 'codebuddy']) {
    const result = core.mapOrchestrationRunMode(providerId, 'definitely-invalid')
    assert.match(result.error, /definitely-invalid/)
    assert.match(result.error, new RegExp(providerId))
    assert.equal(result.payload, undefined)
  }
})

test('WorkBuddy 原生 permissionMode 最终映射到真实 CLI 参数', () => {
  for (const value of ['edit_automatically', 'auto', 'accept-edits']) {
    const { payload } = core.mapOrchestrationRunMode('codebuddy', value)
    const args = buildCodebuddyCliArgs(payload)
    assert.ok(args.includes('-y'), `${value} 应启用 CLI 自动执行`)
    assert.equal('runMode' in payload, false)
  }
  for (const value of ['ask_before_edits', 'default', 'readonly', 'plan']) {
    const { payload } = core.mapOrchestrationRunMode('codebuddy', value)
    const args = buildCodebuddyCliArgs(payload)
    assert.deepEqual(args, ['-p', '--output-format', 'stream-json'])
    assert.equal(args.includes('-y'), false, `${value} 应保持只读/逐步确认`)
  }
})

test('toolSend 将跨 provider 编排意图映射为 AGY 原生 runMode，绝不透传 Claude 枚举', async () => {
  const { launched } = registerAntigravityDep({ sessions: [AG_SESSION] })
  const cases = [
    [undefined, 'auto'],
    ['edit_automatically', 'auto'],
    ['ask_before_edits', 'default'],
    ['accept-edits', 'auto'],
    ['plan', 'plan'],
  ]
  for (const [intent, expected] of cases) {
    const result = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
      session: AG_SESSION.title, prompt: `intent:${intent}`, provider: 'antigravity',
      ...(intent === undefined ? {} : { run_mode: intent }),
    }, ctx('claude'))
    assert.equal(result.isError, false, result.content[0].text)
    const payload = launched.at(-1)
    assert.equal(payload.runMode, expected)
    assert.equal('permissionMode' in payload, false)
    assert.notEqual(payload.runMode, 'edit_automatically')
    assert.notEqual(payload.runMode, 'ask_before_edits')
  }
  const before = launched.length
  const invalid = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: AG_SESSION.title, prompt: 'bad mode', provider: 'antigravity', run_mode: 'not-a-mode',
  }, ctx())
  assert.equal(invalid.isError, true)
  assert.match(invalid.content[0].text, /run_mode|not-a-mode|执行模式/)
  assert.equal(launched.length, before, '非法模式在启动目标前失败')
})

test('toolSend 显式 plan 与 create 均走 antigravity 档位', async () => {
  const { launched } = registerAntigravityDep({ sessions: [AG_SESSION] })
  await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: AG_SESSION.title, prompt: '先规划', run_mode: 'plan', provider: 'antigravity',
  }, ctx())
  const created = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: '新 AG Worker', prompt: '开工', create: true, run_mode: 'default', provider: 'antigravity',
  }, ctx())
  assert.equal(created.isError, false, created.content[0].text)
  assert.equal(launched[0].runMode, 'plan')
  assert.equal(launched[1].runMode, 'default', '显式询问档位不被默认 auto 改写')
  assert.match(launched[1].sessionId, /^session-orch-ag-/)
  assert.equal(launched[1].sessionName, '新 AG Worker')
})

test('image_paths 经 orchestrator 透传，由 dep 转 ACP image block', async () => {
  const image = path.join(os.tmpdir(), `ag-orch-${Date.now()}.png`)
  fs.writeFileSync(image, 'png')
  try {
    const { launched } = registerAntigravityDep({ sessions: [AG_SESSION] })
    const result = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
      session: AG_SESSION.title, prompt: '看图', image_paths: [image], provider: 'antigravity',
    }, ctx())
    assert.equal(result.isError, false, result.content[0].text)
    assert.deepEqual(launched[0].imagePaths, [image])
  } finally {
    fs.rmSync(image, { force: true })
  }
})

test('legacy claude/codex 回退不查询 antigravity 池', async () => {
  for (const id of ['claude', 'codex']) {
    core.clearOrchestratedTargetsForTest()
    const { calls, listed } = registerFallbackDeps({ antigravity: [AG_SESSION] })
    const result = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
      session: AG_SESSION.title, prompt: 'legacy', provider: id,
    }, ctx(id))
    assert.equal(result.isError, false, result.content[0].text)
    assert.equal(body(result).provider, id, '仍按 legacy 语义自动新建，不跨到 antigravity')
    assert.equal(listed.antigravity, 0)
    assert.equal(calls.antigravity.length, 0)
    assert.equal(listed.codebuddy, 0)
  }
})

test('非 legacy antigravity 回退使用全集并可路由到 codebuddy', async () => {
  const target = {
    chatKey: 'codebuddy-session-legacy-worker', title: 'WorkBuddy Legacy',
    cliSessionId: 'legacy-worker', filePath: 'legacy.jsonl', cwd: 'D:/proj-ag',
  }
  const { calls, listed } = registerFallbackDeps({ codebuddy: [target] })
  const result = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: target.title, prompt: 'x', provider: 'antigravity',
  }, ctx())
  assert.equal(result.isError, false, result.content[0].text)
  assert.equal(body(result).provider, 'codebuddy')
  assert.equal(calls.codebuddy[0].sessionId, target.chatKey)
  assert.equal('runMode' in calls.codebuddy[0], false)
  assert.equal(listed.claude, 1)
  assert.equal(listed.codex, 1)
  assert.equal(listed.codebuddy, 1)
})

test('codebuddy 回退也能唯一命中 antigravity，且缺省档不串 provider', async () => {
  const { calls } = registerFallbackDeps({ antigravity: [AG_SESSION] })
  const result = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: AG_SESSION.title, prompt: 'x', provider: 'codebuddy',
  }, ctx('codebuddy'))
  assert.equal(result.isError, false, result.content[0].text)
  assert.equal(body(result).provider, 'antigravity')
  assert.equal(calls.antigravity[0].runMode, 'auto')
})

test('全集回退多个精确命中仍报歧义，不自动新建', async () => {
  const duplicate = { chatKey: 'session-duplicate', title: AG_SESSION.title, resumeAllowed: true }
  const { calls } = registerFallbackDeps({ claude: [duplicate], antigravity: [AG_SESSION] })
  const result = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: AG_SESSION.title, prompt: 'x', provider: 'codebuddy',
  }, ctx('codebuddy'))
  assert.equal(result.isError, true)
  assert.match(body(result).crossProviderHint, /多个 provider 均命中/)
  assert.equal(calls.claude.length + calls.antigravity.length + calls.codebuddy.length, 0)
})

test('status / stop 使用 antigravity runtime 与 abort dep；内部等待保留但 wait 工具已移除', async () => {
  let running = true
  const runtime = () => (running ? { running: true, runId: 'ag-1', resultReceived: false, model: 'gemini' } : null)
  const { aborted } = registerAntigravityDep({ sessions: [AG_SESSION], runtime })
  const status = await orchestrator.dispatchOrchestratorTool('orchestrate_status', {
    session: AG_SESSION.title, provider: 'antigravity',
  }, ctx())
  assert.equal(body(status).sessions[0].running, true)
  assert.equal(body(status).sessions[0].state.model, 'gemini')
  const waiting = core.waitForChatKeys([AG_SESSION.chatKey], 5000, 'antigravity')
  setTimeout(() => orchestrator.notifyOrchestratorTurnDone({ sessionId: AG_SESSION.chatKey, reason: 'completed' }), 20)
  assert.equal((await waiting)[0].reason, 'completed')
  const stopped = await orchestrator.dispatchOrchestratorTool('orchestrate_stop', {
    session: AG_SESSION.title, provider: 'antigravity',
  }, ctx())
  assert.equal(body(stopped).stopped, true)
  assert.deepEqual(aborted, [AG_SESSION.chatKey])
  running = false
  const removed = await orchestrator.dispatchOrchestratorTool('orchestrate_wait', {
    sessions: [AG_SESSION.title], provider: 'antigravity',
  }, ctx())
  assert.equal(removed.isError, true)
  assert.match(removed.content[0].text, /未知编排工具 "orchestrate_wait"/)
})

test('panel stop 在 ACP 扫描期间不得丢失入口仍 running 的 abort', async () => {
  let live = true
  let scans = 0
  const aborted = []
  orchestrator.registerOrchestratorProvider('antigravity', {
    listProjectSessions: async () => { scans += 1; live = false; return [AG_SESSION] },
    runProgrammaticQuery: async () => ({ accepted: true }),
    getRuntimeState: () => (live ? { running: true, runId: 'agy-race', resultReceived: false } : null),
    claimSession: async () => ({ ok: true }),
    abortSession: chatKey => { aborted.push(chatKey); live = false; return true },
    log() {},
  })
  core.recordOrchestratedTarget({ ...AG_SESSION, provider: 'antigravity', by: 'console', byCwd: AG_SESSION.cwd })
  assert.equal((await orchestrator.getOrchestratorPanelSnapshot(AG_SESSION.cwd))[0].running, true)
  const result = await orchestrator.dispatchOrchestratorPanelStop({
    cwd: AG_SESSION.cwd, session: AG_SESSION.chatKey.slice(-8), provider: 'antigravity',
  })
  assert.equal(body(result).stopped, true)
  assert.deepEqual(aborted, [AG_SESSION.chatKey])
  assert.equal(scans, 0)
})

test('stop 不把 provider 拒绝 abort 误报为成功', async () => {
  const aborted = []
  orchestrator.registerOrchestratorProvider('antigravity', {
    listProjectSessions: async () => [AG_SESSION],
    runProgrammaticQuery: async () => ({ accepted: true }),
    getRuntimeState: () => ({ running: true, runId: 'agy-finalizing', resultReceived: false }),
    claimSession: async () => ({ ok: true }),
    abortSession: chatKey => { aborted.push(chatKey); return false },
    log() {},
  })
  core.recordOrchestratedTarget({ ...AG_SESSION, provider: 'antigravity', by: 'console', byCwd: AG_SESSION.cwd })
  const result = await orchestrator.dispatchOrchestratorPanelStop({
    cwd: AG_SESSION.cwd, session: AG_SESSION.chatKey, provider: 'antigravity',
  })
  assert.equal(body(result).stopped, false)
  assert.equal(body(result).reason, 'abort-rejected')
  assert.deepEqual(aborted, [AG_SESSION.chatKey])
})

test('busy queue 在 done 后出队；interrupt 如实报 ACP 不支持', async () => {
  let running = true
  const { launched } = registerAntigravityDep({
    sessions: [AG_SESSION],
    runtime: () => (running ? { running: true, runId: 'ag-q', resultReceived: false } : null),
  })
  const rejected = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: AG_SESSION.title, prompt: '插队', when_busy: 'interrupt', provider: 'antigravity',
  }, ctx())
  assert.equal(rejected.isError, true)
  assert.match(body(rejected).error, /ACP session\/prompt 单轮串行/)
  const queued = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: AG_SESSION.title, prompt: '排队', when_busy: 'queue', provider: 'antigravity',
  }, ctx())
  assert.equal(body(queued).queued, true)
  running = false
  orchestrator.notifyOrchestratorTurnDone({ sessionId: AG_SESSION.chatKey, reason: 'completed' })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(launched.length, 1)
  assert.equal(launched[0].runMode, 'auto')
})

test('rename 与 delete 复用统一编排工具', async () => {
  const { deleted } = registerAntigravityDep({ sessions: [AG_SESSION] })
  core.recordOrchestratedTarget({
    provider: 'antigravity', chatKey: AG_SESSION.chatKey, title: AG_SESSION.title,
    cwd: AG_SESSION.cwd, by: 'cmd', byCwd: AG_SESSION.cwd,
  })
  const renamed = await orchestrator.dispatchOrchestratorTool('orchestrate_rename_session', {
    session: AG_SESSION.title, title: 'AG Worker Renamed', provider: 'antigravity',
  }, ctx())
  assert.equal(renamed.isError, false, renamed.content[0].text)
  assert.equal(core.getOrchestratedTargetsForTest().get(AG_SESSION.chatKey).title, 'AG Worker Renamed')
  const removed = await orchestrator.dispatchOrchestratorTool('orchestrate_delete_session', {
    session: AG_SESSION.chatKey.slice(-8), confirm: true, provider: 'antigravity',
  }, ctx())
  assert.equal(removed.isError, false, removed.content[0].text)
  assert.deepEqual(deleted, [AG_SESSION.filePath])
  assert.equal(core.getOrchestratedTargetsForTest().has(AG_SESSION.chatKey), false)
})

test('完成推送带 [antigravity]，antigravity 指挥官按前缀与 accept-edits 档路由', async () => {
  const reports = []
  registerAntigravityDep({ launched: reports })
  const commander = 'antigravity-session-commander-123456'
  core.recordOrchestratedTarget({
    provider: 'antigravity', chatKey: AG_SESSION.chatKey, title: AG_SESSION.title,
    cwd: AG_SESSION.cwd, by: commander, byCwd: AG_SESSION.cwd, notifyDone: true,
  })
  core.queueOrchDoneReport({ sessionId: AG_SESSION.chatKey, reason: 'completed' })
  await core.flushOrchReports(commander)
  assert.equal(reports.length, 1)
  assert.match(reports[0].prompt, /\[antigravity\] Antigravity Worker/)
  assert.equal(reports[0].sessionId, commander)
  assert.equal(reports[0].runMode, 'auto')
  assert.equal(reports[0]._orchestration.report, true)
})

test('官方 transcript 标题与首页 usage 复用 P1 归一', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-summary-'))
  const file = path.join(dir, 'transcript_full.jsonl')
  try {
    fs.writeFileSync(file, [
      JSON.stringify({ type: 'PLANNER_RESPONSE', content: '第一版', input_tokens: 4, output_tokens: 1 }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', content: '最终回复\n第二行', input_tokens: 10, cache_creation_tokens: 3, cache_read_tokens: 8, output_tokens: 2, created_at: '2026-12-16T00:00:00Z' }),
    ].join('\n'))
    assert.equal(extractLastAssistantSummary(file, 'antigravity'), '最终回复 第二行')
    const row = readAntigravityTranscriptUsage({
      type: 'PLANNER_RESPONSE', input_tokens: 10, cache_creation_tokens: 3,
      cache_read_tokens: 8, output_tokens: 2, created_at: '2026-12-16T00:00:00Z',
    })
    assert.deepEqual(row, {
      ts: '2026-12-16T00:00:00Z', input: 13, output: 2, cacheRead: 8, cacheCreation: 3,
    })
    assert.equal(readAntigravityTranscriptUsage({ type: 'USER_INPUT', input_tokens: 99 }), null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('homeMetrics 真扫描官方 brain 并纳入今日与趋势汇总', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-home-metrics-'))
  const { getAntigravityTranscriptPath } = require('../packages/agent/electron/antigravity/historyReader')
  const homeMetrics = require('../packages/agent/electron/homeMetrics')
  t.mock.method(os, 'homedir', () => home)
  homeMetrics.__test__.resetDateScanStateForTest()
  try {
    const transcript = getAntigravityTranscriptPath('metrics-session')
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, `${JSON.stringify({
      type: 'PLANNER_RESPONSE', created_at: new Date().toISOString(),
      input_tokens: 10, cache_creation_tokens: 3, cache_read_tokens: 8, output_tokens: 2,
    })}\n`)
    const stats = await homeMetrics.getTodayStats()
    assert.deepEqual(stats.antigravity, {
      inputTokens: 13, outputTokens: 2, cacheReadTokens: 8, cacheCreationTokens: 3,
      costUsd: 0, sessionCount: 1,
    })
    const [today] = await homeMetrics.getTokenTrend(1)
    assert.equal(today.antigravityInput, 13)
    assert.equal(today.antigravityOutput, 2)
    assert.equal(today.antigravityCacheRead, 8)
    assert.equal(today.antigravityCacheCreation, 3)
  } finally {
    homeMetrics.__test__.resetDateScanStateForTest()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('sessionIndex 与 homeMetrics 声明覆盖统一 Tab 和官方 transcript 布局', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-panel-'))
  try {
    assert.equal(provider.sessionIndex.panelStateFile(dir), path.join(dir, 'antigravity', 'panel-state.json'))
    assert.match(provider.homeMetrics.transcript.root(), /antigravity-cli[\\/]brain$/)
    assert.equal(provider.homeMetrics.transcript.depth, 3)
    assert.equal(provider.homeMetrics.transcript.scanMode, 'tail')
    assert.equal(provider.homeMetrics.estimateCost(1, 2, 3, 4), 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('create:true 指定中文会话名后锁定为用户级标题，不被 ACP 自动英文摘要覆盖，后续 status/list/rename 仍按中文名命中', async () => {
  const { getDb } = require('../packages/agent/electron/db')
  const { getSession } = require('../packages/agent/electron/sessionRepository')
  const scanned = []
  const { launched } = registerAntigravityDep({ sessions: scanned })

  const created = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: '修复-Claude权限卡死',
    prompt: '请修复权限弹窗卡死',
    create: true,
    provider: 'antigravity',
  }, ctx())
  assert.equal(created.isError, false, created.content[0].text)
  const createdKey = launched[0].sessionId
  assert.match(createdKey, /^session-orch-ag-/)
  assert.equal(body(created).target.title, '修复-Claude权限卡死')
  assert.equal(body(created).target.chatKeyTail, createdKey.slice(-8))
  assert.equal(launched[0]._orchestration.target.titleSource, 'user')

  const db = await getDb({ userDataDir: DB_DIR })
  const dbRecord = getSession(db, createdKey, { registryFallback: false })
  assert.equal(dbRecord?.title, '修复-Claude权限卡死')
  assert.equal(dbRecord?.titleSource, 'user')

  // 模拟首轮结束后扫描池带回同 chatKey 但被 CLI 自动摘要改成英文标题
  scanned.push({
    chatKey: createdKey,
    cliSessionId: '33333333-3333-4333-8333-333333333333',
    title: 'Fix Claude Code Tool Hang',
    filePath: 'ag-auto-title.jsonl',
    cwd: 'D:/proj-ag',
    updatedAt: 900,
  })

  const status = await orchestrator.dispatchOrchestratorTool('orchestrate_status', {
    session: '修复-Claude权限卡死',
    provider: 'antigravity',
  }, ctx())
  assert.equal(status.isError, false, status.content[0].text)
  assert.equal(body(status).sessions[0].chatKeyTail, createdKey.slice(-8))
  assert.equal(body(status).sessions[0].title, '修复-Claude权限卡死')

  const listed = await orchestrator.dispatchOrchestratorTool('orchestrate_list_sessions', {
    provider: 'antigravity',
  }, ctx())
  assert.equal(listed.isError, false, listed.content[0].text)
  const hit = body(listed).sessions.find(item => item.chatKeyTail === createdKey.slice(-8))
  assert.equal(hit?.title, '修复-Claude权限卡死')

  const renamed = await orchestrator.dispatchOrchestratorTool('orchestrate_rename_session', {
    session: '修复-Claude权限卡死',
    title: '修复-Claude权限卡死-已完成',
    provider: 'antigravity',
  }, ctx())
  assert.equal(renamed.isError, false, renamed.content[0].text)

  const statusAfterRename = await orchestrator.dispatchOrchestratorTool('orchestrate_status', {
    session: '修复-Claude权限卡死-已完成',
    provider: 'antigravity',
  }, ctx())
  assert.equal(statusAfterRename.isError, false, statusAfterRename.content[0].text)
  assert.equal(body(statusAfterRename).sessions[0].title, '修复-Claude权限卡死-已完成')
})

test('notifyOrchestratorTurnDone 回填 cliSessionId/filePath，且 orchestrate_rename_session / 面板改名同步通知 provider 并锁定续跑 titleSource=user', async () => {
  const scanned = []
  let busy = false
  const { launched, renamed } = registerAntigravityDep({
    sessions: scanned,
    runtime: () => (busy ? { running: true, runId: 'r-busy', resultReceived: false } : null),
  })

  // 1) 新建编排会话并在运行中排入第二条指令；首轮 done 时回填 cliSessionId / filePath，出队续跑不丢绑定与 titleSource
  const created = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: '调研-统一置顶任务面板',
    prompt: '第一轮调研',
    create: true,
    provider: 'antigravity',
  }, ctx())
  assert.equal(created.isError, false)
  const chatKey = launched[0].sessionId

  busy = true
  const queued = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: chatKey.slice(-8),
    prompt: '第二轮排队续跑',
    when_busy: 'queue',
    provider: 'antigravity',
  }, ctx())
  assert.equal(queued.isError, false, queued.content[0].text)
  assert.equal(body(queued).queued, true)

  busy = false
  const cliId = '44444444-4444-4444-8444-444444444444'
  orchestrator.notifyOrchestratorTurnDone({
    sessionId: chatKey,
    cliSessionId: cliId,
    filePath: 'D:/brain/4444/transcript.jsonl',
    reason: 'completed',
  })
  // 等待 drainDispatchQueue 异步派发完成
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(launched.length, 2)
  assert.equal(launched[1]._orchestration.target.cliSessionId, cliId)
  assert.equal(launched[1]._orchestration.target.filePath, 'D:/brain/4444/transcript.jsonl')
  assert.equal(launched[1]._orchestration.target.titleSource, 'user')

  // 2) 扫描发现的普通英文标题会话 -> orchestrate_rename_session 改中文 -> 通知 onSessionRenamed -> 再次 send 透传 titleSource='user'
  const existingKey = 'antigravity-session-55555555-5555-4555-8555-555555555555'
  const existingCliId = '55555555-5555-4555-8555-555555555555'
  scanned.push({
    chatKey: existingKey,
    cliSessionId: existingCliId,
    title: 'Unified Agent Task Panel Architecture',
    filePath: 'D:/brain/5555/transcript.jsonl',
    cwd: 'D:/proj-ag',
    updatedAt: 1000,
  })
  const mcpRenamed = await orchestrator.dispatchOrchestratorTool('orchestrate_rename_session', {
    session: existingKey.slice(-8),
    title: '调研-统一置顶任务面板-改回中文',
    provider: 'antigravity',
  }, ctx())
  assert.equal(mcpRenamed.isError, false, mcpRenamed.content[0].text)
  assert.equal(renamed.length, 1)
  assert.equal(renamed[0].chatKey, existingKey)
  assert.equal(renamed[0].cliSessionId, existingCliId)
  assert.equal(renamed[0].title, '调研-统一置顶任务面板-改回中文')
  assert.equal(renamed[0].titleSource, 'user')

  // 模拟扫描侧找到 SQLite 更新后的 titleSource='user'，后续 send 必须把 titleSource:'user' 透传到 _orchestration.target
  scanned[0] = {
    ...scanned[0],
    title: '调研-统一置顶任务面板-改回中文',
    titleSource: 'user',
  }
  const resumed = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: existingKey.slice(-8),
    prompt: '改名后继续对话',
    provider: 'antigravity',
  }, ctx())
  assert.equal(resumed.isError, false, resumed.content[0].text)
  const lastLaunch = launched[launched.length - 1]
  assert.equal(lastLaunch._orchestration.target.title, '调研-统一置顶任务面板-改回中文')
  assert.equal(lastLaunch._orchestration.target.titleSource, 'user')

  // 3) 会话监控面板改名（renameOrchestratorPanelSession）同样触发 onSessionRenamed 并保留已回填的 cliSessionId
  const panelRenamed = await orchestrator.renameOrchestratorPanelSession({
    provider: 'antigravity',
    chatKey,
    title: '面板改名-统一置顶任务面板',
  })
  assert.equal(panelRenamed.ok, true)
  const lastRename = renamed[renamed.length - 1]
  assert.equal(lastRename.chatKey, chatKey)
  assert.equal(lastRename.cliSessionId, cliId)
  assert.equal(lastRename.title, '面板改名-统一置顶任务面板')
})

console.log('orchestrator-antigravity tests loaded')
