const IPC_INVOKE_WRAP_RE = /^Error invoking remote method '[^']*':\s*/i

function text(value) {
  const raw = value && typeof value === 'object' && typeof value.message === 'string' ? value.message : value
  return String(raw ?? '').replace(IPC_INVOKE_WRAP_RE, '').trim()
}

export function resolveAntigravitySendRejection(result = null, ipcError = '') {
  const reason = String(result?.reason || '')
  const detail = text(ipcError) || text(result?.error)
  if (detail) return { busy: false, reason, detail }
  if (reason && !['session_already_running', 'session_close_timeout'].includes(reason)) {
    return { busy: false, reason, detail: reason }
  }
  return { busy: true, reason, detail: '' }
}
