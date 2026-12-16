'use strict'

function safeInt(value) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : 0
}

function normalizeAcpUsage(usage = {}, usageUpdate = null) {
  const cacheCreationTokens = safeInt(usage.cachedWriteTokens)
  const inputTokens = safeInt(usage.inputTokens) + cacheCreationTokens
  const outputTokens = safeInt(usage.outputTokens)
  const cacheReadTokens = safeInt(usage.cachedReadTokens)
  const calculatedTotalTokens = safeInt(usage.inputTokens) + outputTokens + cacheReadTokens
  const normalized = {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    calculatedTotalTokens,
  }
  if (usage.totalTokens !== undefined) {
    normalized.reportedTotalTokens = safeInt(usage.totalTokens)
    normalized.totalMatches = normalized.reportedTotalTokens === calculatedTotalTokens
  }
  if (usageUpdate && Number.isFinite(Number(usageUpdate.used)) && Number.isFinite(Number(usageUpdate.size))) {
    normalized.contextUsed = safeInt(usageUpdate.used)
    normalized.contextSize = safeInt(usageUpdate.size)
    if (usage.totalTokens !== undefined) normalized.contextMatchesTotal = normalized.contextUsed === normalized.reportedTotalTokens
  }
  return normalized
}

function normalizeHeadlessStepUsage(usage = {}) {
  const cacheCreationTokens = safeInt(usage.cache_creation_tokens)
  const inputTokens = safeInt(usage.input_tokens) + cacheCreationTokens
  const outputTokens = safeInt(usage.output_tokens)
  const cacheReadTokens = safeInt(usage.cache_read_tokens)
  const normalized = {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    calculatedTotalTokens: safeInt(usage.input_tokens) + outputTokens,
  }
  if (usage.total_tokens !== undefined) {
    normalized.reportedTotalTokens = safeInt(usage.total_tokens)
    normalized.totalMatches = normalized.reportedTotalTokens === normalized.calculatedTotalTokens
  }
  return normalized
}

function extractAcpTurnUsageUpdate(update = {}) {
  const usage = update?._meta?.antigravity?.turnUsage
  return usage ? normalizeAcpUsage(usage, update) : null
}

/**
 * 官方 transcript_full.jsonl 的 PLANNER_RESPONSE 是独立模型请求行，字段与
 * headless step 同形。首页按 P1 同一归一解释；非用量行返回 null。
 */
function readAntigravityTranscriptUsage(row = {}) {
  if (row.type !== 'PLANNER_RESPONSE') return null
  if (!['input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_creation_tokens']
    .some(key => Object.prototype.hasOwnProperty.call(row, key))) return null
  const normalized = normalizeHeadlessStepUsage(row)
  return {
    ts: row.created_at || row.timestamp || null,
    input: normalized.inputTokens,
    output: normalized.outputTokens,
    cacheRead: normalized.cacheReadTokens,
    cacheCreation: normalized.cacheCreationTokens,
  }
}

/** tokenMetrics 注册钩子：ACP 字段为缺省；显式 channel=headless 时走 step 口径。 */
function normalizeAntigravityUsage(usage = {}, { channel = 'acp', usageUpdate = null, toSafeInt = safeInt } = {}) {
  void toSafeInt // 本模块统一执行非负有限数校验，避免调用方把缺失字段变成估算值。
  return channel === 'headless' ? normalizeHeadlessStepUsage(usage) : normalizeAcpUsage(usage, usageUpdate)
}

module.exports = {
  normalizeAcpUsage,
  normalizeHeadlessStepUsage,
  normalizeAntigravityUsage,
  extractAcpTurnUsageUpdate,
  readAntigravityTranscriptUsage,
}
