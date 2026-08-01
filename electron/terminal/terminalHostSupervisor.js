'use strict'

/**
 * terminalHostSupervisor：main 进程侧对 utilityProcess 宿主（terminalHostEntry）
 * 的生命周期管理。
 *
 * - 懒启动：第一条命令到达时才 fork（不拖慢应用启动）。
 * - 崩溃：child exit → 置空 → onCrash()（main 接线到 broker.hostCrashed，
 *   由 broker bump hostEpoch、标记全部 terminal crashed）；下一条命令自动
 *   以新 epoch 重启宿主。
 * - 退出：调用方先 broker.shutdownHost() 发 shutdown 命令，再
 *   supervisor.shutdown() 等 shutdownAck，超时强杀。
 *
 * 纯逻辑：fork/kill 由调用方注入。
 */

function createTerminalHostSupervisor({
  forkProcess,
  entryPath,
  onEvent,
  onCrash,
  shutdownGraceMs = 2_000,
  logger = () => {},
} = {}) {
  if (typeof forkProcess !== 'function') throw new Error('terminal host supervisor requires a forkProcess port')
  if (typeof entryPath !== 'string' || entryPath.length === 0) throw new Error('terminal host supervisor requires entryPath')
  if (typeof onEvent !== 'function') throw new Error('terminal host supervisor requires onEvent')
  if (typeof onCrash !== 'function') throw new Error('terminal host supervisor requires onCrash')

  let child = null
  let generation = 0
  let ackResolve = null

  function settleAck(status) {
    if (!ackResolve) return
    const resolve = ackResolve
    ackResolve = null
    resolve(status)
  }

  function isAlive() {
    return child !== null
  }

  function ensureStarted() {
    if (child) return child
    generation += 1
    const current = generation
    let started
    try {
      started = forkProcess(entryPath, [], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
    } catch (err) {
      logger({ kind: 'terminal-host-fork-failed', message: String(err && err.message || err) })
      throw err
    }
    child = started
    if (child.stderr && typeof child.stderr.on === 'function') {
      // 宿主 stderr 只进日志（不含终端输入/输出数据面）
      child.stderr.on('data', chunk => {
        logger({ kind: 'terminal-host-stderr', message: String(chunk).slice(0, 512) })
      })
    }
    child.on('message', message => {
      if (message && message.type === 'shutdownAck') {
        settleAck('ack')
        return
      }
      try {
        onEvent(message)
      } catch (err) {
        logger({ kind: 'terminal-host-event-error', message: String(err && err.message || err) })
      }
    })
    child.on('exit', code => {
      if (generation !== current) return // 已被替换
      child = null
      settleAck('exited')
      logger({ kind: 'terminal-host-exit', code })
      try {
        onCrash({ code })
      } catch {
        // 退出路径 onCrash 失败不阻塞
      }
    })
    return child
  }

  /** broker.sendToHost 接线点：命令到达即确保宿主存活。 */
  function send(command) {
    const target = ensureStarted()
    target.postMessage(command)
  }

  /**
   * 应用退出路径：等 shutdownAck，超时强杀。
   * 用法：const done = supervisor.shutdown(); broker.shutdownHost(); await done
   * 返回 Promise<'ack'|'killed'|'exited'|'not-running'>。
   */
  function shutdown({ graceMs = shutdownGraceMs } = {}) {
    if (!child) return Promise.resolve('not-running')
    const target = child
    return new Promise(resolve => {
      let settled = false
      const finish = status => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        ackResolve = null
        if (status === 'killed') {
          try {
            target.kill()
          } catch {
            // 已死，忽略
          }
        }
        resolve(status)
      }
      const timer = setTimeout(() => finish('killed'), graceMs)
      ackResolve = status => finish(status || 'ack')
    })
  }

  function describe() {
    return { alive: isAlive(), generation }
  }

  return { isAlive, ensureStarted, send, shutdown, describe }
}

module.exports = { createTerminalHostSupervisor }
