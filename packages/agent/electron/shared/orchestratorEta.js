'use strict'

// 编排预期时间（ETA）：极简纯函数 + 纯内存校准表。
// 红线：零持久化（校准表只是调用方持有的 Map）、零模型名偏见——不含任何按模型名称
// 猜测快慢的规则，任意模型一视同仁，只与它自己（provider + model）的近期实测融合。
const MIN_SAMPLE_MS = 10 * 1000                   // <10s：秒退 / 报错，不是一次真实作业
const MAX_SAMPLE_MS = 45 * 60 * 1000              // >45min：极端卡死等异常值
const SAMPLES_PER_KEY = 10                        // 每个 provider:model 桶的环形队列上限
// 重构建 / 全量门禁特征：仅用于未传 estimated_minutes 时的默认先验（与模型无关）
const HEAVY_TASK_RE = /\b(?:npm\s+test|test:e2e|electron-builder|build\.prod)\b|全量门禁|正式版打包/i

function sampleKey(provider, model) {
  return `${String(provider || '')}:${String(model || '_default').toLowerCase()}`
}
/** 记入一条完工样本；脏样本（非正常完成 / 含人工等待 / 时长越界）一律拒绝，返回是否记入。 */
function recordCompletedSample(store, { provider, model, durationMs, outcome, hadUserWait } = {}) {
  if (!store || outcome !== 'completed' || hadUserWait) return false
  const ms = Number(durationMs)
  if (!Number.isFinite(ms) || ms < MIN_SAMPLE_MS || ms > MAX_SAMPLE_MS) return false
  const key = sampleKey(provider, model)
  const bucket = store.get(key) || []
  bucket.push(ms)
  while (bucket.length > SAMPLES_PER_KEY) bucket.shift()
  store.set(key, bucket)
  return true
}
/** 截尾中位数：样本 ≥5 时去掉最高、最低各 1 条再取中位数（抗极值干扰）；无有效样本返回 0。 */
function computeTrimmedMedianMs(samples) {
  const sorted = (Array.isArray(samples) ? samples : []).filter(ms => Number.isFinite(ms)).sort((a, b) => a - b)
  const n = sorted.length
  if (n === 0) return 0
  const mid = n >> 1
  if (n >= 5) return computeTrimmedMedianMs(sorted.slice(1, -1))
  return n % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}
/** 默认先验：重构建/全量门禁 8m；短指令（<160 字符）2m；其余常规任务 4m。 */
function defaultPriorSec(prompt) {
  const text = String(prompt || '')
  return HEAVY_TASK_RE.test(text) ? 480 : (text.length < 160 ? 120 : 240)
}

/**
 * 轻量初估 + 同 provider:model 近期实测截尾中位数融合，输出宽松友好的预期区间。
 * 实测权重 w = min(0.6, 样本数 × 0.2)；无历史样本时即先验本身。
 */
function estimateTaskEta({ estimatedMinutes, prompt = '', provider = '', model = '', store = null } = {}) {
  const minutes = Number(estimatedMinutes)
  const hasAiPrior = estimatedMinutes !== undefined && estimatedMinutes !== null && Number.isFinite(minutes) && minutes > 0
  const priorSec = hasAiPrior ? Math.round(Math.min(60, Math.max(1, minutes)) * 60) : defaultPriorSec(prompt)
  const bucket = store?.get(sampleKey(provider, model))
  const count = Array.isArray(bucket) ? bucket.length : 0
  const weight = count > 0 ? Math.min(0.6, count * 0.2) : 0
  const blendedSec = Math.round(priorSec * (1 - weight) + (computeTrimmedMedianMs(bucket) / 1000) * weight)
  const minMinutes = Math.max(1, Math.floor((blendedSec * 0.8) / 60))
  const maxMinutes = Math.max(minMinutes + 1, Math.ceil((blendedSec * 1.25) / 60))
  return { estimatedSeconds: blendedSec, minMinutes, maxMinutes, calibratedCount: count, hasAiPrior }
}

/**
 * 并行子会话整体剩余预期：取各运行中会话剩余时间（相对预估上限）的最大值，至少 1 分钟。
 * 「超出预估」与面板卡片同口径（已运行时长 > maxMinutes）；全部超出时返回 overtime:true。
 */
function computeRemainingSummary(rows, nowMs = Date.now()) {
  let estimatedCount = 0
  let overtimeCount = 0
  let remainingMs = 0
  for (const row of Array.isArray(rows) ? rows : []) {
    const maxSec = Number(row?.eta?.maxMinutes) * 60
    if (!row?.running || !(row.runStartedAt > 0) || !(Number(row?.eta?.estimatedSeconds) > 0) || !(maxSec > 0)) continue
    estimatedCount += 1
    const leftMs = row.runStartedAt + maxSec * 1000 - nowMs
    if (leftMs <= 0) overtimeCount += 1
    else remainingMs = Math.max(remainingMs, leftMs)
  }
  if (estimatedCount === 0) return { estimatedCount: 0, remainingMinutes: 0, overtime: false }
  if (overtimeCount === estimatedCount) return { estimatedCount, remainingMinutes: 0, overtime: true }
  return { estimatedCount, remainingMinutes: Math.max(1, Math.ceil(remainingMs / 60000)), overtime: false }
}

module.exports = { recordCompletedSample, computeTrimmedMedianMs, estimateTaskEta, computeRemainingSummary }
