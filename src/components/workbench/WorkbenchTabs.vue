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
      strip 右端工具区：三态布局模式分段控件（左侧全屏 / 分栏 / 右侧全屏）
      仅在最右可见 group 的 strip 渲染（shell 下发 layoutMode，空串隐藏），
      固定在窗口右上角，不随 activeGroup 在左右栏之间跳动。旧的 strip 文档
      分页图标已删除：其用途由“右侧全屏”键与模块内
      “全屏模式 / 分页”文字按钮共同覆盖。

      窗口控制按钮预留位（无边框窗口 3×46px，mac 为 0，变量由 .main-layout
      提供）：作为滚动区外的兄弟节点，tab 再多也滑不到最小化/最大化/关闭
      按钮底下（同 DocumentHome 的 doc-tabs-window-spacer 方案）。仅最右
      可见 group 的 strip 渲染（其余栏位没有窗口按钮，渲染只会白吃 138px）。
    -->
    <div v-if="layoutMode || reserveWindowControls" class="wb-tabs-trailing">
      <div v-if="layoutMode" class="wb-trailing-tools">
        <!--
          三态布局模式分段控件：左侧全屏（仅 Agent）/ 分栏 / 右侧全屏（仅内容）
          三个显式模式并排展示，图标 + tooltip + aria-pressed；无 secondary 时
          分栏/右侧全屏禁用并给出原因 tooltip。
        -->
        <div
          v-if="layoutMode && layoutModeOptions.length"
          class="wb-layout-mode-switch"
          role="group"
          :aria-label="layoutModeSwitchLabel || layoutMode"
          data-testid="workbench-layout-mode-switch"
        >
          <button
            v-for="option in layoutModeOptions"
            :key="option.id"
            type="button"
            class="wb-layout-mode-segment"
            :class="{ 'is-active': option.id === layoutMode }"
            :data-mode="option.id"
            :data-testid="`workbench-layout-mode-${option.id}`"
            :title="option.title || option.label"
            :aria-label="option.label"
            :aria-pressed="option.id === layoutMode ? 'true' : 'false'"
            :disabled="Boolean(option.disabled)"
            tabindex="-1"
            @click.stop="onSelectLayoutMode(option.id)"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path
                v-for="(part, idx) in modeIconPaths(option.id)"
                :key="idx"
                :d="part.d"
                :fill="part.fill ? 'currentColor' : 'none'"
                :stroke="part.fill ? 'none' : 'currentColor'"
              />
            </svg>
          </button>
        </div>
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
  // 三态布局模式分段控件（左侧全屏 / 分栏 / 右侧全屏）：当前模式与选项
  // 文案（含 disabled/title）由 shell 翻译后下发；layoutMode 空串隐藏。
  layoutMode: { type: String, default: '' },
  layoutModeOptions: { type: Array, default: () => [] },
  layoutModeSwitchLabel: { type: String, default: '' },
  // 跨组拖拽：shell 只把"别的 group 正在拖的 tab"传下来（本组拖源传 null），
  // strip 据此成为移动 drop target
  draggedTab: { type: Object, default: null },
})
const emit = defineEmits(['activate', 'close', 'reorder', 'move-tab', 'tab-drag-start', 'tab-drag-end', 'select-layout-mode'])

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
}

// 三态布局模式图标（16px 线框 + 侧栏填充，一眼区分）：
// - agent：左侧填充（左侧全屏 / 仅 Agent）
// - split：左 1/3 分隔线（分栏）
// - content：右侧填充（右侧全屏 / 仅内容）
const MODE_ICON_PATHS = {
  agent: [
    { d: 'M2.5 3h11A1.5 1.5 0 0 1 15 4.5v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 11.5v-7A1.5 1.5 0 0 1 2.5 3Z' },
    { d: 'M2.5 3h3.1A1 1 0 0 1 6.6 4v8a1 1 0 0 1-1 1H2.5A1.5 1.5 0 0 1 1 11.5v-7A1.5 1.5 0 0 1 2.5 3Z', fill: true },
  ],
  split: [
    { d: 'M2.5 3h11A1.5 1.5 0 0 1 15 4.5v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 11.5v-7A1.5 1.5 0 0 1 2.5 3Z' },
    { d: 'M5.4 3v10' },
  ],
  content: [
    { d: 'M2.5 3h11A1.5 1.5 0 0 1 15 4.5v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 11.5v-7A1.5 1.5 0 0 1 2.5 3Z' },
    { d: 'M10.6 3h2.9A1.5 1.5 0 0 1 15 4.5v7a1.5 1.5 0 0 1-1.5 1.5h-2.9Z', fill: true },
  ],
}

function iconPathsFor(icon) {
  return ICON_PATHS[icon] || ICON_PATHS.file
}

function modeIconPaths(icon) {
  return MODE_ICON_PATHS[icon] || MODE_ICON_PATHS.split
}

function onSelectLayoutMode(mode) {
  if (!mode || mode === props.layoutMode) return
  const option = props.layoutModeOptions.find(item => item.id === mode)
  if (option?.disabled) return
  emit('select-layout-mode', mode)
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

/* 三态布局模式分段控件（左侧全屏 / 分栏 / 右侧全屏）：主题 token 胶囊轨道 */
.wb-layout-mode-switch {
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

.wb-layout-mode-segment {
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

.wb-layout-mode-segment:hover:not(:disabled) {
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.06));
  color: var(--cc-text, #334155);
}

.wb-layout-mode-segment.is-active {
  background: var(--cc-primary-bg, rgba(37, 99, 235, 0.12));
  color: var(--cc-primary, #2563eb);
}

.wb-layout-mode-segment:disabled {
  opacity: 0.38;
  cursor: default;
}

.wb-layout-mode-segment:focus-visible {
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
