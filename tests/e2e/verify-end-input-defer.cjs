'use strict'

/**
 * 一次性真机探针：验证 resume 零轮清理 result 场景下 SDK 是否提前关闭 stdin。
 *
 * 使用真实 `@anthropic-ai/claude-agent-sdk`（真实 transport / 真实子进程 /
 * 真实 control_request 权限往返），只把 Claude Code 可执行文件换成本脚本
 * 生成的假 CLI。假 CLI 精确复刻 2026-10-18 观察到的时序：
 *
 *   1. 收到用户消息；
 *   2. 先发一个零轮后台清理 result（num_turns=0, result=''）；
 *   3. 400ms 后发 can_use_tool 权限请求（走 stdout）；
 *   4. 只有 stdin 仍开放、收到 SDK 的 control_response 后，才发主 result；
 *   5. 记录 stdin EOF 时刻。
 *
 * 场景 A（不装 deferral）：应在第 2 步后立刻看到 stdin EOF，权限应答永不到达
 * —— 复现 "Tool permission request failed: Stream closed" 的根因。
 * 场景 B（安装 deferSdkEndInput + 主 result flush）：stdin 必须保持到主 result
 * 之后，权限应答必须送达。
 *
 * 用法：node tests/e2e/verify-end-input-defer.cjs
 */

const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const { deferSdkEndInput } = require('../../packages/agent/electron/claude/endInputControl')

const FAKE_CLI_SOURCE = String.raw`
const fs = require('fs')
const readline = require('readline')

const out = {
  startedAt: Date.now(),
  initializeAt: null,
  userAt: null,
  cleanupAt: null,
  permissionRequestAt: null,
  permissionResponseAt: null,
  mainResultAt: null,
  stdinEndedAt: null,
  stdinEndedBeforePermission: false,
}
const reportPath = process.env.FAKE_CLI_REPORT
function flush() { try { fs.writeFileSync(reportPath, JSON.stringify(out, null, 2)) } catch (_) {} }
function send(o) { process.stdout.write(JSON.stringify(o) + '\n') }

let pendingPermissionId = null
let mainSent = false
let firstUserSeen = false
const rl = readline.createInterface({ input: process.stdin })

function sendMainResult() {
  if (mainSent) return
  mainSent = true
  out.mainResultAt = Date.now()
  send({
    type: 'assistant',
    message: {
      id: 'msg_fake',
      type: 'message',
      role: 'assistant',
      model: 'fake',
      content: [{ type: 'text', text: 'ok' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
    },
    parent_tool_use_id: null,
    session_id: 'fake-session',
    uuid: 'u-assistant',
  })
  send({
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 5,
    duration_api_ms: 5,
    num_turns: 1,
    result: 'ok',
    session_id: 'fake-session',
    total_cost_usd: 0,
    usage: { input_tokens: 1, output_tokens: 1 },
  })
  flush()
  setTimeout(() => { flush(); process.exit(0) }, 400)
}

rl.on('line', (line) => {
  let m
  try { m = JSON.parse(line) } catch (_) { return }

  if (m.type === 'control_request' && m.request && m.request.subtype === 'initialize') {
    out.initializeAt = Date.now()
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

  if (m.type === 'control_response' && pendingPermissionId && m.response && m.response.request_id === pendingPermissionId) {
    out.permissionResponseAt = Date.now()
    flush()
    sendMainResult()
    return
  }

  if (m.type === 'user' && !firstUserSeen) {
    firstUserSeen = true
    out.userAt = Date.now()
    out.cleanupAt = Date.now()
    send({
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 0,
      duration_api_ms: 0,
      num_turns: 0,
      result: '',
      session_id: 'fake-session',
      total_cost_usd: 0,
      usage: { input_tokens: 0, output_tokens: 0 },
    })
    flush()
    setTimeout(() => {
      if (out.stdinEndedAt !== null) {
        out.stdinEndedBeforePermission = true
        flush()
        return
      }
      pendingPermissionId = 'perm_req_1'
      out.permissionRequestAt = Date.now()
      flush()
      send({
        type: 'control_request',
        request_id: pendingPermissionId,
        request: {
          subtype: 'can_use_tool',
          tool_name: 'Bash',
          input: { command: 'echo hi' },
          permission_suggestions: [],
        },
      })
    }, 400)
  }
})

rl.on('close', () => {
  out.stdinEndedAt = Date.now()
  if (!mainSent) {
    out.stdinEndedBeforePermission = out.permissionRequestAt === null
    sendMainResult()
  }
  flush()
})
process.stdin.on('end', () => rl.close())

// 防呆：任何情况下都不让子进程永久挂住
setTimeout(() => { flush(); process.exit(0) }, 12000)
`

async function runScenario(withFix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-endinput-'))
  const cliPath = path.join(dir, 'fake-claude-cli.cjs')
  const reportPath = path.join(dir, 'report.json')
  fs.writeFileSync(cliPath, FAKE_CLI_SOURCE, 'utf8')

  const { query } = await import('@anthropic-ai/claude-agent-sdk')
  const abortController = new AbortController()
  const events = []
  let resultReceived = false
  let onDeferCount = 0
  let deferredEarly = false
  let deferredAfterResult = false
  let permissionPrompts = 0
  let handle = null

  const q = query({
    prompt: (async function* () {
      yield {
        type: 'user',
        parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      }
    })(),
    options: {
      abortController,
      cwd: dir,
      model: 'sonnet',
      permissionMode: 'default',
      settingSources: [],
      pathToClaudeCodeExecutable: process.execPath,
      spawnClaudeCodeProcess: ({ env }) => spawn(process.execPath, [cliPath], {
        cwd: dir,
        env: { ...env, FAKE_CLI_REPORT: reportPath },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      }),
      canUseTool: async (toolName, input) => {
        permissionPrompts += 1
        events.push(`canUseTool:${toolName}`)
        return { behavior: 'allow', updatedInput: input }
      },
      stderr: (data) => events.push(`stderr:${String(data).slice(0, 160)}`),
    },
  })

  if (withFix) {
    handle = deferSdkEndInput(q, {
      onDefer: () => {
        onDeferCount += 1
        if (resultReceived) deferredAfterResult = true
        else deferredEarly = true
        events.push(`defer:resultReceived=${resultReceived}`)
      },
    })
  }

  const timer = setTimeout(() => {
    events.push('timeout:close-query')
    try { q.close() } catch (_) {}
  }, 15000)

  try {
    for await (const msg of q) {
      const summary = msg.type === 'result'
        ? `result:num_turns=${msg.num_turns}:result=${JSON.stringify(msg.result).slice(0, 24)}`
        : msg.type
      events.push(summary)
      if (msg.type === 'result') {
        const isCleanup = Number(msg.num_turns || 0) === 0 || !msg.result
        if (isCleanup) continue
        resultReceived = true
        if (withFix) handle?.flush?.()
      }
    }
  } catch (error) {
    events.push(`loop-error:${error.message}`)
  } finally {
    clearTimeout(timer)
  }

  await new Promise(r => setTimeout(r, 600))

  let report = null
  try { report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) } catch (_) {}
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}

  return {
    withFix,
    report,
    events,
    resultReceived,
    permissionPrompts,
    onDeferCount,
    deferredEarly,
    deferredAfterResult,
    handleInstalled: handle?.installed === true,
    handleFlushed: handle?.flushed?.() === true,
  }
}

async function main() {
  const withoutFix = await runScenario(false)
  const withFix = await runScenario(true)
  const result = { withoutFix, withFix }

  console.log(JSON.stringify(result, null, 2))

  const failures = []
  const a = withoutFix.report
  const b = withFix.report
  if (!a) failures.push('scenario A: no fake-cli report')
  if (!b) failures.push('scenario B: no fake-cli report')
  if (a) {
    if (!a.stdinEndedBeforePermission) failures.push('scenario A did not reproduce early stdin close')
    if (a.permissionResponseAt !== null) failures.push('scenario A unexpectedly received a permission response')
  }
  if (b) {
    if (b.permissionRequestAt === null) failures.push('scenario B: permission request was never sent')
    if (b.permissionResponseAt === null) failures.push('scenario B: permission response never reached the CLI')
    if (b.stdinEndedBeforePermission) failures.push('scenario B: stdin still closed before the permission roundtrip')
    if (!(b.stdinEndedAt !== null && b.mainResultAt !== null && b.stdinEndedAt >= b.mainResultAt)) {
      failures.push('scenario B: stdin was not kept open until after the main result')
    }
  }
  if (withFix.onDeferCount !== 1) failures.push(`scenario B: onDefer fired ${withFix.onDeferCount} times (expected 1)`)
  if (!withFix.deferredEarly) failures.push('scenario B: deferral was not marked early')
  if (!withFix.handleInstalled) failures.push('scenario B: deferral handle not installed')
  if (withFix.permissionPrompts !== 1) failures.push(`scenario B: canUseTool called ${withFix.permissionPrompts} times (expected 1)`)

  if (failures.length) {
    console.error('\nVERIFY FAILED:')
    for (const f of failures) console.error(` - ${f}`)
    process.exit(1)
  }
  console.log('\nVERIFY PASSED: unpatched reproduces early stdin close; patched keeps stdin open through the permission roundtrip and closes only after the main result.')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
