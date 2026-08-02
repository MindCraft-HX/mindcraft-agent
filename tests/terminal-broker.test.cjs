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
