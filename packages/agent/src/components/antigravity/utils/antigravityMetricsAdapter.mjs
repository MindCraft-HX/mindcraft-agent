/**
 * Antigravity 的 Metrics adapter（阶段 3，K.3.1）。
 *
 * 载荷带 source、scope、_runId 与 ACP 口径的总量字段，现状都一并进 tab.metrics，这里原样声明为附加键。
 * 这些附加键没有任何读者：只进快照，不进等效判定（共用壳的等效判定仍是公共 15 键）。
 * 载荷不带 thinking（只走运行态）。
 *
 * 载荷的上下文字段名是 contextUsed / contextSize，公共状态栏读的是 contextUsage / contextWindow，
 * 渲染端没有任何地方读这两个名字，所以状态栏现在不出上下文环。
 */
import { createMetricsAdapter } from '../../agentCommon/utils/metricsSnapshot.mjs'

export const ANTIGRAVITY_METRICS_EXTRA_KEYS = Object.freeze([
  'source',
  'scope',
  '_runId',
  'calculatedTotalTokens',
  'reportedTotalTokens',
  'totalMatches',
  'contextMatchesTotal',
  'contextUsed',
  'contextSize',
])

export const antigravityMetricsAdapter = createMetricsAdapter({
  id: 'antigravity',
  extraKeys: ANTIGRAVITY_METRICS_EXTRA_KEYS,
  snapshotThinking: false,
})
