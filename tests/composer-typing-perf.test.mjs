import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ref } from 'vue'

import { createAgentStreamComposable } from '../packages/agent/src/components/agentCommon/composables/createAgentStreamComposable.mjs'
import { useCodebuddyAgentStream } from '../packages/agent/src/components/codeBuddy/composables/useCodebuddyAgentStream.js'
import { useTextareaAutosize } from '../packages/agent/src/components/agentCommon/composables/useTextareaAutosize.js'
import { useAnimatedNumber } from '../packages/agent/src/components/agentCommon/composables/useAnimatedNumber.js'
import { useScrollBottom } from '../packages/agent/src/components/agentCommon/composables/useScrollBottom.js'
import { useSessionDraft } from '../packages/agent/src/components/agentCommon/composables/useSessionDraft.js'
import { useComposerAssist } from '../packages/agent/src/components/agentCommon/composables/useComposerAssist.js'
import { hydrateTaskStateFromMessages } from '../packages/agent/src/components/agentCommon/utils/taskPanelState.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')

// ── P0-3: createAgentStreamComposable 450ms background buffering + high-water trim ──

test('P0-3: createAgentStreamComposable buffers background assistant chunks & item updates and flushes on boundary', () => {
  let msgSeq = 0
  let scrollCalls = 0
  let saveCalls = 0
  let trimStreamCalls = 0
  const activeTab = { id: 'chat-active', sessionId: 'sid-active', messages: [], thinking: false, _awaitingDone: false, currentAssistantId: null }
  const bgTab = { id: 'chat-bg', sessionId: 'sid-bg', messages: [], thinking: true, _awaitingDone: true, currentAssistantId: null }
  const tabs = ref([activeTab, bgTab])
  const projects = ref([{ id: 'proj-1', chats: [activeTab, bgTab] }])
  let activeChatId = 'chat-active'

  const stream = createAgentStreamComposable({
    tabs,
    projects,
    getActiveProjectId: () => 'proj-1',
    getActiveChatId: () => activeChatId,
    isPanelActive: ref(true),
    scrollBottom: () => { scrollCalls += 1 },
    saveHistory: () => { saveCalls += 1 },
    nextMsgId: () => `m-${++msgSeq}`,
    isWriteTool: () => false,
    isEditTool: () => false,
    isBashTool: () => false,
    isReadTool: () => false,
    inferToolFailureFromText: () => false,
    createToolMessage: props => ({ id: `t-${++msgSeq}`, role: 'tool', ...props }),
    onNewMessage: () => {},
    trimMessages: () => {},
    trimMessagesOnStream: () => { trimStreamCalls += 1 },
    bgFlushIntervalMs: 5000,
    runtime: {
      markDone(tab) { tab.thinking = false; tab._awaitingDone = false },
      markAbortRequested() {},
      markTerminalErrorSeen() {},
      markStreamActivity(tab) { tab.thinking = true },
      markTerminalSeen() {},
    },
    itemHandlers: {
      reasoning: {
        toolName: 'thinking',
        baseProps: () => ({ expanded: false }),
        mergeProps: item => ({ text: item.text || '' }),
        status: (item, isFinal) => (isFinal ? 'done' : 'running'),
      },
    },
    getActivityLabel: () => '',
    flashTaskbar: () => {},
  })

  try {
    assert.equal(typeof stream.flushTabStream, 'function')
    assert.equal(typeof stream.flushAllStreams, 'function')

    // First chunk creates the assistant message; subsequent background chunks buffer in memory
    stream.onAgentMessage({ sessionId: 'sid-bg', msg: { type: 'assistant', message: { content: [{ type: 'text', text: 'A' }] } } })
    assert.equal(bgTab.messages.length, 1)
    assert.equal(bgTab.messages[0].text, 'A')
    assert.equal(trimStreamCalls, 1, 'trimMessagesOnStream runs on message push')

    stream.onAgentMessage({ sessionId: 'sid-bg', msg: { type: 'assistant', message: { content: [{ type: 'text', text: 'B' }] } } })
    stream.onAgentMessage({ sessionId: 'sid-bg', msg: { type: 'assistant', message: { content: [{ type: 'text', text: 'C' }] } } })
    assert.equal(bgTab.messages[0].text, 'A', 'background delta chunks stay buffered before 450ms timer')
    assert.equal(scrollCalls, 0, 'background stream skips scrollBottom')
    assert.equal(saveCalls, 0, 'background stream skips high-frequency saveHistory')

    // Switching active tab & flushing immediately materializes buffered text in order
    activeChatId = 'chat-bg'
    stream.flushTabStream(bgTab)
    assert.equal(bgTab.messages[0].text, 'ABC')

    // Background item.updated coalesces for reasoning cards and flushes on item.completed
    activeChatId = 'chat-active'
    stream.onAgentMessage({ sessionId: 'sid-bg', msg: { type: 'item.started', _runId: 'r1', item: { id: 'i1', type: 'reasoning', text: 'step1' } } })
    stream.onAgentMessage({ sessionId: 'sid-bg', msg: { type: 'item.updated', _runId: 'r1', item: { id: 'i1', type: 'reasoning', text: 'step2' } } })
    stream.onAgentMessage({ sessionId: 'sid-bg', msg: { type: 'item.updated', _runId: 'r1', item: { id: 'i1', type: 'reasoning', text: 'step3' } } })
    const reasoningMsg = bgTab.messages.find(m => m.role === 'tool' && m.toolName === 'thinking')
    assert.equal(reasoningMsg.text, 'step1', 'background item.updated stays coalesced until flush')
    stream.onAgentMessage({ sessionId: 'sid-bg', msg: { type: 'item.completed', _runId: 'r1', item: { id: 'i1', type: 'reasoning', text: 'step3-done' } } })
    assert.equal(reasoningMsg.text, 'step3-done')
    assert.equal(reasoningMsg.status, 'done')

    // Hidden panel (isPanelActive === false) also buffers even for activeChatId
    activeChatId = 'chat-bg'
    const panelActive = ref(false)
    const hiddenTab = { id: 'chat-h', sessionId: 'sid-h', messages: [], thinking: true, _awaitingDone: true, currentAssistantId: null }
    const hiddenStream = createAgentStreamComposable({
      tabs: ref([hiddenTab]),
      projects: ref([{ id: 'p', chats: [hiddenTab] }]),
      getActiveProjectId: () => 'p',
      getActiveChatId: () => 'chat-h',
      isPanelActive: panelActive,
      scrollBottom: () => {},
      saveHistory: () => {},
      nextMsgId: () => `hm-${++msgSeq}`,
      isWriteTool: () => false,
      isEditTool: () => false,
      isBashTool: () => false,
      isReadTool: () => false,
      inferToolFailureFromText: () => false,
      createToolMessage: props => ({ id: `ht-${++msgSeq}`, role: 'tool', ...props }),
      onNewMessage: () => {},
      trimMessages: () => {},
      bgFlushIntervalMs: 5000,
      runtime: {
        markDone(tab) { tab.thinking = false },
        markAbortRequested() {},
        markTerminalErrorSeen() {},
        markStreamActivity() {},
        markTerminalSeen() {},
      },
      itemHandlers: {},
      getActivityLabel: () => '',
      flashTaskbar: () => {},
    })
    hiddenStream.onAgentMessage({ sessionId: 'sid-h', msg: { type: 'assistant', message: { content: [{ type: 'text', text: 'H1' }] } } })
    hiddenStream.onAgentMessage({ sessionId: 'sid-h', msg: { type: 'assistant', message: { content: [{ type: 'text', text: 'H2' }] } } })
    assert.equal(hiddenTab.messages[0].text, 'H1', 'hidden panel buffers subsequent deltas')
    hiddenStream.onAgentDone({ sessionId: 'sid-h' })
    assert.equal(hiddenTab.messages[0].text, 'H1H2', 'onAgentDone flushes buffered deltas')
    hiddenStream.dispose()
  } finally {
    stream.dispose()
  }
})

test('P0-3: useCodebuddyAgentStream forwards getActiveChatId/trimMessagesOnStream and exposes flush APIs', () => {
  const bgTab = { id: 'wb-bg', sessionId: 'wb-sid-bg', messages: [], thinking: true, _awaitingDone: true, currentAssistantId: null }
  let trimCount = 0
  const wb = useCodebuddyAgentStream({
    tabs: ref([bgTab]),
    projects: ref([{ id: 'p1', chats: [bgTab] }]),
    getActiveProjectId: () => 'p1',
    getActiveChatId: () => 'wb-other',
    isPanelActive: ref(true),
    scrollBottom: () => {},
    saveHistory: () => {},
    nextMsgId: () => `m-${Math.random()}`,
    isWriteTool: () => false,
    isEditTool: () => false,
    isBashTool: () => false,
    isReadTool: () => false,
    inferToolFailureFromText: () => false,
    createToolMessage: props => ({ id: 't1', role: 'tool', ...props }),
    onNewMessage: () => {},
    trimMessages: () => {},
    trimMessagesOnStream: () => { trimCount += 1 },
  })
  try {
    wb.onAgentMessage({ sessionId: 'wb-sid-bg', msg: { type: 'assistant', message: { content: [{ type: 'text', text: 'one' }] } } })
    wb.onAgentMessage({ sessionId: 'wb-sid-bg', msg: { type: 'assistant', message: { content: [{ type: 'text', text: 'two' }] } } })
    assert.equal(trimCount, 1)
    assert.equal(bgTab.messages[0].text, 'one', 'WorkBuddy background delta is buffered')
    wb.flushTabStream(bgTab)
    assert.equal(bgTab.messages[0].text, 'onetwo')
  } finally {
    wb.dispose()
  }
})

// ── P0-2: useTextareaAutosize zero-reflow fast paths ──

test('P0-2: useTextareaAutosize short-circuits short single-line typing, avoids auto-reset on grow, and skips at maxHeight', () => {
  const frames = []
  const prevRaf = globalThis.requestAnimationFrame
  const prevCancel = globalThis.cancelAnimationFrame
  globalThis.requestAnimationFrame = cb => { frames.push(cb); return frames.length }
  globalThis.cancelAnimationFrame = () => {}

  try {
    const api = useTextareaAutosize({ maxHeight: 160, minHeight: 22 })
    let heightReads = 0
    let autoWrites = 0
    let heightWrites = 0
    let currentScrollHeight = 22
    let currentHeight = ''
    const el = {
      value: '',
      clientWidth: 600,
      style: {
        get height() { return currentHeight },
        set height(v) {
          heightWrites += 1
          if (v === 'auto') autoWrites += 1
          currentHeight = v
        },
      },
      get scrollHeight() {
        heightReads += 1
        return currentScrollHeight
      },
    }

    api.bindTextarea(el)
    assert.equal(currentHeight, '22px')
    heightReads = 0
    autoWrites = 0
    heightWrites = 0

    // 1. Short single-line typing (1..20 chars in 600px box): ZERO DOM reads/writes!
    for (let i = 1; i <= 20; i += 1) {
      el.value += 'a'
      api.scheduleResize()
      frames.shift()()
    }
    assert.equal(heightReads, 0, 'short single-line typing must not read scrollHeight')
    assert.equal(autoWrites, 0, 'short single-line typing must not write height=auto')
    assert.equal(heightWrites, 0, 'short single-line typing must not mutate style.height')

    // 2. Growing past single-line threshold into multi-line: reads scrollHeight WITHOUT writing height=auto!
    el.value = 'a'.repeat(50)
    currentScrollHeight = 66
    api.scheduleResize()
    frames.shift()()
    assert.equal(autoWrites, 0, 'growing below maxHeight must not reset style.height to auto')
    assert.equal(heightReads, 1)
    assert.equal(currentHeight, '66px')

    // 3. Reaching maxHeight and continuing to grow: ZERO DOM reads/writes once capped!
    el.value = 'a'.repeat(120) + '\nline2'
    currentScrollHeight = 200
    api.scheduleResize()
    frames.shift()()
    assert.equal(currentHeight, '160px')
    assert.equal(autoWrites, 0)

    heightReads = 0
    heightWrites = 0
    for (let i = 0; i < 10; i += 1) {
      el.value += 'x'
      api.scheduleResize()
      frames.shift()()
    }
    assert.equal(heightReads, 0, 'growing while already at maxHeight must skip scrollHeight')
    assert.equal(heightWrites, 0, 'growing while already at maxHeight must skip style writes')

    // 4. Shrinking from multi-line triggers auto measurement and shrinks cleanly
    el.value = 'short'
    currentScrollHeight = 22
    api.scheduleResize()
    frames.shift()()
    assert.equal(autoWrites, 1, 'shrinking multi-line text measures with height=auto')
    assert.equal(currentHeight, '22px')

    // 5. Shrinking while already at single-line minHeight: ZERO DOM reads/writes!
    heightReads = 0
    autoWrites = 0
    heightWrites = 0
    el.value = 'sho'
    api.scheduleResize()
    frames.shift()()
    assert.equal(heightReads, 0)
    assert.equal(autoWrites, 0)
    assert.equal(heightWrites, 0)
  } finally {
    if (prevRaf === undefined) delete globalThis.requestAnimationFrame
    else globalThis.requestAnimationFrame = prevRaf
    if (prevCancel === undefined) delete globalThis.cancelAnimationFrame
    else globalThis.cancelAnimationFrame = prevCancel
  }
})

// ── P0-1 & P0-2 & P1-1 & P2-1: CliAgentPanelShell & StatusBarMetrics contracts ──

test('P0-1/P0-2/P1-1/P2-1: CliAgentPanelShell decouples typing, IME, MessageList, StatusBar timer, and blur draft save', () => {
  const shell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  const template = shell.slice(0, shell.indexOf('<script setup>'))

  // P0-1: textarea does not use v-model="inputText" (shell template never subscribes to inputText per keystroke)
  const textareaBlock = template.slice(template.indexOf('<textarea'), template.indexOf('</textarea>'))
  assert.doesNotMatch(textareaBlock, /\bv-model="inputText"/, 'textarea must use uncontrolled DOM sync instead of v-model')
  assert.match(textareaBlock, /@blur="persistActiveInputDraftAsync"/, 'blur uses async draft save')

  // P0-1: stable MessageList props & ref callback (no inline () => {} or el => setMsgRef(...))
  assert.doesNotMatch(template, /:setHistoryTopSentinelRef="\(\)\s*=>\s*\{\}"/)
  assert.match(template, /:setHistoryTopSentinelRef="NOOP"/)
  assert.doesNotMatch(template, /:ref="el\s*=>\s*setMsgRef\(/)
  assert.match(template, /:ref="setActiveMsgRef"/)

  // P0-1: 1s duration timer pushed down to StatusBarMetrics (shell passes thinking-start, not ticking liveDurationMs)
  assert.doesNotMatch(template, /:liveDurationMs="metricsLiveDurationMs"/)
  assert.match(template, /:thinking-start="activeTab\?\.thinking \? \(activeTab\._thinkingStart \|\| 0\) : 0"/)
  assert.match(shell, /manageTimer:\s*false/)

  // P0-2: IME guard runs BEFORE textareaAutosize.scheduleResize() in onComposerInput
  const onInputBlock = shell.slice(shell.indexOf('function onComposerInput(event) {'), shell.indexOf('\nfunction triggerMention('))
  const composingIdx = onInputBlock.indexOf('if (isComposing.value')
  const resizeIdx = onInputBlock.indexOf('textareaAutosize.scheduleResize()')
  assert.ok(composingIdx >= 0 && resizeIdx > composingIdx, 'isComposing guard must precede scheduleResize()')

  // P0-2: CSS layout containment on message scroll containers
  assert.match(shell, /\.cc-messages-area\s*\{[^}]*contain:\s*layout style;/s)
  assert.match(shell, /\.cc-messages-wrap\s*\{[^}]*contain:\s*layout style;/s)

  // P1-1: streaming auto-scroll uses instant + throttle; manual click uses smooth
  assert.match(shell, /function smartScrollToBottom\(chatId, smooth = false\)/)
  assert.match(shell, /STREAM_SCROLL_THROTTLE_MS\s*=\s*100/)
  assert.match(shell, /function handleScrollBottom\(\)\s*\{\s*smartScrollBottom\(null,\s*true\)/)

  // P2-1: beforeunload keeps sync draft save
  assert.match(shell, /addEventListener\('beforeunload',\s*persistActiveInputDraft\)/)

  // StatusBarMetrics locally manages 1s timer from thinkingStart prop
  const statusBar = read('packages/agent/src/components/agentCommon/components/StatusBarMetrics.vue')
  assert.match(statusBar, /thinkingStart:\s*\{\s*type:\s*Number,\s*default:\s*0\s*\}/)
  assert.match(statusBar, /localLiveDurationMs/)
})

// ── P1-1: useScrollBottom defaults to instant ──

test('P1-1: useScrollBottom defaults to instant behavior and preserves smooth when requested', () => {
  const calls = []
  const container = ref({
    scrollHeight: 1000,
    clientHeight: 400,
    scrollTop: 600,
    scrollTo(opts) { calls.push(opts) },
  })
  const hook = useScrollBottom(container)
  hook.scrollOrBump()
  hook.scrollToBottom(true)
  assert.deepEqual(calls, [
    { top: 1000, behavior: 'instant' },
    { top: 1000, behavior: 'smooth' },
  ])
})

// ── P1-3: useAnimatedNumber uses low-frequency stepped updates ──

test('P1-3: useAnimatedNumber converges in bounded low-frequency steps without rAF', async () => {
  let rafCalled = 0
  const prevRaf = globalThis.requestAnimationFrame
  globalThis.requestAnimationFrame = () => { rafCalled += 1; return 1 }
  try {
    const { display, update, reset } = useAnimatedNumber({ stepIntervalMs: 15, maxSteps: 3 })
    // First update snaps immediately
    update(100)
    assert.equal(display.value, 100)

    // Subsequent growth steps toward target
    update(400)
    assert.equal(rafCalled, 0, 'must not use 60fps requestAnimationFrame')
    assert.equal(display.value, 100, 'waits for first stepped interval')

    await new Promise(r => setTimeout(r, 80))
    assert.equal(display.value, 400, 'converges cleanly to exact real target')

    // Decrease snaps immediately
    update(50)
    assert.equal(display.value, 50)
    reset()
    assert.equal(display.value, 0)
  } finally {
    if (prevRaf === undefined) delete globalThis.requestAnimationFrame
    else globalThis.requestAnimationFrame = prevRaf
  }
})

// ── P1-4: taskPanelState ignores streaming assistant text chunks ──

test('P1-4: hydrateTaskStateFromMessages hits O(1) cache across streaming assistant text chunks and non-task tool output', () => {
  const tab = {
    messages: [
      { id: 'u1', role: 'user', text: 'do work' },
      { id: 't1', role: 'tool', toolName: 'TodoWrite', text: JSON.stringify({ todos: [{ content: 'A', status: 'in_progress' }] }) },
      { id: 'a1', role: 'assistant', text: 'Working' },
    ],
  }

  const first = hydrateTaskStateFromMessages(tab)
  assert.equal(first.hydrated, true)
  assert.equal(first.cached, false)

  // Simulate 50 streaming chunks appending to the trailing assistant message
  for (let i = 0; i < 50; i += 1) {
    tab.messages[2].text += ` chunk-${i}`
    const res = hydrateTaskStateFromMessages(tab)
    assert.equal(res.cached, true, `chunk ${i} must hit O(1) cache without re-scanning messages`)
    assert.equal(res.hydrated, false)
  }

  // Trailing non-task tool (Bash) streaming output also hits cache after initial push
  tab.messages.push({ id: 'b1', role: 'tool', toolName: 'Bash', text: '{"command":"ls"}', toolResultContent: 'a' })
  const onPush = hydrateTaskStateFromMessages(tab)
  assert.equal(onPush.cached, false)
  tab.messages[3].toolResultContent += '\nb\nc\nd'
  const onBashChunk = hydrateTaskStateFromMessages(tab)
  assert.equal(onBashChunk.cached, true, 'non-task tool output growth must not re-scan')

  // Trailing task tool update DOES re-hydrate
  tab.messages.push({
    id: 't2',
    role: 'tool',
    toolName: 'TodoWrite',
    text: JSON.stringify({ todos: [{ content: 'A', status: 'in_progress' }] }),
  })
  hydrateTaskStateFromMessages(tab)
  tab.messages[4].text = JSON.stringify({ todos: [{ content: 'A', status: 'completed' }, { content: 'B', status: 'in_progress' }] })
  const onTaskUpdate = hydrateTaskStateFromMessages(tab)
  assert.equal(onTaskUpdate.cached, false)
  assert.equal(onTaskUpdate.hydrated, true)
  assert.equal(tab.taskState.todos.length, 2)
})

// ── P1-5: OrchestratorPanel samples activityByKey instead of reactive deep message text tracking ──

test('P1-5: OrchestratorPanel samples activityByKey via shallowRef instead of reactive computed over chat.messages', () => {
  const source = read('packages/agent/src/components/agentCommon/OrchestratorPanel.vue')
  assert.doesNotMatch(source, /const activityByKey = computed\(/)
  assert.match(source, /const activityByKey = shallowRef\(new Map\(\)\)/)
  assert.match(source, /function sampleActivityByKey\(\)/)
})

// ── P2-1: useSessionDraft.persistActiveDraftAsync uses async IPC ──

test('P2-1: useSessionDraft.persistActiveDraftAsync uses async setSessionDraft rather than sync IPC', async () => {
  const prevWindow = globalThis.window
  let syncCalls = 0
  let asyncCalls = 0
  globalThis.window = {
    electronAPI: {
      setSessionDraftSync() { syncCalls += 1; return { ok: true } },
      async setSessionDraft() { asyncCalls += 1; return { ok: true } },
    },
  }
  try {
    const inputText = ref('draft text')
    const draft = useSessionDraft({
      inputText,
      getActiveChat: () => ({ sessionId: 'claude::s1' }),
    })
    await draft.persistActiveDraftAsync()
    assert.equal(asyncCalls, 1)
    assert.equal(syncCalls, 0)

    await draft.persistActiveDraftNow()
    assert.equal(syncCalls, 1)
  } finally {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
  }
})

// ── P2-2: useComposerAssist guards empty array resets ──

test('P2-2: useComposerAssist keeps stable empty array references during normal typing', () => {
  let text = ''
  const assist = useComposerAssist({
    commands: ref([{ cmd: '/compact', desc: 'compact' }]),
    getText: () => text,
    setText: v => { text = v },
    getCaret: () => text.length,
    getCwd: () => '/project',
    canAssist: () => true,
  })
  const initialSlashArr = assist.slashSuggestions.value
  const initialMentionArr = assist.mentionSuggestions.value

  for (const ch of 'hello world normal typing') {
    text += ch
    assist.onInput({ target: { selectionStart: text.length } })
  }
  assert.strictEqual(assist.slashSuggestions.value, initialSlashArr, 'empty slashSuggestions ref must not churn')
  assert.strictEqual(assist.mentionSuggestions.value, initialMentionArr, 'empty mentionSuggestions ref must not churn')
})

// ── P2-3: codeHub/index.vue removes redundant { deep: true } on unifiedTabs watcher ──

test('P2-3: codeHub/index.vue watches unifiedTabs without redundant deep traversal', () => {
  const codehub = read('packages/agent/src/components/codeHub/index.vue')
  const start = codehub.indexOf('[() => unifiedTabs.value, activeTabId]')
  assert.ok(start >= 0)
  const snippet = codehub.slice(start, start + 140)
  assert.doesNotMatch(snippet, /deep:\s*true/)
})
