function pickText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** Codex 发送被拒时的统一文案模型（与 CodeBuddy 同形）。 */
export function resolveCodexSendRejection(result = null, ipcError = '') {
  const reason = String(result?.reason ?? '').trim()
  const detail = pickText(ipcError) || pickText(result?.error)
  if (detail) return { busy: false, reason, detail }
  if (reason && reason !== 'session_already_running' && reason !== 'session_close_timeout') {
    return { busy: false, reason, detail: reason }
  }
  return { busy: true, reason, detail: '' }
}
