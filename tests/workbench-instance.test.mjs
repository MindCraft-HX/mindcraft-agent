import test from 'node:test'
import assert from 'node:assert/strict'

import {
  WORKBENCH_UI_FLAG,
  resolveWorkbenchUiEnabled,
  isWorkbenchUiEnabled,
} from '../src/workbench/workbenchFeatureFlag.mjs'
import {
  getWorkbench,
  __resetWorkbenchInstanceForTests,
} from '../src/workbench/workbenchInstance.mjs'

test('feature flag defaults to ON and only explicit "0" disables it (边界15)', () => {
  // 边界15（验收发货）：默认翻转为开启——打包/开发不再需要任何环境变量
  assert.equal(resolveWorkbenchUiEnabled(undefined), true)
  assert.equal(resolveWorkbenchUiEnabled({}), true)
  assert.equal(resolveWorkbenchUiEnabled({ VITE_WORKBENCH_UI: 'true' }), true)
  assert.equal(resolveWorkbenchUiEnabled({ VITE_WORKBENCH_UI: '1' }), true)
  assert.equal(resolveWorkbenchUiEnabled({ VITE_WORKBENCH_UI: 0 }), true) // 非字符串 "0"
  assert.equal(resolveWorkbenchUiEnabled({ VITE_WORKBENCH_UI: '0' }), false)
  // node 环境无 import.meta.env，生产读取同为默认开启
  assert.equal(isWorkbenchUiEnabled(), true)
})

test('feature flag registration stays complete (design 10.0)', () => {
  // 每个 flag 必须登记 owner/默认值/启用条件/回滚行为/删除阶段，不得裸奔
  for (const field of ['key', 'owner', 'defaultValue', 'source', 'enableCondition', 'rollback', 'deleteAfter']) {
    assert.ok(WORKBENCH_UI_FLAG[field] !== undefined && WORKBENCH_UI_FLAG[field] !== '', `flag missing ${field}`)
  }
  assert.equal(WORKBENCH_UI_FLAG.defaultValue, true) // 边界15 翻转
})

test('instance assembles store+registry once and wires the typed persistence bridge', async () => {
  __resetWorkbenchInstanceForTests()
  const calls = { load: 0, save: 0 }
  globalThis.window = {
    electronAPI: {
      loadWorkbenchLayout: async () => { calls.load += 1; return { ok: true, windowInstanceId: 'win-t', layout: null } },
      saveWorkbenchLayout: async () => { calls.save += 1; return { saved: true } },
    },
  }
  try {
    const first = getWorkbench()
    const second = getWorkbench()
    assert.equal(first, second) // 单例
    assert.ok(first.store && first.registry)

    const snap = await first.store.boot()
    assert.equal(snap.status, 'ready')
    assert.equal(snap.windowInstanceId, 'win-t')
    assert.equal(calls.load, 1)
  } finally {
    delete globalThis.window
    __resetWorkbenchInstanceForTests()
  }
})

test('instance without a preload bridge degrades the store to memory-only', async () => {
  __resetWorkbenchInstanceForTests()
  globalThis.window = { electronAPI: {} } // 桥缺失
  try {
    const { store } = getWorkbench()
    const snap = await store.boot()
    assert.equal(snap.status, 'degraded')
    // 降级下布局仍可用
    store.open('note:a', { type: 'chat', resourceId: 'D:/a.md' })
    const layout = store.getSnapshot().layout
    assert.equal(layout.groups.length, 2)
    assert.deepEqual(layout.groups[0].itemIds, ['agent:codehub'])
    assert.equal(layout.groups[1].itemIds.includes('note:a'), true)
    assert.equal(layout.ui.layoutMode, 'split')
  } finally {
    delete globalThis.window
    __resetWorkbenchInstanceForTests()
  }
})
