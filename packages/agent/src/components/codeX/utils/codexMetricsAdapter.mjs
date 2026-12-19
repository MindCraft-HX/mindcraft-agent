/**
 * GPT Codex 的 Metrics adapter（阶段 3，K.3.1）。
 *
 * Codex 没有附加键（codexMetricsMerge.mjs 继续重导出公共版，等效判定仍是公共 15 键）。载荷里的 thinking
 * 只走运行态（codeX/index.vue 的 onMetricsUpdate 先把它摘掉再合并），不进 tab.metrics。
 * 载荷里其余没有声明过的键（如 usageApiSessionPct: null）不进快照：状态栏对象对前者有默认值（null），
 * 等效判定与 hasAgentStatusBarSnapshot 对“缺失”和 null 的结论相同。
 */
import { createMetricsAdapter, FINAL_SOURCE_GIVEN } from '../../agentCommon/utils/metricsSnapshot.mjs'

const baseAdapter = createMetricsAdapter({
  id: 'codex',
  snapshotThinking: false,
  // 页脚的终值来源（K.3.2）：不变——由主进程定。查询结果里的回合用量（refreshMetricsForChat 的两处）与主进程
  // 扫描历史时挂的每回合用量（msg._perTurnTokens）就是终值，渲染端只取六个字段。
  finalSource: FINAL_SOURCE_GIVEN,
})

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

/**
 * 仅在“查询结果 / 历史每回合用量”上挂页脚，保持旧 Codex 面板的行为：
 *   - 推送（主进程 onCodexAgentMetrics 的 live / sdk-result）不挂页脚，只更新状态栏；
 *     这类载荷带 sessionId 但没有 contextSource（壳桥会再显式标注 _codexMetricOrigin: 'push'）。
 *   - 主动查询结果（refreshMetricsForChat）由运行时标注 _codexMetricOrigin: 'query'（回合不在 thinking）；
 *     回放里的查询载荷带 contextSource 且带 sessionId，按同样身份判定为 'final-override'（旧实现 replace: true）。
 *   - 历史扫描挂的 _perTurnTokens 与 golden 的 perTurn 样本不带 sessionId，保持 'given' 语义（'final'），
 *     没有六字段（如只有 authority 的 final 样本）时仍由 pickTurnTokens 返回 null。
 */
export const codexMetricsAdapter = Object.freeze({
  ...baseAdapter,
  finalRank(payload) {
    if (!payload || typeof payload !== 'object') return 'final'
    const origin = payload._codexMetricOrigin
    if (origin === 'query') return 'final-override'
    if (origin) return null
    if (payload.sessionId) {
      return hasOwn(payload, 'contextSource') ? 'final-override' : null
    }
    return 'final'
  },
  pickTurnTokens(payload) {
    if (!codexMetricsAdapter.finalRank(payload)) return null
    return baseAdapter.pickTurnTokens(payload)
  },
})
