import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getApiBasePresets,
  searchApiBasePresets,
} from '../packages/agent/src/components/agentCommon/utils/apiBaseCatalog.mjs'

test('API Base catalog separates Claude and Codex protocol presets', () => {
  const claude = getApiBasePresets('claude')
  const codex = getApiBasePresets('codex')

  assert.ok(claude.some(item => item.id === 'anthropic'))
  assert.equal(claude[0].id, 'mindcraft-api-anthropic')
  assert.deepEqual(claude[0], { id: 'mindcraft-api-anthropic', agentType: 'claude', label: 'MindCraft API', url: 'https://api.mindcraft.com.cn', keywords: ['mindcraft', 'mc'] })
  assert.equal(codex[0].id, 'mindcraft-api')
  assert.deepEqual(codex[0], { id: 'mindcraft-api', agentType: 'codex', label: 'MindCraft API', url: 'https://api.mindcraft.com.cn/v1', keywords: ['mindcraft', 'mc'] })
  assert.deepEqual(claude.find(item => item.id === 'kimi-api-anthropic'), {
    id: 'kimi-api-anthropic',
    agentType: 'claude',
    label: 'Kimi API',
    url: 'https://api.moonshot.cn/anthropic',
    keywords: ['kimi', 'moonshot', '月之暗面'],
  })
  assert.deepEqual(claude.find(item => item.id === 'kimi-coding-plan-anthropic'), {
    id: 'kimi-coding-plan-anthropic',
    agentType: 'claude',
    label: 'Kimi Coding Plan',
    url: 'https://api.kimi.com/coding/',
    keywords: ['kimi', 'coding', 'plan', '月之暗面'],
  })
  assert.ok(claude.every(item => item.agentType === 'claude'))
  assert.ok(codex.some(item => item.id === 'openai' && item.apiFormat === 'responses'))
  // DeepSeek 不锁定默认接口：v4-flash 起原生支持 Responses API，
  // 省略 apiFormat 即走全局默认 responses（与 mindcraft-api 一致）。
  assert.ok(codex.some(item => item.id === 'deepseek' && !('apiFormat' in item)))
  assert.deepEqual(codex.find(item => item.id === 'kimi-coding-plan'), {
    id: 'kimi-coding-plan',
    agentType: 'codex',
    label: 'Kimi Coding Plan',
    url: 'https://api.kimi.com/coding/v1',
    apiFormat: 'chat',
    keywords: ['kimi', 'coding', 'plan', '月之暗面'],
  })
  assert.ok(codex.every(item => item.agentType === 'codex'))
})

test('API Base catalog supports case-insensitive fuzzy lookup by name, URL, and aliases', () => {
  assert.deepEqual(searchApiBasePresets('codex', 'router').map(item => item.id), ['openrouter', 'therouter'])
  assert.deepEqual(searchApiBasePresets('claude', '智谱').map(item => item.id), ['zhipu-anthropic'])
  assert.deepEqual(searchApiBasePresets('codex', 'siliconflow.cn/v1').map(item => item.id), ['siliconflow'])
  assert.deepEqual(searchApiBasePresets('codex', 'coding plan').map(item => item.id), ['kimi-coding-plan'])
  assert.deepEqual(searchApiBasePresets('claude', 'mindcraft').map(item => item.id), ['mindcraft-api-anthropic'])
  assert.deepEqual(searchApiBasePresets('codex', 'mindcraft').map(item => item.id), ['mindcraft-api'])
})

test('API Base catalog carries the verified Antigravity and WorkBuddy channel presets', () => {
  // 两家的地址都是基址：Antigravity 由 CLI 拼 /v1beta，WorkBuddy 由 CLI 拼 /chat/completions。
  const antigravity = getApiBasePresets('antigravity')
  const codebuddy = getApiBasePresets('codebuddy')
  assert.deepEqual(antigravity.map(item => item.id), ['mindcraft-antigravity', 'gemini'])
  assert.equal(antigravity[0].url, 'https://api.mindcraft.com.cn/antigravity')
  assert.equal(antigravity[1].url, 'https://generativelanguage.googleapis.com')
  assert.deepEqual(codebuddy.map(item => item.id), ['glm-coding-plan-codebuddy'])
  assert.equal(codebuddy[0].url, 'https://open.bigmodel.cn/api/coding/paas/v4')
  for (const item of [...antigravity, ...codebuddy]) {
    assert.doesNotMatch(item.url, /\/v1beta$|\/chat\/completions$/, item.id)
    assert.ok(!('apiFormat' in item), `${item.id}: the CLI picks the protocol`)
  }
  assert.deepEqual(searchApiBasePresets('antigravity', '反代').map(item => item.id), ['mindcraft-antigravity'])
  assert.deepEqual(searchApiBasePresets('codebuddy', '智谱').map(item => item.id), ['glm-coding-plan-codebuddy'])
})

test('API Base catalog does not advertise unsupported agent types', () => {
  assert.deepEqual(getApiBasePresets('gemini'), [])
  assert.deepEqual(searchApiBasePresets('gemini', 'openai'), [])
})
