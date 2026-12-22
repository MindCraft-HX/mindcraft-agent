import test from 'node:test'
import assert from 'node:assert/strict'

import { claudePanelProfile } from '../packages/agent/src/components/claudeCode/panelProfile.mjs'
import { claudeRuntime } from '../packages/agent/src/components/claudeCode/utils/claudePanelRuntime.mjs'
import { useModelPalette } from '../packages/agent/src/components/agentCommon/composables/useModelPalette.js'

test('Claude model palette displays current session state over global defaults without rewriting provider defaults', async () => {
  const prevDefaults = claudeRuntime.lastDefaults
  const prevSupported = claudeRuntime.supportedModels
  const tab = { model: 'provider-opus-model', effort: 'high' }
  let globalEffortWrites = 0

  try {
    claudeRuntime.supportedModels = null
    const defaults = await claudePanelProfile.loadDefaults({
      invoke: async (name) => ({
        getApiConfig: { hasApiKey: true, source: 'active-provider' },
        getModel: 'provider-sonnet-model',
        getEffortLevel: 'medium',
        getSelectedTier: 'sonnet',
        getTierModels: {
          haiku: '',
          sonnet: 'provider-sonnet-model',
          opus: 'provider-opus-model',
          fable: '',
        },
        getPermissionPolicy: 'ask',
        getThinkingEnabled: true,
        getPublicProviders: {
          providers: [{ model: 'provider-sonnet-model', models: ['provider-sonnet-model', 'provider-opus-model'] }],
          activeIdx: 0,
        },
        setEffortLevel: async () => { globalEffortWrites += 1; return true },
      }[name]),
    })

    const modelRuntime = claudePanelProfile.getModelRuntime({ tab })
    const effortRuntime = claudePanelProfile.getEffortRuntime({ tab, defaults })
    const palette = useModelPalette({
      getPayload: () => ({
        models: modelRuntime.options,
        currentModel: tab.model || defaults.model,
        efforts: effortRuntime.options,
        currentEffort: tab.effort || defaults.effort,
      }),
    })
    void palette.open()

    assert.equal(palette.payload.value.currentModel, 'provider-opus-model')
    assert.equal(palette.payload.value.currentEffort, 'high')
    palette.cancel()

    claudePanelProfile.onEffortChange({ tab, effort: 'low' })
    assert.equal(tab.effort, 'low')
    assert.equal(claudeRuntime.lastDefaults.effort, 'medium')
    assert.equal(globalEffortWrites, 0, 'session effort changes must not rewrite provider defaults')
  } finally {
    claudeRuntime.lastDefaults = prevDefaults
    claudeRuntime.supportedModels = prevSupported
  }
})
