import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildAgentTurnMetrics,
  buildStatusBarMetricsView,
  createDefaultAgentMetrics,
  hasAgentStatusBarSnapshot,
  hasAgentTurnTokenSample,
  mergeAgentRuntimeMetrics,
} from '../packages/agent/src/components/agentCommon/composables/useAgentMetricsController.js'

test('buildAgentTurnMetrics resets turn-owned token fields but preserves context', () => {
  const next = buildAgentTurnMetrics({
    inputTokens: 10,
    outputTokens: 20,
    cacheReadTokens: 30,
    cacheCreationTokens: 5,
    contextUsage: 999,
    contextWindow: 200000,
    gitBranch: 'main',
  })

  assert.equal(next.inputTokens, 0)
  assert.equal(next.outputTokens, 0)
  assert.equal(next.cacheReadTokens, 0)
  assert.equal(next.cacheCreationTokens, 0)
  assert.equal(next.contextUsage, 999)
  assert.equal(next.contextWindow, 200000)
  assert.equal(next.gitBranch, 'main')
})

test('hasAgentTurnTokenSample only returns true for real positive turn token samples', () => {
  assert.equal(hasAgentTurnTokenSample({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 }), false)
  assert.equal(hasAgentTurnTokenSample({ contextUsage: 999 }), false)
  assert.equal(hasAgentTurnTokenSample({ outputTokens: 12 }), true)
})

test('hasAgentStatusBarSnapshot detects visible status data, not default window metadata', () => {
  assert.equal(hasAgentStatusBarSnapshot({}), false)
  assert.equal(hasAgentStatusBarSnapshot({ contextWindow: 200000 }), false)
  assert.equal(hasAgentStatusBarSnapshot({ model: 'gpt-5-codex' }), false)
  assert.equal(hasAgentStatusBarSnapshot({ contextUsage: 1000, contextWindow: 200000 }), true)
  assert.equal(hasAgentStatusBarSnapshot({ outputTokens: 12 }), true)
  assert.equal(hasAgentStatusBarSnapshot({ durationMs: 2500 }), true)
})

test('mergeAgentRuntimeMetrics strips turn tokens from context-only updates while thinking', () => {
  const current = {
    inputTokens: 111,
    outputTokens: 222,
    cacheReadTokens: 333,
    contextUsage: 444,
  }
  const merged = mergeAgentRuntimeMetrics(current, {
    contextUsage: 555,
  }, {
    thinking: true,
    sessionId: 'sid-1',
  })

  assert.equal(merged.inputTokens, 111)
  assert.equal(merged.outputTokens, 222)
  assert.equal(merged.cacheReadTokens, 333)
  assert.equal(merged.contextUsage, 555)
  assert.equal(merged.sessionId, 'sid-1')
})

test('mergeAgentRuntimeMetrics allows finalized/live token samples through', () => {
  const merged = mergeAgentRuntimeMetrics(createDefaultAgentMetrics(), {
    inputTokens: 123,
    outputTokens: 45,
    cacheReadTokens: 6,
  }, {
    thinking: true,
    sessionId: 'sid-2',
  })

  assert.equal(merged.inputTokens, 123)
  assert.equal(merged.outputTokens, 45)
  assert.equal(merged.cacheReadTokens, 6)
  assert.equal(merged.sessionId, 'sid-2')
})

test('buildStatusBarMetricsView derives active session view from tab metrics', () => {
  const view = buildStatusBarMetricsView({
    sessionId: 'sid-3',
    model: 'claude-sonnet',
    metrics: {
      inputTokens: 50,
      contextUsage: 1000,
      gitBranch: 'feature/test',
    },
    _compacting: true,
  }, {
    model: 'claude-sonnet',
    compacting: true,
  })

  assert.equal(view.sessionId, 'sid-3')
  assert.equal(view.model, 'claude-sonnet')
  assert.equal(view.inputTokens, 50)
  assert.equal(view.contextUsage, 1000)
  assert.equal(view.gitBranch, 'feature/test')
  assert.equal(view.compacting, true)
})

// 阶段 3（K.3.1）：四家表驱动——真实载荷经公共投影并进 tab.metrics，再到状态栏对象。
// 回放台 tests/baseline/metrics/statusBarHarness.mjs 执行的是三个面板里原文切出来的 onMetricsUpdate 与
// buildStatusBarMetricsView；这里核对的是这条链路的不变量：一份载荷投影出来的每个公共字段，都能在
// 那一步的状态栏对象里看到同一个值（没有字段被合并弄丢，也没有被改写）。
const { PROVIDERS, readPayloads, replayStatusBar } = await import('./baseline/metrics/statusBarHarness.mjs')
const { COMMON_METRICS_KEYS } = await import('../packages/agent/src/components/agentCommon/utils/metricsSnapshot.mjs')

test('四家：每份载荷经公共投影并进 tab.metrics 的公共字段，逐个出现在那一步的状态栏对象里', async (t) => {
  for (const [provider, spec] of Object.entries(PROVIDERS)) {
    await t.test(provider, () => {
      const events = readPayloads(provider)
      const { steps } = replayStatusBar(provider, events)
      const pushSteps = steps.filter(step => step.event === 'push')
      assert.ok(pushSteps.length >= 2, '推送步骤太少')
      let checked = 0
      for (const step of pushSteps) {
        const event = events.find(item => item.seq === step.seq && item.phase === step.phase)
        const { increment } = spec.adapter.project(event.payload)
        for (const key of COMMON_METRICS_KEYS) {
          // 只看公共字段里载荷确实带了的。thinking 由各家的运行态函数在合并之后改写，不随载荷；
          // sessionId / model 在状态栏对象里以会话为准（view = tab.sessionId || tab.metrics.sessionId）。
          if (key === 'thinking' || key === 'sessionId' || key === 'model') continue
          if (!Object.prototype.hasOwnProperty.call(increment, key)) continue
          assert.equal(step.view[key], increment[key], `${provider} seq ${step.seq}：载荷的 ${key} 经投影、合并之后没有原样出现在状态栏对象里`)
          checked += 1
        }
      }
      assert.ok(checked >= pushSteps.length, '没有核对到任何字段')
    })
  }
})

test('状态栏对象整体展开 tab.metrics（所以没声明的键要在投影处挡住）', () => {
  // 回放台之外的佐证：状态栏对象是默认形状铺底、tab.metrics 整体展开——投影把没声明的键挡在外面，
  // 进不了 tab.metrics，自然也进不了状态栏对象。
  const view = buildStatusBarMetricsView({ metrics: { inputTokens: 9, numTurns: 3 } })
  assert.equal(view.inputTokens, 9)
  assert.equal(view.numTurns, 3)
})

console.log('agent metrics controller test passed')
