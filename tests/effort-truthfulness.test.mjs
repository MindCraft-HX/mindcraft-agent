import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { effortLabelKey } from '../packages/agent/src/components/agentCommon/utils/modelDisplay.mjs'
import { resolveEffortOptions } from '../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs'
import { claudePanelProfile } from '../packages/agent/src/components/claudeCode/panelProfile.mjs'
import {
  claudeRuntime,
  nearestClaudeEffortId,
  resolveClaudeModelTier,
  resolveClaudeSupportedEffortIds,
} from '../packages/agent/src/components/claudeCode/utils/claudePanelRuntime.mjs'
import { codexPanelProfile } from '../packages/agent/src/components/codeX/panelProfile.mjs'
import {
  getCodexReasoningEfforts,
  normalizeCodexReasoningEffort,
  supportsCodexMaxUltraReasoningEffort,
} from '../packages/agent/src/components/codeX/utils/normalizeReasoningEffort.mjs'
import { codexRuntime } from '../packages/agent/src/components/codeX/utils/codexPanelRuntime.mjs'
import { antigravityPanelProfile } from '../packages/agent/src/components/antigravity/panelProfile.mjs'
import {
  deriveAcpThoughtLevels,
  getAcpRuntimeSelectors,
} from '../packages/agent/src/components/antigravity/utils/acpRuntime.mjs'
import { codeBuddyPanelProfile } from '../packages/agent/src/components/codeBuddy/panelProfile.mjs'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')
const readLocale = name => JSON.parse(read(`src/locales/${name}.json`))
const {
  buildCodebuddyCliArgs,
  RESPONSES_SUPPORTED_EFFORTS,
} = require('../packages/agent/electron/codebuddy/cliTransport')
const { buildCodexCliArgs } = require('../packages/agent/electron/codex/cliTransport')

function localeValue(dict, key) {
  return key.split('.').reduce((value, part) => value?.[part], dict)
}

test('effort ids stay raw English and map to the unified Chinese / English labels', () => {
  const zh = readLocale('zh-CN')
  const en = readLocale('en')
  const expected = {
    minimal: ['slashCmd.effortMinimal', '最低', 'Minimal'],
    low: ['slashCmd.effortLow', '低', 'Low'],
    medium: ['slashCmd.effortMedium', '中', 'Medium'],
    high: ['slashCmd.effortHigh', '高', 'High'],
    xhigh: ['slashCmd.effortXHigh', '超高', 'XHigh'],
    max: ['slashCmd.effortMax', '最大', 'Max'],
    ultra: ['slashCmd.effortUltra', '极高', 'Ultra'],
  }
  for (const [id, [key, zhLabel, enLabel]] of Object.entries(expected)) {
    assert.equal(id, id.toLowerCase())
    assert.doesNotMatch(id, /[一-鿿]/, 'internal ids are never localized')
    assert.equal(effortLabelKey(id), key)
    assert.equal(localeValue(zh, key), zhLabel)
    assert.equal(localeValue(en, key), enLabel)
  }
  assert.equal(effortLabelKey('高'), '', 'localized labels are not accepted as ids')
  assert.equal(effortLabelKey('unknown', 'fallback.key'), 'fallback.key')
})

test('Claude Code resolves real per-tier effort levels from supportedModels(), clamps switches and keeps raw values', () => {
  const prevSupported = claudeRuntime.supportedModels
  const prevDefaults = claudeRuntime.lastDefaults
  const tiers = [
    { value: 'default', resolvedModel: 'claude-opus-5-5', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { value: 'fable', resolvedModel: 'claude-fable-5-1', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { value: 'opus', resolvedModel: 'claude-opus-5-5', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { value: 'haiku', resolvedModel: 'claude-haiku-5-5', supportedEffortLevels: ['low', 'medium'] },
  ]
  const tierModels = {
    haiku: 'claude-haiku-4-5',
    sonnet: 'claude-sonnet-4-5',
    opus: 'claude-opus-4-1',
    fable: '',
  }
  try {
    claudeRuntime.supportedModels = { ok: true, source: 'cli', tiers }
    claudeRuntime.lastDefaults = {
      model: 'claude-sonnet-4-5',
      selectedTier: 'sonnet',
      effort: 'medium',
      tierModels,
    }
    // Channel model ids map through tierModels to the SDK tier's supportedEffortLevels.
    const haiku = resolveClaudeSupportedEffortIds({ tab: { model: 'claude-haiku-4-5' } })
    assert.equal(haiku.tier, 'haiku')
    assert.equal(haiku.source, 'model')
    assert.deepEqual(haiku.ids, ['low', 'medium'])
    const opus = resolveClaudeSupportedEffortIds({ tab: { model: 'claude-opus-4-1' } })
    assert.equal(opus.tier, 'opus')
    assert.deepEqual(opus.ids, ['low', 'medium', 'high', 'xhigh', 'max'])
    assert.equal(resolveClaudeModelTier({ tab: { model: 'claude-sonnet-5-5' } }), 'sonnet')
    // Unknown custom models do not borrow a tier's limits: fall back to the static five levels.
    const unknown = resolveClaudeSupportedEffortIds({ tab: { model: 'custom-model' } })
    assert.equal(unknown.source, 'fallback')
    assert.deepEqual(unknown.ids, ['low', 'medium', 'high', 'xhigh', 'max'])
    assert.equal(nearestClaudeEffortId('max', ['low', 'medium']), 'medium')
    assert.equal(nearestClaudeEffortId('medium', ['low', 'high']), 'high')
    assert.equal(nearestClaudeEffortId('max', ['low', 'medium', 'high', 'xhigh', 'max']), 'max')

    const runtime = claudePanelProfile.getEffortRuntime({ tab: { model: 'claude-haiku-4-5' } })
    assert.deepEqual(runtime.options.map(option => option.id), ['low', 'medium'])
    assert.deepEqual(runtime.options.map(option => option.labelKey), ['slashCmd.effortLow', 'slashCmd.effortMedium'])

    // Switching from sonnet (max) to haiku clamps the session to a level haiku really supports.
    const tab = { model: 'claude-sonnet-4-5', effort: 'max', modelTier: 'sonnet' }
    claudePanelProfile.onModelChange({ tab, model: 'claude-haiku-4-5' })
    assert.equal(tab.modelTier, 'haiku')
    assert.equal(tab.effort, 'medium')
    // Raw English values are stored; localized labels and unsupported levels are rejected.
    claudePanelProfile.onEffortChange({ tab, effort: 'low' })
    assert.equal(tab.effort, 'low')
    claudePanelProfile.onEffortChange({ tab, effort: 'max' })
    assert.equal(tab.effort, 'medium')
    claudePanelProfile.onEffortChange({ tab, effort: '最大' })
    assert.equal(tab.effort, null)

    // Main-process static fallback (probe failed) must not pretend to be real per-model data.
    claudeRuntime.supportedModels = {
      ok: false,
      source: 'static',
      tiers: tiers.map(tier => ({ ...tier, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] })),
    }
    const fallback = claudePanelProfile.getEffortRuntime({ tab: { model: 'claude-haiku-4-5' } })
    assert.equal(fallback.source, 'fallback')
    assert.deepEqual(fallback.options.map(option => option.id), ['low', 'medium', 'high', 'xhigh', 'max'])
  } finally {
    claudeRuntime.supportedModels = prevSupported
    claudeRuntime.lastDefaults = prevDefaults
  }
})

test('Codex keeps raw English effort values, gates max/ultra by CLI 0.162.0 and rejects localized input', () => {
  const prevDefaults = codexRuntime.lastDefaults
  try {
    assert.equal(supportsCodexMaxUltraReasoningEffort('0.161.9'), false)
    assert.equal(supportsCodexMaxUltraReasoningEffort('0.162.0'), true)
    assert.deepEqual(getCodexReasoningEfforts('0.161.9'), ['minimal', 'low', 'medium', 'high', 'xhigh'])
    assert.deepEqual(getCodexReasoningEfforts('0.162.0'), ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
    for (const id of ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']) {
      assert.equal(normalizeCodexReasoningEffort(id), id)
      assert.equal(effortLabelKey(id).startsWith('slashCmd.effort'), true)
    }
    assert.equal(normalizeCodexReasoningEffort('极高'), '')
    assert.equal(normalizeCodexReasoningEffort('最大'), '')
    assert.equal(normalizeCodexReasoningEffort('extra_high'), 'xhigh')
    assert.equal(normalizeCodexReasoningEffort('max', { cliVersion: '0.161.9' }), 'xhigh')
    assert.equal(normalizeCodexReasoningEffort('ultra', { cliVersion: '0.161.9' }), 'xhigh')
    assert.equal(normalizeCodexReasoningEffort('ultra', { cliVersion: '0.162.0' }), 'ultra')

    const profileIds = codexPanelProfile.effort.options.map(option => option.id)
    assert.deepEqual(profileIds, ['minimal', 'low', 'medium', 'high', 'xhigh'])
    assert.deepEqual(codexPanelProfile.effort.gatedOptions.map(option => option.id), ['max', 'ultra'])
    assert.equal(codexPanelProfile.effort.options.every(option => option.labelKey?.startsWith('slashCmd.effort')), true)
    assert.equal(profileIds.some(id => /[一-鿿]/.test(id)), false)
    const oldOptions = resolveEffortOptions(codexPanelProfile, codexPanelProfile.getEffortRuntime({ defaults: { cliVersion: '0.161.9' } }))
    assert.deepEqual(oldOptions.map(option => option.id), ['minimal', 'low', 'medium', 'high', 'xhigh'])
    const newOptions = resolveEffortOptions(codexPanelProfile, codexPanelProfile.getEffortRuntime({ defaults: { cliVersion: '0.162.0' } }))
    assert.deepEqual(newOptions.map(option => option.id), ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])

    // Profile writes keep raw values and respect the CLI version gate; localized labels never get stored.
    codexRuntime.lastDefaults = { model: 'gpt-5.4', effort: 'medium', cliVersion: '0.161.9' }
    const tab = { model: 'gpt-5.4', effort: 'medium' }
    codexPanelProfile.onEffortChange({ tab, effort: 'ultra' })
    assert.equal(tab.effort, 'xhigh')
    assert.equal(tab.reasoningEffort, 'xhigh')
    codexPanelProfile.onEffortChange({ tab, effort: '极高' })
    assert.equal(tab.effort, null)
    codexRuntime.lastDefaults = { model: 'gpt-5.4', effort: 'medium', cliVersion: '0.162.0' }
    codexPanelProfile.onEffortChange({ tab, effort: 'ultra' })
    assert.equal(tab.effort, 'ultra')
    assert.equal(tab.reasoningEffort, 'ultra')

    // Request/config layer preserves raw English values (never the Chinese display label).
    const args = buildCodexCliArgs({ modelReasoningEffort: 'ultra' })
    assert.ok(args.includes('model_reasoning_effort="ultra"'))
    assert.ok(args.some(part => part.includes('model_reasoning_effort')))
    assert.equal(args.some(part => part.includes('极高')), false)
  } finally {
    codexRuntime.lastDefaults = prevDefaults
  }
})

test('Antigravity derives thought levels per ACP model, clamps on model switch and sends raw English values', async () => {
  const fixture = JSON.parse(read('tests/fixtures/antigravity/multiturn.json'))
  const modeFixture = JSON.parse(read('tests/fixtures/antigravity/modes-models.json'))
  const capabilities = structuredClone(fixture.sessionNewResult)
  capabilities.configOptions = structuredClone(modeFixture.calls[3].response.result.configOptions)

  // Only the levels the ACP session reports for each base model are offered.
  assert.deepEqual(deriveAcpThoughtLevels(capabilities, 'gemini-4-neon').map(option => option.id), ['low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(deriveAcpThoughtLevels(capabilities, 'gemini-4-carbon').map(option => option.id), ['low', 'medium', 'high'])
  assert.deepEqual(deriveAcpThoughtLevels(capabilities, 'gemini-3.1-pro').map(option => option.id), ['low', 'high'])
  assert.deepEqual(getAcpRuntimeSelectors(capabilities).effort.options.map(option => option.id), ['low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(getAcpRuntimeSelectors(null).effort.options, [])

  const tab = {
    sessionId: 'antigravity-session-test',
    model: 'gemini-4-neon',
    effort: 'xhigh',
    runMode: 'default',
    _sessionCapabilities: capabilities,
  }
  // Switching to carbon: CLI returns the new configOptions (thought_level now low/medium/high, current high).
  const nextConfigOptions = structuredClone(capabilities.configOptions).map(option => {
    if (option.id === 'model') return { ...option, currentValue: 'gemini-4-carbon' }
    if (option.id === 'thought_level') {
      return { ...option, currentValue: 'high', options: option.options.filter(item => item.value !== 'xhigh') }
    }
    return option
  })
  const calls = []
  const invoke = (name, payload) => {
    calls.push({ name, payload })
    return Promise.resolve({ ok: true, configOptions: nextConfigOptions })
  }
  await antigravityPanelProfile.onModelChange({ tab, model: 'gemini-4-carbon', invoke })
  assert.deepEqual(calls[0], {
    name: 'setConfigOption',
    payload: { sessionId: tab.sessionId, configId: 'model', value: 'gemini-4-carbon' },
  })
  assert.equal(tab.model, 'gemini-4-carbon')
  assert.equal(tab.effort, 'high', 'xhigh is not offered by carbon; the runtime current level (high) is applied')
  assert.deepEqual(antigravityPanelProfile.getEffortRuntime({ tab }).options.map(option => option.id), ['low', 'medium', 'high'])

  // Raw English values go to ACP; unoffered / localized values are rejected before IPC.
  const before = calls.length
  const rejected = await antigravityPanelProfile.onEffortChange({ tab, effort: '高', invoke })
  assert.equal(rejected?.ok, false)
  assert.equal(calls.length, before)
  const rejectedLevel = await antigravityPanelProfile.onEffortChange({ tab, effort: 'xhigh', invoke })
  assert.equal(rejectedLevel?.ok, false)
  assert.equal(calls.length, before)
  tab._sessionCapabilities = capabilities
  calls.length = 0
  await antigravityPanelProfile.onEffortChange({ tab, effort: 'low', invoke })
  assert.deepEqual(calls[0], {
    name: 'setConfigOption',
    payload: { sessionId: tab.sessionId, configId: 'thought_level', value: 'low' },
  })
  assert.equal(calls[0].payload.value, 'low')
  assert.equal(antigravityPanelProfile.query.effortField, 'thoughtLevel')
})

test('WorkBuddy offers exactly the six CLI/Responses effort values as raw ids and never sends localized labels', () => {
  const levels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  assert.deepEqual(RESPONSES_SUPPORTED_EFFORTS, levels)
  assert.deepEqual(codeBuddyPanelProfile.effort.options.map(option => option.id), levels)
  assert.equal(codeBuddyPanelProfile.effort.source, 'static')
  assert.equal(codeBuddyPanelProfile.effort.apiKeyModeNote, 'agent.effortDecidedByServer')
  assert.equal(codeBuddyPanelProfile.effort.options.every(option => !/[一-鿿]/.test(option.id)), true)
  for (const level of levels) {
    const args = buildCodebuddyCliArgs({ effort: level, capabilities: { effort: true } })
    assert.equal(args[args.indexOf('--effort') + 1], level)
    assert.equal(effortLabelKey(level).startsWith('slashCmd.effort'), true)
  }
  const rejected = buildCodebuddyCliArgs({ effort: '极高', capabilities: { effort: true } })
  assert.equal(rejected.includes('--effort'), false, 'localized effort labels never reach --effort')
  assert.equal(buildCodebuddyCliArgs({ effort: 'ultra', capabilities: { effort: true } }).includes('--effort'), false)

  const main = read('packages/agent/electron/codebuddyAgent.js')
  assert.match(main, /effortOptions: responsesChannel \? \[\.\.\.RESPONSES_SUPPORTED_EFFORTS\] : \[\]/)
  assert.match(main, /const responsesChannel = isResponsesApi\(rt\.api\)/)
  const transport = read('packages/agent/electron/codebuddy/cliTransport.js')
  assert.match(transport, /RESPONSES_SUPPORTED_EFFORTS = Object\.freeze\(\['minimal', 'low', 'medium', 'high', 'xhigh', 'max'\]\)/)
  assert.match(transport, /reasoning: \{ defaultEffort: RESPONSES_DEFAULT_EFFORT, supportedEfforts: \[\.\.\.RESPONSES_SUPPORTED_EFFORTS\] \}/)
  // Only the Responses channel receives supportedEfforts; Chat channels keep the disabled/explained state.
  assert.match(transport, /if \(effort && capabilities\?\.effort !== false && \['minimal', 'low', 'medium', 'high', 'xhigh', 'max'\]\.includes\(effort\)\)/)
})

test('shared effort clamps and request payload use raw options and sanitize unknown/localized values', () => {
  const source = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  const start = source.indexOf('const EFFORT_ORDER =')
  const helperStart = source.indexOf('function effectiveEffortForTab(')
  const helperEnd = source.indexOf('\n}', helperStart) + 2
  assert.ok(start >= 0 && helperStart > start && helperEnd > helperStart)
  const loadHelpers = ({ activeTab, availableEffortOptions, providerDefaults = {}, profile, saveHistory = () => {}, invoke = () => {} }) => new Function(
    'activeTab', 'availableEffortOptions', 'providerDefaults', 'profile', 'saveHistory', 'invoke',
    `${source.slice(start, helperEnd)}\nreturn { resolveFallbackEffortId, clampEffortToAvailable, effectiveEffortForTab }`,
  )(activeTab, availableEffortOptions, providerDefaults, profile, saveHistory, invoke)

  const tab = { effort: 'max' }
  const changes = []
  let saves = 0
  const helpers = loadHelpers({
    activeTab: { value: tab },
    availableEffortOptions: { value: [{ id: 'low' }, { id: 'medium' }] },
    providerDefaults: { value: { effort: 'medium' } },
    profile: { effort: { default: 'medium' }, onEffortChange: event => changes.push(event.effort) },
    saveHistory: () => { saves += 1 },
  })
  assert.equal(helpers.effectiveEffortForTab(tab), 'medium')
  assert.equal(helpers.clampEffortToAvailable(tab), true)
  assert.equal(tab.effort, 'medium')
  assert.deepEqual(changes, ['medium'])
  assert.equal(saves, 1)
  assert.equal(helpers.effectiveEffortForTab({ effort: 'low' }), 'low')
  assert.equal(helpers.effectiveEffortForTab({ effort: '高' }), 'medium', 'localized values fall back to a real offered option')
  // When controls are unavailable, a known raw value is kept but localized values are never sent.
  const unavailable = loadHelpers({
    activeTab: { value: { effort: 'max' } },
    availableEffortOptions: { value: [] },
    profile: { effort: {} },
  })
  assert.equal(unavailable.effectiveEffortForTab({ effort: 'max' }), 'max')
  assert.equal(unavailable.effectiveEffortForTab({ effort: '最大' }), '')
})
