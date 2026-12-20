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

/**
 * 已存渠道的公开形状把凭据脱敏成空串。编辑器里用明确的“已保存（不回显）”占位替代空引号，
 * 避免用户误以为 Key 被删；保存前会还原成空串，由主进程按来源行保留原秘密。
 */
export const SAVED_SECRET_SENTINEL = '已保存（不回显）'

const SECRET_FIELD_NAME_RE = /(?:^|[_-])(?:api[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|secret|password|token)$/i
const TOML_SECRET_ASSIGN_RE = /^(\s*)([A-Za-z0-9_-]+)(\s*=\s*)(["'])([^"'\r\n]*)\4\s*$/

function isSecretFieldName(key) {
  const name = String(key || '').trim()
  if (!name) return false
  const lower = name.toLowerCase()
  if (lower === 'openai_api_key' || lower === 'authorization') return true
  return SECRET_FIELD_NAME_RE.test(name)
}

function maskSecretsForDisplay(value) {
  if (Array.isArray(value)) return value.map(maskSecretsForDisplay)
  if (!value || typeof value !== 'object') return value
  const result = {}
  for (const [key, item] of Object.entries(value)) {
    if (isSecretFieldName(key) && typeof item === 'string' && !item.trim()) {
      result[key] = SAVED_SECRET_SENTINEL
    } else if (item && typeof item === 'object') {
      result[key] = maskSecretsForDisplay(item)
    } else {
      result[key] = item
    }
  }
  return result
}

function normalizeAuthJsonSecrets(value) {
  if (Array.isArray(value)) return value.map(normalizeAuthJsonSecrets)
  if (!value || typeof value !== 'object') return value
  const result = {}
  for (const [key, item] of Object.entries(value)) {
    if (isSecretFieldName(key) && typeof item === 'string' && item.trim() === SAVED_SECRET_SENTINEL) {
      result[key] = ''
    } else if (item && typeof item === 'object') {
      result[key] = normalizeAuthJsonSecrets(item)
    } else {
      result[key] = item
    }
  }
  return result
}

function maskTomlSecretsForDisplay(tomlText) {
  if (!tomlText) return tomlText
  return String(tomlText).split(/\r?\n/).map((line) => {
    const match = line.match(TOML_SECRET_ASSIGN_RE)
    if (!match || !isSecretFieldName(match[2]) || match[5].trim()) return line
    return `${match[1]}${match[2]}${match[3]}${match[4]}${SAVED_SECRET_SENTINEL}${match[4]}`
  }).join('\n')
}

function normalizeTomlSecrets(tomlText) {
  if (!tomlText) return tomlText
  return String(tomlText).split(/\r?\n/).map((line) => {
    const match = line.match(TOML_SECRET_ASSIGN_RE)
    if (!match || !isSecretFieldName(match[2]) || match[5].trim() !== SAVED_SECRET_SENTINEL) return line
    return `${match[1]}${match[2]}${match[3]}${match[4]}${match[4]}`
  }).join('\n')
}

export function tomlHasSavedSecretPlaceholder(tomlText) {
  if (!tomlText) return false
  return String(tomlText).split(/\r?\n/).some((line) => {
    const match = line.match(TOML_SECRET_ASSIGN_RE)
    return Boolean(match && isSecretFieldName(match[2]) && match[5].trim() === SAVED_SECRET_SENTINEL)
  })
}

/** 已存渠道把 Key 输入清空回“使用已存密钥”时，toml 内所有密文字段恢复为占位文本。 */
export function maskAllTomlSecretsForDisplay(tomlText) {
  if (!tomlText) return tomlText
  return String(tomlText).split(/\r?\n/).map((line) => {
    const match = line.match(TOML_SECRET_ASSIGN_RE)
    if (!match || !isSecretFieldName(match[2])) return line
    return `${match[1]}${match[2]}${match[3]}${match[4]}${SAVED_SECRET_SENTINEL}${match[4]}`
  }).join('\n')
}

function formatAuthJsonText(authJson, key, { maskSaved = false } = {}) {
  let base = authJson && typeof authJson === 'object' && !Array.isArray(authJson)
    ? { ...authJson }
    : {}
  if (!base.OPENAI_API_KEY && key) base.OPENAI_API_KEY = key
  if (maskSaved) base = maskSecretsForDisplay(base)
  return JSON.stringify(base, null, 2)
}

/** 已存渠道（公开形状或旧形状）→ 公共渠道表单草稿。 */
export function readCodexChannelProvider(provider = {}) {
  const source = provider && typeof provider === 'object' ? provider : {}
  const draft = cloneJson(source) || {}
  delete draft.clearApiKey
  const tomlDraft = extractProviderDraftFromToml(source.tomlText || '')
  const split = splitModelDraft(source)
  const altModels = Array.isArray(source.alternativeModels) ? source.alternativeModels : []
  const declaredModels = Array.isArray(source.models) && source.models.length
    ? source.models
    : altModels
  const modelSplit = declaredModels.length
    ? splitModelDraft({ model: source.model || tomlDraft.model || '', models: declaredModels })
    : split

  draft.name = String(source.name || tomlDraft.name || '')
  draft.note = String(source.note || '')
  draft.key = String(source.key || tomlDraft.apiKey || '')
  draft.url = String(source.url || tomlDraft.url || '')
  draft.model = String(source.model || tomlDraft.model || modelSplit.model || '')
  draft.otherModels = Array.isArray(modelSplit.extras) ? modelSplit.extras : []
  draft.effort = ''
  draft.reasoningEffort = normalizeCodexReasoningEffort(source.reasoningEffort || tomlDraft.reasoningEffort) || ''
  draft.contextWindow = normalizeCodexContextWindow(source.contextWindow || tomlDraft.contextWindow)
  draft.api = String(source.apiFormat || tomlDraft.apiFormat || 'responses')
  draft.apiFormat = draft.api
  draft.authJson = source.authJson && typeof source.authJson === 'object'
    ? { ...source.authJson }
    : (draft.key ? { OPENAI_API_KEY: draft.key } : {})
  // 公开形状（Key 不回传）且已存 Key：用占位文本替代脱敏后的空引号。
  const maskSaved = source.hasApiKey === true && !draft.key && !tomlDraft.apiKey
  draft.authJsonText = formatAuthJsonText(draft.authJson, draft.key, { maskSaved })
  draft.tomlText = typeof source.tomlText === 'string' && source.tomlText
    ? (maskSaved ? maskTomlSecretsForDisplay(source.tomlText) : source.tomlText)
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
  row.model = String(draft.model ?? '').trim()
  const models = Array.isArray(row.models) ? row.models.map(item => String(item || '').trim()).filter(Boolean) : []
  row.models = models
  row.alternativeModels = models.slice(1)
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
  authJson = authJson && typeof authJson === 'object' && !Array.isArray(authJson)
    ? normalizeAuthJsonSecrets(authJson)
    : {}
  row.authJson = authJson
  row.tomlText = normalizeTomlSecrets(typeof draft.tomlText === 'string' ? draft.tomlText : '')
  // 占位文本/空串不能当新 Key：只有用户真的填了新值才覆盖主进程里的已存秘密。
  if (!String(row.key || '').trim() && typeof authJson.OPENAI_API_KEY === 'string') {
    const authKey = authJson.OPENAI_API_KEY.trim()
    if (authKey) row.key = authKey
  }
  if (!String(row.key || '').trim()) {
    const tomlKey = extractProviderDraftFromToml(row.tomlText).apiKey
    if (tomlKey) row.key = tomlKey
  }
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
