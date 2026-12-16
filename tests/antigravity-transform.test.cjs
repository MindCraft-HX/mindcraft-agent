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
