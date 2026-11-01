/**
 * webappViewModel —— 受管应用原生 view 的渲染侧纯逻辑（交接 §4/W5）。
 *
 * 镜像 browserPreviewModel 的职责切分：IPC/生命周期的响应式接线在
 * useWebappViewController，本文件只放可单测的纯函数：
 * - 可见性因子：{ surfaceVisible, documentVisible, modeWork, overlayFree }
 *   （原生 WebContentsView 恒在 DOM 之上——抽屉/页面指引等覆盖层打开时
 *   必须把 view 隐藏，否则覆盖层被 view 挡住）；
 * - 深链接解析：manifest 深链接/证据 targetRef 的 route 是相对路径，
 *   以 startUrl 为基解析成绝对 URL（V1 定位语义 = 深链接）；
 * - main 控制面返回值解释（open/导航/关闭等）。
 *
 * 纯逻辑：无 Vue/DOM/electron 依赖。
 */

/** 计算原生 view 可见性因子（提交给 main 的 coordinator 合成最终可见性）。 */
export function computeWebappViewVisibilityFactors({ surfaceVisible, documentVisible, modeWork, overlayFree } = {}) {
  return {
    surfaceVisible: surfaceVisible === true,
    documentVisible: documentVisible === true,
    modeWork: modeWork === true,
    overlayFree: overlayFree === true,
  }
}

/** route（相对或绝对）→ 以 manifest.startUrl 为基的绝对 URL；不可解析返回 null。 */
export function resolveWebappRouteUrl(manifest, route) {
  if (!manifest?.startUrl || typeof route !== 'string' || !route.trim()) return null
  try {
    return new URL(route, manifest.startUrl).toString()
  } catch {
    return null
  }
}

/** webappOpen 返回值解释：created/revealed 且带 viewEpoch → ok。 */
export function interpretWebappOpenResult(result) {
  const status = result && result.status
  if ((status === 'created' || status === 'revealed') && Number.isInteger(result.viewEpoch)) {
    return { ok: true, status, viewEpoch: result.viewEpoch }
  }
  return { ok: false, code: (result && result.code) || 'open-failed' }
}

const CONTROL_OK_STATUSES = new Set(['applied', 'noop', 'closed', 'opened'])

/** webappNavigate/back/forward/reload/stop/devtools/close 返回值解释。 */
export function interpretWebappControlResult(result) {
  if (result && CONTROL_OK_STATUSES.has(result.status)) {
    return { ok: true, status: result.status }
  }
  return { ok: false, code: (result && result.code) || (result && result.reason) || 'control-failed' }
}

/** STATE 单播载荷投影：只保留受管舞台需要的字段（URL/标题不落日志）。 */
export function projectWebappViewState(state) {
  if (!state || typeof state !== 'object') return null
  return {
    workspaceId: String(state.workspaceId || ''),
    viewEpoch: Number.isInteger(state.viewEpoch) ? state.viewEpoch : null,
    url: typeof state.url === 'string' ? state.url : '',
    loading: state.loading === true,
    canGoBack: state.canGoBack === true,
    canGoForward: state.canGoForward === true,
    error: state.error && typeof state.error === 'object'
      ? { code: String(state.error.code || ''), description: String(state.error.description || '').slice(0, 256) }
      : null,
    // 导航拦截提示（W7）：code + 目标 origin（域名级），供舞台提示条展示
    notice: state.notice && typeof state.notice === 'object'
      ? { code: String(state.notice.code || ''), origin: String(state.notice.origin || '').slice(0, 256) }
      : null,
  }
}
