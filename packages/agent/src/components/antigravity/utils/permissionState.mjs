function permissionDescription(card, toolCall = {}) {
  const input = (toolCall.rawInput && typeof toolCall.rawInput === 'object')
    ? toolCall.rawInput
    : ((toolCall.args && typeof toolCall.args === 'object') ? toolCall.args : {})
  const rawTitle = String(toolCall.title || '').trim()
  const meaningfulTitle = /^(ran|run|execute|terminal|tool)$/i.test(rawTitle) ? '' : rawTitle
  const mcpLabel = (input.ServerName && input.ToolName)
    ? `${input.ServerName}/${input.ToolName}`
    : ((card?.serverName && card?.mcpToolName)
      ? `${card.serverName}/${card.mcpToolName}`
      : (input.ToolName || card?.mcpToolName || ''))
  return String(
    meaningfulTitle
    || mcpLabel
    || input.Path || input.path || input.CommandLine || input.command
    || card?.filePath || card?.bashCmd || card?.toolName
    || 'Tool permission',
  )
}

function permissionCard(tab, payload = {}) {
  const request = payload.request || {}
  const toolCall = request.toolCall || {}
  const toolCallId = String(toolCall.toolCallId || toolCall.id || '')
  if (!tab || !toolCallId) return null
  const scopedId = payload.runId ? `${payload.runId}:${toolCallId}` : toolCallId
  return (tab.messages || []).find(message => (
    message?.role === 'tool'
    && (message.toolUseId === scopedId || message.toolUseId === toolCallId)
  )) || null
}

export function applyAntigravityPermissionRequest(tab, payload = {}) {
  const request = payload.request || {}
  const card = permissionCard(tab, payload)
  if (!card) return false
  const toolCall = request.toolCall || {}
  card.status = 'pending'
  card.expanded = true
  card.requestId = request.requestId ?? request.id ?? ''
  card.chatKey = String(payload.sessionId || tab.sessionId || '')
  card.permissionRunId = String(payload.runId || '')
  card.permissionOptions = Array.isArray(request.options) ? request.options : []
  card.permDesc = permissionDescription(card, toolCall)
  card.permissionExpired = false
  card.toolError = ''
  return true
}

export function expireAntigravityPermissionRequest(tab, payload = {}, message = '') {
  const card = permissionCard(tab, payload)
  if (!card) return false
  // 超时已由主进程自动拒绝；清掉 requestId/选项，避免 UI 残留可点击按钮或迟到的点击。
  card.status = 'error'
  card.expanded = true
  card.requestId = ''
  card.permissionOptions = []
  card.permissionExpired = true
  if (message) card.toolError = String(message)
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
