import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import { createAgentStreamComposable } from '../packages/agent/src/components/agentCommon/composables/createAgentStreamComposable.mjs'
import { applyCliAgentDefaultSelections } from '../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs'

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
  assert.match(source, /applyCliAgentDefaultSelections/)
  assert.match(source, /if \(data\.model && !profile\.getModelRuntime\) tab\.model = data\.model/)
  assert.match(source, /resolveEffortOptions/)
})

test('session-model defaults follow only idle fields without an explicit user selection', () => {
  const defaults = { model: 'model-default', thoughtLevel: 'high' }
  const chat = { model: 'model-old', effort: 'low', metrics: { model: 'model-old' } }
  assert.equal(applyCliAgentDefaultSelections(chat, defaults, { sessionModel: true, locked: false }), true)
  assert.equal(chat.model, 'model-default')
  assert.equal(chat.effort, 'high')
  assert.equal(chat.metrics.model, 'model-default')

  const explicit = { model: 'model-custom', effort: 'low', _modelExplicit: true }
  applyCliAgentDefaultSelections(explicit, defaults, { sessionModel: true, locked: false })
  assert.equal(explicit.model, 'model-custom', 'explicit model remains owned by the session')
  assert.equal(explicit.effort, 'high', 'effort follows independently when it was not explicitly selected')

  const explicitEffort = { model: 'model-old', effort: 'medium', _effortExplicit: true }
  applyCliAgentDefaultSelections(explicitEffort, defaults, { sessionModel: true, locked: false })
  assert.equal(explicitEffort.model, 'model-default')
  assert.equal(explicitEffort.effort, 'medium')

  const running = { model: 'model-old', effort: 'low' }
  assert.equal(applyCliAgentDefaultSelections(running, defaults, { sessionModel: true, locked: true }), false)
  assert.deepEqual(running, { model: 'model-old', effort: 'low' })
})

test('provider-level effort defaults also propagate when a CLI has no per-session model API', () => {
  const chat = { model: 'model-old', effort: 'low' }
  applyCliAgentDefaultSelections(chat, { model: 'model-new', effort: 'xhigh' }, {
    sessionModel: false,
    locked: false,
  })
  assert.equal(chat.model, 'model-new')
  assert.equal(chat.effort, 'xhigh', 'switching the active WorkBuddy channel must replace inherited effort')

  const explicit = { model: 'model-old', effort: 'low', _effortExplicit: true }
  applyCliAgentDefaultSelections(explicit, { model: 'model-new', effort: 'max' }, {
    sessionModel: false,
    locked: false,
  })
  assert.equal(explicit.effort, 'low', 'an explicit session effort remains user-owned')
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
  assert.equal(activeTab.value._modelExplicit, true)
  setModel('model-b')
  assert.equal(calls.length, 2, 'selecting the same value again does not repeat IPC/save')
  assert.equal(activeTab.value._modelExplicit, true)
})

test('shared permission responder sends outer chatKey and never marks allow as completed', async () => {
  const source = fs.readFileSync(SHELL, 'utf8')
  const calls = []
  const invoke = async (name, payload) => {
    calls.push({ name, payload })
    return { ok: true }
  }
  const respondPermission = new Function(
    'invoke', 'saveHistory', 't',
    `${extract(source, 'respondPermission')}\nreturn respondPermission`,
  )(invoke, () => {}, key => key)
  const message = {
    status: 'pending', requestId: 'req-1', chatKey: 'antigravity-session-chat', permissionRunId: 'run-1',
    permissionOptions: [{ optionId: 'allow' }, { optionId: 'deny' }],
  }
  await respondPermission(message, true)
  assert.equal(message.status, 'running', 'allow only permits execution; the tool terminal update owns completion')
  assert.deepEqual(calls[0], {
    name: 'respondPermission',
    payload: { sessionId: 'antigravity-session-chat', runId: 'run-1', requestId: 'req-1', optionId: 'allow' },
  })
  await respondPermission(message, true)
  assert.equal(calls.length, 1, 'resolved requests cannot be sent twice')

  const denied = { ...message, status: 'pending', requestId: 'req-2', permissionOptions: [{ optionId: 'allow' }, { optionId: 'deny' }] }
  await respondPermission(denied, false)
  assert.equal(denied.status, 'error')
  assert.equal(denied.toolError, 'system.permissionDenied')
  assert.equal(calls[1].payload.optionId, 'deny')
})

test('shared default loader supports a full provider config without changing legacy string defaults', async () => {
  const source = fs.readFileSync(SHELL, 'utf8')
  const defaultModel = { value: '' }
  const providerDefaults = { value: null }
  const modelDefaultsLoadFailed = { value: false }
  async function run(profile, invoke) {
    const load = new Function(
      'profile', 'invoke', 'defaultModel', 'providerDefaults', 'modelDefaultsLoadFailed',
      `${extract(source, 'loadModelDefaults')}\nreturn loadModelDefaults`,
    )(profile, invoke, defaultModel, providerDefaults, modelDefaultsLoadFailed)
    await load()
    return { model: defaultModel.value, defaults: providerDefaults.value, loadFailed: modelDefaultsLoadFailed.value }
  }
  const legacy = await run({}, async () => 'legacy-model')
  assert.deepEqual(legacy, { model: 'legacy-model', defaults: { model: 'legacy-model' }, loadFailed: false })
  const acp = await run(
    { loadDefaults: ({ invoke: call }) => call('getApiConfig') },
    async () => ({ model: 'base-model', thoughtLevel: 'runtime-level', runMode: 'plan' }),
  )
  assert.deepEqual(acp, {
    model: 'base-model',
    defaults: { model: 'base-model', thoughtLevel: 'runtime-level', runMode: 'plan' },
    loadFailed: false,
  })
  const failed = await run({}, async () => { throw new Error('config unavailable') })
  assert.deepEqual(failed, { model: '', defaults: {}, loadFailed: true })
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
