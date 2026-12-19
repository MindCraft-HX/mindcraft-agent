'use strict'

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { Transform } = require('stream')
const { finished, pipeline } = require('stream/promises')
const { getDefaultAntigravityExecutablePath } = require('./environment')

const MANIFEST_BASE = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests'
// 清单只有几百字节，请求仍然按这个总时限计（行为不变）。它不再用于二进制，见下面两个超时。
const REQUEST_TIMEOUT_MS = 15000
const MAX_MANIFEST_BYTES = 64 * 1024
// 官方 Windows 二进制是单个 exe：1.6.1 为 325,098,784 字节（310 MiB），1.5.31 为 308,200,680 字节。
// 旧上限 256 MiB 比两者都小，应用内安装与更新对官方包必然失败。1 GiB 约为当前体积的 3.3 倍，
// 同时仍然有界，异常大的响应不会把磁盘写满。清单里没有 size 字段，所以上限只在下载时执行：
// 响应头声明了 Content-Length 就先比对一次，下载过程中再按累计字节截断。
const MAX_BINARY_BYTES = 1024 * 1024 * 1024
// 二进制不设总时限，只限制“多久没动静”。实测到官方对象的首字节约 0.7 秒、吞吐约 0.6 MiB/s
//（整包约 8 分钟），链路再慢几倍时任何固定的总时限要么误杀、要么大到没有约束力；
// 连接真正卡死时下面两个空闲判定已经能发现。
const FIRST_BYTE_TIMEOUT_MS = 30000
const IDLE_TIMEOUT_MS = 60000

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

/** 发出 GET 并等到响应头。只把“发出请求 → 收到响应头”这一段限制在 timeoutMs 内，之后交给空闲超时。 */
function waitForResponseHeaders(https, url, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false
    let timer = null
    let request
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(value)
    }
    try {
      request = https.get(url, response => {
        // 从这里到 pipeline 接手之间连接若断开，error 事件不能没有人接。
        response.on('error', () => {})
        finish(null, { request, response })
      })
    } catch (error) {
      finish(error)
      return
    }
    // 响应开始之后，同一个网络错误还会在 request 上再触发一次；没有监听器进程会因此退出。
    request.on('error', finish)
    timer = setTimeout(() => {
      const error = Object.assign(new Error(`Request timed out after ${timeoutMs}ms`), { code: 'ETIMEDOUT' })
      request.destroy(error)
      finish(error)
    }, timeoutMs)
  })
}

/**
 * 把响应体边下载边写进 target，SHA-512 在流上算，返回文件的摘要。响应体不整块进内存。
 * 失败（超限、超时、连接中断、写盘失败）时以对应的错误拒绝；此时文件句柄已经关闭，
 * target 里的半截内容由调用方删除。
 */
async function streamResponseToFile({ request, response, target, maxBytes, idleTimeoutMs }) {
  const hash = crypto.createHash('sha512')
  let bytes = 0
  let idleTimer = null
  let idleTimeout = null
  const armIdleTimer = () => {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      idleTimeout = Object.assign(new Error(`Request timed out after ${idleTimeoutMs}ms`), { code: 'ETIMEDOUT' })
      // 断开连接让响应以错误结束，pipeline 随之拒绝；下面把原因换成超时。
      request.destroy(idleTimeout)
      response.destroy(idleTimeout)
    }, idleTimeoutMs)
  }
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length
      if (bytes > maxBytes) {
        callback(Object.assign(new Error('Response exceeds the allowed size'), { code: 'ERR_BODY_TOO_LARGE' }))
        return
      }
      hash.update(chunk)
      armIdleTimer()
      callback(null, chunk)
    },
  })
  // 响应体收完之后剩下的只是落盘，不再按网络空闲计时。
  response.once('end', () => clearTimeout(idleTimer))
  const output = fs.createWriteStream(target, { flags: 'wx' })
  armIdleTimer()
  try {
    await pipeline(response, meter, output)
  } catch (error) {
    throw idleTimeout || error
  } finally {
    clearTimeout(idleTimer)
    // pipeline 结束（含出错）时各个流都已关闭；它若在校验参数阶段就失败，不会去关 output。
    // 这里兜底并等到关闭：Windows 上句柄不关，文件删不掉，目录也枚举不了。
    output.destroy()
    await finished(output).catch(() => {})
  }
  return hash.digest('hex')
}

/**
 * 下载官方二进制到 target，返回 SHA-512。超时只有两种：等到响应头的 firstByteTimeoutMs，
 * 以及响应头之后相邻两块数据之间的 idleTimeoutMs；没有总时限。
 */
async function downloadBinary({ https, url, target, maxBytes, firstByteTimeoutMs, idleTimeoutMs }) {
  const { request, response } = await waitForResponseHeaders(https, url, firstByteTimeoutMs)
  if (response.statusCode !== 200) {
    response.resume()
    throw Object.assign(new Error(`HTTP ${response.statusCode}`), { code: 'ERR_HTTP_STATUS' })
  }
  const declared = response.headers?.['content-length']
  if (/^\d+$/.test(String(declared)) && Number(declared) > maxBytes) {
    request.destroy()
    throw Object.assign(new Error('Response exceeds the allowed size'), { code: 'ERR_BODY_TOO_LARGE' })
  }
  return streamResponseToFile({ request, response, target, maxBytes, idleTimeoutMs })
}

async function installAntigravityCli({
  https = require('https'), platform = process.platform, arch = process.arch,
  executablePath = getDefaultAntigravityExecutablePath({ platform }),
  stagingDir,
  maxBinaryBytes = MAX_BINARY_BYTES,
  firstByteTimeoutMs = FIRST_BYTE_TIMEOUT_MS,
  idleTimeoutMs = IDLE_TIMEOUT_MS,
} = {}) {
  if (!executablePath) throw Object.assign(new Error('No Antigravity installation path is available'), { code: 'AGY_INSTALL_PATH_MISSING' })
  if (!stagingDir) throw new Error('stagingDir is required')
  const manifest = await readManifest({ https, platform, arch })
  await fs.promises.mkdir(stagingDir, { recursive: true })
  const staged = path.join(stagingDir, `agy-${manifest.version}-${process.pid}.exe`)
  try {
    // 校验通过之前，已经存在的可执行文件不被读取，也不被改写。
    const actual = await downloadBinary({
      https, url: manifest.url, target: staged, maxBytes: maxBinaryBytes, firstByteTimeoutMs, idleTimeoutMs,
    })
    if (actual !== manifest.sha512) {
      throw Object.assign(new Error('Antigravity CLI checksum verification failed'), { code: 'AGY_CHECKSUM_MISMATCH' })
    }
    await fs.promises.mkdir(path.dirname(executablePath), { recursive: true })
    await fs.promises.copyFile(staged, executablePath)
  } finally {
    await fs.promises.rm(staged, { force: true, maxRetries: 3, retryDelay: 50 }).catch(() => {})
  }
  return { success: true, path: executablePath, version: manifest.version }
}

module.exports = {
  MANIFEST_BASE,
  MAX_BINARY_BYTES,
  manifestPlatform,
  fetchAntigravityLatestVersion,
  installAntigravityCli,
}
