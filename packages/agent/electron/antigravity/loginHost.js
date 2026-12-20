'use strict'

const { spawn } = require('child_process')
const { resolveExecutableCommand } = require('../shared/cliEnvironment')
const { terminateOwnedChild } = require('../shared/streamJsonTransport')

const LOGIN_STATES = Object.freeze({
  IDLE: 'idle',
  STARTING: 'starting',
  URL_READY: 'url-ready',
  AWAITING_CODE: 'awaiting-code',
  COMPLETING: 'completing',
  LOGGED_IN: 'logged-in',
  CANCELLED: 'cancelled',
  FAILED: 'failed',
})

function extractAuthorizationUrl(text) {
  const matches = String(text || '').match(/https:\/\/[^\s<>"']+/g) || []
  for (const candidate of matches) {
    const trimmed = candidate.replace(/[),.;!?]+$/, '')
    try {
      const url = new URL(trimmed)
      if (url.protocol === 'https:' && /(^|\.)(google\.com|antigravity\.google)$/i.test(url.hostname)) return url.toString()
    } catch (_) { /* ignore partial URL chunks */ }
  }
  return ''
}

function createAntigravityLoginHost({
  executablePath,
  env = process.env,
  platform = process.platform,
  spawnImpl = spawn,
  onState = () => {},
} = {}) {
  let child = null
  let state = LOGIN_STATES.IDLE
  let authorizationUrl = ''
  let outputTail = ''
  let terminal = false

  function snapshot() {
    return { state, authorizationUrl }
  }

  function setState(next, extra = {}) {
    state = next
    onState(next, { ...extra, ...(authorizationUrl ? { authorizationUrl } : {}) })
  }

  function handleOutput(chunk) {
    if (terminal) return
    outputTail = `${outputTail}${String(chunk || '')}`.slice(-8192)
    if (!authorizationUrl) {
      authorizationUrl = extractAuthorizationUrl(outputTail)
      if (authorizationUrl) setState(LOGIN_STATES.URL_READY, { authorizationUrl })
    }
    if (authorizationUrl && /(?:paste|enter|callback|authorization\s*code|授权|粘贴|回调)/i.test(outputTail)
      && state !== LOGIN_STATES.COMPLETING) {
      setState(LOGIN_STATES.AWAITING_CODE)
    }
  }

  function finish(next, error = '') {
    if (terminal) return
    terminal = true
    outputTail = ''
    setState(next, error ? { error } : {})
  }

  function start() {
    if (child && !terminal) return { ok: false, reason: 'already_running', ...snapshot() }
    if (!executablePath) return { ok: false, reason: 'cli_not_found' }
    terminal = false
    authorizationUrl = ''
    outputTail = ''
    setState(LOGIN_STATES.STARTING)
    const resolved = resolveExecutableCommand(executablePath, ['acp', '--login'], platform)
    try {
      child = spawnImpl(resolved.command, resolved.args, {
        env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      })
      child.stdout?.on('data', handleOutput)
      child.stderr?.on('data', handleOutput)
      child.stdin?.on('error', () => {})
      child.once('error', error => {
        child = null
        finish(LOGIN_STATES.FAILED, String(error?.message || error))
      })
      child.once('exit', code => {
        child = null
        if (state === LOGIN_STATES.CANCELLED) return
        if (code === 0) finish(LOGIN_STATES.LOGGED_IN)
        else finish(LOGIN_STATES.FAILED, `agy acp --login exited with code ${code}`)
      })
      return { ok: true, ...snapshot() }
    } catch (error) {
      child = null
      finish(LOGIN_STATES.FAILED, String(error?.message || error))
      return { ok: false, reason: 'start_failed', error: String(error?.message || error) }
    }
  }

  function submit(value) {
    const text = String(value || '').trim()
    if (!child || terminal) return { ok: false, reason: 'not_running' }
    if (!text) return { ok: false, reason: 'authorization_code_required' }
    if (text.length > 8192 || /[\r\n\0]/.test(text)) return { ok: false, reason: 'invalid_authorization_code' }
    try {
      child.stdin.write(`${text}\n`)
      setState(LOGIN_STATES.COMPLETING)
      return { ok: true, state }
    } catch (error) {
      return { ok: false, reason: 'submit_failed', error: String(error?.message || error) }
    }
  }

  function cancel() {
    if (!child || terminal) return { ok: false, reason: 'not_running' }
    setState(LOGIN_STATES.CANCELLED)
    terminal = true
    terminateOwnedChild(child, { platform })
    child = null
    outputTail = ''
    return { ok: true }
  }

  return { start, submit, cancel, snapshot }
}

module.exports = {
  LOGIN_STATES,
  createAntigravityLoginHost,
  extractAuthorizationUrl,
}
