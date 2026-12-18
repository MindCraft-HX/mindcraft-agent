'use strict'

/**
 * Codex 渠道 IPC 的读写语义（GET_PROVIDERS / SET_PROVIDERS）。
 *
 * 与 shared/providerChannelHandlers.js 对齐（docs/codehub/migration-plan.md 附录 H.1）：
 *   - 编辑时 key 留空：保留这一行已存的秘密。按行 id 对位，不借用别的行。
 *   - 复制：新行带 copyFromId（来源行没有 id 时用 copyFromIndex）时，由主进程按来源行
 *     复制秘密，渲染端不需要拿着明文 key 来回复制。路由字段只用于这一次合并，不落盘。
 *   - SET_PROVIDERS 不改变使用中的渠道：使用中的那一行按 id 跟踪，列表增删、调序都不会
 *     让“使用中”落到别的行；这一行被删掉时就是 -1，不回落到相邻的行。
 *
 * 保留的旧 IPC 适配（方案 §3）：CODEX_CHANNELS 没有 ACTIVATE_PROVIDER，preload 也没有
 * codexActivateProvider，现有设置页只能把“启用”放进 SET_PROVIDERS 的 activeIdx。所以载荷里
 * 带落在列表范围内的整数 activeIdx 时按启用处理；不带 activeIdx、或它指向的就是当前使用中
 * 的那一行时，只是一次编辑。公共渠道列表的 api.set 只传 { providers }，启用走 api.activate，
 * 不依赖这条适配。
 *
 * GET_PROVIDERS 保持旧形状（含明文 key）：现有表单在 key 为空时拒绝保存，启用时还要用
 * 渲染端的 key 重写 config.toml，handler 这边补不了。换设置页时切到 publicPayload；Codex
 * 行的 tomlText 里可能内嵌 experimental_bearer_token，到时一并脱敏。
 */

const { mergeProviderSecrets } = require('../shared/providerChannelHandlers')

const DB_WRITE_FAILED = 'DB write failed'

/** mergeProviderSecrets 接收的是行数组：载荷里的 providers 不是数组就当作空列表。 */
function incomingRows(data) {
  return Array.isArray(data?.providers)
    ? data.providers.filter(provider => provider && typeof provider === 'object')
    : []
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

function createCodexProviderChannelHandlers({ readProviders, writeProviders }) {
  if (typeof readProviders !== 'function' || typeof writeProviders !== 'function') {
    throw new TypeError('Codex provider channel handlers require readProviders and writeProviders')
  }

  return {
    getProviders: () => readProviders(),

    async setProviders(_event, data) {
      // 留空的秘密和复制的秘密都取自已存的行：读不到已存状态就不写，免得把秘密冲成空串。
      let previous
      try {
        previous = await readProviders()
      } catch (_) {
        return { ok: false, error: DB_WRITE_FAILED }
      }
      const providers = mergeProviderSecrets(incomingRows(data), previous?.providers)
      const ok = await writeProviders({ providers, activeIdx: resolveActiveIdx(data, providers, previous) })
      // 沿用旧的返回形状，不带渠道内容。
      return { ok, error: ok ? null : DB_WRITE_FAILED }
    },
  }
}

module.exports = {
  createCodexProviderChannelHandlers,
  resolveActiveIdx,
}
