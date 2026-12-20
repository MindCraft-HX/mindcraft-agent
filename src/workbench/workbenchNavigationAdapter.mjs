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
import { LAYOUT_MODES, openItemBlockReason } from './layoutModel.mjs'
import { notifyWorkbenchLimit } from './workbenchNotices.mjs'
import { toggleDocumentHomePagedCommand, toggleItemPagedCommand } from './workbenchShellModel.mjs'
import {
  AGENT_ITEM_ID,
  CHAT_ITEM_ID,
  DOCUMENT_HOME_ITEM_ID,
  WEB_PREVIEW_ITEM_ID,
  descriptorForItem,
} from './workbenchRegistry.mjs'

// 占位 resourceId 事实源在 navigationIntent（边界3 起）；re-export 兼容既有引用
export { LEGACY_DOCUMENT_HOME_RESOURCE_ID }

// singleton descriptor 唯一事实源在 registry（descriptorForItem，边界12）——
// 不再本地手写字面量，避免与 SINGLETON_ITEMS 漂移
const SINGLETON_DESCRIPTORS = Object.freeze({
  [AGENT_ITEM_ID]: descriptorForItem(AGENT_ITEM_ID),
  [CHAT_ITEM_ID]: descriptorForItem(CHAT_ITEM_ID),
  [DOCUMENT_HOME_ITEM_ID]: descriptorForItem(DOCUMENT_HOME_ITEM_ID),
  [WEB_PREVIEW_ITEM_ID]: descriptorForItem(WEB_PREVIEW_ITEM_ID),
})

// 专注分栏（内容优先）：文档模块 / 浏览器预览从导航、链接、文件预览
// 打开时默认落到右侧（beside）——单屏/无 secondary 时创建 secondary 并由
// layoutModel 进入专注分栏（30/70，唯一双栏模式）；用户已显式选择的单屏
// 模式在仅激活现有右侧项时保持，手动拖过的比例保留。
const FOCUS_SPLIT_ITEMS = new Set([DOCUMENT_HOME_ITEM_ID, WEB_PREVIEW_ITEM_ID])

function openTarget(intent, itemId) {
  if (FOCUS_SPLIT_ITEMS.has(itemId)) return 'beside'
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
    store.open(itemId, SINGLETON_DESCRIPTORS[itemId], { target: openTarget(intent, itemId) })
    return null
  }

  return {
    async dispatch(raw) {
      const intent = normalizeWorkbenchIntent(raw)
      if (!intent) return { accepted: false, reason: 'invalid-intent' }
      // 单一工作区（边界6b）：所有 intent 恒映射 /main/codeHub——侧栏
      // "文档/对话"点击 = 跳回项目工作区并聚焦对应模块 tab（store.open）
      const currentRoute = router.currentRoute?.value
      const route = resolveIntentRoute(intent, { workspace: true })
      if (!route) return { accepted: false, reason: 'unsupported-intent' }
      // 原地打开（目标与当前路由一致）跳过冗余导航，直接激活内容。
      // 优先 fullPath 精确比较：query 也完全相同时跳过——coordinator 会把
      // already-active 的 intent 透传过来，重复 push 只制造 redundant
      // navigation 噪音；测试 fake 无 resolve 时回退 path+query 启发式。
      const targetFullPath = typeof router.resolve === 'function' ? router.resolve(route).fullPath : null
      const isSameRoute = targetFullPath !== null
        ? targetFullPath === currentRoute?.fullPath
        : route.path === currentRoute?.path && !(route.query && Object.keys(route.query).length)
      if (!isSameRoute) {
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
            // 激活经 registry.activateWhenBound（B4/P8）：已绑定立即交付；
            // 首次打开模块尚未绑定（onMounted 才 bindAdapter）时排队，绑定后
            // 排空——激活上下文确定性送达，不依赖渲染时序。失败归一 accepted:false。
            const activation = await registry?.activateWhenBound(AGENT_ITEM_ID, {
              projectId,
              agentTarget: intent.agentTarget,
            })
            if (activation?.accepted === false) {
              return { accepted: false, requestId: intent.requestId, reason: activation.reason || activation.code || 'activation-failed' }
            }
          }
          return { accepted: true, requestId: intent.requestId, intent }
        }

        if (intent.type === 'focus-chat') {
          // 全屏/分页手势（对齐"文档/浏览器"入口，同一 toggleItemPagedCommand
          // 状态机）：侧栏/首页"对话"入口（无会话定位 + beside）——对话模块是
          // secondary active 时在 split（分栏）↔ content（右侧全屏）之间切换；
          // 否则 beside 打开/reveal 聚焦（对话与文档/浏览器同等属于右侧内容）。
          // 携带 chatTarget 的 intent（跳到具体会话，如首页会话卡片）永不
          // toggle——必须 reveal 并交付会话定位。
          if (!intent.chatTarget?.sessionId && intent.target === 'beside') {
            const toggled = toggleItemPagedCommand({ itemId: CHAT_ITEM_ID, store, layout: store.getSnapshot().layout })
            if (toggled.status === 'blocked') {
              return { accepted: false, requestId: intent.requestId, reason: toggled.reason }
            }
            return { accepted: true, requestId: intent.requestId, intent }
          }
          const chatBlocked = openSingleton(CHAT_ITEM_ID, intent)
          if (chatBlocked) {
            return { accepted: false, requestId: intent.requestId, reason: chatBlocked }
          }
          const sessionId = intent.chatTarget?.sessionId
          if (sessionId) {
            const activation = await registry?.activateWhenBound(CHAT_ITEM_ID, { chatTarget: { sessionId } })
            if (activation?.accepted === false) {
              return { accepted: false, requestId: intent.requestId, reason: activation.reason || activation.code || 'activation-failed' }
            }
          }
          return { accepted: true, requestId: intent.requestId, intent }
        }

        // open-preview（浏览器预览模块，P8）：聚焦 web:preview 模块 tab，
        // 归一化后的 URL 经 adapter.activate({ url }) 交给浏览器模块（新建
        // 预览标签并导航；URL 已在 intent 层经 normalizePreviewUrl 拦截非法 scheme）。
        if (intent.type === 'open-preview') {
          // 侧栏"浏览器"入口（无 URL + beside，验收 Q1）对齐"文档"入口：浏览器
          // 模块是 secondary active 时 split ↔ content 三态切换；否则 reveal/open
          // beside（toggleItemPagedCommand 收口 reveal/open 与 20 上限提示）。
          // 携带 URL 的打开（P8 消息链接 / 终端 web-link）永不 toggle——必须
          // reveal 并交付 URL；若当前为目标全屏则退出回 split。
          if (!intent.url && intent.target === 'beside') {
            const toggled = toggleItemPagedCommand({ itemId: WEB_PREVIEW_ITEM_ID, store, layout: store.getSnapshot().layout })
            if (toggled.status === 'blocked') {
              return { accepted: false, requestId: intent.requestId, reason: toggled.reason }
            }
            return { accepted: true, requestId: intent.requestId, intent }
          }
          const previewBlocked = openSingleton(WEB_PREVIEW_ITEM_ID, intent)
          if (previewBlocked) {
            return { accepted: false, requestId: intent.requestId, reason: previewBlocked }
          }
          if (intent.url) {
            // D3（联动开发）：带 URL 的打开保证分栏——若当前是内容全屏
            // （layoutMode=content），打开链接后回到 split，让编辑器+预览
            // 左右联动（验收 Q3：“不可能在浏览器页面吧”）。
            const snapshotNow = store.getSnapshot()
            const layoutNow = snapshotNow.layout
            if (layoutNow?.ui?.layoutMode === LAYOUT_MODES.CONTENT && typeof store.setLayoutMode === 'function') {
              store.setLayoutMode(LAYOUT_MODES.SPLIT)
            }
            // activateWhenBound（B4/P8）：首次打开模块未绑定（onMounted 才
            // bindAdapter）时排队，绑定后排空——消息/终端链接的 URL 确定性交付。
            const activation = await registry?.activateWhenBound(WEB_PREVIEW_ITEM_ID, { url: intent.url })
            if (activation?.accepted === false) {
              return { accepted: false, requestId: intent.requestId, reason: activation.reason || activation.code || 'activation-failed' }
            }
          }
          return { accepted: true, requestId: intent.requestId, intent }
        }

        // open-document（模块级收敛 边界6a）：占位入口与真实路径同一语义——
        // 聚焦 document:home 模块 tab。真实文件的打开由嵌入的 mdViewer 模块
        // 经 main 的 md-content 通道完成（legacy 交付通道），导航层不经手。
        if (intent.type === 'open-document') {
          // 全屏/分页手势（边界8d）：侧栏/首页"文档"入口（占位 resourceId
          // + beside）走共享状态机——文档模块是 secondary active 时 split ↔
          // content 切换；否则 beside 打开/reveal 聚焦，超限明确提示。真实
          // 文件路径 intent 永不 toggle（"打开这个文件"必须 reveal）。
          if (intent.resourceId === LEGACY_DOCUMENT_HOME_RESOURCE_ID && intent.target === 'beside') {
            const toggled = toggleDocumentHomePagedCommand({ store, layout: store.getSnapshot().layout })
            if (toggled.status === 'blocked') {
              return { accepted: false, requestId: intent.requestId, reason: toggled.reason }
            }
            return { accepted: true, requestId: intent.requestId, intent }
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
