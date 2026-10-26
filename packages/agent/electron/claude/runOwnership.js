'use strict'

function ownsClaudeRun(sessions, chatKey, runId) {
  return Boolean(runId) && sessions.get(chatKey)?.runId === runId
}

function deleteClaudeRunIfOwned(sessions, chatKey, runId) {
  if (!ownsClaudeRun(sessions, chatKey, runId)) return false
  sessions.delete(chatKey)
  return true
}

function canStreamInputToClaudeRun(session) {
  return Boolean(session?.query) && !session.abortRequested && !session.resultReceived &&
    !session.controlStreamBroken && session.sawAnySdkResult !== true
}

/**
 * 下一条消息对既有 run 的路由决策（纯函数，便于回归测试）。
 *
 * - 'reject'       丢弃本次输入（run 正在中止 / 无 Query）。
 * - 'replace'      中止并关闭旧 Query，走"新建查询 + resume 同一 cliSessionId"。
 * - 'stream-input' 复用旧 Query 追加输入（仅限 SDK 尚未见过任何 result 的安全窗口）。
 *
 * replace 的触发面（除运行时配置变更 / 主 turn result 外）：
 * - controlStreamBroken：已从 tool_result 检测到权限控制流断裂
 *   （"Tool permission request failed … Stream closed"）。
 * - sawAnySdkResult：SDK 在该 Query 上已见过任意 result——包括 app 消息循环
 *   过滤不下发的零轮后台清理 result（isClaudeBackgroundCleanupResult）。
 *   SDK 内部 firstResultReceived 一旦置真，streamInput() 会在写入输入后立即
 *   transport.endInput() 关闭 stdin；而权限问答（--permission-prompt-tool stdio）
 *   走 stdin——通道一断，该查询后续所有权限请求都会在 CLI 内部秒挂，弹窗永远
 *   到不了 canUseTool / UI。故此窗口内必须改走 replace（新进程 = 新 stdin）。
 */
function resolveClaudeRunRouting(session, runtime = {}) {
  if (!session) return { action: 'create' }
  if (session.abortRequested) return { action: 'reject' }
  if (!session.query) return { action: 'reject' }
  const runtimeChanged = (
    (session.model || '') !== (runtime.model || '') ||
    (session.baseURL || '') !== (runtime.baseURL || '') ||
    (session.apiKey || '') !== (runtime.apiKey || '')
  )
  const mainTurnFinished = session.resultReceived === true
  const controlStreamBroken = session.controlStreamBroken === true
  const sdkSawAnyResult = session.sawAnySdkResult === true
  if (runtimeChanged || mainTurnFinished || controlStreamBroken || sdkSawAnyResult) {
    return { action: 'replace', runtimeChanged, mainTurnFinished, controlStreamBroken, sdkSawAnyResult }
  }
  if (canStreamInputToClaudeRun(session)) return { action: 'stream-input' }
  return { action: 'reject' }
}

module.exports = {
  canStreamInputToClaudeRun,
  deleteClaudeRunIfOwned,
  ownsClaudeRun,
  resolveClaudeRunRouting,
}
