// WorkBuddy 渠道的读写适配：渠道存储用 permissionMode / effort / api（openai-completions 或 openai-responses），
// 表单草稿沿用公共字段；渠道的 models 同步进 settingsConfig.models（保留模型条目上原有的其他字段）。
// 公开渠道件只调用这里的纯函数，不认 provider。
import { genericRead, genericWrite, validateChannelDraft } from '../../agentCommon/utils/channelFormDraft.mjs'
import { keepModelEntries, toModelIds } from '../../agentCommon/utils/channelFormModel.mjs'

export const CODEBUDDY_API_FORMATS = Object.freeze(['openai-completions', 'openai-responses'])
export const CODEBUDDY_PERMISSION_MODES = Object.freeze(['readonly', 'auto'])

function cloneJson(value) {
  if (value == null || typeof value !== 'object') return value
  return JSON.parse(JSON.stringify(value))
}

export function normalizeCodebuddyPermissionMode(value) {
  return String(value ?? '').trim() === 'readonly' ? 'readonly' : 'auto'
}

function mirrorSettingsModels(provider) {
  const settings = provider?.settingsConfig
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return
  provider.settingsConfig = {
    ...settings,
    models: keepModelEntries(settings.models, Array.isArray(provider.models) ? provider.models : []),
  }
}

/** 已存渠道（公开形状）→ 公共渠道表单草稿。 */
export function readCodebuddyChannelProvider(provider = {}) {
  const draft = genericRead(provider)
  draft.effort = draft.effort || ''
  draft.permissionMode = normalizeCodebuddyPermissionMode(draft.permissionMode)
  return draft
}

/** 公共渠道表单草稿 → 主进程存储行（保留未知字段；models 与 settingsConfig.models 同步）。 */
export function writeCodebuddyChannelProvider(draft = {}, ctx = {}) {
  const row = genericWrite(draft, ctx)
  row.effort = draft?.effort !== undefined ? String(draft.effort || '') : (row.effort || '')
  row.permissionMode = normalizeCodebuddyPermissionMode(draft?.permissionMode ?? row.permissionMode)
  row.models = toModelIds(row.models, row.model)
  mirrorSettingsModels(row)
  return row
}

export function validateCodebuddyChannelDraft(draft = {}, ctx = {}) {
  return validateChannelDraft(draft, { hadApiKey: ctx?.hadApiKey === true, requireUrl: true })
}

/** 列表行/持久化前清理：去掉 UI 临时字段、归一专属字段、把 models 同步进 settingsConfig.models。 */
export function cleanCodebuddyChannelProvider(provider = {}) {
  const clone = cloneJson(provider) || {}
  delete clone.clearApiKey
  delete clone.otherModels
  delete clone.extras
  clone.models = toModelIds(clone.models, clone.model)
  clone.permissionMode = normalizeCodebuddyPermissionMode(clone.permissionMode)
  if (clone.effort == null) clone.effort = ''
  mirrorSettingsModels(clone)
  return clone
}

export const codebuddyChannelAdapter = {
  read: readCodebuddyChannelProvider,
  write: writeCodebuddyChannelProvider,
  validate: validateCodebuddyChannelDraft,
  cleanProvider: cleanCodebuddyChannelProvider,
  clean: cleanCodebuddyChannelProvider,
}
