/**
 * 浏览器预览 URL 策略 parity：renderer ESM 实现
 * （src/workbench/previewUrlPolicy.mjs）与 main CJS 实现
 * （electron/workbench/previewUrlPolicy.cjs）是同一安全契约的两个语言面，
 * 任何输入必须产出逐字节一致的结果；另锁定安全行为（P5：file:// 拒、
 * 非 http(s) scheme 拒、内嵌凭证拒、长度上限）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  isAllowedPreviewUrl as allowEsm,
  isHttpUrl as httpEsm,
  normalizePreviewUrl as normEsm,
} from '../src/workbench/previewUrlPolicy.mjs'

const require = createRequire(import.meta.url)
const {
  isAllowedPreviewUrl: allowCjs,
  isHttpUrl: httpCjs,
  normalizePreviewUrl: normCjs,
} = require('../electron/workbench/previewUrlPolicy.cjs')

const FIXTURES = [
  // 规范化成功路径
  'http://localhost:5173',
  'https://example.com/a?b=c#d',
  'localhost:5173',
  'localhost',
  '127.0.0.1:8080/path',
  'example.com',
  'example.com/path',
  '  http://localhost:5173/  ',
  'HTTP://LOCALHOST:5173',
  'https://user.example.com:8443/x',
  'http://[::1]:5173/',
  // 非 http(s) scheme → 拒
  'file:///C:/x.html',
  'file://D:/x.html',
  'javascript:alert(1)',
  'data:text/html,hi',
  'about:blank',
  'chrome://settings',
  'ftp://example.com',
  'mailto:a@b.c',
  'view-source:http://x.com',
  // 内嵌凭证 → 拒
  'http://user:pass@example.com',
  'https://user@example.com',
  // 空/非法 → ''
  '',
  '   ',
  null,
  undefined,
  42,
  {},
  'http://',
  'https://',
  '://x',
  'http://exa mple.com',
]

const LONG = `http://localhost/${'a'.repeat(5000)}`

test('normalizePreviewUrl ESM/CJS 全夹具 parity', () => {
  for (const fixture of FIXTURES) {
    assert.equal(
      normEsm(fixture),
      normCjs(fixture),
      `normalizePreviewUrl 对 ${JSON.stringify(fixture)} 不一致`
    )
  }
  assert.equal(normEsm(LONG), normCjs(LONG), '超长 URL parity 不一致')
})

test('isAllowedPreviewUrl ESM/CJS 全夹具 parity', () => {
  for (const fixture of FIXTURES) {
    assert.equal(
      allowEsm(fixture),
      allowCjs(fixture),
      `isAllowedPreviewUrl 对 ${JSON.stringify(fixture)} 不一致`
    )
  }
  assert.equal(allowEsm(LONG), allowCjs(LONG), '超长 URL parity 不一致')
})

test('isHttpUrl ESM/CJS 全夹具 parity', () => {
  for (const fixture of FIXTURES) {
    assert.equal(
      httpEsm(fixture),
      httpCjs(fixture),
      `isHttpUrl 对 ${JSON.stringify(fixture)} 不一致`
    )
  }
  assert.equal(httpEsm(LONG), httpCjs(LONG), '超长 URL parity 不一致')
})

test('normalizePreviewUrl 安全行为（P5：只放行 http/https）', () => {
  assert.equal(normEsm('http://localhost:5173'), 'http://localhost:5173/')
  assert.equal(normEsm('localhost:5173'), 'http://localhost:5173/')
  assert.equal(normEsm('https://example.com/a'), 'https://example.com/a')
  assert.equal(normEsm('example.com'), 'http://example.com/')
  // 非 http(s) scheme 一律拒
  assert.equal(normEsm('file:///C:/x.html'), '')
  assert.equal(normEsm('javascript:alert(1)'), '')
  assert.equal(normEsm('data:text/html,hi'), '')
  // 内嵌凭证拒
  assert.equal(normEsm('http://user:pass@example.com'), '')
  // 长度上限
  assert.equal(normEsm(LONG), '')
  assert.equal(normEsm(''), '')
})

test('isAllowedPreviewUrl 是导航授权闸（http/https + 无凭证 + 定长）', () => {
  assert.equal(allowEsm('http://localhost:5173'), true)
  assert.equal(allowEsm('https://example.com'), true)
  assert.equal(allowEsm('file:///C:/x'), false)
  assert.equal(allowEsm('http://user:pass@example.com'), false)
  assert.equal(allowEsm('data:text/html,hi'), false)
  assert.equal(allowEsm(LONG), false)
  assert.equal(allowEsm(''), false)
})

test('isHttpUrl 只判协议族，不带凭证/长度约束（一般分类用）', () => {
  assert.equal(httpEsm('http://localhost:5173'), true)
  assert.equal(httpEsm('http://user:pass@example.com'), true)
  assert.equal(httpEsm('file:///C:/x'), false)
  assert.equal(httpEsm(''), false)
})
