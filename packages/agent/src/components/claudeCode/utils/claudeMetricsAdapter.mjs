/**
 * Claude Code 的 Metrics adapter（阶段 3，K.3.1）：声明哪些附加键进 tab.metrics。
 *
 * Claude 的载荷带着 thinking 一并进快照（claudeCode/index.vue 的 onMetricsUpdate 把整份载荷
 * 交给 applyMetricsToTab），所以这里不摘 thinking。附加键是订阅账号的 4 个额度字段
 * （附录 K.1.3、K.5 第 6 条）：它们被面板与状态栏读取（claudeCode/index.vue 读 usageApiSessionPct，
 * StatusBarMetrics.vue 也显示它），所以既进快照、也进等效判定——额度变化时 tab.metrics 必须替换。
 * 主进程 getTokenMetrics 已无调用方，现在的真实载荷里不带这四个字段；声明在这里是为了不丢。
 */
import { createMetricsAdapter, FINAL_SOURCE_GIVEN } from '../../agentCommon/utils/metricsSnapshot.mjs'

export const CLAUDE_METRICS_EXTRA_KEYS = Object.freeze([
  'usageApiSessionPct',
  'usageApiWeeklyPct',
  'usageApiSessionReset',
  'usageApiWeeklyReset',
])

export const claudeMetricsAdapter = createMetricsAdapter({
  id: 'claude',
  extraKeys: CLAUDE_METRICS_EXTRA_KEYS,
  displayedExtraKeys: CLAUDE_METRICS_EXTRA_KEYS,
  // 页脚的终值来源（K.3.2）：不变——由主进程定。sdk-result 定稿的快照写进流里 result 消息的 msg._turnTokens，
  // 渲染端只取六个字段；历史恢复用 claude/historyReader.js 的标注，不经这里。
  finalSource: FINAL_SOURCE_GIVEN,
})

/**
 * 共用壳使用的 adapter：壳在每次 onMetricsUpdate 都会按 finalRank 尝试挂页脚，但 Claude 的页脚
 * 只由流里 sdk-result 的 msg._turnTokens（stream 里仍用上面的 claudeMetricsAdapter 取六字段）挂载。
 * 壳侧不挂页脚/不顶替，投影与等效判定保持不变。
 */
export const claudeShellMetricsAdapter = Object.freeze({
  ...claudeMetricsAdapter,
  finalRank: () => null,
  pickTurnTokens: () => null,
})
