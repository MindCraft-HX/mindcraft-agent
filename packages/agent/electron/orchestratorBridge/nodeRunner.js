'use strict'

const fs = require('fs')
const path = require('path')
const { execFile } = require('child_process')
const { getFullEnv } = require('../shared/shellPathHelper')

const MIN_NODE_MAJOR = 18
const DEFAULT_PROBE_TIMEOUT_MS = 2500

let _cachedSystemNodePath
let _probePromise = null

function parseNodeMajorVersion(versionOutput = '') {
  const match = /^\s*v?(\d+)\.(\d+)\.(\d+)/.exec(String(versionOutput || ''))
  if (!match) return 0
  const major = Number(match[1])
  return Number.isInteger(major) && major > 0 ? major : 0
}

function readPathValue(env = {}) {
  if (!env || typeof env !== 'object') return ''
  if (typeof env.PATH === 'string' && env.PATH) return env.PATH
  if (typeof env.Path === 'string' && env.Path) return env.Path
  for (const [key, val] of Object.entries(env)) {
    if (key.toLowerCase() === 'path' && typeof val === 'string') return val
  }
  return ''
}

function normalizeComparablePath(filePath, platform = process.platform) {
  const resolved = path.resolve(String(filePath || ''))
  return platform === 'win32' ? resolved.toLowerCase() : resolved
}

function findCandidateNodeExecutables({
  env = null,
  platform = process.platform,
  execPath = process.execPath,
  fsImpl = fs,
} = {}) {
  const effectiveEnv = env || getFullEnv()
  const rawPath = readPathValue(effectiveEnv)
  if (!rawPath) return []
  const delimiter = platform === 'win32' ? ';' : ':'
  const binaryNames = platform === 'win32' ? ['node.exe'] : ['node']
  const normalizedExecPath = execPath ? normalizeComparablePath(execPath, platform) : ''
  const seen = new Set()
  const candidates = []

  for (const rawDir of rawPath.split(delimiter)) {
    const dir = String(rawDir || '').trim().replace(/^"+|"+$/g, '')
    if (!dir) continue
    for (const binary of binaryNames) {
      const candidate = path.join(dir, binary)
      const norm = normalizeComparablePath(candidate, platform)
      if (!norm || norm === normalizedExecPath || seen.has(norm)) continue
      seen.add(norm)
      try {
        const st = fsImpl.statSync(candidate)
        if (st && st.isFile()) candidates.push(candidate)
      } catch (_) {}
    }
  }
  return candidates
}

function verifyNodeExecutableAsync(candidatePath, {
  execFileImpl = execFile,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  minMajor = MIN_NODE_MAJOR,
} = {}) {
  return new Promise(resolve => {
    try {
      execFileImpl(
        candidatePath,
        ['--version'],
        {
          timeout: timeoutMs,
          windowsHide: true,
          env: { PATH: process.env.PATH || '' },
        },
        (error, stdout) => {
          if (error) {
            resolve(false)
            return
          }
          const major = parseNodeMajorVersion(stdout)
          resolve(major >= minMajor)
        },
      )
    } catch (_) {
      resolve(false)
    }
  })
}

async function probeSystemNodeExecutableAsync({
  env = null,
  platform = process.platform,
  execPath = process.execPath,
  fsImpl = fs,
  execFileImpl = execFile,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  minMajor = MIN_NODE_MAJOR,
} = {}) {
  const candidates = findCandidateNodeExecutables({ env, platform, execPath, fsImpl })
  for (const candidate of candidates) {
    const ok = await verifyNodeExecutableAsync(candidate, { execFileImpl, timeoutMs, minMajor })
    if (ok) return candidate
  }
  return ''
}

function warmMcpNodeRunner(options = {}) {
  const electronVersion = Object.prototype.hasOwnProperty.call(options, 'electronVersion')
    ? options.electronVersion
    : process.versions?.electron
  if (!electronVersion) {
    return Promise.resolve('')
  }
  if (_cachedSystemNodePath !== undefined && !options.force) {
    return Promise.resolve(_cachedSystemNodePath)
  }
  if (_probePromise && !options.force) return _probePromise
  const task = probeSystemNodeExecutableAsync(options)
    .then(found => {
      _cachedSystemNodePath = found || ''
      return _cachedSystemNodePath
    })
    .catch(() => {
      _cachedSystemNodePath = ''
      return ''
    })
    .finally(() => {
      if (_probePromise === task) _probePromise = null
    })
  _probePromise = task
  return task
}

/**
 * Resolve the executable command and whether ELECTRON_RUN_AS_NODE=1 is needed
 * to launch `mcpStdioServer.js`.
 *
 * - Inside Electron (`process.versions.electron` present), prefers a verified
 *   system `node.exe` / `node` (>= v18) to save ~80 MB RSS per concurrent MCP bridge.
 * - Falls back seamlessly to `process.execPath` with `ELECTRON_RUN_AS_NODE: '1'`
 *   when Node.js is absent or older than v18.
 */
function resolveMcpNodeRunner({
  executablePath,
  execPath = process.execPath,
  electronVersion = process.versions?.electron,
  systemNodePath,
} = {}) {
  if (executablePath !== undefined) {
    const isSystemNode = Boolean(systemNodePath && executablePath === systemNodePath)
    return {
      command: executablePath,
      useElectronRunAsNode: !isSystemNode,
      source: isSystemNode ? 'system-node' : 'explicit-exec',
    }
  }
  const detectedNode = systemNodePath !== undefined
    ? String(systemNodePath || '').trim()
    : (electronVersion ? String(_cachedSystemNodePath || '').trim() : '')
  if (detectedNode) {
    return {
      command: detectedNode,
      useElectronRunAsNode: false,
      source: 'system-node',
    }
  }
  return {
    command: execPath,
    useElectronRunAsNode: true,
    source: 'electron-fallback',
  }
}

function setMcpNodeRunnerCacheForTest(nodePath) {
  _cachedSystemNodePath = nodePath === undefined ? undefined : String(nodePath || '')
  _probePromise = null
}

function resetMcpNodeRunnerCacheForTest() {
  _cachedSystemNodePath = undefined
  _probePromise = null
}

if (process.versions?.electron) {
  void warmMcpNodeRunner()
}

module.exports = {
  MIN_NODE_MAJOR,
  parseNodeMajorVersion,
  findCandidateNodeExecutables,
  probeSystemNodeExecutableAsync,
  warmMcpNodeRunner,
  resolveMcpNodeRunner,
  setMcpNodeRunnerCacheForTest,
  resetMcpNodeRunnerCacheForTest,
}
