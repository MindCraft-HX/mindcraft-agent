import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

import {
  ANTIGRAVITY_DEFAULT_API_KEY_THOUGHT_LEVEL,
  applyAcpRuntimeCapabilities,
  applyAcpCurrentMode,
  deriveAcpModelOptions,
  deriveAcpRunModes,
  deriveAcpThoughtLevels,
  getAcpRuntimeSelectors,
  getChannelFilteredAcpSelectors,
  normalizeChannelModelIds,
} from '../packages/agent/src/components/antigravity/utils/acpRuntime.mjs'
import { effortLabelKey } from '../packages/agent/src/components/agentCommon/utils/modelDisplay.mjs'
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
import { formatTaskToolInlineSummary, parseTodoListPayload } from '../packages/agent/src/components/agentCommon/components/messages/tools/todoList.mjs'
import { isInlineCollapsibleTaskTool } from '../packages/agent/src/components/agentCommon/utils/taskPanelState.mjs'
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
  assert.deepEqual(deriveAcpRunModes(capabilities).map(option => option.id), ['default', 'plan'])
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
    ['auto', 'default', 'plan'])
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
  assert.deepEqual(read.models, ['gemini-4-carbon', 'gemini-4-neon', 'gemini-3.8-flash', 'claude-sonnet-5-5', 'claude-opus-5-5'])
  assert.equal(read.otherModels, undefined)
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
  assert.equal(read.activityLabel, '')
  assert.equal(resolveToolMeta({ toolName: read.toolName, rawType: read.rawType }).labelKey, 'tool.read')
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
  assert.equal(profile.taskSurface.tabKey, 'task')
  assert.equal(typeof profile.taskSurface.getView, 'function')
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
  assert.deepEqual(draft.models, ['gemini-example-pro', 'gemini-example-flash'])
  assert.equal(draft.otherModels, undefined)
  assert.equal(draft.runMode, 'plan')
  assert.equal(draft.noProxy, false)

  const row = writeAntigravityChannelProvider({
    ...draft,
    effort: '',
    models: ['gemini-example-pro', 'gemini-example-flash', 'gemini-example-new'],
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
    'antigravityRuntimeLoadFailed', 'antigravityCliNote', 'antigravityRunModeAutoDesc',
  ]
  for (const key of required) {
    assert.ok(zh.agent[key], `zh agent.${key}`)
    assert.ok(en.agent[key], `en agent.${key}`)
  }
  assert.equal(zh.agent.antigravityRunModeAutoDesc, '自动批准权限请求')
  assert.equal(en.agent.antigravityRunModeAutoDesc, 'Approve permission requests automatically')
  assert.doesNotMatch(zh.agent.antigravityRunModeAutoDesc, /accept-edits|native auto|原生 auto/i)
  assert.doesNotMatch(en.agent.antigravityRunModeAutoDesc, /accept-edits|native auto/i)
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
    ['auto', 'default', 'plan'],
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
  assert.equal(restored.runMode, 'auto', 'legacy persisted accept-edits normalizes to auto and survives an ephemeral default-mode probe')
  const restoredPlan = { runMode: 'plan' }
  antigravityPanelProfile.applyRuntimeCapabilities(restoredPlan, capabilities, { preserveSelection: true })
  assert.equal(restoredPlan.runMode, 'plan', 'an ephemeral default-mode probe must not overwrite an explicit restored mode')
  const restoredAuto = { runMode: 'auto' }
  antigravityPanelProfile.applyRuntimeCapabilities(restoredAuto, capabilities, { preserveSelection: true })
  assert.equal(restoredAuto.runMode, 'auto')

  const tab = { sessionId: 'antigravity-session-mode', runMode: 'default', _sessionCapabilities: structuredClone(capabilities) }
  await antigravityPanelProfile.onRunModeChange({
    tab, mode: 'accept-edits',
    invoke: async () => ({ ok: true, modes: { ...capabilities.modes, currentModeId: 'accept-edits' } }),
  })
  assert.equal(tab.runMode, 'auto')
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

test('raw session/new probe capabilities derive full per-model thought levels even when thought_level.options only has gemini-3.1-pro low/high', async () => {
  // 真实 session/new（含面板级只读探测）从内置 gemini-3.1-pro · low 启动，thought_level.options 仅含 [low, high]，
  // 而 availableModels 已包含 25 个「基名-档位」（且顺序为 high, xhigh, medium, low）。
  const rawProbe = structuredClone(fixture.sessionNewResult)
  assert.deepEqual(
    rawProbe.configOptions.find(option => option.id === 'thought_level').options.map(option => option.value),
    ['low', 'high'],
  )
  assert.deepEqual(deriveAcpThoughtLevels(rawProbe, 'gemini-4-neon').map(option => option.id), ['low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(deriveAcpThoughtLevels(rawProbe, 'gemini-4-hydrogen').map(option => option.id), ['low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(deriveAcpThoughtLevels(rawProbe, 'gemini-4-carbon').map(option => option.id), ['low', 'medium', 'high'])
  assert.deepEqual(deriveAcpThoughtLevels(rawProbe, 'gemini-3.8-flash').map(option => option.id), ['low', 'medium', 'high'])
  assert.deepEqual(deriveAcpThoughtLevels(rawProbe, 'gemini-3.1-pro').map(option => option.id), ['low', 'high'])
  assert.deepEqual(deriveAcpThoughtLevels(rawProbe, 'claude-sonnet-5-5'), [])

  // 子族基名前缀与新增极低档（如 gemini-3.5-flash vs gemini-3.5-flash-lite、gemini-helium 的 minimal）：长前缀优先，不误把 -lite 当档位。
  const subFamily = {
    models: {
      availableModels: [
        { modelId: 'gemini-3.5-flash-high', name: 'Gemini 3.5 Flash (High)' },
        { modelId: 'gemini-3.5-flash-low', name: 'Gemini 3.5 Flash (Low)' },
        { modelId: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite' },
        { modelId: 'gemini-helium-xhigh', name: 'Gemini Helium (XHigh)' },
        { modelId: 'gemini-helium-minimal', name: 'Gemini Helium (Minimal)' },
        { modelId: 'gemini-helium-medium', name: 'Gemini Helium (Medium)' },
        { modelId: 'gemini-helium-low', name: 'Gemini Helium (Low)' },
        { modelId: 'gemini-helium-high', name: 'Gemini Helium (High)' },
      ],
    },
    configOptions: [
      {
        id: 'model',
        currentValue: 'gemini-3.5-flash',
        options: [
          { value: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash' },
          { value: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite' },
          { value: 'gemini-helium', name: 'Gemini Helium' },
        ],
      },
      { id: 'thought_level', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
    ],
  }
  assert.deepEqual(deriveAcpThoughtLevels(subFamily, 'gemini-3.5-flash').map(option => option.id), ['low', 'high'])
  assert.deepEqual(deriveAcpThoughtLevels(subFamily, 'gemini-3.5-flash-lite'), [])
  assert.deepEqual(deriveAcpThoughtLevels(subFamily, 'gemini-helium').map(option => option.id), ['minimal', 'low', 'medium', 'high', 'xhigh'])

  // 复现用户截图场景：新会话尚未发消息（setConfigOption 无存活进程），选中 gemini-4-neon 后弹层应立即展示完整四档并允许设 xhigh。
  const defaults = {
    authMode: 'apiKey',
    source: 'provider',
    model: 'gemini-4-carbon',
    modelOptions: ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'claude-sonnet-5-5', 'claude-opus-5-5'],
    thoughtLevel: 'high',
  }
  const freshTab = { sessionId: 'antigravity-session-fresh', model: 'gemini-4-carbon', effort: 'high' }
  antigravityPanelProfile.applyRuntimeCapabilities(freshTab, rawProbe, { preserveSelection: true, defaults })
  assert.deepEqual(
    antigravityPanelProfile.getEffortRuntime({ tab: freshTab, defaults }).options.map(option => option.id),
    ['low', 'medium', 'high'],
  )

  freshTab.model = 'gemini-4-neon'
  freshTab._modelExplicit = true
  assert.deepEqual(
    antigravityPanelProfile.getEffortRuntime({ tab: freshTab, defaults }).options.map(option => option.id),
    ['low', 'medium', 'high', 'xhigh'],
  )
  // 账号模式下显式选择 gemini-4-neon 同样按所选模型给出完整四档。
  const accountDefaults = { authMode: 'account', source: 'account' }
  assert.deepEqual(
    antigravityPanelProfile.getEffortRuntime({ tab: freshTab, defaults: accountDefaults }).options.map(option => option.id),
    ['low', 'medium', 'high', 'xhigh'],
  )
  // 首轮发送前选 medium / xhigh 不会被探测快照里的 gemini-3.1-pro（只有 low/high）误拒为 AGY_INVALID_SELECTION。
  const effortCalls = []
  const result = await antigravityPanelProfile.onEffortChange({
    tab: freshTab,
    effort: 'xhigh',
    invoke: async (name, payload) => {
      effortCalls.push({ name, payload })
      return { ok: false, reason: 'not_running_session' }
    },
  })
  assert.notEqual(result?.reason, 'AGY_INVALID_SELECTION')
  assert.deepEqual(effortCalls, [{
    name: 'setConfigOption',
    payload: { sessionId: freshTab.sessionId, configId: 'thought_level', value: 'xhigh' },
  }])

  // 设置页编辑渠道时按草稿默认模型推导完整档位，并统一映射 slashCmd.effort* 本地化键。
  const settings = fs.readFileSync('packages/agent/src/components/antigravity/components/APISetting.vue', 'utf8')
  const fnStart = settings.indexOf('function localizeEffortOption(')
  const fnEnd = settings.indexOf('\n// 渠道表单里可勾选的型号', fnStart)
  assert.ok(fnStart >= 0 && fnEnd > fnStart)
  const { computed } = await import('vue')
  const { effortOptionsForDraft } = new Function(
    'computed', 'selectors', 'runtimeCapabilities', 'antigravityPanelProfile', 'deriveAcpThoughtLevels', 'effortLabelKey',
    `${settings.slice(fnStart, fnEnd)}\nreturn { effortOptionsForDraft };`,
  )(
    computed,
    { value: getAcpRuntimeSelectors(rawProbe) },
    { value: rawProbe },
    antigravityPanelProfile,
    deriveAcpThoughtLevels,
    effortLabelKey,
  )
  assert.deepEqual(effortOptionsForDraft({ model: 'gemini-4-carbon' }).map(option => [option.id, option.labelKey]), [
    ['low', 'slashCmd.effortLow'],
    ['medium', 'slashCmd.effortMedium'],
    ['high', 'slashCmd.effortHigh'],
  ])
  assert.deepEqual(effortOptionsForDraft({ model: 'gemini-4-neon' }).map(option => option.id), ['low', 'medium', 'high', 'xhigh'])
})

test('new AGY chats preserve configured and default thought levels instead of falling back to the ephemeral probe low', () => {
  const { ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL } = require('../packages/agent/electron/antigravity/sessionModels')
  assert.equal(ANTIGRAVITY_DEFAULT_API_KEY_THOUGHT_LEVEL, ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL)

  const rawProbe = structuredClone(fixture.sessionNewResult)
  assert.equal(rawProbe.configOptions.find(option => option.id === 'thought_level').currentValue, 'low')

  const baseDefaults = {
    authMode: 'apiKey',
    source: 'provider',
    model: 'gemini-4-carbon',
    modelOptions: ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash'],
  }
  const seed = (tab, currentDefaults) => antigravityPanelProfile.applyRuntimeCapabilities(tab, rawProbe, {
    preserveSelection: true,
    defaults: currentDefaults,
  })

  // 1) 设置面板配置了默认思考强度（high / medium / low）：新会话不论 defaults 早到或晚到均保持设置值，不被探测的 low 覆盖。
  for (const configured of ['high', 'medium', 'low']) {
    const defaults = { ...baseDefaults, thoughtLevel: configured }
    const earlyTab = { model: defaults.model, effort: configured, cliSessionId: '' }
    seed(earlyTab, defaults)
    assert.equal(earlyTab.effort, configured, `defaults early keeps configured ${configured}`)

    const lateTab = { model: null, effort: null, cliSessionId: '' }
    seed(lateTab, null)
    seed(lateTab, defaults)
    assert.equal(lateTab.effort, configured, `defaults late converges to configured ${configured}`)
  }

  // 2) 设置面板选了“跟随会话默认”（thoughtLevel 为空）：API Key 新会话与主进程 ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL ('high') 一致，不落成探测的 low。
  const emptyEffortDefaults = { ...baseDefaults, thoughtLevel: '' }
  const followDefaultTab = { model: emptyEffortDefaults.model, effort: null, cliSessionId: '' }
  seed(followDefaultTab, emptyEffortDefaults)
  assert.equal(followDefaultTab.effort, 'high')

  // 从已设 low 改回“跟随会话默认”（thoughtLevel: ''）时，未显式锁定的未绑定新会话同步回到 high。
  const switchedBackTab = { model: emptyEffortDefaults.model, effort: 'low', _effortExplicit: false, cliSessionId: '' }
  seed(switchedBackTab, emptyEffortDefaults)
  assert.equal(switchedBackTab.effort, 'high')

  // 3) 会话内用户显式选过（含 low 或 neon 的 xhigh）：只读探测重放与渠道默认值均不覆盖用户显式选择。
  const explicitLow = { model: 'gemini-4-carbon', effort: 'low', _effortExplicit: true, cliSessionId: '' }
  seed(explicitLow, { ...baseDefaults, thoughtLevel: 'high' })
  assert.equal(explicitLow.effort, 'low')

  const explicitXhigh = { model: 'gemini-4-neon', _modelExplicit: true, effort: 'xhigh', _effortExplicit: true, cliSessionId: '' }
  seed(explicitXhigh, { ...baseDefaults, thoughtLevel: 'high' })
  assert.equal(explicitXhigh.effort, 'xhigh')

  // 4) 账号登录模式：未配置账号偏好时同样默认采用 high（不被只读探测会话自带的 low 污染）；配置了账号偏好时使用偏好值。
  const accountTab = { model: 'gemini-3.1-pro', effort: null, cliSessionId: '' }
  seed(accountTab, { authMode: 'account', source: 'account' })
  assert.equal(accountTab.effort, 'high')
  const accountPreferred = { model: 'gemini-4-carbon', _modelExplicit: true, effort: null, cliSessionId: '' }
  seed(accountPreferred, { authMode: 'account', source: 'account', thoughtLevel: 'medium' })
  assert.equal(accountPreferred.effort, 'medium')
})

test('live stream and transcript history render call_mcp_tool as MCP card, preserve run_command CommandLine after title="Ran", and restore AGY native tools', async () => {
  const { createAcpSessionTransformer } = require('../packages/agent/electron/antigravity/acpSessionTransform')
  const { transcriptRowsToEvents } = require('../packages/agent/electron/antigravity/historyReader')
  const { createAgentStreamComposable } = await import('../packages/agent/src/components/agentCommon/composables/createAgentStreamComposable.mjs')
  const { antigravityActivityLabel } = await import('../packages/agent/src/components/antigravity/utils/toolItemHandlers.mjs')
  const { parseAgentAskQuestions } = await import('../packages/agent/src/components/agentCommon/utils/askQuestion.js')
  const { isWriteToolName, isEditToolName, isBashToolName, isReadToolName } = await import('../packages/agent/src/components/agentCommon/utils/toolNameMatchers.mjs')

  let seq = 0
  const tab = { id: 1, sessionId: 'antigravity-session-tools', cwd: 'D:\\workspace', messages: [], thinking: false }
  const stream = createAgentStreamComposable({
    tabs: { value: [tab] },
    projects: { value: [{ id: 'p1', chats: [tab] }] },
    scrollBottom() {},
    saveHistory() {},
    nextMsgId: () => ++seq,
    isWriteTool: isWriteToolName,
    isEditTool: isEditToolName,
    isBashTool: isBashToolName,
    isReadTool: isReadToolName,
    inferToolFailureFromText: () => false,
    createToolMessage: opts => ({ id: ++seq, role: 'tool', status: opts.status || 'running', ...opts }),
    trimMessages() {},
    runtime: {
      markStreamActivity() {},
      markTerminalSeen() {},
      markAbortRequested() {},
      markTerminalErrorSeen() {},
      markDone() {},
    },
    itemHandlers: ANTIGRAVITY_ITEM_TOOL_HANDLERS,
    getActivityLabel: antigravityActivityLabel,
    saveDelay: 60000,
  })

  const transformer = createAcpSessionTransformer({
    onEvent: msg => stream.onAgentMessage({ sessionId: tab.sessionId, msg: { ...msg, _runId: 'run-tools' } }),
  })

  // 1) Live stream: call_mcp_tool (with kind='execute' and completion title='Ran'), run_command (CommandLine + title='Ran'),
  //    edit_file (Path/Target/Replacement), read_file (/D:/... path + empty completion rawInput), search_web, ask_question, invoke_subagent
  const liveUpdates = [
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'mcp-send',
      name: 'call_mcp_tool',
      kind: 'execute',
      status: 'in_progress',
      title: 'MCP Tool orchestrate_send',
      rawInput: {
        ServerName: 'mindcraft-orchestrator',
        ToolName: 'orchestrate_send',
        Arguments: { session: '调研-区分无效等待与假死', provider: 'antigravity', create: true, prompt: '开始排查' },
      },
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'mcp-send',
      kind: 'execute',
      title: 'Ran',
      status: 'completed',
      rawInput: {},
      rawOutput: '{"sent":true,"created":true,"provider":"antigravity"}',
    },
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'cmd-real',
      name: 'run_command',
      kind: 'execute',
      status: 'in_progress',
      title: 'node --test tests/antigravity-transform.test.cjs',
      rawInput: { CommandLine: 'node --test tests/antigravity-transform.test.cjs', WaitMsBeforeAsync: 5000, toolSummary: 'Run unit tests' },
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'cmd-real',
      kind: 'execute',
      title: 'Ran',
      status: 'completed',
      rawInput: {},
      rawOutput: 'all tests passed',
    },
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'edit-1',
      name: 'edit_file',
      kind: 'edit',
      status: 'in_progress',
      rawInput: { Path: 'D:\\workspace\\src\\app.js', Target: 'const broken = true', Replacement: 'const broken = false' },
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'edit-1',
      kind: 'edit',
      status: 'completed',
      locations: [{ path: '/D:/workspace/src/app.js' }],
      rawInput: {},
      rawOutput: 'Edited 1 occurrence',
    },
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'ask-1',
      name: 'ask_question',
      status: 'in_progress',
      rawInput: {
        questions: [{ question: '选择验证范围', options: ['(Recommended) 实时流+历史恢复', '仅实时流'], is_multi_select: true }],
      },
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'ask-1',
      status: 'completed',
      rawInput: {},
      rawOutput: 'Selected: (Recommended) 实时流+历史恢复',
    },
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'sub-1',
      name: 'invoke_subagent',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { TypeName: 'research', Role: 'Tool Card Auditor', Prompt: 'Verify MCP cards' },
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'sub-1',
      kind: 'execute',
      title: 'Ran',
      status: 'completed',
      rawInput: {},
      rawOutput: 'conversationId: sub-123',
    },
  ]

  for (const update of liveUpdates) transformer.write({ sessionId: 'cli-sess', update, phase: 'live' })
  stream.dispose()

  const [liveMcp, liveCmd, liveEdit, liveAsk, liveSub] = tab.messages
  assert.equal(liveMcp.rawType, 'mcp_tool_call')
  assert.equal(liveMcp.toolName, 'mcp_tool')
  assert.equal(liveMcp.activityLabel, '')
  assert.equal(liveMcp.serverName, 'mindcraft-orchestrator')
  assert.equal(liveMcp.mcpToolName, 'orchestrate_send')
  assert.equal(liveMcp.bashCmd, '')
  assert.equal(liveMcp.bashCwd, '')
  assert.equal(resolveToolMeta({ toolName: liveMcp.toolName, rawType: liveMcp.rawType }).group, 'plugin')
  assert.equal(resolveToolMeta({ toolName: liveMcp.toolName, rawType: liveMcp.rawType }).detailKind, 'generic')
  assert.deepEqual(JSON.parse(liveMcp.text), {
    session: '调研-区分无效等待与假死',
    provider: 'antigravity',
    create: true,
    prompt: '开始排查',
  })
  assert.match(liveMcp.toolResultContent, /"sent": true/)

  assert.equal(liveCmd.rawType, 'command_execution')
  assert.equal(liveCmd.toolName, 'shell')
  assert.equal(liveCmd.activityLabel, '')
  assert.equal(liveCmd.bashCmd, 'node --test tests/antigravity-transform.test.cjs')
  assert.equal(liveCmd.bashCwd, 'D:\\workspace')
  assert.equal(liveCmd.bashOutput, 'all tests passed')

  assert.equal(liveEdit.rawType, 'file_change')
  assert.equal(liveEdit.filePath, 'D:/workspace/src/app.js')
  assert.equal(liveEdit._fileChanges.length, 1)
  assert.match(liveEdit._fileChanges[0].unified_diff, /-const broken = true/)
  assert.match(liveEdit._fileChanges[0].unified_diff, /\+const broken = false/)

  assert.equal(resolveToolMeta({ toolName: liveAsk.toolName, rawType: liveAsk.rawType }).detailKind, 'question')
  const parsedQuestions = parseAgentAskQuestions(liveAsk)
  assert.equal(parsedQuestions.length, 1)
  assert.equal(parsedQuestions[0].multiSelect, true)
  assert.deepEqual(parsedQuestions[0].options.map(o => o.label), ['(Recommended) 实时流+历史恢复', '仅实时流'])

  assert.equal(liveSub.toolName, 'invoke_subagent')
  assert.equal(resolveToolMeta({ toolName: liveSub.toolName, rawType: liveSub.rawType }).group, 'agent')
  assert.deepEqual(JSON.parse(liveSub.text), {
    TypeName: 'research',
    Role: 'Tool Card Auditor',
    Prompt: 'Verify MCP cards',
  })
  assert.equal(liveSub.toolResultContent, 'conversationId: sub-123')

  // 2) Transcript history restoration parity
  const historyEvents = transcriptRowsToEvents([
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      tool_calls: [
        {
          name: 'call_mcp_tool',
          args: {
            ServerName: 'mindcraft-orchestrator',
            ToolName: 'orchestrate_rename_session',
            Arguments: { session: '8cijqvu8', title: '调研-AGY会话名覆盖' },
          },
        },
        {
          name: 'run_command',
          args: { CommandLine: 'Get-ChildItem -Name', WaitMsBeforeAsync: 5000, toolSummary: 'List files' },
        },
        {
          name: 'edit_file',
          args: {
            Path: 'D:\\workspace\\multi.js',
            Edits: [
              { Target: 'oldA()', Replacement: 'newA()' },
              { Target: 'oldB()', Replacement: 'newB()' },
            ],
          },
        },
        {
          name: 'search_web',
          args: { query: 'google antigravity acp' },
        },
      ],
    },
    { step_index: 2, type: 'GENERIC', status: 'DONE', content: '{"renamed":true,"provider":"antigravity"}' },
    { step_index: 3, type: 'GENERIC', status: 'DONE', content: 'package.json\nsrc' },
    { step_index: 4, type: 'GENERIC', status: 'DONE', content: 'Applied 2 edits' },
    { step_index: 5, type: 'GENERIC', status: 'DONE', content: 'Found 3 results' },
  ])

  let hid = 0
  const restored = antigravityEventsToMessages(historyEvents, {
    nextMsgId: () => ++hid,
    toolMatchers: {
      isWriteTool: isWriteToolName,
      isEditTool: isEditToolName,
      isBashTool: isBashToolName,
      isReadTool: isReadToolName,
    },
    cwd: 'D:\\workspace',
  })

  assert.equal(restored.length, 4)
  const [histMcp, histCmd, histEdit, histSearch] = restored
  assert.equal(histMcp.rawType, 'mcp_tool_call')
  assert.equal(histMcp.toolName, 'mcp_tool')
  assert.equal(histMcp.serverName, 'mindcraft-orchestrator')
  assert.equal(histMcp.mcpToolName, 'orchestrate_rename_session')
  assert.equal(histMcp.bashCmd, '')
  assert.deepEqual(JSON.parse(histMcp.text), { session: '8cijqvu8', title: '调研-AGY会话名覆盖' })
  assert.match(histMcp.toolResultContent, /"renamed": true/)

  assert.equal(histCmd.toolName, 'shell')
  assert.equal(histCmd.bashCmd, 'Get-ChildItem -Name')
  assert.equal(histCmd.bashCwd, 'D:\\workspace')
  assert.equal(histCmd.bashOutput, 'package.json\nsrc')

  assert.equal(histEdit.toolName, 'file_change')
  assert.equal(histEdit.filePath, 'D:\\workspace\\multi.js')
  assert.equal(histEdit._fileChanges[0]._diffHunks.length, 2)

  assert.equal(histSearch.toolName, 'search_web')
  assert.equal(resolveToolMeta({ toolName: histSearch.toolName, rawType: histSearch.rawType }).detailKind, 'webSearch')
  assert.equal(histSearch.toolResultContent, 'Found 3 results')

  // 3) Real SFC compile + SSR HTML check for modified shared tool card components
  const { checkStyle, checkTemplate, loadLocales, loadSfc, renderComponent } = await import('./helpers/sfc-ssr.mjs')
  for (const rel of [
    'packages/agent/src/components/agentCommon/components/messages/ToolMessageCard.vue',
    'packages/agent/src/components/agentCommon/components/messages/tools/ToolWebSearch.vue',
  ]) {
    const checked = checkTemplate(rel, `agy-card-${path.basename(rel)}`)
    checkStyle(checked.descriptor, path.resolve(rel), `agy-card-${path.basename(rel)}`)
  }
  const locales = loadLocales()
  const i18nStub = { useI18n: () => ({ t: key => locales.zh?.agent?.[key.replace(/^agent\./, '')] || key }) }
  const { component: ToolGeneric } = loadSfc(
    'packages/agent/src/components/agentCommon/components/messages/tools/ToolGeneric.vue',
    'agy-tool-generic',
    { 'vue-i18n': i18nStub },
  )
  const { buildBashOutputPreview, LARGE_BASH_OUTPUT_CHARS, LARGE_BASH_OUTPUT_LINES } = await import(
    '../packages/agent/src/components/agentCommon/utils/bashOutputPreview.mjs'
  )
  const { component: ToolBash } = loadSfc(
    'packages/agent/src/components/agentCommon/components/messages/tools/ToolBash.vue',
    'agy-tool-bash',
    {
      'vue-i18n': i18nStub,
      '../../../utils/bashOutputPreview.mjs': { buildBashOutputPreview, LARGE_BASH_OUTPUT_CHARS, LARGE_BASH_OUTPUT_LINES },
    },
  )
  const orchestratorCardModule = await import(
    '../packages/agent/src/components/agentCommon/components/messages/tools/orchestratorCard.mjs'
  )
  const subagentCardModule = await import(
    '../packages/agent/src/components/agentCommon/components/messages/tools/subagentCard.mjs'
  )
  const renderModule = await import(
    '../packages/agent/src/components/agentCommon/render.js'
  )
  const fileChangeDiffModule = await import(
    '../packages/agent/src/components/agentCommon/utils/fileChangeDiff.mjs'
  )
  const { component: ToolOrchestrator } = loadSfc(
    'packages/agent/src/components/agentCommon/components/messages/tools/ToolOrchestrator.vue',
    'agy-tool-orchestrator',
    {
      './orchestratorCard.mjs': orchestratorCardModule,
      '../../../render.js': renderModule,
      '../../../composables/useRichMarkdownEnhancer.js': { useRichMarkdownEnhancer: () => ({}) },
    },
  )
  const { component: ToolMessageCard } = loadSfc(
    'packages/agent/src/components/agentCommon/components/messages/ToolMessageCard.vue',
    'agy-tool-card',
    {
      '../DiffModal.vue': { render: () => null },
      '../ToolIcon.vue': { props: ['icon'], render() { return null } },
      '../ToolStatusBadge.vue': { props: ['status'], render() { return null } },
      '../../tools/toolMeta.js': { resolveToolMeta },
      '../../utils/fileChangeDiff.mjs': fileChangeDiffModule,
      '../../utils/helpers.js': { buildDiffLinesEnhanced: () => [] },
      '../../utils/taskPanelState.mjs': { isInlineCollapsibleTaskTool },
      './tools/orchestratorCard.mjs': orchestratorCardModule,
      './tools/subagentCard.mjs': subagentCardModule,
      './tools/todoList.mjs': { formatTaskToolInlineSummary },
      './tools/ToolWrite.vue': { render: () => null },
      './tools/ToolBash.vue': ToolBash,
      './tools/ToolRead.vue': { render: () => null },
      './tools/ToolThinking.vue': { render: () => null },
      './tools/ToolTodo.vue': { render: () => null },
      './tools/ToolUpdatePlan.vue': { render: () => null },
      './tools/ToolWebSearch.vue': { render: () => null },
      './tools/ToolAskQuestion.vue': { render: () => null },
      './tools/ToolOrchestrator.vue': ToolOrchestrator,
      './tools/ToolAgent.vue': { render: () => null },
      './tools/ToolGeneric.vue': ToolGeneric,
    },
  )

  const mcpHtml = await renderComponent(ToolMessageCard, { msg: liveMcp }, { locales })
  assert.match(mcpHtml, /tool-kind-orchestrator/)
  assert.match(mcpHtml, /会话编排 · 新建并派发/)
  assert.match(mcpHtml, /调研-区分无效等待与假死/)
  assert.match(mcpHtml, /开始排查/)
  assert.doesNotMatch(mcpHtml, /bash-panel/)
  assert.doesNotMatch(mcpHtml, /class="bash-cmd"/)

  const cmdHtml = await renderComponent(ToolMessageCard, { msg: liveCmd }, { locales })
  assert.match(cmdHtml, /tool-group-terminal/)
  assert.match(cmdHtml, /tool-name">执行命令</)
  assert.match(cmdHtml, /\$ node --test tests\/antigravity-transform\.test\.cjs/)
  assert.match(cmdHtml, /all tests passed/)

  const cmdHtmlEn = await renderComponent(ToolMessageCard, { msg: liveCmd }, { locales, lang: 'en' })
  assert.match(cmdHtmlEn, /tool-name">Run Command</)

  // 4) Thinking / Steps / MCP / Legacy panel-state activityLabel i18n parity in zh & en + multi-chunk thought streaming
  const thoughtTab = { id: 2, sessionId: 'antigravity-session-thought', cwd: 'D:\\workspace', messages: [], thinking: false }
  let tSeq = 0
  const thoughtStream = createAgentStreamComposable({
    tabs: { value: [thoughtTab] },
    projects: { value: [{ id: 'p1', chats: [thoughtTab] }] },
    scrollBottom() {},
    saveHistory() {},
    nextMsgId: () => ++tSeq,
    isWriteTool: isWriteToolName,
    isEditTool: isEditToolName,
    isBashTool: isBashToolName,
    isReadTool: isReadToolName,
    inferToolFailureFromText: () => false,
    createToolMessage: opts => ({ id: ++tSeq, role: 'tool', status: opts.status || 'running', ...opts }),
    trimMessages() {},
    runtime: { markStreamActivity() {}, markTerminalSeen() {}, markAbortRequested() {}, markTerminalErrorSeen() {}, markDone() {} },
    itemHandlers: ANTIGRAVITY_ITEM_TOOL_HANDLERS,
    getActivityLabel: antigravityActivityLabel,
    saveDelay: 60000,
  })
  const loggedEvents = []
  const thoughtTransformer = createAcpSessionTransformer({
    onEvent: msg => {
      loggedEvents.push(msg)
      thoughtStream.onAgentMessage({ sessionId: thoughtTab.sessionId, msg: { ...msg, _runId: 'run-thought' } })
    },
  })
  thoughtTransformer.write({
    sessionId: 'cli-thought',
    phase: 'live',
    update: { sessionUpdate: 'agent_thought_chunk', messageId: 'step-199', content: { type: 'text', text: 'Paragraph one.\n\n' } },
  })
  thoughtTransformer.write({
    sessionId: 'cli-thought',
    phase: 'live',
    update: { sessionUpdate: 'agent_thought_chunk', messageId: 'step-199', content: { type: 'text', text: 'Paragraph two.' } },
  })
  assert.equal(thoughtTab.messages.length, 1)
  assert.equal(thoughtTab.messages[0].status, 'running')
  assert.equal(thoughtTab.messages[0].text, 'Paragraph one.\n\nParagraph two.')

  // Entering update_steps tool_call settles thinking card immediately to done
  thoughtTransformer.write({
    sessionId: 'cli-thought',
    phase: 'live',
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'steps-1',
      name: 'update_steps',
      status: 'in_progress',
      rawInput: { steps: [{ title: 'Localize titles', status: 'in_progress' }] },
    },
  })
  thoughtStream.dispose()

  const [liveThought, liveSteps] = thoughtTab.messages
  assert.equal(liveThought.status, 'done', 'thinking card transitions from running to done as soon as tool execution starts')
  assert.equal(liveThought.text, 'Paragraph one.\n\nParagraph two.')

  // conversation_log hydration of cumulative events must not double-concatenate
  let logSeq = 0
  const fromConvLog = antigravityEventsToMessages(loggedEvents, { nextMsgId: () => ++logSeq })
  assert.equal(fromConvLog[0].text, 'Paragraph one.\n\nParagraph two.')
  assert.equal(fromConvLog[0].status, 'done')

  const thoughtZh = await renderComponent(ToolMessageCard, { msg: liveThought }, { locales, lang: 'zh' })
  const thoughtEn = await renderComponent(ToolMessageCard, { msg: liveThought }, { locales, lang: 'en' })
  assert.match(thoughtZh, /tool-name">思考过程</)
  assert.match(thoughtEn, /tool-name">Thinking Process</)

  const stepsZh = await renderComponent(ToolMessageCard, { msg: liveSteps }, { locales, lang: 'zh' })
  const stepsEn = await renderComponent(ToolMessageCard, { msg: liveSteps }, { locales, lang: 'en' })
  assert.match(stepsZh, /tool-name">更新步骤</)
  assert.match(stepsEn, /tool-name">Update Steps</)

  const mcpEn = await renderComponent(ToolMessageCard, { msg: liveMcp }, { locales, lang: 'en' })
  assert.match(mcpHtml, /会话编排 · 新建并派发/)
  assert.match(mcpEn, /Orchestrate · New &amp; Dispatch|Orchestrate · New & Dispatch/)

  const genericPluginMsg = {
    role: 'tool',
    toolName: 'mcp_tool',
    rawType: 'mcp_tool_call',
    serverName: 'custom-mcp',
    mcpToolName: 'ping',
    status: 'done',
    expanded: false,
    text: '{}',
  }
  const genericPluginZh = await renderComponent(ToolMessageCard, { msg: genericPluginMsg }, { locales, lang: 'zh' })
  const genericPluginEn = await renderComponent(ToolMessageCard, { msg: genericPluginMsg }, { locales, lang: 'en' })
  assert.match(genericPluginZh, /tool-name">插件</)
  assert.match(genericPluginEn, /tool-name">Plugin</)

  // Legacy persisted panel-state messages carrying old hardcoded English activityLabel upgrade to localized labels,
  // while genuine custom overrides (e.g. WorkBuddy auth failure) remain honored.
  const legacyRanZh = await renderComponent(ToolMessageCard, { msg: { ...liveCmd, activityLabel: 'Ran' } }, { locales, lang: 'zh' })
  const legacyThinkZh = await renderComponent(ToolMessageCard, { msg: { ...liveThought, activityLabel: 'Thinking' } }, { locales, lang: 'zh' })
  const authOverrideZh = await renderComponent(ToolMessageCard, {
    msg: { role: 'tool', toolName: 'error', rawType: 'error', status: 'error', activityLabel: '鉴权失败（API Key 无效）' },
  }, { locales, lang: 'zh' })
  assert.match(legacyRanZh, /tool-name">执行命令</)
  assert.match(legacyThinkZh, /tool-name">思考过程</)
  assert.match(authOverrideZh, /tool-name">鉴权失败（API Key 无效）</)
})

test('relay bridged Claude 5.5: enables Claude Sonnet/Opus 5.5 without suffixes, links Low/Medium/High 3-tick slider in ModelPalette, suppresses relay warning, normalizes legacy suffixes, and blocks carrier gemini-4-carbon writeback', async () => {
  const { buildStatusBarMetricsView, createDefaultAgentMetrics } = await import(
    '../packages/agent/src/components/agentCommon/composables/useAgentMetricsController.js'
  )

  // 1) modelHints: relay 端点不再弹黄色不支持警告；Google 官方直连端点（空地址或 generativelanguage.googleapis.com）保留警告
  assert.deepEqual(claudeModelsInChannelDraft({
    url: 'https://api.mindcraft.com.cn/antigravity',
    model: 'claude-sonnet-5-5',
    otherModels: ['claude-opus-5-5', 'claude-sonnet-5-5-high', 'gemini-4-carbon'],
  }), [])
  assert.deepEqual(claudeModelsInChannelDraft({
    url: 'https://generativelanguage.googleapis.com',
    model: 'claude-sonnet-5-5',
    otherModels: ['claude-opus-5-5'],
  }), ['claude-sonnet-5-5', 'claude-opus-5-5'])
  assert.deepEqual(claudeModelsInChannelDraft({
    url: '',
    model: 'claude-sonnet-5-5',
  }), ['claude-sonnet-5-5'])

  // 2) channelAdapter: 兼容旧配置 claude-sonnet-5-5-high 自动拆出基名 claude-sonnet-5-5 + 档位 high，归并去重多后缀变体
  const legacyRead = readAntigravityChannelProvider({
    name: 'MindCraft Relay',
    url: 'https://api.mindcraft.com.cn/antigravity',
    model: 'claude-sonnet-5-5-high',
    models: ['claude-sonnet-5-5-high', 'claude-sonnet-5-5-low', 'claude-opus-5-5-medium', 'gemini-4-carbon'],
    thoughtLevel: '',
  })
  assert.equal(legacyRead.model, 'claude-sonnet-5-5')
  assert.equal(legacyRead.effort, 'high')
  assert.deepEqual(legacyRead.models, ['claude-sonnet-5-5', 'claude-opus-5-5', 'gemini-4-carbon'])
  assert.equal(legacyRead.otherModels, undefined)

  // 3) acpRuntime & panelProfile: relay 能力下 claude-sonnet-5-5 / claude-opus-5-5 为 disabled:false, unsupported:false，且三档 low/medium/high
  const relayCapabilities = {
    ...runtimeWithAllThoughtLevels(),
    bridgedClaudeModels: [
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', efforts: ['low', 'medium', 'high'] },
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: ['low', 'medium', 'high'] },
    ],
  }
  const relayDefaults = {
    authMode: 'apiKey',
    source: 'provider',
    baseUrl: 'https://api.mindcraft.com.cn/antigravity',
    model: 'gemini-4-carbon',
    modelOptions: ['gemini-4-carbon', 'gemini-4-neon', 'claude-sonnet-5-5', 'claude-opus-5-5'],
  }
  const tab = {
    sessionId: 'antigravity-session-relay',
    model: 'gemini-4-neon',
    _modelExplicit: true,
    effort: 'xhigh',
    _effortExplicit: true,
    _sessionCapabilities: relayCapabilities,
    metrics: createDefaultAgentMetrics(),
  }

  const modelRuntime = antigravityPanelProfile.getModelRuntime({ tab, defaults: relayDefaults })
  const sonnetOpt = modelRuntime.options.find(opt => opt.id === 'claude-sonnet-5-5')
  const opusOpt = modelRuntime.options.find(opt => opt.id === 'claude-opus-5-5')
  assert.equal(sonnetOpt.name, 'Claude Sonnet 5.5')
  assert.equal(sonnetOpt.disabled, false)
  assert.equal(sonnetOpt.unsupported, false)
  assert.equal(opusOpt.name, 'Claude Opus 5.5')
  assert.equal(opusOpt.disabled, false)
  assert.equal(opusOpt.unsupported, false)

  // ModelPalette 每个模型条目的 per-model efforts 联动：neon 四档，claude-sonnet-5-5 与 claude-opus-5-5 均为 low/medium/high 三档
  for (const claudeId of ['claude-sonnet-5-5', 'claude-opus-5-5']) {
    const previewTab = { ...tab, model: claudeId, _modelExplicit: true }
    const effortRuntime = antigravityPanelProfile.getEffortRuntime({ tab: previewTab, defaults: relayDefaults })
    assert.deepEqual(effortRuntime.options.map(opt => opt.id), ['low', 'medium', 'high'])
  }

  // 真实渲染 ModelPalette 组件验证三档滑块（低 · 中 · 高）及 xhigh -> high 夹紧
  const { loadLocales, loadSfc, renderComponent } = await import('./helpers/sfc-ssr.mjs')
  const locales = loadLocales()
  const modelDisplayModule = await import('../packages/agent/src/components/agentCommon/utils/modelDisplay.mjs')
  const { component: ModelPalette } = loadSfc(
    'packages/agent/src/components/agentCommon/components/ModelPalette.vue',
    'agy-relay-model-palette',
    { '../utils/modelDisplay.mjs': modelDisplayModule },
  )
  const paletteModels = modelRuntime.options.map((opt) => {
    const preview = { ...tab, model: opt.id, _modelExplicit: true }
    const effs = antigravityPanelProfile.getEffortRuntime({ tab: preview, defaults: relayDefaults }).options.map(e => ({
      id: e.id,
      name: e.name,
      labelKey: effortLabelKey(e.id, ''),
    }))
    return { ...opt, efforts: effs }
  })
  const paletteHtml = await renderComponent(ModelPalette, {
    visible: true,
    models: paletteModels,
    currentModel: 'claude-sonnet-5-5',
    efforts: paletteModels.find(m => m.id === 'claude-sonnet-5-5').efforts,
    currentEffort: 'xhigh',
  }, { locales, lang: 'zh' })
  assert.match(paletteHtml, /Claude Sonnet 5\.5/)
  assert.match(paletteHtml, /Claude Opus 5\.5/)
  assert.doesNotMatch(paletteHtml, /当前会话不可切换/)
  assert.match(paletteHtml, /data-effort-id="low"[\s\S]*data-effort-id="medium"[\s\S]*data-effort-id="high"/)
  assert.doesNotMatch(paletteHtml, /data-effort-id="xhigh"/)
  assert.match(paletteHtml, /data-testid="model-palette-effort-value"[^>]*>高</, 'xhigh automatically clamps to 高 (high) on 3-tick slider')

  // 4) 防载体名回写污染：切换或运行 claude-sonnet-5-5 时，即便底层 ACP 回报 currentValue = 'gemini-4-carbon'，
  //    tab.model 与 StatusBarMetrics 始终保持 claude-sonnet-5-5！
  tab.model = 'claude-sonnet-5-5'
  const rpcCalls = []
  await antigravityPanelProfile.onModelChange({
    tab,
    model: 'claude-sonnet-5-5',
    invoke: async (name, payload) => {
      rpcCalls.push({ name, payload })
      return {
        ok: true,
        configOptions: [
          { id: 'model', currentValue: 'gemini-4-carbon', options: relayCapabilities.configOptions[0].options },
          { id: 'thought_level', currentValue: 'high', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
        ],
      }
    },
  })
  assert.equal(rpcCalls[0].payload.value, 'claude-sonnet-5-5')
  assert.equal(tab.model, 'claude-sonnet-5-5', 'setConfigOption response with carrier gemini-4-carbon must not pollute tab.model')
  assert.equal(tab.effort, 'high', 'xhigh on tab clamped to high when switching to claude-sonnet-5-5')

  // 模拟流式期间收到 raw config_options_update（currentValue = gemini-4-carbon）
  applyAcpRuntimeCapabilities(tab, {
    ...tab._sessionCapabilities,
    configOptions: [
      { id: 'model', currentValue: 'gemini-4-carbon', options: relayCapabilities.configOptions[0].options },
      { id: 'thought_level', currentValue: 'medium', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
    ],
  })
  assert.equal(tab.model, 'claude-sonnet-5-5', 'unsolicited config_options update with carrier gemini-4-carbon must not overwrite tab.model')
  const statusView = buildStatusBarMetricsView(tab, { model: tab.model || tab.metrics?.model || '' })
  assert.equal(statusView.model, 'claude-sonnet-5-5')

  // 用户主动切回原生 gemini-4-carbon 时，tab.model 正常更新为 gemini-4-carbon
  tab.model = 'gemini-4-carbon'
  await antigravityPanelProfile.onModelChange({
    tab,
    model: 'gemini-4-carbon',
    invoke: async () => ({
      ok: true,
      configOptions: [
        { id: 'model', currentValue: 'gemini-4-carbon', options: relayCapabilities.configOptions[0].options },
        { id: 'thought_level', currentValue: 'medium', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
      ],
    }),
  })
  assert.equal(tab.model, 'gemini-4-carbon')

  // 5) codingplan_v1 统一网关在渲染端同样识别为 relay：不弹不支持黄条，且开放 Claude Sonnet/Opus 5.5 三档桥接
  const { antigravityEndpointKind } = await import('../packages/agent/src/components/antigravity/utils/modelHints.mjs')
  assert.equal(antigravityEndpointKind('https://api.mindcraft.com.cn/codingplan_v1'), 'relay')
  assert.equal(antigravityEndpointKind('https://api.mindcraft.com.cn/codingplan_v1/'), 'relay')
  assert.equal(antigravityEndpointKind('https://api.mindcraft.com.cn/codingplan_v1/v1'), 'relay')
  assert.deepEqual(claudeModelsInChannelDraft({
    url: 'https://api.mindcraft.com.cn/codingplan_v1',
    model: 'claude-sonnet-5-5',
    otherModels: ['claude-opus-5-5', 'gemini-4-carbon'],
  }), [])
  const codingPlanDefaults = {
    authMode: 'apiKey',
    source: 'provider',
    baseUrl: 'https://api.mindcraft.com.cn/codingplan_v1',
    model: 'claude-sonnet-5-5',
    modelOptions: ['claude-sonnet-5-5', 'claude-opus-5-5', 'gemini-4-carbon'],
  }
  const codingPlanTab = {
    sessionId: 'antigravity-session-codingplan',
    model: 'claude-sonnet-5-5',
    _modelExplicit: true,
    _sessionCapabilities: runtimeWithAllThoughtLevels(),
  }
  const codingPlanRuntime = antigravityPanelProfile.getModelRuntime({ tab: codingPlanTab, defaults: codingPlanDefaults })
  assert.equal(codingPlanRuntime.options.find(opt => opt.id === 'claude-sonnet-5-5')?.disabled, false)
  assert.equal(codingPlanRuntime.options.find(opt => opt.id === 'claude-opus-5-5')?.unsupported, false)
  assert.deepEqual(
    antigravityPanelProfile.getEffortRuntime({ tab: codingPlanTab, defaults: codingPlanDefaults }).options.map(opt => opt.id),
    ['low', 'medium', 'high'],
  )
})

test('Antigravity preserves user model order when default model is not index 0 across adapter, storage, and new-session runtime', () => {
  // 1) 渠道保存/重读与存储形状往返：默认模型在第 2 位（gemini-4-neon），列表顺序纹丝不动
  const written = writeAntigravityChannelProvider({
    name: 'Ordered AGY',
    url: 'https://api.mindcraft.com.cn/antigravity',
    key: 'sk-test',
    model: 'gemini-4-neon',
    models: ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash'],
    effort: 'high',
    runMode: 'auto',
    noProxy: true,
    settingsConfig: { gateway: { wireProtocol: 'genai' } },
  }, { provider: null })
  assert.equal(written.model, 'gemini-4-neon')
  assert.deepEqual(written.models, ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash'])
  assert.deepEqual(written.settingsConfig.gateway.models, written.models)

  const reopened = readAntigravityChannelProvider(written)
  assert.equal(reopened.model, 'gemini-4-neon')
  assert.deepEqual(reopened.models, ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash'])

  const { normalizeAntigravityProviderStorageShape } = require('../packages/agent/electron/db/providerStorage/antigravityShape')
  const shaped = normalizeAntigravityProviderStorageShape({ provider: { ...written, id: 'p-ordered', hasApiKey: true } })
  assert.equal(shaped.config.model, 'gemini-4-neon')
  assert.deepEqual(shaped.config.models, ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash'])

  // 2) 新会话（未显式选择模型）时：默认选中第 2 位标星模型 gemini-4-neon，且 ModelPalette 列表顺序保持用户排序
  const capabilities = runtimeWithAllThoughtLevels()
  const defaults = {
    authMode: 'apiKey',
    source: 'provider',
    hasApiKey: true,
    baseUrl: 'https://api.mindcraft.com.cn/antigravity',
    model: 'gemini-4-neon',
    modelOptions: ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash'],
  }
  const freshTab = { sessionId: 'antigravity-session-fresh', model: '', _modelExplicit: false, _sessionCapabilities: capabilities }
  const modelRuntime = antigravityPanelProfile.getModelRuntime({ tab: freshTab, defaults })
  assert.deepEqual(
    modelRuntime.options.map(opt => opt.id),
    ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash'],
  )
  assert.equal(modelRuntime.currentValue, 'gemini-4-neon', 'new session must default to starred defaultModel, not models[0]')

  // 思考强度也跟随标星默认模型 gemini-4-neon（包含 xhigh，而 gemini-4-carbon 没有 xhigh）
  const effortRuntime = antigravityPanelProfile.getEffortRuntime({ tab: freshTab, defaults })
  assert.deepEqual(effortRuntime.options.map(opt => opt.id), ['low', 'medium', 'high', 'xhigh'])
})

test('Antigravity and WorkBuddy preserve session fileSize across scan, GET_SESSION, AGENT_DONE, and panel-state persistence', async () => {
  const { ref } = await import('vue')
  const { useAntigravityHistory } = await import('../packages/agent/src/components/antigravity/composables/useAntigravityHistory.js')
  const { useCodebuddyHistory } = await import('../packages/agent/src/components/codeBuddy/composables/useCodebuddyHistory.js')

  const prevWindow = globalThis.window
  let savedAgyState = null
  let savedWbState = null
  globalThis.window = {
    electronAPI: {
      antigravitySaveCodePanelState: async (payload) => { savedAgyState = JSON.parse(JSON.stringify(payload)); return { ok: true } },
      antigravitySaveCodePanelStateSync: (payload) => { savedAgyState = JSON.parse(JSON.stringify(payload)); return { ok: true } },
      antigravityLoadCodePanelState: async () => savedAgyState,
      codebuddySaveCodePanelState: async (payload) => { savedWbState = JSON.parse(JSON.stringify(payload)); return { ok: true } },
      codebuddySaveCodePanelStateSync: (payload) => { savedWbState = JSON.parse(JSON.stringify(payload)); return { ok: true } },
      codebuddyLoadCodePanelState: async () => savedWbState,
    },
  }

  try {
    // 1) Antigravity 面板状态保存与冷启动恢复保留 fileSize（如 3.6 MB = 3774874 bytes）
    const agySize = 3774874
    const agyProjects = ref([{
      id: 'proj-1',
      name: 'mindcraft-agent',
      cwd: 'D:/workspace/mindcraft-agent',
      cwdLocked: true,
      chats: [{
        id: 'chat-agy-1',
        name: '排查容量丢失',
        sessionId: 'antigravity-session-1',
        cliSessionId: '11111111-1111-4111-8111-111111111111',
        filePath: 'C:/Users/test/.gemini/antigravity-cli/brain/11111111/transcript_full.jsonl',
        fileSize: agySize,
        updatedAt: 1798000000000,
        messages: [],
      }],
    }])
    let agyProjCounter = 1
    let agyChatCounter = 1
    let agyMsgId = 0
    const agyHistory = useAntigravityHistory({
      projects: agyProjects,
      setProjects: (next) => { agyProjects.value = next },
      getProjectCounter: () => agyProjCounter,
      setProjectCounter: (v) => { agyProjCounter = v },
      getChatCounter: () => agyChatCounter,
      setChatCounter: (v) => { agyChatCounter = v },
      getMsgId: () => agyMsgId,
      setMsgId: (v) => { agyMsgId = v },
      makeRestoredChat: (c, messages) => ({ ...c, messages, fileSize: c.fileSize ?? null }),
      filterMessage: (msgs) => msgs,
    })
    await agyHistory.saveHistory({ immediate: true, force: true })
    assert.equal(savedAgyState?.projects?.[0]?.chats?.[0]?.fileSize, agySize, 'Antigravity buildPanelState 必须落盘 fileSize')

    agyProjects.value = []
    const agyLoaded = await agyHistory.loadHistory()
    assert.equal(agyLoaded, true)
    assert.equal(agyProjects.value[0]?.chats?.[0]?.fileSize, agySize, 'Antigravity 冷启动恢复必须还原 fileSize')

    // 2) WorkBuddy 面板状态保存与冷启动恢复同样保留 fileSize
    const wbSize = 524288
    const wbProjects = ref([{
      id: 'proj-1',
      name: 'mindcraft-agent',
      cwd: 'D:/workspace/mindcraft-agent',
      cwdLocked: true,
      chats: [{
        id: 'chat-wb-1',
        name: 'WorkBuddy 会话容量',
        sessionId: 'codebuddy-session-1',
        cliSessionId: 'wb-cli-1',
        filePath: 'C:/Users/test/.codebuddy/projects/p/wb-cli-1.jsonl',
        fileSize: wbSize,
        updatedAt: 1798000000000,
        messages: [],
      }],
    }])
    let wbProjCounter = 1
    let wbChatCounter = 1
    let wbMsgId = 0
    const wbHistory = useCodebuddyHistory({
      projects: wbProjects,
      setProjects: (next) => { wbProjects.value = next },
      getProjectCounter: () => wbProjCounter,
      setProjectCounter: (v) => { wbProjCounter = v },
      getChatCounter: () => wbChatCounter,
      setChatCounter: (v) => { wbChatCounter = v },
      getMsgId: () => wbMsgId,
      setMsgId: (v) => { wbMsgId = v },
      makeRestoredChat: (c, messages) => ({ ...c, messages, fileSize: c.fileSize ?? null }),
      filterMessage: (msgs) => msgs,
    })
    await wbHistory.saveHistory({ immediate: true, force: true })
    assert.equal(savedWbState?.projects?.[0]?.chats?.[0]?.fileSize, wbSize, 'WorkBuddy buildPanelState 必须落盘 fileSize')

    wbProjects.value = []
    const wbLoaded = await wbHistory.loadHistory()
    assert.equal(wbLoaded, true)
    assert.equal(wbProjects.value[0]?.chats?.[0]?.fileSize, wbSize, 'WorkBuddy 冷启动恢复必须还原 fileSize')
  } finally {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
  }

  // 3) CliAgentPanelShell 全链路兼容 summary.size ?? summary.fileSize、GET_SESSION 与 AGENT_DONE 容量回填
  const shell = fs.readFileSync('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', 'utf8')
  assert.match(shell, /Number\(summary\.size \?\? summary\.fileSize\) \|\| 0/)
  assert.match(shell, /cached\.fileSize = nextSize > 0 \? nextSize : \(cached\.fileSize \|\| null\)/)
  assert.match(shell, /Number\(result\.fileSize \?\? result\.size \?\? result\.meta\?\.fileSize \?\? result\.meta\?\.bytesScanned\) \|\| 0/)
  assert.match(shell, /Number\(payload\?\.fileSize \?\? payload\?\.size\) \|\| 0/)

  // 4) Home.vue 与 HistorySidebar.vue 模板/脚本完整编译无误
  for (const filename of [
    'src/views/Home.vue',
    'packages/agent/src/components/agentCommon/components/HistorySidebar.vue',
  ]) {
    const source = fs.readFileSync(filename, 'utf8')
    const { descriptor, errors } = parse(source, { filename })
    assert.deepEqual(errors, [], filename)
    const script = compileScript(descriptor, { id: `check-${path.basename(filename)}` })
    const template = compileTemplate({
      source: descriptor.template.content,
      filename,
      id: `check-${path.basename(filename)}`,
      compilerOptions: { bindingMetadata: script.bindings },
    })
    assert.deepEqual(template.errors, [], filename)
  }
})
