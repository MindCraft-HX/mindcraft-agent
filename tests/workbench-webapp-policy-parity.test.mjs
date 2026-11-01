/**
 * webappPolicy CJS 镜像 parity（W5）：
 * electron/webapp/webappPolicy.cjs 是 src/workbench/webapp/protocol/
 * workspaceManifest.mjs 的主进程镜像（main 不能 import ESM，双面惯例
 * 见 previewUrlPolicy parity 测试）。本测试钉住两面在策略矩阵上行为一致：
 * - 导航分类（allow / open-external / deny，含 SSO 跨 origin 与白名单外转出）；
 * - window.open 分类（http(s) 转系统浏览器、其余 deny）；
 * - manifest → policy 归一化与导航白名单口径一致。
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'

import {
  decideManagedNavigation as decideNavEsm,
  decideManagedWindowOpen as decideOpenEsm,
  navigationAllowlist as allowlistEsm,
  normalizeWorkspaceManifest,
} from '../src/workbench/webapp/protocol/workspaceManifest.mjs'

const require = createRequire(import.meta.url)
const {
  normalizeManagedAppPolicy,
  decideManagedNavigation,
  decideManagedWindowOpen,
} = require('../electron/webapp/webappPolicy.cjs')

const MANIFEST = normalizeWorkspaceManifest({
  schemaVersion: 1,
  workspaceId: 'zhijiang-erp',
  displayName: '智匠 ERP',
  startUrl: 'https://erp-test.mindcraft.example/customers',
  allowedOrigins: ['https://erp-test.mindcraft.example'],
  ssoOrigins: ['https://sso-test.mindcraft.example'],
})

test('镜像可从 manifest 归一化出等价 policy（含 SSO 白名单合并）', () => {
  const policy = normalizeManagedAppPolicy(MANIFEST)
  assert.ok(policy)
  assert.equal(policy.workspaceId, MANIFEST.workspaceId)
  assert.equal(policy.startUrl, MANIFEST.startUrl)
  assert.deepEqual(
    [...policy.allowlist].sort(),
    allowlistEsm(MANIFEST).sort(),
  )
  // 归一化拒绝（startUrl 与白名单矛盾等）两面同判
  assert.equal(normalizeManagedAppPolicy(null), null)
  const broken = normalizeWorkspaceManifest({
    workspaceId: 'bad',
    displayName: 'x',
    startUrl: 'https://a.example/x',
    allowedOrigins: ['https://b.example'],
  })
  assert.equal(broken, null)
  assert.equal(normalizeManagedAppPolicy({ workspaceId: 'bad' }), null)
})

const NAV_MATRIX = [
  // [label, targetUrl]
  ['白名单内同源', 'https://erp-test.mindcraft.example/customers?focus=C-001'],
  ['白名单内跨路径', 'https://erp-test.mindcraft.example/receipts'],
  ['SSO origin（受管跨 origin 跳转）', 'https://sso-test.mindcraft.example/login?next=%2Fcustomers'],
  ['白名单外 http → 系统浏览器', 'http://erp-test.mindcraft.example/'],
  ['白名单外 https → 系统浏览器', 'https://evil.example/phish'],
  ['内嵌凭证 URL → deny（ESM parse 拒）', 'https://user:pass@erp-test.mindcraft.example/'],
  ['file:// → deny', 'file:///C:/Windows/win.ini'],
  ['javascript: → deny', 'javascript:alert(1)'],
  ['畸形 URL → deny', 'not a url'],
  ['超长 URL → deny', `https://erp-test.mindcraft.example/${'a'.repeat(3000)}`],
  ['空串 → deny', ''],
]

test('导航分类矩阵：ESM 与 CJS 镜像逐条同判', () => {
  const policy = normalizeManagedAppPolicy(MANIFEST)
  for (const [label, targetUrl] of NAV_MATRIX) {
    const esm = decideNavEsm({ manifest: MANIFEST, targetUrl })
    const cjs = decideManagedNavigation({ policy, targetUrl })
    assert.equal(
      cjs.action,
      esm.action,
      `nav parity broken [${label}]: esm=${esm.action} cjs=${cjs.action}`,
    )
    if (esm.action !== 'deny') {
      assert.equal(cjs.url, esm.url, `nav url mismatch [${label}]`)
    }
  }
})

const OPEN_MATRIX = [
  ['http 目标转系统浏览器', 'http://example.com/'],
  ['https 目标转系统浏览器', 'https://example.com/'],
  ['file:// deny', 'file:///C:/x.html'],
  ['javascript: deny', 'javascript:void(0)'],
  ['畸形 deny', '::bad::'],
  ['缺 targetUrl deny', undefined],
]

test('window.open 分类矩阵：两面同判（V1 一律不开 APP 内子窗口）', () => {
  for (const [label, targetUrl] of OPEN_MATRIX) {
    const esm = decideOpenEsm(targetUrl === undefined ? {} : { targetUrl })
    const cjs = decideManagedWindowOpen(targetUrl === undefined ? {} : { targetUrl })
    assert.equal(cjs.action, esm.action, `window-open parity broken [${label}]`)
  }
})

test('ESM decideManagedNavigation 独立防线（manifest 非法 → 非 allow）', () => {
  // 无 manifest 时白名单为空：http(s) 一律 open-external，不允许停留
  const verdict = decideNavEsm({ manifest: null, targetUrl: 'https://erp-test.mindcraft.example/' })
  assert.equal(verdict.action, 'open-external')
})
