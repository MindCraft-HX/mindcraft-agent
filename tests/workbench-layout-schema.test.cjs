'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { validateWorkbenchLayout } = require('../electron/workbench/layoutSchema')

function layout() {
  return {
    version: 1,
    revision: 1,
    orientation: 'horizontal',
    activeGroupId: 'group-primary',
    groups: [{ id: 'group-primary', size: 1, activeItemId: 'agent:codehub', itemIds: ['agent:codehub'] }],
    items: { 'agent:codehub': { type: 'agent', singleton: true } },
    inputDock: { expandedSizePx: 420 },
  }
}

test('accepts the minimal versioned Workbench descriptor', () => {
  assert.deepEqual(validateWorkbenchLayout(layout()), layout())
})

test('accepts v1/v2 (legacy) and v3 (current), rejects unknown versions (边界12-③/专注分栏)', () => {
  // v3 = 当前版本（专注分栏 + layout.ui）；v1/v2 = 旧默认载荷——迁移由 renderer
  // normalizeLayout 按版本完成，main 透传版本号不改写（否则 v3 写盘会被校验拒绝）
  const v3 = { ...layout(), version: 3 }
  assert.deepEqual(validateWorkbenchLayout(v3), v3)
  const v2 = { ...layout(), version: 2 }
  assert.deepEqual(validateWorkbenchLayout(v2), v2)
  assert.equal(validateWorkbenchLayout({ ...layout(), version: 4 }), null)
  assert.equal(validateWorkbenchLayout({ ...layout(), version: 0 }), null)
})

test('rejects unassigned, duplicate, and unsafe item descriptors', () => {
  const orphan = layout()
  orphan.items['note:orphan'] = { type: 'chat' }
  assert.equal(validateWorkbenchLayout(orphan), null)

  const duplicate = layout()
  duplicate.groups.push({ id: 'group-secondary', size: 0.4, activeItemId: 'agent:codehub', itemIds: ['agent:codehub'] })
  assert.equal(validateWorkbenchLayout(duplicate), null)

  const unsafe = layout()
  unsafe.items.constructor = { type: 'chat' }
  assert.equal(validateWorkbenchLayout(unsafe), null)
})
