'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('events')
const { createAntigravityLoginHost, extractAuthorizationUrl, summarizeLoginFailure, DEFAULT_LOGIN_ARGS } = require('../packages/agent/electron/antigravity/loginHost')

function fakeChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.stdin = new EventEmitter()
  child.stdin.write = value => { child.written = (child.written || '') + value }
  child.exitCode = null
  child.killed = false
  child.kill = () => { child.killed = true; return true }
  return child
}

test('authorization URL extraction accepts split Google URLs and ignores non-Google links', () => {
  assert.equal(extractAuthorizationUrl('visit https://accounts.google.com/o/oauth2/auth?client_id=fixture).'), 'https://accounts.google.com/o/oauth2/auth?client_id=fixture')
  assert.equal(extractAuthorizationUrl('https://example.invalid/callback'), '')
})

test('login starts only on explicit start, emits URL and writes submitted code to stdin', () => {
  const child = fakeChild()
  let spawns = 0
  const events = []
  const host = createAntigravityLoginHost({
    executablePath: '/fixture/agy', platform: 'linux',
    spawnImpl: (command, args) => {
      spawns += 1
      assert.equal(command, '/fixture/agy')
      assert.deepEqual(args, ['login', '--no-browser'])
      assert.deepEqual(DEFAULT_LOGIN_ARGS, ['login', '--no-browser'])
      return child
    },
    onState: (state, payload) => events.push({ state, ...payload }),
  })
  assert.equal(spawns, 0)
  assert.equal(host.start().ok, true)
  assert.equal(spawns, 1)
  child.stderr.emit('data', 'Open https://accounts.google.com/o/oauth2/auth?client_id=split')
  assert.equal(host.snapshot().authorizationUrl, 'https://accounts.google.com/o/oauth2/auth?client_id=split')
  child.stdout.emit('data', '\nPaste the authorization code:')
  assert.equal(host.snapshot().state, 'awaiting-code')
  assert.equal(host.submit('fixture-code').ok, true)
  assert.equal(child.written, 'fixture-code\n')
  assert.equal(events.some(event => event.state === 'completing'), true)
  child.emit('exit', 0)
  assert.equal(events.at(-1).state, 'logged-in')
})

test('a complete callback URL is accepted but newlines and oversized input are rejected', () => {
  const child = fakeChild()
  const host = createAntigravityLoginHost({ executablePath: '/fixture/agy', platform: 'linux', spawnImpl: () => child })
  host.start()
  assert.equal(host.submit('https://localhost/callback?code=fixture&state=ok').ok, true)
  assert.match(child.written, /^https:\/\/localhost\/callback\?code=fixture&state=ok\n$/)
  assert.equal(host.submit('bad\ncode').ok, false)
  assert.equal(host.submit('x'.repeat(8193)).ok, false)
})

test('cancel terminates only the owned login process and never reports success', () => {
  const child = fakeChild()
  const events = []
  const host = createAntigravityLoginHost({
    executablePath: '/fixture/agy', platform: 'linux', spawnImpl: () => child,
    onState: state => events.push(state),
  })
  host.start()
  assert.equal(host.cancel().ok, true)
  assert.equal(child.killed, true)
  child.emit('exit', 0)
  assert.equal(events.includes('logged-in'), false)
  assert.equal(events.at(-1), 'cancelled')
})



test('login host does not overwrite a confirmed login with a stale non-zero exit failure', async () => {
  const child = fakeChild()
  const events = []
  let resolveStatus
  let calls = 0
  const host = createAntigravityLoginHost({
    executablePath: '/fixture/agy', platform: 'linux', spawnImpl: () => child,
    readLoggedInState: () => {
      calls += 1
      if (calls === 1) return new Promise(resolve => { resolveStatus = resolve })
      return Promise.resolve(false)
    },
    timings: { statusPollIntervalMs: 5, timeoutMs: 500 },
    onState: state => events.push(state),
  })
  host.start()
  child.emit('exit', 1)
  await new Promise(resolve => setTimeout(resolve, 10))
  // 轮询与退出事件共享同一次只读检查，等待它确认已登录
  resolveStatus(true)
  const deadline = Date.now() + 500
  while (!events.includes('logged-in') && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(events.includes('failed'), false, 'a confirmed login must not be overwritten by failed')
  assert.equal(events.at(-1), 'logged-in')
})

test('login host completes from read-only status polling even when CLI process never exits', async () => {
  const child = fakeChild()
  const events = []
  let loggedIn = false
  const host = createAntigravityLoginHost({
    executablePath: '/fixture/agy', platform: 'linux', spawnImpl: () => child,
    readLoggedInState: async () => loggedIn,
    timings: { statusPollIntervalMs: 5, timeoutMs: 500 },
    onState: (state, payload) => events.push({ state, ...payload }),
  })
  host.start()
  loggedIn = true
  const deadline = Date.now() + 500
  while (!events.some(event => event.state === 'logged-in') && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(events.at(-1).state, 'logged-in')
  assert.equal(child.killed, true, 'poll completion terminates the still-running login child')
  assert.equal(host.snapshot().state, 'logged-in')
  // 终态后退出事件不会再次发状态
  const count = events.length
  child.emit('exit', 1)
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.equal(events.length, count)
})

test('login host timeout reaches a terminal failure and kills the child', async () => {
  const child = fakeChild()
  const events = []
  const host = createAntigravityLoginHost({
    executablePath: '/fixture/agy', platform: 'linux', spawnImpl: () => child,
    readLoggedInState: async () => false,
    timings: { statusPollIntervalMs: 5, timeoutMs: 20 },
    onState: (state, payload) => events.push({ state, ...payload }),
  })
  host.start()
  const deadline = Date.now() + 500
  while (events.at(-1)?.state !== 'failed' && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(events.at(-1).state, 'failed')
  assert.equal(events.at(-1).error, 'login-timeout')
  assert.equal(child.killed, true)
})

test('login host non-zero exit still confirms success through read-only status, otherwise fails', async () => {
  const okChild = fakeChild()
  const okEvents = []
  const okHost = createAntigravityLoginHost({
    executablePath: '/fixture/agy', platform: 'linux', spawnImpl: () => okChild,
    readLoggedInState: async () => true,
    timings: { statusPollIntervalMs: 0, timeoutMs: 500 },
    onState: state => okEvents.push(state),
  })
  okHost.start()
  okChild.emit('exit', 1)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(okEvents.at(-1), 'logged-in')

  const failChild = fakeChild()
  const failEvents = []
  const failHost = createAntigravityLoginHost({
    executablePath: '/fixture/agy', platform: 'linux', spawnImpl: () => failChild,
    readLoggedInState: async () => false,
    timings: { statusPollIntervalMs: 0, timeoutMs: 500 },
    onState: (state, payload) => failEvents.push({ state, ...payload }),
  })
  failHost.start()
  failChild.emit('exit', 2)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(failEvents.at(-1).state, 'failed')
  assert.match(failEvents.at(-1).error, /exited with code 2/)
})

test('login host surfaces a sanitized CLI failure reason instead of only the exit code', async () => {
  const secretCode = 'ya29.' + 'a'.repeat(60)
  const reason = summarizeLoginFailure(
    `Open https://accounts.google.com/o/oauth2/auth?code=${secretCode}\r\n` +
    'E1220 unified_oauth.go:278] unifiedOAuth: token exchange failed\r\n' +
    'Error: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."\r\n',
    1,
  )
  assert.match(reason, /token exchange failed/)
  assert.match(reason, /invalid_grant/)
  assert.equal(reason.includes(secretCode), false, 'auth code/token is redacted')
  assert.equal(reason.includes('accounts.google.com'), false, 'URL is stripped')
  assert.equal(summarizeLoginFailure('Error: login cancelled: no authorization code was entered', 1),
    'login cancelled: no authorization code was entered')

  const child = fakeChild()
  const events = []
  const host = createAntigravityLoginHost({
    executablePath: '/fixture/agy', platform: 'linux', spawnImpl: () => child,
    readLoggedInState: async () => false,
    timings: { statusPollIntervalMs: 0, timeoutMs: 500 },
    onState: (state, payload) => events.push({ state, ...payload }),
  })
  host.start()
  child.stderr.emit('data', 'Error: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."')
  child.emit('exit', 1)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(events.at(-1).state, 'failed')
  assert.match(events.at(-1).error, /exited with code 1: token exchange failed/)
  assert.match(events.at(-1).error, /Malformed auth code/)
})

test('login host complete() ends waiting state once read-only status confirms login', () => {
  const child = fakeChild()
  const events = []
  const host = createAntigravityLoginHost({
    executablePath: '/fixture/agy', platform: 'linux', spawnImpl: () => child,
    timings: { statusPollIntervalMs: 0, timeoutMs: 500 },
    onState: state => events.push(state),
  })
  host.start()
  child.stderr.emit('data', 'Open https://accounts.google.com/o/oauth2/auth?client_id=fixture')
  assert.equal(host.snapshot().state, 'url-ready')
  assert.equal(host.complete(), true)
  assert.equal(host.snapshot().state, 'logged-in')
  assert.equal(events.at(-1), 'logged-in')
  assert.equal(child.killed, true)
  assert.equal(host.complete(), false)
})

const {
  parseAntigravityLoginAccount,
  logoutAntigravity,
  probeAntigravityLoginStatus,
} = require('../packages/agent/electron/antigravity/cliCapabilities')
const {
  isAntigravityAuthUrl,
  buildDesktopChromeUserAgent,
  createAntigravityAuthWindowOpener,
} = require('../packages/agent/electron/antigravity/authWindow')

test('authorization URL extraction also accepts antigravity.google domains', () => {
  assert.equal(
    extractAuthorizationUrl('open https://antigravity.google/oauth?code=fixture'),
    'https://antigravity.google/oauth?code=fixture',
  )
  assert.equal(extractAuthorizationUrl('https://evil.example/oauth?code=x'), '')
})

test('antigravity login status parses account names from CLI output and never leaks secrets', async () => {
  assert.equal(parseAntigravityLoginAccount('Logged in as user@example.com.'), 'user@example.com')
  assert.equal(parseAntigravityLoginAccount('\x1b[32mSigned in as Fixture User\x1b[0m'), 'Fixture User')
  assert.equal(parseAntigravityLoginAccount('Not logged in'), '')

  let seenArgs = null
  const ok = await probeAntigravityLoginStatus('/fixture/agy', {
    platform: 'linux',
    execFileImpl: (command, args, _opts, cb) => {
      seenArgs = { command, args }
      cb(null, 'Logged in as user@example.com.', '')
    },
  })
  assert.deepEqual(seenArgs.args, ['login', '--status'])
  assert.equal(ok.loggedIn, true)
  assert.equal(ok.account, 'user@example.com')

  const loggedOut = await probeAntigravityLoginStatus('/fixture/agy', {
    platform: 'linux',
    execFileImpl: (_command, _args, _opts, cb) => {
      const error = new Error('exit 1'); error.code = 1
      cb(error, '', 'Not logged in')
    },
  })
  assert.equal(loggedOut.loggedIn, false)
  assert.equal(loggedOut.status, 'logged_out')
})

test('logoutAntigravity runs agy logout and reports errors', async () => {
  let seen = null
  const ok = await logoutAntigravity('/fixture/agy', {
    platform: 'linux',
    execFileImpl: (command, args, opts, cb) => {
      seen = { command, args, opts }
      cb(null, 'Signed out', '')
    },
  })
  assert.equal(ok.ok, true)
  assert.deepEqual(seen.args, ['logout'])
  const failed = await logoutAntigravity('/fixture/agy', {
    platform: 'linux',
    execFileImpl: (_command, _args, _opts, cb) => cb(new Error('logout exploded'), '', ''),
  })
  assert.equal(failed.ok, false)
  assert.equal(failed.status, 'error')
  assert.match(failed.error, /logout exploded/)
})

test('antigravity auth window only accepts trusted https hosts and hardens the window', () => {
  assert.equal(isAntigravityAuthUrl('https://accounts.google.com/o/oauth2/auth'), true)
  assert.equal(isAntigravityAuthUrl('https://antigravity.google/oauth'), true)
  assert.equal(isAntigravityAuthUrl('https://sub.antigravity.google/x'), true)
  assert.equal(isAntigravityAuthUrl('http://accounts.google.com/o/oauth2/auth'), false)
  assert.equal(isAntigravityAuthUrl('https://evil.example/x'), false)
  assert.equal(isAntigravityAuthUrl('javascript:alert(1)'), false)

  const created = []
  class FakeWindow {
    constructor(options) {
      this.options = options
      this.destroyed = false
      this.handlers = {}
      this.loaded = []
      this.webContents = {
        handlers: {},
        on: (name, cb) => { this.webContents.handlers[name] = cb },
        setWindowOpenHandler: cb => { this.webContents.windowOpenHandler = cb },
        setUserAgent: ua => { this.webContents.userAgent = ua },
      }
      created.push(this)
    }
    on(name, cb) { this.handlers[name] = cb }
    loadURL(url) { this.loaded.push(url) }
    show() {}
    focus() {}
    isDestroyed() { return this.destroyed }
    isMinimized() { return false }
    setMenu() {}
    close() { this.destroyed = true; this.handlers.closed?.() }
  }
  const permissions = []
  const openedExternal = []
  const userAgents = []
  let headerFilter = null
  const opener = createAntigravityAuthWindowOpener({
    BrowserWindow: FakeWindow,
    session: {
      fromPartition: () => ({
        setPermissionRequestHandler: handler => permissions.push(handler),
        setPermissionCheckHandler: () => {},
        setUserAgent: ua => userAgents.push(ua),
        webRequest: { onBeforeSendHeaders: handler => { headerFilter = handler } },
      }),
    },
    shell: { openExternal: url => openedExternal.push(url) },
    chromeVersion: '130.0.6723.191',
    platform: 'win32',
  })
  assert.deepEqual(opener.openAntigravityAuthWindow('https://evil.example/x'), { ok: false, reason: 'untrusted_url' })
  assert.equal(created.length, 0)
  const first = opener.openAntigravityAuthWindow('https://accounts.google.com/o/oauth2/auth')
  assert.equal(first.ok, true)
  assert.equal(created.length, 1)
  assert.equal(created[0].options.webPreferences.partition, 'persist:antigravity-auth')
  // Google 拒绝含 Electron token 的 UA：应用内窗口使用现代桌面 Chrome UA，session / webContents / 请求头三处一致。
  const ua = buildDesktopChromeUserAgent({ chromeVersion: '130.0.6723.191', platform: 'win32' })
  assert.match(ua, /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/130\.0\.0\.0 Safari\/537\.36$/)
  assert.doesNotMatch(ua, /Electron/i)
  assert.deepEqual(userAgents, [ua])
  assert.equal(created[0].webContents.userAgent, ua)
  const headersSeen = []
  headerFilter({ requestHeaders: { 'user-agent': 'Mozilla/5.0 Electron/30.0.0', Accept: 'text/html' } }, value => headersSeen.push(value))
  assert.equal(headersSeen[0].requestHeaders['User-Agent'], ua)
  assert.equal(headersSeen[0].requestHeaders['user-agent'], undefined)
  assert.equal(headersSeen[0].requestHeaders.Accept, 'text/html')
  assert.equal(permissions.length >= 1, true)
  const denied = []
  permissions[0](null, 'media', allowed => denied.push(allowed))
  assert.deepEqual(denied, [false])
  const blocked = { preventDefaultCalled: false, preventDefault() { this.preventDefaultCalled = true } }
  created[0].webContents.handlers['will-navigate'](blocked, 'http://insecure.example')
  assert.equal(blocked.preventDefaultCalled, true)
  created[0].webContents.windowOpenHandler({ url: 'https://accounts.google.com/popup' })
  assert.deepEqual(openedExternal, ['https://accounts.google.com/popup'])
  const again = opener.openAntigravityAuthWindow('https://antigravity.google/oauth')
  assert.deepEqual(again, { ok: true, reused: true })
  assert.equal(created.length, 1)
  assert.deepEqual(created[0].loaded, ['https://accounts.google.com/o/oauth2/auth', 'https://antigravity.google/oauth'])
  opener.closeAntigravityAuthWindow()
  assert.equal(created[0].isDestroyed(), true)
})
