import test from 'node:test'
import assert from 'node:assert/strict'
import { createApp, createRenderer, computed, h, inject, nextTick, reactive, ref, shallowRef, watch } from 'vue'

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
  'packages/agent/src/components/agentCommon/components/StatusBarMetrics.vue',
]

// 指挥舱面板自 Mission Control 起零 @keyframes（耗时 / 进度全靠 1s tick + width 过渡），不进「至少一块可审计
// @keyframes」的名单，改为单独断言其 @keyframes 数量严格为 0。
const ZERO_KEYFRAME_FILES = [
  'packages/agent/src/components/agentCommon/OrchestratorPanel.vue',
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

  // 零 @keyframes 契约：这些文件不得再引入任何关键帧动画（含循环 / 非合成属性）
  for (const relPath of ZERO_KEYFRAME_FILES) {
    const { descriptor, source } = checkTemplate(relPath, `gpu-keyframes-zero-${relPath}`)
    checkStyle(descriptor, relPath, `gpu-keyframes-zero-${relPath}`)
    const styleCombined = (descriptor.styles || []).map(s => s.content).join('\n')
    assert.equal(
      extractKeyframesBlocks(styleCombined).length,
      0,
      `${relPath} @keyframes blocks must be exactly 0`,
    )
    assert.equal((source.match(/@keyframes/g) || []).length, 0, `${relPath} source must not contain @keyframes`)
    assert.doesNotMatch(source, /animation\s*:[^;}]*infinite/, `${relPath} must not loop animations forever`)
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

// ── 4. Collapsed TopDock ETA (Mission Control: 顶栏从未展开也要有「预计还需」) ────

const ORCH_SHELL_SFC = 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'
const TOP_DOCK_SFC = 'packages/agent/src/components/agentCommon/TopDock.vue'
const ETA_NOW = 1_769_000_000_000

function collectNodeText(node) {
  if (!node || typeof node !== 'object' || node.comment) return ''
  if (node.text) return node.text
  return (node.children || []).map(collectNodeText).join('')
}

function findNodes(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (predicate(node)) out.push(node)
  for (const child of node.children || []) findNodes(child, predicate, out)
  return out
}

const classTokens = node => String(node.props?.class || '').split(/\s+/)
// 同级子节点之间以空格拼接（视觉间距由 CSS gap 提供）
const nodeText = node => (node.text ? node.text : (node.children || []).filter(child => !child.comment).map(collectNodeText).join(' '))
const dockTabTexts = root => findNodes(root, node => classTokens(node).includes('top-dock__tab')).map(node => nodeText(node).replace(/\s+/g, ' ').trim())
const dockEtaPills = root => findNodes(root, node => classTokens(node).includes('top-dock__eta'))

function mountWithStubRenderer(renderHost) {
  // 与本文件其余用例相同的无 DOM 渲染桩，但如实维护父子关系：
  // TopDock 根节点是 v-if（tabs 为空时是注释节点），tabs 由空变非空时整棵根树要换掉，桩必须找得到宿主。
  const renderer = createRenderer({
    createElement: tag => ({ tag, children: [], props: {}, text: '' }),
    createText: text => ({ text, children: [], props: {} }),
    createComment: () => ({ comment: true, children: [], props: {} }),
    setText: (node, text) => { node.text = text },
    setElementText: (node, text) => { node.text = text },
    insert: (child, parent) => {
      if (!parent?.children) return
      child.parent = parent
      if (!parent.children.includes(child)) parent.children.push(child)
    },
    remove: (child) => {
      const siblings = child?.parent?.children
      const index = siblings ? siblings.indexOf(child) : -1
      if (index >= 0) siblings.splice(index, 1)
    },
    patchProp: (el, key, _prev, next) => { el.props[key] = next },
    parentNode: node => node?.parent || null,
    nextSibling: () => null,
  })
  const root = { tag: 'root', children: [], props: {} }
  const app = renderer.createApp({ setup: () => () => h('host', null, [renderHost()]) })
  return { app, root }
}

/** 可控时钟 + 可控 setInterval（与 orchestrator-eta 用例同脚手架），返回心跳表。 */
function useEtaClock(t, startMs = ETA_NOW) {
  const clock = { now: startMs }
  t.mock.method(Date, 'now', () => clock.now)
  const intervals = new Map()
  let timerSeq = 1000
  t.mock.method(globalThis, 'setInterval', (fn, ms) => {
    const id = ++timerSeq
    intervals.set(id, { fn, ms })
    return id
  })
  t.mock.method(globalThis, 'clearInterval', id => intervals.delete(id))
  return { clock, intervals }
}

/** 截出壳层 orchDockEtaLabel / orchDockTabs（真实 computed 驱动），不挂载 5000+ 行的整个 SFC。 */
function loadShellOrchDockTabs(lang, {
  orchRunningCount, orchProbedRows, orchActivityCount = ref(1), topDockExpanded = ref(false),
}) {
  const shellSource = read(ORCH_SHELL_SFC)
  const start = shellSource.indexOf('function orchDockEtaLabel(nowMs) {')
  const end = shellSource.indexOf('const dockTabs = computed(() => {')
  assert.ok(start > 0 && end > start, 'CliAgentPanelShell 折叠态 ETA 边界必须存在')
  return new Function(
    'computed', 't', 'orchRunningCount', 'orchProbedRows', 'orchEnabled', 'orchActivityCount', 'topDockExpanded',
    `${shellSource.slice(start, end)}\nreturn { orchDockEtaLabel, orchDockTabs }`,
  )(
    computed, translateWith(loadLocales(), lang),
    orchRunningCount, orchProbedRows, ref(true), orchActivityCount, topDockExpanded,
  )
}

test('CliAgentPanelShell feeds the collapsed (never-expanded) TopDock with an ETA pill from probed rows; the 1s heartbeat runs only while estimable sessions run', async (t) => {
  const { clock, intervals } = useEtaClock(t)
  const locales = loadLocales()

  // 双语词条齐备且与 OrchestratorPanel / ToolOrchestrator 的组件内兜底逐字一致
  for (const [key, zh, en] of [
    ['orchPanelEta', '预计 ~{range}m', 'Est. ~{range}m'],
    ['orchPanelEtaOvertime', '已超出预估 · 仍在执行', 'Past estimate · still running'],
    ['orchPanelEtaTitle', '预期作业时间参考', 'Estimated job time, for reference'],
    ['orchPanelEtaTitleCalibrated', '已结合近期同模型实测耗时校准', 'Calibrated with recent measured runs of the same model'],
    ['orchPanelEtaSummary', '预计还需 ~{n}m', 'Est. ~{n}m left'],
    ['orchPanelEtaSummaryOvertime', '已超出预估', 'Past estimate'],
    ['orchPanelLastDuration', '上轮耗时 {duration}', 'Last run {duration}'],
  ]) {
    assert.equal(locales.zh.agent[key], zh, `zh-CN agent.${key}`)
    assert.equal(locales.en.agent[key], en, `en agent.${key}`)
  }
  assert.equal(locales.zh.orchestratorCard.etaTitle, '预期作业时间参考')
  assert.equal(locales.en.orchestratorCard.etaTitle, 'Estimated job time, for reference')
  assert.equal(locales.zh.orchestratorCard.etaTitleCalibrated, '已结合近期同模型实测耗时校准')
  assert.equal(locales.en.orchestratorCard.etaTitleCalibrated, 'Calibrated with recent measured runs of the same model')

  // 源码契约：探测到的编排行以 shallowRef 持有（只换引用、不深追踪），并作为函数型 subLabel 交给会话 tab
  const shellSource = read(ORCH_SHELL_SFC)
  assert.match(shellSource, /const orchProbedRows = shallowRef\(\[\]\)/)
  assert.doesNotMatch(shellSource, /const orchProbedRows = ref\(/, '行快照只换引用，不深追踪')
  assert.match(shellSource, /orchProbedRows\.value = visibleList/, 'probeOrchActivity 保存过滤自身后的编排行')
  assert.match(shellSource, /subLabel: orchDockEtaLabel/)
  assert.match(
    shellSource,
    /if\s*\(topDockExpanded\.value\)\s*return[\s\S]{0,200}orchestratorPanelSnapshot\?\.\(cwd\)[\s\S]{0,600}orchProbedRows\.value = visibleList/,
    '展开态零重复 IPC；折叠态探测结果落到 orchProbedRows',
  )

  // A 上限 5min 已跑 1min；B 上限 8min 已跑 10s → 整体取最大 ~8m
  const runningA = { provider: 'claude', chatKey: 'session-a', title: 'A', running: true, cwd: 'D:/proj', runStartedAt: ETA_NOW - 60_000, eta: { estimatedSeconds: 240, minMinutes: 3, maxMinutes: 5, calibratedCount: 0 }, lastDurationMs: 0 }
  const runningB = { provider: 'codex', chatKey: 'codex-session-b', title: 'B', running: true, cwd: 'D:/proj', runStartedAt: ETA_NOW - 10_000, eta: { estimatedSeconds: 384, minMinutes: 5, maxMinutes: 8, calibratedCount: 0 }, lastDurationMs: 0 }
  const idle = { provider: 'claude', chatKey: 'session-idle', title: 'D', running: false, cwd: 'D:/proj', runStartedAt: 0, eta: null, lastDurationMs: 75_000 }
  const noEta = { provider: 'claude', chatKey: 'session-noeta', title: 'E', running: true, cwd: 'D:/proj', runStartedAt: ETA_NOW - 5_000, eta: null, lastDurationMs: 0 }

  const orchRunningCount = ref(0)
  const orchProbedRows = shallowRef([])
  const orchActivityCount = ref(0)
  const topDockExpanded = ref(false)
  const { orchDockTabs } = loadShellOrchDockTabs('zh', { orchRunningCount, orchProbedRows, orchActivityCount, topDockExpanded })

  // 无编排活动：连会话 tab 都没有
  assert.deepEqual(orchDockTabs.value, [])

  orchActivityCount.value = 1
  orchProbedRows.value = [idle]
  const sessionsTab = orchDockTabs.value[0]
  assert.equal(sessionsTab.key, 'sessions')
  assert.equal(sessionsTab.accent, true)
  assert.equal(sessionsTab.badge, '')
  assert.equal(typeof sessionsTab.subLabel, 'function', 'subLabel 是按秒求值的函数')
  assert.equal(sessionsTab.subLabel(ETA_NOW), '', '无运行 → 空串')
  orchRunningCount.value = 1
  orchProbedRows.value = [noEta]
  assert.equal(orchDockTabs.value[0].subLabel(ETA_NOW), '', '运行中但无可估时 → 不编造预期')

  // 并行取剩余上限最大值；向上取整到分钟且至少 1 分钟；全部超出 → 已超出预估
  orchProbedRows.value = [runningA, runningB, idle]
  orchRunningCount.value = 2
  const subLabel = orchDockTabs.value[0].subLabel
  assert.equal(subLabel(ETA_NOW), '预计还需 ~8m')
  assert.equal(subLabel(ETA_NOW + 5 * 60_000), '预计还需 ~3m', 'A 已超出、B 未超出 → 整体仍可估')
  assert.equal(subLabel(ETA_NOW + 7 * 60_000 + 40_000), '预计还需 ~1m', '向上取整且至少 1 分钟')
  assert.equal(subLabel(ETA_NOW + 10 * 60_000), '已超出预估')
  assert.equal(orchDockTabs.value[0].badge, '2')
  assert.equal(orchDockTabs.value[0].subLabel, subLabel, 'tab 对象里的函数引用稳定（不随探测逐次重建）')
  // 展开态：探测已暂停（零重复 IPC），手里的行是展开前的旧数据 → 让位给 <OrchestratorPanel> 的实时闭包
  topDockExpanded.value = true
  assert.equal(orchDockTabs.value[0].subLabel(ETA_NOW), '', '展开态不与面板的实时闭包争抢')
  topDockExpanded.value = false
  assert.equal(orchDockTabs.value[0].subLabel(ETA_NOW), '预计还需 ~8m', '折叠后恢复续算')
  // 英文同一口径
  const enDock = loadShellOrchDockTabs('en', { orchRunningCount, orchProbedRows })
  assert.equal(enDock.orchDockTabs.value[0].subLabel(ETA_NOW), 'Est. ~8m left')
  assert.equal(enDock.orchDockTabs.value[0].subLabel(ETA_NOW + 10 * 60_000), 'Past estimate')

  // TopDock：顶栏从未展开（<OrchestratorPanel> 尚未挂载），父级函数型 subLabel 直接驱动胶囊与 1s 心跳
  const { component: TopDock } = loadSfc(TOP_DOCK_SFC, 'topdock-collapsed-eta')
  const { app, root } = mountWithStubRenderer(() => h(TopDock, {
    tabs: orchDockTabs.value, activeKey: 'sessions', collapsed: true,
  }))
  try {
    orchActivityCount.value = 0
    orchProbedRows.value = []
    orchRunningCount.value = 0
    app.mount(root)
    await nextTick()
    assert.equal(findNodes(root, node => classTokens(node).includes('top-dock')).length, 0, '无编排活动：整个顶栏不渲染')
    assert.equal(intervals.size, 0, '无编排活动：零定时器')

    // 有运行但无可估时：只有运行徽标、无胶囊、零定时器
    orchActivityCount.value = 1
    orchProbedRows.value = [noEta]
    orchRunningCount.value = 1
    await nextTick()
    assert.deepEqual(dockTabTexts(root), ['会话控制台 1'])
    assert.equal(dockEtaPills(root).length, 0)
    assert.equal(intervals.size, 0, '运行中但无可估时 → 零定时器')

    // 可估时运行：胶囊出现 + 恰好一个 1s 心跳
    orchProbedRows.value = [runningA, runningB, idle]
    orchRunningCount.value = 2
    await nextTick()
    assert.deepEqual(dockTabTexts(root), ['会话控制台 2 预计还需 ~8m'])
    assert.equal(dockEtaPills(root)[0].props.title, '预计还需 ~8m')
    assert.equal(intervals.size, 1, '仅函数型副标签算得出文案时启动 1s 心跳')
    const heartbeat = [...intervals.values()][0]
    assert.equal(heartbeat.ms, 1000)

    // 心跳按秒续算剩余时间
    clock.now += 5 * 60_000
    heartbeat.fn()
    await nextTick()
    assert.deepEqual(dockTabTexts(root), ['会话控制台 2 预计还需 ~3m'])

    // 全部超出但仍在运行：显示「已超出预估」，心跳保持
    clock.now += 5 * 60_000
    heartbeat.fn()
    await nextTick()
    assert.deepEqual(dockTabTexts(root), ['会话控制台 2 已超出预估'])
    assert.equal(intervals.size, 1)

    // 运行数归零：徽标与胶囊同时消失，心跳停表（无编排运行时零定时器）
    orchRunningCount.value = 0
    orchProbedRows.value = [idle]
    await nextTick()
    await nextTick()
    assert.deepEqual(dockTabTexts(root), ['会话控制台'])
    assert.equal(dockEtaPills(root).length, 0)
    assert.equal(intervals.size, 0)

    // 再次出现可估时运行：心跳自动恢复
    clock.now = ETA_NOW + 7 * 60_000 + 40_000
    orchRunningCount.value = 1
    orchProbedRows.value = [runningB]
    await nextTick()
    assert.deepEqual(dockTabTexts(root), ['会话控制台 1 预计还需 ~1m'])
    assert.equal(intervals.size, 1)
  } finally {
    app.unmount()
  }
  assert.equal(intervals.size, 0, '卸载后不残留定时器')
})

test('TopDock hides the ETA pill and keeps zero timers for an accent tab whose running-count badge is empty, even with a stale panel closure', async (t) => {
  const { intervals } = useEtaClock(t)
  const { component: TopDock } = loadSfc(TOP_DOCK_SFC, 'topdock-accent-no-badge')
  let setTabMeta = null
  const Child = { setup() { setTabMeta = inject('topDockSetTabMeta', null); return () => h('child-panel') } }
  const { app, root } = mountWithStubRenderer(() => h(TopDock, {
    tabs: [{ key: 'sessions', label: '会话控制台', badge: '', accent: true }],
    activeKey: 'sessions',
    collapsed: false,
  }, { default: () => h(Child) }))
  try {
    app.mount(root)
    await nextTick()
    assert.equal(typeof setTabMeta, 'function')
    // 面板卸载前留下的有界闭包（运行数已归零）：胶囊不显示、不起心跳
    setTabMeta('sessions', { subLabel: () => '预计还需 ~3m' })
    await nextTick()
    assert.deepEqual(dockTabTexts(root), ['会话控制台'])
    assert.equal(dockEtaPills(root).length, 0)
    assert.equal(intervals.size, 0, '运行数为 0：零定时器')

    // 非函数型（字符串）副标签不占心跳
    const stringDock = mountWithStubRenderer(() => h(TopDock, {
      tabs: [{ key: 'background', label: '后台任务', subLabel: '预计还需 ~9m' }],
      collapsed: true,
    }))
    try {
      stringDock.app.mount(stringDock.root)
      await nextTick()
      assert.deepEqual(dockTabTexts(stringDock.root), ['后台任务 预计还需 ~9m'])
      assert.equal(intervals.size, 0, '静态字符串副标签不需要心跳')
    } finally {
      stringDock.app.unmount()
    }
  } finally {
    app.unmount()
  }
  assert.equal(intervals.size, 0)
})

test('TopDock prefers the panel subLabel and falls back to the shell function once the panel closure yields nothing (expand → collapse)', async (t) => {
  const { intervals } = useEtaClock(t)
  const { component: TopDock } = loadSfc(TOP_DOCK_SFC, 'topdock-panel-first')
  let setTabMeta = null
  const Child = { setup() { setTabMeta = inject('topDockSetTabMeta', null); return () => h('child-panel') } }
  const shellText = ref('预计还需 ~8m')
  const shellSubLabel = () => shellText.value
  const { app, root } = mountWithStubRenderer(() => h(TopDock, {
    // 顶栏从未展开：只有壳层函数
    tabs: [{ key: 'sessions', label: '会话控制台', badge: '2', accent: true, subLabel: shellSubLabel }],
    activeKey: 'sessions',
    collapsed: false,
  }, { default: () => h(Child) }))
  try {
    app.mount(root)
    await nextTick()
    assert.deepEqual(dockTabTexts(root), ['会话控制台 2 预计还需 ~8m'])
    assert.equal(intervals.size, 1)

    // 面板挂载并推送实时闭包：面板优先
    setTabMeta('sessions', { subLabel: () => '预计还需 ~3m' })
    await nextTick()
    assert.deepEqual(dockTabTexts(root), ['会话控制台 2 预计还需 ~3m'])

    // 面板卸载后留下的有界闭包过期隐去（求值为空）：回落壳层函数，而不是把胶囊一起吞掉
    setTabMeta('sessions', { subLabel: () => '' })
    await nextTick()
    assert.deepEqual(dockTabTexts(root), ['会话控制台 2 预计还需 ~8m'])
    assert.equal(intervals.size, 1, '壳层函数仍需按秒续算')

    // 壳层函数也算不出文案（无可估时运行）：胶囊隐去、心跳停表
    shellText.value = ''
    await nextTick()
    await nextTick()
    assert.deepEqual(dockTabTexts(root), ['会话控制台 2'])
    assert.equal(intervals.size, 0)

    // 壳层重新拿到可估时运行：心跳自动恢复
    shellText.value = '已超出预估'
    await nextTick()
    assert.deepEqual(dockTabTexts(root), ['会话控制台 2 已超出预估'])
    assert.equal(intervals.size, 1)

    // 字符串型副标签：面板字符串优先于 props 来源，且显示静态字符串时不占心跳
    shellText.value = '壳层文本'
    setTabMeta('sessions', { subLabel: '面板文本' })
    await nextTick()
    await nextTick()
    assert.deepEqual(dockTabTexts(root), ['会话控制台 2 面板文本'])
    assert.equal(intervals.size, 0, '静态字符串副标签不需要心跳（被它遮住的壳层函数也不空转）')
    setTabMeta('sessions', null)
    await nextTick()
    assert.deepEqual(dockTabTexts(root), ['会话控制台 2 壳层文本'])
    assert.equal(intervals.size, 1, '壳层函数重新胜出 → 心跳恢复')
  } finally {
    app.unmount()
  }
  assert.equal(intervals.size, 0)
})
