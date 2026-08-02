'use strict'

/**
 * utilityProcess 入口（设计 6.2）：node-pty 的唯一宿主进程。
 *
 * 职责刻意保持最薄：加载 node-pty、把 parentPort 消息转给纯逻辑
 * terminalHost、把 host 事件回传 main。崩溃/父进程断开时 killAll()
 * 兜底杀全部 PTY，避免孤儿 shell。
 *
 * 红线：本文件（utility 进程内）是 node-pty 唯一合法 require 点；
 * tests/terminal-boundary.test.cjs 锁定纯逻辑模块不得触碰它。
 */

const { createTerminalHost } = require('./terminalHost')

let host = null

try {
  // eslint-disable-next-line global-require
  const pty = require('node-pty')
  host = createTerminalHost({
    ptyImpl: pty,
    send: event => {
      try {
        process.parentPort.postMessage(event)
      } catch {
        // 父通道已断，尽力即可
      }
    },
    platform: process.platform,
    envSource: process.env,
  })
} catch (err) {
  // node-pty 加载失败（ABI 不匹配等）：上报一次结构化错误后退出，
  // main 侧 supervisor 会按崩溃路径处理（broker.hostCrashed）
  try {
    process.parentPort.postMessage({
      version: 1,
      hostEpoch: 0,
      type: 'error',
      terminalId: '',
      code: 'host-init-failed',
      message: String(err && err.message || err).slice(0, 256),
    })
  } catch {
    // 忽略
  }
  process.exit(1)
}

process.parentPort.on('message', event => {
  try {
    host.handleMessage(event.data)
  } catch (err) {
    try {
      process.parentPort.postMessage({
        version: 1,
        hostEpoch: 0,
        type: 'error',
        terminalId: '',
        code: 'host-internal-error',
        message: String(err && err.message || err).slice(0, 256),
      })
    } catch {
      // 忽略
    }
  }
})

function cleanupAndExit(code) {
  try {
    host.killAll()
  } catch {
    // 忽略
  }
  process.exit(code)
}

process.parentPort.on('close', () => cleanupAndExit(0))
process.on('SIGTERM', () => cleanupAndExit(0))
process.on('SIGINT', () => cleanupAndExit(0))
