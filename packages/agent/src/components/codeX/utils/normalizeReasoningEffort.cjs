'use strict'

const BASE_REASONING_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh']
const MAX_ULTRA_REASONING_EFFORTS = ['max', 'ultra']
const VALID_REASONING_EFFORTS = new Set([...BASE_REASONING_EFFORTS, ...MAX_ULTRA_REASONING_EFFORTS])
const MAX_ULTRA_MIN_VERSION = [0, 162, 0]

function supportsCodexMaxUltraReasoningEffort(version) {
  const match = String(version || '').trim().match(/^v?(\d+)\.(\d+)(?:\.(\d+))?/)
  if (!match) return false
  const actual = [Number(match[1]), Number(match[2]), Number(match[3] || 0)]
  for (let i = 0; i < MAX_ULTRA_MIN_VERSION.length; i += 1) {
    if (actual[i] !== MAX_ULTRA_MIN_VERSION[i]) return actual[i] > MAX_ULTRA_MIN_VERSION[i]
  }
  return true
}

function getCodexReasoningEfforts(version) {
  return supportsCodexMaxUltraReasoningEffort(version)
    ? [...BASE_REASONING_EFFORTS, ...MAX_ULTRA_REASONING_EFFORTS]
    : [...BASE_REASONING_EFFORTS]
}

/**
 * 规范化 CodeX reasoning effort 值：
 * - 'extra_high' → 'xhigh'（旧值迁移），'max' / 'ultra' 是独立档位
 * - 省略 options 时接受全部七档；传入 { cliVersion } 时按 CLI 版本门控，
 *   老版本或无法确认版本时将 max / ultra 回退为 xhigh
 * - 非法值与空值返回 ''
 */
function normalizeCodexReasoningEffort(value, options) {
  const effort = String(value || '').trim().toLowerCase()
  if (!effort) return ''
  if (effort === 'extra_high') return 'xhigh'
  if (!VALID_REASONING_EFFORTS.has(effort)) return ''
  const gateByCliVersion = options && Object.prototype.hasOwnProperty.call(options, 'cliVersion')
  if (gateByCliVersion && MAX_ULTRA_REASONING_EFFORTS.includes(effort)
    && !supportsCodexMaxUltraReasoningEffort(options.cliVersion)) return 'xhigh'
  return effort
}

module.exports = {
  getCodexReasoningEfforts,
  normalizeCodexReasoningEffort,
  supportsCodexMaxUltraReasoningEffort,
}
