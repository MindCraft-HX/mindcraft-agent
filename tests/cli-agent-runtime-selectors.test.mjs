import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import { createAgentStreamComposable } from '../packages/agent/src/components/agentCommon/composables/createAgentStreamComposable.mjs'

const SHELL = 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'

function extract(source, name) {
  const asyncStart = source.indexOf(`async function ${name}(`)
  const start = asyncStart >= 0 ? asyncStart : source.indexOf(`function ${name}(`)
  const end = source.indexOf('\n}', start)
  assert.ok(start >= 0 && end > start, name)
  return source.slice(start, end + 2)
}

test('shared runtime selector hooks are optional and static providers keep their declared modes', () => {
  const source = fs.readFileSync(SHELL, 'utf8')
  assert.match(source, /if \(!profile\.getRunModeRuntime\) return profile\.runModes/)
  assert.match(source, /profile\.getModelRuntime\?\./)
  assert.match(source, /if \(!profile\.capabilities\.sessionModel\) \{\s*if \(defaultModel\.value\) tab\.model = defaultModel\.value/)
  assert.match(source, /resolveEffortOptions/)
})

test('shared model setter only accepts options supplied by the active provider runtime', () => {
  const source = fs.readFileSync(SHELL, 'utf8')
  const activeTab = { value: { model: 'model-a' } }
  const availableModelOptions = { value: [{ id: 'model-b' }] }
  const calls = []
  const profile = { onModelChange: event => calls.push(event) }
  const saveHistory = () => calls.push('save')
  const invoke = () => {}
  const { setModel } = new Function(
    'activeTab', 'availableModelOptions', 'profile', 'saveHistory', 'invoke',
    `${extract(source, 'setModel')}\nreturn { setModel }`,
  )(activeTab, availableModelOptions, profile, saveHistory, invoke)
  setModel('not-offered')
  assert.equal(activeTab.value.model, 'model-a')
  assert.equal(calls.length, 0)
  setModel('model-b')
  assert.equal(activeTab.value.model, 'model-b')
  assert.equal(calls[0].model, 'model-b')
  assert.equal(calls[0].tab, activeTab.value)
})

test('shared default loader supports a full provider config without changing legacy string defaults', async () => {
  const source = fs.readFileSync(SHELL, 'utf8')
  const defaultModel = { value: '' }
  const providerDefaults = { value: null }
  async function run(profile, invoke) {
    const load = new Function(
      'profile', 'invoke', 'defaultModel', 'providerDefaults',
      `${extract(source, 'loadModelDefaults')}\nreturn loadModelDefaults`,
    )(profile, invoke, defaultModel, providerDefaults)
    await load()
    return { model: defaultModel.value, defaults: providerDefaults.value }
  }
  const legacy = await run({}, async () => 'legacy-model')
  assert.deepEqual(legacy, { model: 'legacy-model', defaults: { model: 'legacy-model' } })
  const acp = await run(
    { loadDefaults: ({ invoke: call }) => call('getApiConfig') },
    async () => ({ model: 'base-model', thoughtLevel: 'runtime-level', runMode: 'plan' }),
  )
  assert.deepEqual(acp, {
    model: 'base-model',
    defaults: { model: 'base-model', thoughtLevel: 'runtime-level', runMode: 'plan' },
  })
})

test('generic function-call cards retain provider tool output for live and restored parity', () => {
  const tab = { id: 1, sessionId: 'chat-1', messages: [], thinking: false }
  const stream = createAgentStreamComposable({
    tabs: { value: [tab] }, projects: { value: [] },
    scrollBottom() {}, saveHistory() {}, nextMsgId: () => 1,
    isWriteTool: () => false, isEditTool: () => false, isBashTool: () => false, isReadTool: () => false,
    inferToolFailureFromText: () => false, createToolMessage: value => value, trimMessages() {},
    runtime: {
      markStreamActivity() {}, markTerminalSeen() {}, markAbortRequested() {},
      markTerminalErrorSeen() {}, markDone() {},
    },
    itemHandlers: {}, getActivityLabel: () => 'Tool', saveDelay: 60000,
  })
  stream.onAgentMessage({
    sessionId: 'chat-1',
    msg: {
      type: 'item.completed',
      item: { type: 'function_call', id: 'call-1', name: 'read_file', arguments: '{}', aggregated_output: 'file contents' },
    },
  })
  assert.equal(tab.messages[0].toolResultContent, 'file contents')
  assert.equal(tab.messages[0].newContent, '', 'tool output does not overwrite the file-edit preview channel')
  stream.dispose()
})
