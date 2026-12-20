/**
 * useBrowserPreviewController（计划 5.3）——BrowserPreviewChrome 的控制面
 * 接线：多标签状态模型 + 可见性因子/边界提交（单调 visibilityRevision +
 * viewEpoch）+ VIEW_STATE 单播订阅 + open/navigate/back/forward/reload/
 * stop/devtools/close/焦点动作。
 *
 * 红线（计划 §8 浏览器专属）：
 * - 只调 window.electronAPI 的 preview* 控制面，主 renderer 永不接触预览
 *   view 的 DOM/字节/console（无数据面通道）。
 * - 可见性因子只经 computePreviewVisibilityFactors 计算，不自行翻转。
 * - viewEpoch 只来自 main 的 openTab/STATE 投影；view 崩溃（VIEW_ERROR）
 *   后该 tab 立即回收，active 回退到剩余最右 tab。
 * - 红线③（2026-10-14 修订）：本地持久化仅限页签会话（openPreviewTabs）与
 *   用户开启「记录浏览历史」（默认开、可关可清，设置键 previewHistoryEnabled）
 *   时的最近历史（previewHistory，上限 200）；地址栏输入永不持久化；URL/
 *   标题绝不落日志。持久化经 settings KV（app-settings.json），契约见
 *   browserPreviewPersistence.mjs。
 * - 页签会话恢复为懒加载：恢复占位 tab（restore-N，无原生 view）仅显示
 *   标题/URL，激活时才经 previewOpen 升级为真实 tab；restore-N id 永不
 *   发往 main。
 */
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { isAllowedPreviewUrl, normalizePreviewUrl } from '../previewUrlPolicy.mjs'
import {
  computePreviewVisibilityFactors,
  createPreviewRequestIdFactory,
  createRestoredTab,
  interpretControlResult,
  interpretOpenResult,
  isRestoredPreviewTab,
  pickFallbackActiveTab,
  PREVIEW_LIMITS,
  previewErrorKey,
  projectHistoryForList,
  projectPreviewTabs,
  replaceTabInRecord,
} from './browserPreviewModel.mjs'
import {
  appendPreviewHistoryEntry,
  deletePreviewHistoryEntries,
  migratePreviewHistoryPayload,
  migratePreviewTabsPayload,
  serializePreviewHistory,
  serializePreviewTabs,
  updateTopPreviewHistoryTitle,
} from './browserPreviewPersistence.mjs'

/** settings KV 键（app-settings.json misc 段）。 */
const PREVIEW_TABS_STORE_KEY = 'openPreviewTabs'
const PREVIEW_HISTORY_STORE_KEY = 'previewHistory'
const PREVIEW_HISTORY_ENABLED_STORE_KEY = 'previewHistoryEnabled'
/** 设置页开关变化 → 已挂载模块即时刷新（设置弹窗遮罩下无可见性变化，必须事件） */
const PREVIEW_HISTORY_CHANGED_EVENT = 'mindcraft-preview-history-changed'

export function useBrowserPreviewController({ surfaceState, viewportRef, api = window.electronAPI, persistDelayMs = 300 } = {}) {
  // ---- 状态（运行态只驻留 ref；页签会话/历史经契约层持久化，见红线③修订） ----
  /** { [tabId]: main 投影的 state }；不可变更新（整包替换）保持 computed 响应 */
  const tabsRecord = shallowRef({})
  /** active tab 事实源在 renderer（main 只维护 reveal 用的 lastActiveTabId） */
  const activeTabId = ref(null)
  const addressInput = ref('')
  const editingAddress = ref(false)
  const pendingNewTab = ref(false)
  const statusMessage = ref('')
  const devToolsOpen = ref(false)
  const visibilityRevision = ref(0)

  // ---- 浏览历史 + 会话恢复状态（红线③修订：settings KV 本地持久化） ----
  /** 最近历史（最新在前，上限见 PREVIEW_HISTORY_LIMITS）；投影给空白页列表 */
  const historyEntries = shallowRef([])
  /** 「记录浏览历史」开关（设置页可关；缺省 = 开启） */
  const historyEnabled = ref(true)
  /** 会话恢复进行中：抑制防抖写入（doc-tabs 的 skip-while-restoring 同款） */
  let restoringTabs = false
  /** 懒加载在途的恢复占位 tab（双击守卫：一次激活只发一次 previewOpen） */
  const loadingRestoredTabs = new Set()
  let restoreTabSeq = 0
  let tabsPersistTimer = 0
  let historyPersistTimer = 0

  const nextRequestId = createPreviewRequestIdFactory()
  let disposed = false
  let rafHandle = 0
  /** 空白伪 tab 序号（验收反馈 #5）：纯 renderer 本地占位，无 main 原生 view。 */
  let blankTabSeq = 0
  function createBlankTab() {
    blankTabSeq += 1
    return {
      tabId: `blank-${blankTabSeq}`,
      viewEpoch: null,
      url: '',
      title: '',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      error: null,
      blank: true,
    }
  }

  // ---- 变更通知（adapter 快照投影用；Vue 响应式以外的最小事件面） ----
  const changeListeners = new Set()
  function notifyChange() {
    scheduleTabsPersist()
    for (const listener of changeListeners) listener()
  }
  function subscribeChange(listener) {
    if (typeof listener !== 'function') return () => {}
    changeListeners.add(listener)
    return () => changeListeners.delete(listener)
  }

  const activeTab = computed(() => {
    const id = activeTabId.value
    return id ? tabsRecord.value[id] || null : null
  })
  const previewTabs = computed(() => projectPreviewTabs(tabsRecord.value))
  const tabCount = computed(() => Object.keys(tabsRecord.value).length)
  /** 空白页浏览历史列表投影（最新在前，默认 12 条） */
  const historyList = computed(() => projectHistoryForList(historyEntries.value))

  function readSurfaceState() {
    const raw = typeof surfaceState === 'function'
      ? surfaceState()
      : (surfaceState?.value ?? surfaceState)
    return raw && typeof raw === 'object' ? raw : {}
  }
  function surfaceVisible() {
    return readSurfaceState().visible !== false
  }
  function documentVisible() {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden'
  }

  function nextRevision() {
    visibilityRevision.value += 1
    return visibilityRevision.value
  }

  // ---- 提交 ----
  function visibilityFactorsFor(tabId) {
    return computePreviewVisibilityFactors({
      surfaceVisible: surfaceVisible(),
      documentVisible: documentVisible(),
      tabActive: tabId === activeTabId.value,
    })
  }

  function submitVisibilityForAllTabs() {
    if (typeof api?.previewSetVisibility !== 'function') return
    for (const tab of projectPreviewTabs(tabsRecord.value)) {
      // 空白伪 tab 无原生 view：跳过，避免 viewEpoch=0 的无效控制面提交
      if (!tab.viewEpoch) continue
      api.previewSetVisibility({
        tabId: tab.tabId,
        viewEpoch: tab.viewEpoch,
        visibilityRevision: nextRevision(),
        factors: visibilityFactorsFor(tab.tabId),
      })
    }
  }

  function submitBounds() {
    const active = activeTab.value
    // 空白伪 tab 无原生 view：不提交 bounds（viewEpoch 缺失）
    if (!active || !active.viewEpoch || typeof api?.previewSetBounds !== 'function') return
    const el = viewportRef?.value
    if (!el || typeof el.getBoundingClientRect !== 'function') return
    const rect = el.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) return
    api.previewSetBounds({
      tabId: active.tabId,
      viewEpoch: active.viewEpoch,
      visibilityRevision: nextRevision(),
      bounds: {
        x: Math.max(0, Math.round(rect.x)),
        y: Math.max(0, Math.round(rect.y)),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    })
  }

  function scheduleBounds() {
    if (rafHandle) return
    rafHandle = requestAnimationFrame(() => {
      rafHandle = 0
      submitBounds()
    })
  }

  function focusActiveTab() {
    const active = activeTab.value
    // 空白伪 tab 无原生 view：跳过焦点控制面
    if (!active || !active.viewEpoch || typeof api?.previewFocus !== 'function') return
    api.previewFocus({ tabId: active.tabId, viewEpoch: active.viewEpoch })
  }

  // ---- 订阅与同步 ----
  function applyState(state) {
    if (!state || !state.tabId) return
    const previous = tabsRecord.value[state.tabId]
    const next = { ...(previous || {}), ...state }
    tabsRecord.value = { ...tabsRecord.value, [state.tabId]: next }
    // 历史记录钩子（红线③修订）：url 变 = 新导航（地址栏/页内跳转/重定向，
    // 相邻同 URL 去重在契约层吸收 openUrl+STATE 双发）；仅 title 变 = 补齐
    // 栈顶条目标题（page-title-updated 晚到，只改栈顶防后台 tab 污染旧条目）
    if (previous) {
      if (state.url && state.url !== previous.url) {
        recordHistory(String(next.url || ''), String(next.title || ''))
      } else if (state.title && state.title !== previous.title) {
        enrichHistoryTitle(String(next.url || ''), String(state.title))
      }
    }
    if (state.tabId === activeTabId.value && !editingAddress.value) {
      addressInput.value = String(next.url || '')
    }
    if (activeTabId.value && !tabsRecord.value[activeTabId.value]) {
      // main 已回收 active（罕见：崩溃在 STATE 前），回退最右 tab
      const fallback = pickFallbackActiveTab(tabsRecord.value)
      if (fallback) {
        activeTabId.value = fallback
        addressInput.value = String(tabsRecord.value[fallback].url || '')
      }
    }
    notifyChange()
  }

  const unsubscribeViewState = typeof api?.onPreviewViewState === 'function'
    ? api.onPreviewViewState(payload => applyState(payload?.state))
    : null

  const unsubscribeViewError = typeof api?.onPreviewViewError === 'function'
    ? api.onPreviewViewError(payload => {
      const tabId = payload?.tabId
      if (!tabId) return
      const remaining = { ...tabsRecord.value }
      delete remaining[tabId]
      if (activeTabId.value === tabId) {
        const fallback = pickFallbackActiveTab(remaining)
        if (fallback) {
          activeTabId.value = fallback
          addressInput.value = String(remaining[fallback].url || '')
        } else {
          // 崩溃回收后无剩余：回到空白起始（一个"新标签页"伪 tab）
          const blank = createBlankTab()
          remaining[blank.tabId] = blank
          activeTabId.value = blank.tabId
          addressInput.value = ''
          pendingNewTab.value = false
        }
      }
      tabsRecord.value = remaining
      statusMessage.value = String(payload?.error?.reason || payload?.error?.code || 'view-crashed')
      notifyChange()
    })
    : null

  /**
   * renderer 重载/模块重挂时与 main 现状对齐（main 的 viewManager 存活）。
   * 返回拉取到的 state（供挂载流程判断是否需要会话恢复）；IPC 缺失/失败
   * 返回 null。
   */
  async function syncStateFromMain() {
    if (typeof api?.previewGetState !== 'function') return null
    try {
      const state = await api.previewGetState()
      if (!state || !Array.isArray(state.tabs)) return null
      const record = {}
      for (const tab of state.tabs) record[tab.tabId] = tab
      // B6 review C6：merge 而非整体替换——syncStateFromMain 与 in-flight
      // openUrl（renderer 已种本地 tab、main 快照尚未包含）竞态时，保留
      // renderer 已有而快照缺失的 tab，避免过期快照覆盖新开 tab。
      tabsRecord.value = { ...tabsRecord.value, ...record }
      if (!activeTabId.value && state.activeTabId && record[state.activeTabId]) {
        activeTabId.value = state.activeTabId
        addressInput.value = String(record[state.activeTabId].url || '')
      }
      notifyChange()
      return state
    } catch {
      // IPC 失败静默——空白起始态即可用
      return null
    }
  }

  // ---- 动作 ----
  function setActiveTab(tabId) {
    activeTabId.value = tabId
    pendingNewTab.value = false
    editingAddress.value = false
    const tab = tabsRecord.value[tabId]
    if (tab) addressInput.value = String(tab.url || '')
    submitVisibilityForAllTabs()
    scheduleBounds()
    focusActiveTab()
    notifyChange()
    // 懒加载（产品决策）：会话恢复占位 tab 首次激活时才真正加载
    if (isRestoredPreviewTab(tabsRecord.value[tabId])) void loadRestoredTab(tabId)
  }

  /** 打开/聚焦 URL（P2/P5：地址栏与 adapter 共用；非法输入不触达 main）。 */
  async function openUrl(raw) {
    const url = normalizePreviewUrl(raw)
    if (!url) {
      statusMessage.value = previewErrorKey('url-rejected')
      return { ok: false, code: 'url-rejected' }
    }
    if (typeof api?.previewOpen !== 'function') return { ok: false, code: 'bridge-missing' }
    const result = await api.previewOpen({ requestId: nextRequestId('open'), url })
    const verdict = interpretOpenResult(result)
    if (!verdict.ok) {
      statusMessage.value = previewErrorKey(verdict.code)
      return verdict
    }
    recordHistory(url, '')
    // 空白伪 tab 升级（验收反馈 #5）：active 是本地空白占位时，移除占位、
    // 让真实 tab 顶替它——不残留"新标签页"空 tab。无空白则种本地记录
    //（strip 立即可见），真实 url/title/loading 由 STATE 收敛。
    // 会话恢复占位 tab（restored）同走"顶替"，但经 replaceTabInRecord
    // 保持 strip 原位（恢复序不丢）；revealed 去重（同 URL 已开）时丢弃
    // 占位符、聚焦既有 tab（Chrome 式合并，条数减一）。
    const activeId = activeTabId.value
    const activeEntry = activeId ? tabsRecord.value[activeId] : null
    let nextRecord = tabsRecord.value
    if (activeId && activeEntry?.blank) {
      const { [activeId]: _dropped, ...rest } = nextRecord
      nextRecord = rest
    }
    const existing = nextRecord[verdict.tabId]
    const seeded = existing || {
      tabId: verdict.tabId,
      viewEpoch: verdict.viewEpoch,
      url,
      title: '',
      loading: true,
      canGoBack: false,
      canGoForward: false,
      error: null,
    }
    tabsRecord.value = activeId && isRestoredPreviewTab(activeEntry)
      ? replaceTabInRecord(nextRecord, activeId, seeded)
      : { ...nextRecord, [verdict.tabId]: seeded }
    statusMessage.value = ''
    setActiveTab(verdict.tabId)
    return verdict
  }

  /** 地址栏提交：有 active tab → navigate；无 tab / pendingNewTab → open。 */
  async function submitAddress() {
    editingAddress.value = false
    const raw = addressInput.value
    const normalized = normalizePreviewUrl(raw)
    if (!normalized) {
      statusMessage.value = previewErrorKey('url-rejected')
      return { ok: false, code: 'url-rejected' }
    }
    // 空白伪 tab（含 pendingNewTab 兼容）/ 会话恢复占位 tab / 无 active →
    // open（占位由 openUrl 原位升级；restore-N id 永不进 previewNavigate）
    if (pendingNewTab.value || !activeTab.value || activeTab.value.blank || isRestoredPreviewTab(activeTab.value)) return openUrl(raw)
    if (typeof api?.previewNavigate !== 'function') return { ok: false, code: 'bridge-missing' }
    const result = await api.previewNavigate({ tabId: activeTab.value.tabId, url: raw })
    const verdict = interpretControlResult(result)
    if (verdict.ok) {
      addressInput.value = String(result?.url || normalized)
      statusMessage.value = ''
    } else {
      statusMessage.value = previewErrorKey(verdict.code)
    }
    return verdict
  }

  /**
   * 新建 tab（验收反馈 #5）："+" 立即在 strip 落一个可见"新标签页"伪 tab
   *（renderer 本地占位，无原生 view），输入 URL 回车经 openUrl 升级为真实
   * tab（红线①：原生 view 只在真正加载 http(s) 时才建）。已在空白 tab 上
   * 重复点击不叠空白，只回焦地址栏；达 8 上限拒绝并提示（不静默）。
   */
  function newTab() {
    if (activeTab.value?.blank) {
      editingAddress.value = false
      statusMessage.value = ''
      return
    }
    if (Object.keys(tabsRecord.value).length >= PREVIEW_LIMITS.MAX_TABS_PER_WINDOW) {
      statusMessage.value = previewErrorKey('tabs-limit')
      return
    }
    const blank = createBlankTab()
    tabsRecord.value = { ...tabsRecord.value, [blank.tabId]: blank }
    activeTabId.value = blank.tabId
    pendingNewTab.value = false
    editingAddress.value = false
    addressInput.value = ''
    statusMessage.value = ''
    submitVisibilityForAllTabs()
    scheduleBounds()
    notifyChange()
  }

  /** P6 主页按钮：P4 无主页 URL，语义 = 聚焦地址栏准备新输入。 */
  function home() {
    newTab()
  }

  function activateTab(tabId) {
    if (!tabsRecord.value[tabId]) return
    if (tabId === activeTabId.value) {
      focusActiveTab()
      return
    }
    setActiveTab(tabId)
  }

  async function closeTab(tabId) {
    const tab = tabsRecord.value[tabId]
    // 空白伪 tab 无 main 对应 view：不触达 previewCloseTab（避免 tab-absent 噪声）
    if (tab?.viewEpoch && typeof api?.previewCloseTab === 'function') {
      await api.previewCloseTab({ tabId })
    }
    const remaining = { ...tabsRecord.value }
    delete remaining[tabId]
    if (activeTabId.value === tabId) {
      const fallback = pickFallbackActiveTab(remaining)
      if (fallback) {
        activeTabId.value = fallback
        addressInput.value = String(remaining[fallback].url || '')
        submitVisibilityForAllTabs()
        scheduleBounds()
      } else {
        // 全部关完：回到空白起始——落一个"新标签页"伪 tab（strip 不空）
        const blank = createBlankTab()
        remaining[blank.tabId] = blank
        activeTabId.value = blank.tabId
        addressInput.value = ''
        pendingNewTab.value = false
      }
    }
    tabsRecord.value = remaining
    notifyChange()
  }

  async function controlOnActive(method, payload = {}) {
    const active = activeTab.value
    if (!active) return { ok: false, code: 'no-active-tab' }
    // 会话恢复占位 tab：任何控制面动作（刷新/后退/停止/DevTools）语义 =
    // 激活并加载（restore-N id 不得发往 main 控制面）
    if (isRestoredPreviewTab(active)) {
      void loadRestoredTab(active.tabId)
      return { ok: false, code: 'restored-pending' }
    }
    if (typeof api?.[method] !== 'function') return { ok: false, code: 'bridge-missing' }
    const result = await api[method]({ tabId: active.tabId, ...payload })
    const verdict = interpretControlResult(result)
    if (verdict.ok && method === 'previewDevTools') {
      devToolsOpen.value = result.status === 'opened'
    }
    return verdict
  }

  const goBack = () => controlOnActive('previewBack')
  const goForward = () => controlOnActive('previewForward')
  const reload = () => controlOnActive('previewReload')
  const stop = () => controlOnActive('previewStop')
  const toggleDevTools = () => controlOnActive('previewDevTools', { open: devToolsOpen.value ? false : true })

  /** 系统浏览器打开（红线④：一律注入 shell.openExternal，不在 APP 内开子窗口）。 */
  function openInSystemBrowser() {
    const active = activeTab.value
    if (!active?.url) return
    api?.openExternalWindow?.(active.url)
  }

  /** 复制当前链接（运行态剪贴板，不落日志）。 */
  function copyLink() {
    const active = activeTab.value
    if (!active?.url) return Promise.resolve(false)
    if (typeof navigator?.clipboard?.writeText !== 'function') return Promise.resolve(false)
    return navigator.clipboard.writeText(active.url).then(() => true, () => false)
  }

  /**
   * 空白起始页（adapter.activate 无 URL 时）：确保 strip 有一个可立即输入的
   * "新标签页"伪 tab（已在空白 tab 则复用，不叠）。地址栏焦点由宿主负责。
   */
  function focusBlankStart() {
    statusMessage.value = ''
    if (!activeTab.value?.blank) newTab()
  }

  function setEditingAddress(value) {
    editingAddress.value = Boolean(value)
  }

  // ---- 页签会话持久化（红线③修订：settings KV，仿 openDocTabs） ----
  /** 当前 strip → 持久化 payload（只含有 URL 的 tab；active 指向空白/缺失 → 最右） */
  function serializeCurrentTabs() {
    const urlTabs = projectPreviewTabs(tabsRecord.value).filter(tab => tab.url)
    let activeIndex = urlTabs.length - 1
    if (activeTabId.value && tabsRecord.value[activeTabId.value]?.url) {
      const index = urlTabs.findIndex(tab => tab.tabId === activeTabId.value)
      if (index >= 0) activeIndex = index
    }
    return serializePreviewTabs({ tabs: urlTabs, activeIndex })
  }

  function scheduleTabsPersist() {
    if (restoringTabs || typeof api?.setSetting !== 'function') return
    if (tabsPersistTimer) clearTimeout(tabsPersistTimer)
    tabsPersistTimer = setTimeout(() => {
      tabsPersistTimer = 0
      if (disposed) return
      try { api.setSetting(PREVIEW_TABS_STORE_KEY, serializeCurrentTabs()) } catch { /* 静默 */ }
    }, persistDelayMs)
  }

  function flushTabsPersist() {
    if (tabsPersistTimer) {
      clearTimeout(tabsPersistTimer)
      tabsPersistTimer = 0
    }
    if (typeof api?.setSetting !== 'function') return
    try { api.setSetting(PREVIEW_TABS_STORE_KEY, serializeCurrentTabs()) } catch { /* 静默 */ }
  }

  /**
   * 会话恢复（挂载时 main 无 tab = 新装启动才走）：持久化 payload →
   * restore-N 占位 tab 序列（懒加载），激活页签立即加载；恢复期间
   * restoringTabs 抑制防抖写入，finally 归一化终笔（doc-tabs 同款）。
   * 与 intent/adapter.activate 竞态：二次守卫——已有真实/占位 tab 则让位。
   */
  async function maybeRestoreTabs() {
    if (restoringTabs) return
    if (typeof api?.getSetting !== 'function') return
    if (Object.keys(tabsRecord.value).length > 0) return
    restoringTabs = true
    let restored = false
    try {
      let payload = null
      try { payload = migratePreviewTabsPayload(await api.getSetting(PREVIEW_TABS_STORE_KEY)) } catch { payload = null }
      if (Object.keys(tabsRecord.value).length > 0) return
      if (!payload || !Array.isArray(payload.tabs) || payload.tabs.length === 0) return
      restored = true
      const record = {}
      for (const tab of payload.tabs) {
        restoreTabSeq += 1
        const restored = createRestoredTab({ tabId: `restore-${restoreTabSeq}`, url: tab.url, title: tab.title })
        record[restored.tabId] = restored
      }
      const ids = Object.keys(record)
      const rawIndex = Number.isInteger(payload.activeIndex) ? payload.activeIndex : ids.length - 1
      const activeIndex = Math.min(Math.max(rawIndex, 0), ids.length - 1)
      tabsRecord.value = record
      activeTabId.value = ids[activeIndex]
      addressInput.value = String(record[ids[activeIndex]].url || '')
      notifyChange()
      // 恢复的 active 页签立即加载（产品决策：懒加载，激活者例外）
      await loadRestoredTab(activeTabId.value)
    } finally {
      restoringTabs = false
      // 只有真正恢复过才终笔归一化会话；未恢复（无 payload/让位）不覆写存储
      //（防把未来版本的 payload 用空会话冲掉）
      if (restored) scheduleTabsPersist()
    }
  }

  /**
   * 懒加载一个恢复占位 tab：经 openUrl 升级（自带历史记录与 main 的同 URL
   * 去重）。失败（bridge/策略边缘）→ 丢占位符回退最右，或空白起始。
   */
  async function loadRestoredTab(tabId) {
    const tab = tabsRecord.value[tabId]
    if (!isRestoredPreviewTab(tab)) return
    if (loadingRestoredTabs.has(tabId)) return
    loadingRestoredTabs.add(tabId)
    // 占位符乐观标记 loading（strip/工具栏立即反馈）
    tabsRecord.value = { ...tabsRecord.value, [tabId]: { ...tab, loading: true } }
    notifyChange()
    try {
      const verdict = await openUrl(tab.url)
      if (!verdict.ok) {
        const remaining = { ...tabsRecord.value }
        delete remaining[tabId]
        if (activeTabId.value === tabId) {
          const fallback = pickFallbackActiveTab(remaining)
          if (fallback) {
            activeTabId.value = fallback
            addressInput.value = String(remaining[fallback].url || '')
          } else {
            const blank = createBlankTab()
            remaining[blank.tabId] = blank
            activeTabId.value = blank.tabId
            addressInput.value = ''
          }
        }
        tabsRecord.value = remaining
        notifyChange()
      }
    } finally {
      loadingRestoredTabs.delete(tabId)
    }
  }

  // ---- 浏览历史（红线③修订：开关默认开，settings KV，上限 200） ----
  async function loadHistoryState() {
    if (typeof api?.getSetting !== 'function') return
    try {
      const [historyRaw, enabledRaw] = await Promise.all([
        api.getSetting(PREVIEW_HISTORY_STORE_KEY),
        api.getSetting(PREVIEW_HISTORY_ENABLED_STORE_KEY),
      ])
      historyEnabled.value = enabledRaw !== false
      historyEntries.value = migratePreviewHistoryPayload(historyRaw)?.entries || []
    } catch { /* 静默：默认开启 + 空历史 */ }
  }

  function scheduleHistoryPersist() {
    if (typeof api?.setSetting !== 'function') return
    if (historyPersistTimer) clearTimeout(historyPersistTimer)
    historyPersistTimer = setTimeout(() => {
      historyPersistTimer = 0
      if (disposed) return
      try { api.setSetting(PREVIEW_HISTORY_STORE_KEY, serializePreviewHistory({ entries: historyEntries.value })) } catch { /* 静默 */ }
    }, persistDelayMs)
  }

  function persistHistoryNow() {
    if (historyPersistTimer) {
      clearTimeout(historyPersistTimer)
      historyPersistTimer = 0
    }
    if (typeof api?.setSetting !== 'function') return
    try { api.setSetting(PREVIEW_HISTORY_STORE_KEY, serializePreviewHistory({ entries: historyEntries.value })) } catch { /* 静默 */ }
  }

  /** 记录一次导航（openUrl / applyState url 变化两个钩子；相邻同 URL 去重在契约层）。 */
  function recordHistory(url, title) {
    if (!historyEnabled.value) return
    const clean = String(url || '')
    if (!clean || !isAllowedPreviewUrl(clean)) return
    historyEntries.value = appendPreviewHistoryEntry(historyEntries.value, { url: clean, title: String(title || ''), visitedAt: Date.now() })
    scheduleHistoryPersist()
  }

  /** 补齐栈顶条目标题（page-title-updated 晚到；只改栈顶同 URL 条目）。 */
  function enrichHistoryTitle(url, title) {
    if (!historyEnabled.value || !historyEntries.value.length) return
    const updated = updateTopPreviewHistoryTitle(historyEntries.value, String(url || ''), String(title || ''))
    if (updated !== historyEntries.value) {
      historyEntries.value = updated
      scheduleHistoryPersist()
    }
  }

  /** 删除某 URL 的全部历史条目（空白页单条删除；立即落盘）。 */
  function removeHistoryEntry(url) {
    const target = String(url || '')
    if (!target) return
    historyEntries.value = deletePreviewHistoryEntries(historyEntries.value, target)
    persistHistoryNow()
  }

  /** 清空历史（空白页/设置页两个入口；立即落盘）。 */
  function clearHistory() {
    historyEntries.value = []
    persistHistoryNow()
  }

  function onHistorySettingChanged() {
    void loadHistoryState()
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener(PREVIEW_HISTORY_CHANGED_EVENT, onHistorySettingChanged)
  }

  function onBeforeUnloadFlush() {
    flushTabsPersist()
    persistHistoryNow()
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('beforeunload', onBeforeUnloadFlush)
  }

  // ---- watchers / 生命周期 ----
  watch(() => readSurfaceState().visible, visible => {
    if (visible) {
      submitVisibilityForAllTabs()
      scheduleBounds()
    } else {
      submitVisibilityForAllTabs() // moduleVisible=false → 全部隐藏，不销毁
    }
  })

  function onDocumentVisibility() {
    submitVisibilityForAllTabs()
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onDocumentVisibility)
  }
  function onWindowResize() {
    scheduleBounds()
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', onWindowResize)
  }

  let resizeObserver = null
  watch(viewportRef, el => {
    resizeObserver?.disconnect()
    resizeObserver = null
    if (el && typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(scheduleBounds)
      resizeObserver.observe(el)
    }
  }, { immediate: true })

  onBeforeUnmount(() => {
    // 持久化终笔先行（模块隐藏即卸载 surface，main 的 view 仍存活——
    // 此时写入的会话/历史是最新事实）；再置 disposed 阻断后续防抖回调
    flushTabsPersist()
    persistHistoryNow()
    if (tabsPersistTimer) {
      clearTimeout(tabsPersistTimer)
      tabsPersistTimer = 0
    }
    if (historyPersistTimer) {
      clearTimeout(historyPersistTimer)
      historyPersistTimer = 0
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener(PREVIEW_HISTORY_CHANGED_EVENT, onHistorySettingChanged)
      window.removeEventListener('beforeunload', onBeforeUnloadFlush)
    }
    disposed = true
    unsubscribeViewState?.()
    unsubscribeViewError?.()
    resizeObserver?.disconnect()
    resizeObserver = null
    if (rafHandle) cancelAnimationFrame(rafHandle)
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onDocumentVisibility)
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', onWindowResize)
    }
    // 兜底隐藏：surface 卸载（窗口关闭/布局重构）时 native view 不得残留遮挡
    if (typeof api?.previewSetVisibility === 'function') {
      for (const tab of projectPreviewTabs(tabsRecord.value)) {
        if (!tab.viewEpoch) continue // 空白伪 tab 无原生 view
        api.previewSetVisibility({
          tabId: tab.tabId,
          viewEpoch: tab.viewEpoch,
          visibilityRevision: nextRevision(),
          factors: computePreviewVisibilityFactors({ surfaceVisible: false, documentVisible: true, tabActive: false }),
        })
      }
    }
  })

  void (async () => {
    // 先与 main 现状对齐：重载场景（main 存活有 tabs）走既有 merge 路径；
    // main 无 tab（新装启动，viewManager 的 window 记录仅在 openTab 时创建）
    // 才尝试会话恢复
    const mainState = await syncStateFromMain()
    const mainTabs = Array.isArray(mainState?.tabs) ? mainState.tabs : []
    if (mainTabs.length === 0) await maybeRestoreTabs()
  })()
  void loadHistoryState()

  return {
    tabs: previewTabs,
    activeTab,
    activeTabId,
    tabCount,
    addressInput,
    editingAddress,
    pendingNewTab,
    statusMessage,
    devToolsOpen,
    historyList,
    historyEnabled,
    openUrl,
    submitAddress,
    newTab,
    home,
    activateTab,
    closeTab,
    goBack,
    goForward,
    reload,
    stop,
    toggleDevTools,
    openInSystemBrowser,
    copyLink,
    focusBlankStart,
    focusActiveTab,
    setEditingAddress,
    removeHistoryEntry,
    clearHistory,
    submitVisibilityForAllTabs,
    scheduleBounds,
    subscribeChange,
  }
}
