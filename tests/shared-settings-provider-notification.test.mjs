import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import { AGENT_DEFINITIONS } from '../packages/agent/src/registry/agentRegistry.js'

test('shared settings maps UI tab keys to runtime provider types', () => {
  const claude = AGENT_DEFINITIONS.find(agent => agent.key === 'claudeCode')
  const codex = AGENT_DEFINITIONS.find(agent => agent.key === 'codex')

  assert.equal(claude?.runtime?.provider, 'claude')
  assert.equal(codex?.runtime?.provider, 'codex')
})

test('CodeBuddy tab providerType routes to the codebuddy runtime provider', () => {
  // SharedSettings tabs 的 providerType = a.runtime?.provider——codebuddy
  // 页签切渠道后通知能否发出取决于该值与监听侧匹配
  const codeBuddy = AGENT_DEFINITIONS.find(agent => agent.key === 'codeBuddy')
  assert.equal(codeBuddy?.runtime?.provider, 'codebuddy')
})

test('shared settings notifies codebuddy panel after provider activation', () => {
  // 同级补全项 3：codeBuddy/index.vue 一直在等 agentType==='codebuddy' 的
  // window 事件，但 notifyProviderActivated 门禁只放行 claude/codex——
  // 共享设置弹窗 CodeBuddy 页签切渠道后面板永不刷新。锁放行分支与监听契约。
  const source = fs.readFileSync(
    new URL('../packages/agent/src/components/codeHub/SharedSettings.vue', import.meta.url),
    'utf8',
  )
  assert.match(source, /agentType !== 'claude' && agentType !== 'codex' && agentType !== 'codebuddy'/)
  assert.match(source, /dispatchEvent\(new CustomEvent\('mindcraft-provider-activated'/)

  const panel = fs.readFileSync(
    new URL('../packages/agent/src/components/codeBuddy/index.vue', import.meta.url),
    'utf8',
  )
  assert.match(panel, /event\?\.detail\?\.agentType !== 'codebuddy'/)
  assert.match(panel, /addEventListener\('mindcraft-provider-activated', onMindCraftProviderActivated\)/)
  assert.match(panel, /removeEventListener\('mindcraft-provider-activated', onMindCraftProviderActivated\)/)
})

test('embedded Claude panel consumes shared provider activation notifications', () => {
  const source = fs.readFileSync(
    new URL('../packages/agent/src/components/claudeCode/index.vue', import.meta.url),
    'utf8',
  )

  assert.match(source, /event\?\.detail\?\.agentType !== 'claude'/)
  assert.match(source, /addEventListener\('mindcraft-provider-activated', onMindCraftProviderActivated\)/)
  assert.match(source, /removeEventListener\('mindcraft-provider-activated', onMindCraftProviderActivated\)/)
})

test('embedded CodeX panel consumes shared provider activation notifications', () => {
  const source = fs.readFileSync(
    new URL('../packages/agent/src/components/codeX/index.vue', import.meta.url),
    'utf8',
  )

  assert.match(source, /event\?\.detail\?\.agentType !== 'codex'/)
  assert.match(source, /addEventListener\('mindcraft-provider-activated', onMindCraftProviderActivated\)/)
  assert.match(source, /removeEventListener\('mindcraft-provider-activated', onMindCraftProviderActivated\)/)
})

test('CodeX renderer updates only eligible chats after provider activation', () => {
  const source = fs.readFileSync(
    new URL('../packages/agent/src/components/codeX/index.vue', import.meta.url),
    'utf8',
  )
  const start = source.indexOf('async function handleProviderActivated()')
  const end = source.indexOf('\nfunction onMindCraftProviderActivated', start)
  const body = source.slice(start, end)

  assert.ok(start >= 0 && end > start, 'handleProviderActivated must remain inspectable')
  assert.match(body, /await loadCodexModelDefaults\(\)/)
  assert.match(body, /shouldApplyCodexProviderDefaultsToChat\(chat, activeId\)/)
  assert.match(body, /chat\.model = nextModel \|\| null/)
  assert.match(body, /chat\.reasoningEffort = nextEffort \|\| null/)
  assert.doesNotMatch(body, /codexAgentAbort/)
})

test('Claude renderer provider refresh never aborts the newly activated runtime', () => {
  const source = fs.readFileSync(
    new URL('../packages/agent/src/components/claudeCode/index.vue', import.meta.url),
    'utf8',
  )
  const start = source.indexOf('async function handleProviderActivated()')
  const end = source.indexOf('\nfunction onMindCraftProviderActivated', start)
  const body = source.slice(start, end)

  assert.ok(start >= 0 && end > start, 'handleProviderActivated must remain inspectable')
  assert.match(body, /await loadClaudeModelDefaults\(\)/)
  assert.doesNotMatch(
    body,
    /claudeAgentAbort/,
    'main-process resetAgentRuntime already stops old queries; a late renderer abort can kill the first new-provider turn',
  )
})
