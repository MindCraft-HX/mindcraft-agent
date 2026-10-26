import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildManagedProviderToml,
  extractProviderDraftFromToml,
  mergeManagedProviderToml,
  normalizeCodexContextWindow,
} from '../packages/agent/src/components/codeX/utils/providerToml.mjs'

test('context window is global: provider TOML never writes or strips the root override', () => {
  const toml = buildManagedProviderToml({
    name: 'kimi',
    model: 'kimi-k3.1-pro',
    url: 'https://api.moonshot.cn/v1',
    contextWindow: 1048576,
  })

  // 渠道 managed TOML 不再包含根级 model_context_window（全局配置归设置页管）
  assert.doesNotMatch(toml, /model_context_window/)
  assert.equal(extractProviderDraftFromToml('model = "kimi"\nmodel_context_window = 1048576').contextWindow, 1048576)
  assert.equal(normalizeCodexContextWindow(''), 0)
  assert.equal(normalizeCodexContextWindow('1048576'), 1048576)
  assert.equal(normalizeCodexContextWindow('1.5'), 0)
  assert.equal(normalizeCodexContextWindow('-1'), 0)

  // provider 保存（merge）不得清理根级既有的全局/手写 override
  const existing = [
    'model = "kimi-k3.1-pro"',
    'model_context_window = 524288',
    '',
    '[model_providers.kimi]',
    'name = "kimi"',
    '',
  ].join('\n')
  const merged = mergeManagedProviderToml(existing, buildManagedProviderToml({ name: 'kimi', model: 'kimi-k3.1-pro' }))
  assert.match(merged, /^model_context_window = 524288$/m)
})

test('buildManagedProviderToml keeps provider string values quoted and closed', () => {
  const toml = buildManagedProviderToml({
    name: 'mindcraft31231',
    model: 'gpt-5.4',
    url: 'https://api.mindcraft.com.cn/v1',
    reasoningEffort: 'extra_high',
    apiKey: 'sk-test',
  })

  assert.match(toml, /^model_reasoning_effort = "xhigh"$/m)
  assert.match(toml, /^model = "gpt-5\.4"$/m)
  assert.match(toml, /^model_provider = "mindcraft31231"$/m)
  assert.match(toml, /^\[model_providers\.mindcraft31231\]$/m)
  assert.match(toml, /^name = "mindcraft31231"$/m)
  assert.doesNotMatch(toml, /^name = "mindcraft31231$/m)
  assert.match(toml, /^base_url = "https:\/\/api\.mindcraft\.com\.cn\/v1"$/m)
  assert.match(toml, /^experimental_bearer_token = "sk-test"$/m)
  assert.doesNotMatch(toml, /^env_key\s*=/m)
})

test('buildManagedProviderToml puts wire_api inside the provider section, not at root', () => {
  const toml = buildManagedProviderToml({
    name: 'mindcraft',
    model: 'kimi-k3',
    url: 'https://api.mindcraft.com.cn/v1',
    apiKey: 'sk-test',
  })

  // 根级（第一个 section 之前）不得出现 wire_api —— codex 只认 provider 级 wire_api，
  // 根级是无效键（--strict-config 直接报错）
  const root = toml.split(/^\[/m)[0]
  assert.doesNotMatch(root, /wire_api/)
  assert.match(toml, /^\[model_providers\.mindcraft\]$(.|\n)*?^wire_api = "responses"$/m)
})

test('buildManagedProviderToml quotes provider table keys that need escaping', () => {
  const toml = buildManagedProviderToml({
    name: 'foo.bar baz',
    model: 'gpt-5.4',
    url: 'https://api.example.com/v1',
    apiKey: 'sk-test',
  })

  assert.match(toml, /^model_provider = "foo\.bar baz"$/m)
  assert.match(toml, /^\[model_providers\."foo\.bar baz"\]$/m)

  const draft = extractProviderDraftFromToml(toml)
  assert.equal(draft.name, 'foo.bar baz')
  assert.equal(draft.url, 'https://api.example.com/v1')
  assert.equal(draft.apiKey, 'sk-test')
})

test('extractProviderDraftFromToml reads managed provider fields from config.toml', () => {
  const draft = extractProviderDraftFromToml(`
model_reasoning_effort = "medium"
model = "gpt-5.4"
model_provider = "mindcraft31231"

[model_providers.mindcraft31231]
name = "mindcraft31231"
base_url = "https://api.mindcraft.com.cn/v1"
experimental_bearer_token = "sk-test"

[plugins.foo]
enabled = true
`)

  assert.equal(draft.name, 'mindcraft31231')
  assert.equal(draft.model, 'gpt-5.4')
  assert.equal(draft.reasoningEffort, 'medium')
  assert.equal(draft.url, 'https://api.mindcraft.com.cn/v1')
  assert.equal(draft.apiKey, 'sk-test')
})

test('extractProviderDraftFromToml only reads top-level model values', () => {
  const draft = extractProviderDraftFromToml(`
model = "newmodel"
model_provider = "default"

[api]
model = "api-model"
reasoning_effort = "low"

[model_providers.default]
name = "default"
base_url = "https://api.example.com/v1"
experimental_bearer_token = "sk-test"
`)

  assert.equal(draft.model, 'newmodel')
  assert.equal(draft.reasoningEffort, '')
})

test('mergeManagedProviderToml replaces managed provider block and preserves other sections', () => {
  const merged = mergeManagedProviderToml(
    `
model = "old-model"
model_provider = "old-provider"

[model_providers.old-provider]
name = "old-provider"
base_url = "https://old.example.com/v1"
env_key = "OPENAI_API_KEY"

[model_providers.keep-provider]
name = "keep-provider"
base_url = "https://keep.example.com/v1"
experimental_bearer_token = "keep-key"

[plugins.bar]
enabled = true

[projects.'D:/demo']
trust_level = "trusted"
`,
    buildManagedProviderToml({
      name: 'mindcraft31231',
      model: 'gpt-5.4',
      url: 'https://api.mindcraft.com.cn/v1',
      reasoningEffort: 'medium',
      apiKey: 'sk-new',
    }),
  )

  assert.doesNotMatch(merged, /old-provider/)
  assert.doesNotMatch(merged, /^env_key\s*=/m)
  assert.match(merged, /^model_provider = "mindcraft31231"$/m)
  assert.match(merged, /^\[model_providers\.mindcraft31231\]$/m)
  assert.match(merged, /^experimental_bearer_token = "sk-new"$/m)
  assert.match(merged, /^\[model_providers\.keep-provider\]$/m)
  assert.match(merged, /^base_url = "https:\/\/keep\.example\.com\/v1"$/m)
  assert.match(merged, /^\[plugins\.bar\]$/m)
  assert.match(merged, /^enabled = true$/m)
  assert.match(merged, /^\[projects\.'D:\/demo'\]$/m)
  assert.match(merged, /^trust_level = "trusted"$/m)
})

test('mergeManagedProviderToml replaces quoted managed provider sections', () => {
  const merged = mergeManagedProviderToml(
    `
model = "old"
model_provider = "foo.bar"

[model_providers."foo.bar"]
name = "foo.bar"
base_url = "https://old.example.com/v1"
experimental_bearer_token = "old-key"

[plugins.keep]
enabled = true
`,
    buildManagedProviderToml({
      name: 'foo.bar',
      model: 'new',
      url: 'https://new.example.com/v1',
      apiKey: 'new-key',
    }),
  )

  assert.doesNotMatch(merged, /old-key/)
  assert.match(merged, /^\[model_providers\."foo\.bar"\]$/m)
  assert.match(merged, /^model = "new"$/m)
  assert.match(merged, /^experimental_bearer_token = "new-key"$/m)
  assert.match(merged, /^\[plugins\.keep\]$/m)
})

console.log('codex provider toml tests passed')
