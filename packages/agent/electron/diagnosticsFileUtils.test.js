const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const {
  appendLogLineWithRotation,
  getDiagnosticsEnabled,
  getMindCraftSettingsPath,
  setDiagnosticsEnabled,
  trimTextToMaxBytes,
  writeFileWithMaxBytes,
} = require('./diagnosticsFileUtils')
const { init: facadeInit, _reset: facadeReset, _flush: facadeFlush } = require('./settingsFacade')

const tempDirsToCleanup = []
function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-diag-'))
  tempDirsToCleanup.push(dir)
  return dir
}
// node:test 每个测试文件独立进程：exit 钩子里同步清空临时目录
// （此前无任何清理，%TEMP% 曾堆积上百个 mindcraft-diag-* 测试目录）
process.on('exit', () => {
  for (const dir of tempDirsToCleanup) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}
  }
})

test('trimTextToMaxBytes truncates oversized text', () => {
  const result = trimTextToMaxBytes('x'.repeat(100), 32, { marker: '[cut]' })
  assert.equal(result.truncated, true)
  assert.equal(Buffer.byteLength(result.text, 'utf8') <= 32, true)
  assert.equal(result.text.includes('[cut]'), true)
})

test('appendLogLineWithRotation rotates file after limit', () => {
  const dir = makeTempDir()
  const logPath = path.join(dir, 'diag.log')

  appendLogLineWithRotation(logPath, 'a'.repeat(80), { maxBytes: 64 })
  appendLogLineWithRotation(logPath, 'b'.repeat(80), { maxBytes: 64 })

  assert.equal(fs.existsSync(logPath), true)
  assert.equal(fs.existsSync(`${logPath}.1`), true)
})

test('writeFileWithMaxBytes caps artifact size', () => {
  const dir = makeTempDir()
  const filePath = path.join(dir, 'artifact.txt')
  const result = writeFileWithMaxBytes(filePath, 'z'.repeat(200), { maxBytes: 64 })

  assert.equal(result.truncated, true)
  assert.equal(fs.existsSync(filePath), true)
  assert.equal(fs.statSync(filePath).size <= 64, true)
})

test('diagnostics toggle defaults to disabled and persists in app settings', () => {
  const dir = makeTempDir()
  const fp = path.join(dir, 'app-settings.json')
  try {
    // T198: facade must be initialized for test isolation
    facadeInit(dir)

    assert.equal(getDiagnosticsEnabled(), false)

    const result = setDiagnosticsEnabled(true)
    assert.equal(result.enabled, true)
    facadeFlush();
    assert.equal(getDiagnosticsEnabled(), true)

    const saved = JSON.parse(fs.readFileSync(fp, 'utf8'))
    assert.equal(saved?.diagnostics?.enabled, true)
    assert.equal(saved?.diagnostics?.tokenMetricsDebug, true)
  } finally {
    facadeReset()
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}
  }
})

test('diagnostics toggle only affects explicit opt-in writes', () => {
  const dir = makeTempDir()
  try {
    // T198: facade must be initialized for test isolation
    facadeInit(dir)

    const defaultPath = path.join(dir, 'default.log')
    const gatedPath = path.join(dir, 'gated.log')

    appendLogLineWithRotation(defaultPath, 'default-on\n')
    appendLogLineWithRotation(gatedPath, 'gated-off\n', { respectDiagnosticsToggle: true })

    assert.equal(fs.existsSync(defaultPath), true)
    assert.equal(fs.existsSync(gatedPath), false)
  } finally {
    facadeReset()
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}
  }
})
