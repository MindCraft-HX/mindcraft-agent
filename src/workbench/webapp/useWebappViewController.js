/**
 * useWebappViewController（W5）——受管应用原生 WebContentsView 的渲染侧
 * 控制面接线，镜像 useBrowserPreviewController 的骨架但按"一个工作区一个
 * view"收敛：
 *
 * - mount（非虚拟工作区）→ webappOpen({ manifest }) 记 viewEpoch；
 * - 可见性因子 { surfaceVisible, documentVisible, modeWork, overlayFree }
 *   → webappSetVisibility（单调 visibilityRevision + viewEpoch）；
 * - viewport anchor 的 ResizeObserver → webappSetBounds（getBoundingClientRect
 *   + Math.round，DIP 口径与 preview 一致）；
 * - WEBAPP_VIEW_STATE 单播（过滤本 workspaceId）→ url/loading/error 投影；
 * - 证据定位 pendingFocus → resolveWebappRouteUrl(targetRef.route) 后
 *   webappNavigate（V1 深链接语义）并清除挂起；
 * - unmount → webappClose（view 由 main 回收，分区会话保留）。
 *
 * 红线：只经 window.electronAPI 的 webapp* 控制面；renderer 不接触受管
 * 页面的 DOM/字节（无数据面通道）；URL/标题不落日志。
 *
 * enabled=false（虚拟演示工作区）时全链路 no-op——舞台渲染虚构假页，
 * 不创建原生 view（*.mindcraft.example 域名不存在，建了也必然加载失败）。
 */
import { ref, shallowRef, watch } from 'vue'
import {
  computeWebappViewVisibilityFactors,
  interpretWebappControlResult,
  interpretWebappOpenResult,
  projectWebappViewState,
  resolveWebappRouteUrl,
} from './webappViewModel.mjs'

export function useWebappViewController({
  stageController,
  surfaceState,
  guideOpen,
  api = (typeof window !== 'undefined' ? window.electronAPI : null),
} = {}) {
  const stageState = () => stageController?.state?.value || null
  const workspaceId = () => stageState()?.workspaceId || null
  const manifest = () => stageState()?.manifest || null
  const enabled = () => Boolean(stageState() && !stageState().fictional && api?.webappOpen)

  // ---- 运行态（只驻留 ref，无本地持久化——受管应用目录在 W6 走 settings KV） ----
  const viewEpoch = ref(null)
  /** main 投影的页面状态（url/loading/canGoBack/...）；null = 尚无 view */
  const viewState = shallowRef(null)
  /** view 崩溃/打开失败等终态错误（可重试） */
  const fatal = shallowRef(null)
  const visibilityRevision = ref(0)

  let disposed = false
  let viewportEl = null
  let resizeObserver = null
  let rafHandle = 0
  let requestSeq = 0

  function nextRequestId(prefix) {
    requestSeq += 1
    return `${prefix}-${Date.now().toString(36)}-${requestSeq}`
  }

  function nextRevision() {
    visibilityRevision.value += 1
    return visibilityRevision.value
  }

  // ---- 可见性因子（全部因子为 true 才显示；overlayFree 含抽屉/页面指引） ----
  function readSurfaceState() {
    const raw = typeof surfaceState === 'function'
      ? surfaceState()
      : (surfaceState?.value ?? surfaceState)
    return raw && typeof raw === 'object' ? raw : {}
  }
  function documentVisible() {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden'
  }
  function overlayFree() {
    const state = stageState()
    return !(state?.drawerOpen || guideOpen?.value)
  }
  function currentFactors() {
    return computeWebappViewVisibilityFactors({
      surfaceVisible: readSurfaceState().visible !== false,
      documentVisible: documentVisible(),
      modeWork: stageState()?.mode === 'work',
      overlayFree: overlayFree(),
    })
  }

  function submitVisibility() {
    if (!enabled() || !viewEpoch.value || typeof api?.webappSetVisibility !== 'function') return
    api.webappSetVisibility({
      workspaceId: workspaceId(),
      viewEpoch: viewEpoch.value,
      visibilityRevision: nextRevision(),
      factors: currentFactors(),
    })
  }

  function submitBounds() {
    if (!enabled() || !viewEpoch.value || typeof api?.webappSetBounds !== 'function') return
    const el = viewportEl
    if (!el || typeof el.getBoundingClientRect !== 'function') return
    const rect = el.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) return
    api.webappSetBounds({
      workspaceId: workspaceId(),
      viewEpoch: viewEpoch.value,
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
    if (rafHandle || typeof requestAnimationFrame !== 'function') return
    rafHandle = requestAnimationFrame(() => {
      rafHandle = 0
      submitBounds()
    })
  }

  // ---- 打开 / 重开（crashed 或 open 失败后的重试入口） ----
  let openedOnce = false
  async function open() {
    const current = manifest()
    if (!enabled() || !current) return { ok: false, code: 'disabled' }
    openedOnce = true
    const result = await api.webappOpen({
      requestId: nextRequestId('webapp-open'),
      manifest: current,
    })
    if (disposed) return { ok: false, code: 'disposed' }
    const verdict = interpretWebappOpenResult(result)
    if (!verdict.ok) {
      fatal.value = { code: verdict.code, description: '' }
      return verdict
    }
    fatal.value = null
    viewEpoch.value = verdict.viewEpoch
    submitVisibility()
    scheduleBounds()
    return verdict
  }

  // ---- viewport anchor 绑定（StageWork 的原生 view 挂载位） ----
  function bindViewport(el) {
    viewportEl = el || null
    resizeObserver?.disconnect()
    resizeObserver = null
    if (viewportEl && typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(scheduleBounds)
      resizeObserver.observe(viewportEl)
    }
    scheduleBounds()
  }

  // ---- 控制面动作 ----
  async function navigate(route) {
    if (!enabled() || !viewEpoch.value) return { ok: false, code: 'view-absent' }
    const url = resolveWebappRouteUrl(manifest(), route)
    if (!url) return { ok: false, code: 'url-rejected' }
    const result = await api.webappNavigate({ workspaceId: workspaceId(), url })
    return interpretWebappControlResult(result)
  }

  async function control(method, payload = {}) {
    if (!enabled() || !viewEpoch.value || typeof api?.[method] !== 'function') {
      return { ok: false, code: 'view-absent' }
    }
    const result = await api[method]({ workspaceId: workspaceId(), ...payload })
    return interpretWebappControlResult(result)
  }

  const goBack = () => control('webappBack')
  const goForward = () => control('webappForward')
  const reload = () => control('webappReload')
  const stop = () => control('webappStop')
  const toggleDevTools = () => control('webappDevTools', { open: true })

  /** 证据定位消费：targetRef.route 以 startUrl 解析 → 深链接导航 → 清挂起。 */
  async function consumePendingFocus() {
    const pending = stageState()?.pendingFocus
    if (!pending || !enabled() || !viewEpoch.value) return
    await navigate(pending.targetRef?.route)
    stageController?.clearPendingFocus?.()
  }

  // ---- STATE / ERROR 单播订阅（过滤本 workspaceId） ----
  const unsubscribeViewState = typeof api?.onWebappViewState === 'function'
    ? api.onWebappViewState(payload => {
      if (payload?.workspaceId !== workspaceId()) return
      const projected = projectWebappViewState(payload.state)
      if (!projected) return
      viewState.value = projected
      if (projected.viewEpoch != null && viewEpoch.value == null) {
        // renderer 重载后与 main 现状对齐（main 的 view 已存在）
        viewEpoch.value = projected.viewEpoch
        submitVisibility()
        scheduleBounds()
      }
    })
    : null

  const unsubscribeViewError = typeof api?.onWebappViewError === 'function'
    ? api.onWebappViewError(payload => {
      if (payload?.workspaceId !== workspaceId()) return
      // view 已由 main 回收（render-process-gone 等）：终态 + 可重试
      viewEpoch.value = null
      viewState.value = null
      fatal.value = {
        code: String(payload.error?.code || 'view-crashed'),
        description: String(payload.error?.reason || '').slice(0, 128),
      }
    })
    : null

  // ---- 因子响应（模式切换/抽屉/指引/宿主可见性 → 重新提交可见性） ----
  // 目录异步水合：manifest 晚到（用户创建的工作区）时首次自动 open
  watch(
    () => Boolean(stageState() && !stageState().fictional),
    live => { if (live && !openedOnce) void open() },
  )

  watch(
    () => [
      stageState()?.mode,
      stageState()?.drawerOpen,
      guideOpen?.value,
      readSurfaceState().visible,
    ],
    () => {
      submitVisibility()
      scheduleBounds()
    },
  )

  function onDocumentVisibility() {
    submitVisibility()
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onDocumentVisibility)
  }

  // ---- 挂起定位 → 深链接（watch stage pendingFocus） ----
  watch(
    () => stageState()?.pendingFocus,
    pending => { if (pending) void consumePendingFocus() },
  )

  // ---- 卸载：退订 + 兜底隐藏 + 关闭 view（分区会话保留） ----
  function dispose() {
    if (disposed) return
    disposed = true
    unsubscribeViewState?.()
    unsubscribeViewError?.()
    resizeObserver?.disconnect()
    resizeObserver = null
    viewportEl = null
    if (rafHandle && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafHandle)
    rafHandle = 0
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onDocumentVisibility)
    }
    const id = workspaceId()
    if (id && viewEpoch.value && typeof api?.webappSetVisibility === 'function') {
      api.webappSetVisibility({
        workspaceId: id,
        viewEpoch: viewEpoch.value,
        visibilityRevision: nextRevision(),
        factors: computeWebappViewVisibilityFactors({
          surfaceVisible: false,
          documentVisible: true,
          modeWork: false,
          overlayFree: true,
        }),
      })
    }
    if (id && typeof api?.webappClose === 'function') {
      try { void api.webappClose({ workspaceId: id }) } catch { /* 静默 */ }
    }
    viewEpoch.value = null
  }

  // 首次打开（enabled 的组合根挂载即建 view；虚拟工作区 no-op）
  void open()

  return {
    // 身份/状态
    viewEpoch,
    viewState,
    fatal,
    visibilityRevision,
    // 生命周期
    open,
    dispose,
    bindViewport,
    // 动作
    navigate,
    goBack,
    goForward,
    reload,
    stop,
    toggleDevTools,
    consumePendingFocus,
    // 提交（宿主布局变化时手动触发）
    submitVisibility,
    scheduleBounds,
  }
}
