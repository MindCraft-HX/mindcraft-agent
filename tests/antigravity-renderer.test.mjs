import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

import {
  deriveAcpModelOptions,
  deriveAcpRunModes,
  deriveAcpThoughtLevels,
  getAcpRuntimeSelectors,
} from '../packages/agent/src/components/antigravity/utils/acpRuntime.mjs'
import { antigravityPanelProfile } from '../packages/agent/src/components/antigravity/panelProfile.mjs'
import { antigravityEventsToMessages } from '../packages/agent/src/components/antigravity/utils/historyEvents.mjs'
import {
  antigravityLoginBadge,
  buildAntigravityConfigPatch,
} from '../packages/agent/src/components/antigravity/utils/settingsModel.mjs'
import {
  AGENT_DEFINITIONS,
  validateAllAgentDefinitions,
} from '../packages/agent/src/registry/agentRegistry.js'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc')
const fixture = JSON.parse(fs.readFileSync('tests/fixtures/antigravity/multiturn.json', 'utf8'))
const modeFixture = JSON.parse(fs.readFileSync('tests/fixtures/antigravity/modes-models.json', 'utf8'))

function runtimeWithAllThoughtLevels() {
  const capabilities = structuredClone(fixture.sessionNewResult)
  capabilities.configOptions = structuredClone(modeFixture.calls[3].response.result.configOptions)
  return capabilities
}

test('P0 configOptions fixture drives model, run mode, and per-model thought levels without static lists', () => {
  const capabilities = runtimeWithAllThoughtLevels()
  assert.equal(deriveAcpModelOptions(capabilities).length, 8)
  assert.deepEqual(deriveAcpThoughtLevels(capabilities, 'gemini-4-neon').map(option => option.id),
    ['low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(deriveAcpThoughtLevels(capabilities, 'gemini-4-carbon').map(option => option.id),
    ['low', 'medium', 'high'])
  assert.deepEqual(deriveAcpThoughtLevels(capabilities, 'gemini-3.1-pro').map(option => option.id), ['low', 'high'])
  assert.deepEqual(deriveAcpRunModes(capabilities).map(option => option.id), ['default', 'accept-edits', 'plan'])
  assert.deepEqual(getAcpRuntimeSelectors(null).effort.options, [])
  assert.deepEqual(getAcpRuntimeSelectors(null).model.options, [])
  assert.deepEqual(deriveAcpThoughtLevels({ configOptions: capabilities.configOptions }), [],
    'thought_level declarations without availableModels are not a sufficient runtime source')
})

test('panel profile consumes ACP runtime selectors and writes base model through config option', async () => {
  const capabilities = runtimeWithAllThoughtLevels()
  const tab = { sessionId: 'antigravity-session-test', model: 'gemini-4-neon', _sessionCapabilities: capabilities }
  assert.deepEqual(antigravityPanelProfile.getEffortRuntime({ tab }).options.map(option => option.id),
    ['low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(antigravityPanelProfile.getRunModeRuntime({ tab }).options.map(option => option.id),
    ['default', 'accept-edits', 'plan'])
  assert.equal(antigravityPanelProfile.getModelRuntime({ tab }).currentValue, 'gemini-4-neon')
  assert.equal(antigravityPanelProfile.capabilities.images, true)
  assert.equal(antigravityPanelProfile.capabilities.approvals, false)
  assert.equal(antigravityPanelProfile.sessionPrefix, 'antigravity-session-')

  const calls = []
  const invoke = (name, payload) => {
    calls.push({ name, payload })
    return Promise.resolve({ ok: true })
  }
  await antigravityPanelProfile.onModelChange({ tab, model: 'gemini-4-carbon', invoke })
  await antigravityPanelProfile.onEffortChange({ tab, effort: 'xhigh', invoke })
  await antigravityPanelProfile.onRunModeChange({ tab, mode: 'plan', invoke })
  assert.deepEqual(calls, [
    { name: 'setConfigOption', payload: { sessionId: tab.sessionId, configId: 'model', value: 'gemini-4-carbon' } },
    { name: 'setConfigOption', payload: { sessionId: tab.sessionId, configId: 'thought_level', value: 'xhigh' } },
    { name: 'setMode', payload: { sessionId: tab.sessionId, modeId: 'plan' } },
  ])
  assert.equal(antigravityPanelProfile.query.effortField, 'thoughtLevel')
})

test('settings patch preserves a saved key, only returns key presence, and exposes subscription status', () => {
  const base = {
    baseUrl: 'https://api.mindcraft.com.cn/antigravity', model: 'gemini-3.1-pro',
    thoughtLevel: 'high', runMode: 'default', noProxy: true, apiKey: '',
  }
  assert.equal('apiKey' in buildAntigravityConfigPatch(base), false)
  assert.equal(buildAntigravityConfigPatch({ ...base, apiKey: ' new-secret ' }).apiKey, 'new-secret')
  assert.equal(antigravityLoginBadge({ loggedIn: true }).key, 'agent.antigravityLoginLoggedIn')
  assert.equal(antigravityLoginBadge({ status: 'cli_not_found' }).key, 'agent.antigravityLoginCliNotFound')
})

test('official transcript events reuse renderer cards and restore text, reasoning, and tools', () => {
  const { readAntigravityHistorySync } = require('../packages/agent/electron/antigravity/historyReader')
  const { events } = readAntigravityHistorySync('tests/fixtures/antigravity/transcript-full.jsonl')
  let id = 0
  const messages = antigravityEventsToMessages(events, { nextMsgId: () => ++id, cwd: 'D:/workspace' })
  assert.ok(messages.some(message => message.role === 'user' && message.text.includes('请读取文件')))
  assert.ok(messages.some(message => message.role === 'assistant' && message.text === 'first line: antigravity tool demo'))
  assert.ok(messages.some(message => message.toolName === 'thinking'))
  assert.ok(messages.some(message => message.toolName === 'read_file' && message.toolResultContent.includes('Showing lines')))
  assert.ok(messages.every(message => message.status !== 'running'))
})

test('Antigravity registration is valid and mapped to the ACP provider', () => {
  const definition = AGENT_DEFINITIONS.find(item => item.key === 'antigravity')
  assert.ok(definition)
  assert.equal(definition.name, 'Antigravity')
  assert.equal(definition.kind, 'coding-agent')
  assert.equal(definition.transport, 'acp')
  assert.equal(definition.runtime.provider, 'antigravity')
  assert.equal(definition.capabilities.images, true)
  assert.equal(definition.capabilities.resumable, true)
  assert.equal(definition.capabilities.approvals, false)
  assert.equal(definition.iconClass, 'agent-icon-antigravity')
  assert.equal(validateAllAgentDefinitions().valid, true)
  const components = fs.readFileSync('packages/agent/src/registry/agentRegistryComponents.js', 'utf8')
  assert.match(components, /antigravity:\s*\{[\s\S]*?panel:[\s\S]*?settings:/)
})

test('panel and settings SFCs compile; runtime selectors extend the shared shell', () => {
  for (const filename of [
    'packages/agent/src/components/antigravity/index.vue',
    'packages/agent/src/components/antigravity/components/APISetting.vue',
    'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue',
  ]) {
    const source = fs.readFileSync(filename, 'utf8')
    const { descriptor, errors } = parse(source, { filename })
    assert.deepEqual(errors, [], filename)
    const script = compileScript(descriptor, { id: `antigravity-${path.basename(filename)}` })
    const template = compileTemplate({
      source: descriptor.template.content,
      filename,
      id: `antigravity-${path.basename(filename)}`,
      compilerOptions: { bindingMetadata: script.bindings },
    })
    assert.deepEqual(template.errors, [], filename)
  }
  const shell = fs.readFileSync('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', 'utf8')
  assert.match(shell, /availableModelOptions/)
  assert.match(shell, /getRunModeRuntime/)
  assert.match(shell, /profile\.onModelChange/)
  const settings = fs.readFileSync('packages/agent/src/components/antigravity/components/APISetting.vue', 'utf8')
  assert.match(settings, /CliEnvironmentSetting/)
  assert.match(settings, /antigravityGetSessionCapabilities/)
  assert.doesNotMatch(settings, /antigravityLoginStart|OAuth.*button/)
})

test('renderer and main-process antigravity strings exist in Chinese and English; official icon is present', () => {
  const zh = JSON.parse(fs.readFileSync('src/locales/zh-CN.json', 'utf8'))
  const en = JSON.parse(fs.readFileSync('src/locales/en.json', 'utf8'))
  const required = [
    'antigravityDesc', 'antigravitySendPlaceholder', 'antigravityHistoryTailOnly',
    'antigravityProxyBilling', 'antigravityAiStudioBilling', 'antigravitySubscriptionHint',
    'antigravityRuntimeLoadFailed', 'antigravityCliNote',
  ]
  for (const key of required) {
    assert.ok(zh.agent[key], `zh agent.${key}`)
    assert.ok(en.agent[key], `en agent.${key}`)
  }
  for (const key of ['antigravityCheck', 'antigravityManualPath', 'antigravityNewVersionMsg']) {
    assert.ok(zh.settings[key], `zh settings.${key}`)
    assert.ok(en.settings[key], `en settings.${key}`)
  }
  const { t, setLocale } = require('../packages/agent/electron/localeHelper')
  for (const locale of ['zh', 'en']) {
    setLocale(locale)
    assert.notEqual(t('antigravity.cliNotFound'), 'antigravity.cliNotFound')
    assert.notEqual(t('antigravity.endpointUnavailable'), 'antigravity.endpointUnavailable')
  }
  setLocale('zh')
  const css = fs.readFileSync('packages/agent/src/registry/agentIcons.css', 'utf8')
  assert.match(css, /\.agent-icon-antigravity/)
  assert.ok(fs.existsSync('packages/agent/src/registry/assets/antigravity-logo.svg'))
  const svg = fs.readFileSync('packages/agent/src/registry/assets/antigravity-logo.svg', 'utf8')
  assert.match(svg, /<svg[^>]+viewBox="0 0 136 136"/)
  assert.doesNotMatch(svg, /<script|href="https?:\/\//)
})
