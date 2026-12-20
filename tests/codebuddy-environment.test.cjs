const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

const {
  findCodebuddyCommandInPath,
  isExecutableHealthy,
  __test__,
} = require('../packages/agent/electron/codebuddy/environment')
const {
  capabilitiesFromHelp,
  clearCodebuddyCliCapabilitiesCache,
  getCodebuddyCliCapabilities,
  missingRequiredCapabilities,
  normalizeCodebuddyVersion,
  probeCodebuddyCliCapabilities,
  INCOMPATIBLE_CACHE_TTL_MS,
} = require('../packages/agent/electron/codebuddy/cliCapabilities')
const { CODEBUDDY_CHANNELS, ALL_CHANNELS } = require('../packages/agent/shared/ipcChannels')

// ---------------------------------------------------------------------------
// A. PATH scanning（参照 codex environment 探测语义）
// ---------------------------------------------------------------------------

test('win32 PATH scan looks for codebuddy and cbc shims/executables in order', () => {
  const seen = []
  const isHealthy = (candidate) => {
    seen.push(path.basename(candidate))
    return candidate.endsWith('codebuddy.cmd')
  }
  const env = { PATH: ['C:\\npm-global', 'C:\\tools'].join(path.delimiter) }
  const found = findCodebuddyCommandInPath(env, 'win32', isHealthy)
  assert.equal(found, path.join('C:\\npm-global', 'codebuddy.cmd'))
  // 候选名单覆盖官方双命令（codebuddy/cbc）
  assert.deepEqual(__test__.getCandidateNames('win32'), [
    'codebuddy.cmd', 'codebuddy.exe', 'codebuddy.bat', 'cbc.cmd', 'cbc.exe', 'cbc.bat',
  ])
  assert.deepEqual(__test__.getCandidateNames('linux'), ['codebuddy', 'cbc'])
  assert.ok(seen[0] === 'codebuddy.cmd')
})

test('posix PATH scan falls through directories until a healthy candidate', () => {
  const isHealthy = (candidate) => candidate.replaceAll('\\', '/') === '/usr/local/bin/codebuddy'
  const envValue = ['/opt/bin', '/usr/local/bin'].join(path.delimiter)
  const found = findCodebuddyCommandInPath({ PATH: envValue }, 'linux', isHealthy)
  assert.ok(found, 'found a candidate')
  assert.equal(found.replaceAll('\\', '/'), '/usr/local/bin/codebuddy')
})

test('missing executable is never healthy', () => {
  assert.equal(isExecutableHealthy('', {}), false)
  assert.equal(isExecutableHealthy('Z:/does/not/exist.cmd', {}), false)
})

// ---------------------------------------------------------------------------
// B. Capabilities（真实 --help 文案锁定，CLI v2.185.0）
// ---------------------------------------------------------------------------

const REAL_HELP_SNIPPET = `
Options:
  -p, --print                                      Print response and exit (useful for pipes) (default: false)
  --output-format <format>                         Output format for --print: "text" (default), "json" (one final result) or "stream-json" (streamed in real time) (default: "text")
  -y, --dangerously-skip-permissions               Bypass permission prompts (HIGH/CRITICAL still ask).
  -r, --resume [sessionId]                         Resume a conversation - provide a session ID
  --model <model>                                  Model for the current session.
  --effort <level>                                 Reasoning effort level (minimal, low, medium, high, xhigh, max)
  --add-dir <directories...>                       Extra directories that tools may access
`

test('capabilities parse from real v2.185.0 help text', () => {
  const caps = capabilitiesFromHelp(REAL_HELP_SNIPPET)
  assert.deepEqual(caps, {
    printMode: true,
    streamJson: true,
    resume: true,
    skipPermissions: true,
    model: true,
    effort: true,
    additionalDirectories: true,
    contextWindow: false,
  })
})

test('capabilities detect --context-window when the CLI help advertises it', () => {
  const caps = capabilitiesFromHelp(`${REAL_HELP_SNIPPET}  --context-window <auto|default|max|tokens>       Context window budget capped by the model remote limit\n`)
  assert.equal(caps.contextWindow, true)
  assert.equal(caps.effort, true)
})

test('capabilities absent in unrelated help text are false (line-anchored, no false positives)', () => {
  const caps = capabilitiesFromHelp('Usage: foo\n  --print-me\n  --output-formatish\n  resume something here')
  assert.equal(caps.printMode, false)
  assert.equal(caps.streamJson, false)
  assert.equal(caps.resume, false)
  assert.equal(caps.contextWindow, false)
})

test('version normalization handles bare semver and prefixed forms', () => {
  assert.equal(normalizeCodebuddyVersion('2.185.0'), '2.185.0')
  assert.equal(normalizeCodebuddyVersion('codebuddy-cli v2.185.0\n'), '2.185.0')
  assert.equal(normalizeCodebuddyVersion(''), '')
})

// ---------------------------------------------------------------------------
// B2. 上线前审查 D7：能力探测不硬匹配 + 不兼容提示 + 不兼容结果不永久缓存
// ---------------------------------------------------------------------------

test('D7: option order, separators, argument placeholders and line endings do not matter', () => {
  const variants = [
    // 长短名顺序互换
    'Options:\n  --print, -p    Print response and exit\n  --output-format <format>   Output format\n  --resume, -r [sessionId]   Resume a conversation',
    // 没有短名 / 没有长名
    'Options:\n  --print   Print\n  --output-format   Output\n  --resume   Resume',
    'Options:\n  -p   Print\n  --output-format <format>   Output\n  -r   Resume',
    // 参数占位符形态：<x> / [x] / =x / 无
    'Options:\n  -p,--print\n  --output-format=[format]\n  -r --resume=<sessionId>',
    'Options:\n  -p | --print   Print\n  --output-format [format...]   Output\n  -r, --resume   Resume',
    // CRLF + Tab 缩进 + 尾部逗号
    'Options:\r\n\t-p, --print,\tPrint\r\n\t--output-format\tOutput\r\n\t-r, --resume\tResume\r\n',
    // 驼峰 / 下划线同义的 output-format
    'Options:\n  -p, --print\n  --outputFormat <format>\n  -r, --resume [id]',
    'Options:\n  -p, --print\n  --output_format <format>\n  -r, --resume [id]',
  ]
  for (const [i, text] of variants.entries()) {
    const caps = capabilitiesFromHelp(text)
    assert.equal(caps.printMode, true, `variant ${i}: printMode`)
    assert.equal(caps.streamJson, true, `variant ${i}: streamJson`)
    assert.equal(caps.resume, true, `variant ${i}: resume`)
  }
})

test('D7: tolerant matching still refuses options that only look similar', () => {
  const negatives = [
    // 修复前后都必须是 false
    'Usage: foo\n  --print-me\n  --output-formatish\n  resume something here',
    // 描述文字里提到别的选项不算定义
    'Options:\n  --verbose    verbose output for --print\n  --log-format <format>   uses --output-format internally\n  --continue   alias of --resume',
    // 相近但不同的选项名
    'Options:\n  --printer <name>\n  --output-formats <list>\n  --resume-session <id>\n  --printers',
    // 同字母短名属于别的选项（长名不是 print / resume）
    'Options:\n  -p, --provider <name>\n  --output-json   Output\n  -r, --retries <n>\n  --resume-not-here',
    // 普通句子里出现的 flag
    'Use -p to print. Pass --output-format stream-json and -r <id> to resume.',
  ]
  for (const [i, text] of negatives.entries()) {
    const caps = capabilitiesFromHelp(text)
    assert.equal(caps.printMode, false, `negative ${i}: printMode\n${text}`)
    assert.equal(caps.streamJson, false, `negative ${i}: streamJson\n${text}`)
    assert.equal(caps.resume, false, `negative ${i}: resume\n${text}`)
  }
})

test('D7: a help text where only some of the required options exist reports exactly the missing ones', () => {
  const text = 'Options:\n  --output-format <format>   Output format\n  --model <model>   Model'
  const caps = capabilitiesFromHelp(text)
  assert.equal(caps.printMode, false)
  assert.equal(caps.streamJson, true)
  assert.equal(caps.resume, false)
  assert.deepEqual(missingRequiredCapabilities(caps), ['-p/--print', '-r/--resume'])
  assert.deepEqual(missingRequiredCapabilities(capabilitiesFromHelp(REAL_HELP_SNIPPET)), [])
  assert.deepEqual(missingRequiredCapabilities({}), ['-p/--print', '--output-format', '-r/--resume'])
  assert.deepEqual(missingRequiredCapabilities(), ['-p/--print', '--output-format', '-r/--resume'])
})

/** 假的 execFile：按参数回放 --version / --help 输出 */
function makeFakeExec({ version, help, fail }) {
  const calls = []
  const execFileImpl = (command, args, _opts, callback) => {
    calls.push(args)
    if (fail) { setImmediate(() => callback(new Error(fail))) ; return }
    setImmediate(() => callback(null, args.includes('--help') ? help : version, ''))
  }
  return { execFileImpl, calls }
}

test('D7: probe result carries version + missing flags; incompatible probe is not cached forever', async () => {
  clearCodebuddyCliCapabilitiesCache()
  const oldHelp = 'Options:\n  -p, --print   Print\n  --output-format <format>   Output'
  const fake = makeFakeExec({ version: '1.2.3\n', help: oldHelp })
  const probed = await probeCodebuddyCliCapabilities('C:/fake/old-codebuddy.cmd', { execFileImpl: fake.execFileImpl })
  assert.equal(probed.version, '1.2.3')
  assert.equal(probed.compatible, false)
  assert.deepEqual(probed.missing, ['-r/--resume'])

  // 可注入时钟：不兼容结果到期后重新探测（CLI 升级后无需重启应用）
  let clock = 1_000_000
  const now = () => clock
  // fake.calls 已有 2 次（上面 probeCodebuddyCliCapabilities 的 --version / --help）
  assert.equal((await getCodebuddyCliCapabilities('C:/fake/ttl-codebuddy.cmd', { execFileImpl: fake.execFileImpl, now })).compatible, false)
  assert.equal(fake.calls.length, 4)
  assert.equal((await getCodebuddyCliCapabilities('C:/fake/ttl-codebuddy.cmd', { execFileImpl: fake.execFileImpl, now })).compatible, false)
  assert.equal(fake.calls.length, 4, 'TTL 内复用缓存')

  clock += INCOMPATIBLE_CACHE_TTL_MS - 1
  await getCodebuddyCliCapabilities('C:/fake/ttl-codebuddy.cmd', { execFileImpl: fake.execFileImpl, now })
  assert.equal(fake.calls.length, 4, 'TTL 将满未满：仍复用')

  clock += 2
  const upgraded = makeFakeExec({ version: '2.185.0', help: REAL_HELP_SNIPPET })
  const after = await getCodebuddyCliCapabilities('C:/fake/ttl-codebuddy.cmd', { execFileImpl: upgraded.execFileImpl, now })
  assert.equal(fake.calls.length, 4, '过期后不再用旧的 execFileImpl（重新探测走新实例）')
  assert.equal(upgraded.calls.length, 2, 'TTL 过后重新探测')
  assert.equal(after.compatible, true)
  assert.equal(after.version, '2.185.0')
  assert.deepEqual(after.missing, [])

  // 兼容结果继续长期缓存
  clock += 10 * INCOMPATIBLE_CACHE_TTL_MS
  await getCodebuddyCliCapabilities('C:/fake/ttl-codebuddy.cmd', { execFileImpl: upgraded.execFileImpl, now })
  assert.equal(upgraded.calls.length, 2, '兼容结果不过期')

  // 并发调用共享同一次探测
  await Promise.all([
    getCodebuddyCliCapabilities('C:/fake/once-codebuddy.cmd', { execFileImpl: upgraded.execFileImpl, now }),
    getCodebuddyCliCapabilities('C:/fake/once-codebuddy.cmd', { execFileImpl: upgraded.execFileImpl, now }),
  ])
  assert.equal(upgraded.calls.length, 4, '并发两次调用只探测一次（2 次子进程）')

  // 探测失败不缓存（既有语义不变）
  const broken = makeFakeExec({ fail: 'ENOENT' })
  const exe = 'C:/fake/broken-codebuddy.cmd'
  await assert.rejects(getCodebuddyCliCapabilities(exe, { execFileImpl: broken.execFileImpl, now }), /ENOENT/)
  await assert.rejects(getCodebuddyCliCapabilities(exe, { execFileImpl: broken.execFileImpl, now }), /ENOENT/)
  assert.equal(broken.calls.length, 4, '每次都重试')
  await assert.rejects(getCodebuddyCliCapabilities('', { execFileImpl: broken.execFileImpl, now }), /executable path is required/)
  clearCodebuddyCliCapabilitiesCache()
})

// ---------------------------------------------------------------------------
// C. IPC channels（命名约定 codebuddy:<verb>-<noun>）
// ---------------------------------------------------------------------------

test('codebuddy channels follow the codebuddy:<verb>-<noun> naming convention', () => {
  const names = Object.values(CODEBUDDY_CHANNELS)
  assert.ok(names.length >= 20, 'P1 closed-loop channel set present')
  for (const name of names) {
    assert.match(name, /^codebuddy:[a-z]+(-[a-z]+)*$/, `channel name ${name} violates convention`)
  }
  // P1 闭环必备通道
  for (const key of ['CHECK_ENVIRONMENT', 'AGENT_QUERY', 'AGENT_ABORT', 'AGENT_DONE', 'AGENT_MESSAGE', 'AGENT_METRICS', 'SCAN_SESSIONS', 'GET_API_CONFIG', 'SET_API_CONFIG']) {
    assert.ok(CODEBUDDY_CHANNELS[key], `channel ${key} defined`)
  }
})

test('codebuddy channels are registered in ALL_CHANNELS without collisions', () => {
  const names = Object.values(CODEBUDDY_CHANNELS)
  for (const name of names) {
    assert.ok(ALL_CHANNELS.has(name), `${name} in ALL_CHANNELS`)
  }
  const codexNames = new Set(Object.values(require('../packages/agent/shared/ipcChannels').CODEX_CHANNELS))
  for (const name of names) {
    assert.ok(!codexNames.has(name), `${name} must not collide with codex channels`)
  }
})
