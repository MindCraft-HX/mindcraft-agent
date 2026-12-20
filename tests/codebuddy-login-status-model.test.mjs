import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import {
  LOGIN_UI_STATES,
  computeLoginBadge,
  computeLoginFailureText,
  computeLoginNeedsReauth,
  loginFailureTextKey,
  isBusyLoginState,
  normalizeLoginStateEvent,
  resolveAlreadyRunningLoginState,
  resolveLoginStateAfterExit,
  reconcileLoginFromStatus,
} from '../packages/agent/src/components/codeBuddy/utils/loginStatusModel.mjs'

test('LOGIN_UI_STATES mirrors the main-process LOGIN_HOST_STATES enum', () => {
  assert.deepEqual([...LOGIN_UI_STATES], [
    'idle', 'starting', 'negotiating', 'url-ready', 'logged-in', 'cancelled', 'failed', 'exited',
  ])
})

test('normalizeLoginStateEvent passes known states through and clamps field types', () => {
  assert.deepEqual(
    normalizeLoginStateEvent({ state: 'url-ready', authorizationUrl: 'https://example.com/auth', error: 42 }),
    { state: 'url-ready', authorizationUrl: 'https://example.com/auth', error: '', reason: '' },
  )
  assert.deepEqual(
    normalizeLoginStateEvent({ state: 'logged-in' }),
    { state: 'logged-in', authorizationUrl: '', error: '', reason: '' },
  )
  // D2：失败原因码必须到达渲染端（决定提示文案），类型不对时归零
  assert.deepEqual(
    normalizeLoginStateEvent({ state: 'failed', reason: 'auth-wait-timeout', error: 'spawn boom' }),
    { state: 'failed', authorizationUrl: '', error: 'spawn boom', reason: 'auth-wait-timeout' },
  )
  assert.equal(normalizeLoginStateEvent({ state: 'failed', reason: 42 }).reason, '')
})

test('normalizeLoginStateEvent rejects unknown or malformed payloads', () => {
  assert.equal(normalizeLoginStateEvent({ state: 'bogus-state' }), null)
  assert.equal(normalizeLoginStateEvent({}), null)
  assert.equal(normalizeLoginStateEvent(null), null)
  assert.equal(normalizeLoginStateEvent('logged-in'), null)
  assert.equal(normalizeLoginStateEvent(undefined), null)
})

test('computeLoginBadge prioritizes official login over env-var channel', () => {
  assert.deepEqual(computeLoginBadge({ official: true, hasApiKey: true }), { cls: 'ok', textKey: 'agent.cbLoginStatusOfficial' })
  assert.deepEqual(computeLoginBadge({ official: true, hasApiKey: false }), { cls: 'ok', textKey: 'agent.cbLoginStatusOfficial' })
  assert.deepEqual(computeLoginBadge({ official: false, hasApiKey: true }), { cls: 'warn', textKey: 'agent.cbLoginStatusEnv' })
  assert.deepEqual(computeLoginBadge({ official: false, hasApiKey: false }), { cls: 'err', textKey: 'agent.cbLoginStatusNone' })
})

test('computeLoginNeedsReauth fires only after a seen login with no usable credential left', () => {
  assert.equal(computeLoginNeedsReauth({ lastTerminalState: 'logged-in', official: false, hasApiKey: false }), true)
  assert.equal(computeLoginNeedsReauth({ lastTerminalState: 'logged-in', official: true, hasApiKey: false }), false)
  assert.equal(computeLoginNeedsReauth({ lastTerminalState: 'logged-in', official: false, hasApiKey: true }), false)
  assert.equal(computeLoginNeedsReauth({ lastTerminalState: 'failed', official: false, hasApiKey: false }), false)
  assert.equal(computeLoginNeedsReauth({ lastTerminalState: '', official: false, hasApiKey: false }), false)
})

test('isBusyLoginState covers the three in-flight states only', () => {
  assert.equal(isBusyLoginState('starting'), true)
  assert.equal(isBusyLoginState('negotiating'), true)
  assert.equal(isBusyLoginState('url-ready'), true)
  assert.equal(isBusyLoginState('idle'), false)
  assert.equal(isBusyLoginState('logged-in'), false)
  assert.equal(isBusyLoginState('cancelled'), false)
  assert.equal(isBusyLoginState('failed'), false)
  assert.equal(isBusyLoginState('exited'), false)
  assert.equal(isBusyLoginState(''), false)
})

// ---------------------------------------------------------------------------
// 上线前审查 D2：exited 不顶掉失败态；失败提示按原因码出文案
// ---------------------------------------------------------------------------

test('D2: resolveLoginStateAfterExit keeps a failure on screen and releases other terminals to idle', () => {
  // 修复前：failed 之后紧跟 exited，界面被顶回空闲，失败原因看不到
  assert.equal(resolveLoginStateAfterExit('failed'), 'failed')
  assert.equal(resolveLoginStateAfterExit('logged-in'), 'idle')
  assert.equal(resolveLoginStateAfterExit('cancelled'), 'idle')
  assert.equal(resolveLoginStateAfterExit('idle'), 'idle')
  assert.equal(resolveLoginStateAfterExit(''), 'idle')
  assert.equal(resolveLoginStateAfterExit(undefined), 'idle')
})

test('D2: every main-process failure reason maps to a codebuddy-specific message key', () => {
  const keys = [
    'pty-spawn-failed', 'login-menu-not-detected', 'auth-wait-timeout', 'process-exited', 'negotiate-error',
  ].map(loginFailureTextKey)
  for (const key of keys) {
    assert.match(key, /^agent.cbLogin/, key)
    assert.notEqual(key, 'agent.cbLoginFailed', '原因码有专属文案')
  }
  assert.equal(loginFailureTextKey(''), 'agent.cbLoginFailed')
  assert.equal(loginFailureTextKey('some-future-reason'), 'agent.cbLoginFailed')
  assert.equal(loginFailureTextKey(undefined), 'agent.cbLoginFailed')
})

test('D2: computeLoginFailureText localizes by reason and appends the raw error detail when present', () => {
  const t = (key) => `[${key}]`
  assert.equal(
    computeLoginFailureText({ reason: 'pty-spawn-failed', error: 'spawn codebuddy.cmd ENOENT', t }),
    '[agent.cbLoginFailSpawn]（spawn codebuddy.cmd ENOENT）',
  )
  assert.equal(computeLoginFailureText({ reason: 'auth-wait-timeout', t }), '[agent.cbLoginTimeout]')
  assert.equal(computeLoginFailureText({ reason: 'auth-wait-timeout', error: '   ', t }), '[agent.cbLoginTimeout]')
  assert.equal(computeLoginFailureText({ error: 'ipc exploded', t }), '[agent.cbLoginFailed]（ipc exploded）')
  assert.equal(computeLoginFailureText({}), 'agent.cbLoginFailed')
})

test('D2: failure message keys exist in both locale files (zh-CN / en)', () => {
  const load = (file) => JSON.parse(fs.readFileSync(new URL(`../src/locales/${file}`, import.meta.url), 'utf8'))
  const zh = load('zh-CN.json')
  const en = load('en.json')
  for (const reason of ['pty-spawn-failed', 'login-menu-not-detected', 'auth-wait-timeout', 'process-exited', 'negotiate-error']) {
    const key = loginFailureTextKey(reason)
    const [, name] = key.split('.')
    assert.ok(zh.agent[name], `zh-CN missing ${key}`)
    assert.ok(en.agent[name], `en missing ${key}`)
    assert.ok(String(en.agent[name]).trim(), `en ${key} is non-empty`)
    // 品牌错配守卫：codebuddy 专属文案里不得出现别家产品名
    assert.doesNotMatch(String(zh.agent[name]), /Codex|Claude|CodeX/i, `zh-CN ${key}`)
    assert.doesNotMatch(String(en.agent[name]), /Codex|Claude|CodeX/i, `en ${key}`)
  }
})

// ---------------------------------------------------------------------------
// 上线前审查 P3-7：登录进行中重开设置页——按主进程带回的进度恢复界面
// ---------------------------------------------------------------------------

test('P3-7: resolveAlreadyRunningLoginState restores the in-flight progress reported by the main process', () => {
  const AUTH_URL = 'https://example.com/auth?state=1'
  // url-ready + URL：授权 URL 卡片原样恢复
  assert.deepEqual(
    resolveAlreadyRunningLoginState({ state: 'url-ready', authorizationUrl: AUTH_URL }),
    { state: 'url-ready', authorizationUrl: AUTH_URL },
  )
  // 修复前：already_running 一律显示「协商中」，授权 URL 卡片丢失
  assert.notDeepEqual(
    resolveAlreadyRunningLoginState({ state: 'url-ready', authorizationUrl: AUTH_URL }),
    { state: 'negotiating', authorizationUrl: '' },
  )
  // 还在启动 / 协商：没有 URL 可显示
  assert.deepEqual(resolveAlreadyRunningLoginState({ state: 'starting' }), { state: 'starting', authorizationUrl: '' })
  assert.deepEqual(
    resolveAlreadyRunningLoginState({ state: 'negotiating', authorizationUrl: '' }),
    { state: 'negotiating', authorizationUrl: '' },
  )
  // url-ready 却没带 URL：不渲染一张空卡片
  assert.deepEqual(
    resolveAlreadyRunningLoginState({ state: 'url-ready', authorizationUrl: '   ' }),
    { state: 'negotiating', authorizationUrl: '' },
  )
})

test('P3-7: resolveAlreadyRunningLoginState reports idle when nothing is in flight', () => {
  // 登录刚结束（托管进程还没释放）时又点了登录：界面必须回到可重新发起的空闲态，
  // 不能卡在「等待登录结果」
  const notInFlight = [null, undefined, {}, 'url-ready', { state: '' }, { state: 'idle' }, { state: 'logged-in' },
    { state: 'cancelled' }, { state: 'failed' }, { state: 'exited' }, { state: 'bogus' }]
  for (const progress of notInFlight) {
    assert.deepEqual(resolveAlreadyRunningLoginState(progress), { state: 'idle', authorizationUrl: '' }, JSON.stringify(progress))
  }
  // 非进行中状态即使带了 URL 也不恢复
  assert.deepEqual(
    resolveAlreadyRunningLoginState({ state: 'failed', authorizationUrl: 'https://example.com/auth' }),
    { state: 'idle', authorizationUrl: '' },
  )
})

console.log('codebuddy login status model test passed')


test('reconcileLoginFromStatus: confirmed logged-in clears busy url-ready state and stops host', () => {
  for (const state of ['starting', 'negotiating', 'url-ready']) {
    assert.deepEqual(
      reconcileLoginFromStatus({ loggedIn: true }, state),
      { loggedIn: true, loginState: 'logged-in', clearAuthorizationUrl: true, stopHost: true, completedFromBusy: true },
      state,
    )
  }
  assert.deepEqual(
    reconcileLoginFromStatus({ official: true }, 'idle'),
    { loggedIn: true, loginState: 'logged-in', clearAuthorizationUrl: false, stopHost: false, completedFromBusy: false },
  )
})

test('reconcileLoginFromStatus: logged-out status leaves logged-in UI and busy UI truthfully', () => {
  assert.deepEqual(
    reconcileLoginFromStatus({ loggedIn: false }, 'logged-in'),
    { loggedIn: false, loginState: 'idle', clearAuthorizationUrl: true, stopHost: false, completedFromBusy: false },
  )
  assert.deepEqual(
    reconcileLoginFromStatus({ loggedIn: false }, 'url-ready'),
    { loggedIn: false, loginState: 'url-ready', clearAuthorizationUrl: false, stopHost: false, completedFromBusy: false },
  )
})
