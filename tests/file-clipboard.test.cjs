const test = require('node:test')
const assert = require('node:assert/strict')

const {
  copyFilesToClipboard,
  psSingleQuoteLiteral,
} = require('../electron/mainModules/fileClipboard')

test('psSingleQuoteLiteral doubles single quotes', () => {
  assert.equal(psSingleQuoteLiteral("D:\\repo\\a'b.txt"), "'D:\\repo\\a''b.txt'")
  assert.equal(psSingleQuoteLiteral('plain.txt'), "'plain.txt'")
})

test('copyFilesToClipboard rejects empty path lists', async () => {
  const result = await copyFilesToClipboard([], { platform: 'win32' })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'empty-paths')

  const blank = await copyFilesToClipboard(['  '], { platform: 'win32' })
  assert.equal(blank.ok, false)
  assert.equal(blank.reason, 'empty-paths')
})

test('copyFilesToClipboard on win32 spawns powershell Set-Clipboard -LiteralPath', async () => {
  const calls = []
  const result = await copyFilesToClipboard(['D:\\repo\\a.png', "D:\\repo\\b'b.txt"], {
    platform: 'win32',
    execFileImpl: (file, args, options, callback) => {
      calls.push({ file, args, options })
      callback(null)
    },
  })
  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].file, 'powershell.exe')
  assert.equal(calls[0].options.windowsHide, true)
  const command = calls[0].args[calls[0].args.length - 1]
  assert.match(command, /Set-Clipboard -LiteralPath/)
  assert.ok(command.includes("'D:\\repo\\a.png'"))
  assert.ok(command.includes("'D:\\repo\\b''b.txt'"))
  assert.ok(calls[0].args.includes('-NoProfile'))
  assert.ok(calls[0].args.includes('-NonInteractive'))
})

test('copyFilesToClipboard on win32 maps execFile errors to copy-file-failed', async () => {
  const result = await copyFilesToClipboard(['D:\\repo\\a.png'], {
    platform: 'win32',
    execFileImpl: (file, args, options, callback) => {
      callback(new Error('spawn powershell.exe ENOENT'))
    },
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'copy-file-failed')
  assert.match(String(result.error), /ENOENT/)
})

test('copyFilesToClipboard on darwin uses osascript POSIX file', async () => {
  const calls = []
  const result = await copyFilesToClipboard(['/Users/x/a.png'], {
    platform: 'darwin',
    execFileImpl: (file, args, options, callback) => {
      calls.push({ file, args })
      callback(null)
    },
  })
  assert.equal(result.ok, true)
  assert.equal(calls[0].file, 'osascript')
  assert.match(calls[0].args.join(' '), /set the clipboard to/)
  assert.match(calls[0].args.join(' '), /POSIX file/)
})

test('copyFilesToClipboard returns unsupported-platform on linux', async () => {
  const result = await copyFilesToClipboard(['/home/x/a.png'], { platform: 'linux' })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'unsupported-platform')
})
