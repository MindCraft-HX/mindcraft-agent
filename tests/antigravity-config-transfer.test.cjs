'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const os = require('os')
const path = require('path')

const { buildProviderSqlExport, buildAntigravityProviderInsert } = require('../packages/agent/electron/db/export/providerSql')
const { parseCcSwitchExport, mapCcSwitchRow, parseInsertLine, unescapeSqlValue } = require('../packages/agent/electron/db/import/ccSwitch')
const { commitImport } = require('../packages/agent/electron/db/import/index')
const { getProviders } = require('../packages/agent/electron/db/providerStorage')
const { buildRuntimeAntigravityProvider } = require('../packages/agent/electron/db/export/systemExportIpc')
const { pickImportedAntigravityChannel } = require('../packages/agent/electron/db/import/systemImportIpc')

const FAKE_KEY = 'agy-fixture-not-a-real-secret'
const HEADER_KEY = 'agy-header-fixture-not-a-real-secret'
const MODEL = 'gemini-3.1-pro'
const URL = 'https://api.mindcraft.com.cn/antigravity'
const LATEST_SETTINGS = {
  env: {
    GEMINI_API_KEY: FAKE_KEY,
    GOOGLE_GEMINI_BASE_URL: URL,
    GEMINI_MODEL: MODEL,
    GEMINI_API_KEY_AUTH_MECHANISM: 'bearer',
    FUTURE_ENV: 'keep-env',
  },
  config: {
    model: { name: MODEL, temperature: 0.2 },
    general: { previewFeatures: true },
    futureConfig: { keep: true },
  },
  gateway: {
    wireProtocol: 'genai',
    models: [MODEL, 'gemini-3.1-flash'],
    defaultModel: MODEL,
    modelOptions: { [MODEL]: { displayName: 'Fixture Pro', maxOutputTokens: 8192 } },
    customHeaders: {
      'x-goog-api-key': FAKE_KEY,
      'x-api-key': HEADER_KEY,
      Authorization: `Bearer ${HEADER_KEY}`,
      'x-team': 'keep-header',
    },
    caCertPath: '/tmp/cc-switch-fixture-ca.pem',
    futureGateway: { keep: true },
  },
  futureRoot: { keep: 'root' },
}
const PROVIDER = {
  name: 'Team Antigravity', key: FAKE_KEY, url: URL, model: MODEL,
  thoughtLevel: 'high', runMode: 'plan', noProxy: false,
  website: 'https://antigravity.google', note: 'fixture note',
  settingsConfig: LATEST_SETTINGS,
  models: LATEST_SETTINGS.gateway.models,
  meta: {
    authBinding: { source: 'managed_account', authProvider: 'future_auth', accountId: 'fixture-account' },
    futureMeta: { keep: true },
    api_key: 'meta-fixture-secret',
    mindcraft: { thoughtLevel: 'high', runMode: 'plan', noProxy: false, futurePreference: 'keep' },
  },
}

function parseWithTempIds(sql) {
  return parseCcSwitchExport(sql).providers.map((provider, index) => ({ ...provider, tempId: `agy-${index}` }))
}

function countOccurrences(text, value) {
  return text.split(value).length - 1
}

function readInsertRow(sql) {
  const parsed = parseInsertLine(sql)
  return Object.fromEntries(parsed.columns.map((column, index) => [column, unescapeSqlValue(parsed.rawValues[index])]))
}

test('Antigravity exports latest agy settings and redacts every credential without losing preferences', () => {
  const fullSql = buildAntigravityProviderInsert(PROVIDER, 0)
  const rawRow = readInsertRow(fullSql)
  const rawSettings = JSON.parse(rawRow.settings_config)
  const rawMeta = JSON.parse(rawRow.meta)
  assert.equal(rawRow.app_type, 'agy')
  assert.deepEqual(rawSettings.gateway.models, LATEST_SETTINGS.gateway.models)
  assert.equal(rawSettings.gateway.wireProtocol, 'genai')
  assert.equal(rawSettings.env.GEMINI_API_KEY, FAKE_KEY)
  assert.equal(Object.hasOwn(rawSettings, 'thoughtLevel'), false)
  assert.equal(rawMeta.mindcraft.thoughtLevel, 'high')
  assert.equal(rawMeta.mindcraft.runMode, 'plan')
  assert.equal(rawMeta.mindcraft.noProxy, false)
  assert.equal(countOccurrences(fullSql, FAKE_KEY), 1, 'the auto-projected Google header must not duplicate the key')
  const full = parseWithTempIds(fullSql)
  assert.equal(full.length, 1)
  const imported = full[0]
  assert.equal(imported.agentType, 'antigravity')
  assert.equal(imported.config.ccSwitchAppType, 'agy')
  assert.equal(imported.config.key, FAKE_KEY)
  assert.equal(imported.config.url, URL)
  assert.equal(imported.config.model, MODEL)
  assert.equal(imported.config.thoughtLevel, 'high')
  assert.equal(imported.config.runMode, 'plan')
  assert.equal(imported.config.noProxy, false)
  assert.deepEqual(imported.config.models, LATEST_SETTINGS.gateway.models)
  assert.equal(imported.metadata.website, PROVIDER.website)
  assert.equal(imported.metadata.note, PROVIDER.note)
  assert.deepEqual(imported.metadata.authBinding, PROVIDER.meta.authBinding)
  assert.deepEqual(imported.metadata.futureMeta, PROVIDER.meta.futureMeta)

  const settings = imported.config.settingsConfig
  assert.equal(settings.env.GEMINI_API_KEY, FAKE_KEY)
  assert.equal(settings.env.GOOGLE_GEMINI_BASE_URL, URL)
  assert.equal(settings.env.GEMINI_MODEL, MODEL)
  assert.equal(settings.env.FUTURE_ENV, 'keep-env')
  assert.equal(settings.config.model.name, MODEL)
  assert.equal(settings.config.model.temperature, 0.2)
  assert.deepEqual(settings.config.futureConfig, { keep: true })
  assert.equal(settings.gateway.wireProtocol, 'genai')
  assert.deepEqual(settings.gateway.models, LATEST_SETTINGS.gateway.models)
  assert.deepEqual(settings.gateway.modelOptions, LATEST_SETTINGS.gateway.modelOptions)
  assert.equal(settings.gateway.caCertPath, LATEST_SETTINGS.gateway.caCertPath)
  assert.equal(settings.gateway.customHeaders['x-goog-api-key'], undefined)
  assert.equal(settings.gateway.customHeaders['x-api-key'], HEADER_KEY)
  assert.equal(settings.gateway.customHeaders.Authorization, `Bearer ${HEADER_KEY}`)
  assert.equal(settings.gateway.customHeaders['x-team'], 'keep-header')
  assert.deepEqual(settings.futureRoot, { keep: 'root' })
  for (const field of ['key', 'url', 'model', 'thoughtLevel', 'runMode', 'noProxy']) {
    assert.equal(Object.hasOwn(settings, field), false, `${field} must not leak into settings_config`)
  }
  assert.equal(imported.metadata.mindcraft.thoughtLevel, 'high')
  assert.equal(imported.metadata.mindcraft.runMode, 'plan')
  assert.equal(imported.metadata.mindcraft.noProxy, false)
  assert.equal(imported.metadata.mindcraft.futurePreference, 'keep')

  const redactedSql = buildProviderSqlExport({ antigravityProviders: [PROVIDER], includeSecrets: false })
  assert.equal(redactedSql.includes(FAKE_KEY), false)
  assert.equal(redactedSql.includes(HEADER_KEY), false)
  assert.equal(redactedSql.includes('meta-fixture-secret'), false)
  const redacted = parseWithTempIds(redactedSql)[0]
  assert.equal(redacted.metadata.api_key, '')
  assert.equal(redacted.config.key, '')
  assert.equal(redacted.config.settingsConfig.env.GEMINI_API_KEY, '')
  assert.equal(redacted.config.settingsConfig.gateway.customHeaders['x-api-key'], '')
  assert.equal(redacted.config.settingsConfig.gateway.customHeaders.Authorization, '')
  assert.equal(redacted.config.settingsConfig.gateway.customHeaders['x-team'], 'keep-header')
  assert.equal(redacted.config.settingsConfig.env.FUTURE_ENV, 'keep-env')
  assert.equal(redacted.config.thoughtLevel, 'high')
  assert.equal(redacted.config.runMode, 'plan')
  assert.equal(redacted.config.noProxy, false)
})

test('latest agy import and legacy flat antigravity import both produce structured editable settings', () => {
  const latest = mapCcSwitchRow({
    id: 'agy-latest', app_type: 'agy', name: 'Latest', settings_config: LATEST_SETTINGS,
    meta: PROVIDER.meta, is_current: 0,
  })
  assert.equal(latest.config.key, FAKE_KEY)
  assert.equal(latest.config.url, URL)
  assert.equal(latest.config.model, MODEL)
  assert.deepEqual(latest.config.settingsConfig.config.futureConfig, { keep: true })
  assert.deepEqual(latest.metadata.authBinding, PROVIDER.meta.authBinding)
  const runtime = require('../packages/agent/electron/db/providerStorage/antigravityShape')
    .toAntigravityRuntime({ settingsConfig: LATEST_SETTINGS, meta: PROVIDER.meta })
  assert.deepEqual(runtime, {
    apiKey: FAKE_KEY, baseUrl: URL, model: MODEL,
    thoughtLevel: 'high', runMode: 'plan', noProxy: false, authMode: 'apiKey',
  })
  const legacyAcceptEdits = require('../packages/agent/electron/db/providerStorage/antigravityShape')
    .toAntigravityRuntime({ settingsConfig: LATEST_SETTINGS, meta: { mindcraft: { runMode: 'accept-edits' } } })
  assert.equal(legacyAcceptEdits.runMode, 'auto', 'legacy accept-edits in stored provider metadata normalizes to auto')
  const editedSettings = {
    ...latest.config.settingsConfig,
    gateway: {
      ...latest.config.settingsConfig.gateway,
      models: [...latest.config.settingsConfig.gateway.models, 'gemini-future-from-editor'],
    },
  }
  const edited = require('../packages/agent/electron/db/providerStorage/antigravityShape')
    .normalizeAntigravityProviderStorageShape({
      provider: { ...latest.config, settingsConfig: editedSettings }, metadata: latest.metadata,
    })
  assert.equal(edited.config.models.includes('gemini-future-from-editor'), true)
  assert.equal(edited.config.settingsConfig.gateway.models.includes('gemini-future-from-editor'), true)

  const legacy = mapCcSwitchRow({
    id: 'agy-old', app_type: 'antigravity', name: 'Legacy',
    settings_config: {
      key: FAKE_KEY, url: URL, model: MODEL, thoughtLevel: 'low', runMode: 'plan', noProxy: true,
      futureLegacyField: { keep: true },
    },
    meta: { unknownMeta: 'keep' }, is_current: 0,
  })
  assert.equal(legacy.config.ccSwitchAppType, 'antigravity')
  assert.equal(legacy.config.key, FAKE_KEY)
  assert.equal(legacy.config.settingsConfig.env.GEMINI_API_KEY, FAKE_KEY)
  assert.equal(legacy.config.settingsConfig.config.model.name, MODEL)
  assert.deepEqual(legacy.config.settingsConfig.futureLegacyField, { keep: true })
  assert.equal(Object.hasOwn(legacy.config.settingsConfig, 'thoughtLevel'), false)
  assert.equal(legacy.metadata.mindcraft.thoughtLevel, 'low')
  assert.equal(legacy.metadata.mindcraft.runMode, 'plan')
  const reexported = parseCcSwitchExport(buildAntigravityProviderInsert({
    ...legacy.config, name: legacy.name, meta: legacy.metadata,
  }, 0)).providers[0]
  assert.equal(reexported.config.ccSwitchAppType, 'agy', 'new Antigravity exports always use agy')
  assert.deepEqual(reexported.config.settingsConfig.futureLegacyField, { keep: true })
})

test('Google API Key without a custom endpoint stays valid and no internal URL is invented', () => {
  const parsed = parseCcSwitchExport(buildAntigravityProviderInsert({
    name: 'Google Key', key: FAKE_KEY, model: MODEL, url: '',
  }, 0)).providers[0]
  assert.equal(parsed.config.key, FAKE_KEY)
  assert.equal(parsed.config.url, '')
  assert.equal(parsed.config.settingsConfig.env.GEMINI_API_KEY, FAKE_KEY)
  assert.equal(Object.hasOwn(parsed.config.settingsConfig.env, 'GOOGLE_GEMINI_BASE_URL'), false)
})

test('Antigravity edited default model is inserted into gateway models and runtime import selects API mode', () => {
  const shape = require('../packages/agent/electron/db/providerStorage/antigravityShape')
  const settings = shape.buildAntigravitySettingsConfig({
    key: FAKE_KEY, model: 'gemini-new', settingsConfig: { gateway: { models: ['gemini-old'], modelOptions: { 'gemini-old': { maxTokens: 100 } } } },
  })
  assert.deepEqual(settings.gateway.models, ['gemini-new', 'gemini-old'])
  assert.deepEqual(settings.gateway.modelOptions['gemini-old'], { maxTokens: 100 })
  assert.equal(shape.toAntigravityRuntime({ key: FAKE_KEY }).authMode, 'apiKey')
  const rotated = shape.buildAntigravitySettingsConfig({
    key: 'new-fixture-key', settingsConfig: { gateway: { customHeaders: { 'x-goog-api-key': 'stale-fixture-key', 'x-team': 'keep' } } },
  })
  assert.equal(rotated.gateway.customHeaders['x-goog-api-key'], undefined)
  assert.equal(rotated.gateway.customHeaders['x-team'], 'keep')
  assert.equal(JSON.stringify(rotated).includes('stale-fixture-key'), false)
})

test('Antigravity export → preview → commitImport → providerStorage preserves structured unknown fields', async () => {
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
    const legacy = stored.providers[0]
    assert.equal(legacy.key, FAKE_KEY)
    assert.equal(legacy.thoughtLevel, 'high')
    assert.equal(legacy.runMode, 'plan')
    assert.equal(legacy.noProxy, false)
    assert.deepEqual(legacy.models, LATEST_SETTINGS.gateway.models)
    assert.deepEqual(legacy.settingsConfig.gateway.modelOptions, LATEST_SETTINGS.gateway.modelOptions)
    assert.deepEqual(legacy.settingsConfig.futureRoot, { keep: 'root' })
    assert.deepEqual(legacy.meta.futureMeta, { keep: true })
    assert.deepEqual(legacy.meta.authBinding, PROVIDER.meta.authBinding)
    assert.equal(stored.activeIdx, -1)

    const roundTrip = parseCcSwitchExport(buildAntigravityProviderInsert(legacy, 0)).providers[0]
    assert.deepEqual(roundTrip.config.settingsConfig.config.futureConfig, { keep: true })
    assert.deepEqual(roundTrip.metadata.futureMeta, { keep: true })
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
