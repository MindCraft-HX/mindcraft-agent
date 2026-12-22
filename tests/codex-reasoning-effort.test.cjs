const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const {
  getCodexReasoningEfforts,
  normalizeCodexReasoningEffort,
  supportsCodexMaxUltraReasoningEffort,
} = require('../packages/agent/src/components/codeX/utils/normalizeReasoningEffort.cjs')
const { buildCodexCliArgs } = require('../packages/agent/electron/codex/cliTransport')
const { mapReasoningEffort } = require('../packages/agent/electron/codex/reasoningMapper')
const { responsesToChatCompletions } = require('../packages/agent/electron/codex/transformRequest')

const ALL_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const LEGACY_EFFORTS = ALL_EFFORTS.slice(0, 5)

test('Codex reasoning effort accepts max and ultra while migrating extra_high', async () => {
  for (const effort of ALL_EFFORTS) {
    assert.equal(normalizeCodexReasoningEffort(effort), effort)
    assert.equal(normalizeCodexReasoningEffort(` ${effort.toUpperCase()} `), effort)
  }
  assert.equal(normalizeCodexReasoningEffort('extra_high'), 'xhigh')
  assert.equal(normalizeCodexReasoningEffort('EXTRA-HIGH'), '')
  assert.equal(normalizeCodexReasoningEffort('unknown'), '')
  assert.equal(normalizeCodexReasoningEffort(''), '')

  const esm = await import('../packages/agent/src/components/codeX/utils/normalizeReasoningEffort.mjs')
  for (const effort of ALL_EFFORTS) assert.equal(esm.normalizeCodexReasoningEffort(effort), effort)
  assert.equal(esm.normalizeCodexReasoningEffort('extra_high'), 'xhigh')
})

test('Codex max and ultra are gated to CLI 0.162.0 or newer', () => {
  assert.equal(supportsCodexMaxUltraReasoningEffort('0.161.9'), false)
  assert.equal(supportsCodexMaxUltraReasoningEffort('codex-cli 0.162.0'), false)
  assert.equal(supportsCodexMaxUltraReasoningEffort('0.162.0'), true)
  assert.equal(supportsCodexMaxUltraReasoningEffort('v0.162.1'), true)
  assert.equal(supportsCodexMaxUltraReasoningEffort('1.0.0'), true)
  assert.equal(supportsCodexMaxUltraReasoningEffort(''), false)

  assert.deepEqual(getCodexReasoningEfforts('0.161.9'), LEGACY_EFFORTS)
  assert.deepEqual(getCodexReasoningEfforts('0.162.0'), ALL_EFFORTS)
  for (const version of ['0.161.9', '']) {
    assert.equal(normalizeCodexReasoningEffort('max', { cliVersion: version }), 'xhigh')
    assert.equal(normalizeCodexReasoningEffort('ultra', { cliVersion: version }), 'xhigh')
    assert.equal(normalizeCodexReasoningEffort('high', { cliVersion: version }), 'high')
  }
  assert.equal(normalizeCodexReasoningEffort('max', { cliVersion: '0.162.0' }), 'max')
  assert.equal(normalizeCodexReasoningEffort('ultra', { cliVersion: '0.162.0' }), 'ultra')
})

test('Codex CLI transport preserves max and ultra config values', () => {
  for (const effort of ['max', 'ultra']) {
    const args = buildCodexCliArgs({ modelReasoningEffort: effort })
    const index = args.indexOf(`model_reasoning_effort="${effort}"`)
    assert.ok(index > 0)
    assert.equal(args[index - 1], '--config')
  }
})

test('Codex chat proxy preserves max and ultra for OpenRouter', () => {
  assert.equal(mapReasoningEffort('max'), 'max')
  assert.equal(mapReasoningEffort('ultra'), 'ultra')
  assert.equal(mapReasoningEffort('max', 'openrouter'), 'max')
  assert.equal(mapReasoningEffort('ultra', 'openrouter'), 'ultra')

  for (const effort of ['max', 'ultra']) {
    const result = responsesToChatCompletions(
      { model: 'openrouter/gpt-5.4', input: [], reasoning: { effort } },
      'openrouter/gpt-5.4',
      'https://openrouter.ai/api/v1',
    )
    assert.equal(result.reasoning?.effort, effort)
  }
})

test('Codex effort selectors and runtime use the shared version gate', () => {
  const root = path.resolve(__dirname, '..')
  const read = relative => fs.readFileSync(path.join(root, relative), 'utf8')
  for (const [relative, pattern] of [
    ['packages/agent/src/components/codeX/panelProfile.mjs', /supportsCodexMaxUltraReasoningEffort/],
    ['packages/agent/src/components/codeX/panelProfile.mjs', /versionHintKey:\s*'agent\.maxUltraVersionHint'/],
    ['packages/agent/src/components/codeX/components/CodexChannelFields.vue', /getCodexReasoningEfforts/],
    ['packages/agent/src/components/codeX/components/CodexChannelFields.vue', /maxUltraVersionHint/],
    ['packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', /versionHintKey/],
  ]) {
    assert.match(read(relative), pattern, relative)
  }
  for (const locale of ['zh-CN', 'en']) {
    const hint = JSON.parse(read(`src/locales/${locale}.json`)).agent.maxUltraVersionHint
    assert.match(hint, /0\.162\.0/, `${locale}: the hint must name the minimum CLI version`)
  }
  const apiSetting = read('packages/agent/src/components/codeX/components/APISetting.vue')
  assert.match(apiSetting, /<CodexChannelFields[^>]*:cli-version="cliVersion"/)
  assert.match(apiSetting, /codexGetApiConfig/)
  assert.match(
    read('packages/agent/electron/codexAgent.js'),
    /normalizeCodexReasoningEffort\(reasoningEffort, \{ cliVersion: cliCapability\.version \}\)/,
  )
})

test('Codex panel profile declares CLI-version gated effort options', async () => {
  const { codexPanelProfile } = await import('../packages/agent/src/components/codeX/panelProfile.mjs')
  const { resolveEffortOptions } = await import('../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs')
  assert.equal(codexPanelProfile.effort.source, 'cli-version')
  assert.deepEqual(codexPanelProfile.effort.options.map(o => o.id), LEGACY_EFFORTS)
  assert.deepEqual(codexPanelProfile.effort.gatedOptions.map(o => o.id), ['max', 'ultra'])
  assert.deepEqual(resolveEffortOptions(codexPanelProfile, codexPanelProfile.getEffortRuntime({ defaults: { cliVersion: '0.161.9' } })).map(o => o.id), LEGACY_EFFORTS)
  assert.deepEqual(resolveEffortOptions(codexPanelProfile, codexPanelProfile.getEffortRuntime({ defaults: { cliVersion: '0.162.0' } })).map(o => o.id), ALL_EFFORTS)
  assert.equal(codexPanelProfile.effort.versionHintKey, 'agent.maxUltraVersionHint')
  assert.equal(codexPanelProfile.getEffortRuntime({ defaults: { cliVersion: '0.162.0' } }).cliVersion, '0.162.0')
})
