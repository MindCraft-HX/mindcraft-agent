/**
 * 聊天路径右键菜单（复制文件路径 / 复制文件 / 打开文件所在文件夹）契约测试。
 *
 * - PATH_CONTEXT_MENU_ITEMS 三项与顺序固定（用户可见文案）
 * - shouldHandlePathContextMenu 仅命中 data-path-candidate 锚点
 * - source-grep：render.js 必须绑定 contextmenu 并调用 documentCandidateAction
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  PATH_CONTEXT_MENU_ITEMS,
  shouldHandlePathContextMenu,
} from '../packages/agent/src/components/agentCommon/render.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const renderPath = path.join(repoRoot, 'packages/agent/src/components/agentCommon/render.js')
const renderSource = readFileSync(renderPath, 'utf8')

test('PATH_CONTEXT_MENU_ITEMS 为固定三项且顺序正确', () => {
  assert.deepEqual(
    PATH_CONTEXT_MENU_ITEMS.map((item) => item.action),
    ['copy-path', 'copy-file', 'reveal-in-folder'],
  )
  assert.deepEqual(
    PATH_CONTEXT_MENU_ITEMS.map((item) => item.label),
    ['复制文件路径', '复制文件', '打开文件所在文件夹'],
  )
})

function stubEvent(target) {
  return { target }
}

function stubAnchor(matches) {
  return {
    closest(selector) {
      return selector === '[data-path-candidate]' && matches ? this : null
    },
  }
}

test('shouldHandlePathContextMenu 命中 data-path-candidate 锚点', () => {
  assert.equal(shouldHandlePathContextMenu(stubEvent(stubAnchor(true))), true)
})

test('shouldHandlePathContextMenu 不命中普通元素与空 target', () => {
  assert.equal(shouldHandlePathContextMenu(stubEvent(stubAnchor(false))), false)
  assert.equal(shouldHandlePathContextMenu(stubEvent(null)), false)
  assert.equal(shouldHandlePathContextMenu({}), false)
})

test('render.js 绑定 contextmenu 且动作走 documentCandidateAction', () => {
  assert.ok(
    renderSource.includes("addEventListener('contextmenu'"),
    'render.js 应全局绑定 contextmenu 事件',
  )
  assert.ok(
    renderSource.includes('documentCandidateAction'),
    'render.js 应通过 electronAPI.documentCandidateAction 执行菜单动作',
  )
  assert.ok(
    renderSource.includes('mc-path-menu'),
    'render.js 应使用 mc-path-menu 浮层',
  )
})
