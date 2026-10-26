/**
 * TargetRef——报告证据指向应用路由与语义锚点（交接 §5）：
 * - 优先使用项目提供的 `data-mc-anchor` 语义锚点（稳定契约）；
 * - 通用 CSS selector 只能 best-effort，坐标不得作为长期契约；
 * - 无 DOM 权限时仅提供深链接（route）。
 *
 * 纯逻辑，不依赖 DOM/electron，node 下可直接测试。
 */

import { normalizeWebappWorkspaceId } from './workspaceIdentity.mjs'

/** 语义锚点 id：页面 `data-mc-anchor` 属性值；字母数字与 _ . : -，1–64。 */
const ANCHOR_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/

const MAX_ROUTE_CHARS = 512
const MAX_SELECTOR_CHARS = 256
const MAX_NOTE_CHARS = 256

function boundedString(value, max) {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : ''
}

/**
 * 归一化 TargetRef。
 * @returns null | { workspaceId, route, anchor?, selector?, note? }
 *  - workspaceId：合法 webapp workspaceId（见 workspaceIdentity）
 *  - route：应用内路由（相对路径或绝对 URL 均可，定长；深链接目标）
 *  - anchor：可选语义锚点（data-mc-anchor 值）
 *  - selector：可选 best-effort selector（非长期契约，仅兜底）
 *  - note：可选人读说明
 */
export function normalizeTargetRef(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const workspaceId = normalizeWebappWorkspaceId(raw.workspaceId)
  if (!workspaceId) return null
  const route = boundedString(raw.route, MAX_ROUTE_CHARS)
  if (!route) return null
  const ref = { workspaceId, route }
  const anchor = typeof raw.anchor === 'string' ? raw.anchor.trim() : ''
  if (anchor) {
    if (!ANCHOR_ID_PATTERN.test(anchor)) return null
    ref.anchor = anchor
  }
  const selector = typeof raw.selector === 'string' ? raw.selector.trim() : ''
  if (selector) {
    if (selector.length > MAX_SELECTOR_CHARS || selector.includes('\0')) return null
    ref.selector = selector
  }
  const note = boundedString(raw.note, MAX_NOTE_CHARS)
  if (note) ref.note = note
  return ref
}

/**
 * 语义锚点 → CSS selector（供后续任务级 DOM 权限使用；宿主蒙板阶段
 * 只在显式授权后执行）。属性值经转义；无 CSS.escape 环境（node 测试）
 * 回退启发式转义。返回 `[data-mc-anchor="..."]`；非法锚点返回 ''。
 */
export function dataMcAnchorSelector(anchor) {
  const value = typeof anchor === 'string' ? anchor.trim() : ''
  if (!ANCHOR_ID_PATTERN.test(value)) return ''
  const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/[^A-Za-z0-9_-]/g, ch => `\\${ch}`)
  return `[data-mc-anchor="${escaped}"]`
}

/**
 * 证据定位能力分级（交接 §6 第5步：有稳定锚点时显示宿主蒙板；
 * 无 DOM 权限时仅提供深链接）：
 * - 'anchor'：有语义锚点 +（未来）任务级 DOM 权限 → 宿主蒙板
 * - 'selector'：仅 best-effort selector（需 DOM 权限，弱保证）
 * - 'deeplink'：仅路由深链接（默认安全档）
 * - 'none'：不可定位（不应出现于合法报告）
 */
export function targetRefLocateLevel(ref) {
  const normalized = ref && typeof ref === 'object' ? ref : null
  if (!normalized) return 'none'
  if (normalized.anchor) return 'anchor'
  if (normalized.selector) return 'selector'
  if (normalized.route) return 'deeplink'
  return 'none'
}
