'use strict'

/**
 * terminalHostSupervisor 契约：懒启动、消息路由、崩溃回调、
 * 优雅 shutdown（ack / 超时强杀 / 未运行）。
 */

const assert = require('node:assert/strict')
const test = require('node:test')

const { createTerminalHostSupervisor } = require('../electron/terminal/terminalHostSupervisor')

function createFakeChild() {
  const listeners = new Map()
  return {
    posted: [],
    killed: false,
    stderr: { on: () => {} },
    postMessage(msg) { this.posted.push(msg) },
    kill() { this.killed = true },
    on(channel, fn) { listeners.set(channel, fn) },
    emit(channel, ...args) { listeners.get(channel)?.(...args) },
  }
}

function createHarness({ onCrash } = {}) {
  const children = []
  const events = []
  const crashes = []
  const supervisor = createTerminalHostSupervisor({
    forkProcess: () => {
      const child = createFakeChild()
      children.push(child)
      return child
    },
    entryPath: '/fake/entry.cjs',
    onEvent: msg => events.push(msg),
    onCrash: info => { crashes.push(info); onCrash && onCrash(info) },
  })
  return { supervisor, children, events, crashes }
}

test('懒启动：构造不 fork，第一条命令才 fork；后续命令复用', () => {
  const h = createHarness()
  assert.equal(h.children.length, 0)
  assert.equal(h.supervisor.isAlive(), false)
  h.supervisor.send({ type: 'write', terminalId: 't', data: 'x' })
  assert.equal(h.children.length, 1)
  h.supervisor.send({ type: 'write', terminalId: 't', data: 'y' })
  assert.equal(h.children.length, 1)
  assert.equal(h.children[0].posted.length, 2)
})

test('消息路由：普通事件进 onEvent，shutdownAck 被 shutdown 消费', () => {
  const h = createHarness()
  h.supervisor.send({ type: 'noop' })
  const child = h.children[0]
  child.emit('message', { type: 'data', terminalId: 't', seq: 1, data: 'x' })
  assert.deepEqual(h.events, [{ type: 'data', terminalId: 't', seq: 1, data: 'x' }])
  // 无 shutdown 等待者时 ack 不进入事件流也不报错
  child.emit('message', { type: 'shutdownAck' })
  assert.equal(h.events.length, 1)
})

test('崩溃：exit 置空 + onCrash；下一条命令自动重启新进程', () => {
  const h = createHarness()
  h.supervisor.send({ type: 'noop' })
  assert.equal(h.supervisor.isAlive(), true)
  h.children[0].emit('exit', 1)
  assert.equal(h.supervisor.isAlive(), false)
  assert.deepEqual(h.crashes, [{ code: 1 }])
  h.supervisor.send({ type: 'noop2' })
  assert.equal(h.children.length, 2)
  assert.equal(h.supervisor.describe().generation, 2)
})

test('shutdown：ack 路径返回 ack；未运行返回 not-running', async () => {
  const h = createHarness()
  assert.equal(await h.supervisor.shutdown(), 'not-running')

  h.supervisor.send({ type: 'noop' })
  const child = h.children[0]
  const pending = h.supervisor.shutdown({ graceMs: 500 })
  child.emit('message', { type: 'shutdownAck' })
  assert.equal(await pending, 'ack')
})

test('A2-3 shutdown 后 isAlive=false，后续 send 以新进程重新 fork', async () => {
  const h = createHarness()
  h.supervisor.send({ type: 'noop' })
  const child = h.children[0]
  const pending = h.supervisor.shutdown({ graceMs: 500 })
  child.emit('message', { type: 'shutdownAck' })
  assert.equal(await pending, 'ack')
  // 关闭完成后不再持有 stale child
  assert.equal(h.supervisor.isAlive(), false)
  // 后续 send 不 postMessage 到已死进程，而是新 fork 一个（generation+1）
  h.supervisor.send({ type: 'noop' })
  assert.equal(h.children.length, 2)
  assert.equal(h.supervisor.describe().generation, 2)
})

test('A2-2 优雅退出（shutdown 发起）不触发 onCrash', async () => {
  const h = createHarness()
  h.supervisor.send({ type: 'noop' })
  const child = h.children[0]
  const pending = h.supervisor.shutdown({ graceMs: 500 })
  child.emit('message', { type: 'shutdownAck' })
  assert.equal(await pending, 'ack')
  child.emit('exit', 0) // 关闭后宿主进程退出——不是 crash
  assert.deepEqual(h.crashes, [])
  // 未发起 shutdown 的意外退出仍是 crash（回归护栏）
  const h2 = createHarness()
  h2.supervisor.send({ type: 'noop' })
  h2.children[0].emit('exit', 1)
  assert.deepEqual(h2.crashes, [{ code: 1 }])
})

test('shutdown：超时强杀返回 killed；宿主先 exit 返回 exited', async () => {
  const h = createHarness()
  h.supervisor.send({ type: 'noop' })
  const child = h.children[0]
  const killed = await h.supervisor.shutdown({ graceMs: 20 })
  assert.equal(killed, 'killed')
  assert.equal(child.killed, true)

  const h2 = createHarness()
  h2.supervisor.send({ type: 'noop' })
  const pending = h2.supervisor.shutdown({ graceMs: 500 })
  h2.children[0].emit('exit', 0)
  assert.equal(await pending, 'exited')
})
