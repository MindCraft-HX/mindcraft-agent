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
 * @returns {{ state: string, authorizationUrl: string, error: string, reason: string } | null}
 *          非法/空 payload 返回 null（调用方静默忽略）。
 *          reason = 失败原因码（pty-spawn-failed / auth-wait-timeout / …），决定提示文案。
 */
export function normalizeLoginStateEvent(data = {}) {
  if (!data || typeof data !== 'object') return null
  const state = String(data.state || '')
  if (!LOGIN_UI_STATES.includes(state)) return null
  return {
    state,
    authorizationUrl: typeof data.authorizationUrl === 'string' ? data.authorizationUrl : '',
    error: typeof data.error === 'string' ? data.error : '',
    reason: typeof data.reason === 'string' ? data.reason : '',
  }
}

/**
 * exited 是终态之后 pty 回收完毕的清理态，不是新的登录结果（上线前审查 D2）：
 * 它到达时界面停留的终态决定去向——失败则原地保留失败原因（直到用户下次操作），
 * 成功 / 取消则回到空闲。
 */
export function resolveLoginStateAfterExit(previousState = '') {
  return previousState === 'failed' ? 'failed' : 'idle'
}

/**
 * 登录已在进行时，界面该显示成什么（上线前审查 P3-7）。
 * 输入是主进程带回的登录进度 { state, authorizationUrl }，两个来源同构：
 *   - LOGIN_START 的返回值（reason = already_running：登录中又点了一次「应用内登录」）
 *   - LOGIN_GET_STATUS 的 loginProgress（登录中关掉又重开设置页：设置页实例是重建的，
 *     内存里的登录状态全丢，打开时按它恢复——授权 URL 卡片不丢，不必取消后重来）
 * @param {object|null} result
 * @returns {{ state: string, authorizationUrl: string }}
 *          进度不是进行中状态（没在登录 / 登录刚结束、托管进程即将释放）时回 idle
 */
export function resolveAlreadyRunningLoginState(result = null) {
  const state = String(result?.state || '')
  if (!BUSY_LOGIN_STATES.includes(state)) return { state: 'idle', authorizationUrl: '' }
  const authorizationUrl = String(result?.authorizationUrl || '').trim()
  if (state !== 'url-ready') return { state, authorizationUrl: '' }
  // url-ready 却没带 URL：退回「协商中」，不渲染一张空卡片
  return authorizationUrl
    ? { state, authorizationUrl }
    : { state: 'negotiating', authorizationUrl: '' }
}

/** 失败原因码 → 提示文案 key（未登记的原因码回落到通用的「登录失败」） */
const LOGIN_FAILURE_REASON_KEYS = {
  'pty-spawn-failed': 'agent.cbLoginFailSpawn',
  'login-menu-not-detected': 'agent.cbLoginFailMenu',
  'auth-wait-timeout': 'agent.cbLoginTimeout',
  'process-exited': 'agent.cbLoginFailExited',
  'negotiate-error': 'agent.cbLoginFailNegotiate',
}

export function loginFailureTextKey(reason = '') {
  return LOGIN_FAILURE_REASON_KEYS[String(reason || '')] || 'agent.cbLoginFailed'
}

/**
 * 登录失败提示：按原因码取文案；主进程透出的原始错误信息（spawn 报错等）附在括号里。
 * @param {{ reason?: string, error?: string, t?: (key: string) => string }} [input]
 */
export function computeLoginFailureText({ reason = '', error = '', t = null } = {}) {
  const key = loginFailureTextKey(reason)
  const head = typeof t === 'function' ? t(key) : key
  const detail = String(error || '').trim()
  return detail ? `${head}（${detail}）` : head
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


/**
 * 用只读登录状态对账当前 UI 状态（修复：登录成功后主进程事件丢失/迟到，
 * 界面停在 url-ready「登录中」，而状态查询已经显示已登录）。
 *
 * - 状态确认已登录：无论当前是否 busy，都落到 logged-in；若此前在登录中，
 *   需要清掉授权链接并回收可能残留的登录托管进程。
 * - 状态确认未登录而界面还停在 logged-in：回到 idle（例如切页后主进程已登出），
 *   由过期逻辑决定是否提示重新登录。
 * - 其余保持当前状态。
 */
export function reconcileLoginFromStatus(status = null, currentState = 'idle') {
  const statusLoggedIn = status?.loggedIn === true || status?.official === true
  if (statusLoggedIn) {
    const wasBusy = isBusyLoginState(currentState)
    return {
      loggedIn: true,
      loginState: 'logged-in',
      clearAuthorizationUrl: wasBusy,
      stopHost: wasBusy,
      completedFromBusy: wasBusy,
    }
  }
  if (currentState === 'logged-in') {
    return {
      loggedIn: false,
      loginState: 'idle',
      clearAuthorizationUrl: true,
      stopHost: false,
      completedFromBusy: false,
    }
  }
  return {
    loggedIn: false,
    loginState: currentState,
    clearAuthorizationUrl: false,
    stopHost: false,
    completedFromBusy: false,
  }
}
