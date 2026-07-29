import test from 'node:test'
import assert from 'node:assert/strict'

import { createWorkbenchStore } from '../src/workbench/workbenchStore.mjs'
import { createDefaultLayout, openItem } from '../src/workbench/layoutModel.mjs'

/** 手动时钟：测试完全控制 debounce 触发时机。 */
function createManualScheduler() {
  const pending = new Map()
  let seq = 0
  return {
    scheduler: {
      setTimeout: (fn) => {
        const handle = ++seq
        pending.set(handle, fn)
        return handle
      },
      clearTimeout: handle => pending.delete(handle),
    },
    runAll() {
      const fns = [...pending.values()]
      pending.clear()
      for (const fn of fns) fn()
    },
    get size() { return pending.size },
  }
}

function createPersistence({ loadResult, saveResults = [] } = {}) {
  const calls = { load: 0, save: [] }
  return {
    calls,
    async load() {
      calls.load += 1
      if (loadResult instanceof Error) throw loadResult
      return loadResult ?? { ok: true, windowInstanceId: 'win-1', layout: null }
    },
    async save(payload) {
      calls.save.push(payload)
      const next = saveResults.length > 1 ? saveResults.shift() : saveResults[0]
      return next ?? { saved: true, layout: payload.layout }
    },
  }
}

const DOC = { type: 'document', resourceId: 'D:/repo/README.md' }

test('boot loads persisted layout and seeds windowInstanceId', async () => {
  const persisted = openItem(createDefaultLayout(), 'document:readme', DOC, { target: 'beside' })
  const persistence = createPersistence({ loadResult: { ok: true, windowInstanceId: 'win-9', layout: persisted } })
  const store = createWorkbenchStore({ persistence })
  const snap = await store.boot()

  assert.equal(snap.status, 'ready')
  assert.equal(snap.windowInstanceId, 'win-9')
  assert.equal(snap.layout.groups.length, 2)
  assert.equal(snap.dirty, false)
})

test('boot without persistence or with rejected load degrades to memory-only', async () => {
  const noBridge = createWorkbenchStore({ persistence: null })
  assert.equal((await noBridge.boot()).status, 'degraded')

  const failing = createWorkbenchStore({ persistence: createPersistence({ loadResult: { ok: false } }) })
  assert.equal((await failing.boot()).status, 'degraded')

  const throwing = createWorkbenchStore({ persistence: createPersistence({ loadResult: new Error('ipc down') }) })
  assert.equal((await throwing.boot()).status, 'degraded')

  // degraded 下布局 mutation 仍可用，但不触发任何持久化
  const persistence = createPersistence({ loadResult: { ok: false } })
  const store = createWorkbenchStore({ persistence })
  await store.boot()
  const snap = store.open('document:readme', DOC)
  assert.equal(snap.layout.groups[0].itemIds.includes('document:readme'), true)
  assert.equal(persistence.calls.save.length, 0)
})

test('concurrent boot() calls share a single persistence.load', async () => {
  const persistence = createPersistence()
  const store = createWorkbenchStore({ persistence })
  // 不 await 直接并发：两个调用都落在 booting 窗口内
  const [snapA, snapB] = await Promise.all([store.boot(), store.boot()])
  assert.equal(persistence.calls.load, 1)
  assert.equal(snapA.status, 'ready')
  assert.equal(snapB.status, 'ready')
  // boot 完成后 dispatch 立即可用（等待方不会吃到静默丢弃）
  const snap = store.open('document:readme', DOC)
  assert.equal(snap.layout.groups[0].itemIds.includes('document:readme'), true)
})

test('mutations notify subscribers once and schedule a debounced save', async () => {
  const clock = createManualScheduler()
  const persistence = createPersistence()
  const store = createWorkbenchStore({ persistence, scheduler: clock.scheduler })
  await store.boot()

  const seen = []
  store.subscribe(snap => seen.push(snap))

  store.open('document:readme', DOC, { target: 'beside' })
  assert.equal(seen.length, 1)
  assert.equal(clock.size, 1)

  // 同一 debounce 窗口内的第二个 mutation 合并为一次写盘
  store.resize(0.7)
  assert.equal(seen.length, 2)
  assert.equal(clock.size, 1)

  clock.runAll()
  await Promise.resolve()
  assert.equal(persistence.calls.save.length, 1)
  const payload = persistence.calls.save[0]
  assert.equal(payload.windowInstanceId, 'win-1')
  assert.equal(payload.revision, payload.layout.revision)
  assert.equal(payload.layout.groups[0].size, 0.7)
  assert.equal(store.getSnapshot().dirty, false)
})

test('no-op mutations neither notify nor persist', async () => {
  const clock = createManualScheduler()
  const persistence = createPersistence()
  const store = createWorkbenchStore({ persistence, scheduler: clock.scheduler })
  await store.boot()

  let notified = 0
  store.subscribe(() => { notified += 1 })
  store.close('document:missing') // 不存在的 item
  assert.equal(notified, 0)
  assert.equal(clock.size, 0)
})

test('write-failed keeps dirty and retries on the next schedule', async () => {
  const clock = createManualScheduler()
  const persistence = createPersistence({
    saveResults: [{ saved: false, reason: 'write-failed' }, { saved: true }],
  })
  const store = createWorkbenchStore({ persistence, scheduler: clock.scheduler })
  await store.boot()
  store.open('document:readme', DOC)

  clock.runAll()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(store.getSnapshot().dirty, true)
  assert.equal(store.getSnapshot().lastSaveError, 'write-failed')

  clock.runAll() // 自动重试
  await Promise.resolve()
  assert.equal(persistence.calls.save.length, 2)
  assert.equal(store.getSnapshot().dirty, false)
  assert.equal(store.getSnapshot().lastSaveError, null)
})

test('stale-revision rebases from main instead of overwriting newer state', async () => {
  const clock = createManualScheduler()
  const newerLayout = openItem(createDefaultLayout(), 'document:other', { type: 'document', resourceId: 'D:/repo/other.md' })
  newerLayout.revision = 7
  const persistence = createPersistence({
    saveResults: [{ saved: false, reason: 'stale-revision' }],
    loadResult: { ok: true, windowInstanceId: 'win-2', layout: newerLayout },
  })
  const store = createWorkbenchStore({ persistence, scheduler: clock.scheduler })
  await store.boot()
  store.open('document:readme', DOC)

  clock.runAll()
  await Promise.resolve()
  await Promise.resolve()

  const snap = store.getSnapshot()
  assert.equal(snap.dirty, false)
  assert.equal(snap.layout.revision, 7) // 采用 main 的更新布局
  assert.equal(snap.layout.groups[0].itemIds.includes('document:other'), true)
  assert.equal(snap.layout.groups[0].itemIds.includes('document:readme'), false) // 本地未落盘改动被丢弃
  assert.equal(clock.size, 0) // rebase 后不自动重试，避免死循环
})

test('stale-window disables further saves but keeps the layout usable', async () => {
  const clock = createManualScheduler()
  const persistence = createPersistence({ saveResults: [{ saved: false, reason: 'stale-window' }] })
  const store = createWorkbenchStore({ persistence, scheduler: clock.scheduler })
  await store.boot()
  store.open('document:readme', DOC)

  clock.runAll()
  await Promise.resolve()
  assert.equal(store.getSnapshot().lastSaveError, 'stale-window')

  store.move('document:readme', 'group-secondary') // 仍可用：文档移到新 secondary
  assert.equal(store.getSnapshot().layout.groups.length, 2)
  assert.equal(store.getSnapshot().layout.groups[1].itemIds.includes('document:readme'), true)
  clock.runAll()
  await Promise.resolve()
  assert.equal(persistence.calls.save.length, 1) // 不再写盘
})

test('mutation during an in-flight save triggers a follow-up flush', async () => {
  const clock = createManualScheduler()
  let releaseSave
  const persistence = {
    calls: { save: [] },
    async load() { return { ok: true, windowInstanceId: 'win-1', layout: null } },
    async save(payload) {
      this.calls.save.push(payload)
      await new Promise(resolve => { releaseSave = resolve })
      return { saved: true, layout: payload.layout }
    },
  }
  const store = createWorkbenchStore({ persistence, scheduler: clock.scheduler })
  await store.boot()
  store.open('document:readme', DOC, { target: 'beside' }) // 双 group，resize 才有意义
  clock.runAll()
  await Promise.resolve() // save 开始（in-flight）

  store.resize(0.7) // in-flight 期间的 mutation
  clock.runAll() // debounce 到时，但 save 未结束 → 不并发
  await Promise.resolve()
  assert.equal(persistence.calls.save.length, 1)

  releaseSave() // 第一轮完成
  await Promise.resolve()
  await Promise.resolve()
  clock.runAll() // 结尾安排的补轮
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(persistence.calls.save.length, 2)
  releaseSave() // 放行第二轮保存
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(store.getSnapshot().dirty, false)
})

test('dispose stops notifications and boot is idempotent', async () => {
  const persistence = createPersistence()
  const store = createWorkbenchStore({ persistence })
  await store.boot()
  await store.boot() // 幂等
  assert.equal(persistence.calls.load, 1)

  let notified = 0
  const dispose = store.subscribe(() => { notified += 1 })
  dispose()
  store.open('document:readme', DOC)
  assert.equal(notified, 0)
})
