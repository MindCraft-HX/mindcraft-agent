import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isOpenDocTabsMigrationDone,
  MIGRATION_STATE_SETTING_KEY,
  migrationMarkerPayload,
  migrationStatePayload,
  needsMigrationBarrierBackfill,
  selectOpenDocTabsForMigration,
  WORKBENCH_MIGRATION_MARKER,
} from '../src/documents/documentTabsMigration.mjs'
import { migrateDocTabsPayload } from '../src/components/mdViewer/documentTabsPersistence.mjs'

test('legacy v0 payload（无 version）可选中迁移，字段归一化', () => {
  const raw = {
    tabs: [
      { id: 'tab-1', filePath: 'D:/repo/a.md', name: 'a.md', ext: 'md', junk: 'drop-me' },
      { id: '', filePath: 'D:/repo/b.md' }, // 无 id → 丢弃
      { id: 'tab-3' }, // 无 filePath → 丢弃
    ],
    activeTabId: 'tab-1',
    scrollTops: { 'tab-1': 120 },
  }
  const plan = selectOpenDocTabsForMigration(raw)
  assert.equal(plan.tabs.length, 1)
  assert.deepEqual(plan.tabs[0], {
    id: 'tab-1', filePath: 'D:/repo/a.md', name: 'a.md', ext: 'md', viewerType: '',
  })
  assert.equal(plan.activeTabId, 'tab-1')
})

test('v1 payload 正常选中；activeTabId 落空时归一为空', () => {
  const plan = selectOpenDocTabsForMigration({
    version: 1,
    tabs: [{ id: 'tab-9', filePath: 'D:/repo/x.md', name: 'x.md', ext: 'md' }],
    activeTabId: 'not-persisted',
    scrollTops: {},
  })
  assert.equal(plan.tabs.length, 1)
  assert.equal(plan.activeTabId, '')
})

test('已标记 / 空 tabs / 未来版本 / 非法结构均不迁移', () => {
  assert.equal(selectOpenDocTabsForMigration(migrationMarkerPayload()), null)
  assert.equal(selectOpenDocTabsForMigration({ version: 1, tabs: [], activeTabId: '', scrollTops: {} }), null)
  assert.equal(selectOpenDocTabsForMigration({ version: 99, tabs: [{ id: 't', filePath: 'D:/a.md' }] }), null)
  assert.equal(selectOpenDocTabsForMigration(null), null)
  assert.equal(selectOpenDocTabsForMigration('garbage'), null)
  assert.equal(selectOpenDocTabsForMigration({ tabs: 'nope' }), null)
})

test('迁移标记 payload 保持 legacy 可读（migrateDocTabsPayload 安全返回 null）', () => {
  const marker = migrationMarkerPayload()
  assert.equal(marker.migratedTo, WORKBENCH_MIGRATION_MARKER)
  assert.equal(marker.version, 1)
  // flag 回退场景：mdViewer 恢复路径对标记 payload 无操作（不恢复、不报错）
  assert.equal(migrateDocTabsPayload(marker), null)
  // 标记是幂等屏障：写回后再次选择返回 null
  assert.equal(selectOpenDocTabsForMigration(marker), null)
})

test('独立屏障（workbenchMigrations）阻断迁移，即使 openDocTabs 被 legacy 覆写（R4）', () => {
  // flag 回退场景：legacy persistDocTabs 覆写 openDocTabs（值内 migratedTo 标记丢失），
  // 独立屏障仍在 → 不得重新迁移（防"复活"已在 Workbench 关掉的 tab）
  const legacyRewrite = {
    version: 1,
    tabs: [{ id: 'tab-1', filePath: 'D:/repo/a.md', name: 'a.md', ext: 'md' }],
    activeTabId: 'tab-1',
    scrollTops: {},
  }
  const barrier = migrationStatePayload(null)
  assert.equal(MIGRATION_STATE_SETTING_KEY, 'workbenchMigrations')
  assert.equal(isOpenDocTabsMigrationDone(barrier), true)
  assert.equal(selectOpenDocTabsForMigration(legacyRewrite, barrier), null)
  // 无屏障时同一 payload 可选中（对照）
  assert.equal(selectOpenDocTabsForMigration(legacyRewrite, null).tabs.length, 1)
})

test('migrationStatePayload 保留 setting 内其它迁移条目', () => {
  const merged = migrationStatePayload({ otherDomain: 'done-v1' })
  assert.deepEqual(merged, { otherDomain: 'done-v1', openDocTabs: WORKBENCH_MIGRATION_MARKER })
  assert.deepEqual(migrationStatePayload('garbage'), { openDocTabs: WORKBENCH_MIGRATION_MARKER })
  assert.equal(isOpenDocTabsMigrationDone({ openDocTabs: 'something-else' }), false)
  assert.equal(isOpenDocTabsMigrationDone(null), false)
})

test('旧方案标记（值内 migratedTo）+ 屏障缺失 → 需回填；屏障就位后不再回填', () => {
  const oldMarker = migrationMarkerPayload()
  assert.equal(needsMigrationBarrierBackfill(oldMarker, null), true)
  assert.equal(needsMigrationBarrierBackfill(oldMarker, migrationStatePayload(null)), false)
  // 普通 legacy payload 不回填（会走正常迁移）
  assert.equal(needsMigrationBarrierBackfill({ tabs: [{ id: 't', filePath: 'D:/a.md' }] }, null), false)
  assert.equal(needsMigrationBarrierBackfill(null, null), false)
})
