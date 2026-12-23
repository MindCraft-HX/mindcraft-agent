import { i18n } from '@/i18n'
import { ref, watch, onMounted, onUnmounted, onActivated } from 'vue'

const STATS_REFRESH_THROTTLE_MS = 2000
const LIST_REFRESH_THROTTLE_MS = 800

function normalizeRecentDocs(docs) {
  if (!Array.isArray(docs)) return []
  return docs
    .filter(doc => doc && doc.filePath)
    .map((doc) => {
      const filePath = String(doc.filePath || '')
      const name = doc.name || filePath.split(/[\\/]/).pop() || ''
      return {
        ...doc,
        name,
        ext: doc.ext || name.split('.').pop() || '',
      }
    })
}

export function useHomeData() {
  const recentProject = ref({ hasRecent: false })
  const recentDocs = ref([])
  const trendData = ref([])
  const trendDays = ref(7)
  const projectLoading = ref(true)
  const docsLoading = ref(true)
  const statsLoading = ref(true)
  const trendLoading = ref(false)
  const summaryStats = ref({
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
  })

  let hasLoadedProject = false
  let hasLoadedDocs = false
  let hasLoadedStats = false
  let hasLoadedTrend = false
  let lastListRefreshAt = 0
  let lastStatsRefreshAt = 0
  let statsRefreshInFlight = null

  function toSafeNumber(value) {
    const n = Number(value)
    return Number.isFinite(n) && n > 0 ? n : 0
  }

  async function loadRecentDocs({ silent = false } = {}) {
    if (!silent || !hasLoadedDocs) docsLoading.value = true
    try {
      const docs = await window.electronAPI?.getSetting?.('recentDocs')
      if (Array.isArray(docs) && docs.length) {
        recentDocs.value = normalizeRecentDocs(docs)
        hasLoadedDocs = true
        docsLoading.value = false
        return
      }
    } catch (_) {}

    try {
      const legacyDocs = JSON.parse(localStorage.getItem('mindcraft_agent_recent_docs') || '[]')
      const normalized = normalizeRecentDocs(legacyDocs)
      recentDocs.value = normalized
      if (normalized.length) {
        await window.electronAPI?.setSetting?.('recentDocs', normalized.slice(0, 5))
      }
    } catch (_) {
      recentDocs.value = []
    }
    hasLoadedDocs = true
    docsLoading.value = false
  }

  async function loadRecentProject({ silent = false } = {}) {
    if (!silent || !hasLoadedProject) projectLoading.value = true
    const api = window.electronAPI
    if (!api) {
      hasLoadedProject = true
      projectLoading.value = false
      return
    }
    try {
      const project = await api.loadRecentProject().catch(() => ({ hasRecent: false }))
      if (project) recentProject.value = project
    } catch (_) {}
    hasLoadedProject = true
    projectLoading.value = false
  }

  async function refresh({ silent = false } = {}) {
    lastListRefreshAt = Date.now()
    await Promise.all([
      loadRecentProject({ silent }),
      loadRecentDocs({ silent }),
    ])
  }

  async function loadTodaySummary({ silent = false } = {}) {
    if (!silent || !hasLoadedStats) statsLoading.value = true
    const api = window.electronAPI
    if (!api) {
      hasLoadedStats = true
      statsLoading.value = false
      return
    }

    try {
      const data = await api.loadTodayStats?.().catch(() => null)
      const combined = data?.combined || {}
      summaryStats.value = {
        inputTokens: toSafeNumber(combined.inputTokens),
        outputTokens: toSafeNumber(combined.outputTokens),
        cacheReadTokens: toSafeNumber(combined.cacheReadTokens),
      }
    } catch (_) {
      if (!hasLoadedStats) {
        summaryStats.value = {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
        }
      }
    }

    hasLoadedStats = true
    statsLoading.value = false
  }

  async function loadTrend({ silent = false } = {}) {
    if (!silent || !hasLoadedTrend) trendLoading.value = true
    const api = window.electronAPI
    if (!api) {
      hasLoadedTrend = true
      trendLoading.value = false
      return
    }

    try {
      const data = await api.loadTokenTrend(trendDays.value).catch(() => [])
      if (Array.isArray(data)) trendData.value = data
    } catch (_) {}

    hasLoadedTrend = true
    trendLoading.value = false
  }

  async function refreshStats({ silent = false, force = false } = {}) {
    const now = Date.now()
    if (!force && now - lastStatsRefreshAt < STATS_REFRESH_THROTTLE_MS) {
      return statsRefreshInFlight
    }
    if (statsRefreshInFlight) return statsRefreshInFlight
    lastStatsRefreshAt = now
    statsRefreshInFlight = (async () => {
      try {
        await loadTodaySummary({ silent })
        await loadTrend({ silent })
      } finally {
        statsRefreshInFlight = null
      }
    })()
    return statsRefreshInFlight
  }

  async function refreshAll({ silent = false, forceStats = false } = {}) {
    const now = Date.now()
    const shouldRefreshLists = !silent || (now - lastListRefreshAt >= LIST_REFRESH_THROTTLE_MS)
    await Promise.all([
      shouldRefreshLists ? refresh({ silent }) : Promise.resolve(),
      refreshStats({ silent, force: forceStats }),
    ])
  }

  function handleWindowFocusOrVisible() {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    void refreshAll({ silent: true })
  }

  watch(trendDays, () => {
    void loadTrend({ silent: false })
  })

  onMounted(() => {
    void refresh({ silent: false })
    requestAnimationFrame(() => {
      setTimeout(() => {
        void refreshStats({ silent: false, force: true })
      }, 0)
    })
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleWindowFocusOrVisible)
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleWindowFocusOrVisible)
    }
  })

  onActivated(() => {
    if (hasLoadedProject || hasLoadedDocs) {
      void refreshAll({ silent: true })
    }
  })

  onUnmounted(() => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', handleWindowFocusOrVisible)
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleWindowFocusOrVisible)
    }
  })

  return {
    recentProject,
    recentDocs,
    summaryStats,
    trendData,
    trendDays,
    setTrendDays: (days) => { trendDays.value = days },
    projectLoading,
    docsLoading,
    statsLoading,
    trendLoading,
    refresh,
    refreshStats,
    refreshAll,
  }
}

export function formatNumber(n) {
  if (n == null || n === 0) return '0'
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'
  return n.toLocaleString()
}

export function formatCost(n) {
  if (n == null || n === 0) return '$0'
  if (n >= 0.01) return '$' + n.toFixed(2)
  return '$' + n.toFixed(4)
}

export function formatTime(isoStr) {
  if (!isoStr) return ''
  const d = new Date(isoStr)
  const now = new Date()
  const diffMs = now - d
  const diffMin = Math.floor(diffMs / 60000)

  if (diffMin < 1) return i18n.global.t('time.justNow')
  if (diffMin < 60) return i18n.global.t('time.minAgo', { n: diffMin })
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return i18n.global.t('time.hourAgo', { n: diffHr })
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay === 1) return i18n.global.t('time.yesterday')
  if (diffDay < 7) return i18n.global.t('time.dayAgo', { n: diffDay })

  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${month}-${day}`
}
