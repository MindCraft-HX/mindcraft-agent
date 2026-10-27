/**
 * webappWorkspaceCatalog 契约（W6）：用户创建的受管应用 manifest 目录
 * （settings KV 持久化，禁散落 localStorage——契约层纯函数在此钉住）：
 * - migrate：破损 manifest 丢弃、按 workspaceId 去重、形状坏回空、上限截断；
 * - serialize → migrate roundtrip；
 * - upsert/remove 幂等；
 * - suggest：名称 slug 化 + 对照虚拟/目录去重（内置演示数据不可被遮蔽）；
 * - 用户输入 → manifest：非法输入不部分构造；白名单 = [startUrl origin]；
 * - 工作区条目解析：虚拟优先、目录命中给空舞台、未知返回 null。
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildWebappManifestFromUserInput,
  migrateWebappCatalogPayload,
  removeWebappManifest,
  resolveWebappWorkspaceEntry,
  serializeWebappCatalog,
  suggestWebappWorkspaceId,
  upsertWebappManifest,
} from '../src/workbench/webapp/webappWorkspaceCatalog.mjs'
import { buildFictionalWebappDataset } from '../src/workbench/webapp/fictionalDataset.mjs'
import { normalizeWorkspaceManifest } from '../src/workbench/webapp/protocol/workspaceManifest.mjs'

function userManifest(workspaceId, origin = `https://${workspaceId}.example`) {
  return buildWebappManifestFromUserInput({
    displayName: workspaceId,
    startUrl: `${origin}/home`,
    workspaceId,
  })
}

test('buildWebappManifestFromUserInput：合法输入 → 白名单 = [startUrl origin]', () => {
  const manifest = buildWebappManifestFromUserInput({
    displayName: '  智匠 ERP  ',
    startUrl: 'https://erp.example.com/customers?x=1',
    workspaceId: 'zhijiang',
  })
  assert.ok(manifest)
  assert.equal(manifest.workspaceId, 'zhijiang')
  assert.equal(manifest.displayName, '智匠 ERP')
  assert.deepEqual(manifest.allowedOrigins, ['https://erp.example.com'])
  assert.equal(manifest.startUrl, 'https://erp.example.com/customers?x=1')
  // 目录 manifest 全部经协议归一化（schemaVersion 恒 1）
  assert.equal(manifest.schemaVersion, 1)
})

test('buildWebappManifestFromUserInput：非法输入不部分构造', () => {
  for (const bad of [
    { displayName: '', startUrl: 'https://a.example/' },
    { displayName: 'x', startUrl: 'ftp://a.example/' },
    { displayName: 'x', startUrl: 'file:///C:/x.html' },
    { displayName: 'x', startUrl: 'https://user:pass@a.example/' },
    { displayName: 'x', startUrl: 'not a url' },
    { displayName: 'x', startUrl: '' },
    {},
    null,
  ]) {
    assert.equal(buildWebappManifestFromUserInput(bad), null, JSON.stringify(bad))
  }
})

test('suggest：名称 slug 化；撞虚拟/目录名时去重不遮蔽', () => {
  const fictionalIds = ['zhijiang-erp', 'customer-ops']
  const fresh = suggestWebappWorkspaceId('智匠 ERP Test', fictionalIds)
  assert.ok(/^[a-z0-9][a-z0-9-]{0,63}$/.test(fresh))
  assert.notEqual(fresh, 'zhijiang-erp')
  // 中文名无法 slug 化 → 回退 base，仍避开已占用集合
  const fallback = suggestWebappWorkspaceId('智匠', fictionalIds)
  assert.notEqual(fallback, 'zhijiang-erp')
  assert.notEqual(fallback, 'customer-ops')
  // 未占用时不加后缀（确定性）
  assert.equal(suggestWebappWorkspaceId('customer-portal', fictionalIds), 'customer-portal')
})

test('migrate：破损丢弃、去重、形状坏回空、上限 32 截断', () => {
  const good = userManifest('app-a')
  const goodDupSource = userManifest('app-a', 'https://other.example')
  const broken = { workspaceId: 'bad', startUrl: 'https://x.example/' } // displayName 缺失等 → normalize 拒
  const migrated = migrateWebappCatalogPayload({ version: 1, manifests: [good, broken, goodDupSource] })
  assert.equal(migrated.manifests.length, 1)
  assert.equal(migrated.manifests[0].workspaceId, 'app-a')

  assert.deepEqual(migrateWebappCatalogPayload(null), { manifests: [] })
  assert.deepEqual(migrateWebappCatalogPayload({ manifests: 'x' }), { manifests: [] })
  assert.deepEqual(migrateWebappCatalogPayload({}), { manifests: [] })

  const many = []
  for (let i = 0; i < 40; i += 1) many.push(userManifest(`app-${i}`))
  assert.equal(migrateWebappCatalogPayload({ manifests: many }).manifests.length, 32)
})

test('serialize → migrate roundtrip：数据不丢不变形', () => {
  const manifests = [userManifest('app-a'), userManifest('app-b')]
  const payload = serializeWebappCatalog({ manifests })
  const migrated = migrateWebappCatalogPayload(payload)
  assert.equal(migrated.manifests.length, 2)
  for (const manifest of migrated.manifests) {
    const expected = manifests.find(item => item.workspaceId === manifest.workspaceId)
    assert.deepEqual(manifest, expected)
    // 且每条都能再次通过协议归一化（幂等）
    assert.deepEqual(normalizeWorkspaceManifest(manifest), manifest)
  }
})

test('upsert/remove：按 workspaceId 幂等', () => {
  const a1 = userManifest('app-a')
  const a2 = userManifest('app-a', 'https://moved.example')
  let list = upsertWebappManifest([], a1)
  list = upsertWebappManifest(list, userManifest('app-b'))
  assert.equal(list.length, 2)
  list = upsertWebappManifest(list, a2)
  assert.equal(list.length, 2)
  assert.equal(list.find(item => item.workspaceId === 'app-a').startUrl, 'https://moved.example/home')
  list = removeWebappManifest(list, 'app-a')
  assert.deepEqual(list.map(item => item.workspaceId), ['app-b'])
  assert.equal(removeWebappManifest(list, 'nope').length, 1)
})

test('resolveWebappWorkspaceEntry：虚拟优先；目录命中空舞台；未知 null', () => {
  const dataset = buildFictionalWebappDataset()
  const catalog = [userManifest('zhijiang-erp', 'https://user-erp.example')]
  // 虚拟 id 优先取内置演示数据（用户目录不可遮蔽）
  const fictional = resolveWebappWorkspaceEntry({ dataset, catalogManifests: catalog, workspaceId: 'zhijiang-erp' })
  assert.equal(fictional.fictional, true)
  assert.equal(fictional.manifest.startUrl, 'https://erp-test.mindcraft.example/customers')
  // 目录命中：空舞台（无任务/报告运行态）
  const user = resolveWebappWorkspaceEntry({ dataset, catalogManifests: catalog, workspaceId: 'other-erp' })
  assert.equal(user, null) // catalog 里没有 other-erp
  const catalogOnly = resolveWebappWorkspaceEntry({
    dataset,
    catalogManifests: [userManifest('user-ops')],
    workspaceId: 'user-ops',
  })
  assert.equal(catalogOnly.fictional, false)
  assert.equal(catalogOnly.manifest.workspaceId, 'user-ops')
  assert.deepEqual(catalogOnly.stage, { tasks: [], reports: {} })
  // 未知
  assert.equal(resolveWebappWorkspaceEntry({ dataset, catalogManifests: [], workspaceId: 'ghost' }), null)
})
