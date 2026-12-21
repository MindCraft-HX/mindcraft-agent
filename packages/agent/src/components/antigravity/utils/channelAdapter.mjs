// Antigravity 渠道的读写适配：渠道存储用 thoughtLevel / runMode / noProxy，
// 表单草稿用 effort（与 thoughtLevel 同值）；设置里的 models 同步进 settingsConfig.gateway.models，
// 主进程存储形状以 gateway.models 为准。公开件只调用这里的纯函数，不认 provider。
import { genericRead, genericWrite, validateChannelDraft } from '../../agentCommon/utils/channelFormDraft.mjs'
import { toModelIds } from '../../agentCommon/utils/channelFormModel.mjs'

export const ANTIGRAVITY_RUN_MODES = Object.freeze(['default', 'accept-edits', 'auto', 'plan'])

function cloneJson(value) {
  if (value == null || typeof value !== 'object') return value
  return JSON.parse(JSON.stringify(value))
}

export function normalizeAntigravityRunMode(value) {
  const mode = String(value ?? '').trim()
  return ANTIGRAVITY_RUN_MODES.includes(mode) ? mode : 'auto'
}

function mirrorGatewayModels(provider) {
  const settings = provider?.settingsConfig
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return
  const gateway = settings.gateway && typeof settings.gateway === 'object' && !Array.isArray(settings.gateway)
    ? settings.gateway
    : {}
  provider.settingsConfig = {
    ...settings,
    gateway: { ...gateway, models: [...provider.models] },
  }
}

/** 已存渠道（公开形状）→ 公共渠道表单草稿。 */
export function readAntigravityChannelProvider(provider = {}) {
  const draft = genericRead(provider)
  draft.effort = draft.effort || draft.thoughtLevel || ''
  draft.runMode = normalizeAntigravityRunMode(draft.runMode)
  draft.noProxy = draft.noProxy !== false
  return draft
}

/** 公共渠道表单草稿 → 主进程存储行（保留未知字段，effort ↔ thoughtLevel 双写）。 */
export function writeAntigravityChannelProvider(draft = {}, ctx = {}) {
  const row = genericWrite(draft, ctx)
  const effort = draft?.effort !== undefined ? draft.effort : (draft?.thoughtLevel ?? '')
  row.effort = effort
  row.thoughtLevel = effort
  row.runMode = normalizeAntigravityRunMode(draft?.runMode)
  row.noProxy = draft?.noProxy !== false
  row.models = toModelIds(row.models, row.model)
  mirrorGatewayModels(row)
  return row
}

export function validateAntigravityChannelDraft(draft = {}, ctx = {}) {
  return validateChannelDraft(draft, { hadApiKey: ctx?.hadApiKey === true, requireUrl: false })
}

/** 列表行/持久化前清理：去掉 UI 临时字段、归一专属字段、把 models 同步进 settingsConfig.gateway.models。 */
export function cleanAntigravityChannelProvider(provider = {}) {
  const clone = cloneJson(provider) || {}
  delete clone.clearApiKey
  delete clone.otherModels
  delete clone.extras
  clone.models = toModelIds(clone.models, clone.model)
  clone.thoughtLevel = clone.effort !== undefined ? clone.effort : (clone.thoughtLevel || '')
  clone.runMode = normalizeAntigravityRunMode(clone.runMode)
  clone.noProxy = clone.noProxy !== false
  mirrorGatewayModels(clone)
  return clone
}

export const antigravityChannelAdapter = {
  read: readAntigravityChannelProvider,
  write: writeAntigravityChannelProvider,
  validate: validateAntigravityChannelDraft,
  cleanProvider: cleanAntigravityChannelProvider,
  clean: cleanAntigravityChannelProvider,
}
