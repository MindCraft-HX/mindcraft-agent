/**
 * WorkBuddy 的 Metrics adapter（阶段 3，K.3.1）。
 *
 * 载荷只有用量（四个字段加归属与来源：source、scope、_runId），没有上下文、时长、费用。
 * 缺的字段不出现在增量里，保持 tab.metrics 的原值（共用壳先摘掉 thinking 再合并，这里保持一致）。
 * 附加键没有任何读者：只进快照（与现状一致），不进等效判定。
 */
import { createMetricsAdapter } from '../../agentCommon/utils/metricsSnapshot.mjs'

export const CODEBUDDY_METRICS_EXTRA_KEYS = Object.freeze(['source', 'scope', '_runId'])

export const codebuddyMetricsAdapter = createMetricsAdapter({
  id: 'codebuddy',
  extraKeys: CODEBUDDY_METRICS_EXTRA_KEYS,
  snapshotThinking: false,
  // 页脚的终值来源（K.3.2）：scope 为 turn-final 的载荷（终值口径见第 2 步的提交 3c8a065）。
  // 只在还没有页脚时挂，不顶替。
  finalSource: (payload) => (payload.scope === 'turn-final' ? 'final' : null),
})
