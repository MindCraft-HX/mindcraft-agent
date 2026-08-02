'use strict'

/**
 * T2 边界契约：electron/terminal/ 五个模块是纯逻辑层。
 *
 * 设计 6.2 的进程职责靠代码边界保证：broker（main）不 import
 * electron/node-pty；terminalHost（utility）不接触 BrowserWindow、
 * provider、settings——两者都只能通过注入端口与外界交互，因此
 * node:test 可以直接驱动。本测试锁定这条红线，防止后续维护把
 * electron API 或 node-pty 直接 require 进纯逻辑模块。
 */

const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('fs')
const path = require('path')

const TERMINAL_DIR = path.resolve(__dirname, '../electron/terminal')
const SURFACES_DIR = path.resolve(__dirname, '../electron/surfaces')

const PURE_MODULES = [
  'terminalHostProtocol.js',
  'terminalValidation.js',
  'shellResolver.js',
  'terminalBroker.js',
  'terminalHost.js',
  // T3 新增：接线层同样是纯逻辑（Electron 对象全部注入）
  'terminalViewManager.js',
  'terminalHostSupervisor.js',
  'terminalIpc.js',
  // T5 新增：主题净化（main 侧对 renderer 主题的 allowlist 校验）
  'terminalTheme.js',
]

const PURE_SURFACE_MODULES = [
  'nativeSurfaceCoordinator.js',
]

// 允许的内置依赖白名单（校验 cwd 需要 path/fs）
const ALLOWED_BUILTINS = new Set(['path', 'fs', 'node:path', 'node:fs', 'node:assert/strict', 'node:test'])

test('terminal 纯逻辑模块不 require electron / node-pty / 业务模块', () => {
  for (const name of PURE_MODULES) {
    const file = path.join(TERMINAL_DIR, name)
    assert.ok(fs.existsSync(file), `${name} missing`)
    const source = fs.readFileSync(file, 'utf8')
    const requires = [...source.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map(m => m[1])
    for (const target of requires) {
      if (target.startsWith('.')) continue // 终端模块间相对引用
      assert.ok(
        ALLOWED_BUILTINS.has(target),
        `${name} requires forbidden module "${target}"（electron/node-pty/provider 必须经注入端口）`,
      )
    }
  }
  for (const name of PURE_SURFACE_MODULES) {
    const file = path.join(SURFACES_DIR, name)
    assert.ok(fs.existsSync(file), `${name} missing`)
    const source = fs.readFileSync(file, 'utf8')
    const requires = [...source.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map(m => m[1])
    for (const target of requires) {
      if (target.startsWith('.')) continue
      assert.ok(
        ALLOWED_BUILTINS.has(target),
        `${name} requires forbidden module "${target}"`,
      )
    }
  }
})

test('protocol 暴露 version 与设计上限（8/16、token TTL、pending 字节上限）', () => {
  const { PROTOCOL_VERSION, LIMITS } = require('../electron/terminal/terminalHostProtocol')
  assert.equal(typeof PROTOCOL_VERSION, 'number')
  assert.equal(LIMITS.MAX_TERMINALS_PER_WINDOW, 8)
  assert.equal(LIMITS.MAX_TERMINALS_GLOBAL, 16)
  assert.ok(LIMITS.TOKEN_TTL_MS > 0 && LIMITS.TOKEN_TTL_MS <= 60_000)
  assert.ok(LIMITS.MAX_PENDING_BYTES > 0)
  assert.ok(LIMITS.MAX_WRITE_CHARS < LIMITS.MAX_DATA_CHARS || LIMITS.MAX_WRITE_CHARS <= 64 * 1024)
})

test('broker/host 工厂端口契约：缺端口即拒绝构造', () => {
  const { createTerminalBroker } = require('../electron/terminal/terminalBroker')
  const { createTerminalHost } = require('../electron/terminal/terminalHost')
  assert.throws(() => createTerminalBroker({}), /requires/)
  assert.throws(() => createTerminalHost({}), /requires/)
  assert.throws(() => createTerminalHost({ ptyImpl: { spawn() {} } }), /requires/)
})

test('broker/host 与 workbench/document/provider 域零耦合（只查 require 目标）', () => {
  for (const name of PURE_MODULES) {
    const source = fs.readFileSync(path.join(TERMINAL_DIR, name), 'utf8')
    const requires = [...source.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map(m => m[1])
    for (const target of requires) {
      assert.doesNotMatch(target, /workbench|documents|provider|claude|codex/i, `${name} requires business domain "${target}"`)
    }
  }
  for (const name of PURE_SURFACE_MODULES) {
    const source = fs.readFileSync(path.join(SURFACES_DIR, name), 'utf8')
    const requires = [...source.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map(m => m[1])
    for (const target of requires) {
      assert.doesNotMatch(target, /workbench|documents|provider|claude|codex/i, `${name} requires business domain "${target}"`)
    }
  }
})
