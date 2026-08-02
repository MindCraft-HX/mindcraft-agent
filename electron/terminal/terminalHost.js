'use strict'

/**
 * utility 进程 terminalHost（设计 6.2）——PTY 对象、输入/输出 seq、
 * 进程退出的唯一 owner。不接触 BrowserWindow、layout、provider、settings。
 *
 * 本模块是纯逻辑：pty 实现与上行通道（send）均注入，T3 的 utility 入口
 * 只负责 utilityProcess 引导（require node-pty、parentPort 转发）。
 *
 * 契约：
 * - 命令先过 validateHostCommand（version/schema/大小上限），再校验
 *   hostEpoch（首条命令锁定 epoch，此后不匹配即拒绝）。
 * - create：按 broker 给的固定候选顺序 spawn，全部失败回 error 事件；
 *   env 只走 buildTerminalEnv allowlist，绝不透传宿主进程 provider key。
 * - attach 前输出进入有严格字节上限的 pendingOutput（超限丢最旧，seq
 *   单调不重用，view 侧可从 seq 跳跃识别可恢复 gap）；attach 幂等——
 *   只回放 seq > lastSeq 的 chunk，重复 attach 不会重复写入。
 * - kill/exit 后清理 Map entry；shutdown 先 best-effort 杀全部 PTY 再 ack。
 */

const { PROTOCOL_VERSION, LIMITS, TerminalProtocolError, validateHostCommand } = require('./terminalHostProtocol')
const { buildTerminalEnv } = require('./shellResolver')

function createTerminalHost({
  ptyImpl,
  send,
  platform = process.platform,
  envSource = process.env,
  pendingByteCap = LIMITS.MAX_PENDING_BYTES,
  byteLength = value => Buffer.byteLength(String(value), 'utf8'),
} = {}) {
  if (!ptyImpl || typeof ptyImpl.spawn !== 'function') throw new Error('terminal host requires a pty implementation')
  if (typeof send !== 'function') throw new Error('terminal host requires an upward send port')

  /** Map<terminalId, { pty, seq, attached, pending: [{seq, data}], pendingBytes, shell, label }> */
  const terminals = new Map()
  let lockedEpoch = null

  function sendEvent(event) {
    send({ version: PROTOCOL_VERSION, hostEpoch: lockedEpoch || 0, ...event })
  }

  function sendError(terminalId, code, message) {
    sendEvent({ type: 'error', terminalId: terminalId || '', code, message: String(message || code).slice(0, LIMITS.MAX_MESSAGE_CHARS) })
  }

  function handleData(entry, chunk) {
    const data = String(chunk)
    entry.seq += 1
    if (entry.attached) {
      sendEvent({ type: 'data', terminalId: entry.terminalId, seq: entry.seq, data })
      return
    }
    entry.pending.push({ seq: entry.seq, data })
    entry.pendingBytes += byteLength(data)
    // 严格字节上限：丢最旧。seq 不回填，view attach 时从 seq 跳跃识别 gap
    while (entry.pendingBytes > pendingByteCap && entry.pending.length > 1) {
      const dropped = entry.pending.shift()
      entry.pendingBytes -= byteLength(dropped.data)
    }
  }

  function handleExit(entry, { exitCode, signal }) {
    if (!terminals.has(entry.terminalId)) return
    terminals.delete(entry.terminalId)
    // node-pty 的 exitCode/signal 在 Windows 上可能是 NaN/number——在进入
    // versioned protocol 前归一化，否则 broker 侧 schema 拒收
    const normalizedExitCode = Number.isInteger(exitCode) && exitCode >= -1 && exitCode <= 0x7fffffff ? exitCode : null
    sendEvent({
      type: 'exit',
      terminalId: entry.terminalId,
      exitCode: normalizedExitCode,
      signal: typeof signal === 'string' ? signal : (signal === undefined || signal === null ? '' : String(signal)),
    })
  }

  function spawnWithCandidates(command) {
    const env = buildTerminalEnv({ platform, sourceEnv: envSource })
    let lastError = null
    for (const candidate of command.shellCandidates) {
      try {
        const pty = ptyImpl.spawn(candidate.shell, candidate.args, {
          name: 'xterm-256color',
          cols: command.cols,
          rows: command.rows,
          cwd: command.cwd,
          env,
        })
        return { pty, candidate }
      } catch (err) {
        lastError = err
      }
    }
    throw lastError || new Error('no shell candidate available')
  }

  function handleCreate(command) {
    if (terminals.has(command.terminalId)) {
      sendError(command.terminalId, 'duplicate-terminal', 'terminalId already exists')
      return
    }
    let spawned
    try {
      spawned = spawnWithCandidates(command)
    } catch (err) {
      sendError(command.terminalId, 'spawn-failed', err && err.message)
      return
    }
    const entry = {
      terminalId: command.terminalId,
      pty: spawned.pty,
      seq: 0,
      attached: false,
      pending: [],
      pendingBytes: 0,
      shell: spawned.candidate.shell,
      label: spawned.candidate.label,
    }
    terminals.set(entry.terminalId, entry)
    spawned.pty.onData(chunk => handleData(entry, chunk))
    spawned.pty.onExit(info => handleExit(entry, info || {}))
    sendEvent({
      type: 'spawned',
      terminalId: entry.terminalId,
      shell: entry.shell,
      label: entry.label,
      pid: typeof spawned.pty.pid === 'number' ? spawned.pty.pid : 0,
    })
  }

  function handleAttach(command) {
    const entry = terminals.get(command.terminalId)
    if (!entry) return sendError(command.terminalId, 'unknown-terminal', 'attach target does not exist')
    // 幂等：只回放 seq > lastSeq 的 chunk（设计 6.3：重复 attach 不重复输出）
    for (const chunk of entry.pending) {
      if (chunk.seq > command.lastSeq) {
        sendEvent({ type: 'data', terminalId: entry.terminalId, seq: chunk.seq, data: chunk.data })
      }
    }
    entry.pending = []
    entry.pendingBytes = 0
    entry.attached = true
  }

  function handleWrite(command) {
    const entry = terminals.get(command.terminalId)
    if (!entry) return sendError(command.terminalId, 'unknown-terminal', 'write target does not exist')
    try {
      entry.pty.write(command.data)
    } catch (err) {
      sendError(command.terminalId, 'write-failed', err && err.message)
    }
  }

  function handleResize(command) {
    const entry = terminals.get(command.terminalId)
    if (!entry) return sendError(command.terminalId, 'unknown-terminal', 'resize target does not exist')
    try {
      entry.pty.resize(command.cols, command.rows)
    } catch (err) {
      sendError(command.terminalId, 'resize-failed', err && err.message)
    }
  }

  function handleKill(command) {
    const entry = terminals.get(command.terminalId)
    if (!entry) return // kill 幂等：不存在的目标静默成功，退出路径统一走 exit 事件
    try {
      entry.pty.kill()
    } catch {
      // kill 失败也兜底清理，避免孤儿 Map entry
      handleExit(entry, { exitCode: null, signal: 'kill-failed' })
    }
  }

  /** 进程级兜底清理（utility 入口在 parentPort close / 信号时调用）：杀全部 PTY，不回 ack。 */
  function killAll() {
    for (const entry of [...terminals.values()]) {
      try {
        entry.pty.kill()
      } catch {
        handleExit(entry, { exitCode: null, signal: 'kill-all' })
      }
    }
  }

  function handleShutdown() {
    for (const entry of [...terminals.values()]) {
      try {
        entry.pty.kill()
      } catch {
        handleExit(entry, { exitCode: null, signal: 'shutdown' })
      }
    }
    send({ version: PROTOCOL_VERSION, hostEpoch: lockedEpoch || 0, type: 'shutdownAck' })
  }

  /** utility 入口的消息入口：schema -> epoch -> 分发。 */
  function handleMessage(raw) {
    let command
    try {
      command = validateHostCommand(raw)
    } catch (err) {
      if (err instanceof TerminalProtocolError) {
        sendError('', err.code, err.message)
        return { status: 'rejected', code: err.code }
      }
      throw err
    }
    if (lockedEpoch === null) lockedEpoch = command.hostEpoch
    if (command.hostEpoch !== lockedEpoch) {
      sendError(command.terminalId || '', 'epoch-mismatch', 'stale hostEpoch command rejected')
      return { status: 'rejected', code: 'epoch-mismatch' }
    }
    switch (command.type) {
      case 'create': return handleCreate(command), { status: 'ok' }
      case 'attach': return handleAttach(command), { status: 'ok' }
      case 'write': return handleWrite(command), { status: 'ok' }
      case 'resize': return handleResize(command), { status: 'ok' }
      case 'kill': return handleKill(command), { status: 'ok' }
      case 'shutdown': return handleShutdown(), { status: 'ok' }
      default: return { status: 'rejected', code: 'schema' }
    }
  }

  return {
    handleMessage,
    killAll,
    /** 测试/调试观测用 */
    describe() {
      return {
        lockedEpoch,
        terminals: [...terminals.values()].map(entry => ({
          terminalId: entry.terminalId,
          seq: entry.seq,
          attached: entry.attached,
          pendingBytes: entry.pendingBytes,
          shell: entry.shell,
        })),
      }
    },
  }
}

module.exports = { createTerminalHost }
