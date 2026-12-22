// Antigravity 渠道与面板的 Claude 型号识别、反代桥接能力判定与提示（纯函数，不依赖 Vue）。
// 背景：
//   1. 直连 Google 官方 API Key 端点（generativelanguage.googleapis.com，或地址留空）时，AGY CLI 1.5.31 的
//      ACP 会话仅支持内置 Gemini，选 Claude 型号不可用，保留黄色不支持提示。
//   2. MindCraft 反代端点（relay: api.mindcraft.com.cn/antigravity）或自定义反代网关下，主进程通过本地流式
//      回环桥将载体 gemini-4-carbon 透明映射为网关原生支持的 claude-{sonnet,opus}-5-5-{low,medium,high}，
//      因此在反代端点下选 claude-sonnet-5-5 / claude-opus-5-5 正常可用，不再弹出不支持警告。

const RELAY_HOST = 'api.mindcraft.com.cn'
const RELAY_PATHS = Object.freeze(['/antigravity', '/codingplan_v1'])
const OFFICIAL_HOST = 'generativelanguage.googleapis.com'
const CLAUDE_MODEL_ID = /^claude-(?:sonnet|opus|haiku)-/i
const BRIDGED_CLAUDE_ID_RE = /^(claude-(?:sonnet|opus)-5-5)(?:-(minimal|low|medium|high|xhigh|max|ultra))?$/i

export const BRIDGED_CLAUDE_CARRIER_MODEL = 'gemini-4-carbon'
export const BRIDGED_CLAUDE_EFFORTS = Object.freeze(['low', 'medium', 'high'])
export const BRIDGED_CLAUDE_DISPLAY_NAMES = Object.freeze({
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'claude-opus-5-5': 'Claude Opus 5.5',
})
export const BRIDGED_CLAUDE_MODELS = Object.freeze([
  Object.freeze({ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', efforts: BRIDGED_CLAUDE_EFFORTS }),
  Object.freeze({ id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: BRIDGED_CLAUDE_EFFORTS }),
])

export function isClaudeModelId(value) {
  return CLAUDE_MODEL_ID.test(String(value || '').trim())
}

export function parseBridgedClaudeModelId(value) {
  const trimmed = String(value || '').trim()
  const match = BRIDGED_CLAUDE_ID_RE.exec(trimmed)
  if (!match) return null
  const baseModel = match[1].toLowerCase()
  const suffixEffort = match[2] ? match[2].toLowerCase() : ''
  return {
    baseModel,
    suffixEffort,
    displayName: BRIDGED_CLAUDE_DISPLAY_NAMES[baseModel] || baseModel,
  }
}

export function isBridgedClaudeModelId(value) {
  return Boolean(parseBridgedClaudeModelId(value))
}

export function clampBridgedClaudeEffort(effort = '', fallback = 'high') {
  const raw = String(effort || '').trim().toLowerCase()
  if (!raw) return fallback
  if (BRIDGED_CLAUDE_EFFORTS.includes(raw)) return raw
  if (raw === 'minimal') return 'low'
  if (raw === 'xhigh' || raw === 'max' || raw === 'ultra') return 'high'
  return fallback || 'high'
}

export function antigravityEndpointKind(baseUrl = '') {
  const text = String(baseUrl || '').trim().replace(/\/+$/, '').replace(/\/v1beta$/i, '')
  if (!text) return 'official'
  let parsed
  try {
    parsed = new URL(text)
  } catch (_) {
    return 'custom'
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'custom'
  const host = parsed.hostname.toLowerCase()
  const relayPath = parsed.pathname.replace(/\/+$/, '').toLowerCase()
  if (
    host === RELAY_HOST
    && RELAY_PATHS.some(prefix => relayPath === prefix || relayPath.startsWith(`${prefix}/`))
  ) {
    return 'relay'
  }
  if (host === OFFICIAL_HOST) return 'official'
  return 'custom'
}

function idOf(item) {
  return String(typeof item === 'string' ? item : (item?.id ?? item?.value ?? item?.modelId ?? '')).trim()
}

/**
 * 渠道表单草稿里需要弹出“当前 ACP 不支持 Claude”警告的型号 ID（去重保序）。
 * 在 relay / 自定义反代端点下，claude-sonnet-5-5 与 claude-opus-5-5 由主进程回环桥透明支持，不再报警；
 * 仅在直连 Google 官方端点（generativelanguage.googleapis.com 或留空）时对全部 claude-* 报警。
 */
export function claudeModelsInChannelDraft(draft = {}) {
  const kind = antigravityEndpointKind(draft?.url ?? draft?.baseUrl ?? '')
  const raw = []
  if (typeof draft?.model === 'string') raw.push(draft.model)
  for (const list of [draft?.otherModels, draft?.extras, draft?.models, draft?.modelOptions]) {
    if (Array.isArray(list)) raw.push(...list)
  }
  const seen = new Set()
  const ids = []
  for (const item of raw) {
    const id = idOf(item)
    if (!id || seen.has(id) || !isClaudeModelId(id)) continue
    if (kind !== 'official' && isBridgedClaudeModelId(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}
