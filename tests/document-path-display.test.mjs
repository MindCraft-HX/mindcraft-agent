import assert from 'node:assert/strict'
import test from 'node:test'

import { compactDocumentPath } from '../src/components/mdViewer/documentPathDisplay.mjs'

test('边界14：长 Windows 路径收敛为「…\\父目录\\文件名」，完整路径不进入工具栏', () => {
  assert.equal(
    compactDocumentPath('D:\\公司资料\\智匠MindCraft\\RD开发资料\\mindcraft-agent\\docs\\workbench-ui-design.html'),
    '…\\docs\\workbench-ui-design.html',
  )
})

test('边界14：短路径（≤2 段）原样保留', () => {
  assert.equal(compactDocumentPath('D:\\a.md'), 'D:\\a.md')
  assert.equal(compactDocumentPath('README.md'), 'README.md')
  assert.equal(compactDocumentPath('docs\\a.md'), 'docs\\a.md')
})

test('边界14：POSIX 路径用 / 分隔符紧凑化', () => {
  assert.equal(compactDocumentPath('/home/user/repo/docs/a.md'), '…/docs/a.md')
  assert.equal(compactDocumentPath('/a.md'), '/a.md')
})

test('边界14：空值/空白安全', () => {
  assert.equal(compactDocumentPath(''), '')
  assert.equal(compactDocumentPath(null), '')
  assert.equal(compactDocumentPath(undefined), '')
  assert.equal(compactDocumentPath('   '), '')
})
