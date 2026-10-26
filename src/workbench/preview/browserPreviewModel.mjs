/**
 * browserPreviewModel（计划 5.1/5.3）——浏览器预览模块 renderer 侧纯逻辑层。
 *
 * 红线（计划 §8 浏览器专属）：
 * - 主 renderer 只有控制面（open/navigate/back/forward/reload/stop/
 *   devtools/visibility/bounds/focus/state），绝不接触预览 view 的
 *   DOM/字节/console——页面状态全部经 PREVIEW_VIEW_STATE 单播投影。
 * - 红线③（2026-10-14 修订）：本地持久化仅限页签会话（openPreviewTabs，
 *   上限 8）与用户开启「记录浏览历史」（默认开、可关可清）时的最近历史
 *   （previewHistory，上限 200）；地址栏输入永不持久化；URL/标题绝不落日志。
 * - 可见性因子只在本模块计算（computePreviewVisibilityFactors），任何
 *   调用方不得自行拼因子（A3-2：空因子不得可见）。
 *
 * 本模块不含 Vue/DOM/IPC，node 下可直接测试。
 */

export const PREVIEW_LIMITS = Object.freeze({ MAX_TABS_PER_WINDOW: 8 })

/**
 * 可见性因子（main coordinator 语义：factor 全部 true 且至少一个才可见）。
 * renderer 逐个 tab 提交：moduleVisible（模块宿主可见）+ windowVisible
 * （document 非隐藏）+ tabActive（该 tab 是 active tab）——非 active tab
 * 恒不可见，active 且宿主可见才显示。
 */
export function computePreviewVisibilityFactors({
  surfaceVisible = false,
  documentVisible = true,
  tabActive = false,
} = {}) {
  return {
    moduleVisible: Boolean(surfaceVisible),
    windowVisible: Boolean(documentVisible),
    tabActive: Boolean(tabActive),
  }
}

/**
 * openTab 应答归一（main previewViewManager.openTab）：
 * created/revealed → { ok, kind, tabId, viewEpoch }；error → { ok:false, code, message }。
 */
export function interpretOpenResult(result) {
  if (!result || typeof result !== 'object') return { ok: false, code: 'no-response', message: '' }
  if (result.status === 'created' || result.status === 'revealed') {
    const tabId = String(result.tabId || '')
    const viewEpoch = Number(result.viewEpoch)
    if (!tabId || !Number.isInteger(viewEpoch)) return { ok: false, code: 'missing-tab-identity' }
    return { ok: true, kind: result.status, tabId, viewEpoch }
  }
  return { ok: false, code: String(result.code || 'unknown'), message: String(result.message || '') }
}

/** 控制面 invoke 返回的错误归一（navigate/back/forward/reload/stop/devtools）。 */
export function interpretControlResult(result) {
  if (!result || typeof result !== 'object') return { ok: false, code: 'no-response', message: '' }
  if (result.status === 'error') {
    return { ok: false, code: String(result.code || 'unknown'), message: String(result.message || '') }
  }
  return { ok: true, status: String(result.status || 'applied') }
}

/**
 * 空白伪 tab 判定（验收反馈 #5）："+" 新开的 tab 是 renderer 本地占位
 * （viewEpoch 缺失，无 main 原生 view），输入 URL 回车后才升级为真实 tab。
 * 原始记录（无 viewEpoch）与投影记录（viewEpoch 归一为 0）都命中。
 * 会话恢复的 restored 占位 tab（有 url、无原生 view）不是空白 tab——
 * 地址栏显示其 URL、可关闭、激活即加载。
 */
export function isBlankPreviewTab(state = {}) {
  return !state || (!state.viewEpoch && !state.restored)
}

/** 会话恢复占位 tab 判定：有持久化 URL、尚无原生 view（懒加载未触发）。 */
export function isRestoredPreviewTab(state = {}) {
  return Boolean(state?.restored) && !state.viewEpoch
}

/** 会话恢复占位 tab 工厂（与 createBlankTab 同字段族；tabId 永不发往 main）。 */
export function createRestoredTab({ tabId, url, title } = {}) {
  return {
    tabId: String(tabId || ''),
    viewEpoch: null,
    url: String(url || ''),
    title: String(title || ''),
    loading: false,
    canGoBack: false,
    canGoForward: false,
    error: null,
    blank: false,
    restored: true,
  }
}

/**
 * 占位 tab 原位替换为真实 tab：重建 record 保持 key 插入序（= strip 序），
 * 占位符位置顶替为 newTab；若 newTab.tabId 已存在于 record 其他位置
 * （openUrl 命中 main 的 revealed 去重），仅移除占位符不重复插入。
 */
export function replaceTabInRecord(tabsRecord = {}, placeholderId = '', newTab = null) {
  const entries = Object.entries(tabsRecord)
  // revealed 去重：newTab 已在 record 其他位置 → 只移除占位符，不重复插入
  const duplicateId = Boolean(newTab?.tabId) && newTab.tabId !== placeholderId
    && Object.prototype.hasOwnProperty.call(tabsRecord, newTab.tabId)
  const out = {}
  let replaced = false
  for (const [key, value] of entries) {
    if (key === placeholderId) {
      if (newTab && newTab.tabId && !duplicateId) out[newTab.tabId] = newTab
      replaced = true
      continue
    }
    out[key] = value
  }
  // 占位符不存在（防御）：按普通追加处理
  if (!replaced && newTab?.tabId && !duplicateId) out[newTab.tabId] = newTab
  return out
}

/**
 * tabs 记录（{ [tabId]: main 下发的 state }）→ 顺序化投影列表。
 * 顺序 = 插入序（打开序）；main 的 tabId 是 main 签发的引用，本模块只投影。
 * blank 标记 = 无原生 view 的 renderer 本地"新标签页"占位 tab（strip 立即
 * 可见，可见性/边界/焦点/关闭均须跳过，见 useBrowserPreviewController）。
 * restored 标记 = 会话恢复占位 tab（有 url、懒加载，激活即真实加载）。
 */
export function projectPreviewTabs(tabsRecord = {}) {
  return Object.values(tabsRecord)
    .slice(0, PREVIEW_LIMITS.MAX_TABS_PER_WINDOW)
    .map(entry => ({
      tabId: String(entry?.tabId || ''),
      viewEpoch: Number(entry?.viewEpoch) || 0,
      blank: !entry?.viewEpoch && !entry?.restored,
      restored: Boolean(entry?.restored) && !entry?.viewEpoch,
      url: String(entry?.url || ''),
      title: String(entry?.title || ''),
      loading: Boolean(entry?.loading),
      canGoBack: Boolean(entry?.canGoBack),
      canGoForward: Boolean(entry?.canGoForward),
      error: entry?.error || null,
    }))
    .filter(tab => tab.tabId)
}

/**
 * 关闭某 tab 后的回退 active：取剩余 tab 中最右（最后打开）的，确定性且
 * 贴近 VSCode"关当前选中邻居"直觉；无剩余返回 null（空白起始，P4）。
 */
export function pickFallbackActiveTab(tabsRecord = {}, closedTabId = '') {
  const ids = Object.keys(tabsRecord).filter(id => id !== closedTabId)
  return ids.length ? ids[ids.length - 1] : null
}

/**
 * 预览 tab 标题：页面 title → URL host → ''（空白起始页由组件显示占位）。
 * 纯函数不依赖 i18n；不记录输入（红线③——标题只用于 strip 展示）。
 */
export function previewTabTitle(state = {}) {
  const title = String(state.title || '').trim()
  if (title) return title
  const url = String(state.url || '')
  if (!url) return ''
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

/** 占位 favicon 的确定性色相（同一 URL/tabId 恒同色，无需存储）。 */
export function tabFaviconSeed(input = '') {
  const value = String(input || '')
  let hash = 0
  for (let i = 0; i < value.length; i += 1) {
    hash = ((hash << 5) - hash + value.charCodeAt(i)) | 0
  }
  return `hsl(${Math.abs(hash) % 360}, 45%, 55%)`
}

/**
 * 浏览历史 → 空白页列表投影（红线③修订：仅展示持久化的最近历史）。
 * URL 解析失败的条目丢弃；title 空时回退 host；path 截断去 query。
 * 纯函数不依赖 i18n/DOM。
 */
export function projectHistoryForList(entries = [], { limit = 12 } = {}) {
  const cap = Number.isInteger(limit) && limit > 0 ? limit : 12
  const out = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (out.length >= cap) break
    const url = String(entry?.url || '')
    let host = ''
    let path = ''
    try {
      const parsed = new URL(url)
      host = parsed.host || ''
      path = (parsed.pathname === '/' ? '' : parsed.pathname) + (parsed.search || '')
    } catch {
      continue
    }
    if (!host) continue
    const title = String(entry?.title || '').trim() || host
    out.push({ url, title, host, path, visitedAt: Number(entry?.visitedAt) || 0 })
  }
  return out
}

/**
 * visitedAt → 相对时间 i18n key + 参数（仿 previewErrorKey，纯函数不引 i18n）：
 * 刚刚（<90s）/ N 分钟前（<60m）/ N 小时前（<24h）/ N 天前。
 */
export function formatHistoryRelativeTime(visitedAt, now = Date.now()) {
  const delta = Math.max(0, Math.floor((now - (Number(visitedAt) || 0)) / 1000))
  if (delta < 90) return { key: 'preview.history.timeJustNow', params: {} }
  if (delta < 3600) return { key: 'preview.history.minutesAgo', params: { n: Math.floor(delta / 60) } }
  if (delta < 86400) return { key: 'preview.history.hoursAgo', params: { n: Math.floor(delta / 3600) } }
  return { key: 'preview.history.daysAgo', params: { n: Math.floor(delta / 86400) } }
}

/** 控制面 requestId：时间戳 + 实例序号（同一 renderer 内单调，双击去重友好）。 */
export function createPreviewRequestIdFactory({ now = () => Date.now() } = {}) {
  let seq = 0
  return prefix => `${String(prefix || 'pv')}-${now().toString(36)}-${(++seq).toString(36)}`
}

/** 地址栏输入的错误提示 key（归一化失败/上限/其他），由组件映射 i18n。 */
export function previewErrorKey(code) {
  if (code === 'url-rejected') return 'preview.error.urlRejected'
  if (code === 'tabs-limit') return 'preview.error.tabsLimit'
  if (code === 'tab-absent' || code === 'no-active-tab') return 'preview.error.noActiveTab'
  if (code === 'view-crashed') return 'preview.error.viewCrashed'
  if (code === 'window-missing' || code === 'window-id') return 'preview.error.hostMissing'
  return 'preview.error.generic'
}

/**
 * Chromium net error code → 展示类别（B5 错误态：加载失败/超时/拒绝分态）。
 * 仅 UI 文案映射用，不落日志（红线③）。did-fail-load 的 errorCode 数字。
 */
export const PREVIEW_NET_ERROR_CATEGORY = Object.freeze({
  '-105': 'dns', // ERR_NAME_NOT_RESOLVED
  '-106': 'network', // ERR_INTERNET_DISCONNECTED
  '-102': 'refused', // ERR_CONNECTION_REFUSED
  '-101': 'network', // ERR_CONNECTION_RESET
  '-7': 'timeout', // ERR_TIMED_OUT
  '-118': 'timeout', // ERR_CONNECTION_TIMED_OUT
  '-20': 'cert', // ERR_CERT_COMMON_NAME_INVALID
  '-200': 'cert', // ERR_CERT_DATE_INVALID
})

/** Chromium net error code → 可读错误码（仅 UI 展示）。 */
export const PREVIEW_NET_ERROR_CODE_LABEL = Object.freeze({
  '-105': 'ERR_NAME_NOT_RESOLVED',
  '-106': 'ERR_INTERNET_DISCONNECTED',
  '-102': 'ERR_CONNECTION_REFUSED',
  '-101': 'ERR_CONNECTION_RESET',
  '-7': 'ERR_TIMED_OUT',
  '-118': 'ERR_CONNECTION_TIMED_OUT',
  '-20': 'ERR_CERT_COMMON_NAME_INVALID',
  '-200': 'ERR_CERT_DATE_INVALID',
})

function hostOfUrl(url) {
  try {
    return new URL(url).host || ''
  } catch {
    return ''
  }
}

/**
 * 预览 tab 加载错误 → UI 展示信息（i18n key + 参数 + 可读码 + 失败 URL）。
 * 输入来自 main 侧 STATE 投影的 error 字段（B5 错误态）：
 * - did-fail-load：{ code: 数字 netErrorCode, description, url }
 * - load-url-rejected：{ code: 'load-url-rejected', description, url }
 * 返回 { kind, code, url, messageKey, params }；无错误返回 null。
 * 红线③：只用于运行态 UI 展示，不落日志/store。
 */
export function previewLoadErrorInfo(error) {
  if (!error || typeof error !== 'object' || Array.isArray(error)) return null
  if (error.code === undefined && error.description === undefined && error.url === undefined) return null
  const code = error.code
  const url = String(error.url || '')
  const description = String(error.description || '').trim()
  const host = hostOfUrl(url)
  if (typeof code === 'number') {
    const key = String(code)
    const category = PREVIEW_NET_ERROR_CATEGORY[key] || 'load'
    const label = PREVIEW_NET_ERROR_CODE_LABEL[key] || `ERR_${Math.abs(code)}`
    if (category === 'load') {
      return { kind: 'load', code: label, url, messageKey: 'preview.error.loadFailed', params: { code: label } }
    }
    const messageKey = {
      dns: 'preview.error.dnsFailed',
      network: 'preview.error.networkDown',
      refused: 'preview.error.connectionRefused',
      timeout: 'preview.error.timeout',
      cert: 'preview.error.certError',
    }[category] || 'preview.error.loadFailed'
    return { kind: category, code: label, url, messageKey, params: { host: host || url } }
  }
  if (code === 'load-url-rejected') {
    return { kind: 'rejected', code: 'load-url-rejected', url, messageKey: 'preview.error.loadRejected', params: { message: description || url } }
  }
  if (code === 'view-crashed') {
    return { kind: 'crashed', code: 'view-crashed', url, messageKey: 'preview.error.viewCrashed', params: {} }
  }
  return { kind: 'load', code: String(code || 'unknown'), url, messageKey: 'preview.error.loadFailed', params: { code: String(code || 'unknown') } }
}

/**
 * 浏览器模块快捷键分类（B5 快捷键）：Ctrl/Cmd+L 聚焦地址栏、Ctrl/Cmd+R
 * 刷新、Ctrl/Cmd+W 关闭当前预览标签。仅模块 active 时由宿主调用。
 * 无 active tab 时 R/W 返回 null（放行给 shell 的组合 tab 处理——Ctrl+W
 * 在空白起始页退化为关闭浏览器模块本身）。纯函数便于单测。
 */
export function classifyPreviewShortcut({ ctrl = false, meta = false, alt = false, shift = false, key = '', hasActiveTab = false } = {}) {
  if (!(ctrl || meta) || alt || shift) return null
  const k = String(key || '').toLowerCase()
  if (k === 'l') return { command: 'focus-address' }
  if (k === 'r') return hasActiveTab ? { command: 'reload' } : null
  if (k === 'w') return hasActiveTab ? { command: 'close-tab' } : null
  return null
}
