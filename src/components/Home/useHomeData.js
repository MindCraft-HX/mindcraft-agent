import { i18n } from '@/i18n'
import { ref, watch, onMounted, onUnmounted, onActivated } from 'vue'
import {
  migratePreviewHistoryPayload,
  migratePreviewTabsPayload,
} from '@/workbench/preview/browserPreviewPersistence.mjs'

const STATS_REFRESH_THROTTLE_MS = 2000
const LIST_REFRESH_THROTTLE_MS = 800

// ---- 内置浏览器卡片（首页第四板块）----
// settings KV 键与 useBrowserPreviewController 同源；读取侧复用契约层的
// migrate*（legacy v0 迁移 + URL 策略校验），不自行解析持久化结构。
const PREVIEW_TABS_STORE_KEY = 'openPreviewTabs'
const PREVIEW_HISTORY_STORE_KEY = 'previewHistory'
const PREVIEW_HISTORY_ENABLED_STORE_KEY = 'previewHistoryEnabled'
/** 设置页「记录浏览历史」开关变化 / 清空历史后，已挂载模块经此事件即时刷新 */
const PREVIEW_HISTORY_CHANGED_EVENT = 'mindcraft-preview-history-changed'
/** 首页浏览器卡片展示的最近条目上限 */
const RECENT_BROWSER_ITEMS_LIMIT = 4
/** 无标题时的展示文本上限（完整地址保留在悬停 title） */
const BROWSER_DISPLAY_URL_MAX = 72

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '::1'])
/** 常见二级公共后缀：末两段不足以标识站点，需保留三段（如 example.co.uk） */
const TWO_LEVEL_PUBLIC_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'ac.cn', 'edu.cn',
  'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp', 'ne.jp', 'or.jp', 'co.kr',
  'com.br', 'com.tw', 'org.tw', 'com.hk', 'org.hk', 'com.sg', 'com.mx', 'co.in',
])

/** URL → 短域名徽章：localhost / 127.0.0.1 → LOCAL，其余取精简 hostname（github.com）。 */
export function browserHostLabel(url) {
  let hostname = ''
  try {
    hostname = new URL(String(url)).hostname.toLowerCase()
  } catch (_) {
    return 'WEB'
  }
  if (!hostname) return 'WEB'
  if (LOCAL_HOSTNAMES.has(hostname) || hostname.endsWith('.localhost')) return 'LOCAL'
  const labels = hostname.split('.')
  const isIpAddress = hostname.includes(':') || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)
  if (isIpAddress || labels.length <= 2) return hostname
  const lastTwo = labels.slice(-2).join('.')
  return TWO_LEVEL_PUBLIC_SUFFIXES.has(lastTwo) ? labels.slice(-3).join('.') : lastTwo
}

/** 无标题时的展示文本：去掉协议头的精简 URL（超长截断，完整地址见 title）。 */
export function browserDisplayUrl(url) {
  const compact = String(url || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '')
  return compact.length > BROWSER_DISPLAY_URL_MAX ? `${compact.slice(0, BROWSER_DISPLAY_URL_MAX)}…` : compact
}

/**
 * 页签会话 + 浏览历史 → 首页浏览器卡片的最近条目（纯函数）。
 * - 先纳入当前打开的页签（isOpenTab=true），再按 URL 去重并入历史（最新在前）
 * - historyEnabled === false 时只展示打开中的页签
 * - 输入必须来自 migratePreviewTabsPayload / migratePreviewHistoryPayload 的产物
 *   （已经过 URL 策略校验与字段白名单清洗）
 * @returns {Array<{url:string,title:string,displayTitle:string,hostLabel:string,isLocal:boolean,isOpenTab:boolean,visitedAt:number,statusText:string}>}
 */
export function mergeRecentBrowserItems({
  tabsPayload,
  historyPayload,
  historyEnabled = true,
  limit = RECENT_BROWSER_ITEMS_LIMIT,
} = {}) {
  const cap = Number.isInteger(limit) && limit > 0 ? limit : RECENT_BROWSER_ITEMS_LIMIT
  const items = []
  const seenUrls = new Set()
  const append = (entry, isOpenTab) => {
    if (!entry || typeof entry.url !== 'string' || !entry.url || seenUrls.has(entry.url)) return
    seenUrls.add(entry.url)
    const title = typeof entry.title === 'string' ? entry.title : ''
    const visitedAt = Number.isFinite(Number(entry.visitedAt)) && Number(entry.visitedAt) > 0
      ? Number(entry.visitedAt)
      : 0
    const hostLabel = browserHostLabel(entry.url)
    items.push({
      url: entry.url,
      title,
      displayTitle: title || browserDisplayUrl(entry.url),
      hostLabel,
      isLocal: hostLabel === 'LOCAL',
      isOpenTab,
      visitedAt,
      // 隐私红线：URL / 标题只进 UI，绝不落日志
      statusText: !isOpenTab && visitedAt ? formatTime(new Date(visitedAt).toISOString()) : '',
    })
  }
  for (const tab of Array.isArray(tabsPayload?.tabs) ? tabsPayload.tabs : []) append(tab, true)
  if (historyEnabled !== false) {
    for (const entry of Array.isArray(historyPayload?.entries) ? historyPayload.entries : []) append(entry, false)
  }
  return items.slice(0, cap)
}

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
  /** 内置浏览器卡片：打开中的页签 + 最近历史（前 4 条） */
  const recentBrowserItems = ref([])
  const browserLoading = ref(true)

  let hasLoadedProject = false
  let hasLoadedDocs = false
  let hasLoadedStats = false
  let hasLoadedTrend = false
  let browserLoadSeq = 0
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

  /**
   * 读取页签会话与浏览历史（settings KV）→ 最近条目。
   * 隐私红线：URL / 标题只进 UI，任何失败路径都静默、不落日志。
   */
  async function loadRecentBrowserItems() {
    const api = window.electronAPI
    if (typeof api?.getSetting !== 'function') {
      recentBrowserItems.value = []
      browserLoading.value = false
      return
    }
    const seq = ++browserLoadSeq
    try {
      const [tabsRaw, historyEnabledRaw, historyRaw] = await Promise.all([
        api.getSetting(PREVIEW_TABS_STORE_KEY).catch(() => null),
        api.getSetting(PREVIEW_HISTORY_ENABLED_STORE_KEY).catch(() => null),
        api.getSetting(PREVIEW_HISTORY_STORE_KEY).catch(() => null),
      ])
      // 竞态守卫：只采纳最后一次发起的读取（focus / 事件 / 激活多路并发）
      if (seq !== browserLoadSeq) return
      recentBrowserItems.value = mergeRecentBrowserItems({
        tabsPayload: migratePreviewTabsPayload(tabsRaw),
        historyPayload: migratePreviewHistoryPayload(historyRaw),
        historyEnabled: historyEnabledRaw !== false,
      })
    } catch (_) {
      // 读取失败保持现有列表
    } finally {
      if (seq === browserLoadSeq) browserLoading.value = false
    }
  }

  function handlePreviewHistoryChanged() {
    void loadRecentBrowserItems()
  }

  async function refresh({ silent = false } = {}) {
    lastListRefreshAt = Date.now()
    await Promise.all([
      loadRecentProject({ silent }),
      loadRecentDocs({ silent }),
      loadRecentBrowserItems(),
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
      window.addEventListener(PREVIEW_HISTORY_CHANGED_EVENT, handlePreviewHistoryChanged)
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
    browserLoadSeq += 1
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', handleWindowFocusOrVisible)
      window.removeEventListener(PREVIEW_HISTORY_CHANGED_EVENT, handlePreviewHistoryChanged)
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleWindowFocusOrVisible)
    }
  })

  return {
    recentProject,
    recentDocs,
    recentBrowserItems,
    browserLoading,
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
