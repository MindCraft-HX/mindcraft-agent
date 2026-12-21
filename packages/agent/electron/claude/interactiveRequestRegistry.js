'use strict'

const CANCELLED_INTERACTIVE_REQUEST = Symbol('cancelled-claude-interactive-request')
const DEFAULT_INTERACTIVE_REQUEST_TIMEOUT_MS = 10 * 60 * 1000

function createClaudeInteractiveRequestRegistry({
  ownsRun,
  log,
  requestTimeoutMs = DEFAULT_INTERACTIVE_REQUEST_TIMEOUT_MS,
}) {
  const requests = new Map()

  function emit(request, requestId, kind, status) {
    if (typeof log !== 'function') return
    try {
      log({
        requestId,
        kind: request?.kind || kind || 'unknown',
        toolName: request?.toolName || '',
        status,
      })
    } catch (_) {}
  }

  function cleanup(request) {
    if (request.timer) clearTimeout(request.timer)
    if (request.signal && request.abortListener) {
      request.signal.removeEventListener('abort', request.abortListener)
    }
  }

  function settle(requestId, request, status, value) {
    if (!request || requests.get(requestId) !== request) return false
    requests.delete(requestId)
    cleanup(request)
    emit(request, requestId, request.kind, status)
    try { request.resolve(value) } catch (_) { emit(request, requestId, request.kind, 'callback-error') }
    return true
  }

  function cancel(requestId, status = 'cancelled') {
    const request = requests.get(requestId)
    if (!request) return false
    return settle(requestId, request, status, CANCELLED_INTERACTIVE_REQUEST)
  }

  function register({
    requestId,
    chatKey,
    runId,
    kind,
    toolName,
    senderId,
    resolve,
    signal,
    timeoutMs = requestTimeoutMs,
    onTimeout,
  }) {
    if (typeof resolve !== 'function') return false
    const request = {
      chatKey, runId, kind, toolName, senderId, resolve, signal, onTimeout,
      timer: null,
      abortListener: null,
    }
    if (!requestId || !chatKey || !runId || !Number.isInteger(senderId) || requests.has(requestId)) {
      emit(request, requestId, kind, 'rejected')
      resolve(CANCELLED_INTERACTIVE_REQUEST)
      return false
    }
    if (signal?.aborted) {
      emit(request, requestId, kind, 'aborted')
      resolve(CANCELLED_INTERACTIVE_REQUEST)
      return false
    }
    requests.set(requestId, request)
    if (signal && typeof signal.addEventListener === 'function') {
      request.abortListener = () => { cancel(requestId, 'aborted') }
      signal.addEventListener('abort', request.abortListener, { once: true })
    }
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      request.timer = setTimeout(() => {
        if (!settle(requestId, request, 'timed-out', CANCELLED_INTERACTIVE_REQUEST)) return
        try { request.onTimeout?.() } catch (_) {}
      }, timeoutMs)
      request.timer.unref?.()
    }
    emit(request, requestId, kind, 'pending')
    return true
  }

  function respond({ requestId, chatKey, kind, senderId, value }) {
    const request = requests.get(requestId)
    if (!request) {
      emit(null, requestId, kind, 'stale')
      return { ok: false, error: 'stale-request' }
    }
    if (
      request.chatKey !== chatKey ||
      request.kind !== kind ||
      request.senderId !== senderId ||
      !ownsRun(request.chatKey, request.runId)
    ) {
      emit(request, requestId, kind, 'stale')
      return { ok: false, error: 'stale-request' }
    }
    settle(requestId, request, 'responded', value)
    return { ok: true }
  }

  function cancelRun(chatKey, runId) {
    let cancelled = 0
    for (const [requestId, request] of requests.entries()) {
      if (request.chatKey !== chatKey || request.runId !== runId) continue
      if (settle(requestId, request, 'cancelled', CANCELLED_INTERACTIVE_REQUEST)) cancelled += 1
    }
    return cancelled
  }

  return {
    register,
    respond,
    cancel,
    cancelRun,
    size: () => requests.size,
  }
}

module.exports = {
  CANCELLED_INTERACTIVE_REQUEST,
  DEFAULT_INTERACTIVE_REQUEST_TIMEOUT_MS,
  createClaudeInteractiveRequestRegistry,
}
