/**
 * webappViewModel 渲染侧投影（W7）：main STATE 单播 → 舞台快照。
 * 钉住 error/notice 字段投影——加载失败与导航拦截必须能抵达 UI
 * （"登录后空白"曾经无声，就是因为这些状态没有投影/渲染通路）。
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  interpretWebappControlResult,
  interpretWebappOpenResult,
  projectWebappViewState,
} from '../src/workbench/webapp/webappViewModel.mjs'

test('projectWebappViewState：error/notice 投影（code + origin/description 截断）', () => {
  const projected = projectWebappViewState({
    workspaceId: 'zhijiang-erp',
    viewEpoch: 2,
    url: 'https://erp-test.mindcraft.example/customers',
    loading: false,
    canGoBack: true,
    canGoForward: false,
    error: { code: 'load-failed', description: 'NAME_NOT_RESOLVED' },
    notice: { code: 'redirect-blocked', origin: 'https://sso-test.mindcraft.example' },
  })
  assert.equal(projected.workspaceId, 'zhijiang-erp')
  assert.equal(projected.viewEpoch, 2)
  assert.deepEqual(projected.error, { code: 'load-failed', description: 'NAME_NOT_RESOLVED' })
  assert.deepEqual(projected.notice, { code: 'redirect-blocked', origin: 'https://sso-test.mindcraft.example' })
})

test('projectWebappViewState：缺省/破损字段降级为 null，不抛异常', () => {
  const projected = projectWebappViewState({ workspaceId: 'x' })
  assert.equal(projected.error, null)
  assert.equal(projected.notice, null)
  assert.equal(projected.viewEpoch, null)
  assert.equal(projected.loading, false)
  assert.equal(projectWebappViewState(null), null)
  assert.equal(projectWebappViewState('x'), null)
  // notice 非对象（被外因改坏）→ null，不渲染脏提示
  assert.equal(projectWebappViewState({ notice: 'bad' }).notice, null)
})

test('open/control 结果解释：状态口径不回归', () => {
  assert.deepEqual(interpretWebappOpenResult({ status: 'created', viewEpoch: 1 }), { ok: true, status: 'created', viewEpoch: 1 })
  assert.equal(interpretWebappOpenResult({ status: 'error', code: 'manifest-rejected' }).ok, false)
  assert.equal(interpretWebappControlResult({ status: 'applied' }).ok, true)
  assert.equal(interpretWebappControlResult({ status: 'error', code: 'view-absent' }).code, 'view-absent')
})
