import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { renderHtml, resolveMarkdownImageSrc } from '../src/utils/MarkdownIt.js'
import { createDocumentTab } from '../src/components/mdViewer/documentPayload.mjs'

test('resolveMarkdownImageSrc preserves remote and non-file sources', () => {
  const sources = [
    '',
    'https://example.com/a.png',
    'http://example.com/a.png',
    'data:image/png;base64,AAAA',
    'blob:https://example.com/id',
    'mailto:user@example.com',
    'javascript:void(0)',
    'about:blank',
    '//cdn.example.com/a.png',
    './docs/a.png',
  ]
  for (const source of sources) assert.equal(resolveMarkdownImageSrc(source), source)
})

test('resolveMarkdownImageSrc resolves and safely encodes Windows absolute paths', () => {
  assert.equal(
    resolveMarkdownImageSrc('D:\\公司 资料\\智匠#a\\..\\b c.png?raw=1#预览'),
    'file:///D:/%E5%85%AC%E5%8F%B8%20%E8%B5%84%E6%96%99/b%20c.png?raw=1#预览',
  )
  assert.equal(
    resolveMarkdownImageSrc('/D:/repo/./assets/../image%20one.png'),
    'file:///D:/repo/image%20one.png',
    'existing percent escapes must not be encoded twice',
  )
  assert.equal(
    resolveMarkdownImageSrc('D:/repo/a b.png'),
    'file:///D:/repo/a%20b.png',
  )
  assert.equal(
    resolveMarkdownImageSrc('D:/repo/a#b.png#preview'),
    'file:///D:/repo/a%23b.png#preview',
    'a hash inside the filename is encoded while the trailing anchor is preserved',
  )
})

test('resolveMarkdownImageSrc resolves relative and Unix paths from the document directory', () => {
  assert.equal(
    resolveMarkdownImageSrc('../assets/图 1.webp', '/home/alice/project/docs/readme.md'),
    'file:///home/alice/project/assets/%E5%9B%BE%201.webp',
  )
  assert.equal(
    resolveMarkdownImageSrc('./docs/images/a.png', 'D:/repo/README.md'),
    'file:///D:/repo/docs/images/a.png',
  )
  assert.equal(
    resolveMarkdownImageSrc('/docs/img/c.png', 'D:/repo/guides/README.md'),
    'file:///D:/repo/guides/docs/img/c.png',
    'single-slash repository paths are document-relative for Windows documents',
  )
  assert.equal(
    resolveMarkdownImageSrc('../../outside.png', 'D:/repo/guides/README.md'),
    'file:///D:/outside.png',
  )
})

test('resolveMarkdownImageSrc normalizes file URLs without double encoding', () => {
  assert.equal(
    resolveMarkdownImageSrc('file:///D:/a%20b/图 c.png'),
    'file:///D:/a%20b/%E5%9B%BE%20c.png',
  )
  assert.equal(
    resolveMarkdownImageSrc('file://D:\\repo\\a b.png?x=1#preview'),
    'file:///D:/repo/a%20b.png?x=1#preview',
  )
})

test('renderHtml resolves Markdown and native HTML images and adds lazy loading', () => {
  const html = renderHtml(`![local](./docs/images/a.png)

<p align="center"><img src='docs/assets/hero.png' width="800" /></p>

![remote](https://example.com/remote.png)`, { filePath: 'D:/repo/README.md' })

  assert.ok(html.includes('src="file:///D:/repo/docs/images/a.png"'))
  assert.ok(html.includes("src='file:///D:/repo/docs/assets/hero.png'"))
  assert.ok(html.includes('src="https://example.com/remote.png"'))
  assert.ok((html.match(/loading="lazy"/g) || []).length >= 2, 'Markdown images should load lazily')
  assert.ok(html.includes('width="800"'), 'unrelated native HTML attributes stay intact')
})

test('renderHtml never rewrites image examples in fenced or inline code', () => {
  const html = renderHtml(`\`\`\`html
<img src="docs/fenced.png">
\`\`\`

\`<img src="docs/inline.png">\``, { filePath: 'D:/repo/README.md' })

  assert.ok(html.includes('docs/fenced.png'))
  assert.ok(html.includes('docs/inline.png'))
  assert.ok(!html.includes('file:///D:/repo/docs/fenced.png'))
  assert.ok(!html.includes('file:///D:/repo/docs/inline.png'))
})

test('createDocumentTab keeps image and PDF bytes binary without decoding garbled text', () => {
  for (const name of ['pixel.png', 'manual.pdf']) {
    const tab = createDocumentTab({
      name,
      filePath: `D:/repo/${name}`,
      data: { data: [0xff, 0x00, 0x80, 0x41] },
      type: name.endsWith('.png') ? 'image/png' : 'application/pdf',
    })
    assert.equal(tab.viewerType, name.endsWith('.png') ? 'image' : 'pdf')
    assert.equal(tab.text, '')
    assert.deepEqual([...tab.binary], [0xff, 0x00, 0x80, 0x41])
    assert.equal(tab.size, 4)
  }
})

test('document image viewer and Markdown lightbox are wired into the Vue viewers', () => {
  const itemView = readFileSync(new URL('../src/documents/DocumentItemView.vue', import.meta.url), 'utf8')
  const imageViewer = readFileSync(new URL('../src/components/mdViewer/viewers/ImageViewer.vue', import.meta.url), 'utf8')
  const markdownViewer = readFileSync(new URL('../src/components/mdViewer/viewers/MarkdownViewer.vue', import.meta.url), 'utf8')
  const markdownEditor = readFileSync(new URL('../src/components/mdViewer/editors/MarkdownEditor.vue', import.meta.url), 'utf8')

  assert.ok(itemView.includes('image: ImageViewer'))
  assert.ok(itemView.includes('size: tab.size || 0'))
  assert.ok(itemView.includes("mimeType: tab.mimeType || ''"))
  assert.ok(imageViewer.includes('URL.createObjectURL'))
  assert.ok(imageViewer.includes('URL.revokeObjectURL'))
  assert.ok(imageViewer.includes('@wheel.ctrl.prevent'))
  assert.ok(markdownViewer.includes('<Teleport to="body">'))
  assert.ok(markdownViewer.includes("target.closest('a[href]')"))
  assert.ok(markdownEditor.includes("{ filePath: props.filePath }"))
})
