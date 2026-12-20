'use strict'

// 与 renderer layoutModel 同口径（布局 v5）：v5 = 当前版本（三态
// ui.layoutMode = agent/split/content + 强不变式 primary 只有 agent:codehub）；
// v1/v2/v3/v4 = 旧载荷，仍接受并原样透传版本号——迁移由 renderer 的
// normalizeLayout 完成，main 不改写版本，否则 v5 写盘会被校验拒绝。
// 历史 v4 standard/single/focus、v3 auto 必须可通过校验，避免旧盘文件在
// main load 时被拒而回落 last-known-good/default。
const VERSION = 5
const LEGACY_VERSIONS = new Set([1, 2, 3, 4])
const PRIMARY_GROUP_ID = 'group-primary'
const SECONDARY_GROUP_ID = 'group-secondary'
const AGENT_ITEM_ID = 'agent:codehub'
const ITEM_TYPES = new Set(['agent', 'chat', 'document-home', 'web-preview'])
// v5 输出枚举。
const LAYOUT_MODES = new Set(['agent', 'split', 'content'])
// 旧载荷输入兼容集合（v3 auto、v4 single/focus/standard）。
const LEGACY_SPLIT_MODES = new Set(['auto', 'single', 'focus', 'standard'])
const AGENT_SIDEBAR_MODES = new Set(['auto', 'collapsed', 'expanded'])
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
// 分栏允许 primary 低至 15%（secondary 互补 85%）。
const MIN_GROUP_SIZE = 0.15
const MAX_SECONDARY_SIZE = 0.85

function safeString(value, limit = 1024) {
  return typeof value === 'string' && value.length > 0 && value.length <= limit && !UNSAFE_KEYS.has(value)
}

function validateItem(itemId, raw) {
  if (!safeString(itemId) || !raw || typeof raw !== 'object' || Array.isArray(raw) || !ITEM_TYPES.has(raw.type)) return null
  const item = { type: raw.type }
  if (raw.singleton === true) item.singleton = true
  if (safeString(raw.resourceId)) item.resourceId = raw.resourceId
  if (safeString(raw.workspaceKey)) item.workspaceKey = raw.workspaceKey
  return item
}

function validateGroup(raw, expectedId, itemIds) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.id !== expectedId) return null
  const maxSize = expectedId === PRIMARY_GROUP_ID ? 1 : MAX_SECONDARY_SIZE
  if (!Number.isFinite(raw.size) || raw.size < MIN_GROUP_SIZE || raw.size > maxSize || !Array.isArray(raw.itemIds)) return null
  const ids = []
  for (const itemId of raw.itemIds) {
    if (!safeString(itemId) || !itemIds.has(itemId) || ids.includes(itemId)) return null
    ids.push(itemId)
  }
  if (ids.length > 20 || (raw.activeItemId !== null && !ids.includes(raw.activeItemId))) return null
  return { id: expectedId, size: raw.size, activeItemId: raw.activeItemId, itemIds: ids }
}

function validateUi(raw, version) {
  if (version >= VERSION) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const layoutMode = raw.layoutMode
    const agentSidebar = raw.agentSidebar === undefined ? 'auto' : raw.agentSidebar
    const manualRatio = raw.manualRatio === undefined ? false : raw.manualRatio
    if (!LAYOUT_MODES.has(layoutMode)) return null
    if (!AGENT_SIDEBAR_MODES.has(agentSidebar)) return null
    if (typeof manualRatio !== 'boolean') return null
    return { layoutMode, agentSidebar, manualRatio }
  }
  if (raw === undefined) return undefined
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const splitMode = raw.splitMode === undefined ? (version >= 4 ? 'single' : 'auto') : raw.splitMode
  const agentSidebar = raw.agentSidebar === undefined ? 'auto' : raw.agentSidebar
  const manualRatio = raw.manualRatio === undefined ? false : raw.manualRatio
  if (!LEGACY_SPLIT_MODES.has(splitMode)) return null
  if (version === 4 && splitMode === 'auto') return null
  if (!AGENT_SIDEBAR_MODES.has(agentSidebar)) return null
  if (typeof manualRatio !== 'boolean') return null
  return { splitMode, agentSidebar, manualRatio }
}

/** Strict main-process schema for persisted renderer descriptors. */
function validateWorkbenchLayout(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
    || (raw.version !== VERSION && !LEGACY_VERSIONS.has(raw.version)) || raw.orientation !== 'horizontal') return null
  if (!Number.isSafeInteger(raw.revision) || raw.revision < 0 || !raw.items || typeof raw.items !== 'object' || Array.isArray(raw.items)) return null
  if (!Array.isArray(raw.groups) || raw.groups.length < 1 || raw.groups.length > 2) return null
  if (!raw.inputDock || !Number.isFinite(raw.inputDock.expandedSizePx) || raw.inputDock.expandedSizePx < 240 || raw.inputDock.expandedSizePx > 900) return null

  const items = {}
  for (const [itemId, item] of Object.entries(raw.items)) {
    const normalized = validateItem(itemId, item)
    if (!normalized || Object.keys(items).length >= 20) return null
    items[itemId] = normalized
  }
  if (!items[AGENT_ITEM_ID] || items[AGENT_ITEM_ID].type !== 'agent') return null

  const itemIds = new Set(Object.keys(items))
  const primary = validateGroup(raw.groups[0], PRIMARY_GROUP_ID, itemIds)
  const secondary = raw.groups.length === 2 ? validateGroup(raw.groups[1], SECONDARY_GROUP_ID, itemIds) : null
  if (!primary || (raw.groups.length === 2 && (!secondary || secondary.itemIds.length === 0))) return null
  if (!primary.itemIds.includes(AGENT_ITEM_ID)) return null
  // v5 强不变式：primary 只允许 agent:codehub，内容模块统一在 secondary。
  if (raw.version === VERSION) {
    if (primary.itemIds.length !== 1 || primary.itemIds[0] !== AGENT_ITEM_ID) return null
    if (primary.activeItemId !== AGENT_ITEM_ID) return null
  }
  const claimed = new Set(primary.itemIds)
  if (secondary && secondary.itemIds.some(itemId => claimed.has(itemId))) return null
  if (claimed.size + (secondary ? secondary.itemIds.length : 0) !== itemIds.size) return null
  if (raw.activeGroupId !== PRIMARY_GROUP_ID && (!secondary || raw.activeGroupId !== SECONDARY_GROUP_ID)) return null

  const ui = validateUi(raw.ui, raw.version)
  if (ui === null) return null

  if (raw.version === VERSION) {
    if (ui.layoutMode === 'agent' && raw.activeGroupId !== PRIMARY_GROUP_ID) return null
    if (ui.layoutMode === 'content' && (!secondary || raw.activeGroupId !== SECONDARY_GROUP_ID)) return null
    if (ui.layoutMode === 'split' && !secondary) return null
  }

  const layout = {
    version: raw.version,
    revision: raw.revision,
    orientation: 'horizontal',
    activeGroupId: raw.activeGroupId,
    groups: secondary ? [primary, secondary] : [primary],
    items,
    inputDock: { expandedSizePx: raw.inputDock.expandedSizePx },
  }
  if (ui !== undefined) layout.ui = ui
  return layout
}

module.exports = { validateWorkbenchLayout }
