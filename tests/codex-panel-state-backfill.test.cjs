'use strict'

/**
 * 回归：Codex readPanelState 的 SQLite/registry 回填结果必须写盘并返回给渲染端。
 * 历史 bug：回填写入磁盘 backfill.panelState，但 readPanelState 仍返回旧的
 * normalized；渲染端随后保存面板状态，把刚恢复出来的项目/会话覆盖回旧集合，
 * 表现为重启后 Codex 项目标签遗失。
 */

const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const path = require('node:path')

const { createTestDb } = require('../packages/agent/electron/db')
const sessionsDao = require('../packages/agent/electron/db/dao/sessions')
const { restorePanelState } = require('../packages/agent/electron/sessionRepository')
const { restoreCodexPanelStateFromSources } = require('../packages/agent/electron/codexPanelStateRestore')

function addCodexSession(db, { chatKey, projectId, cwd, cliSessionId, title }) {
  sessionsDao.upsertSession(db, {
    chatKey,
    agent: 'codex',
    projectId,
    cwd,
    title,
    titleSource: 'scan',
    createdAt: 1,
    updatedAt: 2,
    metadata: {},
  })
  sessionsDao.upsertSessionBinding(db, {
    chatKey,
    providerKey: `codex::${cliSessionId}`,
    cliSessionId,
    filePath: '',
    source: 'scan',
    detached: false,
    resumeAllowed: true,
    updatedAt: 2,
  })
}

test('restoreCodexPanelStateFromSources returns and persists SQLite-backfilled projects (not stale state)', async () => {
  const db = await createTestDb()
  try {
    addCodexSession(db, { chatKey: 'codex::p1', projectId: 'proj-1', cwd: 'D:/repo-one', cliSessionId: 'thread-1', title: 'one' })
    addCodexSession(db, { chatKey: 'codex::p2', projectId: 'proj-2', cwd: 'D:/repo-two', cliSessionId: 'thread-2', title: 'two' })
    addCodexSession(db, { chatKey: 'codex::p2b', projectId: 'proj-2', cwd: 'D:/repo-two', cliSessionId: 'thread-3', title: 'three' })

    const initial = {
      lastCwd: 'D:/repo-one',
      projects: [{
        id: 'proj-1', name: 'repo-one', cwd: 'D:/repo-one', cwdLocked: true,
        hasDoneNotification: false, additionalDirectories: [], chats: [],
      }],
    }
    const written = []
    const restored = await restoreCodexPanelStateFromSources({
      state: initial,
      db,
      backfillUserTitlesFromPanelState: () => ({ changed: false }),
      restorePanelState,
      restorePanelStateFromSessionRegistry: () => ({ changed: false, panelState: initial }),
      persistDb: async () => {},
      writePanelState: state => written.push(JSON.parse(JSON.stringify(state))),
    })

    assert.equal(restored.changed, true)
    assert.deepEqual(restored.state.projects.map(p => p.id), ['proj-1', 'proj-2'])
    assert.deepEqual(restored.state.projects.map(p => p.chats.length), [1, 2])
    assert.equal(written.length, 1)
    assert.deepEqual(written[0].projects.map(p => p.id), ['proj-1', 'proj-2'])
    assert.deepEqual(written[0].projects.map(p => p.chats.length), [1, 2])
  } finally {
    db.close()
  }
})

test('restoreCodexPanelStateFromSources merges JSON registry fallback and writes when only registry changes', async () => {
  const initial = { lastCwd: '', projects: [{ id: 'proj-1', name: 'one', cwd: 'D:/one', chats: [] }] }
  const fromRegistry = {
    lastCwd: 'D:/two',
    projects: [
      ...initial.projects,
      { id: 'proj-2', name: 'two', cwd: 'D:/two', chats: [{ id: 'chat-2', sessionId: 'codex::r2' }] },
    ],
  }
  const written = []
  const restored = await restoreCodexPanelStateFromSources({
    state: initial,
    db: null,
    backfillUserTitlesFromPanelState: () => ({ changed: false }),
    restorePanelState: () => ({ changed: false, panelState: initial }),
    restorePanelStateFromSessionRegistry: () => ({ changed: true, panelState: fromRegistry }),
    persistDb: async () => {},
    writePanelState: state => written.push(JSON.parse(JSON.stringify(state))),
  })

  assert.equal(restored.changed, true)
  assert.deepEqual(restored.state.projects.map(p => p.id), ['proj-1', 'proj-2'])
  assert.equal(restored.state.lastCwd, 'D:/two')
  assert.equal(written.length, 1)
  assert.deepEqual(written[0].projects.map(p => p.id), ['proj-1', 'proj-2'])
})

test('restoreCodexPanelStateFromSources is a no-op when neither source changes', async () => {
  const initial = { lastCwd: '', projects: [] }
  const written = []
  const restored = await restoreCodexPanelStateFromSources({
    state: initial,
    db: null,
    backfillUserTitlesFromPanelState: () => ({ changed: false }),
    restorePanelState: () => ({ changed: false, panelState: initial }),
    restorePanelStateFromSessionRegistry: () => ({ changed: false, panelState: initial }),
    persistDb: async () => {},
    writePanelState: state => written.push(state),
  })
  assert.equal(restored.changed, false)
  assert.equal(restored.state, initial)
  assert.equal(written.length, 0)
})

test('codexAgent readPanelState wires restored state back into normalized before returning it', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'packages/agent/electron/codexAgent.js'), 'utf8')
  const start = src.indexOf('async function readPanelState')
  const fn = src.slice(start, start + 2600)
  assert.match(fn, /restoreCodexPanelStateFromSources\(\{/)
  assert.match(fn, /normalized\.projects = restored\.state\.projects/)
  assert.ok(fn.indexOf('return normalized') > fn.indexOf('normalized.projects = restored.state.projects'))
})
