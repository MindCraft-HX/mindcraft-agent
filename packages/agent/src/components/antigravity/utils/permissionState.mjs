function permissionDescription(card, toolCall = {}) {
  const input = toolCall.rawInput || {}
  return String(
    toolCall.title
    || input.Path || input.path || input.CommandLine || input.command
    || card?.filePath || card?.bashCmd || card?.toolName
    || 'Tool permission',
  )
}

export function applyAntigravityPermissionRequest(tab, payload = {}) {
  const request = payload.request || {}
  const toolCall = request.toolCall || {}
  const toolCallId = String(toolCall.toolCallId || toolCall.id || '')
  if (!tab || !toolCallId) return false
  const scopedId = payload.runId ? `${payload.runId}:${toolCallId}` : toolCallId
  const card = (tab.messages || []).find(message => (
    message?.role === 'tool'
    && (message.toolUseId === scopedId || message.toolUseId === toolCallId)
  ))
  if (!card) return false
  card.status = 'pending'
  card.expanded = true
  card.requestId = request.requestId ?? request.id ?? ''
  card.chatKey = String(payload.sessionId || tab.sessionId || '')
  card.permissionRunId = String(payload.runId || '')
  card.permissionOptions = Array.isArray(request.options) ? request.options : []
  card.permDesc = permissionDescription(card, toolCall)
  return true
}

export function settleAntigravityPermissionRequests(tab) {
  if (!tab) return
  for (const card of tab.messages || []) {
    if (card?.role !== 'tool' || card.status !== 'pending') continue
    card.status = 'error'
    card.requestId = ''
    card.permissionOptions = []
  }
}
