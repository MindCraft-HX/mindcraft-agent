/**
 * Metrics 表示层的公共件（阶段 3，K.3.1 / K.3.2；docs/codehub/migration-plan.md 附录 K.2）。
 *
 * 管的是“一份主进程载荷（AGENT_METRICS）→ 并进 tab.metrics 的增量”这一步，以及按同一份字段清单
 * 生成的等效判定。纯函数：不知道 Vue，不解释任何一家的原始用量（翻译在主进程的翻译层）。
 *
 * 三条规矩：
 *   1. 进快照的字段在一处声明：公共 15 键做底，各家的附加键由各家 adapter 声明。没有声明的键不进快照。
 *   2. 载荷里没有的字段不出现在增量里——缺字段的样本不用 0 覆盖已知值（附录 K.5 第 1 条、K.7）。
 *      载荷里显式给的 0 是翻译层的合法值，原样保留；界面靠“0 不显示”表达。
 *   3. 等效判定与字段清单同源：公共键加本家声明“有读者”的附加键。附加键里只有被界面读取的那些才进
 *      等效判定（Claude 的 4 个额度字段，K.7 第 6 条）；没有读者的附加键只进快照，不改变各家现有的等效判定。
 *
 * 页脚（K.3.2）：同一个 adapter 另声明“哪一份样本是这一回合的终值”——消息下方的 TokenMetaRow 读的是
 * `_turnTokens` 的六个字段，四个挂载处都从 adapter 取这六个字段（`adapter.pickTurnTokens`），来源判定只此一处。
 */

/** 状态栏对象（useAgentMetricsController.createDefaultAgentMetrics）与 buildStatusBarMetricsView 读的字段。 */
export const COMMON_METRICS_KEYS = Object.freeze([
  'sessionId',
  'model',
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheCreationTokens',
  'contextUsage',
  'contextWindow',
  'durationMs',
  'costUsd',
  'speedOutputPerSec',
  'gitBranch',
  'gitChanges',
  'thinking',
  'compacting',
])

const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

/** 页脚（`_turnTokens`）的七个字段：turnTokensAttachment.normalizeTurnTokens 规范化之后的形状（附录 K.2.2 + 完成时间扩展）。 */
export const TURN_TOKEN_KEYS = Object.freeze([
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheCreationTokens',
  'durationMs',
  'costUsd',
  'completedAt',
])

/**
 * 终值来源的四种身份——页脚该挂哪一份样本（附录 K.1.4 第三、四行、K.3.2）：
 *   'given'（FINAL_SOURCE_GIVEN）  终值由主进程定，调用处交来的对象就是终值：Claude 的 sdk-result 定稿快照
 *                                 （主进程写进 msg._turnTokens）、Codex 的查询结果与历史扫描挂的每回合用量。
 *                                 渲染端不判定来源，只取七个字段。
 *   'final'                        这一份载荷是本回合的终值；只在还没有页脚时挂（重复的终值样本不覆盖已挂上的页脚）。
 *   'final-override'               这一份载荷是本回合的终值，并且顶替已经挂上的（K.7 第 4 条：Antigravity 以
 *                                 source 为 prompt_result 的那条为准）。
 *   'final-merge'                  终值补充载荷（如 Antigravity 的 turn-duration）：将携带的正值字段合并到本回合
 *                                 已挂上的页脚上，不擦除已有的用量；尚未挂页脚时直接挂载。
 */
export const FINAL_SOURCE_GIVEN = 'given'

/** 从一个对象里取页脚的六个字段：只取确实有的，值原样（规范化交给挂载函数）。一个都没有、或不是对象时返回 null。 */
export function pickTurnTokenFields(source) {
  if (!source || typeof source !== 'object') return null
  const out = {}
  let any = false
  for (const key of TURN_TOKEN_KEYS) {
    if (has(source, key)) {
      out[key] = source[key]
      any = true
    }
  }
  return any ? out : null
}

/**
 * 按 keys 逐键比较。规则与 agentMetricsMerge.areAgentMetricsEquivalent 一直用的相同：
 * 任一侧是数字就按数字比（缺失按 0），否则按 nullish 归一后严格相等。
 */
export function areMetricsEquivalentByKeys(a = {}, b = {}, keys = COMMON_METRICS_KEYS) {
  return keys.every((key) => {
    const left = a?.[key]
    const right = b?.[key]
    if (typeof left === 'number' || typeof right === 'number') return Number(left || 0) === Number(right || 0)
    return (left ?? null) === (right ?? null)
  })
}

/** 公共 15 键的等效判定（Codex 与没有附加键的调用方用）。 */
export function areCommonMetricsEquivalent(a = {}, b = {}) {
  return areMetricsEquivalentByKeys(a, b, COMMON_METRICS_KEYS)
}

/** 公共键加本家键。附加键与公共键重复时只算一次。 */
export function createMetricsEquivalence(extraKeys = []) {
  const keys = [...new Set([...COMMON_METRICS_KEYS, ...extraKeys])]
  return (a = {}, b = {}) => areMetricsEquivalentByKeys(a, b, keys)
}

/**
 * 声明一家进快照的字段与派生规则。
 *
 * @param {object} options
 * @param {string} options.id                    家的标识（诊断与测试用）
 * @param {string[]} [options.extraKeys]         本家附加键：载荷里带着、要进 tab.metrics 的键
 * @param {string[]} [options.displayedExtraKeys] 附加键里被界面读取的那些。只有它们进等效判定——
 *                                                等效判定若漏掉一个会显示的字段，它变化时 tab.metrics 不替换，界面不刷新
 * @param {(payload: object) => object} [options.mapPayload]  派生字段：从载荷里算出公共键的值
 *                                                        （例如把本家的上下文字段名映射成 contextUsage / contextWindow）
 * @param {boolean} [options.snapshotThinking]   载荷的 thinking 是否进快照。默认 true；
 *                                                载荷的 thinking 只走运行态、不进 tab.metrics 的家设为 false
 * @param {('given'|((payload: object) => ('final'|'final-override'|null)))} [options.finalSource]
 *                                                页脚的终值来源（K.3.2）：'given' = 终值由主进程定，调用处交来的
 *                                                对象就是终值；函数 = 按载荷判定它是不是本回合的终值与身份
 *                                                （见 FINAL_SOURCE_GIVEN 的说明）。不声明 = 这一家不从一份载荷里取终值。
 */
export function createMetricsAdapter({
  id = '',
  extraKeys = [],
  displayedExtraKeys = [],
  mapPayload = null,
  snapshotThinking = true,
  finalSource = null,
} = {}) {
  const extra = [...new Set(extraKeys)].filter((key) => !COMMON_METRICS_KEYS.includes(key))
  const displayed = [...new Set(displayedExtraKeys)].filter((key) => extra.includes(key))
  const rankOf = typeof finalSource === 'function' ? (payload) => finalSource(payload) || null : null
  const adapter = Object.freeze({
    id,
    /** 进快照的字段：公共 15 键加本家附加键。 */
    keys: Object.freeze([...COMMON_METRICS_KEYS, ...extra]),
    extraKeys: Object.freeze(extra),
    /** 等效判定比的字段：公共 15 键加有读者的附加键。 */
    equivalenceKeys: Object.freeze([...COMMON_METRICS_KEYS, ...displayed]),
    displayedExtraKeys: Object.freeze(displayed),
    snapshotThinking: snapshotThinking !== false,
    mapPayload: typeof mapPayload === 'function' ? mapPayload : null,
    /** 页脚的终值来源声明：'given'、判定函数，或 null。 */
    finalSource,
    areEquivalent: (a = {}, b = {}) => areMetricsEquivalentByKeys(a, b, adapter.equivalenceKeys),
    /** 一份载荷 → { increment, thinking }。increment 只含声明过且载荷里确实有的键。 */
    project(payload = {}) {
      return projectMetricsPayload(payload, adapter)
    },
    /**
     * 这一份载荷作为终值来源的身份：'final'、'final-override'，不是终值来源时 null。
     * 声明为 'given' 时一律按 'final' 看待——调用处交来的就是终值，不顶替。
     */
    finalRank(payload = {}) {
      if (finalSource === FINAL_SOURCE_GIVEN) return 'final'
      return rankOf ? rankOf(payload && typeof payload === 'object' ? payload : {}) : null
    },
    /**
     * 这一份载荷里页脚要的六个字段（只取确实有的；规范化与“是否有意义”交给挂载函数）；
     * 这一份不是终值来源时 null。四个挂载处都从这里取。
     */
    pickTurnTokens(payload = {}) {
      return adapter.finalRank(payload) ? pickTurnTokenFields(payload) : null
    },
  })
  return adapter
}

/**
 * 一份载荷 → 并进 tab.metrics 的增量。
 *
 * 返回 { increment, thinking }：
 *   - increment：声明过、且载荷里确实有的键值（原样）；再加 adapter.mapPayload 算出的派生键
 *               （载荷自己带了同名键时以载荷为准）。
 *   - thinking：载荷里的 thinking（布尔时），给运行态用；adapter.snapshotThinking 为 false 时不放进 increment。
 * 不修改载荷，返回的都是新对象。
 */
export function projectMetricsPayload(payload = {}, adapter = null) {
  const source = payload && typeof payload === 'object' ? payload : {}
  const keys = adapter?.keys || COMMON_METRICS_KEYS
  const derived = typeof adapter?.mapPayload === 'function' ? (adapter.mapPayload(source) || {}) : {}
  const increment = {}
  for (const key of keys) {
    if (has(source, key)) increment[key] = source[key]
    else if (has(derived, key) && derived[key] !== undefined) increment[key] = derived[key]
  }
  const thinking = typeof source.thinking === 'boolean' ? source.thinking : null
  if (adapter && adapter.snapshotThinking === false) delete increment.thinking
  return { increment, thinking }
}
