import { createWorkbenchStore } from './workbenchStore.mjs'
import { createWorkbenchRegistry } from './workbenchRegistry.mjs'

/**
 * Workbench 生产单例装配（设计 4.3：Main.vue composition root 唯一注册点）。
 *
 * store = 布局唯一 owner（持久化走 Phase 1 的 typed 桥
 * loadWorkbenchLayout/saveWorkbenchLayout；无桥时 store 自行降级
 * memory-only）。registry = item 类型策略 + adapter 绑定表，业务域
 * adapter（agent/chat/document）由 composition root 在后续 UI 边界绑定。
 *
 * 与 navigationCoordinatorInstance 同惯例：本文件只做装配，逻辑全部在
 * 纯工厂模块中测试。
 */
let singleton = null

function resolvePersistence() {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  if (api && typeof api.loadWorkbenchLayout === 'function' && typeof api.saveWorkbenchLayout === 'function') {
    return {
      load: () => api.loadWorkbenchLayout(),
      save: payload => api.saveWorkbenchLayout(payload),
    }
  }
  return null
}

export function getWorkbench() {
  if (!singleton) {
    singleton = {
      store: createWorkbenchStore({ persistence: resolvePersistence() }),
      registry: createWorkbenchRegistry(),
    }
  }
  return singleton
}

/** 仅测试使用：清空单例以便切换 window.electronAPI 场景。 */
export function __resetWorkbenchInstanceForTests() {
  singleton = null
}
