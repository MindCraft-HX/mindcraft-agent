/**
 * AGENT_QUERY 拒绝接收时给用户看什么（上线前审查 D6）。
 *
 * 主进程对「发送前检查失败」不再 reject，而是与运行中互斥用同一种回执：
 *   { accepted:false, reason, error }
 *   reason ∈ session_already_running | cli_not_found | cli_incompatible | cli_probe_failed
 * 此前面板对所有非排队拒绝一律提示「会话正在运行」，CLI 缺失 / 版本不兼容的真实
 * 原因被吞掉。这里决定提示文字：
 * - 有可读原因（主进程 error，或 IPC 抛错文本）→ 原样展示
 * - 没有可读原因 → 维持既有的「会话正在运行」文案（busy）
 */

/** Electron invoke 抛错时的外包装，去掉只留真正的原因 */
const IPC_INVOKE_WRAP_RE = /^Error invoking remote method '[^']*':\s*/i

function pickText(value) {
  // Error 对象取 message；其余按字符串处理
  const raw = value && typeof value === 'object' && typeof value.message === 'string' ? value.message : value
  const text = String(raw ?? '').trim()
  if (!text) return ''
  return text.replace(IPC_INVOKE_WRAP_RE, '').trim()
}

/**
 * @param {object|null} result  AGENT_QUERY 的返回值（accepted:false 时带 reason / error）
 * @param {unknown} ipcError    invoke 抛出的错误（Error / message 字符串）
 * @returns {{ busy: boolean, reason: string, detail: string }}
 *   busy=true 表示没有可读原因，调用方用既有的「会话正在运行」文案
 */
export function resolveCodebuddySendRejection(result = null, ipcError = '') {
  const reason = String(result?.reason ?? '').trim()
  const detail = pickText(ipcError) || pickText(result?.error)
  if (detail) return { busy: false, reason, detail }
  // 只有一个机器可读的 reason：互斥沿用既有文案，其余原因把 reason 本身给用户看
  if (reason && reason !== 'session_already_running' && reason !== 'session_close_timeout') {
    return { busy: false, reason, detail: reason }
  }
  return { busy: true, reason, detail: '' }
}
