/**
 * Claude metrics 的等效判定：公共键加本家键（阶段 3，K.3.1；附录 K.1.3、K.5 第 6 条）。
 *
 * 公共 15 键做底，本家多 4 个账号额度字段（claudeMetricsAdapter.mjs 里声明，进快照的字段清单是同一份）。
 *
 * 注意：等效键必须覆盖所有影响 UI 渲染的字段——StatusBarMetrics 展示
 * model/token/context/duration/speed/git/usagePct/thinking/compacting。
 * 若漏判字段，该字段变化时不会触发 tab.metrics 替换，状态栏将不刷新。
 */
import { createMetricsEquivalence } from '../../agentCommon/utils/metricsSnapshot.mjs'
import { CLAUDE_METRICS_EXTRA_KEYS } from './claudeMetricsAdapter.mjs'

export const areClaudeMetricsEquivalent = createMetricsEquivalence(CLAUDE_METRICS_EXTRA_KEYS)
