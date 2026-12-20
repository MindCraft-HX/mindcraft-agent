import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import {
  getSessionChatIdentityKeys,
  getSessionKeyVariants,
  isPlaceholderSessionCliId,
} from '../packages/agent/src/components/agentCommon/utils/sessionRuntimeState.mjs'
import {
  mergeScannedCodexChats,
  restoreCodexActiveRuns,
} from '../packages/agent/src/components/codeX/utils/sessionLifecycle.mjs'
import {
  mergeScannedChatsPreservingRuntime as mergeScannedAntigravityChats,
  restoreAntigravityActiveRuns,
} from '../packages/agent/src/components/antigravity/utils/runtimeState.mjs'
import {
  mergeScannedChatsPreservingRuntime as mergeScannedCodebuddyChats,
  restoreCodebuddyActiveRuns,
} from '../packages/agent/src/components/codeBuddy/utils/codebuddyRuntimeState.mjs'

test('session key variants normalize provider prefixes and nested orchestration keys', () => {
  assert.deepEqual(getSessionKeyVariants('session-orch-cdx-abc'), ['session-orch-cdx-abc', 'orch-cdx-abc'])
  assert.deepEqual(getSessionKeyVariants('orch-cdx-abc'), ['orch-cdx-abc'])
  assert.deepEqual(getSessionKeyVariants('codex-session-session-orch-cdx-abc'), [
    'codex-session-session-orch-cdx-abc', 'session-orch-cdx-abc', 'orch-cdx-abc',
  ])
  assert.deepEqual(getSessionKeyVariants('antigravity-session-cli-ag'), [
    'antigravity-session-cli-ag', 'cli-ag',
  ])
  assert.deepEqual(getSessionKeyVariants('codebuddy-session-cli-cb'), [
    'codebuddy-session-cli-cb', 'cli-cb',
  ])
  assert.deepEqual(getSessionKeyVariants('session-uuid-1'), ['session-uuid-1', 'uuid-1'])
})

test('placeholder cliSessionId detection keeps canonical provider session ids as real bindings', () => {
  assert.equal(isPlaceholderSessionCliId({ sessionId: 'session-orch-cdx-abc', cliSessionId: 'session-orch-cdx-abc' }), true)
  assert.equal(isPlaceholderSessionCliId({ sessionId: 'session-orch-cdx-abc', cliSessionId: 'orch-cdx-abc' }), true)
  assert.equal(isPlaceholderSessionCliId({
    sessionId: 'codex-session-session-orch-cdx-abc',
    cliSessionId: 'session-orch-cdx-abc',
  }), true)
  // 规范前缀 + 真实 CLI id（扫描侧/普通会话）不是占位
  assert.equal(isPlaceholderSessionCliId({ sessionId: 'session-uuid-1', cliSessionId: 'uuid-1' }), false)
  assert.equal(isPlaceholderSessionCliId({ sessionId: 'codex-session-thread-1', cliSessionId: 'thread-1' }), false)
  assert.equal(isPlaceholderSessionCliId({ sessionId: 'antigravity-session-cli-ag', cliSessionId: 'cli-ag' }), false)
  assert.equal(isPlaceholderSessionCliId({ sessionId: 'codebuddy-session-cli-cb', cliSessionId: 'cli-cb' }), false)
})

test('Codex 扫描刷新合并编排会话：保留运行中对象与 sessionId，并补真实 cliSessionId/transcript 元数据', () => {
  const running = {
    id: 'chat-session-orch-cdx-abc',
    sessionId: 'session-orch-cdx-abc',
    cliSessionId: 'session-orch-cdx-abc',
    name: 'Codex 编排任务',
    thinking: true,
    _awaitingDone: true,
    _thinkingStart: 100,
    _codexRuntimeState: 'streaming',
    messages: [{ id: 1, role: 'assistant', text: '进行中' }],
    updatedAt: null,
    fileSize: null,
  }
  const scanned = {
    id: 'chat-session-orch-cdx-abc',
    sessionId: 'codex-session-session-orch-cdx-abc',
    cliSessionId: 'thread-1',
    filePath: 'C:/Users/demo/.codex/sessions/thread-1.jsonl',
    name: 'Codex 编排任务',
    thinking: false,
    messages: [],
    updatedAt: 1797756110000,
    fileSize: 4096,
  }
  const merged = mergeScannedCodexChats([running], [scanned])
  assert.equal(merged.length, 1)
  assert.equal(merged[0], running, '运行中的 chat 对象必须保留')
  assert.equal(running.id, 'chat-session-orch-cdx-abc')
  assert.equal(running.sessionId, 'session-orch-cdx-abc', '编排 sessionId 不得被扫描前缀形态覆盖')
  assert.equal(running.cliSessionId, 'thread-1', '占位 cliSessionId 应换成真实 CLI UUID')
  assert.equal(running.filePath, scanned.filePath)
  assert.equal(running.fileSize, 4096)
  assert.equal(running.updatedAt, 1797756110000)
  assert.equal(running.thinking, true)
  assert.equal(running._codexRuntimeState, 'streaming')
  assert.equal(running.messages.length, 1)
})

test('Antigravity 扫描刷新按绑定 chatKey 或真实 cliSessionId 合并，且保留编排 sessionId', () => {
  // 运行中主进程 bindings 已就绪：扫描 chatKey 直接是 session-orch-ag-*
  const boundRunning = {
    id: 'chat-session-orch-ag-abc',
    sessionId: 'session-orch-ag-abc',
    cliSessionId: 'session-orch-ag-abc',
    thinking: true,
    _thinkingStart: 10,
    _antigravityRuntimeState: 'streaming',
    messages: [{ id: 1, role: 'user', text: '跑一下' }],
  }
  const boundScanned = {
    id: 'chat-session-orch-ag-abc',
    sessionId: 'session-orch-ag-abc',
    cliSessionId: 'cli-ag',
    filePath: 'C:/Users/demo/.antigravity/cli-ag.jsonl',
    thinking: false,
    messages: [],
    updatedAt: 1797756120000,
    fileSize: 2048,
  }
  const mergedBound = mergeScannedAntigravityChats([boundRunning], [boundScanned])
  assert.equal(mergedBound.length, 1)
  assert.equal(mergedBound[0], boundRunning)
  assert.equal(boundRunning.cliSessionId, 'cli-ag')
  assert.equal(boundRunning.thinking, true)

  // 重启后主进程 bindings 为空：扫描回退 antigravity-session-<cli>，靠真实 cliSessionId 匹配
  const restoredRunning = {
    id: 'chat-session-orch-ag-def',
    sessionId: 'session-orch-ag-def',
    cliSessionId: 'cli-ag-2',
    name: 'AGY 编排',
    thinking: false,
    messages: [{ id: 1, role: 'user', text: '历史' }],
  }
  const fallbackScanned = {
    id: 'chat-antigravity-session-cli-ag-2',
    sessionId: 'antigravity-session-cli-ag-2',
    cliSessionId: 'cli-ag-2',
    filePath: 'C:/Users/demo/.antigravity/cli-ag-2.jsonl',
    name: 'AGY 编排',
    thinking: false,
    messages: [],
    updatedAt: 1797756130000,
    fileSize: 1024,
  }
  const mergedFallback = mergeScannedAntigravityChats([restoredRunning], [fallbackScanned])
  assert.equal(mergedFallback.length, 1)
  assert.equal(mergedFallback[0], restoredRunning)
  assert.equal(restoredRunning.sessionId, 'session-orch-ag-def')
  assert.equal(restoredRunning.filePath, fallbackScanned.filePath)
  assert.equal(restoredRunning.updatedAt, 1797756130000)
})

test('CodeBuddy 扫描刷新合并裸 cliSessionId 摘要与编排会话，并保留运行态', () => {
  const running = {
    id: 'chat-session-orch-cbb-abc',
    sessionId: 'session-orch-cbb-abc',
    cliSessionId: 'cli-cb',
    name: 'WB 编排任务',
    thinking: true,
    _awaitingDone: true,
    _thinkingStart: 20,
    _codebuddyRuntimeState: 'streaming',
    messages: [{ id: 1, role: 'assistant', text: '回答中' }],
  }
  const scanned = {
    id: 'chat-cli-cb',
    sessionId: 'codebuddy-session-cli-cb',
    cliSessionId: 'cli-cb',
    filePath: 'C:/Users/demo/.codebuddy/projects/demo/cli-cb.jsonl',
    name: 'WB 编排任务',
    thinking: false,
    messages: [],
    updatedAt: 1797756140000,
    fileSize: 8192,
  }
  const merged = mergeScannedCodebuddyChats([running], [scanned])
  assert.equal(merged.length, 1)
  assert.equal(merged[0], running)
  assert.equal(running.id, 'chat-session-orch-cbb-abc')
  assert.equal(running.sessionId, 'session-orch-cbb-abc', '编排 chatKey 映射不得被扫描 sessionId 替换')
  assert.equal(running.cliSessionId, 'cli-cb')
  assert.equal(running.filePath, scanned.filePath)
  assert.equal(running.fileSize, 8192)
  assert.equal(running.updatedAt, 1797756140000)
  assert.equal(running.thinking, true)
})

test('三家 restoreActiveRuns 按身份变体命中运行中会话并回填真实 cliSessionId', () => {
  const codexTab = { id: 'chat-x', sessionId: 'codex-session-session-orch-cdx-x', thinking: false, _awaitingDone: false }
  assert.equal(restoreCodexActiveRuns([codexTab], [{
    chatKey: 'session-orch-cdx-x', cliSessionId: 'thread-x', startedAt: 55,
  }]), 1)
  assert.equal(codexTab.thinking, true)
  assert.equal(codexTab._thinkingStart, 55)
  assert.equal(codexTab.cliSessionId, 'thread-x')

  const agyTab = { sessionId: 'antigravity-session-cli-ag', thinking: false, _awaitingDone: false }
  assert.equal(restoreAntigravityActiveRuns([agyTab], [{
    chatKey: 'cli-ag', cliSessionId: 'cli-ag', startedAt: 66,
  }]), 1)
  assert.equal(agyTab._antigravityRuntimeState, 'starting')
  assert.equal(agyTab._thinkingStart, 66)

  const cbTab = { sessionId: 'session-orch-cbb-z', cliSessionId: 'session-orch-cbb-z', thinking: false, _awaitingDone: false }
  assert.equal(restoreCodebuddyActiveRuns([cbTab], [{
    chatKey: 'session-orch-cbb-z', cliSessionId: 'cli-cb-z', startedAt: 77,
  }]), 1)
  assert.equal(cbTab.thinking, true)
  assert.equal(cbTab.cliSessionId, 'cli-cb-z')
  assert.equal(cbTab._thinkingStart, 77)
})

test('共享壳 summary 构造避免对已是最终 sessionId 的 chatKey 二次拼接 provider 前缀', () => {
  const shell = fs.readFileSync(
    new URL('../packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue', import.meta.url),
    'utf8',
  )
  assert.match(
    shell,
    /const sessionId = chatKey\.startsWith\(profile\.sessionPrefix\) \|\| chatKey\.startsWith\('session-'\)[\s\S]{0,140}\$\{profile\.sessionPrefix\}\$\{chatKey\}/,
  )
  // CodeBuddy 流式 init 应能替换编排物化留下的占位 cliSessionId
  const wbStream = fs.readFileSync(
    new URL('../packages/agent/src/components/codeBuddy/composables/useCodebuddyAgentStream.js', import.meta.url),
    'utf8',
  )
  assert.match(
    wbStream,
    /if \(msg\.session_id && \(!tab\.cliSessionId \|\| isPlaceholderSessionCliId\(tab\)\)\)/,
  )
})

test('identity keys cover chatKey/sessionId/id variants without merging unrelated sessions', () => {
  const orchestratedKeys = getSessionChatIdentityKeys({
    id: 'chat-session-orch-cbb-x',
    sessionId: 'session-orch-cbb-x',
    cliSessionId: 'cli-x',
  })
  const scanKeys = getSessionChatIdentityKeys({
    id: 'chat-cli-x',
    sessionId: 'codebuddy-session-cli-x',
    cliSessionId: 'cli-x',
  })
  assert.ok(orchestratedKeys.includes('sid:cli-x'))
  assert.ok(scanKeys.includes('sid:cli-x'))
  const unrelated = getSessionChatIdentityKeys({ id: 'chat-other', sessionId: 'codebuddy-session-other', cliSessionId: 'other' })
  assert.equal(orchestratedKeys.some(key => unrelated.includes(key)), false)
})
