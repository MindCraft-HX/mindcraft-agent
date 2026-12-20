// 布局版本史：
// 1 = 边界8 前（ensureSecondary 写盘默认 0.62/0.38）；
// 2 = 50/50 默认 + 版本化旧默认迁移（边界12-③）；
// 3 = 专注分栏首发（ui.splitMode 可为 auto，由 secondary 内容推断）；
// 4 = 两种显式分屏模式（single/focus）持久化 + 模式/比例/侧栏独立记忆；
// 5 = 三态工作区布局（ui.layoutMode = agent/split/content）+ 强不变式
//     “左侧永远只有 Agent”：primary 恒为 ['agent:codehub']，所有非 Agent 内容
//     模块（chat/document/web-preview）统一归属 secondary。
// 旧版本载荷（v1/v2/v3/v4，含历史 single/focus/standard/auto）仍接受并迁移输出 v5；
// 其余版本一律回退默认布局。
export const WORKBENCH_LAYOUT_VERSION = 5
export const LEGACY_LAYOUT_VERSION = 1
export const PREVIOUS_LAYOUT_VERSION = 2
export const V3_LAYOUT_VERSION = 3
export const V4_LAYOUT_VERSION = 4
export const PRIMARY_GROUP_ID = 'group-primary'
export const SECONDARY_GROUP_ID = 'group-secondary'
export const AGENT_ITEM_ID = 'agent:codehub'
export const MAX_WORKBENCH_ITEMS = 20

// 分栏（唯一双栏模式）：左 Agent 30% / 右内容 70%，分隔条可拖 15%–75%。
export const FOCUS_SPLIT_PRIMARY_SIZE = 0.3
export const FOCUS_SPLIT_MIN_PRIMARY = 0.15
export const FOCUS_SPLIT_MAX_PRIMARY = 0.75
// 旧 v1/v2 的 50/50 默认比例判定（仅用于区分旧默认与用户手动拖拽）。
const LEGACY_DEFAULT_SPLIT_SIZE = 0.5
// normalize / schema 的持久化通用带宽：容纳分栏 15%–75%（含 secondary =
// 1-primary 的互补值 0.85）。
const PERSISTED_MIN_SIZE = 0.15
const PERSISTED_MAX_SIZE = 0.85
export const LAYOUT_MODES = Object.freeze({
  AGENT: 'agent',
  SPLIT: 'split',
  CONTENT: 'content',
})
export const AGENT_SIDEBAR_MODES = Object.freeze({ AUTO: 'auto', COLLAPSED: 'collapsed', EXPANDED: 'expanded' })
// 旧版自动推断已退役，仅用于 v1–v4 迁移时判断“右侧是文档/浏览器预览”。
export const FOCUS_SPLIT_ITEM_IDS = Object.freeze(['document:home', 'web:preview'])
const FOCUS_SPLIT_ITEM_SET = new Set(FOCUS_SPLIT_ITEM_IDS)

// 模块级分页（边界6c）：item 只有 singleton 模块类型——文件级 document 类型
// 随模块级收敛退役（文档模块内部的文件 tab 由 mdViewer 自持 openDocTabs）。
// 旧持久化布局里的 document:* item 在 normalize 时按未知类型丢弃。
const ITEM_TYPES = new Set(['agent', 'chat', 'document-home', 'web-preview'])
const SINGLETON_ITEM_IDS = new Set(['agent:codehub', 'chat:simple', 'document:home', 'web:preview'])
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const ACCEPTED_VERSIONS = new Set([WORKBENCH_LAYOUT_VERSION, V4_LAYOUT_VERSION, V3_LAYOUT_VERSION, PREVIOUS_LAYOUT_VERSION, LEGACY_LAYOUT_VERSION])
const VALID_LAYOUT_MODES = new Set(Object.values(LAYOUT_MODES))
const VALID_SIDEBAR_MODES = new Set(Object.values(AGENT_SIDEBAR_MODES))
const LEGACY_SPLIT_FOCUS = 'focus'
const LEGACY_SPLIT_SINGLE = 'single'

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
    layoutMode: LAYOUT_MODES.AGENT,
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
    groups: [defaultGroup(PRIMARY_GROUP_ID, 1, [AGENT_ITEM_ID])],
    items: {
      [AGENT_ITEM_ID]: { type: 'agent', singleton: true },
    },
    inputDock: { expandedSizePx: 420 },
    ui: defaultUi(),
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function legacySplitModeFor(rawUi, { hadSecondary, secondaryIsFocus }) {
  const rawMode = isPlainObject(rawUi) ? rawUi.splitMode : undefined
  if (!hadSecondary) return LEGACY_SPLIT_SINGLE
  if (rawMode === LEGACY_SPLIT_FOCUS) return LEGACY_SPLIT_FOCUS
  if (rawMode === LEGACY_SPLIT_SINGLE) return LEGACY_SPLIT_SINGLE
  // 历史 v4 standard / v3 auto / 缺失或非法值：右侧为文档/浏览器 → focus，
  // 其余 → single（与 4dceb12 的 v4 归一化保持一致）。
  return secondaryIsFocus ? LEGACY_SPLIT_FOCUS : LEGACY_SPLIT_SINGLE
}

export function normalizeLayout(raw) {
  const fallback = createDefaultLayout()
  if (!isPlainObject(raw) || !ACCEPTED_VERSIONS.has(raw.version)) return fallback
  const isV5 = raw.version === WORKBENCH_LAYOUT_VERSION

  // Dangerous keys are rejected before assignment, so a JSON-shaped object is safe here.
  const items = {}
  const rawItems = isPlainObject(raw.items) ? raw.items : {}
  for (const [itemId, item] of Object.entries(rawItems)) {
    const normalized = normalizeItem(itemId, item)
    if (!normalized) continue
    items[itemId] = normalized
    if (Object.keys(items).length >= MAX_WORKBENCH_ITEMS) break
  }
  if (!items[AGENT_ITEM_ID]) items[AGENT_ITEM_ID] = { type: 'agent', singleton: true }

  const validIds = new Set(Object.keys(items))
  const rawGroups = Array.isArray(raw.groups) ? raw.groups : []
  const byId = new Map(rawGroups.filter(group => isPlainObject(group)).map(group => [group.id, group]))
  const primaryRaw = byId.get(PRIMARY_GROUP_ID)
  const secondaryRaw = byId.get(SECONDARY_GROUP_ID)
  const claimed = new Set()

  function normalizeRawGroup(id, size, source, forceAgent = false) {
    const itemIds = uniqueStrings(source?.itemIds).filter(itemId => validIds.has(itemId) && !claimed.has(itemId))
    if (forceAgent && !itemIds.includes(AGENT_ITEM_ID)) itemIds.unshift(AGENT_ITEM_ID)
    itemIds.forEach(itemId => claimed.add(itemId))
    const activeItemId = itemIds.includes(source?.activeItemId) ? source.activeItemId : itemIds[0] || null
    return { id, size: clampSize(source?.size, size), activeItemId, itemIds }
  }

  const rawPrimary = normalizeRawGroup(PRIMARY_GROUP_ID, 1, primaryRaw, true)
  const rawSecondary = normalizeRawGroup(SECONDARY_GROUP_ID, 0.5, secondaryRaw)
  const hadSecondaryBefore = rawSecondary.itemIds.length > 0

  // 旧默认值迁移（边界9/12-③）：只认 version 1 载荷 0.62/0.38。
  if (hadSecondaryBefore && raw.version === LEGACY_LAYOUT_VERSION
    && primaryRaw?.size === 0.62 && secondaryRaw?.size === 0.38) {
    rawPrimary.size = 0.5
    rawSecondary.size = 0.5
  }

  const rawUi = isPlainObject(raw.ui) ? raw.ui : {}
  const agentSidebar = VALID_SIDEBAR_MODES.has(rawUi.agentSidebar) ? rawUi.agentSidebar : AGENT_SIDEBAR_MODES.AUTO
  let manualRatio
  if (typeof rawUi.manualRatio === 'boolean') {
    manualRatio = rawUi.manualRatio
  } else if (hadSecondaryBefore && raw.version <= PREVIOUS_LAYOUT_VERSION) {
    // v1/v2 载荷没有 manualRatio 标记：非默认 50/50 的比例视为用户手动值，
    // 迁移后不得被新布局覆盖；恰好 50/50 视为旧默认。
    manualRatio = !(
      Math.abs(rawPrimary.size - LEGACY_DEFAULT_SPLIT_SIZE) < 1e-6
      && Math.abs(rawSecondary.size - LEGACY_DEFAULT_SPLIT_SIZE) < 1e-6
    )
  } else {
    manualRatio = false
  }

  // 旧布局（v1–v4）先按 v4 语义归一再映射到 v5 三态；v5 直接校验枚举。
  const primaryActiveBefore = rawPrimary.activeItemId
  const secondaryActiveBefore = rawSecondary.activeItemId
  let layoutMode
  if (isV5) {
    layoutMode = VALID_LAYOUT_MODES.has(rawUi.layoutMode) ? rawUi.layoutMode : LAYOUT_MODES.AGENT
  } else {
    const oldMode = legacySplitModeFor(rawUi, {
      hadSecondary: hadSecondaryBefore,
      secondaryIsFocus: hadSecondaryBefore && isFocusSplitItemId(secondaryActiveBefore),
    })
    if (oldMode === LEGACY_SPLIT_FOCUS) {
      layoutMode = LAYOUT_MODES.SPLIT
    } else {
      // 旧 single：整窗显示 activeGroup；若可见内容是模块（secondary 或
      // primary 内的非 Agent item）→ 内容全屏，否则 Agent 全屏。
      const oldActiveGroupId = raw.activeGroupId === SECONDARY_GROUP_ID && hadSecondaryBefore
        ? SECONDARY_GROUP_ID
        : PRIMARY_GROUP_ID
      const visibleGroup = oldActiveGroupId === SECONDARY_GROUP_ID ? rawSecondary : rawPrimary
      const visibleIsContent = oldActiveGroupId === SECONDARY_GROUP_ID
        || (visibleGroup.activeItemId && visibleGroup.activeItemId !== AGENT_ITEM_ID)
      layoutMode = visibleIsContent ? LAYOUT_MODES.CONTENT : LAYOUT_MODES.AGENT
    }
  }

  // 强不变式（v5）：左侧 primary 永远只有 Agent；旧布局 primary 内的非 Agent
  // 内容 tab 迁移到 secondary（按原组内顺序置于 secondary 现有 tab 之前），
  // 保留 items/activeItemId，不丢 tab。
  const movedFromPrimary = rawPrimary.itemIds.filter(itemId => itemId !== AGENT_ITEM_ID)
  const secondaryItemIds = uniqueStrings([
    ...movedFromPrimary,
    ...rawSecondary.itemIds.filter(itemId => itemId !== AGENT_ITEM_ID),
  ]).filter(itemId => validIds.has(itemId))
  const hasSecondary = secondaryItemIds.length > 0
  const secondaryCreated = hasSecondary && !hadSecondaryBefore

  if (!hasSecondary) layoutMode = LAYOUT_MODES.AGENT

  let primarySize = 1
  let secondarySize = 0.5
  if (hasSecondary) {
    if (secondaryCreated) {
      primarySize = FOCUS_SPLIT_PRIMARY_SIZE
      secondarySize = 1 - FOCUS_SPLIT_PRIMARY_SIZE
    } else {
      primarySize = rawPrimary.size
      secondarySize = rawSecondary.size
    }
  }

  let secondaryActiveItemId = null
  if (hasSecondary) {
    const movedActive = movedFromPrimary.includes(primaryActiveBefore) ? primaryActiveBefore : null
    const preferMoved = Boolean(movedActive && (
      raw.activeGroupId !== SECONDARY_GROUP_ID || !secondaryActiveBefore
    ))
    if (preferMoved) secondaryActiveItemId = movedActive
    else if (secondaryActiveBefore && secondaryItemIds.includes(secondaryActiveBefore)) secondaryActiveItemId = secondaryActiveBefore
    else if (movedActive) secondaryActiveItemId = movedActive
    else secondaryActiveItemId = secondaryItemIds[0]
  }

  const primary = {
    id: PRIMARY_GROUP_ID,
    size: primarySize,
    activeItemId: AGENT_ITEM_ID,
    itemIds: [AGENT_ITEM_ID],
  }
  const groups = [primary]
  if (hasSecondary) {
    groups.push({
      id: SECONDARY_GROUP_ID,
      size: secondarySize,
      activeItemId: secondaryActiveItemId,
      itemIds: secondaryItemIds,
    })
  }

  let activeGroupId = PRIMARY_GROUP_ID
  if (hasSecondary) {
    if (layoutMode === LAYOUT_MODES.CONTENT) activeGroupId = SECONDARY_GROUP_ID
    else if (layoutMode === LAYOUT_MODES.SPLIT) {
      activeGroupId = raw.activeGroupId === SECONDARY_GROUP_ID ? SECONDARY_GROUP_ID : PRIMARY_GROUP_ID
    } else {
      activeGroupId = PRIMARY_GROUP_ID
    }
  } else if (layoutMode !== LAYOUT_MODES.AGENT) {
    layoutMode = LAYOUT_MODES.AGENT
  }

  const expandedSizePx = Math.min(900, Math.max(240, Number(raw.inputDock?.expandedSizePx) || 420))
  const layout = {
    version: WORKBENCH_LAYOUT_VERSION,
    revision: Number.isSafeInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0,
    orientation: 'horizontal',
    activeGroupId,
    groups,
    items,
    inputDock: { expandedSizePx },
    ui: { layoutMode, agentSidebar, manualRatio },
  }
  // 仅分栏 + 非手动比例时套用 30/70 预设；Agent/内容全屏保持比例记忆。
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
 * 有效展示模式（UI 可见性 / 拖拽范围 / 侧栏折叠共用）：
 * - 无 secondary → agent；
 * - 持久化 split 且窄屏 parked → 退化为 agent 展示（持久化 mode 不被窄屏改写）；
 * - 其余按持久化 layoutMode（content 可在窄屏整窗显示内容）。
 */
export function effectiveLayoutMode(layout, { narrowParked = false } = {}) {
  const normalized = normalizeLayout(layout)
  if (normalized.groups.length < 2) return LAYOUT_MODES.AGENT
  if (normalized.ui.layoutMode === LAYOUT_MODES.CONTENT) return LAYOUT_MODES.CONTENT
  if (normalized.ui.layoutMode === LAYOUT_MODES.SPLIT) {
    return narrowParked ? LAYOUT_MODES.AGENT : LAYOUT_MODES.SPLIT
  }
  return LAYOUT_MODES.AGENT
}

export function isFocusSplitActive(layout, { narrowParked = false } = {}) {
  return effectiveLayoutMode(layout, { narrowParked }) === LAYOUT_MODES.SPLIT
}

// 仅分栏且非手动比例时套用 30/70 预设；Agent/内容全屏保持左右比例原样，
// 切回分栏时继续使用记忆的比例。
function applyModePreset(layout) {
  if (layout.groups.length < 2 || layout.ui?.manualRatio) return false
  if (layout.ui?.layoutMode !== LAYOUT_MODES.SPLIT) return false
  const primary = getGroup(layout, PRIMARY_GROUP_ID)
  const secondary = getGroup(layout, SECONDARY_GROUP_ID)
  if (!primary || !secondary) return false
  const target = FOCUS_SPLIT_PRIMARY_SIZE
  if (Math.abs(primary.size - target) < 1e-6 && Math.abs(secondary.size - (1 - target)) < 1e-6) return false
  primary.size = target
  secondary.size = 1 - target
  return true
}

function ensureSecondary(layout) {
  let group = getGroup(layout, SECONDARY_GROUP_ID)
  if (group) return group
  const primary = getGroup(layout, PRIMARY_GROUP_ID)
  primary.size = FOCUS_SPLIT_PRIMARY_SIZE
  primary.activeItemId = AGENT_ITEM_ID
  group = defaultGroup(SECONDARY_GROUP_ID, 1 - FOCUS_SPLIT_PRIMARY_SIZE)
  layout.groups.push(group)
  return group
}

function removeEmptySecondary(layout) {
  const secondary = getGroup(layout, SECONDARY_GROUP_ID)
  if (!secondary || secondary.itemIds.length) return false
  layout.groups = layout.groups.filter(group => group.id !== SECONDARY_GROUP_ID)
  const primary = getGroup(layout, PRIMARY_GROUP_ID)
  primary.size = 1
  primary.activeItemId = AGENT_ITEM_ID
  layout.activeGroupId = PRIMARY_GROUP_ID
  layout.ui.layoutMode = LAYOUT_MODES.AGENT
  return true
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
  const current = normalizeLayout(layout)
  const previousMode = current.ui.layoutMode
  const currentGroup = itemGroup(current, itemId)
  // 已打开且已是 active（所在 group 也是 activeGroup）：纯回声，不 bump revision。
  // 例外：当前分栏模式的预设比例尚未套用（且非手动比例）时校正并 bump。
  if (currentGroup && currentGroup.activeItemId === itemId && current.activeGroupId === currentGroup.id) {
    const echo = clone(current)
    if (applyModePreset(echo)) {
      echo.revision = current.revision + 1
      return echo
    }
    return current
  }

  const next = nextLayout(layout)
  next.items[itemId] = next.items[itemId] || normalizedItem
  const primary = getGroup(next, PRIMARY_GROUP_ID)

  if (itemId === AGENT_ITEM_ID) {
    // 强不变式：Agent 恒在 primary 且为 active。
    primary.activeItemId = AGENT_ITEM_ID
    next.activeGroupId = PRIMARY_GROUP_ID
    if (previousMode === LAYOUT_MODES.CONTENT) {
      // content（右侧全屏）下点击 Agent 项目/导航入口 → split 分栏并激活 Agent。
      next.ui.layoutMode = LAYOUT_MODES.SPLIT
      applyModePreset(next)
    }
    return next
  }

  // 强不变式：一切非 Agent 内容模块统一落在 secondary（左侧永远只有 Agent）。
  const group = getGroup(next, SECONDARY_GROUP_ID) || ensureSecondary(next)
  if (!group.itemIds.includes(itemId)) group.itemIds.push(itemId)
  group.activeItemId = itemId
  next.activeGroupId = SECONDARY_GROUP_ID
  primary.activeItemId = AGENT_ITEM_ID
  // 从 Agent 全屏打开内容 → 分栏（不是内容全屏）；分栏保持；内容全屏保持。
  if (previousMode === LAYOUT_MODES.AGENT) {
    next.ui.layoutMode = LAYOUT_MODES.SPLIT
  }
  applyModePreset(next)
  return next
}

/**
 * 跨组移动：强不变式下左侧只允许 Agent、右侧只承载内容模块，因此不存在
 * 合法的跨组移动；所有 moveItem 请求返回归一化后的原布局（no-op）。
 * 保留函数签名供 store/命令层与既有调用方安全降级。
 */
export function moveItem(layout, itemId, targetGroupId) {
  return normalizeLayout(layout)
}

function removeItemRef(layout, itemId) {
  const next = nextLayout(layout)
  const group = itemGroup(next, itemId)
  if (!group) return normalizeLayout(layout)

  group.itemIds = group.itemIds.filter(id => id !== itemId)
  group.activeItemId = group.itemIds.includes(group.activeItemId) ? group.activeItemId : group.itemIds[0] || null
  delete next.items[itemId]
  if (group.id === PRIMARY_GROUP_ID && !group.itemIds.length) {
    // primary 不得为空：Agent 恒在 primary。
    group.itemIds.unshift(AGENT_ITEM_ID)
    group.activeItemId = AGENT_ITEM_ID
  }
  if (group.id === SECONDARY_GROUP_ID && !group.itemIds.length) {
    removeEmptySecondary(next)
  } else if (next.groups.length < 2) {
    next.ui.layoutMode = LAYOUT_MODES.AGENT
    next.activeGroupId = PRIMARY_GROUP_ID
    applyModePreset(next)
  } else if (next.ui.layoutMode === LAYOUT_MODES.CONTENT) {
    next.activeGroupId = SECONDARY_GROUP_ID
    const secondary = getGroup(next, SECONDARY_GROUP_ID)
    if (secondary && !secondary.itemIds.includes(secondary.activeItemId)) {
      secondary.activeItemId = secondary.itemIds[0] || null
    }
  } else {
    applyModePreset(next)
  }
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
  if (itemId === AGENT_ITEM_ID) return normalizeLayout(layout)
  return removeItemRef(layout, itemId)
}

/**
 * 合并 secondary：强不变式下内容不能搬入 primary，因此仅当 secondary 为空
 * 时移除该组（非空时 no-op，不销毁内容 tab）。
 */
export function mergeSecondaryGroup(layout) {
  const next = nextLayout(layout)
  const secondary = getGroup(next, SECONDARY_GROUP_ID)
  if (!secondary) return normalizeLayout(layout)
  if (secondary.itemIds.length) return normalizeLayout(layout)
  removeEmptySecondary(next)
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

// Splitter resize: only meaningful with two groups. Clamps to 0.15–0.75 and
// sets ui.manualRatio so automatic split defaults never overwrite a manual ratio.
export function resizeGroups(layout, primarySize) {
  const normalized = normalizeLayout(layout)
  const secondary = getGroup(normalized, SECONDARY_GROUP_ID)
  if (!secondary) return normalized
  const numeric = Number(primarySize)
  if (!Number.isFinite(numeric)) return normalized
  const next = nextLayout(normalized)
  const primary = getGroup(next, PRIMARY_GROUP_ID)
  const size = Math.min(FOCUS_SPLIT_MAX_PRIMARY, Math.max(FOCUS_SPLIT_MIN_PRIMARY, numeric))
  primary.size = size
  getGroup(next, SECONDARY_GROUP_ID).size = 1 - size
  next.ui.manualRatio = true
  return next
}

/**
 * 显式切换三态布局模式（agent/split/content）。
 * - agent：仅 primary（Agent）整窗；activeGroup=primary，primary active=agent；
 * - content：仅 secondary（内容）整窗；activeGroup=secondary，保留内容 active；
 * - split：双栏；要求 secondary 存在；primary active=agent；未手动拖拽时套用
 *   30/70，manualRatio=true 保留手动比例；
 * - 无 secondary 时请求 split/content 会自动打开 document:home 到 secondary
 *   并进入对应模式（agent 不变）；未知模式返回原布局。
 */
export function setLayoutMode(layout, mode) {
  const normalized = normalizeLayout(layout)
  if (!VALID_LAYOUT_MODES.has(mode)) return normalized
  // 无 secondary 时请求 split/content：自动打开文档主页到右侧（复用/激活，
  // 不重复创建；强不变式下内容只能落 secondary；数据迁移后的旧 primary 内容
  // 已在 normalizeLayout 中迁入 secondary）。分栏默认 30/70；已有 secondary
  // 且 manualRatio=true 时沿用记忆比例。
  let base = normalized
  if (mode !== LAYOUT_MODES.AGENT && base.groups.length < 2) {
    base = openItem(base, 'document:home', { type: 'document-home', singleton: true }, { target: 'beside' })
  }
  if (mode !== LAYOUT_MODES.AGENT && base.groups.length < 2) return base
  if (base.ui.layoutMode === mode) {
    const echo = clone(base)
    if (!applyModePreset(echo)) return base
    echo.revision = base.revision + 1
    return echo
  }
  const next = nextLayout(base)
  next.ui.layoutMode = mode
  const primary = getGroup(next, PRIMARY_GROUP_ID)
  const secondary = getGroup(next, SECONDARY_GROUP_ID)
  if (mode === LAYOUT_MODES.AGENT) {
    next.activeGroupId = PRIMARY_GROUP_ID
    primary.activeItemId = AGENT_ITEM_ID
  } else if (mode === LAYOUT_MODES.CONTENT) {
    next.activeGroupId = SECONDARY_GROUP_ID
    if (secondary && !secondary.itemIds.includes(secondary.activeItemId)) {
      secondary.activeItemId = secondary.itemIds[0] || null
    }
  } else {
    primary.activeItemId = AGENT_ITEM_ID
    if (next.activeGroupId !== SECONDARY_GROUP_ID) next.activeGroupId = PRIMARY_GROUP_ID
    if (secondary && !secondary.itemIds.includes(secondary.activeItemId)) {
      secondary.activeItemId = secondary.itemIds[0] || null
    }
    applyModePreset(next)
  }
  return next
}

/** Agent 会话侧栏（HistorySidebar）折叠偏好：auto 跟随分栏自动折叠。 */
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
