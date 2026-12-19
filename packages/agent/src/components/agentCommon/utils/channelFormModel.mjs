// Antigravity / WorkBuddy 渠道表单的纯逻辑（不依赖 Vue）：模型列表的归一与拆分、
// 渠道“测试连接 / 获取模型列表”结果的文案。保存时 `model` 是默认模型，`models` 是全部模型（默认模型排第一）。

function pushId(ids, value) {
  const id = String(typeof value === 'string' ? value : (value && value.id) || '').trim()
  if (id && !ids.includes(id)) ids.push(id)
}

/** 已保存的 `models`（字符串或 `{ id }` 条目）→ 去重后的模型 ID，默认模型排第一。 */
export function toModelIds(models, defaultModel = '') {
  const ids = []
  pushId(ids, defaultModel)
  for (const value of Array.isArray(models) ? models : []) pushId(ids, value)
  return ids
}

/** 字符串 / `{ id }` / `{ id, name }` 条目 → 去重后的 `{ id, name }`，顺序跟随输入。 */
export function toModelItems(models) {
  const items = []
  const seen = new Set()
  for (const value of Array.isArray(models) ? models : []) {
    const entry = typeof value === 'string' ? { id: value } : (value && typeof value === 'object' ? value : {})
    const id = String(entry.id ?? entry.value ?? '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    items.push({ id, name: String(entry.name || entry.label || '').trim() })
  }
  return items
}

/**
 * 表单里的型号按来源分组：真实来源（CLI 会话实际提供的型号）在前，端点返回的清单在后，
 * 与真实来源重名的不再重复列。端点那一组能不能勾选由表单按调用方的声明决定
 * （Antigravity 只读、WorkBuddy 可勾选，见 ProviderChannelForm 的 endpointModelsReadOnly）。
 * 两份都没有时返回空数组，界面保持原样。
 */
export function groupModelChoices({ sessionModels = [], fetched = [] } = {}) {
  const session = toModelItems(sessionModels)
  const seen = new Set(session.map(item => item.id))
  const endpoint = toModelItems(fetched).filter(item => !seen.has(item.id))
  return [
    ...(session.length ? [{ source: 'session', items: session }] : []),
    ...(endpoint.length ? [{ source: 'endpoint', items: endpoint }] : []),
  ]
}

/** 表单草稿 → 保存载荷的 `model` / `models`：没填默认模型时，用第一个其他模型当默认。 */
export function buildChannelModels({ model = '', extras = [] } = {}) {
  const ids = toModelIds(extras, String(model || '').trim())
  return { model: ids[0] || '', models: ids }
}

/** 已保存的 `model` / `models` → 表单里的 默认模型 + 其他模型。 */
export function splitChannelModels({ model = '', models = [] } = {}) {
  const ids = toModelIds(models, model)
  return { model: ids[0] || '', extras: ids.slice(1) }
}

/**
 * WorkBuddy 的 models.json 条目：仍被选中的模型保留它原有的其它字段（vendor、图标等），
 * 新加入的模型只有 `id`。顺序与传入的 `ids` 一致。
 */
export function keepModelEntries(previousEntries, ids) {
  const entries = Array.isArray(previousEntries) ? previousEntries : []
  return (Array.isArray(ids) ? ids : []).map(id => {
    const found = entries.find(entry => entry && typeof entry === 'object' && entry.id === id)
    return found ? { ...found } : { id }
  })
}

/** 主进程返回的短错误码 → 可展示的原因；其它情况原因已经是可以直接展示的短文本。 */
export function probeErrorReason(result, t) {
  const error = String((result && result.error) || '')
  // 鉴权失败（401 / 403）说人话，不把端点返回的原始 JSON 甩给用户。
  const status = Number(result && result.status) || Number(/^HTTP (\d{3})\b/.exec(error)?.[1]) || 0
  if (status === 401 || status === 403) return t('agent.probeAuthFailed', { status })
  if (error === 'missing_key') return t('agent.probeMissingKey')
  if (error === 'missing_url') return t('agent.probeMissingUrl')
  if (error === 'invalid_url') return t('agent.probeInvalidUrl')
  if (error === 'timeout') return t('agent.probeTimeout')
  const network = /^network:\s*(.*)$/.exec(error)
  if (network) return t('agent.probeNetwork', { reason: network[1] })
  return error || t('settings.apiKeyInvalidShort')
}

/** 探测结果 `{ ok, elapsed, models, error }` → `{ kind: 'ok' | 'empty' | 'error', text }`。 */
export function describeProbe(result, t) {
  if (!result) return null
  if (result.ok) {
    const count = Array.isArray(result.models) ? result.models.length : 0
    return count
      ? { kind: 'ok', text: t('agent.connectionOk', { count, ms: result.elapsed }) }
      : { kind: 'empty', text: t('agent.connectionNoModels') }
  }
  return { kind: 'error', text: t('agent.connectionFailed', { reason: probeErrorReason(result, t) }) }
}

// ── 渠道的 API 格式（OpenAI 系端点）：表单下拉与地址预设联动 ─────────────────────────────

function apiFormatIds(formats) {
  return (Array.isArray(formats) ? formats : [])
    .map(item => (typeof item === 'string' ? item : item?.id))
    .filter(Boolean)
}

/** 已保存 / 传入的 api 值 → 表单提供的某个格式 id；没有可选格式时返回 ''。 */
export function normalizeApiFormat(value, formats = []) {
  const offered = apiFormatIds(formats)
  if (!offered.length) return ''
  const raw = String(value ?? '').trim()
  if (offered.includes(raw)) return raw
  const responses = raw === 'responses' || raw === 'openai-responses'
  const chat = raw === 'chat' || raw === 'openai-completions'
  if (responses) return offered.find(id => id === 'openai-responses' || id === 'responses') || offered[0]
  if (chat) return offered.find(id => id === 'openai-completions' || id === 'chat') || offered[0]
  return offered[0]
}

/** 渠道的 API 格式 → 地址预设的协议筛选（'chat' | 'responses'）；没有可选格式时不筛。 */
export function presetFormatForApi(value, formats = []) {
  if (!apiFormatIds(formats).length) return ''
  const raw = String(value ?? '').trim()
  return raw === 'responses' || raw === 'openai-responses' ? 'responses' : 'chat'
}

/** 地址预设的协议 → 表单提供的某个格式 id；不在可选项里时返回 ''。 */
export function presetFormatToApi(presetFormat, formats = []) {
  const offered = apiFormatIds(formats)
  if (!offered.length) return ''
  if (presetFormat === 'responses') {
    return offered.find(id => id === 'openai-responses' || id === 'responses') || ''
  }
  if (presetFormat === 'chat') {
    return offered.find(id => id === 'openai-completions' || id === 'chat') || ''
  }
  return ''
}

/** 渠道的 API 格式 id → 选项文案的 i18n 键（供未传自定义文案的调用方使用）。 */
export function apiFormatLabelKey(id) {
  if (id === 'responses') return 'agent.apiFormatResponses'
  if (id === 'chat') return 'agent.apiFormatChat'
  if (id === 'openai-responses') return 'agent.apiFormatOpenaiResponses'
  if (id === 'openai-completions') return 'agent.apiFormatChatCompletions'
  return ''
}

/**
 * 表单“默认模型”输入框的候选清单：当前已选的全部模型 → CLI 会话实际提供的模型 →
 * 端点返回的模型（只读端点清单不列）→ 调用方给的建议；去重并保持顺序。
 */
export function buildModelSuggestions({
  selectedIds = [],
  sessionModels = [],
  fetched = [],
  modelOptions = [],
  endpointModelsReadOnly = false,
} = {}) {
  const ids = [
    ...toModelIds(selectedIds, ''),
    ...toModelItems(sessionModels).map(item => item.id),
    ...(endpointModelsReadOnly ? [] : toModelItems(fetched).map(item => item.id)),
    ...toModelIds(modelOptions, ''),
  ]
  return [...new Set(ids.filter(Boolean))]
}
