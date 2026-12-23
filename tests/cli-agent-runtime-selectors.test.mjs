import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import { createAgentStreamComposable } from '../packages/agent/src/components/agentCommon/composables/createAgentStreamComposable.mjs'
import {
  applyCliAgentDefaultSelections,
  resolveOfferedModels,
  runModeQueryValue,
} from '../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs'
import { antigravityPanelProfile } from '../packages/agent/src/components/antigravity/panelProfile.mjs'
import { codeBuddyPanelProfile } from '../packages/agent/src/components/codeBuddy/panelProfile.mjs'
import { countVisibleUserMessages, isVisibleUserMessage } from '../packages/agent/src/components/agentCommon/utils/visibleUserMessages.mjs'
import { shouldQueueRejectedInput } from '../packages/agent/src/components/agentCommon/utils/queuedInputFlush.mjs'

const SHELL = 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'

function extract(source, name) {
  const asyncStart = source.indexOf(`async function ${name}(`)
  const start = asyncStart >= 0 ? asyncStart : source.indexOf(`function ${name}(`)
  const end = source.indexOf('\n}', start)
  assert.ok(start >= 0 && end > start, name)
  return source.slice(start, end + 2)
}

test('shared runtime selector hooks are optional and static providers keep their declared modes', () => {
  const source = fs.readFileSync(SHELL, 'utf8')
  assert.match(source, /if \(!profile\.getRunModeRuntime\) return profile\.runModes/)
  assert.match(source, /profile\.getModelRuntime\?\./)
  assert.match(source, /applyCliAgentDefaultSelections/)
  assert.match(source, /if \(data\.model && !profile\.getModelRuntime && !tab\._modelExplicit\) tab\.model = data\.model/)
  assert.match(source, /resolveEffortOptions/)
})

test('session-model defaults follow only idle fields without an explicit user selection', () => {
  const defaults = { model: 'model-default', thoughtLevel: 'high' }
  const chat = { model: 'model-old', effort: 'low', metrics: { model: 'model-old' } }
  assert.equal(applyCliAgentDefaultSelections(chat, defaults, { sessionModel: true, locked: false }), true)
  assert.equal(chat.model, 'model-default')
  assert.equal(chat.effort, 'high')
  assert.equal(chat.metrics.model, 'model-default')

  const explicit = { model: 'model-custom', effort: 'low', _modelExplicit: true }
  applyCliAgentDefaultSelections(explicit, defaults, { sessionModel: true, locked: false })
  assert.equal(explicit.model, 'model-custom', 'explicit model remains owned by the session')
  assert.equal(explicit.effort, 'high', 'effort follows independently when it was not explicitly selected')

  const explicitEffort = { model: 'model-old', effort: 'medium', _effortExplicit: true }
  applyCliAgentDefaultSelections(explicitEffort, defaults, { sessionModel: true, locked: false })
  assert.equal(explicitEffort.model, 'model-default')
  assert.equal(explicitEffort.effort, 'medium')

  const running = { model: 'model-old', effort: 'low' }
  assert.equal(applyCliAgentDefaultSelections(running, defaults, { sessionModel: true, locked: true }), false)
  assert.deepEqual(running, { model: 'model-old', effort: 'low' })
})

test('session-model CLIs never consult the offered list: the model picked for a conversation is the session\'s own', () => {
  // Antigravity 路径不随这次的规则变化：显式选过的型号，即使配置的清单里已经没有它，也不在这里被改写
  //（清单的过滤在主进程的会话能力里做，见 migration-plan 附录 J）。
  const defaults = { model: 'model-default', modelOptions: ['model-default'], thoughtLevel: 'high' }
  const picked = { model: 'model-pinned', effort: 'low', _modelExplicit: true }
  for (const clearModelWhenEmpty of [false, true]) {
    applyCliAgentDefaultSelections(picked, defaults, { sessionModel: true, locked: false, clearModelWhenEmpty })
    assert.equal(picked.model, 'model-pinned')
    assert.equal(picked._modelExplicit, true)
    assert.equal(picked.effort, 'high', 'the effort still follows on its own')
  }

  // 没选过的会话只在有默认型号时跟随；默认型号为空时，即使调用方允许清空也不清（原行为）。
  const unpicked = { model: 'model-old' }
  applyCliAgentDefaultSelections(unpicked, { model: '' }, { sessionModel: true, locked: false, clearModelWhenEmpty: true })
  assert.equal(unpicked.model, 'model-old')
})

// ── 没有按会话设型号接口的 CLI（WorkBuddy）：型号随每次启动 CLI 用 --model 下发 ──
// 共用壳的两个调用形态：设置变更后对每个空闲会话的批量对齐（允许清空），以及每次发送前（含排队消息发出前）。
const ON_SETTINGS_CHANGE = { sessionModel: false, locked: false, clearModelWhenEmpty: true }
const BEFORE_SEND = { sessionModel: false, locked: false }
const CHANNEL_A = { model: 'glm-5.4', modelOptions: ['glm-5.4', 'glm-4.6', 'glm-4.5-air'], effort: '' }
const CHANNEL_WITHOUT_IT = { model: 'kimi-k3', modelOptions: ['kimi-k3'], effort: '' }

test('a CLI without a per-session model API: an unpicked conversation follows the provider default; an explicit effort remains user-owned', () => {
  const chat = { model: 'model-old', effort: 'low', metrics: { model: 'model-old' } }
  assert.equal(applyCliAgentDefaultSelections(chat, { model: 'model-new', effort: 'xhigh' }, BEFORE_SEND), true)
  assert.equal(chat.model, 'model-new')
  assert.equal(chat.metrics.model, 'model-new')
  assert.equal(chat.effort, 'xhigh', 'switching the active WorkBuddy channel must replace inherited effort')
  assert.equal(chat._modelExplicit, undefined, 'a conversation that never picked gets no flag')

  const explicit = { model: 'model-old', effort: 'low', _effortExplicit: true }
  applyCliAgentDefaultSelections(explicit, { model: 'model-new', effort: 'max' }, BEFORE_SEND)
  assert.equal(explicit.effort, 'low', 'an explicit session effort remains user-owned')
})

test('resolveOfferedModels: the default model, the channel\'s other models and the reported list, as ids or { id }', () => {
  assert.deepEqual(
    [...resolveOfferedModels({ model: ' glm-5.4 ', models: ['glm-4.6', { id: 'glm-4.5-air' }, { id: ' ' }, null], modelOptions: ['glm-5.4', 7, { name: 'no id' }] })],
    ['glm-5.4', 'glm-4.6', 'glm-4.5-air', '7'],
  )
  assert.deepEqual([...resolveOfferedModels({})], [])
  assert.deepEqual([...resolveOfferedModels({ model: '', models: 'oops', modelOptions: {} })], [])
})

test('WorkBuddy: a model picked in the composer is kept — and so sent — while the configuration still offers it', () => {
  // 新会话没选过：从渠道默认型号开始。
  const fresh = { model: null }
  applyCliAgentDefaultSelections(fresh, CHANNEL_A, BEFORE_SEND)
  assert.equal(fresh.model, 'glm-5.4')

  // 发送前把型号切到 glm-4.6：发送前的那次对齐不动它（请求带的就是它）。
  const picked = { model: 'glm-4.6', _modelExplicit: true, metrics: { model: 'glm-5.4' } }
  applyCliAgentDefaultSelections(picked, CHANNEL_A, BEFORE_SEND)
  assert.equal(picked.model, 'glm-4.6')
  assert.equal(picked._modelExplicit, true)
  assert.equal(picked.metrics.model, 'glm-5.4', 'what an earlier turn used is that turn\'s own fact')

  // 同一条渠道改了默认型号、或者设置页每次保存都会走的批量对齐：glm-4.6 仍在清单里，保留。
  applyCliAgentDefaultSelections(picked, { ...CHANNEL_A, model: 'glm-4.5-air' }, ON_SETTINGS_CHANGE)
  assert.equal(picked.model, 'glm-4.6')
  assert.equal(picked._modelExplicit, true)

  // 换到另一条也提供 glm-4.6 的渠道（它的默认型号是别的）：保留。
  const channelB = { model: 'glm-4.7', modelOptions: [{ id: 'glm-4.7' }, { id: 'glm-4.6' }], effort: '' }
  applyCliAgentDefaultSelections(picked, channelB, ON_SETTINGS_CHANGE)
  assert.equal(picked.model, 'glm-4.6')
  assert.equal(picked._modelExplicit, true)

  // 新渠道没有默认型号、只把 glm-4.6 列在其他型号里：同样保留。
  applyCliAgentDefaultSelections(picked, { model: '', modelOptions: ['glm-4.6'] }, ON_SETTINGS_CHANGE)
  assert.equal(picked.model, 'glm-4.6')
  assert.equal(picked._modelExplicit, true)
})

test('WorkBuddy: a channel (or account list) that no longer offers the picked model sends the conversation back to its default and forgets the pick', () => {
  const picked = { model: 'glm-4.6', _modelExplicit: true, metrics: { model: 'glm-4.6' } }
  applyCliAgentDefaultSelections(picked, CHANNEL_WITHOUT_IT, ON_SETTINGS_CHANGE)
  assert.equal(picked.model, 'kimi-k3')
  assert.equal(picked._modelExplicit, false)
  assert.equal(picked.metrics.model, 'kimi-k3')

  // 之后这条会话和没选过的会话一样，跟着默认型号走。
  applyCliAgentDefaultSelections(picked, { ...CHANNEL_WITHOUT_IT, model: 'kimi-k4' }, BEFORE_SEND)
  assert.equal(picked.model, 'kimi-k4')

  // 同一条渠道的清单里把它去掉了（只改清单、没换渠道）：一样回默认。
  const removed = { model: 'glm-4.6', _modelExplicit: true }
  applyCliAgentDefaultSelections(removed, { model: 'glm-5.4', modelOptions: ['glm-5.4', 'glm-4.5-air'] }, ON_SETTINGS_CHANGE)
  assert.equal(removed.model, 'glm-5.4')
  assert.equal(removed._modelExplicit, false)

  // 账号登录模式同理：清单就是当时账号模式公开配置里的那一个型号。
  const account = { authMode: 'account', source: 'account', model: 'hy4std', modelOptions: ['hy4std'] }
  const notListed = { model: 'glm-4.6', _modelExplicit: true }
  applyCliAgentDefaultSelections(notListed, account, ON_SETTINGS_CHANGE)
  assert.equal(notListed.model, 'hy4std')
  assert.equal(notListed._modelExplicit, false)
  const listed = { model: 'hy4std', _modelExplicit: true }
  applyCliAgentDefaultSelections(listed, account, ON_SETTINGS_CHANGE)
  assert.equal(listed.model, 'hy4std')
  assert.equal(listed._modelExplicit, true)

  // 删光了渠道（没有型号清单）：回到“没有型号”，标记一并清掉。
  const noChannel = { model: 'glm-4.6', _modelExplicit: true }
  applyCliAgentDefaultSelections(noChannel, { model: '', modelOptions: [], hasApiKey: false }, ON_SETTINGS_CHANGE)
  assert.equal(noChannel.model, null)
  assert.equal(noChannel._modelExplicit, false)
})

test('WorkBuddy: a running conversation is left alone until it sends, and the queued send then follows the same rules', () => {
  // 运行中：设置变更的批量对齐跳过它（ui-contract §3.2：会话运行中不重置显式模型选择）。
  const dropped = { model: 'glm-4.6', _modelExplicit: true }
  assert.equal(applyCliAgentDefaultSelections(dropped, CHANNEL_WITHOUT_IT, { ...ON_SETTINGS_CHANGE, locked: true }), false)
  assert.equal(dropped.model, 'glm-4.6')
  assert.equal(dropped._modelExplicit, true)
  // 本轮结束、排队的那条消息发出之前：新渠道不提供 glm-4.6 → 这一轮起用新渠道的默认型号。
  applyCliAgentDefaultSelections(dropped, CHANNEL_WITHOUT_IT, BEFORE_SEND)
  assert.equal(dropped.model, 'kimi-k3')
  assert.equal(dropped._modelExplicit, false)

  const kept = { model: 'glm-4.6', _modelExplicit: true }
  applyCliAgentDefaultSelections(kept, { model: 'glm-4.7', modelOptions: ['glm-4.7', 'glm-4.6'] }, { ...ON_SETTINGS_CHANGE, locked: true })
  applyCliAgentDefaultSelections(kept, { model: 'glm-4.7', modelOptions: ['glm-4.7', 'glm-4.6'] }, BEFORE_SEND)
  assert.equal(kept.model, 'glm-4.6', 'the new channel still offers it: the queued turn keeps using it')
  assert.equal(kept._modelExplicit, true)
})

test('WorkBuddy: before a send, a configuration that cannot be read does not cost the pick; a channel known to offer others does', () => {
  // 配置读取失败时面板手里的配置是空对象：不知道现在提供哪些型号，不动用户选的型号（下拉仍显示它，请求也用它）。
  const unreadable = { model: 'glm-4.6', _modelExplicit: true }
  applyCliAgentDefaultSelections(unreadable, {}, BEFORE_SEND)
  assert.equal(unreadable.model, 'glm-4.6')
  assert.equal(unreadable._modelExplicit, true)

  // 没有默认型号、但列了别的型号的渠道：选的型号不在其中 → 回到默认（空 = 交给 CLI 自己选），即使这次不允许清空。
  const noDefault = { model: 'glm-4.6', _modelExplicit: true }
  applyCliAgentDefaultSelections(noDefault, { model: '', modelOptions: ['glm-4.7'] }, BEFORE_SEND)
  assert.equal(noDefault.model, null)
  assert.equal(noDefault._modelExplicit, false)
})

test('shared shell: a new conversation starts from the channel default and carries no pick', () => {
  const source = fs.readFileSync(SHELL, 'utf8')
  const createNewChat = new Function(
    'nextChatId', 't', 'profile', 'activeProject', 'defaultModel', 'providerDefaults', 'history',
    `${extract(source, 'createNewChat')}\nreturn createNewChat`,
  )
  const create = (defaultModel) => createNewChat(
    () => 'chat-1', key => key, codeBuddyPanelProfile, { value: { cwd: 'D:/work' } },
    { value: defaultModel }, { value: CHANNEL_A }, codeBuddyPanelProfile.history,
  )()
  const chat = create('glm-5.4')
  assert.equal(chat.model, 'glm-5.4')
  assert.equal(chat._modelExplicit, undefined)
  assert.equal(create('').model, null)
})

/**
 * 取出共用壳的 modelForTab 与 sendMessage，在最小的替身上执行：真实 profile（WorkBuddy）、真实的
 * 会话运行态与默认值对齐函数，主进程的 AGENT_QUERY 换成记录器。
 */
function shellSendHarness({ defaults }) {
  const source = fs.readFileSync(SHELL, 'utf8')
  const calls = []
  const tab = {
    id: 'chat-1', sessionId: 'codebuddy-session-chat-1', runMode: 'readonly', messages: [], metrics: null,
    model: defaults.model, cliSessionId: '',
  }
  const project = { id: 'proj-1', cwd: 'D:/work', cwdLocked: true, chats: [tab] }
  const noop = () => {}
  let id = 0
  const pendingImages = { value: [] }
  const deps = {
    isComposing: { value: false },
    activeTab: { value: tab },
    activeChatId: { value: tab.id },
    inputEl: { value: null },
    inputText: { value: '只回复 OK' },
    pendingImages,
    getPendingImagesForScope: () => pendingImages.value,
    clearPendingImagesForScope: () => { pendingImages.value = [] },
    voiceDictation: { isListening: { value: false }, flushBeforeSend: noop },
    providerDefaults: { value: { ...defaults } },
    sessionDraft: { clearTimer: noop, clearDraftForChat: noop },
    projects: { value: [project] },
    activeProject: { value: project },
    profile: codeBuddyPanelProfile,
    runtime: codeBuddyPanelProfile.runtime,
    ElMessage: { info: noop, warning: noop },
    t: key => key,
    applyCliAgentDefaultSelections,
    buildUserContentBlocks: text => (text ? [{ type: 'text', text }] : []),
    imageDataUrlToBase64: () => '',
    nextMsgId: () => ++id,
    isVisibleUserMessage,
    trimMessages: noop,
    countVisibleUserMessages,
    touchChatUpdatedAt: noop,
    sortChatsByRecency: noop,
    nextTick: callback => callback && callback(),
    textareaAutosize: { resizeNow: noop },
    pushToHistory: noop,
    saveHistory: noop,
    smartScrollBottom: noop,
    safeIpcPayload: payload => JSON.parse(JSON.stringify(payload)),
    runModeQueryValue,
    shouldQueueRejectedInput,
    buildNewTurnMetrics: () => ({}),
    prepareTaskStateForUserTurn: noop,
    stopMetricsTimer: noop,
    startMetricsTimer: noop,
    syncActiveMetricsFromTab: noop,
    showSendConfigurationHint: { value: false },
    history: codeBuddyPanelProfile.history,
    invoke: async (name, payload) => { calls.push({ name, payload }); return { accepted: true } },
  }
  const defaultModel = { value: String(defaults.model || '') }
  deps.modelForTab = new Function(
    'profile', 'panelCapabilities', 'defaultModel',
    `${extract(source, 'modelForTab')}\nreturn modelForTab`,
  )(codeBuddyPanelProfile, { value: null }, defaultModel)
  const sendMessage = new Function(...Object.keys(deps), `${extract(source, 'sendMessage')}\nreturn sendMessage`)(...Object.values(deps))
  const text = () => {
    deps.inputText.value = '只回复 OK'
    return sendMessage()
  }
  return { tab, calls, providerDefaults: deps.providerDefaults, defaultModel, sendMessage, text }
}

test('shared shell send path: the request carries the model picked in the composer — first turn, resumed turn, queued turn', async () => {
  const state = shellSendHarness({ defaults: CHANNEL_A })
  const { tab, calls, providerDefaults, defaultModel } = state
  const lastQuery = () => calls.filter(call => call.name === 'agentQuery').at(-1)?.payload

  // 没选过：请求带渠道默认型号。
  await state.text()
  codeBuddyPanelProfile.runtime.markIdle(tab)
  assert.equal(lastQuery().model, 'glm-5.4')
  assert.equal(lastQuery().cliSessionId, '')

  // 输入框里切到 glm-4.6（setModel 的结果）后发送：请求带 glm-4.6。
  Object.assign(tab, { model: 'glm-4.6', _modelExplicit: true })
  await state.text()
  codeBuddyPanelProfile.runtime.markIdle(tab)
  assert.equal(lastQuery().model, 'glm-4.6')
  // 旧代码在发送前把会话型号对齐回渠道默认：正是“选了不生效”的原因。
  assert.equal(tab.model, 'glm-4.6')

  // 续聊的那一轮（已绑定 CLI 会话）：型号照样随请求下发，由主进程交给 -r 那一次启动的 --model。
  tab.cliSessionId = 'cli-session-1'
  Object.assign(tab, { model: 'glm-4.5-air', _modelExplicit: true })
  await state.text()
  codeBuddyPanelProfile.runtime.markIdle(tab)
  assert.equal(lastQuery().model, 'glm-4.5-air')
  assert.equal(lastQuery().cliSessionId, 'cli-session-1')

  // 运行中排队的那一路：本轮还在跑时把型号切到 glm-4.6 并发送 → 先排队，不发请求；
  // 本轮结束后发出排队的那条 → 请求带 glm-4.6。
  codeBuddyPanelProfile.runtime.markTurnStarting(tab)
  Object.assign(tab, { model: 'glm-4.6', _modelExplicit: true })
  const before = calls.length
  await state.sendMessage('只回复 OK')
  assert.equal(calls.length, before, 'queued while the turn is running: no request')
  assert.equal(tab._queuedInput, '只回复 OK')
  codeBuddyPanelProfile.runtime.markIdle(tab)
  await state.sendMessage(tab._queuedInput, tab)
  assert.equal(lastQuery().model, 'glm-4.6')

  // 排队期间换了渠道（运行中的会话不被批量对齐碰到），新渠道不提供 glm-4.6：
  // 排队的那一轮用新渠道的默认型号，“显式选过”的标记清掉。
  codeBuddyPanelProfile.runtime.markIdle(tab)
  codeBuddyPanelProfile.runtime.markTurnStarting(tab)
  await state.sendMessage('只回复 OK')
  providerDefaults.value = { ...CHANNEL_WITHOUT_IT }
  defaultModel.value = CHANNEL_WITHOUT_IT.model
  codeBuddyPanelProfile.runtime.markIdle(tab)
  await state.sendMessage(tab._queuedInput, tab)
  assert.equal(lastQuery().model, 'kimi-k3')
  assert.equal(tab.model, 'kimi-k3')
  assert.equal(tab._modelExplicit, false)
})

test('shared shell: the model a running turn reports is recorded on that turn and does not overwrite the model picked for the conversation', () => {
  const source = fs.readFileSync(SHELL, 'utf8')
  const metricsUpdate = (profile, tab) => {
    const shown = []
    const onMetricsUpdate = new Function(
      'projects', 'applyMetricsToTab', 'profile', 'runtime', 'syncFooterTurnTokens', 'activeChatId',
      'syncMetricsTimerForActiveTabRecord', 'syncActiveMetricsFromTab',
      `${extract(source, 'onMetricsUpdate')}\nreturn onMetricsUpdate`,
    )(
      { value: [{ chats: [tab] }] },
      (target, data) => { target.metrics = { ...(target.metrics || {}), ...data }; return target.metrics },
      profile,
      { applyMetrics() {} },
      () => false,
      { value: tab.id },
      () => {},
      (_target, options) => shown.push(options.model),
    )
    return { onMetricsUpdate, shown }
  }

  // WorkBuddy：运行中的这一轮用的是 glm-5.4，用户在回合进行中把输入框切到 glm-4.6 —— 选择保留，留给下一次发送。
  const picked = { id: 'chat-1', sessionId: 'codebuddy-session-chat-1', model: 'glm-4.6', _modelExplicit: true }
  const workBuddy = metricsUpdate(codeBuddyPanelProfile, picked)
  workBuddy.onMetricsUpdate({ sessionId: picked.sessionId, model: 'glm-5.4', inputTokens: 12, thinking: true })
  assert.equal(picked.model, 'glm-4.6')
  assert.equal(picked._modelExplicit, true)
  assert.equal(picked.metrics.model, 'glm-5.4', 'the turn keeps the model it really used')
  assert.deepEqual(workBuddy.shown, ['glm-4.6'], 'the status bar shows the conversation\'s own selection')

  // 没选过的会话：照旧跟随报上来的型号。
  const unpicked = { id: 'chat-2', sessionId: 'codebuddy-session-chat-2', model: 'glm-5.4' }
  const following = metricsUpdate(codeBuddyPanelProfile, unpicked)
  following.onMetricsUpdate({ sessionId: unpicked.sessionId, model: 'glm-4.6', thinking: false })
  assert.equal(unpicked.model, 'glm-4.6')
  assert.deepEqual(following.shown, ['glm-4.6'])

  // Antigravity：型号来自会话能力数据，这一行从不改写它的会话型号（原行为）。
  const acp = { id: 'chat-3', sessionId: 'antigravity-session-chat-3', model: 'gemini-4-neon' }
  const antigravity = metricsUpdate(antigravityPanelProfile, acp)
  antigravity.onMetricsUpdate({ sessionId: acp.sessionId, model: 'gemini-3.1-pro', thinking: false })
  assert.equal(acp.model, 'gemini-4-neon')
  assert.deepEqual(antigravity.shown, ['gemini-4-neon'])
})

test('shared model setter only accepts options supplied by the active provider runtime', () => {
  const source = fs.readFileSync(SHELL, 'utf8')
  const activeTab = { value: { model: 'model-a' } }
  const availableModelOptions = { value: [{ id: 'model-b' }] }
  const calls = []
  const profile = { onModelChange: event => calls.push(event) }
  const saveHistory = () => calls.push('save')
  const invoke = () => {}
  const { setModel } = new Function(
    'activeTab', 'availableModelOptions', 'profile', 'saveHistory', 'invoke',
    `${extract(source, 'setModel')}\nreturn { setModel }`,
  )(activeTab, availableModelOptions, profile, saveHistory, invoke)
  setModel('not-offered')
  assert.equal(activeTab.value.model, 'model-a')
  assert.equal(calls.length, 0)
  setModel('model-b')
  assert.equal(activeTab.value.model, 'model-b')
  assert.equal(calls[0].model, 'model-b')
  assert.equal(calls[0].tab, activeTab.value)
  assert.equal(activeTab.value._modelExplicit, true)
  setModel('model-b')
  assert.equal(calls.length, 2, 'selecting the same value again does not repeat IPC/save')
  assert.equal(activeTab.value._modelExplicit, true)
})

test('shared permission responder sends outer chatKey and never marks allow as completed', async () => {
  const source = fs.readFileSync(SHELL, 'utf8')
  const calls = []
  const invoke = async (name, payload) => {
    calls.push({ name, payload })
    return { ok: true }
  }
  const respondPermission = new Function(
    'invoke', 'saveHistory', 't',
    `${extract(source, 'respondPermission')}\nreturn respondPermission`,
  )(invoke, () => {}, key => key)
  const message = {
    status: 'pending', requestId: 'req-1', chatKey: 'antigravity-session-chat', permissionRunId: 'run-1',
    permissionOptions: [{ optionId: 'allow' }, { optionId: 'deny' }],
  }
  await respondPermission(message, true)
  assert.equal(message.status, 'running', 'allow only permits execution; the tool terminal update owns completion')
  assert.deepEqual(calls[0], {
    name: 'respondPermission',
    payload: { sessionId: 'antigravity-session-chat', runId: 'run-1', requestId: 'req-1', optionId: 'allow' },
  })
  await respondPermission(message, true)
  assert.equal(calls.length, 1, 'resolved requests cannot be sent twice')

  const denied = { ...message, status: 'pending', requestId: 'req-2', permissionOptions: [{ optionId: 'allow' }, { optionId: 'deny' }] }
  await respondPermission(denied, false)
  assert.equal(denied.status, 'error')
  assert.equal(denied.toolError, 'system.permissionDenied')
  assert.equal(calls[1].payload.optionId, 'deny')
})

test('shared default loader supports a full provider config without changing legacy string defaults', async () => {
  const source = fs.readFileSync(SHELL, 'utf8')
  const defaultModel = { value: '' }
  const providerDefaults = { value: null }
  const modelDefaultsLoadFailed = { value: false }
  async function run(profile, invoke) {
    const load = new Function(
      'profile', 'invoke', 'defaultModel', 'providerDefaults', 'modelDefaultsLoadFailed',
      `${extract(source, 'loadModelDefaults')}\nreturn loadModelDefaults`,
    )(profile, invoke, defaultModel, providerDefaults, modelDefaultsLoadFailed)
    await load()
    return { model: defaultModel.value, defaults: providerDefaults.value, loadFailed: modelDefaultsLoadFailed.value }
  }
  const legacy = await run({}, async () => 'legacy-model')
  assert.deepEqual(legacy, { model: 'legacy-model', defaults: { model: 'legacy-model' }, loadFailed: false })
  const acp = await run(
    { loadDefaults: ({ invoke: call }) => call('getApiConfig') },
    async () => ({ model: 'base-model', thoughtLevel: 'runtime-level', runMode: 'plan' }),
  )
  assert.deepEqual(acp, {
    model: 'base-model',
    defaults: { model: 'base-model', thoughtLevel: 'runtime-level', runMode: 'plan' },
    loadFailed: false,
  })
  const failed = await run({}, async () => { throw new Error('config unavailable') })
  assert.deepEqual(failed, { model: '', defaults: {}, loadFailed: true })
})

test('shared deferred defaults merge once in the background and preserve light config on failure', async () => {
  const source = fs.readFileSync(SHELL, 'utf8')
  const providerDefaults = { value: { model: 'saved-model', effort: 'xhigh', defaultSandboxMode: 'read-only' } }
  let release
  const gate = new Promise(resolve => { release = resolve })
  let deferredCalls = 0
  const profile = {
    loadDeferredDefaults: async ({ invoke }) => {
      deferredCalls += 1
      await invoke('getCliCapabilities')
      return { cliVersion: '0.162.0', effort: 'max' }
    },
  }
  const invoke = async () => { await gate }
  const load = new Function(
    'profile', 'invoke', 'providerDefaults',
    `${extract(source, 'loadDeferredModelDefaults')}\nreturn loadDeferredModelDefaults`,
  )(profile, invoke, providerDefaults)
  let settled = false
  const pending = load().then(() => { settled = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  assert.equal(providerDefaults.value.model, 'saved-model')
  release()
  await pending
  assert.equal(deferredCalls, 1)
  assert.deepEqual(providerDefaults.value, {
    model: 'saved-model', effort: 'max', defaultSandboxMode: 'read-only', cliVersion: '0.162.0',
  })

  const failed = new Function(
    'profile', 'invoke', 'providerDefaults',
    `${extract(source, 'loadDeferredModelDefaults')}\nreturn loadDeferredModelDefaults`,
  )({ loadDeferredDefaults: async () => { throw new Error('unavailable') } }, invoke, providerDefaults)
  await failed()
  assert.equal(providerDefaults.value.model, 'saved-model')

  const mounted = source.slice(source.lastIndexOf('onMounted(async () => {'))
  assert.equal((mounted.match(/await loadModelDefaults\(\)/g) || []).length, 1)
  assert.equal((mounted.match(/void loadDeferredModelDefaults\(\)/g) || []).length, 1)
  assert.doesNotMatch(mounted, /Promise\.resolve\(loadModelDefaults\(\)\)/)
})

test('generic function-call cards retain provider tool output for live and restored parity', () => {
  const tab = { id: 1, sessionId: 'chat-1', messages: [], thinking: false }
  const stream = createAgentStreamComposable({
    tabs: { value: [tab] }, projects: { value: [] },
    scrollBottom() {}, saveHistory() {}, nextMsgId: () => 1,
    isWriteTool: () => false, isEditTool: () => false, isBashTool: () => false, isReadTool: () => false,
    inferToolFailureFromText: () => false, createToolMessage: value => value, trimMessages() {},
    runtime: {
      markStreamActivity() {}, markTerminalSeen() {}, markAbortRequested() {},
      markTerminalErrorSeen() {}, markDone() {},
    },
    itemHandlers: {}, getActivityLabel: () => 'Tool', saveDelay: 60000,
  })
  stream.onAgentMessage({
    sessionId: 'chat-1',
    msg: {
      type: 'item.completed',
      item: { type: 'function_call', id: 'call-1', name: 'read_file', arguments: '{}', aggregated_output: 'file contents' },
    },
  })
  assert.equal(tab.messages[0].toolResultContent, 'file contents')
  assert.equal(tab.messages[0].newContent, '', 'tool output does not overwrite the file-edit preview channel')
  stream.dispose()
})


test('shared shell send path: account-mode model catalog default and explicit pick reach AGENT_QUERY payload', async () => {
  const ACCOUNT = {
    authMode: 'account', loggedIn: true, hasApiKey: false,
    model: 'hy4flash-free',
    modelOptions: ['hy4flash-free', 'hy4std', 'hy4flash', 'glm-5.3'],
    modelDetails: [{ id: 'glm-5.3', name: 'GLM 5.3', credits: 'x2.00' }],
  }
  const state = shellSendHarness({ defaults: ACCOUNT })
  const lastQuery = () => state.calls.filter(call => call.name === 'agentQuery').at(-1)?.payload

  // 没显式选：发送账号目录默认模型（hy4flash-free）
  await state.text()
  codeBuddyPanelProfile.runtime.markIdle(state.tab)
  assert.equal(lastQuery().model, 'hy4flash-free')

  // 用户在模型菜单选了 glm-5.3（setModel 写入 tab.model + _modelExplicit）：请求带所选型号
  Object.assign(state.tab, { model: 'glm-5.3', _modelExplicit: true })
  await state.text()
  codeBuddyPanelProfile.runtime.markIdle(state.tab)
  assert.equal(lastQuery().model, 'glm-5.3')
  assert.equal(state.tab.model, 'glm-5.3')
  assert.equal(state.tab._modelExplicit, true, 'the explicit pick is not cleared because the catalog still offers it')
})
