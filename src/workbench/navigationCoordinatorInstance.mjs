import router from '@/router'
import { createLegacyNavigationAdapter } from './navigationIntent.mjs'
import { createNavigationCoordinator } from './navigationCoordinator.mjs'
import { isWorkbenchUiEnabled } from './workbenchFeatureFlag.mjs'
import { getWorkbench } from './workbenchInstance.mjs'
import { createWorkbenchNavigationAdapter } from './workbenchNavigationAdapter.mjs'
import { getDocumentWorkbenchRuntime } from '@/documents/documentWorkbenchRuntime.mjs'

/**
 * 生产导航协调器单例（设计 4.4：composition root 创建唯一 navigation
 * coordinator）。Main.vue / Home.vue 等入口共用；测试只测
 * navigationCoordinator.mjs / workbenchNavigationAdapter.mjs 纯工厂，
 * 不 import 本文件（@/router 依赖 vite alias 与 .vue 动态 import，
 * node 环境不可解析）。
 *
 * adapter 按 build-time flag 选择（设计 4.4 Phase 3 切换点）：
 * - flag 关（默认）：legacy adapter——router.push 后由路由组件自行激活内容
 * - flag 开：workbench adapter——router.push 仍发生（shell 可见性/侧栏
 *   高亮/projection 回声归类依赖），内容激活直接作用 Workbench store 与
 *   域 adapter，不再依赖路由组件挂载
 */
let singleton = null

function resolveNavigationAdapter() {
  if (!isWorkbenchUiEnabled()) return createLegacyNavigationAdapter({ router })
  const { store, registry } = getWorkbench()
  return createWorkbenchNavigationAdapter({
    router,
    store,
    registry,
    // 惰性解析：无 preload 桥（浏览器调试）时运行时装配抛错，转为 open 失败
    // 而非阻断整个导航适配器创建
    openDocument: (payload, opts) => {
      try {
        return getDocumentWorkbenchRuntime({ store, registry }).openFilePayload(payload, opts)
      } catch (error) {
        return { ok: false, reason: error?.message || 'document-runtime-unavailable' }
      }
    },
  })
}

export function getNavigationCoordinator() {
  if (!singleton) {
    singleton = createNavigationCoordinator({
      router,
      adapter: resolveNavigationAdapter(),
      // 双视图（边界3）：仅 Workbench 正式 UI 下真实文档打开原地留在当前视图
      keepDocumentInCurrentView: isWorkbenchUiEnabled(),
    })
  }
  return singleton
}
