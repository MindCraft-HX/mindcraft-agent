// 把一轮对话里的报错文字归成有把握的几类。目前只认鉴权失败（HTTP 401 / 403 这一类）。
// 调用方只在报错性质的消息上使用（系统报错、出错的工具卡片、以 ⚠ 开头的助手文字、表单的探测结果），
// 正常回复里提到 401 不算。不依赖 Vue / DOM，便于单测。

const STATUS = /\b40[13]\b/
const STATUS_HINT = /unauthori[sz]ed|forbidden|invalid[ _-]?api[ _-]?key|api[ _-]?key[^.\n]{0,40}(?:invalid|not valid|expired|incorrect|revoked)|身份验证|鉴权|未授权|没有权限|无权限|permission denied|authentication/i
const EXPLICIT = /\binvalid[ _-]?api[ _-]?key\b|\bapi[ _-]?key (?:is )?(?:not valid|invalid|expired)|\bunauthori[sz]ed\b|\bforbidden\b|身份验证失败|鉴权失败|invalid_api_key/i

/** 这段报错文字是不是鉴权失败（Key 无效、过期，或没有权限）。 */
export function isAuthFailureText(text) {
  const value = String(text ?? '')
  if (!value.trim()) return false
  return STATUS.test(value) ? STATUS_HINT.test(value) : EXPLICIT.test(value)
}

/** 消息是不是协议层/执行器报错性质：协议出错卡片（toolName/rawType === 'error'）、以 ⚠ 开头的系统消息或助手文字（CLI 会把执行错误当文字吐出来）。工作区工具调用（shell/bash/read/mcp_tool 等）的非零退出不算渠道报错。 */
export function isErrorShapedMessage(message) {
  if (!message || typeof message !== 'object') return false
  if (message.role === 'tool') {
    if (message.status !== 'error') return false
    const toolType = String(message.toolName || message.rawType || '').trim().toLowerCase()
    return toolType === 'error'
  }
  const text = String(message.text || '').trimStart()
  if (message.role === 'system') return /^⚠/.test(text)
  return message.role === 'assistant' && /^⚠/.test(text)
}

/** 是否是外壳追加的「API Key 无效或没有权限」系统提示消息（兼容落盘恢复后无 _authFailure 内存字段的旧条目）。 */
export function isAuthFailureSystemHint(message, authHintText = '') {
  if (!message || typeof message !== 'object' || message.role !== 'system') return false
  if (message._authFailure === true) return true
  return Boolean(authHintText && message._action === 'settings' && message.text === authHintText)
}

/**
 * 一轮对话（最后一条用户消息之后）里有没有鉴权失败。
 * 若本轮末尾已产出正常的非报错助手回复（证明上游重试已恢复、渠道鉴权有效），则不再往前翻中途瞬时错误；
 * 返回触发的那条消息，方便调用方决定是否已经说明过；没有则返回 null。
 */
export function findTurnAuthFailure(messages) {
  const list = Array.isArray(messages) ? messages : []
  let start = list.length - 1
  while (start >= 0 && list[start].role !== 'user') start -= 1
  for (let index = list.length - 1; index > start; index -= 1) {
    const message = list[index]
    if (!message || typeof message !== 'object') continue
    if (message.role === 'system' && message._authFailure) return null
    if (
      message.role === 'assistant'
      && String(message.text || '').trim()
      && !isErrorShapedMessage(message)
      && !isAuthFailureText(message.text)
    ) {
      return null
    }
    if (!isErrorShapedMessage(message)) continue
    const text = [message.text, message.toolError].filter(Boolean).join('\n')
    if (isAuthFailureText(text)) return message
  }
  return null
}
