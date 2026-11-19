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
  normalizeCodebuddyVersion,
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
    additionalDirectories: true,
  })
})

test('capabilities absent in unrelated help text are false (line-anchored, no false positives)', () => {
  const caps = capabilitiesFromHelp('Usage: foo\n  --print-me\n  --output-formatish\n  resume something here')
  assert.equal(caps.printMode, false)
  assert.equal(caps.streamJson, false)
  assert.equal(caps.resume, false)
})

test('version normalization handles bare semver and prefixed forms', () => {
  assert.equal(normalizeCodebuddyVersion('2.185.0'), '2.185.0')
  assert.equal(normalizeCodebuddyVersion('codebuddy-cli v2.185.0\n'), '2.185.0')
  assert.equal(normalizeCodebuddyVersion(''), '')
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
