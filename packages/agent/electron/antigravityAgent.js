'use strict'

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { ipcMain } = require('electron')
const { t: lt } = require('./localeHelper')
const { getFullEnv } = require('./shared/shellPathHelper')
const { registerCliEnvironmentIpc } = require('./shared/cliEnvironmentIpc')
const { createConversationLog } = require('./shared/conversationLog')
const { getMindCraftUserDataDir } = require('./userDataPath')
const {
  findGlobalAntigravityPath,
  findGlobalAntigravityPathAsync,
  getConfiguredAntigravityPath,
  isAntigravityExecutableHealthy,
  isAntigravityExecutableHealthyAsync,
  clearGlobalAntigravityPathCache,
  setAntigravityConfRef,
  isInstallingAntigravity,
  setInstallingAntigravity,
} = require('./antigravity/environment')
const { getAntigravityCapabilities, probeAntigravityLoginStatus } = require('./antigravity/cliCapabilities')
const { checkAntigravityReadiness } = require('./antigravity/readiness')
const { AntigravityTransportManager, publicTransportError } = require('./antigravity/acpTransport')
const { createAcpSessionTransformer, permissionRequestToEvent } = require('./antigravity/acpSessionTransform')
const {
  getAntigravityTranscriptPath,
  readAntigravityHistory,
} = require('./antigravity/historyReader')
const { createAntigravityPanelStateStore } = require('./antigravity/panelState')
const { ANTIGRAVITY_CHANNELS } = require('./antigravity/channels')
const { defaultAntigravityRuntimeConfig } = require('./antigravity/runtimeConfig')
const { maskSecret } = require('./antigravity/secretMask')

const RUN_FINALIZE_LIMIT_MS = 2500
const PERMISSION_TIMEOUT_MS = 30000

function safeSend(sender, channel, payload) {
  try {
    if (sender && !sender.isDestroyed?.()) sender.send(channel, payload)
  } catch (_) {}
}

function settleWithin(promise, milliseconds) {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve({ timedOut: true }), milliseconds)
    timer.unref?.()
    Promise.resolve(promise).then(
      value => { clearTimeout(timer); resolve({ timedOut: false, value }) },
      error => { clearTimeout(timer); resolve({ timedOut: false, error }) },
    )
  })
}

function nextRunIdFactory() {
  let sequence = 0
  return () => `agy-${Date.now().toString(36)}-${++sequence}`
}

function toAcpPromptContent({ prompt = '', images = [] } = {}) {
  const content = [{ type: 'text', text: String(prompt || '') }]
  for (const image of Array.isArray(images) ? images : []) {
    const data = String(image?.data || image?.base64 || '')
    const mimeType = String(image?.mimeType || image?.mediaType || '')
    if (!data || !mimeType) throw Object.assign(new Error('Every Antigravity image requires base64 data and mimeType'), { code: 'AGY_INVALID_IMAGE' })
    // base64 约 4/3 倍；在解码前限制，避免超大附件进入 ACP ndjson。
    if (data.length > 28 * 1024 * 1024) throw Object.assign(new Error('Antigravity image exceeds the 20 MiB input limit'), { code: 'AGY_IMAGE_TOO_LARGE' })
    content.push({ type: 'image', data, mimeType })
  }
  return content
}

function permissionOption(request, allow) {
  const options = Array.isArray(request.options) ? request.options : []
  return options.find(option => option?.kind === (allow ? 'allow_once' : 'reject_once'))
    || options.find(option => option?.optionId === (allow ? 'allow' : 'deny'))
    || null
}

function createAntigravityAgent({
  runtimeConfig = defaultAntigravityRuntimeConfig,
  manager = new AntigravityTransportManager(),
  getFullEnvImpl = getFullEnv,
  findExecutable = findGlobalAntigravityPathAsync,
  getCapabilities = getAntigravityCapabilities,
  checkReadiness = checkAntigravityReadiness,
  userDataDir = () => getMindCraftUserDataDir(),
  conversationLogFactory = createConversationLog,
  readHistory = readAntigravityHistory,
  nextRunId = nextRunIdFactory(),
  permissionTimeoutMs = PERMISSION_TIMEOUT_MS,
  finalizeLimitMs = RUN_FINALIZE_LIMIT_MS,
} = {}) {
  const runs = new Map()
  const bindings = new Map()
  const pendingPermissions = new Map()
  const replayFingerprints = new Map()
  const logs = new Map()
  let ephemeralSequence = 0
  let panelStore = null

  function getPanelStore() {
    if (!panelStore) panelStore = createAntigravityPanelStateStore({ userDataDir: userDataDir() })
    return panelStore
  }

  function conversationLog(chatKey) {
    if (!logs.has(chatKey)) {
      const key = crypto.createHash('sha256').update(String(chatKey)).digest('hex').slice(0, 32)
      logs.set(chatKey, conversationLogFactory({ filePath: path.join(userDataDir(), 'antigravity', 'conversations', `${key}.jsonl`) }))
    }
    return logs.get(chatKey)
  }

  function appendLog(chatKey, event) {
    if (event?._historyReplay) return
    const task = conversationLog(chatKey).append({ ...event, loggedAt: new Date().toISOString() })
    task?.catch?.(() => {})
  }

  function listActiveRuns() {
    return [...runs.entries()].filter(([, run]) => !run.streamClosed).map(([chatKey, run]) => ({
      chatKey,
      runId: run.runId,
      cliSessionId: bindings.get(chatKey) || run.cliSessionId || '',
      startedAt: run.startedAt,
    }))
  }

  function emitMessage(run, msg) {
    if (runs.get(run.chatKey) !== run || run.streamClosed) return
    const payload = { ...msg, _runId: run.runId }
    safeSend(run.event?.sender, ANTIGRAVITY_CHANNELS.AGENT_MESSAGE, { sessionId: run.chatKey, msg: payload })
    appendLog(run.chatKey, payload)
  }

  function emitMetrics(run, sample, meta = {}) {
    if (meta.replay || runs.get(run.chatKey) !== run || run.streamClosed) return
    const payload = {
      sessionId: run.chatKey,
      model: run.model || '',
      source: meta.source || 'usage_update',
      scope: meta.scope || 'turn-live',
      ...sample,
      _runId: run.runId,
    }
    safeSend(run.event?.sender, ANTIGRAVITY_CHANNELS.AGENT_METRICS, payload)
    appendLog(run.chatKey, { type: 'metrics', ...payload })
  }

  function clearPermission(key) {
    const pending = pendingPermissions.get(key)
    if (!pending) return
    clearTimeout(pending.timer)
    pendingPermissions.delete(key)
  }

  function cancelRunPermissions(run) {
    for (const [key, pending] of [...pendingPermissions]) {
      if (pending.run !== run) continue
      clearPermission(key)
      try { pending.request.cancel() } catch (_) {}
    }
  }

  function handlePermissionRequest(chatKey, request) {
    const run = runs.get(chatKey)
    if (!run || run.streamClosed) {
      try { request.cancel() } catch (_) {}
      return undefined
    }
    const policy = run.permissionPolicy
    if (policy === 'allow' || policy === 'deny') {
      const option = permissionOption(request, policy === 'allow')
      if (option) request.respond(option.optionId)
      else request.cancel()
      return undefined
    }
    const key = `${chatKey}:${typeof request.id}:${String(request.id)}`
    const timer = setTimeout(() => {
      const pending = pendingPermissions.get(key)
      if (!pending) return
      clearPermission(key)
      const deny = permissionOption(request, false)
      try { deny ? request.respond(deny.optionId) : request.cancel() } catch (_) {}
    }, permissionTimeoutMs)
    timer.unref?.()
    pendingPermissions.set(key, { run, request, timer })
    safeSend(run.event?.sender, ANTIGRAVITY_CHANNELS.PERMISSION_REQUEST, {
      sessionId: chatKey,
      runId: run.runId,
      request: permissionRequestToEvent(request),
    })
    return undefined
  }

  async function prepareRuntime() {
    const executablePath = await findExecutable()
    if (!executablePath) throw Object.assign(new Error('Antigravity CLI (agy) was not found'), { code: 'AGY_CLI_NOT_FOUND' })
    const capability = await getCapabilities(executablePath, { env: getFullEnvImpl(), includeLoginStatus: false })
    if (!capability.compatible) {
      throw Object.assign(new Error(`Antigravity CLI is incompatible; missing: ${(capability.missing || []).join(', ')}`), { code: 'AGY_CLI_INCOMPATIBLE' })
    }
    const runtime = await runtimeConfig.readRequestRuntime()
    const readiness = await checkReadiness({ executablePath, ...runtime, env: getFullEnvImpl() })
    if (!readiness.ready) {
      throw Object.assign(new Error(`Antigravity is not ready: ${readiness.reason}`), { code: 'AGY_NOT_READY', readiness })
    }
    return { executablePath, capability, runtime, readiness }
  }

  async function finalizeRun(run, reason) {
    if (run.finalizing || run.finalized) return
    run.finalizing = true
    if (run.onSessionUpdate) run.transport?.removeListener('sessionUpdate', run.onSessionUpdate)
    if (run.onResumeFallback) run.transport?.removeListener('resumeFallback', run.onResumeFallback)
    cancelRunPermissions(run)
    if (run.closeTransport && run.transport) {
      await settleWithin(manager.close(run.chatKey), finalizeLimitMs)
    }
    // 旧 finalizer 在 await 后必须重新核对 ownership；替换后的 run 不由它收尾或推送。
    if (runs.get(run.chatKey) !== run) return
    run.finalized = true
    run.finalizing = false
    run.streamClosed = true
    run.transport = null
    if (run.doneSent) return
    run.doneSent = true
    const cliSessionId = bindings.get(run.chatKey) || run.cliSessionId || ''
    const candidate = cliSessionId ? getAntigravityTranscriptPath(cliSessionId) : ''
    safeSend(run.event?.sender, ANTIGRAVITY_CHANNELS.AGENT_DONE, {
      sessionId: run.chatKey,
      cliSessionId,
      filePath: candidate && fs.existsSync(candidate) ? candidate : '',
      reason,
      runId: run.runId,
    })
  }

  async function executeRun(run, prepared) {
    let reason = 'failed'
    try {
      const transport = manager.acquire(run.chatKey, {
        executablePath: prepared.executablePath,
        runtime: prepared.runtime,
        env: getFullEnvImpl(),
        onPermissionRequest: request => handlePermissionRequest(run.chatKey, request),
      })
      run.transport = transport
      run.onSessionUpdate = event => {
        if (runs.get(run.chatKey) === run && !run.streamClosed) run.transformer.write(event)
      }
      run.onResumeFallback = event => emitMessage(run, {
        type: 'system', subtype: 'notice', reason: event.reason,
        message: { content: [{ type: 'text', text: 'The previous Antigravity session was not found; a new session was created because resumeFallback=new was explicit.' }] },
      })
      transport.on('sessionUpdate', run.onSessionUpdate)
      transport.on('resumeFallback', run.onResumeFallback)

      if (run.cliSessionId) run.transformer.beginReplay()
      const started = await transport.start({
        cwd: run.cwd,
        cliSessionId: run.cliSessionId,
        resumeFallback: run.resumeFallback,
        readiness: prepared.readiness,
        signal: run.abortController.signal,
      })
      if (runs.get(run.chatKey) !== run) return
      run.cliSessionId = started.sessionId
      bindings.set(run.chatKey, started.sessionId)
      const capabilities = await transport.applySelections({
        model: run.model,
        thoughtLevel: run.thoughtLevel,
        runMode: run.runMode,
      })
      run.model = capabilities.models?.currentModelId
        || capabilities.configOptions?.find(option => option.id === 'model')?.currentValue
        || run.model
      emitMessage(run, {
        type: 'system', subtype: 'init', session_id: started.sessionId,
        model: run.model || '',
        models: capabilities.models || null,
        modes: capabilities.modes || null,
        configOptions: capabilities.configOptions || [],
        agentCapabilities: capabilities.agentCapabilities || null,
        protocolVersion: capabilities.protocolVersion,
        apiKeySource: prepared.runtime.source,
        resumed: started.resumed,
        fellBack: started.fellBack,
      })
      if (run.abortRequested || run.abortController.signal.aborted) {
        run.closeTransport = true
        reason = 'aborted'
        return
      }
      appendLog(run.chatKey, {
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: String(run.prompt || '') }] },
        images: run.images.map(image => ({ mimeType: image.mimeType || image.mediaType || '', base64Length: String(image.data || image.base64 || '').length })),
        _runId: run.runId,
      })
      const result = await transport.prompt(toAcpPromptContent(run), { idleTimeoutMs: run.turnIdleTimeoutMs })
      const terminal = run.transformer.complete(result, { sessionId: started.sessionId })
      reason = terminal.success ? 'completed' : (terminal.subtype === 'aborted' ? 'aborted' : 'failed')
    } catch (error) {
      const publicError = publicTransportError(error, {
        apiKey: prepared.runtime.apiKey,
        oauthTriggered: run.transport?.oauthTriggered,
        idleTimedOut: run.transport?.idleTimedOut,
      })
      reason = run.abortRequested || error?.name === 'AbortError' ? 'aborted'
        : (publicError.code === 'AGY_OAUTH_REQUIRED' ? 'oauth_required' : 'failed')
      run.closeTransport = true
      if (reason !== 'aborted') {
        emitMessage(run, {
          type: 'system', subtype: 'error', code: publicError.code,
          message: { content: [{ type: 'text', text: publicError.message }] },
        })
      }
    } finally {
      await finalizeRun(run, reason)
    }
  }

  async function handleAgentQuery(event, payload = {}) {
    const chatKey = String(payload.sessionId || payload.chatKey || '').trim()
    if (!chatKey) return { accepted: false, reason: 'missing_session_id' }
    const existing = runs.get(chatKey)
    if (existing && !existing.streamClosed) return { accepted: false, reason: 'session_already_running' }
    const run = {
      chatKey,
      runId: nextRunId(),
      event,
      prompt: String(payload.prompt || ''),
      images: Array.isArray(payload.images) ? payload.images : [],
      cwd: path.resolve(payload.cwd || process.cwd()),
      cliSessionId: bindings.get(chatKey) || String(payload.cliSessionId || '').trim(),
      resumeFallback: payload.resumeFallback === 'new' || payload.allowNewSessionOnMissing === true ? 'new' : 'error',
      model: String(payload.model || '').trim(),
      thoughtLevel: String(payload.thoughtLevel ?? payload.effort ?? '').trim(),
      runMode: String(payload.runMode || '').trim(),
      permissionPolicy: payload.permissionPolicy || (payload.autoApprove === true ? 'allow' : 'deny'),
      turnIdleTimeoutMs: payload.turnIdleTimeoutMs,
      abortController: new AbortController(),
      abortRequested: false,
      closeTransport: false,
      startedAt: Date.now(),
      streamClosed: false,
      doneSent: false,
      transformer: null,
      transport: null,
    }
    run.transformer = createAcpSessionTransformer({
      replaySeen: replayFingerprints.get(chatKey) || new Set(),
      onEvent: msg => emitMessage(run, msg),
      onMetrics: (sample, meta) => emitMetrics(run, sample, meta),
    })
    replayFingerprints.set(chatKey, run.transformer.replaySeen)
    runs.set(chatKey, run)

    let prepared
    try {
      prepared = await prepareRuntime()
      // provider 默认值只在用户未显式覆盖时应用；可选档位仍由 ACP 会话校验。
      if (!run.model) run.model = prepared.runtime.model || ''
      if (!run.thoughtLevel) run.thoughtLevel = prepared.runtime.thoughtLevel || ''
      if (!run.runMode) run.runMode = prepared.runtime.runMode || ''
    } catch (error) {
      if (runs.get(chatKey) === run) runs.delete(chatKey)
      return { accepted: false, reason: error.code || 'preflight_failed', error: maskSecret(error.message, '') }
    }
    if (run.abortRequested) {
      await finalizeRun(run, 'aborted')
      return { accepted: true, runId: run.runId, aborted: true }
    }
    executeRun(run, prepared).catch(() => {}) // executeRun 自身统一收尾；这里只防意外逃逸成未处理拒绝。
    return { accepted: true, runId: run.runId }
  }

  async function abortRun(chatKey) {
    const run = runs.get(chatKey)
    if (!run || run.streamClosed || run.finalizing) return { ok: false, reason: 'not_running' }
    if (run.abortRequested) return { ok: false, reason: 'already_aborting' }
    run.abortRequested = true
    run.abortController.abort()
    emitMessage(run, { type: 'system', subtype: 'abort', message: { content: [{ type: 'text', text: 'Aborted' }] } })
    try { await run.transport?.cancelSession() } catch (_) { run.closeTransport = true; run.transport?.terminate() }
    return { ok: true }
  }

  async function withEphemeralTransport(cwd, cliSessionId, callback, createSession = false) {
    const prepared = await prepareRuntime()
    const key = `__ephemeral_${Date.now()}_${++ephemeralSequence}`
    const transport = manager.acquire(key, { executablePath: prepared.executablePath, runtime: prepared.runtime, env: getFullEnvImpl() })
    try {
      if (cliSessionId || createSession) await transport.start({ cwd, cliSessionId, readiness: prepared.readiness })
      else await transport.connect(prepared.readiness)
      return await callback(transport)
    } finally {
      await settleWithin(manager.close(key), finalizeLimitMs)
    }
  }

  function setupAntigravityHandlers({ ipcMain: targetIpcMain = ipcMain } = {}) {
    setAntigravityConfRef(runtimeConfig.conf)
    registerCliEnvironmentIpc(targetIpcMain, {
      channels: {
        checkEnvironment: ANTIGRAVITY_CHANNELS.CHECK_ENVIRONMENT,
        browseExecutable: ANTIGRAVITY_CHANNELS.BROWSE_EXECUTABLE,
      },
      resultKey: 'antigravity',
      findGlobalPath: findGlobalAntigravityPath,
      findGlobalPathAsync: findGlobalAntigravityPathAsync,
      getConfiguredExecutablePath: getConfiguredAntigravityPath,
      isExecutableHealthy: isAntigravityExecutableHealthy,
      isExecutableHealthyAsync: isAntigravityExecutableHealthyAsync,
      clearGlobalPathCache: clearGlobalAntigravityPathCache,
      isInstalling: isInstallingAntigravity,
      setInstalling: setInstallingAntigravity,
      hasActiveRuns: () => listActiveRuns().length > 0,
      getCapabilities,
      lt,
      getFullEnv: getFullEnvImpl,
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.GET_EXECUTABLE_PATH, () => getConfiguredAntigravityPath())
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.SET_EXECUTABLE_PATH, (_, executable) => {
      runtimeConfig.conf.set('antigravityExecutablePath', String(executable || '').trim())
      clearGlobalAntigravityPathCache()
      return { ok: true }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.GET_API_CONFIG, () => runtimeConfig.readPublicConfig())
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.SET_API_CONFIG, async (_, patch = {}) => {
      const result = await runtimeConfig.writeApiConfig(patch)
      const runtime = await runtimeConfig.readRequestRuntime()
      const executablePath = await findExecutable()
      manager.unblockConfiguration({ executablePath, runtime })
      return result
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.GET_LOGIN_STATUS, async () => {
      const executablePath = await findExecutable()
      if (!executablePath) return { loggedIn: false, status: 'cli_not_found' }
      return probeAntigravityLoginStatus(executablePath, { env: getFullEnvImpl() })
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.AGENT_QUERY, handleAgentQuery)
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.AGENT_ABORT, (_, chatKey) => abortRun(String(chatKey || '')))
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.AGENT_ACTIVE_RUNS, () => listActiveRuns())
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.RESPOND_PERMISSION, (_, { sessionId, requestId, optionId } = {}) => {
      const key = `${sessionId}:string:${String(requestId)}`
      const numericKey = `${sessionId}:number:${String(requestId)}`
      const pending = pendingPermissions.get(key) || pendingPermissions.get(numericKey)
      if (!pending) return { ok: false, reason: 'not_pending' }
      const actualKey = pendingPermissions.has(key) ? key : numericKey
      if (!['allow', 'deny'].includes(optionId) || !pending.request.options?.some(option => option.optionId === optionId)) {
        return { ok: false, reason: 'invalid_option' }
      }
      clearPermission(actualKey)
      return { ok: pending.request.respond(optionId) }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.GET_SESSION_CAPABILITIES, async (_, payload = {}) => {
      const chatKey = String(payload.sessionId || payload.chatKey || '')
      const existing = manager.get(chatKey)
      if (existing?.sessionId) return { ok: true, ...existing.getCapabilities() }
      const capabilities = await withEphemeralTransport(path.resolve(payload.cwd || process.cwd()), String(payload.cliSessionId || ''), transport => {
        return transport.getCapabilities()
      }, true)
      return { ok: true, ...capabilities }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.SET_MODE, async (_, { sessionId, modeId } = {}) => {
      const transport = manager.get(String(sessionId || ''))
      if (!transport?.sessionId) return { ok: false, reason: 'not_running_session' }
      await transport.setMode(modeId)
      return { ok: true, ...transport.getCapabilities() }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.SET_MODEL, async (_, { sessionId, modelId } = {}) => {
      const transport = manager.get(String(sessionId || ''))
      if (!transport?.sessionId) return { ok: false, reason: 'not_running_session' }
      await transport.setModel(modelId)
      return { ok: true, ...transport.getCapabilities() }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.SET_CONFIG_OPTION, async (_, { sessionId, configId, value } = {}) => {
      const transport = manager.get(String(sessionId || ''))
      if (!transport?.sessionId) return { ok: false, reason: 'not_running_session' }
      const result = await transport.setConfigOption(configId, value)
      return { ok: true, ...result, ...transport.getCapabilities() }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.SCAN_SESSIONS, async (_, { cwd = '' } = {}) => {
      try {
        const sessions = await withEphemeralTransport(path.resolve(cwd || process.cwd()), '', transport => transport.listSessions(cwd))
        return {
          sessions: sessions.map(session => ({
            ...session,
            cliSessionId: session.sessionId,
            chatKey: `antigravity-session-${session.sessionId}`,
            filePath: getAntigravityTranscriptPath(session.sessionId),
            resumeAllowed: true,
          })),
        }
      } catch (error) { return { sessions: [], error: maskSecret(error.message, '') } }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.GET_SESSION, async (_, payload = {}) => {
      const cliSessionId = String(payload.cliSessionId || '').trim()
      const transcript = cliSessionId ? getAntigravityTranscriptPath(cliSessionId) : String(payload.filePath || '')
      if (transcript && fs.existsSync(transcript)) {
        const result = await readHistory(transcript, { maxLines: payload.maxLines, maxBytes: payload.maxBytes })
        return { exists: true, source: 'official_transcript', ...result }
      }
      const chatKey = String(payload.sessionId || payload.chatKey || '')
      if (!chatKey) return { exists: false, source: 'none', events: [], meta: {}, filePath: '' }
      const tail = await conversationLog(chatKey).readTail({ maxEvents: payload.maxEvents, maxBytes: payload.maxBytes })
      return { exists: tail.events.length > 0, source: 'conversation_log', events: tail.events, meta: { truncated: tail.truncated }, filePath: conversationLog(chatKey).filePath }
    })
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.LOAD_CODE_PANEL_STATE, () => getPanelStore().readPanelState())
    targetIpcMain.handle(ANTIGRAVITY_CHANNELS.SAVE_CODE_PANEL_STATE, (_, payload) => {
      getPanelStore().writePanelState(payload)
      return true
    })
    targetIpcMain.on(ANTIGRAVITY_CHANNELS.SAVE_CODE_PANEL_STATE_SYNC, (event, payload) => {
      getPanelStore().writePanelState(payload)
      event.returnValue = true
    })
  }

  async function resetAntigravityRuntime() {
    const active = [...runs.values()]
    for (const run of active) {
      run.abortRequested = true
      run.abortController.abort()
      cancelRunPermissions(run)
      try { await run.transport?.cancelSession() } catch (_) {}
    }
    await settleWithin(manager.closeAll(), finalizeLimitMs)
    runs.clear()
    bindings.clear()
    replayFingerprints.clear()
    panelStore = null
  }

  return {
    setupAntigravityHandlers,
    resetAntigravityRuntime,
    handleAgentQuery,
    abortRun,
    listActiveRuns,
    prepareRuntime,
    __state: { runs, bindings, pendingPermissions, replayFingerprints, logs, manager },
  }
}

const defaultAgent = createAntigravityAgent()

module.exports = {
  createAntigravityAgent,
  toAcpPromptContent,
  setupAntigravityHandlers: defaultAgent.setupAntigravityHandlers,
  resetAntigravityRuntime: defaultAgent.resetAntigravityRuntime,
  handleAntigravityAgentQuery: defaultAgent.handleAgentQuery,
  abortAntigravityRun: defaultAgent.abortRun,
  listActiveAntigravityRuns: defaultAgent.listActiveRuns,
  __test__: defaultAgent.__state,
}
