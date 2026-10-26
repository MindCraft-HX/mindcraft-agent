const test = require('node:test')
const assert = require('node:assert/strict')

const {
  canStreamInputToClaudeRun,
  deleteClaudeRunIfOwned,
  ownsClaudeRun,
  resolveClaudeRunRouting,
} = require('../packages/agent/electron/claude/runOwnership')

test('stale Claude cleanup cannot delete a replacement run', () => {
  const sessions = new Map([['chat-1', { runId: 'run-new' }]])

  assert.equal(ownsClaudeRun(sessions, 'chat-1', 'run-old'), false)
  assert.equal(deleteClaudeRunIfOwned(sessions, 'chat-1', 'run-old'), false)
  assert.deepEqual(sessions.get('chat-1'), { runId: 'run-new' })
})

test('current Claude run can release only its own session entry', () => {
  const sessions = new Map([['chat-1', { runId: 'run-current' }]])

  assert.equal(ownsClaudeRun(sessions, 'chat-1', 'run-current'), true)
  assert.equal(deleteClaudeRunIfOwned(sessions, 'chat-1', 'run-current'), true)
  assert.equal(sessions.has('chat-1'), false)
})

test('streamInput is limited to a Query whose main turn has not produced result', () => {
  assert.equal(canStreamInputToClaudeRun({ query: {}, abortRequested: false, resultReceived: false }), true)
  assert.equal(canStreamInputToClaudeRun({ query: {}, abortRequested: false, resultReceived: true }), false)
  assert.equal(canStreamInputToClaudeRun({ query: {}, abortRequested: true, resultReceived: false }), false)
  assert.equal(canStreamInputToClaudeRun({ query: {}, abortRequested: false, resultReceived: false, controlStreamBroken: true }), false)
  assert.equal(canStreamInputToClaudeRun({ query: null, abortRequested: false, resultReceived: false }), false)
  // 回归：SDK 已见过任意 result（含 app 过滤不下发的零轮后台清理 result）后，
  // SDK 的 firstResultReceived 已置真，streamInput 会在写入后立即 endInput() 关
  // stdin，权限问答通道随之断裂 —— 必须禁止。
  assert.equal(canStreamInputToClaudeRun({ query: {}, abortRequested: false, resultReceived: false, sawAnySdkResult: true }), false)
  assert.equal(canStreamInputToClaudeRun({ query: {}, abortRequested: false, resultReceived: false, sawAnySdkResult: false }), true)
})

test('resolveClaudeRunRouting: no session means create a fresh query', () => {
  assert.deepEqual(resolveClaudeRunRouting(null), { action: 'create' })
  assert.deepEqual(resolveClaudeRunRouting(undefined), { action: 'create' })
})

test('resolveClaudeRunRouting: aborting or query-less runs reject the input', () => {
  assert.deepEqual(
    resolveClaudeRunRouting({ query: {}, abortRequested: true }),
    { action: 'reject' },
  )
  assert.deepEqual(
    resolveClaudeRunRouting({ query: null, abortRequested: false }),
    { action: 'reject' },
  )
})

test('resolveClaudeRunRouting: clean in-flight run keeps streaming input', () => {
  assert.deepEqual(
    resolveClaudeRunRouting({ query: {}, abortRequested: false, resultReceived: false, model: 'm', baseURL: 'u', apiKey: 'k' }, { model: 'm', baseURL: 'u', apiKey: 'k' }),
    { action: 'stream-input' },
  )
  // undefined 与 '' 的运行时配置视为相同（同一次会话内的字段缺省形态）。
  assert.deepEqual(
    resolveClaudeRunRouting({ query: {}, model: undefined, baseURL: undefined, apiKey: undefined }, { model: '', baseURL: '', apiKey: '' }),
    { action: 'stream-input' },
  )
})

test('resolveClaudeRunRouting: finished main turn or broken control stream forces replace', () => {
  // 主 turn result 到达时 claudeAgent 会对同一条消息同时置 resultReceived 与
  // sawAnySdkResult —— 夹具按该不变量构造。
  assert.deepEqual(
    resolveClaudeRunRouting({ query: {}, abortRequested: false, resultReceived: true, sawAnySdkResult: true }),
    { action: 'replace', runtimeChanged: false, mainTurnFinished: true, controlStreamBroken: false, sdkSawAnyResult: true },
  )
  // controlStreamBroken 检测自 error tool_result 消息，无需任何 result 先行出现。
  assert.deepEqual(
    resolveClaudeRunRouting({ query: {}, abortRequested: false, resultReceived: false, controlStreamBroken: true }),
    { action: 'replace', runtimeChanged: false, mainTurnFinished: false, controlStreamBroken: true, sdkSawAnyResult: false },
  )
})

test('resolveClaudeRunRouting: sawAnySdkResult alone forces replace so the message is never dropped', () => {
  // 核心回归：主 turn 未结束（resultReceived=false）、权限流也未检出断裂，但 SDK
  // 已过滤掉一个零轮后台清理 result —— 若允许 streamInput，SDK 会在写入后立即
  // endInput() 关 stdin，权限弹窗永久失效。必须走 replace（新建查询 resume 同一
  // cliSessionId），消息本身不得被 reject 丢弃。
  assert.deepEqual(
    resolveClaudeRunRouting({ query: {}, abortRequested: false, resultReceived: false, sawAnySdkResult: true }),
    { action: 'replace', runtimeChanged: false, mainTurnFinished: false, controlStreamBroken: false, sdkSawAnyResult: true },
  )
})

test('resolveClaudeRunRouting: runtime config change forces replace with the flag set', () => {
  const base = { query: {}, abortRequested: false, resultReceived: false, model: 'm1', baseURL: 'u1', apiKey: 'k1' }
  assert.deepEqual(
    resolveClaudeRunRouting(base, { model: 'm2', baseURL: 'u1', apiKey: 'k1' }),
    { action: 'replace', runtimeChanged: true, mainTurnFinished: false, controlStreamBroken: false, sdkSawAnyResult: false },
  )
  assert.deepEqual(
    resolveClaudeRunRouting(base, { model: 'm1', baseURL: 'u2', apiKey: 'k1' }),
    { action: 'replace', runtimeChanged: true, mainTurnFinished: false, controlStreamBroken: false, sdkSawAnyResult: false },
  )
  assert.deepEqual(
    resolveClaudeRunRouting(base, { model: 'm1', baseURL: 'u1', apiKey: 'k2' }),
    { action: 'replace', runtimeChanged: true, mainTurnFinished: false, controlStreamBroken: false, sdkSawAnyResult: false },
  )
})

test('resolveClaudeRunRouting: combined replace flags are all reported', () => {
  assert.deepEqual(
    resolveClaudeRunRouting(
      { query: {}, abortRequested: false, resultReceived: false, controlStreamBroken: true, sawAnySdkResult: true, model: 'm1' },
      { model: 'm2' },
    ),
    { action: 'replace', runtimeChanged: true, mainTurnFinished: false, controlStreamBroken: true, sdkSawAnyResult: true },
  )
})
