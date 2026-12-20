import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'

import { codeBuddyPanelProfile } from '../packages/agent/src/components/codeBuddy/panelProfile.mjs'
import { claudePanelProfile } from '../packages/agent/src/components/claudeCode/panelProfile.mjs'
import { codexPanelProfile } from '../packages/agent/src/components/codeX/panelProfile.mjs'
import { antigravityPanelProfile } from '../packages/agent/src/components/antigravity/panelProfile.mjs'
import {
  ENVIRONMENT_CACHE_TTL_MS,
  resetEnvironmentCache,
  useCliEnvironmentSetting,
} from '../packages/agent/src/components/agentCommon/composables/useCliEnvironmentSetting.js'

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

// ── 环境检测缓存 ───────────────────────────────────────────────────────────────

const envTick = () => new Promise(resolve => setImmediate(resolve))

function withFakeWindow(t, electronAPI) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  globalThis.window = { electronAPI }
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else delete globalThis.window
  })
}

test('environment cache: switching back to a provider shows the cached result immediately without loading or re-probing', async (t) => {
  resetEnvironmentCache()
  t.after(() => resetEnvironmentCache())
  const calls = []
  withFakeWindow(t, {
    codebuddyCheckEnvironment: async force => {
      calls.push(['check', force])
      return environmentResult({ version: calls.length > 1 ? '2.186.0' : '2.185.0' })
    },
    codebuddyGetExecutablePath: async () => 'D:/cli/codebuddy.cmd',
  })
  const tFn = (key, values = {}) => `${key} ${JSON.stringify(values)}`
  const message = { success() {}, error() {}, warning() {}, info() {} }
  const create = () => useCliEnvironmentSetting({ profile, confirm: null, t: tFn, message })

  const first = create()
  first.open()
  assert.equal(first.envChecking.value, true, '首次没有缓存时显示加载')
  await envTick()
  assert.equal(first.envChecking.value, false)
  assert.equal(first.cli.value.version, '2.185.0')
  assert.equal(calls.length, 1)

  // 切换走再切回 / 重开设置页：新实例直接拿到缓存结果，不转圈也不重新检测。
  const second = create()
  assert.equal(second.envChecking.value, false)
  assert.equal(second.envStatus.value?.codebuddy.installed, true)
  assert.equal(second.cli.value.version, '2.185.0')
  assert.equal(second.customExePath.value, 'D:/cli/codebuddy.cmd')
  second.open()
  assert.equal(second.envChecking.value, false)
  await envTick()
  assert.equal(calls.length, 1, '命中缓存时不再调用环境检测')
  assert.equal(second.envChecking.value, false)

  // 手动 ↻ 才重新检测（默认 force=true），并写回缓存供后续实例使用。
  const refreshed = second.refreshEnvironment()
  assert.equal(second.envChecking.value, true, '手动刷新有加载反馈')
  await refreshed
  assert.deepEqual(calls.at(-1), ['check', true])
  assert.equal(second.envChecking.value, false)
  assert.equal(second.cli.value.version, '2.186.0')

  const third = create()
  assert.equal(third.cli.value.version, '2.186.0', '新实例拿到手动刷新后的缓存')
  third.open()
  await envTick()
  assert.equal(calls.length, 2)

  // 不同 Provider 的缓存按 resultKey 隔离。
  const otherProfile = { ...profile, resultKey: 'other-provider', cliName: 'Other CLI' }
  const otherCalls = []
  globalThis.window.electronAPI.codebuddyCheckEnvironment = async force => {
    otherCalls.push(['check', force])
    return {
      node: { installed: true, version: 'v22.11.0', compatible: true },
      npm: { installed: true, version: '10.9.0' },
      'other-provider': { installed: true, version: '9.9.9', path: 'D:/other/cli.cmd' },
    }
  }
  globalThis.window.electronAPI.codebuddyGetExecutablePath = async () => 'D:/other/cli.cmd'
  const other = useCliEnvironmentSetting({ profile: otherProfile, confirm: null, t: tFn, message })
  assert.equal(other.envStatus.value, null, '另一家不共用上一家的缓存')
  other.open()
  await envTick()
  assert.equal(otherCalls.length, 1)
  assert.equal(other.cli.value.version, '9.9.9')
  resetEnvironmentCache()
})

test('environment cache: expired results still render at once, then refresh silently in the background', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] })
  resetEnvironmentCache()
  t.after(() => resetEnvironmentCache())
  const calls = []
  let pending = null
  withFakeWindow(t, {
    codebuddyCheckEnvironment: async force => {
      calls.push(['check', force])
      if (calls.length === 1) return environmentResult({ version: '2.185.0' })
      return new Promise(resolve => { pending = resolve })
    },
    codebuddyGetExecutablePath: async () => 'D:/cli/codebuddy.cmd',
  })
  const tFn = (key, values = {}) => `${key} ${JSON.stringify(values)}`
  const message = { success() {}, error() {}, warning() {}, info() {} }
  const create = () => useCliEnvironmentSetting({ profile, confirm: null, t: tFn, message })

  const first = create()
  first.open()
  await envTick()
  assert.equal(first.cli.value.version, '2.185.0')
  assert.equal(calls.length, 1)

  t.mock.timers.tick(ENVIRONMENT_CACHE_TTL_MS + 1)

  const second = create()
  assert.equal(second.cli.value.version, '2.185.0', '过期缓存仍然先直接显示')
  second.open()
  // 过期触发后台重测：界面保持在缓存结果，不切回 loading。
  assert.equal(second.envChecking.value, false)
  assert.equal(second.cli.value.version, '2.185.0')
  assert.equal(calls.length, 2)
  assert.equal(calls[1][1], true, '过期后的后台复查强制重新探测')
  assert.equal(second.envChecking.value, false)

  pending(environmentResult({ version: '2.186.0' }))
  await envTick()
  assert.equal(second.envChecking.value, false)
  assert.equal(second.cli.value.version, '2.186.0', '后台结果静默替换')
  resetEnvironmentCache()
})

test('environment cache works identically for all four provider profiles', async (t) => {
  resetEnvironmentCache()
  const profiles = [
    claudePanelProfile.settings.environment,
    codexPanelProfile.settings.environment,
    codeBuddyPanelProfile.settings.environment,
    antigravityPanelProfile.settings.environment,
  ]
  const tFn = (key, values = {}) => `${key} ${JSON.stringify(values)}`
  const message = { success() {}, error() {}, warning() {}, info() {} }

  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else delete globalThis.window
    resetEnvironmentCache()
  })
  for (const envProfile of profiles) {
    const calls = []
    globalThis.window = {
      electronAPI: {
        [envProfile.ipc.checkEnvironment]: async force => {
          calls.push(['check', force])
          return {
            node: { installed: true, version: 'v22.11.0', compatible: true },
            npm: { installed: true, version: '10.9.0' },
            [envProfile.resultKey]: { installed: true, version: '1.2.3', path: `D:/${envProfile.resultKey}/cli.cmd` },
          }
        },
        [envProfile.ipc.getExecutablePath]: async () => `D:/${envProfile.resultKey}/cli.cmd`,
      },
    }
    const first = useCliEnvironmentSetting({ profile: envProfile, confirm: null, t: tFn, message })
    first.open()
    await envTick()
    assert.equal(calls.length, 1, `${envProfile.resultKey} 首次检测`)
    const second = useCliEnvironmentSetting({ profile: envProfile, confirm: null, t: tFn, message })
    second.open()
    await envTick()
    assert.equal(second.envChecking.value, false, `${envProfile.resultKey} 命中缓存不转圈`)
    assert.equal(second.cli.value.version, '1.2.3', `${envProfile.resultKey} 显示缓存结果`)
    assert.equal(calls.length, 1, `${envProfile.resultKey} 命中缓存不重复检测`)
  }
  resetEnvironmentCache()
})
