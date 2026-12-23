import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import {
  INPUT_DOCK_MODE,
  createInputDockShell,
} from '../packages/agent/src/workbench/inputDockShell.mjs'
import {
  TERMINAL_DOCK_MODE,
  computeDockVisibilityFactors,
} from '../src/workbench/terminal/terminalDockModel.mjs'
import {
  DEFAULT_CONTEXT_MAX_CHARS,
  clearLinkedSideAskThread,
  clearPendingProjectInserts,
  clearPendingSideAsks,
  consumeNextPendingSideAsk,
  consumePendingProjectInsert,
  consumePendingSideAsk,
  dispatchInsertToProject,
  dispatchSideAskRequest,
  extractProjectContextSnapshot,
  getLinkedSideAskThread,
  resetLinkedSideAskThreads,
  resolveSideAskChannel,
} from '../packages/agent/src/components/agentCommon/utils/sideAskBus.mjs'
import { useComposerCommands } from '../packages/agent/src/components/agentCommon/composables/useComposerCommands.js'
import { buildDynamicSystemPrompt } from '../packages/agent/src/components/chat/chatPresets.mjs'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8')

// ── 1. Dock three-tab order, unified 13x13 line SVG icons, and terminal visibility safety ──

test('TerminalDockChrome renders 3 tabs in exact order (chat -> side_ask -> terminal) with unified 13x13 line SVGs and zero emojis', () => {
  const chrome = read('src/workbench/terminal/TerminalDockChrome.vue')
  const bar = chrome.slice(chrome.indexOf('<div class="terminal-dock-bar">'), chrome.indexOf('<template v-if="dock.terminalMode.value">'))

  const chatIdx = bar.indexOf('data-dock-mode="chat"')
  const sideAskIdx = bar.indexOf('data-dock-mode="side_ask"')
  const termIdx = bar.indexOf('data-dock-mode="terminal"')
  assert.ok(chatIdx >= 0 && sideAskIdx > chatIdx && termIdx > sideAskIdx, 'tab order must be chat -> side_ask -> terminal')

  const svgMatches = [...bar.matchAll(/<svg[^>]*class="terminal-dock-mode-icon"[^>]*>/g)]
  assert.equal(svgMatches.length, 3, 'all 3 mode tabs must use unified terminal-dock-mode-icon SVG')
  for (const [tag] of svgMatches) {
    assert.match(tag, /width="13"/, 'icon width must be 13')
    assert.match(tag, /height="13"/, 'icon height must be 13')
    assert.match(tag, /stroke-width="1\.45"/, 'all 3 icons must share stroke-width')
  }

  // Must not use colored emojis or legacy plain text >_ glyph
  assert.doesNotMatch(bar, /[\u{1F300}-\u{1FAFF}]/u, 'must not contain colored emoji')
  assert.doesNotMatch(bar, /terminal-dock-mode-glyph/, 'legacy plain text >_ glyph must be replaced by line SVG')
})

test('INPUT_DOCK_MODE and TERMINAL_DOCK_MODE support side_ask with terminalMode === false', () => {
  assert.equal(INPUT_DOCK_MODE.SIDE_ASK, 'side_ask')
  assert.equal(TERMINAL_DOCK_MODE.SIDE_ASK, 'side_ask')

  const shell = createInputDockShell()
  // side_ask does not require an active terminal anchor
  assert.deepEqual(shell.setMode(INPUT_DOCK_MODE.SIDE_ASK), { ok: true })
  assert.equal(shell.getMode(), INPUT_DOCK_MODE.SIDE_ASK)

  // Visibility factors must keep terminalMode === false in both chat and side_ask
  const chatFactors = computeDockVisibilityFactors({ surfaceVisible: true, mode: TERMINAL_DOCK_MODE.CHAT })
  const sideAskFactors = computeDockVisibilityFactors({ surfaceVisible: true, mode: TERMINAL_DOCK_MODE.SIDE_ASK })
  const termFactors = computeDockVisibilityFactors({ surfaceVisible: true, mode: TERMINAL_DOCK_MODE.TERMINAL })
  assert.equal(chatFactors.terminalMode, false)
  assert.equal(sideAskFactors.terminalMode, false)
  assert.equal(termFactors.terminalMode, true)
})

// ── 2. Context snapshot extraction (bounded cap, strips verbose raw tool dumps) ──

test('extractProjectContextSnapshot extracts core dialogue, touched files, error snippets, strips raw tool dumps, and respects maxChars', () => {
  const hugeToolOutput = 'RAW_TOOL_DUMP_LINE\n'.repeat(2500)
  const messages = [
    { role: 'user', text: '帮我查一下登录接口为什么 401' },
    {
      role: 'tool',
      toolName: 'Read',
      toolInput: JSON.stringify({ file_path: 'src/auth/login.ts' }),
      toolResultContent: hugeToolOutput,
    },
    {
      role: 'tool',
      toolName: 'Bash',
      isError: true,
      error: 'TypeError: Cannot read properties of undefined (reading "token")',
      toolResultContent: hugeToolOutput,
    },
    { role: 'assistant', text: '我检查了 `src/auth/login.ts`，发现 refreshToken 过期后没有重试。' },
    { role: 'user', text: '<system-reminder>secret internal tag</system-reminder>那用互斥锁防并发刷新可行吗？' },
  ]

  const { sourceMeta, snapshotText, summary } = extractProjectContextSnapshot({
    agentKey: 'claudeCode',
    project: { id: 'p1', name: 'my-app', cwd: '/workspace/my-app' },
    tab: { id: 'c1', sessionId: 'claude::s1', title: '排查登录 401', messages },
    maxChars: 2000,
  })

  assert.equal(sourceMeta.agentKey, 'claudeCode')
  assert.equal(sourceMeta.projectName, 'my-app')
  assert.equal(sourceMeta.chatKey, 'claude::s1')
  assert.equal(sourceMeta.sessionTitle, '排查登录 401')
  assert.ok(snapshotText.length <= 2000, `snapshot (${snapshotText.length}) must stay within cap`)
  assert.ok(snapshotText.includes('src/auth/login.ts'), 'touched file path preserved')
  assert.ok(snapshotText.includes('Cannot read properties of undefined'), 'error snippet preserved')
  assert.ok(snapshotText.includes('互斥锁防并发刷新'), 'recent user turn preserved')
  assert.ok(!snapshotText.includes('RAW_TOOL_DUMP_LINE'), 'verbose raw tool output must be stripped')
  assert.ok(!snapshotText.includes('secret internal tag'), 'system tags must be stripped')
  assert.equal(summary.fileCount, 1)
  assert.equal(summary.errorCount, 1)
  assert.equal(DEFAULT_CONTEXT_MAX_CHARS, 14000)

  // Verify buildDynamicSystemPrompt injects project context snapshot cleanly
  const prompt = buildDynamicSystemPrompt({
    contextSnapshot: snapshotText,
    sourceMeta,
  })
  assert.ok(prompt.includes('关联项目会话上下文快照'))
  assert.ok(prompt.includes('my-app'))
  assert.ok(prompt.includes('src/auth/login.ts'))
})

// ── 3. Same-session auto-continuation, "+ 新话题" reset, and pending delivery queue ──

test('dispatchSideAskRequest reuses threadId per chatKey, resets on forceNewThread, and delivers via pending queue', () => {
  resetLinkedSideAskThreads()
  clearPendingSideAsks()

  const first = dispatchSideAskRequest({
    chatKey: 'codex::thread-1',
    question: '为什么这里要用 AbortController？',
    sourceMeta: { agentKey: 'codex', projectId: 'p1', projectName: 'demo', chatKey: 'codex::thread-1' },
    contextSnapshot: 'snapshot-v1',
  })
  assert.equal(first.isNewThread, true)
  assert.ok(first.threadId)
  assert.equal(getLinkedSideAskThread('codex::thread-1')?.threadId, first.threadId)

  // Follow-up in same session reuses threadId and refreshes snapshot
  const second = dispatchSideAskRequest({
    chatKey: 'codex::thread-1',
    question: '如果超时了怎么清理 listener？',
    sourceMeta: { agentKey: 'codex', projectId: 'p1', projectName: 'demo', chatKey: 'codex::thread-1' },
    contextSnapshot: 'snapshot-v2',
  })
  assert.equal(second.isNewThread, false)
  assert.equal(second.threadId, first.threadId)
  assert.equal(second.contextSnapshot, 'snapshot-v2')

  // Clicking "+ 新话题" (forceNewThread or clearLinkedSideAskThread) allocates a fresh threadId
  clearLinkedSideAskThread('codex::thread-1')
  assert.equal(getLinkedSideAskThread('codex::thread-1'), null)

  const third = dispatchSideAskRequest({
    chatKey: 'codex::thread-1',
    question: '换个话题问一下 Vite 配置',
    sourceMeta: { agentKey: 'codex', projectId: 'p1', projectName: 'demo', chatKey: 'codex::thread-1' },
  })
  assert.equal(third.isNewThread, true)
  assert.notEqual(third.threadId, first.threadId)

  // Pending queue consumption (handles parked / cold-mounted ChatView)
  const consumedThird = consumePendingSideAsk(third.threadId)
  assert.equal(consumedThird?.requestId, third.requestId)
  const consumedNext = consumeNextPendingSideAsk()
  assert.equal(consumedNext?.requestId, first.requestId)
  clearPendingSideAsks()
  resetLinkedSideAskThreads()
})

// ── 4. Channel inheritance & account-only fallback ──

test('resolveSideAskChannel prefers matching API-key channel/model and falls back cleanly in account-only mode', () => {
  const channels = [
    { id: 'ch-claude', agentType: 'claude', isActive: false, defaultModel: 'claude-sonnet-4-6' },
    { id: 'ch-codex', agentType: 'codex', isActive: true, defaultModel: 'gpt-5.4' },
  ]

  // Exact API-key channel match from project panel
  const matched = resolveSideAskChannel(channels, {
    preferredProviderId: 'ch-claude',
    preferredProvider: 'claudeCode',
    preferredModel: 'claude-opus-4-6',
    currentProviderId: 'ch-codex',
  })
  assert.deepEqual(matched, {
    providerId: 'ch-claude',
    provider: 'claude',
    model: 'claude-opus-4-6',
  })

  // Project panel in account-only mode (preferredProviderId empty, preferredProvider empty) -> fallback to Chat's active channel
  const fallback = resolveSideAskChannel(channels, {
    preferredProviderId: '',
    preferredProvider: '',
    preferredModel: '',
    currentProviderId: 'ch-codex',
    currentProvider: 'codex',
    currentModel: 'gpt-5.4-mini',
  })
  assert.deepEqual(fallback, {
    providerId: 'ch-codex',
    provider: 'codex',
    model: 'gpt-5.4-mini',
  })

  // Priority 1/2/3 verification:
  // (1) Originating Antigravity session with bridged claude-sonnet-5-5(-high) matches active antigravity channel + clean claude-sonnet-5-5
  const multiChannels = [
    { id: 'ch-claude', agentType: 'claude', isActive: true, defaultModel: 'claude-sonnet-4-6', models: ['claude-sonnet-4-6'] },
    { id: 'ch-agy-1', agentType: 'antigravity', isActive: false, defaultModel: 'gemini-4-neon', models: ['gemini-4-neon', 'claude-sonnet-5-5'] },
    { id: 'ch-agy-2', agentType: 'antigravity', isActive: true, defaultModel: 'gemini-4-carbon', models: ['gemini-4-carbon', 'claude-sonnet-5-5', 'claude-opus-5-5'] },
  ]
  assert.deepEqual(
    resolveSideAskChannel(multiChannels, {
      preferredProvider: 'antigravity',
      preferredModel: 'claude-sonnet-5-5-high',
    }),
    {
      providerId: 'ch-agy-2',
      provider: 'antigravity',
      model: 'claude-sonnet-5-5',
    },
  )

  // (2) When originating provider has only non-active channels, matches that provider's available channel
  assert.deepEqual(
    resolveSideAskChannel(
      [
        { id: 'ch-claude', agentType: 'claude', isActive: true, defaultModel: 'claude-sonnet-4-6', models: ['claude-sonnet-4-6'] },
        { id: 'ch-wb', agentType: 'codebuddy', isActive: false, defaultModel: 'kimi-k2', models: ['kimi-k2'] },
      ],
      { preferredProvider: 'codeBuddy' },
    ),
    {
      providerId: 'ch-wb',
      provider: 'codebuddy',
      model: 'kimi-k2',
    },
  )

  // (3) Global fallback never leaks an old incompatible provider's currentModel onto another provider's channel
  assert.deepEqual(
    resolveSideAskChannel(
      [{ id: 'ch-codex', agentType: 'codex', isActive: true, defaultModel: 'gpt-5.4', models: ['gpt-5.4'] }],
      {
        preferredProvider: 'antigravity',
        preferredModel: 'claude-sonnet-5-5',
        currentProviderId: 'deleted-claude-id',
        currentProvider: 'claude',
        currentModel: 'claude-sonnet-4-6',
      },
    ),
    {
      providerId: 'ch-codex',
      provider: 'codex',
      model: 'gpt-5.4',
    },
  )
})

// ── 5. /btw local command interception (never passthrough to CLI) ──

test('useComposerCommands registers common /btw and intercepts both bare /btw and /btw <question> locally', async () => {
  const calls = []
  const { mergedCommands, execute, isLocalCommand } = useComposerCommands({
    profile: { agentKey: 'claudeCode', commands: {} },
    getCliCommands: () => [],
    getActiveTab: () => ({ id: 't1', sessionId: 'claude::s1' }),
    getActiveProject: () => ({ id: 'p1', cwd: '/proj' }),
    openSideAsk: async payload => { calls.push(payload) },
    t: k => k,
  })

  assert.equal(isLocalCommand('/btw'), true)
  assert.ok(mergedCommands.value.some(c => c.cmd === '/btw' && c.source === 'common'))

  const r1 = await execute('/btw')
  assert.deepEqual(r1, { outcome: 'done' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].text, '')

  const r2 = await execute('/btw 这个正则为什么回溯慢？')
  assert.deepEqual(r2, { outcome: 'done' })
  assert.equal(calls.length, 2)
  assert.equal(calls[1].text, '这个正则为什么回溯慢？')
})

// ── 6. SelectionCopyBtn allowSideAsk boundary & "填入项目" insert-back round-trip ──

test('SelectionCopyBtn enables dual-button side-ask pill only in project MessageList, not in lightweight Chat MessageList', () => {
  const agentList = read('packages/agent/src/components/agentCommon/components/messages/MessageList.vue')
  const chatList = read('packages/agent/src/components/chat/MessageList.vue')
  const selectionBtn = read('packages/agent/src/components/agentCommon/components/SelectionCopyBtn.vue')

  assert.match(agentList, /:allow-side-ask="true"/)
  assert.match(agentList, /@side-ask="onSideAskSelection"/)
  assert.doesNotMatch(chatList, /allow-side-ask/, 'lightweight Chat must keep allowSideAsk false to avoid nesting')
  assert.match(selectionBtn, /allowSideAsk:\s*\{\s*type:\s*Boolean,\s*default:\s*false\s*\}/)
})

test('dispatchInsertToProject queues and matches target project session cleanly', () => {
  clearPendingProjectInserts()
  const req = dispatchInsertToProject({
    text: '建议把刷新 token 的 Promise 缓存起来做单飞去重。',
    sourceMeta: {
      agentKey: 'codex',
      projectId: 'p-1',
      cwd: '/repo/demo',
      chatId: 'c-1',
      chatKey: 'codex::s-1',
    },
  })
  assert.ok(req?.requestId)

  // Non-matching agent must not consume
  assert.equal(consumePendingProjectInsert({ agentKey: 'claudeCode', chatKey: 'claude::s-9' }), null)

  // Matching agent + chatKey consumes once
  const consumed = consumePendingProjectInsert({ agentKey: 'codex', chatKey: 'codex::s-1' })
  assert.equal(consumed?.text, '建议把刷新 token 的 Promise 缓存起来做单飞去重。')
  assert.equal(consumePendingProjectInsert({ agentKey: 'codex', chatKey: 'codex::s-1' }), null)
})

// ── 7. SQLite v8 migration persists sourceMeta & contextSnapshot ──

test('SQLite v8 migration and chatThreads DAO round-trip sourceMeta and contextSnapshot', async () => {
  const initSqlJs = require('sql.js')
  const { runMigrations, getDbVersion } = require('../packages/agent/electron/db/migrations/v1_initial')
  const { upsertChatThread, getChatThread } = require('../packages/agent/electron/db/dao/chatThreads')

  const SQL = await initSqlJs()
  const db = new SQL.Database()
  const mig = runMigrations(db)
  assert.equal(mig.ok, true)
  assert.equal(getDbVersion(db), 8)

  const sourceMeta = {
    agentKey: 'antigravity',
    projectId: 'proj-9',
    projectName: 'mindcraft-agent',
    cwd: '/work/mindcraft-agent',
    chatId: 'chat-7',
    chatKey: 'antigravity::s-7',
    sessionTitle: '优化分屏体验',
  }
  const saveRes = upsertChatThread(db, {
    id: 'sa-thread-1',
    title: '为什么需要分屏？',
    provider: 'claude',
    providerId: 'ch-1',
    model: 'claude-sonnet-4-6',
    sourceMeta,
    contextSnapshot: '### 基本信息\n- 项目：mindcraft-agent',
  })
  assert.equal(saveRes.ok, true)

  const loaded = getChatThread(db, 'sa-thread-1')
  assert.deepEqual(loaded.sourceMeta, sourceMeta)
  assert.equal(loaded.contextSnapshot, '### 基本信息\n- 项目：mindcraft-agent')
  db.close()
})
