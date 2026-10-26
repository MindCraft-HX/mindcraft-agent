'use strict'

/**
 * 延迟 SDK 的 transport.endInput()，保住权限问答通道。
 *
 * 背景（2026-10-18 resume 后首个 turn 断流）：
 * @anthropic-ai/claude-agent-sdk 的 Query.streamInput() 在输入流结束后，只要
 * hasBidirectionalNeeds()（本项目设置了 canUseTool / hooks，恒为真）就等待
 * **第一个 result**，然后无条件调用 transport.endInput() 关闭 CLI stdin。
 *
 * Claude Code 在 resume 一个被异常终止的会话时，可能先吐出一个"零轮后台清理
 * result"（reconciling a stopped background task），它发生在当前用户消息真正
 * 执行之前。SDK 把它当成 firstResult，立刻关闭 stdin；而权限问答走
 * --permission-prompt-tool stdio（同一根 stdin），于是本 turn 之后所有权限
 * 请求都在 CLI 内部秒失败："Tool permission request failed: ... stream closed"，
 * UI 永远收不到确认弹窗。
 *
 * 本模块把 endInput 请求"挂起"：只记录请求，不真正关闭；由调用方在主 turn 的
 * result 到达后 flush()（或 abort/close 时由进程销毁兜底）。这样：
 *   - 零轮清理 result 不会提前杀通道；
 *   - 主 turn 结束后仍按原语义关闭 stdin，CLI 正常退出，for-await 正常收尾；
 *   - 不改变 Query 生命周期，不泄漏子进程。
 *
 * 实现刻意做成"失败即放行"：拿不到 transport / endInput 时返回 installed=false，
 * 由调用方记录取证字段；绝不因为内部结构变化而阻断正常运行。
 */

const DEFERRAL_KEY = '__mindcraftEndInputDeferral'

function noopHandle() {
  return {
    installed: false,
    requested: () => false,
    flushed: () => false,
    flush: () => false,
  }
}

/**
 * @param {object} query SDK query() 返回的 Query 实例
 * @param {{ onDefer?: () => void }} [options]
 * @returns {{installed:boolean, requested:()=>boolean, flushed:()=>boolean, flush:()=>boolean}}
 */
function deferSdkEndInput(query, { onDefer } = {}) {
  try {
    const transport = query && query.transport
    if (!transport || typeof transport.endInput !== 'function') return noopHandle()
    if (transport[DEFERRAL_KEY]) return transport[DEFERRAL_KEY]

    const realEndInput = transport.endInput.bind(transport)
    let requested = false
    let flushed = false

    const handle = {
      installed: true,
      requested: () => requested,
      flushed: () => flushed,
      flush: () => {
        if (!requested || flushed) return false
        flushed = true
        try { realEndInput() } catch (_) {}
        return true
      },
    }

    transport.endInput = () => {
      if (requested || flushed) return
      requested = true
      try { onDefer?.() } catch (_) {}
    }

    Object.defineProperty(transport, DEFERRAL_KEY, {
      value: handle,
      enumerable: false,
      configurable: false,
      writable: false,
    })
    return handle
  } catch (_) {
    return noopHandle()
  }
}

module.exports = { deferSdkEndInput }
