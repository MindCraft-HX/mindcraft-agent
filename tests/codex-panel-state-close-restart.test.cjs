'use strict'

/**
 * 真实 Codex panel-state IPC 回归：关闭/删除后 readPanelState 不得复活；
 * 正常旧文件缺项目仍回填；文件真正缺失时仍做首次迁移恢复。
 * userData/HOME/SQLite/session-registry 全部隔离，凭据不参与本测试。
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-codex-panel-close-restart-'))
const HOME_DIR = path.join(SANDBOX, 'home')
fs.mkdirSync(HOME_DIR, { recursive: true })
process.env.HOME = HOME_DIR
process.env.USERPROFILE = HOME_DIR
let currentUserData = path.join(SANDBOX, 'userData-1')
fs.mkdirSync(currentUserData, { recursive: true })

const handlers = new Map()
const ipcMain = {
  handle(channel, handler) {
    if (!handlers.has(channel)) handlers.set(channel, handler)
  },
  on() {},
  once() {},
  removeHandler() {},
}
const electronStub = {
  app: {
    getPath: () => currentUserData,
    getName: () => 'mindcraft-codex-panel-close-restart-test',
    getVersion: () => '0.0.0',
    isReady: () => true,
    on() {},
    whenReady: () => Promise.resolve(),
  },
  ipcMain,
  BrowserWindow: { getAllWindows: () => [] },
  webContents: { getAllWebContents: () => [] },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: {},
  nativeTheme: {},
}
const electronResolved = require.resolve('electron')
require.cache[electronResolved] = {
  id: electronResolved, filename: electronResolved, loaded: true, exports: electronStub, children: [], parent: null, path: electronResolved, isPreloading: false,
}
class MemoryConf {
  constructor() { this.values = new Map() }
  get(key, fallback) { return this.values.has(key) ? this.values.get(key) : fallback }
  set(key, value) { this.values.set(key, value) }
  delete(key) { this.values.delete(key) }
}
const confResolved = require.resolve('electron-conf')
require.cache[confResolved] = {
  id: confResolved, filename: confResolved, loaded: true, exports: { Conf: MemoryConf }, children: [], parent: null, path: confResolved, isPreloading: false,
}

const { CODEX_CHANNELS } = require('../packages/agent/shared/ipcChannels')
const { getDb, persistDb } = require('../packages/agent/electron/db')
const sessionsDao = require('../packages/agent/electron/db/dao/sessions')
const { syncPanelStateSessions } = require('../packages/agent/electron/sessionRegistry')
const codexAgent = require('../packages/agent/electron/codexAgent')
const productionEntry = require('../packages/agent/electron/index')

function panelProject(id, cwd, chatKeys) {
  return {
    id,
    name: id,
    cwd,
    cwdLocked: true,
    additionalDirectories: [],
    chats: chatKeys.map(chatKey => ({
      id: `chat-${chatKey}`,
      sessionId: chatKey,
      cliSessionId: `thread-${chatKey}`,
      filePath: '',
      name: chatKey,
      messages: [],
    })),
  }
}

function fullState() {
  return {
    lastCwd: 'D:/repo-one',
    projects: [
      panelProject('proj-1', 'D:/repo-one', ['codex::p1']),
      panelProject('proj-2', 'D:/repo-two', ['codex::p2']),
    ],
  }
}

async function seedSources(userDataDir) {
  const db = await getDb({ userDataDir })
  for (const [chatKey, projectId, cwd] of [
    ['codex::p1', 'proj-1', 'D:/repo-one'],
    ['codex::p2', 'proj-2', 'D:/repo-two'],
  ]) {
    sessionsDao.upsertSession(db, {
      chatKey,
      agent: 'codex',
      projectId,
      cwd,
      title: chatKey,
      titleSource: 'scan',
      createdAt: 1,
      updatedAt: 2,
      metadata: {},
    })
    sessionsDao.upsertSessionBinding(db, {
      chatKey,
      providerKey: `codex::thread-${chatKey}`,
      cliSessionId: `thread-${chatKey}`,
      filePath: '',
      source: 'scan',
      detached: false,
      resumeAllowed: true,
      updatedAt: 2,
    })
  }
  await persistDb()
  // 同一批旧会话也留在 JSON registry，验证两个 fallback 都尊重关闭墓碑。
  syncPanelStateSessions('codex', fullState(), { userDataDir })
}

function useUserData(name) {
  currentUserData = path.join(SANDBOX, name)
  fs.mkdirSync(currentUserData, { recursive: true })
  codexAgent.__test__.setSessionRegistryOptionsForTest({ userDataDir: currentUserData })
  return currentUserData
}

const invoke = (channel, payload) => {
  const handler = handlers.get(channel)
  assert.ok(handler, `missing handler ${channel}`)
  return handler({ sender: { send() {}, isDestroyed: () => false } }, payload)
}

const panelFile = () => path.join(currentUserData, 'codex-panel-state.json')
const loadPanel = () => invoke(CODEX_CHANNELS.LOAD_CODE_PANEL_STATE)
const savePanel = payload => invoke(CODEX_CHANNELS.SAVE_CODE_PANEL_STATE, payload)

test.before(async () => {
  productionEntry.registerAgentIPCs(ipcMain, {
    onWorkspaceOpened() {},
    isWorkspaceAuthorized: () => true,
    getParentWindow: () => null,
  })
  await seedSources(useUserData('userData-1'))
})

test.after(() => {
  try { productionEntry.resetAllProviderRuntimes('codex-panel-close-restart-test') } catch (_) {}
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }) } catch (_) {}
})

test('close project / close-all survives real save → read restart cycles, including JSON registry', async () => {
  await savePanel(fullState())
  const initial = await loadPanel()
  assert.deepEqual(initial.projects.map(project => project.id).sort(), ['proj-1', 'proj-2'])

  // 用户关闭 proj-2：渲染端保存的载荷不含任何内部墓碑字段。
  await savePanel({ lastCwd: 'D:/repo-one', projects: [fullState().projects[0]] })
  for (let restart = 0; restart < 2; restart += 1) {
    const restored = await loadPanel()
    assert.deepEqual(restored.projects.map(project => project.id), ['proj-1'])
    assert.deepEqual(restored.projects[0].chats.map(chat => chat.sessionId), ['codex::p1'])
  }
  const onDisk = JSON.parse(fs.readFileSync(panelFile(), 'utf8'))
  assert.equal(onDisk._closedProjects.length, 1)
  assert.equal(onDisk._closedChats.length, 1)
  assert.equal(onDisk._closedProjects[0].id, 'proj-2')

  // 再关闭全部：即使 SQLite 与 registry 都还有旧会话，也不能重建项目。
  await savePanel({ lastCwd: '', projects: [] })
  const closedAll = await loadPanel()
  assert.deepEqual(closedAll.projects, [])
  const closedAllDisk = JSON.parse(fs.readFileSync(panelFile(), 'utf8'))
  assert.equal(closedAllDisk._closedProjects.length, 2)
})

test('an existing legacy panel file still receives T201 missing-project backfill', async () => {
  useUserData('userData-2')
  await seedSources(currentUserData)
  // 旧 bug 留下的不完整文件：只有 proj-1，但没有 proj-2 的关闭墓碑。
  fs.writeFileSync(panelFile(), JSON.stringify({
    lastCwd: 'D:/repo-one',
    projects: [fullState().projects[0]],
  }), 'utf8')
  const restored = await loadPanel()
  assert.deepEqual(restored.projects.map(project => project.id).sort(), ['proj-1', 'proj-2'])
  assert.equal(restored.projects.find(project => project.id === 'proj-2').chats.length, 1)
})

test('a genuinely missing panel-state file still performs first-migration restore', async () => {
  useUserData('userData-3')
  await seedSources(currentUserData)
  assert.equal(fs.existsSync(panelFile()), false)
  const restored = await loadPanel()
  assert.deepEqual(restored.projects.map(project => project.id).sort(), ['proj-1', 'proj-2'])
  assert.equal(fs.existsSync(panelFile()), true)
  const persisted = JSON.parse(fs.readFileSync(panelFile(), 'utf8'))
  assert.deepEqual(persisted.projects.map(project => project.id).sort(), ['proj-1', 'proj-2'])
})
