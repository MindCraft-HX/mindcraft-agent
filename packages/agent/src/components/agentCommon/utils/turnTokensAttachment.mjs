// 2000-01-01T00:00:00.000Z：过滤无效/测试占位小整数时间戳，只接受真实毫秒级墙钟时间戳
export const MIN_VALID_COMPLETED_AT_MS = 946684800000

export function normalizeCompletedAt(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= MIN_VALID_COMPLETED_AT_MS) {
    return Math.round(value)
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed) && parsed >= MIN_VALID_COMPLETED_AT_MS) {
      return Math.round(parsed)
    }
  }
  return 0
}

export function normalizeTurnTokens(turnTokens = null) {
  if (!turnTokens || typeof turnTokens !== 'object') return null
  return {
    inputTokens: Number(turnTokens.inputTokens || 0),
    outputTokens: Number(turnTokens.outputTokens || 0),
    cacheReadTokens: Number(turnTokens.cacheReadTokens || 0),
    cacheCreationTokens: Number(turnTokens.cacheCreationTokens || 0),
    durationMs: Number(turnTokens.durationMs || 0),
    costUsd: Number(turnTokens.costUsd || 0),
    completedAt: normalizeCompletedAt(turnTokens.completedAt),
  }
}

export function hasMeaningfulTurnTokens(turnTokens = null) {
  const tokens = normalizeTurnTokens(turnTokens)
  if (!tokens) return false
  return (
    tokens.inputTokens > 0
    || tokens.outputTokens > 0
    || tokens.cacheReadTokens > 0
    || tokens.cacheCreationTokens > 0
    || tokens.durationMs > 0
    || tokens.completedAt > 0
  )
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

export function formatTurnDuration(ms) {
  const value = Number(ms)
  if (!Number.isFinite(value) || value <= 0) return ''
  const sec = value / 1000
  if (sec < 60) return `${sec.toFixed(1)}s`
  const min = Math.floor(sec / 60)
  const rem = Math.floor(sec % 60)
  if (min < 60) return rem > 0 ? `${min}m ${rem}s` : `${min}m`
  const hr = Math.floor(min / 60)
  const rMin = min % 60
  return rMin > 0 ? `${hr}h ${rMin}m` : `${hr}h`
}

export function formatCompletedAt(completedAt, nowMs = Date.now()) {
  const ts = normalizeCompletedAt(completedAt)
  if (!ts) return null
  const d = new Date(ts)
  const now = new Date(nowMs)
  const yyyy = d.getFullYear()
  const mm = pad2(d.getMonth() + 1)
  const dd = pad2(d.getDate())
  const hh = pad2(d.getHours())
  const mi = pad2(d.getMinutes())
  const ss = pad2(d.getSeconds())
  const sameDay = (
    yyyy === now.getFullYear()
    && d.getMonth() === now.getMonth()
    && d.getDate() === now.getDate()
  )
  return {
    short: sameDay ? `${hh}:${mi}` : `${mm}-${dd} ${hh}:${mi}`,
    full: `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`,
  }
}

function mergeNormalizedTurnTokens(existing, incoming) {
  const base = normalizeTurnTokens(existing) || normalizeTurnTokens({})
  const next = normalizeTurnTokens(incoming)
  if (!next) return base
  return {
    inputTokens: next.inputTokens > 0 ? next.inputTokens : base.inputTokens,
    outputTokens: next.outputTokens > 0 ? next.outputTokens : base.outputTokens,
    cacheReadTokens: next.cacheReadTokens > 0 ? next.cacheReadTokens : base.cacheReadTokens,
    cacheCreationTokens: next.cacheCreationTokens > 0 ? next.cacheCreationTokens : base.cacheCreationTokens,
    durationMs: next.durationMs > 0 ? next.durationMs : base.durationMs,
    costUsd: next.costUsd > 0 ? next.costUsd : base.costUsd,
    completedAt: next.completedAt > 0 ? next.completedAt : base.completedAt,
  }
}

export function attachTurnTokensToLastRenderableMessage(messages, turnTokens, { nextMsgId, onNewMessage, replace = false, merge = false } = {}) {
  if (!Array.isArray(messages)) return false
  const normalized = normalizeTurnTokens(turnTokens)
  if (!hasMeaningfulTurnTokens(normalized)) return false

  let lastUserIndex = -1
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') {
      lastUserIndex = i
      break
    }
  }

  for (let i = messages.length - 1; i > lastUserIndex; i -= 1) {
    const message = messages[i]
    if (!message || message.role !== 'assistant') continue
    if (!message._turnTokens) {
      message._turnTokens = normalized
      return true
    }
    if (merge) {
      message._turnTokens = mergeNormalizedTurnTokens(message._turnTokens, normalized)
      return true
    }
    if (replace) {
      const existing = normalizeTurnTokens(message._turnTokens)
      message._turnTokens = {
        ...normalized,
        durationMs: normalized.durationMs > 0 ? normalized.durationMs : (existing?.durationMs || 0),
        completedAt: normalized.completedAt > 0 ? normalized.completedAt : (existing?.completedAt || 0),
      }
      return true
    }
    return false
  }

  if (typeof nextMsgId === 'function') {
    messages.push({ id: nextMsgId(), role: 'assistant', text: '', _turnTokens: normalized })
    onNewMessage?.()
    return true
  }

  return false
}
