import assert from 'node:assert/strict'
import {
  inferDocumentExtension,
  resolveDocumentViewerType,
  isPreviewableDocument,
} from '../src/components/mdViewer/viewerRegistry.mjs'

assert.equal(inferDocumentExtension('README.MD'), 'md')
assert.equal(inferDocumentExtension('D:/work/src/App.vue'), 'vue')
assert.equal(inferDocumentExtension('archive.tar.gz'), 'gz')
assert.equal(inferDocumentExtension('no-extension'), '')
assert.equal(inferDocumentExtension('.env'), 'env')

assert.equal(resolveDocumentViewerType({ filePath: 'README.md' }), 'markdown')
assert.equal(resolveDocumentViewerType({ filePath: 'demo.vue' }), 'code')
assert.equal(resolveDocumentViewerType({ filePath: 'script.py' }), 'code')
assert.equal(resolveDocumentViewerType({ filePath: 'main.java' }), 'code')
assert.equal(resolveDocumentViewerType({ filePath: 'build.toml' }), 'code')
assert.equal(resolveDocumentViewerType({ filePath: '.env' }), 'code')
assert.equal(resolveDocumentViewerType({ filePath: 'shell.sh' }), 'code')
assert.equal(resolveDocumentViewerType({ filePath: 'index.c' }), 'code')
assert.equal(resolveDocumentViewerType({ filePath: 'app.hpp' }), 'code')
assert.equal(resolveDocumentViewerType({ filePath: 'index.html' }), 'html')
assert.equal(resolveDocumentViewerType({ filePath: 'manual.pdf' }), 'pdf')
assert.equal(resolveDocumentViewerType({ filePath: 'slides.pptx' }), 'unsupported')

// SVG 独立 viewer：图形预览（img data URI）+ 源码编辑（不再落入纯文本 code 分支）
assert.equal(resolveDocumentViewerType({ filePath: 'logo.svg' }), 'svg')
assert.equal(resolveDocumentViewerType({ filePath: 'D:/work/assets/icon.SVG' }), 'svg')

assert.equal(isPreviewableDocument({ filePath: 'note.md' }), true)
assert.equal(isPreviewableDocument({ filePath: 'component.ts' }), true)
assert.equal(isPreviewableDocument({ filePath: 'script.py' }), true)
assert.equal(isPreviewableDocument({ filePath: 'main.java' }), true)
assert.equal(isPreviewableDocument({ filePath: 'page.html' }), true)
assert.equal(isPreviewableDocument({ filePath: 'file.pdf' }), true)
assert.equal(isPreviewableDocument({ filePath: 'diagram.svg' }), true)
assert.equal(isPreviewableDocument({ filePath: 'sheet.xlsx' }), false)

console.log('document viewer registry test passed')
