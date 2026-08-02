/**
 * Claude metrics 合并与等效判定（对齐 CodeX codexMetricsMerge.mjs）。
 *
 * B1：给 useAgentMetricsController 提供 areMetricsEquivalent，使 applyMetricsToTab
 * 在字段无变化时不替换 tab.metrics 新对象，减少渲染进程每秒响应性刷新。
 *
 * 注意：等效 KEYS 必须覆盖所有影响 UI 渲染的字段——StatusBarMetrics 展示
 * model/token/context/duration/speed/git/usagePct/thinking/compacting。
 * 若漏判字段，该字段变化时不会触发 tab.metrics 替换，状态栏将不刷新。
 */

const EQUIVALENT_KEYS = [
  'sessionId',
  'model',
  'costUsd',
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheCreationTokens',
  'contextUsage',
  'contextWindow',
  'durationMs',
  'speedOutputPerSec',
  'thinking',
  'compacting',
  'gitBranch',
  'gitChanges',
  'usageApiSessionPct',
  'usageApiWeeklyPct',
  'usageApiSessionReset',
  'usageApiWeeklyReset',
]

export function areClaudeMetricsEquivalent(a = {}, b = {}) {
  return EQUIVALENT_KEYS.every((key) => {
    const left = a?.[key]
    const right = b?.[key]
    if (typeof left === 'number' || typeof right === 'number') return Number(left || 0) === Number(right || 0)
    return (left ?? null) === (right ?? null)
  })
}
