'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const multiturn = require('../tests/fixtures/antigravity/multiturn.json')
const tools = require('../tests/fixtures/antigravity/tools-permissions.json')
const modes = require('../tests/fixtures/antigravity/modes-models.json')
const replay = require('../tests/fixtures/antigravity/load-list.json')
const {
  createAcpSessionTransformer,
  permissionRequestToEvent,
} = require('../packages/agent/electron/antigravity/acpSessionTransform')

function collector(replaySeen) {
  const events = []
  const metrics = []
  const transformer = createAcpSessionTransformer({ onEvent: event => events.push(event), onMetrics: (sample, meta) => metrics.push({ sample, ...meta }), ...(replaySeen ? { replaySeen } : {}) })
  return { events, metrics, transformer }
}

test('transform: real multiturn recording maps text/thought/capabilities and exact usage', () => {
  const { events, metrics, transformer } = collector()
  const sessionId = multiturn.sessionId
  for (const turn of multiturn.turns) {
    for (const update of turn.updates) transformer.write({ sessionId, update, phase: 'live' })
    transformer.complete(turn.response.result, { sessionId })
  }
  const kinds = new Set(multiturn.turns.flatMap(turn => turn.updates.map(update => update.kind)))
  assert.ok(kinds.has('available_commands_update'))
  assert.ok(kinds.has('usage_update'))
  assert.ok(kinds.has('session_info_update'))
  assert.ok(kinds.has('agent_message_chunk'))
  assert.ok(kinds.has('agent_thought_chunk'))
  assert.ok(events.some(event => event.type === 'system' && event.subtype === 'capabilities'))
  assert.ok(events.some(event => event.type === 'item.updated' && event.item.type === 'reasoning'))
  const text = events.filter(event => event.type === 'assistant').flatMap(event => event.message.content).map(block => block.text).join('')
  assert.ok(text.includes('8731'))
  assert.equal(events.filter(event => event.type === 'turn.completed').length, 3)
  assert.ok(events.every(event => event._historyReplay === false && event._eventPhase === 'live'))
  const final = metrics.find(metric => metric.source === 'prompt_result' && metric.sample.inputTokens === 3884)
  assert.equal(final.sample.cacheReadTokens, 9649)
  assert.equal(final.sample.calculatedTotalTokens, 13667)
  assert.equal(final.sample.totalMatches, true)
  assert.ok(metrics.some(metric => metric.sample.contextSize === 1048576))
})

test('transform: real read/edit/execute cards correlate by toolCallId and retain diff/output', () => {
  const { events, transformer } = collector()
  for (const result of Object.values(tools.results)) {
    for (const event of result.updates) transformer.write(event)
  }
  const items = events.filter(event => event.type.startsWith('item.')).map(event => event.item)
  const read = items.find(item => item.name === 'read_file' && item.status === 'completed')
  assert.equal(read.type, 'read', 'ACP kind=read must reach the provider read-card handler')
  assert.equal(read.rawInput.Path, 'D:\\workspace\\note.txt')
  assert.ok(read.aggregated_output.includes('first line: antigravity tool demo'))
  const write = items.find(item => item.name === 'write_file' && item.status === 'completed')
  assert.equal(write.type, 'file_change')
  assert.equal(write.call_id, 'call_15951311841951981162')
  assert.equal(write._fileChanges[0].newText, 'hello from antigravity\n')
  const command = items.find(item => item.name === 'run_command' && item.status === 'failed')
  assert.equal(command.type, 'command_execution')
  assert.equal(command.command, 'Get-ChildItem -Name')
  assert.ok(command.aggregated_output.includes('denied'))

  const permission = tools.results.writeFileAllow.permissionRequests[0]
  const card = permissionRequestToEvent({ id: permission.id, ...permission.params })
  assert.deepEqual(card.options.map(option => option.optionId), ['allow', 'deny'])
  assert.equal(card.options.some(option => option.kind === 'allow_always'), false)
})

test('transform: mode/config/unknown variants are forwarded without inventing effort values', () => {
  const { events, transformer } = collector()
  for (const call of modes.calls) {
    for (const update of call.updatesAfter || []) transformer.write({ sessionId: call.params.sessionId, update, phase: 'live' })
  }
  transformer.write({ sessionId: 's', update: { sessionUpdate: 'future_extension', value: 1 }, phase: 'live' })
  assert.ok(events.some(event => event.subtype === 'mode'))
  const config = events.find(event => event.subtype === 'config_options')
  const thought = config.configOptions.find(option => option.id === 'thought_level')
  assert.deepEqual(thought.options.map(option => option.value), ['low', 'high'])
  assert.ok(events.some(event => event.subtype === 'acp_update' && event.update.sessionUpdate === 'future_extension'))
})

test('transform: load replay is marked and deduplicated; identical live deltas are not deduplicated', () => {
  const { events, metrics, transformer } = collector()
  const load = replay.calls.find(call => call.method === 'session/load' && call.updatesAfter.length)
  const writeAll = () => {
    transformer.beginReplay()
    for (const update of load.updatesAfter) transformer.write({ sessionId: replay.a1SessionId, update, replay: true, phase: 'replay' })
  }
  writeAll()
  const count = events.length
  assert.ok(count > 0)
  writeAll()
  assert.equal(events.length, count)
  assert.ok(events.every(event => event._historyReplay === true && event._eventPhase === 'replay'))
  assert.equal(metrics.length, 0, 'historical usage never overwrites current-turn metrics')
  transformer.write({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'same' }, messageId: 'step-live' }, phase: 'live' })
  transformer.write({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'same' }, messageId: 'step-live' }, phase: 'live' })
  assert.equal(events.length, count + 2)
})

test('transform: repeated text within one history batch survives, repeated load across runs dedupes', () => {
  const replaySeen = new Set()
  const first = collector(replaySeen)
  const second = collector(replaySeen)
  const update = { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'same question' } }
  for (const current of [first, second]) {
    current.transformer.beginReplay()
    current.transformer.write({ sessionId: 'same-session', update, replay: true })
    current.transformer.write({ sessionId: 'same-session', update, replay: true })
  }
  assert.equal(first.events.length, 2, 'two real occurrences in history are both rendered')
  assert.equal(second.events.length, 0, 'the identical replay batch is not appended again on the next run')
})

test('transform: call_mcp_tool with ACP kind=execute maps to mcp_tool_call instead of shell Ran card and survives partial updates', () => {
  const { events, transformer } = collector()
  const sessionId = 'agy-mcp-live'
  transformer.write({
    sessionId,
    phase: 'live',
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_mcp_1',
      name: 'call_mcp_tool',
      kind: 'execute',
      status: 'in_progress',
      title: 'MCP Tool orchestrate_send',
      rawInput: {
        ServerName: 'mindcraft-orchestrator',
        ToolName: 'orchestrate_send',
        Arguments: {
          session: '调研-区分无效等待与假死',
          provider: 'antigravity',
          create: true,
          prompt: '排查空闲超时',
        },
      },
    },
  })
  transformer.write({
    sessionId,
    phase: 'live',
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_mcp_1',
      kind: 'execute',
      title: 'Ran',
      status: 'completed',
      rawInput: {},
      rawOutput: '{"sent":true,"created":true,"provider":"antigravity","target":{"title":"调研-区分无效等待与假死","chatKeyTail":"a7hwlm17"}}',
    },
  })

  const started = events.find(e => e.type === 'item.started').item
  const completed = events.find(e => e.type === 'item.completed').item
  for (const item of [started, completed]) {
    assert.equal(item.type, 'mcp_tool_call')
    assert.notEqual(item.type, 'command_execution')
    assert.equal(item.server, 'mindcraft-orchestrator')
    assert.equal(item.tool, 'orchestrate_send')
    assert.deepEqual(item.arguments, {
      session: '调研-区分无效等待与假死',
      provider: 'antigravity',
      create: true,
      prompt: '排查空闲超时',
    })
  }
  assert.ok(completed.aggregated_output.includes('"sent":true'))
})

test('transform: run_command preserves PascalCase CommandLine and initial title command across tool_call_update("Ran")', () => {
  const { events, transformer } = collector()
  const sessionId = 'agy-cmd-live'

  // Case 1: PascalCase CommandLine on tool_call, followed by empty rawInput and title="Ran" on completion
  transformer.write({
    sessionId,
    phase: 'live',
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'cmd_1',
      name: 'run_command',
      kind: 'execute',
      status: 'in_progress',
      title: 'node --test tests/antigravity-transform.test.cjs',
      rawInput: {
        CommandLine: 'node --test tests/antigravity-transform.test.cjs',
        WaitMsBeforeAsync: 5000,
        toolSummary: 'Run transform tests',
      },
    },
  })
  transformer.write({
    sessionId,
    phase: 'live',
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'cmd_1',
      kind: 'execute',
      title: 'Ran',
      status: 'completed',
      rawInput: {},
      rawOutput: 'pass 1',
    },
  })

  // Case 2: Streaming start with command only in title (no rawInput yet), followed by title="Ran"
  transformer.write({
    sessionId,
    phase: 'live',
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'cmd_2',
      kind: 'execute',
      status: 'in_progress',
      title: 'git status --short',
    },
  })
  transformer.write({
    sessionId,
    phase: 'live',
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'cmd_2',
      kind: 'execute',
      title: 'Ran',
      status: 'completed',
      rawOutput: 'M README.md',
    },
  })

  const completed1 = events.find(e => e.type === 'item.completed' && e.item.call_id === 'cmd_1').item
  assert.equal(completed1.type, 'command_execution')
  assert.equal(completed1.command, 'node --test tests/antigravity-transform.test.cjs')
  assert.equal(completed1.toolSummary, 'Run transform tests')
  assert.equal(completed1.aggregated_output, 'pass 1')

  const completed2 = events.find(e => e.type === 'item.completed' && e.item.call_id === 'cmd_2').item
  assert.equal(completed2.type, 'command_execution')
  assert.equal(completed2.command, 'git status --short')
  assert.equal(completed2.aggregated_output, 'M README.md')
})

test('transform: non-shell and non-file AGY tools keep function_call classification and arguments across partial updates', () => {
  const { events, transformer } = collector()
  const sessionId = 'agy-native-tools'
  transformer.write({
    sessionId,
    phase: 'live',
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'sub_1',
      name: 'invoke_subagent',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { TypeName: 'research', Role: 'Codebase Researcher', Prompt: 'Inspect tool cards' },
    },
  })
  transformer.write({
    sessionId,
    phase: 'live',
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'sub_1',
      title: 'Ran',
      status: 'completed',
      rawInput: {},
      rawOutput: 'conversationId: sub-conv-1',
    },
  })
  transformer.write({
    sessionId,
    phase: 'live',
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'web_1',
      name: 'search_web',
      kind: 'read',
      status: 'completed',
      rawInput: { query: 'ACP tool_call_update spec' },
      rawOutput: 'ACP specification summary',
    },
  })

  const subCompleted = events.find(e => e.type === 'item.completed' && e.item.call_id === 'sub_1').item
  assert.equal(subCompleted.type, 'function_call')
  assert.deepEqual(JSON.parse(subCompleted.arguments), {
    TypeName: 'research',
    Role: 'Codebase Researcher',
    Prompt: 'Inspect tool cards',
  })

  const webCompleted = events.find(e => e.type === 'item.completed' && e.item.call_id === 'web_1').item
  assert.equal(webCompleted.type, 'function_call', 'search_web must not be hijacked into read_file card')
  assert.deepEqual(JSON.parse(webCompleted.arguments), { query: 'ACP tool_call_update spec' })
})

test('transform: ACP plan sessionUpdate maps to acp_plan function_call and completes when all entries finish', () => {
  const { events, transformer } = collector()
  const sessionId = 'agy-acp-plan'
  transformer.write({
    sessionId,
    phase: 'live',
    update: {
      sessionUpdate: 'plan',
      entries: [
        { content: 'Audit providers', status: 'completed', priority: 'high' },
        { content: 'Wire sticky TaskPanel', status: 'in_progress', priority: 'medium' },
      ],
    },
  })
  transformer.write({
    sessionId,
    phase: 'live',
    update: {
      sessionUpdate: 'plan',
      entries: [
        { content: 'Audit providers', status: 'completed', priority: 'high' },
        { content: 'Wire sticky TaskPanel', status: 'skipped', priority: 'medium' },
      ],
    },
  })

  assert.equal(events.length, 2)
  assert.equal(events[0].type, 'item.started')
  assert.equal(events[0].item.name, 'acp_plan')
  assert.equal(events[1].type, 'item.completed')
  assert.deepEqual(JSON.parse(events[1].item.arguments).entries.map(e => e.status), ['completed', 'skipped'])
})

test('transform: multi-chunk agent_thought_chunk accumulates full text without overwrite and settles immediately on tool_call/text/turn end', () => {
  const { events, transformer } = collector()
  const sessionId = 'agy-thought-stream'

  // Step 1: 3 incremental thought chunks sharing messageId="step-199", followed by tool_call
  transformer.write({
    sessionId,
    phase: 'live',
    update: { sessionUpdate: 'agent_thought_chunk', messageId: 'step-199', content: { type: 'text', text: 'First paragraph.\n\n' } },
  })
  transformer.write({
    sessionId,
    phase: 'live',
    update: { sessionUpdate: 'agent_thought_chunk', messageId: 'step-199', content: { type: 'text', text: 'Second paragraph.\n\n' } },
  })
  transformer.write({
    sessionId,
    phase: 'live',
    update: { sessionUpdate: 'agent_thought_chunk', messageId: 'step-199', content: { type: 'text', text: 'Third paragraph.' } },
  })
  // usage_update during/after thought must NOT prematurely close the thought
  transformer.write({
    sessionId,
    phase: 'live',
    update: { sessionUpdate: 'usage_update', used: 1200, size: 1048576 },
  })
  assert.equal(events.filter(e => e.type === 'item.completed' && e.item?.type === 'reasoning').length, 0)

  // Transitioning into tool_call must immediately emit item.completed for thought:step-199 BEFORE item.started
  transformer.write({
    sessionId,
    phase: 'live',
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'cmd-after-thought',
      name: 'run_command',
      kind: 'execute',
      status: 'completed',
      rawInput: { CommandLine: 'git status' },
      rawOutput: 'clean',
    },
  })

  const step199DoneIdx = events.findIndex(e => e.type === 'item.completed' && e.item?.id === 'thought:step-199')
  const cmdIdx = events.findIndex(e => e.item?.call_id === 'cmd-after-thought')
  assert.ok(step199DoneIdx >= 0 && step199DoneIdx < cmdIdx, 'thought card settles to completed before tool card starts')
  assert.equal(
    events[step199DoneIdx].item.text,
    'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.',
    'all thought chunks are accumulated without overwriting earlier paragraphs',
  )

  // Step 2 & Step 3: unnamed thought chunks separated by assistant message get distinct segment ids and complete cleanly
  transformer.write({
    sessionId,
    phase: 'live',
    update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Unnamed A1. ' } },
  })
  transformer.write({
    sessionId,
    phase: 'live',
    update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Unnamed A2.' } },
  })
  transformer.write({
    sessionId,
    phase: 'live',
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Answer part 1' } },
  })
  transformer.write({
    sessionId,
    phase: 'live',
    update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Unnamed B1.' } },
  })
  transformer.complete({ stopReason: 'end_turn' }, { sessionId })

  const completedThoughts = events.filter(e => e.type === 'item.completed' && e.item?.type === 'reasoning').map(e => e.item)
  assert.equal(completedThoughts.length, 3)
  assert.equal(completedThoughts[1].id, 'thought:current-1')
  assert.equal(completedThoughts[1].text, 'Unnamed A1. Unnamed A2.')
  assert.equal(completedThoughts[2].id, 'thought:current-2')
  assert.equal(completedThoughts[2].text, 'Unnamed B1.')
})
