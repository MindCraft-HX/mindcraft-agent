/**
 * workbenchRegistry — Workbench item 类型策略与 adapter 绑定的注册表
 *（设计 docs/workbench-split-and-terminal.md 4.3）。
 *
 * 两类事实：
 * 1. 类型策略（静态声明）：singleton itemId 集合、per-type 能力
 *   （canSplit/canClose/canMove）与关闭语义（none/hide）。
 *    singleton/类型集合与 layoutModel 的持久化常量由 parity 测试锁定，
 *    serialize/restore 直接复用 layoutModel 的 normalizeLayoutItem，
 *    不引入第二份 schema。
 * 2. adapter 绑定（运行时 port）：composition root（各 surface 组件）为每个
 *    singleton item 绑定一个 adapter；Workbench core 只经本注册表解析统一
 *    port（getSnapshot/subscribe/activate/deactivate/requestClose
 *    [/getWorkspaceContext]），不 import 具体业务域。
 *
 * 模块级分页（边界6c）：item 只有 singleton 模块——文件级 document 类型
 * （含 typed adapter 绑定与 dirty 关闭语义）随模块级收敛整体退役；文档模块
 * 内部的文件 tab 由嵌入的 mdViewer 完整自持。
 *
 * 关闭语义：
 * - none：不提供关闭（agent:codehub，V1 唯一 Agent surface）。
 * - hide：仅从布局隐藏，实例/进行中的 stream 保留（chat:simple、document:home）。
 *
 * 本模块不依赖 Vue/DOM，可在 node 下纯逻辑测试。
 */

import { normalizeLayoutItem } from './layoutModel.mjs'

export const ITEM_TYPE = Object.freeze({
  AGENT: 'agent',
  CHAT: 'chat',
  DOCUMENT_HOME: 'document-home',
  WEB_PREVIEW: 'web-preview',
})

export const CLOSE_KIND = Object.freeze({
  NONE: 'none',
  HIDE: 'hide',
})

export const AGENT_ITEM_ID = 'agent:codehub'
export const CHAT_ITEM_ID = 'chat:simple'
export const DOCUMENT_HOME_ITEM_ID = 'document:home'
export const WEB_PREVIEW_ITEM_ID = 'web:preview'

// singleton itemId -> type。与 layoutModel.SINGLETON_ITEM_IDS 由 parity 测试锁定。
const SINGLETON_ITEMS = Object.freeze({
  [AGENT_ITEM_ID]: ITEM_TYPE.AGENT,
  [CHAT_ITEM_ID]: ITEM_TYPE.CHAT,
  [DOCUMENT_HOME_ITEM_ID]: ITEM_TYPE.DOCUMENT_HOME,
  [WEB_PREVIEW_ITEM_ID]: ITEM_TYPE.WEB_PREVIEW,
})

const TYPE_CAPABILITIES = Object.freeze({
  [ITEM_TYPE.AGENT]: Object.freeze({ canSplit: true, canClose: false, canMove: true, closeKind: CLOSE_KIND.NONE }),
  [ITEM_TYPE.CHAT]: Object.freeze({ canSplit: true, canClose: true, canMove: true, closeKind: CLOSE_KIND.HIDE }),
  [ITEM_TYPE.DOCUMENT_HOME]: Object.freeze({ canSplit: true, canClose: true, canMove: true, closeKind: CLOSE_KIND.HIDE }),
  [ITEM_TYPE.WEB_PREVIEW]: Object.freeze({ canSplit: true, canClose: true, canMove: true, closeKind: CLOSE_KIND.HIDE }),
})

/** itemId -> type；未知 itemId 返回 null（调用方按未知 item 安全丢弃）。 */
export function typeForItem(itemId) {
  if (typeof itemId !== 'string' || !itemId) return null
  return SINGLETON_ITEMS[itemId] || null
}

export function isSingletonItem(itemId) {
  return Object.prototype.hasOwnProperty.call(SINGLETON_ITEMS, itemId)
}

/**
 * itemId -> 打开用布局 descriptor（{ type, singleton:true }）；未知 itemId 返回
 * null。打开路径（navigation adapter / shellModel 命令 / shell）共用同一份声明，
 * 避免手写字面量与 SINGLETON_ITEMS 漂移（评审 边界12）。
 */
export function descriptorForItem(itemId) {
  const type = typeForItem(itemId)
  return type ? Object.freeze({ type, singleton: true }) : null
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
  // singleton 绑定：itemId -> adapter（模块级分页后 item 只有 singleton）
  const singletonAdapters = new Map()

  function bindAdapter(key, adapter) {
    const error = validateAdapterPort(adapter)
    if (error) throw new Error(`workbench registry: invalid adapter for ${String(key)} (${error})`)
    if (!isSingletonItem(key)) {
      throw new Error(`workbench registry: unknown binding key ${String(key)}`)
    }
    singletonAdapters.set(key, adapter)
    return () => { if (singletonAdapters.get(key) === adapter) singletonAdapters.delete(key) }
  }

  /** itemId -> adapter；未绑定返回 null（core 按缺失 adapter 渲染错误占位而非崩溃）。 */
  function resolveAdapter(itemId) {
    return isSingletonItem(itemId) ? singletonAdapters.get(itemId) || null : null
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
    serializeItem,
    restoreItem,
    typeForItem,
    capabilitiesForItem,
    isSingletonItem,
  }
}
