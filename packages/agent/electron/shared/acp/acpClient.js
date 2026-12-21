'use strict';

const { EventEmitter } = require('node:events');
const { JsonRpcConnection } = require('./jsonRpcConnection');
const { AcpPermissionHandler, PERMISSION_POLICIES } = require('./acpPermission');
const { ACP_METHODS, ACP_PROTOCOL_VERSION } = require('./acpSchema');

function requiredString(value, name) {
  if (typeof value !== 'string' || !value) throw new TypeError(`${name} is required`);
  return value;
}

function nextTurn() {
  return new Promise(resolve => setImmediate(resolve));
}

/** Provider 无关的 ACP 会话门面；原始协议对象不被裁剪，未知扩展字段随响应透传。 */
class AcpClient extends EventEmitter {
  constructor(options = {}) {
    super();
    const {
      connection,
      permissionHandler,
      permissionPolicy = PERMISSION_POLICIES.DENY,
      onPermissionRequest,
      ...connectionOptions
    } = options;
    this.connection = connection || new JsonRpcConnection(connectionOptions);
    this.permission = permissionHandler || new AcpPermissionHandler({
      policy: permissionPolicy,
      onRequest: onPermissionRequest,
    });
    this.protocolVersion = null;
    this.agentInfo = null;
    this.agentCapabilities = null;
    this.authMethods = [];
    this.sessions = new Map();
    this.sessionListeners = new Map();
    this.loadingSessions = new Map();
    this.disposers = [
      this.connection.onNotification(ACP_METHODS.SESSION_UPDATE, params => this.#onSessionUpdate(params)),
      this.connection.onRequest(ACP_METHODS.SESSION_REQUEST_PERMISSION,
        (params, context) => this.permission.handle(params, context)),
    ];
    this.connection.on('close', () => this.permission.cancelAll());
  }

  async initialize(params = {}) {
    const { clientCapabilities = {}, clientInfo = {}, ...extensions } = params;
    const result = await this.connection.request(ACP_METHODS.INITIALIZE, {
      protocolVersion: ACP_PROTOCOL_VERSION,
      ...extensions,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        ...clientCapabilities,
      },
      clientInfo: { name: 'mindcraft-acp-client', version: '1', ...clientInfo },
    });
    this.protocolVersion = result?.protocolVersion ?? null;
    this.agentInfo = result?.agentInfo || null;
    this.agentCapabilities = result?.agentCapabilities || null;
    this.authMethods = result?.authMethods || [];
    return result;
  }

  authenticate(methodOrParams) {
    const params = typeof methodOrParams === 'string' ? { methodId: methodOrParams } : { ...(methodOrParams || {}) };
    requiredString(params.methodId, 'methodId');
    return this.connection.request(ACP_METHODS.AUTHENTICATE, params);
  }

  async newSession(params = {}) {
    requiredString(params.cwd, 'cwd');
    const result = await this.connection.request(ACP_METHODS.SESSION_NEW, {
      mcpServers: [],
      ...params,
    });
    this.#rememberSession(result);
    return result;
  }

  async loadSession(params = {}, requestOptions = {}) {
    requiredString(params.sessionId, 'sessionId');
    requiredString(params.cwd, 'cwd');
    const sessionId = params.sessionId;
    this.loadingSessions.set(sessionId, (this.loadingSessions.get(sessionId) || 0) + 1);
    try {
      const result = await this.connection.request(ACP_METHODS.SESSION_LOAD, {
        mcpServers: [],
        ...params,
      }, requestOptions);
      this.#rememberSession(result);
      return result;
    } finally {
      const count = (this.loadingSessions.get(sessionId) || 1) - 1;
      if (count > 0) this.loadingSessions.set(sessionId, count);
      else this.loadingSessions.delete(sessionId);
    }
  }

  listSessions(params = {}, requestOptions = {}) {
    return this.connection.request(ACP_METHODS.SESSION_LIST, params, requestOptions);
  }

  prompt(params = {}, requestOptions = {}) {
    requiredString(params.sessionId, 'sessionId');
    if (!Array.isArray(params.prompt)) throw new TypeError('prompt content blocks are required');
    return this.connection.request(ACP_METHODS.SESSION_PROMPT, params, requestOptions);
  }

  async cancelSession(sessionId, params = {}) {
    requiredString(sessionId, 'sessionId');
    // 先让连接层发出所有 cancelled 权限应答，再发 cancel 通知；stdin 写顺序即协议顺序。
    this.permission.cancelSession(sessionId);
    await nextTurn();
    await this.connection.notify(ACP_METHODS.SESSION_CANCEL, { sessionId, ...params });
  }

  async setMode(params = {}, requestOptions = {}) {
    requiredString(params.sessionId, 'sessionId');
    requiredString(params.modeId, 'modeId');
    const result = await this.connection.request(ACP_METHODS.SESSION_SET_MODE, params, requestOptions);
    // CLI 往往在 set_mode 响应之后才补发 current_mode_update/config_option_update；
    // 立刻同步本地会话态，避免调用方在响应后读取 capabilities 时拿到旧模式并把 UI 改回默认。
    const state = this.sessions.get(params.sessionId);
    if (state) {
      if (state.modes) state.modes = { ...state.modes, currentModeId: params.modeId };
      if (Array.isArray(state.configOptions)) {
        state.configOptions = state.configOptions.map(option => (
          option?.id === 'mode' ? { ...option, currentValue: params.modeId } : option
        ));
      }
    }
    return result;
  }

  setModel(params = {}, requestOptions = {}) {
    requiredString(params.sessionId, 'sessionId');
    requiredString(params.modelId, 'modelId');
    return this.connection.request(ACP_METHODS.SESSION_SET_MODEL, params, requestOptions);
  }

  async setConfigOption(params = {}, requestOptions = {}) {
    requiredString(params.sessionId, 'sessionId');
    requiredString(params.configId, 'configId');
    if (!Object.prototype.hasOwnProperty.call(params, 'value')) throw new TypeError('value is required');
    const result = await this.connection.request(ACP_METHODS.SESSION_SET_CONFIG_OPTION, params, requestOptions);
    const state = this.sessions.get(params.sessionId);
    if (state && Array.isArray(result?.configOptions)) {
      state.configOptions = result.configOptions;
      const mode = result.configOptions.find(option => option?.id === 'mode');
      if (mode?.currentValue && state.modes) state.modes = { ...state.modes, currentModeId: mode.currentValue };
    }
    return result;
  }

  request(method, params = {}, options = {}) {
    return this.connection.request(method, params, options);
  }

  notify(method, params = {}) {
    return this.connection.notify(method, params);
  }

  onSessionUpdate(sessionId, listener) {
    requiredString(sessionId, 'sessionId');
    if (typeof listener !== 'function') throw new TypeError('listener is required');
    let listeners = this.sessionListeners.get(sessionId);
    if (!listeners) {
      listeners = new Set();
      this.sessionListeners.set(sessionId, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.sessionListeners.delete(sessionId);
    };
  }

  getSessionState(sessionId) {
    return this.sessions.get(sessionId) || null;
  }

  getStderrTail() {
    return this.connection.getStderrTail();
  }

  async close(options) {
    this.permission.cancelAll();
    await nextTurn();
    const result = await this.connection.close(options);
    for (const dispose of this.disposers.splice(0)) dispose();
    this.sessionListeners.clear();
    return result;
  }

  #rememberSession(result) {
    if (!result?.sessionId) return;
    const previous = this.sessions.get(result.sessionId) || {};
    this.sessions.set(result.sessionId, {
      ...previous,
      sessionId: result.sessionId,
      models: result.models || previous.models || null,
      modes: result.modes || previous.modes || null,
      configOptions: result.configOptions || previous.configOptions || null,
    });
  }

  #onSessionUpdate(params = {}) {
    const sessionId = params.sessionId;
    if (!sessionId) return;
    const replay = (this.loadingSessions.get(sessionId) || 0) > 0;
    const event = {
      sessionId,
      update: params.update,
      params,
      replay,
      phase: replay ? 'replay' : 'live',
    };
    const state = this.sessions.get(sessionId);
    if (state && params.update?.sessionUpdate === 'config_option_update') {
      state.configOptions = params.update.configOptions;
      const mode = Array.isArray(state.configOptions) ? state.configOptions.find(option => option?.id === 'mode') : null;
      if (mode?.currentValue && state.modes) state.modes = { ...state.modes, currentModeId: mode.currentValue };
    } else if (state && params.update?.sessionUpdate === 'current_mode_update' && state.modes) {
      state.modes = { ...state.modes, currentModeId: params.update.currentModeId };
      if (Array.isArray(state.configOptions)) {
        state.configOptions = state.configOptions.map(option => (
          option?.id === 'mode' ? { ...option, currentValue: params.update.currentModeId } : option
        ));
      }
    } else if (state && params.update?.sessionUpdate === 'session_info_update') {
      state.title = params.update.title;
    }
    this.emit('sessionUpdate', event);
    const listeners = this.sessionListeners.get(sessionId);
    if (listeners) for (const listener of [...listeners]) listener(event);
  }
}

module.exports = { AcpClient };
