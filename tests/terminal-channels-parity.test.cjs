'use strict'

/**
 * T3 契约：终端 wire channel 单一事实源 + node-pty 唯一点位。
 *
 * 1. broker 推送的 channel 值必须在 CORE_CHANNELS 注册表内
 *   （tests/ipc-channel-registry.test.cjs 只扫 raw string，常量引用
 *   的一致性由本测试锁定）。
 * 2. terminalPreload / terminalIpc 不得出现裸 kebab channel 字符串。
 * 3. electron/ 目录下 require('node-pty') 只能出现在 utility 入口
 *    terminalHostEntry.cjs（设计 6.2：node-pty 只在 terminalHost 进程）。
 */

const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('fs')
const path = require('path')

const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels')
const { BROKER_CHANNELS } = require('../electron/terminal/terminalBroker')
const { TERMINAL_CHANNELS } = require('../electron/terminal/terminalChannels')

const ELECTRON_DIR = path.resolve(__dirname, '../electron')

test('BROKER_CHANNELS 值全部在 CORE_CHANNELS 注册表内', () => {
  const registered = new Set(Object.values(CORE_CHANNELS))
  for (const [name, value] of Object.entries(BROKER_CHANNELS)) {
    assert.ok(registered.has(value), `BROKER_CHANNELS.${name}="${value}" 未在 CORE_CHANNELS 注册`)
  }
})

test('terminalChannels 镜像与 CORE_CHANNELS 严格一致（沙箱 preload 单一事实源）', () => {
  const coreSubset = {}
  for (const [key, value] of Object.entries(CORE_CHANNELS)) {
    if (key.startsWith('TERMINAL_')) coreSubset[key] = value
  }
  assert.deepEqual(TERMINAL_CHANNELS, coreSubset)
})

test('terminalPreload 内联常量与 terminalChannels 镜像逐条一致（沙箱无法 require 相对模块）', () => {
  const source = fs.readFileSync(path.join(ELECTRON_DIR, 'terminal', 'terminalPreload.js'), 'utf8')
  for (const [key, value] of Object.entries(TERMINAL_CHANNELS)) {
    assert.ok(
      source.includes(`${key}: '${value}'`),
      `terminalPreload.js 缺少内联常量 ${key}: '${value}'——沙箱 preload 只能内联，必须与镜像同步`,
    )
  }
  // preload 不得 require 任何相对模块（Electron 36 沙箱实测不支持）
  const requires = [...source.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map(m => m[1])
  assert.deepEqual(requires, ['electron'])
})

test('terminalPreload/terminalIpc 不内联裸 channel 字符串', () => {
  for (const file of ['terminalPreload.js', 'terminalIpc.js']) {
    const source = fs.readFileSync(path.join(ELECTRON_DIR, 'terminal', file), 'utf8')
    // 只查 IPC 调用行（send/on/handle/invoke/removeListener）——日志 kind
    // 等其他 'terminal-*' 字符串不是 wire channel，不算违规。
    const ipcLines = source.split('\n').filter(line =>
      /ipcRenderer\.|ipcMain\.|\.send\(|\.on\(|\.handle\(|\.invoke\(|removeListener\(/.test(line))
    for (const line of ipcLines) {
      assert.doesNotMatch(
        line,
        /['"]terminal-[a-z-]+['"]/,
        `${file} 的 IPC 调用出现裸 terminal channel 字符串——必须用 CORE_CHANNELS 常量：${line.trim()}`,
      )
    }
  }
})

function walk(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (/\.(js|cjs)$/.test(entry.name)) out.push(full)
  }
  return out
}

test('electron/ 内 node-pty 只能被 utility 入口 require', () => {
  const offenders = []
  for (const file of walk(ELECTRON_DIR)) {
    const source = fs.readFileSync(file, 'utf8')
    const requires = [...source.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map(m => m[1])
    if (requires.includes('node-pty')) offenders.push(path.relative(ELECTRON_DIR, file))
  }
  assert.deepEqual(offenders, [path.join('terminal', 'terminalHostEntry.cjs')])
})

test('终端视图静态页存在且 CSP 禁止远程源', () => {
  const html = fs.readFileSync(path.join(ELECTRON_DIR, 'terminal-renderer', 'index.html'), 'utf8')
  assert.match(html, /Content-Security-Policy/)
  assert.match(html, /connect-src 'none'/)
  assert.doesNotMatch(html, /https?:\/\//, '终端视图不得引用远程资源')
})
