const test = require('node:test')
const assert = require('node:assert/strict')

const { createParkedQueryRegistry } = require('../packages/agent/electron/claude/parkedQueryRegistry')

function fakeQuery() {
  return { closed: 0, close() { this.closed += 1 } }
}
function fakeAbort() {
  return { aborted: 0, abort() { this.aborted += 1 } }
}
function fakeTracker(active) {
  return { hasActiveTasks: () => active }
}

test('park + close: 关闭 query 并 abort，条目移除', () => {
  const reg = createParkedQueryRegistry()
  const q = fakeQuery()
  const ab = fakeAbort()
  assert.equal(reg.park('chat-1', { query: q, abortController: ab, runId: 'r1' }), true)
  assert.equal(reg.size(), 1)
  assert.equal(reg.close('chat-1', '测试'), true)
  assert.equal(q.closed, 1)
  assert.equal(ab.aborted, 1)
  assert.equal(reg.size(), 0)
  assert.equal(reg.close('chat-1'), false)
})

test('park: 缺 chatKey 或 query 时拒绝登记', () => {
  const reg = createParkedQueryRegistry()
  assert.equal(reg.park('', { query: fakeQuery() }), false)
  assert.equal(reg.park('chat-1', {}), false)
  assert.equal(reg.size(), 0)
})

test('park: 同 chatKey 重复登记时先关闭旧 query', () => {
  const reg = createParkedQueryRegistry()
  const q1 = fakeQuery()
  const q2 = fakeQuery()
  reg.park('chat-1', { query: q1, runId: 'r1' })
  reg.park('chat-1', { query: q2, runId: 'r2' })
  assert.equal(q1.closed, 1)
  assert.equal(q2.closed, 0)
  assert.equal(reg.size(), 1)
})

test('reapIdle: 未到闲置时间 / 有活跃后台任务时不回收', () => {
  let ts = 1000000
  const reg = createParkedQueryRegistry({ idleMs: 10 * 60 * 1000, now: () => ts })
  const qIdle = fakeQuery()
  const qBusy = fakeQuery()
  const qFresh = fakeQuery()
  reg.park('idle', { query: qIdle, runId: 'r1' })
  reg.park('busy', { query: qBusy, runId: 'r2', tracker: fakeTracker(true) })

  // 推进 11 分钟，使 idle/busy 到期；之后登记的 fresh 未到期
  ts += 11 * 60 * 1000
  reg.park('fresh', { query: qFresh, runId: 'r3' })

  assert.equal(reg.reapIdle(), 1)
  assert.equal(qIdle.closed, 1, '闲置到期应被回收')
  assert.equal(qBusy.closed, 0, '活跃后台任务不应被回收')
  assert.equal(qFresh.closed, 0, '未到闲置时间不应被回收')
  assert.equal(reg.has('busy'), true)
  assert.equal(reg.has('fresh'), true)
  assert.equal(reg.has('idle'), false)
})

test('reapIdle: 后台任务结束后下一轮可回收', () => {
  let ts = 0
  let active = true
  const reg = createParkedQueryRegistry({ idleMs: 1000, now: () => ts })
  const q = fakeQuery()
  reg.park('chat-1', { query: q, runId: 'r1', tracker: { hasActiveTasks: () => active } })
  ts += 2000
  assert.equal(reg.reapIdle(), 0, '任务活跃期不回收')
  active = false
  assert.equal(reg.reapIdle(), 1, '任务结束后回收')
  assert.equal(q.closed, 1)
})

test('untrack: runId 匹配才移除', () => {
  const reg = createParkedQueryRegistry()
  reg.park('chat-1', { query: fakeQuery(), runId: 'r1' })
  assert.equal(reg.untrack('chat-1', 'r2'), false)
  assert.equal(reg.has('chat-1'), true)
  assert.equal(reg.untrack('chat-1', 'r1'), true)
  assert.equal(reg.has('chat-1'), false)
})

test('closeAll: 清空全部并返回数量', () => {
  const reg = createParkedQueryRegistry()
  const q1 = fakeQuery()
  const q2 = fakeQuery()
  reg.park('a', { query: q1, runId: 'r1' })
  reg.park('b', { query: q2, runId: 'r2' })
  assert.equal(reg.closeAll('重置'), 2)
  assert.equal(q1.closed, 1)
  assert.equal(q2.closed, 1)
  assert.equal(reg.size(), 0)
})

test('close: query.close 抛错不影响条目移除', () => {
  const reg = createParkedQueryRegistry()
  reg.park('chat-1', {
    query: { close() { throw new Error('boom') } },
    runId: 'r1',
  })
  assert.equal(reg.close('chat-1'), true)
  assert.equal(reg.size(), 0)
})
