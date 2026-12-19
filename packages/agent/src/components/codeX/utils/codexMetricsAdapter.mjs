/**
 * GPT Codex 的 Metrics adapter（阶段 3，K.3.1）。
 *
 * Codex 没有附加键（codexMetricsMerge.mjs 继续重导出公共版，等效判定仍是公共 15 键）。载荷里的 thinking
 * 只走运行态（codeX/index.vue 的 onMetricsUpdate 先把它摘掉再合并），不进 tab.metrics。
 * 载荷里其余没有声明过的键（如 usageApiSessionPct: null）不进快照：状态栏对象对前者有默认值（null），
 * 等效判定与 hasAgentStatusBarSnapshot 对“缺失”和 null 的结论相同。
 */
import { createMetricsAdapter, FINAL_SOURCE_GIVEN } from '../../agentCommon/utils/metricsSnapshot.mjs'

export const codexMetricsAdapter = createMetricsAdapter({
  id: 'codex',
  snapshotThinking: false,
  // 页脚的终值来源（K.3.2）：不变——由主进程定。查询结果里的回合用量（refreshMetricsForChat 的两处）与主进程
  // 扫描历史时挂的每回合用量（msg._perTurnTokens）就是终值，渲染端只取六个字段。
  finalSource: FINAL_SOURCE_GIVEN,
})
