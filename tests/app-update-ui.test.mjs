import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import {
  useAppUpdater,
  formatUpdateCheckTime,
} from '../packages/agent/src/components/agentCommon/composables/useAppUpdater.js'
import { antigravityEventsToMessages } from '../packages/agent/src/components/antigravity/utils/historyEvents.mjs'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate, compileStyle } = require('vue/compiler-sfc')

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8')

function createMockUpdaterApi(overrides = {}) {
  const listeners = new Set()
  const calls = {
    getAppVersion: 0,
    getAppUpdateStatus: 0,
    checkForUpdates: 0,
    downloadUpdate: 0,
    installUpdate: 0,
    listenerRegisteredBeforeAsync: false,
  }
  const emit = (payload) => {
    for (const fn of [...listeners]) fn(payload)
  }
  const api = {
    onAppUpdateStatus(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    async getAppVersion() {
      calls.getAppVersion += 1
      if (listeners.size > 0) calls.listenerRegisteredBeforeAsync = true
      return overrides.version ?? '1.5.0'
    },
    async getAppUpdateStatus() {
      calls.getAppUpdateStatus += 1
      if (typeof overrides.getAppUpdateStatus === 'function') {
        return overrides.getAppUpdateStatus()
      }
      return overrides.initialStatus ?? { state: 'not-available', checkId: 1, checkedAt: 1000, dev: false }
    },
    async checkForUpdates() {
      calls.checkForUpdates += 1
      if (typeof overrides.checkForUpdates === 'function') {
        return overrides.checkForUpdates(emit)
      }
      emit({ state: 'checking', checkId: 2, checkedAt: Date.now() })
      emit({ state: 'not-available', checkId: 2, checkedAt: Date.now(), dev: false, error: '' })
      return { ok: true, checkId: 2 }
    },
    async downloadUpdate() {
      calls.downloadUpdate += 1
      if (typeof overrides.downloadUpdate === 'function') {
        return overrides.downloadUpdate(emit)
      }
      return { success: true }
    },
    installUpdate() {
      calls.installUpdate += 1
    },
  }
  return { api, emit, calls, listeners }
}

test('useAppUpdater registers status listener synchronously before initial async IPC and preserves manual check visibility', async () => {
  const { api, calls } = createMockUpdaterApi({
    checkForUpdates(emit) {
      // Simulate synchronous / near-instant response (like dev/testing or fast CDN)
      emit({ state: 'checking', checkId: 2, checkedAt: 2000 })
      emit({ state: 'not-available', checkId: 2, checkedAt: 2010, dev: false, error: '' })
      return { ok: true, checkId: 2 }
    },
  })

  const updater = useAppUpdater({ api, minCheckDisplayMs: 40, watchdogMs: 500 })
  updater.start()

  assert.equal(calls.listenerRegisteredBeforeAsync, true, 'listener must register synchronously before getAppVersion runs')

  // Immediately trigger manual check; even when main responds synchronously, UI stays in checking for minCheckDisplayMs
  const checkPromise = updater.checkForUpdate()
  assert.equal(updater.updateState.value, 'checking')
  await checkPromise
  assert.equal(updater.updateState.value, 'checking', 'fast reply must not flicker away in 0ms')

  await new Promise(resolve => setTimeout(resolve, 65))
  assert.equal(updater.updateState.value, 'not-available')
  assert.equal(updater.manualCheckFeedback.value, 'up-to-date')
  assert.equal(updater.checkedAt.value, 2010)
  assert.match(formatUpdateCheckTime(updater.checkedAt.value), /^\d{2}:\d{2}:\d{2}$/)

  updater.stop()
})

test('useAppUpdater prevents slow initial snapshot from clobbering an active manual check and ignores stale checkIds', async () => {
  let resolveSnapshot
  const { api, emit } = createMockUpdaterApi({
    getAppUpdateStatus: () => new Promise(resolve => { resolveSnapshot = resolve }),
    checkForUpdates(send) {
      send({ state: 'checking', checkId: 5, checkedAt: 5000 })
      return { ok: true, checkId: 5 }
    },
  })

  const updater = useAppUpdater({ api, minCheckDisplayMs: 0, watchdogMs: 500 })
  updater.start()

  await updater.checkForUpdate()
  assert.equal(updater.updateState.value, 'checking')

  // Slow initial snapshot arrives while manual check is in flight — must be ignored
  resolveSnapshot({ state: 'not-available', checkId: 1, checkedAt: 1000, dev: false })
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(updater.updateState.value, 'checking')

  // Stale event from checkId 4 — must be ignored
  emit({ state: 'error', checkId: 4, error: 'old error' })
  assert.equal(updater.updateState.value, 'checking')

  // Matching event from checkId 5 — must apply and expose version/release notes
  emit({
    state: 'available',
    checkId: 5,
    checkedAt: 5100,
    version: '1.5.1',
    releaseNotes: 'Bug fixes',
    force: false,
    error: '',
  })
  assert.equal(updater.updateState.value, 'available')
  assert.equal(updater.newVersion.value, '1.5.1')
  assert.equal(updater.releaseNotes.value, 'Bug fixes')
  assert.equal(updater.manualCheckFeedback.value, 'available')

  // Download -> progress -> downloaded -> install
  const dlRes = await updater.downloadUpdate()
  assert.equal(dlRes.success, true)
  assert.equal(updater.updateState.value, 'downloading')
  emit({ state: 'downloading', progress: 42 })
  assert.equal(updater.downloadProgress.value, 42)
  emit({ state: 'downloaded', version: '1.5.1', progress: 100 })
  assert.equal(updater.updateState.value, 'downloaded')

  updater.stop()
})

test('useAppUpdater surfaces dev-mode feedback, error details, and watchdog timeout cleanly', async () => {
  const { api } = createMockUpdaterApi({
    checkForUpdates(emit) {
      emit({ state: 'not-available', checkId: 2, checkedAt: 2200, dev: true, error: '' })
      return { ok: true, checkId: 2 }
    },
  })
  const devUpdater = useAppUpdater({ api, minCheckDisplayMs: 0, watchdogMs: 500 })
  devUpdater.start()
  await devUpdater.checkForUpdate()
  assert.equal(devUpdater.updateState.value, 'not-available')
  assert.equal(devUpdater.isDevMode.value, true)
  assert.equal(devUpdater.manualCheckFeedback.value, 'dev-mode')
  devUpdater.stop()

  // Hanging IPC hits watchdog timeout instead of remaining stuck forever
  const hanging = createMockUpdaterApi({
    checkForUpdates: () => ({ ok: true, checkId: 9 }),
  })
  const timeoutUpdater = useAppUpdater({ api: hanging.api, minCheckDisplayMs: 0, watchdogMs: 35 })
  timeoutUpdater.start()
  await timeoutUpdater.checkForUpdate()
  assert.equal(timeoutUpdater.updateState.value, 'checking')
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(timeoutUpdater.updateState.value, 'error')
  assert.equal(timeoutUpdater.errorMessage.value, 'Update check timed out')
  assert.equal(timeoutUpdater.manualCheckFeedback.value, 'error')
  timeoutUpdater.stop()
})

test('Home.vue and SystemSettings.vue share useAppUpdater, keep home update entry visible and unclipped, and compile cleanly', () => {
  const home = read('src/views/Home.vue')
  const systemSettings = read('packages/agent/src/components/agentCommon/components/SystemSettings.vue')
  const autoUpdate = read('electron/mainModules/autoUpdate.js')
  const zh = JSON.parse(read('src/locales/zh-CN.json'))
  const en = JSON.parse(read('src/locales/en.json'))

  // Shared composable wiring
  assert.match(home, /useAppUpdater/)
  assert.match(systemSettings, /useAppUpdater/)
  assert.match(home, /data-testid="home-check-update-btn"/)
  assert.match(systemSettings, /data-testid="settings-check-update-btn"/)

  // Home footer must never be clipped by content-layout overflow:hidden and button must stay visible in not-available
  assert.match(home, /\.home-page\s*\{[\s\S]*box-sizing:\s*border-box/)
  assert.match(home, /\.home-page\s*\{[\s\S]*min-height:\s*0/)
  assert.match(home, /v-if="updateState === 'idle' \|\| updateState === 'not-available'"/)
  assert.doesNotMatch(home, /updateState === 'not-available' && !isDevMode/, 'home update button must not vanish in dev/beta mode')

  // Main updater broadcasts safely and handles checkForUpdates() promise null/rejection
  assert.match(autoUpdate, /function\s+sendToWindows/)
  assert.match(autoUpdate, /result === null && updateCheckInFlight/)

  // Symmetric i18n keys
  assert.ok(zh.settings.appUpToDateCheckedAt && en.settings.appUpToDateCheckedAt)
  assert.ok(zh.settings.devModeUpdateHint && en.settings.devModeUpdateHint)

  // Both SFCs compile cleanly
  for (const rel of [
    'src/views/Home.vue',
    'packages/agent/src/components/agentCommon/components/SystemSettings.vue',
  ]) {
    const source = read(rel)
    const { descriptor, errors } = parse(source, { filename: rel })
    assert.deepEqual(errors, [], `${rel} parse errors`)
    const script = compileScript(descriptor, { id: rel })
    const tpl = compileTemplate({
      source: descriptor.template.content,
      filename: rel,
      id: rel,
      compilerOptions: { bindingMetadata: script.bindings },
    })
    assert.deepEqual(tpl.errors, [], `${rel} template compile errors`)
    for (const style of descriptor.styles) {
      const compiledStyle = compileStyle({
        source: style.content,
        filename: rel,
        id: rel,
        scoped: Boolean(style.scoped),
        preprocessLang: style.lang || 'css',
        preprocessOptions: { loadPaths: [path.dirname(path.join(ROOT, rel))] },
      })
      assert.deepEqual(compiledStyle.errors, [], `${rel} style compile errors`)
    }
  }
})

test('antigravityEventsToMessages strips leaked AGY <SYSTEM_MESSAGE> notice events as defense in depth', () => {
  let id = 0
  const messages = antigravityEventsToMessages([
    {
      type: 'system',
      subtype: 'notice',
      message: {
        content: [{
          type: 'text',
          text: 'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] sender=conv/task-1012 content=done\n</SYSTEM_MESSAGE>',
        }],
      },
    },
    {
      type: 'assistant',
      message: { content: [{ type: 'text', text: '正常回复' }] },
    },
  ], { nextMsgId: () => ++id })

  assert.equal(messages.length, 1)
  assert.equal(messages[0].role, 'assistant')
  assert.equal(messages[0].text, '正常回复')
})
