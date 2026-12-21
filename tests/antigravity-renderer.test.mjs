import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

import {
  applyAcpRuntimeCapabilities,
  applyAcpCurrentMode,
  deriveAcpModelOptions,
  deriveAcpRunModes,
  deriveAcpThoughtLevels,
  getAcpRuntimeSelectors,
  getChannelFilteredAcpSelectors,
  normalizeChannelModelIds,
} from '../packages/agent/src/components/antigravity/utils/acpRuntime.mjs'
import { buildChannelModels } from '../packages/agent/src/components/agentCommon/utils/channelFormModel.mjs'
import { applyCliAgentDefaultSelections } from '../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs'
import { antigravityPanelProfile } from '../packages/agent/src/components/antigravity/panelProfile.mjs'
import { antigravityEventsToMessages } from '../packages/agent/src/components/antigravity/utils/historyEvents.mjs'
import { ANTIGRAVITY_ITEM_TOOL_HANDLERS } from '../packages/agent/src/components/antigravity/utils/toolItemHandlers.mjs'
import {
  applyAntigravityPermissionRequest,
  expireAntigravityPermissionRequest,
  settleAntigravityPermissionRequests,
} from '../packages/agent/src/components/antigravity/utils/permissionState.mjs'
import { resolveToolMeta } from '../packages/agent/src/components/agentCommon/tools/toolMeta.js'
import { parseTodoListPayload } from '../packages/agent/src/components/agentCommon/components/messages/tools/todoList.mjs'
import {
  antigravityLoginBadge,
  buildAntigravityConfigPatch,
} from '../packages/agent/src/components/antigravity/utils/settingsModel.mjs'
import {
  claudeModelsInChannelDraft,
  isClaudeModelId,
} from '../packages/agent/src/components/antigravity/utils/modelHints.mjs'
import {
  cleanAntigravityChannelProvider,
  readAntigravityChannelProvider,
  validateAntigravityChannelDraft,
  writeAntigravityChannelProvider,
} from '../packages/agent/src/components/antigravity/utils/channelAdapter.mjs'
import {
  AGENT_DEFINITIONS,
  validateAllAgentDefinitions,
} from '../packages/agent/src/registry/agentRegistry.js'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc')
const fixture = JSON.parse(fs.readFileSync('tests/fixtures/antigravity/multiturn.json', 'utf8'))
const modeFixture = JSON.parse(fs.readFileSync('tests/fixtures/antigravity/modes-models.json', 'utf8'))
const toolsFixture = JSON.parse(fs.readFileSync('tests/fixtures/antigravity/tools-permissions.json', 'utf8'))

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

test('runtime config currentValue outranks stale tab and legacy models snapshots', () => {
  const capabilities = runtimeWithAllThoughtLevels()
  const model = capabilities.configOptions.find(option => option.id === 'model')
  model.currentValue = 'gemini-3.8-flash'
  capabilities.models.currentModelId = 'gemini-3.1-pro-low'
  const selectors = getAcpRuntimeSelectors(capabilities, 'gemini-3.1-pro')
  assert.equal(selectors.model.currentValue, 'gemini-3.8-flash')
  assert.deepEqual(selectors.effort.options.map(option => option.id), ['low', 'medium', 'high'])
})

test('panel profile consumes ACP runtime selectors and writes base model through config option', async () => {
  const capabilities = runtimeWithAllThoughtLevels()
  const tab = { sessionId: 'antigravity-session-test', model: 'gemini-4-neon', _sessionCapabilities: capabilities }
  assert.deepEqual(antigravityPanelProfile.getEffortRuntime({ tab }).options.map(option => option.id),
    ['low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(antigravityPanelProfile.getRunModeRuntime({ tab }).options.map(option => option.id),
    ['default', 'accept-edits', 'auto', 'plan'])
  assert.equal(antigravityPanelProfile.getModelRuntime({ tab }).currentValue, 'gemini-4-neon')
  assert.equal(antigravityPanelProfile.capabilities.images, true)
  assert.equal(antigravityPanelProfile.capabilities.approvals, true)
  assert.equal(antigravityPanelProfile.sessionPrefix, 'antigravity-session-')
  assert.equal(antigravityPanelProfile.ipc.onPermissionRequest, 'onAntigravityPermissionRequest')
  assert.equal(antigravityPanelProfile.ipc.respondPermission, 'antigravityRespondPermission')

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

test('channel-declared models define the composer list: unchecked ACP models stay out, extras stay in and unsupported ones are marked', () => {
  const capabilities = runtimeWithAllThoughtLevels()
  const declared = ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'claude-sonnet-5-5', 'claude-opus-5-5']
  const defaults = { authMode: 'apiKey', source: 'provider', model: 'gemini-4-carbon', modelOptions: declared }
  const tab = { _sessionCapabilities: capabilities, model: 'gemini-4-neon' }
  const runtime = antigravityPanelProfile.getModelRuntime({ tab, defaults })
  assert.deepEqual(runtime.options.map(option => option.id), declared)
  assert.equal(runtime.options.some(option => option.id === 'gemini-3.1-pro'), false, 'unchecked ACP models are not offered')
  assert.equal(runtime.options.some(option => option.id === 'gemini-4-argon'), false)
  assert.equal(runtime.currentValue, 'gemini-4-carbon', 'channel default model drives a fresh/unpicked tab')
  const claude = runtime.options.find(option => option.id === 'claude-sonnet-5-5')
  assert.equal(claude.unsupported, true)
  assert.equal(claude.disabled, true)
  assert.equal(claude.name, 'claude-sonnet-5-5')
  assert.equal(claude.labelKey, undefined, 'the disabled reason is a badge, not the model name')
  assert.equal(claude.disabledLabelKey, 'agent.modelSessionSwitchUnavailable')
  assert.equal(claude.disabledTitleKey, 'agent.antigravityModelSessionUnavailable')
  assert.equal(claude.desc, 'claude-sonnet-5-5')
  assert.equal(runtime.options.find(option => option.id === 'gemini-4-neon').unsupported, undefined)
  const shell = fs.readFileSync('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', 'utf8')
  assert.match(shell, /disabled: option\.disabled === true/)
  assert.match(shell, /disabledLabelKey: option\.disabledLabelKey \|\| ''/)
  assert.match(shell, /disabledTitleKey: option\.disabledTitleKey \|\| ''/)
  // 档位随当前（渠道默认）型号推导，而不是沿用 ACP 当前 gemini-4-neon 的 xhigh。
  assert.deepEqual(
    antigravityPanelProfile.getEffortRuntime({ tab, defaults }).options.map(option => option.id),
    ['low', 'medium', 'high'],
  )

  // 显式选择仍在声明清单里的型号：显示与切换都传它的基名。
  const explicitTab = { _sessionCapabilities: capabilities, model: 'gemini-4-neon', _modelExplicit: true }
  assert.equal(antigravityPanelProfile.getModelRuntime({ tab: explicitTab, defaults }).currentValue, 'gemini-4-neon')
  // 账号模式不按渠道模型清单筛选：ACP 目录就是全部可选型号。
  const account = antigravityPanelProfile.getModelRuntime({
    tab: { _sessionCapabilities: capabilities },
    defaults: { authMode: 'account', source: 'account', model: 'gemini-3.1-pro', modelOptions: ['gemini-3.1-pro'] },
  })
  assert.equal(account.options.length, 8)
  assert.equal(account.options.some(option => option.id === 'gemini-3.1-pro'), true)
  assert.equal(account.options.some(option => option.unsupported), false)

  // 渠道声明的顺序与默认模型：切换到一个“其他模型”时使用精确的 model id。
  assert.deepEqual(normalizeChannelModelIds(['gemini-4-carbon', { id: 'gemini-4-neon' }, 'gemini-4-carbon', '', null]), ['gemini-4-carbon', 'gemini-4-neon'])
  const filtered = getChannelFilteredAcpSelectors(capabilities, declared, { selectedModel: 'gemini-3.8-flash', explicit: true })
  assert.equal(filtered.model.currentValue, 'gemini-3.8-flash')
})

test('AGY settings flag Claude models with a concrete ACP explanation instead of pretending they work', () => {
  assert.equal(isClaudeModelId('claude-sonnet-5-5'), true)
  assert.equal(isClaudeModelId('claude-opus-5-5-high'), true)
  assert.equal(isClaudeModelId(' claude-haiku-4-5 '), true)
  assert.equal(isClaudeModelId('gemini-4-carbon'), false)
  assert.equal(isClaudeModelId('my-claude-proxy'), false)
  assert.deepEqual(
    claudeModelsInChannelDraft({
      model: 'claude-sonnet-5-5-high',
      otherModels: ['gemini-4-neon', 'claude-opus-5-5-low', 'claude-sonnet-5-5-high', { id: 'claude-opus-5-5' }],
    }),
    ['claude-sonnet-5-5-high', 'claude-opus-5-5-low', 'claude-opus-5-5'],
  )
  assert.deepEqual(claudeModelsInChannelDraft({ model: 'gemini-4-carbon', otherModels: ['gemini-4-neon'] }), [])
  const settings = fs.readFileSync('packages/agent/src/components/antigravity/components/APISetting.vue', 'utf8')
  assert.match(settings, /modelHints\.mjs/)
  assert.match(settings, /#after-fields/)
  assert.match(settings, /antigravityClaudeAcpUnsupported/)
  assert.match(settings, /antigravity-claude-unsupported-hint/)
  const zh = JSON.parse(fs.readFileSync('src/locales/zh-CN.json', 'utf8'))
  const en = JSON.parse(fs.readFileSync('src/locales/en.json', 'utf8'))
  for (const messages of [zh, en]) {
    const text = messages.agent?.antigravityClaudeAcpUnsupported || ''
    assert.match(text, /\{models\}/)
    assert.match(text, /-low\/-medium\/-high/)
    assert.match(text, /claude-sonnet-5-5-\*/)
    assert.match(text, /claude-opus-5-5-\*/)
  }
})

test('checked/unchecked/other models flow into the composer options through buildChannelModels', () => {
  const capabilities = runtimeWithAllThoughtLevels()
  const composerIds = (draft) => {
    const { model, models } = buildChannelModels(draft)
    const defaults = { authMode: 'apiKey', source: 'provider', model, modelOptions: models }
    return antigravityPanelProfile.getModelRuntime({ tab: { _sessionCapabilities: capabilities }, defaults }).options
  }
  // 只勾选默认模型与 neon：gemini-3.1-pro 等未勾选的 ACP 型号不出现。
  assert.deepEqual(composerIds({ model: 'gemini-4-carbon', extras: ['gemini-4-neon'] }).map(option => option.id),
    ['gemini-4-carbon', 'gemini-4-neon'])
  // 取消勾选 neon：只剩默认模型。
  assert.deepEqual(composerIds({ model: 'gemini-4-carbon', extras: [] }).map(option => option.id), ['gemini-4-carbon'])
  // 勾选 3.1-pro 或通过“其他模型”添加 claude：进入列表；ACP 不支持的 claude 明确标记。
  const withExtras = composerIds({ model: 'gemini-4-carbon', extras: ['gemini-3.1-pro', 'claude-sonnet-5-5'] })
  assert.deepEqual(withExtras.map(option => option.id), ['gemini-4-carbon', 'gemini-3.1-pro', 'claude-sonnet-5-5'])
  assert.equal(withExtras.find(option => option.id === 'gemini-3.1-pro').unsupported, undefined)
  assert.equal(withExtras.find(option => option.id === 'claude-sonnet-5-5').unsupported, true)
})

test('Antigravity channel adapter keeps other models through save/read and mirrors them into gateway.models', () => {
  const written = writeAntigravityChannelProvider({
    name: 'mindcraft',
    url: 'https://api.mindcraft.com.cn/antigravity',
    key: '',
    model: 'gemini-4-carbon',
    otherModels: ['gemini-4-neon', 'gemini-3.8-flash', 'claude-sonnet-5-5', 'claude-opus-5-5'],
    effort: 'high',
    runMode: 'accept-edits',
    settingsConfig: { gateway: { wireProtocol: 'genai' } },
  }, { provider: null })
  assert.equal(written.model, 'gemini-4-carbon')
  assert.deepEqual(written.models, ['gemini-4-carbon', 'gemini-4-neon', 'gemini-3.8-flash', 'claude-sonnet-5-5', 'claude-opus-5-5'])
  assert.deepEqual(written.settingsConfig.gateway.models, written.models)
  assert.equal('otherModels' in written, false)
  const read = readAntigravityChannelProvider(written)
  assert.equal(read.model, 'gemini-4-carbon')
  assert.deepEqual(read.otherModels, ['gemini-4-neon', 'gemini-3.8-flash', 'claude-sonnet-5-5', 'claude-opus-5-5'])
  const cleaned = cleanAntigravityChannelProvider(written)
  assert.deepEqual(cleaned.models, written.models)
  assert.deepEqual(cleaned.settingsConfig.gateway.models, written.models)
  assert.equal('otherModels' in cleaned, false)
  const { normalizeAntigravityProviderStorageShape } = require('../packages/agent/electron/db/providerStorage/antigravityShape')
  const shaped = normalizeAntigravityProviderStorageShape({ provider: { ...cleaned, id: 'p-models', hasApiKey: false } })
  assert.equal(shaped.config.model, 'gemini-4-carbon')
  assert.deepEqual(shaped.config.models, written.models)
  assert.deepEqual(shaped.config.settingsConfig.gateway.models, written.models)
  assert.equal(validateAntigravityChannelDraft({ name: 'mindcraft', key: '', url: '' }).key, 'agent.apiKeyRequired')
})

test('Antigravity onModelChange sends the exact base model id for declared models and rejects ACP-unsupported extras', async () => {
  const capabilities = runtimeWithAllThoughtLevels()
  const tab = { sessionId: 'antigravity-session-test', model: 'gemini-4-neon', _modelExplicit: true, _sessionCapabilities: capabilities }
  const calls = []
  const invoke = (name, payload) => { calls.push({ name, payload }); return Promise.resolve({ ok: true }) }
  await antigravityPanelProfile.onModelChange({ tab, model: 'gemini-3.8-flash', invoke })
  assert.deepEqual(calls, [{ name: 'setConfigOption', payload: { sessionId: tab.sessionId, configId: 'model', value: 'gemini-3.8-flash' } }])
  calls.length = 0
  const rejected = await antigravityPanelProfile.onModelChange({ tab, model: 'claude-sonnet-5-5', invoke })
  assert.deepEqual(rejected, { ok: false, reason: 'AGY_INVALID_SELECTION' })
  assert.deepEqual(calls, [], 'unsupported custom model must not be sent to ACP')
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
  const read = messages.find(message => message.toolName === 'read_file')
  assert.equal(read.activityLabel, 'Read')
  assert.ok(read.filePath.endsWith('note.txt'))
  assert.ok(read.readContent.includes('Showing lines'))
  assert.ok(read.toolResultContent.includes('Showing lines'))
  assert.ok(messages.every(message => message.status !== 'running'))
})

test('live ACP read handler maps Path, input, output and terminal status to the shared read card', () => {
  const handler = ANTIGRAVITY_ITEM_TOOL_HANDLERS.read
  const started = {
    type: 'read', name: 'read_file', call_id: 'read-1', status: 'in_progress',
    rawInput: { Path: 'D:/workspace/note.txt', StartLine: 1, EndLine: 5 },
    aggregated_output: '',
  }
  const base = handler.baseProps(started, { cwd: 'D:/workspace' })
  assert.equal(base.filePath, 'D:/workspace/note.txt')
  assert.equal(handler.toolName(started), 'read_file')
  assert.equal(handler.status(started, false), 'running')
  const completed = {
    ...started, status: 'completed', aggregated_output: 'Showing lines 1-1 of 1\n1: hello',
  }
  const merged = handler.mergeProps(completed, base)
  assert.equal(merged.filePath, 'D:/workspace/note.txt')
  assert.equal(merged.readContent, completed.aggregated_output)
  assert.equal(merged.toolResultContent, completed.aggregated_output)
  assert.ok(merged.text.includes('"Path": "D:/workspace/note.txt"'))
  assert.equal(handler.status(completed, true), 'done')
})

test('ACP edit and execute handlers preserve path, command, input, output and diff state', () => {
  const edit = ANTIGRAVITY_ITEM_TOOL_HANDLERS.file_change
  const editStarted = {
    name: 'write_file', status: 'in_progress', rawInput: { Path: 'D:/workspace/new.txt', Content: 'hello\n' },
    changes: [], aggregated_output: '',
  }
  const editBase = edit.baseProps(editStarted, {})
  assert.equal(editBase.filePath, 'D:/workspace/new.txt')
  const editCompleted = {
    ...editStarted, status: 'completed', changes: [{ path: 'D:/workspace/new.txt', newText: 'hello\n' }],
  }
  const editMerged = edit.mergeProps(editCompleted, editBase)
  assert.equal(editMerged.filePath, 'D:/workspace/new.txt')
  assert.ok(editMerged.text.includes('"Content": "hello\\n"'))
  assert.ok(editMerged._fileChanges[0].unified_diff.includes('+hello'))
  assert.equal(edit.status(editCompleted, true), 'done')

  const execute = ANTIGRAVITY_ITEM_TOOL_HANDLERS.command_execution
  const command = {
    name: 'run_command', status: 'failed', command: 'Get-ChildItem -Name',
    rawInput: { CommandLine: 'Get-ChildItem -Name' }, aggregated_output: 'permission denied',
  }
  const commandBase = execute.baseProps(command, { cwd: 'D:/workspace' })
  const commandMerged = execute.mergeProps(command, commandBase)
  assert.equal(commandMerged.bashCmd, 'Get-ChildItem -Name')
  assert.equal(commandMerged.bashOutput, 'permission denied')
  assert.ok(commandMerged.text.includes('Get-ChildItem -Name'))
  assert.equal(execute.status(command, true), 'error')
})

test('ACP permission request reuses its tool card and terminal cleanup disables stale actions', () => {
  const permission = toolsFixture.results.writeFileAllow.permissionRequests[0]
  const toolCallId = permission.params.toolCall.toolCallId
  const tab = {
    messages: [{ role: 'tool', toolUseId: `run-1:${toolCallId}`, toolName: 'file_change', status: 'running', expanded: true }],
  }
  const applied = applyAntigravityPermissionRequest(tab, {
    sessionId: 'antigravity-session-ui', runId: 'run-1',
    request: { requestId: permission.id, ...permission.params },
  })
  assert.equal(applied, true)
  assert.equal(tab.messages.length, 1, 'permission must not duplicate the tool card')
  const card = tab.messages[0]
  assert.equal(card.status, 'pending')
  assert.equal(card.requestId, permission.id)
  assert.equal(card.chatKey, 'antigravity-session-ui', 'IPC uses the outer chatKey, not the CLI UUID')
  assert.deepEqual(card.permissionOptions.map(option => option.optionId), ['allow', 'deny'])
  assert.ok(card.permDesc)

  settleAntigravityPermissionRequests(tab)
  assert.equal(card.status, 'error')
  assert.equal(card.requestId, '', 'terminal sessions cannot leave a clickable stale request')

  // 超时/CLI 权限拒绝：清空可点击状态并给出准确说明；迟到的 item.completed 不会清掉该提示。
  const timeoutTab = {
    messages: [{ role: 'tool', toolUseId: `run-1:${toolCallId}`, toolName: 'file_change', status: 'running', expanded: false }],
  }
  applyAntigravityPermissionRequest(timeoutTab, {
    sessionId: 'antigravity-session-ui', runId: 'run-1',
    request: { requestId: permission.id, ...permission.params },
  })
  const expired = expireAntigravityPermissionRequest(timeoutTab, {
    sessionId: 'antigravity-session-ui', runId: 'run-1', expired: true,
    request: { requestId: permission.id, ...permission.params },
  }, 'timeout message')
  assert.equal(expired, true)
  const timeoutCard = timeoutTab.messages[0]
  assert.equal(timeoutCard.status, 'error')
  assert.equal(timeoutCard.permissionExpired, true)
  assert.equal(timeoutCard.requestId, '', 'expired request cannot be clicked after timeout')
  assert.deepEqual(timeoutCard.permissionOptions, [])
  assert.equal(timeoutCard.toolError, 'timeout message')
  assert.equal(applyAntigravityPermissionRequest(timeoutTab, {
    sessionId: 'antigravity-session-ui', runId: 'run-1',
    request: { requestId: 'req-next', ...permission.params },
  }), true)
  assert.equal(timeoutCard.toolError, '', 'a fresh permission request clears the previous timeout error')
})

test('AGY update_steps maps to the shared todo card format (native checklist, not a fake plan tool)', () => {
  const meta = resolveToolMeta({ toolName: 'update_steps', rawType: 'function_call' })
  assert.equal(meta.detailKind, 'todo')
  const parsed = parseTodoListPayload(JSON.stringify({
    steps: [
      { title: 'First step', status: 'in_progress' },
      { title: 'Second step', status: 'pending' },
      { title: 'Done step', status: 'completed' },
    ],
  }))
  assert.equal(parsed.isValid, true)
  assert.deepEqual(parsed.items.map(item => [item.content, item.status]), [
    ['First step', 'in_progress'],
    ['Second step', 'pending'],
    ['Done step', 'completed'],
  ])
  assert.equal(parsed.currentItem.content, 'First step')
  assert.equal(parseTodoListPayload(JSON.stringify({ todos: [{ content: 'Claude todo', status: 'pending' }] })).items[0].content, 'Claude todo')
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
  assert.equal(definition.capabilities.approvals, true)
  assert.equal(definition.iconClass, 'agent-icon-antigravity')
  assert.equal(validateAllAgentDefinitions().valid, true)
  const components = fs.readFileSync('packages/agent/src/registry/agentRegistryComponents.js', 'utf8')
  assert.match(components, /antigravity:\s*\{[\s\S]*?panel:[\s\S]*?settings:/)
})

test('panel and settings SFCs compile; runtime selectors extend the shared shell', () => {
  for (const filename of [
    'packages/agent/src/components/antigravity/index.vue',
    'packages/agent/src/components/antigravity/components/APISetting.vue',
    'packages/agent/src/components/agentCommon/components/ProviderChannelsSettings.vue',
    'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue',
    'packages/agent/src/components/agentCommon/components/messages/MessageList.vue',
    'packages/agent/src/components/agentCommon/components/messages/MessageItem.vue',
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
  assert.match(shell, /@respondPermission="respondPermission"/)
  assert.match(shell, /listen\('onPermissionRequest', onAgentPermission\)/)
  const agyStream = fs.readFileSync('packages/agent/src/components/antigravity/composables/useAntigravityAgentStream.js', 'utf8')
  assert.match(agyStream, /payload\.expired/)
  assert.match(agyStream, /system\.permissionTimeout/)
  assert.match(agyStream, /system\.permissionCliDenied/)
  assert.match(agyStream, /resolveToolError:/)
  const zh = JSON.parse(fs.readFileSync('src/locales/zh-CN.json', 'utf8'))
  const en = JSON.parse(fs.readFileSync('src/locales/en.json', 'utf8'))
  for (const key of ['permissionTimeout', 'permissionCliDenied', 'permissionDenied']) {
    assert.ok(zh.system[key], `zh system.${key}`)
    assert.ok(en.system[key], `en system.${key}`)
  }
  assert.match(shell, /invoke\('respondPermission'/)
  const messageList = fs.readFileSync('packages/agent/src/components/agentCommon/components/messages/MessageList.vue', 'utf8')
  const messageItem = fs.readFileSync('packages/agent/src/components/agentCommon/components/messages/MessageItem.vue', 'utf8')
  assert.match(messageList, /@respondPermission=/)
  assert.match(messageItem, /@respondPermission=/)
  const settings = fs.readFileSync('packages/agent/src/components/antigravity/components/APISetting.vue', 'utf8')
  assert.match(settings, /CliEnvironmentSetting/)
  assert.match(settings, /antigravityGetSessionCapabilities/)
  assert.match(settings, /antigravityLoginStart/)
  assert.match(settings, /antigravityGetProviders/)
  assert.match(settings, /get:\s*\(\)\s*=>\s*window\.electronAPI\?\.antigravityGetProviders\?\.\(\)/)
  assert.match(settings, /getFull:\s*\(\)\s*=>\s*window\.electronAPI\?\.antigravityGetProviders\?\.\(\{\s*includeSecrets:\s*true\s*\}\)/)
  assert.match(settings, /authMode === 'account'/)
  assert.doesNotMatch(settings, /antigravityProxy|账号反代|Account proxy/)
})

test('panel profile declares the shared UI contract fields (public shell, settings, channel adapter, IPC)', () => {
  const profile = antigravityPanelProfile
  assert.equal(profile.capabilities.topBar, true)
  assert.equal(profile.capabilities.sessionModel, true)
  assert.equal(profile.capabilities.compact, false)
  assert.equal(profile.capabilities.sessionInstruction, false)
  assert.equal(profile.capabilities.thinking, false)
  assert.deepEqual(profile.toolbar, { runMode: true, effort: true, sessionOptions: false })
  assert.deepEqual(profile.entries, {})
  assert.deepEqual(profile.sessionControls.controls, [])
  assert.deepEqual(profile.commands.local, [])
  assert.deepEqual(profile.commands.hidden, [])
  assert.deepEqual(profile.commands.unsupported, [])
  assert.deepEqual(profile.slashPopup, { visible: 'always', loading: false })
  assert.deepEqual(profile.modelPalette, { titleKey: 'agent.modelPaletteTitle', showThinking: false })
  assert.deepEqual(profile.listPolicy, { onDeleteActive: 'none' })
  assert.deepEqual(profile.channelDefaults, {
    defaultAuthMode: 'apiKey',
    model: 'gemini-4-carbon',
    models: ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash'],
  })
  assert.deepEqual(profile.channel.apiFormats, [])
  assert.equal(profile.avatarLetter, undefined)
  assert.deepEqual(profile.statusBar, { modelDisplay: 'short', showModel: false, showDuration: true })
  assert.equal(profile.projectSettings, false)
  assert.equal(profile.planOverview.enabled, false)
  assert.equal(profile.taskSurface, null)
  assert.equal(profile.firstUseCheck, null)
  assert.equal(profile.settings.usageMethod.enabled, true)
  assert.equal(profile.settings.usageMethod.defaultAuthMode, 'apiKey')
  assert.equal(profile.settings.accountLogin.enabled, true)
  assert.equal(profile.settings.accountLogin.ipc.getStatus, 'antigravityGetLoginStatus')
  assert.equal(profile.settings.accountLogin.ipc.start, 'antigravityLoginStart')
  assert.equal(profile.settings.accountLogin.ipc.cancel, 'antigravityLoginCancel')
  assert.equal(profile.settings.accountLogin.ipc.submit, 'antigravityLoginSubmit')
  assert.equal(profile.settings.accountLogin.ipc.onState, 'onAntigravityLoginState')
  assert.equal(profile.settings.options.enabled, false)
  assert.equal(profile.settings.channelRepair, null)
  assert.equal(profile.settings.environment.showPathRow, true)
  assert.equal(profile.settings.environment.showNpm, true)
  assert.equal(profile.settings.environment.forceRefreshOnManual, true)
  for (const key of ['getProviders', 'setProviders', 'activateProvider', 'probeChannel', 'getAuthMode', 'setAuthMode']) {
    assert.match(profile.ipc[key], /^antigravity/)
  }
  assert.equal(profile.channelAdapter.read, readAntigravityChannelProvider)
  assert.equal(profile.channelAdapter.write, writeAntigravityChannelProvider)
  assert.equal(profile.channelAdapter.cleanProvider, cleanAntigravityChannelProvider)
  assert.equal(profile.channelAdapter.validate, validateAntigravityChannelDraft)
})

test('Antigravity channel adapter keeps effort ↔ thoughtLevel, runMode, noProxy and gateway.models in sync', () => {
  const source = {
    id: 'agy-1',
    name: 'Example',
    key: '',
    url: 'https://api.example.invalid/antigravity',
    model: 'gemini-example-pro',
    models: ['gemini-example-pro', 'gemini-example-flash'],
    thoughtLevel: 'high',
    runMode: 'plan',
    noProxy: false,
    settingsConfig: {
      env: { GOOGLE_GEMINI_BASE_URL: 'https://api.example.invalid/antigravity' },
      gateway: { models: ['stale'] },
    },
  }
  const draft = readAntigravityChannelProvider(source)
  assert.equal(draft.effort, 'high')
  assert.equal(draft.model, 'gemini-example-pro')
  assert.deepEqual(draft.otherModels, ['gemini-example-flash'])
  assert.equal(draft.runMode, 'plan')
  assert.equal(draft.noProxy, false)

  const row = writeAntigravityChannelProvider({
    ...draft,
    effort: '',
    otherModels: ['gemini-example-flash', 'gemini-example-new'],
    runMode: 'bogus',
    noProxy: undefined,
  }, { provider: source })
  assert.equal(row.id, 'agy-1')
  assert.equal(row.effort, '')
  assert.equal(row.thoughtLevel, '')
  assert.equal(row.runMode, 'auto')
  assert.equal(row.noProxy, true)
  assert.deepEqual(row.models, ['gemini-example-pro', 'gemini-example-flash', 'gemini-example-new'])
  assert.deepEqual(row.settingsConfig.gateway.models, row.models)
  assert.equal('otherModels' in row, false)
  assert.equal(readAntigravityChannelProvider(row).effort, '')

  const cleaned = cleanAntigravityChannelProvider({
    ...source,
    clearApiKey: true,
    otherModels: ['ignored'],
    models: ['gemini-example-pro', 'gemini-example-new'],
  })
  assert.equal('clearApiKey' in cleaned, false)
  assert.equal('otherModels' in cleaned, false)
  assert.deepEqual(cleaned.models, ['gemini-example-pro', 'gemini-example-new'])
  assert.deepEqual(cleaned.settingsConfig.gateway.models, cleaned.models)

  // 完整行（带真实 Key / settingsConfig）：读、写、清理都原样保留，不把密钥抹掉。
  const fullSource = {
    ...source,
    key: 'agy-full-secret',
    settingsConfig: {
      ...source.settingsConfig,
      env: { ...source.settingsConfig.env, GEMINI_API_KEY: 'agy-full-secret', OTHER: 'keep' },
      extraTop: 'keep',
    },
  }
  const fullDraft = readAntigravityChannelProvider(fullSource)
  assert.equal(fullDraft.key, 'agy-full-secret')
  assert.equal(fullDraft.settingsConfig.env.GEMINI_API_KEY, 'agy-full-secret')
  const fullWritten = writeAntigravityChannelProvider({
    ...fullDraft,
    model: 'gemini-example-pro',
    otherModels: ['gemini-example-flash'],
  }, { provider: fullSource })
  assert.equal(fullWritten.key, 'agy-full-secret')
  assert.equal(fullWritten.settingsConfig.env.GEMINI_API_KEY, 'agy-full-secret')
  assert.equal(fullWritten.settingsConfig.env.OTHER, 'keep')
  assert.equal(fullWritten.settingsConfig.extraTop, 'keep')
  const fullCleaned = cleanAntigravityChannelProvider(fullSource)
  assert.equal(fullCleaned.key, 'agy-full-secret')
  assert.equal(fullCleaned.settingsConfig.env.GEMINI_API_KEY, 'agy-full-secret')
  assert.equal(fullCleaned.settingsConfig.env.OTHER, 'keep')
  assert.equal(fullCleaned.settingsConfig.extraTop, 'keep')

  assert.deepEqual(validateAntigravityChannelDraft({ name: '', key: 'k' }), { key: 'agent.channelNameRequired', params: {} })
  assert.deepEqual(validateAntigravityChannelDraft({ name: 'A', key: '' }), { key: 'agent.apiKeyRequired', params: {} })
  assert.equal(validateAntigravityChannelDraft({ name: 'A', key: '', url: '' }, { hadApiKey: true }), null,
    'the URL stays optional for Antigravity channels')
})

test('Antigravity settings use the shared settings sections and channel form with no legacy kind shim', () => {
  const settings = fs.readFileSync('packages/agent/src/components/antigravity/components/APISetting.vue', 'utf8')
  assert.match(settings, /<SettingsPageShell/)
  assert.match(settings, /<UsageMethodSection/)
  assert.match(settings, /<AccountLoginSection/)
  assert.match(settings, /<ProviderChannelsSettings/)
  assert.match(settings, /:adapter="antigravityChannelAdapter"/)
  assert.match(settings, /:list-policy="antigravityPanelProfile\.listPolicy"/)
  assert.match(settings, /:channel-defaults="antigravityPanelProfile\.channelDefaults"/)
  assert.match(settings, /:copy="channelCopy"/)
  assert.match(settings, /api-base-type="antigravity"/)
  assert.match(settings, /#fields-extra/)
  assert.match(settings, /antigravityNoProxy/)
  assert.match(settings, /antigravityDefaultRunMode/)
  assert.match(settings, /antigravityLogout/)
  assert.match(settings, /startLoginStatusPolling/)
  assert.match(settings, /markLoginCompleted/)
  assert.match(settings, /:show-open-system="false"/)
  assert.match(settings, /@open="openAuthorizationUrl"/)
  assert.match(settings, /@open-system="openAuthorizationUrlInSystemBrowser"/)
  // 默认走系统浏览器：应用内窗口被 Google 判定浏览器不支持；也不自动弹任何窗口/窗口只由用户点击触发。
  assert.doesNotMatch(settings, /antigravityOpenAuthWindow/)
  assert.doesNotMatch(settings, /maybeAutoOpenAuthorizationWindow/)
  const openFn = settings.slice(settings.indexOf('function openAuthorizationUrl('), settings.indexOf('function openAuthorizationUrlInSystemBrowser('))
  assert.match(openFn, /openExternalWindow\?\.\(url\)/)
  assert.doesNotMatch(openFn, /antigravityOpenAuthWindow|openExternalWindow\?\.\([^)]*\)\s*\n\s*window\.electronAPI\?\.openExternalWindow/)
  // 登录开始/拿到链接只显示状态与操作，不自动打开窗口。
  const startFn = settings.slice(settings.indexOf('async function startLogin()'), settings.indexOf('async function cancelLogin()'))
  assert.doesNotMatch(startFn, /openExternalWindow|antigravityOpenAuthWindow|openAuthorizationUrl/)
  const applyFn = settings.slice(settings.indexOf('function applyLoginState('), settings.indexOf('function openCliGuide('))
  assert.doesNotMatch(applyFn, /openExternalWindow|antigravityOpenAuthWindow|openAuthorizationUrl/)
  assert.equal(antigravityPanelProfile.settings.accountLogin.ipc.openAuthWindow, 'antigravityOpenAuthWindow')
  assert.equal(antigravityPanelProfile.settings.accountLogin.i18n.labels.open, 'agent.antigravityLoginOpenBrowser')
  assert.equal(antigravityPanelProfile.settings.accountLogin.i18n.labels.submit, 'agent.antigravityLoginConfirm')
  assert.equal(antigravityPanelProfile.settings.accountLogin.i18n.labels.pasteSection, 'agent.antigravityLoginPasteSection')
  assert.match(settings, /:submit-disabled="loginSubmitting \|\| loginState === 'completing'"/)
  // 复制反馈做短时间去重，避免一次操作出现两份相同提示
  assert.match(settings, /lastCopyFeedbackAt/)
  assert.match(settings, /if \(now - lastCopyFeedbackAt < 600\) return/)
  assert.equal(antigravityPanelProfile.settings.accountLogin.ipc.logout, 'antigravityLogout')
  assert.equal(antigravityPanelProfile.defaultRunMode, 'auto')
  assert.doesNotMatch(settings, /kind="antigravity"/)
  assert.doesNotMatch(settings, /antigravityPanelProfile\.channel\.defaults/)
})

test('renderer and main-process antigravity strings exist in Chinese and English; official icon is present', () => {
  const zh = JSON.parse(fs.readFileSync('src/locales/zh-CN.json', 'utf8'))
  const en = JSON.parse(fs.readFileSync('src/locales/en.json', 'utf8'))
  const required = [
    'antigravityDesc', 'antigravitySendPlaceholder', 'antigravityHistoryTailOnly',
    'usageMethodHint', 'geminiEndpointHint', 'antigravitySubscriptionHint',
    'antigravityRuntimeLoadFailed', 'antigravityCliNote',
    'antigravityRunModeDefault', 'antigravityRunModeAcceptEdits',
    'antigravityRunModeAuto', 'antigravityRunModeAutoDesc', 'antigravityRunModePlan',
  ]
  for (const key of required) {
    assert.ok(zh.agent[key], `zh agent.${key}`)
    assert.ok(en.agent[key], `en agent.${key}`)
  }
  assert.match(zh.agent.antigravityRunModeAutoDesc, /宿主.*自动(批准|允许)|自动(批准|允许).*权限/)
  assert.match(zh.agent.antigravityRunModeAutoDesc, /不是.*原生|非.*原生/)
  assert.match(en.agent.antigravityRunModeAutoDesc, /host/i)
  assert.match(en.agent.antigravityRunModeAutoDesc, /not.*native|native.*not/i)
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

test('Antigravity account-mode runtime capabilities come from ACP probing before the first message', async () => {
  const capabilities = runtimeWithAllThoughtLevels()
  const calls = []
  const loaded = await antigravityPanelProfile.loadRuntimeCapabilities({
    cwd: '/fixture/project',
    invoke: async (name, payload) => {
      calls.push({ name, payload })
      return capabilities
    },
  })
  assert.deepEqual(calls, [{ name: 'getSessionCapabilities', payload: { cwd: '/fixture/project' } }])
  assert.ok(loaded)
  assert.equal(antigravityPanelProfile.capabilities.accountRuntimeProbe, true)

  // 探测失败 / 非 ok 结果不产生能力数据。
  assert.equal(await antigravityPanelProfile.loadRuntimeCapabilities({
    cwd: '/fixture/project',
    invoke: async () => ({ ok: false, reason: 'login_required' }),
  }), null)
  assert.equal(await antigravityPanelProfile.loadRuntimeCapabilities({ cwd: '' }), null)

  const tab = { model: 'gemini-4-neon', _modelExplicit: true }
  antigravityPanelProfile.applyRuntimeCapabilities(tab, loaded, { preserveSelection: true })
  assert.equal(tab.model, 'gemini-4-neon', 'explicit model selection survives capability seeding')
  assert.deepEqual(antigravityPanelProfile.getModelRuntime({ tab }).options.map(option => option.id).length, deriveAcpModelOptions(capabilities).length)

  const explicitTab = { model: 'gemini-3.1-pro', _modelExplicit: true }
  antigravityPanelProfile.applyRuntimeCapabilities(explicitTab, loaded, { preserveSelection: true })
  assert.equal(antigravityPanelProfile.getModelRuntime({ tab: explicitTab }).currentValue, 'gemini-3.1-pro',
    'an explicit selection is shown/sent before the runtime configOption round-trip')

  const freshTab = {}
  const seeded = antigravityPanelProfile.getModelRuntime({ tab: freshTab, capabilities: loaded })
  assert.equal(seeded.options.length, deriveAcpModelOptions(capabilities).length)
  assert.ok(seeded.options.length > 0, 'panel-level ACP capabilities drive the model list')
  assert.deepEqual(
    antigravityPanelProfile.getRunModeRuntime({ tab: freshTab, capabilities: loaded }).options.map(option => option.id),
    ['default', 'accept-edits', 'auto', 'plan'],
  )
  assert.ok(antigravityPanelProfile.getEffortRuntime({ tab: freshTab, capabilities: loaded }).options.length > 0)
})

test('new AGY chats keep the channel default through early/late defaults and ACP capability seeding', () => {
  const capabilities = runtimeWithAllThoughtLevels()
  capabilities.models.currentModelId = 'gemini-3.1-pro-low'
  capabilities.configOptions.find(option => option.id === 'model').currentValue = 'gemini-3.1-pro'
  const defaults = {
    authMode: 'apiKey', source: 'provider', model: 'gemini-4-hydrogen',
    modelOptions: ['gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-neon'],
  }
  const seed = (tab, currentDefaults) => antigravityPanelProfile.applyRuntimeCapabilities(tab, capabilities, {
    preserveSelection: true, defaults: currentDefaults,
  })
  const assertChannelDefault = tab => {
    assert.equal(tab.model, 'gemini-4-hydrogen')
    assert.equal(antigravityPanelProfile.getModelRuntime({ tab, defaults }).currentValue, 'gemini-4-hydrogen')
    // 实际发送前共用壳还会套用一次默认；ACP 首轮 transport.applySelections 收到同一个渠道型号。
    applyCliAgentDefaultSelections(tab, defaults, { sessionModel: true })
    assert.equal(tab.model, 'gemini-4-hydrogen')
  }

  // defaults 早、capabilities 晚：探测 currentValue=3.1-pro 不能覆盖 createNewChat 已写入的默认。
  const defaultsEarly = { model: defaults.model, runMode: 'accept-edits' }
  seed(defaultsEarly, defaults)
  assertChannelDefault(defaultsEarly)

  // capabilities 早、defaults 晚：先出现的 3.1-pro 会在 defaults 就绪后的同源重放中被纠正。
  const capabilitiesEarly = { model: null, runMode: 'accept-edits' }
  seed(capabilitiesEarly, null)
  assert.equal(capabilitiesEarly.model, 'gemini-3.1-pro')
  seed(capabilitiesEarly, defaults)
  assertChannelDefault(capabilitiesEarly)

  // 两者都已就绪 / 再次刷新：默认稳定，不会被 ACP currentValue 拉回。
  const bothReady = { model: defaults.model }
  seed(bothReady, defaults)
  seed(bothReady, defaults)
  assertChannelDefault(bothReady)

  // 显式选择始终优先于渠道默认与探测值。
  const explicit = { model: 'gemini-4-carbon', _modelExplicit: true }
  seed(explicit, defaults)
  assert.equal(explicit.model, 'gemini-4-carbon')
  assert.equal(antigravityPanelProfile.getModelRuntime({ tab: explicit, defaults }).currentValue, 'gemini-4-carbon')

  // 账号模式没有渠道声明：沿用 ACP 当前模型，不套用渠道默认保护。
  const account = { model: 'gemini-4-hydrogen' }
  const accountDefaults = { authMode: 'account', source: 'account', model: 'gemini-4-hydrogen' }
  seed(account, accountDefaults)
  assert.equal(account.model, 'gemini-3.1-pro')
  assert.equal(antigravityPanelProfile.getModelRuntime({ tab: account, defaults: accountDefaults }).currentValue, 'gemini-3.1-pro')

  // 共用壳只在尚无真实 cliSessionId 的新对话上重放探测；真实 session/new/load 能力不被探测覆盖。
  const source = fs.readFileSync('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', 'utf8')
  const start = source.indexOf('function seedTabCapabilities(tab) {')
  const end = source.indexOf('\nasync function refreshPanelCapabilities()', start)
  assert.ok(start >= 0 && end > start)
  let applyCalls = 0
  const seedTabCapabilities = new Function(
    'profile', 'panelCapabilities', 'providerDefaults',
    `${source.slice(start, end)}
return seedTabCapabilities;`,
  )({
    applyRuntimeCapabilities(tab, caps, options) {
      applyCalls += 1
      antigravityPanelProfile.applyRuntimeCapabilities(tab, caps, options)
    },
  }, { value: capabilities }, { value: defaults })
  const live = { model: 'gemini-4-hydrogen', cliSessionId: 'real-session', _sessionCapabilities: capabilities }
  seedTabCapabilities(live)
  assert.equal(applyCalls, 0, 'a real ACP session is authoritative once cliSessionId is bound')
  const fresh = { model: 'gemini-4-hydrogen', cliSessionId: '' }
  seedTabCapabilities(fresh)
  seedTabCapabilities(fresh)
  assert.equal(applyCalls, 2, 'the same ephemeral probe may be replayed when defaults arrive late')
  assertChannelDefault(fresh)
})

test('read-only probes preserve restored modes; host auto survives native ACP accept-edits updates', async () => {
  const capabilities = runtimeWithAllThoughtLevels()
  capabilities.modes.currentModeId = 'default'
  const restored = { runMode: 'accept-edits', model: 'gemini-4-neon', _modelExplicit: true }
  antigravityPanelProfile.applyRuntimeCapabilities(restored, capabilities, { preserveSelection: true })
  assert.equal(restored.runMode, 'accept-edits', 'an ephemeral default-mode probe must not overwrite the restored selection')
  const restoredAuto = { runMode: 'auto' }
  antigravityPanelProfile.applyRuntimeCapabilities(restoredAuto, capabilities, { preserveSelection: true })
  assert.equal(restoredAuto.runMode, 'auto')

  const tab = { sessionId: 'antigravity-session-mode', runMode: 'default', _sessionCapabilities: structuredClone(capabilities) }
  await antigravityPanelProfile.onRunModeChange({
    tab, mode: 'accept-edits',
    invoke: async () => ({ ok: true, modes: { ...capabilities.modes, currentModeId: 'accept-edits' } }),
  })
  assert.equal(tab.runMode, 'accept-edits')
  assert.equal(tab._sessionCapabilities.modes.currentModeId, 'accept-edits')

  const autoTab = { sessionId: 'antigravity-session-host-auto', runMode: 'default', _sessionCapabilities: structuredClone(capabilities) }
  const modeCalls = []
  await antigravityPanelProfile.onRunModeChange({
    tab: autoTab, mode: 'auto',
    invoke: async (channel, payload) => {
      modeCalls.push({ channel, payload })
      return { ok: true, modes: { ...capabilities.modes, currentModeId: 'accept-edits' } }
    },
  })
  assert.deepEqual(modeCalls, [{
    channel: 'setMode',
    payload: { sessionId: autoTab.sessionId, modeId: 'accept-edits' },
  }])
  assert.equal(autoTab.runMode, 'auto')
  assert.equal(autoTab._sessionCapabilities.modes.currentModeId, 'accept-edits')

  const source = fs.readFileSync('packages/agent/src/components/antigravity/composables/useAntigravityAgentStream.js', 'utf8')
  const start = source.indexOf('  function handleSystemMessage(')
  const end = source.indexOf('\n  const stream =', start)
  assert.ok(start >= 0 && end > start)
  const handleSystemMessage = new Function(
    'applyAcpRuntimeCapabilities', 'applyAcpCurrentMode', 't', 'te', 'onNewMessage', 'errorText',
    `${source.slice(start, end)}\nreturn handleSystemMessage;`,
  )(applyAcpRuntimeCapabilities, applyAcpCurrentMode, key => key, () => true, () => {}, () => '')
  let saves = 0
  handleSystemMessage({
    tab: autoTab,
    msg: { subtype: 'init', ...structuredClone(capabilities), modes: { ...capabilities.modes, currentModeId: 'accept-edits' }, hostRunMode: 'auto' },
    nextMsgId: () => 1, throttledScroll: () => {}, throttledSave: () => {},
  })
  assert.equal(autoTab.runMode, 'auto', 'init reapplies host auto after ACP capability normalization')
  handleSystemMessage({
    tab: autoTab, msg: { subtype: 'mode', currentModeId: 'accept-edits' }, nextMsgId: () => 1,
    throttledScroll: () => {}, throttledSave: () => {},
  })
  assert.equal(autoTab.runMode, 'auto', 'native accept-edits notifications do not overwrite host auto')
  assert.equal(autoTab._sessionCapabilities.modes.currentModeId, 'accept-edits')

  const handled = handleSystemMessage({
    tab, msg: { subtype: 'mode', currentModeId: 'plan' }, nextMsgId: () => 1,
    throttledScroll: () => {}, throttledSave: () => { saves += 1 },
  })
  assert.equal(handled, true)
  assert.equal(tab.runMode, 'plan')
  assert.equal(tab._sessionCapabilities.modes.currentModeId, 'plan', 'later config option updates must not resurrect the old mode')
  assert.equal(saves, 1, 'the ACP-confirmed mode is persisted with the tab')
})

test('AGY login maps sanitized CLI failures to clear i18n messages and keeps invalid-code retry actionable', () => {
  const settings = fs.readFileSync('packages/agent/src/components/antigravity/components/APISetting.vue', 'utf8')
  const start = settings.indexOf('function formatLoginError(')
  const end = settings.indexOf('\n}', start) + 2
  assert.ok(start >= 0 && end > start)
  const formatLoginError = new Function('t', `${settings.slice(start, end)}\nreturn formatLoginError;`)(key => `T:${key}`)
  assert.equal(
    formatLoginError('agy login --no-browser exited with code 1: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."'),
    'T:agent.antigravityLoginInvalidCode',
  )
  assert.equal(
    formatLoginError('agy login --no-browser exited with code 1: login cancelled: no authorization code was entered'),
    'T:agent.antigravityLoginCancelledNoCode',
  )
  assert.equal(formatLoginError('something unexpected'), 'something unexpected')
  assert.equal(formatLoginError(''), 'T:agent.loginFailed')
  assert.match(settings, /loginError\.value = formatLoginError\(data\.error \|\| data\.reason\)/)
  const zh = JSON.parse(fs.readFileSync('src/locales/zh-CN.json', 'utf8'))
  const en = JSON.parse(fs.readFileSync('src/locales/en.json', 'utf8'))
  for (const key of ['antigravityLoginInvalidCode', 'antigravityLoginCancelledNoCode', 'cbModelNoEffort', 'antigravityLoginConfirm', 'antigravityLoginPasteSection']) {
    assert.ok(zh.agent[key], `zh ${key}`)
    assert.ok(en.agent[key], `en ${key}`)
  }
})
