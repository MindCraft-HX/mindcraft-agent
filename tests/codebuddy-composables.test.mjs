import assert from 'node:assert/strict'
import fs from 'node:fs'
import { describe, it, beforeEach, afterEach } from 'node:test'
import { ref } from 'vue'
import { resolveRunMode } from '../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs'
import { codeBuddyPanelProfile } from '../packages/agent/src/components/codeBuddy/panelProfile.mjs'
import { useAntigravityHistory } from '../packages/agent/src/components/antigravity/composables/useAntigravityHistory.js'
import { useCodebuddyHistory } from '../packages/agent/src/components/codeBuddy/composables/useCodebuddyHistory.js'
import { useCodebuddyTabs } from '../packages/agent/src/components/codeBuddy/composables/useCodebuddyTabs.js'

// 独立验收 B.1：useCodebuddyHistory.js 给 adapter 传了一个不存在的标识符
// （isMeaningfulCodebuddyLocalDraft），面板 <script setup> 顶层一执行就
// ReferenceError，整个 CodeBuddy 面板打不开。此前没有任何测试真正 import 过这两个
// 薄壳（别的测试只按源码文本断言，或者把函数抠出来注入替身），所以四轮审查都没发现。
// 本文件真实 import 两个薄壳，把「薄壳把依赖正确地接到了共享 composable / adapter 上」
// 这件事钉住。

const originalElectronAPI = globalThis.window?.electronAPI

function setupElectronMock({ saveResult = { ok: true } } = {}) {
  const calls = { async: [], sync: [], load: 0, abort: [] }
  globalThis.window = globalThis.window || {}
  globalThis.window.electronAPI = {
    codebuddySaveCodePanelState: async (p) => { calls.async.push(p); return saveResult },
    codebuddySaveCodePanelStateSync: (p) => { calls.sync.push(p); return saveResult },
    codebuddyLoadCodePanelState: async () => { calls.load++; return null },
    codebuddyAgentAbort: (sessionId) => { calls.abort.push(sessionId) },
  }
  return calls
}

function teardownElectronMock() {
  if (originalElectronAPI !== undefined) {
    globalThis.window.electronAPI = originalElectronAPI
  } else if (globalThis.window) {
    delete globalThis.window.electronAPI
  }
}

function identityFilter(msgs) { return msgs }

function makeChat(id, overrides = {}) {
  return {
    id,
    name: overrides.name ?? '新对话',
    sessionId: `codebuddy-session-${id}-1700000000000`,
    cwd: overrides.cwd ?? 'D:/Work/Demo',
    thinking: false,
    messages: overrides.messages ?? [],
    currentAssistantId: null,
    runMode: overrides.runMode ?? 'readonly',
    cliSessionId: overrides.cliSessionId ?? null,
    filePath: overrides.filePath ?? null,
    inputHistory: overrides.inputHistory ?? [],
    metrics: null,
    createdAt: '2026-11-20T00:00:00Z',
    updatedAt: '2026-11-23T00:00:00Z',
    ...overrides,
  }
}

function userMsg(id, text) {
  return { id, role: 'user', text }
}

/** 共用壳恢复会话的那段源码（CliAgentPanelShell.vue 的 makeRestoredChat），用真实的 WorkBuddy profile 执行。 */
function shellMakeRestoredChat(providerDefaults = {}) {
  const source = fs.readFileSync(new URL('../packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', import.meta.url), 'utf8')
  const start = source.indexOf('function makeRestoredChat(')
  const end = source.indexOf('\n}', start)
  const markStart = source.indexOf('function markMessagesFromHistory(')
  const markEnd = source.indexOf('\n}', markStart)
  assert.ok(start >= 0 && end > start && markStart >= 0 && markEnd > markStart)
  return new Function(
    'MAX_MESSAGES', 'runtime', 'resolveRunMode', 'profile', 'providerDefaults', 'history',
    `${source.slice(markStart, markEnd + 2)}\n${source.slice(start, end + 2)}\nreturn makeRestoredChat`,
  )(60, codeBuddyPanelProfile.runtime, resolveRunMode, codeBuddyPanelProfile, { value: providerDefaults }, codeBuddyPanelProfile.history)
}

function createHistoryHarness({ stored = null } = {}) {
  globalThis.window.electronAPI.codebuddyLoadCodePanelState = async () => stored
  let pc = 0, cc = 0, mi = 0
  const projects = ref([])
  const persistFailures = []
  const history = useCodebuddyHistory({
    projects,
    setProjects: v => { projects.value = v },
    getProjectCounter: () => pc, setProjectCounter: v => { pc = v },
    getChatCounter: () => cc, setChatCounter: v => { cc = v },
    getMsgId: () => mi, setMsgId: v => { mi = v },
    makeRestoredChat: (c, messages) => ({ ...c, messages }),
    filterMessage: identityFilter,
    onPersistFailed: reason => persistFailures.push(reason),
  })
  return { projects, history, persistFailures, counters: () => ({ pc, cc, mi }) }
}

describe('useCodebuddyHistory（真实 import）', () => {
  let calls
  beforeEach(() => { calls = setupElectronMock() })
  afterEach(() => { teardownElectronMock() })

  it('构造不抛错，返回共享 useAgentHistory 的接口', () => {
    const { history } = createHistoryHarness()
    assert.equal(typeof history.saveHistory, 'function')
    assert.equal(typeof history.loadHistory, 'function')
    assert.equal(typeof history.flushOnUnload, 'function')
    assert.equal(history.getLastProjectCwd(), '')
  })

  it('loadHistory 恢复面板状态：有对话的会话保留，空草稿与 slash 残留丢弃', async () => {
    const stored = {
      lastCwd: 'D:/Work/Demo',
      projects: [{
        id: 'proj-2', name: 'Demo', cwd: 'D:/Work/Demo',
        chats: [
          makeChat('chat-1', { name: '新对话', messages: [userMsg(1, '你好')] }),
          makeChat('chat-2', { name: '新对话', messages: [] }),                    // 空草稿
          makeChat('chat-3', { name: '/', messages: [userMsg(2, '<system-context>\ncwd: D:/Work/Demo\n</system-context>')] }),
          makeChat('chat-4', { name: '新对话', messages: [], cliSessionId: 'cli-4', filePath: 'D:/cb/cli-4.jsonl' }),
        ],
      }],
    }
    const { projects, history, counters } = createHistoryHarness({ stored })
    const loaded = await history.loadHistory()

    assert.equal(loaded, true)
    assert.equal(history.getLastProjectCwd(), 'D:/Work/Demo')
    assert.equal(projects.value.length, 1)
    // chat-2：默认标题、没有消息、没有 CLI 会话 / transcript → 空草稿，不恢复
    // chat-3：名字是 "/"、没有可见的用户消息 → slash 残留，不恢复
    assert.deepEqual(projects.value[0].chats.map(c => c.id), ['chat-1', 'chat-4'])
    assert.equal(projects.value[0].chats[0].messages.length, 1)
    assert.equal(projects.value[0].chats[1]._resumeAllowed, true)
    assert.equal(projects.value[0].chats[1]._restoredFromPanelState, true)
    assert.equal(counters().pc, 2, '项目计数器跟随恢复的项目 id')
    assert.equal(counters().cc, 4, '会话计数器跟随恢复的会话 id')
    assert.equal(counters().mi, 2, '消息 id 计数器跟随恢复的消息')
  })

  it('loadHistory 读不到面板状态时返回 false，不动项目列表', async () => {
    const { projects, history } = createHistoryHarness({ stored: null })
    assert.equal(await history.loadHistory(), false)
    assert.equal(projects.value.length, 0)
  })

  it('saveHistory 立即保存走 codebuddy 面板状态 IPC，运行中的会话不落流式消息', async () => {
    const { projects, history } = createHistoryHarness()
    projects.value = [{
      id: 'proj-1', name: 'Demo', cwd: 'D:/Work/Demo',
      chats: [
        makeChat('chat-1', { messages: [userMsg(1, '你好'), { id: 2, role: 'assistant', text: '在的' }] }),
        makeChat('chat-2', { thinking: true, _awaitingDone: true, messages: [userMsg(3, '正在跑')] }),
      ],
    }]
    history.setLastProjectCwd('D:/Work/Demo')
    await history.saveHistory({ immediate: true })

    assert.equal(calls.async.length, 1)
    const payload = calls.async[0]
    assert.equal(payload.lastCwd, 'D:/Work/Demo')
    assert.equal(payload.projects.length, 1)
    const [idle, running] = payload.projects[0].chats
    assert.equal(idle.sessionId, 'codebuddy-session-chat-1-1700000000000')
    assert.equal(idle.runMode, 'readonly')
    assert.equal(idle.messages.length, 2)
    assert.equal(idle._awaitingDone, false)
    assert.deepEqual(running.messages, [], '运行中的会话流式消息不落盘（与 codex 一致）')
    assert.equal(running._awaitingDone, false, '瞬态飞行锁不跨重启落盘')
    assert.equal(JSON.stringify(payload).includes('_codebuddyRuntimeState'), false)
  })

  it('删除后的强制立即保存返回真实 IPC Promise，调用方可等待落盘', async () => {
    const { history } = createHistoryHarness()
    let finishSave
    globalThis.window.electronAPI.codebuddySaveCodePanelState = payload => new Promise(resolve => {
      finishSave = () => { calls.async.push(payload); resolve({ ok: true }) }
    })
    const saving = history.saveHistory({ immediate: true, force: true })
    assert.equal(typeof saving?.then, 'function', 'immediate save 必须可等待')
    assert.equal(calls.async.length, 0, 'IPC 未完成前删除流程不能结束')
    finishSave()
    await saving
    assert.equal(calls.async.length, 1)
  })

  it('会话在输入框里选过型号：标记随面板状态落盘，共用壳恢复出来仍是“选过”', async () => {
    const { projects, history } = createHistoryHarness()
    projects.value = [{
      id: 'proj-1', name: 'Demo', cwd: 'D:/Work/Demo',
      chats: [
        makeChat('chat-1', { messages: [userMsg(1, '你好')], model: 'glm-4.6', _modelExplicit: true }),
        makeChat('chat-2', { messages: [userMsg(2, '你好')], model: 'glm-5.4' }),
      ],
    }]
    await history.saveHistory({ immediate: true })
    const [picked, plain] = calls.async[0].projects[0].chats
    assert.equal(picked.model, 'glm-4.6')
    assert.equal(picked._modelExplicit, true)
    assert.equal(plain.model, 'glm-5.4')
    assert.equal(plain._modelExplicit, false)

    // 共用壳的 makeRestoredChat 读这个标记：重开后选过的会话仍带着它，下一次发送照旧用它选的型号。
    const makeRestoredChat = shellMakeRestoredChat()
    const restoredPicked = makeRestoredChat(picked, picked.messages)
    assert.equal(restoredPicked.model, 'glm-4.6')
    assert.equal(restoredPicked._modelExplicit, true)
    const restoredPlain = makeRestoredChat(plain, plain.messages)
    assert.equal(restoredPlain.model, 'glm-5.4')
    assert.equal(restoredPlain._modelExplicit, false)
  })

  it('会话在输入框里选过推理强度：档位和标记一起落盘，共用壳恢复出来仍是它选的档位', async () => {
    const { projects, history } = createHistoryHarness()
    projects.value = [{
      id: 'proj-1', name: 'Demo', cwd: 'D:/Work/Demo',
      chats: [makeChat('chat-1', { messages: [userMsg(1, '你好')], effort: 'high', _effortExplicit: true })],
    }]
    await history.saveHistory({ immediate: true })
    const picked = calls.async[0].projects[0].chats[0]
    assert.equal(picked.effort, 'high')
    assert.equal(picked._effortExplicit, true)

    // 重开：渠道里存的默认档位是 low，恢复出来的会话仍是它选的 high（选过就不再跟着渠道默认值走）。
    const restored = shellMakeRestoredChat({ effort: 'low' })(picked, picked.messages)
    assert.equal(restored.effort, 'high')
    assert.equal(restored._effortExplicit, true)
  })

  it('没选过推理强度的会话（Chat 渠道上的会话就是这一种）：不写档位，恢复后照旧跟随渠道的默认值', async () => {
    const { projects, history } = createHistoryHarness()
    projects.value = [{
      id: 'proj-1', name: 'Demo', cwd: 'D:/Work/Demo',
      chats: [makeChat('chat-1', { messages: [userMsg(1, '你好')], effort: 'medium' })],
    }]
    await history.saveHistory({ immediate: true })
    const plain = calls.async[0].projects[0].chats[0]
    assert.equal(plain.effort, null, '会话里的档位是跟随出来的，不是选的：不落盘')
    assert.equal(plain._effortExplicit, false)

    assert.equal(shellMakeRestoredChat({ effort: 'low' })(plain, plain.messages).effort, 'low', '渠道存了档位：跟随渠道')
    assert.equal(shellMakeRestoredChat({})(plain, plain.messages).effort, 'medium', '渠道没存：profile 的默认档位（与改动前相同）')
    assert.equal(shellMakeRestoredChat({})(plain, plain.messages)._effortExplicit, false)
  })

  it('旧的面板状态文件没有 effort / _effortExplicit 字段：按“没显式选过”处理', async () => {
    const stored = {
      lastCwd: 'D:/Work/Demo',
      projects: [{
        id: 'proj-2', name: 'Demo', cwd: 'D:/Work/Demo',
        // 这次改动之前落盘的形状：有 model，没有 effort、_effortExplicit、_modelExplicit
        chats: [makeChat('chat-9', { messages: [userMsg(5, '你好')], runMode: 'readonly' })],
      }],
    }
    const { projects, history } = createHistoryHarness({ stored })
    assert.equal(await history.loadHistory(), true)
    const loaded = projects.value[0].chats[0]
    assert.equal(Object.hasOwn(loaded, '_effortExplicit'), false)
    const restored = shellMakeRestoredChat({ effort: 'low' })(loaded, loaded.messages)
    assert.equal(restored._effortExplicit, false)
    assert.equal(restored.effort, 'low', '没选过：跟随渠道的默认档位')
  })

  it('Antigravity 的面板状态不变：型号、档位和两个显式标记照旧落盘；WorkBuddy 这四个字段与它一致', async () => {
    const pick = chat => Object.fromEntries(['model', 'effort', '_modelExplicit', '_effortExplicit'].map(key => [key, chat[key]]))
    const chat = {
      id: 'chat-1', sessionId: 'antigravity-session-chat-1', name: '新对话', runMode: 'default', cwd: 'D:/Work/Demo',
      thinking: false, messages: [{ id: 1, role: 'user', text: '你好' }], metrics: null,
      model: 'gemini-4-neon', _modelExplicit: true, effort: 'high', _effortExplicit: true,
    }
    const saved = []
    globalThis.window.electronAPI.antigravitySaveCodePanelState = async payload => { saved.push(payload); return { ok: true } }
    globalThis.window.electronAPI.antigravitySaveCodePanelStateSync = () => ({ ok: true })
    globalThis.window.electronAPI.antigravityLoadCodePanelState = async () => null
    const projects = ref([{ id: 'proj-1', name: 'Demo', cwd: 'D:/Work/Demo', chats: [{ ...chat }] }])
    let pc = 0
    let cc = 0
    let mi = 0
    const antigravity = useAntigravityHistory({
      projects, setProjects: value => { projects.value = value },
      getProjectCounter: () => pc, setProjectCounter: value => { pc = value },
      getChatCounter: () => cc, setChatCounter: value => { cc = value },
      getMsgId: () => mi, setMsgId: value => { mi = value },
      makeRestoredChat: (c, messages) => ({ ...c, messages }),
      filterMessage: messages => messages,
    })
    await antigravity.saveHistory({ immediate: true })
    assert.deepEqual(pick(saved[0].projects[0].chats[0]), { model: 'gemini-4-neon', effort: 'high', _modelExplicit: true, _effortExplicit: true })

    const { projects: wbProjects, history } = createHistoryHarness()
    wbProjects.value = [{ id: 'proj-1', name: 'Demo', cwd: 'D:/Work/Demo', chats: [{ ...chat, sessionId: 'codebuddy-session-chat-1', runMode: 'readonly' }] }]
    await history.saveHistory({ immediate: true })
    assert.deepEqual(pick(calls.async[0].projects[0].chats[0]), { model: 'gemini-4-neon', effort: 'high', _modelExplicit: true, _effortExplicit: true })
  })

  it('flushOnUnload 走同步 IPC', () => {
    const { history } = createHistoryHarness()
    history.flushOnUnload()
    assert.equal(calls.sync.length, 1)
    assert.deepEqual(calls.sync[0].projects, [])
  })

  it('会话列表落盘失败：onPersistFailed 只报第一次，成功后复位', async () => {
    const { history, persistFailures } = createHistoryHarness()
    globalThis.window.electronAPI.codebuddySaveCodePanelState = async () => ({ ok: false, error: 'ENOSPC' })
    await history.saveHistory({ immediate: true })
    await history.saveHistory({ immediate: true, force: true })
    assert.deepEqual(persistFailures, ['ENOSPC'])

    globalThis.window.electronAPI.codebuddySaveCodePanelState = async () => ({ ok: true })
    await history.saveHistory({ immediate: true, force: true })
    globalThis.window.electronAPI.codebuddySaveCodePanelState = async () => ({ ok: false, error: 'EBUSY' })
    await history.saveHistory({ immediate: true, force: true })
    assert.deepEqual(persistFailures, ['ENOSPC', 'EBUSY'])
  })
})

describe('useCodebuddyTabs（真实 import）', () => {
  let calls
  beforeEach(() => { calls = setupElectronMock() })
  afterEach(() => { teardownElectronMock() })

  // CodeBuddy 面板的会话挂在「项目 → 会话」上（createChat / deleteChat 自己管），
  // 这个薄壳对外只暴露侧栏开关——与 index.vue 的解构一致
  it('只暴露侧栏开关，默认展开，构造时不触碰任何 IPC 通道', () => {
    let tabIdCounter = 0
    const api = useCodebuddyTabs({
      tabs: ref([]),
      activeId: ref(null),
      inputEl: ref({ focus: () => {} }),
      confirmDialogRef: ref({ open: async () => true }),
      saveHistory: () => { assert.fail('构造时不该保存会话列表') },
      scrollBottom: () => {},
      setupHistoryTopObserver: () => {},
      getLastProjectCwd: () => 'D:/Work/Demo',
      nextTabId: () => `chat-${++tabIdCounter}`,
    })
    assert.deepEqual(Object.keys(api), ['sidebarOpen'])
    assert.equal(api.sidebarOpen.value, true)
    assert.deepEqual(calls.abort, [])
    assert.equal(calls.async.length + calls.sync.length + calls.load, 0)
  })
})
