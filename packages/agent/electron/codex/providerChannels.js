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

/**
 * mergeProviderSecrets 处理标准秘密字段；tomlText 里的 bearer token 不是独立字段，
 * 公共形状回传时被脱敏成空串/***——保存时按来源行恢复，避免把已存 token 冲掉。
 */
function mergeCodexSecrets(incoming, previousProviders) {
  const rows = Array.isArray(incoming) ? incoming : []
  const merged = mergeProviderSecrets(rows, previousProviders)
  rows.forEach((provider, index) => {
    const source = secretSourceForRow(provider, previousProviders)
    if (!source || typeof source.tomlText !== 'string' || !source.tomlText) return
    const incomingToml = String(provider.tomlText || '')
    if (!incomingToml || incomingToml === redactCodexTomlText(source.tomlText)) {
      merged[index].tomlText = source.tomlText
    }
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

function createCodexProviderChannelHandlers({ readProviders, writeProviders, onChanged } = {}) {
  if (typeof readProviders !== 'function' || typeof writeProviders !== 'function') {
    throw new TypeError('Codex provider channel handlers require readProviders and writeProviders')
  }
  const notify = typeof onChanged === 'function' ? onChanged : async () => {}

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
      const ok = await writeProviders({ providers, activeIdx: resolveActiveIdx(data, providers, previous) })
      if (!ok) return { ok: false, error: DB_WRITE_FAILED }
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
}
