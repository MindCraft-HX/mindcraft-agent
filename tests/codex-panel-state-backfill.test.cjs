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
const {
  CLOSED_PROJECTS_FIELD,
  CLOSED_CHATS_FIELD,
  recordCodexPanelStateRemovals,
  restoreCodexPanelStateFromSources,
} = require('../packages/agent/electron/codexPanelStateRestore')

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
  assert.deepEqual(restored.state, initial)
  assert.equal(written.length, 0)
})

function panelProject(id, cwd, chatKeys = []) {
  return {
    id,
    name: id,
    cwd,
    cwdLocked: true,
    chats: chatKeys.map(chatKey => ({
      id: `chat-${chatKey}`,
      sessionId: chatKey,
      cliSessionId: `thread-${chatKey}`,
      name: chatKey,
    })),
  }
}

function restoreHarness(db, state, written = []) {
  return restoreCodexPanelStateFromSources({
    state,
    db,
    backfillUserTitlesFromPanelState: () => ({ changed: false }),
    restorePanelState,
    restorePanelStateFromSessionRegistry: () => ({ changed: false }),
    persistDb: async () => {},
    writePanelState: next => written.push(clone(next)),
  })
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

test('closing a project tab is not resurrected by SQLite restore on repeated restarts', async () => {
  const db = await createTestDb()
  try {
    addCodexSession(db, { chatKey: 'codex::p1', projectId: 'proj-1', cwd: 'D:/repo-one', cliSessionId: 'thread-1', title: 'one' })
    addCodexSession(db, { chatKey: 'codex::p2', projectId: 'proj-2', cwd: 'D:/repo-two', cliSessionId: 'thread-2', title: 'two' })
    const before = {
      lastCwd: 'D:/repo-one',
      projects: [panelProject('proj-1', 'D:/repo-one', ['codex::p1']), panelProject('proj-2', 'D:/repo-two', ['codex::p2'])],
    }
    const afterClose = recordCodexPanelStateRemovals(before, {
      lastCwd: 'D:/repo-one',
      projects: [before.projects[0]],
    }, { now: 100 })
    assert.equal(afterClose[CLOSED_PROJECTS_FIELD].length, 1)
    assert.equal(afterClose[CLOSED_CHATS_FIELD].length, 1)

    for (let restart = 0; restart < 2; restart += 1) {
      const written = []
      const restored = await restoreHarness(db, afterClose, written)
      assert.deepEqual(restored.state.projects.map(project => project.id), ['proj-1'])
      assert.deepEqual(restored.state.projects[0].chats.map(chat => chat.sessionId), ['codex::p1'])
      assert.equal(restored.changed, false, 'filtered closed rows are not a migration change')
      assert.equal(written.length, 0, 'a closed project does not cause a disk rewrite every startup')
    }
  } finally {
    db.close()
  }
})

test('close-all is authoritative even though old sessions remain in SQLite', async () => {
  const db = await createTestDb()
  try {
    addCodexSession(db, { chatKey: 'codex::p1', projectId: 'proj-1', cwd: 'D:/repo-one', cliSessionId: 'thread-1', title: 'one' })
    addCodexSession(db, { chatKey: 'codex::p2', projectId: 'proj-2', cwd: 'D:/repo-two', cliSessionId: 'thread-2', title: 'two' })
    const before = {
      lastCwd: 'D:/repo-two',
      projects: [panelProject('proj-1', 'D:/repo-one', ['codex::p1']), panelProject('proj-2', 'D:/repo-two', ['codex::p2'])],
    }
    const afterCloseAll = recordCodexPanelStateRemovals(before, { lastCwd: '', projects: [] })
    const restored = await restoreHarness(db, afterCloseAll)
    assert.deepEqual(restored.state.projects, [])
    assert.equal(restored.changed, false)
  } finally {
    db.close()
  }
})

test('a deleted chat stays closed even if a stale source record has not been cleaned yet', async () => {
  const db = await createTestDb()
  try {
    addCodexSession(db, { chatKey: 'codex::p1', projectId: 'proj-1', cwd: 'D:/repo-one', cliSessionId: 'thread-1', title: 'one' })
    addCodexSession(db, { chatKey: 'codex::p2', projectId: 'proj-1', cwd: 'D:/repo-one', cliSessionId: 'thread-2', title: 'two' })
    const before = { lastCwd: 'D:/repo-one', projects: [panelProject('proj-1', 'D:/repo-one', ['codex::p1', 'codex::p2'])] }
    const afterDelete = recordCodexPanelStateRemovals(before, {
      lastCwd: 'D:/repo-one',
      projects: [panelProject('proj-1', 'D:/repo-one', ['codex::p2'])],
    })
    const restored = await restoreHarness(db, afterDelete)
    assert.deepEqual(restored.state.projects[0].chats.map(chat => chat.sessionId), ['codex::p2'])
    assert.equal(restored.changed, false)
  } finally {
    db.close()
  }
})

test('explicitly reopening a project clears its close tombstones', () => {
  const before = {
    lastCwd: 'D:/repo-one',
    projects: [panelProject('proj-1', 'D:/repo-one', ['codex::p1']), panelProject('proj-2', 'D:/repo-two', ['codex::p2'])],
  }
  const closed = recordCodexPanelStateRemovals(before, { lastCwd: '', projects: [before.projects[0]] })
  const reopened = recordCodexPanelStateRemovals(closed, before)
  assert.deepEqual(reopened[CLOSED_PROJECTS_FIELD], [])
  assert.deepEqual(reopened[CLOSED_CHATS_FIELD], [])
})

test('a replacement save containing a new project does not falsely tombstone old projects', () => {
  const before = {
    lastCwd: 'D:/repo-one',
    projects: [panelProject('proj-1', 'D:/repo-one', ['codex::p1']), panelProject('proj-2', 'D:/repo-two', ['codex::p2'])],
  }
  // 模拟异常启动后只物化了一个新的空占位项目：这不是用户逐个关闭旧项目。
  const replacement = recordCodexPanelStateRemovals(before, {
    lastCwd: '',
    projects: [panelProject('proj-new', '', [])],
  })
  assert.deepEqual(replacement[CLOSED_PROJECTS_FIELD], [])
})

test('codexAgent readPanelState wires restored state back into normalized before returning it', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'packages/agent/electron/codexAgent.js'), 'utf8')
  const helperStart = src.indexOf('async function restoreNormalizedPanelState')
  const readStart = src.indexOf('async function readPanelState')
  const fn = src.slice(helperStart, readStart + 2600)
  assert.match(fn, /restoreCodexPanelStateFromSources\(\{/)
  assert.match(fn, /normalized\.projects = restored\.state\.projects/)
  assert.match(fn, /recordCodexPanelStateRemovals\(previous, payload\)/)
  assert.ok(fn.indexOf('return normalized') > fn.indexOf('normalized.projects = restored.state.projects'))
})
