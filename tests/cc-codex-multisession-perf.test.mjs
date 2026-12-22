import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { computed, ref } from 'vue'

globalThis.requestIdleCallback = globalThis.requestIdleCallback
  || ((cb) => setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 0 }), 0))
globalThis.window = globalThis.window || { electronAPI: {} }

import { renderContent } from '../packages/agent/src/components/agentCommon/render.js'
import { buildProjectTabSummary } from '../packages/agent/src/components/agentCommon/utils/projectTabSummary.mjs'
import { computeRuntimeHighWaterTrim } from '../packages/agent/src/components/agentCommon/utils/runtimeMessageTrim.mjs'
import { useClaudeAgentStream } from '../packages/agent/src/components/claudeCode/composables/useClaudeAgentStream.js'
import { useCodexAgentStream } from '../packages/agent/src/components/codeX/composables/useCodexAgentStream.js'

const require = createRequire(import.meta.url)
const scan = require('../packages/agent/electron/shared/jsonlScan.js')
const transcriptRows = require('../packages/agent/electron/claude/transcriptRows.js')
const { readJsonlPageLinesFromTail } = require('../packages/agent/electron/claude/historyReader.js')
const claudeMetrics = require('../packages/agent/electron/claudeMetrics.js')
const { __test__: claudeAgentTest } = require('../packages/agent/electron/claudeAgent.js')
const { __test__: codexAgentTest } = require('../packages/agent/electron/codexAgent.js')

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-cc-codex-perf-'))
  const cleanup = () => {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}
  }
  try {
    const out = fn(dir)
    if (out && typeof out.then === 'function') {
      return out.finally(cleanup)
    }
    cleanup()
    return out
  } catch (err) {
    cleanup()
    throw err
  }
}

// ---------------------------------------------------------------------------
// 1. Claude JSONL: peekTopLevelType, partial-line single read, O(delta) live poll, O(N) tail page reader
// ---------------------------------------------------------------------------

test('Claude transcriptRows: peekTopLevelType skips large api-request-blob even with embedded assistant/usage strings', () => {
  const fakeEmbedded = '"type":"assistant","usage":{"input_tokens":999,"output_tokens":111},"type":"user"'
  const blobLine = JSON.stringify({
    type: 'api-request-blob',
    sessionId: 'sess-blob',
    hash: 'abc123',
    payload: fakeEmbedded + 'x'.repeat(8192),
  })
  const buf = Buffer.from(blobLine, 'utf8')
  assert.equal(transcriptRows.peekTopLevelType(buf, 0, buf.length), 'api-request-blob')
  assert.equal(transcriptRows.isMetricRowRange(buf, 0, buf.length), false)
  assert.equal(transcriptRows.isTurnBoundaryCandidateRange(buf, 0, buf.length), false)
  assert.equal(transcriptRows.isAssistantUsageCandidateRange(buf, 0, buf.length), false)

  const assistantLine = JSON.stringify({
    type: 'assistant',
    timestamp: '2026-12-22T04:00:02.000Z',
    message: {
      role: 'assistant',
      model: 'claude-sonnet-4-6',
      content: [{ type: 'text', text: 'y'.repeat(4096) }],
      usage: { input_tokens: 120, output_tokens: 45, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 },
    },
  })
  const aBuf = Buffer.from(assistantLine, 'utf8')
  assert.equal(transcriptRows.peekTopLevelType(aBuf, 0, aBuf.length), 'assistant')
  assert.equal(transcriptRows.isMetricRowRange(aBuf, 0, aBuf.length), true)
})

test('Claude metrics: partial multi-KB trailing line without newline is NOT re-read 8x, and completes cleanly on append', async () => {
  await withTempDir(async (dir) => {
    claudeMetrics.__test__.resetTranscriptScanStateForTest()
    const fp = path.join(dir, 'partial-stream.jsonl')
    const userRow = JSON.stringify({
      type: 'user',
      timestamp: '2026-12-22T04:10:00.000Z',
      message: { role: 'user', content: 'Optimize streaming metrics' },
    })
    const firstAssistant = JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-22T04:10:02.000Z',
      message: {
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        usage: { input_tokens: 100, output_tokens: 30, cache_read_input_tokens: 500, cache_creation_input_tokens: 50 },
      },
    })
    fs.writeFileSync(fp, `${userRow}\n${firstAssistant}\n`, 'utf8')

    const initial = await claudeMetrics.__test__.getTokenMetricsByFile(fp)
    assert.equal(initial.inputTokens, 150)
    assert.equal(initial.outputTokens, 30)

    // Append a 200 KB partial line WITHOUT trailing '\n'
    const fullSecondAssistant = JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-22T04:10:05.000Z',
      message: {
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        content: [{ type: 'text', text: 'z'.repeat(200 * 1024) }],
        usage: { input_tokens: 200, output_tokens: 70, cache_read_input_tokens: 600, cache_creation_input_tokens: 0 },
      },
    })
    const cut = Math.floor(fullSecondAssistant.length * 0.75)
    fs.appendFileSync(fp, fullSecondAssistant.slice(0, cut), 'utf8')

    scan.takeReadBytesForTest()
    const mid = await claudeMetrics.__test__.getTokenMetricsByFile(fp)
    const partialReadBytes = scan.takeReadBytesForTest()

    // Must read the ~150 KB partial tail ONCE (not 8 * 150 KB = 1.2 MB)
    assert.ok(partialReadBytes < 320 * 1024, `expected single partial read < 320KB, got ${partialReadBytes}`)
    assert.equal(mid.outputTokens, 30)

    // Complete the partial line with trailing '\n'
    fs.appendFileSync(fp, `${fullSecondAssistant.slice(cut)}\n`, 'utf8')
    const completed = await claudeMetrics.__test__.getTokenMetricsByFile(fp)
    assert.equal(completed.inputTokens, 150 + 200)
    assert.equal(completed.outputTokens, 30 + 70)
    assert.equal(completed.cacheReadTokens, 500 + 600)
  })
})

test('Claude metrics: live tokenSinceMs polling reads newly appended delta in a single O(delta) pass', async () => {
  await withTempDir(async (dir) => {
    claudeMetrics.__test__.resetTranscriptScanStateForTest()
    const fp = path.join(dir, 'live-poll.jsonl')
    const oldLines = []
    const tBase = Date.parse('2026-12-22T03:00:00.000Z')
    oldLines.push(JSON.stringify({
      type: 'user',
      timestamp: new Date(tBase).toISOString(),
      message: { role: 'user', content: 'Old heavy turn' },
    }))
    // 2 MB historical payload
    for (let i = 0; i < 8; i += 1) {
      oldLines.push(JSON.stringify({
        type: 'api-request-blob',
        sessionId: 's1',
        data: 'B'.repeat(256 * 1024),
      }))
    }
    oldLines.push(JSON.stringify({
      type: 'assistant',
      timestamp: new Date(tBase + 5000).toISOString(),
      message: {
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        usage: { input_tokens: 500, output_tokens: 100, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 },
      },
    }))

    const pollStart = tBase + 60_000
    oldLines.push(JSON.stringify({
      type: 'user',
      timestamp: new Date(pollStart + 100).toISOString(),
      message: { role: 'user', content: 'Current streaming turn' },
    }))
    oldLines.push(JSON.stringify({
      type: 'assistant',
      timestamp: new Date(pollStart + 1500).toISOString(),
      message: {
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        usage: { input_tokens: 80, output_tokens: 25, cache_read_input_tokens: 3000, cache_creation_input_tokens: 20 },
      },
    }))
    fs.writeFileSync(fp, `${oldLines.join('\n')}\n`, 'utf8')

    // Warm first poll
    const p1 = await claudeMetrics.__test__.getTokenMetricsByFile(fp, { tokenSinceMs: pollStart })
    assert.equal(p1.inputTokens, 100)
    assert.equal(p1.outputTokens, 25)

    // Append 128 KB api-request-blob + 1 KB assistant usage delta
    const deltaText = [
      JSON.stringify({ type: 'api-request-blob', sessionId: 's1', data: 'D'.repeat(128 * 1024) }),
      JSON.stringify({
        type: 'assistant',
        timestamp: new Date(pollStart + 3000).toISOString(),
        message: {
          role: 'assistant',
          model: 'claude-sonnet-4-6',
          usage: { input_tokens: 60, output_tokens: 45, cache_read_input_tokens: 3100, cache_creation_input_tokens: 0 },
        },
      }),
    ].join('\n') + '\n'
    const deltaByteLen = Buffer.byteLength(deltaText, 'utf8')
    fs.appendFileSync(fp, deltaText, 'utf8')

    scan.takeReadBytesForTest()
    const p2 = await claudeMetrics.__test__.getTokenMetricsByFile(fp, { tokenSinceMs: pollStart })
    const pollReadBytes = scan.takeReadBytesForTest()

    // Single-pass syncRun feed: must read ~deltaByteLen ONCE (never 2x delta or 2MB full file)
    assert.ok(
      pollReadBytes <= deltaByteLen + 8192,
      `expected single-pass O(delta) read <= ${deltaByteLen + 8192}, got ${pollReadBytes}`,
    )
    assert.equal(p2.inputTokens, 100 + 60)
    assert.equal(p2.outputTokens, 25 + 45)
    assert.equal(p2.cacheReadTokens, 3000 + 3100)
  })
})

test('Claude historyReader: readJsonlPageLinesFromTail reassembles multi-chunk (>200KB) lines accurately', () => {
  withTempDir((dir) => {
    const fp = path.join(dir, 'huge-line.jsonl')
    const bigPayload = 'あいうえお-MindCraft-'.repeat(14_000) // > 250 KB UTF-8 multibyte
    const line1 = JSON.stringify({ idx: 1, text: 'head' })
    const line2 = JSON.stringify({ idx: 2, text: bigPayload })
    const line3 = JSON.stringify({ idx: 3, text: 'tail' })
    fs.writeFileSync(fp, `${line1}\n${line2}\n${line3}\n`, 'utf8')

    const page = readJsonlPageLinesFromTail(fp, 0, 10)
    assert.equal(page.lines.length, 3)
    assert.deepEqual(JSON.parse(page.lines[0]), { idx: 1, text: 'head' })
    assert.deepEqual(JSON.parse(page.lines[1]), { idx: 2, text: bigPayload })
    assert.deepEqual(JSON.parse(page.lines[2]), { idx: 3, text: 'tail' })
  })
})

// ---------------------------------------------------------------------------
// 2. Claude async tool old-content reader with 512 KB cap
// ---------------------------------------------------------------------------

test('Claude readClaudeToolOldContentAsync: normalizes CRLF asynchronously and skips files above size cap', async () => {
  await withTempDir(async (dir) => {
    const smallFp = path.join(dir, 'small.js')
    fs.writeFileSync(smallFp, 'const a = 1;\r\nconst b = 2;\r\n', 'utf8')
    const content = await claudeAgentTest.readClaudeToolOldContentAsync(smallFp)
    assert.equal(content, 'const a = 1;\nconst b = 2;\n')

    const missing = await claudeAgentTest.readClaudeToolOldContentAsync(path.join(dir, 'missing.js'))
    assert.equal(missing, '')

    const hugeFp = path.join(dir, 'huge.bundle.js')
    fs.writeFileSync(hugeFp, 'x'.repeat(claudeAgentTest.CLAUDE_TOOL_OLD_CONTENT_MAX_BYTES + 1024), 'utf8')
    const capped = await claudeAgentTest.readClaudeToolOldContentAsync(hugeFp)
    assert.equal(capped, '')
  })
})

// ---------------------------------------------------------------------------
// 3. Codex JSONL: tail + incremental metrics cursor & ordinal-aware history skip
// ---------------------------------------------------------------------------

test('Codex metrics & readSessionFileRange: exec mode rollout with ordinal + multi-MB compacted rows reads O(tail) and skips unused rows', async () => {
  await withTempDir(async (dir) => {
    codexAgentTest.clearCodexJsonlCaches()
    const fp = path.join(dir, 'rollout-exec-ordinal.jsonl')
    const rows = []
    let ordinal = 1
    const pushRow = (type, payload, ts) => {
      rows.push(JSON.stringify({ timestamp: ts, ordinal: ordinal++, type, payload }))
    }

    pushRow('session_meta', { id: 'thr-1', cwd: dir, model: 'gpt-5.4' }, '2026-12-22T01:00:00.000Z')
    // Turn 1 (with 3 MB of compacted + item_completed noise)
    pushRow('turn_context', { turn_id: 't1', cwd: dir, model: 'gpt-5.4' }, '2026-12-22T01:00:01.000Z')
    pushRow('event_msg', { type: 'task_started', turn_id: 't1', model_context_window: 272000 }, '2026-12-22T01:00:01.100Z')
    for (let i = 0; i < 6; i += 1) {
      pushRow('compacted', { message: 'C'.repeat(450 * 1024) }, '2026-12-22T01:00:02.000Z')
      pushRow('event_msg', { type: 'item_completed', item: { id: `ic-${i}`, text: 'I'.repeat(120 * 1024) } }, '2026-12-22T01:00:03.000Z')
    }
    pushRow('event_msg', {
      type: 'token_count',
      info: {
        total_token_usage: { input_tokens: 10000, cached_input_tokens: 8000, output_tokens: 500, total_tokens: 10500 },
        last_token_usage: { input_tokens: 10000, cached_input_tokens: 8000, output_tokens: 500, total_tokens: 10500 },
        model_context_window: 272000,
      },
    }, '2026-12-22T01:00:04.000Z')
    pushRow('event_msg', { type: 'task_complete', turn_id: 't1', duration_ms: 3000 }, '2026-12-22T01:00:05.000Z')

    // Turn 2 (exec mode: no event_msg:user_message, user prompt is response_item:message)
    pushRow('turn_context', { turn_id: 't2', cwd: dir, model: 'gpt-5.4' }, '2026-12-22T01:01:00.000Z')
    pushRow('event_msg', { type: 'task_started', turn_id: 't2', model_context_window: 272000 }, '2026-12-22T01:01:00.100Z')
    pushRow('response_item', {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: 'Check Codex tail metrics' }],
    }, '2026-12-22T01:01:00.200Z')
    pushRow('response_item', {
      type: 'function_call',
      call_id: 'call-99',
      name: 'shell_command',
      arguments: JSON.stringify({ command: 'npm test' }),
    }, '2026-12-22T01:01:01.000Z')
    pushRow('response_item', {
      type: 'function_call_output',
      call_id: 'call-99',
      output: 'all tests green',
    }, '2026-12-22T01:01:02.000Z')
    pushRow('response_item', {
      type: 'message',
      role: 'assistant',
      phase: 'final_answer',
      content: [{ type: 'output_text', text: 'Everything passed!' }],
    }, '2026-12-22T01:01:03.000Z')
    pushRow('event_msg', {
      type: 'token_count',
      info: {
        total_token_usage: { input_tokens: 15000, cached_input_tokens: 12000, output_tokens: 900, total_tokens: 15900 },
        last_token_usage: { input_tokens: 5000, cached_input_tokens: 4000, output_tokens: 400, total_tokens: 5400 },
        model_context_window: 272000,
      },
    }, '2026-12-22T01:01:03.500Z')
    pushRow('event_msg', { type: 'task_complete', turn_id: 't2', duration_ms: 3400 }, '2026-12-22T01:01:03.600Z')

    fs.writeFileSync(fp, `${rows.join('\n')}\n`, 'utf8')
    const fileSize = fs.statSync(fp).size
    assert.ok(fileSize > 3 * 1024 * 1024)

    // Verify ordinal-aware line skipper
    assert.equal(codexAgentTest.shouldSkipCodexHistoryLine(rows[3]), true) // 450KB compacted with ordinal
    assert.equal(codexAgentTest.shouldSkipCodexHistoryLine(rows[4]), true) // 120KB item_completed with ordinal

    scan.takeReadBytesForTest()
    const m1 = await codexAgentTest.getCodexSessionMetricsByFile(fp, '', dir)
    const coldReadBytes = scan.takeReadBytesForTest()

    // Cold scan stops as soon as it crosses Turn 2 task_started -> Turn 1 task_complete (~256 KB tail chunks + 500 B forward replay out of > 3.4 MB)
    assert.ok(coldReadBytes < 300 * 1024, `expected O(tail) read < 300KB on ${fileSize}B file, got ${coldReadBytes}`)
    assert.equal(m1.model, 'gpt-5.4')
    assert.equal(m1.inputTokens, 15000 - 12000)
    assert.equal(m1.cacheReadTokens, 12000)
    assert.equal(m1.outputTokens, 900)
    assert.equal(m1.contextWindow, 272000)

    // Incremental append: reads only O(delta)
    const appendedRow = JSON.stringify({
      timestamp: '2026-12-22T01:01:05.000Z',
      ordinal: ordinal++,
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: { input_tokens: 18000, cached_input_tokens: 14000, output_tokens: 1100, total_tokens: 19100 },
          last_token_usage: { input_tokens: 3000, cached_input_tokens: 2000, output_tokens: 200, total_tokens: 3200 },
          model_context_window: 272000,
        },
      },
    }) + '\n'
    fs.appendFileSync(fp, appendedRow, 'utf8')

    scan.takeReadBytesForTest()
    const m2 = await codexAgentTest.getCodexSessionMetricsByFile(fp, '', dir)
    const deltaReadBytes = scan.takeReadBytesForTest()
    assert.ok(deltaReadBytes < 16 * 1024, `expected incremental O(delta) read < 16KB, got ${deltaReadBytes}`)
    assert.equal(m2.inputTokens, 18000 - 14000)
    assert.equal(m2.cacheReadTokens, 14000)
    assert.equal(m2.outputTokens, 1100)

    // History range restore preserves user, tool, and assistant messages while skipping compacted/item_completed
    const history = codexAgentTest.readSessionFileRange(fp, 0, 60)
    const roles = history.messages.map(m => m.role)
    assert.deepEqual(roles, ['user', 'tool', 'assistant'])
    assert.equal(history.messages[0].text, 'Check Codex tail metrics')
    assert.equal(history.messages[2].text, 'Everything passed!')
  })
})

// ---------------------------------------------------------------------------
// 4. Streaming Markdown & Claude ToolBash large-output folding
// ---------------------------------------------------------------------------

test('renderContent: streaming frames skip expensive full highlight on unclosed fences and match finalized output once closed', () => {
  const closedPrefix = [
    '## Performance Diagnosis',
    '',
    '```javascript',
    'export function computeDelta(prev, next) {',
    '  return Math.max(0, next - prev)',
    '}',
    '```',
    '',
    'Analyzing streaming code block:',
    '',
  ].join('\n')

  const unclosedFrame = `${closedPrefix}\`\`\`typescript\ninterface MetricsSnapshot {\n  inputTokens: number\n  outputTokens: number`
  const streamingHtml = renderContent(unclosedFrame, 'assistant', { streaming: true })
  assert.ok(streamingHtml.includes('code-block'))
  assert.ok(streamingHtml.includes('MetricsSnapshot'))

  const finalDoc = `${unclosedFrame}\n}\n\`\`\`\n\nAll done.`
  const settledFromStream = renderContent(finalDoc, 'assistant', { streaming: false })
  const freshFinal = renderContent(`${finalDoc}\n`, 'assistant', { streaming: false })
  assert.ok(settledFromStream.includes('All done.'))
  // Re-rendering identical finalDoc hits renderCache and equals fresh non-streaming render
  assert.equal(
    settledFromStream,
    renderContent(finalDoc, 'assistant', { streaming: false }),
  )
  assert.ok(freshFinal.includes('hljs-keyword'))
})

test('Claude private ToolBash & ToolPowerShell templates include large-output preview folding', () => {
  const bashVue = fs.readFileSync(
    path.resolve('packages/agent/src/components/claudeCode/components/messages/tools/ToolBash.vue'),
    'utf8',
  )
  const psVue = fs.readFileSync(
    path.resolve('packages/agent/src/components/claudeCode/components/messages/tools/ToolPowerShell.vue'),
    'utf8',
  )
  for (const [name, src] of [['ToolBash.vue', bashVue], ['ToolPowerShell.vue', psVue]]) {
    assert.ok(src.includes('buildBashOutputPreview'), `${name} must use buildBashOutputPreview`)
    assert.ok(src.includes('isLargeOutput'), `${name} must gate full <pre> behind isLargeOutput`)
    assert.ok(src.includes('v-if="showFullOutput"'), `${name} must mount full large-output <pre> only when expanded`)
  }
})

// ---------------------------------------------------------------------------
// 5. Cross-session reactive isolation: projectTabSummary.mjs
// ---------------------------------------------------------------------------

test('buildProjectTabSummary: background chat streaming deltas do not invalidate projectTabSummaries computed', () => {
  const projects = ref([
    {
      id: 'proj-1',
      name: 'mindcraft-agent',
      cwd: 'D:/repo',
      cwdLocked: true,
      hasDoneNotification: false,
      chats: [
        {
          id: 'chat-active',
          thinking: false,
          messages: [{ id: 1, role: 'user', text: 'hello' }],
        },
        {
          id: 'chat-bg',
          thinking: true,
          messages: [
            { id: 2, role: 'user', text: 'long task' },
            { id: 3, role: 'assistant', text: 'Starting...' },
          ],
        },
      ],
    },
  ])

  let computeRuns = 0
  const summaries = computed(() => {
    computeRuns += 1
    return projects.value.map(p => buildProjectTabSummary(p))
  })

  assert.equal(summaries.value[0].runningCount, 1)
  assert.equal(summaries.value[0].hasPendingTool, false)
  assert.equal(computeRuns, 1)

  const bgChat = projects.value[0].chats[1]
  // Simulate 50 streaming text deltas + 10 running/done tool cards in background session
  for (let i = 0; i < 50; i += 1) {
    bgChat.messages[1].text += ` token-${i}`
  }
  for (let i = 0; i < 10; i += 1) {
    const tool = { id: 100 + i, role: 'tool', toolName: 'Bash', status: 'running', text: '' }
    bgChat.messages.push(tool)
    bgChat.messages[bgChat.messages.length - 1].status = 'done'
  }

  // Accessing summaries.value must NOT trigger recomputation because per-chat pending boolean stayed false === false!
  assert.equal(summaries.value[0].hasPendingTool, false)
  assert.equal(computeRuns, 1)

  // Now a tool enters status: 'pending' -> must immediately invalidate and reflect hasPendingTool = true
  const approvalTool = { id: 999, role: 'tool', toolName: 'Bash', status: 'pending' }
  bgChat.messages.push(approvalTool)
  assert.equal(summaries.value[0].hasPendingTool, true)
  assert.equal(computeRuns, 2)

  // Resolving pending -> done immediately updates back to false
  projects.value[0].chats[1].messages[projects.value[0].chats[1].messages.length - 1].status = 'done'
  assert.equal(summaries.value[0].hasPendingTool, false)
  assert.equal(computeRuns, 3)
})

// ---------------------------------------------------------------------------
// 6. Background session streaming batching & runtime high-water trimming
// ---------------------------------------------------------------------------

test('useClaudeAgentStream & useCodexAgentStream: background chat batches text deltas and flushes immediately on tab switch', () => {
  let msgSeq = 0
  const nextMsgId = () => `m-${++msgSeq}`
  const activeId = ref('chat-fg')

  // --- Claude background stream ---
  const claudeFg = { id: 'chat-fg', sessionId: 'cc-fg', messages: [], thinking: false, currentAssistantId: null }
  const claudeBg = { id: 'chat-bg', sessionId: 'cc-bg', messages: [], thinking: true, currentAssistantId: null }
  const claudeProjects = ref([{ id: 'p1', chats: [claudeFg, claudeBg] }])
  let claudeScrolls = 0
  const claudeStream = useClaudeAgentStream({
    tabs: computed(() => claudeProjects.value[0].chats),
    projects: claudeProjects,
    getActiveProjectId: () => 'p1',
    getActiveChatId: () => activeId.value,
    isPanelActive: ref(true),
    bgFlushIntervalMs: 60_000,
    scrollBottom: () => { claudeScrolls += 1 },
    saveHistory: () => {},
    nextMsgId,
    isWriteTool: () => false,
    isEditTool: () => false,
    isBashTool: () => false,
    isReadTool: () => false,
    inferToolFailureFromText: () => false,
    createToolMessage: (o) => ({ id: nextMsgId(), role: 'tool', ...o }),
    onNewMessage: () => {},
    trimMessages: () => {},
  })

  for (let i = 0; i < 10; i += 1) {
    claudeStream.onAgentMessage({
      sessionId: 'cc-bg',
      msg: {
        type: 'assistant',
        message: { content: [{ type: 'text', text: `chunk${i} ` }] },
      },
    })
  }
  assert.equal(claudeBg.messages.length, 1)
  assert.equal(claudeBg.messages[0].text, 'chunk0 ', 'initial bubble created once, subsequent 9 deltas stay buffered in non-reactive memory')
  assert.equal(claudeScrolls, 0, 'background stream must not trigger scrollBottom')

  claudeStream.flushTabStream(claudeBg)
  assert.equal(claudeBg.messages[0].text, 'chunk0 chunk1 chunk2 chunk3 chunk4 chunk5 chunk6 chunk7 chunk8 chunk9 ')
  claudeStream.dispose()

  // --- Codex background stream ---
  const codexFg = { id: 'chat-fg', sessionId: 'cx-fg', messages: [], thinking: false, currentAssistantId: null }
  const codexBg = { id: 'chat-bg', sessionId: 'cx-bg', messages: [], thinking: true, currentAssistantId: null }
  const codexProjects = ref([{ id: 'p1', chats: [codexFg, codexBg] }])
  let codexScrolls = 0
  const codexStream = useCodexAgentStream({
    tabs: computed(() => codexProjects.value[0].chats),
    projects: codexProjects,
    getActiveProjectId: () => 'p1',
    getActiveChatId: () => activeId.value,
    isPanelActive: ref(true),
    bgFlushIntervalMs: 60_000,
    scrollBottom: () => { codexScrolls += 1 },
    saveHistory: () => {},
    nextMsgId,
    isWriteTool: () => false,
    isEditTool: () => false,
    isBashTool: () => false,
    isReadTool: () => false,
    inferToolFailureFromText: () => false,
    createToolMessage: (o) => ({ id: nextMsgId(), role: 'tool', ...o }),
    onNewMessage: () => {},
    trimMessages: () => {},
  })

  let built = ''
  for (let i = 0; i < 10; i += 1) {
    built += `step${i} `
    codexStream.onAgentMessage({
      sessionId: 'cx-bg',
      msg: {
        type: 'item.updated',
        item: { id: 'am-1', type: 'agent_message', text: built },
      },
    })
  }
  assert.equal(codexBg.messages.length, 1)
  assert.equal(codexBg.messages[0].text, 'step0', 'initial bubble created once, subsequent deltas buffered')
  assert.equal(codexScrolls, 0)

  codexStream.flushTabStream(codexBg)
  assert.equal(codexBg.messages[0].text, built.trim())
  codexStream.dispose()
})

test('computeRuntimeHighWaterTrim: trims long 100+ step turns with hysteresis while protecting pending approvals and scrolled-up readers', () => {
  const makeMsgs = (count) => Array.from({ length: count }, (_, idx) => ({
    id: idx + 1,
    role: 'tool',
    status: 'done',
    text: `step-${idx + 1}`,
  }))

  // Below 2x maxMessages (120): no trim
  const under = computeRuntimeHighWaterTrim(makeMsgs(120), { maxMessages: 60, isBackground: true })
  assert.equal(under.trimmed, false)

  // Active user scrolled up at 150 messages (< 5x = 300): deferred so viewport does not jump
  const deferred = computeRuntimeHighWaterTrim(makeMsgs(150), {
    maxMessages: 60,
    isBackground: false,
    isPinnedToBottom: false,
  })
  assert.equal(deferred.trimmed, false)

  // Background or pinned-to-bottom at 130 messages with an early pending approval card at index 5:
  const msgsWithPending = makeMsgs(130)
  msgsWithPending[5] = { id: 6, role: 'tool', status: 'pending', requestId: 'req-approval-1', text: 'rm -rf build' }
  const trimmed = computeRuntimeHighWaterTrim(msgsWithPending, {
    maxMessages: 60,
    isBackground: true,
    croppedNoticeField: '_claudeHistoryCroppedNotice',
    createCroppedNotice: () => ({ id: 'notice-1', role: 'system', text: 'cropped' }),
  })
  assert.equal(trimmed.trimmed, true)
  assert.equal(trimmed.nextMessages[0]._claudeHistoryCroppedNotice, true)
  assert.ok(
    trimmed.nextMessages.some(m => m.requestId === 'req-approval-1'),
    'pending interactive approval card must never be dropped by runtime trim',
  )
  // 1 leading notice + 1 preserved pending + 89 tail = 91
  assert.equal(trimmed.nextMessages.length, 91)
})
