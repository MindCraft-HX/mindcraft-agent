import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'

import { codeBuddyPanelProfile } from '../packages/agent/src/components/codeBuddy/panelProfile.mjs'
import { useCliEnvironmentSetting } from '../packages/agent/src/components/agentCommon/composables/useCliEnvironmentSetting.js'

const require = createRequire(import.meta.url)
const { parse, compileScript } = require('vue/compiler-sfc')
const profile = codeBuddyPanelProfile.settings.environment

function environmentResult(overrides = {}) {
  return {
    node: { installed: true, version: 'v22.11.0', compatible: true },
    npm: { installed: true, version: '10.9.0' },
    codebuddy: { installed: true, version: '2.185.0', path: 'D:/cli/codebuddy.cmd', ...overrides },
  }
}

test('CliEnvironmentSetting compiles without provider literals and APISetting delegates the environment block', () => {
  const filename = 'packages/agent/src/components/agentCommon/components/CliEnvironmentSetting.vue'
  const source = fs.readFileSync(filename, 'utf8')
  const { descriptor, errors } = parse(source, { filename })
  assert.deepEqual(errors, [])
  assert.ok(compileScript(descriptor, { id: 'cli-environment-setting-test' }))
  assert.doesNotMatch(source, /codebuddy|CodeBuddy|WorkBuddy/)
  assert.match(source, /useCliEnvironmentSetting/)
  assert.match(source, /profile\.cliName/)
  const behavior = fs.readFileSync('packages/agent/src/components/agentCommon/composables/useCliEnvironmentSetting.js', 'utf8')
  assert.match(behavior, /profile\.resultKey/)
  assert.match(behavior, /profile\.ipc\[name\]/)

  const setting = fs.readFileSync('packages/agent/src/components/codeBuddy/components/APISetting.vue', 'utf8')
  assert.match(setting, /<CliEnvironmentSetting/)
  assert.match(setting, /:profile="environmentProfile"/)
  assert.doesNotMatch(setting, /envStatus\.codebuddy/)
})

test('environment behavior probes once, renders CLI identity and saves paths through declared IPC', async (t) => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const calls = []
  globalThis.window = {
    electronAPI: {
      codebuddyCheckEnvironment: async force => { calls.push(['check', force]); return environmentResult() },
      codebuddyGetExecutablePath: async () => 'D:/cli/codebuddy.cmd',
      codebuddySetExecutablePath: async path => { calls.push(['set-path', path]); return { ok: true } },
      codebuddyBrowseExecutable: async () => null,
      codebuddyCheckLatestVersion: async () => { calls.push(['latest']); return { ok: true, version: '2.186.0' } },
      codebuddyInstallCli: async () => { calls.push(['install']); return { success: true } },
    },
  }
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else delete globalThis.window
  })
  const confirmations = []
  const messages = { success: [], error: [], warning: [] }
  const model = useCliEnvironmentSetting({
    profile,
    confirm: async options => { confirmations.push(options); return false },
    t: (key, values = {}) => `${key} ${JSON.stringify(values)}`,
    message: Object.fromEntries(Object.keys(messages).map(kind => [kind, text => messages[kind].push(text)])),
  })

  model.open()
  await new Promise(resolve => setImmediate(resolve))
  model.open()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.filter(call => call[0] === 'check').length, 1, '重复打开设置不重复首次探测')
  assert.equal(profile.cliName, 'CodeBuddy CLI')
  assert.equal(model.extractVersion(model.cli.value.version), '2.185.0')
  assert.equal(model.cli.value.path, 'D:/cli/codebuddy.cmd')

  model.customExePath.value = 'D:/custom/codebuddy.cmd'
  await model.saveExecutablePath()
  assert.ok(calls.some(call => call[0] === 'set-path' && call[1] === 'D:/custom/codebuddy.cmd'))
  assert.equal(calls.filter(call => call[0] === 'check').at(-1)[1], true, '保存路径后强制重测')

  await model.checkForUpdate()
  assert.ok(calls.some(call => call[0] === 'latest'))
  assert.equal(confirmations.length, 1)
  assert.match(confirmations[0].message, /2\.186\.0/)
  assert.equal(calls.some(call => call[0] === 'install'), false, '用户取消更新则不安装')
  assert.deepEqual(messages.error, [])
})

test('environment flags: npm row, path row and forced manual refresh default on and can be opted out', async (t) => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const calls = []
  globalThis.window = {
    electronAPI: {
      codebuddyCheckEnvironment: async force => { calls.push(['check', force]); return environmentResult() },
      codebuddyGetExecutablePath: async () => 'D:/cli/codebuddy.cmd',
      codebuddySetExecutablePath: async () => ({ ok: true }),
      codebuddyBrowseExecutable: async () => null,
      codebuddyCheckLatestVersion: async () => ({ ok: true, version: '2.186.0' }),
      codebuddyInstallCli: async () => ({ success: true }),
    },
  }
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else delete globalThis.window
  })
  const tFn = (key, values = {}) => `${key} ${JSON.stringify(values)}`
  const message = { success() {}, error() {}, warning() {}, info() {} }

  // 未声明时等同现状：npm/路径行都显示、手动 ↻ 强制重测。
  const defaults = useCliEnvironmentSetting({ profile, confirm: null, t: tFn, message })
  assert.equal(defaults.showNpm.value, true)
  assert.equal(defaults.showPathRow.value, true)
  defaults.refreshEnvironment()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls.at(-1), ['check', true])

  // 显式关闭：不显示 npm/路径行，手动 ↻ 不强制。
  const optedOut = useCliEnvironmentSetting({
    profile: { ...profile, showNpm: false, showPathRow: false, forceRefreshOnManual: false },
    confirm: null, t: tFn, message,
  })
  assert.equal(optedOut.showNpm.value, false)
  assert.equal(optedOut.showPathRow.value, false)
  optedOut.refreshEnvironment()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls.at(-1), ['check', false])

  const source = fs.readFileSync('packages/agent/src/components/agentCommon/components/CliEnvironmentSetting.vue', 'utf8')
  assert.match(source, /v-if="showNpm"/)
  assert.match(source, /v-if="showPathRow"/)
  assert.match(source, /@click="refreshEnvironment"/)
})
