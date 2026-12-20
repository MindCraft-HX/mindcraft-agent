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

/**
 * `agy login --no-browser`：官方文档说明会打印登录 URL 并让用户粘贴授权码，
 * 不自动拉起系统浏览器（此前用 `agy acp --login` 时 CLI 自己会打开默认浏览器）。
 */
const DEFAULT_LOGIN_ARGS = Object.freeze(['login', '--no-browser'])

function sanitizeLoginFailureText(text) {
  let value = String(text || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ' ')
  value = value.replace(/https?:\/\/[^\s"'<>]+/g, (raw) => {
    try {
      const url = new URL(raw)
      return `[link ${url.hostname}${url.pathname || ''}]`
    } catch (_) {
      return '[link]'
    }
  })
  // 长串 token/授权码/state 一律打码
  value = value.replace(/\b[A-Za-z0-9._~+/=-]{24,}\b/g, '[redacted]')
  return value
}

/** 从 CLI 输出里提取一条可展示、已脱敏的失败原因（优先 Error 行）。 */
function summarizeLoginFailure(text, code = null) {
  const lines = sanitizeLoginFailureText(text).split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const interesting = [...lines].reverse().find(line => (
    /error|failed|invalid|malformed|expired|denied|refused|timeout|cancel|not supported|unknown flag|no authorization/i.test(line)
  )) || lines[lines.length - 1] || ''
  return interesting.replace(/^(?:Error:\s*)+/i, '').trim().slice(0, 300)
}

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
  loginArgs = DEFAULT_LOGIN_ARGS,
  // 只读登录态检查（agy login --status）。真实 CLI 可能不主动退出/退出码不可靠，
  // 轮询它作为兜底完成信号；不触发新的登录。
  readLoggedInState = null,
  timings = {},
} = {}) {
  const cfg = {
    statusPollIntervalMs: 1500,
    timeoutMs: 5 * 60 * 1000,
    ...(timings || {}),
  }
  let child = null
  let state = LOGIN_STATES.IDLE
  let authorizationUrl = ''
  let outputTail = ''
  let terminal = false
  let pollTimer = null
  let timeoutTimer = null
  let pollPromise = null

  function snapshot() {
    return { state, authorizationUrl }
  }

  function clearTimers() {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    if (timeoutTimer) {
      clearTimeout(timeoutTimer)
      timeoutTimer = null
    }
  }

  function setState(next, extra = {}) {
    state = next
    onState(next, { ...extra, ...(authorizationUrl ? { authorizationUrl } : {}) })
  }

  function finish(next, error = '') {
    if (terminal) return
    terminal = true
    clearTimers()
    outputTail = ''
    setState(next, error ? { error } : {})
  }

  function checkLoggedInOnce() {
    if (terminal || typeof readLoggedInState !== 'function') return Promise.resolve(false)
    // 共享同一次只读检查：退出事件与定时轮询同时触发时不能因“已在检查中”直接判失败，
    // 否则真实已登录的结果会被后到的失败状态覆盖。
    if (pollPromise) return pollPromise
    pollPromise = (async () => {
      try {
        const loggedIn = await readLoggedInState()
        if (loggedIn === true && !terminal) {
          // 只读状态已确认登录：收尾托管并结束仍等待退出/粘贴的子进程。
          complete()
          return true
        }
        return false
      } catch (_) {
        return false
      } finally {
        pollPromise = null
      }
    })()
    return pollPromise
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

  function start() {
    if (child && !terminal) return { ok: false, reason: 'already_running', ...snapshot() }
    if (!executablePath) return { ok: false, reason: 'cli_not_found' }
    terminal = false
    authorizationUrl = ''
    outputTail = ''
    clearTimers()
    setState(LOGIN_STATES.STARTING)
    const resolved = resolveExecutableCommand(executablePath, [...loginArgs], platform)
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
        if (terminal || state === LOGIN_STATES.CANCELLED) return
        if (code === 0) {
          finish(LOGIN_STATES.LOGGED_IN)
          return
        }
        // 退出码非 0 时再用只读状态确认一次：凭据可能已成功落盘但进程以非 0 结束。
        void checkLoggedInOnce().then(confirmed => {
          if (!confirmed && !terminal) {
            const reason = summarizeLoginFailure(outputTail, code)
            finish(LOGIN_STATES.FAILED, `agy login --no-browser exited with code ${code}${reason ? `: ${reason}` : ''}`)
          }
        })
      })
      if (cfg.timeoutMs > 0) {
        timeoutTimer = setTimeout(() => {
          if (terminal) return
          const childRef = child
          child = null
          finish(LOGIN_STATES.FAILED, 'login-timeout')
          if (childRef) {
            try { terminateOwnedChild(childRef, { platform }) } catch (_) {}
          }
        }, cfg.timeoutMs)
        timeoutTimer.unref?.()
      }
      if (typeof readLoggedInState === 'function' && cfg.statusPollIntervalMs > 0) {
        pollTimer = setInterval(() => { void checkLoggedInOnce() }, cfg.statusPollIntervalMs)
        pollTimer.unref?.()
      }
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
      if (!terminal) setState(LOGIN_STATES.COMPLETING)
      return { ok: true, state }
    } catch (error) {
      return { ok: false, reason: 'submit_failed', error: String(error?.message || error) }
    }
  }

  /** 主进程用只读登录状态确认已登录后，可立即结束托管（不等子进程退出）。 */
  function complete() {
    if (terminal || state === LOGIN_STATES.IDLE) return false
    const childRef = child
    finish(LOGIN_STATES.LOGGED_IN)
    if (childRef) {
      try { terminateOwnedChild(childRef, { platform }) } catch (_) {}
    }
    child = null
    return true
  }

  function cancel() {
    if (!child || terminal) return { ok: false, reason: 'not_running' }
    setState(LOGIN_STATES.CANCELLED)
    terminal = true
    clearTimers()
    terminateOwnedChild(child, { platform })
    child = null
    outputTail = ''
    return { ok: true }
  }

  return { start, submit, cancel, complete, snapshot }
}

module.exports = {
  LOGIN_STATES,
  DEFAULT_LOGIN_ARGS,
  createAntigravityLoginHost,
  extractAuthorizationUrl,
  summarizeLoginFailure,
}
