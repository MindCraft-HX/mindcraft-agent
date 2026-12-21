'use strict'

/** 同轮 Codex 扫描只计算一次 tree signature；文件变化仍使 cwd 缓存失效。 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-codex-scan-signature-'))
const USER_DATA = path.join(SANDBOX, 'userData')
const SESSIONS_DIR = path.join(SANDBOX, 'sessions')
const TARGET_CWD = path.join(SANDBOX, 'target-project')
const OTHER_CWD = path.join(SANDBOX, 'other-project')
fs.mkdirSync(USER_DATA, { recursive: true })
fs.mkdirSync(SESSIONS_DIR, { recursive: true })
process.env.HOME = SANDBOX
process.env.USERPROFILE = SANDBOX

const electronResolved = require.resolve('electron')
require.cache[electronResolved] = {
  id: electronResolved, filename: electronResolved, loaded: true,
  exports: {
    app: {
      getPath: () => USER_DATA, getName: () => 'codex-scan-signature-test', getVersion: () => '0.0.0',
      isReady: () => true, on() {}, whenReady: () => Promise.resolve(),
    },
    ipcMain: { handle() {}, on() {}, once() {}, removeHandler() {} },
    BrowserWindow: { getAllWindows: () => [] }, webContents: { getAllWebContents: () => [] },
    dialog: {}, shell: {}, nativeTheme: {},
  }, children: [], parent: null, path: electronResolved, isPreloading: false,
}
class MemoryConf {
  constructor() { this.values = new Map() }
  get(key, fallback) { return this.values.has(key) ? this.values.get(key) : fallback }
  set(key, value) { this.values.set(key, value) }
  delete(key) { this.values.delete(key) }
}
const confResolved = require.resolve('electron-conf')
require.cache[confResolved] = {
  id: confResolved, filename: confResolved, loaded: true, exports: { Conf: MemoryConf },
  children: [], parent: null, path: confResolved, isPreloading: false,
}

const codexAgent = require('../packages/agent/electron/codexAgent')
codexAgent.__test__.setSessionRegistryOptionsForTest({ userDataDir: USER_DATA })
codexAgent.__test__.setSessionsDirForTest(SESSIONS_DIR)

function line(type, payload) {
  return JSON.stringify({ timestamp: '2026-12-21T00:00:00.000Z', type, payload }) + '\n'
}
function writeRollout(filePath, id, cwd) {
  fs.writeFileSync(filePath,
    line('session_meta', { id, cwd, timestamp: '2026-12-21T00:00:00.000Z', originator: 'codex_exec', thread_source: 'user' })
    + line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'synthetic title' }] }),
  'utf8')
}
const targetFile = path.join(SESSIONS_DIR, 'rollout-target.jsonl')
const otherFile = path.join(SESSIONS_DIR, 'rollout-other.jsonl')
writeRollout(targetFile, '10000000-0000-4000-8000-000000000001', TARGET_CWD)
writeRollout(otherFile, '10000000-0000-4000-8000-000000000002', OTHER_CWD)

const originalReaddirSync = fs.readdirSync
let rootReads = 0
fs.readdirSync = function (dir, ...args) {
  if (path.resolve(String(dir)) === path.resolve(SESSIONS_DIR)) rootReads += 1
  return originalReaddirSync.call(this, dir, ...args)
}
async function scanAndCount() {
  rootReads = 0
  const sessions = await codexAgent.__test__.listSessionsByCwd(TARGET_CWD)
  return { rootReads, sessions }
}

test.after(() => {
  fs.readdirSync = originalReaddirSync
  try { codexAgent.__test__.clearCodexJsonlCaches() } catch (_) {}
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }) } catch (_) {}
})

test('cold scan reuses its computed signature, cache hit scans metadata once, and edits invalidate', async () => {
  const cold = await scanAndCount()
  assert.equal(cold.rootReads, 2, 'one signature traversal + one file-list walk; no second signature traversal')
  assert.equal(cold.sessions.length, 1)
  assert.equal(cold.sessions[0].cwd, TARGET_CWD)

  const hit = await scanAndCount()
  assert.equal(hit.rootReads, 1, 'cwd cache hit only needs the fresh signature')
  assert.equal(hit.sessions.length, 1, 'cache attach does not duplicate sessions')
  assert.equal(hit.sessions[0].cwd, TARGET_CWD)

  fs.appendFileSync(targetFile,
    line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'changed' }] }),
  'utf8')
  const invalidated = await scanAndCount()
  assert.equal(invalidated.rootReads, 2, 'size/mtime change invalidates the file list and cwd snapshot')
  assert.equal(invalidated.sessions.length, 1)
  assert.ok(invalidated.sessions[0].fileSize > hit.sessions[0].fileSize)

  const source = fs.readFileSync(path.join(__dirname, '../packages/agent/electron/codexAgent.js'), 'utf8')
  assert.match(source, /const files = listCodexJsonlFilesCached\(treeSignature\)/)
})

test('cold rollout parsing yields the event loop between small batches without changing merge results', async () => {
  for (let index = 0; index < 23; index += 1) {
    writeRollout(
      path.join(SESSIONS_DIR, `rollout-batch-${index}.jsonl`),
      `20000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      TARGET_CWD,
    )
  }
  let completed = false
  const pending = codexAgent.__test__.listSessionsByCwd(TARGET_CWD).then(result => {
    completed = true
    return result
  })
  let eventLoopTurns = 0
  while (!completed && eventLoopTurns < 200) {
    await new Promise(resolve => setImmediate(resolve))
    eventLoopTurns += 1
  }
  const sessions = await pending
  assert.ok(eventLoopTurns > 1, 'other IPC continuations can run between rollout batches')
  assert.equal(sessions.length, 24)
  assert.equal(new Set(sessions.map(session => session.cliSessionId)).size, 24, 'batching does not duplicate sessions')
  assert.ok(sessions.every(session => session.cwd === TARGET_CWD), 'batching never merges another cwd')
})

test('concurrent cold scans keep cwd isolation and stable identities across interleaved batches', async () => {
  codexAgent.__test__.clearCodexJsonlCaches()
  const [target, other] = await Promise.all([
    codexAgent.__test__.listSessionsByCwd(TARGET_CWD),
    codexAgent.__test__.listSessionsByCwd(OTHER_CWD),
  ])
  assert.equal(target.length, 24)
  assert.equal(other.length, 1)
  assert.ok(target.every(session => session.cwd === TARGET_CWD))
  assert.ok(other.every(session => session.cwd === OTHER_CWD))
  assert.equal(new Set(target.map(session => session.cliSessionId)).size, target.length)

  const [targetAgain, otherAgain] = await Promise.all([
    codexAgent.__test__.listSessionsByCwd(TARGET_CWD),
    codexAgent.__test__.listSessionsByCwd(OTHER_CWD),
  ])
  assert.deepEqual(targetAgain.map(session => session.cliSessionId).sort(), target.map(session => session.cliSessionId).sort())
  assert.deepEqual(otherAgain.map(session => session.cliSessionId).sort(), other.map(session => session.cliSessionId).sort())
})
