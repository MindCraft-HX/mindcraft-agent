import router from '@/router'
import { createLegacyNavigationAdapter } from './navigationIntent.mjs'
import { createNavigationCoordinator } from './navigationCoordinator.mjs'

/**
 * 生产导航协调器单例（设计 4.4：composition root 创建唯一 navigation
 * coordinator）。Main.vue / Home.vue 等入口共用；测试只测
 * navigationCoordinator.mjs 纯工厂，不 import 本文件（@/router 依赖
 * vite alias 与 .vue 动态 import，node 环境不可解析）。
 */
let singleton = null

export function getNavigationCoordinator() {
  if (!singleton) {
    singleton = createNavigationCoordinator({
      router,
      adapter: createLegacyNavigationAdapter({ router }),
    })
  }
  return singleton
}
