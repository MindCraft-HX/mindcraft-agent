'use strict';

// 会话编排 P3：codebuddy provider 接入行为测试。
// 全部用依赖注入 mock（registerOrchestratorProvider('codebuddy', mock)），
// 不触真实 CLI / Electron / SQLite。覆盖：
// - chatKey 前缀推断（inferProviderFromChatKey 表驱动，测试锁定不歧义方案）
// - commanderProviderOf 登记条目显式 provider 优先 + 前缀兜底
// - createChatKeyForOrchestration codebuddy 中缀（session-orch-cbb-*）
// - programmaticLaunchFailed codebuddy 形态（AGENT_QUERY 立即 resolve）
// - matchSessionWithFallback 多 provider 唯一匹配 / 歧义（回退范围：claude/codex
//   指挥会话不看 codebuddy 池；codebuddy 指挥会话回退到 claude/codex）列候选
// - send/status/wait/stop/rename/delete codebuddy 分支（run_mode 不传）
// - when_busy queue / interrupt 报错文案按 provider
// - 完成推送（formatOrchReport provider 标注 + codebuddy 指挥路由）
// - extractLastAssistantSummary codebuddy transcript 形态
// - listActiveCodebuddyRuns 字段对齐（chatKey/cliSessionId）
//
// 契约见 docs/codebuddy-provider-plan.md（P3）与 docs/session-orchestration.md。

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test, beforeEach } = require('node:test')

const orchestrator = require(path.join(__dirname, '..', 'packages/agent/electron/claude/orchestrator'))
const {
  PROVIDERS,
  _internal: {
    matchSession,
    createChatKeyForOrchestration,
    inferProviderFromChatKey,
    commanderProviderOf,
    programmaticLaunchFailed,
    waitForChatKeys,
    subscribeTurnDone,
    clearOrchestratedTargetsForTest,
    recordOrchestratedTarget,
    getOrchestratedTargetsForTest,
    resolveSessionPool,
    queueOrchDoneReport,
    flushOrchReports,
    formatOrchReport,
    getPendingReportsForTest,
    clearPendingReportsForTest,
    getDispatchQueuesForTest,
    clearDispatchQueuesForTest,
  },
} = orchestrator
const { extractLastAssistantSummary } = require(path.join(__dirname, '..', 'packages/agent/electron/sessionTitleUtils'))

beforeEach(() => {
  clearOrchestratedTargetsForTest()
  clearPendingReportsForTest()
  clearDispatchQueuesForTest()
})

// ---------------------------------------------------------------------------
// A. chatKey 前缀推断（P3 不歧义方案：dep 层规范前缀 + 编排中缀 + 表驱动）
// ---------------------------------------------------------------------------

test('PROVIDERS 含 codebuddy（三 provider）', () => {
  assert.deepEqual(PROVIDERS, ['claude', 'codex', 'codebuddy'])
})

test('inferProviderFromChatKey: 各 provider 形态表驱动判定', () => {
  assert.equal(inferProviderFromChatKey('codex-session-chat-72-1792572075712'), 'codex')
  assert.equal(inferProviderFromChatKey('codex-session-1783266317235-vvbt6l0b'), 'codex')
  assert.equal(inferProviderFromChatKey('session-orch-cdx-mwg52gkxgv9e'), 'codex')
  assert.equal(inferProviderFromChatKey('codebuddy-session-3f2a1b8c-9d4e-4f01-a5b6-c7d8e9f0a1b2'), 'codebuddy')
  assert.equal(inferProviderFromChatKey('session-orch-cbb-mwg52gkxgv9e'), 'codebuddy')
  assert.equal(inferProviderFromChatKey('session-chat-239-1794627607941'), 'claude')
  assert.equal(inferProviderFromChatKey('session-orch-mwg52gkxgv9e'), 'claude')
  assert.equal(inferProviderFromChatKey(''), 'claude')
  assert.equal(inferProviderFromChatKey(null), 'claude')
})

test('inferProviderFromChatKey: codebuddy-session- 与 codex-session- 前缀互不混淆', () => {
  // 两前缀非包含关系：任何一侧命中不吞另一侧
  assert.equal(inferProviderFromChatKey('codebuddy-session-codex-session-x'), 'codebuddy')
  assert.equal(inferProviderFromChatKey('codex-session-codebuddy-session-x'), 'codex')
})

test('commanderProviderOf: 登记条目显式 provider 优先于前缀推断', () => {
  // 极端形态：登记条目 chatKey 无可识别前缀（防手写/历史数据）——显式 provider 权威
  recordOrchestratedTarget({ provider: 'codebuddy', chatKey: 'cb-plain-uuid-12345678', title: 'w', cwd: '/p', by: 'cmd', byCwd: '/p' })
  assert.equal(commanderProviderOf('cb-plain-uuid-12345678'), 'codebuddy')
  // 前缀与登记冲突时以登记为准
  recordOrchestratedTarget({ provider: 'codex', chatKey: 'codebuddy-session-misleading', title: 'w2', cwd: '/p', by: 'cmd', byCwd: '/p' })
  assert.equal(commanderProviderOf('codebuddy-session-misleading'), 'codex')
})

test('commanderProviderOf: 无登记条目时前缀兜底（claude/codex 行为保持）', () => {
  assert.equal(commanderProviderOf('codex-session-chat-72-1792572075712'), 'codex')
  assert.equal(commanderProviderOf('session-chat-239-1794627607941'), 'claude')
  assert.equal(commanderProviderOf('session-orch-cbb-abc123'), 'codebuddy')
})

test('createChatKeyForOrchestration: codebuddy 加 -cbb- 中缀（与 codex -cdx- 同模式）', () => {
  const key = createChatKeyForOrchestration('codebuddy')
  assert.match(key, /^session-orch-cbb-[0-9a-z]{12,}$/)
  assert.match(createChatKeyForOrchestration('codex'), /^session-orch-cdx-/, 'codex 形态保持')
  assert.match(createChatKeyForOrchestration('claude'), /^session-orch-(?!cdx|cbb)/)
  // 推断闭环：编排新建的 chatKey 立即可被前缀推断识别
  assert.equal(inferProviderFromChatKey(key), 'codebuddy')
})

// ---------------------------------------------------------------------------
// B. programmaticLaunchFailed：codebuddy AGENT_QUERY 立即 resolve 形态
// ---------------------------------------------------------------------------

test('programmaticLaunchFailed: codebuddy accepted:true 视为派发成功', () => {
  assert.equal(programmaticLaunchFailed('codebuddy', { accepted: true, runId: 'cb-1' }), null)
})

test('programmaticLaunchFailed: codebuddy accepted:false 如实报拒绝原因', () => {
  const busy = programmaticLaunchFailed('codebuddy', { accepted: false, reason: 'session_already_running' })
  assert.match(busy, /拒绝接收指令/)
  assert.match(busy, /会话已在运行中/)
  const other = programmaticLaunchFailed('codebuddy', { accepted: false, reason: 'cli_not_found' })
  assert.match(other, /cli_not_found/)
})

test('programmaticLaunchFailed: claude/codex 既有形态行为保持', () => {
  assert.equal(programmaticLaunchFailed('claude', 0), null)
  assert.match(programmaticLaunchFailed('claude', -1), /exitCode -1/)
  assert.equal(programmaticLaunchFailed('codex', { ok: true }), null)
  assert.match(programmaticLaunchFailed('codex', { ok: false, error: 'No conversation found' }), /No conversation found/)
})

// ---------------------------------------------------------------------------
// C. toolSend codebuddy 分支（dispatchOrchestratorTool 全链路，mock dep）
// ---------------------------------------------------------------------------

function registerCodebuddyDep({ sessions = [], runtime = null, launched = [], aborted = [], deleted = [] } = {}) {
  orchestrator.registerOrchestratorProvider('codebuddy', {
    listProjectSessions: async () => sessions.map(s => ({
      resumeAllowed: true,
      ...s,
    })),
    runProgrammaticQuery: async (payload) => {
      launched.push(payload)
      return { accepted: true, runId: 'cb-mock-1' }
    },
    getRuntimeState: (chatKey) => (typeof runtime === 'function' ? runtime(chatKey) : runtime),
    claimSession: async () => ({ ok: true }),
    abortSession: (chatKey) => { aborted.push(chatKey); return true },
    deleteSessionArtifacts: async (filePath) => { deleted.push(filePath); return true },
    log: () => {},
  })
  return { launched, aborted, deleted }
}

const CB_SESSION = {
  chatKey: 'codebuddy-session-3f2a1b8c-9d4e-4f01-a5b6-c7d8e9f0a1b2',
  title: 'CodeBuddy Worker',
  cliSessionId: '3f2a1b8c-9d4e-4f01-a5b6-c7d8e9f0a1b2',
  filePath: 'cb-worker.jsonl',
  cwd: 'D:/proj-cb',
  updatedAt: 500,
}

test('toolSend: codebuddy 目标派发 payload 不带 run_mode、登记 provider=codebuddy', async () => {
  const { launched } = registerCodebuddyDep({ sessions: [CB_SESSION] })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: 'CodeBuddy Worker', prompt: '实现 P3', provider: 'codebuddy',
  }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: { provider: 'claude', chatKey: 'session-cmd-1' } })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.sent, true)
  assert.equal(parsed.provider, 'codebuddy')
  assert.equal(launched.length, 1)
  assert.equal(launched[0].sessionId, CB_SESSION.chatKey)
  assert.equal('runMode' in launched[0], false, 'codebuddy 不传 run_mode')
  assert.equal(launched[0].cwd, 'D:/proj-cb')
  // 登记表：provider 正确 + cliSessionId 保留裸值（resume 链路依据）
  const entry = getOrchestratedTargetsForTest().get(CB_SESSION.chatKey)
  assert.ok(entry, '派发成功即登记')
  assert.equal(entry.provider, 'codebuddy')
  assert.equal(entry.cliSessionId, CB_SESSION.cliSessionId)
})

test('toolSend: image_paths 存在即透传给 codebuddy dep（形状转换在 dep 入口）', async () => {
  const imgPath = path.join(os.tmpdir(), `cb-orch-img-${Date.now()}.png`)
  fs.writeFileSync(imgPath, 'png')
  try {
    const { launched } = registerCodebuddyDep({ sessions: [CB_SESSION] })
    const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
      session: 'CodeBuddy Worker', prompt: '看图', image_paths: [imgPath], provider: 'codebuddy',
    }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: null })
    assert.equal(res.isError, false, res.content?.[0]?.text)
    assert.deepEqual(launched[0].imagePaths, [imgPath])
  } finally {
    fs.unlinkSync(imgPath)
  }
})

test('toolSend: 跨项目登记条目（cwd 缺省回落指挥目录）→ codebuddy 目标可从异项目指挥', async () => {
  const { launched } = registerCodebuddyDep()
  // 登记表跨项目条目（resolveSessionPool 按 provider 补池）
  recordOrchestratedTarget({
    provider: 'codebuddy', chatKey: CB_SESSION.chatKey, title: CB_SESSION.title,
    cwd: 'D:/other-proj', cliSessionId: CB_SESSION.cliSessionId, filePath: CB_SESSION.filePath,
    by: 'session-cmd-x', byCwd: 'D:/proj-cb', lastPrompt: '旧任务',
  })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: CB_SESSION.title, prompt: '继续', provider: 'codebuddy',
  }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: { provider: 'claude', chatKey: 'session-cmd-x' } })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  assert.equal(launched[0].sessionId, CB_SESSION.chatKey)
  assert.equal(launched[0].cwd, 'D:/other-proj', '跨项目目标按条目 cwd 派发')
})

test('toolSend: codebuddy 运行中 interrupt 报错按实际 provider 给准确原因', async () => {
  registerCodebuddyDep({
    sessions: [CB_SESSION],
    runtime: { running: true, runId: 'cb-9', resultReceived: false },
  })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: 'CodeBuddy Worker', prompt: '插队', when_busy: 'interrupt', provider: 'codebuddy',
  }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: null })
  assert.equal(res.isError, true)
  const parsed = JSON.parse(res.content[0].text)
  assert.match(parsed.error, /codebuddy 不支持运行中插队/)
  assert.match(parsed.error, /session_already_running/, 'codebuddy 的准确原因：CLI 无运行中注入通道')
})

test('toolSend: codebuddy 运行中 when_busy:"queue" 排队，turn done 自动出队派发', async () => {
  let running = true
  const { launched } = registerCodebuddyDep({
    sessions: [CB_SESSION],
    runtime: () => (running ? { running: true, runId: 'cb-9', resultReceived: false } : null),
  })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: 'CodeBuddy Worker', prompt: '排队指令', when_busy: 'queue', provider: 'codebuddy',
  }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: { provider: 'claude', chatKey: 'session-cmd-q' } })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.queued, true)
  assert.equal(parsed.position, 1)
  assert.equal(launched.length, 0, 'busy 时立即派发不发生')
  // turn done → 出队（drainDispatchQueue 经 entry.provider 路由 codebuddy dep）
  running = false
  orchestrator.notifyOrchestratorTurnDone({ sessionId: CB_SESSION.chatKey, reason: 'completed' })
  await new Promise(r => setTimeout(r, 30))
  assert.equal(launched.length, 1, '排队指令自动派发')
  assert.equal(launched[0].sessionId, CB_SESSION.chatKey)
  assert.equal('runMode' in launched[0], false, '出队派发同样不传 run_mode')
  assert.equal(getDispatchQueuesForTest().get(CB_SESSION.chatKey), undefined, '出队后队列清空')
})

test('toolSend: create codebuddy 新会话 chatKey 带 -cbb- 中缀 + 登记', async () => {
  const { launched } = registerCodebuddyDep()
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: '新 Worker', prompt: '开工', create: true, provider: 'codebuddy',
  }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: { provider: 'claude', chatKey: 'session-cmd-2' } })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.created, true)
  assert.equal(parsed.provider, 'codebuddy')
  assert.equal(launched.length, 1)
  assert.match(launched[0].sessionId, /^session-orch-cbb-/)
  assert.equal('runMode' in launched[0], false)
  const entry = getOrchestratedTargetsForTest().get(launched[0].sessionId)
  assert.equal(entry.provider, 'codebuddy')
  assert.equal(entry.title, '新 Worker')
})

test('toolSend: create codebuddy 缺工作区目录明确报错（不静默落任意目录）', async () => {
  // cwd 校验在真实 dep 层（runCodebuddyAgentQueryProgrammatic）——mock 同构：
  // cwd 为空 throw，orchestrator 层应把 dep reject 转成派发失败上报且不登记
  const launched = []
  orchestrator.registerOrchestratorProvider('codebuddy', {
    listProjectSessions: async () => [],
    runProgrammaticQuery: async (payload) => {
      if (!String(payload?.cwd || '').trim()) {
        throw new Error('编排目标缺少工作区目录（cwd）：无法确定 codebuddy 会话落盘位置，请在指挥会话所在项目内派发或显式指定目标 cwd')
      }
      launched.push(payload)
      return { accepted: true, runId: 'cb-mock-1' }
    },
    getRuntimeState: () => null,
    claimSession: async () => ({ ok: true }),
    log: () => {},
  })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: '无目录 Worker', prompt: 'x', create: true, provider: 'codebuddy',
  }, { cwd: '', provider: 'codebuddy', commander: null })
  assert.equal(res.isError, true)
  assert.match(res.content[0].text, /工作区目录/)
  assert.equal(launched.length, 0, 'cwd 缺失不派发')
})

test('toolSend: codebuddy 目标启动秒败（dep reject）如实上报，不登记', async () => {
  orchestrator.registerOrchestratorProvider('codebuddy', {
    listProjectSessions: async () => [{ ...CB_SESSION, resumeAllowed: true }],
    runProgrammaticQuery: async () => { throw new Error('CodeBuddy CLI executable was not found') },
    getRuntimeState: () => null,
    claimSession: async () => ({ ok: true }),
    log: () => {},
  })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: 'CodeBuddy Worker', prompt: 'x', provider: 'codebuddy',
  }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: null })
  assert.equal(res.isError, true)
  assert.match(res.content[0].text, /CodeBuddy CLI executable was not found/)
  assert.equal(getOrchestratedTargetsForTest().has(CB_SESSION.chatKey), false, '失败不登记')
})

// ---------------------------------------------------------------------------
// D. 跨 provider 回退：多 provider 唯一匹配 / 歧义
//
// 补充项（回退收紧）：claude/codex 指挥会话的回退范围只有另一个老 provider
// （LEGACY_FALLBACK_PROVIDERS），codebuddy 池不参与——与 codebuddy 接入前
// （PROVIDERS 仅 claude/codex）的结果逐项一致；显式 provider:"codebuddy" 时
// 回退到 claude/codex 的逻辑保持。
// ---------------------------------------------------------------------------

/** 三个 provider 的 dep 一次性注册齐：dep 注册表是模块级状态，逐用例显式覆盖，
 *  保证每个用例的池内容只由本用例决定（不依赖前序用例注册了什么）。 */
function registerFallbackDeps({ claude = [], codex = [], codebuddy = [] } = {}) {
  const calls = { claude: [], codex: [], codebuddy: [] }
  const listed = { claude: 0, codex: 0, codebuddy: 0 }
  const register = (provider) => orchestrator.registerOrchestratorProvider(provider, {
    listProjectSessions: async () => {
      listed[provider] += 1
      return (provider === 'codebuddy' ? codebuddy : provider === 'codex' ? codex : claude)
        .map(s => ({ resumeAllowed: true, ...s }))
    },
    runProgrammaticQuery: async (payload) => {
      calls[provider].push(payload)
      return { accepted: true, runId: `${provider}-mock-1` }
    },
    getRuntimeState: () => null,
    claimSession: async () => ({ ok: true }),
    log: () => {},
  })
  register('claude')
  register('codex')
  register('codebuddy')
  return { calls, listed }
}

const CODEX_SESSION = {
  chatKey: 'codex-session-legacy-7777-8888-9999-aaaa-bbbbccccdddd',
  title: 'Legacy Worker',
  cliSessionId: '7777-8888-9999-aaaa-bbbbccccdddd',
  filePath: 'legacy-worker.jsonl',
  cwd: 'D:/proj-cb',
  updatedAt: 500,
}

test('跨 provider 回退: claude 指挥会话池未命中时不看 codebuddy 池，自动新建（与 develop 一致）', async () => {
  const { calls, listed } = registerFallbackDeps({ codebuddy: [CB_SESSION] })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: 'CodeBuddy Worker', prompt: '按 claude 派发', provider: 'claude',
  }, { cwd: 'D:/proj-cb', provider: 'claude', commander: { provider: 'claude', chatKey: 'session-cmd-3' } })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const parsed = JSON.parse(res.content[0].text)
  // develop 语义：claude/codex 两池均无命中 → 无近似候选 → 自动按名称新建 claude 会话
  assert.equal(parsed.autoCreated, true, '本池与老 provider 池均未命中 → 自动新建')
  assert.equal(parsed.created, true)
  assert.equal(parsed.provider, 'claude', '新建在请求的 provider 下，不被路由到 codebuddy')
  assert.equal(parsed.crossProvider, undefined, '不产生跨 provider 标注')
  assert.equal(calls.claude.length, 1, 'claude dep 派发一次（新建会话）')
  assert.match(calls.claude[0].sessionId, /^session-orch-(?!cdx|cbb)/)
  assert.equal(calls.codebuddy.length, 0, 'codebuddy dep 不被派发')
  assert.equal(listed.codebuddy, 0, 'claude 指挥会话不查 codebuddy 池')
  assert.equal(listed.codex, 1, '另一个老 provider 池照常查')
})

test('跨 provider 回退: codex 指挥会话池未命中时不看 codebuddy 池，自动新建（与 develop 一致）', async () => {
  const { calls, listed } = registerFallbackDeps({ codebuddy: [CB_SESSION] })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: 'CodeBuddy Worker', prompt: '按 codex 派发', provider: 'codex',
  }, { cwd: 'D:/proj-cb', provider: 'codex', commander: { provider: 'codex', chatKey: 'session-orch-cdx-k0q7w9e2x4m6' } })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.autoCreated, true)
  assert.equal(parsed.provider, 'codex')
  assert.match(calls.codex[0].sessionId, /^session-orch-cdx-/, '新建的是 codex 会话')
  assert.equal(calls.codebuddy.length, 0, 'codebuddy dep 不被派发')
  assert.equal(listed.codebuddy, 0, 'codex 指挥会话不查 codebuddy 池')
})

test('跨 provider 回退: 老 provider 唯一命中 + codebuddy 也唯一命中 → 照常跨到老 provider', async () => {
  // develop 上"其余 provider"只有另一个老 provider：唯一命中即跨过去。
  // 回退未收紧时会报"多个 provider 均命中"（codebuddy 池多出一个精确命中）。
  const { calls, listed } = registerFallbackDeps({ codex: [CODEX_SESSION], codebuddy: [CB_SESSION] })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: 'Legacy Worker', prompt: 'x', provider: 'claude',
  }, { cwd: 'D:/proj-cb', provider: 'claude', commander: { provider: 'claude', chatKey: 'session-cmd-4' } })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.sent, true)
  assert.equal(parsed.provider, 'codex', '按目标 provider 路由')
  assert.match(String(parsed.crossProvider || ''), /跨 provider 匹配 codex/)
  assert.doesNotMatch(String(parsed.crossProvider || ''), /codebuddy/)
  assert.equal(calls.codex[0].sessionId, CODEX_SESSION.chatKey)
  assert.equal(calls.codebuddy.length, 0, 'codebuddy dep 不被派发')
  assert.equal(listed.codebuddy, 0, 'claude 指挥会话不查 codebuddy 池')
})

test('跨 provider 回退: codebuddy 池只有近似候选 → 不视为歧义，自动新建（与 develop 一致）', async () => {
  // codebuddy 池里"CodeBuddy Worker"包含匹配目标名"Worker"（近似候选）。
  // 回退未收紧时会附 altHint 报错且不新建；develop 上不存在这一池 → 自动新建。
  const { calls } = registerFallbackDeps({ codebuddy: [CB_SESSION] })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: 'Worker', prompt: 'x', provider: 'claude',
  }, { cwd: 'D:/proj-cb', provider: 'claude', commander: { provider: 'claude', chatKey: 'session-cmd-5' } })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.autoCreated, true)
  assert.equal(parsed.crossProviderHint, undefined, '不附 codebuddy 候选提示')
  assert.equal(calls.claude.length, 1)
  assert.equal(calls.codebuddy.length, 0)
})

test('跨 provider 回退: codebuddy 指挥会话池未命中 → claude 池唯一命中自动跟随（现状保持）', async () => {
  const { calls } = registerFallbackDeps({ claude: [{ chatKey: 'session-claude-legacy-1', title: 'Legacy Claude', resumeAllowed: true }] })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: 'Legacy Claude', prompt: 'x', provider: 'codebuddy',
  }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: { provider: 'codebuddy', chatKey: 'session-orch-cbb-k0q7w9e2x4m6' } })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.sent, true)
  assert.equal(parsed.provider, 'claude', 'codebuddy 指挥会话仍可回退到 claude 池')
  assert.match(String(parsed.crossProvider || ''), /跨 provider 匹配 claude/)
  assert.equal(calls.claude[0].sessionId, 'session-claude-legacy-1')
  assert.equal(calls.codebuddy.length, 0)
})

test('跨 provider 回退: codebuddy 指挥会话池未命中 → codex 池唯一命中自动跟随（现状保持）', async () => {
  const { calls } = registerFallbackDeps({ codex: [CODEX_SESSION] })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: 'Legacy Worker', prompt: 'x', provider: 'codebuddy',
  }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: { provider: 'codebuddy', chatKey: 'session-orch-cbb-k0q7w9e2x4m7' } })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.provider, 'codex')
  assert.equal(calls.codex[0].sessionId, CODEX_SESSION.chatKey)
  assert.equal(calls.codebuddy.length, 0)
})

test('跨 provider 回退: 多个 provider 同时精确命中 → 列候选不自动跨', async () => {
  // 指定 provider（codebuddy）池未命中，claude+codex 池各有同名精确命中 →
  // exactHits > 1：歧义必须报错列全部候选，不自动跨不新建
  const { launched } = registerCodebuddyDep({ sessions: [] })
  for (const p of ['claude', 'codex']) {
    orchestrator.registerOrchestratorProvider(p, {
      listProjectSessions: async () => [{ chatKey: `${p}-session-dup-1`, title: '同名任务', resumeAllowed: true }],
      runProgrammaticQuery: async () => ({ accepted: true }),
      getRuntimeState: () => null,
      claimSession: async () => ({ ok: true }),
      log: () => {},
    })
  }
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: '同名任务', prompt: 'x', provider: 'codebuddy',
  }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: null })
  assert.equal(res.isError, true, '歧义必须报错')
  const parsed = JSON.parse(res.content[0].text)
  assert.match(parsed.crossProviderHint, /claude/)
  assert.match(parsed.crossProviderHint, /codex/, '候选列出全部命中 provider')
  assert.match(parsed.crossProviderHint, /显式传 provider/)
  assert.equal(launched.length, 0, '歧义不派发不新建')
})

test('跨 provider 回退: 其余 provider 均无命中 → 原样返回（create 兜底语义保持）', async () => {
  const { launched } = registerCodebuddyDep({ sessions: [] })
  orchestrator.registerOrchestratorProvider('claude', {
    listProjectSessions: async () => [],
    runProgrammaticQuery: async () => ({ accepted: true }),
    getRuntimeState: () => null,
    claimSession: async () => ({ ok: true }),
    log: () => {},
  })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: '孤立目标', prompt: 'x', provider: 'codebuddy',
  }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: null })
  // 无命中且无近似候选 → autoCreated 兜底（既有语义）
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.autoCreated, true)
  assert.equal(launched.length, 1)
})

test('resolveSessionPool: codebuddy 池按 provider 隔离（异 provider 登记条目不入池）', async () => {
  registerCodebuddyDep({ sessions: [] })
  recordOrchestratedTarget({ provider: 'codex', chatKey: 'codex-session-iso-1', title: 'codex 行', cwd: '/p', by: 'cmd', byCwd: '/p' })
  recordOrchestratedTarget({ provider: 'codebuddy', chatKey: 'codebuddy-session-iso-2', title: 'cb 行', cwd: '/p', by: 'cmd', byCwd: '/p' })
  const pool = await resolveSessionPool('/p', 'codebuddy')
  const keys = pool.map(s => s.chatKey)
  assert.ok(keys.includes('codebuddy-session-iso-2'), '同 provider 登记条目补入')
  assert.ok(!keys.includes('codex-session-iso-1'), '异 provider 条目不混入')
})

// ---------------------------------------------------------------------------
// E. status / wait / stop / rename / delete codebuddy 分支
// ---------------------------------------------------------------------------

test('toolStatus: codebuddy 运行态与 provider 标注', async () => {
  registerCodebuddyDep({
    sessions: [CB_SESSION],
    runtime: { running: true, runId: 'cb-7', resultReceived: false, model: '' },
  })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_status', {
    session: 'CodeBuddy Worker', provider: 'codebuddy',
  }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: null })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.provider, 'codebuddy')
  assert.equal(parsed.sessions[0].running, true)
  assert.equal(parsed.sessions[0].chatKeyTail, CB_SESSION.chatKey.slice(-8))
})

test('toolWait: codebuddy 空闲目标立即返回 already-idle', async () => {
  registerCodebuddyDep({ sessions: [CB_SESSION], runtime: null })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_wait', {
    sessions: ['CodeBuddy Worker'], provider: 'codebuddy',
  }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: null })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.allDone, true)
  assert.equal(parsed.results[0].reason, 'already-idle')
})

test('toolWait: codebuddy 运行目标 done 事件解除等待（subscribeTurnDone 通道）', async () => {
  registerCodebuddyDep({
    sessions: [CB_SESSION],
    runtime: { running: true, runId: 'cb-8', resultReceived: false },
  })
  const waitPromise = waitForChatKeys([CB_SESSION.chatKey], 5000, 'codebuddy')
  setTimeout(() => {
    orchestrator.notifyOrchestratorTurnDone({ sessionId: CB_SESSION.chatKey, reason: 'completed' })
  }, 20)
  const [result] = await waitPromise
  assert.equal(result.done, true)
  assert.equal(result.reason, 'completed')
})

test('toolStop: codebuddy abortSession 调用 + 运行中队列连带清空', async () => {
  const { aborted } = registerCodebuddyDep({
    sessions: [CB_SESSION],
    runtime: { running: true, runId: 'cb-6', resultReceived: false },
  })
  // 预置排队指令（stop 应连带清空）
  const queue = getDispatchQueuesForTest().get(CB_SESSION.chatKey) || []
  queue.push({ prompt: '待发', by: 'cmd', queuedAt: Date.now() })
  getDispatchQueuesForTest().set(CB_SESSION.chatKey, queue)
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_stop', {
    session: 'CodeBuddy Worker', provider: 'codebuddy',
  }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: null })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.stopped, true)
  assert.equal(parsed.clearedQueue, 1)
  assert.deepEqual(aborted, [CB_SESSION.chatKey])
  assert.equal(getDispatchQueuesForTest().has(CB_SESSION.chatKey), false, '队列已清空')
})

test('toolStop: codebuddy 空闲目标返回 not-running（既有语义）', async () => {
  const { aborted } = registerCodebuddyDep({ sessions: [CB_SESSION], runtime: null })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_stop', {
    session: 'CodeBuddy Worker', provider: 'codebuddy',
  }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: null })
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.stopped, false)
  assert.equal(parsed.reason, 'not-running')
  assert.deepEqual(aborted, [])
})

test('toolRenameSession: codebuddy 目标登记表标题刷新', async () => {
  registerCodebuddyDep({ sessions: [CB_SESSION] })
  recordOrchestratedTarget({
    provider: 'codebuddy', chatKey: CB_SESSION.chatKey, title: CB_SESSION.title,
    cwd: 'D:/proj-cb', by: 'cmd', byCwd: 'D:/proj-cb',
  })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_rename_session', {
    session: 'CodeBuddy Worker', title: 'CodeBuddy Worker2', provider: 'codebuddy',
  }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: null })
  // SQLite 不可用环境走 degraded 路径（登记表刷新不阻塞）
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.provider, 'codebuddy')
  const entry = getOrchestratedTargetsForTest().get(CB_SESSION.chatKey)
  assert.equal(entry.title, 'CodeBuddy Worker2', '登记表标题已刷新')
})

test('toolDeleteSession: codebuddy deleteSessionArtifacts 调用 + 登记注销', async () => {
  const { deleted } = registerCodebuddyDep({ sessions: [CB_SESSION] })
  recordOrchestratedTarget({
    provider: 'codebuddy', chatKey: CB_SESSION.chatKey, title: CB_SESSION.title,
    cwd: 'D:/proj-cb', by: 'cmd', byCwd: 'D:/proj-cb',
  })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_delete_session', {
    session: 'CodeBuddy Worker', confirm: true, provider: 'codebuddy',
  }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: null })
  assert.equal(res.isError, false, res.content?.[0]?.text)
  const parsed = JSON.parse(res.content[0].text)
  assert.equal(parsed.deleted, true)
  assert.equal(parsed.provider, 'codebuddy')
  assert.deepEqual(deleted, [CB_SESSION.filePath])
  assert.equal(getOrchestratedTargetsForTest().has(CB_SESSION.chatKey), false, '登记表已注销')
})

test('toolDeleteSession: codebuddy 未 confirm 拒绝（安全门）', async () => {
  const { deleted } = registerCodebuddyDep({ sessions: [CB_SESSION] })
  const res = await orchestrator.dispatchOrchestratorTool('orchestrate_delete_session', {
    session: 'CodeBuddy Worker', provider: 'codebuddy',
  }, { cwd: 'D:/proj-cb', provider: 'codebuddy', commander: null })
  assert.equal(res.isError, true)
  assert.match(res.content[0].text, /confirm/)
  assert.deepEqual(deleted, [])
})

// ---------------------------------------------------------------------------
// F. 完成推送：provider 标注 + codebuddy 指挥路由
// ---------------------------------------------------------------------------

test('formatOrchReport: codebuddy 行带 [codebuddy] 标注', () => {
  const text = formatOrchReport([{
    targetChatKey: 'codebuddy-session-abc12345',
    title: 'CB Worker',
    provider: 'codebuddy',
    cwd: '/p',
    reason: 'completed',
    doneAt: Date.now(),
    summary: '已完成实现',
  }], [])
  assert.match(text, /\[codebuddy\] CB Worker/)
  assert.match(text, /已完成实现/)
})

test('完成推送: codebuddy 目标 done 入批 + codebuddy 指挥会话按前缀路由推送', async () => {
  const reports = []
  registerCodebuddyDep()
  orchestrator.registerOrchestratorProvider('codebuddy', {
    listProjectSessions: async () => [],
    runProgrammaticQuery: async (payload) => { reports.push(payload); return { accepted: true } },
    getRuntimeState: (chatKey) => (chatKey === 'codebuddy-session-cmd99'
      ? null // 指挥会话空闲（可立即注入）
      : null),
    claimSession: async () => ({ ok: true }),
    log: () => {},
  })
  // codebuddy 指挥官（chatKey=codebuddy-session-cmd99）派发目标后 done
  recordOrchestratedTarget({
    provider: 'codebuddy', chatKey: 'codebuddy-session-abc12345', title: 'CB Worker',
    cwd: '/p', by: 'codebuddy-session-cmd99', byCwd: '/p', notifyDone: true,
  })
  queueOrchDoneReport({ sessionId: 'codebuddy-session-abc12345', reason: 'completed' })
  const batch = getPendingReportsForTest().get('codebuddy-session-cmd99')
  assert.ok(batch, 'done 已入批（by=codebuddy 指挥 chatKey）')
  await flushOrchReports('codebuddy-session-cmd99')
  assert.equal(reports.length, 1, '推送经 codebuddy dep 注入指挥会话')
  assert.match(reports[0].prompt, /\[codebuddy\] CB Worker/)
  assert.equal(reports[0].sessionId, 'codebuddy-session-cmd99')
  assert.equal(reports[0]._orchestration?.report, true, '断环豁免标记')
})

test('完成推送: claude 指挥官收到 codebuddy 目标汇报（跨 provider 标注）', async () => {
  const reports = []
  orchestrator.registerOrchestratorProvider('claude', {
    listProjectSessions: async () => [],
    runProgrammaticQuery: async (payload) => { reports.push(payload); return { accepted: true } },
    getRuntimeState: () => null,
    claimSession: async () => ({ ok: true }),
    log: () => {},
  })
  recordOrchestratedTarget({
    provider: 'codebuddy', chatKey: 'codebuddy-session-def67890', title: 'CB Worker2',
    cwd: '/p', by: 'session-cmd-claude', byCwd: '/p', notifyDone: true,
  })
  queueOrchDoneReport({ sessionId: 'codebuddy-session-def67890', reason: 'completed' })
  await flushOrchReports('session-cmd-claude')
  assert.equal(reports.length, 1)
  assert.match(reports[0].prompt, /\[codebuddy\] CB Worker2/, '汇报行带 codebuddy 标注')
})

test('完成推送: session-orch-cdx-* 指挥会话按 codex 推送汇报（编排新建的 codex 指挥官）', async () => {
  // 补充项回归锁：编排新建的 codex 指挥会话 chatKey 形态 session-orch-cdx-*，
  // 登记表无其条目 → 前缀推断为 codex，汇报经 codex dep 注入（不落 claude/codebuddy）
  const pushed = { claude: [], codex: [], codebuddy: [] }
  for (const p of ['claude', 'codex', 'codebuddy']) {
    orchestrator.registerOrchestratorProvider(p, {
      listProjectSessions: async () => [],
      runProgrammaticQuery: async (payload) => { pushed[p].push(payload); return { accepted: true } },
      getRuntimeState: () => null,
      claimSession: async () => ({ ok: true }),
      log: () => {},
    })
  }
  const commanderKey = 'session-orch-cdx-k0q7w9e2x4m8'
  assert.equal(commanderProviderOf(commanderKey), 'codex')
  recordOrchestratedTarget({
    provider: 'codebuddy', chatKey: 'codebuddy-session-cdx-target01', title: 'CB Worker4',
    cwd: '/p', by: commanderKey, byCwd: '/p', notifyDone: true,
  })
  queueOrchDoneReport({ sessionId: 'codebuddy-session-cdx-target01', reason: 'completed' })
  await flushOrchReports(commanderKey)
  assert.equal(pushed.codex.length, 1, '汇报经 codex dep 推送')
  assert.equal(pushed.codex[0].sessionId, commanderKey)
  assert.match(pushed.codex[0].prompt, /\[codebuddy\] CB Worker4/)
  assert.equal(pushed.codex[0]._orchestration?.report, true)
  assert.equal('runMode' in pushed.codex[0], false, 'codex 推送不带 run_mode')
  assert.equal(pushed.claude.length, 0)
  assert.equal(pushed.codebuddy.length, 0)
})

// ---------------------------------------------------------------------------
// G. extractLastAssistantSummary：codebuddy transcript 形态
// ---------------------------------------------------------------------------

test('extractLastAssistantSummary: codebuddy Responses 风格提取最后 assistant 回复', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-summary-'))
  const file = path.join(dir, 'cb-session.jsonl')
  const rows = [
    { type: 'session-meta', sessionId: 's1' },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: '帮我实现 P3' }] },
    { type: 'reasoning', content: [{ type: 'text', text: '思考过程' }] },
    { type: 'function_call', callId: 'c1', name: 'edit', arguments: '{}' },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '第一版回复' }] },
    { type: 'function_call_result', callId: 'c1', name: 'edit', status: 'completed' },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '最终回复：P3 已完成\n第二行' }] },
  ]
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n'))
  const summary = extractLastAssistantSummary(file, 'codebuddy')
  assert.equal(summary, '最终回复：P3 已完成 第二行')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('extractLastAssistantSummary: codebuddy 空文件/无 assistant 行返回空串（推送降级）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-summary-'))
  const file = path.join(dir, 'empty.jsonl')
  fs.writeFileSync(file, '{"type":"session-meta"}\n')
  assert.equal(extractLastAssistantSummary(file, 'codebuddy'), '')
  assert.equal(extractLastAssistantSummary(path.join(dir, 'missing.jsonl'), 'codebuddy'), '')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('extractLastAssistantSummary: claude/codex 形态行为保持', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-summary-'))
  const claudeFile = path.join(dir, 'claude.jsonl')
  fs.writeFileSync(claudeFile, [
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'claude 回复' }] } }),
  ].join('\n'))
  assert.equal(extractLastAssistantSummary(claudeFile, 'claude'), 'claude 回复')
  const codexFile = path.join(dir, 'codex.jsonl')
  fs.writeFileSync(codexFile, [
    JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message: 'codex 回复' } }),
  ].join('\n'))
  assert.equal(extractLastAssistantSummary(codexFile, 'codex'), 'codex 回复')
  fs.rmSync(dir, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// H. codebuddyAgent 可独立验证的行为（模块级函数，不触 Electron IPC）
// ---------------------------------------------------------------------------

test('listActiveCodebuddyRuns: 字段对齐 claude/codex（chatKey/cliSessionId）', () => {
  const codebuddyAgent = require(path.join(__dirname, '..', 'packages/agent/electron/codebuddyAgent'))
  const fakeSessions = new Map([
    ['codebuddy-session-run-1', { runId: 'cb-1', streamClosed: false, startTime: 1234, thread: { id: 'cli-xyz' } }],
    ['codebuddy-session-closed', { runId: 'cb-2', streamClosed: true, startTime: 1234 }],
  ])
  const runs = codebuddyAgent.listActiveCodebuddyRuns(fakeSessions, new Map([['codebuddy-session-run-1', 'cli-xyz']]))
  assert.equal(runs.length, 1, 'streamClosed 的 run 不在活动列表')
  assert.equal(runs[0].chatKey, 'codebuddy-session-run-1', '字段名必须是 chatKey（共享 restoreActiveRuns 匹配依据）')
  assert.equal(runs[0].cliSessionId, 'cli-xyz')
  assert.equal(runs[0].startedAt, 1234)
})

console.log('orchestrator-codebuddy tests loaded');
