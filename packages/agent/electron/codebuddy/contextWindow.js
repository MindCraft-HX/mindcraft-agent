'use strict';

/**
 * WorkBuddy（codebuddy CLI）上下文窗口设置的纯函数工具。
 *
 * CLI v2.191+ 支持 `--context-window <auto|default|max|tokens>`：
 *   - auto / 空：不传参数，由 CLI/模型远端上限决定
 *   - default：使用 CLI 默认窗口
 *   - max：使用模型远端上限允许的最大窗口
 *   - tokens：自定义整数 token 数（仍会被模型远端上限截断）
 *
 * 这里只做标准化与校验，不读写配置、不启动进程，便于单测与主进程/渲染端复用。
 */

const CODEBUDDY_CONTEXT_WINDOW_MIN = 32000;
const CODEBUDDY_CONTEXT_WINDOW_MAX = 2000000;
const CODEBUDDY_CONTEXT_WINDOW_KEYWORDS = Object.freeze(['auto', 'default', 'max']);

function contextWindowResult(ok, mode, value, tokens, error = '') {
  return { ok, mode, value, tokens, error };
}

/**
 * 校验并标准化用户输入/配置值。
 * 接受：空串、auto、default、max、以及 32000–2000000 之间的整数（数字或纯数字字符串）。
 * 返回 canonical value：''（auto）/ 'default' / 'max' / '<integer>'。
 */
function validateCodebuddyContextWindow(value) {
  if (Array.isArray(value) || (value && typeof value === 'object')) {
    return contextWindowResult(false, 'auto', '', 0, 'invalid');
  }
  const raw = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  if (!raw || raw === 'auto') return contextWindowResult(true, 'auto', '', 0);
  if (raw === 'default' || raw === 'max') return contextWindowResult(true, raw, raw, 0);
  if (!/^\d+$/.test(raw)) return contextWindowResult(false, 'auto', '', 0, 'invalid');
  const tokens = Number(raw);
  if (!Number.isSafeInteger(tokens)) return contextWindowResult(false, 'auto', '', 0, 'invalid');
  if (tokens < CODEBUDDY_CONTEXT_WINDOW_MIN || tokens > CODEBUDDY_CONTEXT_WINDOW_MAX) {
    return contextWindowResult(false, 'auto', '', 0, 'range');
  }
  return contextWindowResult(true, 'custom', String(tokens), tokens);
}

/** 读取已落盘配置时使用：非法值静默回退 auto，不阻断启动。 */
function normalizeCodebuddyContextWindow(value) {
  return validateCodebuddyContextWindow(value);
}

/** 传给 CLI 的 canonical 字符串；auto/非法值返回 ''（调用方省略 --context-window）。 */
function normalizeCodebuddyContextWindowForCli(value) {
  const result = validateCodebuddyContextWindow(value);
  return result.ok ? result.value : '';
}

module.exports = {
  CODEBUDDY_CONTEXT_WINDOW_MIN,
  CODEBUDDY_CONTEXT_WINDOW_MAX,
  CODEBUDDY_CONTEXT_WINDOW_KEYWORDS,
  validateCodebuddyContextWindow,
  normalizeCodebuddyContextWindow,
  normalizeCodebuddyContextWindowForCli,
};
