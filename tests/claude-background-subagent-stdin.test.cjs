'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { deferSdkEndInput } = require('../packages/agent/electron/claude/endInputControl')
const {
  DEFAULT_POST_TASK_DRAIN_MS,
  createClaudeBackgroundTaskTracker,
  isClaudeBackgroundCleanupResult,
  isClaudePostResultMainTurnStart,
  isClaudeSessionIdleStateMessage,
} = require('../packages/agent/electron/claude/backgroundTaskTracker')
const { deleteClaudeRunIfOwned, ownsClaudeRun } = require('../packages/agent/electron/claude/runOwnership')

/**
 * 复刻 claudeAgent.js runQuery 内与 stdin 关闭 / 后台任务 / 自动汇总轮次耦合的核心循环，
 * 驱动真实 `@anthropic-ai/claude-agent-sdk` + 假 CLI 子进程做端到端回归校验。
 */
async function driveClaudeQueryLifecycle({
  sdk,
  cliScriptSource,
  postTaskDrainMs = 80,
  mcpServers = undefined,
  onDrainTimerArmed = null,
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-bg-stdin-'))
  const cliPath = path.join(dir, 'fake-claude-cli.cjs')
  const reportPath = path.join(dir, 'report.json')
  fs.writeFileSync(cliPath, cliScriptSource, 'utf8')

  const agentSessions = new Map()
  const chatKey = 'chat-bg-stdin'
  const runId = 'claude-run-test-1'
  const abortController = new AbortController()
  const events = []
  const donePayloads = []
  const permissionCalls = []

  let resultReceived = false
  let doneSent = false
  let endInputDeferral = null
  let backgroundTaskTracker = null

  const sessionRun = {
    runId,
    query: null,
    abortController,
    abortRequested: false,
    resultReceived: false,
    sawAnySdkResult: false,
    endInputDeferredEarly: false,
  }
  agentSessions.set(chatKey, sessionRun)

  const q = sdk.query({
    prompt: (async function* () {
      yield {
        type: 'user',
        parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'text', text: 'start commander' }] },
      }
    })(),
    options: {
      abortController,
      cwd: dir,
      model: 'sonnet',
      permissionMode: 'acceptEdits',
      settingSources: [],
      pathToClaudeCodeExecutable: process.execPath,
      ...(mcpServers ? { mcpServers } : {}),
      spawnClaudeCodeProcess: ({ env }) => spawn(process.execPath, [cliPath], {
        cwd: dir,
        env: { ...env, FAKE_CLI_REPORT: reportPath },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      }),
      canUseTool: async (toolName, input) => {
        permissionCalls.push({ toolName, input })
        events.push(`canUseTool:${toolName}`)
        return { behavior: 'allow', updatedInput: input }
      },
    },
  })

  sessionRun.query = q
  backgroundTaskTracker = createClaudeBackgroundTaskTracker({ postTaskDrainMs })
  endInputDeferral = deferSdkEndInput(q, {
    onDefer: () => {
      if (doneSent) {
        endInputDeferral?.flush?.()
        return
      }
      sessionRun.endInputDeferredEarly = true
      events.push('endInput:deferred-early')
    },
  })

  async function sendCompletedDoneIfReady(donePayload, { force = false } = {}) {
    if (doneSent || sessionRun.abortRequested) return false
    if (!ownsClaudeRun(agentSessions, chatKey, runId)) return false
    if (!force && (backgroundTaskTracker.hasActiveTasks() || backgroundTaskTracker.isPostResultTurnInFlight())) {
      if (donePayload) backgroundTaskTracker.setPendingDonePayload(donePayload)
      events.push('done:held-for-background')
      return false
    }
    const finalPayload = donePayload || backgroundTaskTracker.takePendingDonePayload()
    if (!finalPayload) return false
    doneSent = true
    backgroundTaskTracker.clearPendingDonePayload()
    backgroundTaskTracker.clearPostTaskDrain()
    try { endInputDeferral?.flush?.() } catch (_) {}
    events.push(`done:sent:${finalPayload.resultTag || finalPayload.reason}`)
    donePayloads.push(finalPayload)
    deleteClaudeRunIfOwned(agentSessions, chatKey, runId)
    return true
  }

  const safetyTimer = setTimeout(() => {
    events.push('safety-timeout')
    try { q.close() } catch (_) {}
  }, 12000)

  let drainHookFired = false
  try {
    for await (const msg of q) {
      if (!ownsClaudeRun(agentSessions, chatKey, runId) || sessionRun.abortRequested) break
      backgroundTaskTracker.updateFromSdkMessage(msg)
      if (resultReceived && !doneSent && isClaudePostResultMainTurnStart(msg)) {
        backgroundTaskTracker.markPostResultTurnStarted()
        events.push(`postResultTurn:start:${msg.type}${msg.subtype ? ':' + msg.subtype : ''}`)
      }
      if (isClaudeBackgroundCleanupResult(msg)) {
        sessionRun.sawAnySdkResult = true
        if (resultReceived) {
          backgroundTaskTracker.markTurnResultSettled()
          if (!doneSent && !backgroundTaskTracker.hasActiveTasks() && backgroundTaskTracker.hasPendingDonePayload()) {
            backgroundTaskTracker.schedulePostTaskDrain(() => {
              void sendCompletedDoneIfReady(null, { force: true })
            })
          }
        }
        continue
      }
      if (msg.type === 'result') {
        resultReceived = true
        sessionRun.resultReceived = true
        sessionRun.sawAnySdkResult = true
        backgroundTaskTracker.markTurnResultSettled()
        events.push(`result:${msg.result || ''}`)
      } else {
        events.push(msg.type === 'system' ? `system:${msg.subtype}` : msg.type)
      }

      if (
        resultReceived &&
        !doneSent &&
        msg.type !== 'result' &&
        !backgroundTaskTracker.hasActiveTasks() &&
        !backgroundTaskTracker.isPostResultTurnInFlight() &&
        backgroundTaskTracker.hasPendingDonePayload()
      ) {
        if (isClaudeSessionIdleStateMessage(msg)) {
          backgroundTaskTracker.clearPostTaskDrain()
          await sendCompletedDoneIfReady(null, { force: true })
        } else {
          backgroundTaskTracker.schedulePostTaskDrain(() => {
            void sendCompletedDoneIfReady(null, { force: true })
          })
          if (!drainHookFired && backgroundTaskTracker.hasPendingDrainTimer() && typeof onDrainTimerArmed === 'function') {
            drainHookFired = true
            await onDrainTimerArmed({
              q,
              abortController,
              agentSessions,
              chatKey,
              runId,
              sessionRun,
              endInputDeferral,
              backgroundTaskTracker,
              getDoneSent: () => doneSent,
            })
          }
        }
      }

      if (msg.type === 'result') {
        const donePayload = {
          sessionId: chatKey,
          reason: msg.is_error ? 'failed' : 'completed',
          resultTag: String(msg.result || ''),
        }
        await sendCompletedDoneIfReady(donePayload)
      }
    }
    backgroundTaskTracker.clearPostTaskDrain()
    if (resultReceived && !doneSent && !sessionRun.abortRequested && backgroundTaskTracker.hasPendingDonePayload()) {
      await sendCompletedDoneIfReady(null, { force: true })
    }
  } finally {
    clearTimeout(safetyTimer)
    try { backgroundTaskTracker?.clearPostTaskDrain?.() } catch (_) {}
    try { endInputDeferral?.flush?.() } catch (_) {}
    deleteClaudeRunIfOwned(agentSessions, chatKey, runId)
  }

  await new Promise(resolve => setTimeout(resolve, 250))
  let report = null
  try { report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) } catch (_) {}
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}

  return {
    events,
    donePayloads,
    permissionCalls,
    report,
    resultReceived,
    doneSent,
    endInputDeferredEarly: sessionRun.endInputDeferredEarly,
    endInputFlushed: endInputDeferral.flushed(),
    hasPendingDrainTimer: backgroundTaskTracker.hasPendingDrainTimer(),
  }
}

test('claudeAgent.js 源码契约：stdin 关闭不变量绑定到 doneSent + finally，而非首个 result', () => {
  const source = fs.readFileSync(
    path.resolve(__dirname, '../packages/agent/electron/claudeAgent.js'),
    'utf8',
  )

  const trackerInitIdx = source.indexOf('backgroundTaskTracker = createClaudeBackgroundTaskTracker()')
  const deferInitIdx = source.indexOf('endInputDeferral = deferSdkEndInput(q,')
  assert.ok(trackerInitIdx > 0, '必须初始化 backgroundTaskTracker')
  assert.ok(deferInitIdx > trackerInitIdx, 'backgroundTaskTracker 必须在 deferSdkEndInput 之前初始化')

  // onDefer 只能按 doneSent 判断是否立即放行，不能按 sessionRun.resultReceived 放行
  const deferSlice = source.slice(deferInitIdx, deferInitIdx + 420)
  assert.match(deferSlice, /if\s*\(\s*doneSent\s*\)/)
  assert.doesNotMatch(deferSlice, /if\s*\(\s*sessionRun\.resultReceived\s*\)/)

  // sendCompletedDoneIfReady 必须在置 doneSent = true 后才 flush stdin，并同时检查 postResultTurnInFlight
  const sendDoneIdx = source.indexOf('async function sendCompletedDoneIfReady(')
  assert.ok(sendDoneIdx > 0)
  const sendDoneSlice = source.slice(sendDoneIdx, sendDoneIdx + 1200)
  assert.match(sendDoneSlice, /backgroundTaskTracker\.hasActiveTasks\(\)\s*\|\|\s*backgroundTaskTracker\.isPostResultTurnInFlight\(\)/)
  assert.match(sendDoneSlice, /doneSent\s*=\s*true[\s\S]{0,350}endInputDeferral\?\.flush\?\.\(\)/)

  // msg.type === 'result' 块内禁止再出现无条件 endInputDeferral.flush()
  const resultBranchIdx = source.indexOf("if (msg.type === 'result') {", sendDoneIdx)
  assert.ok(resultBranchIdx > 0)
  const resultBranchSlice = source.slice(resultBranchIdx, resultBranchIdx + 2400)
  assert.doesNotMatch(resultBranchSlice, /endInputDeferral\?\.flush\?\.\(\)/)

  // finally 必须清理 postTaskDrainTimer 并保留 flush 兜底
  const finallyIdx = source.indexOf('clearTimeout(bootWatch)', resultBranchIdx)
  assert.ok(finallyIdx > 0)
  const finallySlice = source.slice(finallyIdx, finallyIdx + 320)
  assert.match(finallySlice, /backgroundTaskTracker\?\.clearPostTaskDrain\?\.\(\)/)
  assert.match(finallySlice, /endInputDeferral\?\.flush\?\.\(\)/)
})

test('状态机谓词与防抖：区分侧链子代理消息与主链自动汇总轮次，防抖可被主链新轮次或清理可靠取消', () => {
  assert.equal(DEFAULT_POST_TASK_DRAIN_MS, 350)

  // 侧链子代理消息绝不能误判为主链新轮次
  assert.equal(isClaudePostResultMainTurnStart({
    type: 'assistant',
    parent_tool_use_id: 'tool_subagent_1',
    message: { role: 'assistant', content: [{ type: 'text', text: 'subagent working' }] },
  }), false)
  assert.equal(isClaudePostResultMainTurnStart({
    type: 'user',
    isSidechain: true,
    parent_tool_use_id: null,
    message: { role: 'user', content: 'sidechain tool result' },
  }), false)

  // shouldQuery=false 或 replay 的主链 user 消息不触发模型新轮次
  assert.equal(isClaudePostResultMainTurnStart({
    type: 'user',
    parent_tool_use_id: null,
    shouldQuery: false,
    message: { role: 'user', content: 'passive note' },
  }), false)
  assert.equal(isClaudePostResultMainTurnStart({
    type: 'user',
    parent_tool_use_id: null,
    isReplay: true,
    message: { role: 'user', content: 'replayed' },
  }), false)

  // 真正触发汇总轮次的主链事件
  assert.equal(isClaudePostResultMainTurnStart({
    type: 'user',
    parent_tool_use_id: null,
    origin: { kind: 'task-notification' },
    message: { role: 'user', content: '<task-notification>done</task-notification>' },
  }), true)
  assert.equal(isClaudePostResultMainTurnStart({
    type: 'assistant',
    parent_tool_use_id: null,
    message: { role: 'assistant', content: [{ type: 'text', text: '汇总如下' }] },
  }), true)
  assert.equal(isClaudePostResultMainTurnStart({
    type: 'system',
    subtype: 'session_state_changed',
    state: 'running',
  }), true)
  assert.equal(isClaudeSessionIdleStateMessage({
    type: 'system',
    subtype: 'session_state_changed',
    state: 'idle',
  }), true)

  // 手动受控时钟：验证最后任务归零 → 启动防抖 → 新主链轮次立即撤防抖 → 结算后重新防抖
  const timers = new Map()
  let seq = 0
  const tracker = createClaudeBackgroundTaskTracker({
    postTaskDrainMs: 350,
    setTimer: (fn, ms) => {
      const id = ++seq
      timers.set(id, { fn, ms })
      return id
    },
    clearTimer: (id) => {
      timers.delete(id)
    },
  })

  let drained = 0
  tracker.updateFromSdkMessage({ type: 'system', subtype: 'task_started', task_id: 'bg-1' })
  tracker.setPendingDonePayload({ sessionId: 's1', reason: 'completed' })
  assert.equal(tracker.schedulePostTaskDrain(() => { drained += 1 }), false, '仍有活跃任务时禁止启动收尾定时器')

  tracker.updateFromSdkMessage({ type: 'system', subtype: 'task_notification', task_id: 'bg-1', status: 'completed' })
  assert.equal(tracker.hasActiveTasks(), false)
  assert.equal(tracker.schedulePostTaskDrain(() => { drained += 1 }), true)
  assert.equal(tracker.hasPendingDrainTimer(), true)
  assert.equal(timers.size, 1)

  // 20ms 后主链自动汇总轮次开始 → 必须立刻撤掉防抖定时器
  tracker.markPostResultTurnStarted()
  assert.equal(tracker.isPostResultTurnInFlight(), true)
  assert.equal(tracker.hasPendingDrainTimer(), false)
  assert.equal(timers.size, 0)
  assert.equal(drained, 0)

  // 汇总轮次结束（或静默收尾）后防抖可正常触发
  tracker.markTurnResultSettled()
  assert.equal(tracker.isPostResultTurnInFlight(), false)
  assert.equal(tracker.schedulePostTaskDrain(() => { drained += 1 }), true)
  const [timerEntry] = timers.values()
  timerEntry.fn()
  assert.equal(drained, 1)
})

test('场景 ①：无后台任务的普通对话在首个 result 立即 flush stdin 并送达 done（零延迟、零残留）', async () => {
  const sdk = await import('@anthropic-ai/claude-agent-sdk')

  const FAKE_CLI = String.raw`
const fs = require('fs')
const readline = require('readline')
const out = { permissionResponseAt: null, mainResultAt: null, stdinEndedAt: null }
function flush() { try { fs.writeFileSync(process.env.FAKE_CLI_REPORT, JSON.stringify(out)) } catch (_) {} }
function send(o) { process.stdout.write(JSON.stringify(o) + '\n') }
const rl = readline.createInterface({ input: process.stdin })

rl.on('line', (line) => {
  let m
  try { m = JSON.parse(line) } catch (_) { return }
  if (m.type === 'control_request' && m.request?.subtype === 'initialize') {
    send({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: m.request_id,
        response: { commands: [], models: [], account: null, output_style: 'default', available_output_styles: ['default'] },
      },
    })
    return
  }
  if (m.type === 'user') {
    send({
      type: 'control_request',
      request_id: 'perm_normal_1',
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'mkdir -p D:/tmp/demo' }, permission_suggestions: [] },
    })
    return
  }
  if (m.type === 'control_response' && m.response?.request_id === 'perm_normal_1') {
    out.permissionResponseAt = Date.now()
    out.mainResultAt = Date.now()
    flush()
    send({
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 10,
      duration_api_ms: 10,
      num_turns: 1,
      result: 'normal-turn-ok',
      session_id: 'sess-normal',
      total_cost_usd: 0,
      usage: { input_tokens: 5, output_tokens: 5 },
    })
  }
})

process.stdin.on('end', () => {
  out.stdinEndedAt = Date.now()
  flush()
  process.exit(0)
})
setTimeout(() => { flush(); process.exit(2) }, 8000)
`

  const res = await driveClaudeQueryLifecycle({
    sdk,
    cliScriptSource: FAKE_CLI,
    postTaskDrainMs: 2000, // 故意设长：普通对话绝不能走防抖等待，必须 0ms 立即收尾
  })

  assert.equal(res.doneSent, true)
  assert.equal(res.endInputFlushed, true)
  assert.equal(res.donePayloads.length, 1)
  assert.equal(res.donePayloads[0].resultTag, 'normal-turn-ok')
  assert.equal(res.permissionCalls.length, 1)
  assert.ok(res.report?.permissionResponseAt, 'canUseTool 应答必须送达 CLI')
  assert.ok(res.report?.stdinEndedAt >= res.report?.mainResultAt, 'stdin 应在主 result 后立即关闭')
  assert.ok(
    res.report.stdinEndedAt - res.report.mainResultAt < 1000,
    `普通对话不应等待 postTaskDrainMs (实测耗时 ${res.report.stdinEndedAt - res.report.mainResultAt}ms)`,
  )
})

test('场景 ②：活跃后台子代理跨越主 turn 首个 result 时 stdin 保持开放，canUseTool 与进程内 SDK MCP 均不断流', async () => {
  const sdk = await import('@anthropic-ai/claude-agent-sdk')

  let mcpCalls = 0
  const mcpServer = sdk.createSdkMcpServer({
    name: 'mindcraft-orchestrator',
    version: '1.0.0',
    tools: [
      sdk.tool(
        'orchestrate_list_sessions',
        'List MindCraft sessions',
        {},
        async () => {
          mcpCalls += 1
          return { content: [{ type: 'text', text: 'sessions-ok' }] }
        },
      ),
    ],
  })

  const FAKE_CLI = String.raw`
const fs = require('fs')
const readline = require('readline')
const out = {
  firstResultAt: null,
  stdinEndedBeforeSubagentWork: false,
  subagentPermResponseAt: null,
  subagentMcpResponseAt: null,
  subagentMcpPayload: null,
  stdinEndedAt: null,
}
function flush() { try { fs.writeFileSync(process.env.FAKE_CLI_REPORT, JSON.stringify(out)) } catch (_) {} }
function send(o) { process.stdout.write(JSON.stringify(o) + '\n') }
const rl = readline.createInterface({ input: process.stdin })

rl.on('line', (line) => {
  let m
  try { m = JSON.parse(line) } catch (_) { return }
  if (m.type === 'control_request' && m.request?.subtype === 'initialize') {
    send({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: m.request_id,
        response: { commands: [], models: [], account: null, output_style: 'default', available_output_styles: ['default'] },
      },
    })
    return
  }
  if (m.type === 'user') {
    // 1. 启动后台子代理 P1 & C3
    send({
      type: 'system',
      subtype: 'task_started',
      task_id: 'subagent-p1',
      tool_use_id: 'tool_agent_p1',
      description: '绘制示意图',
      session_id: 'sess-bg',
      uuid: 'u-task-start',
    })
    // 2. 主会话本轮先结束并发出首个 result（此时 subagent-p1 仍在后台运行！）
    out.firstResultAt = Date.now()
    flush()
    send({
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 12,
      duration_api_ms: 12,
      num_turns: 1,
      result: 'main-dispatched-subagents',
      session_id: 'sess-bg',
      total_cost_usd: 0,
      usage: { input_tokens: 10, output_tokens: 10 },
    })

    // 3. 120ms 后（SDK 早已触发 waitForFirstResult -> transport.endInput），
    //    后台子代理发起工作区外 Bash 权限请求与进程内 SDK MCP 调用
    setTimeout(() => {
      if (out.stdinEndedAt !== null) {
        out.stdinEndedBeforeSubagentWork = true
        flush()
        process.exit(1)
        return
      }
      send({
        type: 'control_request',
        request_id: 'perm_subagent_mkdir',
        request: {
          subtype: 'can_use_tool',
          tool_name: 'Bash',
          input: { command: 'mkdir -p "D:/tmp/wiki-pic-gen"' },
          agent_id: 'subagent-p1',
          permission_suggestions: [],
        },
      })
    }, 120)
    return
  }

  // 4. 收到后台子代理 Bash 权限放行后，继续通过同一根 stdio 测试进程内 SDK MCP 工具调用
  if (m.type === 'control_response' && m.response?.request_id === 'perm_subagent_mkdir') {
    out.subagentPermResponseAt = Date.now()
    flush()
    send({
      type: 'control_request',
      request_id: 'mcp_init_1',
      request: {
        subtype: 'mcp_message',
        server_name: 'mindcraft-orchestrator',
        message: {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'fake-cli', version: '1.0.0' },
          },
        },
      },
    })
    return
  }

  if (m.type === 'control_response' && m.response?.request_id === 'mcp_init_1') {
    send({
      type: 'control_request',
      request_id: 'mcp_notify_init',
      request: {
        subtype: 'mcp_message',
        server_name: 'mindcraft-orchestrator',
        message: { jsonrpc: '2.0', method: 'notifications/initialized' },
      },
    })
    send({
      type: 'control_request',
      request_id: 'mcp_call_list',
      request: {
        subtype: 'mcp_message',
        server_name: 'mindcraft-orchestrator',
        message: {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'orchestrate_list_sessions', arguments: {} },
        },
      },
    })
    return
  }

  if (m.type === 'control_response' && m.response?.request_id === 'mcp_call_list') {
    out.subagentMcpResponseAt = Date.now()
    out.subagentMcpPayload = m.response?.response || null
    flush()
    // 5. 后台子代理全部完成并进入 idle
    send({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'subagent-p1',
      status: 'completed',
      output_file: '',
      summary: 'done',
      session_id: 'sess-bg',
      uuid: 'u-task-done',
    })
    send({
      type: 'system',
      subtype: 'session_state_changed',
      state: 'idle',
      session_id: 'sess-bg',
      uuid: 'u-idle',
    })
  }
})

process.stdin.on('end', () => {
  out.stdinEndedAt = Date.now()
  flush()
  process.exit(0)
})
setTimeout(() => { flush(); process.exit(2) }, 8000)
`

  const res = await driveClaudeQueryLifecycle({
    sdk,
    cliScriptSource: FAKE_CLI,
    mcpServers: { 'mindcraft-orchestrator': mcpServer },
  })

  assert.equal(res.endInputDeferredEarly, true, 'SDK 在首个 result 时尝试关闭 stdin，必须被拦截挂起')
  assert.equal(res.report?.stdinEndedBeforeSubagentWork, false, '后台子代理工作期间 stdin 绝不能提前关闭')
  assert.ok(res.report?.subagentPermResponseAt >= res.report?.firstResultAt, '首个 result 之后的后台子代理 canUseTool 必须成功收到宿主应答')
  assert.ok(res.report?.subagentMcpResponseAt >= res.report?.subagentPermResponseAt, '首个 result 之后的进程内 SDK MCP 调用必须成功往返')
  assert.equal(mcpCalls, 1, '进程内 mindcraft-orchestrator MCP handler 应被真实执行 1 次')
  assert.equal(res.doneSent, true)
  assert.equal(res.endInputFlushed, true)
  assert.ok(res.report?.stdinEndedAt >= res.report?.subagentMcpResponseAt, 'stdin 只能在后台任务真正收尾后才关闭')
})

test('场景 ③：最后后台任务完成后紧跟自动汇总轮次时不被提前掐断，汇总轮工具权限与最终 result 正常收尾', async () => {
  const sdk = await import('@anthropic-ai/claude-agent-sdk')

  const FAKE_CLI = String.raw`
const fs = require('fs')
const readline = require('readline')
const out = {
  taskCompletedAt: null,
  synthesisPermResponseAt: null,
  synthesisResultAt: null,
  stdinEndedAt: null,
}
function flush() { try { fs.writeFileSync(process.env.FAKE_CLI_REPORT, JSON.stringify(out)) } catch (_) {} }
function send(o) { process.stdout.write(JSON.stringify(o) + '\n') }
const rl = readline.createInterface({ input: process.stdin })

rl.on('line', (line) => {
  let m
  try { m = JSON.parse(line) } catch (_) { return }
  if (m.type === 'control_request' && m.request?.subtype === 'initialize') {
    send({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: m.request_id,
        response: { commands: [], models: [], account: null, output_style: 'default', available_output_styles: ['default'] },
      },
    })
    return
  }
  if (m.type === 'user') {
    send({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [{ task_id: 'sub-last', task_type: 'agent', description: 'C1' }],
      session_id: 'sess-synth',
      uuid: 'u-bg-1',
    })
    send({
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 8,
      duration_api_ms: 8,
      num_turns: 1,
      result: 'turn1-initial-dispatch',
      session_id: 'sess-synth',
      total_cost_usd: 0,
      usage: { input_tokens: 4, output_tokens: 4 },
    })

    // 60ms 后最后一个后台任务归零
    setTimeout(() => {
      out.taskCompletedAt = Date.now()
      flush()
      send({
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: [],
        session_id: 'sess-synth',
        uuid: 'u-bg-0',
      })
      send({
        type: 'system',
        subtype: 'task_notification',
        task_id: 'sub-last',
        status: 'completed',
        output_file: '',
        summary: 'all chapters written',
        session_id: 'sess-synth',
        uuid: 'u-tn-last',
      })

      // 25ms 后（处于 120ms 防抖窗口内）CLI 自动出队 <task-notification> 启动主链汇总轮次，
      // 并在汇总轮次中调用需要 canUseTool 权限的验收命令
      setTimeout(() => {
        send({
          type: 'user',
          parent_tool_use_id: null,
          origin: { kind: 'task-notification' },
          message: { role: 'user', content: '<task-notification><task-id>sub-last</task-id></task-notification>' },
          session_id: 'sess-synth',
          uuid: 'u-auto-user',
        })
        send({
          type: 'control_request',
          request_id: 'perm_synthesis_check',
          request: {
            subtype: 'can_use_tool',
            tool_name: 'Bash',
            input: { command: 'ls -la /d/tmp/gaotongfont-wiki-wt/wiki/books' },
            permission_suggestions: [],
          },
        })
      }, 25)
    }, 60)
    return
  }

  if (m.type === 'control_response' && m.response?.request_id === 'perm_synthesis_check') {
    out.synthesisPermResponseAt = Date.now()
    // 故意再等 160ms（超过原 postTaskDrainMs=120ms），验证防抖已被主链新轮次彻底取消、不会中途误杀 stdin
    setTimeout(() => {
      if (out.stdinEndedAt !== null) {
        process.exit(3)
        return
      }
      out.synthesisResultAt = Date.now()
      flush()
      send({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          id: 'msg_final',
          type: 'message',
          role: 'assistant',
          model: 'fake',
          content: [{ type: 'text', text: '全部子会话验收完成' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 6, output_tokens: 6 },
        },
        session_id: 'sess-synth',
        uuid: 'u-final-assistant',
      })
      send({
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: 20,
        duration_api_ms: 20,
        num_turns: 1,
        result: 'turn2-final-synthesis',
        session_id: 'sess-synth',
        total_cost_usd: 0,
        usage: { input_tokens: 6, output_tokens: 6 },
      })
    }, 160)
  }
})

process.stdin.on('end', () => {
  out.stdinEndedAt = Date.now()
  flush()
  process.exit(0)
})
setTimeout(() => { flush(); process.exit(2) }, 8000)
`

  const res = await driveClaudeQueryLifecycle({
    sdk,
    cliScriptSource: FAKE_CLI,
    postTaskDrainMs: 120,
  })

  assert.equal(res.donePayloads.length, 1, '整次含后台任务的运行只应在最终汇总轮结束后发送 1 次 done')
  assert.equal(res.donePayloads[0].resultTag, 'turn2-final-synthesis', 'done 必须携带最终汇总轮次的 result 而非首轮暂存值')
  assert.ok(res.report?.synthesisPermResponseAt >= res.report?.taskCompletedAt, '汇总轮次的 canUseTool 必须正常送达')
  assert.ok(res.report?.stdinEndedAt >= res.report?.synthesisResultAt, 'stdin 必须保持开放直到汇总轮次最终 result 完成')
})

test('场景 ④：abort / replace 在 finally 中可靠清理防抖定时器并 flush stdin（无悬空回调、无挂死子进程）', async () => {
  const sdk = await import('@anthropic-ai/claude-agent-sdk')

  const FAKE_CLI = String.raw`
const fs = require('fs')
const readline = require('readline')
const out = { firstResultAt: null, stdinEndedAt: null }
function flush() { try { fs.writeFileSync(process.env.FAKE_CLI_REPORT, JSON.stringify(out)) } catch (_) {} }
function send(o) { process.stdout.write(JSON.stringify(o) + '\n') }
const rl = readline.createInterface({ input: process.stdin })

rl.on('line', (line) => {
  let m
  try { m = JSON.parse(line) } catch (_) { return }
  if (m.type === 'control_request' && m.request?.subtype === 'initialize') {
    send({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: m.request_id,
        response: { commands: [], models: [], account: null, output_style: 'default', available_output_styles: ['default'] },
      },
    })
    return
  }
  if (m.type === 'user') {
    send({
      type: 'system',
      subtype: 'task_started',
      task_id: 'sub-abort-1',
      session_id: 'sess-abort',
      uuid: 'u-sub-abort',
    })
    out.firstResultAt = Date.now()
    flush()
    send({
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 5,
      duration_api_ms: 5,
      num_turns: 1,
      result: 'turn1-before-abort',
      session_id: 'sess-abort',
      total_cost_usd: 0,
      usage: { input_tokens: 2, output_tokens: 2 },
    })
    // 任务完成使宿主进入 postTaskDrainTimer 倒计时，随后宿主立刻模拟用户 abort/replace
    setTimeout(() => {
      send({
        type: 'system',
        subtype: 'task_notification',
        task_id: 'sub-abort-1',
        status: 'stopped',
        output_file: '',
        summary: 'stopped',
        session_id: 'sess-abort',
        uuid: 'u-sub-stopped',
      })
    }, 30)
  }
})

process.stdin.on('end', () => {
  out.stdinEndedAt = Date.now()
  flush()
  process.exit(0)
})
setTimeout(() => { flush(); process.exit(0) }, 6000)
`

  const res = await driveClaudeQueryLifecycle({
    sdk,
    cliScriptSource: FAKE_CLI,
    postTaskDrainMs: 500,
    onDrainTimerArmed: async ({ q, abortController, sessionRun, backgroundTaskTracker, getDoneSent }) => {
      assert.equal(getDoneSent(), false, '防抖尚未到期，doneSent 应仍为 false')
      assert.equal(backgroundTaskTracker.hasPendingDrainTimer(), true, '此时防抖定时器应处于挂起状态')
      sessionRun.abortRequested = true
      try { abortController.abort() } catch (_) {}
      try { q.close() } catch (_) {}
    },
  })

  assert.equal(res.doneSent, false, '被 abort/replace 中止的运行不得在后续防抖回调中补发 completed done')
  assert.equal(res.hasPendingDrainTimer, false, 'finally 必须清理挂起的 postTaskDrainTimer')
  assert.equal(res.endInputFlushed, true, 'finally 必须兜底 flush endInputDeferral')
})

test('场景 ③B：最后后台任务静默结束且无自动汇总轮次时，短防抖到期自动送达暂存 done 并 flush stdin', async () => {
  const sdk = await import('@anthropic-ai/claude-agent-sdk')

  const FAKE_CLI = String.raw`
const fs = require('fs')
const readline = require('readline')
const out = { taskNotifiedAt: null, stdinEndedAt: null }
function flush() { try { fs.writeFileSync(process.env.FAKE_CLI_REPORT, JSON.stringify(out)) } catch (_) {} }
function send(o) { process.stdout.write(JSON.stringify(o) + '\n') }
const rl = readline.createInterface({ input: process.stdin })

rl.on('line', (line) => {
  let m
  try { m = JSON.parse(line) } catch (_) { return }
  if (m.type === 'control_request' && m.request?.subtype === 'initialize') {
    send({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: m.request_id,
        response: { commands: [], models: [], account: null, output_style: 'default', available_output_styles: ['default'] },
      },
    })
    return
  }
  if (m.type === 'user') {
    send({
      type: 'system',
      subtype: 'task_started',
      task_id: 'bg-silent-1',
      session_id: 'sess-silent',
      uuid: 'u-silent-1',
    })
    send({
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 6,
      duration_api_ms: 6,
      num_turns: 1,
      result: 'turn1-with-silent-bg',
      session_id: 'sess-silent',
      total_cost_usd: 0,
      usage: { input_tokens: 3, output_tokens: 3 },
    })
    setTimeout(() => {
      out.taskNotifiedAt = Date.now()
      flush()
      send({
        type: 'system',
        subtype: 'task_notification',
        task_id: 'bg-silent-1',
        status: 'completed',
        output_file: '',
        summary: 'silent done without follow-up turn',
        session_id: 'sess-silent',
        uuid: 'u-silent-done',
      })
    }, 40)
  }
})

process.stdin.on('end', () => {
  out.stdinEndedAt = Date.now()
  flush()
  process.exit(0)
})
setTimeout(() => { flush(); process.exit(2) }, 8000)
`

  const res = await driveClaudeQueryLifecycle({
    sdk,
    cliScriptSource: FAKE_CLI,
    postTaskDrainMs: 70,
  })

  assert.equal(res.doneSent, true)
  assert.equal(res.donePayloads.length, 1)
  assert.equal(res.donePayloads[0].resultTag, 'turn1-with-silent-bg')
  assert.equal(res.endInputFlushed, true)
  assert.ok(res.report?.stdinEndedAt >= res.report?.taskNotifiedAt, '防抖到期后必须 flush stdin 让子进程正常退出')
})
