'use strict'

/**
 * 浏览器预览 URL 鉴权策略（计划 5.2）：
 * - will-navigate：同源放行；异源 http(s) 转 open-external；file:// 等一律 deny。
 * - window.open / target=_blank：一律不开子窗口——http(s) 转 open-external，其余 deny。
 * 纯逻辑模块，无 electron 依赖。
 */

const assert = require('node:assert/strict')
const test = require('node:test')

const { decideNavigation, decideWindowOpen, sameOrigin } = require('../electron/browser-preview/previewUrlAuth')

test('decideNavigation：同源放行（含端口/路径/查询差异）', () => {
  assert.deepEqual(decideNavigation({ currentUrl: 'http://localhost:5173/a', targetUrl: 'http://localhost:5173/b' }), {
    action: 'allow', url: 'http://localhost:5173/b',
  })
  assert.deepEqual(decideNavigation({ currentUrl: 'https://example.com/x?q=1', targetUrl: 'https://example.com/y#frag' }), {
    action: 'allow', url: 'https://example.com/y#frag',
  })
  // 当前页缺失（首次加载）→ 以目标为基线放行首跳
  assert.deepEqual(decideNavigation({ currentUrl: '', targetUrl: 'http://localhost:5173/' }), {
    action: 'allow', url: 'http://localhost:5173/',
  })
})

test('decideNavigation：异源 http(s) 转 open-external（跨站跳转不在 APP 内发生）', () => {
  const r = decideNavigation({ currentUrl: 'http://localhost:5173/', targetUrl: 'https://other.example/login' })
  assert.equal(r.action, 'open-external')
  assert.equal(r.url, 'https://other.example/login')
  // 同 host 不同 scheme 视为异源（http→https 升级跨源）
  assert.equal(decideNavigation({ currentUrl: 'http://example.com/', targetUrl: 'https://example.com/' }).action, 'open-external')
})

test('decideNavigation：file:// 与非 http(s)/带凭证/畸形一律 deny', () => {
  assert.equal(decideNavigation({ currentUrl: 'http://localhost:5173/', targetUrl: 'file:///C:/x.html' }).action, 'deny')
  assert.equal(decideNavigation({ currentUrl: 'http://localhost:5173/', targetUrl: 'javascript:alert(1)' }).action, 'deny')
  assert.equal(decideNavigation({ currentUrl: 'http://localhost:5173/', targetUrl: 'data:text/html,hi' }).action, 'deny')
  assert.equal(decideNavigation({ currentUrl: 'http://localhost:5173/', targetUrl: 'http://user:pass@localhost:5173/' }).action, 'deny')
  assert.equal(decideNavigation({ currentUrl: 'http://localhost:5173/', targetUrl: '' }).action, 'deny')
  assert.equal(decideNavigation({ currentUrl: 'http://localhost:5173/', targetUrl: 'http://localhost:5173/\0evil' }).action, 'deny')
  const long = `http://localhost/${'a'.repeat(5000)}`
  assert.equal(decideNavigation({ currentUrl: 'http://localhost:5173/', targetUrl: long }).action, 'deny')
})

test('decideWindowOpen：http(s) 转 open-external，其余 deny', () => {
  assert.deepEqual(decideWindowOpen({ targetUrl: 'https://example.com/x' }), { action: 'open-external', url: 'https://example.com/x' })
  assert.equal(decideWindowOpen({ targetUrl: 'http://localhost:5173' }).action, 'open-external')
  assert.equal(decideWindowOpen({ targetUrl: 'file:///C:/x.html' }).action, 'deny')
  assert.equal(decideWindowOpen({ targetUrl: 'javascript:alert(1)' }).action, 'deny')
  assert.equal(decideWindowOpen({ targetUrl: '' }).action, 'deny')
  assert.equal(decideWindowOpen({ targetUrl: undefined }).action, 'deny')
})

test('sameOrigin：URL 解析失败返回 false（不抛）', () => {
  assert.equal(sameOrigin('http://a.com', 'http://a.com'), true)
  assert.equal(sameOrigin('http://a.com', 'http://b.com'), false)
  assert.equal(sameOrigin('not-a-url', 'http://a.com'), false)
  assert.equal(sameOrigin(null, 'http://a.com'), false)
})
