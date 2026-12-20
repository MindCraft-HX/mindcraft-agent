<template>
  <div
    class="wb-tabs"
    :class="{ 'drop-target': draggedTab && stripDragOver, 'has-dual-zones': hasDualZones, 'group-inactive': !isActiveGroup }"
    role="tablist"
    @dragover="onStripDragOver"
    @dragleave="onStripDragLeave"
    @drop="onStripDrop"
  >
    <!--
      主辅分区（边界8b）：agent 区（项目 cluster + "+"）与模块分页区是
      两个独立滚动容器；双区共存时各占至多 50% 可见宽度、内部各自横向
      滚动——模块 tab 不再被项目 cluster 挤出可见区。分区界标在两区之间。
    -->
    <template v-for="zone in zones" :key="zone.id">
      <div
        v-if="zone.id === 'module' && hasDualZones"
        class="wb-zone-separator"
        aria-hidden="true"
      ></div>
      <div
        :ref="el => setZoneRef(zone.id, el)"
        class="wb-tabs-zone"
        :class="`wb-zone-${zone.id}`"
        @wheel="onZoneWheel($event, zone.id)"
      >
      <template v-for="tab in zone.tabs" :key="tab.key">
      <!-- cluster 尾部的 "+"：打开现有 Agent picker（命令委托 adapter） -->
      <button
        v-if="tab.kind === 'agent-add'"
        class="wb-tab-add"
        type="button"
        :title="$t('codehub.newTab')"
        :aria-label="$t('codehub.newTab')"
        tabindex="-1"
        @click.stop="emit('activate', tab)"
      >
        <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 2a.5.5 0 01.5.5v5h5a.5.5 0 010 1h-5v5a.5.5 0 01-1 0v-5h-5a.5.5 0 010-1h5v-5A.5.5 0 018 2z"/></svg>
      </button>
      <div
        v-else
        class="wb-tab"
        :class="{
          active: tab.active,
          'is-agent-project': tab.kind === 'agent-project',
          'session-pending': tab.pending && !tab.active,
          'task-done': tab.notification && !tab.active,
          dragging: dragTab?.key === tab.key,
          'drag-over': dragOverKey === tab.key,
        }"
        role="tab"
        :aria-selected="tab.active ? 'true' : 'false'"
        :title="tab.itemId"
        tabindex="0"
        :draggable="tab.kind === 'agent-project' || tab.kind === 'item'"
        @click="emit('activate', tab)"
        @keydown.enter="emit('activate', tab)"
        @dragstart="onTabDragStart($event, tab)"
        @dragover="onTabDragOver($event, tab)"
        @dragleave="onTabDragLeave(tab)"
        @dragend="onTabDragEnd"
        @drop="onTabDrop($event, tab)"
      >
        <span
          v-if="tab.iconClass"
          class="wb-tab-agent-icon"
          :class="tab.iconClass"
          :style="tab.iconStyle || undefined"
          aria-hidden="true"
        ></span>
        <span
          v-else-if="tab.icon"
          class="wb-tab-file-icon"
          :class="`is-${tab.icon}`"
          aria-hidden="true"
        >
          <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.3"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path v-for="d in iconPathsFor(tab.icon)" :key="d" :d="d" />
          </svg>
        </span>
        <span class="wb-tab-title">
          <span v-if="tab.running" class="wb-status-dot running" :title="$t('codehub.running')"></span>
          <span v-else-if="tab.pending" class="wb-status-dot pending" :title="$t('codehub.waitingUser')"></span>
          <span v-if="tab.dirty" class="wb-status-dot dirty" :title="$t('doc.unsavedChanges')"></span>
          {{ displayTitle(tab) }}
        </span>
        <button
          v-if="tab.closable"
          class="wb-tab-close"
          type="button"
          :aria-label="$t('workbench.closeTab')"
          tabindex="-1"
          @click.stop="emit('close', tab)"
        >×</button>
      </div>
    </template>
      </div>
    </template>
    <!--
      strip 右端工具区（边界13 容器化，评审清理）：分屏模式分段控件 +
      文档分页按钮（边界11）+ 窗口控制按钮预留位（F2/边界9）收进同一个
      trailing 容器——单条 margin-left:auto 把整个工具区钉在 strip 最右端。
      trailing 内部再以 .wb-trailing-tools 统一尺寸/间距/分隔线，模式切换与
      分页按钮视觉同族，不再一文字一图标各自为政。

      分页按钮：不点侧栏"文档"也能进分页。仅主栏 strip 渲染（shell 下发
      i18n key，空串隐藏）；语义与侧栏"文档"toggle 完全一致（共用
      toggleDocumentHomePagedCommand 状态机）。图标改为右侧文档分页样式，
      与模式分段控件中的单屏/标准/专注图标区分。

      窗口控制按钮预留位（无边框窗口 3×46px，mac 为 0，变量由 .main-layout
      提供）：作为滚动区外的兄弟节点，tab 再多也滑不到最小化/最大化/关闭
      按钮底下（同 DocumentHome 的 doc-tabs-window-spacer 方案）。仅最右
      可见 group 的 strip 渲染（其余栏位没有窗口按钮，渲染只会白吃 138px）。
    -->
    <div v-if="splitMode || pagedToggle || reserveWindowControls" class="wb-tabs-trailing">
      <div v-if="splitMode || pagedToggle" class="wb-trailing-tools">
        <!--
          分屏模式分段控件：单屏 / 标准分屏 / 专注分栏 三个显式模式并排展示，
          图标 + tooltip + aria-pressed；主题 token 与 tab strip/输入区一致。
          data-testid 保留在容器（原有选择器仍可定位），每段另有独立 testid。
        -->
        <div
          v-if="splitMode && splitModeOptions.length"
          class="wb-split-mode-switch"
          role="group"
          :aria-label="splitModeSwitchLabel || splitMode"
          data-testid="workbench-split-mode-toggle"
          @click.self.stop="onCycleMode"
        >
          <button
            v-for="option in splitModeOptions"
            :key="option.id"
            type="button"
            class="wb-split-mode-segment"
            :class="{ 'is-active': option.id === splitMode }"
            :data-mode="option.id"
            :data-testid="`workbench-split-mode-${option.id}`"
            :title="option.title || option.label"
            :aria-label="option.label"
            :aria-pressed="option.id === splitMode ? 'true' : 'false'"
            :disabled="!canSplit && option.id !== 'single'"
            tabindex="-1"
            @click.stop="onSelectSplitMode(option.id)"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path v-for="d in iconPathsFor(option.id)" :key="d" :d="d" />
            </svg>
          </button>
        </div>
        <span v-if="splitMode && pagedToggle" class="wb-trailing-divider" aria-hidden="true"></span>
        <button
          v-if="pagedToggle"
          class="wb-tab-paged-toggle"
          type="button"
          :title="$t(pagedToggle)"
          :aria-label="$t(pagedToggle)"
          tabindex="-1"
          @click.stop="emit('toggle-paged')"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path v-for="d in iconPathsFor('split')" :key="d" :d="d" />
          </svg>
        </button>
      </div>
      <div v-if="reserveWindowControls" class="wb-tabs-window-spacer" aria-hidden="true"></div>
    </div>
  </div>
</template>

<script setup>
/**
 * WorkbenchTabs — 组合 tab strip（设计 3.2 单层 tab）。
 * 渲染 projectGroupTabs 的轻量视图模型：普通 item tab + agent 项目 tab
 * cluster（图标/运行/待办状态投影）+ cluster 尾部 "+" 入口。
 * 命令（激活/关闭）原样上抛 tab 对象，由 shell 按 kind 分发。
 */
import { computed, ref } from 'vue'
import { i18n } from '@/i18n'
import {
  AGENT_ITEM_ID,
  CHAT_ITEM_ID,
  DOCUMENT_HOME_ITEM_ID,
  WEB_PREVIEW_ITEM_ID,
} from '@/workbench/workbenchRegistry.mjs'

defineOptions({ name: 'WorkbenchTabs' })

const props = defineProps({
  tabs: { type: Array, required: true },
  // 焦点表达（边界8，VSCode 口径）：非 active 组的 active tab 底线灰化，
  // 用户一眼看出焦点在哪一栏
  isActiveGroup: { type: Boolean, default: true },
  // 窗口控制按钮预留位：仅最右可见 group 的 strip 需要（shell 下发，
  // 边界9）——非最右栏位渲染 spacer 只会白吃 138px tab 空间
  reserveWindowControls: { type: Boolean, default: true },
  // 分页按钮（边界11）：i18n key（doc.togglePaged/toggleFull），空串隐藏——
  // 仅主栏 strip 渲染，点击语义与侧栏"文档"toggle 一致
  pagedToggle: { type: String, default: '' },
  // 分屏模式分段控件（单屏 / 标准分屏 / 专注分栏）：当前模式与选项文案由
  // shell 翻译后下发；splitMode 空串隐藏（非激活 group 不渲染）
  splitMode: { type: String, default: '' },
  splitModeOptions: { type: Array, default: () => [] },
  splitModeSwitchLabel: { type: String, default: '' },
  canSplit: { type: Boolean, default: false },
  // 跨组拖拽：shell 只把"别的 group 正在拖的 tab"传下来（本组拖源传 null），
  // strip 据此成为移动 drop target
  draggedTab: { type: Object, default: null },
})
const emit = defineEmits(['activate', 'close', 'reorder', 'move-tab', 'tab-drag-start', 'tab-drag-end', 'toggle-paged', 'select-split-mode'])

// 主辅分区（边界8b）：agent cluster tab（含占位/"+"）与模块 item tab 分列
// 两个独立滚动区（布局层保证 agent item 恒为 group 首位，过滤保持相对序）
const agentTabs = computed(() => props.tabs.filter(tab => tab.type === 'agent'))
const moduleTabs = computed(() => props.tabs.filter(tab => tab.type !== 'agent'))
const hasDualZones = computed(() => agentTabs.value.length > 0 && moduleTabs.value.length > 0)
const zones = computed(() => {
  const list = []
  if (agentTabs.value.length) list.push({ id: 'agent', tabs: agentTabs.value })
  if (moduleTabs.value.length) list.push({ id: 'module', tabs: moduleTabs.value })
  return list
})

// 拖拽状态：dragTab 记录本 strip 内被拖 tab（同组 agent-project 排序用）；
// 跨组移动经 tab-drag-start/end 上抛 shell，由目标组 strip 的 drop 接管
const dragTab = ref(null)
const dragOverKey = ref('')
const stripDragOver = ref(false)

// 竖向滚轮映射横向滚动（同 legacy onTabsWheel 口径；两个分区各自接管，
// 仅可滚动时 preventDefault，否则让事件继续冒泡）
const agentZoneRef = ref(null)
const moduleZoneRef = ref(null)
function setZoneRef(zoneId, el) {
  if (zoneId === 'agent') agentZoneRef.value = el
  else moduleZoneRef.value = el
}
function onZoneWheel(event, zoneId) {
  const el = zoneId === 'agent' ? agentZoneRef.value : moduleZoneRef.value
  if (!el || el.scrollWidth <= el.clientWidth || !event.deltaY) return
  event.preventDefault()
  el.scrollLeft += event.deltaY
}

function isDraggableTab(tab) {
  return tab.kind === 'agent-project' || tab.kind === 'item'
}

function onTabDragStart(event, tab) {
  if (!isDraggableTab(tab)) return
  dragTab.value = tab
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', String(tab.projectId || tab.itemId || ''))
  emit('tab-drag-start', tab)
}

function onTabDragOver(event, tab) {
  // 同组排序只对 agent-project 对生效（item tab 同组不重排）
  if (!dragTab.value || dragTab.value.kind !== 'agent-project') return
  if (tab.kind !== 'agent-project' || tab.key === dragTab.value.key) return
  event.preventDefault()
  event.stopPropagation()
  event.dataTransfer.dropEffect = 'move'
  dragOverKey.value = tab.key
}

function onTabDragLeave(tab) {
  if (dragOverKey.value === tab.key) dragOverKey.value = ''
}

function onTabDragEnd() {
  dragTab.value = null
  dragOverKey.value = ''
  emit('tab-drag-end')
}

function onTabDrop(event, tab) {
  if (!dragTab.value || dragTab.value.kind !== 'agent-project' || tab.kind !== 'agent-project') return
  event.preventDefault()
  event.stopPropagation()
  emit('reorder', dragTab.value, tab)
  onTabDragEnd()
}

// strip 级 drop：仅当 shell 标记了跨组拖拽（draggedTab 来自另一 group）时接管，
// 移动目标 group 由上层按本 strip 归属解析
function onStripDragOver(event) {
  if (!props.draggedTab) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  stripDragOver.value = true
}

function onStripDragLeave(event) {
  // 子元素间移动会冒泡 dragleave，仅当指针真正离开 strip 时消指示
  if (event.currentTarget.contains(event.relatedTarget)) return
  stripDragOver.value = false
}

function onStripDrop(event) {
  if (!props.draggedTab) return
  event.preventDefault()
  stripDragOver.value = false
  emit('move-tab', props.draggedTab)
}

// item tab 的类型图标（model icon 字段 → 线性 SVG path 组，14px stroke 风格）：
// document 按 viewer 类型分色（markdown/code/html/pdf/file），chat/docs 固定语义。
const ICON_PATHS = {
  markdown: [
    'M4 2.5h8A1.5 1.5 0 0 1 13.5 4v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 12V4A1.5 1.5 0 0 1 4 2.5Z',
    'M5 10V6l1.75 2.5L8.5 6v4',
    'M10.75 6v4m-1.25-1.25L10.75 10l1.25-1.25',
  ],
  code: ['M6 5 3 8l3 3', 'M10 5l3 3-3 3', 'M9 4l-2 8'],
  html: [
    'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11Z',
    'M6.5 6 5 8l1.5 2',
    'M9.5 6 11 8l-1.5 2',
  ],
  pdf: ['M4 1.5h5l3 3V13a1.5 1.5 0 0 1-1.5 1.5h-6A1.5 1.5 0 0 1 4 13Z', 'M9 1.5V5h3.5'],
  file: ['M4 1.5h5l3 3V13a1.5 1.5 0 0 1-1.5 1.5h-6A1.5 1.5 0 0 1 4 13Z', 'M9 1.5V5h3.5'],
  chat: ['M3 3.5h10A1.5 1.5 0 0 1 14.5 5v5a1.5 1.5 0 0 1-1.5 1.5H7l-3 2.5V11.5H3A1.5 1.5 0 0 1 1.5 10V5A1.5 1.5 0 0 1 3 3.5Z'],
  docs: ['M2 4.5A1.5 1.5 0 0 1 3.5 3h3L8 4.5h4.5A1.5 1.5 0 0 1 14 6v5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11Z'],
  // 浏览器预览模块（web-preview）：地球图标
  browser: [
    'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11Z',
    'M2.5 8h11',
    'M8 2.5c1.3 1.4 2 3.4 2 5.5s-.7 4.1-2 5.5c-1.3-1.4-2-3.4-2-5.5s.7-4.1 2-5.5Z',
  ],
  // 分屏模式图标（三态共用同一 16px 线框语言）：
  // - single：单块满屏（无分隔）
  // - standard：居中分隔（50/50）
  // - focus：左侧窄栏分隔（30/70，文档/浏览器在右）
  single: [
    'M2.5 3h11A1.5 1.5 0 0 1 15 4.5v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 11.5v-7A1.5 1.5 0 0 1 2.5 3Z',
  ],
  standard: [
    'M2.5 3h11A1.5 1.5 0 0 1 15 4.5v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 11.5v-7A1.5 1.5 0 0 1 2.5 3Z',
    'M8 3v10',
  ],
  focus: [
    'M2.5 3h11A1.5 1.5 0 0 1 15 4.5v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 11.5v-7A1.5 1.5 0 0 1 2.5 3Z',
    'M5.4 3v10',
  ],
  // strip 文档分页按钮图标（边界13：并入同一图标管线，不再内联手绘 SVG）。
  // 右侧窄栏 + 左侧文档行，和模式分段控件区分开，不再像第四个分屏模式。
  split: [
    'M2.5 3h11A1.5 1.5 0 0 1 15 4.5v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 11.5v-7A1.5 1.5 0 0 1 2.5 3Z',
    'M10.6 3v10',
    'M4.2 6h4',
    'M4.2 8.2h2.8',
  ],
}

function iconPathsFor(icon) {
  return ICON_PATHS[icon] || ICON_PATHS.file
}

function onSelectSplitMode(mode) {
  if (!mode || mode === props.splitMode) return
  if (!props.canSplit && mode !== 'single') return
  emit('select-split-mode', mode)
}

// 兼容旧 data-testid 点击语义：点击分段控件容器本身（非具体段）时按
// 专注分栏 → 标准分屏 → 单屏 → 专注分栏 循环；点击具体分段则直选。
function onCycleMode() {
  const current = props.splitMode
  const next = current === 'focus' ? 'standard' : current === 'standard' ? 'single' : 'focus'
  if (!props.canSplit && next !== 'single') return
  emit('select-split-mode', next)
}

function displayTitle(tab) {
  if (tab.title) return tab.title
  if (tab.kind === 'agent-placeholder' || tab.itemId === AGENT_ITEM_ID) return i18n.global.t('workbench.agentPlaceholder')
  if (tab.itemId === CHAT_ITEM_ID) return i18n.global.t('workbench.chatPlaceholder')
  if (tab.itemId === DOCUMENT_HOME_ITEM_ID) return i18n.global.t('workbench.docsHome')
  if (tab.itemId === WEB_PREVIEW_ITEM_ID) return i18n.global.t('workbench.browser')
  return tab.itemId
}
</script>

<style scoped>
/*
 * 配色纪律（边界17/19）：strip 是壳层 chrome，不在 docTheme.css 级联作用域
 * （.doc-viewer/.wb-document-surface/.wb-document-home）内——这里写 --doc-*
 * 永远吃硬编码回落值，深色主题下 active tab 会糊成白块。壳层一律用
 * --cc-* 主题变量；active 高亮用 --cc-primary（边界19 用户定稿：与文档
 * 模块内部 tab 的选中特效一致——"文档里这种下划线也够了"；pending 琥珀
 * 只出现在非 active tab 上，与 primary 仍有色相/饱和度区分）。
 */
.wb-tabs {
  display: flex;
  align-items: stretch;
  min-width: 0;
  flex-shrink: 0;
  height: 36px;
  background: var(--cc-bg-secondary, rgba(255, 255, 255, 0.88));
  border-bottom: 1px solid var(--cc-border-medium, #d4deea);
  user-select: none;
  /* strip 空白区整体是窗口拖拽区（无边框窗口）；可交互元素单独 no-drag */
  -webkit-app-region: drag;
}

.wb-tabs-zone {
  flex: 0 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  overflow-x: auto;
  overflow-y: hidden;
  -webkit-app-region: drag;
}

/* 双区共存（边界8b）：每区至多 50% 可见宽度，超出内部滚动 */
.wb-tabs.has-dual-zones .wb-tabs-zone {
  flex-basis: 50%;
  max-width: 50%;
}

/* 细滚动条（同 legacy doc-tabs-scroll 口径） */
.wb-tabs-zone::-webkit-scrollbar { height: 6px; }
.wb-tabs-zone::-webkit-scrollbar-track { background: var(--cc-bg-tertiary, transparent); }
.wb-tabs-zone::-webkit-scrollbar-thumb {
  background: var(--cc-border-strong, #64748b);
  border-radius: 999px;
}
.wb-tabs-zone::-webkit-scrollbar-thumb:hover { background: var(--cc-primary, #2563eb); }

/* strip 右端工具区（边界13）：单条 auto margin 钉住整个右端——按钮/spacer
   不再各自 negotiate（原"双 auto + 相邻复位"三规则，插入/换序即破版） */
.wb-tabs-trailing {
  margin-left: auto;
  display: flex;
  align-items: stretch;
  align-self: stretch;
  flex-shrink: 0;
}

.wb-tabs-window-spacer {
  align-self: stretch;
  flex: 0 0 var(--mc-window-controls-width, 138px);
  min-width: var(--mc-window-controls-width, 138px);
  /* 窗口控制按钮悬停/点击必须可用：spacer 自身不吃窗口拖拽 */
  -webkit-app-region: no-drag;
}

/* 可交互元素退出窗口拖拽区（点击/关闭/HTML5 tab 拖拽不受影响） */
.wb-tab,
.wb-tab-add {
  -webkit-app-region: no-drag;
}

.wb-tabs.drop-target {
  box-shadow: inset 0 0 0 2px var(--cc-primary, #2563eb);
  background: var(--cc-primary-bg, rgba(37, 99, 235, 0.08));
}

/* 主辅分区界标：agent 区与辅助分页区之间的细分隔 */
.wb-zone-separator {
  width: 1px;
  height: 18px;
  margin: 0 5px;
  background: var(--cc-border-medium, #d4deea);
  flex-shrink: 0;
  align-self: center;
}

.wb-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 100%;
  padding: 0 8px 0 12px;
  border-right: 1px solid var(--cc-border-medium, #d4deea);
  color: var(--cc-text-dim, #64748b);
  cursor: pointer;
  white-space: nowrap;
  min-width: 96px;
  max-width: 200px;
  flex: 0 0 auto;
  box-sizing: border-box;
}

.wb-tab:hover {
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.04));
  color: var(--cc-text, #334155);
}

.wb-tab.active {
  background: var(--cc-bg, #ffffff);
  color: var(--cc-primary, #2563eb);
  font-weight: 600;
  border-bottom: 2px solid var(--cc-primary, #2563eb);
}

/* 焦点表达（边界8，VSCode 口径）：非 active 组的 active tab 退为灰底线——
   焦点栏一眼可辨，pane 内容区不描边 */
.wb-tabs.group-inactive .wb-tab.active {
  color: var(--cc-text-dim, #64748b);
  font-weight: 500;
  border-bottom-color: var(--cc-border-strong, #94a3b8);
}

/* 提醒态（边界8c + 边界9/10，用户定稿色板，通用语义直觉）：
   - 询问用户/审批待处理（pending）= 琥珀（--cc-warning）——等待/警告，
     整栏琥珀字 + 琥珀底线，比 done 更紧急；
   - 任务完成待查看（task-done）= 绿（--cc-success）——完成/成功；
     与 running 绿圆点同色系但形态可分（running 是闪烁圆点=进行中，
     done 是静态整栏文字=已完成）；
   两者都与 active 蓝明确区分，且互不撞色。 */
.wb-tab.session-pending:not(.active) {
  color: var(--cc-warning, #d97706);
  border-bottom: 2px solid var(--cc-warning, #d97706);
}

.wb-tab.task-done:not(.active) {
  color: var(--cc-success, #16a34a);
}

/* pending 与 done 同时存在时 pending（更紧急）胜出，同 legacy
   .session-pending.task-done 口径 */
.wb-tab.session-pending.task-done:not(.active) {
  color: var(--cc-warning, #d97706);
  border-bottom-color: var(--cc-warning, #d97706);
}

.wb-tab.dragging {
  opacity: 0.45;
}

.wb-tab.drag-over {
  border-left: 2px solid var(--cc-primary, #2563eb);
  background: var(--cc-primary-bg, rgba(37, 99, 235, 0.08));
}

/* agent 项目图标是 iconfont 字形（iconClass 来自 agent meta），按字号渲染——
   不能当 background-image 处理（否则尺寸异常）。与 CodeHub strip 同一渲染口径 */
.wb-tab-agent-icon {
  font-size: 14px;
  line-height: 1;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
}

/* item tab 类型图标：14px 线性 SVG，按类型分色（可辨识性对齐 VSCode 文件图标） */
.wb-tab-file-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.wb-tab-file-icon svg {
  width: 14px;
  height: 14px;
  display: block;
}

.wb-tab-file-icon.is-markdown { color: #2563eb; }
.wb-tab-file-icon.is-code { color: #7c3aed; }
.wb-tab-file-icon.is-html { color: #ea580c; }
.wb-tab-file-icon.is-pdf { color: #dc2626; }
.wb-tab-file-icon.is-file { color: #64748b; }
.wb-tab-file-icon.is-chat { color: #0891b2; }
.wb-tab-file-icon.is-docs { color: #d97706; }
.wb-tab-file-icon.is-browser { color: #0ea5e9; }

.wb-tab-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}

.wb-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  display: inline-block;
}

.wb-status-dot.running {
  background: var(--cc-success, #22c55e);
  animation: wb-pulse 1.2s ease-in-out infinite;
}

.wb-status-dot.pending {
  /* 询问用户/审批待处理 = 琥珀（边界10 用户定稿）：等待/警告；
     绿留给 running/done，蓝留给 active，互不撞色 */
  background: var(--cc-warning, #f59e0b);
}

.wb-status-dot.dirty {
  background: var(--cc-warning, #f59e0b);
  border-radius: 2px;
}

@keyframes wb-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}

.wb-tab-add {
  width: 28px;
  height: 100%;
  border: none;
  border-right: 1px solid var(--cc-border-medium, #d4deea);
  background: transparent;
  color: var(--cc-text-dim, #64748b);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.wb-tab-add:hover {
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.06));
  color: var(--cc-primary, #2563eb);
}

/* strip 右端工具组：模式分段控件与分页按钮统一高度/圆角/间距/分隔线 */
.wb-trailing-tools {
  display: flex;
  align-items: center;
  align-self: center;
  gap: 4px;
  padding: 0 6px;
  flex-shrink: 0;
  -webkit-app-region: no-drag;
}

/* 分屏模式分段控件（单屏 / 标准分屏 / 专注分栏）：主题 token 胶囊轨道 */
.wb-split-mode-switch {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  height: 26px;
  padding: 2px;
  box-sizing: border-box;
  border: 1px solid var(--cc-border-medium, #d4deea);
  border-radius: 7px;
  background: var(--cc-bg-tertiary, rgba(0, 0, 0, 0.03));
  flex-shrink: 0;
  -webkit-app-region: no-drag;
}

.wb-split-mode-segment {
  width: 26px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--cc-text-dim, #64748b);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background 120ms ease, color 120ms ease;
  -webkit-app-region: no-drag;
}

.wb-split-mode-segment:hover:not(:disabled) {
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.06));
  color: var(--cc-text, #334155);
}

.wb-split-mode-segment.is-active {
  background: var(--cc-primary-bg, rgba(37, 99, 235, 0.12));
  color: var(--cc-primary, #2563eb);
}

.wb-split-mode-segment:disabled {
  opacity: 0.38;
  cursor: default;
}

.wb-split-mode-segment:focus-visible {
  outline: 1px solid var(--cc-primary, #2563eb);
  outline-offset: 1px;
}

.wb-trailing-divider {
  width: 1px;
  height: 16px;
  background: var(--cc-border-medium, #d4deea);
  flex-shrink: 0;
}

/* 分页按钮（边界11）：与模式分段控件同高的圆角图标按钮，位于其右侧 */
.wb-tab-paged-toggle {
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--cc-text-dim, #64748b);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: background 120ms ease, color 120ms ease;
  -webkit-app-region: no-drag;
}

.wb-tab-paged-toggle:hover {
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.06));
  color: var(--cc-primary, #2563eb);
}

.wb-tab-paged-toggle:focus-visible {
  outline: 1px solid var(--cc-primary, #2563eb);
  outline-offset: 1px;
}

.wb-tab-close {
  width: 18px;
  height: 18px;
  border-radius: 3px;
  border: none;
  background: transparent;
  color: var(--cc-text-dim, #64748b);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  font-size: 14px;
  line-height: 1;
}

.wb-tab-close:hover {
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.08));
  color: var(--cc-primary, #2563eb);
}
</style>
