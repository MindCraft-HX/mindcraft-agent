import { genericWrite, splitModelDraft, validateChannelDraft } from '../../agentCommon/utils/channelFormDraft.mjs'
import {
  buildManagedProviderToml,
  extractProviderDraftFromToml,
  normalizeCodexContextWindow,
  normalizeCodexReasoningEffort,
} from './providerToml.mjs'

function cloneJson(value) {
  if (value == null || typeof value !== 'object') return value
  return JSON.parse(JSON.stringify(value))
}

function formatAuthJsonText(authJson, key) {
  const base = authJson && typeof authJson === 'object' && !Array.isArray(authJson)
    ? { ...authJson }
    : {}
  if (!base.OPENAI_API_KEY && key) base.OPENAI_API_KEY = key
  return JSON.stringify(base, null, 2)
}

/** 已存渠道（公开形状或旧形状）→ 公共渠道表单草稿。 */
export function readCodexChannelProvider(provider = {}) {
  const source = provider && typeof provider === 'object' ? provider : {}
  const draft = cloneJson(source) || {}
  delete draft.clearApiKey
  delete draft.otherModels
  delete draft.extras
  const tomlDraft = extractProviderDraftFromToml(source.tomlText || '')
  const altModels = Array.isArray(source.alternativeModels) ? source.alternativeModels : []
  const declaredModels = Array.isArray(source.models) && source.models.length
    ? source.models
    : altModels
  const rawModel = String(source.model || tomlDraft.model || '').trim()
  const modelSplit = splitModelDraft({ model: rawModel, models: declaredModels })

  draft.name = String(source.name || tomlDraft.name || '')
  draft.note = String(source.note || '')
  draft.key = String(source.key || tomlDraft.apiKey || '')
  draft.url = String(source.url || tomlDraft.url || '')
  draft.model = modelSplit.model
  draft.models = Array.isArray(modelSplit.models) ? modelSplit.models : []
  draft.effort = ''
  draft.reasoningEffort = normalizeCodexReasoningEffort(source.reasoningEffort || tomlDraft.reasoningEffort) || ''
  draft.contextWindow = normalizeCodexContextWindow(source.contextWindow || tomlDraft.contextWindow)
  draft.api = String(source.apiFormat || tomlDraft.apiFormat || 'responses')
  draft.apiFormat = draft.api
  draft.authJson = source.authJson && typeof source.authJson === 'object'
    ? { ...source.authJson }
    : (draft.key ? { OPENAI_API_KEY: draft.key } : {})
  draft.authJsonText = formatAuthJsonText(draft.authJson, draft.key)
  draft.tomlText = typeof source.tomlText === 'string' && source.tomlText
    ? source.tomlText
    : buildManagedProviderToml({
        name: draft.name,
        model: draft.model,
        url: draft.url,
        reasoningEffort: draft.reasoningEffort,
        contextWindow: draft.contextWindow,
        apiFormat: draft.api,
        apiKey: draft.key,
      })
  return draft
}

/** 公共渠道表单草稿 → 主进程存储行（保留未知字段；models 与旧 alternativeModels 同步）。 */
export function writeCodexChannelProvider(draft = {}, ctx = {}) {
  const row = genericWrite(draft, ctx)
  delete row.api
  delete row.authJsonText
  delete row.otherModels
  delete row.extras
  delete row.clearApiKey
  row.name = String(draft.name ?? '').trim()
  row.url = String(draft.url ?? '').trim()
  row.key = String(draft.key ?? '')
  const models = Array.isArray(row.models) ? row.models.map(item => String(item || '').trim()).filter(Boolean) : []
  const rawDefault = String(draft.model ?? '').trim()
  row.model = rawDefault && models.includes(rawDefault) ? rawDefault : (models[0] || rawDefault)
  row.models = models
  row.alternativeModels = models.filter(id => id !== row.model)
  const apiFormat = draft.api ?? draft.apiFormat
  row.apiFormat = apiFormat === 'chat' ? 'chat' : 'responses'
  row.reasoningEffort = normalizeCodexReasoningEffort(draft.reasoningEffort ?? draft.effort)
  row.contextWindow = normalizeCodexContextWindow(draft.contextWindow)
  let authJson = draft.authJson
  if (typeof draft.authJsonText === 'string') {
    try {
      const parsed = JSON.parse(draft.authJsonText)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) authJson = parsed
    } catch (_) {}
  }
  row.authJson = authJson && typeof authJson === 'object' && !Array.isArray(authJson) ? authJson : {}
  row.tomlText = typeof draft.tomlText === 'string' ? draft.tomlText : ''
  if (!row.key && authJson && typeof authJson.OPENAI_API_KEY === 'string') row.key = authJson.OPENAI_API_KEY
  return row
}

export function validateCodexChannelDraft(draft = {}, ctx = {}) {
  const baseError = validateChannelDraft(draft, { hadApiKey: ctx.hadApiKey, requireUrl: true })
  if (baseError) return baseError
  if (typeof draft.authJsonText === 'string' && draft.authJsonText.trim()) {
    try {
      const parsed = JSON.parse(draft.authJsonText)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { key: 'settings.authJsonSyntaxError', params: {} }
      }
    } catch (_) {
      return { key: 'settings.authJsonSyntaxError', params: {} }
    }
  }
  return null
}

/** 列表行/持久化前清理：去掉 UI 临时字段。 */
export function cleanCodexChannelProvider(provider = {}) {
  const clone = cloneJson(provider) || {}
  delete clone.clearApiKey
  delete clone.otherModels
  delete clone.extras
  delete clone.authJsonText
  delete clone.api
  delete clone.effort
  return clone
}

/** 简易 TOML 格式整理（保留旧 ProviderForm 的排序与空行规则）。 */
export function formatCodexTomlText(text = '') {
  const lines = String(text || '').split(/\r?\n/)
  const sections = []
  let current = { header: null, keys: [], comments: [] }

  for (const raw of lines) {
    const line = raw.replace(/\r$/, '')
    const trimmed = line.trim()
    if (/^\[[^\]]+\]$/.test(trimmed)) {
      if (current.header || current.keys.length || current.comments.length) sections.push(current)
      current = { header: line, keys: [], comments: [] }
      continue
    }
    if (!trimmed || trimmed.startsWith('#')) {
      current.comments.push(line)
      continue
    }
    current.keys.push(line)
  }
  sections.push(current)

  const out = []
  const KEY_ORDER = ['model_reasoning_effort', 'model', 'model_provider', 'model_context_window', 'wire_api', 'api_format', 'name', 'base_url', 'experimental_bearer_token', 'trust_level']
  for (let index = 0; index < sections.length; index += 1) {
    const section = sections[index]
    if (section.header) {
      if (index > 0 || out.length > 0) out.push('')
      out.push(section.header)
    }
    const topComments = []
    const restComments = []
    let seenKey = false
    for (const comment of section.comments) {
      if (!seenKey && (!comment.trim() || comment.trim().startsWith('#'))) topComments.push(comment)
      else {
        seenKey = true
        restComments.push(comment)
      }
    }
    for (const comment of topComments) out.push(comment)
    section.keys.sort((a, b) => {
      const ka = (a.match(/^([a-z_]+)/)?.[1] || '').toLowerCase()
      const kb = (b.match(/^([a-z_]+)/)?.[1] || '').toLowerCase()
      const oa = KEY_ORDER.indexOf(ka)
      const ob = KEY_ORDER.indexOf(kb)
      if (oa >= 0 && ob >= 0) return oa - ob
      if (oa >= 0) return -1
      if (ob >= 0) return 1
      return ka.localeCompare(kb)
    })
    for (const keyLine of section.keys) out.push(keyLine)
    for (const comment of restComments) out.push(comment)
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}

export const codexChannelAdapter = {
  read: readCodexChannelProvider,
  write: writeCodexChannelProvider,
  validate: validateCodexChannelDraft,
  cleanProvider: cleanCodexChannelProvider,
  clean: cleanCodexChannelProvider,
}
