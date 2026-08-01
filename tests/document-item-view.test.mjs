// Contract: mdViewer 拆分（设计 docs/workbench-split-and-terminal.md 4.3 / 9.2 Phase 2A）。
// DocumentItemView 是单文档纯视图：viewer 选择/编辑 props/加载遮罩内聚，
// 不持有文档状态、不触 IPC、不 import documentController；
// index.vue 保持路由兼容壳（keep-alive 名 'mdViewer'），状态唯一 owner。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

const shell = read('src/components/mdViewer/index.vue')
const home = read('src/documents/DocumentHome.vue')
const itemView = read('src/documents/DocumentItemView.vue')

test('compatibility shell keeps the mdViewer keep-alive name and route contract', () => {
  assert.ok(shell.includes("defineOptions({ name: 'mdViewer' })"), 'keep-alive include 契约不能破')
  assert.ok(shell.includes('data-path-context-source="document-viewer"'), '路径上下文标注留在壳根节点')
})

test('shell composes DocumentItemView and no longer owns viewer selection', () => {
  assert.ok(shell.includes("import DocumentItemView from '@/documents/DocumentItemView.vue'"))
  assert.ok(shell.includes('<DocumentItemView'), 'shell template must compose the item view')
  assert.equal(shell.includes('VIEWER_MAP'), false, 'viewer 选择必须下沉到 DocumentItemView')
  assert.equal(shell.includes('./viewers/MarkdownViewer.vue'), false, 'shell 不得直接 import viewer')
  assert.equal(shell.includes('docBodyRef'), false, 'shell 不得直接触达 body DOM（经 itemViewRef 访问器）')
})

test('shell passes per-tab projection down and keeps edit state ownership', () => {
  assert.ok(shell.includes(':edit-state="editStates[activeTabId]"'), 'editStates 由 shell 持有并投影')
  assert.ok(shell.includes('@editor-change="onEditorChange(activeTabId, $event)"'), '编辑输入回流入 shell')
  assert.ok(shell.includes('documentController.save(tab.canonicalDocumentKey)'), '保存路径 owner 不变')
})

test('DocumentItemView is a pure view: no controller, no IPC, no persistence', () => {
  assert.equal(itemView.includes('documentController'), false, '视图不得 import 文档域 controller')
  assert.equal(itemView.includes('electronAPI'), false, '视图不得触达 IPC')
  assert.equal(itemView.includes('getSetting'), false, '视图不得读写持久化')
  assert.equal(itemView.includes('writeFileSync'), false)
})

test('DocumentItemView owns viewer map, loading mask and editor layout switch', () => {
  for (const viewer of ['MarkdownViewer', 'CodeTextViewer', 'HtmlViewer', 'PdfViewer', 'UnsupportedViewer']) {
    assert.ok(itemView.includes(viewer), `VIEWER_MAP 缺 ${viewer}`)
  }
  assert.ok(itemView.includes('doc-loading-mask'), '加载遮罩内聚在 item view')
  assert.ok(itemView.includes("'is-editor': isEditor"), 'is-editor 布局切换内聚在 item view')
  assert.ok(itemView.includes("props.tab?.viewerType || 'unsupported'"), '未知类型回落 unsupported')
})

test('DocumentItemView exposes scroll accessors for the shell scroll memory', () => {
  assert.ok(itemView.includes('getViewerScrollTop'), 'code viewer 滚动读取')
  assert.ok(itemView.includes('setViewerScrollTop'), 'code viewer 滚动恢复')
  assert.ok(itemView.includes('getBodyElement'), 'body 滚动容器访问器')
  assert.ok(shell.includes('itemViewRef.value?.getViewerScrollTop?.()'), 'shell 经访问器读 code 滚动')
  assert.ok(shell.includes('itemViewRef.value?.getBodyElement?.()'), 'shell 经访问器取 body 元素')
})

test('shell composes DocumentHome and no longer owns tab chrome', () => {
  assert.ok(shell.includes("import DocumentHome from '@/documents/DocumentHome.vue'"))
  assert.ok(shell.includes('<DocumentHome'), 'shell template must compose the home chrome')
  assert.equal(shell.includes('doc-tabs-bar'), false, 'tab 条必须下沉到 DocumentHome')
  assert.equal(shell.includes('doc-toolbar'), false, '工具栏必须下沉到 DocumentHome')
  assert.equal(shell.includes('tabContextMenu'), false, '右键菜单状态必须下沉到 DocumentHome')
  assert.equal(shell.includes('modeSegmentButtons'), false, '模式段计算必须下沉到 DocumentHome')
  assert.equal(shell.includes('onDocumentPointerDown'), false, '菜单关闭监听必须随菜单走')
})

test('DocumentHome owns toolbar and tab strip interactions, emits all operations upward', () => {
  assert.ok(home.includes('role="tablist"'), 'tablist 无障碍语义保留')
  assert.ok(home.includes('aria-selected'), 'tab 选中态无障碍语义保留')
  assert.ok(home.includes('doc-tab-context-menu'), '右键菜单保留')
  assert.ok(home.includes('draggable="true"'), '拖拽排序保留')
  assert.ok(home.includes('onTabKeydown'), '键盘导航保留')
  for (const evt of ['update:activeTabId', 'open-file', 'save', 'set-mode', 'close-tab', 'close-tabs', 'reorder']) {
    assert.ok(home.includes(`'${evt}'`), `DocumentHome 必须声明 emit ${evt}`)
  }
  assert.equal(home.includes('electronAPI'), false, 'home chrome 不得触达 IPC')
  assert.equal(home.includes('getSetting'), false, 'home chrome 不得读写持久化')
})

test('shell keeps tab-list ownership and wires home events to domain actions', () => {
  assert.ok(shell.includes('@close-tab="removeTab"'), '关 tab 仍走壳的脏保护路径')
  assert.ok(shell.includes('@close-tabs="closeTabs"'), '批量关 tab 仍走壳的取消即停路径')
  assert.ok(shell.includes('@reorder="reorderTabs"'), '排序仍由壳持久化')
  assert.ok(shell.includes('@save="saveCurrentTab"'), '保存仍走壳的 document domain 路径')
  assert.ok(shell.includes("document.addEventListener('keydown', onDocGlobalKeydown)"), 'Ctrl+Tab/Ctrl+S 文档级监听留在壳')
})
