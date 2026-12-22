'use strict'

/**
 * Codex 渠道 IPC 的读写语义（GET_PROVIDERS / GET_PROVIDERS_PUBLIC / SET_PROVIDERS /
 * ACTIVATE_PROVIDER / PROBE_CHANNEL）。
 *
 * 与 shared/providerChannelHandlers.js 对齐（docs/codehub/migration-plan.md 附录 H.1）：
 *   - 编辑时 key 留空：保留这一行已存的秘密。按行 id 对位，不借用别的行。
 *   - 复制：新行带 copyFromId（来源行没有 id 时用 copyFromIndex）时，由主进程按来源行
 *     复制秘密，渲染端不需要拿着明文 key 来回复制。路由字段只用于这一次合并，不落盘。
 *   - SET_PROVIDERS 不改变使用中的渠道：使用中的那一行按 id 跟踪，列表增删、调序都不会
 *     让“使用中”落到别的行；这一行被删掉时就是 -1，不回落到相邻的行。
 *   - ACTIVATE_PROVIDER 是显式启用通道；旧设置页仍可把落在列表范围内的 activeIdx 放进
 *     SET_PROVIDERS（保留的旧 IPC 适配），直到新设置页切换完成。
 *
 * GET_PROVIDERS 保持旧形状（含明文 key）供旧设置页；GET_PROVIDERS_PUBLIC 返回 publicPayload
 * 形状（key 脱敏、hasApiKey、tomlText 内嵌 bearer token 脱敏、保留未知字段）。
 */

const { mergeProviderSecrets, publicProvider } = require('../shared/providerChannelHandlers')
const { invalidateProviderQuotaCache } = require('../shared/channelQuota')

const DB_WRITE_FAILED = 'DB write failed'

/** mergeProviderSecrets 接收的是行数组：载荷里的 providers 不是数组就当作空列表。 */
function incomingRows(data) {
  return Array.isArray(data?.providers)
    ? data.providers.filter(provider => provider && typeof provider === 'object')
    : []
}

/** tomlText 里可能内嵌 bearer token / api_key：脱敏后再回传渲染端。 */
function redactCodexTomlText(value) {
  const text = typeof value === 'string' ? value : ''
  if (!text) return ''
  return text
    .replace(
      /^(\s*(?:experimental_bearer_token|bearer_token|api_key|apikey|auth_token|token|password|secret|authorization)\s*=\s*)(["'])([^"'\r\n]*)\2/gmi,
      (_match, prefix, quote) => `${prefix}${quote}${quote}`,
    )
    .replace(/((?:Bearer|bearer)\s+)([A-Za-z0-9._~+/=-]+)/g, '$1***')
}

function publicCodexProvider(provider) {
  const sanitized = publicProvider(provider)
  if (typeof sanitized.tomlText === 'string') {
    sanitized.tomlText = redactCodexTomlText(sanitized.tomlText)
  }
  return sanitized
}

function publicCodexPayload(payload) {
  const providers = Array.isArray(payload?.providers) ? payload.providers : []
  return {
    providers: providers.filter(provider => provider && typeof provider === 'object').map(publicCodexProvider),
    activeIdx: Number.isInteger(payload?.activeIdx) ? payload.activeIdx : -1,
  }
}

function secretSourceForRow(provider, previousProviders) {
  const list = Array.isArray(previousProviders) ? previousProviders : []
  if (provider?.id) return list.find(row => row?.id === provider.id)
  if (provider?.copyFromId) return list.find(row => row?.id === provider.copyFromId)
  if (Number.isInteger(provider?.copyFromIndex)) return list[provider.copyFromIndex]
  return undefined
}

const TOML_SECRET_KEYS = new Set([
  'experimental_bearer_token', 'bearer_token', 'api_key', 'apikey',
  'auth_token', 'token', 'password', 'secret', 'authorization',
])
const TOML_ASSIGN_RE = /^(\s*)([A-Za-z0-9_-]+)(\s*=\s*)(["'])([^"'\r\n]*)\4\s*$/
const TOML_INLINE_BEARER_RE = /(?:Bearer|bearer)\s+([A-Za-z0-9._~+/=-]+)/g

function isTomlSecretKey(key) {
  return TOML_SECRET_KEYS.has(String(key || '').trim().toLowerCase())
}

function extractTomlSecretEntries(text) {
  const entries = []
  let section = ''
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const sectionMatch = trimmed.match(/^\[([^\]]+)\]$/)
    if (sectionMatch) {
      section = sectionMatch[1].trim()
      continue
    }
    const match = rawLine.match(TOML_ASSIGN_RE)
    if (!match || !isTomlSecretKey(match[2])) continue
    if (!match[5].trim()) continue
    entries.push({
      key: match[2].toLowerCase(),
      rawKey: match[2],
      section,
      quote: match[4],
      value: match[5],
      line: rawLine,
    })
  }
  return entries
}

function sameTomlSection(section, expected) {
  return expected ? section === expected : section === ''
}

function injectTomlSecretLine(lines, entry, incomingRootSection) {
  const findSectionRange = (header) => {
    const start = lines.findIndex(line => line.trim() === header)
    if (start < 0) return null
    let end = lines.length
    for (let i = start + 1; i < lines.length; i += 1) {
      if (/^\[.*\]$/.test(lines[i].trim())) { end = i; break }
    }
    return { start, end }
  }
  let range = entry.section ? findSectionRange(`[${entry.section}]`) : null
  if (!range && entry.section && entry.section.startsWith('model_providers.')) {
    // 渠道改名后 managed provider 段名跟随变化：落到当前激活/第一个 model_providers 段
    const fallbackHeader = incomingRootSection && lines.some(line => line.trim() === `[${incomingRootSection}]`)
      ? `[${incomingRootSection}]`
      : ''
    if (fallbackHeader) range = findSectionRange(fallbackHeader)
    if (!range) {
      const firstProvider = lines.findIndex(line => /^\[model_providers\.[^\]]+\]\s*$/.test(line.trim()))
      if (firstProvider >= 0) range = findSectionRange(lines[firstProvider].trim())
    }
  }
  if (!range && !entry.section) {
    const firstSection = lines.findIndex(line => /^\[.*\]$/.test(line.trim()))
    const injected = [...lines]
    if (firstSection < 0) injected.push(entry.line.trim())
    else injected.splice(firstSection, 0, entry.line.trim())
    return injected
  }
  if (!range) return null
  let insertAt = range.start + 1
  for (let i = range.start + 1; i < range.end; i += 1) {
    if (/^\s*(?:base_url|wire_api)\s*=/.test(lines[i])) insertAt = i + 1
  }
  const next = [...lines]
  next.splice(insertAt, 0, entry.line.trim())
  return next
}

function rootModelProviderSection(lines) {
  let firstSection = lines.findIndex(line => /^\[.*\]$/.test(line.trim()))
  if (firstSection < 0) firstSection = lines.length
  for (let i = 0; i < firstSection; i += 1) {
    const match = String(lines[i]).trim().match(/^model_provider\s*=\s*(["'])([^"']+)\1/)
    if (match) return `model_providers.${match[2]}`
  }
  return ''
}

/**
 * 公共形状回传的 tomlText 把秘密值脱敏为空串/***，表单编辑其它字段还会按可见字段
 * 重建 managed provider 段（丢掉 token 行）。保存时按来源行把空/缺失的秘密值补回，
 * 已有非空新值（用户主动填写）则保留。用户填了新 Key（overrideSecret）时，空/缺失
 * 位置写新 Key 而不是旧 token。
 */
function restoreTomlSecrets(incomingToml, sourceToml, { overrideSecret = '' } = {}) {
  const source = String(sourceToml || '')
  if (!source) return incomingToml
  const incoming = String(incomingToml || '')
  const override = String(overrideSecret || '').trim()
  if (!incoming) {
    return override ? restoreTomlSecrets(redactCodexTomlText(source), source, { overrideSecret: override }) : source
  }
  if (!override && incoming === redactCodexTomlText(source)) return source
  const entries = extractTomlSecretEntries(source)
  const replacementFor = (entry) => {
    if (!override) return entry.value
    return /^Bearer\s+/i.test(entry.value) ? `Bearer ${override}` : override
  }
  let lines = incoming.split(/\r?\n/)
  for (const entry of entries) {
    let section = ''
    let matched = null
    let hasIncomingValue = false
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const sectionMatch = trimmed.match(/^\[([^\]]+)\]$/)
      if (sectionMatch) { section = sectionMatch[1].trim(); continue }
      const match = lines[i].match(TOML_ASSIGN_RE)
      if (!match) continue
      if (match[2].toLowerCase() !== entry.key || !sameTomlSection(section, entry.section)) continue
      if (match[5].trim()) { hasIncomingValue = true; break }
      matched = { index: i, match }
      break
    }
    const replacement = replacementFor(entry)
    if (hasIncomingValue) continue
    if (matched) {
      const { index, match } = matched
      lines[index] = `${match[1]}${match[2]}${match[3]}${match[4]}${replacement}${match[4]}`
      continue
    }
    const injectedEntry = {
      ...entry,
      value: replacement,
      line: entry.line.replace(
        `${entry.quote}${entry.value}${entry.quote}`,
        `${entry.quote}${replacement}${entry.quote}`,
      ),
    }
    const injected = injectTomlSecretLine(lines, injectedEntry, rootModelProviderSection(lines))
    if (injected) lines = injected
  }
  let restored = lines.join('\n')
  const tokens = []
  if (override) tokens.push(override)
  else {
    let bearerMatch
    TOML_INLINE_BEARER_RE.lastIndex = 0
    while ((bearerMatch = TOML_INLINE_BEARER_RE.exec(source))) {
      const token = bearerMatch[1]
      if (token && token !== '***' && !tokens.includes(token)) tokens.push(token)
    }
  }
  if (tokens.length) {
    let tokenIndex = 0
    restored = restored.replace(/((?:Bearer|bearer)\s+)\*\*\*/g, (whole, prefix) => {
      const token = tokens[tokenIndex]
      if (!token) return whole
      tokenIndex += 1
      return `${prefix}${token}`
    })
  }
  return restored
}

/**
 * mergeProviderSecrets 处理标准秘密字段；tomlText 里的 bearer token 不是独立字段，
 * 公共形状回传时被脱敏成空串/***——保存时按来源行恢复，避免把已存 token 冲掉。
 */
function mergeCodexSecrets(incoming, previousProviders) {
  const rows = Array.isArray(incoming) ? incoming : []
  const merged = mergeProviderSecrets(rows, previousProviders)
  rows.forEach((provider, index) => {
    const source = secretSourceForRow(provider, previousProviders)
    if (!source) return
    const clearSecret = provider?.clearApiKey === true
    if (!clearSecret) {
      // authJson.OPENAI_API_KEY：公共形状可能把该键省略或置空；Key 留空保存时按来源行补回。
      const sourceAuth = source.authJson && typeof source.authJson === 'object' && !Array.isArray(source.authJson)
        ? source.authJson : {}
      const previousAuthKey = String(sourceAuth.OPENAI_API_KEY || '')
      const currentAuth = merged[index].authJson && typeof merged[index].authJson === 'object' && !Array.isArray(merged[index].authJson)
        ? { ...merged[index].authJson } : {}
      if (!String(currentAuth.OPENAI_API_KEY || '').trim()) {
        const incomingKey = String(provider?.key ?? '').trim()
        const fallback = incomingKey || previousAuthKey.trim()
        if (fallback) {
          currentAuth.OPENAI_API_KEY = incomingKey || previousAuthKey
          merged[index].authJson = currentAuth
        }
      }
    }
    if (clearSecret || typeof source.tomlText !== 'string' || !source.tomlText) return
    const incomingKey = String(provider?.key ?? '').trim()
    const sourceKey = String(source.key || '').trim()
    const overrideSecret = incomingKey && incomingKey !== sourceKey ? incomingKey : ''
    merged[index].tomlText = restoreTomlSecrets(provider.tomlText, source.tomlText, { overrideSecret })
  })
  return merged
}

/**
 * 这次写入用的 activeIdx。显式且落在列表范围内的 activeIdx 是旧设置页的启用请求；其余
 * 情况沿用之前使用中的那一行——按 id 在新列表里找，找不到（被删了）就是 -1。
 */
function resolveActiveIdx(data, providers, previous) {
  const requested = Number.isInteger(data?.activeIdx) ? data.activeIdx : -1
  if (requested >= 0 && requested < providers.length) return requested
  const previousActive = previous?.providers?.[previous?.activeIdx]
  if (!previousActive?.id) return -1
  return providers.findIndex(provider => provider.id === previousActive.id)
}

function createCodexProviderChannelHandlers({ readProviders, writeProviders, onChanged, syncActiveProviderConfig } = {}) {
  if (typeof readProviders !== 'function' || typeof writeProviders !== 'function') {
    throw new TypeError('Codex provider channel handlers require readProviders and writeProviders')
  }
  const notify = typeof onChanged === 'function' ? onChanged : async () => {}
  const syncActive = async (providers, activeIdx) => {
    if (typeof syncActiveProviderConfig !== 'function') return
    if (!Number.isInteger(activeIdx) || activeIdx < 0 || activeIdx >= providers.length) return
    try {
      await syncActiveProviderConfig(providers[activeIdx])
    } catch (_) {
      // 同步失败不影响 SQLite 权威状态；请求前自愈会再次尝试，且 CLI 每次请求另有 provider 覆盖。
    }
  }

  return {
    getProviders: () => readProviders(),

    async getPublicProviders() {
      return publicCodexPayload(await readProviders())
    },

    async setProviders(_event, data) {
      // 留空的秘密和复制的秘密都取自已存的行：读不到已存状态就不写，免得把秘密冲成空串。
      let previous
      try {
        previous = await readProviders()
      } catch (_) {
        return { ok: false, error: DB_WRITE_FAILED }
      }
      const providers = mergeCodexSecrets(incomingRows(data), previous?.providers)
      const activeIdx = resolveActiveIdx(data, providers, previous)
      const ok = await writeProviders({ providers, activeIdx })
      if (!ok) return { ok: false, error: DB_WRITE_FAILED }
      invalidateProviderQuotaCache('codex')
      await syncActive(providers, activeIdx)
      await notify({ reason: 'providers-updated' })
      let next = null
      try { next = await readProviders() } catch (_) { next = null }
      return { ok: true, error: null, ...publicCodexPayload(next) }
    },

    async activateProvider(_event, data) {
      let previous
      try {
        previous = await readProviders()
      } catch (_) {
        return { ok: false, error: DB_WRITE_FAILED }
      }
      const providers = mergeCodexSecrets(incomingRows(data), previous?.providers)
      const activeIdx = Number.isInteger(data?.activeIdx) ? data.activeIdx : -1
      if (activeIdx < 0 || activeIdx >= providers.length) {
        return { ok: false, error: 'invalid_active_provider' }
      }
      const ok = await writeProviders({ providers, activeIdx })
      if (!ok) return { ok: false, error: DB_WRITE_FAILED }
      invalidateProviderQuotaCache('codex')
      await syncActive(providers, activeIdx)
      await notify({ reason: 'provider-activated' })
      let next = null
      try { next = await readProviders() } catch (_) { next = null }
      return { ok: true, ...publicCodexPayload(next) }
    },
  }
}

module.exports = {
  createCodexProviderChannelHandlers,
  mergeCodexSecrets,
  publicCodexPayload,
  publicCodexProvider,
  redactCodexTomlText,
  resolveActiveIdx,
  restoreTomlSecrets,
}
