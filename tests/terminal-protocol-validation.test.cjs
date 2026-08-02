'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')

const {
  PROTOCOL_VERSION,
  LIMITS,
  TerminalProtocolError,
  validateHostCommand,
  validateHostEvent,
} = require('../electron/terminal/terminalHostProtocol')
const { validateCwd, validateWorkspaceKey, validateRequestId, sanitizeExternalUrl } = require('../electron/terminal/terminalValidation')
const { resolveShellCandidates, buildTerminalEnv } = require('../electron/terminal/shellResolver')

function codeOf(fn) {
  try {
    fn()
  } catch (err) {
    assert.ok(err instanceof TerminalProtocolError, `expected TerminalProtocolError, got ${err}`)
    return err.code
  }
  throw new Error('expected throw')
}

const BASE = { version: PROTOCOL_VERSION, hostEpoch: 1 }

test('validateHostCommand: create 正常化并丢弃多余字段', () => {
  const command = validateHostCommand({
    ...BASE,
    type: 'create',
    terminalId: 'term-1',
    cwd: 'D:/repo',
    cols: 80,
    rows: 24,
    shellCandidates: [{ shell: 'powershell.exe', label: 'PowerShell', args: [], evil: 1 }],
    extra: 'drop-me',
  })
  assert.equal(command.type, 'create')
  assert.equal(command.extra, undefined)
  assert.deepEqual(command.shellCandidates, [{ shell: 'powershell.exe', label: 'PowerShell', args: [] }])
})

test('validateHostCommand: version 不符 / 未知类型 / 非对象被拒绝', () => {
  assert.equal(codeOf(() => validateHostCommand({ ...BASE, version: 99, type: 'kill', terminalId: 't' })), 'version')
  assert.equal(codeOf(() => validateHostCommand({ ...BASE, type: 'exec', terminalId: 't' })), 'schema')
  assert.equal(codeOf(() => validateHostCommand(null)), 'schema')
})

test('validateHostCommand: cols/rows 边界与 data 上限', () => {
  const resize = over => validateHostCommand({ ...BASE, type: 'resize', terminalId: 't', cols: over.cols, rows: over.rows })
  assert.equal(codeOf(() => resize({ cols: 0, rows: 24 })), 'schema')
  assert.equal(codeOf(() => resize({ cols: LIMITS.MAX_COLS + 1, rows: 24 })), 'schema')
  assert.equal(codeOf(() => resize({ cols: 80, rows: 1.5 })), 'schema')
  assert.equal(codeOf(() => validateHostCommand({
    ...BASE, type: 'write', terminalId: 't', data: 'x'.repeat(LIMITS.MAX_WRITE_CHARS + 1),
  })), 'schema')
  // A1-6：终端输入/输出可能合法携带 NUL（粘贴/二进制输出）——只卡类型与
  // 长度，不因单个字节丢弃整块数据
  assert.equal(validateHostCommand({ ...BASE, type: 'write', terminalId: 't', data: 'a\0b' }).data, 'a\0b')
})

test('validateHostCommand: create 必须有合法 shellCandidates', () => {
  assert.equal(codeOf(() => validateHostCommand({
    ...BASE, type: 'create', terminalId: 't', cwd: 'D:/x', cols: 80, rows: 24, shellCandidates: [],
  })), 'schema')
  assert.equal(codeOf(() => validateHostCommand({
    ...BASE, type: 'create', terminalId: 't', cwd: 'D:/x', cols: 80, rows: 24,
    shellCandidates: [{ shell: '', label: 'x' }],
  })), 'schema')
})

test('validateHostEvent: seq/exitCode/data 校验', () => {
  assert.equal(codeOf(() => validateHostEvent({ ...BASE, type: 'data', terminalId: 't', seq: 0, data: 'x' })), 'schema')
  assert.equal(codeOf(() => validateHostEvent({
    ...BASE, type: 'data', terminalId: 't', seq: 1, data: 'x'.repeat(LIMITS.MAX_DATA_CHARS + 1),
  })), 'schema')
  // A1-6：data 事件携带 NUL（二进制输出）不被整块丢弃，长度校验仍生效
  assert.equal(validateHostEvent({ ...BASE, type: 'data', terminalId: 't', seq: 1, data: 'a\0b\x1b' }).data, 'a\0b\x1b')
  const exit = validateHostEvent({ ...BASE, type: 'exit', terminalId: 't', exitCode: null, signal: '' })
  assert.equal(exit.exitCode, null)
  const spawned = validateHostEvent({ ...BASE, type: 'spawned', terminalId: 't', shell: 'powershell.exe', label: 'PowerShell', pid: 12 })
  assert.equal(spawned.pid, 12)
})

test('validateCwd: 目录通过，文件/不存在/NUL 拒绝', () => {
  const fsImpl = {
    statSync(p) {
      if (p.includes('MISSING')) throw new Error('ENOENT')
      return { isDirectory: () => !p.includes('file') }
    },
  }
  const resolved = validateCwd('D:/repo/docs', { fsImpl })
  assert.ok(resolved.replace(/\\/g, '/').endsWith('D:/repo/docs'))
  assert.equal(codeOf(() => validateCwd('D:/repo/file.md', { fsImpl })), 'cwd-invalid')
  assert.equal(codeOf(() => validateCwd('D:/MISSING', { fsImpl })), 'cwd-invalid')
  assert.equal(codeOf(() => validateCwd('D:/repo\0x', { fsImpl })), 'cwd-invalid')
  assert.equal(codeOf(() => validateCwd('', { fsImpl })), 'cwd-invalid')
})

test('validateWorkspaceKey / validateRequestId 边界', () => {
  assert.equal(validateWorkspaceKey('ws-abc'), 'ws-abc')
  assert.equal(codeOf(() => validateWorkspaceKey('')), 'workspace-key')
  assert.equal(codeOf(() => validateWorkspaceKey('k'.repeat(LIMITS.MAX_WORKSPACE_KEY_CHARS + 1))), 'workspace-key')
  assert.equal(validateRequestId('req-1'), 'req-1')
  assert.equal(codeOf(() => validateRequestId(null)), 'request-id')
})

test('resolveShellCandidates: Windows pwsh 优先，posix $SHELL 去重', () => {
  const win = resolveShellCandidates({ platform: 'win32', env: {} })
  assert.deepEqual(win.map(c => c.shell), ['pwsh.exe', 'powershell.exe'])
  const posix = resolveShellCandidates({ platform: 'darwin', env: { SHELL: '/bin/zsh' } })
  assert.deepEqual(posix.map(c => c.shell), ['/bin/zsh', '/bin/bash'])
  const noShell = resolveShellCandidates({ platform: 'linux', env: {} })
  assert.deepEqual(noShell.map(c => c.shell), ['/bin/zsh', '/bin/bash'])
})

test('buildTerminalEnv: 只含 allowlist + D2 BROWSER=none，绝不透传 provider/API key', () => {
  const win = buildTerminalEnv({
    platform: 'win32',
    sourceEnv: {
      Path: 'C:\\Windows\\system32',
      SYSTEMROOT: 'C:\\Windows',
      UserProfile: 'C:\\Users\\x',
      TMP: 'C:\\Users\\x\\AppData\\Local\\Temp',
      LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local',
      ANTHROPIC_API_KEY: 'sk-secret',
      CODEX_HOME: 'C:\\codex',
      CLAUDE_CODE_OAUTH_TOKEN: 'oauth-secret',
    },
  })
  assert.equal(win.Path, 'C:\\Windows\\system32')
  assert.equal(win.SYSTEMROOT, 'C:\\Windows')
  assert.equal(win.TERM, 'xterm-256color')
  // D2：PTY env 固定注入 BROWSER=none——dev server 不自动弹系统浏览器，
  // 页面由终端 URL 点击后在 app 内浏览器模块打开（Vite/CRA 遵守该约定）
  assert.equal(win.BROWSER, 'none')
  // T5b：profile 兼容放宽——标准系统/路径变量进 PTY（大小写不敏感摘取）
  assert.equal(win.UserProfile, 'C:\\Users\\x')
  assert.equal(win.TMP, 'C:\\Users\\x\\AppData\\Local\\Temp')
  assert.equal(win.LOCALAPPDATA, 'C:\\Users\\x\\AppData\\Local')
  // 红线不变：provider 配置与密钥绝不进 PTY
  assert.equal(win.ANTHROPIC_API_KEY, undefined)
  assert.equal(win.CODEX_HOME, undefined)
  assert.equal(win.CLAUDE_CODE_OAUTH_TOKEN, undefined)

  const posix = buildTerminalEnv({
    platform: 'darwin',
    sourceEnv: { PATH: '/usr/bin', HOME: '/Users/x', SHELL: '/bin/zsh', OPENAI_API_KEY: 'sk-x' },
  })
  assert.equal(posix.PATH, '/usr/bin')
  assert.equal(posix.HOME, '/Users/x')
  assert.equal(posix.OPENAI_API_KEY, undefined)
  assert.equal(posix.BROWSER, 'none')
})

test('sanitizeExternalUrl（T5d）：只放行 http/https，其余静默拒绝', () => {
  assert.deepEqual(sanitizeExternalUrl('https://example.com/a?b=1#c'), { ok: true, url: 'https://example.com/a?b=1#c' })
  assert.deepEqual(sanitizeExternalUrl('http://localhost:5173'), { ok: true, url: 'http://localhost:5173' })
  assert.deepEqual(sanitizeExternalUrl('HTTPS://EXAMPLE.COM'), { ok: true, url: 'HTTPS://EXAMPLE.COM' })
  // 危险/不支持协议、UNC、空、超长、非字符串、NUL 一律 { ok: false }
  for (const bad of [
    'file:///c:/windows/system32/calc.exe',
    'javascript:alert(1)',
    'ftp://example.com/x',
    '\\\\server\\share',
    '',
    'x'.repeat(2049),
    42,
    null,
    undefined,
    'https://evil.com/\0',
  ]) {
    assert.deepEqual(sanitizeExternalUrl(bad), { ok: false }, String(bad))
  }
})
