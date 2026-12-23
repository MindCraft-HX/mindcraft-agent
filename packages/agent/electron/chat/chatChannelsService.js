'use strict'

/**
 * Multi-provider channel catalog & runtime resolver for Simple Chat ("对话")
 * and other direct-transport callers (e.g. future `/btw`).
 *
 * Reads configured API-key channels across all 4 provider families in SQLite:
 *   - claude      (Anthropic Messages)
 *   - codex       (OpenAI Responses / OpenAI Chat Completions)
 *   - codebuddy   (WorkBuddy: OpenAI Chat Completions / Responses / Anthropic)
 *   - antigravity (Gemini GenerateContent + bridged Claude 5.5)
 *
 * Security boundary:
 *   - `listPublicChatChannels(db)` NEVER returns API keys, prefixes, lengths, or auth headers.
 *   - `resolveChatChannelRuntime(db, selector)` returns credentials strictly inside main process.
 */

const { listProviders, getProvider } = require('../db/dao/providers')
const { readAntigravityConnection } = require('../db/providerStorage/antigravityShape')
const { readCodebuddyConnection } = require('../db/providerStorage/codebuddyShape')
const { parseSimpleTomlContent, selectCodexTomlProvider } = require('../codex/configManager')
const { channelModelOptions } = require('../shared/channelProbe')
const { DIRECT_PROTOCOLS, normalizeProtocol } = require('./directChatTransport')

const SUPPORTED_AGENT_TYPES = Object.freeze(['claude', 'codex', 'codebuddy', 'antigravity'])
const BRIDGED_CLAUDE_SUFFIX_RE = /^(claude-(?:sonnet|opus)-5-5)(?:-(?:minimal|low|medium|high|xhigh|max|ultra))?$/i
const RELAY_BRIDGED_CLAUDE_IDS = Object.freeze(['claude-sonnet-5-5', 'claude-opus-5-5'])

const DEFAULT_FALLBACK_MODELS = Object.freeze({
  claude: ['claude-sonnet-4-20250514', 'claude-opus-4-20250514', 'claude-haiku-4-5-20251001'],
  codex: ['gpt-5.4', 'gpt-4o'],
  codebuddy: [],
  antigravity: ['gemini-2.5-pro', 'gemini-2.5-flash'],
})

const RELAY_FALLBACK_ANTIGRAVITY_MODELS = Object.freeze([
  'gemini-4-carbon',
  'gemini-4-neon',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  ...RELAY_BRIDGED_CLAUDE_IDS,
])

function isMindcraftAntigravityRelayUrl(rawUrl = '') {
  const cleaned = String(rawUrl || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1beta$/i, '')
    .replace(/\/v1$/i, '')
  if (!cleaned) return false
  try {
    const parsed = new URL(cleaned)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    if (parsed.hostname.toLowerCase() !== 'api.mindcraft.com.cn') return false
    const pathname = parsed.pathname.replace(/\/+$/, '').toLowerCase()
    return (
      pathname === '/antigravity'
      || pathname.startsWith('/antigravity/')
      || pathname === '/codingplan_v1'
      || pathname.startsWith('/codingplan_v1/')
    )
  } catch (_) {
    return false
  }
}

function normalizeAntigravityModelIds(rawList) {
  const seen = new Set()
  const out = []
  for (const item of Array.isArray(rawList) ? rawList : []) {
    const id = String(typeof item === 'string' ? item : (item?.id ?? item?.value ?? item?.modelId ?? '')).trim()
    if (!id) continue
    const match = BRIDGED_CLAUDE_SUFFIX_RE.exec(id)
    const cleanId = match ? match[1].toLowerCase() : id
    if (!seen.has(cleanId)) {
      seen.add(cleanId)
      out.push(cleanId)
    }
  }
  return out
}

function extractClaudeRuntime(row) {
  const cfg = row?.config && typeof row.config === 'object' ? row.config : {}
  const meta = row?.metadata && typeof row.metadata === 'object' ? row.metadata : {}
  const env = cfg.env && typeof cfg.env === 'object' ? cfg.env : {}

  const apiKey = String(
    cfg.key
    || cfg.apiKey
    || env.ANTHROPIC_AUTH_TOKEN
    || env.ANTHROPIC_API_KEY
    || '',
  ).trim()
  const baseUrl = String(
    cfg.url
    || cfg.baseUrl
    || env.ANTHROPIC_BASE_URL
    || '',
  ).trim()

  const tierModels = meta.tierModels && typeof meta.tierModels === 'object'
    ? Object.values(meta.tierModels)
    : []
  const envModels = [
    env.ANTHROPIC_MODEL,
    env.ANTHROPIC_DEFAULT_SONNET_MODEL,
    env.ANTHROPIC_DEFAULT_OPUS_MODEL,
    env.ANTHROPIC_DEFAULT_HAIKU_MODEL,
  ]
  const defaultModel = String(
    meta.model
    || cfg.model
    || (meta.selectedTier && meta.tierModels?.[meta.selectedTier])
    || env.ANTHROPIC_MODEL
    || env.ANTHROPIC_DEFAULT_SONNET_MODEL
    || tierModels.find(Boolean)
    || '',
  ).trim()

  const declared = channelModelOptions({
    model: defaultModel,
    models: [
      ...(Array.isArray(meta.models) ? meta.models : []),
      ...(Array.isArray(cfg.models) ? cfg.models : []),
      ...tierModels,
      ...envModels,
    ],
  })
  const models = declared.length > 0 ? declared : [...DEFAULT_FALLBACK_MODELS.claude]

  return {
    id: String(row.id || ''),
    agentType: 'claude',
    name: String(row.name || 'Claude'),
    protocol: DIRECT_PROTOCOLS.ANTHROPIC,
    baseUrl,
    apiKey,
    defaultModel: defaultModel || models[0] || '',
    models,
    isActive: Boolean(row.isActive),
    hasApiKey: Boolean(apiKey),
  }
}

function extractCodexRuntime(row) {
  const cfg = row?.config && typeof row.config === 'object' ? row.config : {}
  const meta = row?.metadata && typeof row.metadata === 'object' ? row.metadata : {}
  const authJson = cfg.authJson && typeof cfg.authJson === 'object' ? cfg.authJson : {}
  const toml = cfg.tomlText ? parseSimpleTomlContent(cfg.tomlText) : {}
  const tomlProvider = selectCodexTomlProvider(toml.model_providers, toml.model_provider)

  const apiKey = String(
    cfg.key
    || cfg.apiKey
    || authJson.OPENAI_API_KEY
    || tomlProvider?.experimental_bearer_token
    || toml.auth_token
    || toml.experimental_bearer_token
    || toml.auth?.token
    || '',
  ).trim()

  const baseUrl = String(
    cfg.url
    || cfg.baseUrl
    || tomlProvider?.base_url
    || toml.base_url
    || toml.api?.base_url
    || '',
  ).trim()

  const rawFormat = String(
    cfg.apiFormat
    || tomlProvider?.api_format
    || tomlProvider?.wire_api
    || toml.api_format
    || '',
  ).trim().toLowerCase()

  const protocol = (rawFormat === 'chat' || rawFormat === 'chat_completions' || rawFormat === 'openai-completions')
    ? DIRECT_PROTOCOLS.OPENAI_CHAT_COMPLETIONS
    : DIRECT_PROTOCOLS.OPENAI_RESPONSES

  const defaultModel = String(
    cfg.model
    || meta.model
    || toml.model
    || toml.api?.model
    || '',
  ).trim()

  const declared = channelModelOptions({
    model: defaultModel,
    models: [
      ...(Array.isArray(cfg.models) ? cfg.models : []),
      ...(Array.isArray(cfg.alternativeModels) ? cfg.alternativeModels : []),
      ...(Array.isArray(meta.models) ? meta.models : []),
    ],
  })
  const models = declared.length > 0 ? declared : [...DEFAULT_FALLBACK_MODELS.codex]

  return {
    id: String(row.id || ''),
    agentType: 'codex',
    name: String(row.name || 'Codex'),
    protocol,
    baseUrl,
    apiKey,
    defaultModel: defaultModel || models[0] || '',
    models,
    isActive: Boolean(row.isActive),
    hasApiKey: Boolean(apiKey),
  }
}

function extractCodebuddyRuntime(row, requestedModel = '') {
  const cfg = row?.config && typeof row.config === 'object' ? row.config : {}
  const meta = row?.metadata && typeof row.metadata === 'object' ? row.metadata : {}
  const conn = readCodebuddyConnection(
    requestedModel ? { ...cfg, model: requestedModel } : cfg,
    meta,
  )
  const models = channelModelOptions({ model: conn.model, models: conn.models })
  const apiRaw = String(conn.api || 'openai-completions').trim().toLowerCase()
  let protocol = DIRECT_PROTOCOLS.OPENAI_CHAT_COMPLETIONS
  if (apiRaw.startsWith('anthropic')) protocol = DIRECT_PROTOCOLS.ANTHROPIC
  else if (apiRaw === 'openai-responses' || apiRaw === 'responses') protocol = DIRECT_PROTOCOLS.OPENAI_RESPONSES

  return {
    id: String(row.id || ''),
    agentType: 'codebuddy',
    name: String(row.name || 'WorkBuddy'),
    protocol,
    baseUrl: String(conn.url || '').trim(),
    apiKey: String(conn.key || '').trim(),
    defaultModel: String(conn.model || models[0] || '').trim(),
    models,
    isActive: Boolean(row.isActive),
    hasApiKey: Boolean(String(conn.key || '').trim()),
  }
}

function extractAntigravityRuntime(row) {
  const cfg = row?.config && typeof row.config === 'object' ? row.config : {}
  const meta = row?.metadata && typeof row.metadata === 'object' ? row.metadata : {}
  const conn = readAntigravityConnection(cfg, meta)
  const baseUrl = String(conn.url || '').trim()
  const isRelay = isMindcraftAntigravityRelayUrl(baseUrl)
  const rawModels = channelModelOptions({ model: conn.model, models: conn.models })
  const normalizedModels = normalizeAntigravityModelIds(rawModels)
  const models = normalizedModels.length > 0
    ? [...normalizedModels]
    : (isRelay ? [...RELAY_FALLBACK_ANTIGRAVITY_MODELS] : [...DEFAULT_FALLBACK_MODELS.antigravity])
  if (isRelay) {
    for (const bridgedId of RELAY_BRIDGED_CLAUDE_IDS) {
      if (!models.includes(bridgedId)) models.push(bridgedId)
    }
  }
  const cleanDefault = normalizeAntigravityModelIds([conn.model])[0] || models[0] || ''

  return {
    id: String(row.id || ''),
    agentType: 'antigravity',
    name: String(row.name || 'Antigravity'),
    protocol: DIRECT_PROTOCOLS.GEMINI,
    baseUrl,
    apiKey: String(conn.key || '').trim(),
    defaultModel: cleanDefault,
    models,
    isActive: Boolean(row.isActive),
    hasApiKey: Boolean(String(conn.key || '').trim()),
  }
}

function extractRuntimeForRow(row, requestedModel = '') {
  if (!row || typeof row !== 'object') return null
  const agentType = String(row.agentType || '').trim().toLowerCase()
  if (agentType === 'claude') return extractClaudeRuntime(row)
  if (agentType === 'codex') return extractCodexRuntime(row)
  if (agentType === 'codebuddy') return extractCodebuddyRuntime(row, requestedModel)
  if (agentType === 'antigravity') return extractAntigravityRuntime(row)
  return null
}

function toPublicChannel(runtime) {
  return {
    id: runtime.id,
    agentType: runtime.agentType,
    name: runtime.name,
    protocol: runtime.protocol,
    defaultModel: runtime.defaultModel,
    models: Array.isArray(runtime.models) ? [...runtime.models] : [],
    isActive: Boolean(runtime.isActive),
    hasApiKey: Boolean(runtime.hasApiKey),
  }
}

/**
 * List all configured API-key channels across all 4 providers (sanitized for renderer).
 * Plaintext API keys are NEVER included.
 *
 * @param {import('sql.js').Database} db
 * @returns {{ channels: Array<object>, totalProviders: number }}
 */
function listPublicChatChannels(db) {
  if (!db) return { channels: [], totalProviders: 0 }
  const channels = []
  let totalProviders = 0

  for (const agentType of SUPPORTED_AGENT_TYPES) {
    let rows = []
    try {
      rows = listProviders(db, agentType)
    } catch (_) {
      rows = []
    }
    totalProviders += rows.length
    const extracted = rows
      .map(row => extractRuntimeForRow(row))
      .filter(Boolean)
      .filter(rt => rt.hasApiKey)
    // Active channel first within each provider family
    extracted.sort((a, b) => Number(b.isActive) - Number(a.isActive))
    for (const rt of extracted) {
      channels.push(toPublicChannel(rt))
    }
  }

  return { channels, totalProviders }
}

/**
 * Resolve full main-process runtime credentials for a direct chat call.
 * Priority:
 *   1. Exact `providerId` match in SQLite `providers` table
 *   2. Active channel of requested `provider` (`claude`/`codex`/`codebuddy`/`antigravity`)
 *   3. First API-key-equipped channel of requested `provider`
 *   4. First active API-key-equipped channel across all 4 providers
 *   5. First API-key-equipped channel across all 4 providers
 *
 * @param {import('sql.js').Database} db
 * @param {object} [selector]
 * @param {string} [selector.providerId]
 * @param {string} [selector.provider]
 * @param {string} [selector.model]
 */
function resolveChatChannelRuntime(db, selector = {}) {
  if (!db) return null
  const providerId = String(selector.providerId || '').trim()
  const requestedAgent = String(selector.provider || '').trim().toLowerCase()
  const requestedModel = String(selector.model || '').trim()

  if (providerId) {
    try {
      const row = getProvider(db, providerId)
      const rt = extractRuntimeForRow(row, requestedModel)
      if (rt && rt.hasApiKey) {
        return {
          ...rt,
          model: requestedModel || rt.defaultModel,
          protocol: normalizeProtocol(rt.protocol),
        }
      }
    } catch (_) {}
  }

  const allRuntimes = []
  for (const agentType of SUPPORTED_AGENT_TYPES) {
    let rows = []
    try { rows = listProviders(db, agentType) } catch (_) { rows = [] }
    for (const row of rows) {
      const rt = extractRuntimeForRow(row, requestedModel)
      if (rt && rt.hasApiKey) allRuntimes.push(rt)
    }
  }

  if (allRuntimes.length === 0) return null

  let chosen = null
  if (requestedAgent) {
    chosen = allRuntimes.find(rt => rt.agentType === requestedAgent && rt.isActive)
      || allRuntimes.find(rt => rt.agentType === requestedAgent)
  }
  if (!chosen) {
    chosen = allRuntimes.find(rt => rt.isActive) || allRuntimes[0]
  }

  return {
    ...chosen,
    model: requestedModel || chosen.defaultModel,
    protocol: normalizeProtocol(chosen.protocol),
  }
}

module.exports = {
  SUPPORTED_AGENT_TYPES,
  listPublicChatChannels,
  resolveChatChannelRuntime,
  extractRuntimeForRow,
  toPublicChannel,
}
