/**
 * workbenchRegistry — Workbench item 类型策略与 adapter 绑定的注册表
 *（设计 docs/workbench-split-and-terminal.md 4.3）。
 *
 * 两类事实：
 * 1. 类型策略（静态声明）：singleton itemId 集合、itemId ↔ resourceId 规则、
 *    per-type 能力（canSplit/canClose/canMove）与关闭语义（none/hide/dirty）。
 *    singleton/类型集合与 layoutModel 的持久化常量由 parity 测试锁定，
 *    serialize/restore 直接复用 layoutModel 的 normalizeLayoutItem，
 *    不引入第二份 schema。
 * 2. adapter 绑定（运行时 port）：composition root（Main.vue）为每个
 *    singleton item 或按资源类型绑定一个 adapter；Workbench core 只经
 *    本注册表解析统一 port（getSnapshot/subscribe/activate/deactivate/
 *    requestClose[/getWorkspaceContext]），不 import 具体业务域。
 *
 * 关闭语义：
 * - none：不提供关闭（agent:codehub，V1 唯一 Agent surface）。
 * - hide：仅从布局隐藏，实例/进行中的 stream 保留（chat:simple、document:home）。
 * - dirty：走 adapter.requestClose 的 dirty guard，ready 后才从布局移除
 *   （document:*）。
 *
 * 本模块不依赖 Vue/DOM，可在 node 下纯逻辑测试。
 */

import { normalizeLayoutItem } from './layoutModel.mjs'

export const ITEM_TYPE = Object.freeze({
  AGENT: 'agent',
  DOCUMENT: 'document',
  CHAT: 'chat',
  DOCUMENT_HOME: 'document-home',
})

export const CLOSE_KIND = Object.freeze({
  NONE: 'none',
  HIDE: 'hide',
  DIRTY: 'dirty',
})

export const AGENT_ITEM_ID = 'agent:codehub'
export const CHAT_ITEM_ID = 'chat:simple'
export const DOCUMENT_HOME_ITEM_ID = 'document:home'

const DOCUMENT_ITEM_PREFIX = 'document:'
const MAX_RESOURCE_ID_LENGTH = 1024

// singleton itemId -> type。与 layoutModel.SINGLETON_ITEM_IDS 由 parity 测试锁定。
const SINGLETON_ITEMS = Object.freeze({
  [AGENT_ITEM_ID]: ITEM_TYPE.AGENT,
  [CHAT_ITEM_ID]: ITEM_TYPE.CHAT,
  [DOCUMENT_HOME_ITEM_ID]: ITEM_TYPE.DOCUMENT_HOME,
})

const TYPE_CAPABILITIES = Object.freeze({
  [ITEM_TYPE.AGENT]: Object.freeze({ canSplit: true, canClose: false, canMove: true, closeKind: CLOSE_KIND.NONE }),
  [ITEM_TYPE.DOCUMENT]: Object.freeze({ canSplit: true, canClose: true, canMove: true, closeKind: CLOSE_KIND.DIRTY }),
  [ITEM_TYPE.CHAT]: Object.freeze({ canSplit: true, canClose: true, canMove: true, closeKind: CLOSE_KIND.HIDE }),
  [ITEM_TYPE.DOCUMENT_HOME]: Object.freeze({ canSplit: true, canClose: true, canMove: true, closeKind: CLOSE_KIND.HIDE }),
})

const KNOWN_TYPES = new Set(Object.values(ITEM_TYPE))

/** document itemId 规则：`document:` + resourceId（canonical file key）。 */
export function documentItemId(resourceId) {
  if (typeof resourceId !== 'string' || !resourceId || resourceId.length > MAX_RESOURCE_ID_LENGTH) return ''
  return DOCUMENT_ITEM_PREFIX + resourceId
}

/** 反向解析；非 document itemId 返回 null。 */
export function parseDocumentItemId(itemId) {
  if (typeof itemId !== 'string' || !itemId.startsWith(DOCUMENT_ITEM_PREFIX)) return null
  if (itemId === DOCUMENT_HOME_ITEM_ID) return null
  const resourceId = itemId.slice(DOCUMENT_ITEM_PREFIX.length)
  return resourceId ? resourceId : null
}

/** itemId -> type；未知 itemId 返回 null（调用方按未知 item 安全丢弃）。 */
export function typeForItem(itemId) {
  if (typeof itemId !== 'string' || !itemId) return null
  const singletonType = SINGLETON_ITEMS[itemId]
  if (singletonType) return singletonType
  if (parseDocumentItemId(itemId) !== null) return ITEM_TYPE.DOCUMENT
  return null
}

export function isSingletonItem(itemId) {
  return Object.prototype.hasOwnProperty.call(SINGLETON_ITEMS, itemId)
}

/** per-type 能力；未知 itemId 返回 null。 */
export function capabilitiesForItem(itemId) {
  const type = typeForItem(itemId)
  return type ? TYPE_CAPABILITIES[type] : null
}

/**
 * adapter port 校验：getSnapshot/subscribe/activate/deactivate/requestClose
 * 为必需函数；getWorkspaceContext 可选。返回错误字符串或 null。
 */
export function validateAdapterPort(adapter) {
  if (!adapter || typeof adapter !== 'object') return 'adapter-missing'
  for (const key of ['getSnapshot', 'subscribe', 'activate', 'deactivate', 'requestClose']) {
    if (typeof adapter[key] !== 'function') return `adapter-missing-${key}`
  }
  return null
}

export function createWorkbenchRegistry() {
  // singleton 绑定：itemId -> adapter；资源型绑定：type -> adapter（一个
  // document adapter 服务全部 document:* item，见 documentWorkbenchAdapter）。
  const singletonAdapters = new Map()
  const typedAdapters = new Map()

  function bindAdapter(key, adapter) {
    const error = validateAdapterPort(adapter)
    if (error) throw new Error(`workbench registry: invalid adapter for ${String(key)} (${error})`)
    if (isSingletonItem(key)) {
      singletonAdapters.set(key, adapter)
      return () => { if (singletonAdapters.get(key) === adapter) singletonAdapters.delete(key) }
    }
    if (KNOWN_TYPES.has(key)) {
      typedAdapters.set(key, adapter)
      return () => { if (typedAdapters.get(key) === adapter) typedAdapters.delete(key) }
    }
    throw new Error(`workbench registry: unknown binding key ${String(key)}`)
  }

  /** itemId -> adapter；未绑定返回 null（core 按缺失 adapter 渲染错误占位而非崩溃）。 */
  function resolveAdapter(itemId) {
    if (isSingletonItem(itemId)) return singletonAdapters.get(itemId) || null
    const type = typeForItem(itemId)
    return type ? typedAdapters.get(type) || null : null
  }

  /** 类型键（如 'document'）-> 资源型 adapter；用于无具体 itemId 时的订阅装配。 */
  function resolveTypedAdapter(type) {
    return KNOWN_TYPES.has(type) ? typedAdapters.get(type) || null : null
  }

  /**
   * 布局 descriptor 的 item 序列化/恢复：复用 layoutModel 的字段白名单，
   * 并补上 registry 侧的类型一致性（itemId 规则推导出的 type 必须与声明一致）。
   */
  function serializeItem(itemId, item) {
    const normalized = normalizeLayoutItem(itemId, item)
    if (!normalized) return null
    const declaredType = typeForItem(itemId)
    if (declaredType && declaredType !== normalized.type) return null
    if (isSingletonItem(itemId)) normalized.singleton = true
    return normalized
  }

  function restoreItem(itemId, raw) {
    return serializeItem(itemId, raw) // 同一条白名单与一致性路径
  }

  return {
    bindAdapter,
    resolveAdapter,
    resolveTypedAdapter,
    serializeItem,
    restoreItem,
    typeForItem,
    capabilitiesForItem,
    isSingletonItem,
  }
}
