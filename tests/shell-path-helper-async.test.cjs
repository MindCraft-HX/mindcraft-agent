'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const Module = require('node:module')

const HELPER_PATH = require.resolve('../packages/agent/electron/shared/shellPathHelper.js')

function makeChildProcessStub({ shellPath = '', npmPrefix = '', loginError = null, npmError = null } = {}) {
  const calls = { execSync: [], exec: [] }
  function resultFor(command) {
    if (command === 'npm config get prefix') {
      return { stdout: npmPrefix ? `${npmPrefix}\n` : '', error: npmError }
    }
    if (command.includes(' -l -c ')) {
      return { stdout: shellPath ? `${shellPath}\n` : '', error: loginError }
    }
    throw new Error(`unexpected command: ${command}`)
  }
  return {
    calls,
    execSync(command) {
      calls.execSync.push(command)
      const result = resultFor(command)
      if (result.error) throw result.error
      return result.stdout
    },
    exec(command, _options, callback) {
      calls.exec.push(command)
      setImmediate(() => {
        try {
          const result = resultFor(command)
          callback(result.error || null, result.stdout, '')
        } catch (error) {
          callback(error, '', '')
        }
      })
    },
  }
}

function loadFreshHelper(childProcessStub) {
  delete require.cache[HELPER_PATH]
  const originalLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'child_process') return childProcessStub
    return originalLoad.apply(this, arguments)
  }
  try {
    return require(HELPER_PATH)
  } finally {
    Module._load = originalLoad
  }
}

const posixLike = process.platform !== 'win32'
const SAMPLE_LOGIN_PATH = posixLike ? '/login-a:/login-b' : 'C:\\login-a;C:\\login-b'
const SAMPLE_NPM_PREFIX = posixLike ? '/npm-global' : 'C:\\npm-global'

test('getFullEnvAsync matches sync env order without calling execSync and warms sync caches', async () => {
  const syncStub = makeChildProcessStub({ shellPath: SAMPLE_LOGIN_PATH, npmPrefix: SAMPLE_NPM_PREFIX })
  const syncHelper = loadFreshHelper(syncStub)
  const syncEnv = syncHelper.getFullEnv()
  assert.ok(syncStub.calls.execSync.length >= 2)

  const asyncStub = makeChildProcessStub({ shellPath: SAMPLE_LOGIN_PATH, npmPrefix: SAMPLE_NPM_PREFIX })
  const asyncHelper = loadFreshHelper(asyncStub)
  const [first, second] = await Promise.all([
    asyncHelper.getFullEnvAsync(),
    asyncHelper.getFullEnvAsync(),
  ])
  assert.equal(asyncStub.calls.execSync.length, 0, 'async env must not call execSync')
  assert.equal(asyncStub.calls.exec.length, 2, 'concurrent calls share login-shell and npm-prefix probes')
  assert.deepEqual(first, syncEnv)
  assert.deepEqual(second, syncEnv)

  const syncAfterAsync = asyncHelper.getFullEnv()
  assert.equal(asyncStub.calls.execSync.length, 0, 'async probe result is reused by later sync getFullEnv')
  assert.equal(syncAfterAsync.PATH, syncEnv.PATH)
  assert.equal(syncAfterAsync.Path, syncEnv.Path)
})

test('resolveLoginShellPathAsync falls back identically when login shell fails', async () => {
  const syncStub = makeChildProcessStub({
    shellPath: SAMPLE_LOGIN_PATH,
    npmPrefix: SAMPLE_NPM_PREFIX,
    loginError: new Error('shell unavailable'),
  })
  const syncHelper = loadFreshHelper(syncStub)
  const syncResult = syncHelper.resolveLoginShellPath()

  const asyncStub = makeChildProcessStub({
    shellPath: SAMPLE_LOGIN_PATH,
    npmPrefix: SAMPLE_NPM_PREFIX,
    loginError: new Error('shell unavailable'),
  })
  const asyncHelper = loadFreshHelper(asyncStub)
  const asyncResult = await asyncHelper.resolveLoginShellPathAsync()
  assert.equal(asyncResult, syncResult)
  assert.equal(asyncStub.calls.execSync.length, 0)
})

test('getCommonGlobalBinDirsAsync preserves sync order and deduplicates', async () => {
  const syncStub = makeChildProcessStub({ shellPath: SAMPLE_LOGIN_PATH, npmPrefix: SAMPLE_NPM_PREFIX })
  const syncHelper = loadFreshHelper(syncStub)
  const syncDirs = syncHelper.getCommonGlobalBinDirs()

  const asyncStub = makeChildProcessStub({ shellPath: SAMPLE_LOGIN_PATH, npmPrefix: SAMPLE_NPM_PREFIX })
  const asyncHelper = loadFreshHelper(asyncStub)
  const asyncDirs = await asyncHelper.getCommonGlobalBinDirsAsync()
  assert.deepEqual(asyncDirs, syncDirs)
  assert.equal(asyncStub.calls.execSync.length, 0)
  assert.equal(new Set(asyncDirs).size, asyncDirs.length)
})
