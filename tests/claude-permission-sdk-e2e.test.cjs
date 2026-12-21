'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { createClaudeInteractiveRequestRegistry } = require('../packages/agent/electron/claude/interactiveRequestRegistry')
const {
  createAskQuestionPermissionResult,
  createToolPermissionResult,
} = require('../packages/agent/electron/claude/permissionResult')

// 假 Claude Code CLI：使用真实 SDK transport 发出 control_request，
// 并把收到的 control_response.response 写入报告，验证 SDK 契约而非只测内部函数。
const FAKE_CLI_SOURCE = String.raw`
const fs = require('fs')
const readline = require('readline')
const reportPath = process.env.FAKE_CLI_REPORT
const toolName = process.env.FAKE_TOOL_NAME
const toolInput = JSON.parse(process.env.FAKE_TOOL_INPUT || '{}')
const out = { toolName, controlResponse: null, done: false }
function flush() { try { fs.writeFileSync(reportPath, JSON.stringify(out, null, 2)) } catch (_) {} }
function send(o) { process.stdout.write(JSON.stringify(o) + '\n') }
let pendingId = null
let sent = false
const rl = readline.createInterface({ input: process.stdin })

function finish() {
  if (sent) return
  sent = true
  out.done = true
  flush()
  send({
    type: 'assistant',
    message: { id: 'msg_fake', type: 'message', role: 'assistant', model: 'fake',
      content: [{ type: 'text', text: 'continued' }], stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 } },
    parent_tool_use_id: null, session_id: 'fake-session', uuid: 'u-assistant',
  })
  send({ type: 'result', subtype: 'success', is_error: false, duration_ms: 5, duration_api_ms: 5,
    num_turns: 1, result: 'continued', session_id: 'fake-session', total_cost_usd: 0,
    usage: { input_tokens: 1, output_tokens: 1 } })
  setTimeout(() => { flush(); process.exit(0) }, 300)
}

rl.on('line', line => {
  let m
  try { m = JSON.parse(line) } catch (_) { return }
  if (m.type === 'control_request' && m.request && m.request.subtype === 'initialize') {
    send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id,
      response: { commands: [], models: [], account: null, output_style: 'default', available_output_styles: ['default'] } } })
    return
  }
  if (m.type === 'control_response' && pendingId && m.response && m.response.request_id === pendingId) {
    out.controlResponse = m.response.response || m.response
    flush()
    setTimeout(finish, 100)
    return
  }
  if (m.type === 'user' && !pendingId) {
    pendingId = 'ctrl_req_1'
    flush()
    send({ type: 'control_request', request_id: pendingId,
      request: { subtype: 'can_use_tool', tool_name: toolName, input: toolInput,
        permission_suggestions: [], tool_use_id: 'toolu_fake_1' } })
  }
})
rl.on('close', () => { if (!sent) setTimeout(finish, 50) })
setTimeout(() => { flush(); process.exit(0) }, 12000)
`

async function runSdkControlRoundTrip({ toolName, toolInput, kind, responseValue }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-perm-sdk-'))
  const cliPath = path.join(dir, 'fake-claude-cli.cjs')
  const reportPath = path.join(dir, 'report.json')
  fs.writeFileSync(cliPath, FAKE_CLI_SOURCE, 'utf8')
  const { query } = await import('@anthropic-ai/claude-agent-sdk')
  const registry = createClaudeInteractiveRequestRegistry({ ownsRun: () => true, requestTimeoutMs: 8000 })
  let resolveCount = 0
  let responseResult = null

  const q = query({
    prompt: (async function* () {
      yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'text', text: 'go' }] } }
    })(),
    options: {
      abortController: new AbortController(),
      cwd: dir,
      model: 'sonnet',
      permissionMode: 'default',
      settingSources: [],
      pathToClaudeCodeExecutable: process.execPath,
      spawnClaudeCodeProcess: ({ env }) => spawn(process.execPath, [cliPath], {
        cwd: dir,
        env: { ...env, FAKE_CLI_REPORT: reportPath, FAKE_TOOL_NAME: toolName, FAKE_TOOL_INPUT: JSON.stringify(toolInput) },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      }),
      canUseTool: async (name, input, meta) => {
        const requestId = `sdk:${name}:${meta.toolUseID}`
        const outcome = await new Promise(resolve => {
          const registered = registry.register({
            requestId,
            chatKey: 'chat-sdk',
            runId: 'run-sdk',
            kind,
            toolName: name,
            senderId: 7,
            signal: meta.signal,
            resolve: value => {
              resolveCount += 1
              resolve(value)
            },
          })
          assert.equal(registered, true)
          setTimeout(() => {
            registry.respond({ requestId, chatKey: 'chat-sdk', kind, senderId: 7, value: responseValue })
          }, 60)
        })
        if (kind === 'ask-question') {
          responseResult = createAskQuestionPermissionResult(input, outcome, {
            cancelledRequest: require('../packages/agent/electron/claude/interactiveRequestRegistry').CANCELLED_INTERACTIVE_REQUEST,
            userDeclined: Symbol('declined'),
          })
          return responseResult
        }
        responseResult = createToolPermissionResult(input, outcome, 'denied')
        return responseResult
      },
      stderr: () => {},
    },
  })

  const timer = setTimeout(() => { try { q.close() } catch (_) {} }, 9000)
  let sawResult = false
  try {
    for await (const msg of q) {
      if (msg.type === 'result' && Number(msg.num_turns || 0) > 0) { sawResult = true; break }
    }
  } finally {
    clearTimeout(timer)
  }
  await new Promise(resolve => setTimeout(resolve, 350))
  let report = null
  try { report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) } catch (_) {}
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}
  return { report, resolveCount, responseResult, sawResult }
}

test('mock SDK control_request: AskUserQuestion allow returns answers and unlocks turn', async () => {
  const input = { questions: [{ question: 'Continue?', header: 'Go', multiSelect: false,
    options: [{ label: 'Yes', description: 'proceed' }, { label: 'No', description: 'stop' }] }] }
  const result = await runSdkControlRoundTrip({
    toolName: 'AskUserQuestion', toolInput: input, kind: 'ask-question', responseValue: { 'Continue?': 'Yes' },
  })
  assert.equal(result.resolveCount, 1, 'canUseTool callback settles exactly once')
  assert.equal(result.sawResult, true, 'turn continues after answer')
  assert.equal(result.report?.controlResponse?.behavior, 'allow')
  assert.deepEqual(result.report?.controlResponse?.updatedInput?.answers, { 'Continue?': 'Yes' })
  assert.deepEqual(result.report?.controlResponse?.updatedInput?.questions, input.questions)
})

test('mock SDK control_request: AskUserQuestion deny carries reason and ordinary permission allow/deny keep behavior', async () => {
  const declined = Symbol('declined')
  const registry = createClaudeInteractiveRequestRegistry({ ownsRun: () => true })
  let resolveResult
  registry.register({
    requestId: 'decline-1', chatKey: 'chat-sdk', runId: 'run-sdk', kind: 'ask-question', senderId: 7,
    resolve: value => { resolveResult = value },
  })
  registry.respond({ requestId: 'decline-1', chatKey: 'chat-sdk', kind: 'ask-question', senderId: 7, value: declined })
  const declinedResult = createAskQuestionPermissionResult(
    { questions: [{ question: 'Q?', options: [{ label: 'A' }, { label: 'B' }] }] },
    resolveResult,
    { cancelledRequest: Symbol('cancelled'), userDeclined: declined },
  )
  assert.equal(declinedResult.behavior, 'deny')
  assert.ok(declinedResult.message)

  const allowed = await runSdkControlRoundTrip({
    toolName: 'Edit', toolInput: { file_path: 'D:/repo/a.txt' }, kind: 'permission', responseValue: true,
  })
  assert.equal(allowed.resolveCount, 1)
  assert.equal(allowed.sawResult, true)
  assert.equal(allowed.report?.controlResponse?.behavior, 'allow')
  assert.deepEqual(allowed.report?.controlResponse?.updatedInput, { file_path: 'D:/repo/a.txt' })

  const denied = await runSdkControlRoundTrip({
    toolName: 'Edit', toolInput: { file_path: 'D:/repo/a.txt' }, kind: 'permission', responseValue: false,
  })
  assert.equal(denied.resolveCount, 1)
  assert.equal(denied.sawResult, true)
  assert.equal(denied.report?.controlResponse?.behavior, 'deny')
  assert.equal(denied.report?.controlResponse?.message, 'denied')
})

test('mock SDK control_request: Claude auto mode host-approves MCP and Bash on third-party models without pending permission hang', async () => {
  const { normalizeClaudeRunMode, resolveClaudePermissionMode } = require('../packages/agent/electron/claude/runMode')
  const { query } = await import('@anthropic-ai/claude-agent-sdk')

  for (const [toolName, toolInput] of [
    ['mcp__mindcraft-orchestrator__orchestrate_list_sessions', {}],
    ['Bash', { command: 'ls -lt docs/' }],
  ]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-auto-sdk-'))
    const cliPath = path.join(dir, 'fake-claude-cli.cjs')
    const reportPath = path.join(dir, 'report.json')
    fs.writeFileSync(cliPath, FAKE_CLI_SOURCE, 'utf8')
    const registry = createClaudeInteractiveRequestRegistry({ ownsRun: () => true, requestTimeoutMs: 5000 })
    const sessionRun = { runMode: 'edit_automatically' }
    const permissionPolicy = 'ask'
    let interactivePromptRegistered = 0

    const q = query({
      prompt: (async function* () {
        yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'text', text: 'go' }] } }
      })(),
      options: {
        abortController: new AbortController(),
        cwd: dir,
        model: 'deepseek-flash',
        permissionMode: resolveClaudePermissionMode(sessionRun.runMode, { permissionPolicy }),
        settingSources: [],
        pathToClaudeCodeExecutable: process.execPath,
        spawnClaudeCodeProcess: ({ env }) => spawn(process.execPath, [cliPath], {
          cwd: dir,
          env: { ...env, FAKE_CLI_REPORT: reportPath, FAKE_TOOL_NAME: toolName, FAKE_TOOL_INPUT: JSON.stringify(toolInput) },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        }),
        canUseTool: async (_name, input) => {
          if (permissionPolicy === 'read_only') {
            return { behavior: 'deny', message: 'readonly' }
          }
          const activeRunMode = normalizeClaudeRunMode(sessionRun.runMode)
          if (activeRunMode === 'edit_automatically' || permissionPolicy === 'allow_all') {
            return { behavior: 'allow', updatedInput: input }
          }
          interactivePromptRegistered += 1
          registry.register({ requestId: 'should-not-happen', chatKey: 'c', runId: 'r', kind: 'permission', resolve: () => {} })
          return { behavior: 'deny', message: 'unexpected prompt' }
        },
        stderr: () => {},
      },
    })

    let sawResult = false
    for await (const msg of q) {
      if (msg.type === 'result' && Number(msg.num_turns || 0) > 0) { sawResult = true; break }
    }
    await new Promise(resolve => setTimeout(resolve, 250))
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'))
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}

    assert.equal(interactivePromptRegistered, 0, `${toolName} in auto mode must not stall on interactive permission prompt`)
    assert.equal(sawResult, true)
    assert.equal(report.controlResponse?.behavior, 'allow')
    assert.deepEqual(report.controlResponse?.updatedInput, toolInput)
  }
})
