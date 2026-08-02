import test from 'node:test'
import assert from 'node:assert/strict'

import { areClaudeMetricsEquivalent } from '../packages/agent/src/components/claudeCode/utils/claudeMetricsMerge.mjs'

test('areClaudeMetricsEquivalent: identical metrics are equivalent', () => {
  const a = {
    sessionId: 'sid-1',
    model: 'sonnet',
    inputTokens: 1000,
    outputTokens: 500,
    cacheReadTokens: 200,
    cacheCreationTokens: 50,
    contextUsage: 30000,
    contextWindow: 200000,
    durationMs: 12000,
    speedOutputPerSec: 40,
    gitBranch: 'main',
    gitChanges: 2,
    thinking: true,
    compacting: false,
    usageApiSessionPct: 12.5,
  }
  assert.equal(areClaudeMetricsEquivalent(a, { ...a }), true)
})

test('areClaudeMetricsEquivalent: token change is NOT equivalent', () => {
  assert.equal(
    areClaudeMetricsEquivalent({ inputTokens: 100 }, { inputTokens: 200 }),
    false,
  )
})

test('areClaudeMetricsEquivalent: durationMs change is NOT equivalent', () => {
  assert.equal(
    areClaudeMetricsEquivalent({ durationMs: 1000 }, { durationMs: 2000 }),
    false,
  )
})

test('areClaudeMetricsEquivalent: gitBranch change is NOT equivalent', () => {
  assert.equal(
    areClaudeMetricsEquivalent({ gitBranch: 'main' }, { gitBranch: 'dev' }),
    false,
  )
})

test('areClaudeMetricsEquivalent: thinking change is NOT equivalent', () => {
  assert.equal(
    areClaudeMetricsEquivalent({ thinking: true }, { thinking: false }),
    false,
  )
})

test('areClaudeMetricsEquivalent: 0 vs undefined treated equal (missing turn token sample)', () => {
  // thinking 期间无 token 样本时 mergeAgentRuntimeMetrics 会删除 token 字段，
  // 数值字段 0 与缺失应视为等效，避免思考期因字段缺失反复替换 tab.metrics。
  assert.equal(areClaudeMetricsEquivalent({ inputTokens: 0 }, {}), true)
  assert.equal(areClaudeMetricsEquivalent({ outputTokens: 0 }, { outputTokens: 0 }), true)
})

test('areClaudeMetricsEquivalent: usageApi fields included', () => {
  assert.equal(
    areClaudeMetricsEquivalent({ usageApiSessionPct: null }, { usageApiSessionPct: 30 }),
    false,
  )
  assert.equal(
    areClaudeMetricsEquivalent({ usageApiWeeklyPct: 5 }, { usageApiWeeklyPct: 5 }),
    true,
  )
})

test('areClaudeMetricsEquivalent: non-rendering field change stays equivalent (contextSource)', () => {
  // contextSource 不进 KEYS（不影响 UI 渲染），变化不应触发 tab.metrics 替换。
  assert.equal(
    areClaudeMetricsEquivalent({ contextSource: 'system-context' }, { contextSource: 'usage-estimate' }),
    true,
  )
})
