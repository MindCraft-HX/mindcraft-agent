import test from 'node:test'
import assert from 'node:assert/strict'

import {
  COMMON_METRICS_KEYS,
  FINAL_SOURCE_GIVEN,
  TURN_TOKEN_KEYS,
  areCommonMetricsEquivalent,
  areMetricsEquivalentByKeys,
  createMetricsAdapter,
  createMetricsEquivalence,
  pickTurnTokenFields,
  projectMetricsPayload,
} from '../packages/agent/src/components/agentCommon/utils/metricsSnapshot.mjs'
import { claudeMetricsAdapter, CLAUDE_METRICS_EXTRA_KEYS } from '../packages/agent/src/components/claudeCode/utils/claudeMetricsAdapter.mjs'
import { codexMetricsAdapter } from '../packages/agent/src/components/codeX/utils/codexMetricsAdapter.mjs'
import { codebuddyMetricsAdapter, CODEBUDDY_METRICS_EXTRA_KEYS } from '../packages/agent/src/components/codeBuddy/utils/codebuddyMetricsAdapter.mjs'
import { antigravityMetricsAdapter, ANTIGRAVITY_METRICS_EXTRA_KEYS } from '../packages/agent/src/components/antigravity/utils/antigravityMetricsAdapter.mjs'
import { areAgentMetricsEquivalent, mergeAgentMetrics } from '../packages/agent/src/components/agentCommon/utils/agentMetricsMerge.mjs'
import { areClaudeMetricsEquivalent } from '../packages/agent/src/components/claudeCode/utils/claudeMetricsMerge.mjs'
import { areCodexMetricsEquivalent, mergeCodexMetrics } from '../packages/agent/src/components/codeX/utils/codexMetricsMerge.mjs'
import { buildStatusBarMetricsView, createDefaultAgentMetrics } from '../packages/agent/src/components/agentCommon/composables/useAgentMetricsController.js'

const ADAPTERS = [claudeMetricsAdapter, codexMetricsAdapter, codebuddyMetricsAdapter, antigravityMetricsAdapter]

test('COMMON_METRICS_KEYS: 公共 15 键，唯一且冻结', () => {
  assert.equal(COMMON_METRICS_KEYS.length, 15)
  assert.equal(new Set(COMMON_METRICS_KEYS).size, 15)
  assert.equal(Object.isFrozen(COMMON_METRICS_KEYS), true)
  assert.deepEqual([...COMMON_METRICS_KEYS], [
    'sessionId', 'model', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens',
    'contextUsage', 'contextWindow', 'durationMs', 'costUsd', 'speedOutputPerSec',
    'gitBranch', 'gitChanges', 'thinking', 'compacting',
  ])
})

test('COMMON_METRICS_KEYS: 与状态栏默认对象的字段同源', () => {
  // 状态栏默认对象 = 公共 15 键 + usageApiSessionPct（Claude 的本家键之一，默认 null）。
  const defaultKeys = Object.keys(createDefaultAgentMetrics())
  assert.deepEqual(
    [...COMMON_METRICS_KEYS].sort(),
    defaultKeys.filter((key) => key !== 'usageApiSessionPct').sort(),
  )
  const view = buildStatusBarMetricsView({
    sessionId: 'tab-session',
    model: 'tab-model',
    metrics: Object.fromEntries(COMMON_METRICS_KEYS.map((key) => [key, key])),
  }, { model: 'view-model', compacting: true })
  for (const key of COMMON_METRICS_KEYS) {
    assert.equal(Object.prototype.hasOwnProperty.call(view, key), true, `状态栏对象缺少字段 ${key}`)
  }
  // view 的 model / sessionId / compacting 由面板传入与 tab 决定，不从 tab.metrics 取。
  assert.equal(view.model, 'view-model')
  assert.equal(view.sessionId, 'tab-session')
  assert.equal(view.compacting, true)
  assert.equal(buildStatusBarMetricsView({ metrics: { model: 'm', inputTokens: 3 } }).inputTokens, 3)
})

test('projectMetricsPayload: 增量只含声明过且载荷里确实有的键', () => {
  const { increment, thinking } = projectMetricsPayload(
    { sessionId: 'sid-1', model: 'glm', inputTokens: 120, notDeclared: 'x', numTurns: 3 },
    codexMetricsAdapter,
  )
  assert.deepEqual(increment, { sessionId: 'sid-1', model: 'glm', inputTokens: 120 })
  assert.equal(thinking, null)
})

test('projectMetricsPayload: 载荷里没有的字段不补 0（缺字段的样本不用 0 覆盖已知值）', () => {
  const { increment } = projectMetricsPayload({ outputTokens: 7, contextUsage: 100 }, codexMetricsAdapter)
  assert.equal(Object.prototype.hasOwnProperty.call(increment, 'inputTokens'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(increment, 'cacheReadTokens'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(increment, 'durationMs'), false)
  assert.deepEqual(increment, { outputTokens: 7, contextUsage: 100 })
})

test('projectMetricsPayload: 载荷里显式给的 0 原样保留', () => {
  const { increment } = projectMetricsPayload({ inputTokens: 0, outputTokens: 0, costUsd: 0 }, codexMetricsAdapter)
  assert.deepEqual(increment, { inputTokens: 0, outputTokens: 0, costUsd: 0 })
})

test('projectMetricsPayload: 不修改载荷，返回新对象', () => {
  const payload = Object.freeze({ inputTokens: 5, thinking: true })
  const first = projectMetricsPayload(payload, codexMetricsAdapter)
  const second = projectMetricsPayload(payload, codexMetricsAdapter)
  assert.notEqual(first.increment, payload)
  assert.notEqual(first.increment, second.increment)
  assert.deepEqual(payload, { inputTokens: 5, thinking: true })
})

test('projectMetricsPayload: 载荷为空或不是对象时增量是空的', () => {
  assert.deepEqual(projectMetricsPayload({}, codexMetricsAdapter), { increment: {}, thinking: null })
  assert.deepEqual(projectMetricsPayload(null, codexMetricsAdapter), { increment: {}, thinking: null })
  assert.deepEqual(projectMetricsPayload('text', codexMetricsAdapter), { increment: {}, thinking: null })
})

test('projectMetricsPayload: 没有 adapter 时按公共 15 键投影，thinking 进快照', () => {
  const { increment, thinking } = projectMetricsPayload({ inputTokens: 3, thinking: false, extra: 1 })
  assert.deepEqual(increment, { inputTokens: 3, thinking: false })
  assert.equal(thinking, false)
})

test('projectMetricsPayload: 附加键进增量', () => {
  const { increment } = projectMetricsPayload(
    { inputTokens: 1, usageApiSessionPct: 12.5, usageApiWeeklyReset: '2026-12-19T00:00:00Z', contextSource: 'x' },
    claudeMetricsAdapter,
  )
  assert.deepEqual(increment, {
    inputTokens: 1, usageApiSessionPct: 12.5, usageApiWeeklyReset: '2026-12-19T00:00:00Z',
  })
})

test('snapshotThinking=false：thinking 不进增量，但单独返回给运行态', () => {
  for (const adapter of [codexMetricsAdapter, codebuddyMetricsAdapter, antigravityMetricsAdapter]) {
    assert.equal(adapter.snapshotThinking, false, adapter.id)
    const { increment, thinking } = projectMetricsPayload({ inputTokens: 1, thinking: true }, adapter)
    assert.equal(Object.prototype.hasOwnProperty.call(increment, 'thinking'), false, adapter.id)
    assert.equal(thinking, true, adapter.id)
  }
})

test('snapshotThinking=true（默认）：thinking 随载荷进增量', () => {
  const { increment, thinking } = projectMetricsPayload({ inputTokens: 1, thinking: true }, claudeMetricsAdapter)
  assert.deepEqual(increment, { inputTokens: 1, thinking: true })
  assert.equal(thinking, true)
})

test('mapPayload：派生键；载荷自己带了公共键时以载荷为准；载荷没带源字段时不派生', () => {
  const adapter = createMetricsAdapter({
    id: 'x',
    extraKeys: ['contextUsed', 'contextSize'],
    snapshotThinking: false,
    mapPayload: payload => ({
      ...(Object.prototype.hasOwnProperty.call(payload, 'contextUsed') ? { contextUsage: payload.contextUsed } : {}),
      ...(Object.prototype.hasOwnProperty.call(payload, 'contextSize') ? { contextWindow: payload.contextSize } : {}),
    }),
  })
  assert.deepEqual(
    adapter.project({ inputTokens: 10, contextUsed: 1200, contextSize: 100000 }).increment,
    { inputTokens: 10, contextUsed: 1200, contextSize: 100000, contextUsage: 1200, contextWindow: 100000 },
  )
  const overridden = adapter.project({ contextUsed: 10, contextSize: 100, contextUsage: 999, contextWindow: 888 }).increment
  assert.equal(overridden.contextUsage, 999)
  assert.equal(overridden.contextWindow, 888)
  const absent = adapter.project({ inputTokens: 1 }).increment
  assert.equal(Object.prototype.hasOwnProperty.call(absent, 'contextUsage'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(absent, 'contextWindow'), false)
})

test('Antigravity 的上下文映射：contextUsed / contextSize → contextUsage / contextWindow（K.7 第 3 条）', () => {
  const { increment, thinking } = antigravityMetricsAdapter.project({
    sessionId: 's1', model: 'gemini-4-carbon', source: 'usage_update', scope: 'turn-live',
    contextUsed: 12870, contextSize: 1048576, contextMatchesTotal: true, _runId: 'agy-1',
  })
  assert.deepEqual(increment, {
    sessionId: 's1', model: 'gemini-4-carbon', contextUsage: 12870, contextWindow: 1048576,
    source: 'usage_update', scope: 'turn-live', _runId: 'agy-1', contextMatchesTotal: true,
  })
  assert.equal(thinking, null)
  // 原来的两个字段名不再进快照。
  assert.equal(Object.prototype.hasOwnProperty.call(increment, 'contextUsed'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(increment, 'contextSize'), false)
  // 载荷自己带了公共键时以载荷为准。
  const overridden = antigravityMetricsAdapter.project({ contextUsed: 10, contextSize: 100, contextUsage: 999, contextWindow: 888 }).increment
  assert.equal(overridden.contextUsage, 999)
  assert.equal(overridden.contextWindow, 888)
  // 真实录制里每轮的第一条载荷只带上下文、用量还是 0：状态栏在这一条之后就会出环。
  const live = antigravityMetricsAdapter.project({ sessionId: 's1', model: 'm', source: 'usage_update', scope: 'turn-live', contextUsed: 0, contextSize: 1048576, _runId: 'agy-1' }).increment
  assert.deepEqual([live.contextUsage, live.contextWindow], [0, 1048576])
  // 载荷不带上下文字段时不派生：tab.metrics 里原有的上下文保持原值。
  const none = antigravityMetricsAdapter.project({ sessionId: 's1', inputTokens: 1 }).increment
  assert.equal(Object.prototype.hasOwnProperty.call(none, 'contextUsage'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(none, 'contextWindow'), false)
})

test('areMetricsEquivalentByKeys：数字按数字比（缺失按 0），其余 nullish 归一后严格相等', () => {
  assert.equal(areMetricsEquivalentByKeys({ inputTokens: 0 }, {}, ['inputTokens']), true)
  assert.equal(areMetricsEquivalentByKeys({ inputTokens: 3 }, { inputTokens: 3.0 }, ['inputTokens']), true)
  assert.equal(areMetricsEquivalentByKeys({ inputTokens: 3 }, { inputTokens: 4 }, ['inputTokens']), false)
  assert.equal(areMetricsEquivalentByKeys({ model: null }, { model: undefined }, ['model']), true)
  assert.equal(areMetricsEquivalentByKeys({ model: 'a' }, {}, ['model']), false)
  assert.equal(areMetricsEquivalentByKeys({ model: 'a' }, { model: 'a' }, ['model']), true)
  assert.equal(areMetricsEquivalentByKeys(null, null, ['model']), true)
})

test('areCommonMetricsEquivalent：只比公共 15 键', () => {
  const base = { inputTokens: 1, model: 'm', gitBranch: 'b' }
  assert.equal(areCommonMetricsEquivalent(base, { ...base }), true)
  assert.equal(areCommonMetricsEquivalent(base, { ...base, inputTokens: 2 }), false)
  assert.equal(areCommonMetricsEquivalent(base, { ...base, durationMs: 500 }), false)
  assert.equal(areCommonMetricsEquivalent(base, { ...base, compacting: true }), false)
  assert.equal(areCommonMetricsEquivalent(base, { ...base, usageApiSessionPct: 42, contextSource: 'x' }), true)
})

test('createMetricsEquivalence：公共键加本家键，附加键变了判定为不等效', () => {
  const areEquivalent = createMetricsEquivalence(['usageApiSessionPct', 'inputTokens'])
  assert.equal(areEquivalent({ inputTokens: 1 }, { inputTokens: 1, usageApiSessionPct: 0 }), true)
  assert.equal(areEquivalent({ inputTokens: 1 }, { inputTokens: 1, usageApiSessionPct: 30 }), false)
  assert.equal(areEquivalent({ inputTokens: 1, usageApiSessionPct: 30 }, { inputTokens: 2, usageApiSessionPct: 30 }), false)
  assert.equal(areEquivalent({ usageApiWeeklyPct: 5 }, { usageApiWeeklyPct: 6 }), true)
})

test('createMetricsAdapter：冻结对象；keys 是公共键加附加键，equivalenceKeys 是公共键加有读者的附加键', () => {
  const adapter = createMetricsAdapter({ id: 'x', extraKeys: ['zz', 'inputTokens', 'zz'], displayedExtraKeys: ['zz', 'notDeclared'] })
  assert.equal(Object.isFrozen(adapter), true)
  assert.equal(Object.isFrozen(adapter.keys), true)
  assert.equal(Object.isFrozen(adapter.equivalenceKeys), true)
  assert.equal(adapter.id, 'x')
  assert.deepEqual(adapter.keys, [...COMMON_METRICS_KEYS, 'zz'])
  assert.deepEqual(adapter.extraKeys, ['zz'])
  assert.deepEqual(adapter.displayedExtraKeys, ['zz'])
  assert.deepEqual(adapter.equivalenceKeys, [...COMMON_METRICS_KEYS, 'zz'])
  assert.equal(adapter.snapshotThinking, true)
  assert.equal(adapter.mapPayload, null)
  assert.deepEqual(adapter.project({ zz: 9, inputTokens: 1, other: 2 }).increment, { inputTokens: 1, zz: 9 })
  // 没有声明有读者的附加键：附加键只进快照，不进等效判定。
  const unread = createMetricsAdapter({ id: 'y', extraKeys: ['zz'] })
  assert.deepEqual(unread.keys, [...COMMON_METRICS_KEYS, 'zz'])
  assert.deepEqual(unread.equivalenceKeys, [...COMMON_METRICS_KEYS])
  assert.equal(unread.areEquivalent({}, { zz: 1 }), true)
  assert.equal(adapter.areEquivalent({}, { zz: 1 }), false)
})

test('createMetricsAdapter：finalSource 声明页脚的终值来源（given / 判定函数 / 未声明）', () => {
  // 未声明：任何载荷都不是终值来源。
  const none = createMetricsAdapter({ id: 'n' })
  assert.equal(none.finalSource, null)
  assert.equal(none.finalRank({ scope: 'turn-final' }), null)
  assert.equal(none.pickTurnTokens({ inputTokens: 1, outputTokens: 2 }), null)
  // given：交来的对象就是终值，不顶替（rank 总是 'final'）。
  const given = createMetricsAdapter({ id: 'g', finalSource: FINAL_SOURCE_GIVEN })
  assert.equal(given.finalRank({}), 'final')
  assert.equal(given.finalRank(undefined), 'final')
  assert.deepEqual(given.pickTurnTokens({ inputTokens: 1, outputTokens: 2, costUsd: 0.5, model: 'm' }), { inputTokens: 1, outputTokens: 2, costUsd: 0.5 })
  assert.equal(given.pickTurnTokens({ model: 'm' }), null)
  assert.equal(given.pickTurnTokens(null), null)
  // 判定函数：按载荷决定 rank。
  const custom = createMetricsAdapter({
    id: 'c',
    finalSource: payload => (payload.scope === 'turn-final' ? (payload.source === 'prompt_result' ? 'final-override' : 'final') : null),
  })
  assert.equal(custom.finalRank({ scope: 'turn-live' }), null)
  assert.equal(custom.finalRank({ scope: 'turn-final', source: 'usage_update' }), 'final')
  assert.equal(custom.finalRank({ scope: 'turn-final', source: 'prompt_result' }), 'final-override')
  const fields = { inputTokens: 5, outputTokens: 6, cacheReadTokens: 7, cacheCreationTokens: 8, durationMs: 9, costUsd: 0.1, scope: 'turn-final', source: 'prompt_result', sessionId: 's' }
  assert.deepEqual(custom.pickTurnTokens(fields), { inputTokens: 5, outputTokens: 6, cacheReadTokens: 7, cacheCreationTokens: 8, durationMs: 9, costUsd: 0.1 })
  assert.equal(custom.pickTurnTokens({ ...fields, scope: 'turn-live' }), null)
  // 判定函数抛错以外的返回值（undefined / 空串）一律按 null。
  const loose = createMetricsAdapter({ id: 'l', finalSource: () => undefined })
  assert.equal(loose.finalRank({ inputTokens: 1 }), null)
  assert.equal(loose.pickTurnTokens({ inputTokens: 1 }), null)
  assert.deepEqual([...TURN_TOKEN_KEYS], ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'durationMs', 'costUsd', 'completedAt'])
  // pickTurnTokenFields 只取确实有的字段，值原样（不规范化、不补 0）。
  assert.deepEqual(pickTurnTokenFields({ inputTokens: 0, outputTokens: 'x', model: 'm' }), { inputTokens: 0, outputTokens: 'x' })
  assert.equal(pickTurnTokenFields({ model: 'm' }), null)
  assert.equal(pickTurnTokenFields(null), null)
})

test('createMetricsAdapter：adapter.areEquivalent 与 createMetricsEquivalence(有读者的附加键) 是同一个判定', () => {
  const adapter = createMetricsAdapter({ id: 'x', extraKeys: ['zz'], displayedExtraKeys: ['zz'] })
  const reference = createMetricsEquivalence(['zz'])
  const cases = [
    [{ zz: 1 }, { zz: 1 }],
    [{ zz: 1 }, { zz: 2 }],
    [{ model: 'a' }, { model: 'b' }],
    [{}, { costUsd: 0 }],
  ]
  for (const [a, b] of cases) assert.equal(adapter.areEquivalent(a, b), reference(a, b))
})

test('四家 adapter：声明', () => {
  assert.equal(claudeMetricsAdapter.id, 'claude')
  assert.deepEqual(claudeMetricsAdapter.extraKeys, ['usageApiSessionPct', 'usageApiWeeklyPct', 'usageApiSessionReset', 'usageApiWeeklyReset'])
  assert.deepEqual(claudeMetricsAdapter.equivalenceKeys, [...COMMON_METRICS_KEYS, ...CLAUDE_METRICS_EXTRA_KEYS])
  assert.equal(claudeMetricsAdapter.snapshotThinking, true)

  assert.equal(codexMetricsAdapter.id, 'codex')
  assert.deepEqual(codexMetricsAdapter.extraKeys, [])
  assert.deepEqual(codexMetricsAdapter.equivalenceKeys, [...COMMON_METRICS_KEYS])
  assert.equal(codexMetricsAdapter.snapshotThinking, false)

  assert.equal(codebuddyMetricsAdapter.id, 'codebuddy')
  assert.deepEqual(codebuddyMetricsAdapter.extraKeys, ['source', 'scope', '_runId'])
  assert.deepEqual(codebuddyMetricsAdapter.equivalenceKeys, [...COMMON_METRICS_KEYS])
  assert.equal(codebuddyMetricsAdapter.snapshotThinking, false)

  assert.equal(antigravityMetricsAdapter.id, 'antigravity')
  assert.deepEqual(antigravityMetricsAdapter.extraKeys, [
    'source', 'scope', '_runId', 'calculatedTotalTokens', 'reportedTotalTokens',
    'totalMatches', 'contextMatchesTotal',
  ])
  assert.deepEqual(antigravityMetricsAdapter.equivalenceKeys, [...COMMON_METRICS_KEYS])
  assert.equal(antigravityMetricsAdapter.snapshotThinking, false)
  assert.equal(typeof antigravityMetricsAdapter.mapPayload, 'function')
  // 其余三家没有派生规则。
  for (const adapter of [claudeMetricsAdapter, codexMetricsAdapter, codebuddyMetricsAdapter]) {
    assert.equal(adapter.mapPayload, null, adapter.id)
  }

  assert.deepEqual(CLAUDE_METRICS_EXTRA_KEYS, [...claudeMetricsAdapter.extraKeys])
  assert.deepEqual(CODEBUDDY_METRICS_EXTRA_KEYS, [...codebuddyMetricsAdapter.extraKeys])
  assert.deepEqual(ANTIGRAVITY_METRICS_EXTRA_KEYS, [...antigravityMetricsAdapter.extraKeys])
  // 页脚的终值来源（K.3.2）：Claude、Codex 由主进程定（given）；WorkBuddy、Antigravity 是判定函数。
  assert.equal(claudeMetricsAdapter.finalSource, 'given')
  assert.equal(codexMetricsAdapter.finalSource, 'given')
  assert.equal(typeof codebuddyMetricsAdapter.finalSource, 'function')
  assert.equal(typeof antigravityMetricsAdapter.finalSource, 'function')
  for (const adapter of ADAPTERS) {
    assert.equal(Object.isFrozen(adapter), true, adapter.id)
    assert.equal(Object.isFrozen(adapter.keys), true, adapter.id)
    assert.deepEqual(adapter.keys.slice(0, 15), [...COMMON_METRICS_KEYS], adapter.id)
    assert.deepEqual(adapter.equivalenceKeys.slice(0, 15), [...COMMON_METRICS_KEYS], adapter.id)
    assert.deepEqual(adapter.project({ inputTokens: 4 }), projectMetricsPayload({ inputTokens: 4 }, adapter), adapter.id)
  }
})

test('四家 adapter：Claude 的额度字段变了触发不等效；其余三家的附加键没有读者，变了仍等效', () => {
  assert.equal(claudeMetricsAdapter.areEquivalent({}, { usageApiWeeklyReset: 'x' }), false)
  assert.equal(claudeMetricsAdapter.areEquivalent({ usageApiSessionPct: null }, { usageApiSessionPct: 30 }), false)
  assert.equal(codexMetricsAdapter.areEquivalent({}, { numTurns: 3, usageApiSessionPct: null }), true)
  assert.equal(codebuddyMetricsAdapter.areEquivalent({ source: 'live' }, { source: 'final' }), true)
  assert.equal(codebuddyMetricsAdapter.areEquivalent({}, { scope: 'turn' }), true)
  assert.equal(antigravityMetricsAdapter.areEquivalent({}, { contextUsed: 5 }), true)
  assert.equal(antigravityMetricsAdapter.areEquivalent({}, { totalMatches: true }), true)
})

test('与既有合并模块同源：公共版委托公共 15 键，Claude 版是公共键加本家 4 键', () => {
  assert.equal(areAgentMetricsEquivalent({ inputTokens: 1, usageApiSessionPct: 1 }, { inputTokens: 1, usageApiSessionPct: 2 }), true)
  assert.equal(areAgentMetricsEquivalent({ inputTokens: 1 }, { inputTokens: 2 }), false)
  assert.equal(areClaudeMetricsEquivalent({ inputTokens: 1, usageApiSessionPct: 1 }, { inputTokens: 1, usageApiSessionPct: 2 }), false)
  assert.equal(areClaudeMetricsEquivalent({ inputTokens: 1, contextSource: 'a' }, { inputTokens: 1, contextSource: 'b' }), true)
  // Codex 的转发壳：与公共版是同一个函数。
  assert.equal(areCodexMetricsEquivalent, areAgentMetricsEquivalent)
  assert.equal(mergeCodexMetrics, mergeAgentMetrics)
  const merged = mergeAgentMetrics({ gitBranch: 'feature', gitChanges: 2 }, { model: 'gpt' }, { sessionId: 'sid' })
  assert.deepEqual(merged, { gitBranch: 'feature', gitChanges: 2, model: 'gpt', sessionId: 'sid' })
})
