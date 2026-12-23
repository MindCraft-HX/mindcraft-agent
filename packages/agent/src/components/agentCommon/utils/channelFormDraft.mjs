// 渠道表单草稿的通用 read / write / validate（不依赖 Vue，也不带任何 Provider 名字）。
// 各家的专属字段与校验规则可以通过表单的 adapter 覆盖；这里的缺省实现处理所有渠道共有的字段。

import { buildChannelModels, splitChannelModels } from './channelFormModel.mjs'

function cloneJson(value) {
  if (value == null || typeof value !== 'object') return value
  return JSON.parse(JSON.stringify(value))
}

/** 已保存的 model / models → 表单草稿里的默认模型 + 完整有序列表（以及兼容 extras）。 */
export function splitModelDraft(provider = {}) {
  return splitChannelModels({ model: provider?.model, models: provider?.models })
}

/** 表单草稿 → 保存载荷的 model / models（保持用户排序，去重）。 */
export function joinModelDraft(draft = {}) {
  const defaultModel = draft?.model !== undefined ? draft.model : (draft?.defaultModel ?? '')
  const hasLegacyExtras = Array.isArray(draft?.otherModels) || Array.isArray(draft?.extras)
  if (Array.isArray(draft?.models) && !hasLegacyExtras) {
    return buildChannelModels({ model: defaultModel, models: draft.models })
  }
  if (hasLegacyExtras) {
    const extras = Array.isArray(draft?.otherModels) ? draft.otherModels : draft.extras
    return buildChannelModels({ model: defaultModel, extras })
  }
  return buildChannelModels({ model: defaultModel, models: [] })
}

/**
 * 通用读：复制 provider、去掉 clearApiKey、把 model/models 规范成默认模型 `model` + 有序列表 `models`；
 * 其它字段（JSON/TOML 文本、settingsConfig 等未知字段）原样保留。
 * key 是否置空由调用方（列表）传入的 provider 决定。
 */
export function genericRead(provider) {
  const source = provider && typeof provider === 'object' && !Array.isArray(provider) ? provider : {}
  const clone = cloneJson(source) || {}
  delete clone.clearApiKey
  delete clone.otherModels
  delete clone.extras
  const split = splitModelDraft(clone)
  clone.model = split.model
  clone.models = split.models
  if (clone.name == null) clone.name = ''
  if (clone.note == null) clone.note = ''
  if (clone.url == null) clone.url = ''
  if (clone.key == null) clone.key = ''
  if (clone.effort == null) clone.effort = ''
  return clone
}

/**
 * 通用写：保留未知字段，写回 model / models、去掉 UI 临时字段（otherModels / extras），
 * 输出可以直接交给主进程的行对象。provider 里存在而 draft 里没有的字段也保留。
 */
export function genericWrite(draft, { provider = null } = {}) {
  const base = provider && typeof provider === 'object' && !Array.isArray(provider) ? provider : {}
  const source = draft && typeof draft === 'object' && !Array.isArray(draft) ? draft : {}
  const row = { ...(cloneJson(base) || {}), ...(cloneJson(source) || {}) }
  delete row.otherModels
  delete row.extras
  delete row.clearApiKey
  row.name = String(source.name ?? base.name ?? '').trim()
  row.note = source.note !== undefined ? source.note : (base.note ?? '')
  row.key = source.key !== undefined ? source.key : (base.key ?? '')
  row.url = String(source.url ?? base.url ?? '').trim()
  row.effort = source.effort !== undefined ? source.effort : (base.effort ?? '')
  const joined = joinModelDraft(source)
  row.model = joined.model
  row.models = joined.models
  return row
}

/**
 * 通用校验：名称必填、Key 必填（除非 hadApiKey）、requireUrl 为真时地址必填。
 * 返回 null 或 { key, params }；表单负责显示错误行与 ElMessage.error。
 */
export function validateChannelDraft(draft, { hadApiKey = false, requireUrl = false } = {}) {
  const name = String(draft?.name ?? '').trim()
  if (!name) return { key: 'agent.channelNameRequired', params: {} }
  const key = String(draft?.key ?? '').trim()
  if (!key && !hadApiKey) return { key: 'agent.apiKeyRequired', params: {} }
  if (requireUrl && !String(draft?.url ?? '').trim()) {
    return { key: 'settings.pleaseSetBaseUrl', params: {} }
  }
  return null
}
