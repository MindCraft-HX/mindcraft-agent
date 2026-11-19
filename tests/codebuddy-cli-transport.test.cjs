const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')

const {
  CodebuddyCliClient,
  buildCodebuddyCliArgs,
  toContentBlocks,
  terminateOwnedChild,
  PERMISSION_MODES,
} = require('../packages/agent/electron/codebuddy/cliTransport')

function waitFor(check, timeoutMs = 1000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    const poll = () => {
      if (check()) return resolve()
      if (Date.now() >= deadline) return reject(new Error('timed out waiting for async stream activity'))
      setImmediate(poll)
    }
    poll()
  })
}

function makeFakeChild(pid = 4242) {
  const child = new EventEmitter()
  child.pid = pid
  child.exitCode = null
  child.killed = false
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  return child
}

test('CLI args use the -p stream-json protocol with resume and permission two-tier mode', () => {
  const args = buildCodebuddyCliArgs({
    threadId: 'sess-1',
    model: 'hy4flash-free',
    permissionMode: PERMISSION_MODES.AUTO,
    additionalDirectories: ['C:/shared'],
  })
  assert.deepEqual(args.slice(0, 3), ['-p', '--output-format', 'stream-json'])
  assert.ok(args.includes('-r'))
  assert.equal(args[args.indexOf('-r') + 1], 'sess-1')
  assert.ok(args.includes('-y'))
  assert.ok(args.includes('--model'))
  assert.equal(args[args.indexOf('--model') + 1], 'hy4flash-free')
  assert.ok(args.includes('--add-dir'))
  assert.equal(args[args.indexOf('--add-dir') + 1], 'C:/shared')
})

test('readonly mode omits -y (A.4 decision: two-tier run_mode)', () => {
  const args = buildCodebuddyCliArgs({ permissionMode: PERMISSION_MODES.READONLY })
  assert.deepEqual(args, ['-p', '--output-format', 'stream-json'])
  assert.ok(!args.includes('-y'))
})

test('prompt is never a positional argument (stdin transport, avoids argv length limits)', () => {
  const args = buildCodebuddyCliArgs({ model: 'm1' })
  // 无位置参数：prompt 走 stdin（P0 实测 -p 无参数时从 stdin 读取）
  // 非选项 token 仅 --output-format 的值 stream-json 与 --model 的值 m1
  assert.deepEqual(args.filter(a => !a.startsWith('-')), ['stream-json', 'm1'])
})

test('transport spawns via cmd.exe shim on win32 and injects env-var auth (A.7)', async () => {
  let spawned = null
  const child = makeFakeChild()
  const client = new CodebuddyCliClient({
    executablePath: 'C:/npm/codebuddy.cmd',
    apiKey: 'sk-test',
    baseUrl: 'https://api.example.com/v1',
    env: { PATH: 'x' },
    spawnImpl(command, args, options) {
      spawned = { command, args, options }
      return child
    },
    platform: 'win32',
  })
  const thread = client.startThread({ workingDirectory: 'C:/repo' })
  const { events } = await thread.runStreamed('hello')
  const seen = []
  const consume = (async () => { for await (const event of events) seen.push(event) })()

  assert.equal(spawned.command, 'cmd.exe')
  assert.equal(spawned.args[0], '/c')
  assert.equal(spawned.args[1], 'C:/npm/codebuddy.cmd')
  assert.deepEqual(spawned.args.slice(2, 5), ['-p', '--output-format', 'stream-json'])
  assert.equal(spawned.options.cwd, 'C:/repo')
  assert.equal(spawned.options.env.CODEBUDDY_API_KEY, 'sk-test')
  assert.equal(spawned.options.env.CODEBUDDY_BASE_URL, 'https://api.example.com/v1')

  child.stdout.write('{"type":"system","subtype":"init","session_id":"cb-1"}\n')
  child.stdout.end('{"type":"result","subtype":"success","is_error":false}\n')
  await waitFor(() => seen.length === 2)
  // session 绑定从 system/init 回读（resume 续轮的 key）
  assert.equal(thread.id, 'cb-1')
  child.emit('exit', 0, null)
  await consume
})

test('exit code 0 with is_error result resolves normally (A.4: errors via result, not exit code)', async () => {
  const child = makeFakeChild()
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    env: {},
    spawnImpl() { return child },
    platform: 'linux',
  })
  const { events } = await client.startThread().runStreamed('hello')
  const consume = (async () => { for await (const _event of events) {} })()
  // CBC 鉴权失败场景（fixture unauth-stream-json.jsonl）：exit=0 + result.is_error
  child.stdout.end('{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["Authentication required"]}\n')
  child.emit('exit', 0, null)
  await consume // 不抛
})

test('non-zero exit code (CLI crash) propagates an error with stderr detail', async () => {
  const child = makeFakeChild()
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    env: {},
    spawnImpl() { return child },
    platform: 'linux',
  })
  const { events } = await client.startThread().runStreamed('hello')
  const consume = (async () => { for await (const _event of events) {} })()
  child.stderr.write('node:internal error')
  child.stdout.end()
  child.emit('exit', 1, null)
  await assert.rejects(consume, /CodeBuddy CLI exited with code 1: node:internal error/)
})

test('abort signal terminates the owned child tree and surfaces AbortError', async () => {
  const calls = []
  const child = makeFakeChild(777)
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    env: {},
    spawnImpl() { return child },
    execFileImpl(command, args) { calls.push({ command, args }) },
    platform: 'win32',
  })
  const controller = new AbortController()
  const { events } = await client.startThread().runStreamed('hello', { signal: controller.signal })
  const consume = (async () => { for await (const _event of events) {} })()
  controller.abort()
  // A.4 决策⑤：taskkill /t /f 终止进程树
  assert.deepEqual(calls, [{ command: 'taskkill.exe', args: ['/pid', '777', '/t', '/f'] }])
  // 模拟进程树死亡：stdout 管道随进程关闭（真实 taskkill 的行为）
  child.stdout.end()
  child.emit('exit', null, 'SIGTERM')
  await assert.rejects(consume, (err) => err.name === 'AbortError')
})

test('malformed JSON terminates the owned child before propagating the parser error', async () => {
  const calls = []
  const child = makeFakeChild()
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy.cmd',
    env: {},
    spawnImpl() { return child },
    execFileImpl(command, args) { calls.push({ command, args }) },
    platform: 'win32',
  })
  const { events } = await client.startThread().runStreamed('hello')
  const consume = (async () => { for await (const _event of events) {} })()
  child.stdout.end('not-json\n')
  await assert.rejects(consume, /non-JSON stdout/)
  assert.deepEqual(calls, [{ command: 'taskkill.exe', args: ['/pid', '4242', '/t', '/f'] }])
})

test('Windows cancellation terminates only the owned child process tree', () => {
  const calls = []
  const child = { pid: 4242, exitCode: null, killed: false }
  const terminated = terminateOwnedChild(child, {
    platform: 'win32',
    execFileImpl(command, args) { calls.push({ command, args }) },
  })
  assert.equal(terminated, true)
  assert.deepEqual(calls, [{ command: 'taskkill.exe', args: ['/pid', '4242', '/t', '/f'] }])
})

test('image input: --input-format stream-json + CC-style base64 blocks on stdin (A.2)', async () => {
  const B64 = 'iVBORw0KGgo='
  let spawned = null
  const stdinChunks = []
  const child = makeFakeChild()
  child.stdin.on('data', chunk => stdinChunks.push(String(chunk)))
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    env: {},
    spawnImpl(command, args, options) {
      spawned = { command, args, options }
      return child
    },
    platform: 'linux',
  })
  const { events } = await client.startThread().runStreamed([
    { type: 'text', text: '这是什么' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: B64 } },
  ])
  const seen = []
  const consume = (async () => { for await (const event of events) seen.push(event) })()

  // 图片输入：args 加 --input-format stream-json（image-stream.jsonl 实测形态）
  const idx = spawned.args.indexOf('--input-format')
  assert.equal(idx > 0, true)
  assert.equal(spawned.args[idx + 1], 'stream-json')
  const stdinText = stdinChunks.join('')
  const payload = JSON.parse(stdinText.trim())
  assert.equal(payload.type, 'user')
  assert.equal(payload.message.role, 'user')
  assert.deepEqual(payload.message.content[0], { type: 'text', text: '这是什么' })
  assert.deepEqual(payload.message.content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: B64 } })

  child.stdout.end('{"type":"result","subtype":"success","is_error":false}\n')
  child.emit('exit', 0, null)
  await consume
})

test('image input: plain text prompt keeps bare stdin form (no stream-json args)', async () => {
  const spawned = null
  let capturedArgs = []
  const child = makeFakeChild()
  const stdinChunks = []
  child.stdin.on('data', chunk => stdinChunks.push(String(chunk)))
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    env: {},
    spawnImpl(_command, args) { capturedArgs = args; return child },
    platform: 'linux',
  })
  const { events } = await client.startThread().runStreamed('纯文本')
  const consume = (async () => { for await (const _event of events) {} })()
  assert.equal(capturedArgs.includes('--input-format'), false)
  assert.deepEqual(stdinChunks, ['纯文本'])
  child.stdout.end('{"type":"result","subtype":"success","is_error":false}\n')
  child.emit('exit', 0, null)
  await consume
  void spawned
})

test('toContentBlocks: filters malformed image parts and empty text', () => {
  const blocks = toContentBlocks([
    { type: 'text', text: '' },
    { type: 'text', text: 'a' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: '' } }, // data 空 → 丢弃
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'xx' } },
    null,
    'plain-string',
  ])
  assert.deepEqual(blocks, [
    { type: 'text', text: 'a' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'xx' } },
  ])
  // 字符串输入直通 text block
  assert.deepEqual(toContentBlocks('hello'), [{ type: 'text', text: 'hello' }])
})
