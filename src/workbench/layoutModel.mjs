// 布局版本史：1 = 边界8 前（ensureSecondary 写盘默认 0.62/0.38）；
// 2 = 50/50 默认 + 版本化旧默认迁移（边界12-③）；
// 3 = 专注分栏（内容优先分屏）+ 工作区 UI 偏好（分屏模式 / Agent 会话侧栏折叠 / 手动比例标记）。
// 旧版本载荷（v1/v2）仍接受并迁移输出 v3；其余版本一律回退默认布局。
export const WORKBENCH_LAYOUT_VERSION = 3
export const LEGACY_LAYOUT_VERSION = 1
export const PREVIOUS_LAYOUT_VERSION = 2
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
export const SPLIT_MODES = Object.freeze({ AUTO: 'auto', FOCUS: 'focus', STANDARD: 'standard' })
export const AGENT_SIDEBAR_MODES = Object.freeze({ AUTO: 'auto', COLLAPSED: 'collapsed', EXPANDED: 'expanded' })
export const FOCUS_SPLIT_ITEM_IDS = Object.freeze(['document:home', 'web:preview'])
const FOCUS_SPLIT_ITEM_SET = new Set(FOCUS_SPLIT_ITEM_IDS)

// 模块级分页（边界6c）：item 只有 singleton 模块类型——文件级 document 类型
// 随模块级收敛退役（文档模块内部的文件 tab 由 mdViewer 自持 openDocTabs）。
// 旧持久化布局里的 document:* item 在 normalize 时按未知类型丢弃。
const ITEM_TYPES = new Set(['agent', 'chat', 'document-home', 'web-preview'])
const SINGLETON_ITEM_IDS = new Set(['agent:codehub', 'chat:simple', 'document:home', 'web:preview'])
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const ACCEPTED_VERSIONS = new Set([WORKBENCH_LAYOUT_VERSION, PREVIOUS_LAYOUT_VERSION, LEGACY_LAYOUT_VERSION])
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
    splitMode: SPLIT_MODES.AUTO,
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
  const splitMode = VALID_SPLIT_MODES.has(rawUi.splitMode) ? rawUi.splitMode : SPLIT_MODES.AUTO
  const agentSidebar = VALID_SIDEBAR_MODES.has(rawUi.agentSidebar) ? rawUi.agentSidebar : AGENT_SIDEBAR_MODES.AUTO
  let manualRatio
  if (typeof rawUi.manualRatio === 'boolean') {
    manualRatio = rawUi.manualRatio
  } else if (hadSecondary && rawVersion !== WORKBENCH_LAYOUT_VERSION) {
    // 旧版本载荷没有 manualRatio 标记：非默认 50/50 的比例视为用户手动值，
    // 迁移后不得被自动专注分栏覆盖；恰好 50/50 视为旧默认，允许新默认生效。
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
  // 非手动比例（新布局 / 旧默认 50/50）按当前模式套用默认比例：专注分栏
  // 30/70、标准分屏 50/50；manualRatio=true 的用户拖拽值原样保留。
  applyAutoSplitRatio(layout)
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

function ratioTargetIsFocus(layout) {
  const pref = layout.ui?.splitMode || SPLIT_MODES.AUTO
  if (pref === SPLIT_MODES.FOCUS) return true
  if (pref === SPLIT_MODES.STANDARD) return false
  const secondary = getGroup(layout, SECONDARY_GROUP_ID)
  return Boolean(secondary && isFocusSplitItemId(secondary.activeItemId))
}

/**
 * 有效分屏模式（UI / 拖拽范围 / 侧栏折叠共用）：
 * - 单组布局或 maximizedGroupId 临时最大化 → 'single'
 * - 两侧布局：显式偏好 focus/standard 优先；auto 下 secondary 激活
 *   document:home / web:preview → 'focus'，否则 'standard'
 */
export function effectiveSplitMode(layout, { maximizedGroupId = null } = {}) {
  const normalized = normalizeLayout(layout)
  if (normalized.groups.length < 2 || maximizedGroupId) return 'single'
  return ratioTargetIsFocus(normalized) ? SPLIT_MODES.FOCUS : SPLIT_MODES.STANDARD
}

export function isFocusSplitActive(layout, { maximizedGroupId = null } = {}) {
  return effectiveSplitMode(layout, { maximizedGroupId }) === SPLIT_MODES.FOCUS
}

function applyAutoSplitRatio(layout) {
  if (layout.groups.length < 2 || layout.ui?.manualRatio) return false
  const primary = getGroup(layout, PRIMARY_GROUP_ID)
  const secondary = getGroup(layout, SECONDARY_GROUP_ID)
  if (!primary || !secondary) return false
  const target = ratioTargetIsFocus(layout) ? FOCUS_SPLIT_PRIMARY_SIZE : STANDARD_SPLIT_PRIMARY_SIZE
  if (Math.abs(primary.size - target) < 1e-6 && Math.abs(secondary.size - (1 - target)) < 1e-6) return false
  primary.size = target
  secondary.size = 1 - target
  return true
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
  // tab strip 点击激活走此路径，避免重复持久化。例外：自动比例尚未套用
  //（旧 v2 布局 50/50 且未手动拖过）时套用 30/70 或 50/50 并 bump。
  const current = normalizeLayout(layout)
  const currentGroup = itemGroup(current, itemId)
  if (currentGroup && currentGroup.activeItemId === itemId && current.activeGroupId === currentGroup.id) {
    const echo = clone(current)
    if (applyAutoSplitRatio(echo)) {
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
    applyAutoSplitRatio(next)
    return next
  }

  const group = target === 'beside'
    ? ensureSecondary(next)
    : (getGroup(next, next.activeGroupId) || getGroup(next, PRIMARY_GROUP_ID))
  group.itemIds.push(itemId)
  group.activeItemId = itemId
  next.activeGroupId = group.id
  applyAutoSplitRatio(next)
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
  applyAutoSplitRatio(next)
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
  applyAutoSplitRatio(next)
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
// layouts stay at size 1 (no-op). Focus split clamps to 0.15–0.75; standard
// split keeps the 0.2–0.8 band. Manual drag sets ui.manualRatio so automatic
// focus/standard defaults never overwrite a user-dragged ratio.
export function resizeGroups(layout, primarySize) {
  const normalized = normalizeLayout(layout)
  const secondary = getGroup(normalized, SECONDARY_GROUP_ID)
  if (!secondary) return normalized
  const numeric = Number(primarySize)
  if (!Number.isFinite(numeric)) return normalized
  const focus = ratioTargetIsFocus(normalized)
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

/** 显式切换分屏模式（auto/focus/standard）。focus/standard 同步套用预设比例并清除手动锁定。 */
export function setSplitMode(layout, mode) {
  const normalized = normalizeLayout(layout)
  if (!VALID_SPLIT_MODES.has(mode)) return normalized
  const twoGroups = normalized.groups.length > 1
  const preset = mode === SPLIT_MODES.FOCUS
    ? FOCUS_SPLIT_PRIMARY_SIZE
    : mode === SPLIT_MODES.STANDARD ? STANDARD_SPLIT_PRIMARY_SIZE : null
  if (normalized.ui.splitMode === mode) {
    if (mode === SPLIT_MODES.AUTO || !twoGroups) return normalized
    const primary = getGroup(normalized, PRIMARY_GROUP_ID)
    const secondary = getGroup(normalized, SECONDARY_GROUP_ID)
    if (!normalized.ui.manualRatio
      && Math.abs(primary.size - preset) < 1e-6
      && Math.abs(secondary.size - (1 - preset)) < 1e-6) return normalized
  }
  const next = nextLayout(normalized)
  next.ui.splitMode = mode
  if (next.groups.length > 1) {
    if (mode === SPLIT_MODES.AUTO) {
      applyAutoSplitRatio(next)
    } else {
      getGroup(next, PRIMARY_GROUP_ID).size = preset
      getGroup(next, SECONDARY_GROUP_ID).size = 1 - preset
      next.ui.manualRatio = false
    }
  }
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
