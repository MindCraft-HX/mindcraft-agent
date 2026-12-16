'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { EventEmitter } = require('events')

const {
  MANIFEST_BASE,
  manifestPlatform,
  fetchAntigravityLatestVersion,
  installAntigravityCli,
} = require('../packages/agent/electron/antigravity/release')

function httpsFixture(responses) {
  return {
    get(url, onResponse) {
      const request = new EventEmitter()
      request.destroy = error => { if (error) request.emit('error', error) }
      const response = new EventEmitter()
      response.statusCode = 200
      response.resume = () => {}
      const payload = responses[url]
      process.nextTick(() => {
        onResponse(response)
        if (payload) response.emit('data', payload)
        response.emit('end')
      })
      return request
    },
  }
}

test('release: official manifest exposes the latest Windows version', async () => {
  assert.equal(manifestPlatform('win32', 'x64'), 'windows_amd64')
  assert.equal(manifestPlatform('darwin', 'arm64'), '')
  const version = '1.5.31'
  const https = httpsFixture({
    [`${MANIFEST_BASE}/windows_amd64.json`]: Buffer.from(JSON.stringify({
      version, url: 'https://download.example/agy.exe', sha512: 'a'.repeat(128),
    })),
  })
  assert.deepEqual(await fetchAntigravityLatestVersion({ https, platform: 'win32', arch: 'x64' }), { ok: true, version })
})

test('release: install verifies SHA-512 and writes only the verified executable', async () => {
  const payload = Buffer.from('signed-antigravity-fixture-binary')
  const sha512 = crypto.createHash('sha512').update(payload).digest('hex')
  const https = httpsFixture({
    [`${MANIFEST_BASE}/windows_amd64.json`]: Buffer.from(JSON.stringify({
      version: '1.5.31', url: 'https://download.example/agy.exe', sha512,
    })),
    'https://download.example/agy.exe': payload,
  })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-release-'))
  const executablePath = path.join(root, 'install', 'agy.exe')
  try {
    const result = await installAntigravityCli({
      https, platform: 'win32', arch: 'x64', executablePath,
      stagingDir: path.join(root, 'staging'),
    })
    assert.equal(result.success, true)
    assert.equal(result.version, '1.5.31')
    assert.deepEqual(fs.readFileSync(executablePath), payload)
    assert.deepEqual(fs.readdirSync(path.join(root, 'staging')), [])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('release: checksum mismatch never creates the target executable', async () => {
  const https = httpsFixture({
    [`${MANIFEST_BASE}/windows_amd64.json`]: Buffer.from(JSON.stringify({
      version: '1.5.31', url: 'https://download.example/agy.exe', sha512: '0'.repeat(128),
    })),
    'https://download.example/agy.exe': Buffer.from('tampered'),
  })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-release-bad-'))
  const executablePath = path.join(root, 'install', 'agy.exe')
  try {
    await assert.rejects(installAntigravityCli({
      https, platform: 'win32', arch: 'x64', executablePath,
      stagingDir: path.join(root, 'staging'),
    }), error => error.code === 'AGY_CHECKSUM_MISMATCH')
    assert.equal(fs.existsSync(executablePath), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
