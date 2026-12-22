/**
 * Antigravity 的 Metrics adapter（阶段 3，K.3.1；附录 K.5 第 3 条、K.7 第 3 条）。
 *
 * 载荷带 source、scope、_runId 与 ACP 口径的总量字段，现状都一并进 tab.metrics，这里原样声明为附加键。
 * 这些附加键没有任何读者：只进快照，不进等效判定（共用壳的等效判定仍是公共 15 键）。
 * 载荷不带 thinking（只走运行态）。
 *
 * 上下文的映射：载荷里的字段名是 contextUsed / contextSize，公共状态栏读的是 contextUsage / contextWindow。
 * 映射写在这里（mapPayload）：载荷带着这两个字段时，增量里多出同值的 contextUsage / contextWindow；
 * 载荷自己带了 contextUsage / contextWindow 时以载荷为准。原来的两个字段名不再进快照。
 * 状态栏从此多出上下文环（contextWindow > 0 才出现，contextSize = 1048576 时约占 1%），是预期的可见变化。
 *
 * 每轮两条终值（usage_update 与 prompt_result 各一条）的取舍是页脚的终值来源判定（K.3.2，K.7 第 4 条），
 * 见下面的 finalSource；状态栏按到达先后覆盖合并，不受它影响。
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
])

const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

export const antigravityMetricsAdapter = createMetricsAdapter({
  id: 'antigravity',
  extraKeys: ANTIGRAVITY_METRICS_EXTRA_KEYS,
  snapshotThinking: false,
  mapPayload: (payload) => ({
    ...(has(payload, 'contextUsed') ? { contextUsage: payload.contextUsed } : {}),
    ...(has(payload, 'contextSize') ? { contextWindow: payload.contextSize } : {}),
  }),
  // 页脚的终值来源（K.3.2，K.7 第 4 条）：以 source 为 prompt_result 的 turn-final 为准；没有它时才用 usage_update
  // 的 turn-final。两条（或几条）不一致时也以 prompt_result 为准：prompt_result 在回合最后到达，顶替前面已挂上的。
  // usage_update 的 turn-final 一轮里可能出现多条、值逐步变大（E.3 的 tools-permissions 里一条 prompt_result 都没有），
  // 每条都顶替，所以没有 prompt_result 时留下的是最后一条。
  // turn-duration 为主进程回合结束时发出的真实运行用时与完成时间（不带用量），按 final-merge 合并到已有页脚上而不擦除用量。
  finalSource: (payload) => {
    if (payload.scope !== 'turn-final') return null
    if (payload.source === 'prompt_result' || payload.source === 'usage_update') return 'final-override'
    if (payload.source === 'turn-duration') return 'final-merge'
    return null
  },
})
