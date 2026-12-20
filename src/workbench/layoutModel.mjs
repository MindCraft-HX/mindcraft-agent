// 布局版本史：1 = 边界8 前（ensureSecondary 写盘默认 0.62/0.38）；
// 2 = 50/50 默认 + 版本化旧默认迁移（边界12-③）；
// 3 = 专注分栏首发（ui.splitMode 可为 auto，由 secondary 内容推断）；
// 4 = 三种显式分屏模式（single/focus/standard）持久化 + 模式/比例/侧栏独立记忆。
// 旧版本载荷（v1/v2/v3）仍接受并迁移输出 v4；其余版本一律回退默认布局。
export const WORKBENCH_LAYOUT_VERSION = 4
export const LEGACY_LAYOUT_VERSION = 1
export const PREVIOUS_LAYOUT_VERSION = 2
export const V3_LAYOUT_VERSION = 3
export const PRIMARY_GROUP_ID = 'group-primary'
export const SECONDARY_GROUP_ID = 'group-secondary'
export const MAX_WORKBENCH_ITEMS = 20

// 专注分栏（内容优先）：secondary 激活文档模块 / 浏览器预览时默认 30/70，
// 分隔条可拖范围 15%–75%；标准分屏保持 50/50 与 20%–80% 旧范围。
export const FOCUS_SPLIT_PRIMARY_SIZE = 0.3
export const FOCUS_SPLIT_MIN_PRIMARY = 0.15
export const FOCUS_SPLIT_MAX_PRIMARY = 0.75
export const STANDARD_SPLIT_PRIMARY_SIZE = 0.5
export const STANDARD_SPLIT_MIN_PRIMARY = 0.2
export const STANDARD_SPLIT_MAX_PRIMARY = 0.8
// normalize / schema 的持久化通用带宽：必须容纳专注分栏 15%–75% 与标准
// 分屏 20%–80%（含 secondary = 1-primary 的互补值 0.85）。
const PERSISTED_MIN_SIZE = 0.15
const PERSISTED_MAX_SIZE = 0.85
export const SPLIT_MODES = Object.freeze({
  SINGLE: 'single',
  FOCUS: 'focus',
  STANDARD: 'standard',
})
export const AGENT_SIDEBAR_MODES = Object.freeze({ AUTO: 'auto', COLLAPSED: 'collapsed', EXPANDED: 'expanded' })
export const FOCUS_SPLIT_ITEM_IDS = Object.freeze(['document:home', 'web:preview'])
const FOCUS_SPLIT_ITEM_SET = new Set(FOCUS_SPLIT_ITEM_IDS)

// 模块级分页（边界6c）：item 只有 singleton 模块类型——文件级 document 类型
// 随模块级收敛退役（文档模块内部的文件 tab 由 mdViewer 自持 openDocTabs）。
// 旧持久化布局里的 document:* item 在 normalize 时按未知类型丢弃。
const ITEM_TYPES = new Set(['agent', 'chat', 'document-home', 'web-preview'])
const SINGLETON_ITEM_IDS = new Set(['agent:codehub', 'chat:simple', 'document:home', 'web:preview'])
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const ACCEPTED_VERSIONS = new Set([WORKBENCH_LAYOUT_VERSION, V3_LAYOUT_VERSION, PREVIOUS_LAYOUT_VERSION, LEGACY_LAYOUT_VERSION])
const VALID_SPLIT_MODES = new Set(Object.values(SPLIT_MODES))
const VALID_SIDEBAR_MODES = new Set(Object.values(AGENT_SIDEBAR_MODES))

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

function clampSize(value, fallback, min = PERSISTED_MIN_SIZE, max = PERSISTED_MAX_SIZE) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.min(max, Math.max(min, numeric))
}

function isSafeItemId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 && !UNSAFE_OBJECT_KEYS.has(value)
}

export function isFocusSplitItemId(itemId) {
  return typeof itemId === 'string' && FOCUS_SPLIT_ITEM_SET.has(itemId)
}

function normalizeItem(itemId, raw) {
  if (!isSafeItemId(itemId) || !raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (!ITEM_TYPES.has(raw.type)) return null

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

function defaultUi() {
  return {
    splitMode: SPLIT_MODES.SINGLE,
    agentSidebar: AGENT_SIDEBAR_MODES.AUTO,
    manualRatio: false,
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
    ui: defaultUi(),
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeUi(raw, { hadSecondary, rawVersion, primarySize, secondarySize }) {
  const rawUi = isPlainObject(raw) ? raw : {}
  // 三种显式模式：旧布局/无记录时按合理默认——单组 = 单屏；
  // 已有 secondary 但从未显式选择专注分栏 = 标准分屏（绝不按 secondary 内容推断 focus）。
  let splitMode
  if (!hadSecondary) splitMode = SPLIT_MODES.SINGLE
  else if (VALID_SPLIT_MODES.has(rawUi.splitMode)) splitMode = rawUi.splitMode
  else splitMode = SPLIT_MODES.STANDARD
  const agentSidebar = VALID_SIDEBAR_MODES.has(rawUi.agentSidebar) ? rawUi.agentSidebar : AGENT_SIDEBAR_MODES.AUTO
  let manualRatio
  if (typeof rawUi.manualRatio === 'boolean') {
    manualRatio = rawUi.manualRatio
  } else if (hadSecondary && rawVersion <= PREVIOUS_LAYOUT_VERSION) {
    // v1/v2 载荷没有 manualRatio 标记：非默认 50/50 的比例视为用户手动值，
    // 迁移后不得被新布局覆盖；恰好 50/50 视为旧默认，允许标准 50/50 生效。
    manualRatio = !(
      Math.abs(primarySize - STANDARD_SPLIT_PRIMARY_SIZE) < 1e-6
      && Math.abs(secondarySize - STANDARD_SPLIT_PRIMARY_SIZE) < 1e-6
    )
  } else {
    manualRatio = false
  }
  return { splitMode, agentSidebar, manualRatio }
}

export function normalizeLayout(raw) {
  const fallback = createDefaultLayout()
  if (!isPlainObject(raw) || !ACCEPTED_VERSIONS.has(raw.version)) return fallback

  // Dangerous keys are rejected before assignment, so a JSON-shaped object is safe here.
  const items = {}
  const rawItems = isPlainObject(raw.items) ? raw.items : {}
  for (const [itemId, item] of Object.entries(rawItems)) {
    const normalized = normalizeItem(itemId, item)
    if (!normalized) continue
    items[itemId] = normalized
    if (Object.keys(items).length >= MAX_WORKBENCH_ITEMS) break
  }

  if (!items['agent:codehub']) items['agent:codehub'] = { type: 'agent', singleton: true }

  const validIds = new Set(Object.keys(items))
  const rawGroups = Array.isArray(raw.groups) ? raw.groups : []
  const byId = new Map(rawGroups.filter(group => isPlainObject(group)).map(group => [group.id, group]))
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
  let hadSecondary = false
  if (secondary.itemIds.length) {
    hadSecondary = true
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
  const ui = normalizeUi(raw.ui, {
    hadSecondary,
    rawVersion: raw.version,
    primarySize: primary.size,
    secondarySize: secondary.size,
  })

  const layout = {
    version: WORKBENCH_LAYOUT_VERSION,
    revision: Number.isSafeInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0,
    orientation: 'horizontal',
    activeGroupId,
    groups,
    items,
    inputDock: { expandedSizePx },
    ui,
  }
  // 显式模式 + 非手动比例时套用该模式预设（专注 30/70、标准 50/50）；
  // 单屏只记忆模式不改比例；manualRatio=true 的用户拖拽值原样保留。
  applyModePreset(layout)
  return layout
}

// Main process uses this through a narrow IPC adapter before persisting a
// renderer descriptor. Normalization also drops unsafe or oversized entries.
export function validatePersistedLayout(raw) {
  if (!isPlainObject(raw) || !ACCEPTED_VERSIONS.has(raw.version)) {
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

/**
 * 有效分屏模式（UI / 拖拽范围 / 侧栏折叠共用）：
 * - 单组布局、显式单屏（持久化）或 maximizedGroupId 临时最大化 → 'single'
 * - 两侧布局：显式 focus → 'focus'，其余 → 'standard'
 * 不再依据 secondary 激活项推断专注分栏：模式只由用户选择/显式迁移决定。
 */
export function effectiveSplitMode(layout, { maximizedGroupId = null } = {}) {
  const normalized = normalizeLayout(layout)
  if (normalized.groups.length < 2) return SPLIT_MODES.SINGLE
  if (maximizedGroupId || normalized.ui.splitMode === SPLIT_MODES.SINGLE) return SPLIT_MODES.SINGLE
  return normalized.ui.splitMode === SPLIT_MODES.FOCUS ? SPLIT_MODES.FOCUS : SPLIT_MODES.STANDARD
}

export function isFocusSplitActive(layout, { maximizedGroupId = null } = {}) {
  return effectiveSplitMode(layout, { maximizedGroupId }) === SPLIT_MODES.FOCUS
}

// 仅显式 focus/standard 且非手动比例时套用预设；单屏（即使有两个 group）
// 保持左右比例原样，切回分屏时继续使用记忆的比例。
function applyModePreset(layout) {
  if (layout.groups.length < 2 || layout.ui?.manualRatio) return false
  const mode = layout.ui?.splitMode
  if (mode !== SPLIT_MODES.FOCUS && mode !== SPLIT_MODES.STANDARD) return false
  const primary = getGroup(layout, PRIMARY_GROUP_ID)
  const secondary = getGroup(layout, SECONDARY_GROUP_ID)
  if (!primary || !secondary) return false
  const target = mode === SPLIT_MODES.FOCUS ? FOCUS_SPLIT_PRIMARY_SIZE : STANDARD_SPLIT_PRIMARY_SIZE
  if (Math.abs(primary.size - target) < 1e-6 && Math.abs(secondary.size - (1 - target)) < 1e-6) return false
  primary.size = target
  secondary.size = 1 - target
  return true
}

// 分组结构/激活归属变化后同步模式：
// - 只剩一个 group → 单屏；
// - 之前是单屏（含默认单 group）且本次激活切到另一 group → 退出单屏：
//   secondary 激活文档/浏览器 = 专注分栏，其余 = 标准分屏；
// - 其余保持用户选择，仅按模式预设校正非手动比例。
function syncModeAfterGroupChange(next, previousSplitMode, previousActiveGroupId, previousGroupCount) {
  if (next.groups.length < 2) {
    next.ui.splitMode = SPLIT_MODES.SINGLE
    return
  }
  if (previousSplitMode === SPLIT_MODES.SINGLE) {
    const leftSinglePane = previousGroupCount < 2 || next.activeGroupId !== previousActiveGroupId
    if (leftSinglePane) {
      const secondary = getGroup(next, SECONDARY_GROUP_ID)
      next.ui.splitMode = secondary && isFocusSplitItemId(secondary.activeItemId)
        ? SPLIT_MODES.FOCUS
        : SPLIT_MODES.STANDARD
    }
  }
  applyModePreset(next)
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
  // tab strip 点击激活走此路径，避免重复持久化。例外：当前显式模式的预设比例
  // 尚未套用（且非手动比例）时校正并 bump。
  const current = normalizeLayout(layout)
  const previousMode = current.ui.splitMode
  const previousActive = current.activeGroupId
  const previousGroupCount = current.groups.length
  const currentGroup = itemGroup(current, itemId)
  if (currentGroup && currentGroup.activeItemId === itemId && current.activeGroupId === currentGroup.id) {
    const echo = clone(current)
    if (applyModePreset(echo)) {
      echo.revision = current.revision + 1
      return echo
    }
    return current
  }
  const next = nextLayout(layout)
  const existingItem = next.items[itemId]
  next.items[itemId] = existingItem || normalizedItem

  const existingGroup = itemGroup(next, itemId)
  if (existingGroup) {
    next.activeGroupId = existingGroup.id
    existingGroup.activeItemId = itemId
    syncModeAfterGroupChange(next, previousMode, previousActive, previousGroupCount)
    return next
  }

  const group = target === 'beside'
    ? ensureSecondary(next)
    : (getGroup(next, next.activeGroupId) || getGroup(next, PRIMARY_GROUP_ID))
  group.itemIds.push(itemId)
  group.activeItemId = itemId
  next.activeGroupId = group.id
  syncModeAfterGroupChange(next, previousMode, previousActive, previousGroupCount)
  return next
}

export function moveItem(layout, itemId, targetGroupId) {
  const current = normalizeLayout(layout)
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
  syncModeAfterGroupChange(next, current.ui.splitMode, current.activeGroupId, current.groups.length)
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
  if (next.groups.length < 2) next.ui.splitMode = SPLIT_MODES.SINGLE
  else applyModePreset(next)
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
  next.ui.splitMode = SPLIT_MODES.SINGLE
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
// layouts stay at size 1 (no-op). Focus split clamps to 0.15–0.75; standard
// split keeps the 0.2–0.8 band. Manual drag sets ui.manualRatio so automatic
// focus/standard defaults never overwrite a user-dragged ratio.
export function resizeGroups(layout, primarySize) {
  const normalized = normalizeLayout(layout)
  const secondary = getGroup(normalized, SECONDARY_GROUP_ID)
  if (!secondary) return normalized
  const numeric = Number(primarySize)
  if (!Number.isFinite(numeric)) return normalized
  const focus = normalized.ui.splitMode === SPLIT_MODES.FOCUS
  const min = focus ? FOCUS_SPLIT_MIN_PRIMARY : STANDARD_SPLIT_MIN_PRIMARY
  const max = focus ? FOCUS_SPLIT_MAX_PRIMARY : STANDARD_SPLIT_MAX_PRIMARY
  const next = nextLayout(normalized)
  const primary = getGroup(next, PRIMARY_GROUP_ID)
  const size = Math.min(max, Math.max(min, numeric))
  primary.size = size
  getGroup(next, SECONDARY_GROUP_ID).size = 1 - size
  next.ui.manualRatio = true
  return next
}

/**
 * 显式切换分屏模式（single/focus/standard）。
 * - single 仅切换模式，不改 group 比例/手动比例（切回分屏可恢复记忆的比例）；
 * - focus/standard 在未手动拖拽（manualRatio=false）时套用预设 30/70 或 50/50；
 *   用户手动拖过的比例保持不变（模式与比例分开记忆）；
 * - 单组布局只能为 single。
 */
export function setSplitMode(layout, mode) {
  const normalized = normalizeLayout(layout)
  if (!VALID_SPLIT_MODES.has(mode)) return normalized
  const twoGroups = normalized.groups.length > 1
  if (!twoGroups && mode !== SPLIT_MODES.SINGLE) return normalized
  const nextMode = twoGroups ? mode : SPLIT_MODES.SINGLE
  if (normalized.ui.splitMode === nextMode) {
    const echo = clone(normalized)
    if (!applyModePreset(echo)) return normalized
    echo.revision = normalized.revision + 1
    return echo
  }
  const next = nextLayout(normalized)
  next.ui.splitMode = nextMode
  applyModePreset(next)
  return next
}

/** Agent 会话侧栏（HistorySidebar）折叠偏好：auto 跟随专注分栏自动折叠。 */
export function setAgentSidebarMode(layout, mode) {
  const normalized = normalizeLayout(layout)
  if (!VALID_SIDEBAR_MODES.has(mode)) return normalized
  if (normalized.ui.agentSidebar === mode) return normalized
  const next = nextLayout(normalized)
  next.ui.agentSidebar = mode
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
