import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import {
  applyClaudeMetrics,
  buildPersistableClaudeChat,
  isClaudeAbortPending,
  isClaudeTurnLocked,
  markClaudeAbortRequested,
  markClaudeDone,
  markClaudeIdle,
  markClaudeStreamActivity,
  markClaudeTurnStarting,
  mergeScannedChatsPreservingRuntime,
  restoreClaudeActiveRuns,
  sanitizeClaudePersistedMetrics,
} from '../packages/agent/src/components/claudeCode/utils/claudeRuntimeState.mjs'

test('扫描刷新把编排物化的运行中会话与 transcript 扫描结果合并为同一行并保留运行态', () => {
  const running = {
    id: 'chat-session-orch-mxvkw2caj9fl',
    sessionId: 'session-orch-mxvkw2caj9fl',
    cliSessionId: 'session-orch-mxvkw2caj9fl',
    filePath: '',
    name: '修复2-Claude模型校验',
    thinking: true,
    _thinkingStart: 1000,
    _claudeRuntimeState: 'streaming',
    metrics: { thinking: true },
    messages: [{ role: 'user', text: '继续' }],
    updatedAt: null,
    fileSize: null,
  }
  const scanned = {
    id: 'chat-orch-mxvkw2caj9fl',
    sessionId: 'session-orch-mxvkw2caj9fl',
    cliSessionId: '5e00ae50-d24d-429a-999b-a22dfed4c4a0',
    filePath: 'C:/Users/demo/.claude/projects/repo/5e00ae50-d24d-429a-999b-a22dfed4c4a0.jsonl',
    name: '修复2-Claude模型校验',
    thinking: false,
    messages: [],
    updatedAt: 1797756110000,
    fileSize: 2504320,
  }

  const merged = mergeScannedChatsPreservingRuntime([running], [scanned])
  assert.equal(merged.length, 1)
  assert.equal(merged[0], running, '保留运行中的 chat 对象，流式消息与锁不丢')
  assert.equal(running.thinking, true)
  assert.equal(running._claudeRuntimeState, 'streaming')
  assert.equal(running._thinkingStart, 1000)
  assert.equal(running.id, 'chat-session-orch-mxvkw2caj9fl')
  assert.equal(running.sessionId, 'session-orch-mxvkw2caj9fl')
  assert.equal(running.cliSessionId, '5e00ae50-d24d-429a-999b-a22dfed4c4a0')
  assert.equal(running.filePath, scanned.filePath)
  assert.equal(running.fileSize, 2504320)
  assert.equal(running.updatedAt, 1797756110000)
})

test('扫描刷新合并已有重复项（含不同 id 形态）且保持用户重命名标题', () => {
  const runtimeChat = {
    id: 'chat-session-orch-x',
    sessionId: 'session-orch-x',
    cliSessionId: 'cli-x',
    name: '用户改名',
    _userRenamed: true,
    titleSource: 'user',
    thinking: true,
    messages: [],
    updatedAt: 100,
    fileSize: 10,
  }
  const scanChat = {
    id: 'chat-orch-x',
    sessionId: 'session-orch-x',
    cliSessionId: 'cli-x',
    name: '扫描标题',
    titleSource: 'provider',
    thinking: false,
    messages: [],
    updatedAt: 200,
    fileSize: 20,
  }
  const anotherDup = {
    id: 'chat-cli-x',
    sessionId: 'session-cli-x',
    cliSessionId: 'cli-x',
    name: '重复项',
    thinking: false,
    messages: [],
    updatedAt: 150,
    fileSize: 15,
  }
  const merged = mergeScannedChatsPreservingRuntime([runtimeChat, anotherDup], [scanChat])
  assert.equal(merged.length, 1)
  assert.equal(merged[0].id, 'chat-session-orch-x')
  assert.equal(merged[0].name, '用户改名')
  assert.equal(merged[0].titleSource, 'user')
  assert.equal(merged[0].thinking, true)
  assert.equal(merged[0].updatedAt, 200)
  assert.equal(merged[0].fileSize, 20)

  // 同一对象既在 existing 又在 scanned（刷新缓存命中路径）不会重复
  const mergedSame = mergeScannedChatsPreservingRuntime([runtimeChat], [runtimeChat, scanChat])
  assert.equal(mergedSame.length, 1)
})

test('扫描刷新应用活动会话 id 作为代表项，且不保留失效的陈旧绑定会话', () => {
  const activeScan = {
    id: 'chat-orch-active',
    sessionId: 'session-orch-active',
    cliSessionId: 'cli-active',
    name: '扫描标题',
    updatedAt: 500,
    fileSize: 100,
    messages: [],
  }
  const runtimeDup = {
    id: 'chat-session-orch-active',
    sessionId: 'session-orch-active',
    cliSessionId: 'session-orch-active',
    name: '修复中',
    thinking: true,
    _thinkingStart: 50,
    _claudeRuntimeState: 'streaming',
    messages: [],
  }
  const stale = {
    id: 'chat-stale',
    sessionId: 'session-stale',
    cliSessionId: 'cli-stale',
    filePath: 'C:/Users/demo/.claude/projects/repo/stale.jsonl',
    messages: [],
  }
  const merged = mergeScannedChatsPreservingRuntime(
    [runtimeDup, stale],
    [activeScan],
    { activeChatId: 'chat-orch-active' },
  )
  assert.equal(merged.length, 1)
  assert.equal(merged[0].id, 'chat-orch-active')
  assert.equal(merged[0].thinking, true)
  assert.equal(merged[0].cliSessionId, 'cli-active')

  // 旧版运行态对账能按 sessionId 变体命中
  const tab = { id: 'chat-session-orch-z', sessionId: 'session-orch-z', thinking: false, metrics: {} }
  assert.equal(restoreClaudeActiveRuns([tab], [{ chatKey: 'session-orch-z', startedAt: 123 }]), 1)
  assert.equal(tab.thinking, true)

  const streamSource = fs.readFileSync(
    new URL('../packages/agent/src/components/claudeCode/composables/useClaudeAgentStream.js', import.meta.url),
    'utf8',
  )
  assert.match(streamSource, /tab\.cliSessionId === tab\.sessionId[\s\S]{0,80}tab\.cliSessionId = cliSessionId/)
})

test('Claude runtime starting to done clears lifecycle fields and binds session identity', () => {
  const tab = {
    thinking: false,
    _thinkingStart: null,
    currentAssistantId: 'assistant-1',
    metrics: { thinking: false },
  }

  markClaudeTurnStarting(tab, 1000)
  assert.equal(tab.thinking, true)
  assert.equal(tab._thinkingStart, 1000)
  assert.equal(tab._pendingSessionBinding, true)
  assert.equal(isClaudeTurnLocked(tab), true)

  markClaudeDone(tab, {
    cliSessionId: 'cli-1',
    filePath: 'C:/Users/demo/.claude/projects/repo/cli-1.jsonl',
    reason: 'completed',
  })

  assert.equal(tab.cliSessionId, 'cli-1')
  assert.equal(tab.filePath, 'C:/Users/demo/.claude/projects/repo/cli-1.jsonl')
  assert.equal(tab.thinking, false)
  assert.equal(tab._thinkingStart, null)
  assert.equal(tab.currentAssistantId, null)
  assert.equal(tab.metrics.thinking, false)
  assert.equal(tab._claudeRuntimeState, 'done')
})

test('late stream activity after done does not revive thinking', () => {
  const tab = { thinking: true, _thinkingStart: 1000, metrics: { thinking: true } }

  markClaudeDone(tab, { reason: 'completed' })
  markClaudeStreamActivity(tab, { type: 'assistant' }, 2000)

  assert.equal(tab.thinking, false)
  assert.equal(tab._thinkingStart, null)
  assert.equal(tab.metrics.thinking, false)
})

test('late stream activity after explicit idle does not revive thinking', () => {
  const tab = { thinking: true, _thinkingStart: 1000, metrics: { thinking: true } }

  markClaudeIdle(tab)
  markClaudeStreamActivity(tab, { type: 'assistant' }, 2000)

  assert.equal(tab.thinking, false)
  assert.equal(tab._thinkingStart, null)
  assert.equal(tab.metrics.thinking, false)
  assert.equal(tab._claudeRuntimeState, 'idle')
})

test('late metrics thinking does not own runtime state after done', () => {
  const tab = { thinking: true, _thinkingStart: 1000, metrics: { thinking: true } }

  markClaudeDone(tab, { reason: 'completed' })
  applyClaudeMetrics(tab, { thinking: true, durationMs: 5000 })

  assert.equal(tab.thinking, false)
  assert.equal(tab._thinkingStart, null)
  assert.equal(tab.metrics.thinking, false)
})

test('abort remains locked until the owned runtime confirms completion', () => {
  const tab = { thinking: true, _thinkingStart: 1000, currentAssistantId: 'a1' }

  markClaudeAbortRequested(tab)

  assert.equal(tab.thinking, false)
  assert.equal(tab._thinkingStart, null)
  assert.equal(tab.currentAssistantId, null)
  assert.equal(isClaudeTurnLocked(tab), true)
  assert.equal(isClaudeAbortPending(tab), true)

  markClaudeDone(tab, { reason: 'aborted' })

  assert.equal(tab.thinking, false)
  assert.equal(isClaudeTurnLocked(tab), false)
  assert.equal(isClaudeAbortPending(tab), false)
  assert.equal(tab._claudeRuntimeState, 'aborted')
})

test('persistable Claude chat strips memory-only runtime state', () => {
  const persistable = buildPersistableClaudeChat({
    id: 'chat-1',
    thinking: true,
    _thinkingStart: 12345,
    currentAssistantId: 'a1',
    _claudeRuntimeState: 'streaming',
    draftText: 'do not persist this',
    metrics: {
      thinking: true,
      model: 'claude-sonnet',
      inputTokens: 25825894,
      outputTokens: 570331,
      cacheReadTokens: 128519552,
      cacheCreationTokens: 123,
      durationMs: 617112,
      costUsd: 42,
      contextUsage: 164130,
      contextWindow: 200000,
    },
  })

  assert.equal(persistable.thinking, false)
  assert.equal(persistable._thinkingStart, null)
  assert.equal(persistable.currentAssistantId, null)
  assert.equal(persistable.metrics.thinking, false)
  assert.equal(persistable.metrics.model, 'claude-sonnet')
  assert.equal(persistable.metrics.inputTokens, undefined)
  assert.equal(persistable.metrics.outputTokens, undefined)
  assert.equal(persistable.metrics.cacheReadTokens, undefined)
  assert.equal(persistable.metrics.cacheCreationTokens, undefined)
  assert.equal(persistable.metrics.durationMs, undefined)
  assert.equal(persistable.metrics.costUsd, undefined)
  assert.equal(persistable.metrics.contextUsage, 164130)
  assert.equal(persistable.metrics.contextWindow, 200000)
  assert.equal(persistable.draftText, '')
  assert.equal(Object.hasOwn(persistable, '_claudeRuntimeState'), false)
})

test('persisted Claude metrics sanitizer preserves session fields only', () => {
  const sanitized = sanitizeClaudePersistedMetrics({
    model: 'claude-sonnet',
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 200,
    cacheCreationTokens: 10,
    durationMs: 1234,
    costUsd: 1,
    contextUsage: 9000,
    contextWindow: 200000,
    gitBranch: 'main',
    gitChanges: 2,
    thinking: true,
  })

  assert.equal(sanitized.inputTokens, undefined)
  assert.equal(sanitized.outputTokens, undefined)
  assert.equal(sanitized.cacheReadTokens, undefined)
  assert.equal(sanitized.cacheCreationTokens, undefined)
  assert.equal(sanitized.durationMs, undefined)
  assert.equal(sanitized.costUsd, undefined)
  assert.equal(sanitized.contextUsage, 9000)
  assert.equal(sanitized.contextWindow, 200000)
  assert.equal(sanitized.gitBranch, 'main')
  assert.equal(sanitized.gitChanges, 2)
  assert.equal(sanitized.thinking, false)
})

console.log('claude runtime state test passed')
