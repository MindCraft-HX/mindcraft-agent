/**
 * WebApp 工作区身份（交接 docs/local/webapp-agent-workspace-handoff.md §4）：
 * 现有代码工作区身份是 `cwd:<path>`，受管 Web 应用新增独立的
 * `webapp:<workspaceId>` 类型与注册表——不改动代码项目行为，也不把
 * `cwd:<path>` 硬改成 URL。
 *
 * 本模块是 webapp 工作区身份的纯逻辑事实源（renderer ESM）：
 * - workspaceId：小写 slug（[a-z0-9-]，字母/数字开头，1–64 字符），
 *   是策略配置、持久分区（persist:webapp-<id>）与布局 itemId 的共同键。
 * - itemId / workspaceKey：受管应用在 Workbench 布局中的 item 身份，
 *   两者恒等（`webapp:<workspaceId>`）——一个受管应用实例一个 item。
 *
 * 不依赖 Vue/DOM/electron，node 下可直接测试。
 */

export const WEBAPP_ITEM_PREFIX = 'webapp:'
export const WEBAPP_ITEM_TYPE = 'webapp'

/** workspaceId 合法形态：小写字母/数字/连字符，字母数字开头，1–64 字符。 */
const WORKSPACE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

/** 归一化 workspaceId：trim + 小写；非法（空/超长/非法字符）返回 ''。 */
export function normalizeWebappWorkspaceId(raw) {
  if (typeof raw !== 'string') return ''
  const value = raw.trim().toLowerCase()
  return WORKSPACE_ID_PATTERN.test(value) ? value : ''
}

export function isValidWebappWorkspaceId(raw) {
  return normalizeWebappWorkspaceId(raw) !== ''
}

/** workspaceId → 布局 itemId（`webapp:<id>`）；非法 workspaceId 返回 ''。 */
export function webappItemIdFor(workspaceId) {
  const id = normalizeWebappWorkspaceId(workspaceId)
  return id ? `${WEBAPP_ITEM_PREFIX}${id}` : ''
}

/** itemId → workspaceId；不是 webapp item 或 id 非法返回 null。 */
export function parseWebappItemId(itemId) {
  if (typeof itemId !== 'string' || !itemId.startsWith(WEBAPP_ITEM_PREFIX)) return null
  const workspaceId = normalizeWebappWorkspaceId(itemId.slice(WEBAPP_ITEM_PREFIX.length))
  return workspaceId || null
}

export function isWebappItemId(itemId) {
  return parseWebappItemId(itemId) !== null
}

/**
 * workspaceKey：webapp 工作区在任务/报告/事件绑定中的身份。
 * 与 itemId 恒等（同一事实源），独立导出避免调用方手拼字符串漂移。
 */
export function webappWorkspaceKeyFor(workspaceId) {
  return webappItemIdFor(workspaceId)
}

/** 由 workspaceKey 反解 workspaceId（等价 parseWebappItemId）。 */
export function workspaceIdFromKey(workspaceKey) {
  return parseWebappItemId(workspaceKey)
}

/**
 * 显示名 → 候选 workspaceId slug：小写化、空白/下划线折叠为连字符、
 * 去除非法字符、压缩连续连字符；仅用于创建入口的建议值，最终仍需过
 * normalizeWebappWorkspaceId 校验。空输入返回 ''。
 */
export function suggestWorkspaceIdFromName(name) {
  if (typeof name !== 'string') return ''
  const slug = name.trim().toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '')
  return slug.slice(0, 64).replace(/-+$/, '')
}

/**
 * 防碰撞后缀：同一显示名重复创建时附加短随机段。用于创建入口，
 * 不承担全局唯一性保证（布局 itemId 的唯一性由 layoutModel 去重保证）。
 */
export function uniquifyWorkspaceId(base, existingIds) {
  const taken = new Set(Array.isArray(existingIds) ? existingIds : [])
  let candidate = normalizeWebappWorkspaceId(base)
  if (!candidate) candidate = 'app'
  if (!taken.has(candidate)) return candidate
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const suffix = Math.random().toString(36).slice(2, 6)
    const next = `${candidate}-${suffix}`.slice(0, 64)
    if (!taken.has(next)) return next
  }
  return `app-${Date.now().toString(36)}`
}
