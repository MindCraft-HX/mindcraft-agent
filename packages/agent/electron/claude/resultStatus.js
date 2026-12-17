'use strict'

const ERROR_KIND_BY_SUBTYPE = {
  error_max_turns: 'max-turns',
  error_during_execution: 'execution',
  error_max_budget_usd: 'max-budget',
  error_max_structured_output_retries: 'structured-output-retries',
}

/**
 * SDK result 是传输层终止事件，不等于业务成功。只把明确的 success（以及旧版
 * 没有 subtype 且未标错的结果）视为成功；其余结果保留机器可读分类供 done/UI 使用。
 */
function getClaudeResultError(msg) {
  if (msg?.type !== 'result') return null
  const subtype = String(msg.subtype || '').trim()
  if (!msg.is_error && (!subtype || subtype === 'success')) return null
  return {
    kind: ERROR_KIND_BY_SUBTYPE[subtype] || 'execution',
    subtype: subtype || 'error_during_execution',
    numTurns: Math.max(0, Number(msg.num_turns) || 0),
    errors: Array.isArray(msg.errors)
      ? msg.errors.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim())
      : [],
  }
}

module.exports = { getClaudeResultError }
