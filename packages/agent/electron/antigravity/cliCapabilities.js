'use strict'

const { execFile } = require('child_process')
const {
  DEFAULT_INCOMPATIBLE_CACHE_TTL_MS,
  normalizeVersion,
  helpOptionClusters,
  clusterDefines,
  createCliCapabilityProbe,
} = require('../shared/cliHelpParser')
const { resolveExecutableCommand } = require('../shared/cliEnvironment')
const { maskSecret } = require('../shared/secretMask')

const COMPATIBLE_CACHE_TTL_MS = 15 * 60 * 1000
const REQUIRED_CAPABILITIES = [
  ['stdio', '--stdio'],
  ['additionalDirectories', '--add-dir'],
]

function capabilitiesFromAcpHelp(helpText = '') {
  const clusters = helpOptionClusters(helpText)
  const has = long => clusters.some(tokens => tokens.includes(long))
  return {
    stdio: has('--stdio'),
    additionalDirectories: clusterDefines(clusters, { long: '--add-dir' }),
    processPerSession: has('--process-per-session'),
    dangerouslySkipPermissions: has('--dangerously-skip-permissions'),
    geminiDir: has('--gemini-dir') || has('--gemini_dir'),
    sandbox: has('--sandbox'),
  }
}

const probe = createCliCapabilityProbe({
  displayName: 'Antigravity CLI',
  parseCapabilities: capabilitiesFromAcpHelp,
  requiredCapabilities: REQUIRED_CAPABILITIES,
  versionArgs: ['--version'],
  helpArgs: ['acp', '--help'],
  incompatibleCacheTtlMs: DEFAULT_INCOMPATIBLE_CACHE_TTL_MS,
})

// agy 将 help 写在 stderr；共享解析器仍只接收文本，不改变其通用契约。
function combineStdoutAndStderr(execFileImpl) {
  return (command, args, options, callback) => execFileImpl(command, args, options, (error, stdout, stderr) => {
    if (error) return callback(Object.assign(error, { stdout, stderr }))
    return callback(null, `${stdout || ''}${stderr || ''}`, stderr)
  })
}

/** 从 `agy login --status` 输出中提取可展示的账号名（如 `Logged in as name.`）。 */
function parseAntigravityLoginAccount(output = '') {
  const text = String(output || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ' ').trim()
  const patterns = [
    /(?:Logged\s+in\s+as|Signed\s+in\s+as)\s+([^\r\n]+?)\.?\s*$/im,
    /(?:已登录(?:为|账号)?|登录为)[:：]?\s*([^\r\n]+?)[。.]?\s*$/m,
  ]
  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (match) {
      const account = String(match[1] || '').trim()
      if (account) return account.slice(0, 200)
    }
  }
  return ''
}

function probeAntigravityLoginStatus(executablePath, {
  env = process.env,
  execFileImpl = execFile,
  platform = process.platform,
  timeoutMs = 5000,
} = {}) {
  const resolved = resolveExecutableCommand(executablePath, ['login', '--status'], platform)
  return new Promise(resolve => {
    execFileImpl(resolved.command, resolved.args, {
      encoding: 'utf8', timeout: timeoutMs, windowsHide: true, env,
    }, (error, stdout, stderr) => {
      const output = `${stdout || ''}${stderr || ''}`.trim()
      if (!error) {
        return resolve({
          loggedIn: true,
          status: 'logged_in',
          account: parseAntigravityLoginAccount(output),
          output: maskSecret(output).slice(0, 500),
        })
      }
      if (error.code === 1 || error.code === '1') {
        return resolve({ loggedIn: false, status: 'logged_out', account: '', output: maskSecret(output).slice(0, 500) })
      }
      return resolve({
        loggedIn: false,
        status: 'error',
        account: '',
        output: maskSecret(output).slice(0, 500),
        error: maskSecret(error.message || String(error)),
      })
    })
  })
}

/** 退出登录：执行 `agy logout`，清理由 CLI 管理的凭据。 */
function logoutAntigravity(executablePath, {
  env = process.env,
  execFileImpl = execFile,
  platform = process.platform,
  timeoutMs = 15000,
} = {}) {
  const resolved = resolveExecutableCommand(executablePath, ['logout'], platform)
  return new Promise(resolve => {
    execFileImpl(resolved.command, resolved.args, {
      encoding: 'utf8', timeout: timeoutMs, windowsHide: true, env,
    }, (error, stdout, stderr) => {
      const output = `${stdout || ''}${stderr || ''}`.trim()
      if (!error) return resolve({ ok: true, status: 'logged_out', output: maskSecret(output).slice(0, 500) })
      return resolve({
        ok: false,
        status: 'error',
        error: maskSecret(error.message || output || String(error)),
      })
    })
  })
}

const cache = new Map()

async function probeAntigravityCapabilities(executablePath, options = {}) {
  const result = await probe.probeCapabilities(executablePath, {
    ...options,
    execFileImpl: combineStdoutAndStderr(options.execFileImpl || execFile),
  })
  if (options.includeLoginStatus === false) return result
  const login = await probeAntigravityLoginStatus(executablePath, options)
  return { ...result, login }
}

function getAntigravityCapabilities(executablePath, options = {}) {
  const key = String(executablePath || '')
  if (!key) return Promise.reject(new Error('Antigravity executable path is required'))
  const now = typeof options.now === 'function' ? options.now : Date.now
  const cached = cache.get(key)
  if (cached && (cached.expiresAt === 0 || cached.expiresAt > now())) return cached.promise
  const entry = { promise: null, expiresAt: 0 }
  entry.promise = probeAntigravityCapabilities(executablePath, options).then(result => {
    if (cache.get(key) === entry) {
      entry.expiresAt = now() + (result.compatible ? COMPATIBLE_CACHE_TTL_MS : DEFAULT_INCOMPATIBLE_CACHE_TTL_MS)
    }
    return result
  }, error => {
    if (cache.get(key) === entry) cache.delete(key)
    throw error
  })
  cache.set(key, entry)
  return entry.promise
}

function clearAntigravityCapabilitiesCache() {
  cache.clear()
  probe.clearCache()
}

module.exports = {
  COMPATIBLE_CACHE_TTL_MS,
  INCOMPATIBLE_CACHE_TTL_MS: DEFAULT_INCOMPATIBLE_CACHE_TTL_MS,
  REQUIRED_CAPABILITIES,
  capabilitiesFromAcpHelp,
  probeAntigravityCapabilities,
  getAntigravityCapabilities,
  probeAntigravityLoginStatus,
  parseAntigravityLoginAccount,
  logoutAntigravity,
  clearAntigravityCapabilitiesCache,
  missingRequiredCapabilities: probe.missingRequiredCapabilities,
  normalizeAntigravityVersion: normalizeVersion,
}
