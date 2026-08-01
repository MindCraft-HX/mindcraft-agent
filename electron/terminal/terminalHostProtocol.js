'use strict'

/**
 * broker <-> terminalHost versioned message protocol（设计 6.2/6.3）。
 *
 * 双方都是独立进程，消息是唯一的信任边界：
 * - 每条消息携带 version + hostEpoch；version 不符即拒绝，epoch 不符由
 *   接收方丢弃（broker 丢弃旧 hostEpoch 事件，host 拒绝旧 epoch 命令）。
 * - 所有字段做 schema/类型/大小校验；本模块是唯一校验入口，broker 与
 *   host 不得各自手写校验。
 * - 纯逻辑：不 import electron/node-pty，可用 node:test 直接测。
 */

const PROTOCOL_VERSION = 1

const LIMITS = Object.freeze({
  MAX_WRITE_CHARS: 64 * 1024, // 单次 write 上限
  MAX_DATA_CHARS: 256 * 1024, // 单条输出消息上限
  MIN_COLS: 2,
  MAX_COLS: 500,
  MIN_ROWS: 1,
  MAX_ROWS: 200,
  MAX_PENDING_BYTES: 256 * 1024, // host 首屏 pendingOutput 严格字节上限
  MAX_TERMINALS_PER_WINDOW: 8,
  MAX_TERMINALS_GLOBAL: 16,
  TOKEN_TTL_MS: 30 * 1000, // cwdToken 一次性 + 短时
  MAX_PENDING_GRANTS: 32,
  MAX_TERMINAL_ID_CHARS: 64,
  MAX_TITLE_CHARS: 128,
  MAX_REQUEST_ID_CHARS: 128,
  MAX_LABEL_CHARS: 128,
  MAX_SHELL_CHARS: 260,
  MAX_CWD_CHARS: 1024,
  MAX_WORKSPACE_KEY_CHARS: 512,
  MAX_MESSAGE_CHARS: 512,
  MAX_SHELL_CANDIDATES: 4,
})

const HOST_COMMAND_TYPES = Object.freeze(['create', 'attach', 'write', 'resize', 'kill', 'shutdown'])
const HOST_EVENT_TYPES = Object.freeze(['spawned', 'data', 'exit', 'error', 'shutdownAck'])

class TerminalProtocolError extends Error {
  constructor(code, message) {
    super(message || code)
    this.name = 'TerminalProtocolError'
    this.code = code
  }
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function boundedString(value, max, field) {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || value.includes('\0')) {
    throw new TerminalProtocolError('schema', `invalid ${field}`)
  }
  return value
}

/**
 * 终端数据字段（write 输入 / data 输出）：只卡类型与长度，不卡字符内容。
 * 终端输出可能合法携带 NUL（二进制输出、某些 TUI），若用 boundedString
 * 拒绝 NUL 会把整块数据（最大 256KB）一并丢弃（A1-6）。空串仍拒绝。
 */
function dataString(value, max, field) {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) {
    throw new TerminalProtocolError('schema', `invalid ${field}`)
  }
  return value
}

function optionalString(value, max, field) {
  if (value === undefined || value === null || value === '') return ''
  return boundedString(value, max, field)
}

function uintInRange(value, min, max, field) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new TerminalProtocolError('schema', `invalid ${field}`)
  }
  return value
}

function checkEnvelope(msg, types, direction) {
  if (!isPlainObject(msg)) throw new TerminalProtocolError('schema', `${direction} message must be an object`)
  if (msg.version !== PROTOCOL_VERSION) throw new TerminalProtocolError('version', `unsupported version ${msg.version}`)
  if (!types.includes(msg.type)) throw new TerminalProtocolError('schema', `unknown ${direction} type ${msg.type}`)
  if (msg.type !== 'shutdownAck') {
    uintInRange(msg.hostEpoch, 1, Number.MAX_SAFE_INTEGER, 'hostEpoch')
  }
  return msg
}

function checkColsRows(msg) {
  uintInRange(msg.cols, LIMITS.MIN_COLS, LIMITS.MAX_COLS, 'cols')
  uintInRange(msg.rows, LIMITS.MIN_ROWS, LIMITS.MAX_ROWS, 'rows')
  return true
}

function checkShellCandidates(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > LIMITS.MAX_SHELL_CANDIDATES) {
    throw new TerminalProtocolError('schema', 'invalid shellCandidates')
  }
  return value.map(candidate => {
    if (!isPlainObject(candidate)) throw new TerminalProtocolError('schema', 'invalid shell candidate')
    return {
      shell: boundedString(candidate.shell, LIMITS.MAX_SHELL_CHARS, 'shell'),
      label: boundedString(candidate.label, LIMITS.MAX_LABEL_CHARS, 'label'),
      args: Array.isArray(candidate.args)
        ? candidate.args.slice(0, 8).map(arg => boundedString(arg, LIMITS.MAX_SHELL_CHARS, 'args'))
        : [],
    }
  })
}

/** broker -> host 命令校验；返回规范化副本，不保留多余字段。 */
function validateHostCommand(msg) {
  checkEnvelope(msg, HOST_COMMAND_TYPES, 'command')
  const base = {
    version: PROTOCOL_VERSION,
    hostEpoch: msg.hostEpoch,
    type: msg.type,
  }
  switch (msg.type) {
    case 'create':
      return {
        ...base,
        terminalId: boundedString(msg.terminalId, LIMITS.MAX_TERMINAL_ID_CHARS, 'terminalId'),
        cwd: boundedString(msg.cwd, LIMITS.MAX_CWD_CHARS, 'cwd'),
        cols: checkColsRows(msg) && msg.cols,
        rows: msg.rows,
        shellCandidates: checkShellCandidates(msg.shellCandidates),
      }
    case 'attach':
      return {
        ...base,
        terminalId: boundedString(msg.terminalId, LIMITS.MAX_TERMINAL_ID_CHARS, 'terminalId'),
        lastSeq: uintInRange(msg.lastSeq, 0, Number.MAX_SAFE_INTEGER, 'lastSeq'),
      }
    case 'write':
      return {
        ...base,
        terminalId: boundedString(msg.terminalId, LIMITS.MAX_TERMINAL_ID_CHARS, 'terminalId'),
        data: dataString(msg.data, LIMITS.MAX_WRITE_CHARS, 'data'),
      }
    case 'resize':
      return {
        ...base,
        terminalId: boundedString(msg.terminalId, LIMITS.MAX_TERMINAL_ID_CHARS, 'terminalId'),
        cols: checkColsRows(msg) && msg.cols,
        rows: msg.rows,
      }
    case 'kill':
      return {
        ...base,
        terminalId: boundedString(msg.terminalId, LIMITS.MAX_TERMINAL_ID_CHARS, 'terminalId'),
      }
    case 'shutdown':
      return base
    default:
      throw new TerminalProtocolError('schema', `unhandled command ${msg.type}`)
  }
}

/** host -> broker 事件校验；返回规范化副本。 */
function validateHostEvent(msg) {
  checkEnvelope(msg, HOST_EVENT_TYPES, 'event')
  const base = {
    version: PROTOCOL_VERSION,
    hostEpoch: msg.hostEpoch === undefined ? 0 : msg.hostEpoch,
    type: msg.type,
  }
  switch (msg.type) {
    case 'spawned':
      return {
        ...base,
        terminalId: boundedString(msg.terminalId, LIMITS.MAX_TERMINAL_ID_CHARS, 'terminalId'),
        shell: boundedString(msg.shell, LIMITS.MAX_SHELL_CHARS, 'shell'),
        label: boundedString(msg.label, LIMITS.MAX_LABEL_CHARS, 'label'),
        pid: uintInRange(msg.pid, 0, Number.MAX_SAFE_INTEGER, 'pid'),
      }
    case 'data':
      return {
        ...base,
        terminalId: boundedString(msg.terminalId, LIMITS.MAX_TERMINAL_ID_CHARS, 'terminalId'),
        seq: uintInRange(msg.seq, 1, Number.MAX_SAFE_INTEGER, 'seq'),
        data: dataString(msg.data, LIMITS.MAX_DATA_CHARS, 'data'),
      }
    case 'exit':
      return {
        ...base,
        terminalId: boundedString(msg.terminalId, LIMITS.MAX_TERMINAL_ID_CHARS, 'terminalId'),
        exitCode: msg.exitCode === null || msg.exitCode === undefined
          ? null
          : uintInRange(msg.exitCode, -1, 0x7fffffff, 'exitCode'),
        signal: optionalString(msg.signal, 64, 'signal'),
      }
    case 'error':
      return {
        ...base,
        terminalId: optionalString(msg.terminalId, LIMITS.MAX_TERMINAL_ID_CHARS, 'terminalId'),
        code: boundedString(msg.code, 64, 'code'),
        message: optionalString(msg.message, LIMITS.MAX_MESSAGE_CHARS, 'message'),
      }
    case 'shutdownAck':
      return { ...base, type: 'shutdownAck' }
    default:
      throw new TerminalProtocolError('schema', `unhandled event ${msg.type}`)
  }
}

module.exports = {
  PROTOCOL_VERSION,
  LIMITS,
  HOST_COMMAND_TYPES,
  HOST_EVENT_TYPES,
  TerminalProtocolError,
  validateHostCommand,
  validateHostEvent,
}
