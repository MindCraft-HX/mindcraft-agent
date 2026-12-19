import test from 'node:test'
import assert from 'node:assert/strict'

import { areCodexMetricsEquivalent, mergeCodexMetrics } from '../packages/agent/src/components/codeX/utils/codexMetricsMerge.mjs'

test('mergeCodexMetrics preserves git fields from metrics result', () => {
  const merged = mergeCodexMetrics(
    { gitBranch: '', gitChanges: 0, model: '' },
    { model: 'gpt-5', gitBranch: 'main', gitChanges: 3 },
    { sessionId: 'sid-1' },
  )

  assert.equal(merged.gitBranch, 'main')
  assert.equal(merged.gitChanges, 3)
  assert.equal(merged.model, 'gpt-5')
  assert.equal(merged.sessionId, 'sid-1')
})

test('mergeCodexMetrics falls back to base git fields when result omits them', () => {
  const merged = mergeCodexMetrics(
    { gitBranch: 'feature/test', gitChanges: 2 },
    { model: 'gpt-5' },
    {},
  )

  assert.equal(merged.gitBranch, 'feature/test')
  assert.equal(merged.gitChanges, 2)
})

test('areCodexMetricsEquivalent ignores identical repeated payloads', () => {
  const current = {
    sessionId: 'sid-1',
    model: 'gpt-5',
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    contextUsage: 111622,
    contextWindow: 258400,
    durationMs: 1009685,
    gitBranch: 'main',
    gitChanges: 3,
    thinking: false,
  }
  const merged = mergeCodexMetrics(current, {
    sessionId: 'sid-1',
    model: 'gpt-5',
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    contextUsage: 111622,
    contextWindow: 258400,
    durationMs: 1009685,
    gitBranch: 'main',
    gitChanges: 3,
    thinking: false,
  })

  assert.equal(areCodexMetricsEquivalent(current, merged), true)
})

console.log('codex metrics merge test passed')

// 阶段 3（K.3.1）：Codex 没有附加键，等效判定仍是公共 15 键。
test('areCodexMetricsEquivalent: 与公共版是同一个判定，公共键之外的字段变了仍等效', async () => {
  const { areAgentMetricsEquivalent } = await import('../packages/agent/src/components/agentCommon/utils/agentMetricsMerge.mjs')
  const { COMMON_METRICS_KEYS } = await import('../packages/agent/src/components/agentCommon/utils/metricsSnapshot.mjs')
  const { codexMetricsAdapter } = await import('../packages/agent/src/components/codeX/utils/codexMetricsAdapter.mjs')
  assert.equal(areCodexMetricsEquivalent, areAgentMetricsEquivalent)
  assert.deepEqual(codexMetricsAdapter.extraKeys, [])
  assert.deepEqual(codexMetricsAdapter.equivalenceKeys, [...COMMON_METRICS_KEYS])
  for (const key of COMMON_METRICS_KEYS) {
    assert.equal(areCodexMetricsEquivalent({ [key]: 1 }, { [key]: 2 }), false, `${key} 变了却判为等效`)
  }
  assert.equal(areCodexMetricsEquivalent({ inputTokens: 1 }, { inputTokens: 1, usageApiSessionPct: null, numTurns: 3 }), true)
})
