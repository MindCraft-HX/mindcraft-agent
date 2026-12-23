'use strict'

/**
 * Direct Chat IPC handlers (four-protocol streaming + masked channel catalog).
 *
 * Keeps all API keys strictly inside the main process:
 *   - CHAT_LIST_CHANNELS: returns public/sanitized channels across all 4 providers
 *   - CHAT_QUERY_QUOTA: resolves channel credentials in main process and queries quota/balance
 *   - CHAT_DIRECT_STREAM: resolves credentials in main process, streams SSE via
 *     `directChatTransport.js`, forwards chunks/thinking/tool deltas to the caller's
 *     webContents, and returns normalized `{ text, thinking, toolCalls, stopReason,
 *     usage, durationMs, completedAt, model, protocol }`
 *   - CHAT_DIRECT_ABORT: aborts an in-flight stream by chatId
 */

const { CORE_CHANNELS } = require('../../shared/ipcChannels')
const { streamDirectChat, redactSecrets } = require('./directChatTransport')
const { listPublicChatChannels, resolveChatChannelRuntime } = require('./chatChannelsService')
const { createChannelQuotaService, queryChannelQuota, scrubQuotaText } = require('../shared/channelQuota')

const activeAbortControllers = new Map()

function sendToSender(sender, channel, payload) {
  try {
    if (sender && !sender.isDestroyed?.()) {
      sender.send(channel, payload)
    }
  } catch (_) {}
}

/**
 * Resolve SQLite DB instance compatibly across production `getDb({ userDataDir })`
 * and zero-arg unit-test stubs `() => mockDb`.
 *
 * @param {Function} getDb
 * @param {string} [explicitUserDataDir]
 * @returns {Promise<import('sql.js').Database>}
 */
async function resolveChatDb(getDb, explicitUserDataDir) {
  if (typeof getDb !== 'function') {
    throw new Error('getDb dependency is required')
  }
  const hasExplicitDir = typeof explicitUserDataDir === 'string' && explicitUserDataDir.trim().length > 0
  if (getDb.length >= 1 || hasExplicitDir) {
    const resolvedDir = hasExplicitDir
      ? explicitUserDataDir.trim()
      : require('../userDataPath').getMindCraftUserDataDir()
    return getDb({ userDataDir: resolvedDir })
  }
  return getDb()
}

/**
 * @param {Electron.IpcMain} ipcMain
 * @param {object} deps
 * @param {Function} deps.getDb - async ({ userDataDir }) => sql.js Database (or zero-arg stub)
 * @param {string} [deps.userDataDir] - MindCraft userData directory
 * @param {Function} [deps.fetchImpl] - optional fetch override for testing
 */
function registerChatDirectIpc(ipcMain, { getDb, userDataDir, fetchImpl } = {}) {
  const quotaQuery = typeof fetchImpl === 'function'
    ? createChannelQuotaService({ fetchImpl }).queryQuota
    : queryChannelQuota

  ipcMain.handle(CORE_CHANNELS.CHAT_LIST_CHANNELS, async () => {
    try {
      const db = await resolveChatDb(getDb, userDataDir)
      return listPublicChatChannels(db)
    } catch (err) {
      return {
        channels: [],
        totalProviders: 0,
        error: redactSecrets(err?.message || String(err)),
      }
    }
  })

  ipcMain.handle(CORE_CHANNELS.CHAT_QUERY_QUOTA, async (_event, payload = {}) => {
    let secretForScrub = ''
    try {
      const db = await resolveChatDb(getDb, userDataDir)
      const runtime = resolveChatChannelRuntime(db, {
        providerId: payload?.providerId,
        provider: payload?.provider,
        model: payload?.model,
      })
      if (!runtime || !runtime.apiKey) {
        return await quotaQuery({
          provider: String(payload?.provider || 'claude'),
          authMode: 'apiKey',
          baseUrl: '',
          apiKey: '',
        })
      }
      secretForScrub = runtime.apiKey
      const forceRefresh = Boolean(payload?.forceRefresh ?? payload?.force)
      return await quotaQuery({
        provider: runtime.agentType,
        channelId: runtime.id,
        channelName: runtime.name,
        authMode: 'apiKey',
        baseUrl: runtime.baseUrl,
        apiKey: runtime.apiKey,
        model: runtime.model,
        force: forceRefresh,
        forceRefresh,
      })
    } catch (err) {
      const secrets = secretForScrub ? [secretForScrub] : []
      return {
        ok: false,
        kind: 'error',
        adapter: 'error',
        channelName: '',
        windows: [],
        balances: [],
        reason: 'network_error',
        error: scrubQuotaText(redactSecrets(err?.message || String(err), secrets), secrets),
        queriedAt: Date.now(),
        cached: false,
      }
    }
  })

  ipcMain.handle(CORE_CHANNELS.CHAT_DIRECT_STREAM, async (event, payload = {}) => {
    const chatId = String(payload.chatId || 'default')
    const db = await resolveChatDb(getDb, userDataDir)
    const runtime = resolveChatChannelRuntime(db, {
      providerId: payload.providerId,
      provider: payload.provider,
      model: payload.model,
    })

    if (!runtime || !runtime.apiKey) {
      throw new Error('NO_API_CHANNEL_CONFIGURED: Please configure an API key channel in Settings first.')
    }

    // Cancel any previous in-flight request for the same chatId
    const prev = activeAbortControllers.get(chatId)
    if (prev) {
      try { prev.abort() } catch (_) {}
      activeAbortControllers.delete(chatId)
    }

    const controller = new AbortController()
    activeAbortControllers.set(chatId, controller)

    const sender = event?.sender

    try {
      const result = await streamDirectChat({
        protocol: runtime.protocol,
        baseUrl: runtime.baseUrl,
        apiKey: runtime.apiKey,
        model: payload.model || runtime.model,
        effort: payload.effort || payload.thinkingLevel || '',
        systemPrompt: payload.systemPrompt || '',
        messages: Array.isArray(payload.messages) ? payload.messages : [],
        tools: Array.isArray(payload.tools) ? payload.tools : [],
        maxTokens: payload.maxTokens,
        idleTimeoutMs: payload.idleTimeoutMs,
        signal: controller.signal,
        fetchImpl,
        onDelta: (text) => {
          sendToSender(sender, CORE_CHANNELS.CHAT_STREAM_CHUNK, { chatId, text })
        },
        onThinking: (text) => {
          sendToSender(sender, CORE_CHANNELS.CHAT_STREAM_THINKING, { chatId, text })
        },
        onToolStart: (info) => {
          sendToSender(sender, CORE_CHANNELS.CHAT_STREAM_TOOL_START, { chatId, ...info })
        },
        onToolDelta: (info) => {
          sendToSender(sender, CORE_CHANNELS.CHAT_STREAM_TOOL_DELTA, { chatId, ...info })
        },
      })

      return {
        ...result,
        providerId: runtime.id,
        provider: runtime.agentType,
      }
    } catch (err) {
      if (err?.name === 'AbortError') {
        return {
          text: '',
          thinking: '',
          toolCalls: [],
          stopReason: 'aborted',
          usage: null,
          aborted: true,
          durationMs: 0,
          completedAt: Date.now(),
          model: payload.model || runtime.model,
          protocol: runtime.protocol,
          providerId: runtime.id,
          provider: runtime.agentType,
        }
      }
      const safe = redactSecrets(err?.message || String(err), [runtime.apiKey])
      throw new Error(safe)
    } finally {
      if (activeAbortControllers.get(chatId) === controller) {
        activeAbortControllers.delete(chatId)
      }
    }
  })

  ipcMain.handle(CORE_CHANNELS.CHAT_DIRECT_ABORT, async (_event, payload) => {
    const chatId = typeof payload === 'string' ? payload : String(payload?.chatId || 'default')
    const controller = activeAbortControllers.get(chatId)
    if (controller) {
      try { controller.abort() } catch (_) {}
      activeAbortControllers.delete(chatId)
      return true
    }
    return false
  })
}

module.exports = { registerChatDirectIpc }
