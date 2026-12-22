/**
 * Token Turn Store (Phase 2)
 *
 * 为每个 chatKey 维护统一的 turn 级 token 状态。
 *
 * 核心规则：
 * - sdk-live/token-count 只能更新当前 turn 的 live snapshot
 * - sdk-result finalizes 当前 turn，之后 live/poll 不能再覆盖 in/out/cache
 * - jsonl-poll 默认只更新 context/duration；仅当样本已被上游隔离为当前 turn
 *   的真实 token 样本时，才允许补 current turn 的 in/out/cache
 * - final 后的 turn 存入历史，不可变
 *
 * 这是 StatusBar、footer、history restore 的唯一 token 数据源。
 */

const { normalizeUsage } = require('./normalizer')

// ==================== Store ====================

/** @type {Map<string, { currentTurn: TurnState | null, turns: Map<string, FinalSnapshot> }>} */
const stores = new Map()

/**
 * @typedef {Object} TurnState
 * @property {string} turnId
 * @property {string} provider
 * @property {string} chatKey
 * @property {string} providerSessionId
 * @property {number} startedAt
 * @property {LiveSnapshot | null} liveSnapshot
 * @property {FinalSnapshot | null} finalized
 */

/**
 * @typedef {Object} LiveSnapshot
 * @property {number} inputTokens
 * @property {number} outputTokens
 * @property {number} cacheReadTokens
 * @property {number} cacheCreationTokens
 * @property {number} contextUsage
 * @property {number} contextWindow
 * @property {number} durationMs
 * @property {number} costUsd
 * @property {string} contextSource
 * @property {number} contextAuthority
 * @property {number} contextSampleAt
 * @property {string[]} sources
 * @property {number} updatedAt
 */

/**
 * @typedef {Object} FinalSnapshot
 * @property {string} turnId
 * @property {string} provider
 * @property {string} chatKey
 * @property {string} providerSessionId
 * @property {'final'} phase
 * @property {number} inputTokens
 * @property {number} outputTokens
 * @property {number} cacheReadTokens
 * @property {number} cacheCreationTokens
 * @property {number} contextUsage
 * @property {number} contextWindow
 * @property {number} durationMs
 * @property {number} costUsd
 * @property {string} contextSource
 * @property {number} contextAuthority
 * @property {number} contextSampleAt
 * @property {string[]} sources
 * @property {number} updatedAt
 * @property {number} finalizedAt
 */

// ==================== Private Helpers ====================

let _turnIdCounter = 0

function nextTurnId() {
  _turnIdCounter += 1
  return `turn_${Date.now()}_${_turnIdCounter}`
}

function getOrCreateStore(chatKey) {
  let s = stores.get(chatKey)
  if (!s) {
    s = { currentTurn: null, turns: new Map() }
    stores.set(chatKey, s)
  }
  return s
}

function inferSampleScope(sample = {}) {
  if (sample.scope) return sample.scope
  switch (sample.source) {
    case 'sdk-live':
    case 'token-count':
      return 'turn-live'
    case 'sdk-result':
      return 'turn-final'
    case 'jsonl-poll':
      return sample.allowTurnTokens === true ? 'turn-live' : 'session-context'
    default:
      return 'unknown'
  }
}

function stripTurnTokens(sample = {}) {
  return {
    ...sample,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
  }
}

function getContextAuthority(source = '') {
  switch (String(source || '')) {
    case 'compact-boundary':
      return 4
    case 'system-context':
      return 3
    case 'usage-estimate':
      return 2
    case 'carry-forward':
      return 1
    default:
      return 0
  }
}

function normalizeContextSource(sample = {}) {
  const explicit = String(sample.contextSource || '').trim()
  if (explicit) return explicit
  switch (sample.source) {
    case 'context-snapshot':
      return 'system-context'
    case 'sdk-live':
    case 'token-count':
      return 'usage-estimate'
    case 'jsonl-poll':
      return sample.scope === 'session-context' ? 'system-context' : 'usage-estimate'
    default:
      return ''
  }
}

function normalizeContextSampleAt(value) {
  const sampleAt = Number(value)
  return Number.isFinite(sampleAt) && sampleAt > 0 ? sampleAt : 0
}

function shouldAcceptContextValue({
  nextValue,
  previousValue,
  nextSource,
  previousSource,
  nextSampleAt,
  previousSampleAt,
} = {}) {
  const next = Number(nextValue)
  const previous = Number(previousValue)
  const hasNext = Number.isFinite(next) && next > 0
  const hasPrevious = Number.isFinite(previous) && previous > 0
  if (!hasNext) return false
  if (!hasPrevious) return true

  const nextAuthority = getContextAuthority(nextSource)
  const previousAuthority = getContextAuthority(previousSource)
  const nextAt = normalizeContextSampleAt(nextSampleAt)
  const previousAt = normalizeContextSampleAt(previousSampleAt)

  if (nextSource === 'carry-forward') return false
  if (nextAt && previousAt && nextAt < previousAt) return false
  if (nextAuthority > previousAuthority) return true
  if (nextAuthority < previousAuthority) {
    // compact-boundary is a one-time authoritative reset. A later provider
    // usage sample must be allowed to resume normal context growth, while a
    // delayed pre-compact poll remains rejected by its older provider time.
    if (previousSource === 'compact-boundary' && nextSource === 'usage-estimate') {
      if (nextAt && previousAt) return nextAt > previousAt
      return next >= previous
    }
    return false
  }

  if (nextSource === 'usage-estimate' && next < previous) return false
  return true
}

function updateSessionContextSnapshot(snapshot, sample = {}) {
  const contextSource = normalizeContextSource(sample) || snapshot.contextSource || ''
  const contextSampleAt = normalizeContextSampleAt(sample.contextSampleAt)
  const previousContextSource = snapshot.contextSource || ''
  const previousContextSampleAt = normalizeContextSampleAt(snapshot.contextSampleAt)
  const shouldUpdateContextUsage = shouldAcceptContextValue({
    nextValue: sample.contextUsage,
    previousValue: snapshot.contextUsage,
    nextSource: contextSource,
    previousSource: previousContextSource,
    nextSampleAt: contextSampleAt,
    previousSampleAt: previousContextSampleAt,
  })
  const shouldUpdateContextWindow = shouldAcceptContextValue({
    nextValue: sample.contextWindow,
    previousValue: snapshot.contextWindow,
    nextSource: contextSource,
    previousSource: previousContextSource,
    nextSampleAt: contextSampleAt,
    previousSampleAt: previousContextSampleAt,
  })
  if (shouldUpdateContextUsage) {
    snapshot.contextUsage = Number(sample.contextUsage) || 0
  }
  if (shouldUpdateContextWindow) {
    snapshot.contextWindow = Number(sample.contextWindow) || 0
  }
  if (shouldUpdateContextUsage || shouldUpdateContextWindow) {
    snapshot.contextSource = contextSource
    snapshot.contextAuthority = getContextAuthority(contextSource)
    snapshot.contextSampleAt = contextSampleAt || previousContextSampleAt
  }
  snapshot.durationMs = sample.durationMs ?? snapshot.durationMs ?? 0
  snapshot.costUsd = sample.costUsd ?? snapshot.costUsd ?? 0
  if (sample.source) {
    const srcSet = new Set(snapshot.sources || [])
    srcSet.add(sample.source)
    snapshot.sources = [...srcSet]
  }
  snapshot.updatedAt = Date.now()
  return snapshot
}

function buildLiveSnapshot(sample) {
  return {
    inputTokens: sample.inputTokens ?? 0,
    outputTokens: sample.outputTokens ?? 0,
    cacheReadTokens: sample.cacheReadTokens ?? 0,
    cacheCreationTokens: sample.cacheCreationTokens ?? 0,
    contextUsage: sample.contextUsage ?? 0,
    contextWindow: sample.contextWindow ?? 0,
    contextSource: normalizeContextSource(sample) || '',
    contextAuthority: getContextAuthority(normalizeContextSource(sample) || ''),
    contextSampleAt: normalizeContextSampleAt(sample.contextSampleAt),
    durationMs: sample.durationMs ?? 0,
    costUsd: sample.costUsd ?? 0,
    sources: [sample.source || 'unknown'],
    updatedAt: Date.now(),
  }
}

function buildFinalSnapshot(turn, sample) {
  const live = turn.liveSnapshot || {}
  const now = Date.now()
  const rawCompletedAt = Number(sample.completedAt)
  const completedAt = Number.isFinite(rawCompletedAt) && rawCompletedAt > 0 ? Math.round(rawCompletedAt) : now
  // sdk-result 优先，fallback live snapshot
  return {
    turnId: turn.turnId,
    provider: turn.provider,
    chatKey: turn.chatKey,
    providerSessionId: turn.providerSessionId,
    phase: 'final',
    inputTokens: sample.inputTokens ?? live.inputTokens ?? 0,
    outputTokens: sample.outputTokens ?? live.outputTokens ?? 0,
    cacheReadTokens: sample.cacheReadTokens ?? live.cacheReadTokens ?? 0,
    cacheCreationTokens: sample.cacheCreationTokens ?? live.cacheCreationTokens ?? 0,
    contextUsage: live.contextUsage ?? 0,
    contextWindow: live.contextWindow ?? 0,
    contextSource: live.contextSource || '',
    contextAuthority: live.contextAuthority || 0,
    contextSampleAt: live.contextSampleAt || 0,
    durationMs: sample.durationMs ?? live.durationMs ?? 0,
    costUsd: sample.costUsd ?? live.costUsd ?? 0,
    completedAt,
    sources: [...new Set([...(live.sources || []), sample.source || 'unknown'])],
    updatedAt: now,
    finalizedAt: now,
  }
}

function mergeLiveSnapshot(existing, sample) {
  const sources = new Set(existing.sources || [])
  if (sample.source) sources.add(sample.source)
  const contextSource = normalizeContextSource(sample) || existing.contextSource || ''
  const contextSampleAt = normalizeContextSampleAt(sample.contextSampleAt)
  const previousContextSampleAt = normalizeContextSampleAt(existing.contextSampleAt)
  const shouldUpdateContextUsage = shouldAcceptContextValue({
    nextValue: sample.contextUsage,
    previousValue: existing.contextUsage,
    nextSource: contextSource,
    previousSource: existing.contextSource,
    nextSampleAt: contextSampleAt,
    previousSampleAt: previousContextSampleAt,
  })
  const shouldUpdateContextWindow = shouldAcceptContextValue({
    nextValue: sample.contextWindow,
    previousValue: existing.contextWindow,
    nextSource: contextSource,
    previousSource: existing.contextSource,
    nextSampleAt: contextSampleAt,
    previousSampleAt: previousContextSampleAt,
  })

  return {
    inputTokens: Math.max(existing.inputTokens || 0, sample.inputTokens || 0),
    outputTokens: Math.max(existing.outputTokens || 0, sample.outputTokens || 0),
    cacheReadTokens: Math.max(existing.cacheReadTokens || 0, sample.cacheReadTokens || 0),
    cacheCreationTokens: Math.max(existing.cacheCreationTokens || 0, sample.cacheCreationTokens || 0),
    contextUsage: shouldUpdateContextUsage ? (Number(sample.contextUsage) || 0) : (existing.contextUsage || 0),
    contextWindow: shouldUpdateContextWindow ? (Number(sample.contextWindow) || 0) : (existing.contextWindow || 0),
    contextSource: (shouldUpdateContextUsage || shouldUpdateContextWindow)
      ? contextSource
      : (existing.contextSource || ''),
    contextAuthority: (shouldUpdateContextUsage || shouldUpdateContextWindow)
      ? getContextAuthority(contextSource)
      : (existing.contextAuthority || 0),
    contextSampleAt: (shouldUpdateContextUsage || shouldUpdateContextWindow)
      ? (contextSampleAt || previousContextSampleAt)
      : previousContextSampleAt,
    durationMs: sample.durationMs ?? existing.durationMs ?? 0,
    costUsd: sample.costUsd ?? existing.costUsd ?? 0,
    sources: [...sources],
    updatedAt: Date.now(),
  }
}

// ==================== Public API ====================

/**
 * 开始新 turn。
 *
 * @param {Object} opts
 * @param {'claude'|'codex'} opts.provider
 * @param {string} opts.chatKey
 * @param {string} [opts.providerSessionId]
 * @param {number} [opts.startedAt]
 * @returns {string} turnId
 */
function beginTurn({ provider, chatKey, providerSessionId, startedAt } = {}) {
  if (!chatKey) throw new Error('beginTurn: chatKey is required')
  const s = getOrCreateStore(chatKey)
  const turnId = nextTurnId()
  const previousFinal = s.currentTurn?.finalized || null
  const carriedContextUsage = Number(previousFinal?.contextUsage)
  const carriedContextWindow = Number(previousFinal?.contextWindow)
  const carriedContextSampleAt = normalizeContextSampleAt(previousFinal?.contextSampleAt)
  s.currentTurn = {
    turnId,
    provider: provider || 'unknown',
    chatKey,
    providerSessionId: providerSessionId || '',
    startedAt: startedAt || Date.now(),
    liveSnapshot: (Number.isFinite(carriedContextUsage) && carriedContextUsage > 0) || (Number.isFinite(carriedContextWindow) && carriedContextWindow > 0)
      ? buildLiveSnapshot({
        source: 'carry-forward',
        contextSource: 'carry-forward',
        contextUsage: Number.isFinite(carriedContextUsage) ? carriedContextUsage : 0,
        contextWindow: Number.isFinite(carriedContextWindow) ? carriedContextWindow : 0,
        contextSampleAt: carriedContextSampleAt,
      })
      : null,
    finalized: null,
  }
  return turnId
}

/**
 * 投喂一个 normalized sample。
 *
 * @param {NormalizedMetricSample} sample
 * @returns {{ accepted: boolean, reason?: string }}
 */
function applySample(sample = {}) {
  const { chatKey, source, provider, providerSessionId } = sample
  const scope = inferSampleScope(sample)
  if (!chatKey) return { accepted: false, reason: 'missing chatKey' }

  const s = getOrCreateStore(chatKey)
  const turn = s.currentTurn

  if (!turn) {
    if (scope === 'turn-live' || scope === 'turn-final') {
      // Auto-begin only for real turn samples. Session context/total samples must not create a turn.
      beginTurn({ provider, chatKey, providerSessionId })
      return applySample(sample)
    }
    return { accepted: false, reason: 'no active turn' }
  }

  // Session context/total samples can update only context/duration/cost.
  // They must never overwrite current-turn in/out/cache even if those fields are present.
  if (scope === 'session-context' || scope === 'session-total') {
    if (turn.finalized) return { accepted: false, reason: 'turn already finalized' }
    if (!turn.liveSnapshot) {
      turn.liveSnapshot = buildLiveSnapshot(stripTurnTokens(sample))
    } else {
      updateSessionContextSnapshot(turn.liveSnapshot, sample)
    }
    return { accepted: true, phase: 'live' }
  }

  if (scope === 'turn-live') {
    if (turn.finalized) return { accepted: false, reason: 'turn already finalized' }
    if (turn.liveSnapshot) {
      turn.liveSnapshot = mergeLiveSnapshot(turn.liveSnapshot, sample)
    } else {
      turn.liveSnapshot = buildLiveSnapshot(sample)
    }
    return { accepted: true, phase: 'live' }
  }

  if (scope === 'turn-final') {
    if (turn.finalized) return { accepted: false, reason: 'turn already finalized' }
    const final = buildFinalSnapshot(turn, sample)
    turn.finalized = final
    turn.liveSnapshot = final
    s.turns.set(turn.turnId, final)
    return { accepted: true, phase: 'final' }
  }

  return { accepted: false, reason: `unknown metric sample scope: ${scope} source: ${source}` }
}
function getCurrentSnapshot(chatKey) {
  const s = stores.get(chatKey)
  if (!s?.currentTurn) return null
  const turn = s.currentTurn
  const snap = turn.finalized || turn.liveSnapshot
  if (!snap) return null
  return {
    provider: turn.provider,
    chatKey,
    providerSessionId: turn.providerSessionId,
    turnId: turn.turnId,
    phase: turn.finalized ? 'final' : 'live',
    ...snap,
    updatedAt: snap.updatedAt || 0,
  }
}

/**
 * 获取已完成的 turn final snapshot（footer / history 用）。
 *
 * @param {string} chatKey
 * @param {string} [turnId]
 * @returns {TokenTurnSnapshot | null}
 */
function getFinalSnapshot(chatKey, turnId) {
  const s = stores.get(chatKey)
  if (!s) return null
  if (turnId) {
    const f = s.turns.get(turnId)
    return f ? { ...f } : null
  }
  // 没指定 turnId → 返回当前 turn 的 final（如果有）
  const turn = s.currentTurn
  if (turn?.finalized) return { ...turn.finalized }
  return null
}

/**
 * 清除当前 turn（stream 结束/abort/异常时）。
 *
 * @param {string} chatKey
 */
function clearCurrentTurn(chatKey) {
  const s = stores.get(chatKey)
  if (!s) return
  // 如果当前 turn 未 finalize，丢掉（避免残留）
  if (s.currentTurn && !s.currentTurn.finalized) {
    s.currentTurn = null
  }
}

/**
 * 获取指定 turn 是否已 finalize。
 */
function isTurnFinalized(chatKey) {
  const s = stores.get(chatKey)
  return Boolean(s?.currentTurn?.finalized)
}

/**
 * 清除指定 chatKey 的所有 store 数据（session 关闭时）。
 */
function removeStore(chatKey) {
  stores.delete(chatKey)
}

function clearAllStores() {
  stores.clear()
}

/**
 * 获取 store 中的 turn 数量（用于诊断）。
 */
function getTurnCount(chatKey) {
  const s = stores.get(chatKey)
  return s ? s.turns.size : 0
}

/**
 * 便捷入口：applySample → 返回 snapshot（供 metrics emitter 使用）。
 *
 * @param {Object} sample — NormalizedMetricSample
 * @returns {{ snapshot: TokenTurnSnapshot | null, accepted: boolean, phase: string }}
 */
function submitSample(sample) {
  const result = applySample(sample)
  const snapshot = getCurrentSnapshot(sample.chatKey)
  return { snapshot, accepted: result.accepted, phase: result.phase || 'unknown' }
}

module.exports = {
  beginTurn,
  applySample,
  getCurrentSnapshot,
  getFinalSnapshot,
  clearCurrentTurn,
  isTurnFinalized,
  removeStore,
  clearAllStores,
  getTurnCount,
  submitSample,
}
