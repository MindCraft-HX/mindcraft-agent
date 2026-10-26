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
 * - remove：从布局真实移除并销毁实例（webapp:<id> 受管应用——V1 舞台为
 *   虚拟数据可重建；真实会话/任务持久化在 Phase 4 后再升级需确认关闭）。
 *
 * 本模块不依赖 Vue/DOM，可在 node 下纯逻辑测试。
 */

import { normalizeLayoutItem } from './layoutModel.mjs'
import { isWebappItemId } from './webapp/protocol/workspaceIdentity.mjs'

export const ITEM_TYPE = Object.freeze({
  AGENT: 'agent',
  CHAT: 'chat',
  DOCUMENT_HOME: 'document-home',
  WEB_PREVIEW: 'web-preview',
  WEBAPP: 'webapp',
})

export const CLOSE_KIND = Object.freeze({
  NONE: 'none',
  HIDE: 'hide',
  REMOVE: 'remove',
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
  [ITEM_TYPE.WEBAPP]: Object.freeze({ canSplit: true, canClose: true, canMove: true, closeKind: CLOSE_KIND.REMOVE }),
})

/** itemId -> type；未知 itemId 返回 null（调用方按未知 item 安全丢弃）。 */
export function typeForItem(itemId) {
  if (typeof itemId !== 'string' || !itemId) return null
  return SINGLETON_ITEMS[itemId] || (isWebappItemId(itemId) ? ITEM_TYPE.WEBAPP : null)
}

export function isSingletonItem(itemId) {
  return Object.prototype.hasOwnProperty.call(SINGLETON_ITEMS, itemId)
}

/**
 * itemId -> 打开用布局 descriptor；未知 itemId 返回 null。打开路径
 * （navigation adapter / shellModel 命令 / shell）共用同一份声明，
 * 避免手写字面量与 SINGLETON_ITEMS 漂移（评审 边界12）。
 * singleton 模块 → { type, singleton:true }；webapp 实例 →
 * { type:'webapp', workspaceKey:itemId }（workspaceKey 与 itemId 恒等，
 * 见 webapp/protocol/workspaceIdentity）。
 */
export function descriptorForItem(itemId) {
  const type = typeForItem(itemId)
  if (!type) return null
  if (type === ITEM_TYPE.WEBAPP) return Object.freeze({ type, workspaceKey: itemId })
  return Object.freeze({ type, singleton: true })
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
  // webapp 实例绑定：webapp:<workspaceId> -> adapter（多实例，交接 §4）
  const webappAdapters = new Map()
  // 待绑定激活队列（B4/P8）：首次打开模块时 adapter 尚未绑定（组件 onMounted
  // 才 bindAdapter），若激活经 resolveAdapter?.activate 直接调用会静默丢失 URL。
  // activateWhenBound 在未绑定时排队；bindAdapter 后按序排空，激活确定性交付。
  const pendingActivations = new Map() // itemId -> Array<context>
  // 有界防御：模块因布局异常永不绑定时队列不无界增长（正常路径 store.open →
  // 组件挂载 → bind 必然发生，队列随即排空）。
  const MAX_PENDING_ACTIVATIONS = 16

  function adaptersFor(key) {
    return isSingletonItem(key) ? singletonAdapters : isWebappItemId(key) ? webappAdapters : null
  }

  function bindAdapter(key, adapter) {
    const error = validateAdapterPort(adapter)
    if (error) throw new Error(`workbench registry: invalid adapter for ${String(key)} (${error})`)
    const adapters = adaptersFor(key)
    if (!adapters) {
      throw new Error(`workbench registry: unknown binding key ${String(key)}`)
    }
    adapters.set(key, adapter)
    // 排空绑定前积累的延迟激活（B4/P8：首次打开模块的 URL 经此确定性交付）。
    // fire-and-forget：activate 自身归一错误（controller.openUrl 返回 verdict）。
    const pending = pendingActivations.get(key)
    if (pending) {
      pendingActivations.delete(key)
      for (const context of pending) {
        // B6 review B2：activate 可能返回 Promise，try/catch 只捕同步抛错——
        // async rejection 未处理会变 unhandled rejection。用微任务链归一。
        Promise.resolve().then(() => adapter.activate(context)).catch(() => { /* activate 抛错/拒绝不阻断绑定 */ })
      }
    }
    return () => { if (adapters.get(key) === adapter) adapters.delete(key) }
  }

  /** itemId -> adapter；未绑定返回 null（core 按缺失 adapter 渲染错误占位而非崩溃）。 */
  function resolveAdapter(itemId) {
    const adapters = adaptersFor(itemId)
    return adapters ? adapters.get(itemId) || null : null
  }

  /**
   * 激活交付（B4/P8 竞态修复）：adapter 已绑定 → 立即 activate 并归一结果；
   * 未绑定 → 排队（有界），bindAdapter 后按序排空。返回
   * Promise<{ accepted, deferred?, reason? }>——activate 抛错归一 accepted:false
   * （调用方据此回报 dispatch），不 reject。
   */
  function activateWhenBound(itemId, context) {
    if (!isSingletonItem(itemId) && !isWebappItemId(itemId)) return Promise.resolve({ accepted: false, reason: 'unknown-item' })
    const adapter = resolveAdapter(itemId)
    if (adapter) {
      return Promise.resolve()
        .then(() => adapter.activate(context))
        .then(result => {
          const verdict = result && typeof result === 'object' ? result : {}
          // accepted 优先；兼容 controller verdict（{ ok, code }）与 adapter
          // port（{ accepted }）两种形态；无结果视为成功。
          const accepted = typeof verdict.accepted === 'boolean' ? verdict.accepted
            : typeof verdict.ok === 'boolean' ? verdict.ok
              : true
          return { ...verdict, accepted, deferred: false }
        })
        .catch(error => ({ accepted: false, reason: error?.message || 'activation-failed', deferred: false }))
    }
    const queue = pendingActivations.get(itemId) || []
    if (queue.length < MAX_PENDING_ACTIVATIONS) {
      queue.push(context)
      pendingActivations.set(itemId, queue)
    } else {
      // B6 review B1：队列溢出明确拒绝（不静默丢弃却回 accepted:true）
      return Promise.resolve({ accepted: false, reason: 'pending-overflow', deferred: true })
    }
    return Promise.resolve({ accepted: true, deferred: true })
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
    activateWhenBound,
    serializeItem,
    restoreItem,
    typeForItem,
    capabilitiesForItem,
    isSingletonItem,
  }
}
