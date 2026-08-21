const test = require('node:test')
const assert = require('node:assert/strict')

const electronPath = require.resolve('electron')
const originalElectron = require.cache[electronPath]
require.cache[electronPath] = {
  id: electronPath,
  filename: electronPath,
  loaded: true,
  exports: {
    app: { getPath: () => process.cwd() },
    ipcMain: { handle() {}, on() {} },
  },
}

const { __test__ } = require('../packages/agent/electron/codexAgent')

test.after(() => {
  if (originalElectron) require.cache[electronPath] = originalElectron
  else delete require.cache[electronPath]
})

function makeActiveSession() {
  const calls = []
  return {
    calls,
    runId: 'run-1',
    abortRequested: false,
    abortController: { abort: () => calls.push('abort') },
    thread: {
      cancel: () => calls.push('cancel'),
      forceCloseAfterTerminal: () => { calls.push('forceClose'); return true },
    },
  }
}

test('abortActiveCodexRun 回收运行中的 run：abort + cancel + 毁 stdout 读端', () => {
  const session = makeActiveSession()
  __test__.codexSessions.set('chat-a', session)
  try {
    assert.equal(__test__.abortActiveCodexRun('chat-a'), true)
    assert.deepEqual(session.calls, ['abort', 'cancel', 'forceClose'])
    assert.equal(session.abortRequested, true)
  } finally {
    __test__.codexSessions.delete('chat-a')
  }
})

test('abortActiveCodexRun 幂等：已 abort 的 run 不重复杀', () => {
  const session = makeActiveSession()
  session.abortRequested = true
  __test__.codexSessions.set('chat-b', session)
  try {
    assert.equal(__test__.abortActiveCodexRun('chat-b'), false)
    assert.deepEqual(session.calls, [])
  } finally {
    __test__.codexSessions.delete('chat-b')
  }
})

test('abortActiveCodexRun 对空 chatKey / 无运行中 session 为空操作', () => {
  assert.equal(__test__.abortActiveCodexRun(''), false)
  assert.equal(__test__.abortActiveCodexRun(null), false)
  assert.equal(__test__.abortActiveCodexRun('no-such-chat'), false)
})

test('abortActiveCodexRun 容忍无 thread 的早期 session（尚未 spawn）', () => {
  const session = makeActiveSession()
  session.thread = null
  __test__.codexSessions.set('chat-c', session)
  try {
    assert.equal(__test__.abortActiveCodexRun('chat-c'), true)
    assert.deepEqual(session.calls, ['abort'])
    assert.equal(session.abortRequested, true)
  } finally {
    __test__.codexSessions.delete('chat-c')
  }
})
