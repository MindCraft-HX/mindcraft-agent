const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8')

test('Claude provider defaults preserve every SDK effort level including max', async () => {
  const { resolveClaudeProviderDefaults } = await import('../packages/agent/src/components/claudeCode/utils/claudeProviderDefaults.mjs')
  for (const effortLevel of ['low', 'medium', 'high', 'xhigh', 'max']) {
    assert.equal(resolveClaudeProviderDefaults({ effortLevel }).effortLevel, effortLevel)
  }
  assert.equal(resolveClaudeProviderDefaults({ effortLevel: ' MAX ' }).effortLevel, 'max')
  assert.equal(resolveClaudeProviderDefaults({ effortLevel: 'ultra' }).effortLevel, 'medium')
})

test('Claude profile effort changes accept max without writing provider defaults', async () => {
  const { claudePanelProfile } = await import('../packages/agent/src/components/claudeCode/panelProfile.mjs')
  const { claudeRuntime } = await import('../packages/agent/src/components/claudeCode/utils/claudePanelRuntime.mjs')
  const prevDefaults = claudeRuntime.lastDefaults
  const prevSupported = claudeRuntime.supportedModels
  const tab = { model: 'claude-opus-4-1', effort: 'medium', modelTier: 'opus' }
  let providerWrites = 0
  try {
    claudeRuntime.supportedModels = null
    const defaults = await claudePanelProfile.loadDefaults({
      invoke: async (name) => ({
        getApiConfig: { hasApiKey: true, source: 'active-provider' },
        getModel: 'claude-opus-4-1',
        getEffortLevel: 'max',
        getSelectedTier: 'opus',
        getTierModels: { haiku: '', sonnet: '', opus: 'claude-opus-4-1', fable: '' },
        getPermissionPolicy: 'ask',
        getThinkingEnabled: true,
        getPublicProviders: { providers: [{ model: 'claude-opus-4-1', models: ['claude-opus-4-1'] }], activeIdx: 0 },
        setEffortLevel: async () => { providerWrites += 1 },
      }[name]),
    })
    assert.equal(defaults.effort, 'max')
    const runtime = claudePanelProfile.getEffortRuntime({ tab, defaults })
    assert.ok(runtime.options.some(option => option.id === 'max'))
    claudePanelProfile.onEffortChange({ tab, effort: 'max' })
    assert.equal(tab.effort, 'max')
    assert.equal(providerWrites, 0)
    claudePanelProfile.onEffortChange({ tab, effort: 'ultra' })
    assert.equal(tab.effort, null, 'unsupported effort values are rejected instead of written verbatim')
  } finally {
    claudeRuntime.lastDefaults = prevDefaults
    claudeRuntime.supportedModels = prevSupported
  }
})

test('Claude settings, selectors and runtime expose the five SDK effort levels', () => {
  for (const relative of [
    'packages/agent/src/components/claudeCode/panelProfile.mjs',
    'packages/agent/src/components/claudeCode/utils/channelAdapter.mjs',
    'packages/agent/src/components/claudeCode/components/ClaudeChannelFields.vue',
    'packages/agent/src/components/agentCommon/utils/modelDisplay.mjs',
    'packages/agent/electron/claudeAgent.js',
  ]) {
    assert.match(read(relative), /'max'|\bmax\s*:/, relative)
  }
  assert.match(read('packages/agent/src/components/claudeCode/components/ClaudeChannelFields.vue'), /id:\s*'max',\s*labelKey:\s*'settings\.reasoningMax'/)
  const main = read('packages/agent/electron/claudeAgent.js')
  assert.match(main, /new Set\(\['low', 'medium', 'high', 'xhigh', 'max'\]\)/)
  assert.match(main, /^\s+effort,$/m)
  assert.doesNotMatch(main, /effortRaw === 'max'|requestedEffort === 'max'|next\.effortLevel = 'xhigh'|s\.effortLevel = 'xhigh'/)

  const sdkTypes = read('node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts')
  assert.match(sdkTypes, /type EffortLevel = 'low' \| 'medium' \| 'high' \| 'xhigh' \| 'max'/)
  assert.match(sdkTypes, /supportedEffortLevels\?: \('low' \| 'medium' \| 'high' \| 'xhigh' \| 'max'\)\[\]/)
})
