'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const { deferSdkEndInput } = require('../packages/agent/electron/claude/endInputControl')

function makeQuery() {
  const calls = { real: 0, defer: 0 }
  const query = {
    transport: {
      endInput() { calls.real += 1 },
    },
  }
  return { query, calls }
}

test('拦截 endInput 直到 flush，且重复请求只通知一次', () => {
  const { query, calls } = makeQuery()
  const handle = deferSdkEndInput(query, { onDefer: () => { calls.defer += 1 } })

  assert.equal(handle.installed, true)
  assert.equal(handle.requested(), false)

  query.transport.endInput()
  query.transport.endInput()

  assert.equal(calls.real, 0, 'flush 前不能真正关闭 stdin')
  assert.equal(calls.defer, 1, 'onDefer 只应触发一次')
  assert.equal(handle.requested(), true)

  assert.equal(handle.flush(), true)
  assert.equal(calls.real, 1, 'flush 只关闭一次')
  assert.equal(handle.flushed(), true)
  assert.equal(handle.flush(), false)
  assert.equal(calls.real, 1)

  query.transport.endInput()
  assert.equal(calls.real, 1, 'flush 后迟到的 endInput 必须被忽略')
  assert.equal(calls.defer, 1)
})

test('未收到 endInput 请求时 flush 是空操作', () => {
  const { query, calls } = makeQuery()
  const handle = deferSdkEndInput(query)

  assert.equal(handle.flush(), false)
  assert.equal(calls.real, 0)

  query.transport.endInput()
  assert.equal(handle.flush(), true)
  assert.equal(calls.real, 1)
})

test('缺少 query/transport/endInput 时安全降级，不抛错', () => {
  for (const query of [null, undefined, {}, { transport: {} }, { transport: { endInput: 123 } }]) {
    const handle = deferSdkEndInput(query, { onDefer: () => { throw new Error('unreachable') } })
    assert.equal(handle.installed, false)
    assert.equal(handle.requested(), false)
    assert.equal(handle.flushed(), false)
    assert.equal(handle.flush(), false)
  }
})

test('重复安装返回同一 handle，不重复包装 transport.endInput', () => {
  const { query, calls } = makeQuery()
  const first = deferSdkEndInput(query, { onDefer: () => { calls.defer += 1 } })
  const second = deferSdkEndInput(query, { onDefer: () => { calls.defer += 1 } })

  assert.equal(first, second)
  query.transport.endInput()
  assert.equal(calls.defer, 1)
  first.flush()
  assert.equal(calls.real, 1)
})

test('onDefer 抛错不影响 endInput 拦截与后续 flush', () => {
  const { query, calls } = makeQuery()
  const handle = deferSdkEndInput(query, { onDefer: () => { throw new Error('boom') } })

  assert.doesNotThrow(() => query.transport.endInput())
  assert.equal(handle.requested(), true)
  assert.equal(calls.real, 0)
  assert.equal(handle.flush(), true)
  assert.equal(calls.real, 1)
})

test('真实 endInput 抛错时 flush 静默失败且不重复调用', () => {
  let real = 0
  const query = { transport: { endInput() { real += 1; throw new Error('transport gone') } } }
  const handle = deferSdkEndInput(query)

  query.transport.endInput()
  assert.doesNotThrow(() => handle.flush())
  assert.equal(real, 1)
  assert.equal(handle.flush(), false)
  assert.equal(real, 1)
})
