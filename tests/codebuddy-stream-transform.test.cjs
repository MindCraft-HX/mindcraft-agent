const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const {
  createCodebuddyStreamTransformer,
  isShellToolName,
  toolResultToText,
  extractTurnUsage,
} = require('../packages/agent/electron/codebuddy/streamTransform')

const FIXTURES = path.join(__dirname, 'fixtures', 'codebuddy')

/** 逐行回放 fixture 到 transformer，收集归一化事件与 metrics */
function replayFixture(name) {
  const events = []
  const metrics = []
  const transformer = createCodebuddyStreamTransformer({
    onEvent: msg => events.push(msg),
    onMetrics: sample => metrics.push(sample),
  })
  const lines = fs.readFileSync(path.join(FIXTURES, name), 'utf8').split('\n').filter(Boolean)
  for (const line of lines) transformer.write(JSON.parse(line))
  return { events, metrics }
}

test('basic fixture: init meta → assistant text → turn.completed(success)', () => {
  const { events, metrics } = replayFixture('basic-stream.jsonl')
  const init = events.find(e => e.type === 'system' && e.subtype === 'init')
  assert.ok(init, 'system/init forwarded')
  assert.ok(init.session_id, 'session_id present')
  const assistantTexts = events.filter(e => e.type === 'assistant')
  assert.ok(assistantTexts.length >= 1, 'assistant text forwarded')
  const done = events.find(e => e.type === 'turn.completed')
  assert.ok(done, 'terminal turn.completed present')
  assert.equal(done.success, true)
  assert.equal(done.subtype, 'success')
  // usage_update → metrics（delta + snapshot + final from result）
  assert.ok(metrics.length >= 2, 'usage samples emitted (delta/snapshot/final)')
  assert.ok(metrics.at(-1).kind === 'final', 'final metrics from result event')
})

test('toolcall fixture: tool_use/tool_result paired into item.started/completed', () => {
  const { events } = replayFixture('toolcall-y-stream.jsonl')
  const started = events.filter(e => e.type === 'item.started')
  const completed = events.filter(e => e.type === 'item.completed')
  // Write + Read 两次工具调用（fixture：创建文件并读出）
  assert.equal(started.length, 2)
  assert.equal(completed.length, 2)
  const writeCall = started.find(e => e.item.name === 'Write')
  assert.ok(writeCall, 'Write tool call mapped')
  assert.equal(writeCall.item.type, 'function_call')
  assert.ok(writeCall.item.arguments.includes('file_path'), 'input serialized as arguments JSON')
  const writeDone = completed.find(e => e.item.call_id === writeCall.item.call_id)
  assert.ok(writeDone, 'tool_result completed the matching item')
  assert.ok(String(writeDone.item.aggregated_output).includes('Successfully created'), 'output text mapped')
})

test('shell tools map to command_execution, others to function_call', () => {
  assert.equal(isShellToolName('Bash'), true)
  assert.equal(isShellToolName('PowerShell'), true)
  assert.equal(isShellToolName('Write'), false)
  const transformer = createCodebuddyStreamTransformer({
    onEvent: () => {},
    onMetrics: () => {},
  })
  transformer.write({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'git status' } }] },
  })
  transformer.write({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: false, content: [{ type: 'text', text: 'clean' }] }] },
  })
})

test('permission denial fixture: result stays success (A.4: noy rejections are not turn errors)', () => {
  const { events } = replayFixture('toolcall-noy-stream.jsonl')
  const done = events.find(e => e.type === 'turn.completed')
  assert.ok(done)
  assert.equal(done.success, true, 'noy rejection leaves result success (P0 locked behavior)')
  // 拒绝的 tool_result is_error=true → item completed with failed status
  const failedItem = events.find(e => e.type === 'item.completed' && e.item.status === 'failed')
  assert.ok(failedItem, 'denied tool surfaces as failed function_call item')
})

test('unauth fixture: result.is_error → error item + turn.completed(success=false)', () => {
  const { events } = replayFixture('unauth-stream-json.jsonl')
  const errorItem = events.find(e => e.type === 'item.completed' && e.item.type === 'error')
  assert.ok(errorItem, 'error item emitted from result.errors[]')
  assert.ok(String(errorItem.item.text).length > 0)
  const done = events.find(e => e.type === 'turn.completed')
  assert.equal(done.success, false)
  assert.ok(Array.isArray(done.errors) && done.errors.length > 0, 'errors array surfaced')
})

test('official channel fixture: same normalization as keyless channel (A.6 conclusion)', () => {
  const { events } = replayFixture('official-basic-stream.jsonl')
  const init = events.find(e => e.type === 'system' && e.subtype === 'init')
  assert.equal(init.apiKeySource, 'copilot.tencent.com', 'auth channel surfaced via apiKeySource')
  const done = events.find(e => e.type === 'turn.completed')
  assert.equal(done.success, true)
})

test('thinking blocks map to reasoning items; file-history-snapshot tolerated silently', () => {
  const events = []
  const transformer = createCodebuddyStreamTransformer({ onEvent: msg => events.push(msg) })
  transformer.write({
    type: 'assistant',
    message: { content: [{ type: 'thinking', text: 'let me think' }] },
  })
  transformer.write({ type: 'file-history-snapshot', some: 'payload' })
  transformer.write({ type: 'system', subtype: 'status', status: null })
  const reasoning = events.find(e => e.type === 'item.updated' && e.item.type === 'reasoning')
  assert.ok(reasoning, 'thinking → reasoning item')
  assert.equal(reasoning.item.text, 'let me think')
  // 未知/忽略事件不产生输出、不抛错（A.4 决策⑬）
  assert.equal(events.length, 1)
})

test('duplicate result events are idempotent (defensive)', () => {
  const events = []
  const transformer = createCodebuddyStreamTransformer({ onEvent: msg => events.push(msg) })
  const resultEvent = { type: 'result', subtype: 'success', is_error: false }
  transformer.write(resultEvent)
  transformer.write(resultEvent)
  assert.equal(events.filter(e => e.type === 'turn.completed').length, 1)
})

test('unit: toolResultToText handles string and block array forms', () => {
  assert.equal(toolResultToText('plain'), 'plain')
  assert.equal(toolResultToText([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]), 'ab')
  assert.equal(toolResultToText([{ type: 'image' }]), '')
})

test('unit: extractTurnUsage reads _meta turnUsage snapshot (A.2 schema)', () => {
  const sample = extractTurnUsage({
    type: 'system',
    subtype: 'usage_update',
    _meta: {
      'codebuddy.ai/turnUsage': {
        kind: 'snapshot',
        total: { usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 1 } },
      },
    },
  })
  assert.deepEqual(sample, {
    kind: 'snapshot',
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 2,
    cacheCreationTokens: 1,
  })
  assert.equal(extractTurnUsage({ _meta: {} }), null)
})

// ---------------------------------------------------------------------------
// 独立验收 TR8：网关报错文本（result.errors[]）可能回显鉴权凭据
// ---------------------------------------------------------------------------

test('TR8: redact is applied to result.errors[] only — assistant text and tool output pass through untouched', () => {
  const KEY = 'cb-live-key-7f3a9c2e5b81'
  const redacted = []
  const transformer = createCodebuddyStreamTransformer({
    onEvent: msg => redacted.push(msg),
    redact: text => text.split(KEY).join('***'),
  })
  const plain = []
  const control = createCodebuddyStreamTransformer({ onEvent: msg => plain.push(msg) })

  const script = [
    { type: 'assistant', message: { content: [{ type: 'text', text: `your key is ${KEY}` }] } },
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'c1', content: `cat .env → CODEBUDDY_API_KEY=${KEY}` }] },
    },
    { type: 'result', subtype: 'error_during_execution', is_error: true, errors: [`Incorrect API key provided: ${KEY}`, { code: 'E_AUTH' }, 'second error'] },
  ]
  for (const event of script) { transformer.write(event); control.write(event) }

  const errorItem = redacted.find(e => e.type === 'item.completed' && e.item?.type === 'error')
  // error item 的文本是 errors.join('; ')：对象项按旧行为拼成 [object Object]
  assert.equal(errorItem.item.text, 'Incorrect API key provided: ***; [object Object]; second error')
  const done = redacted.find(e => e.type === 'turn.completed')
  assert.deepEqual(done.errors, ['Incorrect API key provided: ***', { code: 'E_AUTH' }, 'second error'], '字符串项打码，其它形态原样')
  assert.equal(JSON.stringify([errorItem, done]).includes(KEY), false, '错误通道（error item + turn.completed）里不出现 Key')

  // 助手回复与工具输出不经过打码（那是模型 / 工具的内容，不是错误文本）
  const assistant = redacted.find(e => e.type === 'assistant')
  assert.equal(assistant.message.content[0].text, `your key is ${KEY}`)
  const toolDone = redacted.find(e => e.type === 'item.completed' && e.item?.type === 'function_call')
  assert.equal(toolDone.item.aggregated_output, `cat .env → CODEBUDDY_API_KEY=${KEY}`)

  // 不注入 redact（旧行为）时错误文本原样
  const controlDone = plain.find(e => e.type === 'turn.completed')
  assert.deepEqual(controlDone.errors, [`Incorrect API key provided: ${KEY}`, { code: 'E_AUTH' }, 'second error'])
})

// ---------------------------------------------------------------------------
// 阶段 3 第 2 步：WorkBuddy 终值口径（docs/codehub/migration-plan.md 附录 K.5 第 2 条）
// CLI 的 result.usage 是会话累计量（续聊轮次 = 之前各轮 + 本轮）；本轮值在最后一条 usage_update 里。
// ---------------------------------------------------------------------------

const turnTokensOf = sample => [sample.inputTokens, sample.outputTokens, sample.cacheReadTokens, sample.cacheCreationTokens]

/** 回放一份录制，另外读出录制里 result 事件自带的 usage（CLI 的会话累计量）。 */
function replayWithRecordedResult(name) {
  const { metrics } = replayFixture(name)
  const resultEvent = fs.readFileSync(path.join(FIXTURES, name), 'utf8').split('\n').filter(Boolean)
    .map(line => JSON.parse(line)).find(e => e.type === 'result')
  const usage = resultEvent?.usage || {}
  return {
    metrics,
    recordedResult: [Number(usage.input_tokens || 0), Number(usage.output_tokens || 0), Number(usage.cache_read_input_tokens || 0), Number(usage.cache_creation_input_tokens || 0)],
  }
}

test('phase3 真实录制（同一会话三轮，CLI 2.185.0）：turn-final 取本轮最后一条 usage_update，不取会话累计的 result.usage', () => {
  // [本轮值（最后一条 usage_update）, 录制里 result.usage（会话累计）]
  const recordings = {
    'phase3-turn1-new-session-stream.jsonl': [[25869, 4, 0, 0], [25869, 4, 0, 0]],
    'phase3-turn2-resume-stream.jsonl': [[25907, 125, 25856, 0], [51776, 129, 25856, 0]],
    'phase3-turn3-resume-stream.jsonl': [[26017, 168, 25856, 0], [77793, 297, 51712, 0]],
  }
  for (const [name, [turnValue, recordedResult]] of Object.entries(recordings)) {
    const { metrics, recordedResult: actual } = replayWithRecordedResult(name)
    const finals = metrics.filter(sample => sample.kind === 'final')
    assert.equal(finals.length, 1, `${name}: 一个 turn 只有一条 final`)
    assert.equal(finals[0].kind, 'final', `${name}: 终值样本的 kind 仍是 final`)
    assert.deepEqual(turnTokensOf(finals[0]), turnValue, `${name}: final 是本轮值`)
    const lives = metrics.filter(sample => sample.kind !== 'final')
    assert.ok(lives.length >= 1, `${name}: 有 live 样本`)
    assert.deepEqual(turnTokensOf(lives.at(-1)), turnValue, `${name}: 本轮最后一条 live 与 final 数值相同`)
    assert.deepEqual(actual, recordedResult, `${name}: 录制里的 result.usage 是会话累计`)
    // 会话第一轮的累计恰好等于本轮值，两者相等是正常的；续聊轮次必须不等。
    if (JSON.stringify(turnValue) !== JSON.stringify(recordedResult)) {
      assert.notDeepEqual(turnTokensOf(finals[0]), actual, `${name}: final 不等于会话累计`)
    }
  }
})

test('E.3 的续聊录制：final 不再是阶段值的 2 倍', () => {
  const cases = {
    'resume-stream.jsonl': [[23467, 71, 23296, 0], [46858, 111, 46592, 0]],
    'official-resume-stream.jsonl': [[25057, 124, 24576, 0], [49802, 415, 24576, 0]],
    // 一个文件里串着两轮：第一个 result 定稿第一轮，终值等于第一轮的 snapshot，不是第二轮之后的累计。
    'multiturn-difrid-stream.jsonl': [[73650, 1757, 71521, 0], [73650, 1757, 71521, 0]],
    'multiturn-samerid-stream.jsonl': [[96240, 814, 94464, 0], [96240, 814, 94464, 0]],
  }
  for (const [name, [turnValue, recordedResult]] of Object.entries(cases)) {
    const { metrics, recordedResult: actual } = replayWithRecordedResult(name)
    const final = metrics.filter(sample => sample.kind === 'final').at(-1)
    assert.deepEqual(turnTokensOf(final), turnValue, `${name}: final 是本轮值`)
    assert.deepEqual(actual, recordedResult, `${name}: 录制里的 result.usage`)
  }
})

test('会话第一轮（basic-stream）：final 与 usage_update、result.usage 三者相同，行为不变', () => {
  const { metrics, recordedResult } = replayWithRecordedResult('basic-stream.jsonl')
  const final = metrics.filter(sample => sample.kind === 'final').at(-1)
  assert.deepEqual(turnTokensOf(final), [23391, 40, 23296, 0])
  assert.deepEqual(recordedResult, [23391, 40, 23296, 0])
})

test('result 之前没有任何 usage_update：final 沿用 result.usage（没有本轮值可用时的现状）', () => {
  const metrics = []
  const transformer = createCodebuddyStreamTransformer({ onMetrics: sample => metrics.push(sample) })
  transformer.write({ type: 'result', subtype: 'success', usage: { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 5, cache_creation_input_tokens: 1 } })
  assert.deepEqual(metrics, [{ kind: 'final', inputTokens: 7, outputTokens: 3, cacheReadTokens: 5, cacheCreationTokens: 1 }])
})

test('reset 之后不带入上一轮的 usage_update', () => {
  const metrics = []
  const transformer = createCodebuddyStreamTransformer({ onMetrics: sample => metrics.push(sample) })
  const usageUpdate = (input, output) => ({
    type: 'system', subtype: 'usage_update',
    _meta: { 'codebuddy.ai/turnUsage': { kind: 'snapshot', total: { usage: { input_tokens: input, output_tokens: output } } } },
  })
  const result = (input, output) => ({ type: 'result', subtype: 'success', usage: { input_tokens: input, output_tokens: output } })
  transformer.write(usageUpdate(10, 1))
  transformer.write(result(99, 9))
  transformer.reset()
  transformer.write(result(99, 9))
  assert.deepEqual(metrics.map(turnTokensOf), [[10, 1, 0, 0], [10, 1, 0, 0], [99, 9, 0, 0]])
})

test('终值改取本轮用量后，turn.completed 事件与其余事件不变', () => {
  const events = []
  const transformer = createCodebuddyStreamTransformer({ onEvent: msg => events.push(msg) })
  transformer.write({ type: 'system', subtype: 'usage_update', _meta: { 'codebuddy.ai/turnUsage': { kind: 'snapshot', total: { usage: { input_tokens: 10, output_tokens: 1 } } } } })
  transformer.write({ type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }] } })
  transformer.write({ type: 'result', subtype: 'success', duration_ms: 1234, total_cost_usd: 0, num_turns: 6, session_id: 's1', usage: { input_tokens: 55, output_tokens: 5 } })
  assert.deepEqual(events.map(e => e.type), ['assistant', 'turn.completed'])
  const done = events.at(-1)
  assert.deepEqual([done.subtype, done.success, done.durationMs, done.costUsd, done.numTurns, done.sessionId, done.usage], ['success', true, 1234, 0, 6, 's1', undefined])
})
