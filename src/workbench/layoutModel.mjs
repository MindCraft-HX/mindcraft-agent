// 布局版本史：1 = 边界8 前（ensureSecondary 写盘默认 0.62/0.38）；
// 2 = 50/50 默认 + 版本化旧默认迁移（边界12-③，见 normalizeLayout）。
// v1 持久化载荷仍接受（迁移后输出 v2）；其余版本一律回退默认布局。
export const WORKBENCH_LAYOUT_VERSION = 2
export const LEGACY_LAYOUT_VERSION = 1
export const PRIMARY_GROUP_ID = 'group-primary'
export const SECONDARY_GROUP_ID = 'group-secondary'
export const MAX_WORKBENCH_ITEMS = 20

// 模块级分页（边界6c）：item 只有 singleton 模块类型——文件级 document 类型
// 随模块级收敛退役（文档模块内部的文件 tab 由 mdViewer 自持 openDocTabs）。
// 旧持久化布局里的 document:* item 在 normalize 时按未知类型丢弃。
// 受管 Web 应用（交接 §4）：新增多实例 'webapp' 类型——itemId 形如
// webapp:<workspaceId>，一个受管应用实例一个 item，close 即真实移除。
const ITEM_TYPES = new Set(['agent', 'chat', 'document-home', 'web-preview', 'webapp'])
const SINGLETON_ITEM_IDS = new Set(['agent:codehub', 'chat:simple', 'document:home', 'web:preview'])
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const WEBAPP_ITEM_PREFIX = 'webapp:'

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function uniqueStrings(values, limit = MAX_WORKBENCH_ITEMS) {
  const result = []
  const seen = new Set()
  for (const value of Array.isArray(values) ? values : []) {
    if (typeof value !== 'string' || !value || seen.has(value)) continue
    seen.add(value)
    result.push(value)
    if (result.length >= limit) break
  }
  return result
}

function clampSize(value, fallback) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.min(0.8, Math.max(0.2, numeric))
}

function isSafeItemId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 && !UNSAFE_OBJECT_KEYS.has(value)
}

function normalizeItem(itemId, raw) {
  if (!isSafeItemId(itemId) || !raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (!ITEM_TYPES.has(raw.type)) return null
  // webapp 是多实例类型：itemId 必须是 webapp:<workspaceId> 形态（前缀 +
  // 非空小写 slug 段；深度校验在 workspaceIdentity，此处做持久化防线）。
  if (raw.type === 'webapp' && !/^webapp:[a-z0-9][a-z0-9-]{0,63}$/.test(itemId)) return null

  const item = { type: raw.type }
  if (raw.singleton === true) item.singleton = true
  if (typeof raw.resourceId === 'string' && raw.resourceId.length <= 1024) item.resourceId = raw.resourceId
  if (typeof raw.workspaceKey === 'string' && raw.workspaceKey.length <= 1024) item.workspaceKey = raw.workspaceKey
  return item
}

// Registry (workbenchRegistry.mjs) reuses this single allowlist for
// serialize/restore instead of growing a second schema source.
export { normalizeItem as normalizeLayoutItem }

function defaultGroup(id, size, itemIds = []) {
  return {
    id,
    size,
    activeItemId: itemIds[0] || null,
    itemIds,
  }
}

export function createDefaultLayout() {
  return {
    version: WORKBENCH_LAYOUT_VERSION,
    revision: 0,
    orientation: 'horizontal',
    activeGroupId: PRIMARY_GROUP_ID,
    groups: [defaultGroup(PRIMARY_GROUP_ID, 1, ['agent:codehub'])],
    items: {
      'agent:codehub': { type: 'agent', singleton: true },
    },
    inputDock: { expandedSizePx: 420 },
  }
}

export function normalizeLayout(raw) {
  const fallback = createDefaultLayout()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
    || (raw.version !== WORKBENCH_LAYOUT_VERSION && raw.version !== LEGACY_LAYOUT_VERSION)) return fallback

  // Dangerous keys are rejected before assignment, so a JSON-shaped object is safe here.
  const items = {}
  const rawItems = raw.items && typeof raw.items === 'object' && !Array.isArray(raw.items) ? raw.items : {}
  for (const [itemId, item] of Object.entries(rawItems)) {
    const normalized = normalizeItem(itemId, item)
    if (!normalized) continue
    items[itemId] = normalized
    if (Object.keys(items).length >= MAX_WORKBENCH_ITEMS) break
  }

  if (!items['agent:codehub']) items['agent:codehub'] = { type: 'agent', singleton: true }

  const validIds = new Set(Object.keys(items))
  const rawGroups = Array.isArray(raw.groups) ? raw.groups : []
  const byId = new Map(rawGroups.filter(group => group && typeof group === 'object').map(group => [group.id, group]))
  const primaryRaw = byId.get(PRIMARY_GROUP_ID)
  const secondaryRaw = byId.get(SECONDARY_GROUP_ID)
  const claimed = new Set()

  function normalizeGroup(id, size, source) {
    const itemIds = uniqueStrings(source?.itemIds).filter(itemId => validIds.has(itemId) && !claimed.has(itemId))
    itemIds.forEach(itemId => claimed.add(itemId))
    const activeItemId = itemIds.includes(source?.activeItemId) ? source.activeItemId : itemIds[0] || null
    return { id, size: clampSize(source?.size, size), activeItemId, itemIds }
  }

  const primary = normalizeGroup(PRIMARY_GROUP_ID, 1, primaryRaw)
  if (!primary.itemIds.includes('agent:codehub')) {
    primary.itemIds.unshift('agent:codehub')
    claimed.add('agent:codehub')
    if (!primary.activeItemId) primary.activeItemId = 'agent:codehub'
  }
  const secondary = normalizeGroup(SECONDARY_GROUP_ID, 0.5, secondaryRaw)
  const groups = [primary]
  if (secondary.itemIds.length) {
    // 旧默认值迁移（边界9 值判定 → 边界12-③ 版本判定）：边界8 前
    // ensureSecondary 写盘的 0.62/0.38 是"主辅"开局比例，边界8 已改为
    // VSCode 口径 50/50；persisted 旧值在 clamp 带内会被原样保留，老用户
    // 永远看不到新默认。评审修复（边界12-③）：不再用"精确等于常量对"推断
    // "从未手动调整"——splitter 可以拖出精确同一浮点对
    // （0.5+120/1000===0.62、1-0.62===0.38，整数像素在常见窗口宽度可达），
    // 值判定会把用户手动拖的 62/38 静默弹回 50/50。改为只迁移 version 1
    // 载荷（版本=来源证明）：v2 起写盘的精确对就是用户手动值，原样保留。
    const legacyDefaultSizes = raw.version === LEGACY_LAYOUT_VERSION
      && primaryRaw?.size === 0.62 && secondaryRaw?.size === 0.38
    primary.size = legacyDefaultSizes ? 0.5 : clampSize(primaryRaw?.size, 0.5)
    if (legacyDefaultSizes) secondary.size = 0.5
    groups.push(secondary)
  } else {
    primary.size = 1
  }

  const activeGroupId = groups.some(group => group.id === raw.activeGroupId)
    ? raw.activeGroupId
    : PRIMARY_GROUP_ID
  // 旧持久化布局可能 agent 不在首位（分区规则前的数据），防御性归位
  for (const group of groups) enforceAgentFirst(group)
  const expandedSizePx = Math.min(900, Math.max(240, Number(raw.inputDock?.expandedSizePx) || 420))

  return {
    version: WORKBENCH_LAYOUT_VERSION,
    revision: Number.isSafeInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0,
    orientation: 'horizontal',
    activeGroupId,
    groups,
    items,
    inputDock: { expandedSizePx },
  }
}

// Main process uses this through a narrow IPC adapter before persisting a
// renderer descriptor. Normalization also drops unsafe or oversized entries.
export function validatePersistedLayout(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
    || (raw.version !== WORKBENCH_LAYOUT_VERSION && raw.version !== LEGACY_LAYOUT_VERSION)) {
    return null
  }
  return normalizeLayout(raw)
}

function nextLayout(layout) {
  const next = clone(normalizeLayout(layout))
  next.revision += 1
  return next
}

function getGroup(layout, groupId) {
  return layout.groups.find(group => group.id === groupId) || null
}

function itemGroup(layout, itemId) {
  return layout.groups.find(group => group.itemIds.includes(itemId)) || null
}

function ensureSecondary(layout) {
  let group = getGroup(layout, SECONDARY_GROUP_ID)
  if (group) return group
  const primary = getGroup(layout, PRIMARY_GROUP_ID)
  // 分屏默认 50/50（边界8：VSCode 口径——左右等宽开局，用户再拖 splitter 调整）
  primary.size = 0.5
  group = defaultGroup(SECONDARY_GROUP_ID, 0.5)
  layout.groups.push(group)
  return group
}

function mergeSecondary(layout) {
  const secondary = getGroup(layout, SECONDARY_GROUP_ID)
  if (!secondary || secondary.itemIds.length) return
  layout.groups = layout.groups.filter(group => group.id !== SECONDARY_GROUP_ID)
  const primary = getGroup(layout, PRIMARY_GROUP_ID)
  primary.size = 1
  layout.activeGroupId = PRIMARY_GROUP_ID
}

// 主辅分区：agent 恒为所在 group 的首个 item（strip 左侧固定 agent 区，
// 文档/聊天等辅助分页永远排在它后面，新开分页不插进 agent 区）
function enforceAgentFirst(group) {
  const index = group.itemIds.indexOf('agent:codehub')
  if (index > 0) {
    group.itemIds.splice(index, 1)
    group.itemIds.unshift('agent:codehub')
  }
}

/**
 * 打开预检（设计 290：20 item 上限，达到上限必须明确提示，不做静默 LRU）。
 * 返回 null 表示可打开；否则返回阻断原因：
 * - 'invalid-item'：itemId/descriptor 不合法
 * - 'items-limit'：总 item 数达 MAX_WORKBENCH_ITEMS
 * 已存在 item 的再激活永不阻断。openItem 与调用方共用同一预检，避免双口径。
 */
export function openItemBlockReason(layout, itemId, rawItem) {
  if (!isSafeItemId(itemId)) return 'invalid-item'
  const item = normalizeItem(itemId, rawItem)
  if (!item) return 'invalid-item'
  const normalized = normalizeLayout(layout)
  const existing = normalized.items[itemId]
  if (existing) return existing.type === item.type ? null : 'invalid-item'
  if (Object.keys(normalized.items).length >= MAX_WORKBENCH_ITEMS) return 'items-limit'
  return null
}

export function openItem(layout, itemId, item, { target = 'active' } = {}) {
  if (openItemBlockReason(layout, itemId, item)) return normalizeLayout(layout)
  const normalizedItem = normalizeItem(itemId, item)
  // 已打开且已是 active（所在 group 也是 activeGroup）：纯回声，不 bump revision。
  // tab strip 点击激活走此路径，避免重复持久化。
  const current = normalizeLayout(layout)
  const currentGroup = itemGroup(current, itemId)
  if (currentGroup && currentGroup.activeItemId === itemId && current.activeGroupId === currentGroup.id) {
    return current
  }
  const next = nextLayout(layout)
  const existingItem = next.items[itemId]
  next.items[itemId] = existingItem || normalizedItem

  const existingGroup = itemGroup(next, itemId)
  if (existingGroup) {
    next.activeGroupId = existingGroup.id
    existingGroup.activeItemId = itemId
    return next
  }

  const group = target === 'beside'
    ? ensureSecondary(next)
    : (getGroup(next, next.activeGroupId) || getGroup(next, PRIMARY_GROUP_ID))
  group.itemIds.push(itemId)
  group.activeItemId = itemId
  next.activeGroupId = group.id
  return next
}

export function moveItem(layout, itemId, targetGroupId) {
  const next = nextLayout(layout)
  if (targetGroupId !== PRIMARY_GROUP_ID && targetGroupId !== SECONDARY_GROUP_ID) return normalizeLayout(layout)
  const source = itemGroup(next, itemId)
  if (!source || source.id === targetGroupId) return normalizeLayout(layout)
  const target = targetGroupId === SECONDARY_GROUP_ID ? ensureSecondary(next) : getGroup(next, PRIMARY_GROUP_ID)
  if (source.itemIds.length === 1 && source.id === PRIMARY_GROUP_ID) return normalizeLayout(layout)

  source.itemIds = source.itemIds.filter(id => id !== itemId)
  source.activeItemId = source.itemIds.includes(source.activeItemId) ? source.activeItemId : source.itemIds[0] || null
  // 主辅分区：agent 跨组移动落在目标组首位，其余 item 追加队尾
  if (itemId === 'agent:codehub') target.itemIds.unshift(itemId)
  else target.itemIds.push(itemId)
  target.activeItemId = itemId
  next.activeGroupId = target.id
  mergeSecondary(next)
  return next
}

function removeItemRef(layout, itemId) {
  const next = nextLayout(layout)
  const group = itemGroup(next, itemId)
  if (!group) return normalizeLayout(layout)

  group.itemIds = group.itemIds.filter(id => id !== itemId)
  group.activeItemId = group.itemIds.includes(group.activeItemId) ? group.activeItemId : group.itemIds[0] || null
  delete next.items[itemId]
  if (group.id === PRIMARY_GROUP_ID && !group.itemIds.length) {
    // primary 不得为空：agent surface 回填回家（恒为首位，主辅分区）。
    // agent 是唯一 singleton，若它当前在 secondary，必须先摘除，
    // 否则同一 itemId 会同时出现在两组。
    const agentOwner = itemGroup(next, 'agent:codehub')
    if (agentOwner && agentOwner.id !== PRIMARY_GROUP_ID) {
      agentOwner.itemIds = agentOwner.itemIds.filter(id => id !== 'agent:codehub')
      agentOwner.activeItemId = agentOwner.itemIds.includes(agentOwner.activeItemId) ? agentOwner.activeItemId : agentOwner.itemIds[0] || null
    }
    group.itemIds.unshift('agent:codehub')
    group.activeItemId = 'agent:codehub'
  }
  mergeSecondary(next)
  return next
}

export function closeItem(layout, itemId) {
  if (SINGLETON_ITEM_IDS.has(itemId)) return normalizeLayout(layout)
  return removeItemRef(layout, itemId)
}

// 隐藏语义（设计 3.1）：resident singleton（chat:simple、document:home）
// 关闭 tab 仅从布局移除引用，业务实例与进行中的 stream 由 UI host 保留；
// 重新打开时按同 itemId 重建 descriptor 并复用实例。与 closeItem 的区别
// 仅在于允许 singleton；agent:codehub 不提供关闭入口，不经此路径。
export function hideItem(layout, itemId) {
  if (itemId === 'agent:codehub') return normalizeLayout(layout)
  return removeItemRef(layout, itemId)
}

export function mergeSecondaryGroup(layout) {
  const next = nextLayout(layout)
  const primary = getGroup(next, PRIMARY_GROUP_ID)
  const secondary = getGroup(next, SECONDARY_GROUP_ID)
  if (!secondary) return normalizeLayout(layout)
  primary.itemIds.push(...secondary.itemIds.filter(itemId => !primary.itemIds.includes(itemId)))
  enforceAgentFirst(primary) // agent 从 secondary 合回时不落在队尾
  primary.activeItemId = secondary.activeItemId || primary.activeItemId
  next.groups = [primary]
  primary.size = 1
  next.activeGroupId = PRIMARY_GROUP_ID
  return next
}

// T5：input dock 展开高度偏好（设计 8.1：descriptor 唯一持久化的 dock
// 字段；mode/expanded 运行态不进布局）。钳制边界与 layoutSchema 一致。
export function setInputDockExpandedSize(layout, px) {
  const normalized = normalizeLayout(layout)
  const numeric = Number(px)
  if (!Number.isFinite(numeric)) return normalized
  const clamped = Math.min(900, Math.max(240, Math.round(numeric)))
  if (clamped === normalized.inputDock.expandedSizePx) return normalized
  const next = nextLayout(normalized)
  next.inputDock = { expandedSizePx: clamped }
  return next
}

// Splitter resize: only meaningful with two visible groups. Single-group
// layouts stay at size 1 (no-op). Sizes are clamped to the 0.2–0.8 band both
// here and again by normalizeLayout at persistence time.
export function resizeGroups(layout, primarySize) {
  const normalized = normalizeLayout(layout)
  const secondary = getGroup(normalized, SECONDARY_GROUP_ID)
  if (!secondary) return normalized
  const numeric = Number(primarySize)
  if (!Number.isFinite(numeric)) return normalized
  const next = nextLayout(normalized)
  const primary = getGroup(next, PRIMARY_GROUP_ID)
  const size = clampSize(numeric, primary.size)
  primary.size = size
  getGroup(next, SECONDARY_GROUP_ID).size = clampSize(1 - size, 0.5)
  return next
}

export function resolveSurfaceStates(layout, { isParked = false } = {}) {
  const normalized = normalizeLayout(layout)
  const states = {}
  for (const group of normalized.groups) {
    for (const itemId of group.itemIds) {
      states[itemId] = {
        visible: !isParked || group.id === PRIMARY_GROUP_ID,
        active: !isParked && normalized.activeGroupId === group.id && group.activeItemId === itemId,
        groupId: group.id,
      }
    }
  }
  return states
}
