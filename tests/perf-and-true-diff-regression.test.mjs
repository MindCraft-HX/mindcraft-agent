import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { ref, watch } from 'vue'

import {
  buildDiffLines,
  buildDiffLinesEnhanced,
  safeIpcPayload,
} from '../packages/agent/src/components/agentCommon/utils/helpers.js'
import { parseUnifiedDiff } from '../packages/agent/src/components/agentCommon/utils/unifiedDiff.js'
import { highlight } from '../packages/agent/src/components/agentCommon/render.js'
import {
  ANTIGRAVITY_ITEM_TOOL_HANDLERS,
  antigravityFileChanges,
} from '../packages/agent/src/components/antigravity/utils/toolItemHandlers.mjs'
import { useAntigravityHistory } from '../packages/agent/src/components/antigravity/composables/useAntigravityHistory.js'
import { useCodebuddyHistory } from '../packages/agent/src/components/codeBuddy/composables/useCodebuddyHistory.js'
import { resolveRunMode } from '../packages/agent/src/components/agentCommon/components/cliAgentPanelProfile.mjs'
import { antigravityPanelProfile } from '../packages/agent/src/components/antigravity/panelProfile.mjs'
import { useSessionIndex } from '../packages/agent/src/components/codeHub/useSessionIndex.mjs'
import { loadLocales, loadSfc, renderComponent } from './helpers/sfc-ssr.mjs'

const require = createRequire(import.meta.url)
const { createPanelStateStore } = require('../packages/agent/electron/shared/panelStateStore')
const { createAntigravityAgent } = require('../packages/agent/electron/antigravityAgent')
const { ANTIGRAVITY_CHANNELS } = require('../packages/agent/electron/antigravity/channels')
const { getDb, persistDb, openMindCraftDb, closeMindCraftDb, createTestDb } = require('../packages/agent/electron/db')
const { getProviders, setProviders } = require('../packages/agent/electron/db/providerStorage')

function extractShellMakeRestoredChat(profile, providerDefaults = {}) {
  const source = fs.readFileSync(
    new URL('../packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', import.meta.url),
    'utf8',
  )
  const start = source.indexOf('function makeRestoredChat(')
  const end = source.indexOf('\n}', start)
  assert.ok(start >= 0 && end > start)
  // makeRestoredChat 依赖壳内的 markMessagesFromHistory（给历史消息打不可枚举的 _fromHistory 标记，返回同一数组）；
  // 本用例只断言 _messagesLoaded 归位，注入恒等函数即可。
  return new Function(
    'MAX_MESSAGES', 'runtime', 'resolveRunMode', 'profile', 'providerDefaults', 'history', 'markMessagesFromHistory',
    `${source.slice(start, end + 2)}\nreturn makeRestoredChat`,
  )(60, profile.runtime, resolveRunMode, profile, { value: providerDefaults }, profile.history, msgs => msgs)
}

test('CRLF vs LF normalization eliminates fake all-red/all-green diffs on 2,000-line files', () => {
  const baseLines = Array.from({ length: 2000 }, (_, i) => `const value_${i} = ${i};`)
  const crlfDiskContent = `${baseLines.join('\r\n')}\r\n`

  const modifiedLines = baseLines.slice()
  modifiedLines[900] = 'const value_900 = 900001; // updated'
  modifiedLines[901] = 'const value_901 = 901001; // updated'
  const lfModelContent = `${modifiedLines.join('\n')}\n`

  const t0 = performance.now()
  const diff = buildDiffLinesEnhanced(crlfDiskContent, lfModelContent)
  const elapsedMs = performance.now() - t0

  assert.ok(elapsedMs < 80, `incremental diff on 2,000 lines should be fast, took ${elapsedMs.toFixed(1)}ms`)
  const hunks = diff.filter(entry => entry.type === 'hunk')
  const ctxLines = diff.filter(entry => entry.type === 'ctx')
  assert.equal(hunks.length, 1, 'must emit only 1 changed hunk, never full-file diff')
  assert.deepEqual(hunks[0].del, ['const value_900 = 900;', 'const value_901 = 901;'])
  assert.deepEqual(hunks[0].add, [
    'const value_900 = 900001; // updated',
    'const value_901 = 901001; // updated',
  ])
  assert.equal(ctxLines.length, 6, 'collapses unchanged lines to 3 before + 3 after')

  // Identical content differing only in CRLF vs LF produces zero hunks
  assert.deepEqual(buildDiffLinesEnhanced(crlfDiskContent, `${baseLines.join('\n')}\n`), [])
  assert.deepEqual(buildDiffLines('a\r\nb\r\n', 'a\nb\n'), [])

  // Legacy buildDiffLines also normalizes CRLF -> LF cleanly
  const legacy = buildDiffLines('line1\r\nold2\r\nline3\r\n', 'line1\nnew2\nline3\n')
  const legacyHunks = legacy.filter(entry => entry.type === 'hunk')
  assert.equal(legacyHunks.length, 1)
  assert.deepEqual(legacyHunks[0], { type: 'hunk', del: ['old2'], add: ['new2'] })
})

test('parseUnifiedDiff normalizes CRLF unified diff lines without trailing CR artifacts', () => {
  const rawCrlf = [
    'diff --git a/src/demo.js b/src/demo.js',
    'index 1111111..2222222 100644',
    '--- a/src/demo.js',
    '+++ b/src/demo.js',
    '@@ -1,3 +1,3 @@',
    ' const keep = 1;',
    '-const oldVal = 2;',
    '+const newVal = 3;',
    ' export default keep;',
  ].join('\r\n')

  const files = parseUnifiedDiff(rawCrlf)
  assert.equal(files.length, 1)
  assert.equal(files[0].filePath, 'src/demo.js')
  const lines = files[0].hunks[0].lines
  assert.ok(lines.every(line => !line.text.includes('\r')), 'no line should retain trailing CR')
  assert.deepEqual(lines, [
    { type: 'ctx', text: 'const keep = 1;' },
    { type: 'del', text: 'const oldVal = 2;' },
    { type: 'add', text: 'const newVal = 3;' },
    { type: 'ctx', text: 'export default keep;' },
  ])
})

test('Antigravity file_change computes true incremental diff, strips duplicate changes JSON, and collapses read cards', () => {
  const lines = Array.from({ length: 400 }, (_, i) => `function fn_${i}() { return ${i}; }`)
  const oldText = `${lines.join('\r\n')}\r\n`
  const nextLines = lines.slice()
  nextLines[200] = 'function fn_200() { return "patched"; }'
  const newText = `${nextLines.join('\n')}\n`

  const item = {
    type: 'file_change',
    name: 'edit_file',
    status: 'completed',
    rawInput: {
      Path: 'D:/workspace/big.js',
      Target: 'function fn_200() { return 200; }',
      Replacement: 'function fn_200() { return "patched"; }',
    },
    changes: [{ path: '/D:/workspace/big.js', oldText, newText }],
    aggregated_output: 'Made 1 replacement',
  }

  const changes = antigravityFileChanges(item)
  assert.equal(changes.length, 1)
  const fc = changes[0]
  assert.equal(fc.path, 'D:/workspace/big.js')
  assert.equal('_oldStr' in fc, false, 'must not retain raw full-file _oldStr copy')
  assert.equal('_newStr' in fc, false, 'must not retain raw full-file _newStr copy')
  assert.equal(fc._diffHunks.length, 1)
  assert.deepEqual(fc._diffHunks[0], {
    del: ['function fn_200() { return 200; }'],
    add: ['function fn_200() { return "patched"; }'],
  })
  assert.ok(fc.unified_diff.split('\n').length <= 15, 'unified_diff must only contain changed hunk + context')

  const base = ANTIGRAVITY_ITEM_TOOL_HANDLERS.file_change.baseProps(item)
  const merged = ANTIGRAVITY_ITEM_TOOL_HANDLERS.file_change.mergeProps(item, base)
  const parsedText = JSON.parse(merged.text)
  assert.equal('changes' in parsedText, false, 'msg.text must not duplicate _fileChanges payload')
  assert.equal(parsedText.input.Path, 'D:/workspace/big.js')

  const readBase = ANTIGRAVITY_ITEM_TOOL_HANDLERS.read.baseProps({
    name: 'read_file',
    rawInput: { Path: 'D:/workspace/big.js' },
  })
  assert.equal(readBase.expanded, false, 'Antigravity read cards default to collapsed like Claude')
})

test('DiffSplitView caps inline rows at maxLines and renders localized expand button; highlight guards >48KB payloads', async () => {
  const locales = loadLocales()
  const { component: DiffSplitView } = loadSfc(
    'packages/agent/src/components/agentCommon/components/DiffSplitView.vue',
    'perf-diff-split-view',
    { '../render.js': { highlight } },
  )

  const bigDiff = [{
    type: 'hunk',
    del: [],
    add: Array.from({ length: 320 }, (_, i) => `const row_${i} = ${i};`),
  }]

  const inlineHtml = await renderComponent(DiffSplitView, {
    diffLines: bigDiff,
    filePath: 'demo.js',
    maxLines: 150,
    formatMoreLabel: n => locales.zh.agent.viewFullDiff.replace('{n}', String(n)),
  }, { locales })

  const renderedAddRows = inlineHtml.match(/class="diff-line add"/g) || []
  assert.equal(renderedAddRows.length, 150, 'inline DiffSplitView must cap rendered rows at maxLines')
  assert.match(inlineHtml, /查看完整 Diff（共 320 行）/)

  const modalHtml = await renderComponent(DiffSplitView, {
    diffLines: bigDiff,
    filePath: 'demo.js',
    maxLines: 0,
    scrollable: false,
  }, { locales })
  assert.equal((modalHtml.match(/class="diff-line add"/g) || []).length, 320)
  assert.doesNotMatch(modalHtml, /diff-more-btn/)

  // > 48KB payload skips synchronous hljs and safely escapes HTML
  const hugeCode = `<script>alert(1)</script>\n${'x'.repeat(50 * 1024)}`
  const safeHtml = highlight(hugeCode, 'demo.html')
  assert.ok(safeHtml.startsWith('&lt;script&gt;alert(1)&lt;/script&gt;'))
})

test('Antigravity & WorkBuddy panel-state strips bound session messages and restores with _messagesLoaded=false', async () => {
  const prevWindow = globalThis.window
  const agySaved = []
  const wbSaved = []
  globalThis.window = {
    electronAPI: {
      antigravitySaveCodePanelState: async payload => { agySaved.push(payload); return { ok: true } },
      antigravitySaveCodePanelStateSync: payload => { agySaved.push(payload); return { ok: true } },
      antigravityLoadCodePanelState: async () => agySaved[agySaved.length - 1] || null,
      codebuddySaveCodePanelState: async payload => { wbSaved.push(payload); return { ok: true } },
      codebuddySaveCodePanelStateSync: payload => { wbSaved.push(payload); return { ok: true } },
      codebuddyLoadCodePanelState: async () => wbSaved[wbSaved.length - 1] || null,
    },
  }

  try {
    const heavyMessages = Array.from({ length: 40 }, (_, i) => ({
      id: i + 1,
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: `heavy-message-${i}-${'payload'.repeat(400)}`,
    }))

    for (const [label, useHistoryFn, savedArr] of [
      ['antigravity', useAntigravityHistory, agySaved],
      ['codebuddy', useCodebuddyHistory, wbSaved],
    ]) {
      let pc = 1, cc = 2, mi = 100
      const projects = ref([{
        id: 'proj-1',
        name: 'Workspace',
        cwd: 'D:/Work',
        cwdLocked: true,
        chats: [
          {
            id: 'chat-bound',
            name: '已落盘长会话',
            sessionId: `${label}-session-bound`,
            cliSessionId: 'cli-bound-123',
            filePath: `D:/transcripts/${label}-bound.jsonl`,
            thinking: false,
            _awaitingDone: false,
            _messagesLoaded: true,
            messages: heavyMessages,
            inputHistory: ['hello'],
          },
          {
            id: 'chat-draft',
            name: '本地未发送完的草稿对话',
            sessionId: `${label}-session-draft`,
            cliSessionId: '',
            filePath: '',
            thinking: false,
            _awaitingDone: false,
            _messagesLoaded: true,
            messages: [{ id: 1, role: 'user', text: '草稿消息保留' }],
            inputHistory: [],
          },
        ],
      }])

      const makeRestoredChat = extractShellMakeRestoredChat(antigravityPanelProfile)
      const hist = useHistoryFn({
        projects,
        setProjects: next => { projects.value = next },
        getProjectCounter: () => pc,
        setProjectCounter: v => { pc = v },
        getChatCounter: () => cc,
        setChatCounter: v => { cc = v },
        getMsgId: () => mi,
        setMsgId: v => { mi = v },
        makeRestoredChat,
        filterMessage: list => list,
      })

      await hist.saveHistory({ immediate: true })
      assert.equal(savedArr.length, 1, label)
      const savedPayload = savedArr[0]
      const serializedBytes = Buffer.byteLength(JSON.stringify(savedPayload), 'utf8')
      assert.ok(serializedBytes < 4096, `${label} panel-state must stay tiny (<4KB), got ${serializedBytes}B`)

      const [savedBound, savedDraft] = savedPayload.projects[0].chats
      assert.deepEqual(savedBound.messages, [], `${label} bound chat messages must be stripped`)
      assert.equal(savedBound._messagesLoaded, false, `${label} bound chat must mark _messagesLoaded=false`)
      assert.equal(savedDraft.messages.length, 1, `${label} unbound local draft keeps its inline messages`)

      // Even if a legacy panel-state had messages: [] with _messagesLoaded: true, makeRestoredChat forces false
      const legacyRestored = makeRestoredChat({ ...savedBound, _messagesLoaded: true }, [])
      assert.equal(legacyRestored._messagesLoaded, false, `${label} restored bound chat with 0 msgs must lazy-load`)
    }
  } finally {
    if (prevWindow !== undefined) globalThis.window = prevWindow
    else delete globalThis.window
  }
})

test('panelStateStore.writeStateAsync serializes concurrent writes atomically with compact JSON', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-panel-async-'))
  try {
    const filePath = path.join(tmpDir, 'nested', 'panel-state.json')
    const store = createPanelStateStore({
      filePath,
      defaultState: { lastCwd: '', projects: [] },
    })

    const results = await Promise.all([
      store.writeStateAsync({ lastCwd: 'D:/one', projects: [{ id: 'p1' }] }),
      store.writeStateAsync({ lastCwd: 'D:/two', projects: [{ id: 'p2' }] }),
      store.writeStateAsync({ lastCwd: 'D:/three', projects: [{ id: 'p3' }] }),
    ])
    assert.ok(results.every(r => r.ok === true))
    const raw = fs.readFileSync(filePath, 'utf8')
    assert.equal(raw.includes('\n'), false, 'compact JSON must not waste pretty-print newlines')
    assert.deepEqual(store.readState(), { lastCwd: 'D:/three', projects: [{ id: 'p3' }] })
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('useSessionIndex.patchRuntimeProjects short-circuits when summary fields did not change', () => {
  const agentKeys = ref(['antigravity'])
  const tabOrder = ref([])
  const index = useSessionIndex({
    agentKeys,
    getAgentMeta: () => ({ iconClass: 'icon-agy', iconStyle: '' }),
    tabOrder,
  })

  let recomputeCount = 0
  const stop = watch(index.orderedTabs, () => { recomputeCount += 1 }, { flush: 'sync' })
  try {
    const summary = [{
      id: 'proj-1',
      name: 'mindcraft-agent',
      cwd: 'D:/Work/mindcraft-agent',
      cwdLocked: true,
      runningCount: 1,
      hasPendingTool: false,
      hasDoneNotification: false,
      createdAt: 100,
      updatedAt: 200,
    }]
    index.patchRuntimeProjects('antigravity', summary)
    assert.equal(recomputeCount, 1)

    // Repeat identical summary patches (simulating 50 streaming chunks): zero downstream triggers
    for (let i = 0; i < 20; i++) {
      index.patchRuntimeProjects('antigravity', summary.map(item => ({ ...item })))
    }
    assert.equal(recomputeCount, 1, 'identical tab summaries must not re-trigger orderedTabs')

    // Real change (runningCount 1 -> 0) triggers update immediately
    index.patchRuntimeProjects('antigravity', [{ ...summary[0], runningCount: 0 }])
    assert.equal(recomputeCount, 2)
  } finally {
    stop()
  }
})

test('getProviders flags _migratedFromLegacy only on backfill and persistDb coalesces concurrent writes', async () => {
  const db = await createTestDb()
  try {
    const first = getProviders(db, 'claude', () => ({
      providers: [{ name: 'Legacy', key: 'k-test', url: 'https://example.com' }],
      activeIdx: 0,
    }))
    assert.equal(first._migratedFromLegacy, true)
    assert.equal(Object.keys(first).includes('_migratedFromLegacy'), false, 'must be non-enumerable')

    const second = getProviders(db, 'claude', () => {
      throw new Error('legacyReader must not be called when SQLite already has rows')
    })
    assert.equal(second._migratedFromLegacy, undefined)
  } finally {
    db.close()
  }

  // Coalesced persistDb verification
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-db-coalesce-'))
  try {
    const liveDb = await getDb({ userDataDir })
    const writes = []
    for (let i = 0; i < 6; i++) {
      setProviders(liveDb, 'codex', {
        providers: [{ id: `p-${i}`, name: `Provider-${i}`, key: 'k-placeholder', url: 'https://api.example.com' }],
        activeIdx: 0,
      })
      writes.push(persistDb({ debounceMs: 30 }))
    }
    await Promise.all(writes)
    const dbFile = path.join(userDataDir, 'mindcraft.db')
    assert.equal(fs.existsSync(dbFile), true)
    const reopened = await openMindCraftDb({ userDataDir })
    assert.equal(reopened.ok, true)
    try {
      const persistedPayload = getProviders(reopened.db, 'codex')
      assert.equal(persistedPayload.providers.length, 1)
      assert.equal(persistedPayload.providers[0].name, 'Provider-5', 'latest mutation before coalesced flush must be on disk')
    } finally {
      closeMindCraftDb(reopened.db)
    }
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true })
  }

  // safeIpcPayload disables per-field DIAG loop by default
  assert.deepEqual(safeIpcPayload({ a: 1, nested: { ok: true } }, 'perf-test'), { a: 1, nested: { ok: true } })
})

test('Antigravity scanProjectSessions and readiness deduplicate concurrent calls, cache within TTL, and invalidate on mutations', async () => {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-agy-cache-'))
  try {
    let readinessCalls = 0
    let listSessionCalls = 0
    let currentSessions = [{ sessionId: 'sess-1', title: 'First Session', cwd: process.cwd() }]

    class FakeTransport extends EventEmitter {
      constructor() {
        super()
        this.sessionId = ''
      }
      async connect() {}
      async start({ cliSessionId } = {}) {
        this.sessionId = cliSessionId || 'sess-2'
        return { sessionId: this.sessionId, resumed: Boolean(cliSessionId), fellBack: false }
      }
      async listSessions() {
        listSessionCalls += 1
        await new Promise(r => setTimeout(r, 15))
        return currentSessions
      }
      async applySelections() {
        return { models: null, modes: null, configOptions: [], availableCommands: [], protocolVersion: 1 }
      }
      getCapabilities() {
        return { models: null, modes: null, configOptions: [], availableCommands: [], protocolVersion: 1 }
      }
      async prompt() {
        return { stopReason: 'end_turn' }
      }
      async cancelSession() {}
      terminate() {}
    }

    const transports = new Map()
    const manager = {
      acquire(key) {
        const t = new FakeTransport()
        transports.set(key, t)
        return t
      },
      async close(key) { transports.delete(key) },
      async closeAll() { transports.clear() },
      get(key) { return transports.get(key) || null },
      unblockConfiguration() {},
    }

    const handlers = new Map()
    const fakeIpc = {
      handle: (ch, fn) => handlers.set(ch, fn),
      on: () => {},
    }

    let apiConfigPatchCount = 0
    const runtimeConfig = {
      conf: { set() {}, get: () => '' },
      async readRequestRuntime() {
        return {
          authMode: 'apiKey',
          providerId: 'p1',
          apiKey: `test-placeholder-${apiConfigPatchCount}`,
          baseUrl: 'https://api.example.com',
          model: 'gemini-3.1-pro',
          thoughtLevel: 'high',
          runMode: 'auto',
          source: 'provider',
        }
      },
      async readPublicConfig() { return {} },
      async writeApiConfig() { apiConfigPatchCount += 1; return { ok: true } },
    }

    const agent = createAntigravityAgent({
      runtimeConfig,
      manager,
      userDataDir: () => userDir,
      findExecutable: async () => 'C:/fake/agy.exe',
      getCapabilities: async () => ({ compatible: true, missing: [] }),
      checkReadiness: async () => {
        readinessCalls += 1
        await new Promise(r => setTimeout(r, 10))
        return { ready: true, mode: 'api_key_endpoint' }
      },
      getOrchestrationEnabled: () => false,
    })
    agent.setupAntigravityHandlers({ ipcMain: fakeIpc })

    const invoke = (ch, payload) => handlers.get(ch)({ sender: { send() {}, isDestroyed: () => false } }, payload)

    // 1) 4 concurrent scans share 1 in-flight readiness check and 1 ACP listSessions spawn
    const batch = await Promise.all([
      invoke(ANTIGRAVITY_CHANNELS.SCAN_SESSIONS, { cwd: process.cwd() }),
      invoke(ANTIGRAVITY_CHANNELS.SCAN_SESSIONS, { cwd: process.cwd() }),
      invoke(ANTIGRAVITY_CHANNELS.SCAN_SESSIONS, { cwd: process.cwd() }),
      agent.orchestrationDeps.listProjectSessions(process.cwd()),
    ])
    assert.equal(listSessionCalls, 1, 'concurrent scans must deduplicate to 1 ACP listSessions call')
    assert.equal(readinessCalls, 1, 'concurrent readiness checks must deduplicate to 1 call')
    assert.equal(batch[0].sessions.length, 1)
    assert.equal(batch[3].length, 1)

    // 2) Immediate repeat scan hits 5s raw cache (0 extra transport spawns),
    //    while live title rename still merges dynamically on read!
    agent.orchestrationDeps.onSessionRenamed({
      chatKey: 'antigravity-session-sess-1',
      cliSessionId: 'sess-1',
      title: '用户改名立即生效',
    })
    const cachedScan = await invoke(ANTIGRAVITY_CHANNELS.SCAN_SESSIONS, { cwd: process.cwd() })
    assert.equal(listSessionCalls, 1, 'repeat scan within TTL must not spawn a new ACP process')
    assert.equal(readinessCalls, 1, 'repeat scan within 30s reuses readiness cache')
    assert.equal(cachedScan.sessions[0].title, '用户改名立即生效', 'live lockedTitles still merge over raw cache')

    // 3) Starting & finishing a query invalidates scan cache while reusing 30s readiness cache
    currentSessions = [
      { sessionId: 'sess-1', title: 'First Session', cwd: process.cwd() },
      { sessionId: 'sess-2', title: 'Second Session', cwd: process.cwd() },
    ]
    const queryOutcome = await invoke(ANTIGRAVITY_CHANNELS.AGENT_QUERY, {
      sessionId: 'chat-new',
      prompt: 'hi',
      cwd: process.cwd(),
    })
    assert.equal(queryOutcome.accepted, true)
    await new Promise(r => setTimeout(r, 40))

    const afterRunScan = await invoke(ANTIGRAVITY_CHANNELS.SCAN_SESSIONS, { cwd: process.cwd() })
    assert.equal(listSessionCalls, 2, 'run start/finalize must invalidate scan cache')
    assert.equal(readinessCalls, 1, 'unchanged runtime config reuses readiness cache across turns')
    assert.equal(afterRunScan.sessions.length, 2)

    // 4) Updating API config invalidates BOTH readiness and scan caches
    await invoke(ANTIGRAVITY_CHANNELS.SET_API_CONFIG, { model: 'gemini-3.1-pro' })
    await invoke(ANTIGRAVITY_CHANNELS.SCAN_SESSIONS, { cwd: process.cwd() })
    assert.equal(readinessCalls, 2, 'SET_API_CONFIG must invalidate readiness cache')
    assert.equal(listSessionCalls, 3, 'SET_API_CONFIG must invalidate scan cache')

    await agent.resetAntigravityRuntime()
  } finally {
    fs.rmSync(userDir, { recursive: true, force: true })
  }
})
