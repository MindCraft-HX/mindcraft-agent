function pickText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** Claude 发送被拒时的统一文案模型（与 Codex/CodeBuddy 同形）。 */
export function resolveClaudeSendRejection(result = null, ipcError = '') {
  const reason = String(result?.reason ?? '').trim()
  const detail = pickText(ipcError) || pickText(result?.error)
  if (detail) return { busy: false, reason, detail }
  if (reason && !/busy|running|abort/i.test(reason)) return { busy: false, reason, detail: reason }
  return { busy: true, reason, detail: '' }
}
