import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import {
  applyCodebuddyMetrics,
  buildPersistableCodebuddyChat,
  claimCodebuddySessionForSend,
  inheritCodebuddyUserTitles,
  isCodebuddyTurnLocked,
  markCodebuddyAborted,
  markCodebuddyAbortRequested,
  markCodebuddyDone,
  markCodebuddyQueued,
  markCodebuddyStreamActivity,
  markCodebuddyTerminalErrorSeen,
  markCodebuddyTerminalSeen,
  markCodebuddyTurnStarting,
  mergeCodebuddyUpdatedAt,
  mergeScannedChatsPreservingRuntime,
  restoreCodebuddyActiveRuns,
  sanitizeCodebuddyPersistedMetrics,
  shouldHydrateHistoryFromDisk,
} from '../packages/agent/src/components/codeBuddy/utils/codebuddyRuntimeState.mjs'

test('terminal_seen keeps send lock but late metrics thinking=true cannot revive UI thinking', () => {
  const tab = { thinking: false, _awaitingDone: false, _thinkingStart: null, metrics: {} }

  markCodebuddyTurnStarting(tab, 1000)
  markCodebuddyTerminalSeen(tab)

  assert.equal(tab.thinking, false)
  assert.equal(tab._awaitingDone, true)

  applyCodebuddyMetrics(tab, { thinking: true, durationMs: 5000 })

  assert.equal(tab.thinking, false)
  assert.equal(tab._awaitingDone, true)
  assert.equal(tab._thinkingStart, null)
  assert.equal(tab.metrics.thinking, false)
})

test('done payload binds cli session and filepath then clears runtime fields', () => {
  const tab = {
    thinking: true,
    _awaitingDone: true,
    _thinkingStart: 1000,
    currentAssistantId: 'assistant-1',
    metrics: { thinking: true },
  }

  markCodebuddyDone(tab, {
    cliSessionId: 'cb-thread-1',
    filePath: 'C:/Users/demo/.codebuddy/sessions/cb-thread-1.jsonl',
    reason: 'completed',
  })

  assert.equal(tab.cliSessionId, 'cb-thread-1')
  assert.equal(tab.filePath, 'C:/Users/demo/.codebuddy/sessions/cb-thread-1.jsonl')
  assert.equal(tab.thinking, false)
  assert.equal(tab._awaitingDone, false)
  assert.equal(tab._thinkingStart, null)
  assert.equal(tab.currentAssistantId, null)
  assert.equal(tab.metrics.thinking, false)
  assert.equal(Object.hasOwn(tab, '_codebuddyRuntimeState'), false)
})

test('stream activity after terminal_seen does not reopen running state', () => {
  const tab = { thinking: true, _awaitingDone: true, _thinkingStart: 1000, metrics: { thinking: true } }

  markCodebuddyTerminalSeen(tab)
  markCodebuddyStreamActivity(tab, { type: 'item.updated' }, 2000)

  assert.equal(tab.thinking, false)
  assert.equal(tab._awaitingDone, true)
  assert.equal(tab._thinkingStart, null)
})

test('terminal error stops visible thinking but keeps the send lock until done', () => {
  const tab = { thinking: true, _awaitingDone: true, _thinkingStart: 1000, metrics: { thinking: true } }

  markCodebuddyTerminalErrorSeen(tab, { message: 'transport still closing' })

  assert.equal(tab.thinking, false)
  assert.equal(tab._awaitingDone, true)
  assert.equal(tab._thinkingStart, 1000)
  assert.equal(tab.metrics.thinking, false)

  applyCodebuddyMetrics(tab, { thinking: true, durationMs: 5000 })
  assert.equal(tab.thinking, false)
  assert.equal(tab._awaitingDone, true)
})

test('abort requested keeps send lock until aborted clears it', () => {
  const tab = { thinking: true, _awaitingDone: true, _thinkingStart: 1000, currentAssistantId: 'a1' }

  markCodebuddyAbortRequested(tab)

  assert.equal(tab.thinking, false)
  assert.equal(tab._awaitingDone, true)
  assert.equal(tab._thinkingStart, null)
  assert.equal(tab.currentAssistantId, null)

  markCodebuddyAborted(tab)

  assert.equal(tab.thinking, false)
  assert.equal(tab._awaitingDone, false)
  assert.equal(Object.hasOwn(tab, '_codebuddyRuntimeState'), false)
})

test('queued state keeps runtime lock without displaying a new running timer', () => {
  const tab = {
    sessionId: 'sid-1',
    thinking: false,
    _awaitingDone: false,
    _thinkingStart: 1000,
    metrics: { thinking: false },
  }

  markCodebuddyQueued(tab, { text: 'retry me', messageId: 42 })

  assert.equal(tab.thinking, false)
  assert.equal(tab._awaitingDone, true)
  assert.equal(tab._thinkingStart, 1000)
  assert.equal(tab._queuedInput, 'retry me')
  assert.equal(tab._queuedInputMessageId, 42)

  const persistable = buildPersistableCodebuddyChat({
    ...tab,
    draftText: 'do not persist this',
    filePath: 'C:/Users/demo/.codebuddy/sessions/cb-thread-1.jsonl',
  })

  assert.equal(persistable.thinking, false)
  assert.equal(persistable._awaitingDone, false)
  assert.equal(persistable._thinkingStart, null)
  assert.equal(persistable.currentAssistantId, null)
  assert.equal(persistable.draftText, '')
  assert.equal(Object.hasOwn(persistable, '_codebuddyRuntimeState'), false)
})

test('CodeBuddy panel state persists whether disk history is still waiting to hydrate', () => {
  assert.equal(buildPersistableCodebuddyChat({ sessionId: 'a', _messagesLoaded: false })._messagesLoaded, false)
  assert.equal(buildPersistableCodebuddyChat({ sessionId: 'b', _messagesLoaded: true })._messagesLoaded, true)
  assert.equal(buildPersistableCodebuddyChat({ sessionId: 'c' })._messagesLoaded, false)
})

test('persisted metrics exclude per-turn token fields from panel state', () => {
  const dirtyMetrics = {
    model: 'gpt-5.5',
    inputTokens: 25825894,
    outputTokens: 570331,
    cacheReadTokens: 128519552,
    cacheCreationTokens: 0,
    durationMs: 617112,
    costUsd: 0,
    contextUsage: 164130,
    contextWindow: 258400,
    gitBranch: 'feature/codebuddy-provider',
    gitChanges: 14,
    thinking: true,
  }

  const sanitized = sanitizeCodebuddyPersistedMetrics(dirtyMetrics)

  assert.equal(sanitized.inputTokens, undefined)
  assert.equal(sanitized.outputTokens, undefined)
  assert.equal(sanitized.cacheReadTokens, undefined)
  assert.equal(sanitized.cacheCreationTokens, undefined)
  assert.equal(sanitized.durationMs, undefined)
  assert.equal(sanitized.costUsd, undefined)
  assert.equal(sanitized.contextUsage, 164130)
  assert.equal(sanitized.contextWindow, 258400)
  assert.equal(sanitized.gitBranch, 'feature/codebuddy-provider')
  assert.equal(sanitized.thinking, false)

  const persistable = buildPersistableCodebuddyChat({
    sessionId: 'sid-1',
    metrics: dirtyMetrics,
  })

  assert.equal(persistable.metrics.inputTokens, undefined)
  assert.equal(persistable.metrics.cacheReadTokens, undefined)
  assert.equal(persistable.metrics.contextUsage, 164130)
})

test('codebuddy thin shell binds the shared factory to its own runtime field', () => {
  const tab = { thinking: true, _awaitingDone: true }
  assert.equal(isCodebuddyTurnLocked(tab), true)
  assert.equal(isCodebuddyTurnLocked({}), false)
  assert.equal(shouldHydrateHistoryFromDisk({ thinking: true }), false)
  assert.equal(shouldHydrateHistoryFromDisk({}), true)
})

test('mergeCodebuddyUpdatedAt prefers the newer provider timestamp', () => {
  assert.equal(mergeCodebuddyUpdatedAt(1000, 2000), 2000)
  assert.equal(mergeCodebuddyUpdatedAt(3000, 2000), 3000)
  assert.equal(mergeCodebuddyUpdatedAt(null, 2000), 2000)
  assert.equal(mergeCodebuddyUpdatedAt(3000, null), 3000)
  assert.equal(mergeCodebuddyUpdatedAt(null, null), null)
})

test('claimCodebuddySessionForSend passes through when no claim is required', async () => {
  // CodeBuddy 渲染端无 claim 链路（P2：主进程内存绑定）：未显式禁止 resume 时直接放行
  const noBinding = await claimCodebuddySessionForSend({})
  assert.deepEqual(noBinding, { ok: true, claimed: false })

  const unclaimedBinding = await claimCodebuddySessionForSend({ cliSessionId: 'cb-1' })
  assert.deepEqual(unclaimedBinding, { ok: true, claimed: false })
})

test('restoreCodebuddyActiveRuns rehydrates running tabs by sessionId=chatKey', () => {
  const chatA = { sessionId: 'chat-cb-1', thinking: false, _awaitingDone: false }
  const chatB = { sessionId: 'chat-cb-2', thinking: false, _awaitingDone: false }

  const restored = restoreCodebuddyActiveRuns(
    [chatA, chatB],
    [{ chatKey: 'chat-cb-1', startedAt: 4242, cliSessionId: 'cb-thread-9' }],
  )

  assert.equal(restored, 1)
  assert.equal(chatA.thinking, true)
  assert.equal(chatA._awaitingDone, true)
  assert.equal(chatA._thinkingStart, 4242)
  assert.equal(chatA.cliSessionId, 'cb-thread-9')
  assert.equal(chatB.thinking, false)
})

test('mergeScannedChatsPreservingRuntime keeps locked and unbound runtime chats', () => {
  const lockedChat = { id: 'chat-cb-1', thinking: true, _awaitingDone: true }
  const unboundDraft = { id: 'chat-cb-draft', thinking: false, _awaitingDone: false, cliSessionId: null }
  const restoredChat = { id: 'chat-cb-restored', _restoredFromPanelState: true, cliSessionId: null }
  const replacedChat = { id: 'chat-cb-2', cliSessionId: 'cb-2', thinking: false, _awaitingDone: false }

  const merged = mergeScannedChatsPreservingRuntime(
    [lockedChat, unboundDraft, restoredChat, replacedChat],
    [
      { id: 'chat-cb-2', cliSessionId: 'cb-2' },
      { id: 'chat-cb-3', cliSessionId: 'cb-3' },
    ],
    { activeChatId: 'chat-cb-draft' },
  )

  assert.deepEqual(merged.map(c => c.id), [
    'chat-cb-2', 'chat-cb-3', 'chat-cb-1', 'chat-cb-draft', 'chat-cb-restored',
  ])
})

// ---------------------------------------------------------------------------
// C3：改名落在面板状态后，侧栏刷新 / 重启 / 扫描重建都不得丢
// ---------------------------------------------------------------------------

test('C3: rebuilding the sidebar from a scan inherits user renames by cliSessionId', () => {
  const existing = [
    { id: 'chat-12', cliSessionId: 'cli-a', name: '我的命名', _userRenamed: true, titleSource: 'user' },
    { id: 'chat-13', cliSessionId: 'cli-b', name: '自动标题', _userRenamed: false, titleSource: 'provider' },
  ]
  const scanned = [
    { id: 'chat-cli-a', cliSessionId: 'cli-a', name: '首条用户消息截断', _userRenamed: false, titleSource: 'provider' },
    { id: 'chat-cli-b', cliSessionId: 'cli-b', name: '另一条自动标题', _userRenamed: false, titleSource: 'provider' },
    { id: 'chat-cli-c', cliSessionId: 'cli-c', name: '新扫出的会话', _userRenamed: false, titleSource: 'provider' },
  ]
  const next = inheritCodebuddyUserTitles(scanned, existing)
  assert.equal(next.length, 3)
  assert.deepEqual(next[0], {
    id: 'chat-cli-a', cliSessionId: 'cli-a', name: '我的命名', _userRenamed: true, titleSource: 'user',
  })
  assert.equal(next[1], scanned[1], '没有用户改名的 chat 保持原引用')
  assert.equal(next[2], scanned[2])
  assert.equal(scanned[0].name, '首条用户消息截断', '入参不被改写')

  // 没有任何用户改名：原数组原样返回
  assert.equal(inheritCodebuddyUserTitles(scanned, [existing[1]]), scanned)
  assert.equal(inheritCodebuddyUserTitles(scanned, []), scanned)
  assert.deepEqual(inheritCodebuddyUserTitles([], existing), [])
})

test('C3: the panel keeps user titles across refresh, restart and scan rebuild (source contract)', () => {
  const panel = fs.readFileSync(
    new URL('../packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', import.meta.url),
    'utf8',
  )
  // 侧栏刷新：已有 chat 对象上的用户改名不被扫描标题覆盖
  assert.match(panel, /if \(!cached\._userRenamed && summary\.title\) cached\.name = summary\.title/)
  // 重启：面板状态恢复时带回 name / titleSource / _userRenamed
  assert.match(panel, /titleSource: c\.titleSource \|\| \(c\._userRenamed \? 'user' : ''\),\s*_userRenamed: Boolean\(c\._userRenamed\),/)
  // 扫描重建（选目录 / 控制台跳转）：按 cliSessionId 继承
  assert.match(panel, /runtime\.inheritUserTitles\(\s*scoped\.map\(s => buildChatFromSessionSummary\(s\)\),\s*proj\.chats,?\s*\)/)
  // 渲染端：IPC 成功才落面板状态（失败仍报错返回）
  assert.match(panel, /if \(!result\?\.success\) \{\s*ElMessage\.error\(result\?\.error \|\| t\('agent\.renameFailed'\)\)\s*return\s*\}\s*\} catch \(e\) \{\s*ElMessage\.error\(e\?\.message \|\| t\('agent\.renameFailed'\)\)\s*return/)
  assert.match(panel, /chat\.name = newName\s*chat\._userRenamed = true\s*chat\.titleSource = 'user'/)
})

console.log('codebuddy session lifecycle test passed')
