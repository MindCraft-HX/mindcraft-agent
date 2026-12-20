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

test('accepts v1/v2/v3 (legacy) and v4 (current two-mode), accepts legacy standard input, rejects unknown versions', () => {
  // v4 = 当前版本（两种显式分屏模式 single/focus + layout.ui）；v1/v2/v3 = 旧载荷
  // ——迁移由 renderer normalizeLayout 按版本完成，main 透传版本号不改写
  // （否则 v4 写盘会被拒绝）。历史 v4 standard 仍须通过校验，避免旧盘文件在
  // main load 时被拒而回落 last-known-good/default（renderer 会归一为两种）。
  const v4 = { ...layout(), version: 4, ui: { splitMode: 'single', agentSidebar: 'auto', manualRatio: false } }
  assert.deepEqual(validateWorkbenchLayout(v4), v4)
  const v4Focus = { ...layout(), version: 4, ui: { splitMode: 'focus', agentSidebar: 'auto', manualRatio: false } }
  assert.deepEqual(validateWorkbenchLayout(v4Focus), v4Focus)
  const v4LegacyStandard = { ...layout(), version: 4, ui: { splitMode: 'standard', agentSidebar: 'auto', manualRatio: false } }
  assert.deepEqual(validateWorkbenchLayout(v4LegacyStandard), v4LegacyStandard)
  const v3 = { ...layout(), version: 3 }
  assert.deepEqual(validateWorkbenchLayout(v3), v3)
  const v3Auto = { ...layout(), version: 3, ui: { splitMode: 'auto', agentSidebar: 'auto', manualRatio: false } }
  assert.deepEqual(validateWorkbenchLayout(v3Auto), v3Auto)
  // v4 仍拒绝 auto（renderer normalize 输出显式 single/focus）
  assert.equal(validateWorkbenchLayout({ ...v4, ui: { ...v4.ui, splitMode: 'auto' } }), null)
  const v2 = { ...layout(), version: 2 }
  assert.deepEqual(validateWorkbenchLayout(v2), v2)
  assert.equal(validateWorkbenchLayout({ ...layout(), version: 5 }), null)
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
