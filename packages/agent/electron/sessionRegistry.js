/**
 * Session Registry — legacy JSON-file-based session identity/runtime store.
 *
 * T201: Session identity & runtime have moved to SQLite (`mindcraft.db` via
 * `sessionRepository.js`).  This module is retained for:
 *
 *  - Draft / instruction persistence (still JSON — unchanged)
 *  - Read fallback during the compatibility window
 *  - `restorePanelStateFromSessionRegistry` (Codex panel recovery)
 *
 * Identity write helpers below remain only to support draft/instruction records
 * and compatibility tests. Production identity writes go through SQLite.
 */

const fs = require('fs')
const path = require('path')
const { getMindCraftUserDataDir } = require('./userDataPath')
const { resolveProvider } = require('./providers')
const { perfStartIpc } = require('./shared/mainPerfProbe')

const REGISTRY_DIR_NAME = 'session-registry'
const SCHEMA_VERSION = 1
const INDEX_SCHEMA_VERSION = 2
const MAX_INSTRUCTION_DESCRIPTION_CHARS = 1000
const MAX_INSTRUCTION_CONTENT_CHARS = 100000
const MAX_INSTRUCTION_ATTACHMENTS = 20
const MAX_INSTRUCTION_ATTACHMENT_CHARS = 4096
const MAX_REGISTRY_CACHE_ROOTS = 16

// Per-registryRoot lazy in-memory index to eliminate repeated synchronous
// directory scans (readdirSync + 486× readFileSync) on T201 post-migration misses.
const _registryMemCache = new Map()

function normalizeRegistryRootKey(options = {}) {
  const resolved = path.resolve(getSessionRegistryRoot(options))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

// T173: per-chatKey draft 读缓存，写操作时更新/失效。
// cache key = registryRoot + "::" + chatKey，隔离不同 userDataDir。
const _draftCache = new Map()

function _draftCacheKey(chatKey, options = {}) {
  return getSessionRegistryRoot(options) + '::' + normalizeString(chatKey)
}

// T178: per-chatKey instruction 读缓存，写操作时失效。
// 复用 _draftCache 的 key 隔离模式。
const _instructionCache = new Map()

function _instructionCacheKey(chatKey, options = {}) {
  return getSessionRegistryRoot(options) + '::instruction::' + normalizeString(chatKey)
}

function getUserDataDir(options = {}) {
  if (options.userDataDir) return options.userDataDir
  return getMindCraftUserDataDir(options)
}

function getSessionRegistryRoot(options = {}) {
  return path.join(getUserDataDir(options), REGISTRY_DIR_NAME)
}

function getSessionsDir(options = {}) {
  return path.join(getSessionRegistryRoot(options), 'sessions')
}

function getInstructionsDir(options = {}) {
  return path.join(getSessionRegistryRoot(options), 'instructions')
}

function getIndexPath(options = {}) {
  return path.join(getSessionRegistryRoot(options), 'index.json')
}

function encodeRecordName(chatKey) {
  return encodeURIComponent(String(chatKey || '').trim())
}

function getSessionRecordPath(chatKey, options = {}) {
  const safeName = encodeRecordName(chatKey)
  if (!safeName) return ''
  return path.join(getSessionsDir(options), `${safeName}.json`)
}

function getInstructionRecordPath(instructionId, options = {}) {
  const safeName = encodeRecordName(instructionId)
  if (!safeName) return ''
  return path.join(getInstructionsDir(options), `${safeName}.json`)
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

function readJson(filePath, fallback = null) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return fallback
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch (_) {
    return fallback
  }
}

function writeJsonAtomic(filePath, data) {
  ensureDir(path.dirname(filePath))
  const tmp = `${filePath}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
  fs.renameSync(tmp, filePath)
}

function normalizeAgent(agent) {
  const raw = String(agent || '').trim().toLowerCase()
  return resolveProvider(raw)?.id || raw || 'unknown'
}

function normalizeString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeProviderPath(value) {
  return normalizeString(value).replace(/\\/g, '/').toLowerCase()
}

function normalizeTitleSource(value) {
  const raw = normalizeString(value).toLowerCase()
  if (raw === 'user' || raw === 'auto' || raw === 'provider') return raw
  return ''
}

function normalizeRuntimeFields(fields = {}) {
  const normalizedRuntime = {}
  for (const [key, value] of Object.entries(fields)) {
    const normalized = normalizeString(value)
    if (normalized) normalizedRuntime[key] = normalized
  }
  return normalizedRuntime
}

function createRegistryChatKey(agent) {
  const declaredPrefix = resolveProvider(normalizeAgent(agent))?.sessionKeyPrefix
  const prefix = declaredPrefix ? declaredPrefix.replace(/-$/, '') : 'session'
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function inferTitleSource(chat = {}) {
  const explicit = normalizeTitleSource(chat.titleSource)
  if (explicit) return explicit
  if (chat._userRenamed === true) return 'user'
  return normalizeString(chat.name) ? 'provider' : 'auto'
}

function makeProviderKeys(agent, { cliSessionId, filePath } = {}) {
  const normalizedAgent = normalizeAgent(agent)
  const keys = []
  const sid = normalizeString(cliSessionId)
  const normalizedPath = normalizeProviderPath(filePath)
  if (sid) keys.push(`${normalizedAgent}:session:${sid}`)
  if (normalizedPath) keys.push(`${normalizedAgent}:path:${normalizedPath}`)
  return keys
}

function makeWildcardProviderKeys({ cliSessionId, filePath } = {}) {
  const keys = []
  const sid = normalizeString(cliSessionId)
  const normalizedPath = normalizeProviderPath(filePath)
  if (sid) keys.push(`*:session:${sid}`)
  if (normalizedPath) keys.push(`*:path:${normalizedPath}`)
  return keys
}

function getAllProviderIndexKeys(agent, binding = {}) {
  if (!binding || typeof binding !== 'object') return []
  return [
    ...makeProviderKeys(agent, binding),
    ...makeWildcardProviderKeys(binding),
  ]
}

function getLookupProviderKeys(agent, { cliSessionId, filePath } = {}) {
  const normalizedAgent = normalizeAgent(agent)
  if (normalizedAgent === 'unknown') {
    return makeWildcardProviderKeys({ cliSessionId, filePath })
  }
  return makeProviderKeys(normalizedAgent, { cliSessionId, filePath })
}

function getProviderKeysFromRecord(record = {}) {
  return makeProviderKeys(record.agent, {
    cliSessionId: record.provider?.cliSessionId,
    filePath: record.provider?.filePath,
  })
}

function isPollutedChatKey(record = {}) {
  const chatKey = normalizeString(record.chatKey)
  if (!chatKey) return false
  const provider = record.provider || {}
  if (normalizeString(provider.cliSessionId) && chatKey === normalizeString(provider.cliSessionId)) return true
  const filePath = normalizeString(provider.filePath)
  if (filePath && chatKey === path.basename(filePath, path.extname(filePath))) return true
  return false
}

function chooseTitle(current = {}, incoming = {}) {
  const currentTitle = normalizeString(current.title)
  const incomingTitle = normalizeString(incoming.title)
  const currentSource = normalizeTitleSource(current.titleSource)
  const incomingSource = normalizeTitleSource(incoming.titleSource)
  if (currentTitle && currentSource === 'user' && incomingSource !== 'user') {
    return { title: currentTitle, titleSource: currentSource }
  }
  if (incomingTitle) {
    return { title: incomingTitle, titleSource: incomingSource || 'provider' }
  }
  return {
    title: currentTitle,
    titleSource: currentSource || (currentTitle ? 'provider' : 'auto'),
  }
}

function stableJson(value) {
  if (value === undefined) return 'null'
  if (!value || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(item => stableJson(item)).join(',')}]`
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
}

function hasMeaningfulRecordChange(current = {}, next = {}) {
  const fields = ['chatKey', 'agent', 'projectId', 'cwd', 'title', 'titleSource', 'description']
  for (const field of fields) {
    if (normalizeString(current[field]) !== normalizeString(next[field])) return true
  }
  for (const field of ['provider', 'runtime', 'instruction', 'metadata', 'draft']) {
    if (stableJson(current[field] || {}) !== stableJson(next[field] || {})) return true
  }
  return false
}

function normalizeRuntime(agent, chat = {}) {
  const normalize = resolveProvider(agent)?.sessionRegistry?.normalizeRuntime
  if (normalize) return normalize(chat, { normalizeString })
  // 未声明 normalizeRuntime 的 provider 沿用通用形状（effort / modelTier）。
  return {
    model: normalizeString(chat.model),
    effort: normalizeString(chat.effort),
    modelTier: normalizeString(chat.modelTier),
    reasoningEffort: null,
  }
}

function normalizeTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const time = new Date(value).getTime()
    if (Number.isFinite(time)) return time
  }
  return 0
}

/** 可选 hook：返回 false 表示该 chat 不入会话库（如 CodeX 的空本地草稿）。 */
function shouldPersistPanelChat(agent, chat) {
  const hook = resolveProvider(agent)?.sessionRegistry?.shouldPersistPanelChat
  return hook ? hook(chat) !== false : true
}

function buildSessionRecordFromChat(agent, project = {}, chat = {}) {
  const chatKey = normalizeString(chat.sessionId) || normalizeString(chat.id)
  if (!chatKey) return null
  if (!shouldPersistPanelChat(agent, chat)) return null
  const createdAt = normalizeTimestamp(chat.createdAt)
  const updatedAt = normalizeTimestamp(chat.updatedAt) || createdAt || Date.now()
  const metadata = chat.metadata && typeof chat.metadata === 'object' ? { ...chat.metadata } : {}
  if (chat._resumeAllowed === false) metadata.resumeAllowed = false
  return {
    schemaVersion: SCHEMA_VERSION,
    chatKey,
    agent: normalizeAgent(agent),
    projectId: normalizeString(project.id),
    cwd: normalizeString(project.cwd),
    title: normalizeString(chat.name),
    titleSource: inferTitleSource(chat),
    description: normalizeString(chat.description),
    metadata,
    provider: {
      cliSessionId: normalizeString(chat.cliSessionId),
      filePath: normalizeString(chat.filePath),
    },
    runtime: normalizeRuntime(agent, chat),
    // Only attach instruction when the upstream chat carries real instruction data.
    // Avoids overwriting an existing enabled instruction with an empty default
    // during syncPanelStateSessions / buildSessionRecordFromChat.
    ...(chat.instruction?.enabled || (chat.instruction?.content && String(chat.instruction.content).trim()) || (Array.isArray(chat.instruction?.attachments) && chat.instruction.attachments.length > 0)
      ? {
          instruction: {
            enabled: Boolean(chat.instruction.enabled),
            instructionId: normalizeString(chat.instruction.instructionId),
            title: normalizeString(chat.instruction.title),
            description: normalizeString(chat.instruction.description),
            content: typeof chat.instruction.content === 'string' ? chat.instruction.content : '',
            attachments: Array.isArray(chat.instruction.attachments) ? chat.instruction.attachments.filter(Boolean) : [],
          },
        }
      : {}),
    createdAt,
    updatedAt,
  }
}

function normalizeInstructionRecord(data = {}) {
  const id = normalizeString(data.id)
  return {
    schemaVersion: SCHEMA_VERSION,
    id,
    title: normalizeString(data.title),
    description: normalizeString(data.description),
    content: typeof data.content === 'string' ? data.content : '',
    attachments: Array.isArray(data.attachments) ? data.attachments.filter(Boolean) : [],
    createdAt: normalizeTimestamp(data.createdAt) || Date.now(),
    updatedAt: normalizeTimestamp(data.updatedAt) || Date.now(),
  }
}

function normalizeInstructionAttachments(value) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    if (!item) continue
    if (out.length >= MAX_INSTRUCTION_ATTACHMENTS) {
      const error = new Error('too many attachments')
      error.code = 'attachments_too_many'
      throw error
    }
    const serialized = typeof item === 'string' ? item : JSON.stringify(item)
    if (serialized.length > MAX_INSTRUCTION_ATTACHMENT_CHARS) {
      const error = new Error('attachment too large')
      error.code = 'attachment_too_large'
      throw error
    }
    out.push(item)
  }
  return out
}

function normalizeSessionInstructionInput(data = {}) {
  const description = normalizeString(data.description) || normalizeString(data.summary) || normalizeString(data.title)
  const content = typeof data.content === 'string' ? data.content : ''
  if (description.length > MAX_INSTRUCTION_DESCRIPTION_CHARS) {
    return { ok: false, error: 'description_too_large' }
  }
  if (content.length > MAX_INSTRUCTION_CONTENT_CHARS) {
    return { ok: false, error: 'content_too_large' }
  }
  try {
    return {
      ok: true,
      value: {
        enabled: Boolean(data.enabled),
        description,
        content,
        attachments: normalizeInstructionAttachments(data.attachments),
      },
    }
  } catch (err) {
    return { ok: false, error: err?.code || 'invalid_attachments' }
  }
}

function normalizeSessionTitleContext(data = {}) {
  const runtime = data.runtime && typeof data.runtime === 'object' ? data.runtime : {}
  const normalizedRuntime = normalizeRuntimeFields({
    model: runtime.model || data.model,
    effort: runtime.effort || data.effort,
    modelTier: runtime.modelTier || data.modelTier,
    reasoningEffort: runtime.reasoningEffort || data.reasoningEffort,
  })
  return {
    agent: normalizeAgent(data.agent),
    projectId: normalizeString(data.projectId),
    cwd: normalizeString(data.cwd),
    cliSessionId: normalizeString(data.cliSessionId || data.providerSessionId),
    filePath: normalizeString(data.filePath),
    runtime: normalizedRuntime,
  }
}

function normalizeSessionDraftInput(data = {}) {
  const text = typeof data === 'string'
    ? data
    : (typeof data?.text === 'string' ? data.text : '')
  return {
    text,
    updatedAt: normalizeTimestamp(data?.updatedAt) || Date.now(),
  }
}

function readIndexFromDisk(options = {}) {
  const index = readJson(getIndexPath(options), { schemaVersion: INDEX_SCHEMA_VERSION, sessions: {}, providers: {} })
  if (!index || typeof index !== 'object') return { schemaVersion: INDEX_SCHEMA_VERSION, sessions: {}, providers: {} }
  if (!index.sessions || typeof index.sessions !== 'object') index.sessions = {}
  if (!index.providers || typeof index.providers !== 'object') index.providers = {}
  index.schemaVersion = Number(index.schemaVersion) || SCHEMA_VERSION
  return index
}

function _unindexRecord(entry, chatKey) {
  const key = normalizeString(chatKey)
  if (!entry || !key) return
  const prev = entry.byChatKey.get(key)
  if (!prev) return
  entry.byChatKey.delete(key)
  for (const pKey of getAllProviderIndexKeys(prev.agent, prev.provider)) {
    const set = entry.byProviderKey.get(pKey)
    if (set) {
      set.delete(key)
      if (set.size === 0) entry.byProviderKey.delete(pKey)
    }
  }
  for (const dKey of getAllProviderIndexKeys(prev.agent, prev.metadata?.detachedProviderBinding)) {
    const set = entry.byDetachedProviderKey.get(dKey)
    if (set) {
      set.delete(key)
      if (set.size === 0) entry.byDetachedProviderKey.delete(dKey)
    }
  }
}

function _indexRecord(entry, record) {
  const key = normalizeString(record?.chatKey)
  if (!entry || !key) return
  _unindexRecord(entry, key)
  entry.byChatKey.set(key, record)
  for (const pKey of getAllProviderIndexKeys(record.agent, record.provider)) {
    let set = entry.byProviderKey.get(pKey)
    if (!set) {
      set = new Set()
      entry.byProviderKey.set(pKey, set)
    }
    set.add(key)
  }
  for (const dKey of getAllProviderIndexKeys(record.agent, record.metadata?.detachedProviderBinding)) {
    let set = entry.byDetachedProviderKey.get(dKey)
    if (!set) {
      set = new Set()
      entry.byDetachedProviderKey.set(dKey, set)
    }
    set.add(key)
  }
}

function loadRegistryMemoryEntry(options = {}) {
  const entry = {
    root: getSessionRegistryRoot(options),
    index: readIndexFromDisk(options),
    byChatKey: new Map(),
    byProviderKey: new Map(),
    byDetachedProviderKey: new Map(),
  }
  const dir = getSessionsDir(options)
  let dirEntries = []
  try {
    dirEntries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (_) {
    return entry
  }
  for (const item of dirEntries) {
    if (!item.isFile() || !item.name.endsWith('.json')) continue
    const record = readJson(path.join(dir, item.name), null)
    if (record?.chatKey) _indexRecord(entry, record)
  }
  return entry
}

function getRegistryMemoryEntry(options = {}) {
  const rootKey = normalizeRegistryRootKey(options)
  const cached = _registryMemCache.get(rootKey)
  if (cached) {
    _registryMemCache.delete(rootKey)
    _registryMemCache.set(rootKey, cached)
    return cached
  }
  const entry = loadRegistryMemoryEntry(options)
  if (_registryMemCache.size >= MAX_REGISTRY_CACHE_ROOTS) {
    const oldestKey = _registryMemCache.keys().next().value
    if (oldestKey !== undefined) _registryMemCache.delete(oldestKey)
  }
  _registryMemCache.set(rootKey, entry)
  return entry
}

function clearSessionRegistryMemoryCache(options) {
  if (options && typeof options === 'object' && (options.userDataDir || options.app)) {
    const rootKey = normalizeRegistryRootKey(options)
    _registryMemCache.delete(rootKey)
    const rootPrefix = getSessionRegistryRoot(options) + '::'
    for (const key of [..._draftCache.keys()]) {
      if (key.startsWith(rootPrefix)) _draftCache.delete(key)
    }
    for (const key of [..._instructionCache.keys()]) {
      if (key.startsWith(rootPrefix)) _instructionCache.delete(key)
    }
    return
  }
  _registryMemCache.clear()
  _draftCache.clear()
  _instructionCache.clear()
}

function readIndex(options = {}) {
  return getRegistryMemoryEntry(options).index
}

function writeIndex(index, options = {}) {
  const normalized = {
    schemaVersion: INDEX_SCHEMA_VERSION,
    sessions: index?.sessions && typeof index.sessions === 'object' ? index.sessions : {},
    providers: index?.providers && typeof index.providers === 'object' ? index.providers : {},
  }
  writeJsonAtomic(getIndexPath(options), normalized)
  const rootKey = normalizeRegistryRootKey(options)
  const cached = _registryMemCache.get(rootKey)
  if (cached) cached.index = normalized
}

function removeIndexReferences(index, chatKey) {
  if (!index || !chatKey) return
  if (index.sessions?.[chatKey]) delete index.sessions[chatKey]
  for (const [providerKey, mappedChatKey] of Object.entries(index.providers || {})) {
    if (mappedChatKey === chatKey) delete index.providers[providerKey]
  }
}

function getSessionRecord(chatKey, options = {}) {
  const key = normalizeString(chatKey)
  if (!key) return null
  return getRegistryMemoryEntry(options).byChatKey.get(key) || null
}

function findIndexedRecordForProvider(record = {}, index = {}, options = {}) {
  const entry = getRegistryMemoryEntry(options)
  for (const key of getProviderKeysFromRecord(record)) {
    const chatKey = index.providers?.[key]
    if (!chatKey || chatKey === record.chatKey) continue
    const existing = entry.byChatKey.get(chatKey)
    if (existing?.chatKey) return existing
  }
  return null
}

function findProviderOwnerRecords(record = {}, index = {}, options = {}) {
  const lookupKeys = getLookupProviderKeys(record.agent, {
    cliSessionId: record.provider?.cliSessionId,
    filePath: record.provider?.filePath,
  })
  if (!lookupKeys.length) return []

  const entry = getRegistryMemoryEntry(options)
  const normalizedAgent = normalizeAgent(record.agent)
  const byChatKey = new Map()
  const addCandidate = (candidate) => {
    if (!candidate?.chatKey) return
    if (normalizedAgent !== 'unknown' && normalizeAgent(candidate.agent) !== normalizedAgent) return
    byChatKey.set(candidate.chatKey, candidate)
  }

  for (const key of getProviderKeysFromRecord(record)) {
    const chatKey = index.providers?.[key]
    if (chatKey) addCandidate(entry.byChatKey.get(chatKey))
  }

  for (const key of lookupKeys) {
    const activeOwners = entry.byProviderKey.get(key)
    if (activeOwners) {
      for (const chatKey of activeOwners) addCandidate(entry.byChatKey.get(chatKey))
    }
    const detachedOwners = entry.byDetachedProviderKey.get(key)
    if (detachedOwners) {
      for (const chatKey of detachedOwners) addCandidate(entry.byChatKey.get(chatKey))
    }
  }

  return Array.from(byChatKey.values())
}

function chooseProviderOwnerRecord(record = {}, index = {}, options = {}) {
  const candidates = findProviderOwnerRecords(record, index, options)
  if (!candidates.length) return null
  return candidates.slice().sort((a, b) => scoreRepairCandidate(b) - scoreRepairCandidate(a))[0] || null
}

function mergeProviderBinding(existingProvider = {}, incomingProvider = {}, source = '') {
  const existingCliSessionId = normalizeString(existingProvider.cliSessionId)
  const existingFilePath = normalizeString(existingProvider.filePath)
  const incomingCliSessionId = normalizeString(incomingProvider.cliSessionId)
  const incomingFilePath = normalizeString(incomingProvider.filePath)

  if (source === 'panel') {
    return {
      cliSessionId: existingCliSessionId || incomingCliSessionId,
      filePath: existingFilePath || incomingFilePath,
    }
  }

  return {
    cliSessionId: incomingCliSessionId || existingCliSessionId,
    filePath: incomingFilePath || existingFilePath,
  }
}

/**
 * Merge runtime fields with source-aware strategy.
 *
 * Panel source (syncPanelStateSessions) is untrusted for runtime — it can only
 * fill in fields that don't yet have a value. Non-panel sources (scan,
 * upsertRuntimeByProvider, direct upsert) are authoritative — incoming wins.
 *
 * Uses the same `existing || incoming` pattern as mergeProviderBinding
 * to handle empty strings correctly (normalizeRuntime produces '' for unset).
 */
function mergeRuntime(source, existingRuntime, effectiveRuntime) {
  const e = existingRuntime || {}
  const n = effectiveRuntime || {}

  if (source === 'panel') {
    return {
      model: e.model || n.model || '',
      effort: e.effort || n.effort || null,
      modelTier: e.modelTier || n.modelTier || '',
      reasoningEffort: e.reasoningEffort || n.reasoningEffort || null,
    }
  }

  return {
    model: n.model || e.model || '',
    effort: n.effort || e.effort || null,
    modelTier: n.modelTier || e.modelTier || '',
    reasoningEffort: n.reasoningEffort || e.reasoningEffort || null,
  }
}

function upsertSessionRecord(record, options = {}) {
  if (!record?.chatKey) return false
  const entry = getRegistryMemoryEntry(options)
  const index = entry.index
  const ownerRecords = findProviderOwnerRecords(record, index, options)
  const canonicalRecord = chooseProviderOwnerRecord(record, index, options) || findIndexedRecordForProvider(record, index, options)
  const effectiveRecord = canonicalRecord
    ? {
        ...canonicalRecord,
        ...record,
        chatKey: canonicalRecord.chatKey,
        provider: {
          ...(canonicalRecord.provider || {}),
          ...(record.provider || {}),
        },
        runtime: {
          ...(canonicalRecord.runtime || {}),
          ...(record.runtime || {}),
        },
        metadata: {
          ...(canonicalRecord.metadata || {}),
          ...(record.metadata || {}),
        },
      }
    : record
  const filePath = getSessionRecordPath(effectiveRecord.chatKey, options)
  if (!filePath) return false
  const existing = entry.byChatKey.get(normalizeString(effectiveRecord.chatKey)) || {}
  const incomingProvider = mergeProviderBinding(existing?.provider || {}, effectiveRecord.provider || {}, options.providerBindingSource)
  const titleState = chooseTitle(existing, effectiveRecord)
  const incomingInst = effectiveRecord.instruction || {}
  const hasRealInstruction = incomingInst.enabled || String(incomingInst.content || '').trim()
  const candidate = {
    ...existing,
    ...effectiveRecord,
    title: titleState.title,
    titleSource: titleState.titleSource,
    provider: incomingProvider,
    runtime: mergeRuntime(options.providerBindingSource, existing?.runtime, effectiveRecord.runtime),
    metadata: {
      ...(existing?.metadata || {}),
      ...(effectiveRecord.metadata || {}),
    },
    // Always cascade enabled flag, even when incoming has no content.
    // Without this, toggling instruction OFF with empty content would be
    // silently discarded because hasRealInstruction === false.
    // Only cascade when instruction was explicitly provided (effectiveRecord.instruction
    // exists); otherwise (e.g. syncPanelStateSessions with no instruction data),
    // preserve the existing enabled state.
    instruction: hasRealInstruction
      ? { ...(existing?.instruction || {}), ...incomingInst }
      : {
          ...(existing?.instruction || { enabled: false, instructionId: '', content: '', attachments: [] }),
          ...(effectiveRecord.instruction ? { enabled: incomingInst.enabled } : {}),
        },
    schemaVersion: SCHEMA_VERSION,
  }
  const existingUpdatedAt = normalizeTimestamp(existing?.updatedAt)
  const incomingUpdatedAt = normalizeTimestamp(effectiveRecord.updatedAt)
  const contentChanged = hasMeaningfulRecordChange(existing, candidate)
  const next = {
    ...candidate,
    updatedAt: contentChanged
      ? Math.max(Date.now(), existingUpdatedAt + 1, incomingUpdatedAt)
      : (Math.max(existingUpdatedAt, incomingUpdatedAt) || Date.now()),
  }

  // T179-P1: 提前计算 orphanChatKeys，用于 no-op 判断
  const orphanChatKeys = new Set(ownerRecords
    .map(owner => normalizeString(owner.chatKey))
    .filter(chatKey => chatKey && chatKey !== next.chatKey))
  if (record.chatKey && record.chatKey !== next.chatKey) orphanChatKeys.add(record.chatKey)

  // T179-P1: no-op 快速返回 — 内容无变化且无需处理 orphan 时跳过文件写入。
  // 额外校验 index 摘要一致性，避免 index 损坏或过期时跳过修复。
  if (!contentChanged && orphanChatKeys.size === 0 && index.sessions[next.chatKey]) {
    const idx = index.sessions[next.chatKey]
    const idxConsistent =
      normalizeString(idx.title) === normalizeString(next.title) &&
      normalizeString(idx.filePath) === normalizeString(next.provider?.filePath) &&
      normalizeString(idx.cliSessionId) === normalizeString(next.provider?.cliSessionId) &&
      idx.updatedAt === next.updatedAt &&
      normalizeString(idx.path) === normalizeString(path.relative(getSessionRegistryRoot(options), filePath).split(path.sep).join('/'))
    const providerKeysOk = getProviderKeysFromRecord(next).every(k => index.providers[k] === next.chatKey)
    if (idxConsistent && providerKeysOk) {
      return true
    }
  }

  writeJsonAtomic(filePath, next)

  removeIndexReferences(index, next.chatKey)
  for (const orphanChatKey of orphanChatKeys) {
    removeIndexReferences(index, orphanChatKey)
    _unindexRecord(entry, orphanChatKey)
    // 合并到 canonical 记录后，删除旧的孤立会话文件，
    // 避免 listSessionRecords() 扫描出重复记录。
    try {
      const orphanPath = getSessionRecordPath(orphanChatKey, options)
      if (orphanPath && fs.existsSync(orphanPath)) fs.unlinkSync(orphanPath)
    } catch (_) {}
  }
  _indexRecord(entry, next)
  index.sessions[next.chatKey] = {
    agent: next.agent,
    projectId: next.projectId,
    cwd: next.cwd,
    title: next.title,
    titleSource: next.titleSource || '',
    description: next.description || '',
    cliSessionId: next.provider?.cliSessionId || '',
    filePath: next.provider?.filePath || '',
    updatedAt: next.updatedAt,
    path: path.relative(getSessionRegistryRoot(options), filePath).split(path.sep).join('/'),
  }
  for (const key of getProviderKeysFromRecord(next)) {
    index.providers[key] = next.chatKey
  }
  writeIndex(index, options)
  // T178: 中心写入口 — 清 instruction cache，避免过期
  _instructionCache.delete(_instructionCacheKey(next.chatKey, options))
  // T183: 防御性清理 draft cache — upsert 路径（provider scan/panel sync/orphan rename）
  // 可能携带或覆盖 draft 数据，避免缓存与磁盘不一致
  _draftCache.delete(_draftCacheKey(next.chatKey, options))
  for (const orphanChatKey of orphanChatKeys) {
    _instructionCache.delete(_instructionCacheKey(orphanChatKey, options))
    _draftCache.delete(_draftCacheKey(orphanChatKey, options))
  }
  return true
}

function isDetachedProviderBinding(provider = {}, detached = null) {
  if (!detached || typeof detached !== 'object') return false
  const providerCliId = normalizeString(provider.cliSessionId)
  const providerFilePath = normalizeString(provider.filePath)
  const detachedCliId = normalizeString(detached.cliSessionId)
  const detachedFilePath = normalizeString(detached.filePath)
  return Boolean(
    (providerCliId && detachedCliId && providerCliId === detachedCliId)
    || (providerFilePath && detachedFilePath && providerFilePath === detachedFilePath)
  )
}

function findSessionRecordByDetachedProvider({ agent, filePath, cliSessionId } = {}, options = {}) {
  const normalizedAgent = normalizeAgent(agent)
  const normalizedFilePath = normalizeString(filePath)
  const normalizedCliSessionId = normalizeString(cliSessionId)
  if (!normalizedFilePath && !normalizedCliSessionId) return null

  const entry = getRegistryMemoryEntry(options)
  for (const key of getLookupProviderKeys(normalizedAgent, { cliSessionId: normalizedCliSessionId, filePath: normalizedFilePath })) {
    const owners = entry.byDetachedProviderKey.get(key)
    if (!owners || owners.size === 0) continue
    for (const chatKey of owners) {
      const record = entry.byChatKey.get(chatKey)
      if (!record?.chatKey) continue
      if (normalizedAgent !== 'unknown' && record.agent !== normalizedAgent) continue
      return record
    }
  }
  return null
}

function listSessionRecords(options = {}) {
  const entry = getRegistryMemoryEntry(options)
  return Array.from(entry.byChatKey.values())
}

function findSessionRecordByProvider({ agent, filePath, cliSessionId } = {}, options = {}) {
  const normalizedAgent = normalizeAgent(agent)
  const normalizedFilePath = normalizeString(filePath)
  const normalizedCliSessionId = normalizeString(cliSessionId)
  if (!normalizedFilePath && !normalizedCliSessionId) return null

  const entry = getRegistryMemoryEntry(options)
  const index = entry.index
  for (const key of makeProviderKeys(normalizedAgent, { cliSessionId: normalizedCliSessionId, filePath: normalizedFilePath })) {
    const chatKey = index.providers?.[key]
    if (chatKey) {
      const record = entry.byChatKey.get(chatKey)
      if (record?.chatKey) return record
    }
  }

  for (const key of getLookupProviderKeys(normalizedAgent, { cliSessionId: normalizedCliSessionId, filePath: normalizedFilePath })) {
    const owners = entry.byProviderKey.get(key)
    if (!owners || owners.size === 0) continue
    for (const chatKey of owners) {
      const record = entry.byChatKey.get(chatKey)
      if (!record?.chatKey) continue
      if (normalizedAgent !== 'unknown' && record.agent !== normalizedAgent) continue
      return record
    }
  }

  return findSessionRecordByDetachedProvider({
    agent: normalizedAgent,
    filePath: normalizedFilePath,
    cliSessionId: normalizedCliSessionId,
  }, options)
}

function resolveSessionByProvider(args = {}, options = {}) {
  return findSessionRecordByProvider(args, options)
}

function upsertRuntimeByProvider({ agent, filePath, cliSessionId, chatKey, cwd, runtime } = {}, options = {}) {
  const existing = findSessionRecordByProvider({ agent, filePath, cliSessionId }, options)
  const resolvedChatKey = existing?.chatKey || normalizeString(chatKey)
  if (!resolvedChatKey) return false
  return upsertSessionRecord({
    ...(existing || {}),
    chatKey: resolvedChatKey,
    agent: normalizeAgent(agent),
    cwd: normalizeString(cwd) || existing?.cwd || '',
    provider: {
      ...(existing?.provider || {}),
      cliSessionId: normalizeString(cliSessionId) || existing?.provider?.cliSessionId || '',
      filePath: normalizeString(filePath) || existing?.provider?.filePath || '',
    },
    runtime: {
      ...(existing?.runtime || {}),
      ...(runtime || {}),
    },
    metadata: existing?.metadata || {},
    updatedAt: Date.now(),
  }, options)
}

function deleteSessionRecord(chatKey, options = {}) {
  const resolvedChatKey = normalizeString(chatKey)
  const filePath = getSessionRecordPath(resolvedChatKey, options)
  if (!filePath) return false
  const entry = getRegistryMemoryEntry(options)
  let deleted = false
  if (entry.byChatKey.has(resolvedChatKey)) {
    _unindexRecord(entry, resolvedChatKey)
    deleted = true
  }
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath)
      deleted = true
    }
  } catch (_) {}

  const index = entry.index
  const hadSessionRef = Boolean(index.sessions?.[resolvedChatKey])
  let hadProviderRef = false
  for (const mappedChatKey of Object.values(index.providers || {})) {
    if (mappedChatKey === resolvedChatKey) {
      hadProviderRef = true
      break
    }
  }
  if (hadSessionRef || hadProviderRef) {
    removeIndexReferences(index, resolvedChatKey)
    deleted = true
  }
  if (deleted && (hadSessionRef || hadProviderRef || fs.existsSync(getIndexPath(options)))) {
    writeIndex(index, options)
  }
  _draftCache.delete(_draftCacheKey(resolvedChatKey, options))
  _instructionCache.delete(_instructionCacheKey(resolvedChatKey, options))
  return deleted
}

function readInstructionRecord(instructionId, options = {}) {
  const filePath = getInstructionRecordPath(instructionId, options)
  if (!filePath) return null
  const record = readJson(filePath, null)
  if (!record?.id) return null
  return normalizeInstructionRecord(record)
}

function getSessionInstruction(chatKey, options = {}) {
  const cacheKey = _instructionCacheKey(chatKey, options)
  const cached = _instructionCache.get(cacheKey)
  if (cached) {
    perfStartIpc('sessionRegistry.getInstruction')({ cacheHit: 1 })
    return { ...cached }
  }
  const stop = perfStartIpc('sessionRegistry.getInstruction')
  const tRecord = Date.now()
  const session = getSessionRecord(chatKey, options)
  const recordReadMs = Date.now() - tRecord
  const instructionId = normalizeString(session?.instruction?.instructionId)
  const tInstr = Date.now()
  const legacyInstruction = instructionId ? readInstructionRecord(instructionId, options) : null
  const instructionReadMs = Date.now() - tInstr
  const sessionInstruction = session?.instruction || {}
  const legacyDescription = normalizeString(sessionInstruction.description)
    || normalizeString(sessionInstruction.title)
    || legacyInstruction?.title
    || legacyInstruction?.description
    || ''
  const sessionContent = typeof sessionInstruction.content === 'string' ? sessionInstruction.content : ''
  const sessionAttachments = Array.isArray(sessionInstruction.attachments)
    ? sessionInstruction.attachments.filter(Boolean)
    : null
  const attachments = sessionAttachments && (sessionAttachments.length || !instructionId)
    ? sessionAttachments
    : (legacyInstruction?.attachments || [])
  const result = {
    enabled: Boolean(sessionInstruction.enabled),
    instructionId,
    description: normalizeString(session?.description) || legacyDescription,
    content: sessionContent || legacyInstruction?.content || '',
    attachments,
  }
  _instructionCache.set(cacheKey, { ...result })
  stop({ hasInstructionId: instructionId ? 1 : 0, recordReadMs, instructionReadMs, cacheHit: 0 })
  return result
}

function getSessionDraft(chatKey, options = {}) {
  const resolvedChatKey = normalizeString(chatKey)
  if (!resolvedChatKey) return { text: '', updatedAt: 0 }
  const cacheKey = _draftCacheKey(chatKey, options)
  const cached = _draftCache.get(cacheKey)
  if (cached) {
    perfStartIpc('sessionRegistry.getDraft')({ cacheHit: 1 })
    return { text: cached.text, updatedAt: cached.updatedAt }
  }
  const stop = perfStartIpc('sessionRegistry.getDraft')
  const session = getSessionRecord(resolvedChatKey, options)
  const draft = session?.draft && typeof session.draft === 'object' ? session.draft : {}
  const result = {
    text: typeof draft.text === 'string' ? draft.text : '',
    updatedAt: normalizeTimestamp(draft.updatedAt),
  }
  _draftCache.set(cacheKey, { text: result.text, updatedAt: result.updatedAt })
  stop({ cacheHit: 0 })
  return result
}

function setSessionDraft(chatKey, data = {}, options = {}) {
  const resolvedChatKey = normalizeString(chatKey)
  if (!resolvedChatKey) return { ok: false, error: 'missing chatKey' }
  const draft = normalizeSessionDraftInput(data)
  const now = Date.now()
  const entry = getRegistryMemoryEntry(options)
  const existing = entry.byChatKey.get(resolvedChatKey) || {}
  const record = {
    ...(existing || {}),
    schemaVersion: SCHEMA_VERSION,
    chatKey: resolvedChatKey,
    agent: normalizeAgent(existing?.agent),
    provider: existing?.provider || {},
    runtime: existing?.runtime || {},
    metadata: existing?.metadata || {},
    draft,
    createdAt: existing?.createdAt || now,
    updatedAt: Math.max(now, normalizeTimestamp(existing?.updatedAt) + 1),
  }
  writeJsonAtomic(getSessionRecordPath(resolvedChatKey, options), record)
  _indexRecord(entry, record)
  _draftCache.set(_draftCacheKey(chatKey, options), { text: draft.text, updatedAt: draft.updatedAt })
  return { ok: true, draft: getSessionDraft(resolvedChatKey, options) }
}

function clearSessionDraft(chatKey, options = {}) {
  const resolvedChatKey = normalizeString(chatKey)
  if (!resolvedChatKey) return { ok: false, error: 'missing chatKey' }
  const entry = getRegistryMemoryEntry(options)
  const existing = entry.byChatKey.get(resolvedChatKey) || null
  if (!existing?.chatKey) {
    _draftCache.set(_draftCacheKey(chatKey, options), { text: '', updatedAt: 0 })
    return { ok: true, draft: { text: '', updatedAt: 0 } }
  }
  const now = Date.now()
  const record = {
    ...existing,
    draft: { text: '', updatedAt: now },
    updatedAt: Math.max(now, normalizeTimestamp(existing.updatedAt) + 1),
  }
  writeJsonAtomic(getSessionRecordPath(resolvedChatKey, options), record)
  _indexRecord(entry, record)
  _draftCache.set(_draftCacheKey(chatKey, options), { text: '', updatedAt: now })
  return { ok: true, draft: getSessionDraft(resolvedChatKey, options) }
}

function setSessionInstruction(chatKey, data = {}, options = {}) {
  const resolvedChatKey = normalizeString(chatKey)
  if (!resolvedChatKey) return { ok: false, error: 'missing chatKey' }
  const normalizedInput = normalizeSessionInstructionInput(data)
  if (!normalizedInput.ok) return normalizedInput
  const instructionInput = normalizedInput.value
  const now = Date.now()
  const existing = getSessionRecord(resolvedChatKey, options) || {}
  const sessionRecord = {
    ...(existing || {}),
    schemaVersion: SCHEMA_VERSION,
    chatKey: resolvedChatKey,
    agent: normalizeAgent(existing?.agent),
    description: instructionInput.description,
    provider: existing?.provider || {},
    runtime: existing?.runtime || {},
    metadata: existing?.metadata || {},
    instruction: {
      enabled: instructionInput.enabled,
      instructionId: '',
      content: instructionInput.content,
      attachments: instructionInput.attachments,
      updatedAt: now,
    },
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  }
  upsertSessionRecord(sessionRecord, options)
  _instructionCache.delete(_instructionCacheKey(resolvedChatKey, options))
  return { ok: true, instruction: getSessionInstruction(resolvedChatKey, options) }
}

function setSessionTitle(chatKey, title, options = {}) {
  const resolvedChatKey = normalizeString(chatKey)
  const nextTitle = normalizeString(title)
  if (!resolvedChatKey) return { ok: false, error: 'missing chatKey' }
  if (!nextTitle) return { ok: false, error: 'missing title' }
  const context = normalizeSessionTitleContext(options)
  const existing = getSessionRecord(resolvedChatKey, options) || {}
  const now = Date.now()
  const record = {
    ...(existing || {}),
    schemaVersion: SCHEMA_VERSION,
    chatKey: resolvedChatKey,
    agent: context.agent !== 'unknown' ? context.agent : normalizeAgent(existing?.agent),
    projectId: context.projectId || existing?.projectId || '',
    cwd: context.cwd || existing?.cwd || '',
    title: nextTitle,
    titleSource: 'user',
    provider: {
      ...(existing?.provider || {}),
      cliSessionId: context.cliSessionId || existing?.provider?.cliSessionId || '',
      filePath: context.filePath || existing?.provider?.filePath || '',
    },
    runtime: {
      ...(existing?.runtime || {}),
      ...context.runtime,
    },
    metadata: existing?.metadata || {},
    instruction: existing?.instruction || { enabled: false, instructionId: '', content: '', attachments: [] },
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  }
  upsertSessionRecord(record, options)
  _instructionCache.delete(_instructionCacheKey(resolvedChatKey, options))
  return { ok: true, record: getSessionRecord(resolvedChatKey, options) }
}

function buildProviderScanRecord(agent, scanSummary = {}, project = {}, options = {}) {
  const normalizedAgent = normalizeAgent(agent)
  const providerSessionId = normalizeString(
    scanSummary.providerSessionId
    || scanSummary.cliSessionId
    || scanSummary.id
  )
  const detachedRecord = findSessionRecordByDetachedProvider({
    agent: normalizedAgent,
    cliSessionId: providerSessionId,
    filePath: scanSummary.filePath,
  }, options)
  const providerTitle = normalizeString(scanSummary.providerTitle || scanSummary.title || scanSummary.name)
  const resolved = resolveSessionByProvider({
    agent: normalizedAgent,
    cliSessionId: providerSessionId,
    filePath: scanSummary.filePath,
  }, options)
  const detachedRecordProvider = detachedRecord?.provider || {}
  const detachedRecordHasProvider = Boolean(
    normalizeString(detachedRecordProvider.cliSessionId)
    || normalizeString(detachedRecordProvider.filePath)
  )
  const detachedMatchesCurrentProvider = Boolean(
    detachedRecord
    && (
      !detachedRecordHasProvider
      || isDetachedProviderBinding({
        cliSessionId: detachedRecordProvider.cliSessionId,
        filePath: detachedRecordProvider.filePath,
      }, detachedRecord.metadata?.detachedProviderBinding)
    )
  )
  const existing = resolved || (detachedMatchesCurrentProvider ? detachedRecord : null)
  const chatKey = existing?.chatKey || normalizeString(scanSummary.chatKey) || createRegistryChatKey(normalizedAgent)
  if (!chatKey) return null

  const scanRuntime = scanSummary.runtime && typeof scanSummary.runtime === 'object'
    ? scanSummary.runtime
    : scanSummary
  const runtime = normalizeRuntimeFields({
    model: scanRuntime.model,
    effort: scanRuntime.effort,
    modelTier: scanRuntime.modelTier,
    reasoningEffort: scanRuntime.reasoningEffort,
  })
  const titleState = chooseTitle(existing || {}, {
    title: existing?.title || providerTitle,
    titleSource: existing?.titleSource || (providerTitle ? 'provider' : 'auto'),
  })
  return {
    ...(existing || {}),
    schemaVersion: SCHEMA_VERSION,
    chatKey,
    agent: normalizedAgent,
    projectId: normalizeString(project.id) || existing?.projectId || '',
    cwd: normalizeString(project.cwd) || normalizeString(scanSummary.cwd) || existing?.cwd || '',
    title: titleState.title,
    titleSource: titleState.titleSource,
    description: existing?.description || '',
    provider: {
      ...(existing?.provider || {}),
      cliSessionId: detachedRecord && !detachedMatchesCurrentProvider
        ? normalizeString(existing?.provider?.cliSessionId)
        : (providerSessionId || existing?.provider?.cliSessionId || ''),
      filePath: detachedRecord && !detachedMatchesCurrentProvider
        ? normalizeString(existing?.provider?.filePath)
        : (normalizeString(scanSummary.filePath) || existing?.provider?.filePath || ''),
    },
    runtime: {
      ...(existing?.runtime || {}),
      ...runtime,
    },
    metadata: {
      ...(existing?.metadata || {}),
      ...(detachedRecord ? { resumeAllowed: false } : {}),
    },
    instruction: existing?.instruction || { enabled: false, instructionId: '', content: '', attachments: [] },
    createdAt: normalizeTimestamp(scanSummary.createdAt) || existing?.createdAt || Date.now(),
    updatedAt: normalizeTimestamp(scanSummary.updatedAt) || existing?.updatedAt || Date.now(),
  }
}

function isProviderScanDetached({ agent, cliSessionId, filePath } = {}, options = {}) {
  return Boolean(findSessionRecordByDetachedProvider({ agent, cliSessionId, filePath }, options))
}

function upsertSessionFromProviderScan(agent, scanSummary = {}, project = {}, options = {}) {
  const stop = perfStartIpc('registry-scan-upsert')
  const record = buildProviderScanRecord(agent, scanSummary, project, options)
  if (!record) { stop(); return null }
  try {
    if (!upsertSessionRecord(record, options)) { stop(); return null }
    const resolved = findSessionRecordByProvider({
      agent,
      cliSessionId: record.provider?.cliSessionId,
      filePath: record.provider?.filePath,
    }, options) || getSessionRecord(record.chatKey, options)
    stop()
    return resolved
  } catch (_) {
    stop()
    return null
  }
}

// T179-P1: 只读 lookup — 从 registry 中查找与 provider scan 匹配的已有 record。
// 复用 buildProviderScanRecord 的解析逻辑，但不构造完整 record，不写文件。
// 性能：先走 index 快路径 (resolveSessionByProvider, ~1ms)；未命中才 fallback 到
// detached provider 扫描 (listSessionRecords 读全部 record)。
function findRegistryRecordForProviderScan(agent, scanSummary = {}, project = {}, options = {}) {
  const normalizedAgent = normalizeAgent(agent)
  const providerSessionId = normalizeString(
    scanSummary.providerSessionId || scanSummary.cliSessionId || scanSummary.id
  )

  // Fast path: index lookup → 一次 readIndex + 一次 readJson
  const resolved = resolveSessionByProvider({
    agent: normalizedAgent,
    cliSessionId: providerSessionId,
    filePath: scanSummary.filePath,
  }, options)
  if (resolved) return resolved

  // Slow path: scan all records for detached provider bindings
  const detachedRecord = findSessionRecordByDetachedProvider({
    agent: normalizedAgent,
    cliSessionId: providerSessionId,
    filePath: scanSummary.filePath,
  }, options)
  if (!detachedRecord) return null

  const detachedRecordProvider = detachedRecord?.provider || {}
  const detachedRecordHasProvider = Boolean(
    normalizeString(detachedRecordProvider.cliSessionId)
    || normalizeString(detachedRecordProvider.filePath)
  )
  const detachedMatchesCurrentProvider = Boolean(
    !detachedRecordHasProvider
    || isDetachedProviderBinding({
      cliSessionId: detachedRecordProvider.cliSessionId,
      filePath: detachedRecordProvider.filePath,
    }, detachedRecord.metadata?.detachedProviderBinding)
  )
  return detachedMatchesCurrentProvider ? detachedRecord : null
}

// T179-P1: 纯合并 — 将 registry record 的字段合并到 scanSummary，不写文件。
// cache hit 热路径专用。record 为 null 时返回 scanSummary 原样。
function mergeRegistryFieldsIntoScanSummary(agent, scanSummary = {}, record = null, options = {}) {
  if (!record) return scanSummary
  const scanFilePath = normalizeString(scanSummary.filePath)
  return {
    ...scanSummary,
    chatKey: record.chatKey,
    registryTitle: record.title || '',
    titleSource: record.titleSource || '',
    title: record.title || scanSummary.title || scanSummary.name || '',
    name: record.title || scanSummary.name || scanSummary.title || '',
    providerSessionId: record.provider?.cliSessionId || scanSummary.providerSessionId || scanSummary.cliSessionId || scanSummary.id || '',
    cliSessionId: record.provider?.cliSessionId || scanSummary.cliSessionId || scanSummary.id || '',
    filePath: scanFilePath || record.provider?.filePath || '',
    model: record.runtime?.model || scanSummary.model || '',
    effort: record.runtime?.effort || scanSummary.effort || '',
    modelTier: record.runtime?.modelTier || scanSummary.modelTier || '',
    reasoningEffort: record.runtime?.reasoningEffort || scanSummary.reasoningEffort || '',
  }
}

// T179-P1: 确保 registry 有对应 record（允许写）。只在 cache miss、新 transcript、repair、record 缺失时调用。
// 等价于原 upsertSessionFromProviderScan，语义更明确。
function ensureRegistryFromProviderScan(agent, scanSummary = {}, project = {}, options = {}) {
  return upsertSessionFromProviderScan(agent, scanSummary, project, options)
}

// T179-P1: 重构 — 委派到 ensureRegistryFromProviderScan + mergeRegistryFieldsIntoScanSummary。
// 保持对外行为不变；cache hit 路径应改用 findRegistryRecordForProviderScan + mergeRegistryFieldsIntoScanSummary。
function attachRegistrySessionToScanSummary(agent, scanSummary = {}, project = {}, options = {}) {
  const record = ensureRegistryFromProviderScan(agent, scanSummary, project, options)
  return mergeRegistryFieldsIntoScanSummary(agent, scanSummary, record, options)
}

function syncPanelStateSessions(agent, panelState = {}, options = {}) {
  const projects = Array.isArray(panelState?.projects) ? panelState.projects : []
  let count = 0
  try {
    for (const project of projects) {
      const chats = Array.isArray(project?.chats) ? project.chats : []
      for (const chat of chats) {
        const record = buildSessionRecordFromChat(agent, project, chat)
        if (record && upsertSessionRecord(record, { ...options, providerBindingSource: 'panel' })) count += 1
      }
    }
  } catch (e) {
    console.warn('[session-registry] sync failed:', e?.message || e)
  }
  return count
}

function buildPanelChatFromRecord(record = {}) {
  if (!shouldPersistPanelChat(record.agent, {
    name: record.title,
    title: record.title,
    description: record.description,
    cliSessionId: record.provider?.cliSessionId,
    filePath: record.provider?.filePath,
    instruction: record.instruction,
    messages: [],
  })) {
    return null
  }
  const provider = record.provider || {}
  const runtime = record.runtime || {}
  const filePath = normalizeString(provider.filePath)
  const fileExists = Boolean(filePath && fs.existsSync(filePath))
  const resumeAllowed = record.metadata?.resumeAllowed === false
    ? false
    : (!filePath || fileExists)
  return {
    id: `chat-${record.chatKey}`,
    name: record.title || 'New Chat',
    sessionId: record.chatKey,
    messages: [],
    metrics: null,
    model: normalizeString(runtime.model) || null,
    reasoningEffort: normalizeString(runtime.reasoningEffort) || null,
    sandboxMode: null,
    networkAccessEnabled: null,
    webSearchMode: null,
    _thinkingStart: null,
    _awaitingDone: false,
    cliSessionId: normalizeString(provider.cliSessionId),
    filePath,
    createdAt: record.createdAt || null,
    updatedAt: record.updatedAt || null,
    fileSize: fileExists ? fs.statSync(filePath).size : null,
    titleSource: record.titleSource || '',
    _userRenamed: normalizeTitleSource(record.titleSource) === 'user',
    _resumeAllowed: resumeAllowed,
  }
}

function createPanelProjectFromRecord(record = {}, usedProjectIds = new Set()) {
  const baseId = normalizeString(record.projectId) || `proj-${usedProjectIds.size + 1}`
  let projectId = baseId
  let suffix = 1
  while (usedProjectIds.has(projectId)) {
    suffix += 1
    projectId = `${baseId}-${suffix}`
  }
  usedProjectIds.add(projectId)
  const cwd = normalizeString(record.cwd)
  return {
    id: projectId,
    name: cwd ? path.basename(cwd) || 'New Project' : 'New Project',
    cwd,
    cwdLocked: Boolean(cwd),
    hasDoneNotification: false,
    additionalDirectories: [],
    chats: [],
  }
}

function restorePanelStateFromSessionRegistry(agent, panelState = {}, options = {}) {
  const normalizedAgent = normalizeAgent(agent)
  const projects = Array.isArray(panelState?.projects) ? panelState.projects : []
  let added = 0
  let addedProjects = 0
  const records = listSessionRecords(options)
    .filter(record => record?.chatKey && record.agent === normalizedAgent)
    .sort((a, b) => normalizeTimestamp(a.createdAt) - normalizeTimestamp(b.createdAt))
  if (!records.length) return { changed: false, added: 0, addedProjects: 0, panelState }

  const shouldRebuildProjects = projects.length === 0
  const usedProjectIds = new Set(projects.map(project => normalizeString(project?.id)).filter(Boolean))
  if (shouldRebuildProjects) {
    const seenCwd = new Set()
    for (const record of records) {
      const cwd = normalizeString(record.cwd)
      if (!cwd || seenCwd.has(cwd)) continue
      projects.push(createPanelProjectFromRecord(record, usedProjectIds))
      seenCwd.add(cwd)
      addedProjects += 1
    }
  }

  for (const record of records) {
    const recordProjectId = normalizeString(record.projectId)
    const recordCwd = normalizeString(record.cwd)
    const project = projects.find(candidate => (
      (recordCwd && normalizeString(candidate?.cwd) === recordCwd)
      || (recordProjectId && normalizeString(candidate?.id) === recordProjectId)
    ))
    if (!project) continue

    if (!Array.isArray(project.chats)) project.chats = []
    const exists = project.chats.some(chat => normalizeString(chat?.sessionId) === record.chatKey)
    if (exists) continue
    // 防止 provider 相同的孤立记录被当作新会话加入（例：upsertSessionRecord
    // 合并后遗留的旧 chatKey 文件指向同一 JSONL）
    const providerPath = normalizeProviderPath(record.provider?.filePath)
    const providerCliId = normalizeString(record.provider?.cliSessionId)
    if (providerPath || providerCliId) {
      const sameProvider = project.chats.some(chat =>
        (providerPath && normalizeProviderPath(chat.filePath) === providerPath)
        || (providerCliId && normalizeString(chat.cliSessionId) === providerCliId)
      )
      if (sameProvider) continue
    }

    const panelChat = buildPanelChatFromRecord(record)
    if (!panelChat) continue
    project.chats.push(panelChat)
    added += 1
  }

  return { changed: added > 0 || addedProjects > 0, added, addedProjects, panelState }
}

function deleteSessionRecordsByProvider({ agent, filePath, cliSessionId, chatKey } = {}, options = {}) {
  try {
    if (chatKey) return deleteSessionRecord(chatKey, options) ? 1 : 0
    const normalizedAgent = normalizeAgent(agent)
    const normalizedFilePath = normalizeString(filePath)
    const normalizedCliSessionId = normalizeString(cliSessionId)
    if (!normalizedFilePath && !normalizedCliSessionId) return 0

    const entry = getRegistryMemoryEntry(options)
    const matchingChatKeys = new Set()
    for (const key of getLookupProviderKeys(normalizedAgent, { cliSessionId: normalizedCliSessionId, filePath: normalizedFilePath })) {
      const owners = entry.byProviderKey.get(key)
      if (!owners) continue
      for (const ownerChatKey of owners) {
        const record = entry.byChatKey.get(ownerChatKey)
        if (!record?.chatKey) continue
        if (normalizedAgent !== 'unknown' && record.agent !== normalizedAgent) continue
        matchingChatKeys.add(record.chatKey)
      }
    }

    let count = 0
    for (const targetKey of matchingChatKeys) {
      if (deleteSessionRecord(targetKey, options)) count += 1
    }
    return count
  } catch (e) {
    console.warn('[session-registry] delete failed:', e?.message || e)
    return 0
  }
}

function detachSessionProviderBinding({ agent, filePath, cliSessionId, chatKey, reason = 'empty_upstream_response' } = {}, options = {}) {
  try {
    const normalizedAgent = normalizeAgent(agent)
    const normalizedChatKey = normalizeString(chatKey)
    const normalizedFilePath = normalizeString(filePath)
    const normalizedCliSessionId = normalizeString(cliSessionId)
    const detachReason = normalizeString(reason) || 'empty_upstream_response'
    if (!normalizedChatKey && !normalizedFilePath && !normalizedCliSessionId) return 0

    let count = 0
    for (const record of listSessionRecords(options)) {
      if (normalizedAgent !== 'unknown' && record.agent !== normalizedAgent) continue
      const provider = record.provider || {}
      const sameChatKey = normalizedChatKey && record.chatKey === normalizedChatKey
      const sameFile = normalizedFilePath && normalizeString(provider.filePath) === normalizedFilePath
      const sameCliSession = normalizedCliSessionId && normalizeString(provider.cliSessionId) === normalizedCliSessionId
      if (!sameChatKey && !sameFile && !sameCliSession) continue

      const next = {
        ...record,
        provider: record.provider || {},
        metadata: {
          ...(record.metadata || {}),
          resumeAllowed: false,
          detachedProviderBinding: {
            cliSessionId: normalizeString(record.provider?.cliSessionId) || normalizedCliSessionId,
            filePath: normalizeString(record.provider?.filePath) || normalizedFilePath,
            reason: detachReason,
            detachedAt: Date.now(),
          },
        },
        updatedAt: Date.now(),
      }
      if (upsertSessionRecord(next, options)) count += 1
    }
    return count
  } catch (e) {
    console.warn('[session-registry] detach provider binding failed:', e?.message || e)
    return 0
  }
}

function hasMeaningfulInstruction(record = {}) {
  const instruction = record.instruction || {}
  return Boolean(
    instruction.enabled
    || normalizeString(instruction.content)
    || (Array.isArray(instruction.attachments) && instruction.attachments.length > 0)
  )
}

function hasRuntime(record = {}) {
  const runtime = record.runtime || {}
  return Boolean(
    normalizeString(runtime.model)
    || normalizeString(runtime.effort)
    || normalizeString(runtime.modelTier)
    || normalizeString(runtime.reasoningEffort)
  )
}

function scoreRepairCandidate(record = {}) {
  let score = 0
  if (!isPollutedChatKey(record)) score += 1000000
  if (normalizeTitleSource(record.titleSource) === 'user') score += 100000
  if (hasMeaningfulInstruction(record)) score += 10000
  if (hasRuntime(record)) score += 1000
  score += Math.min(normalizeTimestamp(record.updatedAt), 9999999999999) / 100000000000
  return score
}

module.exports = {
  buildSessionRecordFromChat,
  clearSessionRegistryMemoryCache,
  deleteSessionRecord,
  deleteSessionRecordsByProvider,
  detachSessionProviderBinding,
  findSessionRecordByDetachedProvider,
  findSessionRecordByProvider,
  getSessionDraft,
  getSessionInstruction,
  getSessionRecord,
  getSessionRecordPath,
  getSessionRegistryRoot,
  listSessionRecords,
  makeProviderKeys,
  restorePanelStateFromSessionRegistry,
  resolveSessionByProvider,
  clearSessionDraft,
  setSessionTitle,
  setSessionDraft,
  setSessionInstruction,
  syncPanelStateSessions,
  normalizeSessionInstructionInput,
  attachRegistrySessionToScanSummary,
  findRegistryRecordForProviderScan,
  mergeRegistryFieldsIntoScanSummary,
  ensureRegistryFromProviderScan,
  upsertRuntimeByProvider,
  upsertSessionFromProviderScan,
  upsertSessionRecord,
}
