/**
 * 首页用量统计的单位格式化（万/亿 & K/M/B 双轨）与周期汇总——纯函数模块。
 *
 * - 零依赖（无 Vue / DOM / i18n / Electron），Node 下可直接单测
 *   （tests/home-bento-and-token-units.test.mjs）。
 * - 口径沿用 Token Metrics Rules：renderer 只消费 main 归一化后的
 *   inputTokens / outputTokens / cacheReadTokens（趋势行为 totalInput /
 *   totalOutput / totalCache），不解释 provider 原始字段。
 *
 * 双轨单位：
 * - cjk：万 / 亿 / 万亿（中文计数习惯）。常规态 1~2 位小数；坐标轴态去尾零精简。
 * - intl：K / M / B / T。按量级逐级换单位，亿级不再出现 "1400.0M" 这类跨级长标签。
 */

export const TOKEN_UNIT_SYSTEMS = Object.freeze({ CJK: 'cjk', INTL: 'intl' })

/**
 * 单位体系偏好 → 实际生效的单位体系。
 * unitPreference：'auto'（跟随 locale，中文 → 万/亿，其余 → K/M/B）| 'cjk' | 'intl'。
 */
export function resolveTokenUnitSystem(unitPreference, locale) {
  const preference = typeof unitPreference === 'string' ? unitPreference.toLowerCase() : 'auto'
  if (preference === TOKEN_UNIT_SYSTEMS.CJK || preference === TOKEN_UNIT_SYSTEMS.INTL) return preference
  return String(locale || '').toLowerCase().startsWith('zh')
    ? TOKEN_UNIT_SYSTEMS.CJK
    : TOKEN_UNIT_SYSTEMS.INTL
}

function toSafeNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/**
 * 去掉小数尾零，至少保留 minDecimals 位小数。
 * trimFraction('25.0') → '25'；trimFraction('5.50', 1) → '5.5'；trimFraction('2.00', 1) → '2.0'
 */
function trimFraction(digits, minDecimals = 0) {
  const [whole, fraction = ''] = String(digits).split('.')
  if (!fraction) return whole
  let kept = fraction.replace(/0+$/, '')
  if (kept.length < minDecimals) kept = fraction.slice(0, minDecimals)
  return kept ? `${whole}.${kept}` : whole
}

/** 中文万/亿习惯单位。axis=true 为坐标轴精简态，false 为面板常规态。 */
function formatCjk(n, axis) {
  if (n < 1e4) return Math.round(n).toLocaleString('zh-CN')

  // 万级
  if (n < 1e8) {
    const val = n / 1e4
    if (axis) return `${trimFraction(val >= 1000 ? val.toFixed(0) : val.toFixed(1))}万`
    if (val >= 1000) return `${trimFraction(val.toFixed(1))}万` // 0~1 位小数：1314万 / 1314.6万
    if (val >= 100) return `${val.toFixed(1)}万` // 1 位小数：142.0万
    return `${trimFraction(val.toFixed(val < 10 ? 2 : 1), 1)}万` // 1~2 位小数：48.6万 / 1.23万
  }

  // 亿级
  if (n < 1e12) {
    const val = n / 1e8
    if (axis) return `${trimFraction(val.toFixed(1))}亿` // 12亿 / 2.5亿
    return `${val < 100 ? val.toFixed(2) : val.toFixed(1)}亿` // 12.20亿 / 128.5亿
  }

  // 万亿级
  return `${(n / 1e12).toFixed(axis ? 1 : 2).replace(/\.0$/, '')}万亿`
}

/** 国际 K/M/B/T 单位。axis=true 为坐标轴精简态，false 为面板常规态。 */
function formatIntl(n, axis) {
  if (n < 1e3) return Math.round(n).toLocaleString('en-US')
  if (n < 1e6) return `${(n / 1e3).toFixed(axis ? 0 : 1)}K`
  if (n < 1e9) return `${(n / 1e6).toFixed(axis ? 1 : 2).replace(/\.0$/, '')}M` // 1.42M / 轴 200M
  if (n < 1e12) return `${(n / 1e9).toFixed(axis ? 1 : 2).replace(/\.0$/, '')}B` // 1.22B / 轴 1.2B
  return `${(n / 1e12).toFixed(axis ? 1 : 2).replace(/\.0$/, '')}T`
}

/**
 * Token 数量 → 带单位短字符串。
 * @param {number|string|null} value
 * @param {{ system?: 'cjk'|'intl', axis?: boolean }} [options]
 *   system：单位体系（缺省 intl）；axis：true 为坐标轴精简态
 * @returns {string} 非正数 / 非有限数 / 空值统一返回 '0'
 */
export function formatTokenCount(value, { system = TOKEN_UNIT_SYSTEMS.INTL, axis = false } = {}) {
  if (value == null) return '0'
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return '0'
  return system === TOKEN_UNIT_SYSTEMS.CJK ? formatCjk(n, axis === true) : formatIntl(n, axis === true)
}

/** 精确 Token 数（千分位），供悬停 title 查看个位数；非法值归零。 */
export function formatExactTokens(value) {
  return Math.max(0, Math.round(Number(value) || 0)).toLocaleString()
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

/**
 * 趋势行是否落在「今天」（本地时区）。
 * trend 行带 dateFull（YYYY-MM-DD）或 date（MM-DD）；两者都缺省时按趋势接口
 * 「恒以今天收尾」的契约视为当天。
 */
function isTodayTrendRow(row) {
  const now = new Date()
  if (typeof row?.dateFull === 'string' && row.dateFull) {
    return row.dateFull.slice(0, 10) === `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
  }
  if (typeof row?.date === 'string' && row.date) {
    return row.date === `${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
  }
  return true
}

/**
 * 首页左侧汇总列的周期数据：与图表当前周期（今天 / 7 天 / 30 天）联动。
 * - trendDays === 1：采用 summaryStats（今日汇总）；全 0 且趋势末行是今天且有值时回退当天数据
 * - trendDays === 7 / 30：对 trendData 各天累加
 * @param {{ trendDays?: number, summaryStats?: object, trendData?: Array<object> }} [input]
 * @returns {{ inputTokens: number, outputTokens: number, cacheReadTokens: number,
 *   totalTokens: number, todayTotal: number, cacheSharePercent: number }}
 */
export function computeHomePeriodSummary({ trendDays, summaryStats, trendData } = {}) {
  const stats = summaryStats || {}
  const today = {
    inputTokens: toSafeNumber(stats.inputTokens),
    outputTokens: toSafeNumber(stats.outputTokens),
    cacheReadTokens: toSafeNumber(stats.cacheReadTokens),
  }
  const todayTotal = today.inputTokens + today.outputTokens + today.cacheReadTokens

  const rows = Array.isArray(trendData) ? trendData : []
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0

  if (trendDays === 1) {
    inputTokens = today.inputTokens
    outputTokens = today.outputTokens
    cacheReadTokens = today.cacheReadTokens
    const lastRow = rows.length ? rows[rows.length - 1] : null
    if (todayTotal === 0 && lastRow && isTodayTrendRow(lastRow)) {
      const rowInput = toSafeNumber(lastRow.totalInput)
      const rowOutput = toSafeNumber(lastRow.totalOutput)
      const rowCache = toSafeNumber(lastRow.totalCache)
      if (rowInput + rowOutput + rowCache > 0) {
        inputTokens = rowInput
        outputTokens = rowOutput
        cacheReadTokens = rowCache
      }
    }
  } else {
    for (const row of rows) {
      inputTokens += toSafeNumber(row?.totalInput)
      outputTokens += toSafeNumber(row?.totalOutput)
      cacheReadTokens += toSafeNumber(row?.totalCache)
    }
  }

  const totalTokens = inputTokens + outputTokens + cacheReadTokens
  const cacheSharePercent = totalTokens > 0
    ? Math.round((cacheReadTokens / totalTokens) * 1000) / 10
    : 0

  return { inputTokens, outputTokens, cacheReadTokens, totalTokens, todayTotal, cacheSharePercent }
}
