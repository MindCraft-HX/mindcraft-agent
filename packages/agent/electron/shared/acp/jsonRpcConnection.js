'use strict';

const { EventEmitter } = require('node:events');
const { StringDecoder } = require('node:string_decoder');
const { spawn, execFile } = require('node:child_process');
const { JSON_RPC_ERROR_CODES } = require('./acpSchema');

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_STARTUP_TIMEOUT_MS = 10_000;
const DEFAULT_SHUTDOWN_GRACE_MS = 750;
const DEFAULT_KILL_WAIT_MS = 1_500;
const DEFAULT_STDERR_TAIL_CHARS = 4_000;
const DEFAULT_MAX_MESSAGE_BYTES = 32 * 1024 * 1024;

const PRIVATE_KEY_BLOCK = /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g;
const AUTH_HEADER = /\b((?:proxy-)?authorization["']?\s*[:=]\s*["']?)(?:bearer|basic|token|apikey|mac|hmac)?\s*[A-Za-z0-9._~+/=-]{8,}/gi;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const BEARER_TOKEN = /\b(bearer)\s+[A-Za-z0-9._~+/=-]{12,}/gi;
const NAMED_SECRET = /\b([a-z0-9_-]*(?:api[_-]?key|token|secret|password|passwd|credentials?|private[_-]?key)["']?\s*[:=]\s*["']?)([^\s"',;&\\]{6,})/gi;
const URL_SECRET = /([?&](?:key|api[_-]?key|apikey|access[_-]?token|token|sig|signature|secret)=)([^&\s#]{6,})/gi;
const PREFIXED_KEY = /\bsk-[A-Za-z0-9_-]{10,}/g;
const MASK = '***';

function positiveMillis(value, fallback) {
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function tailOfText(text, maxChars = DEFAULT_STDERR_TAIL_CHARS) {
  const value = String(text || '');
  if (maxChars <= 0 || value.length <= maxChars) return value;
  return `…${value.slice(-maxChars)}`;
}

/** 错误文本只保留打码后的值；进程参数与环境本身从不进入错误消息。 */
function maskCredentialText(text, secrets = []) {
  let output = String(text ?? '');
  if (!output) return output;
  for (const secret of Array.isArray(secrets) ? secrets : [secrets]) {
    const value = String(secret || '');
    if (value) output = output.split(value).join(MASK);
  }
  if (/PRIVATE KEY-----/.test(output)) output = output.replace(PRIVATE_KEY_BLOCK, MASK);
  if (/authorization/i.test(output)) output = output.replace(AUTH_HEADER, `$1${MASK}`);
  output = output.replace(JWT, MASK);
  output = output.replace(BEARER_TOKEN, `$1 ${MASK}`);
  output = output.replace(NAMED_SECRET, `$1${MASK}`);
  output = output.replace(URL_SECRET, `$1${MASK}`);
  output = output.replace(PREFIXED_KEY, `sk-${MASK}`);
  return output;
}

function abortError() {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  error.code = 'ACP_ABORTED';
  return error;
}

class JsonRpcError extends Error {
  constructor({ code, message, data, method, id }, { mask = value => value } = {}) {
    super(mask(message || 'JSON-RPC request failed'));
    this.name = 'JsonRpcError';
    this.code = code;
    this.data = data;
    this.method = method;
    this.id = id;
  }
}

class AcpTransportError extends Error {
  constructor(message, { code = 'ACP_TRANSPORT_ERROR', cause, stderrTail = '', exitCode, signal } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'AcpTransportError';
    this.code = code;
    this.stderrTail = stderrTail;
    if (exitCode !== undefined) this.exitCode = exitCode;
    if (signal !== undefined) this.signal = signal;
  }
}

class AcpRequestTimeoutError extends AcpTransportError {
  constructor(method, timeoutMs) {
    super(`ACP request "${method}" timed out after ${timeoutMs}ms`, { code: 'ACP_REQUEST_TIMEOUT' });
    this.name = 'AcpRequestTimeoutError';
    this.method = method;
    this.timeoutMs = timeoutMs;
  }
}

class AcpConnectionClosedError extends AcpTransportError {
  constructor(message, options = {}) {
    super(message, { ...options, code: 'ACP_CONNECTION_CLOSED' });
    this.name = 'AcpConnectionClosedError';
  }
}

/** UTF-8 安全的 ndjson 分帧：半行、粘包与 CRLF 都在同一处处理。 */
class NdjsonSplitter {
  constructor({ maxMessageBytes = DEFAULT_MAX_MESSAGE_BYTES } = {}) {
    this.decoder = new StringDecoder('utf8');
    this.buffer = '';
    this.maxMessageBytes = maxMessageBytes;
  }

  push(chunk) {
    this.buffer += this.decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return this.#drain(false);
  }

  end() {
    this.buffer += this.decoder.end();
    return this.#drain(true);
  }

  #drain(includeRemainder) {
    const lines = [];
    let newline;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newline + 1);
      this.#checkSize(line);
      if (line.trim()) lines.push(line);
    }
    if (includeRemainder && this.buffer) {
      const line = this.buffer.replace(/\r$/, '');
      this.buffer = '';
      this.#checkSize(line);
      if (line.trim()) lines.push(line);
    }
    this.#checkSize(this.buffer);
    return lines;
  }

  #checkSize(line) {
    if (Buffer.byteLength(line, 'utf8') > this.maxMessageBytes) {
      const error = new AcpTransportError(`ACP ndjson message exceeds ${this.maxMessageBytes} bytes`, {
        code: 'ACP_MESSAGE_TOO_LARGE',
      });
      throw error;
    }
  }
}

function isWindowsCommandShim(executablePath, platform = process.platform) {
  return platform === 'win32' && /\.(cmd|bat)$/i.test(String(executablePath || ''));
}

function terminateProcessTree(child, {
  platform = process.platform,
  execFileImpl = execFile,
  signal = 'SIGTERM',
} = {}) {
  if (!child || child.exitCode !== null || (child.killed && signal !== 'SIGKILL')) return false;
  if (platform === 'win32' && Number.isInteger(child.pid)) {
    execFileImpl('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => {});
    return true;
  }
  try { return child.kill(signal); } catch (_) { return false; }
}

function settleWithin(promise, milliseconds) {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve({ timedOut: true }), milliseconds);
    if (timer.unref) timer.unref();
    Promise.resolve(promise).then(
      value => { clearTimeout(timer); resolve({ timedOut: false, value }); },
      () => { clearTimeout(timer); resolve({ timedOut: false }); },
    );
  });
}

function requestKey(id) {
  return `${typeof id}:${JSON.stringify(id)}`;
}

/**
 * 一个长驻 ACP stdio 进程上的并发 JSON-RPC 连接。
 * 请求、通知与 agent→client 请求互不串行等待；只有单次 stdin write 自身有背压。
 */
class JsonRpcConnection extends EventEmitter {
  constructor({
    command,
    args = [],
    cwd,
    env = process.env,
    secrets = [],
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    startupTimeoutMs = DEFAULT_STARTUP_TIMEOUT_MS,
    shutdownGraceMs = DEFAULT_SHUTDOWN_GRACE_MS,
    killWaitMs = DEFAULT_KILL_WAIT_MS,
    stderrTailChars = DEFAULT_STDERR_TAIL_CHARS,
    maxMessageBytes = DEFAULT_MAX_MESSAGE_BYTES,
    spawnImpl = spawn,
    execFileImpl = execFile,
    platform = process.platform,
  } = {}) {
    super();
    if (!command) throw new TypeError('ACP command is required');
    this.command = command;
    this.args = [...args];
    this.cwd = cwd;
    this.secrets = [...secrets];
    this.requestTimeoutMs = positiveMillis(requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
    this.startupTimeoutMs = positiveMillis(startupTimeoutMs, DEFAULT_STARTUP_TIMEOUT_MS);
    this.shutdownGraceMs = positiveMillis(shutdownGraceMs, DEFAULT_SHUTDOWN_GRACE_MS);
    this.killWaitMs = positiveMillis(killWaitMs, DEFAULT_KILL_WAIT_MS);
    this.stderrTailChars = stderrTailChars;
    this.platform = platform;
    this.execFileImpl = execFileImpl;
    this.pending = new Map();
    this.requestHandlers = new Map();
    this.notificationHandlers = new Map();
    this.nextId = 1;
    this.stderr = '';
    this.startupTimer = null;
    this.forceCloseTimer = null;
    this.sawStdout = false;
    this.closing = false;
    this.closed = false;
    this.closePromise = null;
    this.exitInfo = null;
    this.splitter = new NdjsonSplitter({ maxMessageBytes });
    // EventEmitter 的 error 事件没有监听者时会抛出；传输错误必须只表现为连接终止。
    this.on('error', () => {});
    this.exitPromise = new Promise(resolve => { this.resolveExit = resolve; });

    const shim = isWindowsCommandShim(command, platform);
    const executable = shim ? 'cmd.exe' : command;
    const executableArgs = shim ? ['/c', command, ...this.args] : this.args;
    this.child = spawnImpl(executable, executableArgs, {
      cwd,
      env: { ...env },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (!this.child?.stdin || !this.child?.stdout || !this.child?.stderr) {
      throw new AcpTransportError('ACP child process must expose stdin, stdout and stderr', {
        code: 'ACP_INVALID_PROCESS',
      });
    }
    this.child.stdout.on('data', chunk => this.#onStdout(chunk));
    this.child.stdout.on('end', () => this.#onStdoutEnd());
    this.child.stderr.on('data', chunk => this.#onStderr(chunk));
    this.child.stdin.on('error', error => this.#onStdinError(error));
    this.child.on('error', error => this.#onProcessError(error));
    this.child.once('exit', (code, signal) => this.#onExit({ code, signal }));
    if (this.startupTimeoutMs > 0) {
      this.startupTimer = setTimeout(() => {
        this.#fail(new AcpTransportError(`ACP process produced no stdout within ${this.startupTimeoutMs}ms after startup`, {
          code: 'ACP_STARTUP_TIMEOUT',
          stderrTail: this.getStderrTail(),
        }), true);
      }, this.startupTimeoutMs);
      if (this.startupTimer.unref) this.startupTimer.unref();
    }
  }

  mask(text) {
    return maskCredentialText(text, this.secrets);
  }

  getStderrTail() {
    return tailOfText(this.mask(this.stderr), this.stderrTailChars);
  }

  onRequest(method, handler) {
    if (typeof handler !== 'function') throw new TypeError('JSON-RPC request handler must be a function');
    this.requestHandlers.set(method, handler);
    return () => {
      if (this.requestHandlers.get(method) === handler) this.requestHandlers.delete(method);
    };
  }

  onNotification(method, handler) {
    if (typeof handler !== 'function') throw new TypeError('JSON-RPC notification handler must be a function');
    let handlers = this.notificationHandlers.get(method);
    if (!handlers) {
      handlers = new Set();
      this.notificationHandlers.set(method, handlers);
    }
    handlers.add(handler);
    return () => {
      handlers.delete(handler);
      if (!handlers.size) this.notificationHandlers.delete(method);
    };
  }

  request(method, params = {}, { timeoutMs = this.requestTimeoutMs, signal } = {}) {
    if (signal?.aborted) return Promise.reject(abortError());
    if (this.closed || this.closing) {
      return Promise.reject(new AcpConnectionClosedError('ACP connection is closing or already closed', {
        stderrTail: this.getStderrTail(),
      }));
    }
    const id = this.nextId++;
    const key = requestKey(id);
    let timer;
    let abortListener;
    const promise = new Promise((resolve, reject) => {
      this.pending.set(key, { id, method, resolve, reject });
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          const pending = this.pending.get(key);
          if (!pending) return;
          this.pending.delete(key);
          reject(new AcpRequestTimeoutError(method, timeoutMs));
        }, timeoutMs);
        if (timer.unref) timer.unref();
      }
      if (signal) {
        abortListener = () => {
          if (!this.pending.delete(key)) return;
          reject(abortError());
        };
        signal.addEventListener('abort', abortListener, { once: true });
      }
    });
    // 超时和 abort 的清理挂在同一个 Promise 上，响应到达时统一移除监听器。
    const tracked = promise.finally(() => {
      if (timer) clearTimeout(timer);
      if (timer) timer.unref?.();
      if (signal && abortListener) signal.removeEventListener('abort', abortListener);
      this.pending.delete(key);
    });
    this.#write({ jsonrpc: '2.0', id, method, params }).catch(error => {
      const pending = this.pending.get(key);
      if (!pending) return;
      this.pending.delete(key);
      pending.reject(error);
    });
    return tracked;
  }

  notify(method, params = {}) {
    return this.#write({ jsonrpc: '2.0', method, params });
  }

  respond(id, result) {
    return this.#write({ jsonrpc: '2.0', id, result: result === undefined ? null : result }, true);
  }

  respondError(id, code, message, data) {
    const error = { code, message: this.mask(message) };
    if (data !== undefined) error.data = data;
    return this.#write({ jsonrpc: '2.0', id, error }, true);
  }

  terminate(signal = 'SIGTERM') {
    return terminateProcessTree(this.child, {
      platform: this.platform,
      execFileImpl: this.execFileImpl,
      signal,
    });
  }

  close({ graceMs = this.shutdownGraceMs, killWaitMs = this.killWaitMs } = {}) {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.#clearStartupWatchdog();
    this.#rejectAll(new AcpConnectionClosedError('ACP connection closed by client', {
      stderrTail: this.getStderrTail(),
    }));
    this.closePromise = (async () => {
      if (this.closed) return this.exitInfo;
      try { this.child.stdin.end(); } catch (_) {}
      let settled = await settleWithin(this.exitPromise, graceMs);
      if (settled.timedOut && !this.closed) {
        this.terminate('SIGTERM');
        this.#armForcedClose(killWaitMs);
        settled = await settleWithin(this.exitPromise, killWaitMs);
      }
      if (!this.closed) this.#finalize({ code: null, signal: null, forced: true });
      return this.exitInfo;
    })();
    return this.closePromise;
  }

  #write(message, allowClosing = false) {
    if (this.closed || (this.closing && !allowClosing)) {
      return Promise.reject(new AcpConnectionClosedError('ACP connection is not writable', {
        stderrTail: this.getStderrTail(),
      }));
    }
    let payload;
    try { payload = `${JSON.stringify(message)}\n`; } catch (error) {
      return Promise.reject(new AcpTransportError(`ACP message is not JSON serializable: ${this.mask(error.message)}`, {
        code: 'ACP_SERIALIZATION_ERROR',
        cause: error,
      }));
    }
    return new Promise((resolve, reject) => {
      try {
        this.child.stdin.write(payload, 'utf8', error => error ? reject(error) : resolve());
      } catch (error) { reject(error); }
    }).catch(error => {
      const wrapped = error instanceof AcpTransportError ? error : new AcpConnectionClosedError(
        `ACP stdin write failed: ${this.mask(error.message)}`,
        { cause: error, stderrTail: this.getStderrTail() },
      );
      if (!(error instanceof AcpTransportError)) this.#fail(wrapped, true);
      throw wrapped;
    });
  }

  #onStdout(chunk) {
    if (this.closed) return;
    if (!this.sawStdout) {
      this.sawStdout = true;
      this.#clearStartupWatchdog();
    }
    let lines;
    try { lines = this.splitter.push(chunk); } catch (error) {
      this.#fail(error, true);
      return;
    }
    for (const line of lines) this.#onLine(line);
  }

  #onStdoutEnd() {
    if (this.closed) return;
    try {
      for (const line of this.splitter.end()) this.#onLine(line);
    } catch (error) { this.#fail(error, true); }
  }

  #onLine(line) {
    let message;
    try { message = JSON.parse(line); } catch (error) {
      this.#fail(new AcpTransportError(`ACP process emitted invalid JSON: ${this.mask(line.slice(0, 240))}`, {
        code: 'ACP_INVALID_STDOUT',
        cause: error,
      }), true);
      return;
    }
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      this.#fail(new AcpTransportError('ACP JSON-RPC message must be an object', { code: 'ACP_INVALID_MESSAGE' }), true);
      return;
    }
    if (typeof message.method === 'string') {
      if (Object.prototype.hasOwnProperty.call(message, 'id')) this.#onAgentRequest(message);
      else this.#onNotification(message);
      return;
    }
    if (Object.prototype.hasOwnProperty.call(message, 'id')) this.#onResponse(message);
  }

  #onResponse(message) {
    const pending = this.pending.get(requestKey(message.id));
    if (!pending) {
      this.emit('unknownResponse', message);
      return;
    }
    this.pending.delete(requestKey(message.id));
    if (message.error) {
      pending.reject(new JsonRpcError({
        ...message.error,
        method: pending.method,
        id: pending.id,
      }, { mask: text => this.mask(text) }));
    } else {
      pending.resolve(message.result);
    }
  }

  #onNotification(message) {
    this.emit('notification', message);
    const handlers = this.notificationHandlers.get(message.method);
    if (!handlers) return;
    for (const handler of [...handlers]) {
      try { handler(message.params, { method: message.method, message, connection: this }); } catch (error) {
        this.emit('listenerError', { error, message });
      }
    }
  }

  #onAgentRequest(message) {
    const handler = this.requestHandlers.get(message.method);
    Promise.resolve().then(() => {
      if (!handler) {
        const error = new JsonRpcError({
          code: JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
          message: `Method not found: ${message.method}`,
        });
        throw error;
      }
      return handler(message.params, {
        id: message.id,
        method: message.method,
        message,
        connection: this,
      });
    }).then(
      result => this.respond(message.id, result),
      error => {
        const code = Number.isInteger(error?.code) ? error.code : JSON_RPC_ERROR_CODES.INTERNAL_ERROR;
        const text = Number.isInteger(error?.code)
          ? error.message
          : `Internal error: ${error?.message || String(error)}`;
        return this.respondError(message.id, code, text, error?.data);
      },
    ).catch(error => this.#fail(error, true));
  }

  #onStderr(chunk) {
    this.stderr += Buffer.from(chunk).toString('utf8');
    // 原始值也只保留有限窗口，避免长驻进程的调试输出无限增长。
    if (this.stderr.length > this.stderrTailChars * 2) this.stderr = this.stderr.slice(-this.stderrTailChars * 2);
  }

  #onStdinError(error) {
    if (this.closed) return;
    this.#fail(new AcpConnectionClosedError(`ACP stdin failed: ${this.mask(error.message)}`, {
      code: 'ACP_STDIN_ERROR',
      cause: error,
      stderrTail: this.getStderrTail(),
    }), true);
  }

  #onProcessError(error) {
    if (this.closed) return;
    const wrapped = new AcpTransportError(`ACP process failed: ${this.mask(error.message)}; executable: ${this.command}${this.cwd ? `; cwd: ${this.cwd}` : ''}`, {
      code: 'ACP_PROCESS_ERROR',
      cause: error,
      stderrTail: this.getStderrTail(),
    });
    this.emit('error', wrapped);
    this.#rejectAll(wrapped);
    this.#finalize({ code: null, signal: null, processError: wrapped });
  }

  #onExit(info) {
    if (this.closed) return;
    this.exitInfo = { ...info, forced: Boolean(info.forced) };
    if (!this.closing) {
      const detail = info.signal ? `signal ${info.signal}` : `code ${info.code ?? 1}`;
      const stderrTail = this.getStderrTail();
      this.#rejectAll(new AcpConnectionClosedError(`ACP process exited with ${detail}${stderrTail ? `: ${stderrTail}` : ''}`, {
        stderrTail,
        exitCode: info.code,
        signal: info.signal,
      }));
    }
    this.emit('exit', this.exitInfo);
    this.#finalize(this.exitInfo);
  }

  #fail(error, kill) {
    if (this.closed) return;
    this.closing = true;
    this.#clearStartupWatchdog();
    this.emit('error', error);
    this.#rejectAll(error);
    if (kill) {
      this.terminate('SIGTERM');
      this.#armForcedClose(this.killWaitMs);
    } else {
      this.#finalize({ code: null, signal: null, error });
    }
  }

  #rejectAll(error) {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  #armForcedClose(milliseconds) {
    if (this.forceCloseTimer || this.closed) return;
    this.forceCloseTimer = setTimeout(() => {
      if (!this.closed) this.#finalize({ code: null, signal: null, forced: true });
    }, milliseconds);
    if (this.forceCloseTimer.unref) this.forceCloseTimer.unref();
  }

  #clearStartupWatchdog() {
    if (this.startupTimer) clearTimeout(this.startupTimer);
    this.startupTimer = null;
  }

  #finalize(info) {
    if (this.closed) return;
    if (info.forced) {
      // taskkill/SIGTERM 未带来 exit 时也不能留下句柄拖住 Electron 主进程。
      this.terminate('SIGKILL');
      try { this.child.stdin.destroy(); } catch (_) {}
      try { this.child.stdout.destroy(); } catch (_) {}
      try { this.child.stderr.destroy(); } catch (_) {}
      try { this.child.unref(); } catch (_) {}
    }
    this.closed = true;
    this.closing = true;
    this.exitInfo = { ...info };
    this.#clearStartupWatchdog();
    if (this.forceCloseTimer) clearTimeout(this.forceCloseTimer);
    this.forceCloseTimer = null;
    this.resolveExit(this.exitInfo);
    this.emit('close', this.exitInfo);
  }
}

module.exports = {
  JsonRpcConnection,
  JsonRpcError,
  AcpTransportError,
  AcpRequestTimeoutError,
  AcpConnectionClosedError,
  NdjsonSplitter,
  maskCredentialText,
  tailOfText,
  isWindowsCommandShim,
  terminateProcessTree,
};
