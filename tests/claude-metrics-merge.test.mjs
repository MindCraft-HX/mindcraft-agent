import test from 'node:test'
import assert from 'node:assert/strict'

import { areClaudeMetricsEquivalent } from '../packages/agent/src/components/claudeCode/utils/claudeMetricsMerge.mjs'
import { claudeMetricsAdapter, CLAUDE_METRICS_EXTRA_KEYS } from '../packages/agent/src/components/claudeCode/utils/claudeMetricsAdapter.mjs'
import { COMMON_METRICS_KEYS } from '../packages/agent/src/components/agentCommon/utils/metricsSnapshot.mjs'
import { areAgentMetricsEquivalent } from '../packages/agent/src/components/agentCommon/utils/agentMetricsMerge.mjs'
import { useAgentMetricsController } from '../packages/agent/src/components/agentCommon/composables/useAgentMetricsController.js'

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

// 阶段 3（K.3.1，K.7 第 6 条）：等效判定改成“公共键加本家键”之后的两条不变量。
test('areClaudeMetricsEquivalent: 公共 15 键是本家等效键的子集，逐个变化都判为不等效', () => {
  for (const key of COMMON_METRICS_KEYS) {
    assert.equal(claudeMetricsAdapter.equivalenceKeys.includes(key), true, `等效键里缺公共键 ${key}`)
    assert.equal(areClaudeMetricsEquivalent({ [key]: 1 }, { [key]: 2 }), false, `${key} 变了却判为等效`)
  }
  assert.deepEqual(claudeMetricsAdapter.equivalenceKeys, [...COMMON_METRICS_KEYS, ...CLAUDE_METRICS_EXTRA_KEYS])
})

test('areClaudeMetricsEquivalent: 附加键变了会触发 tab.metrics 替换；公共版不会', () => {
  // 同一份数据只差额度字段：Claude 的判定必须判为不等效，否则额度变化时状态栏不刷新。
  const claude = useAgentMetricsController({ areMetricsEquivalent: areClaudeMetricsEquivalent })
  const common = useAgentMetricsController({ areMetricsEquivalent: areAgentMetricsEquivalent })
  for (const key of CLAUDE_METRICS_EXTRA_KEYS) {
    const tab = { metrics: { inputTokens: 10, [key]: 1 } }
    const before = tab.metrics
    claude.applyMetricsToTab(tab, { inputTokens: 10, [key]: 2 })
    assert.notEqual(tab.metrics, before, `${key} 变了，Claude 的 tab.metrics 没有被替换`)
    // 公共版对额度字段不敏感：这是共用壳（WorkBuddy、Antigravity）的现状，额度字段只有 Claude 用。
    const other = { metrics: { inputTokens: 10, [key]: 1 } }
    const otherBefore = other.metrics
    common.applyMetricsToTab(other, { inputTokens: 10, [key]: 2 })
    assert.equal(other.metrics, otherBefore, `${key} 变了，公共版不该替换 tab.metrics`)
  }
  // 公共键没变、附加键也没变：不替换（每秒的轮询推送不触发无谓的响应式刷新）。
  const same = { metrics: { inputTokens: 10, usageApiSessionPct: 30 } }
  const sameBefore = same.metrics
  claude.applyMetricsToTab(same, { inputTokens: 10, usageApiSessionPct: 30 })
  assert.equal(same.metrics, sameBefore, '等效的推送不该替换 tab.metrics')
})
