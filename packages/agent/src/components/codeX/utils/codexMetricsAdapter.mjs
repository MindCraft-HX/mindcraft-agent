/**
 * GPT Codex 的 Metrics adapter（阶段 3，K.3.1）。
 *
 * Codex 没有附加键（codexMetricsMerge.mjs 继续重导出公共版，等效判定仍是公共 15 键）。载荷里的 thinking
 * 只走运行态（codeX/index.vue 的 onMetricsUpdate 先把它摘掉再合并），不进 tab.metrics。
 * 载荷里其余没有声明过的键（如 usageApiSessionPct: null）不进快照：状态栏对象对前者有默认值（null），
 * 等效判定与 hasAgentStatusBarSnapshot 对“缺失”和 null 的结论相同。
 */
import { createMetricsAdapter } from '../../agentCommon/utils/metricsSnapshot.mjs'

export const codexMetricsAdapter = createMetricsAdapter({
  id: 'codex',
  snapshotThinking: false,
})
