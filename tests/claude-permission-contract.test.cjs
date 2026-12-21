'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const {
  CANCELLED_INTERACTIVE_REQUEST,
  createClaudeInteractiveRequestRegistry,
} = require('../packages/agent/electron/claude/interactiveRequestRegistry')
const {
  createAskQuestionPermissionResult,
  createToolPermissionResult,
} = require('../packages/agent/electron/claude/permissionResult')

const USER_DECLINED = Symbol('user-declined')

async function mockControlRequest({ kind, input, response }) {
  const registry = createClaudeInteractiveRequestRegistry({ ownsRun: () => true })
  let resolveCallback
  let callbackCount = 0
  const callback = new Promise(resolve => {
    resolveCallback = value => {
      callbackCount += 1
      resolve(value)
    }
  })
  const requestId = `mock-${kind}-request`
  assert.equal(registry.register({
    requestId,
    chatKey: 'chat-1',
    runId: 'run-1',
    kind,
    toolName: kind === 'ask-question' ? 'AskUserQuestion' : 'Edit',
    senderId: 7,
    resolve: resolveCallback,
  }), true)

  const first = registry.respond({
    requestId,
    chatKey: 'chat-1',
    kind,
    senderId: 7,
    value: response,
  })
  const duplicate = registry.respond({
    requestId,
    chatKey: 'chat-1',
    kind,
    senderId: 7,
    value: response,
  })
  const value = await callback
  assert.deepEqual(first, { ok: true })
  assert.deepEqual(duplicate, { ok: false, error: 'stale-request' })
  assert.equal(callbackCount, 1, 'SDK canUseTool callback must settle exactly once')
  return { input, value }
}

test('mock SDK AskUserQuestion control request returns answers in updatedInput', async () => {
  const input = {
    questions: [{ question: 'Choose?', header: 'Choice', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }],
  }
  const answers = { 'Choose?': 'A' }
  const { value } = await mockControlRequest({ kind: 'ask-question', input, response: answers })
  assert.deepEqual(createAskQuestionPermissionResult(input, value, {
    cancelledRequest: CANCELLED_INTERACTIVE_REQUEST,
    userDeclined: USER_DECLINED,
  }), {
    behavior: 'allow',
    updatedInput: { ...input, answers },
  })
})

test('mock SDK AskUserQuestion multi-select and decline keep their distinct contracts', async () => {
  const input = { questions: [{ question: 'Choose?', options: [], multiSelect: true }] }
  const answered = await mockControlRequest({ kind: 'ask-question', input, response: { 'Choose?': 'A, B' } })
  assert.deepEqual(createAskQuestionPermissionResult(input, answered.value, {
    cancelledRequest: CANCELLED_INTERACTIVE_REQUEST,
    userDeclined: USER_DECLINED,
  }).updatedInput.answers, { 'Choose?': 'A, B' })

  const declined = await mockControlRequest({ kind: 'ask-question', input, response: USER_DECLINED })
  assert.deepEqual(createAskQuestionPermissionResult(input, declined.value, {
    cancelledRequest: CANCELLED_INTERACTIVE_REQUEST,
    userDeclined: USER_DECLINED,
  }), {
    behavior: 'deny',
    message: '用户选择暂不回答该问题，请基于已有信息继续，不要再次询问同一问题。',
  })
})

test('mock SDK ordinary permission keeps boolean allow/deny behavior', async () => {
  const input = { file_path: 'D:/repo/file.txt' }
  const allowed = await mockControlRequest({ kind: 'permission', input, response: true })
  assert.deepEqual(createToolPermissionResult(input, allowed.value, 'denied'), {
    behavior: 'allow', updatedInput: input,
  })
  const denied = await mockControlRequest({ kind: 'permission', input, response: false })
  assert.deepEqual(createToolPermissionResult(input, denied.value, 'denied'), {
    behavior: 'deny', message: 'denied',
  })
})
