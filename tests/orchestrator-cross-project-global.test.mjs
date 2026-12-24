import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
require('../packages/agent/electron/providers')
const orchestrator = require('../packages/agent/electron/shared/orchestrator')
const core = orchestrator._internal
const {
  discoverKnownProjects,
  resolveTargetProjectCwd,
  validateOrchestrationTargetCwd,
} = require('../packages/agent/electron/shared/orchestratorProjectDiscovery')

const root = path.resolve(__dirname, '..')
const shellPath = path.join(root, 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
const shellSource = fs.readFileSync(shellPath, 'utf8').replace(/\r\n/g, '\n')

function parseResult(result) {
  return JSON.parse(result.content[0].text)
}

function tempDir(prefix) {
  // os.tmpdir() 在 Windows 位于 AppData（本功能明确禁止纳管），测试改在仓库临时目录。
  return fs.mkdtempSync(path.join(root, 'tests', prefix))
}

function fakePanelProvider(id, stateFile) {
  return {
    id,
    sessionIndex: { panelStateFile: () => stateFile },
    homeMetrics: {
      recentProject: {
        stateFiles: () => [stateFile],
        projectName: project => project?.name || '',
      },
    },
  }
}

function writePanelState(file, projects) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ projects }), 'utf8')
}

beforeEach(() => {
  core.clearOrchestratedTargetsForTest()
  core.clearPendingReportsForTest()
  core.clearDispatchQueuesForTest()
  core.setProjectDiscoveryOptionsForTest(null)
  core.setDbUserDataDirForTest(null)
})

test('discoverKnownProjects 聚合四家 panel-state、SQLite 与内存目标并规范化去重', async () => {
  const dir = tempDir('orch 全项目 discovery ')
  try {
    const current = path.join(dir, '当前 项目')
    const other = path.join(dir, 'other-project')
    const sqliteProject = path.join(dir, 'sqlite-project')
    const memoryProject = path.join(dir, 'memory-project')
    for (const cwd of [current, other, sqliteProject, memoryProject]) fs.mkdirSync(cwd, { recursive: true })
    const claudeState = path.join(dir, 'claude-panel-state.json')
    const codexState = path.join(dir, 'codex-panel-state.json')
    writePanelState(claudeState, [
      { name: '当前项目', cwd: current, chats: [{ updatedAt: 1000 }] },
    ])
    // 同一路径的大小写/斜杠变体应合并，同时保留首次发现的真实 cwd 写法。
    writePanelState(codexState, [
      { name: '当前项目', cwd: `${current.replace(/\//g, '\\')}\\`, chats: [{ updatedAt: 2000 }] },
      { name: 'Codex 项目', cwd: other, chats: [{ updatedAt: 3000 }] },
    ])
    const initSqlJs = require('sql.js')
    const SQL = await initSqlJs()
    const db = new SQL.Database()
    db.run(`CREATE TABLE sessions (
      chat_key TEXT PRIMARY KEY, agent TEXT, project_id TEXT, cwd TEXT, title TEXT,
      title_source TEXT, description TEXT, metadata_json TEXT, created_at INTEGER, updated_at INTEGER
    )`)
    db.run('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      'antigravity-session-sqlite', 'antigravity', '', sqliteProject, 'SQLite 会话', 'user', '', '{}', 1, 4,
    ])
    const projects = await discoverKnownProjects({
      userDataDir: dir,
      providers: [fakePanelProvider('claude', claudeState), fakePanelProvider('codex', codexState)],
      db,
      orchestratedTargets: [{ provider: 'codebuddy', cwd: memoryProject, projectName: '内存项目', updatedAt: 5000 }],
    })
    const currentHit = projects.find(project => path.normalize(project.cwd) === path.normalize(current))
    assert.ok(currentHit)
    assert.deepEqual(currentHit.providers, ['claude', 'codex'])
    assert.equal(currentHit.cwd, current, '保留原始 cwd 写法')
    assert.equal(currentHit.updatedAt, 2000000)
    for (const [cwd, provider] of [[other, 'codex'], [sqliteProject, 'antigravity'], [memoryProject, 'codebuddy']]) {
      const hit = projects.find(project => path.normalize(project.cwd) === path.normalize(cwd))
      assert.ok(hit, `应发现 ${cwd}`)
      assert.ok(hit.providers.includes(provider))
      assert.equal(hit.exists, true)
    }
    db.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('路径安全沙箱拦截根目录、Home 根、系统/凭据目录与 UNC，放行普通目录并支持自动创建', () => {
  const dir = tempDir('orch 安全门 normal project ')
  const userDataDir = tempDir('orch-user-data-')
  try {
    const existing = path.join(dir, '含 空格 与中文', 'my-app')
    fs.mkdirSync(existing, { recursive: true })
    assert.deepEqual(validateOrchestrationTargetCwd(existing), { ok: true, cwd: path.normalize(existing), createdDir: false })
    assert.equal(validateOrchestrationTargetCwd(path.join(existing, 'missing')).ok, false)
    assert.match(validateOrchestrationTargetCwd(path.join(existing, 'missing')).error, /create_dir: true/)

    const created = path.join(dir, 'brand new', 'nested project')
    const createResult = validateOrchestrationTargetCwd(created, { allowCreateDir: true })
    assert.equal(createResult.ok, true, createResult.error)
    assert.equal(createResult.createdDir, true)
    assert.equal(fs.statSync(created).isDirectory(), true)

    const filePath = path.join(dir, 'not-a-directory.txt')
    fs.writeFileSync(filePath, 'x')
    assert.match(validateOrchestrationTargetCwd(filePath).error, /文件而非目录/)
    const blocked = [
      ['C:\\', /根目录/],
      ['D:/', /根目录/],
      ['/', /根目录/],
      [os.homedir(), /主目录根/],
      ['C:\\Windows\\System32', /禁区/],
      [path.join(os.homedir(), '.ssh'), /私密凭据/],
      [path.join(os.homedir(), '.claude'), /官方配置/],
      [path.join(os.homedir(), '.codex'), /官方配置/],
      ['\\\\server\\share\\project', /UNC/],
      ['//server/share/project', /UNC/],
      ['relative/project', /绝对路径/],
      [path.join(userDataDir, 'nested'), /MindCraft/],
    ]
    for (const [cwd, pattern] of blocked) {
      const result = validateOrchestrationTargetCwd(cwd, { allowCreateDir: true, userDataDir })
      assert.equal(result.ok, false, `应拒绝 ${cwd}`)
      assert.match(result.error, pattern, cwd)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }
})

function registerGlobalDeps(sessionMap, sent) {
  for (const provider of ['claude', 'codex', 'antigravity', 'codebuddy']) {
    orchestrator.registerOrchestratorProvider(provider, {
      listProjectSessions: async cwd => (sessionMap[`${provider}:${path.normalize(cwd)}`] || []).map(session => ({
        resumeAllowed: true, cwd, ...session,
      })),
      runProgrammaticQuery: async payload => {
        sent.push({ provider, payload })
        if (provider === 'claude') return 0
        if (provider === 'codex') return { ok: true }
        return { accepted: true, runId: `${provider}-run` }
      },
      getRuntimeState: () => null,
      claimSession: async () => ({ ok: true }),
      abortSession: () => true,
      deleteSessionArtifacts: async () => true,
      log: () => {},
    })
  }
}

function setupKnownProjects(t, { withCurrentSession = true } = {}) {
  const dir = tempDir('orch-global-projects-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const current = path.join(dir, 'commander')
  const web = path.join(dir, 'mindcraft-web')
  const docs = path.join(dir, 'mindcraft-docs')
  for (const cwd of [current, web, docs]) fs.mkdirSync(cwd, { recursive: true })
  const stateFile = path.join(dir, 'claude-panel-state.json')
  writePanelState(stateFile, [
    { name: 'commander', cwd: current, chats: [] },
    { name: 'mindcraft-web', cwd: web, chats: [] },
    { name: 'mindcraft-docs', cwd: docs, chats: [] },
  ])
  core.setProjectDiscoveryOptionsForTest({
    userDataDir: path.join(dir, '.mindcraft-user-data'),
    providers: [fakePanelProvider('claude', stateFile)],
    db: { exec: () => [] },
  })
  const sessionMap = {
    [`codex:${path.normalize(web)}`]: [{ chatKey: 'codex-session-web-worker', title: '同名任务' }],
    [`codex:${path.normalize(docs)}`]: [{ chatKey: 'codex-session-docs-worker', title: '同名任务' }],
    [`codebuddy:${path.normalize(web)}`]: [{ chatKey: 'codebuddy-session-web-worker', title: 'WorkBuddy 跨池目标' }],
    [`antigravity:${path.normalize(web)}`]: [{ chatKey: 'antigravity-session-web-worker', title: 'AGY 跨池目标' }],
  }
  if (withCurrentSession) {
    sessionMap[`claude:${path.normalize(current)}`] = [{ chatKey: 'session-current-worker', title: '同名任务' }]
  }
  return { dir, current, web, docs, sessionMap }
}

test('orchestrate_list_sessions 支持 all_projects 与 project，并合并四家跨项目摘要', async t => {
  const { current, web, sessionMap } = setupKnownProjects(t)
  const sent = []
  registerGlobalDeps(sessionMap, sent)
  const ctx = { cwd: current, provider: 'claude', commander: { provider: 'claude', chatKey: 'session-commander' } }
  const all = parseResult(await orchestrator.dispatchOrchestratorTool('orchestrate_list_sessions', { all_projects: true }, ctx))
  assert.equal(all.scope, 'all-projects')
  assert.equal(all.projects.length, 3)
  assert.ok(all.sessions.some(session => session.provider === 'codex' && session.project === 'mindcraft-web' && session.cwd === web))
  assert.ok(all.sessions.some(session => session.provider === 'codebuddy'))
  assert.ok(all.sessions.some(session => session.provider === 'antigravity'))

  const onlyCodex = parseResult(await orchestrator.dispatchOrchestratorTool('orchestrate_list_sessions', {
    all_projects: true, provider: 'codex',
  }, ctx))
  assert.ok(onlyCodex.sessions.every(session => session.provider === 'codex'))
  const oneProject = parseResult(await orchestrator.dispatchOrchestratorTool('orchestrate_list_sessions', {
    project: 'mindcraft-web', provider: 'codebuddy',
  }, ctx))
  assert.equal(oneProject.cwd, web)
  assert.equal(oneProject.isCrossProject, true)
  assert.deepEqual(oneProject.sessions.map(session => session.title), ['WorkBuddy 跨池目标'])
})

test('同名会话默认严格优先当前项目；跨项目多候选列项目/provider/尾号并拒绝串仓', async t => {
  const { current, sessionMap } = setupKnownProjects(t)
  const sent = []
  registerGlobalDeps(sessionMap, sent)
  const ctx = { cwd: current, provider: 'claude', commander: { provider: 'claude', chatKey: 'session-commander' } }
  const currentResult = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: '同名任务', prompt: '只做当前项目任务',
  }, ctx)
  assert.equal(currentResult.isError, false, currentResult.content[0].text)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].provider, 'claude')
  assert.equal(sent[0].payload.cwd, current)
  assert.equal(sent[0].payload.sessionId, 'session-current-worker')
})

test('跨项目无当前命中时多同名候选报错消歧，显式 project 可跨四家精准路由', async t => {
  const { current, web, docs, sessionMap } = setupKnownProjects(t, { withCurrentSession: false })
  const sent = []
  registerGlobalDeps(sessionMap, sent)
  for (const [cwd, chatKey] of [[web, 'codex-session-web-worker'], [docs, 'codex-session-docs-worker']]) {
    core.recordOrchestratedTarget({ provider: 'codex', chatKey, title: '同名任务', cwd, by: 'session-other-commander', byCwd: cwd })
  }
  const ctx = { cwd: current, provider: 'claude', commander: { provider: 'claude', chatKey: 'session-commander' } }
  const ambiguous = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: '同名任务', prompt: '不能盲猜', create: true,
  }, ctx)
  assert.equal(ambiguous.isError, true, ambiguous.content[0].text)
  const body = parseResult(ambiguous)
  assert.match(body.error, /跨项目候选|歧义/)
  assert.equal(body.candidates.length, 2)
  assert.ok(body.candidates.every(candidate => candidate.project && candidate.provider && candidate.chatKeyTail))
  assert.equal(sent.length, 0)

  const routed = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    project: 'mindcraft-web', session: 'WorkBuddy 跨池目标', prompt: '跨四家派发', provider: 'claude',
  }, ctx)
  assert.equal(routed.isError, false, routed.content[0].text)
  assert.equal(parseResult(routed).provider, 'codebuddy')
  assert.equal(sent[0].provider, 'codebuddy')
  assert.equal(sent[0].payload.cwd, web)
  assert.equal(sent[0].payload._orchestration.sender.cwd, current)
  assert.equal(sent[0].payload._orchestration.sender.projectName, 'commander')
  assert.equal(sent[0].payload._orchestration.sender.isCrossProject, true)
})

test('orchestrate_send 在全新空目录为四家 Agent 建项并首次纳管，返回 createdDir/cwd', async t => {
  const { current, sessionMap } = setupKnownProjects(t)
  const sent = []
  registerGlobalDeps(sessionMap, sent)
  core.setDbUserDataDirForTest(path.join(current, '.mindcraft-test-user-data'))
  const ctx = { cwd: current, provider: 'claude', commander: { provider: 'claude', chatKey: 'session-commander', cwd: current } }
  for (const provider of ['claude', 'codex', 'antigravity', 'codebuddy']) {
    const cwd = path.join(current, 'new empty projects', `${provider} 项目`)
    const result = await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
      provider, cwd, create_dir: true, create: true,
      session: `${provider} 新会话`, prompt: `在 ${provider} 新项目中执行任务`,
    }, ctx)
    assert.equal(result.isError, false, result.content[0].text)
    const body = parseResult(result)
    assert.equal(body.created, true)
    assert.equal(body.createdDir, true)
    assert.equal(body.cwd, path.normalize(cwd))
    assert.equal(fs.statSync(cwd).isDirectory(), true)
    const dispatch = sent.find(item => item.provider === provider && item.payload.cwd === path.normalize(cwd))
    assert.ok(dispatch, `${provider} 应在目标 cwd 启动`)
    assert.equal(core.getOrchestratedTargetsForTest().get(dispatch.payload.sessionId).cwd, path.normalize(cwd))
  }
})

test('跨项目 dispatch/report 元数据与汇报头标注项目名，并保留 cwd 跳转载荷', () => {
  const commanderCwd = 'D:/work/commander'
  const targetCwd = 'D:/work/mindcraft-web'
  const dispatch = orchestrator.buildOrchestrationUserMessageFields({
    cwd: targetCwd,
    _orchestration: {
      by: 'session-commander-12345678', kind: 'dispatch',
      sender: { provider: 'claude', title: '指挥官', chatKey: 'session-commander-12345678', cwd: commanderCwd },
    },
  })
  assert.equal(dispatch.orchestrationMeta.isCrossProject, true)
  assert.equal(dispatch.orchestrationMeta.projectName, 'commander')
  assert.equal(dispatch.orchestrationMeta.sender.cwd, commanderCwd)
  assert.equal(dispatch.orchestrationMeta.sender.isCrossProject, true)

  const report = orchestrator.buildOrchestrationUserMessageFields({
    cwd: commanderCwd,
    _orchestration: {
      by: 'orchestration-report', report: true,
      targets: [{ provider: 'codex', title: 'Web Worker', chatKey: 'codex-session-12345678', cwd: targetCwd, projectName: 'mindcraft-web', isCrossProject: true }],
    },
  })
  assert.equal(report.orchestrationMeta.targets[0].cwd, targetCwd)
  assert.equal(report.orchestrationMeta.targets[0].isCrossProject, true)
  const text = core.formatOrchReport([{
    provider: 'codex', targetChatKey: 'codex-session-12345678', title: 'Web Worker',
    cwd: targetCwd, reason: 'completed', summary: '完成',
  }], [], commanderCwd)
  assert.match(text, /\[codex · mindcraft-web\] Web Worker/)
  const sameProjectText = core.formatOrchReport([{
    provider: 'codex', targetChatKey: 'codex-session-87654321', title: 'Same Project Worker',
    cwd: commanderCwd, reason: 'completed', summary: '完成',
  }], [], commanderCwd)
  assert.match(sameProjectText, /\[codex\] Same Project Worker/)
  assert.doesNotMatch(sameProjectText, /\[codex ·/)
  assert.equal(core.resolveFolderBasename('D:\\work\\mindcraft-web\\'), 'mindcraft-web')
  assert.deepEqual(core.projectCwdSnapshot(targetCwd, commanderCwd), {
    cwd: targetCwd, projectName: 'mindcraft-web', isCrossProject: true,
  })
  assert.deepEqual(core.projectCwdSnapshot(commanderCwd, 'd:\\work\\commander\\'), {
    cwd: commanderCwd, projectName: 'commander', isCrossProject: false,
  })
})

test('登记 cwd 缺失时从 SQLite sessions 双补目标/指挥目录，跨项目汇报元数据不漏判', async t => {
  const initSqlJs = require('sql.js')
  const SQL = await initSqlJs()
  const db = new SQL.Database()
  t.after(() => {
    core.setProjectDiscoveryOptionsForTest(null)
    db.close()
  })
  db.run(`CREATE TABLE sessions (
    chat_key TEXT PRIMARY KEY, agent TEXT, project_id TEXT, cwd TEXT, title TEXT,
    title_source TEXT, description TEXT, metadata_json TEXT, created_at INTEGER, updated_at INTEGER
  )`)
  const commander = 'session-commander-sqlite-12345678'
  const worker = 'session-worker-sqlite-abcdefgh'
  const commanderCwd = 'D:/work/mindcraft-agent'
  const targetCwd = 'D:/work/mindcraft-web'
  const insert = 'INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  db.run(insert, [commander, 'claude', '', commanderCwd, '指挥官', 'user', '', '{}', 1, 2])
  db.run(insert, [worker, 'claude', '', targetCwd, 'Web Worker', 'user', '', '{}', 1, 3])
  core.setProjectDiscoveryOptionsForTest({ db, providers: [] })

  const sent = []
  orchestrator.registerOrchestratorProvider('claude', {
    listProjectSessions: async () => [],
    runProgrammaticQuery: async payload => { sent.push(payload); return 0 },
    getRuntimeState: () => null,
    claimSession: async () => ({ ok: true }),
    abortSession: () => true,
    log: () => {},
  })
  core.recordOrchestratedTarget({
    provider: 'claude', chatKey: worker, title: 'Web Worker', cwd: '',
    by: commander, byCwd: '', notifyDone: true,
  })
  const registered = core.getOrchestratedTargetsForTest().get(worker)
  assert.equal(registered.cwd, targetCwd)
  assert.equal(registered.byCwd, commanderCwd)
  assert.equal(registered.projectName, 'mindcraft-web')

  core.queueOrchDoneReport({ sessionId: worker, reason: 'completed' })
  await core.flushOrchReports(commander)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].cwd, commanderCwd)
  assert.match(sent[0].prompt, /\[claude · mindcraft-web\] Web Worker/)
  assert.deepEqual(sent[0]._orchestration.targets[0], {
    title: 'Web Worker', chatKey: worker, chatKeyTail: 'abcdefgh', provider: 'claude', reason: 'completed',
    cwd: targetCwd, projectName: 'mindcraft-web', isCrossProject: true,
  })
})

test('createOrchestratedProject 后台建项不抢焦点/清输入，空占位仍原位升级', () => {
  const start = shellSource.indexOf('function createOrchestratedProject(cwd) {')
  const end = shellSource.indexOf('\nasync function fetchScanSummaries', start)
  assert.ok(start >= 0 && end > start)
  const create = new Function(
    'reusableEmptyActiveProject', 'activeProject', 'nextProjectId', 'getCwdBasename', 't',
    'projects', 'activeProjectId', 'activeChatId', 'inputText', 'pendingImages', 'setLastProjectCwd', 'saveHistory',
    `${shellSource.slice(start, end)}\nreturn createOrchestratedProject;`,
  )
  const projects = { value: [] }
  const activeProject = { value: { id: 'locked', cwdLocked: true } }
  const activeProjectId = { value: 'locked' }
  const activeChatId = { value: 'chat-current' }
  const inputText = { value: '正在输入，不能清空' }
  const pendingImages = { value: ['image-a'] }
  const saved = []
  const run = create(
    () => null, activeProject, () => 'background-project', cwd => cwd.split('/').pop(), key => key,
    projects, activeProjectId, activeChatId, inputText, pendingImages, () => { throw new Error('后台不得改 last cwd') },
    options => saved.push(options),
  )
  const project = run('D:/new/project')
  assert.equal(project.id, 'background-project')
  assert.equal(activeProjectId.value, 'locked')
  assert.equal(activeChatId.value, 'chat-current')
  assert.equal(inputText.value, '正在输入，不能清空')
  assert.deepEqual(pendingImages.value, ['image-a'])
  assert.equal(saved.length, 1)

  const placeholder = { id: 'placeholder', cwd: '', cwdLocked: false, chats: [] }
  activeProject.value = placeholder
  const foreground = create(
    () => placeholder, activeProject, () => 'unused', () => 'new-project', key => key,
    projects, activeProjectId, activeChatId, inputText, pendingImages, () => {}, () => {},
  )( 'D:/new/project' )
  assert.equal(foreground, placeholder)
  assert.equal(activeProjectId.value, 'placeholder')
  assert.equal(activeChatId.value, null)
  assert.equal(inputText.value, '')
  assert.deepEqual(pendingImages.value, [])
})

test('四家共用待处理定位条识别权限/问答/计划卡，Claude 不再渲染重复横条', () => {
  const start = shellSource.indexOf('function shellPendingInteractionKind(message) {')
  const end = shellSource.indexOf('\nconst pendingShellInteraction = computed', start)
  assert.ok(start >= 0 && end > start)
  const helpers = new Function(`${shellSource.slice(start, end)}\nreturn { shellPendingInteractionKind, findPendingShellInteraction, shellPendingToolSummary };`)()
  const permission = { id: 'p1', role: 'tool', status: 'pending', toolName: 'shell', bashCmd: 'npm test' }
  const question = { id: 'q1', role: 'tool', status: 'pending', detailKind: 'question' }
  const plan = { id: 'pl1', role: 'tool', status: 'pending', detailKind: 'plan' }
  assert.equal(helpers.shellPendingInteractionKind(permission), 'permission')
  assert.equal(helpers.shellPendingInteractionKind(question), 'question')
  assert.equal(helpers.shellPendingInteractionKind(plan), 'plan')
  assert.equal(helpers.findPendingShellInteraction([permission, question, plan]), plan)
  assert.equal(helpers.findPendingShellInteraction([{ ...permission, status: 'done' }]), null)
  assert.equal(helpers.shellPendingToolSummary(permission), 'npm test')
  assert.match(shellSource, /data-testid="pending-interaction-locator"/)
  assert.match(shellSource, /jumpToMessage\(message\.id, \{ behavior: 'smooth' \}\)/)
  const claude = fs.readFileSync(path.join(root, 'packages/agent/src/components/claudeCode/index.vue'), 'utf8')
  assert.doesNotMatch(claude, /class="claude-pending-locator"/)
  const codehub = fs.readFileSync(path.join(root, 'packages/agent/src/components/codeHub/index.vue'), 'utf8')
  assert.match(codehub, /_codehubShellReplay/)
  assert.match(codehub, /detail\.cwd/)
})

test('zh-CN 与 en 递归 key 100% 对齐，并包含跨项目及共用定位条文案', () => {
  const zh = JSON.parse(fs.readFileSync(path.join(root, 'src/locales/zh-CN.json'), 'utf8'))
  const en = JSON.parse(fs.readFileSync(path.join(root, 'src/locales/en.json'), 'utf8'))
  function keysOf(value, prefix = '', output = []) {
    for (const [key, child] of Object.entries(value || {})) {
      const full = prefix ? `${prefix}.${key}` : key
      if (child && typeof child === 'object' && !Array.isArray(child)) keysOf(child, full, output)
      else output.push(full)
    }
    return output.sort()
  }
  assert.deepEqual(keysOf(zh), keysOf(en))
  for (const key of ['pendingInteractionQuestion', 'pendingInteractionPlan', 'pendingInteractionPermission', 'inlineLocateCard', 'orchCrossProject']) {
    assert.ok(zh.agent[key], `zh missing ${key}`)
    assert.ok(en.agent[key], `en missing ${key}`)
  }
})
