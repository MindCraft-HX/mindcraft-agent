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
 * - 不记录 URL/标题/浏览历史/地址栏输入（红线③）——全部只驻留运行态 ref。
 */
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { normalizePreviewUrl } from '../previewUrlPolicy.mjs'
import {
  computePreviewVisibilityFactors,
  createPreviewRequestIdFactory,
  interpretControlResult,
  interpretOpenResult,
  pickFallbackActiveTab,
  PREVIEW_LIMITS,
  previewErrorKey,
  projectPreviewTabs,
} from './browserPreviewModel.mjs'

export function useBrowserPreviewController({ surfaceState, viewportRef, api = window.electronAPI } = {}) {
  // ---- 状态（运行态只驻留 ref，不落 store/日志/设置，红线③） ----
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

  /** renderer 重载/模块重挂时与 main 现状对齐（main 的 viewManager 存活）。 */
  async function syncStateFromMain() {
    if (typeof api?.previewGetState !== 'function') return
    try {
      const state = await api.previewGetState()
      if (!state || !Array.isArray(state.tabs)) return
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
    } catch {
      // IPC 失败静默——空白起始态即可用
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
    // 空白伪 tab 升级（验收反馈 #5）：active 是本地空白占位时，移除占位、
    // 让真实 tab 顶替它——不残留"新标签页"空 tab。无空白则种本地记录
    //（strip 立即可见），真实 url/title/loading 由 STATE 收敛。
    const activeId = activeTabId.value
    let nextRecord = tabsRecord.value
    if (activeId && nextRecord[activeId]?.blank) {
      const { [activeId]: _dropped, ...rest } = nextRecord
      nextRecord = rest
    }
    const existing = nextRecord[verdict.tabId]
    tabsRecord.value = {
      ...nextRecord,
      [verdict.tabId]: existing || {
        tabId: verdict.tabId,
        viewEpoch: verdict.viewEpoch,
        url,
        title: '',
        loading: true,
        canGoBack: false,
        canGoForward: false,
        error: null,
      },
    }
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
    // 空白伪 tab（含 pendingNewTab 兼容）或无 active → open（空白由 openUrl 升级）
    if (pendingNewTab.value || !activeTab.value || activeTab.value.blank) return openUrl(raw)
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
    disposed = true
    unsubscribeViewState?.()
    unsubscribeViewError?.()
    resizeObserver?.disconnect()
    resizeObserver = null
    if (rafHandle) cancelAnimationFrame(rafHandle)
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onDocumentVisibility)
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

  void syncStateFromMain()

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
    submitVisibilityForAllTabs,
    scheduleBounds,
    subscribeChange,
  }
}
