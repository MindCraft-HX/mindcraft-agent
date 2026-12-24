'use strict'

/**
 * 上线前审查 C1：重启后 / 侧栏扫描出的会话续聊必须 resume 原 CLI 会话。
 * 同一 harness 顺带覆盖主进程 IPC 层的其它审查项：C3（RENAME_SESSION）、
 * C5（能力探测窗口内中止）、D1/D2/D3（登录）、D4/D5（会话扫描与删除）、
 * D6（发送前检查失败回 accepted:false）。
 *
 * 加载真实 codebuddyAgent.js，stub 掉 electron、CLI 客户端、能力探测与
 * 转写目录（指向临时 home），直接调用注册到 ipcMain 的 AGENT_QUERY 等 handler。
 * 不启动 codebuddy CLI，不发任何模型请求。
 */

const test = require('node:test')
const { beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ELECTRON_DIR = path.join(__dirname, '..', 'packages', 'agent', 'electron')
const { CODEBUDDY_CHANNELS } = require('../packages/agent/shared/ipcChannels')
const {
  PERMISSION_MODES, isResponsesApi, RESPONSES_API, RESPONSES_SUPPORTED_EFFORTS,
} = require('../packages/agent/electron/codebuddy/cliTransport')
const { getCodebuddyProjectsDir, _internal: { mappedProjectDirName } } = require('../packages/agent/electron/codebuddy/sessionScan')

// 转写扫描只看临时 home（os.homedir 在调用时取值）
const realHomedir = os.homedir
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-cb-resume-'))
os.homedir = () => tmpHome
process.on('exit', () => {
  os.homedir = realHomedir
  try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch (_) {}
})

// ---------------------------------------------------------------------------
// stubs
// ---------------------------------------------------------------------------

const handlers = {}
function stubModule(resolvedPath, exports) {
  require.cache[resolvedPath] = { id: resolvedPath, filename: resolvedPath, loaded: true, exports, children: [], paths: [] }
  return exports
}

/** 主窗口列表：编排派发取第一个未销毁窗口的 webContents 当渲染端 sender（D6） */
const windows = []
try {
  stubModule(require.resolve('electron', { paths: [ELECTRON_DIR] }), {
    ipcMain: {
      handle(channel, fn) { handlers[channel] = fn },
      on() {},
    },
    BrowserWindow: { getAllWindows: () => windows },
  })
} catch (_) { /* electron 未安装时 require 本身就会失败，用例会直接暴露 */ }

const orchestratorCalls = []
/** 各 provider 注册进编排器的 dep（D6：直接驱动 codebuddy 的 runProgrammaticQuery） */
const orchestratorDeps = {}
stubModule(path.join(ELECTRON_DIR, 'shared', 'orchestrator.js'), {
  registerOrchestratorProvider(provider, dep) { orchestratorDeps[provider] = dep },
  notifyOrchestratorTurnDone(payload) { orchestratorCalls.push(payload) },
  buildOrchestrationUserMessageFields(payload) {
    const source = payload?._orchestration || {}
    return {
      orchestrationReport: source.report === true,
      orchestratedBy: String(source.by || ''),
      orchestrationMeta: { kind: source.kind === 'console' ? 'console' : 'dispatch', targets: [] },
    }
  },
})
stubModule(path.join(ELECTRON_DIR, 'userDataPath.js'), { getMindCraftUserDataDir: () => tmpHome })
stubModule(path.join(ELECTRON_DIR, 'db', 'index.js'), { getDb: async () => null, persistDb: async () => {} })
let providerPayload = { providers: [], activeIdx: -1 }
stubModule(path.join(ELECTRON_DIR, 'db', 'providerStorage', 'index.js'), {
  getProviders: () => providerPayload,
  setProviders: (_db, _provider, payload) => { providerPayload = JSON.parse(JSON.stringify(payload)); return { ok: true } },
})
stubModule(path.join(ELECTRON_DIR, 'shared', 'shellPathHelper.js'), { getFullEnv: () => ({
  CODEBUDDY_API_KEY: 'inherited-fixture-key', CODEBUDDY_BASE_URL: 'https://inherited.invalid', PATH: 'fixture',
}) })
stubModule(path.join(ELECTRON_DIR, 'codebuddy', 'environmentIpc.js'), { registerCodebuddyEnvironmentIpc() {} })
/** 面板状态写入结果覆写（E2：IPC 必须把失败如实带回渲染端） */
let panelWriteOutcome = { ok: true, error: '' }
stubModule(path.join(ELECTRON_DIR, 'codebuddy', 'panelState.js'), {
  createCodebuddyPanelStateStore: () => ({
    readPanelState: () => null,
    writePanelState: () => ({ ...panelWriteOutcome }),
  }),
})
/** 应用内授权窗口开合记录（上线前审查 D1 / D2：登录终态必须关窗） */
const authWindowCalls = { open: [], close: 0 }
stubModule(path.join(ELECTRON_DIR, 'codebuddy', 'authWindow.js'), {
  createCodebuddyAuthWindowOpener: () => ({
    openCodebuddyAuthWindow(url) { authWindowCalls.open.push(url); return { ok: true, reused: false } },
    closeCodebuddyAuthWindow() { authWindowCalls.close += 1 },
  }),
})
/**
 * 假的 loginHost（不拉 pty）：真实模块只在 node 层跑通状态机（见 codebuddy-login-host.test.cjs），
 * 这里只验证 codebuddyAgent 对登录状态的 IPC 编排。用例经 loginHostOnStart 推送状态序列。
 */
const realLoginHost = require(path.join(ELECTRON_DIR, 'codebuddy', 'loginHost.js'))
const { LOGIN_HOST_STATES } = realLoginHost
const loginHostCalls = []
let loginHostOnStart = null
let loginProbeCalls = 0
const logoutHostCalls = []
let logoutHostOnStart = null
let logoutHostOutcome = { ok: true, state: 'done' }
stubModule(path.join(ELECTRON_DIR, 'codebuddy', 'loginHost.js'), {
  LOGIN_HOST_STATES,
  createCodebuddyLogoutHost(options) {
    const host = {
      options,
      async start() {
        logoutHostCalls.push(options)
        if (logoutHostOnStart) await logoutHostOnStart(options)
        options.onState?.(logoutHostOutcome.state || 'done')
        return logoutHostOutcome
      },
      cancel() {},
    }
    return host
  },
  createCodebuddyLoginHost(options) {
    const host = {
      options,
      state: LOGIN_HOST_STATES.STARTING,
      authorizationUrl: '',
      emit(state, payload = {}) {
        host.state = state
        if (payload.authorizationUrl !== undefined) host.authorizationUrl = payload.authorizationUrl
        options.onState(state, payload)
      },
      cancel() { host.emit(LOGIN_HOST_STATES.CANCELLED, { reason: 'user-cancelled' }); host.emit(LOGIN_HOST_STATES.EXITED) },
      async start() { if (loginHostOnStart) await loginHostOnStart(host) },
    }
    loginHostCalls.push(host)
    return host
  },
  probeCodebuddyLoginChannel: async () => { loginProbeCalls += 1; return { ok: false } },
})
/** CLI 路径覆写（'' = 未安装，上线前审查 D6）；默认按已安装处理 */
let cliPath = 'C:/fake/codebuddy.cmd'
stubModule(path.join(ELECTRON_DIR, 'codebuddy', 'environment.js'), {
  findGlobalCodebuddyPath: () => cliPath,
  findGlobalCodebuddyPathAsync: async () => cliPath,
  getConfiguredCodebuddyPath: () => '',
  isExecutableHealthy: () => true,
  isExecutableHealthyAsync: async () => true,
  clearGlobalCodebuddyPathCache() {},
  setCodebuddyConfRef() {},
  isInstallingCodebuddy: () => false,
  setInstallingCodebuddy() {},
})
/** 能力探测闸门：默认立即放行；用例把它换成挂起的 Promise 模拟冷缓存探测窗口 */
let capabilityGate = Promise.resolve()
/** 探测结果覆写（null = 兼容）；Error 项 = 探测本身抛错。codebuddyAgent 在加载时
 * 解构捕获了函数，只能经闭包变量切换 */
let capabilityOutcome = null
stubModule(path.join(ELECTRON_DIR, 'codebuddy', 'cliCapabilities.js'), {
  getCodebuddyCliCapabilities: async () => {
    await capabilityGate
    if (capabilityOutcome instanceof Error) throw capabilityOutcome
    return capabilityOutcome || { compatible: true, capabilities: {}, version: '0.0.0-fake' }
  },
})

/** 下一轮 thread 要回放的事件；函数项用于"CLI 在本轮内落盘 / 阻塞"等副作用，Error 项即抛出 */
let script = []
const cliCalls = []
const clientConfigs = []
function makeThread(threadId, options) {
  const thread = {
    id: threadId || null,
    options,
    async runStreamed(_input, { signal: _signal } = {}) {
      thread.lastInput = _input // 用例核对图片附件是否真的进了本轮输入（E4）
      const events = script
      script = []
      return {
        events: (async function* () {
          for (const ev of events) {
            // 函数项拿到本轮 signal：可以模拟「被中止时 CLI 线程以 AbortError 结束」
            if (typeof ev === 'function') { await ev(thread, _signal); continue }
            if (ev instanceof Error) throw ev
            // 与真实 transport 一致：system/init 回填 thread.id
            if (ev?.type === 'system' && ev.subtype === 'init' && ev.session_id) thread.id = ev.session_id
            yield ev
          }
        })(),
      }
    },
    cancel() {},
    forceCloseAfterTerminal() { return false },
  }
  return thread
}
class FakeCliClient {
  constructor(options) { clientConfigs.push(options) }
  startThread(options) { cliCalls.push({ kind: 'start', options }); return makeThread(null, options) }
  resumeThread(id, options) { cliCalls.push({ kind: 'resume', id, options }); return makeThread(id, options) }
}
// 只换掉客户端类；格式判断和档位清单用真实模块的（GET_API_CONFIG 据此告诉输入框渠道的 API 格式）
stubModule(path.join(ELECTRON_DIR, 'codebuddy', 'cliTransport.js'), {
  CodebuddyCliClient: FakeCliClient, PERMISSION_MODES, isResponsesApi, RESPONSES_API, RESPONSES_SUPPORTED_EFFORTS,
})

const codebuddyAgent = require(path.join(ELECTRON_DIR, 'codebuddyAgent.js'))
codebuddyAgent.setupCodebuddyCliHandlers({ getParentWindow: () => null })
const agentQuery = handlers[CODEBUDDY_CHANNELS.AGENT_QUERY]
const activeRuns = handlers[CODEBUDDY_CHANNELS.AGENT_ACTIVE_RUNS]
const agentAbort = handlers[CODEBUDDY_CHANNELS.AGENT_ABORT]
assert.ok(agentQuery && activeRuns && agentAbort, 'AGENT_QUERY / AGENT_ABORT / AGENT_ACTIVE_RUNS handlers must be registered')
const loginStart = handlers[CODEBUDDY_CHANNELS.LOGIN_START]
const loginCancel = handlers[CODEBUDDY_CHANNELS.LOGIN_CANCEL]
const openAuthWindow = handlers[CODEBUDDY_CHANNELS.OPEN_AUTH_WINDOW]
assert.ok(loginStart && loginCancel && openAuthWindow, 'LOGIN_START / LOGIN_CANCEL / OPEN_AUTH_WINDOW handlers must be registered')
const savePanelState = handlers[CODEBUDDY_CHANNELS.SAVE_CODE_PANEL_STATE]
assert.ok(savePanelState, 'SAVE_CODE_PANEL_STATE handler must be registered')

beforeEach(async () => {
  await handlers[CODEBUDDY_CHANNELS.SET_AUTH_MODE](null, { authMode: 'account' })
})

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const init = (sessionId) => ({ type: 'system', subtype: 'init', session_id: sessionId, model: 'm1' })
const result = (extra = {}) => ({ type: 'result', subtype: 'success', is_error: false, session_id: 'x', ...extra })

function makeSender() {
  const sent = []
  return { sent, isDestroyed: () => false, send(channel, payload) { sent.push({ channel, payload }) } }
}

function waitFor(check, what, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    const poll = () => {
      const hit = check()
      if (hit) return resolve(hit)
      if (Date.now() >= deadline) return reject(new Error(`timed out waiting for ${what}`))
      setImmediate(poll)
    }
    poll()
  })
}

const doneOf = (sender) => sender.sent.find(m => m.channel === CODEBUDDY_CHANNELS.AGENT_DONE)?.payload
const messagesOf = (sender) => sender.sent
  .filter(m => m.channel === CODEBUDDY_CHANNELS.AGENT_MESSAGE)
  .map(m => m.payload.msg)
const systemErrorText = (msg) => (msg.message?.content || []).map(b => b.text).join('')
const nextTickish = () => new Promise(resolve => setImmediate(resolve))

let seq = 0
async function runTurn(payloadOverrides, events) {
  script = events
  cliCalls.length = 0
  orchestratorCalls.length = 0
  const sender = makeSender()
  const sessionId = `codebuddy-session-t${++seq}`
  const accepted = await agentQuery({ sender }, {
    prompt: '继续',
    cwd: tmpHome,
    sessionId,
    model: 'm1',
    permissionMode: 'readonly',
    ...payloadOverrides,
  })
  assert.deepEqual(accepted, { accepted: true, runId: accepted.runId })
  const done = await waitFor(() => doneOf(sender), 'AGENT_DONE')
  return { sender, sessionId, done, call: cliCalls[0] }
}

// ---------------------------------------------------------------------------
// tests
// ---------------------------------------------------------------------------

test('restart → first turn of an old chat resumes the CLI session named by the renderer payload', async () => {
  // 重启后主进程内存 Map 为空；渲染端 payload 带 tab.cliSessionId
  const { call, done } = await runTurn({ cliSessionId: 'cli-old-session' }, [
    init('cli-old-session'),
    result(),
  ])
  assert.equal(call.kind, 'resume')
  assert.equal(call.id, 'cli-old-session', '-r <cliSessionId>，而不是 startThread 新开会话')
  assert.equal(done.cliSessionId, 'cli-old-session')
  assert.equal(done.reason, 'completed')
})

test('renderer-supplied binding is visible to AGENT_ACTIVE_RUNS before system/init arrives', async () => {
  // run 在 system/init 之前 thread.id 还是空：此时只能靠写回内存 Map 的绑定回传，
  // 渲染端重启后的运行态对账（restoreActiveRuns 按 cliSessionId 匹配）才认得出这个 run
  let started = null
  let release = null
  const hasStarted = new Promise((resolve) => { started = resolve })
  const gate = new Promise((resolve) => { release = resolve })
  script = [async () => { started(); await gate }, init('cli-inflight'), result()]
  const sender = makeSender()
  await agentQuery({ sender }, {
    prompt: 'hi', cwd: tmpHome, sessionId: 'codebuddy-session-active', model: 'm1', cliSessionId: 'cli-inflight',
  })
  try {
    await hasStarted
    const runs = activeRuns()
    assert.equal(runs.length, 1)
    assert.equal(runs[0].chatKey, 'codebuddy-session-active')
    assert.equal(runs[0].cliSessionId, 'cli-inflight', 'init 到达前即回传调用方告知的绑定')
  } finally {
    release()
  }
  const done = await waitFor(() => doneOf(sender), 'AGENT_DONE')
  assert.equal(done.cliSessionId, 'cli-inflight')
})

test('new session: first turn learns the CLI session id and AGENT_DONE relocates the transcript path', async () => {
  const cwd = path.join(tmpHome, 'proj')
  fs.mkdirSync(cwd, { recursive: true })
  const writeTranscript = () => {
    const dir = path.join(getCodebuddyProjectsDir(tmpHome), mappedProjectDirName(cwd))
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'cli-brand-new.jsonl'), '{}\n')
  }
  const { call, done } = await runTurn({ cliSessionId: '', cwd }, [
    init('cli-brand-new'),
    writeTranscript, // CLI 在本轮内落盘
    result(),
  ])
  assert.equal(call.kind, 'start', '没有绑定 → startThread')
  assert.equal(done.cliSessionId, 'cli-brand-new')
  assert.equal(path.basename(done.filePath), 'cli-brand-new.jsonl', 'AGENT_DONE 携带按 cliSessionId 重新定位的 transcript 路径')
  assert.equal(fs.existsSync(done.filePath), true)
})

test('resume answered in a different session: explicit notice, turn still completes, tab rebinds to the returned id', async () => {
  const { call, done, sender } = await runTurn({ cliSessionId: 'cli-gone' }, [
    init('cli-fresh'),
    { type: 'assistant', message: { content: [{ type: 'text', text: 'answer' }] } },
    result(),
  ])
  assert.equal(call.kind, 'resume')
  const messages = messagesOf(sender)
  const noticeIndex = messages.findIndex(m => m.type === 'system' && m.subtype === 'notice')
  assert.ok(noticeIndex >= 0, 'CLI 未按请求续聊时必须给用户明确提示')
  const notice = messages[noticeIndex]
  // 提示里只露会话 id 尾 8 位（与转写文件名/侧栏一致）
  const tail = (id) => id.slice(-8)
  assert.ok(systemErrorText(notice).includes(`…${tail('cli-gone')}`) && systemErrorText(notice).includes(`…${tail('cli-fresh')}`), systemErrorText(notice))
  const assistantIndex = messages.findIndex(m => m.type === 'assistant')
  assert.ok(assistantIndex > noticeIndex, '提示先于回复到达')
  assert.equal(done.reason, 'completed')
  assert.equal(done.cliSessionId, 'cli-fresh')
})

test('resume turn where the CLI reports an error keeps the original binding and surfaces the CLI text', async () => {
  const { done, sender } = await runTurn({ cliSessionId: 'cli-missing' }, [
    init('cli-missing'),
    result({ subtype: 'error_during_execution', is_error: true, errors: ['Session not found: cli-missing'] }),
  ])
  const messages = messagesOf(sender)
  const errorItem = messages.find(m => m.type === 'item.completed' && m.item?.type === 'error')
  assert.ok(errorItem, 'CLI 报错以 error item 原样透出')
  assert.equal(errorItem.item.text, 'Session not found: cli-missing')
  assert.equal(done.cliSessionId, 'cli-missing', '绑定不被清空（下一轮仍按原会话续聊）')
})

test('CLI exits 0 without a result event: explicit failure instead of a silent completed turn', async () => {
  const { done, sender } = await runTurn({ cliSessionId: '' }, [
    init('cli-silent'),
  ])
  assert.equal(done.reason, 'failed')
  const errors = messagesOf(sender).filter(m => m.type === 'system' && m.subtype === 'error')
  assert.equal(errors.length, 1)
  assert.match(systemErrorText(errors[0]), /CodeBuddy CLI 已退出但没有返回结果事件/)
})

test('resume turn that crashes keeps the original error and appends the resume hint', async () => {
  const { done, sender } = await runTurn({ cliSessionId: 'cli-crash' }, [
    new Error('CodeBuddy CLI exited with code 1: boom'),
  ])
  assert.equal(done.reason, 'failed')
  const errors = messagesOf(sender).filter(m => m.type === 'system' && m.subtype === 'error')
  assert.equal(errors.length, 1)
  assert.ok(
    systemErrorText(errors[0]).startsWith('CodeBuddy CLI exited with code 1: boom ')
    && systemErrorText(errors[0]).includes(`续聊 WorkBuddy 会话 …${'cli-crash'.slice(-8)}`),
    systemErrorText(errors[0]),
  )
})

// ---------------------------------------------------------------------------
// C5：能力探测窗口内点「停止」
// ---------------------------------------------------------------------------

test('C5: abort during the capability probe is honoured — CLI never starts, AGENT_DONE(aborted) still arrives', async () => {
  let release = null
  capabilityGate = new Promise((resolve) => { release = resolve })
  cliCalls.length = 0
  try {
    const sender = makeSender()
    const sessionId = 'codebuddy-session-stop-probe'
    const queryPromise = agentQuery({ sender }, { prompt: 'hi', cwd: tmpHome, sessionId, model: 'm1', cliSessionId: 'cli-bound' })
    await nextTickish()
    assert.equal(activeRuns().length, 1, 'run 在探测期间即已登记（不是等探测结束）')

    // 修复前：{ ok:false, reason:'not_running' }，探测结束后 CLI 照常启动跑到完成
    const abortResult = await agentAbort({ sender }, sessionId)
    assert.equal(abortResult.ok, true)
    release()

    const accepted = await queryPromise
    assert.equal(accepted.accepted, true)
    assert.equal(cliCalls.length, 0, 'CLI 进程没有被启动')
    const done = await waitFor(() => doneOf(sender), 'AGENT_DONE')
    assert.equal(done.reason, 'aborted')
    assert.equal(done.cliSessionId, 'cli-bound')
    assert.equal(messagesOf(sender).some(m => m.type === 'system' && m.subtype === 'abort'), true)
    assert.equal(activeRuns().length, 0, '收尾后不留幽灵运行态')
  } finally {
    release()
    capabilityGate = Promise.resolve()
  }
})

// ---------------------------------------------------------------------------
// E6 / E5：已收尾的 run 不再被 abort 拖进「等待 AGENT_DONE」；收尾后放手 thread
// ---------------------------------------------------------------------------

const abortMessagesOf = (sender) => messagesOf(sender).filter(m => m.type === 'system' && m.subtype === 'abort')

test('E6: aborting a finished session is reported as not_running and sends no system/abort', async () => {
  const { sessionId, sender } = await runTurn({}, [init('cli-finished'), result()])
  const doneBefore = doneOf(sender)
  const messagesBefore = messagesOf(sender).length
  // 修复前：{ ok:true } 并下发 system/abort。之后再不会有 AGENT_DONE，而渲染端收到
  // abort 即进入「等待 AGENT_DONE」——标签页永久停在收尾中。删除一个已结束的会话
  //（requestDeleteChat 会先 abort 一次）正好踩在这条路径上：删除一旦失败，这个会话就废了
  const res = await agentAbort({ sender }, sessionId)
  assert.deepEqual(res, { ok: false, reason: 'not_running' })
  assert.equal(messagesOf(sender).length, messagesBefore, '已收尾的会话不再收到任何流消息')
  assert.equal(abortMessagesOf(sender).length, 0)
  assert.equal(doneOf(sender), doneBefore, 'AGENT_DONE 不重发')
})

test('E6: abort of an unknown session is not_running', async () => {
  const sender = makeSender()
  assert.deepEqual(await agentAbort({ sender }, 'codebuddy-session-never-existed'), { ok: false, reason: 'not_running' })
  assert.equal(sender.sent.length, 0)
})

test('E6: a repeated abort while a stop is in flight is a no-op — exactly one system/abort', async () => {
  let started = null
  let release = null
  const hasStarted = new Promise((resolve) => { started = resolve })
  const gate = new Promise((resolve) => { release = resolve })
  script = [async () => { started(); await gate }, init('cli-stop-twice'), result()]
  cliCalls.length = 0
  const sender = makeSender()
  const sessionId = 'codebuddy-session-stop-twice'
  await agentQuery({ sender }, { prompt: 'hi', cwd: tmpHome, sessionId, model: 'm1' })
  try {
    await hasStarted
    assert.deepEqual(await agentAbort({ sender }, sessionId), { ok: true })
    // 修复前：第二次同样 ok:true 并再发一条 system/abort
    assert.deepEqual(await agentAbort({ sender }, sessionId), { ok: false, reason: 'already_aborting' })
    assert.equal(orchestratorDeps.codebuddy.abortSession(sessionId), false, '编排侧的中止同样只生效一次')
  } finally {
    release()
  }
  await waitFor(() => doneOf(sender), 'AGENT_DONE')
  assert.equal(abortMessagesOf(sender).length, 1)
})

test('E5: a finished run keeps its registry entry but lets go of the CLI thread', async () => {
  let threadSeen = null
  let entryThreadDuringRun
  script = [async (thread) => {
    threadSeen = thread
    entryThreadDuringRun = codebuddyAgent.codebuddySessions.get(sessionId)?.thread
  }, init('cli-release'), result()]
  cliCalls.length = 0
  const sender = makeSender()
  const sessionId = 'codebuddy-session-release'
  await agentQuery({ sender }, { prompt: 'hi', cwd: tmpHome, sessionId, model: 'm1' })
  const done = await waitFor(() => doneOf(sender), 'AGENT_DONE')
  assert.equal(done.reason, 'completed')
  assert.ok(threadSeen && entryThreadDuringRun === threadSeen, 'run 进行中条目持有 thread')

  const entry = codebuddyAgent.codebuddySessions.get(sessionId)
  assert.ok(entry, '条目保留到会话删除：编排 runtime 状态查询 / 同会话互斥判断还要用')
  assert.equal(entry.streamClosed, true)
  // 修复前：条目一直攥着 thread（CLI 客户端的环境变量副本 / 鉴权）——每聊完一个会话多留一份
  assert.equal(entry.thread, null, '收尾后放手 CLI 客户端与线程对象')
  assert.deepEqual(orchestratorDeps.codebuddy.getRuntimeState(sessionId), {
    running: false, runId: entry.runId, resultReceived: true, aborted: false, model: 'm1', effort: '',
  })
  assert.equal(activeRuns().length, 0)

  // 保留的条目不挡下一轮：互斥判断看 streamClosed，不看条目在不在
  script = [init('cli-release'), result()]
  const second = await agentQuery({ sender }, { prompt: '再来', cwd: tmpHome, sessionId, model: 'm1' })
  assert.equal(second.accepted, true)
  await waitFor(() => sender.sent.filter(m => m.channel === CODEBUDDY_CHANNELS.AGENT_DONE).length === 2, '第二轮 AGENT_DONE')
})

// ---------------------------------------------------------------------------
// 独立验收 M6：空闲超时被报成「已停止」
// ---------------------------------------------------------------------------

/** 假装 CLI 挂死：不再有事件；被中止时线程以 AbortError 结束（真实 transport 的行为） */
const hangUntilAborted = async (_thread, signal) => {
  await new Promise(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
  const error = new Error('The operation was aborted')
  error.name = 'AbortError'
  throw error
}

test('M6: an idle timeout ends the turn as failed — not aborted — and releases the session', async () => {
  // 修复前：超时标志声明在 try 内，catch 看不到；watchdog 的 abort 让 transport 抛 AbortError，
  // 于是挂死的轮次被按「用户中止」收尾，渲染端落一个「已停止」
  codebuddyAgent.__test__.setTurnIdleTimeoutMs(60)
  let sessionId
  let sender
  try {
    const run = await runTurn({ cliSessionId: '' }, [init('cli-hang'), hangUntilAborted])
    sessionId = run.sessionId
    sender = run.sender
    assert.equal(run.done.reason, 'failed', '空闲超时挂死不是用户中止')
    const errors = messagesOf(sender).filter(m => m.type === 'system' && m.subtype === 'error')
    assert.equal(errors.length, 1, '只有 watchdog 的超时提示，不再追加一条报错')
    assert.equal(abortMessagesOf(sender).length, 0)
    const entry = codebuddyAgent.codebuddySessions.get(sessionId)
    assert.equal(entry.streamClosed, true)
    assert.equal(entry.thread, null)
    assert.equal(activeRuns().length, 0)
  } finally {
    codebuddyAgent.__test__.setTurnIdleTimeoutMs(0) // 回落默认（10 分钟）
  }
  // 会话没有留在「运行中」：下一轮照常可发
  script = [init('cli-hang'), result()]
  const second = await agentQuery({ sender }, { prompt: '再来', cwd: tmpHome, sessionId, model: 'm1' })
  assert.equal(second.accepted, true)
  await waitFor(() => sender.sent.filter(m => m.channel === CODEBUDDY_CHANNELS.AGENT_DONE).length === 2, '超时之后的下一轮 AGENT_DONE')
})

test('M6 control: a user stop during a live turn still ends as aborted', async () => {
  let started = null
  const hasStarted = new Promise((resolve) => { started = resolve })
  script = [async (thread, signal) => { started(); await hangUntilAborted(thread, signal) }, init('cli-user-stop'), result()]
  const sender = makeSender()
  const sessionId = 'codebuddy-session-user-stop'
  await agentQuery({ sender }, { prompt: 'hi', cwd: tmpHome, sessionId, model: 'm1' })
  await hasStarted
  assert.deepEqual(await agentAbort({ sender }, sessionId), { ok: true })
  const done = await waitFor(() => doneOf(sender), 'AGENT_DONE')
  assert.equal(done.reason, 'aborted', '用户点的停止才是 aborted')
  assert.equal(abortMessagesOf(sender).length, 1)
  const errors = messagesOf(sender).filter(m => m.type === 'system' && m.subtype === 'error')
  assert.equal(errors.length, 0, '用户中止不追加报错')
})

// ---------------------------------------------------------------------------
// E2：面板状态没存上要如实告诉渲染端
// ---------------------------------------------------------------------------

test('E2: SAVE_CODE_PANEL_STATE returns the store result instead of an unconditional true', async () => {
  try {
    panelWriteOutcome = { ok: true, error: '' }
    assert.deepEqual(await savePanelState(null, { lastCwd: '', projects: [] }), { ok: true, error: '' })
    // 修复前：写失败也返回 true——界面无从得知会话列表没存上
    panelWriteOutcome = { ok: false, error: 'ENOSPC' }
    assert.deepEqual(await savePanelState(null, { lastCwd: '', projects: [] }), { ok: false, error: 'ENOSPC' })
  } finally {
    panelWriteOutcome = { ok: true, error: '' }
  }
})

// ---------------------------------------------------------------------------
// E4：编排附件超过单图上限——不读、不发给 CLI、目标会话里留一条提示
// ---------------------------------------------------------------------------

const noticeTextsOf = (sender) => messagesOf(sender)
  .filter(m => m.type === 'system' && m.subtype === 'notice')
  .map(systemErrorText)

async function orchestratedSendWithImages(imagePaths, sessionId = `session-orch-cbb-img-${++seq}`) {
  capabilityGate = Promise.resolve()
  let threadSeen = null
  script = [async (thread) => { threadSeen = thread }, init('cli-orch-img'), result()]
  cliCalls.length = 0
  const sender = makeSender()
  windows.length = 0
  windows.push({ isDestroyed: () => false, webContents: sender })
  const res = await orchestratorDeps.codebuddy.runProgrammaticQuery({
    prompt: '看图',
    cwd: tmpHome,
    sessionId,
    imagePaths,
    _orchestration: { by: 'cmd-1', target: {} },
  })
  assert.equal(res.accepted, true)
  await waitFor(() => doneOf(sender), 'AGENT_DONE')
  return { sender, threadSeen, sessionId }
}

const imageBlocksOf = (thread) => thread.lastInput.filter(part => part?.type === 'image')
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

test('E4: an image over the per-image limit is not read or sent, and the target chat is told', async () => {
  // 稀疏文件：逻辑大小 20 MB + 1 字节，不占磁盘；修复前会整读进内存再 base64
  const hugePath = path.join(tmpHome, 'huge.png')
  fs.closeSync(fs.openSync(hugePath, 'w'))
  fs.truncateSync(hugePath, 20 * 1024 * 1024 + 1)
  const smallPath = path.join(tmpHome, 'small.png')
  fs.writeFileSync(smallPath, PNG_MAGIC)
  try {
    const { sender, threadSeen } = await orchestratedSendWithImages([hugePath, smallPath])
    // 只有没超限的那张进了本轮输入
    const imageBlocks = imageBlocksOf(threadSeen)
    assert.equal(imageBlocks.length, 1)
    assert.equal(imageBlocks[0].source.data, PNG_MAGIC.toString('base64'))
    assert.equal(imageBlocks[0].source.media_type, 'image/png')

    // 指挥端看着「已附图」，目标却少了一张：在目标会话里说一声（不是错误，本轮照常执行）
    const notices = noticeTextsOf(sender)
    assert.equal(notices.length, 1)
    assert.match(notices[0], /huge\.png/)
    assert.match(notices[0], /20 MB/)
    assert.doesNotMatch(notices[0], /small\.png/)
    assert.equal(messagesOf(sender).some(m => m.type === 'system' && m.subtype === 'error'), false)
  } finally {
    windows.length = 0
    fs.rmSync(hugePath, { force: true })
  }
})

test('E4: an image that cannot be read is skipped with its own notice', async () => {
  const goodPath = path.join(tmpHome, 'good.jpg')
  fs.writeFileSync(goodPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
  try {
    const { sender, threadSeen } = await orchestratedSendWithImages([path.join(tmpHome, 'vanished.png'), goodPath])
    const imageBlocks = imageBlocksOf(threadSeen)
    assert.equal(imageBlocks.length, 1)
    assert.equal(imageBlocks[0].source.media_type, 'image/jpeg')
    const notices = noticeTextsOf(sender)
    assert.equal(notices.length, 1)
    assert.match(notices[0], /vanished\.png/)
    assert.match(notices[0], /读取失败/)
  } finally {
    windows.length = 0
  }
})

test('E4: a fully valid image set is sent as is, with no notice', async () => {
  const goodPath = path.join(tmpHome, 'good.png')
  fs.writeFileSync(goodPath, PNG_MAGIC)
  try {
    const { sender, threadSeen } = await orchestratedSendWithImages([goodPath])
    assert.equal(imageBlocksOf(threadSeen).length, 1)
    assert.deepEqual(noticeTextsOf(sender), [])
  } finally {
    windows.length = 0
  }
})

// ---------------------------------------------------------------------------
// D6：发送前检查失败不再 reject——与运行中互斥同一种回执 { accepted:false, reason, error }
// ---------------------------------------------------------------------------

test('D6: an incompatible CLI resolves AGENT_QUERY with accepted:false, the version and the missing flags', async () => {
  capabilityGate = Promise.resolve()
  capabilityOutcome = { compatible: false, capabilities: { printMode: true }, version: '1.2.3', missing: ['-r/--resume'] }
  cliCalls.length = 0 // 上面的用例直接调 agentQuery 起过 CLI，这里只数本轮
  try {
    const sender = makeSender()
    const res = await agentQuery({ sender }, { prompt: 'hi', cwd: tmpHome, sessionId: 'codebuddy-session-bad-cli', model: 'm1' })
    // 修复前：reject Error('… must support …')——渲染端 catch(_) 拿不到原因
    assert.equal(res.accepted, false)
    assert.equal(res.reason, 'cli_incompatible')
    assert.match(res.error, /v1\.2\.3/, '写明探测到的版本号')
    assert.match(res.error, /-r\/--resume/, '写明缺了哪个参数')
    assert.equal(res.runId, undefined, '被拒绝的 run 不对外给 runId')
    assert.equal(activeRuns().length, 0, '被拒绝的 run 不留在运行表里')
    assert.equal(cliCalls.length, 0, 'CLI 没有被启动')
    assert.equal(doneOf(sender), undefined, '面板路径的拒绝不发 AGENT_DONE（渲染端按 accepted:false 解锁）')
  } finally {
    capabilityOutcome = null
  }
})

test('D6: an incompatible CLI without a recognizable version still names every required flag', async () => {
  capabilityGate = Promise.resolve()
  capabilityOutcome = { compatible: false, capabilities: {}, missing: [] }
  try {
    const res = await agentQuery({ sender: makeSender() }, { prompt: 'hi', cwd: tmpHome, sessionId: 'codebuddy-session-bad-cli-2', model: 'm1' })
    assert.equal(res.reason, 'cli_incompatible')
    assert.match(res.error, /版本号/)
    assert.match(res.error, /-p\/--print, --output-format, -r\/--resume/, '探测结果没带 missing 明细时按最小能力集兜底')
  } finally {
    capabilityOutcome = null
  }
})

test('D6: a missing CLI reports cli_not_found instead of a reject', async () => {
  capabilityGate = Promise.resolve()
  cliPath = ''
  try {
    const res = await agentQuery({ sender: makeSender() }, { prompt: 'hi', cwd: tmpHome, sessionId: 'codebuddy-session-no-cli', model: 'm1' })
    assert.equal(res.accepted, false)
    assert.equal(res.reason, 'cli_not_found')
    assert.match(res.error, /CodeBuddy CLI/)
    assert.equal(activeRuns().length, 0)
  } finally {
    cliPath = 'C:/fake/codebuddy.cmd'
  }
})

test('D6: API mode without an active key fails closed instead of borrowing the CLI account', async () => {
  capabilityGate = Promise.resolve()
  await handlers[CODEBUDDY_CHANNELS.SET_AUTH_MODE](null, { authMode: 'apiKey' })
  providerPayload = { providers: [{ id: 'empty', name: 'Empty', key: '', url: 'https://empty.invalid' }], activeIdx: -1 }
  cliCalls.length = 0
  const res = await agentQuery({ sender: makeSender() }, { prompt: 'hi', cwd: tmpHome, sessionId: 'codebuddy-session-no-api-key' })
  assert.equal(res.accepted, false)
  // 契约升级（2026-12-18 真机回归第 6 节第 6 条）：列表里有渠道但没有一条被启用时，原因不再是
  // api_key_missing——那句提示说“当前渠道没有 API Key”，而真实原因是没有任何渠道被启用。
  assert.equal(res.reason, 'no_active_channel')
  assert.match(res.error, /启用中的 WorkBuddy 渠道/)
  assert.equal(activeRuns().length, 0)
  assert.equal(cliCalls.length, 0, 'the CLI must not start and inherit its official account')
  // 启用中的渠道没填 Key：仍然是 api_key_missing，提示里说的是 Key。
  providerPayload = { providers: [{ id: 'empty', name: 'Empty', key: '', url: 'https://empty.invalid' }], activeIdx: 0 }
  const missing = await agentQuery({ sender: makeSender() }, { prompt: 'hi', cwd: tmpHome, sessionId: 'codebuddy-session-empty-key' })
  assert.equal(missing.accepted, false)
  assert.equal(missing.reason, 'api_key_missing')
  assert.match(missing.error, /没有 API Key/)
  assert.equal(cliCalls.length, 0, 'an empty key never reaches the CLI either')
  providerPayload = { providers: [], activeIdx: -1 }
})

test('D6: a probe that throws reports cli_probe_failed with its message', async () => {
  capabilityGate = Promise.resolve()
  capabilityOutcome = new Error('spawn cmd.exe ENOENT')
  try {
    const res = await agentQuery({ sender: makeSender() }, { prompt: 'hi', cwd: tmpHome, sessionId: 'codebuddy-session-probe-throw', model: 'm1' })
    assert.deepEqual(res, { accepted: false, reason: 'cli_probe_failed', error: 'spawn cmd.exe ENOENT' })
    assert.equal(activeRuns().length, 0)
  } finally {
    capabilityOutcome = null
  }
})

test('D6: a launch-failure error never carries the API key in clear text', () => {
  const mask = codebuddyAgent.__test__.maskCodebuddySecret
  assert.equal(mask('boom sk-test-secret-123 while probing', 'sk-test-secret-123'), 'boom *** while probing')
  assert.equal(mask('no secret here', ''), 'no secret here')
  assert.equal(mask(null, 'sk-x'), '')
})

test('channel probe: an edited channel is tested with its stored key, which never comes back', async () => {
  providerPayload = { providers: [{ id: 'row-a', name: 'A', key: 'stored-key-placeholder', url: 'https://a.invalid/v1', model: 'model-a' }], activeIdx: 0 }
  const seen = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    seen.push({ url, auth: options.headers.Authorization })
    return { ok: true, status: 200, text: async () => JSON.stringify({ data: [{ id: 'model-a' }, { id: 'model-b' }] }) }
  }
  try {
    const result = await handlers[CODEBUDDY_CHANNELS.PROBE_CHANNEL](null, { providerId: 'row-a', key: '', url: '' })
    assert.deepEqual(seen, [{ url: 'https://a.invalid/v1/models', auth: 'Bearer stored-key-placeholder' }])
    assert.equal(result.ok, true)
    assert.deepEqual(result.models, [{ id: 'model-a', name: '' }, { id: 'model-b', name: '' }])
    assert.ok(!JSON.stringify(result).includes('stored-key-placeholder'))
    // 新建渠道且没填 Key：不借用任何别的 Key，也不发请求
    seen.length = 0
    const missing = await handlers[CODEBUDDY_CHANNELS.PROBE_CHANNEL](null, { providerId: '', key: '', url: 'https://a.invalid/v1' })
    assert.equal(missing.ok, false)
    assert.equal(missing.error, 'missing_key')
    assert.equal(seen.length, 0)
  } finally {
    globalThis.fetch = realFetch
    providerPayload = { providers: [], activeIdx: -1 }
  }
})

test('provider runtime: only the active API channel supplies credentials and effort', async () => {
  providerPayload = {
    providers: [
      { id: 'a', key: 'key-a', url: 'https://a.invalid', model: 'model-a', effort: 'low' },
      { id: 'b', key: 'key-b', url: 'https://b.invalid', model: 'model-b', effort: 'xhigh' },
    ],
    activeIdx: 1,
  }
  await handlers[CODEBUDDY_CHANNELS.SET_AUTH_MODE](null, { authMode: 'apiKey' })
  const before = clientConfigs.length
  const { call } = await runTurn({ model: '', cliSessionId: '' }, [init('cli-active-provider'), result()])
  const config = clientConfigs[before]
  assert.equal(config.apiKey, 'key-b')
  assert.equal(config.baseUrl, 'https://b.invalid')
  assert.equal(call.options.model, 'model-b')
  assert.equal(call.options.effort, 'xhigh')

  await handlers[CODEBUDDY_CHANNELS.SET_AUTH_MODE](null, { authMode: 'account' })
  const accountBefore = clientConfigs.length
  await runTurn({ model: '', effort: '', cliSessionId: '' }, [init('cli-account-mode'), result()])
  const accountConfig = clientConfigs[accountBefore]
  assert.equal(accountConfig.apiKey, '')
  assert.equal(accountConfig.baseUrl, undefined)
})

test('provider runtime: the active channel\'s API format reaches the CLI client; GET_API_CONFIG names the format and its effort levels', async () => {
  // 附录 I.5 第 1 条：此前运行时不带 api，存成 openai-responses 的渠道照样被当成 Chat 跑。
  providerPayload = {
    providers: [
      { id: 'chat', key: 'key-chat', url: 'https://chat.invalid/v1', model: 'model-chat', api: 'openai-completions' },
      { id: 'responses', key: 'key-responses', url: 'https://responses.invalid/api/v1', model: 'glm-5.4', api: RESPONSES_API, effort: 'low' },
    ],
    activeIdx: 1,
  }
  await handlers[CODEBUDDY_CHANNELS.SET_AUTH_MODE](null, { authMode: 'apiKey' })
  const responsesConfig = await handlers[CODEBUDDY_CHANNELS.GET_API_CONFIG]()
  assert.equal(responsesConfig.api, RESPONSES_API, '输入框据此列出档位')
  assert.deepEqual(responsesConfig.effortOptions, [...RESPONSES_SUPPORTED_EFFORTS])
  assert.equal(responsesConfig.effort, 'low')
  assert.equal(responsesConfig.model, 'glm-5.4')
  assert.equal('key' in responsesConfig && responsesConfig.key, false, '不回传 Key 本体')
  const before = clientConfigs.length
  const { call } = await runTurn({ model: '', cliSessionId: '' }, [init('cli-responses'), result()])
  assert.equal(clientConfigs[before].api, RESPONSES_API, '传输层据此注入型号配置')
  assert.equal(clientConfigs[before].baseUrl, 'https://responses.invalid/api/v1')
  assert.equal(clientConfigs[before].apiKey, 'key-responses')
  assert.equal(call.options.model, 'glm-5.4')
  assert.equal(call.options.effort, 'low')

  providerPayload = { ...providerPayload, activeIdx: 0 }
  const chatConfig = await handlers[CODEBUDDY_CHANNELS.GET_API_CONFIG]()
  assert.equal(chatConfig.api, 'openai-completions')
  assert.deepEqual(chatConfig.effortOptions, [], 'Chat 格式的档位到不了请求：输入框按“由模型服务端决定”处理')
  const chatBefore = clientConfigs.length
  await runTurn({ model: '', cliSessionId: '' }, [init('cli-chat'), result()])
  assert.equal(clientConfigs[chatBefore].api, 'openai-completions')

  await handlers[CODEBUDDY_CHANNELS.SET_AUTH_MODE](null, { authMode: 'account' })
})

test('login IPC: API mode cannot probe/start account login; account PTY gets a clean environment', async () => {
  await handlers[CODEBUDDY_CHANNELS.SET_AUTH_MODE](null, { authMode: 'apiKey' })
  const hostCount = loginHostCalls.length
  const probeCount = loginProbeCalls
  const rejected = await loginStart({ sender: makeSender() })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.reason, 'account_mode_required')
  const status = await handlers[CODEBUDDY_CHANNELS.LOGIN_GET_STATUS]()
  assert.equal(status.status, 'not_applicable')
  assert.equal(loginHostCalls.length, hostCount)
  assert.equal(loginProbeCalls, probeCount)

  await handlers[CODEBUDDY_CHANNELS.SET_AUTH_MODE](null, { authMode: 'account' })
  loginHostOnStart = async host => {
    host.emit(LOGIN_HOST_STATES.CANCELLED)
    host.emit(LOGIN_HOST_STATES.EXITED)
  }
  try {
    await loginStart({ sender: makeSender() })
    const host = loginHostCalls.at(-1)
    assert.equal(host.options.env.CODEBUDDY_API_KEY, undefined)
    assert.equal(host.options.env.CODEBUDDY_BASE_URL, undefined)
    assert.equal(host.options.env.PATH, 'fixture')
  } finally {
    loginHostOnStart = null
    providerPayload = { providers: [], activeIdx: -1 }
    await handlers[CODEBUDDY_CHANNELS.SET_AUTH_MODE](null, { authMode: 'apiKey' })
    await handlers[CODEBUDDY_CHANNELS.SET_API_CONFIG](null, { apiKey: '', baseUrl: '', model: '', effort: '' })
    await handlers[CODEBUDDY_CHANNELS.SET_AUTH_MODE](null, { authMode: 'account' })
  }
})

test('TR8: a crash whose error text carries the channel API key never reaches the renderer in clear text', async () => {
  const KEY = 'cb-live-key-7f3a9c2e5b81'
  const setApiConfig = handlers[CODEBUDDY_CHANNELS.SET_API_CONFIG]
  await setApiConfig(null, { apiKey: KEY, authMode: 'apiKey' })
  try {
    const { done, sender } = await runTurn({ cliSessionId: '' }, [
      new Error(`CodeBuddy CLI exited with code 1: Error: Invalid API key ${KEY}\nAuthorization: Bearer abcdefghijklmnop.qrstuvwxyz`),
    ])
    assert.equal(done.reason, 'failed')
    const errors = messagesOf(sender).filter(m => m.type === 'system' && m.subtype === 'error')
    assert.equal(errors.length, 1)
    const text = systemErrorText(errors[0])
    assert.doesNotMatch(text, /cb-live-key-7f3a9c2e5b81|abcdefghijklmnop/, 'Key 与凭据不得明文进入 IPC 载荷')
    assert.match(text, /^CodeBuddy CLI exited with code 1: Error: Invalid API key \*\*\*\nAuthorization: \*\*\*/)
  } finally {
    await setApiConfig(null, { apiKey: '' })
  }
})

test('TR8: gateway error text echoed by the CLI (result.errors[]) is masked in the error item and turn.completed', async () => {
  const KEY = 'cb-live-key-7f3a9c2e5b81'
  const setApiConfig = handlers[CODEBUDDY_CHANNELS.SET_API_CONFIG]
  await setApiConfig(null, { apiKey: KEY, authMode: 'apiKey' })
  try {
    const { done, sender } = await runTurn({ cliSessionId: '' }, [
      init('cli-auth-fail'),
      result({ subtype: 'error_during_execution', is_error: true, errors: [`Incorrect API key provided: ${KEY}`] }),
    ])
    assert.equal(done.reason, 'completed', 'result 事件已到：按 CLI 协议这一轮是完整收尾（is_error 在事件里表达）')
    const messages = messagesOf(sender)
    const errorItem = messages.find(m => m.type === 'item.completed' && m.item?.type === 'error')
    assert.equal(errorItem.item.text, 'Incorrect API key provided: ***')
    const turnCompleted = messages.find(m => m.type === 'turn.completed')
    assert.deepEqual(turnCompleted.errors, ['Incorrect API key provided: ***'])
    assert.equal(JSON.stringify(sender.sent).includes(KEY), false, '整条 IPC 流里都不出现 Key')
  } finally {
    await setApiConfig(null, { apiKey: '' })
  }
})

test('D6: an orchestrated launch failure leaves the reason in the target chat and unlocks it', async () => {
  capabilityGate = Promise.resolve()
  capabilityOutcome = { compatible: false, capabilities: {}, version: '1.2.3', missing: ['-r/--resume'] }
  const sender = makeSender()
  windows.push({ isDestroyed: () => false, webContents: sender })
  try {
    const res = await orchestratorDeps.codebuddy.runProgrammaticQuery({
      prompt: '来自指挥的指令',
      cwd: tmpHome,
      sessionId: 'session-orch-cbb-d6',
      _orchestration: { by: 'cmd-1', target: { cliSessionId: 'cli-bound-d6' } },
    })
    assert.equal(res.accepted, false)
    assert.equal(res.reason, 'cli_incompatible')
    const shape = sender.sent.map(m => `${m.channel.split(':')[1]}:${m.payload?.msg?.type || ''}`)
    // 物化 → 「来自指挥的指令」气泡（已把目标会话置于等待 AGENT_DONE）→ 原因 → AGENT_DONE(failed)
    assert.deepEqual(shape, ['orchestrate-ensure-session:', 'agent-message:user', 'agent-message:system', 'agent-done:'])
    const notice = sender.sent[2].payload
    assert.equal(notice.sessionId, 'session-orch-cbb-d6')
    assert.equal(notice.msg.subtype, 'error')
    assert.match(systemErrorText(notice.msg), /v1\.2\.3/)
    assert.match(systemErrorText(notice.msg), /-r\/--resume/)
    const done = sender.sent[3].payload
    assert.equal(done.reason, 'failed')
    assert.equal(done.cliSessionId, 'cli-bound-d6', '保留目标已有的 resume 绑定')
    assert.ok(orchestratorCalls.some(p => p.sessionId === 'session-orch-cbb-d6' && p.reason === 'failed'), 'AGENT_DONE observer 照常收到')
  } finally {
    windows.length = 0
    capabilityOutcome = null
  }
})

test('D6: an orchestrated target that is merely busy gets no synthetic notice or AGENT_DONE', async () => {
  let release = null
  script = [() => new Promise((resolve) => { release = resolve }), result()]
  const sender = makeSender()
  windows.push({ isDestroyed: () => false, webContents: sender })
  const sessionId = 'codebuddy-session-d6-busy'
  try {
    const first = await agentQuery({ sender }, { prompt: '第一轮', cwd: tmpHome, sessionId, model: 'm1' })
    assert.equal(first.accepted, true)
    const second = await orchestratorDeps.codebuddy.runProgrammaticQuery({ prompt: '插队', cwd: tmpHome, sessionId })
    assert.deepEqual(second, { accepted: false, reason: 'session_already_running' })
    assert.equal(sender.sent.filter(m => m.channel === CODEBUDDY_CHANNELS.AGENT_DONE).length, 0, '真正的那一轮还没结束：不得补发 AGENT_DONE')
    release()
    const done = await waitFor(() => doneOf(sender), 'AGENT_DONE')
    assert.equal(done.reason, 'completed', '解锁仍由正在跑的那一轮负责')
  } finally {
    release?.()
    windows.length = 0
  }
})

// ---------------------------------------------------------------------------
// C3：改名必败
// ---------------------------------------------------------------------------

const renameSession = handlers[CODEBUDDY_CHANNELS.RENAME_SESSION]
assert.ok(renameSession, 'RENAME_SESSION handler must be registered')

test('C3: rename without a registry record is not an error — the title lives in panel state', async () => {
  // 修复前：{ success:false, error:'registry session not found' } → 渲染端报错并放弃改名
  const res = await renameSession({ sender: makeSender() }, { sessionId: 'cli-unregistered', title: '重构计划' })
  assert.equal(res.success, true)
  assert.equal(res.error, undefined)
  assert.equal(res.registryUpdated, false, '如实告知：登记表没有改，名字由面板状态承载')
})

test('C3: rename with a registry record keeps the original path (title written to the registry)', async () => {
  const sessionRegistry = require(path.join(ELECTRON_DIR, 'sessionRegistry.js'))
  const seeded = sessionRegistry.setSessionTitle('codebuddy-session-cli-registered', 'seed title', {
    agent: 'codebuddy', cliSessionId: 'cli-registered', cwd: tmpHome,
  })
  assert.equal(seeded.ok, true)
  const res = await renameSession({ sender: makeSender() }, { sessionId: 'cli-registered', title: '重构计划' })
  assert.equal(res.success, true)
  assert.equal(res.registryUpdated, true)
  const record = sessionRegistry.findSessionRecordByProvider({ agent: 'codebuddy', cliSessionId: 'cli-registered' })
  assert.equal(record?.chatKey, 'codebuddy-session-cli-registered')
  assert.equal(record?.title, '重构计划', '命中登记表：原链路照常把标题写回')
  assert.equal(record?.titleSource, 'user')
})

// ---------------------------------------------------------------------------
// D1：应用内授权窗口随登录终态关闭（不只登录成功）
// ---------------------------------------------------------------------------

const loginStatesOf = (sender) => sender.sent
  .filter((m) => m.channel === CODEBUDDY_CHANNELS.LOGIN_STATE)
  .map((m) => m.payload.state)

function resetLoginDoubles(onStart = null) {
  loginHostOnStart = onStart
  authWindowCalls.open.length = 0
  authWindowCalls.close = 0
}

test('D1: every login terminal state closes the in-app auth window; url-ready keeps it open', async () => {
  const AUTH_URL = 'https://copilot.tencent.com/login?platform=CLI&state=1'
  const terminals = [
    { name: 'cancelled', emit: (host) => host.cancel(), expected: 'cancelled' },
    { name: 'failed (pty spawn)', emit: (host) => { host.emit(LOGIN_HOST_STATES.FAILED, { reason: 'pty-spawn-failed', error: 'spawn boom' }); host.emit(LOGIN_HOST_STATES.EXITED) }, expected: 'failed' },
    { name: 'failed (auth wait timeout)', emit: (host) => { host.emit(LOGIN_HOST_STATES.FAILED, { reason: 'auth-wait-timeout' }); host.emit(LOGIN_HOST_STATES.EXITED) }, expected: 'failed' },
    { name: 'failed (login menu not detected)', emit: (host) => { host.emit(LOGIN_HOST_STATES.FAILED, { reason: 'login-menu-not-detected' }); host.emit(LOGIN_HOST_STATES.EXITED) }, expected: 'failed' },
    { name: 'failed (process exited)', emit: (host) => { host.emit(LOGIN_HOST_STATES.FAILED, { reason: 'process-exited' }); host.emit(LOGIN_HOST_STATES.EXITED) }, expected: 'failed' },
    { name: 'logged-in', emit: (host) => { host.emit(LOGIN_HOST_STATES.LOGGED_IN, { signal: 'local-storage' }); host.emit(LOGIN_HOST_STATES.EXITED) }, expected: 'logged-in' },
  ]

  for (const entry of terminals) {
    resetLoginDoubles((host) => host.emit(LOGIN_HOST_STATES.URL_READY, { authorizationUrl: AUTH_URL }))
    const sender = makeSender()
    const started = await loginStart({ sender })
    assert.equal(started.ok, true, `${entry.name}: start`)
    openAuthWindow(null, AUTH_URL)
    assert.equal(authWindowCalls.close, 0, `${entry.name}: url-ready 不关窗（用户正在扫码）`)
    assert.equal(authWindowCalls.open.length, 1)

    await entry.emit(loginHostCalls.at(-1))

    assert.equal(authWindowCalls.close, 1, `${entry.name}: 终态关窗（恰好一次，exited 不重复关）`)
    assert.equal(loginStatesOf(sender).at(-2), entry.expected)
    assert.equal(loginStatesOf(sender).at(-1), LOGIN_HOST_STATES.EXITED)
  }
})

test('D1: a window can be re-opened after a failed login was closed', async () => {
  resetLoginDoubles((host) => { host.emit(LOGIN_HOST_STATES.FAILED, { reason: 'process-exited' }); host.emit(LOGIN_HOST_STATES.EXITED) })
  await loginStart({ sender: makeSender() })
  assert.equal(authWindowCalls.close, 1)

  resetLoginDoubles((host) => host.emit(LOGIN_HOST_STATES.URL_READY, { authorizationUrl: 'https://copilot.tencent.com/login?state=2' }))
  const again = await loginStart({ sender: makeSender() })
  assert.equal(again.ok, true, '失败的登录已释放，不会被 already_running 挡住')
  openAuthWindow(null, 'https://copilot.tencent.com/login?state=2')
  assert.equal(authWindowCalls.open.length, 1)
  assert.equal(authWindowCalls.close, 0)
  await loginCancel()
})

// ---------------------------------------------------------------------------
// D2：LOGIN_START 必须如实回报同步失败（pty 拉不起来等），不能被随后的 exited 顶成 ok
// ---------------------------------------------------------------------------

test('D2: a login that fails before start() returns is reported as ok:false with the real reason', async () => {
  const cases = [
    { reason: 'pty-spawn-failed', error: 'spawn C:\\fake\\codebuddy.cmd ENOENT' },
    { reason: 'process-exited', error: '' },
    { reason: 'login-menu-not-detected', error: '' },
  ]
  for (const failure of cases) {
    resetLoginDoubles((host) => { host.emit(LOGIN_HOST_STATES.FAILED, failure); host.emit(LOGIN_HOST_STATES.EXITED) })
    const sender = makeSender()
    const res = await loginStart({ sender })
    // 修复前：{ ok:true, state:'exited' }
    assert.equal(res.ok, false, `${failure.reason}: ok`)
    assert.equal(res.state, 'failed', `${failure.reason}: state`)
    assert.equal(res.reason, 'login_failed')
    assert.equal(res.failureReason, failure.reason)
    assert.equal(res.error, failure.error, '原始错误信息透出（不是 API Key）')
    // 渲染端同时收到 failed → exited 两条推送，failed 的载荷带原因
    const pushes = sender.sent.filter((m) => m.channel === CODEBUDDY_CHANNELS.LOGIN_STATE).map((m) => m.payload)
    assert.deepEqual(pushes.map((p) => p.state), ['failed', 'exited'])
    assert.equal(pushes[0].reason, failure.reason)
    assert.equal(pushes[0].error, failure.error)
  }
})

test('D2: a login still in flight when start() returns reports ok:true and the current state', async () => {
  resetLoginDoubles((host) => host.emit(LOGIN_HOST_STATES.URL_READY, { authorizationUrl: 'https://copilot.tencent.com/login?state=live' }))
  const res = await loginStart({ sender: makeSender() })
  assert.deepEqual(res, { ok: true, state: 'url-ready' })
  await loginCancel()
})

test('D2: start() throwing releases the login host and reports start_failed', async () => {
  resetLoginDoubles(() => { throw new Error('node-pty unavailable') })
  const res = await loginStart({ sender: makeSender() })
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'start_failed')
  assert.equal(res.state, 'failed')
  assert.equal(res.error, 'node-pty unavailable')

  // 修复前：实例不被清理，之后的登录永远 already_running
  resetLoginDoubles((host) => host.emit(LOGIN_HOST_STATES.URL_READY, { authorizationUrl: 'https://copilot.tencent.com/login?state=again' }))
  const next = await loginStart({ sender: makeSender() })
  assert.equal(next.ok, true, '下一次登录不会被 already_running 挡住')
  await loginCancel()
})

// ---------------------------------------------------------------------------
// P3-7：登录进行中重开设置页——already_running 带回当前进度（授权 URL 卡片不丢）
// ---------------------------------------------------------------------------

test('P3-7: a second LOGIN_START during an in-flight login reports already_running with the current state and URL', async () => {
  const AUTH_URL = 'https://copilot.tencent.com/login?state=progress'
  resetLoginDoubles((host) => host.emit(LOGIN_HOST_STATES.URL_READY, { authorizationUrl: AUTH_URL }))
  const hostsBefore = loginHostCalls.length
  const first = await loginStart({ sender: makeSender() })
  assert.equal(first.ok, true)

  // 重开设置页后的新实例再点「应用内登录」
  const second = await loginStart({ sender: makeSender() })
  assert.equal(second.ok, false)
  assert.equal(second.reason, 'already_running')
  // 修复前只有 reason：新实例只能显示「等待登录结果」，授权 URL 卡片丢失，只能取消后重来
  assert.equal(second.state, 'url-ready')
  assert.equal(second.authorizationUrl, AUTH_URL)
  assert.equal(loginHostCalls.length, hostsBefore + 1, '不重复拉起 pty')

  await loginCancel()
  // 登录结束后再点：正常发起新的登录
  resetLoginDoubles((host) => host.emit(LOGIN_HOST_STATES.NEGOTIATING))
  const third = await loginStart({ sender: makeSender() })
  assert.equal(third.ok, true)
  await loginCancel()
})

test('P3-7: LOGIN_GET_STATUS reports the in-flight login progress and clears it once the login is over', async () => {
  const AUTH_URL = 'https://copilot.tencent.com/login?state=status'
  const loginGetStatus = handlers[CODEBUDDY_CHANNELS.LOGIN_GET_STATUS]
  assert.ok(loginGetStatus, 'LOGIN_GET_STATUS handler must be registered')

  // 没在登录
  assert.equal((await loginGetStatus()).loginProgress, null)

  resetLoginDoubles((host) => host.emit(LOGIN_HOST_STATES.URL_READY, { authorizationUrl: AUTH_URL }))
  await loginStart({ sender: makeSender() })
  const inFlight = await loginGetStatus()
  // 重开设置页时新实例打开即拉状态：进度随状态一起带回，界面直接恢复
  assert.deepEqual(inFlight.loginProgress, { state: 'url-ready', authorizationUrl: AUTH_URL })
  // 既有字段不受影响
  assert.equal(inFlight.cliFound, true)
  assert.equal(inFlight.official, false)
  assert.equal(inFlight.apiKeySource, '')
  assert.equal(inFlight.model, '')

  await loginCancel()
  // 取消 → exited：托管进程已释放
  assert.equal((await loginGetStatus()).loginProgress, null)

  // 还在协商（没有 URL）：进度只有状态
  resetLoginDoubles((host) => host.emit(LOGIN_HOST_STATES.NEGOTIATING))
  await loginStart({ sender: makeSender() })
  assert.deepEqual((await loginGetStatus()).loginProgress, { state: 'negotiating', authorizationUrl: '' })
  await loginCancel()
})

test('鉴权方式未设置时默认账号登录模式（2026-12-19 决定）；只有用户显式切换才写入并记住', async () => {
  const { readCodebuddyAuthMode, ensureCodebuddyAuthMode, resetCodebuddyAuthModeForTest } = codebuddyAgent.__test__
  resetCodebuddyAuthModeForTest()
  try {
    assert.equal(readCodebuddyAuthMode(), 'account')
    assert.equal(await ensureCodebuddyAuthMode(), 'account')
    assert.deepEqual(await handlers[CODEBUDDY_CHANNELS.GET_AUTH_MODE](), { authMode: 'account' })
    assert.equal((await handlers[CODEBUDDY_CHANNELS.GET_API_CONFIG]()).authMode, 'account')

    // 用户切到 API Key 模式才写入并记住
    assert.deepEqual(await handlers[CODEBUDDY_CHANNELS.SET_AUTH_MODE](null, { authMode: 'apiKey' }), { ok: true, authMode: 'apiKey' })
    assert.equal(readCodebuddyAuthMode(), 'apiKey')
    assert.equal(await ensureCodebuddyAuthMode(), 'apiKey')
    assert.deepEqual(await handlers[CODEBUDDY_CHANNELS.GET_AUTH_MODE](), { authMode: 'apiKey' })
    assert.equal((await handlers[CODEBUDDY_CHANNELS.GET_API_CONFIG]()).authMode, 'apiKey')
    // API Key 模式下不发起登录
    const hostsBefore = loginHostCalls.length
    assert.deepEqual(await loginStart({ sender: makeSender() }), { ok: false, reason: 'account_mode_required' })
    assert.equal(loginHostCalls.length, hostsBefore, 'no login host is created in API key mode')
  } finally {
    // 其余用例的 beforeEach 会各自设置鉴权方式；这里只保证本用例的“未设置”状态不外溢。
    resetCodebuddyAuthModeForTest()
  }
})
test('账号模式的只读登录态：GET_API_CONFIG 只看 local_storage 的登录标志条目，不启动 CLI、不发起登录', async () => {
  // 共用壳输入框用（ui-contract 3.2）。LOGIN_GET_STATUS 的探活会真实启动一次 CLI，只给设置页用。
  const storageDir = path.join(tmpHome, '.codebuddy', 'local_storage')
  fs.rmSync(storageDir, { recursive: true, force: true })
  const getApiConfig = handlers[CODEBUDDY_CHANNELS.GET_API_CONFIG]
  assert.ok(getApiConfig, 'GET_API_CONFIG handler must be registered')
  const realCli = cliPath
  const hostsBefore = loginHostCalls.length
  const probesBefore = loginProbeCalls
  cliPath = '' // 未安装 CLI 也必须能读：这个字段不依赖 CLI
  try {
    assert.equal((await getApiConfig()).loggedIn, false)
    fs.mkdirSync(storageDir, { recursive: true })
    // 小 entry / 不含 userId 的 entry 不是登录标志
    fs.writeFileSync(path.join(storageDir, 'entry_internal.info'), JSON.stringify({ userId: 'u', v: 1 }))
    assert.equal((await getApiConfig()).loggedIn, false)
    fs.writeFileSync(path.join(storageDir, 'entry_account.info'), JSON.stringify({ userId: 'u-1', token: 't' }).padEnd(4096, ' '))
    assert.equal((await getApiConfig()).loggedIn, true)
    assert.equal(loginHostCalls.length, hostsBefore, '没有发起登录')
    assert.equal(loginProbeCalls, probesBefore, '没有探活（不启动 CLI）')
    // 只在账号模式带这个字段；API Key 渠道模式下登录存储与面板无关
    await handlers[CODEBUDDY_CHANNELS.SET_AUTH_MODE](null, { authMode: 'apiKey' })
    assert.equal('loggedIn' in (await getApiConfig()), false)
    await handlers[CODEBUDDY_CHANNELS.SET_AUTH_MODE](null, { authMode: 'account' })
  } finally {
    cliPath = realCli
    fs.rmSync(storageDir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// D3：② 信号的指纹读取器（LOGIN_START 注入 loginHost）
// ---------------------------------------------------------------------------

test('D3: LOGIN_START injects a login-storage fingerprint reader (none → entry → changed → gone)', async () => {
  const storageDir = path.join(tmpHome, '.codebuddy', 'local_storage')
  fs.rmSync(storageDir, { recursive: true, force: true })
  const loginGetStatus = handlers[CODEBUDDY_CHANNELS.LOGIN_GET_STATUS]
  assert.ok(loginGetStatus, 'LOGIN_GET_STATUS handler must be registered')

  resetLoginDoubles((host) => host.emit(LOGIN_HOST_STATES.URL_READY, { authorizationUrl: 'https://copilot.tencent.com/login?state=fp' }))
  await loginStart({ sender: makeSender() })
  const readFingerprint = loginHostCalls.at(-1).options.readLoginStorageFingerprint
  assert.equal(typeof readFingerprint, 'function')

  assert.equal(readFingerprint(), '', '没有 local_storage：基线为空')
  assert.equal((await loginGetStatus()).hasStorage, false)

  fs.mkdirSync(storageDir, { recursive: true })
  const write = (name, content) => fs.writeFileSync(path.join(storageDir, name), content)
  // 小 entry / 不含 userId 的 entry 都不是登录标志
  write('entry_internal.info', JSON.stringify({ userId: 'u', v: 1 }))
  write('entry_flags.info', JSON.stringify({ k: 'x'.repeat(4000) }))
  assert.equal(readFingerprint(), '', '小 entry 与无 userId 的 entry 不计入')
  assert.equal((await loginGetStatus()).hasStorage, false)

  const accountEntry = (token) => JSON.stringify({ userId: 'u-1', token }).padEnd(4096, ' ')
  write('entry_account.info', accountEntry('token-1'))
  const fp1 = readFingerprint()
  assert.match(fp1, /^[0-9a-f]{40}$/)
  assert.equal(readFingerprint(), fp1, '内容不变则指纹稳定')
  assert.equal(fp1.includes('token-1'), false, '指纹不泄露 entry 内容')
  assert.equal((await loginGetStatus()).hasStorage, true)

  write('entry_account.info', accountEntry('token-2'))
  const fp2 = readFingerprint()
  assert.notEqual(fp2, fp1, '内容变化 → 指纹变化')

  fs.unlinkSync(path.join(storageDir, 'entry_account.info'))
  assert.equal(readFingerprint(), '', 'entry 被清 → 指纹回到空')
  assert.equal((await loginGetStatus()).hasStorage, false)

  await loginCancel()
})

// ---------------------------------------------------------------------------
// D4 / D5：SCAN_SESSIONS 透传 cwd；DELETE_SESSION 只删 projects/ 之内的 .jsonl
// ---------------------------------------------------------------------------

const scanSessions = handlers[CODEBUDDY_CHANNELS.SCAN_SESSIONS]
const deleteSession = handlers[CODEBUDDY_CHANNELS.DELETE_SESSION]
assert.ok(scanSessions && deleteSession, 'SCAN_SESSIONS / DELETE_SESSION handlers must be registered')

/** 在 home 下的映射目录里落一份 transcript（mtime 可控） */
function seedTranscript(home, cwd, id, mtime) {
  const dir = path.join(getCodebuddyProjectsDir(home), mappedProjectDirName(cwd))
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${id}.jsonl`)
  fs.writeFileSync(file, `${JSON.stringify({ type: 'session-meta', sessionId: id, cwd })}\n`)
  fs.utimesSync(file, mtime, mtime)
  return file
}

test('D4: SCAN_SESSIONS passes cwd through so a project keeps its own sessions under the global limit', async () => {
  const now = Date.now()
  const seen = []
  for (const [i, id] of ['a1', 'a2', 'a3'].entries()) seen.push(seedTranscript(tmpHome, 'D:\proj-a', id, new Date(now + i * 1000)))
  for (const [i, id] of ['b1', 'b2', 'b3'].entries()) seen.push(seedTranscript(tmpHome, 'D:\proj-b', id, new Date(now + 10000 + i * 1000)))

  // 不带 cwd（旧行为）：全局 top-3 全是 B 的
  const global = await scanSessions({}, { limit: 3 })
  assert.deepEqual(global.sessions.map(s => s.cliSessionId), ['b3', 'b2', 'b1'])
  // 带 cwd：先预筛再截断
  const scoped = await scanSessions({}, { limit: 3, cwd: 'D:\proj-a' })
  assert.deepEqual(scoped.sessions.map(s => s.cliSessionId), ['a3', 'a2', 'a1'])
  assert.ok(scoped.sessions.every(s => s.cwd === 'D:\proj-a'))
  assert.deepEqual(scoped.sessions.map(s => s.filePath), seen.slice(0, 3).reverse())
  // 非字符串 / 空白 cwd 等价于不带（不抛、不改变旧行为）
  assert.deepEqual((await scanSessions({}, { limit: 3, cwd: '   ' })).sessions.map(s => s.cliSessionId), ['b3', 'b2', 'b1'])
  assert.deepEqual((await scanSessions({}, { limit: 3, cwd: 42 })).sessions.map(s => s.cliSessionId), ['b3', 'b2', 'b1'])
  // 不带 limit：默认 100 条（同一 harness 里其它用例落过 transcript，只断言这 6 条都在）
  const all = new Set((await scanSessions({}, {})).sessions.map(s => s.cliSessionId))
  for (const id of ['a1', 'a2', 'a3', 'b1', 'b2', 'b3']) assert.equal(all.has(id), true, id)
})

test('O2: orchestration session pooling treats slash direction, trailing separators and surrounding whitespace as the same cwd', async () => {
  const now = Date.now()
  seedTranscript(tmpHome, 'D:\\work\\demo-o2', 'o2-backslash', new Date(now + 20000))
  seedTranscript(tmpHome, 'D:/work/demo-o2', 'o2-forward', new Date(now + 21000))
  seedTranscript(tmpHome, 'D:/work/other-o2', 'o2-other', new Date(now + 22000))

  for (const cwd of [' d:/WORK/demo-o2/ ', ' D:\\WORK\\demo-o2\\ ']) {
    const sessions = await orchestratorDeps.codebuddy.listProjectSessions(cwd)
    const ids = sessions.map(s => s.cliSessionId)
    assert.ok(ids.includes('o2-backslash'), `${cwd}: 反斜杠 transcript 应命中`)
    assert.ok(ids.includes('o2-forward'), `${cwd}: 正斜杠 transcript 应命中`)
    assert.equal(ids.includes('o2-other'), false, '不同项目不能混入')
    for (const session of sessions.filter(s => s.cliSessionId.startsWith('o2-'))) {
      assert.equal(session.chatKey, `codebuddy-session-${session.cliSessionId}`)
    }
  }
})

test('D4: the panel asks the main process for a cwd-scoped scan (source contract)', () => {
  const panel = fs.readFileSync(path.join(__dirname, '..', 'packages', 'agent', 'src', 'components', 'agentCommon', 'components', 'CliAgentPanelShell.vue'), 'utf8')
    + fs.readFileSync(path.join(__dirname, '..', 'packages', 'agent', 'src', 'components', 'codeBuddy', 'panelProfile.mjs'), 'utf8')
  assert.match(panel, /invoke\('scanSessions', \{ cwd: cwd \|\| '' \}\)/)
  assert.match(panel, /scanSessions: 'codebuddyScanSessions'/)
  assert.match(panel, /async function loadProjectChatsFromScan\(proj, cwd\) \{\s*const summaries = await fetchScanSummaries\(cwd\)/)
  assert.match(panel, /const summaries = await fetchScanSummaries\(project\.cwd\)/)
  assert.doesNotMatch(panel, /fetchScanSummaries\(\)/, '没有不带 cwd 的调用点')
})

test('D5: DELETE_SESSION refuses a transcript path outside ~/.codebuddy/projects and leaves everything in place', async () => {
  const sessionRegistry = require(path.join(ELECTRON_DIR, 'sessionRegistry.js'))
  const outside = path.join(tmpHome, 'outside-transcript.jsonl')
  fs.writeFileSync(outside, 'keep me')
  const chatKey = 'codebuddy-session-outside-transcript'
  assert.equal(sessionRegistry.setSessionTitle(chatKey, 'keep', { agent: 'codebuddy', cliSessionId: 'outside-transcript', cwd: tmpHome }).ok, true)

  const res = await deleteSession({}, { filePath: outside, cliSessionId: 'outside-transcript', chatKey })

  assert.equal(res.ok, false)
  assert.equal(res.error, 'invalid_transcript_path')
  assert.equal(res.deletedTranscript, false)
  assert.equal(fs.existsSync(outside), true, 'projects/ 之外的文件不能被删')
  assert.ok(sessionRegistry.findSessionRecordByProvider({ agent: 'codebuddy', cliSessionId: 'outside-transcript' }), '拒绝时不留半删状态：登记表记录不动')
})

test('D5: DELETE_SESSION refuses non-jsonl files and .. traversal even when they sit next to projects/', async () => {
  const projectsDir = getCodebuddyProjectsDir(tmpHome)
  fs.mkdirSync(path.join(projectsDir, 'd-proj'), { recursive: true })
  const notJsonl = path.join(projectsDir, 'd-proj', 'important.db')
  const traversal = path.join(tmpHome, '.codebuddy', 'config.jsonl')
  fs.writeFileSync(notJsonl, 'keep me')
  fs.writeFileSync(traversal, 'keep me')

  // 字面上从 projects/ 里出发，归一后落在 projects/ 之外
  const disguised = path.join(projectsDir, 'd-proj', 'sub', '..', '..', '..', 'config.jsonl')
  assert.equal(path.resolve(disguised), path.resolve(traversal))
  for (const [label, target] of [['non-jsonl', notJsonl], ['traversal', disguised]]) {
    const res = await deleteSession({}, { filePath: target, chatKey: `codebuddy-session-${label}` })
    assert.equal(res.ok, false, label)
    assert.equal(res.error, 'invalid_transcript_path', label)
  }
  assert.equal(fs.existsSync(notJsonl), true)
  assert.equal(fs.existsSync(traversal), true)
})

test('D5: DELETE_SESSION still deletes a real transcript inside ~/.codebuddy/projects', async () => {
  const file = seedTranscript(tmpHome, 'D:\proj-d5', 'd5-inside', new Date())
  const res = await deleteSession({}, { filePath: file, cliSessionId: 'd5-inside', chatKey: 'codebuddy-session-d5-inside' })
  assert.equal(res.ok, true)
  assert.equal(res.deletedTranscript, true)
  assert.equal(res.error, undefined)
  assert.equal(fs.existsSync(file), false)
})

test('D5: deleting a chat whose transcript is already gone keeps clearing records (no false refusal)', async () => {
  // transcript 不存在 → 没有「删文件」这一步，登记表照常清理（草稿会话 / 已被外部删除）
  const sessionRegistry = require(path.join(ELECTRON_DIR, 'sessionRegistry.js'))
  assert.equal(sessionRegistry.setSessionTitle('codebuddy-session-gone', 'x', { agent: 'codebuddy', cliSessionId: 'gone', cwd: tmpHome }).ok, true)
  const res = await deleteSession({}, { filePath: path.join(tmpHome, 'nope', 'gone.jsonl'), cliSessionId: 'gone', chatKey: 'codebuddy-session-gone' })
  assert.equal(res.ok, true, '登记表记录命中')
  assert.equal(res.deletedTranscript, false)
  assert.equal(res.deletedRecords > 0, true)
  assert.equal(sessionRegistry.findSessionRecordByProvider({ agent: 'codebuddy', cliSessionId: 'gone' }), null)
})


// ---------------------------------------------------------------------------
// 账号目录模型、登出 IPC、默认高权限（2026-12-20 修复）
// ---------------------------------------------------------------------------

function writeAccountCatalogEntry(homeDir, models = ['hy4flash', 'hy4flash-free', 'glm-5.3']) {
  const storageDir = path.join(homeDir, '.codebuddy', 'local_storage')
  fs.mkdirSync(storageDir, { recursive: true })
  const payload = [{
    userId: 'user-catalog-9876',
    ts: 1700000000000,
    data: {
      agents: [{ name: 'cli', models }],
      models: [
        { id: 'hy4flash', name: 'Hy4 Flash', credits: 'x1.00' },
        { id: 'hy4flash-free', name: 'Hy4 Flash Free', credits: 'x0.00' },
        { id: 'glm-5.3', name: 'GLM 5.3', credits: 'x2.00' },
      ],
    },
  }]
  fs.writeFileSync(path.join(storageDir, 'entry_account.info'), JSON.stringify(payload).padEnd(4096, ' '))
}

test('account mode models come from the CLI catalog: GET_API_CONFIG and LIST_AVAILABLE_MODELS never report 未配置 / static list', async () => {
  const storageDir = path.join(tmpHome, '.codebuddy', 'local_storage')
  fs.rmSync(storageDir, { recursive: true, force: true })
  const getApiConfig = handlers[CODEBUDDY_CHANNELS.GET_API_CONFIG]
  const listModels = handlers[CODEBUDDY_CHANNELS.LIST_AVAILABLE_MODELS]
  const loginGetStatus = handlers[CODEBUDDY_CHANNELS.LOGIN_GET_STATUS]
  try {
    const emptyConfig = await getApiConfig()
    assert.equal(emptyConfig.loggedIn, false)
    assert.deepEqual(emptyConfig.modelOptions, [])
    assert.equal(emptyConfig.model, '')
    assert.deepEqual((await listModels()).models, [])
    assert.equal((await listModels()).available, false)

    writeAccountCatalogEntry(tmpHome)
    await handlers[CODEBUDDY_CHANNELS.SET_API_CONFIG](null, { model: '' })
    const config = await getApiConfig()
    assert.equal(config.loggedIn, true)
    assert.equal(config.model, 'hy4flash-free', 'defaults to the catalog free model')
    assert.equal(config.modelOptions[0], 'hy4flash-free')
    assert.deepEqual(config.modelOptions, ['hy4flash-free', 'hy4flash', 'hy4flash-free', 'glm-5.3'].filter((v, i, a) => a.indexOf(v) === i))
    assert.deepEqual(config.account, { name: '', id: 'user-catalog-9876' })
    assert.deepEqual(config.modelCatalog, { total: 3, free: 1, updatedAt: 1700000000000 })
        const listed = await listModels()
    assert.deepEqual(listed.models, ['hy4flash', 'hy4flash-free', 'glm-5.3'])
    assert.equal(listed.available, true)
    assert.equal(listed.source, 'catalog')

    // 用户已选模型：保留用户选择，但仍可看到完整目录。
    await handlers[CODEBUDDY_CHANNELS.SET_API_CONFIG](null, { model: 'glm-5.3' })
    const chosen = await getApiConfig()
    assert.equal(chosen.model, 'glm-5.3')
    assert.ok(chosen.modelOptions.includes('glm-5.3'))

    // LOGIN_GET_STATUS 只读本地状态：不启动 CLI 探活，账号/模型数量来自本地目录。
    const probesBefore = loginProbeCalls
    const status = await loginGetStatus()
    assert.equal(status.loggedIn, true)
    assert.equal(status.status, 'logged_in')
    assert.equal(status.modelCount, 3)
    assert.equal(status.freeModelCount, 1)
    assert.equal(status.model, 'hy4flash-free')
    assert.deepEqual(status.account, { name: '', id: 'user-catalog-9876' })
    assert.equal(loginProbeCalls, probesBefore, 'LOGIN_GET_STATUS must not probe the CLI')
    await handlers[CODEBUDDY_CHANNELS.SET_API_CONFIG](null, { model: '' })
  } finally {
    fs.rmSync(storageDir, { recursive: true, force: true })
  }
})

test('LOGOUT IPC: account-only, uses the TUI logout host, closes the auth window and reports failures masked', async () => {
  const logout = handlers[CODEBUDDY_CHANNELS.LOGOUT]
  assert.ok(logout, 'LOGOUT handler must be registered')
  const storageDir = path.join(tmpHome, '.codebuddy', 'local_storage')
  fs.rmSync(storageDir, { recursive: true, force: true })
  try {
    // API Key 模式拒绝
    await handlers[CODEBUDDY_CHANNELS.SET_AUTH_MODE](null, { authMode: 'apiKey' })
    assert.deepEqual(await logout(), { ok: false, reason: 'account_mode_required' })
    await handlers[CODEBUDDY_CHANNELS.SET_AUTH_MODE](null, { authMode: 'account' })

    // 未登录：直接 ok + alreadyLoggedOut
    assert.deepEqual(await logout(), { ok: true, alreadyLoggedOut: true })

    writeAccountCatalogEntry(tmpHome)
    const callsBefore = logoutHostCalls.length
    const closesBefore = authWindowCalls.close
    logoutHostOutcome = { ok: true, state: 'done' }
    logoutHostOnStart = async () => { fs.rmSync(storageDir, { recursive: true, force: true }) }
    const okResult = await logout()
    assert.deepEqual(okResult, { ok: true, loggedIn: false })
    assert.equal(logoutHostCalls.length, callsBefore + 1)
    const opts = logoutHostCalls.at(-1)
    assert.equal(opts.executablePath, 'C:/fake/codebuddy.cmd')
    assert.equal(opts.env.CODEBUDDY_API_KEY, undefined, 'account logout never injects channel credentials')
    assert.equal(opts.env.CODEBUDDY_BASE_URL, undefined)
    assert.equal(authWindowCalls.close, closesBefore + 1, 'terminal logout closes the auth window')

    // 失败：错误信息脱敏（不把密钥原样透出）
    writeAccountCatalogEntry(tmpHome)
    logoutHostOutcome = { ok: false, reason: 'logout_timeout', error: 'failed with secret sk-sensitive-should-mask' }
    const failed = await logout()
    assert.equal(failed.ok, false)
    assert.equal(failed.reason, 'logout_timeout')
    assert.equal(JSON.stringify(failed).includes('sk-sensitive-should-mask'), false)
  } finally {
    logoutHostOnStart = null
    logoutHostOutcome = { ok: true, state: 'done' }
    fs.rmSync(storageDir, { recursive: true, force: true })
    await handlers[CODEBUDDY_CHANNELS.SET_AUTH_MODE](null, { authMode: 'account' })
  }
})

test('account mode default permission is editable auto across runtime config and GET_API_CONFIG', async () => {
  const storageDir = path.join(tmpHome, '.codebuddy', 'local_storage')
  fs.rmSync(storageDir, { recursive: true, force: true })
  try {
    const config = await handlers[CODEBUDDY_CHANNELS.GET_API_CONFIG]()
    assert.equal(config.permissionMode, 'auto')
    // 显式 readonly 仍然保留（用户主动选择的低权限档不被吞掉）
    await handlers[CODEBUDDY_CHANNELS.SET_API_CONFIG](null, { permissionMode: 'readonly' })
    assert.equal((await handlers[CODEBUDDY_CHANNELS.GET_API_CONFIG]()).permissionMode, 'readonly')
    await handlers[CODEBUDDY_CHANNELS.SET_API_CONFIG](null, { permissionMode: '' })
    assert.equal((await handlers[CODEBUDDY_CHANNELS.GET_API_CONFIG]()).permissionMode, 'auto')
  } finally {
    fs.rmSync(storageDir, { recursive: true, force: true })
  }
})


test('LOGIN_GET_STATUS reconciles a stale url-ready host when local login state is already confirmed', async () => {
  const storageDir = path.join(tmpHome, '.codebuddy', 'local_storage')
  fs.rmSync(storageDir, { recursive: true, force: true })
  const loginGetStatus = handlers[CODEBUDDY_CHANNELS.LOGIN_GET_STATUS]
  try {
    let reconcileReady = false
    // 用真实 loginHost mock 注入：通过 LOGIN_START 建立进行中的 url-ready 状态
    resetLoginDoubles((host) => {
      host.reconcile = () => {
        if (!reconcileReady) return false
        host.emit(LOGIN_HOST_STATES.LOGGED_IN, { signal: 'login-state' })
        host.emit(LOGIN_HOST_STATES.EXITED)
        return true
      }
      host.emit(LOGIN_HOST_STATES.URL_READY, { authorizationUrl: 'https://copilot.tencent.com/login?state=stale' })
    })
    await loginStart({ sender: makeSender() })
    const inFlightBefore = await loginGetStatus()
    assert.deepEqual(inFlightBefore.loginProgress, { state: 'url-ready', authorizationUrl: 'https://copilot.tencent.com/login?state=stale' })
    assert.equal(inFlightBefore.loggedIn, false)

    // 登录产物落盘：storage 登录标志 + 扩展凭据文件。
    writeAccountCatalogEntry(tmpHome)
    const authDir = path.join(tmpHome, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
    fs.mkdirSync(authDir, { recursive: true })
    fs.writeFileSync(path.join(authDir, 'Tencent-Cloud.coding-copilot.info'), 'fixture-credential')

    // 登录完成后，托管进程的完成对账会发出 logged-in/exited（真实实现由只读登录态驱动）。
    reconcileReady = true
    // 下一次状态查询：登录中进度必须已被对账清掉，状态为已登录并带脱敏账号/模型目录。
    const after = await loginGetStatus()
    assert.equal(after.loggedIn, true)
    assert.equal(after.official, true)
    assert.equal(after.status, 'logged_in')
    assert.equal(after.loginProgress, null, 'stale in-flight progress must not keep the UI busy')
    assert.equal(after.account.id, 'user-catalog-9876')
    assert.equal(after.modelCount, 3)
    assert.equal(after.freeModelCount, 1)
    const config = await handlers[CODEBUDDY_CHANNELS.GET_API_CONFIG]()
    assert.equal(config.loggedIn, true)
    assert.equal(config.model, 'hy4flash-free')
    assert.deepEqual(config.account, { name: '', id: 'user-catalog-9876' })
  } finally {
    loginHostOnStart = null
    fs.rmSync(storageDir, { recursive: true, force: true })
    fs.rmSync(path.join(tmpHome, 'AppData', 'Local', 'CodeBuddyExtension'), { recursive: true, force: true })
  }
})

test('account catalog reasoning metadata reaches GET_API_CONFIG and selected effort is passed to the CLI client', async () => {
  const storageDir = path.join(tmpHome, '.codebuddy', 'local_storage')
  fs.rmSync(storageDir, { recursive: true, force: true })
  const details = [
    { id: 'hy4flash-free', name: 'Hy4 Flash Free', credits: 'x0.00', reasoning: { defaultEffort: 'high', supportedEfforts: ['high'] } },
    { id: 'minimax-m4', name: 'MiniMax-M4', credits: 'x0.35', reasoning: { defaultEffort: 'high', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'] } },
    { id: 'glm-5.2', name: 'GLM-5.2', credits: 'x0.79', reasoning: { defaultEffort: '', supportedEfforts: [] } },
  ]
  fs.mkdirSync(storageDir, { recursive: true })
  fs.writeFileSync(path.join(storageDir, 'entry_effort.info'), JSON.stringify([{
    userId: 'user-effort-catalog',
    ts: 1700000000000,
    data: { agents: [{ name: 'cli', models: details.map(item => item.id) }], models: details },
  }]).padEnd(4096, ' '))
  try {
    const config = await handlers[CODEBUDDY_CHANNELS.GET_API_CONFIG]()
    assert.equal(config.loggedIn, true)
    assert.deepEqual(config.modelDetails[0].supportedEfforts, ['high'])
    assert.equal(config.modelDetails[0].defaultEffort, 'high')
    assert.deepEqual(config.modelDetails[1].supportedEfforts, ['low', 'medium', 'high', 'xhigh', 'max'])
    assert.deepEqual(config.modelDetails[2].supportedEfforts, [])

    const sender = makeSender()
    const sessionId = `codebuddy-session-account-effort-${++seq}`
    script = [init('cli-account-effort'), result()]
    cliCalls.length = 0
    const accepted = await agentQuery({ sender }, {
      prompt: '继续', cwd: tmpHome, sessionId, model: 'minimax-m4', effort: 'xhigh', permissionMode: 'auto',
    })
    assert.equal(accepted.accepted, true)
    await waitFor(() => doneOf(sender), 'AGENT_DONE')
    assert.equal(cliCalls[0].options.model, 'minimax-m4')
    assert.equal(cliCalls[0].options.effort, 'xhigh', 'raw English effort id reaches the CLI client')
  } finally {
    fs.rmSync(storageDir, { recursive: true, force: true })
    fs.rmSync(path.join(tmpHome, 'AppData', 'Local', 'CodeBuddyExtension'), { recursive: true, force: true })
    await handlers[CODEBUDDY_CHANNELS.SET_API_CONFIG](null, { model: '', effort: '' })
  }
})

test('LOGIN_GET_STATUS returns logged-out when the logout marker is present after re-mounting settings', async () => {
  const storageDir = path.join(tmpHome, '.codebuddy', 'local_storage')
  fs.rmSync(storageDir, { recursive: true, force: true })
  const loginGetStatus = handlers[CODEBUDDY_CHANNELS.LOGIN_GET_STATUS]
  try {
    writeAccountCatalogEntry(tmpHome)
    const authDir = path.join(tmpHome, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
    fs.mkdirSync(authDir, { recursive: true })
    const authFile = path.join(authDir, 'Tencent-Cloud.coding-copilot.info')
    fs.writeFileSync(authFile, 'fixture-credential')
    fs.writeFileSync(`${authFile}.logged-out`, '')
    const status = await loginGetStatus()
    assert.equal(status.loggedIn, false)
    assert.equal(status.credentialStatus, 'logged_out')
    assert.equal((await handlers[CODEBUDDY_CHANNELS.GET_API_CONFIG]()).loggedIn, false)
  } finally {
    fs.rmSync(storageDir, { recursive: true, force: true })
    fs.rmSync(path.join(tmpHome, 'AppData', 'Local', 'CodeBuddyExtension'), { recursive: true, force: true })
  }
})


test('account mode full 18-model catalog reaches GET_API_CONFIG/panel; explicit pick is preserved and passed to CLI', async () => {
  const storageDir = path.join(tmpHome, '.codebuddy', 'local_storage')
  fs.rmSync(storageDir, { recursive: true, force: true })
  const CATALOG = [
    'hy4std', 'hy4flash-free', 'hy4flash', 'minimax-m4', 'minimax-m4-highspeed',
    'deepseek-v4.1-flash', 'glm-5.4', 'glm-5.3', 'glm-5.3-flash', 'glm-5.2', 'space-bunny',
    'minimax-m3.1-flash', 'kimi-k3.1-pro', 'kimi-k3-1', 'kimi-k2.8-preview',
    'deepseek-v4-pro', 'step-5', 'mimo-v2.6-pro',
  ]
  const details = CATALOG.map((id) => ({ id, name: id === 'hy4flash-free' ? 'Hy4 Flash Free' : id, credits: id === 'hy4flash-free' ? 'x0.00' : 'x1.00' }))
  fs.mkdirSync(storageDir, { recursive: true })
  const payload = [{
    userId: 'user-full-account-8c34',
    ts: 1700000000000,
    data: { agents: [{ name: 'cli', models: CATALOG }], models: details },
  }]
  fs.writeFileSync(path.join(storageDir, 'entry_account.info'), JSON.stringify(payload).padEnd(4096, ' '))
  try {
    const config = await handlers[CODEBUDDY_CHANNELS.GET_API_CONFIG]()
    assert.equal(config.loggedIn, true)
    assert.equal(config.model, 'hy4flash-free')
    assert.ok(CATALOG.every(id => config.modelOptions.includes(id)))
    assert.equal(new Set(config.modelOptions).size, CATALOG.length)
    assert.equal(config.modelDetails.length, CATALOG.length)
    assert.deepEqual(config.modelDetails[0], { id: 'hy4flash-free', name: 'Hy4 Flash Free', credits: 'x0.00', free: true })
    assert.equal(config.account.id, 'user-full-account-8c34', 'full userId displayed')

    // 选择模型持久化：写回后 GET_API_CONFIG 以所选模型为默认且目录全量仍在
    await handlers[CODEBUDDY_CHANNELS.SET_API_CONFIG](null, { model: 'glm-5.3' })
    const chosen = await handlers[CODEBUDDY_CHANNELS.GET_API_CONFIG]()
    assert.equal(chosen.model, 'glm-5.3')
    assert.equal(chosen.modelOptions[0], 'glm-5.3')
    assert.equal(chosen.modelDetails.length, CATALOG.length)

    // 发送时携带所选模型：主进程把它交给 CLI 客户端 / --model 参数
    const sender = makeSender()
    const sessionId = `codebuddy-session-account-model-${++seq}`
    script = [init('cli-account-model'), result()]
    cliCalls.length = 0
    const accepted = await agentQuery({ sender }, {
      prompt: '继续', cwd: tmpHome, sessionId, model: 'glm-5.3', permissionMode: 'auto',
    })
    assert.equal(accepted.accepted, true)
    await waitFor(() => doneOf(sender), 'AGENT_DONE')
    assert.equal(cliCalls[0].options.model, 'glm-5.3')
  } finally {
    fs.rmSync(storageDir, { recursive: true, force: true })
    fs.rmSync(path.join(tmpHome, 'AppData', 'Local', 'CodeBuddyExtension'), { recursive: true, force: true })
    await handlers[CODEBUDDY_CHANNELS.SET_API_CONFIG](null, { model: '' })
  }
})

test('context window setting persists in runtime config, validates range and defaults to auto', async () => {
  const getContextWindow = handlers[CODEBUDDY_CHANNELS.GET_CONTEXT_WINDOW]
  const setContextWindow = handlers[CODEBUDDY_CHANNELS.SET_CONTEXT_WINDOW]
  assert.ok(getContextWindow && setContextWindow, 'GET/SET_CONTEXT_WINDOW handlers must be registered')
  try {
    await setContextWindow(null, '')
    assert.deepEqual(await getContextWindow(), {
      value: '', mode: 'auto', tokens: 0, min: 32000, max: 2000000,
    })

    assert.deepEqual(await setContextWindow(null, 'max'), { ok: true, value: 'max', mode: 'max', tokens: 0 })
    assert.equal((await getContextWindow()).value, 'max')
    assert.equal((await getContextWindow()).mode, 'max')

    assert.deepEqual(await setContextWindow(null, 'default'), { ok: true, value: 'default', mode: 'default', tokens: 0 })
    assert.equal((await getContextWindow()).value, 'default')

    assert.deepEqual(await setContextWindow(null, 200000), { ok: true, value: '200000', mode: 'custom', tokens: 200000 })
    assert.deepEqual(await getContextWindow(), {
      value: '200000', mode: 'custom', tokens: 200000, min: 32000, max: 2000000,
    })

    assert.deepEqual(await setContextWindow(null, 31999), { ok: false, error: 'range' })
    assert.deepEqual(await setContextWindow(null, 2000001), { ok: false, error: 'range' })
    assert.deepEqual(await setContextWindow(null, '400k'), { ok: false, error: 'invalid' })
    assert.equal((await getContextWindow()).value, '200000', 'invalid writes leave the stored value unchanged')

    assert.deepEqual(await setContextWindow(null, 'auto'), { ok: true, value: '', mode: 'auto', tokens: 0 })
    assert.equal((await getContextWindow()).mode, 'auto')
  } finally {
    await setContextWindow(null, '')
  }
})

test('configured context window reaches CLI thread options and is omitted when auto', async () => {
  const setContextWindow = handlers[CODEBUDDY_CHANNELS.SET_CONTEXT_WINDOW]
  try {
    await setContextWindow(null, 'max')
    const withContext = await runTurn({}, [init('cli-context-max'), result()])
    assert.equal(withContext.call.options.contextWindow, 'max')
    assert.equal(withContext.call.options.model, 'm1')
    assert.equal(withContext.call.options.permissionMode, 'readonly')

    await setContextWindow(null, 200000)
    const withTokens = await runTurn({}, [init('cli-context-tokens'), result()])
    assert.equal(withTokens.call.options.contextWindow, '200000')

    await setContextWindow(null, '')
    const auto = await runTurn({}, [init('cli-context-auto'), result()])
    assert.equal('contextWindow' in auto.call.options, false, 'auto omits --context-window entirely')
  } finally {
    await setContextWindow(null, '')
  }
})
