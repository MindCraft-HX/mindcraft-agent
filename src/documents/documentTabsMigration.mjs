/**
 * documentTabsMigration — openDocTabs → Workbench 布局的一次性迁移（设计
 * Phase 3 验收：openDocTabs 迁移 + 旧写路径删除；删除在 flag 移除边界，
 * 本模块负责迁移的纯逻辑部分）。
 *
 * 语义：
 * - Workbench 模式（flag 开）下 mdViewer 不再挂载，openDocTabs 写路径自然
 *   停止；Workbench 布局持久化（versioned descriptor）成为文档 tab 位置
 *   的唯一 owner。
 * - 升级用户已有 openDocTabs：首个 Workbench 启动把其中有 filePath 的 tab
 *   迁移为 document:* item（describe → canonical key → itemId），随后把
 *   openDocTabs 改写为迁移标记，之后不再重复迁移（用户随后关掉全部文档
 *   也不会"复活"旧 tab）。
 * - 标记 payload 保持 legacy 可读：migrateDocTabsPayload 对空 tabs 返回
 *   null，flag 回退时 mdViewer 安全无操作（不恢复、不报错）。
 *
 * 纯函数零依赖（迁移执行/IO 在 documentWorkbenchRuntime），node 可测。
 */

import {
  DOC_TABS_PERSIST_VERSION,
  migrateDocTabsPayload,
} from '../components/mdViewer/documentTabsPersistence.mjs'

export const WORKBENCH_MIGRATION_MARKER = 'workbench-layout'

/**
 * 读取 openDocTabs 原值，决定是否需要迁移。
 * @returns null（已迁移/结构不可用/无有效 tab）或 { tabs, activeTabId }
 *          （tabs 为 migrateDocTabsPayload 归一化后的白名单条目）
 */
export function selectOpenDocTabsForMigration(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (raw.migratedTo === WORKBENCH_MIGRATION_MARKER) return null
  const payload = migrateDocTabsPayload(raw)
  if (!payload) return null
  return { tabs: payload.tabs, activeTabId: payload.activeTabId }
}

/**
 * 迁移完成后写回的标记 payload：合法 version + 空 tabs + migratedTo 标记。
 * legacy 读取路径（migrateDocTabsPayload）对其返回 null —— 安全无操作。
 */
export function migrationMarkerPayload() {
  return {
    version: DOC_TABS_PERSIST_VERSION,
    tabs: [],
    activeTabId: '',
    scrollTops: {},
    migratedTo: WORKBENCH_MIGRATION_MARKER,
  }
}
