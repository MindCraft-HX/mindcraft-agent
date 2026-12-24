import test from 'node:test'
import assert from 'node:assert/strict'
import { createApp, h, nextTick, reactive, ref, watch } from 'vue'

import { createAgentStreamComposable } from '../packages/agent/src/components/agentCommon/composables/createAgentStreamComposable.mjs'
import {
  checkStyle,
  checkTemplate,
  loadLocales,
  loadSfc,
  read,
  translateWith,
} from './helpers/sfc-ssr.mjs'

const locales = loadLocales()

const KEYFRAME_AUDIT_FILES = [
  'src/Main.vue',
  'packages/agent/src/components/codeHub/index.vue',
  'packages/agent/src/components/agentCommon/components/ProjectTabs.vue',
  'packages/agent/src/components/agentCommon/components/messages/MessageList.vue',
  'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue',
  'packages/agent/src/components/agentCommon/OrchestratorPanel.vue',
  'packages/agent/src/components/agentCommon/components/StatusBarMetrics.vue',
]

const FORBIDDEN_KEYFRAME_PROPS = new Set([
  'box-shadow',
  'background',
  'background-color',
  'background-position',
  'background-image',
  'background-size',
  'border',
  'border-color',
  'border-bottom-color',
  'border-top-color',
  'filter',
  'backdrop-filter',
  'width',
  'height',
])

const ALLOWED_COMPOSITED_PROPS = new Set(['opacity', 'transform'])

function extractKeyframesBlocks(cssText) {
  const cleaned = cssText.replace(/\/\*[\s\S]*?\*\//g, '')
  const blocks = []
  const re = /@(?:-webkit-)?keyframes\s+([A-Za-z0-9_-]+)\s*\{/g
  let match
  while ((match = re.exec(cleaned)) !== null) {
    const name = match[1]
    const openIdx = cleaned.indexOf('{', match.index)
    let depth = 0
    let endIdx = -1
    for (let i = openIdx; i < cleaned.length; i += 1) {
      if (cleaned[i] === '{') depth += 1
      else if (cleaned[i] === '}') {
        depth -= 1
        if (depth === 0) {
          endIdx = i
          break
        }
      }
    }
    assert.ok(endIdx > openIdx, `unbalanced @keyframes ${name}`)
    blocks.push({
      name,
      body: cleaned.slice(openIdx + 1, endIdx),
    })
  }
  return blocks
}

function extractKeyframeProperties(body) {
  const props = []
  const stopRe = /\{([^{}]*)\}/g
  let stopMatch
  while ((stopMatch = stopRe.exec(body)) !== null) {
    const declarations = stopMatch[1].split(';')
    for (const decl of declarations) {
      const trimmed = decl.trim()
      if (!trimmed) continue
      const colonIdx = trimmed.indexOf(':')
      if (colonIdx < 0) continue
      const prop = trimmed.slice(0, colonIdx).trim().toLowerCase()
      if (prop) props.push(prop)
    }
  }
  return props
}

// ── 1. @keyframes GPU Compositor Contract ──────────────────────────────────

test('all @keyframes across Main, CodeHub, ProjectTabs, MessageList and shared panels strictly animate only GPU-composited properties', () => {
  for (const relPath of KEYFRAME_AUDIT_FILES) {
    const { descriptor, source } = checkTemplate(relPath, `gpu-keyframes-${relPath}`)
    checkStyle(descriptor, relPath, `gpu-keyframes-${relPath}`)

    const styleCombined = (descriptor.styles || []).map(s => s.content).join('\n')
    const blocks = extractKeyframesBlocks(styleCombined)
    assert.ok(blocks.length > 0, `${relPath} should contain at least one @keyframes block to audit`)

    for (const block of blocks) {
      const props = extractKeyframeProperties(block.body)
      assert.ok(props.length > 0, `${relPath} @keyframes ${block.name} has declarations`)
      for (const prop of props) {
        assert.equal(
          FORBIDDEN_KEYFRAME_PROPS.has(prop),
          false,
          `${relPath} @keyframes ${block.name} must NOT animate non-composited property "${prop}"`,
        )
        assert.equal(
          ALLOWED_COMPOSITED_PROPS.has(prop),
          true,
          `${relPath} @keyframes ${block.name} animated "${prop}", expected only opacity or transform`,
        )
      }
    }

    // Preserve .task-done selector contract on tabs
    if (relPath.endsWith('codeHub/index.vue')) {
      assert.match(source, /\.codehub-tab\.task-done\b/)
    }
    if (relPath.endsWith('ProjectTabs.vue')) {
      assert.match(source, /\.project-tab\.task-done\b/)
    }
  }
})

// ── 2. Stream Kernel: 450ms Full item.updated Background Buffer & 32ms Foreground Throttle ──

function createStreamTestRig({
  activeChatIdRef,
  panelActiveRef,
  bgFlushIntervalMs = 450,
  fgFlushIntervalMs = 32,
}) {
  let idSeq = 0
  const itemHandlers = {
    mcp_tool_call: {
      toolName: item => item.tool || 'mcp_tool',
      baseProps: () => ({ expanded: false }),
      mergeProps: item => ({ text: item.progress || '', toolResultContent: item.output || '' }),
      status: (item, isFinal) => normalizeStatus(item.status, isFinal),
    },
    file_change: {
      toolName: 'file_change',
      baseProps: () => ({ expanded: false }),
      mergeProps: item => ({ text: item.patch || '', filePath: item.path || '' }),
      status: (item, isFinal) => normalizeStatus(item.status, isFinal),
    },
    read: {
      toolName: 'read_file',
      baseProps: () => ({ expanded: false }),
      mergeProps: item => ({ text: item.path || '', toolResultContent: item.content || '' }),
      status: (item, isFinal) => normalizeStatus(item.status, isFinal),
    },
    reasoning: {
      toolName: 'thinking',
      baseProps: () => ({ expanded: false }),
      mergeProps: item => ({ text: item.text || '' }),
      status: (item, isFinal) => normalizeStatus(item.status, isFinal),
    },
  }

  function normalizeStatus(status, isFinal) {
    if (status === 'failed') return 'error'
    if (status === 'completed') return 'done'
    return isFinal ? 'done' : 'running'
  }

  const fgTab = reactive({
    id: 'chat-fg',
    sessionId: 'sid-fg',
    messages: [],
    thinking: true,
    _awaitingDone: true,
    currentAssistantId: null,
  })
  const bgTab = reactive({
    id: 'chat-bg',
    sessionId: 'sid-bg',
    messages: [],
    thinking: true,
    _awaitingDone: true,
    currentAssistantId: null,
  })

  const tabs = ref([fgTab, bgTab])
  const projects = ref([{ id: 'proj-1', chats: [fgTab, bgTab] }])

  const stream = createAgentStreamComposable({
    tabs,
    projects,
    getActiveProjectId: () => 'proj-1',
    getActiveChatId: () => activeChatIdRef.value,
    isPanelActive: panelActiveRef,
    bgFlushIntervalMs,
    fgFlushIntervalMs,
    scrollBottom() {},
    saveHistory() {},
    nextMsgId: () => `msg-${++idSeq}`,
    isWriteTool: () => false,
    isEditTool: () => false,
    isBashTool: () => false,
    isReadTool: name => name === 'read_file',
    inferToolFailureFromText: () => false,
    createToolMessage: props => ({ id: `tool-${++idSeq}`, role: 'tool', ...props }),
    onNewMessage() {},
    trimMessages() {},
    runtime: {
      markStreamActivity(tab) { tab.thinking = true },
      markTerminalSeen() {},
      markAbortRequested() {},
      markTerminalErrorSeen() {},
      markDone(tab) { tab.thinking = false; tab._awaitingDone = false },
    },
    itemHandlers,
    getActivityLabel: name => `Running ${name}`,
    flashTaskbar() {},
    saveDelay: 60000,
  })

  return { fgTab, bgTab, stream }
}

test('background session receiving 50 mcp_tool_call / file_change / read item.updated + assistant deltas performs 0 reactive writes within 450ms and flushes in exact order', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })

  const activeChatId = ref('chat-fg')
  const panelActive = ref(true)
  const { bgTab, stream } = createStreamTestRig({
    activeChatIdRef: activeChatId,
    panelActiveRef: panelActive,
    bgFlushIntervalMs: 450,
    fgFlushIntervalMs: 32,
  })

  // Start initial tool cards before the 450ms burst
  stream.onAgentMessage({
    sessionId: 'sid-bg',
    msg: { type: 'item.started', _runId: 'r1', item: { id: 'mcp-1', type: 'mcp_tool_call', tool: 'orchestrate_status', progress: 'init' } },
  })
  stream.onAgentMessage({
    sessionId: 'sid-bg',
    msg: { type: 'item.started', _runId: 'r1', item: { id: 'fc-1', type: 'file_change', path: 'src/a.js', patch: 'p0' } },
  })

  // Track every reactive mutation on bgTab.messages and all message properties synchronously
  let bgReactiveWrites = 0
  const stopWatch = watch(
    () => bgTab.messages.map(m => `${m.id}:${m.role}:${m.status}:${m.text}:${m.toolResultContent || ''}:${m.filePath || ''}`).join('|'),
    () => { bgReactiveWrites += 1 },
    { flush: 'sync' },
  )

  try {
    // Send 50 high-frequency background events across mcp_tool_call, file_change, read (new via item.updated!), function_call, and assistant deltas
    let sentCount = 0
    for (let i = 1; i <= 12; i += 1) {
      stream.onAgentMessage({
        sessionId: 'sid-bg',
        msg: { type: 'item.updated', _runId: 'r1', item: { id: 'mcp-1', type: 'mcp_tool_call', tool: 'orchestrate_status', progress: `mcp-step-${i}`, output: `out-${i}` } },
      })
      sentCount += 1
    }
    for (let i = 1; i <= 12; i += 1) {
      stream.onAgentMessage({
        sessionId: 'sid-bg',
        msg: { type: 'item.updated', _runId: 'r1', item: { id: 'fc-1', type: 'file_change', path: 'src/a.js', patch: `patch-v${i}` } },
      })
      sentCount += 1
    }
    for (let i = 1; i <= 10; i += 1) {
      stream.onAgentMessage({
        sessionId: 'sid-bg',
        msg: { type: 'item.updated', _runId: 'r1', item: { id: 'read-1', type: 'read', path: 'src/b.js', content: `lines-1..${i * 10}` } },
      })
      sentCount += 1
    }
    for (let i = 1; i <= 6; i += 1) {
      stream.onAgentMessage({
        sessionId: 'sid-bg',
        msg: { type: 'item.updated', _runId: 'r1', item: { id: 'fn-1', call_id: 'fn-1', type: 'function_call', name: 'read_file', arguments: JSON.stringify({ path: `file-${i}.ts` }) } },
      })
      sentCount += 1
    }
    for (let i = 1; i <= 10; i += 1) {
      stream.onAgentMessage({
        sessionId: 'sid-bg',
        msg: { type: 'assistant', message: { content: [{ type: 'text', text: `seg${i};` }] } },
      })
      sentCount += 1
    }

    assert.equal(sentCount, 50)
    // Still inside the 450ms window (advance 400ms < 450ms): ZERO reactive writes!
    t.mock.timers.tick(400)
    assert.equal(bgReactiveWrites, 0, '450ms window must have 0 reactive writes on background session')
    assert.equal(bgTab.messages.length, 2, 'no new cards pushed before 450ms flush')
    assert.equal(bgTab.messages[0].text, 'init')
    assert.equal(bgTab.messages[1].text, 'p0')

    // Cross the 450ms boundary -> flushes in one batch with exact original sequence and final snapshots
    t.mock.timers.tick(50)
    assert.ok(bgReactiveWrites > 0, 'reactive state updates once 450ms timer flushes')
    assert.equal(bgTab.messages.length, 5)
    assert.deepEqual(
      bgTab.messages.map(m => [m.role, m.toolName || 'assistant']),
      [
        ['tool', 'orchestrate_status'],
        ['tool', 'file_change'],
        ['tool', 'read_file'],
        ['tool', 'read_file'],
        ['assistant', 'assistant'],
      ],
    )
    assert.equal(bgTab.messages[0].text, 'mcp-step-12')
    assert.equal(bgTab.messages[0].toolResultContent, 'out-12')
    assert.equal(bgTab.messages[1].text, 'patch-v12')
    assert.equal(bgTab.messages[2].toolResultContent, 'lines-1..100')
    assert.match(bgTab.messages[3].text, /file-6\.ts/)
    assert.equal(bgTab.messages[4].text, 'seg1;seg2;seg3;seg4;seg5;seg6;seg7;seg8;seg9;seg10;')

    // Boundary event (item.completed) flushes any subsequent buffered updates before completing
    bgReactiveWrites = 0
    stream.onAgentMessage({
      sessionId: 'sid-bg',
      msg: { type: 'item.updated', _runId: 'r1', item: { id: 'mcp-1', type: 'mcp_tool_call', tool: 'orchestrate_status', progress: 'pre-complete' } },
    })
    assert.equal(bgReactiveWrites, 0)
    stream.onAgentMessage({
      sessionId: 'sid-bg',
      msg: { type: 'item.completed', _runId: 'r1', item: { id: 'mcp-1', type: 'mcp_tool_call', tool: 'orchestrate_status', status: 'completed', progress: 'done-final', output: 'ok' } },
    })
    assert.equal(bgTab.messages[0].status, 'done')
    assert.equal(bgTab.messages[0].text, 'done-final')
  } finally {
    stopWatch()
    stream.dispose()
  }
})

test('foreground active session uses 32ms leading+trailing throttle: 0ms first-frame visibility and coalesced burst without loss', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })

  const activeChatId = ref('chat-fg')
  const panelActive = ref(true)
  const { fgTab, stream } = createStreamTestRig({
    activeChatIdRef: activeChatId,
    panelActiveRef: panelActive,
    bgFlushIntervalMs: 450,
    fgFlushIntervalMs: 32,
  })

  let fgReactiveWrites = 0
  const stopWatch = watch(
    () => fgTab.messages.map(m => `${m.id}:${m.status || ''}:${m.text}`).join('|'),
    () => { fgReactiveWrites += 1 },
    { flush: 'sync' },
  )

  try {
    // 1. Assistant leading chunk is visible synchronously in the same tick (0ms latency)
    stream.onAgentMessage({
      sessionId: 'sid-fg',
      msg: { type: 'assistant', message: { content: [{ type: 'text', text: 'Hello' }] } },
    })
    assert.equal(fgTab.messages.length, 1)
    assert.equal(fgTab.messages[0].text, 'Hello')
    assert.equal(fgReactiveWrites, 1)

    // 2. Burst of 15 chunks within the 32ms cooldown window causes 0 synchronous reactive writes
    for (let i = 1; i <= 15; i += 1) {
      stream.onAgentMessage({
        sessionId: 'sid-fg',
        msg: { type: 'assistant', message: { content: [{ type: 'text', text: `-${i}` }] } },
      })
    }
    assert.equal(fgReactiveWrites, 1, 'subsequent chunks inside 32ms window coalesce without reactive churn')
    assert.equal(fgTab.messages[0].text, 'Hello')

    // 3. At 32ms trailing edge, all 15 chunks flush in 1 single reactive write
    t.mock.timers.tick(32)
    assert.equal(fgReactiveWrites, 2)
    assert.equal(fgTab.messages[0].text, 'Hello-1-2-3-4-5-6-7-8-9-10-11-12-13-14-15')

    // Let cooldown settle cleanly
    t.mock.timers.tick(32)

    // 4. Same-item.id item.updated also uses leading + trailing 32ms throttle
    stream.onAgentMessage({
      sessionId: 'sid-fg',
      msg: { type: 'item.started', _runId: 'r1', item: { id: 'fc-fg', type: 'file_change', path: 'a.ts', patch: 'v0' } },
    })
    const writesAfterStart = fgReactiveWrites

    // First item.updated lands immediately (leading edge)
    stream.onAgentMessage({
      sessionId: 'sid-fg',
      msg: { type: 'item.updated', _runId: 'r1', item: { id: 'fc-fg', type: 'file_change', path: 'a.ts', patch: 'v1' } },
    })
    assert.equal(fgTab.messages[1].text, 'v1')
    assert.equal(fgReactiveWrites, writesAfterStart + 1)

    // Next 10 item.updated for same item.id within 32ms coalesce (0 writes)
    for (let i = 2; i <= 11; i += 1) {
      stream.onAgentMessage({
        sessionId: 'sid-fg',
        msg: { type: 'item.updated', _runId: 'r1', item: { id: 'fc-fg', type: 'file_change', path: 'a.ts', patch: `v${i}` } },
      })
    }
    assert.equal(fgReactiveWrites, writesAfterStart + 1)
    assert.equal(fgTab.messages[1].text, 'v1')

    t.mock.timers.tick(32)
    assert.equal(fgReactiveWrites, writesAfterStart + 2)
    assert.equal(fgTab.messages[1].text, 'v11')
  } finally {
    stopWatch()
    stream.dispose()
  }
})

// ── 3. Polling Storm Elimination & Hidden Panel Timer Suppression ──────────

test('CliAgentPanelShell eliminates 5s orchProbeTimer global polling and scopes event-driven probes by project cwd', () => {
  const shellSource = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.doesNotMatch(shellSource, /\borchProbeTimer\b/, '5s global orchProbeTimer must be deleted')
  assert.doesNotMatch(shellSource, /orchestratorPanelSnapshot\?\.\(['"]['"]\)/, 'must never poll orchestratorPanelSnapshot with empty string')
  assert.match(shellSource, /orchestratorPanelSnapshot\?\.\(cwd\)/, 'must pass activeProject cwd to orchestratorPanelSnapshot')
  assert.match(shellSource, /ORCH_PROBE_THROTTLE_MS\s*=\s*1500/, 'event-driven probe uses 1.5s throttle')
  assert.match(shellSource, /if\s*\(topDockExpanded\.value\)\s*return/, 'skips duplicate probe when TopDock OrchestratorPanel is expanded')
  assert.match(shellSource, /<OrchestratorPanel[\s\S]*?:panel-active="isPanelActive"[\s\S]*?:expanded="topDockExpanded"[\s\S]*?@count="onOrchestratorPanelCount"[\s\S]*?@running-count="n => orchRunningCount = n"/)
  assert.match(shellSource, /<StatusBarMetrics[\s\S]*?:panel-active="isPanelActive"/)
})

test('StatusBarMetrics does not start 1s duration interval when panelActive=false and immediately aligns when activated', async () => {
  const STATUS_BAR = 'packages/agent/src/components/agentCommon/components/StatusBarMetrics.vue'
  const modelDisplayModule = await import('../packages/agent/src/components/agentCommon/utils/modelDisplay.mjs')
  const animatedModule = await import('../packages/agent/src/components/agentCommon/composables/useAnimatedNumber.js')

  const { component } = loadSfc(STATUS_BAR, 'perf-status-bar-timer', {
    'vue-i18n': { useI18n: () => ({ t: translateWith(locales, 'zh') }) },
    '../composables/useAnimatedNumber.js': animatedModule,
    '../utils/modelDisplay.mjs': modelDisplayModule,
  })

  const activeIntervals = new Set()
  const origSetInterval = globalThis.setInterval
  const origClearInterval = globalThis.clearInterval
  let fakeTimerId = 100
  globalThis.setInterval = (fn, ms) => {
    const id = ++fakeTimerId
    activeIntervals.add({ id, fn, ms })
    return id
  }
  globalThis.clearInterval = (id) => {
    for (const item of activeIntervals) {
      if (item.id === id) activeIntervals.delete(item)
    }
  }

  const panelActive = ref(false)
  const startedAt = Date.now() - 12000
  const metrics = reactive({
    model: 'claude-sonnet-4-5',
    thinking: true,
    inputTokens: 500,
    outputTokens: 120,
    cacheReadTokens: 0,
    durationMs: 0,
  })

  let renderedVNode = null
  const Host = {
    setup() {
      return () => {
        renderedVNode = h(component, {
          metrics,
          thinkingStart: startedAt,
          panelActive: panelActive.value,
        })
        return renderedVNode
      }
    },
  }

  // Mount in lightweight stub element-free render via Vue SSR / custom renderer
  const { createRenderer } = await import('vue')
  const renderer = createRenderer({
    createElement: tag => ({ tag, children: [], props: {}, text: '' }),
    createText: text => ({ text }),
    createComment: text => ({ comment: text }),
    setText: (node, text) => { node.text = text },
    setElementText: (node, text) => { node.text = text },
    insert: (child, parent) => { if (parent?.children) parent.children.push(child) },
    remove: () => {},
    patchProp: (el, key, _prev, next) => { el.props[key] = next },
    parentNode: () => null,
    nextSibling: () => null,
  })

  const root = { tag: 'root', children: [], props: {} }
  const app = renderer.createApp(Host)

  try {
    app.mount(root)
    assert.equal(activeIntervals.size, 0, 'StatusBarMetrics must not start 1s timer while panelActive=false')

    // Activate panel -> immediately computes Date.now() - thinkingStart (>= 12s) and starts 1s timer
    panelActive.value = true
    await nextTick()
    assert.equal(activeIntervals.size, 1, 'StatusBarMetrics starts 1s timer when panelActive becomes true')
    const collectText = (node) => {
      if (!node) return ''
      if (typeof node.text === 'string' && node.text) return node.text
      return (node.children || []).map(collectText).join('')
    }
    assert.match(collectText(root), /1[2-9]s/, 'immediately aligns elapsed duration on panel activation without 1s lag')

    // Hide panel again -> immediately clears 1s interval
    panelActive.value = false
    await nextTick()
    assert.equal(activeIntervals.size, 0, 'StatusBarMetrics pauses 1s timer when panelActive returns to false')
  } finally {
    app.unmount()
    globalThis.setInterval = origSetInterval
    globalThis.clearInterval = origClearInterval
  }
})

test('OrchestratorPanel does not start 3s pollTimer or 1s elapsedTimer when panelActive=false or expanded=false, and refreshes immediately on activation', async () => {
  const ORCH_PANEL = 'packages/agent/src/components/agentCommon/OrchestratorPanel.vue'
  const capabilitiesModule = await import('../packages/agent/src/components/agentCommon/runtime/providerCapabilities.mjs')
  const modelDisplayModule = await import('../packages/agent/src/components/agentCommon/utils/modelDisplay.mjs')
  const orchestratorCardModule = await import('../packages/agent/src/components/agentCommon/components/messages/tools/orchestratorCard.mjs')

  const { component } = loadSfc(ORCH_PANEL, 'perf-orch-panel-timer', {
    './runtime/providerCapabilities.mjs': capabilitiesModule,
    './utils/modelDisplay.mjs': modelDisplayModule,
    './components/messages/tools/orchestratorCard.mjs': orchestratorCardModule,
  })

  const activeIntervals = new Map()
  const origSetInterval = globalThis.setInterval
  const origClearInterval = globalThis.clearInterval
  const prevWindow = globalThis.window
  const prevDocument = globalThis.document

  let fakeTimerId = 500
  globalThis.setInterval = (fn, ms) => {
    const id = ++fakeTimerId
    activeIntervals.set(id, { fn, ms })
    return id
  }
  globalThis.clearInterval = (id) => {
    activeIntervals.delete(id)
  }

  const snapshotCalls = []
  const visibilityListeners = new Set()
  const docStub = {
    hidden: false,
    addEventListener(type, fn) { if (type === 'visibilitychange') visibilityListeners.add(fn) },
    removeEventListener(type, fn) { if (type === 'visibilitychange') visibilityListeners.delete(fn) },
  }
  globalThis.document = docStub
  globalThis.window = {
    electronAPI: {
      async orchestratorPanelSnapshot(cwd) {
        snapshotCalls.push(cwd)
        return [{ provider: 'claude', chatKey: 'c-1', title: 'Worker 1', running: true, cwd }]
      },
    },
  }

  const panelActive = ref(false)
  const expanded = ref(true)
  const emittedCounts = []

  const { createRenderer } = await import('vue')
  const renderer = createRenderer({
    createElement: tag => ({ tag, children: [], props: {}, text: '' }),
    createText: text => ({ text }),
    createComment: text => ({ comment: text }),
    setText: (node, text) => { node.text = text },
    setElementText: (node, text) => { node.text = text },
    insert: (child, parent) => { if (parent?.children) parent.children.push(child) },
    remove: () => {},
    patchProp: (el, key, _prev, next) => { el.props[key] = next },
    parentNode: () => null,
    nextSibling: () => null,
  })

  const Host = {
    setup() {
      return () => h(component, {
        cwd: 'D:/proj-alpha',
        activeChatKey: 'commander-1',
        chats: [],
        panelActive: panelActive.value,
        expanded: expanded.value,
        onCount: n => emittedCounts.push(n),
      })
    },
  }

  const root = { tag: 'root', children: [], props: {} }
  const app = renderer.createApp(Host)
  app.config.globalProperties.$t = key => key

  try {
    app.mount(root)
    await nextTick()
    assert.equal(activeIntervals.size, 0, 'no background pollTimer or elapsedTimer when panelActive=false')
    assert.equal(snapshotCalls.length, 0, 'no snapshot IPC call when mounted hidden')

    // Activate panel -> immediate snapshot refresh + starts 3s pollTimer and 1s elapsedTimer
    panelActive.value = true
    await nextTick()
    await Promise.resolve()
    assert.deepEqual(snapshotCalls, ['D:/proj-alpha'])
    assert.equal(activeIntervals.size, 2, 'starts 3s pollTimer + 1s elapsedTimer when active and expanded')
    assert.deepEqual(emittedCounts, [0, 1], 'immediate empty count initializes the tab; the first snapshot then publishes its real count')

    // Collapse TopDock (expanded=false) -> clears both timers immediately
    expanded.value = false
    await nextTick()
    assert.equal(activeIntervals.size, 0, 'stops timers when collapsed')

    // Expand again -> immediate snapshot refresh + restarts timers
    expanded.value = true
    await nextTick()
    await Promise.resolve()
    assert.equal(snapshotCalls.length, 2)
    assert.equal(activeIntervals.size, 2)

    // Document becomes hidden -> visibilitychange stops timers; restoring visibility refreshes immediately
    docStub.hidden = true
    for (const fn of visibilityListeners) fn()
    assert.equal(activeIntervals.size, 0, 'stops timers when document is hidden')

    docStub.hidden = false
    for (const fn of visibilityListeners) fn()
    await Promise.resolve()
    assert.equal(snapshotCalls.length, 3, 'refreshes immediately when document visibility restores')
    assert.equal(activeIntervals.size, 2)
  } finally {
    app.unmount()
    assert.equal(activeIntervals.size, 0, 'all timers cleaned up on unmount')
    globalThis.setInterval = origSetInterval
    globalThis.clearInterval = origClearInterval
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
    if (prevDocument === undefined) delete globalThis.document
    else globalThis.document = prevDocument
  }
})
