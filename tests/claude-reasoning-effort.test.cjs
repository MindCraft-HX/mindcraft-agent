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

test('Claude slash effort changes accept max without writing provider defaults', async () => {
  const { useSlashCommands } = await import('../packages/agent/src/components/claudeCode/composables/useSlashCommands.js')
  const originalWindow = globalThis.window
  const tab = { effort: 'max' }
  let providerWrites = 0
  globalThis.window = {
    electronAPI: {
      claudeGetEffortLevel: async () => 'max',
      claudeGetModel: async () => 'claude-opus',
      claudeGetSelectedTier: async () => 'opus',
      claudeGetThinkingEnabled: async () => true,
      claudeSetEffortLevel: async () => { providerWrites += 1 },
    },
  }
  try {
    const state = useSlashCommands({
      getActiveTab: () => tab,
      onEffortChange: async (level, activeTab) => { activeTab.effort = level },
    })
    await state.loadModelPanelState()
    assert.equal(state.slashEffortLevel.value, 'max')
    await state.setEffortLevel('max')
    assert.equal(tab.effort, 'max')
    assert.equal(providerWrites, 0)
    await state.setEffortLevel('ultra')
    assert.equal(tab.effort, 'max')
  } finally {
    globalThis.window = originalWindow
  }
})

test('Claude settings, selectors and runtime expose the five SDK effort levels', () => {
  for (const relative of [
    'packages/agent/src/components/claudeCode/panelProfile.mjs',
    'packages/agent/src/components/claudeCode/components/ProviderForm.vue',
    'packages/agent/src/components/claudeCode/components/SelectModel.vue',
    'packages/agent/src/components/claudeCode/components/SlashPopup.vue',
    'packages/agent/src/components/claudeCode/components/ClaudeChannelFields.vue',
    'packages/agent/electron/claudeAgent.js',
  ]) {
    assert.match(read(relative), /'max'|value="max"/, relative)
  }
  assert.match(read('packages/agent/src/components/claudeCode/components/ProviderForm.vue'), /value="max"/)
  const main = read('packages/agent/electron/claudeAgent.js')
  assert.match(main, /new Set\(\['low', 'medium', 'high', 'xhigh', 'max'\]\)/)
  assert.match(main, /^\s+effort,$/m)
  assert.doesNotMatch(main, /effortRaw === 'max'|requestedEffort === 'max'|next\.effortLevel = 'xhigh'|s\.effortLevel = 'xhigh'/)

  const sdkTypes = read('node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts')
  assert.match(sdkTypes, /type EffortLevel = 'low' \| 'medium' \| 'high' \| 'xhigh' \| 'max'/)
  assert.match(sdkTypes, /supportedEffortLevels\?: \('low' \| 'medium' \| 'high' \| 'xhigh' \| 'max'\)\[\]/)
})
