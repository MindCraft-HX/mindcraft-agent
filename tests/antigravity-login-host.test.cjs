'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('events')
const { createAntigravityLoginHost, extractAuthorizationUrl } = require('../packages/agent/electron/antigravity/loginHost')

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
      assert.deepEqual(args, ['acp', '--login'])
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
