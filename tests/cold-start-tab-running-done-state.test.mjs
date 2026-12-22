import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { ref } from 'vue'

import { useClaudeHistory } from '../packages/agent/src/components/claudeCode/composables/useClaudeHistory.js'
import { useCodexHistory } from '../packages/agent/src/components/codeX/composables/useCodexHistory.js'
import { useAntigravityHistory } from '../packages/agent/src/components/antigravity/composables/useAntigravityHistory.js'
import { useCodebuddyHistory } from '../packages/agent/src/components/codeBuddy/composables/useCodebuddyHistory.js'
import { buildPersistableCodexChat, restoreCodexActiveRuns } from '../packages/agent/src/components/codeX/utils/codexRuntimeState.mjs'
import { buildPersistableAntigravityChat, restoreAntigravityActiveRuns } from '../packages/agent/src/components/antigravity/utils/runtimeState.mjs'
import { buildPersistableCodebuddyChat, restoreCodebuddyActiveRuns } from '../packages/agent/src/components/codeBuddy/utils/codebuddyRuntimeState.mjs'
import { buildPersistableClaudeChat, restoreClaudeActiveRuns } from '../packages/agent/src/components/claudeCode/utils/claudeRuntimeState.mjs'
import { useSessionIndex } from '../packages/agent/src/components/codeHub/useSessionIndex.mjs'
import { computeCodeHubRunningCount, hasCodeHubRunning } from '../packages/agent/src/components/codeHub/runningState.mjs'
import { buildProjectTabSummary } from '../packages/agent/src/components/agentCommon/utils/projectTabSummary.mjs'
import { createAgentStreamComposable } from '../packages/agent/src/components/agentCommon/composables/createAgentStreamComposable.mjs'
import { read } from './helpers/sfc-ssr.mjs'

const require = createRequire(import.meta.url)
const { __test__: sessionIndexLoader } = require('../packages/agent/electron/codehubSessionIndex.js')

function makeRestoredChat(c, messages) {
  return {
    ...c,
    thinking: false,
    _awaitingDone: false,
    _thinkingStart: null,
    messages: Array.isArray(messages) ? messages : [],
  }
}

test('buildPersistable*Chat strips thinking, _awaitingDone, and _thinkingStart even without filePath', () => {
  const dirtyUnboundChat = {
    id: 'chat-orch-1',
    name: 'Orchestrated task',
    sessionId: 'session-orch-1',
    filePath: '',
    thinking: true,
    _awaitingDone: true,
    _thinkingStart: 1734880000000,
    currentAssistantId: 'a-1',
    metrics: { thinking: true, inputTokens: 100, outputTokens: 50, contextUsage: 2048 },
  }

  for (const [label, fn] of [
    ['claude', buildPersistableClaudeChat],
    ['codex', buildPersistableCodexChat],
    ['antigravity', buildPersistableAntigravityChat],
    ['codebuddy', buildPersistableCodebuddyChat],
  ]) {
    const persisted = fn(dirtyUnboundChat)
    assert.equal(persisted.thinking, false, `${label}: thinking must be false`)
    assert.equal(persisted._thinkingStart, null, `${label}: _thinkingStart must be null`)
    if (label !== 'claude') {
      assert.equal(persisted._awaitingDone, false, `${label}: _awaitingDone must be false even without filePath`)
    }
    assert.equal(persisted.metrics?.thinking, false, `${label}: metrics.thinking must be false`)
  }
})

test('all 4 providers never persist or restore stale hasDoneNotification / pending tool / running state on cold start', async () => {
  const dirtyDiskProject = {
    id: 'proj-stale',
    name: 'Stale Project',
    cwd: 'D:/repo/stale',
    cwdLocked: true,
    hasDoneNotification: true,
    runningCount: 2,
    hasPendingTool: true,
    chats: [{
      id: 'chat-1',
      name: 'Was running before crash',
      sessionId: 'sid-stale-1',
      filePath: '',
      thinking: true,
      _awaitingDone: true,
      _thinkingStart: 1734880000000,
      messages: [
        { id: 1, role: 'user', text: 'do work' },
        { id: 2, role: 'tool', toolName: 'Bash', status: 'pending', requestId: 'req-dead', permissionOptions: ['allow'] },
      ],
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    }],
  }

  const providers = [
    {
      name: 'claudeCode',
      factory: useClaudeHistory,
      saveKey: 'claudeSaveCodePanelState',
      saveSyncKey: 'claudeSaveCodePanelStateSync',
      loadKey: 'claudeLoadCodePanelState',
      restoreRuns: restoreClaudeActiveRuns,
    },
    {
      name: 'codex',
      factory: useCodexHistory,
      saveKey: 'codexSaveCodePanelState',
      saveSyncKey: 'codexSaveCodePanelStateSync',
      loadKey: 'codexLoadCodePanelState',
      restoreRuns: restoreCodexActiveRuns,
    },
    {
      name: 'antigravity',
      factory: useAntigravityHistory,
      saveKey: 'antigravitySaveCodePanelState',
      saveSyncKey: 'antigravitySaveCodePanelStateSync',
      loadKey: 'antigravityLoadCodePanelState',
      restoreRuns: restoreAntigravityActiveRuns,
    },
    {
      name: 'codeBuddy',
      factory: useCodebuddyHistory,
      saveKey: 'codebuddySaveCodePanelState',
      saveSyncKey: 'codebuddySaveCodePanelStateSync',
      loadKey: 'codebuddyLoadCodePanelState',
      restoreRuns: restoreCodebuddyActiveRuns,
    },
  ]

  for (const provider of providers) {
    let savedPayload = null
    let restoredProjects = null
    const projectsRef = { value: [structuredClone(dirtyDiskProject)] }

    global.window = {
      electronAPI: {
        [provider.saveKey]: async (payload) => { savedPayload = payload },
        [provider.saveSyncKey]: (payload) => { savedPayload = payload },
        [provider.loadKey]: async () => ({
          lastCwd: 'D:/repo/stale',
          projects: [structuredClone(dirtyDiskProject)],
        }),
      },
    }

    const history = provider.factory({
      projects: projectsRef,
      setProjects: (next) => { restoredProjects = next },
      getProjectCounter: () => 0,
      setProjectCounter: () => {},
      getChatCounter: () => 0,
      setChatCounter: () => {},
      getMsgId: () => 0,
      setMsgId: () => {},
      makeRestoredChat,
      filterMessage: (msgs) => msgs,
    })

    // 1. Write path must never persist transient running/done flags
    await history.saveHistory({ immediate: true, force: true })
    assert.equal(savedPayload.projects[0].hasDoneNotification, false, `${provider.name}: save must not persist hasDoneNotification=true`)
    assert.equal(savedPayload.projects[0].runningCount, undefined, `${provider.name}: save must not persist runningCount`)
    if (provider.name !== 'claudeCode') {
      assert.equal(savedPayload.projects[0].chats[0]._awaitingDone, false, `${provider.name}: save must clear _awaitingDone`)
      assert.equal(savedPayload.projects[0].chats[0]._thinkingStart, null, `${provider.name}: save must clear _thinkingStart`)
    }

    // 2. Cold-start load path must ignore stale hasDoneNotification & stale pending tool & stale thinking
    const loaded = await history.loadHistory()
    assert.equal(loaded, true, `${provider.name}: loadHistory succeeds`)
    assert.equal(restoredProjects[0].hasDoneNotification, false, `${provider.name}: cold start hasDoneNotification must be false`)

    // Reconcile with empty main-process activeRuns (true cold start)
    const liveRestored = provider.restoreRuns(restoredProjects[0].chats, [])
    assert.equal(liveRestored, 0, `${provider.name}: empty activeRuns restores 0 running chats`)

    const summary = buildProjectTabSummary(restoredProjects[0])
    assert.equal(summary.runningCount, 0, `${provider.name}: cold start runningCount === 0`)
    assert.equal(summary.hasPendingTool, false, `${provider.name}: cold start stale pending tool cleared`)
    assert.equal(summary.hasDoneNotification, false, `${provider.name}: cold start summary hasDoneNotification === false`)
  }
})

test('codehubSessionIndex and useSessionIndex keep cold-start tabs clean with runningCount=0 and hasDoneNotification=false', async () => {
  const warnings = []
  const extracted = sessionIndexLoader.extractTabsFromPanelState(
    {
      projects: [
        {
          id: 'proj-old-green',
          name: 'Old Green Repo',
          cwd: 'D:/repo/old-green',
          cwdLocked: true,
          hasDoneNotification: true,
          runningCount: 3,
          hasPendingTool: true,
          createdAt: 1000,
          chats: [{ id: 'chat-1', thinking: true, _awaitingDone: true, updatedAt: 2000 }],
        },
      ],
    },
    'codex',
    new Map(),
    warnings,
  )

  assert.equal(warnings.length, 0)
  assert.equal(extracted.length, 1)
  assert.equal(extracted[0].runningCount, 0)
  assert.equal(extracted[0].hasPendingTool, false)
  assert.equal(extracted[0].hasDoneNotification, false)

  // Even if IPC mock returns dirty persisted fields, useSessionIndex.reloadIndex sanitizes them
  global.window = {
    electronAPI: {
      loadCodehubSessionIndex: async () => ({
        ok: true,
        warnings: [],
        tabs: [
          {
            id: 'claudeCode:proj-dirty',
            projectId: 'proj-dirty',
            agentType: 'claudeCode',
            name: 'Dirty Tab',
            cwd: 'D:/repo/dirty',
            cwdLocked: true,
            runningCount: 2,
            hasPendingTool: true,
            hasDoneNotification: true,
            createdAt: 1000,
            updatedAt: 2000,
            source: 'panel-state',
          },
        ],
      }),
    },
  }

  const sessionIndex = useSessionIndex({
    agentKeys: ref(['claudeCode', 'codex']),
    getAgentMeta: () => ({ iconClass: 'ic', iconStyle: {} }),
    tabOrder: ref([]),
  })
  await sessionIndex.reloadIndex()

  const tabs = sessionIndex.orderedTabs.value
  assert.equal(tabs.length, 1)
  assert.equal(tabs[0].runningCount, 0)
  assert.equal(tabs[0].hasPendingTool, false)
  assert.equal(tabs[0].hasDoneNotification, false)
  assert.equal(computeCodeHubRunningCount(tabs), 0)
  assert.equal(hasCodeHubRunning(tabs), false)
})

test('real background turn completion still turns inactive tab green and clicking tab clears it cleanly', () => {
  const activeProject = {
    id: 'proj-active',
    name: 'Active',
    cwd: 'D:/repo/active',
    hasDoneNotification: false,
    chats: [{ id: 'chat-a', sessionId: 'sid-a', thinking: false, messages: [] }],
  }
  const backgroundTab = {
    id: 'chat-b',
    sessionId: 'sid-b',
    thinking: true,
    _awaitingDone: true,
    messages: [],
  }
  const backgroundProject = {
    id: 'proj-bg',
    name: 'Background',
    cwd: 'D:/repo/bg',
    hasDoneNotification: false,
    chats: [backgroundTab],
  }
  const projects = ref([activeProject, backgroundProject])
  let bgNotifiedCount = 0
  let savedCount = 0

  const stream = createAgentStreamComposable({
    tabs: ref([activeProject.chats[0], backgroundTab]),
    projects,
    getActiveProjectId: () => 'proj-active',
    isPanelActive: ref(true),
    runtime: {
      markStreamActivity: () => {},
      markTerminalErrorSeen: () => {},
      markTerminalSeen: () => {},
      markDone: (tab) => { tab.thinking = false; tab._awaitingDone = false },
    },
    scrollBottom: () => {},
    saveHistory: () => { savedCount += 1 },
    nextMsgId: () => 1,
    onBackgroundTaskDone: () => { bgNotifiedCount += 1 },
  })

  // Background session finishes a real turn -> tab turns green (hasDoneNotification = true)
  stream.onAgentDone({ sessionId: 'sid-b', reason: 'completed' })
  assert.equal(backgroundProject.hasDoneNotification, true)
  assert.equal(bgNotifiedCount, 1)
  assert.equal(savedCount, 1)

  // SessionIndex reflects runtime green notification, then clicking tab clears it immediately
  const sessionIndex = useSessionIndex({
    agentKeys: ref(['antigravity']),
    getAgentMeta: () => ({ iconClass: 'ic', iconStyle: {} }),
    tabOrder: ref([]),
  })
  sessionIndex.patchRuntimeProjects('antigravity', [
    buildProjectTabSummary(activeProject),
    buildProjectTabSummary(backgroundProject),
  ])
  const bgUnified = sessionIndex.orderedTabs.value.find(t => t.projectId === 'proj-bg')
  assert.equal(bgUnified.hasDoneNotification, true)
  assert.equal(computeCodeHubRunningCount(sessionIndex.orderedTabs.value), 0)

  // User clicks the background tab -> cleared in sessionIndex immediately
  sessionIndex.clearTabDoneNotification('antigravity:proj-bg')
  const bgAfterClick = sessionIndex.orderedTabs.value.find(t => t.projectId === 'proj-bg')
  assert.equal(bgAfterClick.hasDoneNotification, false)
})

test('source contracts: shell resets _thinkingStart on restore, saves on clearing done notification, and Main.vue distinguishes done from running', () => {
  const shellSource = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.match(shellSource, /function makeRestoredChat\(c, messages\) \{[\s\S]*?_thinkingStart: null,[\s\S]*?_awaitingDone: false,/)
  assert.match(shellSource, /function switchProject\(id, preferredChat = null\) \{[\s\S]*?const clearedDone = Boolean\(p\?\.hasDoneNotification\)[\s\S]*?if \(p\) p\.hasDoneNotification = false[\s\S]*?if \(clearedDone\) saveHistory\(\)/)

  const hubSource = read('packages/agent/src/components/codeHub/index.vue')
  assert.match(hubSource, /sessionIndex\.clearTabDoneNotification\(tab\.id\)/)
  assert.match(hubSource, /unifiedTabs\.value\.some\(t => t\.hasDoneNotification && t\.id !== activeTabId\.value\)/)

  const mainSource = read('src/Main.vue')
  assert.match(mainSource, /&\.has-notification \{[\s\S]*?color: var\(--cc-success, #16a34a\);/)
  assert.match(mainSource, /&\.has-notification::after \{\s*background: var\(--cc-success, #16a34a\);/)
})
