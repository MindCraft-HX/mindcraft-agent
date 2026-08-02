'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')

const { createTerminalHost } = require('../electron/terminal/terminalHost')
const { PROTOCOL_VERSION, LIMITS } = require('../electron/terminal/terminalHostProtocol')

function createFakePty({ failOn = [] } = {}) {
  const ptys = []
  const ptyImpl = {
    spawn(shell, args, opts) {
      if (failOn.includes(shell)) throw new Error(`File not found: ${shell}`)
      const pty = {
        shell,
        args,
        opts,
        pid: 4321,
        written: [],
        resized: [],
        killed: false,
        dataHandlers: [],
        exitHandlers: [],
        onData(h) { this.dataHandlers.push(h) },
        onExit(h) { this.exitHandlers.push(h) },
        write(d) { this.written.push(d) },
        resize(c, r) { this.resized.push([c, r]) },
        kill() { this.killed = true },
        emitData(d) { this.dataHandlers.forEach(h => h(d)) },
        emitExit(info) { this.exitHandlers.forEach(h => h(info)) },
      }
      ptys.push(pty)
      return pty
    },
  }
  return { ptyImpl, ptys }
}

function createHarness({ ptyOptions = {}, hostOptions = {} } = {}) {
  const { ptyImpl, ptys } = createFakePty(ptyOptions)
  const events = []
  const host = createTerminalHost({
    ptyImpl,
    send: event => events.push(event),
    platform: 'win32',
    envSource: { Path: 'C:\\Windows\\system32', SystemRoot: 'C:\\Windows', ANTHROPIC_API_KEY: 'sk-secret' },
    ...hostOptions,
  })
  return { host, events, ptys }
}

const CMD = { version: PROTOCOL_VERSION, hostEpoch: 7 }

function createCmd(over = {}) {
  return {
    ...CMD,
    type: 'create',
    terminalId: 'term-1',
    cwd: 'D:/repo/a',
    cols: 80,
    rows: 24,
    shellCandidates: [
      { shell: 'pwsh.exe', label: 'pwsh', args: [] },
      { shell: 'powershell.exe', label: 'PowerShell', args: [] },
    ],
    ...over,
  }
}

function dataEvents(events, terminalId = 'term-1') {
  return events.filter(e => e.type === 'data' && e.terminalId === terminalId)
}

test('create：spawn 成功回 spawned；env 只含 allowlist 不含 API key', () => {
  const h = createHarness()
  h.host.handleMessage(createCmd())
  const spawned = h.events.find(e => e.type === 'spawned')
  assert.equal(spawned.hostEpoch, 7)
  assert.equal(spawned.shell, 'pwsh.exe')
  assert.equal(spawned.pid, 4321)
  const opts = h.ptys[0].opts
  assert.equal(opts.cwd, 'D:/repo/a')
  assert.equal(opts.env.TERM, 'xterm-256color')
  assert.equal(opts.env.Path, 'C:\\Windows\\system32')
  assert.equal(opts.env.ANTHROPIC_API_KEY, undefined)
})

test('create：首个候选失败回退下一个；全部失败回 spawn-failed 且不留 entry', () => {
  const h1 = createHarness({ ptyOptions: { failOn: ['pwsh.exe'] } })
  h1.host.handleMessage(createCmd())
  assert.equal(h1.events.find(e => e.type === 'spawned').shell, 'powershell.exe')

  const h2 = createHarness({ ptyOptions: { failOn: ['pwsh.exe', 'powershell.exe'] } })
  h2.host.handleMessage(createCmd())
  assert.equal(h2.events.find(e => e.type === 'error').code, 'spawn-failed')
  assert.equal(h2.host.describe().terminals.length, 0)
})

test('attach 前输出进 pending；attach 按 lastSeq 回放，之后直发', () => {
  const h = createHarness()
  h.host.handleMessage(createCmd())
  const pty = h.ptys[0]
  pty.emitData('prompt> ')   // seq 1（attach 前，缓冲）
  pty.emitData('first\n')    // seq 2
  assert.equal(dataEvents(h.events).length, 0)

  h.host.handleMessage({ ...CMD, type: 'attach', terminalId: 'term-1', lastSeq: 0 })
  assert.deepEqual(dataEvents(h.events).map(e => [e.seq, e.data]), [[1, 'prompt> '], [2, 'first\n']])

  pty.emitData('second\n')   // seq 3，attached 直发
  assert.deepEqual(dataEvents(h.events).map(e => e.seq), [1, 2, 3])
})

test('重复 attach 幂等：只回放 seq > lastSeq，不重复输出', () => {
  const h = createHarness()
  h.host.handleMessage(createCmd())
  const pty = h.ptys[0]
  pty.emitData('a') // seq 1
  pty.emitData('b') // seq 2
  h.host.handleMessage({ ...CMD, type: 'attach', terminalId: 'term-1', lastSeq: 1 })
  assert.deepEqual(dataEvents(h.events).map(e => e.seq), [2])
  // 又一次 attach（重连场景）：pending 已清空，无重复
  h.host.handleMessage({ ...CMD, type: 'attach', terminalId: 'term-1', lastSeq: 1 })
  assert.deepEqual(dataEvents(h.events).map(e => e.seq), [2])
})

test('pendingOutput 严格字节上限：超限丢最旧，seq 单调不回填', () => {
  const h = createHarness({ hostOptions: { pendingByteCap: 12, byteLength: s => s.length } })
  h.host.handleMessage(createCmd())
  const pty = h.ptys[0]
  pty.emitData('12345')  // seq 1, 5B
  pty.emitData('67890')  // seq 2, 10B
  pty.emitData('abcde')  // seq 3, 15B > cap → 丢 seq 1
  h.host.handleMessage({ ...CMD, type: 'attach', terminalId: 'term-1', lastSeq: 0 })
  // view 从 seq 跳跃识别可恢复 gap
  assert.deepEqual(dataEvents(h.events).map(e => e.seq), [2, 3])
})

test('write/resize 转发；unknown terminal 回 error', () => {
  const h = createHarness()
  h.host.handleMessage(createCmd())
  h.host.handleMessage({ ...CMD, type: 'write', terminalId: 'term-1', data: 'dir\r' })
  h.host.handleMessage({ ...CMD, type: 'resize', terminalId: 'term-1', cols: 120, rows: 40 })
  assert.deepEqual(h.ptys[0].written, ['dir\r'])
  assert.deepEqual(h.ptys[0].resized, [[120, 40]])

  h.host.handleMessage({ ...CMD, type: 'write', terminalId: 'term-x', data: 'x' })
  const err = h.events.find(e => e.type === 'error')
  assert.equal(err.code, 'unknown-terminal')
  assert.equal(err.terminalId, 'term-x')
})

test('kill → PTY kill；exit 事件清理 entry；exit 后 write 被拒', () => {
  const h = createHarness()
  h.host.handleMessage(createCmd())
  const pty = h.ptys[0]
  h.host.handleMessage({ ...CMD, type: 'kill', terminalId: 'term-1' })
  assert.equal(pty.killed, true)
  pty.emitExit({ exitCode: 0, signal: '' })
  const exit = h.events.find(e => e.type === 'exit')
  assert.deepEqual([exit.terminalId, exit.exitCode], ['term-1', 0])
  assert.equal(h.host.describe().terminals.length, 0)

  h.host.handleMessage({ ...CMD, type: 'write', terminalId: 'term-1', data: 'x' })
  assert.equal(h.events.filter(e => e.type === 'error').at(-1).code, 'unknown-terminal')
})

test('hostEpoch 首条命令锁定，不匹配命令被拒绝', () => {
  const h = createHarness()
  h.host.handleMessage(createCmd()) // 锁定 epoch 7
  const result = h.host.handleMessage({ ...createCmd({ terminalId: 'term-2' }), hostEpoch: 8 })
  assert.equal(result.code, 'epoch-mismatch')
  assert.equal(h.host.describe().terminals.length, 1)
  assert.equal(h.events.some(e => e.type === 'error' && e.code === 'epoch-mismatch'), true)
})

test('schema 垃圾消息被拒绝且不崩溃', () => {
  const h = createHarness()
  assert.equal(h.host.handleMessage({ type: 'exec', cmd: 'rm -rf /' }).code, 'version')
  assert.equal(h.host.handleMessage(null).code, 'schema')
  assert.equal(h.host.handleMessage({ ...CMD, type: 'write', terminalId: 't', data: 'x'.repeat(LIMITS.MAX_WRITE_CHARS + 1) }).code, 'schema')
  assert.equal(h.host.describe().terminals.length, 0)
})

test('shutdown：杀掉全部 PTY 并回 shutdownAck', () => {
  const h = createHarness()
  h.host.handleMessage(createCmd())
  h.host.handleMessage(createCmd({ terminalId: 'term-2' }))
  const result = h.host.handleMessage({ ...CMD, type: 'shutdown' })
  assert.equal(result.status, 'ok')
  assert.equal(h.ptys[0].killed, true)
  assert.equal(h.ptys[1].killed, true)
  const ack = h.events.find(e => e.type === 'shutdownAck')
  assert.equal(ack.hostEpoch, 7)
})

test('kill 幂等：不存在的目标静默成功', () => {
  const h = createHarness()
  const result = h.host.handleMessage({ ...CMD, type: 'kill', terminalId: 'term-x' })
  assert.equal(result.status, 'ok')
  assert.equal(h.events.filter(e => e.type === 'error').length, 0)
})
