'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-codex-environment-async-'))
const executableName = process.platform === 'win32' ? 'codex.cmd' : 'codex'
const executablePath = path.join(SANDBOX, executableName)
fs.writeFileSync(executablePath, '#!/bin/sh\nexit 0\n', 'utf8')

const ENVIRONMENT_PATH = require.resolve('../packages/agent/electron/codex/environment.js')
const SHELL_PATH_HELPER_PATH = require.resolve('../packages/agent/electron/shared/shellPathHelper.js')
const CAPABILITIES_PATH = require.resolve('../packages/agent/electron/codex/cliCapabilities.js')

function loadEnvironment({ shellStub, childProcessStub, capabilitiesStub }) {
  delete require.cache[ENVIRONMENT_PATH]
  const originalLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'child_process') return childProcessStub
    const resolved = Module._resolveFilename(request, parent, isMain)
    if (resolved === SHELL_PATH_HELPER_PATH) return shellStub
    if (resolved === CAPABILITIES_PATH) return capabilitiesStub
    return originalLoad.apply(this, arguments)
  }
  try {
    return require(ENVIRONMENT_PATH)
  } finally {
    Module._load = originalLoad
  }
}

test.after(() => {
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }) } catch (_) {}
})

test('findGlobalCodexPathAsync uses async env/login helpers and never calls sync shell probes', async () => {
  const calls = { syncEnv: 0, syncLogin: 0, asyncEnv: 0, asyncLogin: 0 }
  const shellStub = {
    getFullEnv: () => { calls.syncEnv += 1; return { PATH: '' } },
    getFullEnvAsync: async () => {
      calls.asyncEnv += 1
      return { PATH: SANDBOX, Path: SANDBOX }
    },
    getEnvWithNodePath: () => ({ PATH: '', Path: '' }),
    resolveLoginShellPath: () => { calls.syncLogin += 1; return '' },
    resolveLoginShellPathAsync: async () => { calls.asyncLogin += 1; return '' },
  }
  const execCalls = []
  const childProcessStub = {
    execFile(command, args, options, callback) {
      execCalls.push({ command, args })
      setImmediate(() => callback(null, '', ''))
    },
    execFileSync() {
      throw new Error('sync executable probe must not be used by findGlobalCodexPathAsync')
    },
  }
  const capabilitiesStub = {
    clearCodexCliCapabilitiesCache() {},
    getCodexCliCapabilities: async () => ({ version: '0.0.0', capabilities: {}, compatible: true }),
  }
  const environment = loadEnvironment({ shellStub, childProcessStub, capabilitiesStub })
  const found = await environment.findGlobalCodexPathAsync()
  assert.equal(found, executablePath)
  assert.equal(calls.syncEnv, 0)
  assert.equal(calls.syncLogin, 0)
  assert.equal(calls.asyncEnv, 1)
  assert.equal(calls.asyncLogin, 1)
  assert.ok(execCalls.length >= 1)
})
