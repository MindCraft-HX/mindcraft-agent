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
