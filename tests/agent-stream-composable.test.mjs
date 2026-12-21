import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createAgentStreamComposable } from '../packages/agent/src/components/agentCommon/composables/createAgentStreamComposable.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function createHarness(overrides = {}) {
  const tab = { id: 1, sessionId: 'chat-1', messages: [], thinking: false }
  const tabs = { value: [tab] }
  const projects = { value: [] }
  const calls = { stream: 0, done: null, system: 0, saves: 0 }
  const stream = createAgentStreamComposable({
    tabs,
    projects,
    scrollBottom() {},
    saveHistory() { calls.saves += 1 },
    nextMsgId: (() => { let id = 0; return () => ++id })(),
    isWriteTool: () => false,
    isEditTool: () => false,
    isBashTool: () => false,
    isReadTool: () => false,
    inferToolFailureFromText: () => false,
    createToolMessage: value => ({ role: 'tool', ...value }),
    trimMessages() {},
    runtime: {
      markStreamActivity() { calls.stream += 1 },
      markTerminalSeen() {},
      markAbortRequested() {},
      markTerminalErrorSeen() {},
      markDone(_tab, payload) { calls.done = payload },
    },
    itemHandlers: {},
    getActivityLabel: () => 'Tool',
    handleSystemMessage({ tab: current, msg }) {
      if (msg.subtype !== 'custom') return false
      current.custom = msg.value
      calls.system += 1
      return true
    },
    resolveDoneBinding({ cliSessionId, filePath }) {
      return { cliSessionId: cliSessionId || 'fallback-cli', filePath: filePath || 'fallback-path' }
    },
    saveDelay: 60000,
    ...overrides,
  })
  return { tab, stream, calls }
}

test('generic stream kernel handles common assistant flow and provider extensions', () => {
  const { tab, stream, calls } = createHarness()
  stream.onAgentMessage({
    sessionId: 'chat-1',
    msg: { type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }] } },
  })
  stream.onAgentMessage({ sessionId: 'chat-1', msg: { type: 'system', subtype: 'custom', value: 42 } })
  stream.onAgentDone({ sessionId: 'chat-1', reason: 'aborted' })
  stream.dispose()

  assert.equal(tab.messages[0].text, 'hello')
  assert.equal(tab.custom, 42)
  assert.equal(calls.stream, 1)
  assert.equal(calls.system, 1)
  assert.deepEqual(calls.done, { cliSessionId: 'fallback-cli', filePath: 'fallback-path', reason: 'aborted' })
})

test('WorkBuddy composable consumes the shared stream factory', () => {
  const source = fs.readFileSync(path.join(ROOT, 'packages/agent/src/components/codeBuddy/composables/useCodebuddyAgentStream.js'), 'utf8')
  assert.match(source, /import \{[\s\S]*createAgentStreamComposable[\s\S]*\} from '\.\.\/\.\.\/agentCommon\/composables\/createAgentStreamComposable\.mjs'/)
  assert.match(source, /return createAgentStreamComposable\(\{/)
  assert.match(source, /streamLogLabel: 'codebuddy-stream'/)
})


test('provider resolveToolError annotates failed tool cards without overwriting an explicit error', () => {
  const { tab, stream } = createHarness({
    resolveToolError: ({ item }) => (item.status === 'failed' ? 'T:permissionCliDenied' : ''),
  })
  stream.onAgentMessage({
    sessionId: 'chat-1',
    msg: { type: 'item.completed', item: { type: 'function_call', call_id: 'call-1', name: 'ask_question', status: 'failed', arguments: '{}', aggregated_output: 'permission check failed' } },
  })
  assert.equal(tab.messages[0].status, 'error')
  assert.equal(tab.messages[0].toolError, 'T:permissionCliDenied')

  tab.messages[0].toolError = 'already explained'
  stream.onAgentMessage({
    sessionId: 'chat-1',
    msg: { type: 'item.completed', item: { type: 'function_call', call_id: 'call-1', name: 'ask_question', status: 'failed', arguments: '{}', aggregated_output: 'permission check failed' } },
  })
  assert.equal(tab.messages[0].toolError, 'already explained')
  stream.dispose()
})
