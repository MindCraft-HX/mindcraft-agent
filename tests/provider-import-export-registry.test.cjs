'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { pathToFileURL } = require('node:url')

const ROOT = path.resolve(__dirname, '..')
const providerSql = require('../packages/agent/electron/db/export/providerSql')
const { parseCcSwitchExport } = require('../packages/agent/electron/db/import/ccSwitch')
const { registerProvider } = require('../packages/agent/electron/providers')
const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels')

function extractVueFunctions(relativePath, names) {
  const filename = path.join(ROOT, relativePath)
  const source = fs.readFileSync(filename, 'utf8')
  const sfc = require('vue/compiler-sfc')
  const { descriptor, errors } = sfc.parse(source, { filename })
  assert.deepEqual(errors, [])
  const block = descriptor.scriptSetup
  const ast = sfc.babelParse(block.content, { sourceType: 'unambiguous', plugins: ['jsx'] })
  const found = new Map()
  const wanted = new Set(names)
  function walk(value) {
    if (!value || typeof value !== 'object') return
    if (value.type === 'FunctionDeclaration' && wanted.has(value.id?.name)) {
      found.set(value.id.name, block.content.slice(value.start, value.end))
    }
    for (const child of Object.values(value)) {
      if (Array.isArray(child)) child.forEach(walk)
      else if (child && typeof child === 'object') walk(child)
    }
  }
  walk(ast)
  return found
}

test('a provider registration automatically gains SQL and ccSwitch round-trip with redaction', () => {
  const id = 'registryprobe'
  registerProvider({
    id,
    displayName: 'Registry Probe',
    importExport: {
      ccSwitchType: id,
      toProviderSql: (provider, sortIndex, { includeSecrets = true } = {}) => providerSql.buildProviderInsertRow({
        appType: id,
        name: provider.name,
        settingsConfig: {
          key: includeSecrets ? provider.key || '' : '',
          url: provider.url || '',
          model: provider.model || '',
        },
        meta: { website: provider.website || '', note: provider.note || '' },
        sortIndex,
      }),
      fromProviderRow: ({ settings, meta }) => ({
        config: { key: settings.key || '', url: settings.url || '', model: settings.model || '' },
        metadata: { website: meta.website || '', note: meta.note || '' },
      }),
    },
  })
  const input = {
    name: "probe's channel",
    key: 'registry-fixture-secret',
    url: 'https://registry.invalid',
    model: 'probe-model',
    website: 'https://registry.invalid/site',
    note: "probe's note",
  }
  const full = parseCcSwitchExport(providerSql.buildProviderSqlExport({ [`${id}Providers`]: [input] }))
  assert.equal(full.warnings.length, 0)
  assert.equal(full.providers.length, 1)
  assert.equal(full.providers[0].agentType, id)
  assert.deepEqual(full.providers[0].config, {
    key: input.key, url: input.url, model: input.model,
  })
  assert.equal(full.providers[0].metadata.website, input.website)
  assert.equal(full.providers[0].metadata.note, input.note)

  const redactedSql = providerSql.buildProviderSqlExport({ providerPayloads: { [id]: { providers: [input] } }, includeSecrets: false })
  assert.ok(!redactedSql.includes(input.key), 'redacted export leaked the fixture key')
  const redacted = parseCcSwitchExport(redactedSql).providers[0]
  assert.equal(redacted.config.key, '')
  assert.equal(redacted.config.model, input.model)
})

test('renderer summary keys stay compatible while being selected from registrations', async () => {
  const capabilitiesUrl = pathToFileURL(path.join(ROOT, 'packages/agent/src/components/agentCommon/runtime/providerCapabilities.mjs'))
  const { getImportExportDefinitions } = await import(capabilitiesUrl.href)
  const definitions = getImportExportDefinitions()
  const functions = extractVueFunctions(
    'packages/agent/src/components/agentCommon/components/ImportConfig.vue',
    ['namespaceOf', 'suffixOf', 'getSummaryKey'],
  )
  const getSummaryKey = new Function(
    'importExportDefinitions',
    `${functions.get('namespaceOf')}\n${functions.get('suffixOf')}\n${functions.get('getSummaryKey')}\nreturn getSummaryKey`,
  )(definitions)
  const counts = (extra = {}) => Object.fromEntries(definitions.map((definition) => [
    definition.settings.keyNamespace,
    extra[definition.settings.keyNamespace] || 0,
  ]))

  for (const base of ['settings.importSuccessSummary', 'settings.exportDone']) {
    assert.equal(getSummaryKey(base, counts({ codex: 1, claude: 1 })), base)
    assert.equal(getSummaryKey(base, counts({ codebuddy: 1 })), `${base}WithCodebuddy`)
    assert.equal(getSummaryKey(base, counts({ antigravity: 1 })), `${base}WithAntigravity`)
    assert.equal(getSummaryKey(base, counts({ codebuddy: 1, antigravity: 1 })), `${base}WithAntigravity`)
  }
})

test('Antigravity system import activates the first usable channel and preserves it on later imports', async (t) => {
  const importIpcPath = path.join(ROOT, 'packages/agent/electron/db/import/systemImportIpc.js')
  const current = {
    apiKey: 'antigravity-current-fixture',
    baseUrl: 'https://current.invalid',
    model: 'current-model',
  }
  const writes = []
  let previewProviders = []
  let storedProviders = []
  let storedActiveIdx = -1
  const originalLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (parent?.filename === importIpcPath) {
      if (request === 'electron') return { dialog: {} }
      if (request === './index') {
        return {
          previewCcSwitchFile: () => ({ ok: true, providers: previewProviders }),
          previewLocalCliConfig: () => ({ ok: false }),
          annotateConflicts: (providers) => providers,
          commitImport: (_db, { previewProviders: incoming }) => {
            try {
              storedProviders.push(...incoming.map(provider => ({ ...provider.config, name: provider.name, meta: provider.metadata })))
              if (storedActiveIdx < 0) storedActiveIdx = incoming.findIndex(provider => provider.isActive)
              return { ok: true, imported: incoming.length, skipped: 0, providers: [], warnings: [], backupPath: '' }
            } catch (error) {
              return { ok: false, imported: 0, skipped: 0, providers: [], warnings: [error.stack], backupPath: '' }
            }
          },
        }
      }
      if (request === '../index') return { getDb: async () => ({}), persistDb: async () => {} }
      if (request === '../providerStorage') return { getProviders: () => ({ providers: storedProviders, activeIdx: storedActiveIdx }) }
    }
    return originalLoad.call(this, request, parent, isMain)
  }
  t.after(() => {
    Module._load = originalLoad
    delete require.cache[importIpcPath]
  })
  delete require.cache[importIpcPath]
  const { registerSystemImportIpc } = require(importIpcPath)
  const handlers = new Map()
  registerSystemImportIpc({ handle: (channel, handler) => handlers.set(channel, handler) }, {
    userDataDir: ROOT,
    getDb: async () => ({}),
    readAntigravityRuntime: async () => current,
    writeAntigravityRuntime: async (runtime) => { writes.push(runtime) },
  })

  const imported = parseCcSwitchExport(providerSql.buildAntigravityProviderInsert({
    name: 'Imported Antigravity',
    key: 'antigravity-imported-fixture',
    url: 'https://imported.invalid',
    model: 'gemini-test',
    thoughtLevel: 'high',
    runMode: 'plan',
    noProxy: false,
  }, 0)).providers[0]
  previewProviders = [{ ...imported, tempId: 'agy-full', isActive: true }]
  const fullResult = await handlers.get(CORE_CHANNELS.CONFIG_IMPORT_COMMIT)(null, {
    source: 'cc-switch',
    filePath: 'fixture.sql',
    providers: [{ tempId: 'agy-full', action: 'add' }],
  })
  assert.equal(fullResult.ok, true, (fullResult.warnings || []).join('; '))
  assert.equal(fullResult.details.antigravity.runtimeApplied, true, `active=${storedActiveIdx}; stored=${storedProviders.length}; writes=${writes.length}; details=${JSON.stringify(fullResult.details.antigravity)}; ${(fullResult.warnings || []).join('; ')}`)
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0], {
    apiKey: 'antigravity-imported-fixture',
    baseUrl: 'https://imported.invalid',
    model: 'gemini-test',
    thoughtLevel: 'high',
    runMode: 'plan',
    noProxy: false,
    authMode: 'apiKey',
  })

  previewProviders = [{ ...imported, tempId: 'agy-redacted', config: { ...imported.config, key: '' } }]
  const redactedResult = await handlers.get(CORE_CHANNELS.CONFIG_IMPORT_COMMIT)(null, {
    source: 'cc-switch',
    filePath: 'fixture-redacted.sql',
    providers: [{ tempId: 'agy-redacted', action: 'add' }],
  })
  assert.equal(redactedResult.ok, true)
  assert.equal(redactedResult.details.antigravity.runtimeApplied, true)
  assert.equal(writes.length, 2, 'the existing active full-key channel remains authoritative')
  assert.equal(writes[1].apiKey, 'antigravity-imported-fixture')
})
