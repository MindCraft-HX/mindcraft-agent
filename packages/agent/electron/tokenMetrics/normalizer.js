/**
 * Token Metrics Normalizer (Phase 1)
 *
 * 所有 provider → UI 语义的唯一归一化入口。Provider 原始字段只在各自注册项
 * 的 usage adapter 中解释；这里不再按 provider 名写分支。
 *
 * 统一语义：in = 常规输入 + cache creation；cache = cache read。
 */

const { getProvider } = require('../providers')

/**
 * @typedef {Object} NormalizedUsage
 * @property {number} inputTokens
 * @property {number} outputTokens
 * @property {number} cacheReadTokens
 * @property {number} cacheCreationTokens
 * @property {number} [contextUsage]
 */

function toSafeInt(value) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : 0
}

function emptyUsage() {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }
}

function passthroughUsage(usage) {
  return {
    inputTokens: toSafeInt(usage.input_tokens),
    outputTokens: toSafeInt(usage.output_tokens),
    cacheReadTokens: toSafeInt(usage.cache_read_input_tokens || usage.cached_input_tokens),
    cacheCreationTokens: toSafeInt(usage.cache_creation_input_tokens),
  }
}

function normalizeRegisteredUsage(provider, usage, model) {
  const normalize = getProvider(provider)?.usage?.normalize
  return normalize ? normalize(usage, { model, toSafeInt }) : passthroughUsage(usage)
}

/** @returns {NormalizedUsage} */
function normalizeUsage({ provider, usage, model } = {}) {
  if (!provider || !usage) return emptyUsage()
  return normalizeRegisteredUsage(provider, usage, model)
}

// Backward-compatible provider entry points now delegate to the same registry.
function normalizeClaudeUsage(usage, model) {
  return normalizeRegisteredUsage('claude', usage, model)
}

function normalizeCodexUsage(usage) {
  return normalizeRegisteredUsage('codex', usage)
}

function normalizeClaudeUsageForUi(usage, model) {
  return normalizeRegisteredUsage('claude', usage, model)
}

function isNativeClaudeModel(model) {
  return getProvider('claude')?.usage?.isNativeModel?.(model) || false
}

module.exports = {
  normalizeUsage,
  normalizeClaudeUsage,
  normalizeCodexUsage,
  normalizeClaudeUsageForUi,
  isNativeClaudeModel,
  toSafeInt,
}
