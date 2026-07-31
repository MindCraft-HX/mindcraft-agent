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
 * - open-document（占位与真实路径同一语义，模块级收敛 边界6a）→
 *   store.open(document:home) 聚焦文档模块 tab；文件内容经 main 的
 *   md-content 通道送达嵌入的 mdViewer 模块（与 legacy 相同交付通道），
 *   导航层不再经手文件
 *
 * 纯工厂（router/store/registry 全部注入），node 可测。
 */

import { LEGACY_DOCUMENT_HOME_RESOURCE_ID, normalizeWorkbenchIntent, resolveIntentRoute } from './navigationIntent.mjs'
import { PRIMARY_GROUP_ID, SECONDARY_GROUP_ID, openItemBlockReason } from './layoutModel.mjs'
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

export function createWorkbenchNavigationAdapter({ router, store, registry } = {}) {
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
      // 单一工作区（边界6b）：所有 intent 恒映射 /main/codeHub——侧栏
      // "文档/对话"点击 = 跳回项目工作区并聚焦对应模块 tab（store.open）
      const currentPath = router.currentRoute?.value?.path
      const route = resolveIntentRoute(intent, { workspace: true })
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

        // open-document（模块级收敛 边界6a）：占位入口与真实路径同一语义——
        // 聚焦 document:home 模块 tab。真实文件的打开由嵌入的 mdViewer 模块
        // 经 main 的 md-content 通道完成（legacy 交付通道），导航层不经手。
        if (intent.type === 'open-document') {
          // 全屏/分页 toggle（边界8d）：侧栏/首页"文档"入口（占位 resourceId
          // + beside）在文档模块已聚焦时再点 = 在 primary（全屏合并态）与
          // secondary（分页）之间移动；未打开/未聚焦时保持 open/reveal 语义。
          // 真实文件路径 intent 永不 toggle（"打开这个文件"必须 reveal）。
          if (intent.resourceId === LEGACY_DOCUMENT_HOME_RESOURCE_ID && intent.target === 'beside') {
            const layout = store.getSnapshot().layout
            const homeGroup = layout.groups?.find(group => group.itemIds.includes(DOCUMENT_HOME_ITEM_ID))
            const homeFocused = Boolean(
              homeGroup
              && layout.activeGroupId === homeGroup.id
              && homeGroup.activeItemId === DOCUMENT_HOME_ITEM_ID,
            )
            if (homeGroup && homeFocused) {
              const targetGroupId = homeGroup.id === PRIMARY_GROUP_ID ? SECONDARY_GROUP_ID : PRIMARY_GROUP_ID
              store.move(DOCUMENT_HOME_ITEM_ID, targetGroupId)
              return { accepted: true, requestId: intent.requestId, intent }
            }
          }
          const homeBlocked = openSingleton(DOCUMENT_HOME_ITEM_ID, intent)
          if (homeBlocked) {
            return { accepted: false, requestId: intent.requestId, reason: homeBlocked }
          }
          return { accepted: true, requestId: intent.requestId, intent }
        }
        return { accepted: false, requestId: intent.requestId, reason: 'unsupported-intent' }
      } catch (error) {
        return { accepted: false, requestId: intent.requestId, reason: error?.message || 'dispatch-failed' }
      }
    },
  }
}
