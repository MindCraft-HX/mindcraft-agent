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
 *   迁移为 document:* item（describe → canonical key → itemId），随后写
 *   一次性屏障，之后不再重复迁移（用户随后关掉全部文档也不会"复活"旧
 *   tab）。
 * - 一次性屏障存放在独立 setting（workbenchMigrations），不在 openDocTabs
 *   值内——flag 回退后 legacy mdViewer 的 persistDocTabs 会整体覆写
 *   openDocTabs（serializeDocTabs 丢弃未知字段），存于其中的标记会被摧毁
 *   导致重新迁移"复活"已关闭 tab；独立 setting 对 legacy 写路径免疫。
 * - openDocTabs 同时写回空 tabs 的标记 payload 保持 legacy 可读：
 *   migrateDocTabsPayload 对空 tabs 返回 null，flag 回退时 mdViewer 安全
 *   无操作（不恢复、不报错）。
 *
 * 纯函数零依赖（迁移执行/IO 在 documentWorkbenchRuntime），node 可测。
 */

import {
  DOC_TABS_PERSIST_VERSION,
  migrateDocTabsPayload,
} from '../components/mdViewer/documentTabsPersistence.mjs'

export const WORKBENCH_MIGRATION_MARKER = 'workbench-layout'

/** 独立迁移屏障 setting key：与 openDocTabs 分离，legacy 写路径触及不到。 */
export const MIGRATION_STATE_SETTING_KEY = 'workbenchMigrations'

/** 独立屏障判定：openDocTabs 迁移是否已完成。 */
export function isOpenDocTabsMigrationDone(migrationState) {
  return Boolean(migrationState) && typeof migrationState === 'object' && !Array.isArray(migrationState)
    && migrationState.openDocTabs === WORKBENCH_MIGRATION_MARKER
}

/** 写屏障 payload：保留 setting 内其它迁移条目。 */
export function migrationStatePayload(existing) {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {}
  return { ...base, openDocTabs: WORKBENCH_MIGRATION_MARKER }
}

/**
 * 旧方案（标记存于 openDocTabs 值内）已完成迁移但独立屏障缺失 → 需回填。
 * 回填后即使 legacy 写路径覆写 openDocTabs（摧毁值内标记）也不会重新迁移。
 */
export function needsMigrationBarrierBackfill(raw, migrationState) {
  if (isOpenDocTabsMigrationDone(migrationState)) return false
  return Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw)
    && raw.migratedTo === WORKBENCH_MIGRATION_MARKER
}

/**
 * 读取 openDocTabs 原值，决定是否需要迁移。
 * @param raw openDocTabs setting 原值
 * @param migrationState workbenchMigrations setting 原值（独立屏障）
 * @returns null（已迁移/结构不可用/无有效 tab）或 { tabs, activeTabId }
 *          （tabs 为 migrateDocTabsPayload 归一化后的白名单条目）
 */
export function selectOpenDocTabsForMigration(raw, migrationState = null) {
  if (isOpenDocTabsMigrationDone(migrationState)) return null
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (raw.migratedTo === WORKBENCH_MIGRATION_MARKER) return null
  const payload = migrateDocTabsPayload(raw)
  if (!payload) return null
  return { tabs: payload.tabs, activeTabId: payload.activeTabId }
}

/**
 * 迁移完成后写回 openDocTabs 的 payload：合法 version + 空 tabs + migratedTo
 * 标记。legacy 读取路径（migrateDocTabsPayload）对其返回 null —— 安全无操作。
 * 注意：真正的一次性屏障是独立 setting（MIGRATION_STATE_SETTING_KEY），
 * 本 payload 只负责 flag 回退时 legacy 侧不恢复旧 tab；值内标记可能被
 * legacy 写路径覆写，不作为屏障依赖。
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
