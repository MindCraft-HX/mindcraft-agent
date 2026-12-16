'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const os = require('os')
const path = require('path')

const { buildProviderSqlExport, buildAntigravityProviderInsert } = require('../packages/agent/electron/db/export/providerSql')
const { parseCcSwitchExport } = require('../packages/agent/electron/db/import/ccSwitch')
const { commitImport } = require('../packages/agent/electron/db/import/index')
const { getProviders } = require('../packages/agent/electron/db/providerStorage')
const { buildRuntimeAntigravityProvider } = require('../packages/agent/electron/db/export/systemExportIpc')
const { pickImportedAntigravityChannel } = require('../packages/agent/electron/db/import/systemImportIpc')

const FAKE_KEY = 'agy-fixture-not-a-real-secret'
const PROVIDER = {
  name: 'Team Antigravity', key: FAKE_KEY,
  url: 'https://api.mindcraft.com.cn/antigravity', model: 'gemini-3.1-pro',
  thoughtLevel: 'high', runMode: 'accept-edits', noProxy: false,
  website: 'https://antigravity.google', note: 'fixture note',
}

function parseWithTempIds(sql) {
  return parseCcSwitchExport(sql).providers.map((provider, index) => ({ ...provider, tempId: `agy-${index}` }))
}

test('Antigravity SQL export round-trips ACP config and redacts keys without losing selections', () => {
  const full = parseWithTempIds(buildAntigravityProviderInsert(PROVIDER, 0))
  assert.equal(full.length, 1)
  assert.equal(full[0].agentType, 'antigravity')
  assert.deepEqual(full[0].config, {
    key: FAKE_KEY, url: PROVIDER.url, model: PROVIDER.model,
    thoughtLevel: 'high', runMode: 'accept-edits', noProxy: false,
  })
  assert.equal(full[0].metadata.website, PROVIDER.website)
  assert.equal(full[0].metadata.note, PROVIDER.note)

  const redactedSql = buildProviderSqlExport({ antigravityProviders: [PROVIDER], includeSecrets: false })
  const redacted = parseWithTempIds(redactedSql)[0]
  assert.equal(redacted.config.key, '')
  assert.equal(redacted.config.thoughtLevel, 'high')
  assert.equal(redacted.config.runMode, 'accept-edits')
  assert.equal(redacted.config.noProxy, false)
})

test('Antigravity export → preview → commitImport → providerStorage preserves the complete shape', async () => {
  const sql = buildProviderSqlExport({ antigravityProviders: [PROVIDER], includeSecrets: true })
  const previewProviders = parseWithTempIds(sql)
  const mod = require('sql.js')
  const SQL = await (mod.default || mod)()
  const db = new SQL.Database()
  const { runMigrations } = require('../packages/agent/electron/db/migrations/v1_initial')
  assert.equal(runMigrations(db).ok, true)
  try {
    const result = commitImport(db, {
      providers: [{ tempId: previewProviders[0].tempId, action: 'add' }],
      previewProviders,
      existingProviders: [],
      agentType: 'antigravity',
      source: 'cc-switch',
      sourcePath: null,
      userDataDir: os.tmpdir(),
    })
    assert.equal(result.ok, true, result.warnings?.join('; '))
    const stored = getProviders(db, 'antigravity')
    assert.equal(stored.providers.length, 1)
    assert.equal(stored.providers[0].key, FAKE_KEY)
    assert.equal(stored.providers[0].thoughtLevel, 'high')
    assert.equal(stored.providers[0].runMode, 'accept-edits')
    assert.equal(stored.providers[0].noProxy, false)
    assert.equal(stored.activeIdx, -1)
  } finally {
    db.close()
  }
})

test('runtime fallback and imported channel selection retain runtime semantics', async () => {
  const fallback = await buildRuntimeAntigravityProvider(async () => ({
    apiKey: FAKE_KEY, baseUrl: PROVIDER.url, model: PROVIDER.model,
    thoughtLevel: 'high', runMode: 'plan', noProxy: true,
  }))
  assert.equal(fallback.name, 'Antigravity')
  assert.equal(fallback.thoughtLevel, 'high')
  assert.equal(fallback.runMode, 'plan')
  const previewMap = new Map([
    ['a', { tempId: 'a', agentType: 'antigravity', isActive: false }],
    ['b', { tempId: 'b', agentType: 'antigravity', isActive: true }],
  ])
  assert.equal(pickImportedAntigravityChannel([{ tempId: 'a' }, { tempId: 'b' }], previewMap).tempId, 'b')
})

test('Antigravity import/export UI and locale strings are registered', () => {
  const fs = require('fs')
  const importVue = fs.readFileSync('packages/agent/src/components/agentCommon/components/ImportConfig.vue', 'utf8')
  const exportVue = fs.readFileSync('packages/agent/src/components/agentCommon/components/ExportConfirmDialog.vue', 'utf8')
  assert.match(importVue, /getImportExportDefinitions/)
  assert.match(importVue, /const importGroups = computed/)
  assert.match(exportVue, /const countRows = computed/)
  const definition = require('../packages/agent/electron/providers').getProvider('antigravity')
  assert.equal(typeof definition.importExport.toProviderSql, 'function')
  assert.equal(typeof definition.importExport.fromProviderRow, 'function')
  for (const locale of ['zh-CN', 'en']) {
    const messages = JSON.parse(fs.readFileSync(path.join('src/locales', `${locale}.json`), 'utf8'))
    for (const key of [
      'importAgentTypeAntigravity', 'importSuccessSummaryWithAntigravity',
      'exportAntigravityCount', 'exportDoneWithAntigravity',
    ]) assert.ok(messages.settings[key], `${locale}.${key}`)
  }
})
