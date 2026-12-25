import { markRaw, toRaw } from 'vue'

/**
 * 双向弹性历史按页加载与 DOM 回收共享窗口（四家统一，纯内存非响应式）。
 *
 * 缓存契约（六要素）：
 * - Owner：每个 CliAgentPanelShell 实例持有的 createElasticHistoryWindow(...) 实例；
 * - Key：chat.id（字符串化）；
 * - Source of truth：磁盘 transcript + 当前会话已生成但被窗口回收的早期 UI 消息；
 * - Invalidation：会话删除、清空、重置或面板卸载时清除；LRU 淘汰后再次上滑自动走 getSession 重新水合对齐；
 * - Limit：默认最多 8 个会话、单会话缓冲池上限 1200 条非响应式消息、展开态 DOM 上限 1200 条；
 * - Mutation policy：纯内存非响应式数组（toRaw + markRaw），命中零磁盘写入、零额外扫描、不入 panel-state / SQLite。
 */

export const DEFAULT_ELASTIC_HISTORY_OPTIONS = Object.freeze({
  maxSessions: 8,
  maxBufferedPerSession: 1200,
  baseLimit: 60,
  expandedLimit: 1200,
  maxWorkbenchSpan: 100,
})

export function defaultIsContiguousWorkbenchStep(msg) {
  return Boolean(
    msg
    && msg.role === 'tool'
    && msg.status !== 'error'
    && !msg._isSubagent
    && !msg._isOrchestrator,
  )
}

/**
 * 计算防腰斩裁剪切点：
 * 默认切点为 list.length - baseLimit；若该切点恰好将一组连续可收拢的工具步骤从中间切断，
 * 向前滑动切点直至该组起点（最多额外多留 maxWorkbenchSpan 条，总上限 baseLimit + maxWorkbenchSpan）。
 */
export function resolveBoundarySafeCutIndex(messages, baseLimit, {
  isContiguousWorkbenchStep = null,
  maxWorkbenchSpan = DEFAULT_ELASTIC_HISTORY_OPTIONS.maxWorkbenchSpan,
} = {}) {
  const list = Array.isArray(messages) ? messages : []
  const safeBase = Math.max(1, Math.floor(Number(baseLimit) || DEFAULT_ELASTIC_HISTORY_OPTIONS.baseLimit))
  if (list.length <= safeBase) return 0
  let cutIdx = list.length - safeBase
  const safeSpan = Math.max(0, Math.floor(Number(maxWorkbenchSpan ?? DEFAULT_ELASTIC_HISTORY_OPTIONS.maxWorkbenchSpan)))
  const predicate = typeof isContiguousWorkbenchStep === 'function'
    ? isContiguousWorkbenchStep
    : defaultIsContiguousWorkbenchStep
  if (safeSpan <= 0 || cutIdx <= 0) return cutIdx
  if (!predicate(list[cutIdx]) || !predicate(list[cutIdx - 1])) return cutIdx
  const minCutIdx = Math.max(0, cutIdx - safeSpan)
  while (cutIdx > minCutIdx && predicate(list[cutIdx - 1])) {
    cutIdx -= 1
  }
  return cutIdx
}

function defaultIsCroppedNotice(msg) {
  return Boolean(msg && (
    msg._historyCroppedNotice
    || msg._claudeHistoryCroppedNotice
    || msg._codexHistoryCroppedNotice
    || msg._antigravityHistoryCroppedNotice
    || msg._codebuddyHistoryCroppedNotice
  ))
}

function unwrapRawMessage(msg) {
  if (!msg || typeof msg !== 'object') return null
  const raw = toRaw(msg)
  return markRaw(raw)
}

export function createElasticHistoryWindow({
  maxSessions = DEFAULT_ELASTIC_HISTORY_OPTIONS.maxSessions,
  maxBufferedPerSession = DEFAULT_ELASTIC_HISTORY_OPTIONS.maxBufferedPerSession,
  baseLimit = DEFAULT_ELASTIC_HISTORY_OPTIONS.baseLimit,
  expandedLimit = DEFAULT_ELASTIC_HISTORY_OPTIONS.expandedLimit,
  maxWorkbenchSpan = DEFAULT_ELASTIC_HISTORY_OPTIONS.maxWorkbenchSpan,
  isContiguousWorkbenchStep: defaultWorkbenchStepPredicate = null,
} = {}) {
  const safeMaxSessions = Math.max(1, Math.floor(Number(maxSessions) || DEFAULT_ELASTIC_HISTORY_OPTIONS.maxSessions))
  const safeMaxBuffered = Math.max(0, Math.floor(Number(maxBufferedPerSession ?? DEFAULT_ELASTIC_HISTORY_OPTIONS.maxBufferedPerSession)))
  const safeBaseLimit = Math.max(1, Math.floor(Number(baseLimit) || DEFAULT_ELASTIC_HISTORY_OPTIONS.baseLimit))
  const safeExpandedLimit = Math.max(safeBaseLimit, Math.floor(Number(expandedLimit) || DEFAULT_ELASTIC_HISTORY_OPTIONS.expandedLimit))
  const safeMaxWorkbenchSpan = Math.max(0, Math.floor(Number(maxWorkbenchSpan ?? DEFAULT_ELASTIC_HISTORY_OPTIONS.maxWorkbenchSpan)))

  function resolveCutIndex(messages, {
    isContiguousWorkbenchStep = null,
    maxWorkbenchSpan: spanOverride = undefined,
  } = {}) {
    return resolveBoundarySafeCutIndex(messages, safeBaseLimit, {
      isContiguousWorkbenchStep: typeof isContiguousWorkbenchStep === 'function'
        ? isContiguousWorkbenchStep
        : defaultWorkbenchStepPredicate,
      maxWorkbenchSpan: spanOverride !== undefined ? spanOverride : safeMaxWorkbenchSpan,
    })
  }

  /** @type {Map<string, { olderBuffer: Array<object>, diskHasMore: boolean, diskTruncated: boolean, bufferTruncated: boolean, diskPageLoaded: number }>} */
  const entries = new Map()

  function keyOf(chatId) {
    if (chatId == null || chatId === '') return ''
    return String(chatId)
  }

  function touchEntry(key, entry) {
    entries.delete(key)
    entries.set(key, entry)
    while (entries.size > safeMaxSessions) {
      const oldestKey = entries.keys().next().value
      if (oldestKey === undefined) break
      entries.delete(oldestKey)
    }
    return entry
  }

  function getOrCreateEntry(chatId) {
    const key = keyOf(chatId)
    if (!key) return null
    const existing = entries.get(key)
    if (existing) return touchEntry(key, existing)
    const created = {
      olderBuffer: markRaw([]),
      diskHasMore: false,
      diskTruncated: false,
      bufferTruncated: false,
      diskPageLoaded: 0,
    }
    return touchEntry(key, created)
  }

  function filterRealMessages(messages, isCroppedNotice) {
    const predicate = typeof isCroppedNotice === 'function' ? isCroppedNotice : defaultIsCroppedNotice
    const out = []
    for (const item of Array.isArray(messages) ? messages : []) {
      if (!item || typeof item !== 'object') continue
      if (predicate(item)) continue
      out.push(item)
    }
    return out
  }

  function enforceBufferCap(entry) {
    if (safeMaxBuffered <= 0) {
      if (entry.olderBuffer.length > 0) {
        entry.olderBuffer.length = 0
        entry.bufferTruncated = true
      }
      return
    }
    if (entry.olderBuffer.length > safeMaxBuffered) {
      entry.olderBuffer.splice(0, entry.olderBuffer.length - safeMaxBuffered)
      entry.bufferTruncated = true
    }
  }

  /**
   * 首次磁盘加载分流：超过 baseLimit 时返回尾部 baseLimit 条用于首屏挂载，
   * 头部多余消息存入该会话非响应式 olderBuffer（保留紧邻尾部的最多 maxBufferedPerSession 条）。
   */
  function stashInitialTail(chatId, allDiskMessages, {
    diskHasMore = false,
    diskTruncated = false,
    diskPageLoaded = 0,
    isCroppedNotice = null,
    isContiguousWorkbenchStep = null,
    maxWorkbenchSpan: spanOverride = undefined,
  } = {}) {
    const clean = filterRealMessages(allDiskMessages, isCroppedNotice)
    const entry = getOrCreateEntry(chatId)
    const nextDiskHasMore = Boolean(diskHasMore)
    const nextDiskTruncated = Boolean(diskTruncated)
    const nextDiskPageLoaded = Math.max(0, Math.floor(Number(diskPageLoaded) || 0))
    const cutIdx = resolveCutIndex(clean, {
      isContiguousWorkbenchStep,
      maxWorkbenchSpan: spanOverride,
    })

    if (!entry) {
      const tail = cutIdx > 0 ? clean.slice(cutIdx) : clean.slice()
      return {
        tail,
        stashedCount: 0,
        hasMore: nextDiskHasMore,
        truncated: nextDiskTruncated || cutIdx > 0,
      }
    }

    entry.diskHasMore = nextDiskHasMore
    entry.diskTruncated = nextDiskTruncated
    entry.diskPageLoaded = nextDiskPageLoaded
    entry.bufferTruncated = false
    entry.olderBuffer = markRaw([])

    if (cutIdx > 0) {
      const head = clean.slice(0, cutIdx)
      const tail = clean.slice(cutIdx)
      const keptHead = safeMaxBuffered > 0
        ? (head.length > safeMaxBuffered ? head.slice(-safeMaxBuffered) : head)
        : []
      if (head.length > keptHead.length) {
        entry.bufferTruncated = true
      }
      for (const msg of keptHead) {
        const raw = unwrapRawMessage(msg)
        if (raw) entry.olderBuffer.push(raw)
      }
      return {
        tail,
        stashedCount: entry.olderBuffer.length,
        hasMore: entry.olderBuffer.length > 0 || entry.diskHasMore,
        truncated: entry.diskTruncated || entry.bufferTruncated,
      }
    }

    return {
      tail: clean.slice(),
      stashedCount: 0,
      hasMore: entry.diskHasMore,
      truncated: entry.diskTruncated,
    }
  }

  /**
   * 将运行期裁剪或回底回收的头部真实消息按时间顺序并入 olderBuffer 尾部（按 id 去重）。
   */
  function stashTrimmedHead(chatId, droppedMessages, { isCroppedNotice = null } = {}) {
    const clean = filterRealMessages(droppedMessages, isCroppedNotice)
    if (!clean.length) return 0
    const entry = getOrCreateEntry(chatId)
    if (!entry) return 0

    const seenIds = new Set()
    for (const existing of entry.olderBuffer) {
      if (existing && existing.id !== null && existing.id !== undefined) {
        seenIds.add(existing.id)
      }
    }

    let appended = 0
    for (const item of clean) {
      const raw = unwrapRawMessage(item)
      if (!raw) continue
      if (raw.id !== null && raw.id !== undefined) {
        if (seenIds.has(raw.id)) continue
        seenIds.add(raw.id)
      }
      entry.olderBuffer.push(raw)
      appended += 1
    }

    enforceBufferCap(entry)
    return appended
  }

  /**
   * 将单次磁盘翻页返回的超量头部消息按时间序压入 olderBuffer 头部或尾部（仅当 olderBuffer 为空时常用）。
   */
  function updateDiskState(chatId, { diskHasMore, diskTruncated, diskPageLoaded } = {}) {
    const entry = getOrCreateEntry(chatId)
    if (!entry) return null
    if (typeof diskHasMore === 'boolean') entry.diskHasMore = diskHasMore
    if (typeof diskTruncated === 'boolean') entry.diskTruncated = diskTruncated
    if (diskPageLoaded !== undefined && diskPageLoaded !== null) {
      entry.diskPageLoaded = Math.max(0, Math.floor(Number(diskPageLoaded) || 0))
    }
    return getState(chatId)
  }

  /**
   * 从 olderBuffer 尾部取出最多 pageSize 条紧邻当前列表头部的早期消息（时间序：旧 → 新）。
   */
  function popOlderPage(chatId, pageSize = safeBaseLimit) {
    const key = keyOf(chatId)
    if (!key) return []
    const entry = entries.get(key)
    if (!entry) return []
    touchEntry(key, entry)
    if (!entry.olderBuffer.length) return []
    const size = Math.max(1, Math.floor(Number(pageSize) || safeBaseLimit))
    const start = Math.max(0, entry.olderBuffer.length - size)
    return entry.olderBuffer.splice(start)
  }

  /**
   * 将展开态消息回收到最近 baseLimit 条，超出头部移回 olderBuffer 尾部并恢复顶部提示条。
   */
  function compactToBase(chatId, currentMessages, {
    isCroppedNotice = null,
    buildNotice = null,
    isProtected = null,
    isContiguousWorkbenchStep = null,
    maxWorkbenchSpan: spanOverride = undefined,
  } = {}) {
    const list = Array.isArray(currentMessages) ? currentMessages : []
    const effective = filterRealMessages(list, isCroppedNotice)
    const cutIdx = resolveCutIndex(effective, {
      isContiguousWorkbenchStep,
      maxWorkbenchSpan: spanOverride,
    })
    if (cutIdx <= 0) {
      return {
        compacted: false,
        messages: list,
        movedCount: 0,
        hasMore: hasMore(chatId),
        truncated: isTruncated(chatId),
      }
    }

    const headCandidate = effective.slice(0, cutIdx)
    const keptTail = effective.slice(cutIdx)
    const headToStash = []
    const preservedProtected = []
    for (const msg of headCandidate) {
      if (typeof isProtected === 'function' && isProtected(msg)) {
        preservedProtected.push(msg)
      } else {
        headToStash.push(msg)
      }
    }

    if (!headToStash.length) {
      return {
        compacted: false,
        messages: list,
        movedCount: 0,
        hasMore: hasMore(chatId),
        truncated: isTruncated(chatId),
      }
    }

    stashTrimmedHead(chatId, headToStash, { isCroppedNotice })
    const more = hasMore(chatId)
    const truncated = isTruncated(chatId)
    const notice = (more || truncated) && typeof buildNotice === 'function'
      ? buildNotice({ hasMore: more, truncated })
      : null
    const nextMessages = [
      ...(notice ? [notice] : []),
      ...preservedProtected,
      ...keptTail,
    ]
    return {
      compacted: true,
      messages: nextMessages,
      movedCount: headToStash.length,
      hasMore: more,
      truncated,
    }
  }

  function hasEntry(chatId) {
    const key = keyOf(chatId)
    return Boolean(key && entries.has(key))
  }

  function hasMore(chatId) {
    const key = keyOf(chatId)
    if (!key) return false
    const entry = entries.get(key)
    return Boolean(entry && (entry.olderBuffer.length > 0 || entry.diskHasMore))
  }

  function isTruncated(chatId) {
    const key = keyOf(chatId)
    if (!key) return false
    const entry = entries.get(key)
    return Boolean(entry && (entry.diskTruncated || entry.bufferTruncated))
  }

  function getState(chatId) {
    const key = keyOf(chatId)
    if (!key) return null
    const entry = entries.get(key)
    if (!entry) return null
    return {
      bufferedCount: entry.olderBuffer.length,
      diskHasMore: entry.diskHasMore,
      diskTruncated: entry.diskTruncated,
      bufferTruncated: entry.bufferTruncated,
      diskPageLoaded: entry.diskPageLoaded,
      hasMore: entry.olderBuffer.length > 0 || entry.diskHasMore,
      truncated: entry.diskTruncated || entry.bufferTruncated,
    }
  }

  function clear(chatId) {
    const key = keyOf(chatId)
    if (!key) return false
    return entries.delete(key)
  }

  function clearAll() {
    entries.clear()
  }

  function size() {
    return entries.size
  }

  return {
    baseLimit: safeBaseLimit,
    expandedLimit: safeExpandedLimit,
    maxSessions: safeMaxSessions,
    maxBufferedPerSession: safeMaxBuffered,
    maxWorkbenchSpan: safeMaxWorkbenchSpan,
    resolveCutIndex,
    stashInitialTail,
    stashTrimmedHead,
    updateDiskState,
    popOlderPage,
    compactToBase,
    hasEntry,
    hasMore,
    isTruncated,
    getState,
    clear,
    clearAll,
    size,
  }
}
