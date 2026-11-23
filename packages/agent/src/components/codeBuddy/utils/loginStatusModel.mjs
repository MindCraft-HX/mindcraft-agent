/**
 * In-App Login 渲染端状态模型（可复用模块）。
 *
 * 主进程 loginHost.js 的 LOGIN_HOST_STATES 经 LOGIN_STATE 推送到达渲染端；
 * 本模块归一 payload、推导 UI 徽章 / 重授权提示，供 APISetting.vue 等消费。
 * 不 import 主进程代码（渲染端不得依赖 electron/ 目录），状态枚举独立声明。
 */

export const LOGIN_UI_STATES = [
  'idle',
  'starting',
  'negotiating',
  'url-ready',
  'logged-in',
  'cancelled',
  'failed',
  'exited',
]

/** 需要展示「取消登录」按钮的进行中状态 */
const BUSY_LOGIN_STATES = ['starting', 'negotiating', 'url-ready']

/**
 * 归一 LOGIN_STATE 推送 payload。
 * @returns {{ state: string, authorizationUrl: string, error: string } | null}
 *          非法/空 payload 返回 null（调用方静默忽略）。
 */
export function normalizeLoginStateEvent(data = {}) {
  if (!data || typeof data !== 'object') return null
  const state = String(data.state || '')
  if (!LOGIN_UI_STATES.includes(state)) return null
  return {
    state,
    authorizationUrl: typeof data.authorizationUrl === 'string' ? data.authorizationUrl : '',
    error: typeof data.error === 'string' ? data.error : '',
  }
}

/**
 * 登录状态徽章推导。
 * 优先级：官方账号登录 > 环境变量渠道 > 未登录。
 * @returns {{ cls: 'ok'|'warn'|'err', textKey: string }}
 */
export function computeLoginBadge({ official = false, hasApiKey = false } = {}) {
  if (official) return { cls: 'ok', textKey: 'agent.cbLoginStatusOfficial' }
  if (hasApiKey) return { cls: 'warn', textKey: 'agent.cbLoginStatusEnv' }
  return { cls: 'err', textKey: 'agent.cbLoginStatusNone' }
}

/**
 * 过期重授权提示：曾登录成功（本次会话看到 logged-in），但 GET_STATUS 显示
 * 既非 official 也无环境变量 key —— 说明凭证已失效。
 */
export function computeLoginNeedsReauth({ lastTerminalState = '', official = false, hasApiKey = false } = {}) {
  return lastTerminalState === 'logged-in' && !official && !hasApiKey
}

/** 是否处于需展示「取消登录」的进行中状态 */
export function isBusyLoginState(state) {
  return BUSY_LOGIN_STATES.includes(state)
}
