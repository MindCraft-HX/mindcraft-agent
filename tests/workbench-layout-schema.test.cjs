'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { validateWorkbenchLayout } = require('../electron/workbench/layoutSchema')

function legacyLayout() {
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

function v5Layout() {
  return {
    version: 5,
    revision: 2,
    orientation: 'horizontal',
    activeGroupId: 'group-primary',
    groups: [
      { id: 'group-primary', size: 0.3, activeItemId: 'agent:codehub', itemIds: ['agent:codehub'] },
      { id: 'group-secondary', size: 0.7, activeItemId: 'document:home', itemIds: ['document:home'] },
    ],
    items: {
      'agent:codehub': { type: 'agent', singleton: true },
      'document:home': { type: 'document-home', singleton: true },
    },
    inputDock: { expandedSizePx: 420 },
    ui: { layoutMode: 'split', agentSidebar: 'auto', manualRatio: false },
  }
}

test('accepts the minimal versioned Workbench descriptor (legacy v1)', () => {
  assert.deepEqual(validateWorkbenchLayout(legacyLayout()), legacyLayout())
})

test('accepts v5 three-state ui (agent/split/content) and rejects missing/invalid ui', () => {
  const split = v5Layout()
  assert.deepEqual(validateWorkbenchLayout(split), split)
  for (const mode of ['agent', 'split', 'content']) {
    const candidate = v5Layout()
    candidate.ui.layoutMode = mode
    if (mode === 'agent') candidate.activeGroupId = 'group-primary'
    if (mode === 'content') candidate.activeGroupId = 'group-secondary'
    assert.deepEqual(validateWorkbenchLayout(candidate), candidate, `v5 ${mode} must pass`)
  }
  assert.equal(validateWorkbenchLayout({ ...v5Layout(), ui: undefined }), null)
  assert.equal(validateWorkbenchLayout({ ...v5Layout(), ui: { layoutMode: 'single', agentSidebar: 'auto', manualRatio: false } }), null)
  assert.equal(validateWorkbenchLayout({ ...v5Layout(), ui: { splitMode: 'focus', agentSidebar: 'auto', manualRatio: false } }), null)
  assert.equal(validateWorkbenchLayout({ ...v5Layout(), ui: { layoutMode: 'split', agentSidebar: 'nope', manualRatio: false } }), null)
  assert.equal(validateWorkbenchLayout({ ...v5Layout(), ui: { layoutMode: 'split', agentSidebar: 'auto', manualRatio: 'yes' } }), null)
})

test('enforces v5 strong invariant: primary is exactly agent:codehub; mode/group consistency', () => {
  // primary 混入内容 tab（旧形态）在 v5 拒绝，须先迁移
  const primaryContent = v5Layout()
  primaryContent.groups[0].itemIds = ['agent:codehub', 'document:home']
  primaryContent.groups[0].activeItemId = 'document:home'
  primaryContent.groups = [primaryContent.groups[0]]
  primaryContent.activeGroupId = 'group-primary'
  primaryContent.ui.layoutMode = 'agent'
  assert.equal(validateWorkbenchLayout(primaryContent), null)

  // primary.activeItemId 必须是 agent
  const wrongActive = v5Layout()
  wrongActive.groups[0].activeItemId = null
  assert.equal(validateWorkbenchLayout(wrongActive), null)

  // agent 模式 activeGroup 必须是 primary（双组布局也不得指向 secondary）
  const agentOnSecondary = v5Layout()
  agentOnSecondary.ui.layoutMode = 'agent'
  agentOnSecondary.activeGroupId = 'group-secondary'
  assert.equal(validateWorkbenchLayout(agentOnSecondary), null)

  // content 模式必须 activeGroup=secondary
  const contentOnPrimary = v5Layout()
  contentOnPrimary.ui.layoutMode = 'content'
  contentOnPrimary.activeGroupId = 'group-primary'
  assert.equal(validateWorkbenchLayout(contentOnPrimary), null)

  // split/content 都要求 secondary 存在
  const noSecondary = v5Layout()
  noSecondary.groups = [noSecondary.groups[0]]
  noSecondary.items = { 'agent:codehub': { type: 'agent', singleton: true } }
  noSecondary.activeGroupId = 'group-primary'
  noSecondary.ui.layoutMode = 'split'
  assert.equal(validateWorkbenchLayout(noSecondary), null)
  noSecondary.ui.layoutMode = 'content'
  assert.equal(validateWorkbenchLayout(noSecondary), null)
  noSecondary.ui.layoutMode = 'agent'
  assert.deepEqual(validateWorkbenchLayout(noSecondary), noSecondary)
})

test('accepts legacy v1–v4 payloads (including v4 standard/auto-v3) and rejects unknown versions', () => {
  // v4 = 旧 two-mode 载荷（single/focus + 历史 standard），main 原样透传由
  // renderer normalizeLayout 迁到 v5；v1/v2/v3 同理。
  const v4 = { ...legacyLayout(), version: 4, ui: { splitMode: 'single', agentSidebar: 'auto', manualRatio: false } }
  assert.deepEqual(validateWorkbenchLayout(v4), v4)
  const v4Focus = { ...legacyLayout(), version: 4, ui: { splitMode: 'focus', agentSidebar: 'auto', manualRatio: false } }
  assert.deepEqual(validateWorkbenchLayout(v4Focus), v4Focus)
  const v4LegacyStandard = { ...legacyLayout(), version: 4, ui: { splitMode: 'standard', agentSidebar: 'auto', manualRatio: false } }
  assert.deepEqual(validateWorkbenchLayout(v4LegacyStandard), v4LegacyStandard)
  const v3 = { ...legacyLayout(), version: 3 }
  assert.deepEqual(validateWorkbenchLayout(v3), v3)
  const v3Auto = { ...legacyLayout(), version: 3, ui: { splitMode: 'auto', agentSidebar: 'auto', manualRatio: false } }
  assert.deepEqual(validateWorkbenchLayout(v3Auto), v3Auto)
  // v4 拒绝 auto（历史写盘枚举）
  assert.equal(validateWorkbenchLayout({ ...v4, ui: { ...v4.ui, splitMode: 'auto' } }), null)
  const v2 = { ...legacyLayout(), version: 2 }
  assert.deepEqual(validateWorkbenchLayout(v2), v2)

  // 旧布局 primary 含内容 tab 必须通过 main 校验（renderer 迁移到 secondary）
  const v4PrimaryContent = {
    version: 4,
    revision: 2,
    orientation: 'horizontal',
    activeGroupId: 'group-primary',
    groups: [
      { id: 'group-primary', size: 0.5, activeItemId: 'document:home', itemIds: ['agent:codehub', 'document:home'] },
      { id: 'group-secondary', size: 0.5, activeItemId: 'chat:simple', itemIds: ['chat:simple'] },
    ],
    items: {
      'agent:codehub': { type: 'agent', singleton: true },
      'document:home': { type: 'document-home', singleton: true },
      'chat:simple': { type: 'chat', singleton: true },
    },
    inputDock: { expandedSizePx: 420 },
    ui: { splitMode: 'single', agentSidebar: 'auto', manualRatio: false },
  }
  assert.deepEqual(validateWorkbenchLayout(v4PrimaryContent), v4PrimaryContent)

  assert.equal(validateWorkbenchLayout({ ...legacyLayout(), version: 6 }), null)
  assert.equal(validateWorkbenchLayout({ ...legacyLayout(), version: 0 }), null)
})

test('rejects unassigned, duplicate, and unsafe item descriptors', () => {
  const orphan = v5Layout()
  orphan.items['note:orphan'] = { type: 'chat' }
  assert.equal(validateWorkbenchLayout(orphan), null)

  const duplicate = v5Layout()
  duplicate.groups.push({ id: 'group-secondary', size: 0.4, activeItemId: 'agent:codehub', itemIds: ['agent:codehub'] })
  assert.equal(validateWorkbenchLayout(duplicate), null)

  const unsafe = v5Layout()
  unsafe.items.constructor = { type: 'chat' }
  assert.equal(validateWorkbenchLayout(unsafe), null)
})

test('rejects out-of-band focus split ratio sizes', () => {
  const tooSmall = v5Layout()
  tooSmall.groups[0].size = 0.14
  assert.equal(validateWorkbenchLayout(tooSmall), null)
  const tooLarge = v5Layout()
  tooLarge.groups[1].size = 0.86
  assert.equal(validateWorkbenchLayout(tooLarge), null)
})
