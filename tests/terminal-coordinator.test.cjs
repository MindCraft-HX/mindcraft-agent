'use strict'

/**
 * nativeSurfaceCoordinator 纯逻辑契约（设计 6.3 末条）：
 * 最终可见性 = 全部 factor 为 true；show/hide/bounds/focus 携带单调
 * visibilityRevision + viewEpoch，迟到回调不得复活已隐藏视图。
 */

const assert = require('node:assert/strict')
const test = require('node:test')

const { createSurfaceCoordinator } = require('../electron/surfaces/nativeSurfaceCoordinator')

function createFakeAdapter() {
  const calls = []
  return {
    calls,
    setVisible(v) { calls.push(['setVisible', v]) },
    setBounds(b) { calls.push(['setBounds', b]) },
    removeView() { calls.push(['removeView']) },
    focus() { calls.push(['focus']) },
  }
}

function createHarness() {
  const coordinator = createSurfaceCoordinator()
  const adapter = createFakeAdapter()
  coordinator.registerSurface({ surfaceId: 's1', adapter, viewEpoch: 1 })
  return { coordinator, adapter }
}

test('factor 全 true 才可见；任一 false 即隐藏', () => {
  const { coordinator, adapter } = createHarness()
  const r1 = coordinator.submitDesiredState({
    surfaceId: 's1', viewEpoch: 1, visibilityRevision: 1,
    factors: { dockOpen: true, focused: true },
  })
  assert.deepEqual(r1, { applied: true, visible: true })
  const r2 = coordinator.submitDesiredState({
    surfaceId: 's1', viewEpoch: 1, visibilityRevision: 2,
    factors: { dockOpen: true, focused: false },
  })
  assert.deepEqual(r2, { applied: true, visible: false })
  assert.deepEqual(adapter.calls, [['setVisible', true], ['setVisible', false]])
})

test('A3-2 空 factors 不得可见（vacuously-true 已堵）', () => {
  const { coordinator, adapter } = createHarness()
  // 空 factors：every() 对空集 vacuous true 曾让 bounds-only 提交把 view
  // 转可见——现在必须有至少一个因子且全 true 才可见
  const r = coordinator.submitDesiredState({
    surfaceId: 's1', viewEpoch: 1, visibilityRevision: 1, factors: {}, bounds: { x: 0, y: 0, width: 800, height: 300 },
  })
  assert.deepEqual(r, { applied: true, visible: false })
  assert.deepEqual(adapter.calls, [['setBounds', { x: 0, y: 0, width: 800, height: 300 }]])
  // 全 false / 混合 false 也保持隐藏
  const r2 = coordinator.submitDesiredState({ surfaceId: 's1', viewEpoch: 1, visibilityRevision: 2, factors: { a: false, b: true } })
  assert.equal(r2.visible, false)
  assert.deepEqual(adapter.calls, [['setBounds', { x: 0, y: 0, width: 800, height: 300 }]])
})

test('可见性未变化时不重复调用 setVisible', () => {
  const { coordinator, adapter } = createHarness()
  coordinator.submitDesiredState({ surfaceId: 's1', viewEpoch: 1, visibilityRevision: 1, factors: { a: true } })
  coordinator.submitDesiredState({ surfaceId: 's1', viewEpoch: 1, visibilityRevision: 2, factors: { a: true, b: true } })
  assert.deepEqual(adapter.calls, [['setVisible', true]])
})

test('旧 revision / 旧 epoch 的迟到提交被丢弃', () => {
  const { coordinator, adapter } = createHarness()
  coordinator.submitDesiredState({ surfaceId: 's1', viewEpoch: 1, visibilityRevision: 5, factors: { a: true } })
  assert.equal(
    coordinator.submitDesiredState({ surfaceId: 's1', viewEpoch: 1, visibilityRevision: 4, factors: { a: false } }).reason,
    'stale-revision',
  )
  assert.equal(
    coordinator.submitDesiredState({ surfaceId: 's1', viewEpoch: 0, visibilityRevision: 6, factors: { a: false } }).reason,
    'stale-epoch',
  )
  assert.deepEqual(adapter.calls, [['setVisible', true]]) // 未复活、未翻转
})

test('bounds 校验：非法 bounds 不转发，合法 bounds 转发', () => {
  const { coordinator, adapter } = createHarness()
  coordinator.submitDesiredState({
    surfaceId: 's1', viewEpoch: 1, visibilityRevision: 1,
    factors: { a: true }, bounds: { x: 0, y: 100, width: 800, height: 300 },
  })
  coordinator.submitDesiredState({
    surfaceId: 's1', viewEpoch: 1, visibilityRevision: 2,
    factors: { a: true }, bounds: { x: -1, y: 0, width: 800, height: 300 },
  })
  coordinator.submitDesiredState({
    surfaceId: 's1', viewEpoch: 1, visibilityRevision: 3,
    factors: { a: true }, bounds: { x: 0, y: 0, width: 1.5, height: 300 },
  })
  assert.deepEqual(adapter.calls, [
    ['setBounds', { x: 0, y: 100, width: 800, height: 300 }],
    ['setVisible', true],
  ])
})

test('setSurfaceEpoch 重建：强制隐藏并重置 revision 计数', () => {
  const { coordinator, adapter } = createHarness()
  coordinator.submitDesiredState({ surfaceId: 's1', viewEpoch: 1, visibilityRevision: 3, factors: { a: true } })
  assert.equal(coordinator.setSurfaceEpoch({ surfaceId: 's1', viewEpoch: 2 }).applied, true)
  // 新 epoch 从 revision 1 重新开始可用
  const r = coordinator.submitDesiredState({ surfaceId: 's1', viewEpoch: 2, visibilityRevision: 1, factors: { a: true } })
  assert.equal(r.applied, true)
  assert.deepEqual(adapter.calls, [['setVisible', true], ['setVisible', false], ['setVisible', true]])
  // 旧 epoch 提交失效
  assert.equal(
    coordinator.submitDesiredState({ surfaceId: 's1', viewEpoch: 1, visibilityRevision: 9, factors: { a: true } }).reason,
    'stale-epoch',
  )
})

test('focus 只在可见时生效；unregister 调 removeView 且后续提交失效', () => {
  const { coordinator, adapter } = createHarness()
  assert.equal(coordinator.focusSurface({ surfaceId: 's1', viewEpoch: 1 }).reason, 'not-visible')
  coordinator.submitDesiredState({ surfaceId: 's1', viewEpoch: 1, visibilityRevision: 1, factors: { a: true } })
  assert.equal(coordinator.focusSurface({ surfaceId: 's1', viewEpoch: 1 }).applied, true)
  assert.equal(coordinator.focusSurface({ surfaceId: 's1', viewEpoch: 2 }).reason, 'stale-epoch')

  coordinator.unregisterSurface('s1')
  assert.equal(coordinator.submitDesiredState({ surfaceId: 's1', viewEpoch: 1, visibilityRevision: 2, factors: { a: true } }).reason, 'unknown-surface')
  assert.deepEqual(adapter.calls.at(-2), ['focus'])
  assert.deepEqual(adapter.calls.at(-1), ['removeView'])
})
