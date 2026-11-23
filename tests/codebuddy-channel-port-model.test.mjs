import test from 'node:test'
import assert from 'node:assert/strict'

import {
  isPortPreviewCurrent,
  resolvePortCommitSource,
} from '../packages/agent/src/components/codeBuddy/utils/channelPortModel.mjs'

/**
 * 渠道移植「预览 → 写入」配对规则（上线前审查 D8）：预览 A、写入 B 的回归测试。
 * 纯函数，不依赖 Vue / Electron。
 */

const channelA = { id: 'a', name: '智谱 Coding Plan', key: 'sk-a', url: 'https://a.example' }
const channelB = { id: 'b', name: '其它渠道', key: 'sk-b', url: 'https://b.example' }
const sources = [channelA, channelB]

test('D8: 写入用的是预览时的渠道，不是点击写入那一刻的选中项', () => {
  // 预览 A 后下拉改选 B：不得写入（修复前会把 B 的 key / URL 写进运行时配置）
  assert.equal(resolvePortCommitSource({ sources, selectedIndex: 1, previewSource: channelA }), null)
  // 预览 A、仍选着 A：写入 A
  assert.equal(resolvePortCommitSource({ sources, selectedIndex: 0, previewSource: channelA }), channelA)
  // 预览 B、仍选着 B
  assert.equal(resolvePortCommitSource({ sources, selectedIndex: 1, previewSource: channelB }), channelB)
})

test('D8: 没有有效预览时不写入', () => {
  // 从未预览
  assert.equal(resolvePortCommitSource({ sources, selectedIndex: 0, previewSource: null }), null)
  // 预览过，但下拉回到「请选择」
  assert.equal(resolvePortCommitSource({ sources, selectedIndex: -1, previewSource: channelA }), null)
  // 预览过，渠道列表被清空
  assert.equal(resolvePortCommitSource({ sources: [], selectedIndex: 0, previewSource: channelA }), null)
  assert.equal(resolvePortCommitSource({ sources: null, selectedIndex: 0, previewSource: channelA }), null)
})

test('D8: 预览请求在途时下拉改选 / 列表重载 → 迟到的结果作废', () => {
  // 仍选着发起预览的渠道：结果可以落地
  assert.equal(isPortPreviewCurrent({ sources, selectedIndex: 0, requestedSource: channelA }), true)
  // 在途期间改选
  assert.equal(isPortPreviewCurrent({ sources, selectedIndex: 1, requestedSource: channelA }), false)
  // 在途期间列表重载（内容相同但对象不同）
  assert.equal(isPortPreviewCurrent({ sources: [{ ...channelA }, channelB], selectedIndex: 0, requestedSource: channelA }), false)
  assert.equal(isPortPreviewCurrent({ sources, selectedIndex: 0, requestedSource: null }), false)
})
