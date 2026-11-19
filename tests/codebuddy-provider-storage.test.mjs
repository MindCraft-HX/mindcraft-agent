import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

const {
  normalizeCodebuddyPermissionMode,
  normalizeCodebuddyProviderStorageShape,
  normalizeCodebuddyUrl,
  toCodebuddyRuntime,
} = require('../packages/agent/electron/db/providerStorage/codebuddyShape')
const { daoToLegacyProvider, legacyToDaoProvider } = require('../packages/agent/electron/db/providerStorage/index')
const { VALID_AGENT_TYPES } = require('../packages/agent/electron/db/schema')

// ---------------------------------------------------------------------------
// A. Shape normalization（参照 codex-provider-defaults 系列风格）
// ---------------------------------------------------------------------------

test('codebuddy is a valid agent type in the DB schema enum', () => {
  assert.ok(VALID_AGENT_TYPES.includes('codebuddy'))
})

test('permission mode normalizes to the two-tier run_mode (A.4 decision)', () => {
  assert.equal(normalizeCodebuddyPermissionMode('auto'), 'auto')
  assert.equal(normalizeCodebuddyPermissionMode('readonly'), 'readonly')
  assert.equal(normalizeCodebuddyPermissionMode('yolo'), 'readonly')
  assert.equal(normalizeCodebuddyPermissionMode(''), 'readonly')
  assert.equal(normalizeCodebuddyPermissionMode(undefined), 'readonly')
})

test('url normalization strips whitespace but keeps the full endpoint path', () => {
  assert.equal(normalizeCodebuddyUrl('  https://open.bigmodel.cn/api/v1 '), 'https://open.bigmodel.cn/api/v1')
  assert.equal(normalizeCodebuddyUrl(null), '')
})

test('legacy provider payload round-trips through the storage shape', () => {
  const legacy = {
    name: 'GLM Coding',
    key: 'sk-glm-test',
    url: 'https://open.bigmodel.cn/api/v1',
    model: 'GLM-5.3',
    permissionMode: 'auto',
    website: 'https://bigmodel.cn',
    note: '智谱双协议',
  }
  const dao = legacyToDaoProvider(legacy, 'codebuddy')
  assert.equal(dao.name, 'GLM Coding')
  assert.equal(dao.config.key, 'sk-glm-test')
  assert.equal(dao.config.url, 'https://open.bigmodel.cn/api/v1')
  assert.equal(dao.config.model, 'GLM-5.3')
  assert.equal(dao.config.permissionMode, 'auto')
  assert.equal(dao.metadata.website, 'https://bigmodel.cn')
  assert.equal(dao.metadata.note, '智谱双协议')

  const back = daoToLegacyProvider({
    id: 'row-1',
    agentType: 'codebuddy',
    name: dao.name,
    config: dao.config,
    metadata: dao.metadata,
    isActive: true,
  })
  assert.equal(back.key, 'sk-glm-test')
  assert.equal(back.model, 'GLM-5.3')
  assert.equal(back.permissionMode, 'auto')
  assert.equal(back.website, 'https://bigmodel.cn')
  assert.equal(back.note, '智谱双协议')
})

test('invalid permission mode falls back to readonly through the full shape', () => {
  const { config } = normalizeCodebuddyProviderStorageShape({
    provider: { key: 'k', url: 'u', model: 'm', permissionMode: 'dangerous' },
  })
  assert.equal(config.permissionMode, 'readonly')
})

test('stored config maps to transport runtime (env-var injection contract, A.7)', () => {
  const runtime = toCodebuddyRuntime({
    key: ' sk-x ',
    url: 'https://api.kimi.com/coding/v1',
    model: 'kimi-k3.1-pro',
    permissionMode: 'auto',
  })
  assert.deepEqual(runtime, {
    apiKey: 'sk-x',
    baseUrl: 'https://api.kimi.com/coding/v1',
    model: 'kimi-k3.1-pro',
    permissionMode: 'auto',
  })
})

test('empty row config degrades to readonly empty runtime', () => {
  assert.deepEqual(toCodebuddyRuntime({}), {
    apiKey: '',
    baseUrl: '',
    model: '',
    permissionMode: 'readonly',
  })
})
