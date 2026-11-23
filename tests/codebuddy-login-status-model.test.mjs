import test from 'node:test'
import assert from 'node:assert/strict'

import {
  LOGIN_UI_STATES,
  computeLoginBadge,
  computeLoginNeedsReauth,
  isBusyLoginState,
  normalizeLoginStateEvent,
} from '../packages/agent/src/components/codeBuddy/utils/loginStatusModel.mjs'

test('LOGIN_UI_STATES mirrors the main-process LOGIN_HOST_STATES enum', () => {
  assert.deepEqual([...LOGIN_UI_STATES], [
    'idle', 'starting', 'negotiating', 'url-ready', 'logged-in', 'cancelled', 'failed', 'exited',
  ])
})

test('normalizeLoginStateEvent passes known states through and clamps field types', () => {
  assert.deepEqual(
    normalizeLoginStateEvent({ state: 'url-ready', authorizationUrl: 'https://example.com/auth', error: 42 }),
    { state: 'url-ready', authorizationUrl: 'https://example.com/auth', error: '' },
  )
  assert.deepEqual(
    normalizeLoginStateEvent({ state: 'logged-in' }),
    { state: 'logged-in', authorizationUrl: '', error: '' },
  )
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

console.log('codebuddy login status model test passed')
