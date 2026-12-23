// Antigravity 渠道的读写适配：渠道存储用 thoughtLevel / runMode / noProxy，
// 表单草稿用 effort（与 thoughtLevel 同值）；设置里的 models 同步进 settingsConfig.gateway.models，
// 主进程存储形状以 gateway.models 为准。公开件只调用这里的纯函数，不认 provider。
import { genericRead, genericWrite, validateChannelDraft } from '../../agentCommon/utils/channelFormDraft.mjs'
import { toModelIds } from '../../agentCommon/utils/channelFormModel.mjs'
import { clampBridgedClaudeEffort, parseBridgedClaudeModelId } from './modelHints.mjs'

export const ANTIGRAVITY_RUN_MODES = Object.freeze(['auto', 'default', 'plan'])

function cloneJson(value) {
  if (value == null || typeof value !== 'object') return value
  return JSON.parse(JSON.stringify(value))
}

function normalizeModelId(id) {
  const raw = String(typeof id === 'string' ? id : (id?.id ?? '')).trim()
  const parsed = parseBridgedClaudeModelId(raw)
  return parsed ? parsed.baseModel : raw
}

function normalizeChannelModels(models, defaultModel = '') {
  return toModelIds(
    (Array.isArray(models) ? models : []).map(normalizeModelId),
    normalizeModelId(defaultModel),
  )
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

/** 已存渠道（公开形状）→ 公共渠道表单草稿（兼容旧带后缀的 claude-*-5-5-high 配置自动拆为基名 + 档位）。 */
export function readAntigravityChannelProvider(provider = {}) {
  const draft = genericRead(provider)
  const parsedDefault = parseBridgedClaudeModelId(draft.model)
  let effort = String(draft.effort || draft.thoughtLevel || '').trim()
  if (parsedDefault) {
    draft.model = parsedDefault.baseModel
    if (!effort && parsedDefault.suffixEffort) {
      effort = clampBridgedClaudeEffort(parsedDefault.suffixEffort, '')
    } else if (effort) {
      effort = clampBridgedClaudeEffort(effort, '')
    }
  }
  const allIds = normalizeChannelModels(
    Array.isArray(draft.models) ? draft.models : draft.otherModels,
    draft.model,
  )
  const normalizedDefault = normalizeModelId(draft.model)
  draft.model = normalizedDefault && allIds.includes(normalizedDefault) ? normalizedDefault : (allIds[0] || '')
  draft.models = allIds
  delete draft.otherModels
  draft.effort = effort
  draft.runMode = normalizeAntigravityRunMode(draft.runMode)
  draft.noProxy = draft.noProxy !== false
  return draft
}

/** 公共渠道表单草稿 → 主进程存储行（保留未知字段，effort ↔ thoughtLevel 双写，归一桥接 Claude 基名）。 */
export function writeAntigravityChannelProvider(draft = {}, ctx = {}) {
  const row = genericWrite(draft, ctx)
  const parsedDefault = parseBridgedClaudeModelId(row.model)
  let effort = draft?.effort !== undefined ? String(draft.effort ?? '').trim() : String(draft?.thoughtLevel ?? '').trim()
  if (parsedDefault) {
    row.model = parsedDefault.baseModel
    if (!effort && parsedDefault.suffixEffort) {
      effort = clampBridgedClaudeEffort(parsedDefault.suffixEffort, '')
    } else if (effort) {
      effort = clampBridgedClaudeEffort(effort, '')
    }
  }
  row.effort = effort
  row.thoughtLevel = effort
  row.runMode = normalizeAntigravityRunMode(draft?.runMode)
  row.noProxy = draft?.noProxy !== false
  row.models = normalizeChannelModels(row.models, row.model)
  const normalizedDefault = normalizeModelId(row.model)
  row.model = normalizedDefault && row.models.includes(normalizedDefault) ? normalizedDefault : (row.models[0] || '')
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
  const parsedDefault = parseBridgedClaudeModelId(clone.model)
  let thoughtLevel = clone.effort !== undefined ? String(clone.effort ?? '').trim() : String(clone.thoughtLevel || '').trim()
  if (parsedDefault) {
    clone.model = parsedDefault.baseModel
    if (!thoughtLevel && parsedDefault.suffixEffort) {
      thoughtLevel = clampBridgedClaudeEffort(parsedDefault.suffixEffort, '')
    } else if (thoughtLevel) {
      thoughtLevel = clampBridgedClaudeEffort(thoughtLevel, '')
    }
  }
  clone.models = normalizeChannelModels(clone.models, clone.model)
  const normalizedDefault = normalizeModelId(clone.model)
  clone.model = normalizedDefault && clone.models.includes(normalizedDefault) ? normalizedDefault : (clone.models[0] || '')
  clone.thoughtLevel = thoughtLevel
  if (clone.effort !== undefined) clone.effort = thoughtLevel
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
