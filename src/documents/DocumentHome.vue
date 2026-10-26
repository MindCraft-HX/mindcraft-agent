<template>
  <div class="doc-home">
    <div class="doc-toolbar">
      <div class="doc-toolbar-left">
        <el-button :icon="FolderOpened" type="primary" size="small" @click="emit('open-file')">{{ $t('doc.openFile') }}</el-button>
        <!-- 编辑/预览模式切换（分段控制器；HTML 默认源码） -->
        <div
          v-if="currentTab && isEditableFile(currentTab) && modeSegmentButtons.length"
          class="toolbar-segment"
        >
          <button
            v-for="btn in modeSegmentButtons"
            :key="btn.mode"
            class="toolbar-segment-btn"
            :class="{ 'is-active': editMode === btn.mode }"
            @click="emit('set-mode', btn.mode)"
          >
            {{ $t(btn.label) }}
          </button>
        </div>
        <!-- 保存 (仅可编辑文件) -->
        <button
          v-if="currentTab && isEditableFile(currentTab)"
          class="toolbar-btn toolbar-btn-save"
          :class="{ 'is-dirty': editState?.isDirty }"
          :disabled="!editState?.isDirty"
          @click="emit('save')"
        >
          {{ $t('doc.save') }}
        </button>
      </div>
      <div class="doc-toolbar-right" v-if="currentTab">
        <!-- 全屏/分页切换（模块级，边界6a 机制 + 边界8d 命名）：文档模块
             整体在 primary（全屏合并态）/secondary（分页）之间移动，
             secondary 腾空自动 merge；宿主下发 splitTarget 时出现。
             按钮文案表达目标模式（用户标注："全屏模式/分页"比"左右拆分"
             更易理解） -->
        <button
          v-if="splitTarget"
          class="toolbar-btn toolbar-btn-split"
          @click="emit('split-right')"
        >
          {{ $t(splitTarget === 'left' ? 'doc.toggleFull' : 'doc.togglePaged') }}
        </button>
        <!-- 手动刷新（任务 #24）：外部工具改完文件后兜底重读（自动 watch 之外
             的确定性入口，也是用户心智上的"刷新按键"） -->
        <button
          v-if="currentTab.filePath"
          class="toolbar-btn toolbar-btn-refresh"
          :title="$t('doc.refreshTitle')"
          @click="emit('refresh')"
        >
          <el-icon><Refresh /></el-icon>
          {{ $t('doc.refresh') }}
        </button>
        <span class="doc-type">{{ currentTab.ext ? `.${currentTab.ext}` : 'file' }}</span>
        <!-- 路径元信息（边界14）：紧凑末两段显示（完整路径留 title），
             有 filePath 时可点击 → reveal-in-folder 打开所在文件夹；
             内联文档（无 filePath）退化为纯文本名称 -->
        <button
          v-if="currentTab.filePath"
          type="button"
          class="doc-path doc-path-button"
          :title="`${currentTab.filePath}\n${$t('doc.revealInFolder')}`"
          @click="emit('reveal-in-folder')"
        >{{ compactDocPath }}</button>
        <span v-else class="doc-path" :title="currentTab.name">{{ currentTab.name }}</span>
      </div>
      <div class="drag-spacer"></div>
    </div>

    <!-- 自定义标签栏支持拖拽排序 + 键盘导航 + 无障碍。 -->
    <div
      v-if="tabs.length"
      class="doc-tabs-bar"
      role="tablist"
      aria-label="文档标签页"
      @wheel="onTabsWheel"
    >
      <div ref="docTabsBarRef" class="doc-tabs-scroll">
        <div class="doc-tabs">
          <div
            v-for="(tab, idx) in tabs"
            :key="tab.id"
            class="doc-tab"
            :class="{ active: tab.id === activeTabId, 'drag-over': dragOverIndex === idx, dragging: dragIndex === idx }"
            role="tab"
            :aria-selected="tab.id === activeTabId ? 'true' : 'false'"
            :tabindex="tab.id === activeTabId ? 0 : -1"
            draggable="true"
            @click="emit('update:activeTabId', tab.id)"
            @keydown="onTabKeydown($event, idx)"
            @dragstart="onTabDragStart($event, idx)"
            @dragover.prevent="onTabDragOver($event, idx)"
            @dragleave="onTabDragLeave"
            @dragend="onTabDragEnd"
            @drop="onTabDrop($event, idx)"
            @contextmenu.prevent="openTabContextMenu($event, tab.id)"
          >
            <span class="doc-tab-label">
              <el-icon v-if="tab.isLoading" class="doc-tab-loading"><Loading /></el-icon>
              <span class="doc-tab-text">{{ tab.name }}</span>
            </span>
            <button class="doc-tab-close" type="button" @click.stop="emit('close-tab', tab.id)" :tabindex="-1">×</button>
          </div>
        </div>
      </div>
      <div class="doc-tabs-window-spacer" aria-hidden="true"></div>
    </div>

    <Teleport to="body">
      <div
        v-if="tabContextMenu.visible"
        class="doc-tab-context-menu"
        :style="{ left: `${tabContextMenu.x}px`, top: `${tabContextMenu.y}px` }"
        role="menu"
        @click.stop
        @contextmenu.prevent
      >
        <button type="button" role="menuitem" @click="closeContextTab">{{ $t('doc.closeTab') }}</button>
        <button type="button" role="menuitem" :disabled="tabs.length < 2" @click="closeOtherTabs">{{ $t('doc.closeOtherTabs') }}</button>
        <button type="button" role="menuitem" @click="closeAllTabs">{{ $t('doc.closeAllTabs') }}</button>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
/**
 * DocumentHome — 文档域 home chrome（设计 docs/workbench-split-and-terminal.md 4.3）。
 *
 * 工具栏行（打开文件 / 模式段 / 保存 / 类型与路径元信息）+ tab 条
 * （拖拽排序、键盘导航、右键菜单）。不持有文档状态：tabs/activeTabId/
 * 当前 tab 的编辑投影全部由 compatibility shell（mdViewer/index.vue）
 * 以 props 传入，一切用户操作经 emits 上抛。不得触达 IPC 与持久化。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'

defineOptions({ name: 'DocumentHome' })
import { FolderOpened, Loading, Refresh } from '@element-plus/icons-vue'
import { isEditableFile, EDIT_MODE } from '@/components/mdViewer/editState.mjs'
import { compactDocumentPath } from '@/components/mdViewer/documentPathDisplay.mjs'

const props = defineProps({
  tabs: { type: Array, required: true },
  activeTabId: { type: String, default: '' },
  // 当前 tab（工具栏元信息与模式段/保存显隐）；无 tab 时为 null
  currentTab: { type: Object, default: null },
  // 当前 tab 的编辑状态投影 { text, isDirty }；不可编辑文件为 undefined
  editState: { type: Object, default: undefined },
  // 当前 tab 的编辑模式（defaultEditMode 回落后的值），用于分段高亮
  editMode: { type: String, default: '' },
  // 拆分方向（模块级，边界6a）：'right'=文档模块在 primary（按钮=向右拆分），
  // 'left'=已在 secondary（按钮=移回左侧）；'' = 按钮隐藏
  splitTarget: { type: String, default: '' },
})

const emit = defineEmits([
  'update:activeTabId',
  'open-file',
  'save',
  'set-mode',
  'split-right',
  'close-tab',
  'close-tabs',
  'reorder',
  'reveal-in-folder',
  'refresh',
])

// 工具栏路径紧凑显示（边界14）：末两段 + … 前缀；本组件不触达 IPC，
// 点击行为经 reveal-in-folder 上抛由 shell 调 shell.showItemInFolder
const compactDocPath = computed(() => compactDocumentPath(props.currentTab?.filePath || ''))

const modeSegmentButtons = computed(() => {
  const viewerType = props.currentTab?.viewerType
  if (viewerType === 'markdown') {
    return [
      { mode: EDIT_MODE.PREVIEW_ONLY, label: 'doc.preview' },
      { mode: EDIT_MODE.EDIT_ONLY, label: 'doc.edit' },
      { mode: EDIT_MODE.SPLIT, label: 'doc.split' },
    ]
  }
  if (viewerType === 'html') {
    // HTML 源码优先；预览是独立完整页面，不提供低价值的内嵌分屏。
    return [
      { mode: EDIT_MODE.EDIT_ONLY, label: 'doc.source' },
      { mode: EDIT_MODE.PREVIEW_ONLY, label: 'doc.preview' },
    ]
  }
  if (viewerType === 'svg') {
    // SVG 图形优先（用户打开 SVG 主要看图）；源码用 CM xml 高亮，无分屏。
    return [
      { mode: EDIT_MODE.PREVIEW_ONLY, label: 'doc.preview' },
      { mode: EDIT_MODE.EDIT_ONLY, label: 'doc.source' },
    ]
  }
  return []
})

// 标签页拖拽排序
const dragIndex = ref(-1)
const dragOverIndex = ref(-1)
const tabContextMenu = reactive({ visible: false, x: 0, y: 0, tabId: '' })
const docTabsBarRef = ref(null)

function onTabDragStart(e, index) {
  dragIndex.value = index
  e.dataTransfer.effectAllowed = 'move'
  e.dataTransfer.setData('text/plain', String(index))
}

function onTabDragOver(e, index) {
  e.preventDefault()
  e.dataTransfer.dropEffect = 'move'
  dragOverIndex.value = index
}

function onTabDragLeave() {
  dragOverIndex.value = -1
}

function onTabDragEnd() {
  dragIndex.value = -1
  dragOverIndex.value = -1
}

function onTabDrop(e, toIndex) {
  e.preventDefault()
  const fromIndex = dragIndex.value
  dragIndex.value = -1
  dragOverIndex.value = -1
  if (fromIndex < 0 || fromIndex === toIndex) return
  emit('reorder', fromIndex, toIndex)
}

function onTabsWheel(event) {
  const el = docTabsBarRef.value
  if (!el || el.scrollWidth <= el.clientWidth || !event.deltaY) return
  event.preventDefault()
  el.scrollLeft += event.deltaY
}

function openTabContextMenu(event, tabId) {
  emit('update:activeTabId', tabId)
  tabContextMenu.visible = true
  tabContextMenu.tabId = tabId
  tabContextMenu.x = Math.min(event.clientX, window.innerWidth - 176)
  tabContextMenu.y = Math.min(event.clientY, window.innerHeight - 116)
}

function closeTabContextMenu() {
  tabContextMenu.visible = false
  tabContextMenu.tabId = ''
}

function onDocumentPointerDown(event) {
  if (!tabContextMenu.visible) return
  if (event.target?.closest?.('.doc-tab-context-menu')) return
  closeTabContextMenu()
}

function closeContextTab() {
  const { tabId } = tabContextMenu
  closeTabContextMenu()
  if (tabId) emit('close-tabs', [tabId])
}

function closeOtherTabs() {
  const { tabId } = tabContextMenu
  closeTabContextMenu()
  emit('close-tabs', props.tabs.filter(tab => tab.id !== tabId).map(tab => tab.id))
}

function closeAllTabs() {
  closeTabContextMenu()
  emit('close-tabs', props.tabs.map(tab => tab.id))
}

// 键盘导航 — Left/Right 箭头切换标签页，Home/End 跳到首/尾
// （仅裸方向键；Ctrl+←/→ 是 workbench 壳的模块切换，不得在此双触发——边界18）
function onTabKeydown(e, idx) {
  if (e.ctrlKey || e.metaKey || e.altKey) return
  let targetIdx = -1
  if (e.key === 'ArrowLeft') {
    e.preventDefault()
    targetIdx = idx > 0 ? idx - 1 : props.tabs.length - 1
  } else if (e.key === 'ArrowRight') {
    e.preventDefault()
    targetIdx = idx < props.tabs.length - 1 ? idx + 1 : 0
  } else if (e.key === 'Home') {
    e.preventDefault()
    targetIdx = 0
  } else if (e.key === 'End') {
    e.preventDefault()
    targetIdx = props.tabs.length - 1
  }
  if (targetIdx >= 0 && props.tabs[targetIdx]) {
    emit('update:activeTabId', props.tabs[targetIdx].id)
    // 聚焦新标签页以便继续键盘导航
    nextTick(() => {
      const tabEl = document.querySelector('.doc-tab[aria-selected="true"]')
      if (tabEl) tabEl.focus()
    })
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
})
</script>

<style scoped>
.doc-home {
  display: contents;
}

.doc-toolbar {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 16px;
  padding: 10px 18px;
  border-bottom: 1px solid var(--doc-line);
  background: var(--cc-bg-elevated, rgba(255, 255, 255, 0.92));
  backdrop-filter: blur(12px);
  flex-shrink: 0;
  -webkit-app-region: drag;
}

.doc-toolbar-left,
.doc-toolbar-right {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.doc-toolbar-right {
  margin-left: auto;
}

/* no-drag: toolbar buttons (el-button needs :deep() in scoped style) */
.doc-toolbar-left :deep(.el-button) {
  -webkit-app-region: no-drag;
}

/* 工具栏通用按钮 */
.toolbar-btn {
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--doc-line, #d4deea);
  border-radius: 8px;
  background: var(--doc-paper, #f8fafc);
  color: var(--doc-text, #334155);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.15s;
  white-space: nowrap;
  -webkit-app-region: no-drag;
}

.toolbar-btn:hover {
  border-color: var(--doc-accent, #2563eb);
  background: var(--cc-primary-bg, #eff6ff);
  color: var(--doc-accent, #1d4ed8);
}

.toolbar-btn.is-active {
  border-color: var(--doc-accent, #2563eb);
  background: var(--doc-accent, #2563eb);
  color: #ffffff;
}

/* 分段控制器：预览/编辑/分屏 */
.toolbar-segment {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--doc-line, #d4deea);
  border-radius: 8px;
  overflow: hidden;
  -webkit-app-region: no-drag;
}

.toolbar-segment-btn {
  height: 30px;
  padding: 0 12px;
  border: none;
  border-right: 1px solid var(--doc-line, #d4deea);
  background: var(--doc-paper, #f8fafc);
  color: var(--doc-muted, #64748b);
  font-size: 13px;
  cursor: pointer;
  transition: all 0.15s;
  white-space: nowrap;
}

.toolbar-segment-btn:last-child {
  border-right: none;
}

.toolbar-segment-btn:hover:not(.is-active) {
  background: var(--cc-primary-bg, #eff6ff);
  color: var(--doc-accent, #2563eb);
}

.toolbar-segment-btn.is-active {
  background: var(--doc-accent, #2563eb);
  color: #ffffff;
}

.toolbar-btn-save.is-dirty {
  border-color: var(--doc-accent, #f59e0b);
  background: var(--doc-accent, #fef3c7);
  color: #92400e;
}

.toolbar-btn-save.is-dirty:hover {
  background: #fde68a;
}

.toolbar-btn-save:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.doc-type {
  flex-shrink: 0;
  padding: 4px 8px;
  border-radius: 999px;
  background: var(--cc-primary-bg, #eff6ff);
  color: var(--cc-primary, #1d4ed8);
  font-size: 11px;
  font-weight: 700;
}

.doc-path {
  min-width: 0;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--doc-muted);
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 12px;
}

/* 可点击路径（边界14）：工具栏是 drag 区域，必须 no-drag 才收得到点击 */
.doc-path-button {
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  flex-shrink: 1;
  -webkit-app-region: no-drag;
}

.doc-path-button:hover {
  color: var(--doc-accent, #2563eb);
  text-decoration: underline;
}

/* 自定义标签栏（替代 el-tabs）支持拖拽排序 */
.doc-tabs-bar {
  position: relative;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  background: var(--cc-bg-secondary, rgba(255, 255, 255, 0.88));
  border-bottom: 1px solid var(--doc-line);
  padding: 0 12px;
  min-height: 44px;
  height: 44px;
  -webkit-app-region: drag;
  user-select: none;
}

.doc-tabs-scroll {
  align-self: stretch;
  flex: 1 1 auto;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-gutter: stable;
  -webkit-app-region: drag;
}

.doc-tabs-scroll::-webkit-scrollbar { height: 8px; }
.doc-tabs-scroll::-webkit-scrollbar-track { background: var(--cc-bg-tertiary, transparent); }
.doc-tabs-scroll::-webkit-scrollbar-thumb {
  background: var(--cc-border-strong, #64748b);
  border-radius: 999px;
}
.doc-tabs-scroll::-webkit-scrollbar-thumb:hover { background: var(--doc-accent); }

.doc-tabs {
  display: flex;
  align-items: center;
  gap: 0;
  min-width: max-content;
}

.doc-tabs-window-spacer {
  align-self: stretch;
  flex: 0 0 var(--mc-window-controls-width, 138px);
  min-width: var(--mc-window-controls-width, 138px);
  -webkit-app-region: no-drag;
}

.doc-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 8px 0 12px;
  border-right: 1px solid var(--doc-line);
  background: var(--doc-paper);
  color: var(--doc-muted);
  cursor: pointer;
  user-select: none;
  -webkit-app-region: no-drag;
  white-space: nowrap;
  min-width: 112px;
  max-width: 200px;
  flex: 0 0 auto;
  box-sizing: border-box;
  transition: background 0.12s, color 0.12s;
}

.doc-tab:hover {
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.04));
  color: var(--doc-text);
}

.doc-tab.active {
  background: var(--doc-bg);
  color: var(--doc-accent);
  font-weight: 600;
  border-bottom: 2px solid var(--doc-accent);
  position: relative;
  z-index: 1;
}

.doc-tab.dragging {
  opacity: 0.45;
}

.doc-tab.drag-over {
  border-left: 2px solid var(--doc-accent);
  background: var(--cc-primary-bg, rgba(37, 99, 235, 0.08));
}

.doc-tab-close {
  width: 18px;
  height: 18px;
  border-radius: 3px;
  border: none;
  background: transparent;
  color: var(--doc-muted);
  cursor: pointer;
  display: inline-flex;
  -webkit-app-region: no-drag;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  font-size: 14px;
  line-height: 1;
  transition: background 0.12s, color 0.12s;
}

.doc-tab:hover .doc-tab-close {
  color: var(--doc-text);
}

.doc-tab-close:hover {
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.08));
  color: var(--doc-accent);
}

.doc-tab-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 auto;
  min-width: 0;
  max-width: 156px;
  overflow: hidden;
}

.doc-tab-text {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.doc-tab-context-menu {
  position: fixed;
  z-index: 10001;
  width: 164px;
  padding: 4px;
  background: var(--cc-bg-elevated, #252525);
  border: 1px solid var(--cc-border-strong, #3a3a3a);
  border-radius: 6px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
}

.doc-tab-context-menu button {
  display: flex;
  align-items: center;
  width: 100%;
  height: 30px;
  padding: 0 8px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--doc-text);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  text-align: left;
}

.doc-tab-context-menu button:hover:not(:disabled) {
  background: var(--cc-bg-hover, rgba(255, 255, 255, 0.08));
}

.doc-tab-context-menu button:disabled {
  color: var(--doc-muted);
  cursor: not-allowed;
  opacity: 0.5;
}

.doc-tab-loading {
  animation: doc-spin 0.9s linear infinite;
}

@media (max-width: 768px) {
  .doc-toolbar {
    flex-direction: column;
    align-items: stretch;
  }
}

@keyframes doc-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
