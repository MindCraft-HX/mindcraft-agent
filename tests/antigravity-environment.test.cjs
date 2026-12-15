'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const {
  getDefaultAntigravityExecutablePath,
  withDefaultInstallInPath,
  createAntigravityEnvironment,
} = require('../packages/agent/electron/antigravity/environment')

test('environment: probes the official LOCALAPPDATA install path before PATH', async () => {
  const localAppData = 'C:\\Users\\test\\AppData\\Local'
  const expected = path.join(localAppData, 'agy', 'bin', 'agy.exe')
  assert.equal(getDefaultAntigravityExecutablePath({ platform: 'win32', processEnv: { LOCALAPPDATA: localAppData } }), expected)
  const env = withDefaultInstallInPath({ Path: 'C:\\tools' }, { platform: 'win32', processEnv: { LOCALAPPDATA: localAppData } })
  assert.ok(env.Path.startsWith(path.join(localAppData, 'agy', 'bin')))

  const existing = new Set([expected])
  const calls = []
  const environment = createAntigravityEnvironment({
    platform: 'win32',
    processEnv: { LOCALAPPDATA: localAppData },
    fsImpl: { existsSync: file => existing.has(file) },
    execFileSyncImpl(command, args) {
      calls.push([command, args])
      return '1.5.31\n'
    },
    getFullEnv: () => ({ Path: 'C:\\tools' }),
    getEnvWithNodePath: () => ({ Path: 'C:\\tools' }),
    resolveLoginShellPath: () => '',
  })
  assert.equal(environment.findGlobalPath(), expected)
  assert.equal(calls[0][0], expected)
  assert.deepEqual(calls[0][1], ['--version'])
  assert.equal(await environment.findGlobalPathAsync(), expected)
})

test('environment: configured executable has priority and cache can be cleared', () => {
  const custom = 'D:\\custom\\agy.exe'
  const existing = new Set([custom])
  const conf = { get: key => key === 'antigravityExecutablePath' ? custom : '' }
  const environment = createAntigravityEnvironment({
    platform: 'win32', processEnv: {},
    fsImpl: { existsSync: file => existing.has(file) },
    execFileSyncImpl: () => 'agy 1.5.31',
    getFullEnv: () => ({}), getEnvWithNodePath: () => ({}), resolveLoginShellPath: () => '',
  })
  environment.setConfRef(conf)
  assert.equal(environment.findGlobalPath(), custom)
  assert.equal(environment.getConfiguredPath(), custom)
  existing.clear()
  assert.equal(environment.findGlobalPath(), custom, 'positive result is cached')
  environment.clearGlobalPathCache()
  assert.equal(environment.findGlobalPath(), null)
})
