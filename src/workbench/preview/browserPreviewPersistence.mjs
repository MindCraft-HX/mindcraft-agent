/**
 * 浏览器预览持久化契约：页签会话（openPreviewTabs）+ 浏览历史（previewHistory）。
 *
 * 结构克隆 openDocTabs 先例（src/components/mdViewer/documentTabsPersistence.mjs）：
 * 写入侧 serialize*（字段白名单 + 长度界定 + 数量上限 + URL 策略校验），
 * 读取侧 migrate*（legacy v0 同构清洗迁移、未来版本拒绝恢复——不猜测未来
 * 结构，宁可不恢复也不产生坏状态）。本模块是两个 payload 的唯一读写入口。
 *
 * 红线③修订（2026-10-14 产品决策）：本地持久化仅限页签会话与用户开启
 * 「记录浏览历史」（默认开、可关可清）时的最近历史；地址栏输入永不持久化；
 * URL/标题绝不落日志。存 settings KV（app-settings.json misc 段），历史
 * 上限 200 条 × URL≤4096 字符，理论体量 ~几百 KB、实际数十 KB，可接受。
 *
 * 纯函数只依赖 URL 策略与 PREVIEW_LIMITS（模型不反向依赖本模块，无环）。
 */
import { isAllowedPreviewUrl } from '../previewUrlPolicy.mjs'
import { PREVIEW_LIMITS } from './browserPreviewModel.mjs'

export const PREVIEW_TABS_PERSIST_VERSION = 1
export const PREVIEW_HISTORY_PERSIST_VERSION = 1

export const PREVIEW_HISTORY_LIMITS = Object.freeze({
  MAX_ENTRIES: 200,
  MAX_URL_CHARS: 4096,
  MAX_TITLE_CHARS: 1024,
})

function boundedString(value, max) {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : ''
}

function sanitizeTabEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const url = boundedString(raw.url, PREVIEW_HISTORY_LIMITS.MAX_URL_CHARS)
  // 恢复端同样要过导航授权：持久化期间策略收紧（或数据被手改）不得复活非法 URL
  if (!url || !isAllowedPreviewUrl(url)) return null
  return { url, title: boundedString(raw.title, PREVIEW_HISTORY_LIMITS.MAX_TITLE_CHARS) }
}

/**
 * 页签会话序列化。tabId 永不持久化（main 每次启动重签，恢复端用 restore-N 占位）。
 * @param {{tabs?: Array<{url:string,title:string}>, activeIndex?: number}} input
 * @returns {{version:number, tabs:Array, activeIndex:number}}
 *   空白伪 tab（无 url）不进列表；全部关闭时写 {tabs:[]}（读取侧 migrate 得
 *   null → 下次空白起始，防止"关完再退出"的页签复活）。
 */
export function serializePreviewTabs({ tabs, activeIndex } = {}) {
  const list = (Array.isArray(tabs) ? tabs : [])
    .map(sanitizeTabEntry)
    .filter(Boolean)
    .slice(0, PREVIEW_LIMITS.MAX_TABS_PER_WINDOW)
  const index = Number.isInteger(activeIndex) ? activeIndex : -1
  // 越界/缺失钳到最右（对齐 pickFallbackActiveTab 的"回退最右"语义）
  const safeIndex = list.length && index >= 0 && index < list.length ? index : list.length - 1
  return { version: PREVIEW_TABS_PERSIST_VERSION, tabs: list, activeIndex: safeIndex }
}

/**
 * 页签会话读取侧迁移：legacy v0（无 version）→ v1；未来版本拒绝恢复。
 * @returns 归一化 payload；不可用（或全部非法项被清洗掉）时返回 null
 */
export function migratePreviewTabsPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const version = Number.isInteger(raw.version) ? raw.version : 0
  if (version > PREVIEW_TABS_PERSIST_VERSION) return null
  const migrated = serializePreviewTabs(raw)
  return migrated.tabs.length ? migrated : null
}

function sanitizeHistoryEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const url = boundedString(raw.url, PREVIEW_HISTORY_LIMITS.MAX_URL_CHARS)
  if (!url || !isAllowedPreviewUrl(url)) return null
  const visitedAt = typeof raw.visitedAt === 'number' && Number.isFinite(raw.visitedAt) && raw.visitedAt >= 0
    ? raw.visitedAt
    : 0
  return { url, title: boundedString(raw.title, PREVIEW_HISTORY_LIMITS.MAX_TITLE_CHARS), visitedAt }
}

/** 浏览历史序列化（entries 最新在前，上限 MAX_ENTRIES）。 */
export function serializePreviewHistory({ entries } = {}) {
  const list = (Array.isArray(entries) ? entries : [])
    .map(sanitizeHistoryEntry)
    .filter(Boolean)
    .slice(0, PREVIEW_HISTORY_LIMITS.MAX_ENTRIES)
  return { version: PREVIEW_HISTORY_PERSIST_VERSION, entries: list }
}

/**
 * 浏览历史读取侧迁移：legacy v0 → v1；未来版本拒绝恢复（返回 null → 视为空）。
 */
export function migratePreviewHistoryPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const version = Number.isInteger(raw.version) ? raw.version : 0
  if (version > PREVIEW_HISTORY_PERSIST_VERSION) return null
  return serializePreviewHistory(raw)
}

/**
 * 追加一条历史（不可变）：相邻同 URL 去重——命中栈顶则刷新其 title/visitedAt
 * 不重复入栈（吸收 openUrl 钩子 + STATE 双发的同 URL 两次记录）；不相邻的
 * 同 URL 保留两条（真实"再次访问"语义，栈顶为最新）。超限截断最旧尾部。
 * @returns 新数组（入参不变）
 */
export function appendPreviewHistoryEntry(entries, { url, title, visitedAt } = {}) {
  const list = Array.isArray(entries) ? entries : []
  const next = sanitizeHistoryEntry({ url, title, visitedAt: visitedAt || Date.now() })
  if (!next) return list.slice()
  if (list.length && list[0].url === next.url) {
    const merged = { ...list[0], visitedAt: next.visitedAt }
    // 栈顶已有标题时不被空标题冲掉（openUrl 先记空标题、STATE 后补齐）
    if (next.title) merged.title = next.title
    return [merged, ...list.slice(1)].slice(0, PREVIEW_HISTORY_LIMITS.MAX_ENTRIES)
  }
  return [next, ...list].slice(0, PREVIEW_HISTORY_LIMITS.MAX_ENTRIES)
}

/**
 * 补齐栈顶条目标题（page-title-updated 晚到）：仅当栈顶 URL 匹配且标题确有
 * 变化时改写，防止后台 tab 的晚到标题污染更早的旧条目。无实际变化返回
 * 入参同一引用（调用方以引用相等做变更检测，避免无谓的防抖写）。
 */
export function updateTopPreviewHistoryTitle(entries, url, title) {
  const list = Array.isArray(entries) ? entries : []
  const cleanTitle = boundedString(title, PREVIEW_HISTORY_LIMITS.MAX_TITLE_CHARS)
  if (!list.length || !cleanTitle) return list
  if (list[0].url !== url || list[0].title === cleanTitle) return list
  return [{ ...list[0], title: cleanTitle }, ...list.slice(1)]
}

/** 删除历史中某 URL 的全部条目（单条删除入口，UI 按 URL 定位）。 */
export function deletePreviewHistoryEntries(entries, url) {
  const list = Array.isArray(entries) ? entries : []
  const target = typeof url === 'string' ? url : ''
  if (!target) return list.slice()
  return list.filter(entry => entry.url !== target)
}
