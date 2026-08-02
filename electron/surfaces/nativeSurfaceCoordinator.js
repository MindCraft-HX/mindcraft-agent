'use strict'

/**
 * NativeSurfaceCoordinator（设计 6.3 末条 / 11.1）：
 * contentView 的 add/remove、最终 bounds/visible 的唯一 owner。
 *
 * 各 manager（终端 dock、后续的文档预览等）只提交 desired state：
 *   { factors: {dockOpen, focused, windowVisible, ...}, bounds }
 * coordinator 合成最终可见性（全部 factor 为 true 才可见），并要求
 * 每次提交携带单调递增的 visibilityRevision 与当前 viewEpoch——
 * 迟到的旧回调（旧 epoch / 旧 revision）一律丢弃，不得复活已隐藏的 view。
 *
 * 纯逻辑：adapter（addChildView/setBounds/setVisible/focus）由调用方注入，
 * coordinator 不认识 Electron。
 */

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeBounds(bounds) {
  if (!isPlainObject(bounds)) return null
  const { x, y, width, height } = bounds
  for (const v of [x, y, width, height]) {
    if (!Number.isInteger(v)) return null
  }
  if (x < 0 || y < 0 || width < 1 || height < 1) return null
  if (width > 10000 || height > 10000) return null
  return { x, y, width, height }
}

function createSurfaceCoordinator() {
  /** Map<surfaceId, { adapter, viewEpoch, lastRevision, lastVisible, lastFactors, lastBounds }> */
  const surfaces = new Map()

  function registerSurface({ surfaceId, adapter, viewEpoch }) {
    if (typeof surfaceId !== 'string' || surfaceId.length === 0 || surfaceId.length > 128) {
      throw new Error('surface coordinator requires a valid surfaceId')
    }
    if (!adapter
      || typeof adapter.setVisible !== 'function'
      || typeof adapter.setBounds !== 'function'
      || typeof adapter.removeView !== 'function') {
      throw new Error('surface coordinator requires adapter { setVisible, setBounds, removeView }')
    }
    if (surfaces.has(surfaceId)) {
      unregisterSurface(surfaceId)
    }
    const record = {
      adapter,
      viewEpoch,
      lastRevision: 0,
      lastVisible: false,
      lastFactors: {},
      lastBounds: null,
    }
    surfaces.set(surfaceId, record)
    return { status: 'registered', surfaceId }
  }

  function setSurfaceEpoch({ surfaceId, viewEpoch }) {
    const record = surfaces.get(surfaceId)
    if (!record) return { applied: false, reason: 'unknown-surface' }
    if (!Number.isInteger(viewEpoch) || viewEpoch <= record.viewEpoch) {
      return { applied: false, reason: 'epoch-not-monotonic' }
    }
    record.viewEpoch = viewEpoch
    // 重建后视为全新视图：revision 重新计、强制隐藏一次
    record.lastRevision = 0
    record.lastVisible = false
    record.lastFactors = {}
    try {
      record.adapter.setVisible(false)
    } catch {
      // 视图销毁竞态，忽略
    }
    return { applied: true }
  }

  /**
   * @param {object} input
   * @param {string} input.surfaceId
   * @param {number} input.viewEpoch
   * @param {number} input.visibilityRevision 调用方维护的单调计数
   * @param {object} input.factors 全 true 才可见
   * @param {object} [input.bounds]
   */
  function submitDesiredState({ surfaceId, viewEpoch, visibilityRevision, factors, bounds }) {
    const record = surfaces.get(surfaceId)
    if (!record) return { applied: false, reason: 'unknown-surface' }
    if (viewEpoch !== record.viewEpoch) return { applied: false, reason: 'stale-epoch' }
    if (!Number.isInteger(visibilityRevision) || visibilityRevision <= record.lastRevision) {
      return { applied: false, reason: 'stale-revision' }
    }
    if (!isPlainObject(factors)) return { applied: false, reason: 'bad-factors' }
    record.lastRevision = visibilityRevision

    // A3-2：空 factors 的 every() 是 vacuous true——bounds-only 提交会
    // 让未经 dock 授权的 view 转可见（红线：可见性必须经因子显式授权）。
    // 至少一个因子且全部为 true 才可见。
    const factorValues = Object.values(factors)
    const visible = factorValues.length > 0 && factorValues.every(v => v === true)
    record.lastFactors = { ...factors }

    const normalized = normalizeBounds(bounds)
    if (normalized) {
      try {
        record.adapter.setBounds(normalized)
        record.lastBounds = normalized
      } catch {
        // 窗口销毁竞态，忽略
      }
    }

    if (visible !== record.lastVisible) {
      try {
        record.adapter.setVisible(visible)
      } catch {
        // 视图销毁竞态，忽略
      }
      record.lastVisible = visible
    }
    return { applied: true, visible }
  }

  function focusSurface({ surfaceId, viewEpoch }) {
    const record = surfaces.get(surfaceId)
    if (!record) return { applied: false, reason: 'unknown-surface' }
    if (viewEpoch !== record.viewEpoch) return { applied: false, reason: 'stale-epoch' }
    if (!record.lastVisible) return { applied: false, reason: 'not-visible' }
    if (typeof record.adapter.focus === 'function') {
      try {
        record.adapter.focus()
      } catch {
        // 忽略竞态
      }
    }
    return { applied: true }
  }

  function unregisterSurface(surfaceId) {
    const record = surfaces.get(surfaceId)
    if (!record) return { status: 'noop' }
    surfaces.delete(surfaceId)
    try {
      record.adapter.removeView()
    } catch {
      // 窗口已销毁，忽略
    }
    return { status: 'removed' }
  }

  function describe() {
    return [...surfaces.entries()].map(([surfaceId, record]) => ({
      surfaceId,
      viewEpoch: record.viewEpoch,
      lastRevision: record.lastRevision,
      visible: record.lastVisible,
      bounds: record.lastBounds,
    }))
  }

  return {
    registerSurface,
    setSurfaceEpoch,
    submitDesiredState,
    focusSurface,
    unregisterSurface,
    describe,
  }
}

module.exports = { createSurfaceCoordinator }
