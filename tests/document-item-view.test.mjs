// Contract: mdViewer 拆分（设计 docs/workbench-split-and-terminal.md 4.3 / 9.2 Phase 2A）。
// DocumentItemView 是单文档纯视图：viewer 选择/编辑 props/加载遮罩内聚，
// 不持有文档状态、不触 IPC、不 import documentController；
// index.vue 保持路由兼容壳（keep-alive 名 'mdViewer'），状态唯一 owner。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
// 文档阅读区/全局滚动条/对话表格的样式契约随既有 segment2 门禁一起执行。
import './document-ui-style-contract.test.mjs'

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
  for (const viewer of ['MarkdownViewer', 'CodeTextViewer', 'HtmlViewer', 'SvgViewer', 'PdfViewer', 'UnsupportedViewer']) {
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

// ── 行号定位契约：revealLine 逐层转发，shell 经 pendingLineReveals 编排 ──
test('line reveal contract: shell orchestrates, viewers implement revealLine', () => {
  const codeViewer = read('src/components/mdViewer/viewers/CodeTextViewer.vue')
  const cmEditor = read('src/components/mdViewer/editors/CodeMirrorEditor.vue')
  const mdViewer = read('src/components/mdViewer/viewers/MarkdownViewer.vue')

  assert.ok(shell.includes('pendingLineReveals'), 'shell 持有 pendingLineReveals 一次性请求表')
  assert.ok(shell.includes('itemViewRef.value?.revealLine?.('), 'shell 经 itemViewRef 转发行定位')
  assert.ok(itemView.includes('revealLine: (line) => viewerRef.value?.revealLine?.(line)'), 'ItemView 转发给当前 viewer')
  assert.ok(codeViewer.includes('function revealLine('), 'CodeTextViewer 双分支（CM/只读）revealLine')
  assert.ok(cmEditor.includes('function revealLine(') && cmEditor.includes('EditorView.scrollIntoView'), 'CodeMirrorEditor revealLine 居中滚动')
  assert.ok(mdViewer.includes('function revealLine(') && mdViewer.includes('findLineAnchor'), 'MarkdownViewer 源行锚点定位')
  assert.ok(mdViewer.includes('md-line-flash'), '定位落点闪烁提示样式')
  assert.equal(codeViewer.includes("from '@codemirror/view'"), false, 'CodeTextViewer 不得直接 import CM（破坏懒加载 chunk）')
})

// ── 滚动记忆契约：workbench v-show 隐藏不销毁组件，浏览器钳 0 后无法事后保存，
//    只能滚动时连续记录 + ResizeObserver 恢复显示时还原 ──
test('scroll memory contract: continuous capture + layout collapse recovery', () => {
  const codeViewer = read('src/components/mdViewer/viewers/CodeTextViewer.vue')
  const cmEditor = read('src/components/mdViewer/editors/CodeMirrorEditor.vue')

  // shell：根节点捕获监听 scroll（不冒泡但捕获可拦截，覆盖 body/CM/只读全部滚动源）
  assert.ok(shell.includes('ref="viewerRootRef"'), '模板根必须挂 viewerRootRef 供观察')
  assert.ok(shell.includes('function setupLayoutScrollMemory(') && shell.includes('function teardownLayoutScrollMemory('), '塌缩检测生命周期成对出现')
  assert.ok(shell.includes("addEventListener('scroll', onRootScrollCapture, { capture: true, passive: true })"), 'scroll 捕获监听必须 passive+capture')
  assert.ok(shell.includes('new ResizeObserver('), 'ResizeObserver 观察根元素塌缩/恢复')
  assert.ok(shell.includes('onRootScrollCapture'))
  assert.ok(shell.includes('scrollMemoryKey(tab)'), '滚动记忆键走 filePath 稳定身份')

  // CodeMirrorEditor：真实滚动容器是 .cm-editor-host（height:100%+overflow:auto），
  // .cm-scroller 无高度约束 scrollTop 恒 0——访问器必须读写 host
  assert.ok(cmEditor.includes('function getScrollTop(') && cmEditor.includes('editorHost.value?.scrollTop'), 'CM 编辑器滚动读取必须走宿主元素')
  assert.ok(cmEditor.includes('function setScrollTop('), 'CM 编辑器滚动恢复必须走宿主元素')
  assert.ok(codeViewer.includes('editorRef.value?.getScrollTop?.()'), 'CodeTextViewer 优先用编辑器宿主访问器')
  assert.equal(codeViewer.includes('getEditorView?.()?.scrollDOM'), false, 'scrollDOM 恒 0 的读取路径必须移除')
})

// ── 外部变更刷新契约（任务 #24）：自动 watch 之外的手动刷新兜底 ──
test('external refresh contract: toolbar refresh routes through the controller path', () => {
  assert.ok(home.includes("emit('refresh')"), '工具栏刷新按钮必须上抛 refresh')
  assert.ok(home.includes('toolbar-btn-refresh'), '刷新按钮样式钩子')
  assert.ok(shell.includes('@refresh="refreshActiveTab"'), 'shell 接线 refreshActiveTab')
  assert.ok(shell.includes('function refreshActiveTab('), 'shell 持有刷新编排')
  // 脏草稿确认（与关闭 tab 同一确认文案）+ controller 复用外部变更路径
  assert.ok(shell.includes("doc.discardEditsConfirm"), '脏草稿刷新前必须确认丢弃')
  assert.ok(shell.includes('handleDocumentChanged({ canonicalDocumentKey:'), '手动刷新复用外部变更处理路径')
  // 刷新后滚动位置闭包快照（防 viewer 重建归零的 scroll 捕获覆盖）
  assert.ok(shell.includes('restoreDocTabScroll(tab.id, savedPos)'), '外部变更重载后按快照恢复滚动')
  assert.ok(shell.includes('restoreDocTabScroll(tabId, savedPos)'), 'legacy 刷新后按快照恢复滚动')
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
  for (const evt of ['update:activeTabId', 'open-file', 'save', 'set-mode', 'close-tab', 'close-tabs', 'reorder', 'refresh']) {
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
