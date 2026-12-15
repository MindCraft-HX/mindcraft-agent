import test from 'node:test'
import assert from 'node:assert/strict'

import { createTabAdapter } from '../packages/agent/src/components/agentCommon/composables/tabProviderAdapter.mjs'
import { createHistoryAdapter } from '../packages/agent/src/components/agentCommon/composables/historyProviderAdapter.mjs'

test('createTabAdapter parameterizes identity, defaults, abort and directory hook', async () => {
  const calls = []
  const selectDirectory = async tab => { calls.push(['select', tab.id]) }
  const adapter = createTabAdapter({
    sessionPrefix: 'stub-session-',
    defaults: { runMode: 'stub-mode', sandboxMode: '' },
    abort: sessionId => calls.push(['abort', sessionId]),
    getLastProjectCwd: () => 'D:/fallback',
    selectDirectory,
  })
  const tab = adapter.createTab('7', '')
  assert.equal(tab.id, '7')
  assert.match(tab.sessionId, /^stub-session-7-\d+$/)
  assert.equal(tab.cwd, 'D:/fallback')
  assert.equal(tab.runMode, 'stub-mode')
  assert.equal(tab.sandboxMode, '')
  adapter.abortSession(tab.sessionId)
  await adapter.selectDirectory(tab)
  assert.deepEqual(calls, [['abort', tab.sessionId], ['select', '7']])
})

test('createHistoryAdapter owns save cooldown, failure reporting and load fallback', async () => {
  const saved = []
  const results = []
  const buildPanelState = () => ({ projects: [] })
  const normalizeMessages = messages => messages
  const applyProjects = () => ({ loaded: false })
  const adapter = createHistoryAdapter({
    buildPanelState,
    normalizeMessages,
    applyProjects,
    saveState: async payload => { saved.push(payload); return { ok: true } },
    saveStateSync: () => { throw new Error('disk full') },
    loadState: async () => { throw new Error('unavailable') },
    flushSkipsStreaming: true,
    onSaveResult: result => results.push(result),
  })

  assert.equal(adapter.buildPanelState, buildPanelState)
  assert.equal(adapter.normalizeMessages, normalizeMessages)
  assert.equal(adapter.applyProjects, applyProjects)
  await adapter.saveAsync({ id: 1 })
  await adapter.saveAsync({ id: 2 })
  await adapter.saveAsync({ id: 3 }, { force: true })
  assert.deepEqual(saved, [{ id: 1 }, { id: 3 }])
  adapter.saveSync({ id: 4 })
  assert.equal(results.at(-1).ok, false)
  assert.match(results.at(-1).error, /disk full/)
  assert.equal(await adapter.loadRemote(), null)
  assert.equal(adapter.flushSkipsStreaming, true)
})
