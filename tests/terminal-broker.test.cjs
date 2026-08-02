'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')

const { createTerminalBroker, BROKER_CHANNELS } = require('../electron/terminal/terminalBroker')
const { PROTOCOL_VERSION, LIMITS, TerminalProtocolError } = require('../electron/terminal/terminalHostProtocol')

const WIN_CMD = { version: PROTOCOL_VERSION, hostEpoch: 1 }

function createHarness({ workspaces = {}, startTime = 1_000 } = {}) {
  const hostCommands = []
  const viewPushes = []
  const rendererPushes = []
  let idCounter = 0
  let currentTime = startTime
  const broker = createTerminalBroker({
    sendToHost: command => hostCommands.push(command),
    pushToView: (viewId, payload) => viewPushes.push({ viewId, payload }),
    pushToRenderer: (windowId, payload) => rendererPushes.push({ windowId, payload }),
    resolveWorkspace: key => workspaces[key] || null,
    validateCwdImpl: cwd => {
      if (String(cwd).includes('MISSING')) throw new Error('ENOENT')
      return cwd
    },
    now: () => currentTime,
    createId: prefix => `${prefix}-${++idCounter}`,
  })
  return {
    broker,
    hostCommands,
    viewPushes,
    rendererPushes,
    advance(ms) { currentTime += ms },
    lastViewPush(viewId, channel) {
      return [...viewPushes].reverse().find(p => p.viewId === viewId && (!channel || p.payload.channel === channel))
    },
    lastRendererPush(windowId) {
      return [...rendererPushes].reverse().find(p => p.windowId === windowId)
    },
  }
}

function codeOf(fn) {
  try {
    fn()
  } catch (err) {
    assert.ok(err instanceof TerminalProtocolError, `expected TerminalProtocolError, got ${err}`)
    return err.code
  }
  throw new Error('expected throw')
}

const WORKSPACES = {
  'ws-a': { workspaceKey: 'ws-a', cwd: 'D:/repo/a', label: 'projA' },
  'ws-b': { workspaceKey: 'ws-b', cwd: 'D:/repo/b', label: 'projB' },
  'ws-gone': { workspaceKey: 'ws-gone', cwd: 'D:/MISSING/c', label: 'gone' },
}

function setupView(harness, { viewId = 'view-1', windowId = 'win-1' } = {}) {
  harness.broker.registerView({ viewId, viewEpoch: 1, ownerHostWindowId: windowId })
  return { viewId, windowId }
}

function grant(harness, { viewId = 'view-1', requestId = 'req-1', workspaceKey = 'ws-a' } = {}) {
  harness.broker.requestCreateGrant({ viewId, requestId, workspaceKey })
  return harness.lastViewPush(viewId, BROKER_CHANNELS.CREATE_GRANT).payload.cwdToken
}

function createTerminal(harness, options = {}) {
  const token = grant(harness, options)
  return harness.broker.handleViewCreate({
    viewId: options.viewId || 'view-1',
    requestId: options.requestId || 'req-1',
    cwdToken: token,
    cols: 80,
    rows: 24,
  }).terminalId
}

test('grant：未注册 workspace / 未注册 view / 失效 cwd 被拒绝', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  assert.equal(codeOf(() => h.broker.requestCreateGrant({ viewId: 'view-1', requestId: 'r1', workspaceKey: 'ws-x' })), 'workspace-not-authorized')
  assert.equal(codeOf(() => h.broker.requestCreateGrant({ viewId: 'view-x', requestId: 'r1', workspaceKey: 'ws-a' })), 'unknown-view')
  assert.equal(codeOf(() => h.broker.requestCreateGrant({ viewId: 'view-1', requestId: 'r1', workspaceKey: 'ws-gone' })), 'cwd-invalid')
})

test('grant：成功签发并单播 owner view；同 requestId 重试幂等同 token', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const first = h.broker.requestCreateGrant({ viewId: 'view-1', requestId: 'req-1', workspaceKey: 'ws-a' })
  assert.equal(first.status, 'granted')
  const token1 = h.lastViewPush('view-1', BROKER_CHANNELS.CREATE_GRANT).payload.cwdToken
  const second = h.broker.requestCreateGrant({ viewId: 'view-1', requestId: 'req-1', workspaceKey: 'ws-a' })
  assert.equal(second.status, 'duplicate')
  const token2 = h.lastViewPush('view-1', BROKER_CHANNELS.CREATE_GRANT).payload.cwdToken
  assert.equal(token1, token2)
})

test('create：token 一次性、绑定 view+request、过期失效', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  h.broker.registerView({ viewId: 'view-2', viewEpoch: 1, ownerHostWindowId: 'win-1' })
  const token = grant(h)

  // 绑定检查：别的 view / 别的 requestId 消费同一 token 均被拒
  assert.equal(codeOf(() => h.broker.handleViewCreate({ viewId: 'view-2', requestId: 'req-1', cwdToken: token, cols: 80, rows: 24 })), 'grant-invalid')
  assert.equal(codeOf(() => h.broker.handleViewCreate({ viewId: 'view-1', requestId: 'req-x', cwdToken: token, cols: 80, rows: 24 })), 'grant-invalid')

  const { terminalId } = h.broker.handleViewCreate({ viewId: 'view-1', requestId: 'req-1', cwdToken: token, cols: 80, rows: 24 })
  assert.ok(terminalId)
  // 一次性：重放同一 token 被拒
  assert.equal(codeOf(() => h.broker.handleViewCreate({ viewId: 'view-1', requestId: 'req-1', cwdToken: token, cols: 80, rows: 24 })), 'grant-invalid')

  // 过期：推进时间超过 TTL 后新 token 也失效
  const token2 = grant(h, { requestId: 'req-2' })
  h.advance(LIMITS.TOKEN_TTL_MS + 1)
  assert.equal(codeOf(() => h.broker.handleViewCreate({ viewId: 'view-1', requestId: 'req-2', cwdToken: token2, cols: 80, rows: 24 })), 'grant-invalid')
})

test('create：转发 create 命令携带 hostEpoch 与固定 shell 候选；状态投影给 owner 窗口', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  createTerminal(h)
  const command = h.hostCommands.find(c => c.type === 'create')
  assert.equal(command.hostEpoch, 1)
  assert.deepEqual(command.shellCandidates.map(c => c.shell), ['pwsh.exe', 'powershell.exe'])
  assert.equal(command.cwd, 'D:/repo/a')
  const state = h.lastRendererPush('win-1').payload
  assert.equal(state.channel, BROKER_CHANNELS.VIEW_STATE)
  assert.equal(state.terminals.length, 1)
  assert.equal(state.terminals[0].status, 'creating')
  assert.equal(state.activeTerminalId, state.terminals[0].terminalId)
  // 轻量投影不含 cwd（设计 6.3）
  assert.equal(JSON.stringify(state).includes('D:/repo'), false)
})

test('create：坏 cols/rows 不留半初始化 entry', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const token = grant(h)
  assert.equal(codeOf(() => h.broker.handleViewCreate({ viewId: 'view-1', requestId: 'req-1', cwdToken: token, cols: 99999, rows: 24 })), 'schema')
  assert.equal(h.broker.getViewState('view-1').terminals.length, 0)
  assert.equal(h.hostCommands.length, 0)
})

test('spawned：标题 = label: shell，同窗口重复加序号', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const t1 = createTerminal(h, { requestId: 'r1' })
  const t2 = createTerminal(h, { requestId: 'r2' })
  h.broker.handleHostEvent({ ...WIN_CMD, type: 'spawned', terminalId: t1, shell: 'powershell.exe', label: 'PowerShell', pid: 1 })
  h.broker.handleHostEvent({ ...WIN_CMD, type: 'spawned', terminalId: t2, shell: 'powershell.exe', label: 'PowerShell', pid: 2 })
  const state = h.broker.getViewState('view-1')
  assert.deepEqual(state.terminals.map(t => t.title), ['PowerShell', 'PowerShell (2)'])
  assert.deepEqual(state.terminals.map(t => t.status), ['running', 'running'])
})

test('data：只单播 owner view，不到其他 view / renderer', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  h.broker.registerView({ viewId: 'view-2', viewEpoch: 1, ownerHostWindowId: 'win-2' })
  const t1 = createTerminal(h, { requestId: 'r1' })
  h.broker.handleHostEvent({ ...WIN_CMD, type: 'data', terminalId: t1, seq: 1, data: 'hello' })
  const data = h.lastViewPush('view-1', BROKER_CHANNELS.DATA)
  assert.deepEqual(data.payload, { channel: BROKER_CHANNELS.DATA, terminalId: t1, seq: 1, data: 'hello' })
  assert.equal(h.viewPushes.filter(p => p.viewId === 'view-2' && p.payload.channel === BROKER_CHANNELS.DATA).length, 0)
  assert.equal(h.rendererPushes.filter(p => p.payload.data !== undefined).length, 0)
})

test('数据面 owner 校验：别的 view 不能 write/resize/kill/attach 他人 terminal', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  h.broker.registerView({ viewId: 'view-2', viewEpoch: 1, ownerHostWindowId: 'win-2' })
  const t1 = createTerminal(h, { requestId: 'r1' })
  assert.equal(codeOf(() => h.broker.handleViewWrite({ viewId: 'view-2', terminalId: t1, data: 'x' })), 'not-owner')
  assert.equal(codeOf(() => h.broker.handleViewResize({ viewId: 'view-2', terminalId: t1, cols: 80, rows: 24 })), 'not-owner')
  assert.equal(codeOf(() => h.broker.handleViewKill({ viewId: 'view-2', terminalId: t1 })), 'not-owner')
  assert.equal(codeOf(() => h.broker.handleViewAttach({ viewId: 'view-2', terminalId: t1, lastSeq: 0 })), 'not-owner')
  // owner 正常转发
  h.broker.handleViewWrite({ viewId: 'view-1', terminalId: t1, data: 'dir\r' })
  assert.deepEqual(h.hostCommands.at(-1), { ...WIN_CMD, type: 'write', terminalId: t1, data: 'dir\r' })
})

test('select/killActive：active id 由 broker 唯一维护', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const t1 = createTerminal(h, { requestId: 'r1' })
  const t2 = createTerminal(h, { requestId: 'r2' })
  assert.equal(h.broker.getViewState('view-1').activeTerminalId, t2)
  h.broker.selectTerminal({ viewId: 'view-1', terminalId: t1 })
  assert.equal(h.lastViewPush('view-1', BROKER_CHANNELS.ACTIVATE).payload.terminalId, t1)
  assert.equal(h.broker.getViewState('view-1').activeTerminalId, t1)
  assert.equal(codeOf(() => h.broker.selectTerminal({ viewId: 'view-1', terminalId: 'term-x' })), 'not-owner')
  h.broker.killActive({ viewId: 'view-1' })
  assert.deepEqual(h.hostCommands.at(-1), { ...WIN_CMD, type: 'kill', terminalId: t1 })
})

test('exit：单播 EXIT、移除 descriptor、active 回退到最近一个', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const t1 = createTerminal(h, { requestId: 'r1' })
  const t2 = createTerminal(h, { requestId: 'r2' })
  h.broker.handleHostEvent({ ...WIN_CMD, type: 'exit', terminalId: t2, exitCode: 0, signal: '' })
  assert.equal(h.lastViewPush('view-1', BROKER_CHANNELS.EXIT).payload.exitCode, 0)
  const state = h.broker.getViewState('view-1')
  assert.deepEqual(state.terminals.map(t => t.terminalId), [t1])
  assert.equal(state.activeTerminalId, t1)
})

test('A1-1 grant 囤积：spawn 时复核限额，绕过签发检查的堆积 token 被拒', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  // 签发 9 个 token：期间 live count=0，签发检查全部通过（可囤积）
  const tokens = []
  for (let i = 0; i < LIMITS.MAX_TERMINALS_PER_WINDOW + 1; i += 1) {
    tokens.push(grant(h, { requestId: `r-${i}` }))
  }
  assert.equal(tokens.length, LIMITS.MAX_TERMINALS_PER_WINDOW + 1)
  // 消费前 8 个 → 每窗口 8 满
  for (let i = 0; i < LIMITS.MAX_TERMINALS_PER_WINDOW; i += 1) {
    const { terminalId } = h.broker.handleViewCreate({ viewId: 'view-1', requestId: `r-${i}`, cwdToken: tokens[i], cols: 80, rows: 24 })
    assert.ok(terminalId)
  }
  assert.equal(h.broker.getViewState('view-1').terminals.length, LIMITS.MAX_TERMINALS_PER_WINDOW)
  // 第 9 个 token 真正 spawn 时复核限额 → 拒绝（不消费 token）
  assert.equal(codeOf(() => h.broker.handleViewCreate({
    viewId: 'view-1', requestId: 'r-8', cwdToken: tokens[8], cols: 80, rows: 24,
  })), 'limit')
  assert.equal(h.hostCommands.filter(c => c.type === 'create').length, LIMITS.MAX_TERMINALS_PER_WINDOW)
})

test('每窗口 8 / 全局 16 上限', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  h.broker.registerView({ viewId: 'view-2', viewEpoch: 1, ownerHostWindowId: 'win-2' })
  for (let i = 0; i < LIMITS.MAX_TERMINALS_PER_WINDOW; i += 1) {
    createTerminal(h, { requestId: `r-${i}` })
  }
  assert.equal(codeOf(() => h.broker.requestCreateGrant({ viewId: 'view-1', requestId: 'over', workspaceKey: 'ws-a' })), 'limit')
  // 另一个窗口不受 per-window 限制，可以继续到全局上限
  for (let i = 0; i < LIMITS.MAX_TERMINALS_GLOBAL - LIMITS.MAX_TERMINALS_PER_WINDOW; i += 1) {
    createTerminal(h, { viewId: 'view-2', requestId: `w2-${i}` })
  }
  assert.equal(codeOf(() => h.broker.requestCreateGrant({ viewId: 'view-2', requestId: 'over', workspaceKey: 'ws-b' })), 'limit')
})

test('旧 hostEpoch 事件丢弃；hostCrashed 全部标 crashed 并投影', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const t1 = createTerminal(h, { requestId: 'r1' })
  const before = h.viewPushes.length
  h.broker.handleHostEvent({ version: PROTOCOL_VERSION, hostEpoch: 99, type: 'data', terminalId: t1, seq: 1, data: 'x' })
  assert.equal(h.viewPushes.length, before) // stale 不转发

  const { hostEpoch } = h.broker.hostCrashed()
  assert.equal(hostEpoch, 2)
  assert.ok(h.lastViewPush('view-1', BROKER_CHANNELS.HOST_CRASHED))
  assert.equal(h.broker.getViewState('view-1').terminals[0].status, 'crashed')
  // 崩溃后旧 epoch(1) 事件丢弃
  const result = h.broker.handleHostEvent({ ...WIN_CMD, type: 'data', terminalId: t1, seq: 2, data: 'y' })
  assert.equal(result.status, 'stale-epoch')
})

test('view 销毁：kill 所属 PTY、清理 grant；window 销毁覆盖其全部 view', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const t1 = createTerminal(h, { requestId: 'r1' })
  const t2 = createTerminal(h, { requestId: 'r2' })
  grant(h, { requestId: 'pending' }) // 未消费 token 也要清
  h.broker.destroyWindow('win-1')
  const kills = h.hostCommands.filter(c => c.type === 'kill').map(c => c.terminalId)
  assert.deepEqual(kills.sort(), [t1, t2].sort())
  assert.equal(codeOf(() => h.broker.getViewState('view-1')), 'unknown-view')
  // view 已销毁，其 grant 路径不可再用
  assert.equal(codeOf(() => h.broker.requestCreateGrant({ viewId: 'view-1', requestId: 'r3', workspaceKey: 'ws-a' })), 'unknown-view')
})

test('同 viewId 新 epoch 重建：旧 PTY 全部回收', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const t1 = createTerminal(h, { requestId: 'r1' })
  h.broker.registerView({ viewId: 'view-1', viewEpoch: 2, ownerHostWindowId: 'win-1' })
  assert.deepEqual(h.hostCommands.at(-1), { ...WIN_CMD, type: 'kill', terminalId: t1 })
  assert.deepEqual(h.broker.getViewState('view-1').terminals, [])
})

test('crashed terminal 的 kill：不发 host 命令，本地移除', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const t1 = createTerminal(h, { requestId: 'r1' })
  h.broker.hostCrashed()
  const before = h.hostCommands.length
  const result = h.broker.handleViewKill({ viewId: 'view-1', terminalId: t1 })
  assert.equal(result.status, 'removed')
  assert.equal(h.hostCommands.length, before)
  assert.deepEqual(h.broker.getViewState('view-1').terminals, [])
})

test('host error 事件：descriptor 标 crashed 并投影状态', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const t1 = createTerminal(h, { requestId: 'r1' })
  h.broker.handleHostEvent({ ...WIN_CMD, type: 'error', terminalId: t1, code: 'spawn-failed', message: 'File not found' })
  assert.equal(h.broker.getViewState('view-1').terminals[0].status, 'crashed')
  assert.equal(h.lastRendererPush('win-1').payload.terminals[0].status, 'crashed')
})

// ── E 线：每项目独立终端（激活/自动建/回收 + workspaceKey 投影）──

test('E：VIEW_STATE/getViewState 每终端补 workspaceKey；创建时该项目活跃槽记忆', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const t1 = createTerminal(h, { requestId: 'r1', workspaceKey: 'ws-a' })
  const t2 = createTerminal(h, { requestId: 'r2', workspaceKey: 'ws-b' })
  for (const [terminalId, ws] of [[t1, 'ws-a'], [t2, 'ws-b']]) {
    const state = h.broker.getViewState('view-1')
    const entry = state.terminals.find(t => t.terminalId === terminalId)
    assert.equal(entry.workspaceKey, ws, `terminal ${terminalId} workspaceKey`)
    const renderer = h.lastRendererPush('win-1').payload
    assert.equal(renderer.terminals.find(t => t.terminalId === terminalId).workspaceKey, ws)
  }
  // 轻量投影仍然不含 cwd（设计 6.3 不变）
  assert.equal(JSON.stringify(h.lastRendererPush('win-1').payload).includes('D:/repo'), false)
})

test('E：activateWorkspace 选中已有项目终端（记忆槽优先于最新）并发 ACTIVATE', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const t1 = createTerminal(h, { requestId: 'r1', workspaceKey: 'ws-a' })
  const t2 = createTerminal(h, { requestId: 'r2', workspaceKey: 'ws-a' })
  const t3 = createTerminal(h, { requestId: 'r3', workspaceKey: 'ws-b' })
  // ws-a 记忆槽 = t2（该 ws 最后创建）。手动把 ws-a 记忆槽改到较旧的 t1
  //（模拟用户之前在 ws-a 里点过 t1 tab）
  h.broker.selectTerminal({ viewId: 'view-1', terminalId: t1 })
  assert.equal(h.broker.getViewState('view-1').activeTerminalId, t1)
  // 切到 ws-b（模拟用户此刻在项目 B）→ active = t3
  h.broker.activateWorkspace({ viewId: 'view-1', workspaceKey: 'ws-b' })
  assert.equal(h.broker.getViewState('view-1').activeTerminalId, t3)

  // 切回 ws-a → 恢复记忆槽 t1，而非最新 t2
  const pushesBefore = h.viewPushes.length
  const result = h.broker.activateWorkspace({ viewId: 'view-1', workspaceKey: 'ws-a' })
  assert.deepEqual(result, { status: 'selected', terminalId: t1 })
  assert.equal(h.broker.getViewState('view-1').activeTerminalId, t1)
  assert.equal(h.lastViewPush('view-1', BROKER_CHANNELS.ACTIVATE).payload.terminalId, t1)
  assert.ok(h.viewPushes.length > pushesBefore, '切项目应产生 ACTIVATE/投影')

  // 已是活跃目标 → noop：不重复发 ACTIVATE
  const pushesAfter = h.viewPushes.length
  const noop = h.broker.activateWorkspace({ viewId: 'view-1', workspaceKey: 'ws-a' })
  assert.equal(noop.status, 'selected')
  assert.equal(noop.terminalId, t1)
  assert.equal(h.viewPushes.length, pushesAfter, '已活跃不应重复推送')
})

test('E：activateWorkspace 空项目 autoCreate 经 grant 流程自动建首个', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const result = h.broker.activateWorkspace({ viewId: 'view-1', workspaceKey: 'ws-a', autoCreate: true })
  assert.equal(result.status, 'creating')
  assert.equal(result.grantStatus, 'granted')
  assert.ok(result.requestId)
  const grantPush = h.lastViewPush('view-1', BROKER_CHANNELS.CREATE_GRANT)
  assert.equal(grantPush.payload.requestId, result.requestId)
  assert.equal(h.hostCommands.length, 0, 'grant 阶段尚未 spawn')
  // 消费 token 真正 spawn → 会话属于 ws-a 且成为该项目活跃槽
  const terminalId = h.broker.handleViewCreate({
    viewId: 'view-1', requestId: result.requestId, cwdToken: grantPush.payload.cwdToken, cols: 80, rows: 24,
  }).terminalId
  assert.ok(terminalId)
  const state = h.broker.getViewState('view-1')
  assert.equal(state.terminals[0].workspaceKey, 'ws-a')
  assert.equal(state.activeTerminalId, terminalId)
})

test('E：activateWorkspace 空项目 autoCreate=false 返回 empty，不建不推', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const pushesBefore = h.viewPushes.length
  const result = h.broker.activateWorkspace({ viewId: 'view-1', workspaceKey: 'ws-a', autoCreate: false })
  assert.deepEqual(result, { status: 'empty' })
  assert.equal(h.viewPushes.length, pushesBefore, 'empty 不产生任何推送')
  assert.equal(h.hostCommands.length, 0)
})

test('E：activateWorkspace duplicate-create 去重——同项目未消费 grant 复用 requestId', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const first = h.broker.activateWorkspace({ viewId: 'view-1', workspaceKey: 'ws-a', autoCreate: true })
  assert.equal(first.status, 'creating')
  assert.equal(first.grantStatus, 'granted')
  // 连续/并发同项目激活：复用同一 requestId（pending），不签发第二个 token
  const second = h.broker.activateWorkspace({ viewId: 'view-1', workspaceKey: 'ws-a', autoCreate: true })
  assert.deepEqual(second, { status: 'creating', requestId: first.requestId, grantStatus: 'pending' })
  const grantPushes = h.viewPushes.filter(p => p.viewId === 'view-1' && p.payload.channel === BROKER_CHANNELS.CREATE_GRANT)
  assert.equal(grantPushes.length, 1, '同项目并发激活只签发一个 token')
  // 消费 token 后 pending 清空：后续激活走 candidates 分支，不再重复签发
  h.broker.handleViewCreate({
    viewId: 'view-1', requestId: first.requestId, cwdToken: grantPushes[0].payload.cwdToken, cols: 80, rows: 24,
  })
  const after = h.broker.activateWorkspace({ viewId: 'view-1', workspaceKey: 'ws-a', autoCreate: true })
  assert.equal(after.status, 'selected')
  assert.ok(after.terminalId)
  assert.equal(h.viewPushes.filter(p => p.viewId === 'view-1' && p.payload.channel === BROKER_CHANNELS.CREATE_GRANT).length, 1)
})

test('E：grant 过期清 per-workspace pending 标记，后续激活可重签新 token', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const first = h.broker.activateWorkspace({ viewId: 'view-1', workspaceKey: 'ws-a', autoCreate: true })
  assert.equal(first.grantStatus, 'granted')
  h.advance(LIMITS.TOKEN_TTL_MS + 1)
  const second = h.broker.activateWorkspace({ viewId: 'view-1', workspaceKey: 'ws-a', autoCreate: true })
  assert.equal(second.status, 'creating')
  assert.equal(second.grantStatus, 'granted')
  assert.notEqual(second.requestId, first.requestId, '过期后不再复用旧 requestId')
  assert.equal(h.viewPushes.filter(p => p.viewId === 'view-1' && p.payload.channel === BROKER_CHANNELS.CREATE_GRANT).length, 2)
})

test('E：removeTerminal 同项目回退时 push ACTIVATE 切换 xterm 缓冲', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const t1 = createTerminal(h, { requestId: 'r1', workspaceKey: 'ws-a' })
  const t2 = createTerminal(h, { requestId: 'r2', workspaceKey: 'ws-a' })
  h.broker.selectTerminal({ viewId: 'view-1', terminalId: t1 })
  h.broker.handleHostEvent({ ...WIN_CMD, type: 'exit', terminalId: t1, exitCode: 0, signal: '' })
  const activate = h.lastViewPush('view-1', BROKER_CHANNELS.ACTIVATE)
  assert.equal(activate.payload.terminalId, t2, '同项目回退应 push ACTIVATE 切到 t2')
  assert.equal(h.broker.getViewState('view-1').activeTerminalId, t2)
  // 另一项目的唯一会话退出 → 回退置 null，无 ACTIVATE（F-E renderer 侧负责重建）
  const t3 = createTerminal(h, { requestId: 'r3', workspaceKey: 'ws-b' })
  h.broker.handleHostEvent({ ...WIN_CMD, type: 'exit', terminalId: t3, exitCode: 0, signal: '' })
  assert.equal(h.broker.getViewState('view-1').activeTerminalId, null)
  const afterNull = h.lastViewPush('view-1', BROKER_CHANNELS.ACTIVATE)
  assert.equal(afterNull.payload.terminalId, t2, 't3 退出后不应再发 ACTIVATE（lastViewPush 仍是 t1→t2 的）')
})

test('E：killActive 按 workspaceKey 守卫——切项目后不误杀他项目会话', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const tA = createTerminal(h, { requestId: 'rA', workspaceKey: 'ws-a' })
  const tB = createTerminal(h, { requestId: 'rB', workspaceKey: 'ws-b' })
  assert.equal(h.broker.getViewState('view-1').activeTerminalId, tB) // 最后创建
  // 当前项目是 ws-a，但 active 仍是 ws-b 的 tB（active seam）→ 守卫拦截
  const result = h.broker.killActive({ viewId: 'view-1', workspaceKey: 'ws-a' })
  assert.deepEqual(result, { status: 'noop', reason: 'workspace-mismatch' })
  assert.equal(h.hostCommands.filter(c => c.type === 'kill').length, 0)
  // 缺省 workspaceKey（e2e 裸调用）保持旧行为：杀当前 active
  h.broker.killActive({ viewId: 'view-1' })
  assert.deepEqual(h.hostCommands.at(-1), { ...WIN_CMD, type: 'kill', terminalId: tB })
})

test('E：activateWorkspace 未授权/超限经 grant 拒绝（抛 TerminalProtocolError）', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  assert.equal(codeOf(() => h.broker.activateWorkspace({ viewId: 'view-1', workspaceKey: 'ws-x', autoCreate: true })), 'workspace-not-authorized')
  // 窗口塞满 → autoCreate 建不了，grant 限额拒绝
  for (let i = 0; i < LIMITS.MAX_TERMINALS_PER_WINDOW; i += 1) {
    createTerminal(h, { requestId: `r-${i}` })
  }
  assert.equal(codeOf(() => h.broker.activateWorkspace({ viewId: 'view-1', workspaceKey: 'ws-b', autoCreate: true })), 'limit')
})

test('E：reapWorkspace 杀+清该项目全部终端，active 悬空置 null，不影响他项目槽', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const t1 = createTerminal(h, { requestId: 'r1', workspaceKey: 'ws-a' })
  const t2 = createTerminal(h, { requestId: 'r2', workspaceKey: 'ws-b' })
  const t3 = createTerminal(h, { requestId: 'r3', workspaceKey: 'ws-a' })
  // active = t3（ws-a），ws-a 记忆槽 = t3，ws-b 记忆槽 = t2
  const result = h.broker.reapWorkspace({ viewId: 'view-1', workspaceKey: 'ws-a' })
  assert.deepEqual(result, { status: 'reaped', count: 2 })
  assert.deepEqual(h.hostCommands.filter(c => c.type === 'kill').map(c => c.terminalId).sort(), [t1, t3].sort())
  const state = h.broker.getViewState('view-1')
  assert.deepEqual(state.terminals.map(t => t.terminalId), [t2])
  assert.equal(state.terminals[0].workspaceKey, 'ws-b')
  // active 属于被回收项目 → null（绝不跳到 ws-b 的 t2）
  assert.equal(state.activeTerminalId, null)
  // ws-b 记忆槽保留：再激活 ws-b 恢复 t2
  const activate = h.broker.activateWorkspace({ viewId: 'view-1', workspaceKey: 'ws-b' })
  assert.deepEqual(activate, { status: 'selected', terminalId: t2 })
  assert.equal(h.broker.getViewState('view-1').activeTerminalId, t2)
})

test('E：reapWorkspace 后 active 属于他项目时保留', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const t1 = createTerminal(h, { requestId: 'r1', workspaceKey: 'ws-a' })
  const t2 = createTerminal(h, { requestId: 'r2', workspaceKey: 'ws-b' })
  h.broker.selectTerminal({ viewId: 'view-1', terminalId: t2 }) // active = t2 (ws-b)
  const result = h.broker.reapWorkspace({ viewId: 'view-1', workspaceKey: 'ws-a' })
  assert.deepEqual(result, { status: 'reaped', count: 1 })
  const state = h.broker.getViewState('view-1')
  assert.deepEqual(state.terminals.map(t => t.terminalId), [t2])
  assert.equal(state.activeTerminalId, t2)
  // 空 workspace 回收 → count 0，无副作用
  const noop = h.broker.reapWorkspace({ viewId: 'view-1', workspaceKey: 'ws-gone' })
  assert.deepEqual(noop, { status: 'reaped', count: 0 })
  assert.deepEqual(h.broker.getViewState('view-1').terminals.map(t => t.terminalId), [t2])
})

test('E：removeTerminal 活跃回退只限同项目，绝不跨项目跳', () => {
  const h = createHarness({ workspaces: WORKSPACES })
  setupView(h)
  const t1 = createTerminal(h, { requestId: 'r1', workspaceKey: 'ws-a' })
  const t2 = createTerminal(h, { requestId: 'r2', workspaceKey: 'ws-b' })
  h.broker.selectTerminal({ viewId: 'view-1', terminalId: t1 })
  // t1 (ws-a) 退出：同项目已无剩余 → active 置 null，而不是跳到 ws-b 的 t2
  h.broker.handleHostEvent({ ...WIN_CMD, type: 'exit', terminalId: t1, exitCode: 0, signal: '' })
  const state = h.broker.getViewState('view-1')
  assert.deepEqual(state.terminals.map(t => t.terminalId), [t2])
  assert.equal(state.activeTerminalId, null)
})
