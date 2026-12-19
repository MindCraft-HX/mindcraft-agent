/**
 * 四家共用的 Metrics 合并与等效判定。
 *
 * 等效判定的键与进快照的字段同源：公共 15 键在 metricsSnapshot.mjs 里声明（阶段 3，K.3.1）。
 * 有附加键的家（Claude 的 4 个额度字段）用 createMetricsEquivalence(附加键) 生成自己的判定。
 */
import { areCommonMetricsEquivalent } from './metricsSnapshot.mjs'

export function mergeAgentMetrics(base = {}, result = {}, overrides = {}) {
  return {
    ...base,
    ...result,
    ...overrides,
    gitBranch: typeof overrides.gitBranch === 'string'
      ? overrides.gitBranch
      : (typeof result.gitBranch === 'string' ? result.gitBranch : (base.gitBranch || '')),
    gitChanges: typeof overrides.gitChanges === 'number'
      ? overrides.gitChanges
      : (typeof result.gitChanges === 'number' ? result.gitChanges : (base.gitChanges || 0)),
  }
}

/** 公共 15 键的等效判定（与 metricsSnapshot.areCommonMetricsEquivalent 是同一个）。 */
export function areAgentMetricsEquivalent(a = {}, b = {}) {
  return areCommonMetricsEquivalent(a, b)
}
