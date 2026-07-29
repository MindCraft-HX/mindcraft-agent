'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const root = path.resolve(__dirname, '..')
const main = fs.readFileSync(path.join(root, 'src', 'Main.vue'), 'utf8')
const shell = fs.readFileSync(path.join(root, 'src', 'components', 'workbench', 'WorkbenchShell.vue'), 'utf8')
const flag = fs.readFileSync(path.join(root, 'src', 'workbench', 'workbenchFeatureFlag.mjs'), 'utf8')

test('the stable routed UI is preserved verbatim as the default surface', () => {
  assert.match(main, /<router-view v-if="!workbenchUiEnabled \|\| !onWorkbenchRoute" v-slot="\{ Component \}">/)
  assert.match(main, /<keep-alive :include="\['codeHub', 'mdViewer', 'chat'\]">/)
})

test('the Workbench shell is mounted only behind the build-time flag', () => {
  // 模板：flag 关闭时整块不渲染；路由不在三元组时仍回落 router-view
  assert.match(main, /<WorkbenchShell v-if="workbenchUiEnabled" :visible="onWorkbenchRoute" \/>/)
  assert.match(main, /const workbenchUiEnabled = isWorkbenchUiEnabled\(\)/)
  assert.match(main, /const onWorkbenchRoute = computed\(\(\) => isWorkbenchRoutePath\(route\.path\)\)/)
})

test('the workbench UI flag defaults to off and is build-time only', () => {
  assert.match(flag, /defaultValue:\s*false/)
  assert.match(flag, /VITE_WORKBENCH_UI/)
  // flag 纪律（设计 10.0）：不经 localStorage / 运行时切换（注释中的否定性提及不算使用）
  assert.doesNotMatch(flag, /localStorage\.\w/)
})

test('the shell stays a thin skeleton: no business adapters wired yet (P3-5)', () => {
  assert.match(shell, /getWorkbench/)
  assert.match(shell, /requestItemClose/)
  // 骨架阶段不 import 任何业务视图（CodeHub / mdViewer / chat 组件）
  assert.doesNotMatch(shell, /import\s+.*(?:CodeHub|mdViewer|ChatView|DocumentItemView)/)
})
