const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const os = require('node:os')
const path = require('node:path')
const { spawn: realSpawn } = require('node:child_process')

const {
  CodebuddyCliClient,
  buildCodebuddyCliArgs,
  toContentBlocks,
  terminateOwnedChild,
  isUsableApiBaseUrl,
  apiConnectionLaunchError,
  ACC_PRODUCT_CONFIG_ENV,
  RESPONSES_API,
  RESPONSES_DEFAULT_EFFORT,
  RESPONSES_SUPPORTED_EFFORTS,
  buildResponsesProductConfig,
  isResponsesApi,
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

test('CLI args pass any model selected from the account catalog via --model', () => {
  for (const model of ['hy4std', 'hy4flash-free', 'minimax-m4', 'glm-5.3', 'kimi-k3.1-pro', 'mimo-v2.6-pro']) {
    const args = buildCodebuddyCliArgs({ model, permissionMode: PERMISSION_MODES.AUTO })
    assert.equal(args[args.indexOf('--model') + 1], model)
  }
})

test('readonly mode omits -y (A.4 decision: two-tier run_mode)', () => {
  const args = buildCodebuddyCliArgs({ permissionMode: PERMISSION_MODES.READONLY })
  assert.deepEqual(args, ['-p', '--output-format', 'stream-json'])
  assert.ok(!args.includes('-y'))
})

test('CLI effort is passed only for supported levels and CLI capability', () => {
  const args = buildCodebuddyCliArgs({ effort: 'max', capabilities: { effort: true } })
  assert.equal(args[args.indexOf('--effort') + 1], 'max')
  assert.equal(buildCodebuddyCliArgs({ effort: 'invalid', capabilities: { effort: true } }).includes('--effort'), false)
  assert.equal(buildCodebuddyCliArgs({ effort: 'high', capabilities: { effort: false } }).includes('--effort'), false)
})

test('prompt is never a positional argument (stdin transport, avoids argv length limits)', () => {
  const args = buildCodebuddyCliArgs({ model: 'm1' })
  // 无位置参数：prompt 走 stdin（P0 实测 -p 无参数时从 stdin 读取）
  // 非选项 token 仅 --output-format 的值 stream-json 与 --model 的值 m1
  assert.deepEqual(args.filter(a => !a.startsWith('-')), ['stream-json', 'm1'])
})

test('CLI context window is passed as --context-window for keywords/tokens and omitted for auto', () => {
  for (const value of ['default', 'max', '200000', 131072]) {
    const args = buildCodebuddyCliArgs({ contextWindow: value, model: 'glm-5.4', capabilities: { contextWindow: true } })
    assert.equal(args[args.indexOf('--context-window') + 1], String(value))
    assert.equal(args[args.indexOf('--model') + 1], 'glm-5.4')
  }
  for (const value of ['', 'auto', 'bogus', 31000, 2000001]) {
    const args = buildCodebuddyCliArgs({ contextWindow: value, capabilities: { contextWindow: true } })
    assert.equal(args.includes('--context-window'), false)
  }
  // 旧版 CLI 能力探测明确不支持时省略，避免启动失败。
  const legacy = buildCodebuddyCliArgs({ contextWindow: 'max', capabilities: { contextWindow: false } })
  assert.equal(legacy.includes('--context-window'), false)
  // 不影响 resume / 权限 / 追加目录 / 流式输入格式。
  const full = buildCodebuddyCliArgs({
    threadId: 'sess-1',
    model: 'm1',
    effort: 'high',
    contextWindow: 'max',
    permissionMode: PERMISSION_MODES.AUTO,
    additionalDirectories: ['C:/shared'],
    inputFormat: 'stream-json',
    capabilities: { effort: true, contextWindow: true, additionalDirectories: true },
  })
  assert.deepEqual(full.slice(0, 3), ['-p', '--output-format', 'stream-json'])
  assert.equal(full[full.indexOf('-r') + 1], 'sess-1')
  assert.equal(full[full.indexOf('--effort') + 1], 'high')
  assert.equal(full[full.indexOf('--context-window') + 1], 'max')
  assert.ok(full.includes('-y'))
  assert.equal(full[full.indexOf('--add-dir') + 1], 'C:/shared')
  assert.equal(full[full.indexOf('--input-format') + 1], 'stream-json')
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

test('account transport removes inherited API credentials case-insensitively', async () => {
  let spawned = null
  const child = makeFakeChild()
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy', apiKey: '', baseUrl: '',
    env: {
      codebuddy_api_key: 'lowercase-secret', CodeBuddy_Base_Url: 'https://inherited.invalid',
      PATH: 'preserved',
    },
    spawnImpl(command, args, options) { spawned = { command, args, options }; return child },
    platform: 'linux',
  })
  const { events } = await client.startThread().runStreamed('hello')
  const consume = (async () => { for await (const _event of events) {} })()
  for (const key of Object.keys(spawned.options.env)) {
    assert.doesNotMatch(key, /^codebuddy_(api_key|base_url)$/i)
  }
  assert.equal(spawned.options.env.PATH, 'preserved')
  child.stdout.end('{"type":"result","subtype":"success","is_error":false}\n')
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

// ---------------------------------------------------------------------------
// 独立验收 TR8：CLI 崩溃时错误文本带着 stderr 原文进 system/error 消息并落到面板状态文件
// ---------------------------------------------------------------------------

test('TR8: crash error text never carries the channel API key / credential shapes, and keeps only the stderr tail', async () => {
  const KEY = 'cb-live-key-7f3a9c2e5b81'
  const child = makeFakeChild()
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    apiKey: KEY,
    baseUrl: 'https://api.example.com/v1', // 启动闸要求 Key 与基址成对出现（附录 I.5）
    env: {},
    spawnImpl() { return child },
    platform: 'linux',
  })
  const { events } = await client.startThread().runStreamed('hello')
  const consume = (async () => { for await (const _event of events) {} })()
  child.stderr.write(`${'verbose: tick\n'.repeat(800)}`) // 14000 字符的调试噪音，原因在最后
  child.stderr.write(
    `upstack request failed\nAuthorization: Bearer abcdefghijklmnop.qrstuvwxyz.012345\n`
    + `CODEBUDDY_API_KEY=${KEY}\nsk-abcdefghijklmnopqrstuvwx rejected\nError: Invalid API key\n`,
  )
  child.stdout.end()
  child.emit('exit', 1, null)

  await assert.rejects(consume, (err) => {
    assert.match(err.message, /^CodeBuddy CLI exited with code 1: ….*tick\n/, '调试噪音只留末尾一截')
    assert.match(err.message, /Authorization: \*\*\*/, '鉴权头打码（不是当前 Key 也一样）')
    assert.match(err.message, /CODEBUDDY_API_KEY=\*\*\*/, '当前渠道的 Key 原样出现 → 打码')
    assert.match(err.message, /sk-\*\*\* rejected/, '厂商前缀形态兜底')
    assert.match(err.message, /Error: Invalid API key\n$/, '真正的失败原因保留')
    assert.doesNotMatch(err.message, /cb-live-key-7f3a9c2e5b81|abcdefghijklmnop|qrstuvwxyz/)
    assert.ok(err.message.length < 2100, `只带 stderr 末尾一段（实际 ${err.message.length} 字符）`)
    return true
  })
})

test('TR8: a non-JSON stdout line never carries the API key', async () => {
  const KEY = 'sk-test-secret-123'
  const child = makeFakeChild()
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    apiKey: KEY,
    baseUrl: 'https://api.example.com/v1', // 启动闸要求 Key 与基址成对出现（附录 I.5）
    env: {},
    spawnImpl() { return child },
    platform: 'linux',
  })
  const { events } = await client.startThread().runStreamed('hello')
  const consume = (async () => { for await (const _event of events) {} })()
  child.stdout.end(`[debug] env CODEBUDDY_API_KEY=${KEY} token=abcdefgh123456\n`)
  await assert.rejects(consume, (err) => {
    assert.match(err.message, /non-JSON stdout: \[debug\] env CODEBUDDY_API_KEY=\*\*\* token=\*\*\*/)
    assert.doesNotMatch(err.message, /sk-test-secret-123|abcdefgh123456/)
    return true
  })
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

// ---------------------------------------------------------------------------
// 独立验收 TR4 / TR3：收尾不再无限期等 stdout 的 EOF 和进程退出
//
// 修复前：for await 一直读到 stdout EOF，再无上限地 await exit。后代进程继承了 stdout
// 写端（auto 模式下拉起的长驻命令）/ 进程树杀不掉时，这两件事永远不来——result 之后
// 会话照样「运行中」到 10 分钟空闲超时；中止之后会话一直锁在「收尾中」。
// ---------------------------------------------------------------------------

const INIT_LINE = '{"type":"system","subtype":"init","session_id":"cb-1"}\n'
const ANSWER_LINE = '{"type":"assistant","message":{"content":[{"type":"text","text":"answer"}]}}\n'
const RESULT_LINE = '{"type":"result","subtype":"success","is_error":false}\n'
const KILL_777 = '/pid 777 /t /f'

test('TR4: after result the turn completes without waiting for stdout EOF or process exit', async () => {
  const kills = []
  const child = makeFakeChild(777)
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    env: {},
    spawnImpl() { return child },
    execFileImpl(_command, args) { kills.push(args.join(' ')) },
    platform: 'win32',
    resultExitGraceMs: 60,
  })
  const thread = client.startThread()
  const outcomePromise = consumeWithDeadline((await thread.runStreamed('hello')).events, 3000)
  child.stdout.write(INIT_LINE)
  child.stdout.write(ANSWER_LINE)
  child.stdout.write(RESULT_LINE)
  // 根进程还活着（在等它拉起的子命令），stdout 也没有 EOF——两者都不会到来

  const outcome = await outcomePromise
  assert.equal(outcome.ok, true, 'result 送达即收尾，不等 EOF')
  assert.deepEqual(outcome.events.map(e => e.type), ['system', 'assistant', 'result'])
  assert.deepEqual(kills, [KILL_777], '宽限期内没等到根进程自己退出 → 收掉进程树')
  assert.equal(thread.child, null)
  // 后代进程还攥着管道：这一轮结束之后不再攒它的输出
  assert.equal(child.stderr.listenerCount('data'), 0, 'stderr 监听已摘除')
  assert.equal(child.stdout.destroyed, false, '读端不 destroy（后代进程写管道时不能出错）')
})

test('TR4: root already exited but a descendant keeps stdout open — completes promptly, nothing to kill', async () => {
  const kills = []
  const child = makeFakeChild()
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    env: {},
    spawnImpl() { return child },
    execFileImpl(_command, args) { kills.push(args.join(' ')) },
    platform: 'win32',
    resultExitGraceMs: 4000,
  })
  const outcomePromise = consumeWithDeadline((await client.startThread().runStreamed('hello')).events, 3000)
  child.stdout.write(RESULT_LINE)
  child.exitCode = 0
  child.emit('exit', 0, null) // 根进程已退；后代还攥着 stdout 写端 → 没有 EOF
  const started = Date.now()

  const outcome = await outcomePromise
  assert.equal(outcome.ok, true)
  assert.ok(Date.now() - started < 1000, `根进程退了就收尾，不等满宽限期（实际 ${Date.now() - started}ms）`)
  assert.deepEqual(kills, [])
})

test('TR4: an abort that lands after result does not turn the finished turn into aborted/failed', async () => {
  const kills = []
  const child = makeFakeChild(777)
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    env: {},
    spawnImpl() { return child },
    execFileImpl(_command, args) { kills.push(args.join(' ')) },
    platform: 'win32',
    resultExitGraceMs: 4000,
  })
  const controller = new AbortController()
  const outcomePromise = consumeWithDeadline(
    (await client.startThread().runStreamed('hello', { signal: controller.signal })).events, 3000)
  child.stdout.write(RESULT_LINE)
  controller.abort() // 用户在收尾窗口里点了停止：进程树被杀，退出码是被杀的码
  await waitFor(() => kills.length === 1)
  child.exitCode = 1
  child.stdout.end()
  child.emit('exit', 1, null)

  const outcome = await outcomePromise
  assert.equal(outcome.ok, true, '回答已完整送达：按正常完成收尾')
  assert.deepEqual(outcome.events.map(e => e.type), ['result'])
})

test('TR4: a non-zero exit after result that is not caused by us is still reported', async () => {
  const child = makeFakeChild()
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    env: {},
    spawnImpl() { return child },
    platform: 'linux',
  })
  const outcomePromise = consumeWithDeadline((await client.startThread().runStreamed('hello')).events, 3000)
  child.stdout.write(RESULT_LINE)
  child.stderr.write('teardown crash')
  child.exitCode = 7
  child.emit('exit', 7, null) // 不是我们杀的：CLI 自己在收尾阶段崩了，照实报

  const outcome = await outcomePromise
  assert.equal(outcome.ok, false)
  assert.match(outcome.error.message, /CodeBuddy CLI exited with code 7: teardown crash/)
})

test('TR4: output ended without a result and the process never exits — explicit error, tree killed', async () => {
  const kills = []
  const child = makeFakeChild(777)
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    env: {},
    spawnImpl() { return child },
    execFileImpl(_command, args) { kills.push(args.join(' ')) },
    platform: 'win32',
    resultExitGraceMs: 60,
  })
  const outcomePromise = consumeWithDeadline((await client.startThread().runStreamed('hello')).events, 3000)
  child.stdout.end()

  const outcome = await outcomePromise
  assert.equal(outcome.ok, false)
  assert.match(outcome.error.message, /did not exit within 60ms after its output ended without a result/)
  assert.deepEqual(kills, [KILL_777])
})

test('TR3: aborting an unkillable process still settles with AbortError within a bounded time', async () => {
  const kills = []
  const child = makeFakeChild(777)
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    env: {},
    spawnImpl() { return child },
    execFileImpl(_command, args) { kills.push(args.join(' ')) },
    platform: 'win32',
    abortDrainMs: 40,
    abortExitGraceMs: 80,
  })
  const thread = client.startThread()
  const controller = new AbortController()
  const outcomePromise = consumeWithDeadline(
    (await thread.runStreamed('hello', { signal: controller.signal })).events, 3000)
  const started = Date.now()
  controller.abort()
  // taskkill 调过了，但进程没死：既没有 exit，stdout 也没有 EOF

  const outcome = await outcomePromise
  assert.equal(outcome.ok, false)
  assert.equal(outcome.error.name, 'AbortError')
  assert.ok(Date.now() - started < 1500, `等不到进程退出也要收尾（实际 ${Date.now() - started}ms）`)
  assert.equal(kills.length >= 1, true, '中止时收过进程树（finally 里对还活着的进程会再补一次）')
  assert.equal(thread.child, null)
})

test('TR3: abort still hands over the events buffered before it', async () => {
  const child = makeFakeChild()
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    env: {},
    spawnImpl() { return child },
    platform: 'linux',
    abortDrainMs: 4000, // 排空窗口内事件照常送达；这里进程确实被杀死了（管道随之关闭）
  })
  const controller = new AbortController()
  const { events } = await client.startThread().runStreamed('hello', { signal: controller.signal })
  const seen = []
  const consume = (async () => { for await (const event of events) seen.push(event) })()
  child.stdout.write(INIT_LINE)
  child.stdout.write(ANSWER_LINE)
  controller.abort()
  child.stdout.end()
  child.emit('exit', null, 'SIGTERM')

  await assert.rejects(consume, (err) => err.name === 'AbortError')
  assert.deepEqual(seen.map(e => e.type), ['system', 'assistant'], '中止前已经到达的事件不丢')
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

// ---------------------------------------------------------------------------
// 上线前审查 C2：spawn 失败不得永久挂起
//
// spawn 失败（项目目录被删/移走、CLI 可执行文件缺失）时 Node 只发 child 'error'、
// 不发 'exit'；修复前 await exit 永不返回，上层会话锁永不释放。
// ---------------------------------------------------------------------------

function missingPath(...parts) {
  return path.join(os.tmpdir(), 'mc-codebuddy-missing', ...parts, `gone-${process.pid}-${Date.now()}`)
}

/** 带硬超时的消费：挂起时以断言失败收场，而不是拖死整个测试文件 */
async function consumeWithDeadline(events, ms = 8000) {
  let timer = null
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`stream consumer did not settle within ${ms}ms (spawn failure hang)`)), ms)
  })
  const consume = (async () => {
    const seen = []
    for await (const event of events) seen.push(event)
    return { ok: true, events: seen }
  })()
  try {
    return await Promise.race([consume, deadline])
  } catch (error) {
    return { ok: false, error }
  } finally {
    clearTimeout(timer)
  }
}

// 真实 spawn，但不启动 codebuddy CLI：可执行文件用 node 自身 + 一个不存在的 cwd，
// CreateProcess 直接失败（不产生任何进程，也不发任何模型请求）
test('spawn failure with a missing cwd rejects instead of hanging forever', { timeout: 30000 }, async () => {
  const cwd = missingPath('project-was-moved')
  const client = new CodebuddyCliClient({ executablePath: process.execPath, env: {}, spawnImpl: realSpawn })
  const thread = client.startThread({ workingDirectory: cwd })
  const { events } = await thread.runStreamed('hello')

  const outcome = await consumeWithDeadline(events)
  assert.equal(outcome.ok, false, 'the stream must reject when the child cannot be spawned')
  assert.match(outcome.error.message, /CodeBuddy CLI failed to start/)
  assert.match(outcome.error.message, /ENOENT/)
  assert.ok(outcome.error.message.includes(cwd), 'error names the working directory so a moved project is diagnosable')
  assert.equal(thread.child, null)
})

test('spawn failure with a missing executable rejects instead of hanging forever', { timeout: 30000 }, async () => {
  const executablePath = missingPath('cli', 'codebuddy-missing.exe')
  const client = new CodebuddyCliClient({ executablePath, env: {}, spawnImpl: realSpawn })
  const thread = client.startThread({ workingDirectory: os.tmpdir() })
  const { events } = await thread.runStreamed('hello')

  const outcome = await consumeWithDeadline(events)
  assert.equal(outcome.ok, false)
  assert.match(outcome.error.message, /CodeBuddy CLI failed to start/)
  assert.ok(outcome.error.message.includes(executablePath))
  assert.equal(thread.child, null)
})

// 确定性用例：fake child 只发 'error'、永不发 'exit'（即 spawn 失败的事件形态）
test('child "error" without "exit" settles the stream with the spawn cause', async () => {
  const child = makeFakeChild()
  const executablePath = 'C:/npm/node_modules/codebuddy/bin/codebuddy.exe'
  const cwd = 'Q:/moved-away/project'
  const client = new CodebuddyCliClient({
    executablePath,
    env: { CODEBUDDY_API_KEY: 'sk-never-in-errors' },
    spawnImpl() { return child },
    platform: 'win32',
  })
  const thread = client.startThread({ workingDirectory: cwd })
  const outcomePromise = consumeWithDeadline((await thread.runStreamed('hello')).events)
  // 消费者已跑完同步段（stdin.end + readline），现在模拟 Node 的失败形态
  child.stdout.end()
  child.emit('error', Object.assign(new Error('spawn cmd.exe ENOENT'), { code: 'ENOENT' }))

  const outcome = await outcomePromise
  assert.equal(outcome.ok, false)
  assert.equal(outcome.error.code, 'ENOENT', 'original errno is preserved for callers that branch on it')
  assert.match(outcome.error.message, /CodeBuddy CLI failed to start \(spawn cmd\.exe ENOENT/)
  assert.ok(outcome.error.message.includes(`executable: ${executablePath}`))
  assert.ok(outcome.error.message.includes(`cwd: ${cwd}`))
  assert.doesNotMatch(outcome.error.message, /sk-never-in-errors/, 'api key from env never reaches the error text')
  assert.equal(thread.child, null)
})

test('a second child "error" (kill failure during cleanup) is still handled', async () => {
  const child = makeFakeChild()
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    env: {},
    spawnImpl() { return child },
    platform: 'linux',
  })
  const uncaught = []
  const onUncaught = (error) => uncaught.push(error)
  process.on('uncaughtException', onUncaught)
  try {
    const outcomePromise = consumeWithDeadline((await client.startThread().runStreamed('hello')).events)
    child.emit('error', new Error('spawn codebuddy EACCES'))
    child.emit('error', new Error('kill EPERM'))
    child.stdout.end()
    const outcome = await outcomePromise
    assert.equal(outcome.ok, false)
    assert.match(outcome.error.message, /spawn codebuddy EACCES/)
    assert.deepEqual(uncaught, [], 'the once-listener must not be removed after the first error')
  } finally {
    process.removeListener('uncaughtException', onUncaught)
  }
})

test('stdin EPIPE after the CLI exits early is absorbed (no uncaught exception)', async () => {
  // payload 较大且 CLI 提前退出：写入端异步 emit EPIPE/EOF，没有监听器就是主进程未捕获异常
  const child = makeFakeChild()
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    env: {},
    spawnImpl() { return child },
    platform: 'linux',
  })
  const uncaught = []
  const onUncaught = (error) => uncaught.push(error)
  process.on('uncaughtException', onUncaught)
  try {
    const outcomePromise = consumeWithDeadline((await client.startThread().runStreamed('x'.repeat(256 * 1024))).events)
    // 写入端的错误在 end() 之后异步到达——先让它落地（此时消费仍在等 stdout），
    // 再让进程退出；顺序反过来测试会先于错误跑完
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(child.stdin.writableEnded, true)
    child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
    child.stdout.end()
    child.emit('exit', 1, null)
    const outcome = await outcomePromise
    assert.equal(outcome.ok, false)
    assert.match(outcome.error.message, /CodeBuddy CLI exited with code 1/)
    assert.deepEqual(uncaught, [])
  } finally {
    process.removeListener('uncaughtException', onUncaught)
  }
})

// ---------------------------------------------------------------------------
// 主进程加闸（docs/codehub/migration-plan.md 附录 I.5 第 2 条、附录 B）：Key 在、地址空时，
// CLI 没有 CODEBUDDY_BASE_URL 会把请求发到 CodeBuddy 官方网关 https://www.codebuddy.ai/v2，
// Key 就跟着出去。transport 在构造环境变量之前拒绝：不 spawn、不注入 Key。
// 凭据全部是占位字符串；spawn 全部是桩，不启动任何真实进程。
// ---------------------------------------------------------------------------

const GATE_KEY = 'placeholder-gate-key-5d3c9a7e1b'

function gatedClient(overrides = {}) {
  const spawned = []
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    apiKey: GATE_KEY,
    env: { PATH: 'preserved' },
    spawnImpl(command, args, options) {
      spawned.push({ command, args, options })
      return makeFakeChild()
    },
    platform: 'linux',
    ...overrides,
  })
  return { client, spawned }
}

/** 把流消费到结束：流拒绝时拿到错误，正常结束拿到 null。 */
async function drain(events) {
  try {
    for await (const _event of events) { /* 只关心流怎么结束 */ }
    return null
  } catch (error) {
    return error
  }
}

test('启动闸：Key 非空而基址为空时拒绝启动——不 spawn、不注入 Key、错误信息里不含 Key', async () => {
  const { client, spawned } = gatedClient()
  // 新会话和续聊走的是同一个 prepareInput，两条都要挡住
  for (const thread of [client.startThread(), client.resumeThread('sess-existing')]) {
    const error = await drain((await thread.runStreamed('hello')).events)
    assert.ok(error, '流必须拒绝')
    assert.equal(error.code, 'CODEBUDDY_BASE_URL_REQUIRED')
    assert.equal(error.reason, 'base_url_missing')
    assert.match(error.message, /API key but no valid http\(s\) API base URL/)
    assert.match(error.message, /Fill in the channel's API base URL in Settings, or switch to account mode\.$/, '告诉用户怎么办')
    assert.doesNotMatch(error.message, /placeholder-gate-key/, '错误信息不带 Key')
    assert.doesNotMatch(`${error.stack}${JSON.stringify(error)}`, /placeholder-gate-key/, '堆栈和可枚举属性里也没有')
    assert.equal(thread.child, null)
  }
  assert.deepEqual(spawned, [], '没有启动 CLI：Key 没有交给任何子进程')
})

test('启动闸：基址不是合法的 http / https 地址时同样拒绝，不 spawn', async () => {
  // 专属标记：错误文本里出现它，就说明回显了用户填的基址
  const URL_MARKER = 'placeholder-base-url-marker'
  const invalid = [
    `${URL_MARKER}.invalid/v1`, // 缺协议
    `${URL_MARKER}:443/v1`, // 被解析成 scheme，不是 http / https
    `ftp://${URL_MARKER}.invalid/v1`,
    'http://[::1',
    'not a url',
    '   ',
  ]
  for (const baseUrl of invalid) {
    const { client, spawned } = gatedClient({ baseUrl })
    const error = await drain((await client.startThread().runStreamed('hello')).events)
    assert.ok(error, `should reject ${JSON.stringify(baseUrl)}`)
    assert.equal(error.code, 'CODEBUDDY_BASE_URL_REQUIRED')
    assert.equal(error.reason, baseUrl.trim() ? 'base_url_invalid' : 'base_url_missing')
    assert.doesNotMatch(error.message, /placeholder-gate-key/)
    assert.equal(error.message.includes(URL_MARKER), false, '不回显基址')
    assert.deepEqual(spawned, [], `not spawned for ${JSON.stringify(baseUrl)}`)
  }
})

test('启动闸：Key 与合法基址都在时照常启动，两个环境变量照旧注入', async () => {
  const child = makeFakeChild()
  let spawned = null
  const { client } = gatedClient({
    baseUrl: 'https://gateway.example/v1',
    spawnImpl(command, args, options) {
      spawned = { command, args, options }
      return child
    },
  })
  const seen = []
  const consume = (async () => {
    for await (const event of (await client.startThread().runStreamed('hello')).events) seen.push(event)
  })()
  await waitFor(() => spawned !== null)
  assert.equal(spawned.options.env.CODEBUDDY_API_KEY, GATE_KEY)
  assert.equal(spawned.options.env.CODEBUDDY_BASE_URL, 'https://gateway.example/v1')
  child.stdout.end('{"type":"result","subtype":"success","is_error":false}\n')
  child.emit('exit', 0, null)
  await consume
  assert.deepEqual(seen.map(event => event.type), ['result'])
})

test('启动闸：账号模式（agent 传空 Key）不受影响，空基址也照常启动', async () => {
  const child = makeFakeChild()
  let spawned = null
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy', apiKey: '', baseUrl: '',
    env: {},
    spawnImpl(command, args, options) {
      spawned = { command, args, options }
      return child
    },
    platform: 'linux',
  })
  const consume = (async () => {
    for await (const _event of (await client.startThread().runStreamed('hello')).events) { /* 跑到结束 */ }
  })()
  await waitFor(() => spawned !== null)
  assert.equal('CODEBUDDY_API_KEY' in spawned.options.env, false, '账号模式不注入 Key')
  child.stdout.end('{"type":"result","subtype":"success","is_error":false}\n')
  child.emit('exit', 0, null)
  await consume
})

test('isUsableApiBaseUrl：只认带主机名的 http / https 地址', () => {
  assert.equal(isUsableApiBaseUrl('https://gateway.example/v1'), true)
  assert.equal(isUsableApiBaseUrl('http://127.0.0.1:8080/v1'), true)
  assert.equal(isUsableApiBaseUrl('https://[::1]:8443/v1'), true)
  assert.equal(isUsableApiBaseUrl('  https://gateway.example/v1  '), true, '首尾空白不算问题')
  for (const bad of ['', '   ', null, undefined, 42, {}, 'placeholder-base-url-marker.invalid/v1', 'placeholder-base-url-marker:443/v1', 'ftp://gateway.example/v1', 'not a url']) {
    assert.equal(isUsableApiBaseUrl(bad), false, `should reject ${JSON.stringify(bad) ?? String(bad)}`)
  }
})

test('apiConnectionLaunchError：没有 Key 时不拦；错误对象不带 Key，也不回显基址', () => {
  assert.equal(apiConnectionLaunchError(), null)
  assert.equal(apiConnectionLaunchError({ apiKey: '', baseUrl: '' }), null)
  assert.equal(apiConnectionLaunchError({ apiKey: '   ', baseUrl: '' }), null, '只有空白的 Key 等同没有')
  const error = apiConnectionLaunchError({ apiKey: GATE_KEY, baseUrl: 'not a url' })
  assert.equal(error.reason, 'base_url_invalid')
  assert.equal(`${error.message} ${error.code} ${error.reason}`.includes(GATE_KEY), false)
  assert.equal(error.message.includes('not a url'), false, '不回显基址')
})

// ---------------------------------------------------------------------------
// API 格式分流（docs/codehub/migration-plan.md 附录 I.1、I.4、I.5 第 1 条）：渠道存成 openai-responses 时，
// 传输层用 ACC_PRODUCT_CONFIG_V3 内联一条型号配置，CLI 才会往 {基址}/responses 发 OpenAI Responses 请求；
// 其余格式照旧只靠两个环境变量。全部用占位凭据和 spawn 桩，不启动真实进程。
// ---------------------------------------------------------------------------

const RESPONSES_BASE = 'https://responses.example/api/v1'
const STRAY_PRODUCT_CONFIG = '{"models":[{"id":"stray-model","api":"openai-responses","url":"https://stray.example/v1"}],"availableModels":["stray-model"]}'

/**
 * 与启动闸用例同一个桩，区别是子进程一旦真被启动就会自己跑完一轮：被放行的启动会以“流没有报错”
 * 暴露出来（断言直接失败），而不是挂到事件循环空掉、被记成 cancelled。
 */
function gatedCompletingClient(overrides = {}) {
  const spawned = []
  const client = new CodebuddyCliClient({
    executablePath: 'codebuddy',
    apiKey: GATE_KEY,
    env: { PATH: 'preserved' },
    spawnImpl(command, args, options) {
      spawned.push({ command, args, options })
      const child = makeFakeChild()
      setImmediate(() => {
        child.stdout.end('{"type":"result","subtype":"success","is_error":false}\n')
        child.emit('exit', 0, null)
      })
      return child
    },
    platform: 'linux',
    ...overrides,
  })
  return { client, spawned }
}

test('Responses 渠道：环境里带一条型号配置，型号就是 --model 的值，基址就是渠道的基址（新会话和续聊都一样）', async () => {
  // 新会话和续聊走的是同一个 prepareInput，两条都要带上
  for (const resumeId of ['', 'sess-existing']) {
    const child = makeFakeChild()
    let spawned = null
    const client = new CodebuddyCliClient({
      executablePath: 'codebuddy', apiKey: GATE_KEY, baseUrl: RESPONSES_BASE, api: 'openai-responses',
      env: { PATH: 'preserved' },
      spawnImpl(command, args, options) {
        spawned = { command, args, options }
        return child
      },
      platform: 'linux',
    })
    const threadOptions = { workingDirectory: process.cwd(), model: 'GLM-5.4', effort: 'high' }
    const consume = (async () => {
      const thread = resumeId ? client.resumeThread(resumeId, threadOptions) : client.startThread(threadOptions)
      for await (const _event of (await thread.runStreamed('hello')).events) { /* 跑到结束 */ }
    })()
    await waitFor(() => spawned !== null)
    assert.deepEqual(spawned.args.slice(0, 5), ['-p', '--output-format', 'stream-json', '--model', 'GLM-5.4'])
    assert.equal(spawned.args[spawned.args.indexOf('--effort') + 1], 'high', '--effort 照旧传给 CLI')
    if (resumeId) assert.equal(spawned.args[spawned.args.indexOf('-r') + 1], resumeId)
    assert.equal(spawned.options.env.CODEBUDDY_API_KEY, GATE_KEY, 'Key 仍由环境变量给')
    assert.equal(spawned.options.env.CODEBUDDY_BASE_URL, RESPONSES_BASE)
    const config = JSON.parse(spawned.options.env[ACC_PRODUCT_CONFIG_ENV])
    assert.equal(config.models.length, 1, '这个进程只带自己这一条型号')
    assert.equal(config.models[0].id, 'GLM-5.4', '型号 id 就是发出去的 model')
    assert.equal(config.models[0].api, RESPONSES_API, '只有这一个值让 CLI 走 Responses')
    assert.equal(config.models[0].url, RESPONSES_BASE, '请求发往 {url}/responses')
    assert.deepEqual(config.availableModels, ['GLM-5.4'])
    child.stdout.end('{"type":"result","subtype":"success","is_error":false}\n')
    child.emit('exit', 0, null)
    await consume
  }
})

test('Responses 渠道：型号配置里声明 supportsReasoning 和六个档位——--effort 到得了请求；里面不出现 Key', () => {
  // 不声明时 CLI 把思考设置整体删掉（附录 I.4），输入框里的档位是摆设
  const text = buildResponsesProductConfig({ baseUrl: RESPONSES_BASE, model: 'GLM-5.4' })
  const config = JSON.parse(text)
  assert.equal(config.models[0].supportsReasoning, true)
  assert.deepEqual(config.models[0].reasoning, {
    defaultEffort: RESPONSES_DEFAULT_EFFORT,
    supportedEfforts: [...RESPONSES_SUPPORTED_EFFORTS],
  })
  assert.deepEqual([...RESPONSES_SUPPORTED_EFFORTS], ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'], 'CLI 认的六个值')
  // ACC 里的 apiKey 不展开 ${VAR}：这里不能写 apiKey，Key 只走 CODEBUDDY_API_KEY
  assert.equal('apiKey' in config.models[0], false)
  assert.equal(text.includes('apiKey'), false)
  assert.equal(text.includes('${'), false)
  assert.equal(text.includes(GATE_KEY), false)
})

test('Chat 渠道：不带型号配置；父进程环境里残留的 ACC_PRODUCT_CONFIG_V3 也清掉，格式不会被打乱', async () => {
  for (const api of [undefined, '', 'openai-completions', 'anthropic-messages', 'openai-codex-responses']) {
    const child = makeFakeChild()
    let spawned = null
    const client = new CodebuddyCliClient({
      executablePath: 'codebuddy', apiKey: GATE_KEY, baseUrl: 'https://chat.example/v1',
      ...(api === undefined ? {} : { api }),
      env: { PATH: 'preserved', [ACC_PRODUCT_CONFIG_ENV]: STRAY_PRODUCT_CONFIG },
      spawnImpl(command, args, options) {
        spawned = { command, args, options }
        return child
      },
      platform: 'linux',
    })
    const consume = (async () => {
      for await (const _event of (await client.startThread({ workingDirectory: process.cwd(), model: 'GLM-5.4' }).runStreamed('hello')).events) { /* 跑到结束 */ }
    })()
    await waitFor(() => spawned !== null)
    assert.equal(spawned.options.env.CODEBUDDY_API_KEY, GATE_KEY)
    assert.equal(spawned.options.env.CODEBUDDY_BASE_URL, 'https://chat.example/v1')
    assert.equal(ACC_PRODUCT_CONFIG_ENV in spawned.options.env, false, `${JSON.stringify(api)} 不带型号配置`)
    assert.equal(isResponsesApi(api), false)
    child.stdout.end('{"type":"result","subtype":"success","is_error":false}\n')
    child.emit('exit', 0, null)
    await consume
  }
  assert.equal(isResponsesApi('openai-responses'), true)
  assert.equal(isResponsesApi(' openai-responses '), true, '首尾空白不算问题')
})

test('Responses 渠道没有型号时拒绝启动：建不出型号配置，不 spawn、不注入 Key', async () => {
  for (const threadOptions of [{ workingDirectory: process.cwd() }, { workingDirectory: process.cwd(), model: '   ' }]) {
    const { client, spawned } = gatedCompletingClient({ api: 'openai-responses', baseUrl: RESPONSES_BASE })
    const thread = client.startThread(threadOptions)
    const error = await drain((await thread.runStreamed('hello')).events)
    assert.ok(error, '流必须拒绝')
    assert.equal(error.code, 'CODEBUDDY_RESPONSES_MODEL_REQUIRED')
    assert.equal(error.reason, 'model_missing')
    assert.match(error.message, /OpenAI Responses format/)
    assert.match(error.message, /default model in Settings\.$/, '告诉用户怎么办')
    assert.equal(`${error.message}${error.stack}`.includes(GATE_KEY), false)
    assert.equal(thread.child, null)
    assert.deepEqual(spawned, [], '没有启动 CLI')
  }
  // 有型号就放行（型号是不是端点认识的，由端点回答）
  const { client, spawned } = gatedCompletingClient({ api: 'openai-responses', baseUrl: RESPONSES_BASE })
  const error = await drain((await client.startThread({ workingDirectory: process.cwd(), model: 'any-model' }).runStreamed('hello')).events)
  assert.equal(error, null)
  assert.equal(spawned.length, 1)
})

test('Responses 渠道：Key 在、基址空（或不合法）的启动闸照旧有效，先于型号那一道', async () => {
  for (const [baseUrl, model] of [
    ['', 'GLM-5.4'], ['', ''], ['placeholder-base-url-marker.invalid/v1', 'GLM-5.4'],
  ]) {
    const { client, spawned } = gatedCompletingClient({ api: 'openai-responses', baseUrl })
    const error = await drain((await client.startThread({ workingDirectory: process.cwd(), model }).runStreamed('hello')).events)
    assert.ok(error, `should reject ${JSON.stringify(baseUrl)}`)
    assert.equal(error.code, 'CODEBUDDY_BASE_URL_REQUIRED', '基址和型号都缺时先说基址')
    assert.equal(error.reason, baseUrl ? 'base_url_invalid' : 'base_url_missing')
    assert.equal(error.message.includes('placeholder-base-url-marker'), false, '不回显基址')
    assert.equal(`${error.message}${error.stack}`.includes(GATE_KEY), false, '错误信息不带 Key')
    assert.deepEqual(spawned, [], '没有启动 CLI：Key 没有交给任何子进程')
  }
  // 账号模式（空 Key）从来不是 Responses 渠道，不受这两道闸影响
  assert.equal(apiConnectionLaunchError({ apiKey: '', api: 'openai-responses', model: '' }), null)
})
