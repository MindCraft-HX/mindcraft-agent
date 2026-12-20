'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const {
  capabilitiesFromAcpHelp,
  getAntigravityCapabilities,
  probeAntigravityLoginStatus,
  clearAntigravityCapabilitiesCache,
  COMPATIBLE_CACHE_TTL_MS,
  INCOMPATIBLE_CACHE_TTL_MS,
} = require('../packages/agent/electron/antigravity/cliCapabilities')
const { checkAntigravityReadiness, normalizeAntigravityBaseUrl } = require('../packages/agent/electron/antigravity/readiness')

const HELP = `Usage: agy.exe acp [flags]\nFlags:\n  --add-dir Add a directory\n  --stdio Use stdio JSON-RPC transport\n  --process-per-session Isolate sessions\n  --dangerously-skip-permissions Auto approve\n  --gemini-dir Gemini files\n`

function fakeExec({ help = HELP, loginCode = 1, calls = [] } = {}) {
  return (command, args, options, callback) => {
    calls.push(args)
    if (args.includes('--version')) return callback(null, '1.5.31\n', '')
    if (args.includes('--help')) return callback(null, '', help)
    if (args[0] === 'login' && args[1] === '--status') {
      const error = new Error(loginCode === 0 ? '' : 'exit 1')
      error.code = loginCode
      return loginCode === 0 ? callback(null, 'Logged in\n', '') : callback(error, '', 'Not logged in\n')
    }
    throw new Error(`unexpected args: ${args.join(' ')}`)
  }
}

test('capabilities: parses ACP help from stderr, records version and login status', async () => {
  clearAntigravityCapabilitiesCache()
  const calls = []
  let now = 1000
  const options = { platform: 'linux', execFileImpl: fakeExec({ calls }), now: () => now }
  const first = await getAntigravityCapabilities('/agy', options)
  assert.equal(first.version, '1.5.31')
  assert.equal(first.compatible, true)
  assert.deepEqual(first.missing, [])
  assert.equal(first.capabilities.processPerSession, true)
  assert.equal(first.login.loggedIn, false)
  await getAntigravityCapabilities('/agy', options)
  assert.equal(calls.filter(args => args.includes('--help')).length, 1, 'compatible result is cached')
  now += COMPATIBLE_CACHE_TTL_MS + 1
  await getAntigravityCapabilities('/agy', options)
  assert.equal(calls.filter(args => args.includes('--help')).length, 2, 'compatible cache does not exceed CLI update TTL')
})

test('capabilities: incompatible result expires after the short TTL', async () => {
  clearAntigravityCapabilitiesCache()
  const calls = []
  let now = 0
  const options = { platform: 'linux', execFileImpl: fakeExec({ help: 'Flags:\n  --help help\n', calls }), now: () => now, includeLoginStatus: false }
  const result = await getAntigravityCapabilities('/agy', options)
  assert.equal(result.compatible, false)
  assert.ok(result.missing.includes('--stdio'))
  await getAntigravityCapabilities('/agy', options)
  assert.equal(calls.filter(args => args.includes('--help')).length, 1)
  now += INCOMPATIBLE_CACHE_TTL_MS + 1
  await getAntigravityCapabilities('/agy', options)
  assert.equal(calls.filter(args => args.includes('--help')).length, 2)
})

test('capabilities: login --status is read-only and distinguishes logged in/out/error', async () => {
  const loggedIn = await probeAntigravityLoginStatus('/agy', { platform: 'linux', execFileImpl: fakeExec({ loginCode: 0 }) })
  assert.deepEqual(loggedIn, { loggedIn: true, status: 'logged_in', account: '', output: 'Logged in' })
  const loggedOut = await probeAntigravityLoginStatus('/agy', { platform: 'linux', execFileImpl: fakeExec({ loginCode: 1 }) })
  assert.equal(loggedOut.loggedIn, false)
  const failed = await probeAntigravityLoginStatus('/agy', {
    platform: 'linux',
    execFileImpl: (command, args, options, callback) => callback(Object.assign(new Error('spawn failed'), { code: 'ENOENT' }), '', ''),
  })
  assert.equal(failed.status, 'error')
})

test('readiness: API key mode probes the endpoint; subscription mode only checks login status', async () => {
  assert.equal(normalizeAntigravityBaseUrl('https://proxy.example/antigravity/v1beta/'), 'https://proxy.example/antigravity')
  let loginCalls = 0
  const api = await checkAntigravityReadiness({
    apiKey: 'secret', baseUrl: 'https://proxy.example/antigravity',
    probeEndpoint: async url => ({ ok: true, reachable: true, status: 404, url }),
    probeLoginStatus: async () => { loginCalls += 1; return { loggedIn: false } },
  })
  assert.equal(api.ready, true)
  assert.equal(api.mode, 'api_key_endpoint')
  assert.equal(loginCalls, 0, 'proxy mode does not require agy subscription login')

  const subscription = await checkAntigravityReadiness({
    executablePath: '/agy',
    probeLoginStatus: async () => { loginCalls += 1; return { loggedIn: false, status: 'logged_out' } },
  })
  assert.equal(subscription.ready, false)
  assert.equal(subscription.reason, 'subscription_not_logged_in')
  assert.equal(loginCalls, 1)
})

test('readiness: explicit account/API modes never fall back to each other', async () => {
  let endpointCalls = 0
  let loginCalls = 0
  const missing = await checkAntigravityReadiness({
    authMode: 'apiKey', executablePath: '/agy',
    probeEndpoint: async () => { endpointCalls += 1; return { ok: true } },
    probeLoginStatus: async () => { loginCalls += 1; return { loggedIn: true } },
  })
  // 2026-12-18 真机验证后更正：API Key 模式下没有 Key 也没有使用中的渠道，说的是“没有启用中的渠道”，不是“没有 API Key”。
  assert.equal(missing.reason, 'no_active_channel')
  assert.equal(endpointCalls, 0)
  assert.equal(loginCalls, 0)

  const account = await checkAntigravityReadiness({
    authMode: 'account', executablePath: '/agy', apiKey: 'must-not-be-used', baseUrl: 'https://must-not-be-probed.invalid',
    probeEndpoint: async () => { endpointCalls += 1; return { ok: true } },
    probeLoginStatus: async () => { loginCalls += 1; return { loggedIn: true, status: 'logged_in' } },
  })
  assert.equal(account.ready, true)
  assert.equal(account.mode, 'account')
  assert.equal(endpointCalls, 0)
  assert.equal(loginCalls, 1)
})

test('readiness: unavailable endpoint and missing key fail before any ACP spawn', async () => {
  const unavailable = await checkAntigravityReadiness({ apiKey: 'secret', baseUrl: 'https://proxy.invalid', probeEndpoint: async () => ({ ok: false, reachable: false }) })
  assert.equal(unavailable.ready, false)
  assert.equal(unavailable.reason, 'endpoint_unavailable')
  const missing = await checkAntigravityReadiness({ baseUrl: 'https://proxy.invalid' })
  assert.equal(missing.reason, 'api_key_missing')
  assert.deepEqual(capabilitiesFromAcpHelp('').stdio, false)
})

test('readiness: no channel in use reports no_active_channel; a channel without a key stays api_key_missing', async () => {
  // 真机回归第 6 节第 6 条：没有任何渠道被启用时，提示说“没有 API Key”，与真实原因不符。
  let probes = 0
  const none = await checkAntigravityReadiness({
    authMode: 'apiKey', source: 'provider', providerId: '', executablePath: '/agy',
    probeEndpoint: async () => { probes += 1; return { ok: true } },
  })
  assert.equal(none.ready, false)
  assert.equal(none.reason, 'no_active_channel')
  assert.equal(probes, 0, 'nothing is probed without a channel')
  // 启用中的渠道没填 Key：原因不变。
  const active = await checkAntigravityReadiness({ authMode: 'apiKey', source: 'provider', providerId: 'ch-1' })
  assert.equal(active.ready, false)
  assert.equal(active.reason, 'api_key_missing')
  // 全新环境：连渠道列表都还没有（source 是 runtime，没有 Key）。2026-12-18 真机验证后更正：同样说“没有启用中的渠道”
  // （原来只认 source=provider，全新环境仍然报 api_key_missing，提示说成“没有 API Key”）。
  const fresh = await checkAntigravityReadiness({ authMode: 'apiKey', source: 'runtime', providerId: '', executablePath: '/agy', probeEndpoint: async () => { probes += 1; return { ok: true } } })
  assert.equal(fresh.reason, 'no_active_channel')
  assert.equal(probes, 0, 'nothing is probed in a fresh environment either')
})
