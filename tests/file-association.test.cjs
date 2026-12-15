const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const {
  findAssociatedMarkdownPath,
  resolveMarkdownFileUrl,
  describeArgumentKind,
} = require('../electron/fileAssociation')

/** 真实临时目录里的 Markdown 文档：目录名带空格与非 ASCII，覆盖百分号编码场景。 */
function createFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-file-association-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const dir = path.join(root, '项目 docs', '子 目录')
  fs.mkdirSync(dir, { recursive: true })
  const mdPath = path.join(dir, 'font-naming.md')
  fs.writeFileSync(mdPath, '# fixture\n', 'utf8')
  const txtPath = path.join(dir, 'notes.txt')
  fs.writeFileSync(txtPath, 'notes\n', 'utf8')
  return { root, mdPath, txtPath, missingMd: path.join(dir, 'missing.md') }
}

const toUrl = (filePath, { encoded = true, host = '', slashes = 3 } = {}) => {
  const authority = host ? `//${host}/` : slashes === 3 ? '///' : '/'
  const body = filePath.replace(/\\/g, '/').replace(/^\/+/, '')
  const url = `file:${authority}${body}`
  return encoded ? encodeURI(url) : url
}

test('findAssociatedMarkdownPath extracts an existing markdown argument', () => {
  const filePath = path.resolve('C:/docs/README.md')
  const result = findAssociatedMarkdownPath([
    'C:/Program Files/MindCraft-Agent/MindCraft-Agent.exe',
    '--original-process-start-time=123',
    filePath,
  ], { existsSync: candidate => candidate === filePath })

  assert.equal(result, filePath)
})

test('findAssociatedMarkdownPath ignores flags, unsupported extensions, and missing files', () => {
  const result = findAssociatedMarkdownPath([
    '--inspect',
    'C:/docs/readme.txt',
    'C:/docs/missing.markdown',
  ], { existsSync: () => false })

  assert.equal(result, null)
})

test('findAssociatedMarkdownPath recognizes file URL arguments (percent-encoded and raw)', t => {
  const { mdPath } = createFixture(t)
  const expected = path.resolve(mdPath)
  const forms = {
    'path': mdPath,
    'forward slashes': mdPath.replace(/\\/g, '/'),
    'file url encoded': pathToFileURL(mdPath).href,
    'file url raw non-ascii + spaces': toUrl(mdPath, { encoded: false }),
    'file url localhost': toUrl(mdPath, { host: 'localhost' }),
    'file url single slash': toUrl(mdPath, { slashes: 1 }),
    'file url with fragment': `${toUrl(mdPath)}#section`,
    'wrapped in double quotes': `"${mdPath}"`,
  }

  for (const [label, argument] of Object.entries(forms)) {
    assert.equal(
      findAssociatedMarkdownPath(['C:/app/MindCraft-Agent.exe', argument]),
      expected,
      `expected the ${label} form to resolve to the document`,
    )
  }
})

test('findAssociatedMarkdownPath resolves a relative argument against the launching directory', t => {
  const { root, mdPath } = createFixture(t)

  assert.equal(
    findAssociatedMarkdownPath(['app.exe', path.relative(root, mdPath)], { cwd: root }),
    path.resolve(mdPath),
  )
  // 未提供启动目录时退回当前工作目录：相对参数找不到文件 → 不打开
  assert.equal(findAssociatedMarkdownPath(['app.exe', path.relative(root, mdPath)]), null)
})

test('findAssociatedMarkdownPath ignores file URLs that are not existing markdown documents', t => {
  const { mdPath, txtPath, missingMd } = createFixture(t)
  const result = findAssociatedMarkdownPath([
    '--inspect=5858',
    toUrl(txtPath),
    toUrl(missingMd),
    toUrl(missingMd, { host: 'some-other-host' }),
    'https://example.com/font-naming.md',
  ])

  assert.equal(result, null)
})

test('resolveMarkdownFileUrl maps an existing markdown file URL to its path only', t => {
  const { mdPath, txtPath, missingMd } = createFixture(t)

  assert.equal(resolveMarkdownFileUrl(toUrl(mdPath)), path.resolve(mdPath))
  assert.equal(resolveMarkdownFileUrl(toUrl(missingMd)), null)
  assert.equal(resolveMarkdownFileUrl(toUrl(txtPath)), null)
  assert.equal(resolveMarkdownFileUrl('https://example.com/a.md'), null)
  assert.equal(resolveMarkdownFileUrl(pathToFileURL(txtPath).href), null)
  assert.equal(resolveMarkdownFileUrl(null), null)
})

test('describeArgumentKind reports argument shapes without exposing their content', () => {
  assert.equal(describeArgumentKind('C:\\app\\MindCraft-Agent.exe'), 'other')
  assert.equal(describeArgumentKind('--original-process-start-time=123'), 'flag')
  assert.equal(describeArgumentKind('D:\\docs\\font-naming.md'), 'markdown-path')
  assert.equal(describeArgumentKind('"D:\\docs\\font-naming.md"'), 'markdown-path')
  assert.equal(describeArgumentKind('file:///D:/docs/font-naming.md'), 'file-url')
  assert.equal(describeArgumentKind('file:///D:/docs/notes.txt'), 'file-url')
  assert.equal(describeArgumentKind(undefined), 'other')
})
