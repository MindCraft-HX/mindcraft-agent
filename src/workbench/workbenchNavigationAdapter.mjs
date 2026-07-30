/**
 * workbenchNavigationAdapter — typed navigation intent 的 Workbench 消费者
 *（设计 4.4：Phase 3 导航切 typed intent，Workbench store 成为唯一内容
 * 激活事实源，route 只表达导航意图）。
 *
 * 与 legacy adapter 的差异：router.push 仍然发生（shell 仅在三元组路由
 * 可见、侧栏高亮与 projection 回声归类都依赖它），但内容激活不再依赖
 * 路由组件挂载，而是直接作用 Workbench store / adapter：
 * - focus-agent → store.open(agent:codehub) + agentTarget.projectId 经
 *   agent adapter.activate 激活项目 tab
 * - focus-chat → store.open(chat:simple) + chatTarget.sessionId 经 chat
 *   adapter.activate 选中会话
 * - open-document 'legacy://document-viewer' → store.open(document:home)
 * - open-document 真实路径 → 注入的 openDocument（文档域运行时
 *   openFilePayload：describe → controller.open → store.open）
 *
 * 纯工厂（router/store/registry/openDocument 全部注入），node 可测。
 */

import { LEGACY_DOCUMENT_HOME_RESOURCE_ID, normalizeWorkbenchIntent, resolveIntentRoute } from './navigationIntent.mjs'
import { openItemBlockReason } from './layoutModel.mjs'
import { notifyWorkbenchLimit } from './workbenchNotices.mjs'
import {
  AGENT_ITEM_ID,
  CHAT_ITEM_ID,
  DOCUMENT_HOME_ITEM_ID,
  ITEM_TYPE,
} from './workbenchRegistry.mjs'

// 占位 resourceId 事实源在 navigationIntent（边界3 起）；re-export 兼容既有引用
export { LEGACY_DOCUMENT_HOME_RESOURCE_ID }

const SINGLETON_DESCRIPTORS = Object.freeze({
  [AGENT_ITEM_ID]: Object.freeze({ type: ITEM_TYPE.AGENT, singleton: true }),
  [CHAT_ITEM_ID]: Object.freeze({ type: ITEM_TYPE.CHAT, singleton: true }),
  [DOCUMENT_HOME_ITEM_ID]: Object.freeze({ type: ITEM_TYPE.DOCUMENT_HOME, singleton: true }),
})

function openTarget(intent) {
  return intent.target === 'beside' ? 'beside' : 'active'
}

export function createWorkbenchNavigationAdapter({ router, store, registry, openDocument } = {}) {
  if (!router || typeof router.push !== 'function') throw new Error('router.push is required')
  if (!store || typeof store.open !== 'function') throw new Error('store.open is required')

  // 上限预检（设计 290/905：超限明确提示，不静默拒绝）；已存在 item 的再激活不阻断。
  // 返回阻断原因（null = 已打开）。
  function openSingleton(itemId, intent) {
    const blockReason = openItemBlockReason(store.getSnapshot().layout, itemId, SINGLETON_DESCRIPTORS[itemId])
    if (blockReason) {
      notifyWorkbenchLimit(blockReason)
      return blockReason
    }
    store.open(itemId, SINGLETON_DESCRIPTORS[itemId], { target: openTarget(intent) })
    return null
  }

  return {
    async dispatch(raw) {
      const intent = normalizeWorkbenchIntent(raw)
      if (!intent) return { accepted: false, reason: 'invalid-intent' }
      // 双视图（边界3）：真实文档打开原地留在当前视图（currentPath 经
      // resolveIntentRoute 参与路由解析，与 coordinator 的 pending 登记同口径）
      const currentPath = router.currentRoute?.value?.path
      const route = resolveIntentRoute(intent, { currentPath })
      if (!route) return { accepted: false, reason: 'unsupported-intent' }
      // 原地打开（路径未变且无 query 更新）跳过冗余导航，直接激活内容
      if (route.path !== currentPath || (route.query && Object.keys(route.query).length)) {
        try {
          await router.push(route)
        } catch (error) {
          return { accepted: false, requestId: intent.requestId, reason: error?.message || 'navigation-failed' }
        }
      }

      // 与 legacy adapter 同语义：dispatch 永不 reject——下游一切异常
      // （IPC 失败/adapter 异常）归一为 { accepted:false, reason }。
      try {
        // booting 期间 dispatch 静默丢弃（workbenchStore）：先等就绪，
        // 否则 store.open 假成功（布局未写入却回报 accepted）
        if (typeof store.boot === 'function') await store.boot()

        if (intent.type === 'focus-agent') {
          const agentBlocked = openSingleton(AGENT_ITEM_ID, intent)
          if (agentBlocked) {
            return { accepted: false, requestId: intent.requestId, reason: agentBlocked }
          }
          const projectId = intent.agentTarget?.projectId
          if (projectId) {
            registry?.resolveAdapter(AGENT_ITEM_ID)
              ?.activate({ projectId, agentTarget: intent.agentTarget })
          }
          return { accepted: true, requestId: intent.requestId, intent }
        }

        if (intent.type === 'focus-chat') {
          const chatBlocked = openSingleton(CHAT_ITEM_ID, intent)
          if (chatBlocked) {
            return { accepted: false, requestId: intent.requestId, reason: chatBlocked }
          }
          const sessionId = intent.chatTarget?.sessionId
          if (sessionId) {
            await registry?.resolveAdapter(CHAT_ITEM_ID)
              ?.activate({ chatTarget: { sessionId } })
          }
          return { accepted: true, requestId: intent.requestId, intent }
        }

        // open-document
        if (intent.resourceId === LEGACY_DOCUMENT_HOME_RESOURCE_ID) {
          const homeBlocked = openSingleton(DOCUMENT_HOME_ITEM_ID, intent)
          if (homeBlocked) {
            return { accepted: false, requestId: intent.requestId, reason: homeBlocked }
          }
          return { accepted: true, requestId: intent.requestId, intent }
        }
        if (typeof openDocument !== 'function') {
          return { accepted: false, requestId: intent.requestId, reason: 'adapter-missing' }
        }
        const result = await openDocument({ filePath: intent.resourceId }, { target: openTarget(intent) })
        if (!result?.ok) {
          return { accepted: false, requestId: intent.requestId, reason: result?.reason || 'open-failed' }
        }
        return { accepted: true, requestId: intent.requestId, intent }
      } catch (error) {
        return { accepted: false, requestId: intent.requestId, reason: error?.message || 'dispatch-failed' }
      }
    },
  }
}
