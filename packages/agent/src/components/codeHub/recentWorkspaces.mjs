/**
 * recentWorkspaces — CodeHub「历史与常用项目」纯函数模型（顶栏 `+` 号速开启动器的数据层）。
 *
 * 记录结构（轻量，不含会话 / 消息 / 任何 provider 内部状态）：
 *   { key, cwd, name, lastAgentType, pinned, lastUsedAt }
 *   - key：规范化目录键（normalizeWorkspaceCwdKey）——同一目录跨智能体、跨斜杠写法只存一条；
 *   - cwd：原始目录字符串（展示与秒开用，保持用户机器上的写法）；
 *   - lastAgentType：最近一次打开该目录的智能体（行点击的默认秒开目标）；
 *   - pinned：置顶常用；lastUsedAt：最近使用 / 关闭时间（毫秒），排序依据。
 *
 * 排序：pinned 优先，其次 lastUsedAt 降序（同值保持插入顺序）；上限 MAX_RECENT_WORKSPACES。
 * 全部函数不修改入参；无变化时原样返回入参引用（调用方据此跳过写盘）。
 *
 * 数据边界：本模块不落盘、不读盘——持久化只由 CodeHub 写 localStorage 与主进程 userData
 * setting（codehubRecentWorkspaces），绝不写入 .claude / .codex 等 provider 目录。
 */

export const MAX_RECENT_WORKSPACES = 40

/** 不是真实项目目录的 cwd（空占位项目的各种兜底写法）。 */
const PLACEHOLDER_CWDS = new Set(['', '-', '--', '.', '..', './', 'null', 'undefined'])

/** 提取目录最后一段作为项目名（统一斜杠方向；尾部斜杠不会产生空名）。 */
export function workspaceNameFromCwd(cwd) {
  return String(cwd ?? '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || ''
}

function isWindowsStylePath(normalized) {
  return /^[a-zA-Z]:(?:$|\/)/.test(normalized) || normalized.startsWith('//')
}

/**
 * 规范化目录键：去首尾空白、反斜杠转 `/`、去末尾斜杠；Windows 盘符 / UNC 路径大小写不敏感
 * → 转小写比对（POSIX 路径保留大小写）。空串或占位值返回 ''。
 */
export function normalizeWorkspaceCwdKey(cwd) {
  const raw = String(cwd ?? '').trim()
  if (!raw) return ''
  const normalized = raw.replace(/\\/g, '/').replace(/\/+$/, '')
  if (!normalized || PLACEHOLDER_CWDS.has(normalized.toLowerCase())) return ''
  return isWindowsStylePath(normalized) ? normalized.toLowerCase() : normalized
}

/** 时间戳归一：数字毫秒 / 数字字符串 / ISO 字符串均可；无效返回 0。 */
function toTimestamp(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : 0
  if (typeof value !== 'string' || !value.trim()) return 0
  const numeric = Number(value)
  if (Number.isFinite(numeric) && numeric > 0) return numeric
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

function normalizeRecord(raw) {
  if (!raw || typeof raw !== 'object') return null
  const cwd = String(raw.cwd ?? '').trim()
  const key = normalizeWorkspaceCwdKey(cwd)
  if (!key) return null
  return {
    key,
    cwd,
    name: String(raw.name ?? '').trim() || workspaceNameFromCwd(cwd),
    lastAgentType: String(raw.lastAgentType ?? raw.agentType ?? '').trim(),
    pinned: Boolean(raw.pinned),
    lastUsedAt: toTimestamp(raw.lastUsedAt ?? raw.updatedAt),
  }
}

function sortRecentWorkspaces(records) {
  // Array.prototype.sort 稳定：同 pinned 同 lastUsedAt 保持插入顺序
  return [...records].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    return b.lastUsedAt - a.lastUsedAt
  })
}

function sameRecord(a, b) {
  if (a === b) return true
  if (!a || !b) return false
  return a.key === b.key
    && a.cwd === b.cwd
    && a.name === b.name
    && a.lastAgentType === b.lastAgentType
    && a.pinned === b.pinned
    && a.lastUsedAt === b.lastUsedAt
}

/**
 * 收尾：排序 + 按上限裁剪。结果与入参逐项相同（含顺序）时原样返回入参引用，
 * 调用方据此判断「无变化」并跳过 localStorage / setting 写盘。
 */
function finalize(records) {
  const sorted = sortRecentWorkspaces(records).slice(0, MAX_RECENT_WORKSPACES)
  if (sorted.length === records.length && sorted.every((item, index) => sameRecord(item, records[index]))) {
    return records
  }
  return sorted
}

/** 两条同 key 记录合并：lastUsedAt 较新者提供展示字段，置顶取并集，时间取最大。 */
function mergeRecord(a, b) {
  const newer = b.lastUsedAt >= a.lastUsedAt ? b : a
  const older = newer === a ? b : a
  return {
    key: a.key,
    cwd: newer.cwd || older.cwd,
    name: newer.name || older.name,
    lastAgentType: newer.lastAgentType || older.lastAgentType,
    pinned: Boolean(a.pinned || b.pinned),
    lastUsedAt: Math.max(a.lastUsedAt, b.lastUsedAt),
  }
}

function parseMaybeJson(raw) {
  if (typeof raw !== 'string') return null
  try { return JSON.parse(raw) } catch (_) { return null }
}

/**
 * 规范化任意来源（数组 / JSON 字符串 / 损坏数据）为合法记录列表：丢弃无真实目录的条目、
 * 同 key 去重合并、置顶优先 + lastUsedAt 降序、裁剪到上限。
 */
export function normalizeRecentWorkspaces(raw) {
  const source = Array.isArray(raw) ? raw : parseMaybeJson(raw)
  const byKey = new Map()
  for (const entry of Array.isArray(source) ? source : []) {
    const record = normalizeRecord(entry)
    if (!record) continue
    const existing = byKey.get(record.key)
    byKey.set(record.key, existing ? mergeRecord(existing, record) : record)
  }
  const result = finalize([...byKey.values()])
  // 已规范化的数组（顺序与内容都没变）原样返回入参引用
  if (Array.isArray(raw) && result.length === raw.length && result.every((item, index) => sameRecord(item, raw[index]))) {
    return raw
  }
  return result
}

/**
 * 合并另一份记录列表（主进程 setting 水合）：同 key 取并集（保留本地的置顶与更新时间），
 * 仅对方有的记录补入。
 */
export function mergeRecentWorkspaceLists(list, other) {
  const base = Array.isArray(list) ? list : []
  const incoming = normalizeRecentWorkspaces(other)
  if (!incoming.length) return base
  const updates = new Map()
  const additions = []
  for (const record of incoming) {
    const index = base.findIndex(item => item && item.key === record.key)
    if (index < 0) {
      additions.push(record)
      continue
    }
    const merged = mergeRecord(base[index], record)
    if (!sameRecord(merged, base[index])) updates.set(record.key, merged)
  }
  if (!additions.length && !updates.size) return base
  return finalize([...additions, ...base.map(item => updates.get(item.key) || item)])
}

/**
 * 记录一次目录使用：同 key 已存在 → 刷新名称 / 最近智能体并把 lastUsedAt 抬到 max(旧, usedAt)
 * （关闭页签传 Date.now() → 必然升到列表顶部）；不存在 → 新增（不置顶）。
 * cwd 非真实目录时原样返回 list。
 */
export function upsertRecentWorkspace(list, { cwd, name, agentType, usedAt } = {}) {
  const key = normalizeWorkspaceCwdKey(cwd)
  const base = Array.isArray(list) ? list : []
  if (!key) return base
  const incoming = {
    key,
    cwd: String(cwd ?? '').trim(),
    name: String(name ?? '').trim() || workspaceNameFromCwd(cwd),
    lastAgentType: String(agentType ?? '').trim(),
    pinned: false,
    lastUsedAt: toTimestamp(usedAt),
  }
  const index = base.findIndex(item => item && item.key === key)
  if (index < 0) return finalize([incoming, ...base])
  const merged = mergeRecord(base[index], incoming)
  if (sameRecord(merged, base[index])) return base
  return finalize(base.map((item, i) => (i === index ? merged : item)))
}

/** 收集已打开页签里有真实目录的项目：key → { cwd, name, agentTypes（按出现顺序）, order } */
function collectOpenWorkspaces(tabs) {
  const byKey = new Map()
  let order = 0
  for (const tab of Array.isArray(tabs) ? tabs : []) {
    const cwd = String(tab?.cwd ?? '').trim()
    const key = normalizeWorkspaceCwdKey(cwd)
    const agentType = String(tab?.agentType ?? '').trim()
    if (!key) continue
    let entry = byKey.get(key)
    if (!entry) {
      entry = { cwd, name: String(tab?.name ?? '').trim() || workspaceNameFromCwd(cwd), agentTypes: [], order: order++ }
      byKey.set(key, entry)
    }
    if (agentType && !entry.agentTypes.includes(agentType)) entry.agentTypes.push(agentType)
  }
  return byKey
}

/**
 * 从当前打开的页签静默同步入库：
 * - 缺失的目录补入（首次见到即排在最前，按页签顺序保持先后）；
 * - 已有记录只刷新元数据：补齐空名称；记录里的 lastAgentType 若当前并未打开该项目，
 *   改为当前打开它的智能体（行点击直达已打开页签）。不动 lastUsedAt / pinned——
 *   后台同步不改变「最近」顺序。
 */
export function mergeRecentWorkspacesFromTabs(list, tabs, now = 0) {
  const base = Array.isArray(list) ? list : []
  const open = collectOpenWorkspaces(tabs)
  if (!open.size) return base
  const stamp = toTimestamp(now)
  const additions = []
  const updates = new Map()
  for (const [key, info] of open) {
    const index = base.findIndex(item => item && item.key === key)
    if (index < 0) {
      additions.push({
        key,
        cwd: info.cwd,
        name: info.name,
        lastAgentType: info.agentTypes[0],
        pinned: false,
        lastUsedAt: Math.max(0, stamp - info.order),
      })
      continue
    }
    const existing = base[index]
    const lastAgentType = info.agentTypes.includes(existing.lastAgentType)
      ? existing.lastAgentType
      : info.agentTypes[0]
    const name = existing.name || info.name
    if (lastAgentType === existing.lastAgentType && name === existing.name) continue
    updates.set(key, { ...existing, name, lastAgentType })
  }
  if (!additions.length && !updates.size) return base
  return finalize([...additions, ...base.map(item => updates.get(item.key) || item)])
}

/**
 * 合并首页「最近项目」的磁盘会话历史（window.electronAPI.loadRecentProject() 的
 * `{ projects: [...] }` 或其 projects 数组）：每条 { cwd, projectName, agentType, updatedAt }。
 * 以磁盘会话的 updatedAt 作为 usedAt——比本地记录更新时才抬升 recency 与最近智能体；
 * 没有时间戳的条目不抬升已有记录的 recency（未知新旧不参与「最近」排序）。
 */
export function mergeRecentWorkspacesFromHomeProjects(list, homeProjects) {
  const base = Array.isArray(list) ? list : []
  const entries = Array.isArray(homeProjects) ? homeProjects : homeProjects?.projects
  if (!Array.isArray(entries) || !entries.length) return base
  let next = base
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue
    if (!normalizeWorkspaceCwdKey(entry.cwd)) continue
    next = upsertRecentWorkspace(next, {
      cwd: entry.cwd,
      name: entry.projectName ?? entry.name,
      agentType: entry.agentType,
      usedAt: toTimestamp(entry.updatedAt),
    })
  }
  return next
}

/** 置顶 / 取消置顶（置顶项恒排在列表前段）。cwd 不存在时原样返回。 */
export function togglePinRecentWorkspace(list, cwd) {
  const base = Array.isArray(list) ? list : []
  const key = normalizeWorkspaceCwdKey(cwd)
  if (!key) return base
  const index = base.findIndex(item => item && item.key === key)
  if (index < 0) return base
  return finalize(base.map((item, i) => (i === index ? { ...item, pinned: !item.pinned } : item)))
}

/** 从最近列表移除记录（不影响磁盘会话历史）。 */
export function removeRecentWorkspace(list, cwd) {
  const base = Array.isArray(list) ? list : []
  const key = normalizeWorkspaceCwdKey(cwd)
  if (!key || !base.some(item => item && item.key === key)) return base
  return base.filter(item => !item || item.key !== key)
}

/** 按项目名或目录路径搜索（大小写不敏感、斜杠方向不敏感）；空查询返回原列表。 */
export function filterRecentWorkspaces(list, query) {
  const base = Array.isArray(list) ? list : []
  const needle = String(query ?? '').trim().toLowerCase().replace(/\\/g, '/')
  if (!needle) return base
  return base.filter(item => {
    if (!item) return false
    return String(item.name || '').toLowerCase().includes(needle)
      || String(item.cwd || '').replace(/\\/g, '/').toLowerCase().includes(needle)
  })
}

/**
 * 为每条历史目录标记打开状态（openTabs 传当前 unifiedTabs）：
 *   openByAgent      { [agentKey]: true }            各智能体是否已打开该目录
 *   openTabsByAgent  { [agentKey]: tab }              对应的页签（点击直接切过去）
 *   openTab          lastAgentType 下的页签优先，否则首个已打开页签；都未打开为 null
 *   open             是否在任一智能体下已打开
 */
export function projectRecentWorkspacesWithOpenState(list, openTabs) {
  const base = Array.isArray(list) ? list : []
  const tabsByWorkspace = new Map()
  for (const tab of Array.isArray(openTabs) ? openTabs : []) {
    const key = normalizeWorkspaceCwdKey(tab?.cwd)
    const agentType = String(tab?.agentType ?? '').trim()
    if (!key || !agentType) continue
    let entry = tabsByWorkspace.get(key)
    if (!entry) {
      entry = {}
      tabsByWorkspace.set(key, entry)
    }
    if (!entry[agentType]) entry[agentType] = tab
  }
  return base.map(item => {
    const openTabsByAgent = item ? tabsByWorkspace.get(item.key) || {} : {}
    const openTab = (item?.lastAgentType && openTabsByAgent[item.lastAgentType])
      || Object.values(openTabsByAgent)[0]
      || null
    const openByAgent = {}
    for (const agentKey of Object.keys(openTabsByAgent)) openByAgent[agentKey] = true
    return { ...item, open: Boolean(openTab), openByAgent, openTabsByAgent, openTab }
  })
}
