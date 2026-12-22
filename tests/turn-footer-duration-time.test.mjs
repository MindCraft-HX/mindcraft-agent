import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

import {
  formatTurnDuration,
  formatCompletedAt,
  attachTurnTokensToLastRenderableMessage,
} from '../packages/agent/src/components/agentCommon/utils/turnTokensAttachment.mjs'
import { sanitizePersistedMetrics } from '../packages/agent/src/components/agentCommon/utils/persistedMetrics.mjs'
import { antigravityMetricsAdapter } from '../packages/agent/src/components/antigravity/utils/antigravityMetricsAdapter.mjs'
import { antigravityEventsToMessages } from '../packages/agent/src/components/antigravity/utils/historyEvents.mjs'
import { codebuddyEventsToMessages } from '../packages/agent/src/components/codeBuddy/utils/codebuddyHistoryEvents.mjs'

const require = createRequire(import.meta.url)
const turnStore = require('../packages/agent/electron/tokenMetrics/turnStore.js')
const { annotateClaudeHistoryMessagesWithTurnTokens } = require('../packages/agent/electron/claude/historyReader.js')
const { __test__: codexTest } = require('../packages/agent/electron/codexAgent.js')
const { createAcpSessionTransformer } = require('../packages/agent/electron/antigravity/acpSessionTransform.js')
const { transcriptRowsToEvents } = require('../packages/agent/electron/antigravity/historyReader.js')
const { readCodebuddyHistorySync } = require('../packages/agent/electron/codebuddy/historyReader.js')

test('formatTurnDuration formats sub-minute, minute, and hour durations cleanly', () => {
  assert.equal(formatTurnDuration(0), '')
  assert.equal(formatTurnDuration(-500), '')
  assert.equal(formatTurnDuration(9000), '9.0s')
  assert.equal(formatTurnDuration(83000), '1m 23s')
  assert.equal(formatTurnDuration(120000), '2m')
  assert.equal(formatTurnDuration(3900000), '1h 5m')
})

test('formatCompletedAt formats same-day HH:mm, cross-day MM-DD HH:mm, full tooltip, and rejects invalid/synthetic timestamps', () => {
  const now = new Date(2026, 11, 22, 20, 30, 0) // 2026-12-22 20:30:00 local
  const sameDay = new Date(2026, 11, 22, 19, 45, 7).getTime()
  const crossDay = new Date(2026, 11, 21, 9, 5, 3).getTime()

  assert.deepEqual(formatCompletedAt(sameDay, now), {
    short: '19:45',
    full: '2026-12-22 19:45:07',
  })

  assert.deepEqual(formatCompletedAt(crossDay, now), {
    short: '12-21 09:05',
    full: '2026-12-21 09:05:03',
  })

  // Missing / invalid / pre-2000 synthetic test timestamps must not display 1970-01-01
  assert.equal(formatCompletedAt(0, now), null)
  assert.equal(formatCompletedAt(null, now), null)
  assert.equal(formatCompletedAt(8, now), null)
})

test('sanitizePersistedMetrics never persists completedAt or durationMs in panel state', () => {
  const sanitized = sanitizePersistedMetrics({
    totalInputTokens: 500,
    inputTokens: 100,
    outputTokens: 50,
    durationMs: 12345,
    completedAt: Date.UTC(2026, 11, 22, 11, 45, 0),
    costUsd: 0.05,
  })
  assert.equal(sanitized.totalInputTokens, 500)
  assert.equal('durationMs' in sanitized, false)
  assert.equal('completedAt' in sanitized, false)
  assert.equal('inputTokens' in sanitized, false)
})

test('TurnStore records real completedAt on finalize without reusing previous turn', () => {
  const chatKey = 'test:footer-turn-store'
  turnStore.removeStore(chatKey)
  try {
    const t0 = Date.UTC(2026, 11, 22, 10, 0, 0)
    const t1 = t0 + 15000
    turnStore.beginTurn({ chatKey, provider: 'claude', providerSessionId: 's1' })
    const { snapshot } = turnStore.submitSample({
      chatKey,
      provider: 'claude',
      providerSessionId: 's1',
      source: 'sdk-result',
      phase: 'final',
      inputTokens: 1000,
      outputTokens: 200,
      durationMs: 15000,
      completedAt: t1,
    })
    assert.equal(snapshot.phase, 'final')
    assert.equal(snapshot.durationMs, 15000)
    assert.equal(snapshot.completedAt, t1)

    // Next turn begins clean — never reuses prior turn's durationMs or completedAt
    turnStore.beginTurn({ chatKey, provider: 'claude', providerSessionId: 's1' })
    const nextSnap = turnStore.getCurrentSnapshot(chatKey)
    assert.equal(nextSnap?.durationMs || 0, 0)
    assert.equal(nextSnap?.completedAt || 0, 0)
  } finally {
    turnStore.removeStore(chatKey)
  }
})

test('Claude history restore attaches real durationMs and completedAt and omits when timestamps absent', () => {
  const tStart = '2026-12-22T11:40:00.000Z'
  const tEnd = '2026-12-22T11:41:23.000Z'
  const entriesWithTs = [
    { type: 'user', timestamp: tStart, message: { content: 'hi' } },
    {
      type: 'assistant',
      timestamp: tEnd,
      message: {
        content: [{ type: 'text', text: 'hello' }],
        usage: { input_tokens: 100, output_tokens: 40, cache_read_input_tokens: 20, cache_creation_input_tokens: 5 },
      },
    },
  ]
  const msgsWithTs = [
    { _source_type: 'user', role: 'user', text: 'hi' },
    { _source_type: 'assistant', role: 'assistant', text: 'hello' },
  ]
  annotateClaudeHistoryMessagesWithTurnTokens(msgsWithTs, entriesWithTs)
  assert.equal(msgsWithTs[1]._turnTokens.durationMs, 83000)
  assert.equal(msgsWithTs[1]._turnTokens.completedAt, Date.parse(tEnd))

  // No timestamps in transcript -> never fabricate completedAt or durationMs
  const entriesNoTs = [
    { type: 'user', message: { content: 'hi' } },
    {
      type: 'assistant',
      message: {
        content: [{ type: 'text', text: 'hello' }],
        usage: { input_tokens: 50, output_tokens: 10 },
      },
    },
  ]
  const msgsNoTs = [
    { _source_type: 'user', role: 'user', text: 'hi' },
    { _source_type: 'assistant', role: 'assistant', text: 'hello' },
  ]
  annotateClaudeHistoryMessagesWithTurnTokens(msgsNoTs, entriesNoTs)
  assert.equal(msgsNoTs[1]._turnTokens.durationMs, 0)
  assert.equal(msgsNoTs[1]._turnTokens.completedAt || 0, 0)
})

test('Codex history restore extracts real durationMs and completedAt from rollout JSONL', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-codex-footer-'))
  try {
    const t0 = '2026-12-22T12:00:00.000Z'
    const t1 = '2026-12-22T12:00:45.000Z'
    const fileWithTs = path.join(tmpDir, 'with-ts.jsonl')
    const lines = [
      JSON.stringify({ timestamp: t0, type: 'event_msg', payload: { type: 'task_started' } }),
      JSON.stringify({ timestamp: t0, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'check' }] } }),
      JSON.stringify({
        timestamp: t1,
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            last_token_usage: { input_tokens: 500, cached_input_tokens: 200, output_tokens: 80 },
            total_token_usage: { input_tokens: 500, cached_input_tokens: 200, output_tokens: 80 },
          },
        },
      }),
      JSON.stringify({ timestamp: t1, type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] } }),
      JSON.stringify({ timestamp: t1, type: 'event_msg', payload: { type: 'task_complete' } }),
    ]
    fs.writeFileSync(fileWithTs, `${lines.join('\n')}\n`, 'utf8')

    const page = codexTest.readSessionFileRange(fileWithTs, 0, 50)
    const assistantMsg = page.messages.find((m) => m.role === 'assistant')
    assert.ok(assistantMsg?._turnTokens)
    assert.equal(assistantMsg._turnTokens.durationMs, 45000)
    assert.equal(assistantMsg._turnTokens.completedAt, Date.parse(t1))

    // Without timestamps -> no fabricated completedAt
    const fileNoTs = path.join(tmpDir, 'no-ts.jsonl')
    const noTsLines = [
      JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] } }),
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: { last_token_usage: { input_tokens: 100, output_tokens: 20 } },
        },
      }),
      JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] } }),
    ]
    fs.writeFileSync(fileNoTs, `${noTsLines.join('\n')}\n`, 'utf8')
    const pageNoTs = codexTest.readSessionFileRange(fileNoTs, 0, 50)
    const assistantNoTs = pageNoTs.messages.find((m) => m.role === 'assistant')
    assert.ok(assistantNoTs?._turnTokens)
    assert.equal(assistantNoTs._turnTokens.durationMs, 0)
    assert.equal(assistantNoTs._turnTokens.completedAt || 0, 0)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Antigravity live prompt_result/turn-duration merge and history restore preserve tokens, durationMs, and completedAt', () => {
  // 1. Live acpSessionTransform.complete forwards explicit durationMs + completedAt
  const tDone = Date.UTC(2026, 11, 22, 11, 45, 0)
  const capturedMetrics = []
  const transform = createAcpSessionTransformer({
    onMetrics(sample, meta) { capturedMetrics.push({ sample, meta }) },
  })
  transform.complete({
    stopReason: 'end_turn',
    usage: { inputTokens: 1200, outputTokens: 300, cachedReadTokens: 800 },
  }, { sessionId: 's1', durationMs: 24500, completedAt: tDone })
  assert.equal(capturedMetrics.length, 1)
  assert.equal(capturedMetrics[0].meta.source, 'prompt_result')
  assert.equal(capturedMetrics[0].sample.durationMs, 24500)
  assert.equal(capturedMetrics[0].sample.completedAt, tDone)

  // 2. turn-duration adapter returns final-merge and merges onto existing usage_update footer without wiping tokens
  assert.equal(
    antigravityMetricsAdapter.finalSource({ source: 'turn-duration', scope: 'turn-final', durationMs: 9000, completedAt: tDone }),
    'final-merge',
  )
  const messages = [{
    id: 1,
    role: 'assistant',
    text: 'answer',
    _turnTokens: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 500, cacheCreationTokens: 0, durationMs: 0, costUsd: 0, completedAt: 0 },
  }]
  attachTurnTokensToLastRenderableMessage(messages, { durationMs: 9000, completedAt: tDone }, { merge: true })
  assert.equal(messages[0]._turnTokens.inputTokens, 1000)
  assert.equal(messages[0]._turnTokens.outputTokens, 200)
  assert.equal(messages[0]._turnTokens.cacheReadTokens, 500)
  assert.equal(messages[0]._turnTokens.durationMs, 9000)
  assert.equal(messages[0]._turnTokens.completedAt, tDone)

  // 3. History restore from transcript_full.jsonl rows with real created_at
  const t0 = '2026-12-22T11:40:00.000Z'
  const t1 = '2026-12-22T11:41:05.000Z'
  const rows = [
    { type: 'USER_INPUT', created_at: t0, content: '<USER_REQUEST>analyze</USER_REQUEST>' },
    {
      type: 'PLANNER_RESPONSE',
      created_at: t1,
      content: 'analysis done',
      input_tokens: 600,
      output_tokens: 250,
      cache_read_tokens: 900,
      cache_creation_tokens: 0,
    },
  ]
  const events = transcriptRowsToEvents(rows)
  let agyId = 1
  const uiMessages = antigravityEventsToMessages(events, { nextMsgId: () => agyId++ })
  const assistant = uiMessages.find((m) => m.role === 'assistant')
  assert.ok(assistant?._turnTokens)
  assert.equal(assistant._turnTokens.inputTokens, 600)
  assert.equal(assistant._turnTokens.outputTokens, 250)
  assert.equal(assistant._turnTokens.cacheReadTokens, 900)
  assert.equal(assistant._turnTokens.durationMs, 65000)
  assert.equal(assistant._turnTokens.completedAt, Date.parse(t1))

  // 4. History restore without created_at -> no fabricated completedAt or durationMs
  const rowsNoTs = [
    { type: 'USER_INPUT', content: '<USER_REQUEST>analyze</USER_REQUEST>' },
    { type: 'PLANNER_RESPONSE', content: 'done', input_tokens: 500, output_tokens: 100 },
  ]
  const uiNoTs = antigravityEventsToMessages(transcriptRowsToEvents(rowsNoTs), { nextMsgId: () => agyId++ })
  const assistantNoTs = uiNoTs.find((m) => m.role === 'assistant')
  assert.equal(assistantNoTs._turnTokens.durationMs, 0)
  assert.equal(assistantNoTs._turnTokens.completedAt, 0)
})

test('WorkBuddy history restore attaches real durationMs and completedAt and omits synthetic/missing timestamps', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-wb-footer-'))
  try {
    const t0 = Date.UTC(2026, 11, 22, 13, 0, 0)
    const t1 = t0 + 32000
    const fileWithTs = path.join(tmpDir, 'wb-real.jsonl')
    const lines = [
      JSON.stringify({ type: 'message', role: 'user', timestamp: t0, content: [{ type: 'input_text', text: 'summarize' }] }),
      JSON.stringify({
        type: 'message',
        role: 'assistant',
        timestamp: t1,
        content: [{ type: 'output_text', text: 'summary ready' }],
        message: { usage: { input_tokens: 400, output_tokens: 90, cache_read_input_tokens: 150 } },
      }),
    ]
    fs.writeFileSync(fileWithTs, `${lines.join('\n')}\n`, 'utf8')
    const history = readCodebuddyHistorySync(fileWithTs)
    let idSeq = 1
    const uiMsgs = codebuddyEventsToMessages(history.events, { nextMsgId: () => idSeq++ })
    const assistant = uiMsgs.find((m) => m.role === 'assistant')
    assert.ok(assistant?._turnTokens)
    assert.equal(assistant._turnTokens.inputTokens, 400)
    assert.equal(assistant._turnTokens.outputTokens, 90)
    assert.equal(assistant._turnTokens.cacheReadTokens, 150)
    assert.equal(assistant._turnTokens.durationMs, 32000)
    assert.equal(assistant._turnTokens.completedAt, t1)

    // Missing timestamps -> no fabricated durationMs / completedAt
    const fileNoTs = path.join(tmpDir, 'wb-nots.jsonl')
    const noTsLines = [
      JSON.stringify({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'summarize' }] }),
      JSON.stringify({
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'done' }],
        message: { usage: { input_tokens: 200, output_tokens: 40 } },
      }),
    ]
    fs.writeFileSync(fileNoTs, `${noTsLines.join('\n')}\n`, 'utf8')
    const uiNoTs = codebuddyEventsToMessages(readCodebuddyHistorySync(fileNoTs).events, { nextMsgId: () => idSeq++ })
    const assistantNoTs = uiNoTs.find((m) => m.role === 'assistant')
    assert.ok(assistantNoTs?._turnTokens)
    assert.equal(assistantNoTs._turnTokens.durationMs, 0)
    assert.equal(assistantNoTs._turnTokens.completedAt, 0)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
