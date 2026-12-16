'use strict'

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { getDefaultAntigravityExecutablePath } = require('./environment')

const MANIFEST_BASE = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests'
const REQUEST_TIMEOUT_MS = 15000
const MAX_MANIFEST_BYTES = 64 * 1024
const MAX_BINARY_BYTES = 256 * 1024 * 1024

function manifestPlatform(platform = process.platform, arch = process.arch) {
  if (platform !== 'win32') return ''
  if (arch === 'x64') return 'windows_amd64'
  if (arch === 'arm64') return 'windows_arm64'
  return ''
}

function requestBuffer(https, url, { timeoutMs = REQUEST_TIMEOUT_MS, maxBytes } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false
    const chunks = []
    let size = 0
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(value)
    }
    const timer = setTimeout(() => {
      const error = Object.assign(new Error(`Request timed out after ${timeoutMs}ms`), { code: 'ETIMEDOUT' })
      request.destroy(error)
      finish(error)
    }, timeoutMs)
    const request = https.get(url, response => {
      if (response.statusCode !== 200) {
        response.resume()
        finish(Object.assign(new Error(`HTTP ${response.statusCode}`), { code: 'ERR_HTTP_STATUS' }))
        return
      }
      response.on('data', chunk => {
        size += chunk.length
        if (maxBytes && size > maxBytes) {
          request.destroy()
          finish(Object.assign(new Error('Response exceeds the allowed size'), { code: 'ERR_BODY_TOO_LARGE' }))
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => finish(null, Buffer.concat(chunks)))
      response.on('error', finish)
      response.on('aborted', () => finish(new Error('Response aborted')))
    })
    request.on('error', finish)
  })
}

async function readManifest({ https = require('https'), platform = process.platform, arch = process.arch } = {}) {
  const target = manifestPlatform(platform, arch)
  if (!target) throw Object.assign(new Error('Automatic Antigravity installation is currently supported on Windows only'), { code: 'AGY_INSTALL_UNSUPPORTED' })
  const buffer = await requestBuffer(https, `${MANIFEST_BASE}/${target}.json`, { maxBytes: MAX_MANIFEST_BYTES })
  let manifest
  try { manifest = JSON.parse(buffer.toString('utf8')) } catch (error) {
    throw Object.assign(new Error('Antigravity release manifest is not valid JSON'), { code: 'ERR_PARSE', cause: error })
  }
  const version = String(manifest?.version || '').trim()
  const url = String(manifest?.url || '').trim()
  const sha512 = String(manifest?.sha512 || '').trim().toLowerCase()
  if (!version || !/^https:\/\//.test(url) || !/^[a-f0-9]{128}$/.test(sha512)) {
    throw Object.assign(new Error('Antigravity release manifest is incomplete'), { code: 'ERR_PARSE' })
  }
  return { version, url, sha512 }
}

async function fetchAntigravityLatestVersion(options = {}) {
  try {
    const manifest = await readManifest(options)
    return { ok: true, version: manifest.version }
  } catch (error) {
    return {
      ok: false,
      reason: error?.code === 'ETIMEDOUT' ? 'timeout' : (error?.code === 'ERR_PARSE' ? 'parse' : 'network'),
      error: String(error?.message || error),
    }
  }
}

async function installAntigravityCli({
  https = require('https'), platform = process.platform, arch = process.arch,
  executablePath = getDefaultAntigravityExecutablePath({ platform }),
  stagingDir,
} = {}) {
  if (!executablePath) throw Object.assign(new Error('No Antigravity installation path is available'), { code: 'AGY_INSTALL_PATH_MISSING' })
  if (!stagingDir) throw new Error('stagingDir is required')
  const manifest = await readManifest({ https, platform, arch })
  const payload = await requestBuffer(https, manifest.url, { maxBytes: MAX_BINARY_BYTES })
  const actual = crypto.createHash('sha512').update(payload).digest('hex')
  if (actual !== manifest.sha512) {
    throw Object.assign(new Error('Antigravity CLI checksum verification failed'), { code: 'AGY_CHECKSUM_MISMATCH' })
  }
  await fs.promises.mkdir(stagingDir, { recursive: true })
  const staged = path.join(stagingDir, `agy-${manifest.version}-${process.pid}.exe`)
  try {
    await fs.promises.writeFile(staged, payload, { flag: 'wx' })
    await fs.promises.mkdir(path.dirname(executablePath), { recursive: true })
    await fs.promises.copyFile(staged, executablePath)
  } finally {
    await fs.promises.rm(staged, { force: true }).catch(() => {})
  }
  return { success: true, path: executablePath, version: manifest.version }
}

module.exports = {
  MANIFEST_BASE,
  manifestPlatform,
  fetchAntigravityLatestVersion,
  installAntigravityCli,
}
