// 渠道表单的纯逻辑（不依赖 Vue）：模型列表的归一、排序与默认标记切换、
// 渠道“测试连接 / 获取模型列表”结果的文案。
// 保存时 `model` 是用户标星的默认模型 ID，`models` 是用户排好序的完整模型 ID 数组；
// 默认模型在数组中的位置完全由用户排序决定（不再强制抽到下标 0），
// 仅当旧数据里的 `model` 不在 `models` 中时才补入头部兼容。

function toId(value) {
  return String(typeof value === 'string' || typeof value === 'number' ? value : (value && value.id) || '').trim()
}

function pushId(ids, value) {
  const id = toId(value)
  if (id && !ids.includes(id)) ids.push(id)
}

/**
 * 已保存的 `models`（字符串或 `{ id }` 条目）→ 去重后的模型 ID（严格保持原顺序）。
 * 若传入了 `defaultModel` 且不在 `models` 里，则补到头部以兼容旧数据；
 * 若已在 `models` 中，则保持其在 `models` 里的原位置不动。
 */
export function toModelIds(models, defaultModel = '') {
  const ids = []
  for (const value of Array.isArray(models) ? models : []) pushId(ids, value)
  const defaultId = toId(defaultModel)
  if (defaultId && !ids.includes(defaultId)) ids.unshift(defaultId)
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
 * （只读或可勾选，见 ProviderChannelForm 的 endpointModelsReadOnly）。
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

/**
 * 表单草稿 → 保存载荷的 `model` / `models`：
 * - 传入有序完整列表 `models` 时保持原顺序；`model` 若在列表中则原地保留为默认，否则补入头部；
 * - 没标默认模型时，用列表第 1 项当默认；
 * - 兼容旧调用方只传 `{ model, extras }` 的情形。
 */
export function buildChannelModels({ model = '', models, extras } = {}) {
  const defaultId = toId(model)
  const source = Array.isArray(models) ? models : (Array.isArray(extras) ? extras : [])
  const ids = toModelIds(source, defaultId)
  const resolvedDefault = defaultId && ids.includes(defaultId) ? defaultId : (ids[0] || '')
  return { model: resolvedDefault, models: ids }
}

/**
 * 已保存的 `model` / `models` → 表单里的默认模型 `model`、完整有序列表 `models`，
 * 以及向后兼容的非默认项 `extras`（按原顺序排除默认模型）。
 */
export function splitChannelModels({ model = '', models = [] } = {}) {
  const ids = toModelIds(models, model)
  const rawDefault = toId(model)
  const resolvedDefault = rawDefault && ids.includes(rawDefault) ? rawDefault : (ids[0] || '')
  const extras = ids.filter(id => id !== resolvedDefault)
  return { model: resolvedDefault, models: ids, extras }
}

/** 点击某个已启用模型的星标设为默认：绝不改变列表顺序。 */
export function setDefaultChannelModel(models, modelId) {
  const ids = toModelIds(models, '')
  const id = toId(modelId)
  if (!id) return { model: ids[0] || '', models: ids }
  if (!ids.includes(id)) ids.push(id)
  return { model: id, models: ids }
}

/**
 * 勾选/取消勾选模型选择器中的某个型号：
 * - 勾选：追加到末尾；若原本列表为空（或无默认），自动成为默认模型；
 * - 取消勾选：移除该项；若移除的是当前默认模型，剩余第 1 项自动接任默认模型。
 */
export function toggleChannelModel(models, defaultModel, modelId) {
  const ids = toModelIds(models, defaultModel)
  const curDefault = toId(defaultModel)
  const id = toId(modelId)
  const safeDefault = curDefault && ids.includes(curDefault) ? curDefault : (ids[0] || '')
  if (!id) return { model: safeDefault, models: ids }
  if (ids.includes(id)) {
    const nextModels = ids.filter(item => item !== id)
    const nextDefault = safeDefault === id ? (nextModels[0] || '') : (safeDefault && nextModels.includes(safeDefault) ? safeDefault : (nextModels[0] || ''))
    return { model: nextDefault, models: nextModels }
  }
  const nextModels = [...ids, id]
  const nextDefault = safeDefault || id
  return { model: nextDefault, models: nextModels }
}

/**
 * 手动输入添加模型：
 * - 空输入返回 `{ ok: false, reason: 'empty', ... }`；
 * - 已存在返回 `{ ok: false, reason: 'duplicate', id, ... }`；
 * - 新模型追加到末尾，列表原本为空时自动成为默认模型。
 */
export function addChannelModel(models, defaultModel, rawId) {
  const ids = toModelIds(models, defaultModel)
  const curDefault = toId(defaultModel)
  const safeDefault = curDefault && ids.includes(curDefault) ? curDefault : (ids[0] || '')
  const id = toId(rawId)
  if (!id) return { ok: false, reason: 'empty', id: '', model: safeDefault, models: ids }
  if (ids.includes(id)) return { ok: false, reason: 'duplicate', id, model: safeDefault, models: ids }
  const nextModels = [...ids, id]
  const nextDefault = safeDefault || id
  return { ok: true, id, model: nextDefault, models: nextModels }
}

/** 删除某个已启用模型：若删掉的是默认模型，则剩余第 1 项接任默认模型。 */
export function removeChannelModel(models, defaultModel, modelId) {
  const ids = toModelIds(models, defaultModel)
  const curDefault = toId(defaultModel)
  const safeDefault = curDefault && ids.includes(curDefault) ? curDefault : (ids[0] || '')
  const id = toId(modelId)
  if (!id || !ids.includes(id)) return { model: safeDefault, models: ids }
  const nextModels = ids.filter(item => item !== id)
  const nextDefault = safeDefault === id ? (nextModels[0] || '') : (safeDefault && nextModels.includes(safeDefault) ? safeDefault : (nextModels[0] || ''))
  return { model: nextDefault, models: nextModels }
}

/** 拖拽调整已启用模型顺序（将 fromIndex 移到 toIndex），返回新数组。 */
export function reorderChannelModels(models, fromIndex, toIndex) {
  const ids = toModelIds(models, '')
  if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) return ids
  if (fromIndex < 0 || fromIndex >= ids.length || toIndex < 0 || toIndex >= ids.length) return ids
  if (fromIndex === toIndex) return ids
  const next = [...ids]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return next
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
