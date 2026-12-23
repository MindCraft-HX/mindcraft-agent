'use strict'

const crypto = require('crypto')
const { EventEmitter } = require('events')
const { AcpClient, PERMISSION_POLICIES, JSON_RPC_ERROR_CODES } = require('../shared/acp')
const { getFullEnv } = require('../shared/shellPathHelper')
const { maskSecret } = require('../shared/secretMask')
const { filterAcpSessionsByCwd, normalizeAgyCwd } = require('./historyReader')
const { setEnvironmentKey } = require('../shared/envCredentials')
const {
  ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL,
  BRIDGED_CLAUDE_CARRIER_MODEL,
  clampBridgedClaudeEffort,
  filterSessionCapabilities,
  filterSessionUpdate,
  parseBridgedClaudeModel,
  resolveAntigravityGeminiBaseUrl,
  shouldEnableClaudeRelayProxy,
} = require('./sessionModels')
const { startClaudeRelayProxy } = require('./claudeRelayProxy')
const { DEFAULT_TURN_IDLE_TIMEOUT_MS } = require('../shared/turnIdleTimeout')
const { normalizeAntigravityRunMode } = require('../db/providerStorage/antigravityShape')
const { buildAntigravityOrchestratorSystemPrompt, isOrchestratorMcpServerName } = require('./orchestratorMcp')

function toAcpModeId(runMode) {
  const normalized = normalizeAntigravityRunMode(runMode)
  return normalized === 'auto' ? 'accept-edits' : normalized
}

const OAUTH_STDERR_PATTERN = /Authentication required|Please visit the URL/i
const DEFAULT_IDLE_TRANSPORT_TTL_MS = 4 * 60 * 1000
const DEFAULT_MAX_IDLE_TRANSPORTS = 3

function antigravityConfigFingerprint({ executablePath = '', runtime = {}, mcpServers = [] } = {}) {
  // 只用于内存中的配置身份；hash 不进入日志，也不携带 key/token 的可逆信息。
  // MCP 的 ORCH_CTX 含本轮 allowWrite：上下文变化必须换进程，不能复用旧 stdio server。
  const relayEnabled = shouldEnableClaudeRelayProxy(runtime)
  return crypto.createHash('sha256').update(JSON.stringify([
    String(executablePath || ''), String(runtime.authMode || ''), String(runtime.baseUrl || ''), String(runtime.apiKey || ''),
    runtime.noProxy !== false, mcpServers, ...(relayEnabled ? ['claudeRelay'] : []),
  ])).digest('hex')
}

function buildAntigravityAcpEnv(runtime = {}, baseEnv = process.env) {
  let env = setEnvironmentKey({ ...baseEnv }, 'GEMINI_API_KEY', runtime.apiKey)
  env = setEnvironmentKey(env, 'GOOGLE_GEMINI_BASE_URL', runtime.baseUrl ? resolveAntigravityGeminiBaseUrl(runtime.baseUrl) : '')
  if (runtime.noProxy !== false) {
    const entries = new Set(String(env.NO_PROXY || '').split(',').map(value => value.trim()).filter(Boolean))
    entries.add('127.0.0.1')
    entries.add('localhost')
    env.NO_PROXY = [...entries].join(',')
  }
  return env
}

function agyError(message, code, extra = {}) {
  const error = new Error(message)
  error.code = code
  Object.assign(error, extra)
  return error
}

function publicTransportError(error, { apiKey = '', oauthTriggered = false, idleTimedOut = false } = {}) {
  if (oauthTriggered) return { code: 'AGY_OAUTH_REQUIRED', message: 'Antigravity requested OAuth authentication; the process tree was terminated and this configuration will not be retried.' }
  if (idleTimedOut) return { code: 'AGY_TURN_IDLE_TIMEOUT', message: 'Antigravity produced no session output before the turn idle timeout; the process tree was terminated.' }
  return {
    code: error?.code || 'AGY_ACP_ERROR',
    message: maskSecret(error?.message || String(error || 'Antigravity ACP error'), apiKey),
    ...(Number.isInteger(error?.code) ? { jsonRpcCode: error.code } : {}),
  }
}

class AntigravityAcpTransport extends EventEmitter {
  constructor({
    executablePath,
    runtime = {},
    env = getFullEnv(),
    clientFactory = options => new AcpClient(options),
    proxyFactory = startClaudeRelayProxy,
    startupTimeoutMs = 10000,
    requestTimeoutMs = 120000,
    shutdownGraceMs = 500,
    killWaitMs = 1500,
    abortKillWaitMs = 1500,
    turnIdleTimeoutMs = DEFAULT_TURN_IDLE_TIMEOUT_MS,
    mcpServers = [],
    permissionPolicy = PERMISSION_POLICIES.CALLBACK,
    onPermissionRequest,
  } = {}) {
    super()
    if (!executablePath) throw new TypeError('Antigravity executablePath is required')
    this.executablePath = executablePath
    this.runtime = { ...runtime }
    this.baseEnv = env
    this.env = buildAntigravityAcpEnv(runtime, env)
    this.clientFactory = clientFactory
    this.proxyFactory = proxyFactory
    this.claudeRelayProxy = null
    this.activeBridgedClaude = null
    this.connectPromise = null
    this.startupTimeoutMs = startupTimeoutMs
    this.requestTimeoutMs = requestTimeoutMs
    this.shutdownGraceMs = shutdownGraceMs
    this.killWaitMs = killWaitMs
    this.abortKillWaitMs = abortKillWaitMs
    this.turnIdleTimeoutMs = turnIdleTimeoutMs
    this.mcpServers = mcpServers
    this.orchestrationMcpEnabled = false
    this.permissionPolicy = permissionPolicy
    this.onPermissionRequest = onPermissionRequest
    // ACP 权限请求是带外服务端请求，不一定伴随 session/update；等待用户期间不计入无活动看门狗。
    this.pendingPermissionRequests = new Set()
    this.client = null
    this.sessionId = ''
    this.cwd = ''
    this.activeStartFingerprint = ''
    this.activePrompts = 0
    this.initialized = null
    this.oauthTriggered = false
    this.idleTimedOut = false
    this.abortRequested = false
    this.closed = false
    // baseFingerprint 用于 OAuth 配置阻断（与 MCP 增删无关）；fingerprint 还包含本轮
    // MCP 上下文（如 allowWrite），变化时 manager 必须换进程，不能复用旧 stdio 子进程。
    this.baseFingerprint = antigravityConfigFingerprint({ executablePath, runtime })
    this.fingerprint = antigravityConfigFingerprint({ executablePath, runtime, mcpServers })
    this.oauthReject = null
    this.abortFallbackTimer = null
    // CLI 在会话开始时用 available_commands_update 报告的 `/` 命令清单（ACP）。
    // 只保存 CLI 报告的内容；没报告过就是 null，渲染端据此不显示命令按钮。
    this.availableCommands = null
  }

  supportsBridgedClaude() {
    return Boolean(this.claudeRelayProxy) || shouldEnableClaudeRelayProxy(this.runtime)
  }

  isConnected() {
    return Boolean(
      !this.closed
      && !this.oauthTriggered
      && this.client
      && this.initialized
      && !this.client.connection?.closed
      && !this.client.connection?.closing,
    )
  }

  isBusy() {
    return Boolean(
      this.activePrompts > 0
      || this.connectPromise !== null
      || (this.pendingPermissionRequests && this.pendingPermissionRequests.size > 0),
    )
  }

  canReuseLoadedSession({ cwd, cliSessionId = '', mcpServers = this.mcpServers } = {}) {
    if (!this.isConnected()) return false
    if (!cliSessionId || !this.sessionId || this.sessionId !== cliSessionId) return false
    if (!this.cwd || !cwd || normalizeAgyCwd(this.cwd) !== normalizeAgyCwd(cwd)) return false
    const requestedFp = antigravityConfigFingerprint({
      executablePath: this.executablePath,
      runtime: this.runtime,
      mcpServers,
    })
    if (requestedFp !== (this.activeStartFingerprint || this.fingerprint)) return false
    return true
  }

  async #closeRelayProxy() {
    const relayProxy = this.claudeRelayProxy
    this.claudeRelayProxy = null
    if (relayProxy) await relayProxy.close().catch(() => {})
  }

  async connect(readiness) {
    if (this.closed) throw agyError('Antigravity transport is closed', 'AGY_TRANSPORT_CLOSED')
    if (this.initialized) return this.initialized
    if (this.connectPromise) return this.connectPromise
    if (this.oauthTriggered) throw agyError('OAuth-triggered configuration cannot be retried', 'AGY_OAUTH_REQUIRED')
    // 硬门禁：不在构造器 spawn，也不允许调用方绕过 readiness 直接启动 ACP。
    if (!readiness || readiness.ready !== true) {
      throw agyError(`Antigravity runtime is not ready: ${readiness?.reason || 'readiness_required'}`, 'AGY_NOT_READY')
    }

    const doConnect = async () => {
      const oauthPromise = new Promise((_, reject) => { this.oauthReject = reject })
      try {
        if (!this.claudeRelayProxy && shouldEnableClaudeRelayProxy(this.runtime)) {
          this.claudeRelayProxy = await this.proxyFactory({
            upstreamUrl: this.runtime.baseUrl,
            idleTimeoutMs: this.turnIdleTimeoutMs,
          })
          if (this.closed) {
            await this.#closeRelayProxy()
            throw agyError('Antigravity transport is closed', 'AGY_TRANSPORT_CLOSED')
          }
          this.env = buildAntigravityAcpEnv({ ...this.runtime, baseUrl: this.claudeRelayProxy.baseUrl }, this.baseEnv)
        }
        this.client = this.clientFactory({
          command: this.executablePath,
          args: ['acp'],
          env: this.env,
          secrets: this.runtime.apiKey ? [this.runtime.apiKey] : [],
          permissionPolicy: this.permissionPolicy,
          onPermissionRequest: request => {
            this.pendingPermissionRequests.add(request)
            let settled = false
            const settle = () => {
              if (settled) return
              settled = true
              this.pendingPermissionRequests.delete(request)
              this.emit('permissionSettled', request)
            }
            const respond = request.respond
            const cancel = request.cancel
            request.respond = (...args) => {
              try { return respond.apply(request, args) } finally { settle() }
            }
            request.cancel = (...args) => {
              try { return cancel.apply(request, args) } finally { settle() }
            }
            this.emit('permissionRequest', request)
            try {
              const decision = this.onPermissionRequest?.(request)
              // AcpPermissionHandler 也允许直接返回 optionId/Promise；这条路径不经过 respond/cancel 包装。
              if (decision && typeof decision.then === 'function') return Promise.resolve(decision).finally(settle)
              if (decision !== undefined) settle()
              return decision
            } catch (error) {
              settle()
              throw error
            }
          },
          startupTimeoutMs: this.startupTimeoutMs,
          requestTimeoutMs: this.requestTimeoutMs,
          shutdownGraceMs: this.shutdownGraceMs,
          killWaitMs: this.killWaitMs,
        })
        const stderr = this.client.connection?.child?.stderr
        this.oauthListener = chunk => {
          if (this.oauthTriggered || !OAUTH_STDERR_PATTERN.test(String(chunk || ''))) return
          this.oauthTriggered = true
          const error = agyError('Antigravity OAuth output detected; process tree terminated', 'AGY_OAUTH_REQUIRED')
          this.emit('oauthRequired', { fingerprint: this.fingerprint })
          this.oauthReject?.(error)
          try { this.client.permission?.cancelAll?.() } catch (_) {}
          try { this.client.connection.terminate() } catch (_) {}
        }
        stderr?.on('data', this.oauthListener)
        this.client.on('sessionUpdate', event => {
          const update = event?.update
          if (update?.sessionUpdate === 'available_commands_update') {
            this.availableCommands = Array.isArray(update.availableCommands) ? update.availableCommands : []
            this.emit('availableCommands', this.availableCommands)
          }
          // 会话推上来的配置选项先按渠道的端点过滤再往外交付（见 sessionModels.js）：渲染端只认这一份清单，
          // 且处于桥接 Claude 模型态时屏蔽载体 gemini-4-carbon 回写污染。
          this.emit('sessionUpdate', filterSessionUpdate(event, this.runtime.baseUrl, {
            allowBridgedClaude: this.supportsBridgedClaude(),
            bridgedSelection: this.activeBridgedClaude,
          }))
        })
        this.client.connection?.on?.('close', info => this.emit('transportClose', info))
        this.initialized = await Promise.race([
          this.client.initialize({
            clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
            clientInfo: { name: 'mindcraft-antigravity', version: '1' },
          }),
          oauthPromise,
        ])
        // A fresh HOME has no persisted selected auth method. API-key mode must
        // explicitly select Gemini's non-OAuth method before session/new; account
        // mode never borrows this path and remains owned by the CLI login.
        const offersGeminiKey = (this.initialized?.authMethods || [])
          .some(method => method?.id === 'gemini-api-key')
        if (this.runtime.authMode === 'apiKey' && this.runtime.apiKey && offersGeminiKey) {
          await Promise.race([
            this.client.authenticate({ methodId: 'gemini-api-key' }),
            oauthPromise,
          ])
        }
        // initialize 与 OAuth 在同一轮事件循环就绪时，也必须让 OAuth 失败优先。
        if (this.oauthTriggered) throw agyError('Antigravity OAuth output detected; process tree terminated', 'AGY_OAUTH_REQUIRED')
        return this.initialized
      } catch (error) {
        await this.#closeRelayProxy()
        if (this.oauthTriggered) throw agyError('Antigravity OAuth output detected; process tree terminated', 'AGY_OAUTH_REQUIRED')
        throw error
      } finally {
        this.connectPromise = null
      }
    }

    this.connectPromise = doConnect()
    return this.connectPromise
  }

  async start({ cwd, cliSessionId = '', resumeFallback = 'error', signal, readiness, mcpServers = this.mcpServers } = {}) {
    if (this.canReuseLoadedSession({ cwd, cliSessionId, mcpServers })) {
      this.abortRequested = false
      this.idleTimedOut = false
      const cachedState = this.client?.getSessionState?.(this.sessionId) || {}
      return {
        initialized: this.initialized,
        ...cachedState,
        sessionId: this.sessionId,
        resumed: true,
        fellBack: false,
        reusedLoadedSession: true,
      }
    }
    const initialized = await this.connect(readiness)
    const orchestrationMcpEnabled = Array.isArray(mcpServers) && mcpServers.some(server => isOrchestratorMcpServerName(server?.name))
    const canAppendSystemPrompt = initialized?.agentCapabilities?._meta?.antigravity?.systemPrompt?.append === true
    const sessionMeta = orchestrationMcpEnabled && canAppendSystemPrompt
      ? { _meta: { antigravity: { systemPrompt: { append: buildAntigravityOrchestratorSystemPrompt() } } } }
      : {}
    let result
    let resumed = false
    let fellBack = false
    if (cliSessionId) {
      try {
        result = await this.client.loadSession({ sessionId: cliSessionId, cwd, mcpServers, ...sessionMeta }, { signal, timeoutMs: this.requestTimeoutMs })
        resumed = true
      } catch (error) {
        if (error?.code !== JSON_RPC_ERROR_CODES.SESSION_NOT_FOUND || resumeFallback !== 'new') throw error
        fellBack = true
        this.emit('resumeFallback', { previousSessionId: cliSessionId, reason: 'session_not_found' })
      }
    }
    if (!result) {
      this.activeBridgedClaude = null
      this.claudeRelayProxy?.setTargetModel('')
      result = await this.client.newSession({ cwd, mcpServers, ...sessionMeta }, { signal, timeoutMs: this.requestTimeoutMs })
    }
    this.orchestrationMcpEnabled = orchestrationMcpEnabled
    if (this.oauthTriggered) throw agyError('Antigravity OAuth output detected; process tree terminated', 'AGY_OAUTH_REQUIRED')
    this.sessionId = result.sessionId
    this.cwd = cwd || ''
    this.activeStartFingerprint = antigravityConfigFingerprint({
      executablePath: this.executablePath,
      runtime: this.runtime,
      mcpServers,
    })
    this.abortRequested = false
    this.idleTimedOut = false
    this.availableCommands = null
    return { initialized, ...result, resumed, fellBack, reusedLoadedSession: false }
  }

  /**
   * 等到 CLI 第一次报告 `/` 命令清单（available_commands_update 紧跟在 session/new 之后到达）。
   * 只读能力探测用：会话刚建好、还没有任何一轮对话时也要能拿到清单。
   * 超时或传输已关闭时返回当前已知的清单（可能为空数组），不抛错。
   */
  waitForAvailableCommands(timeoutMs = 1500) {
    if (this.availableCommands) return Promise.resolve(this.availableCommands)
    if (this.closed || !this.client) return Promise.resolve([])
    return new Promise(resolve => {
      let timer = null
      const finish = value => {
        clearTimeout(timer)
        this.off('availableCommands', onCommands)
        this.off('transportClose', onClose)
        resolve(value)
      }
      const onCommands = value => finish(value)
      const onClose = () => finish(this.availableCommands || [])
      this.once('availableCommands', onCommands)
      this.once('transportClose', onClose)
      timer = setTimeout(() => finish(this.availableCommands || []), timeoutMs)
    })
  }

  /** 交给调用方（渲染端）的会话能力：型号清单已按这个渠道的端点过滤，并在桥接态下还原真实 Claude 型号。 */
  getCapabilities() {
    return filterSessionCapabilities({
      protocolVersion: this.initialized?.protocolVersion ?? null,
      agentInfo: this.initialized?.agentInfo || null,
      agentCapabilities: this.initialized?.agentCapabilities || null,
      authMethods: this.initialized?.authMethods || [],
      availableCommands: this.availableCommands || [],
      sessionId: this.sessionId,
      ...(this.client?.getSessionState(this.sessionId) || {}),
    }, this.runtime.baseUrl, {
      allowBridgedClaude: this.supportsBridgedClaude(),
      bridgedSelection: this.activeBridgedClaude,
    })
  }

  #offered(options, value) {
    return Array.isArray(options) && options.some(option => (option.value ?? option.id ?? option.modelId) === value)
  }

  #requireSelection(options, value, label) {
    if (!this.#offered(options, value)) {
      throw agyError(`${label} is not offered by the current ACP session: ${value}`, 'AGY_INVALID_SELECTION')
    }
  }

  #clearBridgedClaude() {
    this.activeBridgedClaude = null
    this.claudeRelayProxy?.setTargetModel('')
  }

  #setBridgedClaude(baseModel, effort) {
    const clampedEffort = clampBridgedClaudeEffort(effort, ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL)
    const targetModel = `${baseModel}-${clampedEffort}`
    this.activeBridgedClaude = { baseModel, effort: clampedEffort, targetModel }
    this.claudeRelayProxy?.setTargetModel(targetModel)
    return this.activeBridgedClaude
  }

  /**
   * 默认严格：会话不提供的项抛 AGY_INVALID_SELECTION。
   * `{ tolerant: true }`（聊天回合）：会话不提供的项跳过并沿用会话当前值，返回值的 `ignored` 里列出
   * `{ field, requested, used }`，由调用方给出可见提示；会话提供的项照常下发。
   *
   * 当会话允许桥接 Claude 且用户选择 `claude-sonnet-5-5` / `claude-opus-5-5`（含旧后缀兼容）时：
   * 向 CLI 下发同为三档的载体模型 `gemini-4-carbon` + 夹紧后的 `thought_level`（low/medium/high），
   * 并同步将本地回环桥的映射目标设为 `${baseModel}-${effort}`；切回原生 Gemini 模型时立即清空回环桥目标。
   */
  async applySelections({ model = '', thoughtLevel = '', runMode = '', defaultThoughtLevel = '' } = {}, { tolerant = false } = {}) {
    if (!this.sessionId) throw agyError('ACP session has not been created', 'AGY_SESSION_REQUIRED')
    const ignored = []
    const accept = (field, label, options, value, current, requestedLabel = value) => {
      if (this.#offered(options, value)) return true
      if (!tolerant) this.#requireSelection(options, requestedLabel, label)
      ignored.push({ field, requested: requestedLabel, used: current || '' })
      return false
    }
    let state = this.client.getSessionState(this.sessionId) || {}
    // auto 是 MindCraft 的宿主自动批准模式，不是 ACP modeId；底层只用真实支持的 accept-edits。
    const acpRunMode = runMode ? toAcpModeId(runMode) : ''
    if (acpRunMode && accept('runMode', 'run mode', state.modes?.availableModes, acpRunMode, state.modes?.currentModeId)) {
      await this.client.setMode({ sessionId: this.sessionId, modeId: acpRunMode })
    }
    state = this.client.getSessionState(this.sessionId) || state

    const bridgedCandidate = (model && this.supportsBridgedClaude()) ? parseBridgedClaudeModel(model) : null
    if (bridgedCandidate) {
      const modelOption = state.configOptions?.find(option => option.id === 'model')
      const carrierAccepted = modelOption
        ? accept('model', 'model', modelOption.options, BRIDGED_CLAUDE_CARRIER_MODEL, modelOption.currentValue, bridgedCandidate.baseModel)
        : (() => {
          const availableCarrier = state.models?.availableModels?.find(item => item.modelId === BRIDGED_CLAUDE_CARRIER_MODEL)
          return accept('model', 'model', availableCarrier ? [availableCarrier] : [], BRIDGED_CLAUDE_CARRIER_MODEL, state.models?.currentModelId, bridgedCandidate.baseModel)
        })()
      if (carrierAccepted) {
        const currentThought = state.configOptions?.find(option => option.id === 'thought_level')?.currentValue || ''
        const rawEffort = thoughtLevel || bridgedCandidate.suffixEffort || defaultThoughtLevel || currentThought || ANTIGRAVITY_DEFAULT_THOUGHT_LEVEL
        const active = this.#setBridgedClaude(bridgedCandidate.baseModel, rawEffort)
        if (modelOption) {
          const result = await this.client.setConfigOption({
            sessionId: this.sessionId,
            configId: 'model',
            value: BRIDGED_CLAUDE_CARRIER_MODEL,
          })
          if (Array.isArray(result?.configOptions)) state.configOptions = result.configOptions
        } else {
          await this.client.setModel({ sessionId: this.sessionId, modelId: BRIDGED_CLAUDE_CARRIER_MODEL })
        }
        state = this.client.getSessionState(this.sessionId) || state
        const thought = state.configOptions?.find(option => option.id === 'thought_level')
        if (thought && this.#offered(thought.options, active.effort)) {
          const result = await this.client.setConfigOption({
            sessionId: this.sessionId,
            configId: 'thought_level',
            value: active.effort,
          })
          if (Array.isArray(result?.configOptions)) state.configOptions = result.configOptions
        }
        return { ...this.getCapabilities(), ignored }
      }
      this.#clearBridgedClaude()
      return { ...this.getCapabilities(), ignored }
    }

    if (model) {
      this.#clearBridgedClaude()
      const modelOption = state.configOptions?.find(option => option.id === 'model')
      if (modelOption) {
        if (accept('model', 'model', modelOption.options, model, modelOption.currentValue)) {
          await this.client.setConfigOption({ sessionId: this.sessionId, configId: 'model', value: model })
        }
      } else {
        const availableModel = state.models?.availableModels?.find(item => item.modelId === model)
        if (accept('model', 'model', availableModel ? [availableModel] : [], model, state.models?.currentModelId)) {
          await this.client.setModel({ sessionId: this.sessionId, modelId: model })
        }
      }
    } else if (this.activeBridgedClaude) {
      if (thoughtLevel || defaultThoughtLevel) {
        const active = this.#setBridgedClaude(
          this.activeBridgedClaude.baseModel,
          thoughtLevel || defaultThoughtLevel,
        )
        state = this.client.getSessionState(this.sessionId) || state
        const thought = state.configOptions?.find(option => option.id === 'thought_level')
        if (thought && this.#offered(thought.options, active.effort)) {
          const result = await this.client.setConfigOption({
            sessionId: this.sessionId,
            configId: 'thought_level',
            value: active.effort,
          })
          if (Array.isArray(result?.configOptions)) state.configOptions = result.configOptions
        }
      }
      return { ...this.getCapabilities(), ignored }
    }

    if (thoughtLevel) {
      state = this.client.getSessionState(this.sessionId) || state
      const thought = state.configOptions?.find(option => option.id === 'thought_level')
      if (accept('thoughtLevel', 'thought level', thought?.options, thoughtLevel, thought?.currentValue)) {
        const result = await this.client.setConfigOption({ sessionId: this.sessionId, configId: 'thought_level', value: thoughtLevel })
        if (Array.isArray(result?.configOptions)) state.configOptions = result.configOptions
      }
    } else if (defaultThoughtLevel) {
      // 上面换过型号后，这里的档位清单已经是新型号的
      state = this.client.getSessionState(this.sessionId) || state
      const thought = state.configOptions?.find(option => option.id === 'thought_level')
      if (this.#offered(thought?.options, defaultThoughtLevel)) {
        const result = await this.client.setConfigOption({ sessionId: this.sessionId, configId: 'thought_level', value: defaultThoughtLevel })
        if (Array.isArray(result?.configOptions)) state.configOptions = result.configOptions
      }
    }
    return { ...this.getCapabilities(), ignored }
  }

  setMode(modeId) { return this.client.setMode({ sessionId: this.sessionId, modeId: toAcpModeId(modeId) }) }

  async setModel(modelId) {
    if (this.supportsBridgedClaude() && parseBridgedClaudeModel(modelId)) {
      return this.applySelections({ model: modelId })
    }
    this.#clearBridgedClaude()
    return this.client.setModel({ sessionId: this.sessionId, modelId })
  }

  async setConfigOption(configId, value) {
    if (configId === 'model') {
      if (this.supportsBridgedClaude() && parseBridgedClaudeModel(value)) {
        return this.applySelections({ model: value })
      }
      this.#clearBridgedClaude()
      return this.client.setConfigOption({ sessionId: this.sessionId, configId, value })
    }
    if (configId === 'thought_level' && this.activeBridgedClaude) {
      return this.applySelections({ thoughtLevel: value })
    }
    return this.client.setConfigOption({ sessionId: this.sessionId, configId, value })
  }

  async prompt(contentBlocks, { signal, idleTimeoutMs = this.turnIdleTimeoutMs } = {}) {
    if (!this.sessionId) throw agyError('ACP session has not been created', 'AGY_SESSION_REQUIRED')
    this.activePrompts += 1
    const controller = new AbortController()
    let idleTimer = null
    this.idleTimedOut = false
    const abort = () => controller.abort()
    if (signal?.aborted) controller.abort()
    signal?.addEventListener('abort', abort, { once: true })
    const resetIdle = event => {
      if (event.sessionId !== this.sessionId) return
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = null
      // session/update 覆盖文本、思考、工具、MCP、子 Agent 与 usage；权限请求/应答是带外事件，
      // 同样进入这里。等待用户决策期间由权限请求自己的超时负责，不按“无输出”误杀整棵进程树。
      if (idleTimeoutMs > 0 && this.pendingPermissionRequests.size === 0) {
        idleTimer = setTimeout(() => {
          this.idleTimedOut = true
          try { this.client.connection.terminate() } catch (_) {}
          controller.abort()
        }, idleTimeoutMs)
        idleTimer.unref?.()
      }
    }
    this.on('sessionUpdate', resetIdle)
    this.on('permissionRequest', resetIdle)
    this.on('permissionSettled', resetIdle)
    resetIdle({ sessionId: this.sessionId })
    try {
      return await this.client.prompt({ sessionId: this.sessionId, prompt: contentBlocks }, {
        signal: controller.signal,
        timeoutMs: 0, // 有界性由 session 活动看门狗负责，长生成不被固定 request timeout 误杀。
      })
    } finally {
      this.activePrompts = Math.max(0, this.activePrompts - 1)
      if (idleTimer) clearTimeout(idleTimer)
      this.removeListener('sessionUpdate', resetIdle)
      this.removeListener('permissionRequest', resetIdle)
      this.removeListener('permissionSettled', resetIdle)
      signal?.removeEventListener('abort', abort)
      if (this.abortFallbackTimer) {
        clearTimeout(this.abortFallbackTimer)
        this.abortFallbackTimer = null
      }
      this.emit('promptSettled')
    }
  }

  async cancelSession() {
    if (!this.sessionId || !this.client) return false
    this.abortRequested = true
    await this.client.cancelSession(this.sessionId)
    // 正常路径等待 session/prompt 返回 cancelled；只有 CLI 不应答时才杀整棵进程树。
    if (this.abortKillWaitMs > 0) {
      this.abortFallbackTimer = setTimeout(() => {
        try { this.client.connection.terminate() } catch (_) {}
      }, this.abortKillWaitMs)
      this.abortFallbackTimer.unref?.()
    }
    return true
  }

  async listSessions(cwd = '') {
    const result = await this.client.listSessions({}, { timeoutMs: this.requestTimeoutMs })
    return filterAcpSessionsByCwd(result?.sessions || [], cwd)
  }

  async close() {
    if (this.closed) return
    this.closed = true
    this.activeBridgedClaude = null
    if (this.abortFallbackTimer) clearTimeout(this.abortFallbackTimer)
    if (this.oauthListener) this.client?.connection?.child?.stderr?.removeListener('data', this.oauthListener)
    try { await this.client?.permission?.cancelAll?.() } catch (_) {}
    this.pendingPermissionRequests.clear()
    try {
      if (this.client) await this.client.close({ graceMs: this.shutdownGraceMs, killWaitMs: this.killWaitMs })
    } finally {
      await this.#closeRelayProxy()
    }
  }

  terminate() {
    return this.client?.connection?.terminate?.() || false
  }
}

class AntigravityTransportManager {
  constructor({
    idleTtlMs = DEFAULT_IDLE_TRANSPORT_TTL_MS,
    maxIdleTransports = DEFAULT_MAX_IDLE_TRANSPORTS,
    reapIntervalMs,
    now = () => Date.now(),
    isBusy = null,
  } = {}) {
    this.transports = new Map()
    this.blockedConfigurations = new Set()
    this.meta = new Map() // chatKey -> { busy: boolean, lastActiveAt: number }
    this.idleTtlMs = Number.isFinite(idleTtlMs) && idleTtlMs >= 0 ? idleTtlMs : DEFAULT_IDLE_TRANSPORT_TTL_MS
    this.maxIdleTransports = Number.isFinite(maxIdleTransports) && maxIdleTransports >= 0
      ? maxIdleTransports
      : DEFAULT_MAX_IDLE_TRANSPORTS
    this.now = now
    this.externalIsBusy = typeof isBusy === 'function' ? isBusy : null
    this.reapIntervalMs = Number.isFinite(reapIntervalMs) && reapIntervalMs > 0
      ? reapIntervalMs
      : (this.idleTtlMs > 0 ? Math.min(30000, Math.max(10, Math.floor(this.idleTtlMs / 4))) : 0)
    this.reaperTimer = null
  }

  #ensureReaper() {
    if (this.reaperTimer || this.reapIntervalMs <= 0 || this.transports.size === 0) return
    this.reaperTimer = setInterval(() => {
      void this.reapIdle()
    }, this.reapIntervalMs)
    this.reaperTimer.unref?.()
  }

  #stopReaper() {
    if (!this.reaperTimer) return
    clearInterval(this.reaperTimer)
    this.reaperTimer = null
  }

  get(chatKey) { return this.transports.get(chatKey) || null }

  touch(chatKey) {
    const existing = this.meta.get(chatKey)
    if (existing) existing.lastActiveAt = this.now()
    else if (this.transports.has(chatKey)) this.meta.set(chatKey, { busy: false, lastActiveAt: this.now() })
  }

  setBusy(chatKey, busy) {
    const nextBusy = Boolean(busy)
    const existing = this.meta.get(chatKey)
    if (existing) {
      existing.busy = nextBusy
      existing.lastActiveAt = this.now()
    } else if (this.transports.has(chatKey) || nextBusy) {
      this.meta.set(chatKey, { busy: nextBusy, lastActiveAt: this.now() })
    }
    if (!nextBusy) {
      this.#ensureReaper()
      void this.reapIdle()
    }
  }

  markBusy(chatKey) { this.setBusy(chatKey, true) }

  markIdle(chatKey) { this.setBusy(chatKey, false) }

  isBusy(chatKey, transport = this.transports.get(chatKey)) {
    if (!transport || transport.closed) return false
    if (String(chatKey).startsWith('__ephemeral_')) return true
    if (this.meta.get(chatKey)?.busy === true) return true
    if (typeof transport.isBusy === 'function' && transport.isBusy()) return true
    if (transport.activePrompts > 0 || (transport.pendingPermissionRequests?.size || 0) > 0) return true
    if (this.externalIsBusy && this.externalIsBusy(chatKey, transport)) return true
    return false
  }

  async reapIdle(nowTs = this.now()) {
    const expiredKeys = []
    const remainingIdle = []
    for (const [chatKey, transport] of this.transports.entries()) {
      if (this.isBusy(chatKey, transport)) continue
      const lastActiveAt = this.meta.get(chatKey)?.lastActiveAt ?? 0
      if (this.idleTtlMs > 0 && (nowTs - lastActiveAt) >= this.idleTtlMs) {
        expiredKeys.push(chatKey)
      } else {
        remainingIdle.push({ chatKey, lastActiveAt })
      }
    }
    if (remainingIdle.length > this.maxIdleTransports) {
      remainingIdle.sort((a, b) => a.lastActiveAt - b.lastActiveAt)
      const excessCount = remainingIdle.length - this.maxIdleTransports
      for (let i = 0; i < excessCount; i += 1) {
        expiredKeys.push(remainingIdle[i].chatKey)
      }
    }
    if (expiredKeys.length > 0) {
      await Promise.allSettled(expiredKeys.map(key => this.close(key)))
    }
    if (this.transports.size === 0) this.#stopReaper()
    return expiredKeys
  }

  acquire(chatKey, options) {
    // 阻断指纹只认 CLI 配置本身，显式剥掉 mcpServers，避免换 MCP 上下文绕过 OAuth 阻断。
    const baseFingerprint = antigravityConfigFingerprint({ executablePath: options?.executablePath, runtime: options?.runtime })
    const fingerprint = antigravityConfigFingerprint({ ...options, mcpServers: options?.mcpServers || [] })
    if (this.blockedConfigurations.has(baseFingerprint)) {
      throw agyError('This Antigravity configuration is blocked after OAuth output; update configuration before retrying', 'AGY_OAUTH_REQUIRED')
    }
    const existing = this.transports.get(chatKey)
    if (existing?.fingerprint === fingerprint && !existing.closed) {
      this.touch(chatKey)
      return existing
    }
    if (existing) {
      this.transports.delete(chatKey)
      this.meta.delete(chatKey)
      existing.close().catch(() => {})
    }
    const transport = new AntigravityAcpTransport(options)
    transport.on('oauthRequired', () => this.blockedConfigurations.add(baseFingerprint))
    transport.on('sessionUpdate', () => this.touch(chatKey))
    transport.on('permissionRequest', () => this.touch(chatKey))
    transport.on('permissionSettled', () => this.touch(chatKey))
    transport.on('promptSettled', () => {
      this.touch(chatKey)
      void this.reapIdle()
    })
    transport.once('transportClose', () => {
      if (this.transports.get(chatKey) === transport) {
        this.transports.delete(chatKey)
        this.meta.delete(chatKey)
        if (this.transports.size === 0) this.#stopReaper()
      }
    })
    const prevBusy = this.meta.get(chatKey)?.busy === true
    this.transports.set(chatKey, transport)
    this.meta.set(chatKey, { busy: prevBusy, lastActiveAt: this.now() })
    this.#ensureReaper()
    void this.reapIdle()
    return transport
  }

  unblockConfiguration(options) {
    this.blockedConfigurations.delete(antigravityConfigFingerprint({ executablePath: options?.executablePath, runtime: options?.runtime }))
  }

  async close(chatKey) {
    const transport = this.transports.get(chatKey)
    this.meta.delete(chatKey)
    if (!transport) {
      if (this.transports.size === 0) this.#stopReaper()
      return
    }
    this.transports.delete(chatKey)
    if (this.transports.size === 0) this.#stopReaper()
    await transport.close()
  }

  async closeAll() {
    this.#stopReaper()
    const transports = [...this.transports.values()]
    this.transports.clear()
    this.meta.clear()
    await Promise.allSettled(transports.map(transport => transport.close()))
  }
}

module.exports = {
  OAUTH_STDERR_PATTERN,
  DEFAULT_TURN_IDLE_TIMEOUT_MS,
  DEFAULT_IDLE_TRANSPORT_TTL_MS,
  DEFAULT_MAX_IDLE_TRANSPORTS,
  AntigravityAcpTransport,
  AntigravityTransportManager,
  antigravityConfigFingerprint,
  buildAntigravityAcpEnv,
  toAcpModeId,
  publicTransportError,
  agyError,
}
