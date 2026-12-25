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
      主辅分区（边界8b）：agent 区（项目 cluster + "+"）与模块分页区是两个独立容器。
      agent 区按可用宽度做浏览器式弹性压缩——放不下的项目页签收进 "▾ +N" 收纳浮层，
      区内不再出现横向滚动条；双区共存时模块分页区至多占 42% 可见宽度、内部横向滚动，
      agent 区占满剩余全部空间。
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
        :class="[
          `wb-zone-${zone.id}`,
          { 'is-cramped': Boolean(zone.cramped), 'is-lone-active': Boolean(zone.loneActive), 'is-iconless': Boolean(zone.iconless) },
        ]"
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
      <!--
        溢出收纳入口 "▾ +N"（位于 "+" 左侧）：收纳区有等待确认 → 静态琥珀点；
        有运行中 → 静态翠绿点。点击弹出收纳浮层（Teleport 到 body）。
      -->
      <button
        v-else-if="tab.kind === 'agent-overflow'"
        class="wb-tab-overflow"
        type="button"
        data-testid="workbench-tab-overflow-btn"
        :title="overflowButtonTitle"
        :aria-label="overflowButtonTitle"
        aria-haspopup="menu"
        :aria-expanded="overflowMenuOpen ? 'true' : 'false'"
        tabindex="-1"
        @click.stop="toggleOverflowMenu"
      >
        <span v-if="tab.hasPending" class="wb-tab-overflow-dot is-pending" aria-hidden="true"></span>
        <span v-else-if="tab.hasRunning" class="wb-tab-overflow-dot is-running" aria-hidden="true"></span>
        <span class="wb-tab-overflow-caret" aria-hidden="true">▾</span>
        <span class="wb-tab-overflow-count">+{{ tab.count }}</span>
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
        :title="titleForTab(tab)"
        tabindex="0"
        :draggable="tab.kind === 'agent-project' || tab.kind === 'item'"
        @click="emit('activate', tab)"
        @keydown.enter="emit('activate', tab)"
        @contextmenu="onTabContextMenu($event, tab)"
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
    <!--
      溢出收纳浮层 / 项目页签右键菜单：Teleport 到 body（document.body 带主题类，
      --cc-* 变量完整可用）——实底高对比卡片、视口防越界；点击外部 / Esc /
      窗口尺寸变化自动关闭。命令经 close / close-idle-projects /
      open-project-in-agent 事件上抛，由 shell 委托 agent adapter 执行。
    -->
    <Teleport to="body">
      <div
        v-if="overflowMenuOpen && agentPartition.overflowProjectTabs.length"
        ref="overflowMenuRef"
        class="wb-overflow-menu"
        data-testid="workbench-tab-overflow-menu"
        role="menu"
        :style="{ top: overflowMenuPos.y + 'px', left: overflowMenuPos.x + 'px' }"
        @contextmenu.prevent
      >
        <input
          v-if="agentPartition.overflowProjectTabs.length > 4"
          v-model="overflowQuery"
          class="wb-overflow-menu-search"
          type="text"
          :placeholder="overflowSearchPlaceholder"
          :aria-label="overflowSearchPlaceholder"
          autocomplete="off"
          spellcheck="false"
        >
        <div class="wb-overflow-menu-list">
          <div
            v-for="tab in filteredOverflowTabs"
            :key="tab.key"
            class="wb-overflow-item"
            :class="{
              'is-active': tab.active,
              'session-pending': tab.pending && !tab.active,
              'task-done': tab.notification && !tab.active,
            }"
            role="menuitem"
            tabindex="0"
            :title="titleForTab(tab)"
            @click="activateOverflowTab(tab)"
            @keydown.enter="activateOverflowTab(tab)"
          >
            <span v-if="tab.iconClass" class="wb-tab-agent-icon" :class="tab.iconClass" :style="tab.iconStyle || undefined" aria-hidden="true"></span>
            <span class="wb-overflow-item-text">
              <span class="wb-overflow-item-name">{{ displayTitle(tab) }}</span>
              <span v-if="tab.cwd" class="wb-overflow-item-dir">{{ parentDirLabel(tab.cwd) }}</span>
            </span>
            <span v-if="tab.pending" class="wb-overflow-status is-pending" :title="$t('codehub.waitingUser')"></span>
            <span v-else-if="tab.running" class="wb-overflow-status is-running" :title="$t('codehub.running')"></span>
            <button class="wb-tab-close" type="button" :aria-label="$t('workbench.closeTab')" tabindex="-1" @click.stop="closeOverflowTab(tab)">×</button>
          </div>
        </div>
      </div>
      <div
        v-if="ctxMenu && ctxMenu.tab"
        ref="ctxMenuRef"
        class="wb-project-menu"
        data-testid="workbench-project-context-menu"
        role="menu"
        :style="{ top: ctxMenuPos.y + 'px', left: ctxMenuPos.x + 'px' }"
        @contextmenu.prevent
      >
        <button class="wb-project-menu-item" type="button" role="menuitem" @click="closeContextTab">
          <span class="wb-project-menu-glyph" aria-hidden="true">✕</span>
          <span>{{ ctxLabels.closeTab }}</span>
        </button>
        <button
          class="wb-project-menu-item"
          type="button"
          role="menuitem"
          :disabled="!ctxMenuState.canCloseOthers"
          @click="closeContextIdleOthers"
        >
          <span class="wb-project-menu-glyph" aria-hidden="true"></span>
          <span>{{ ctxLabels.closeIdleOthers }}</span>
        </button>
        <button
          class="wb-project-menu-item"
          type="button"
          role="menuitem"
          :disabled="!ctxMenuState.canCloseAll"
          @click="closeContextIdleAll"
        >
          <span class="wb-project-menu-glyph" aria-hidden="true"></span>
          <span>{{ ctxLabels.closeIdleAll }}</span>
        </button>
        <template v-if="ctxMenuState.otherAgents.length">
          <div class="wb-project-menu-separator" role="separator"></div>
          <div class="wb-project-menu-label">{{ ctxLabels.openInOtherAgent }}</div>
          <div class="wb-project-menu-agents">
            <button
              v-for="agent in ctxMenuState.otherAgents"
              :key="agent.key"
              class="wb-project-menu-agent"
              type="button"
              role="menuitem"
              :title="openWithAgentTitle(agent)"
              @click="openContextWithAgent(agent)"
            >
              <span class="wb-tab-agent-icon" :class="agent.iconClass" :style="agent.iconStyle || undefined" aria-hidden="true"></span>
              <span class="wb-project-menu-agent-name">{{ agent.name }}</span>
            </button>
          </div>
        </template>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
/**
 * WorkbenchTabs — 组合 tab strip（设计 3.2 单层 tab）。
 * 渲染 projectGroupTabs 的轻量视图模型：普通 item tab + agent 项目 tab
 * cluster（图标/运行/待办状态投影）+ cluster 尾部 "+" 入口。
 * 命令（激活/关闭/收起闲置/用其他智能体打开）原样上抛 tab 对象，由 shell 按 kind 分发。
 *
 * agent 区弹性压缩：ResizeObserver 量得 agent 区 clientWidth →
 * partitionOverflowAgentTabs（纯函数）决定可见页签与收纳页签；激活页签恒在可见区，
 * 其余收进 "▾ +N" 收纳浮层，区内不再横向滚动。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { i18n } from '@/i18n'
import {
  AGENT_ITEM_ID,
  CHAT_ITEM_ID,
  DOCUMENT_HOME_ITEM_ID,
  WEB_PREVIEW_ITEM_ID,
} from '@/workbench/workbenchRegistry.mjs'
import {
  agentProjectContextMenuState,
  partitionOverflowAgentTabs,
} from '@/workbench/workbenchShellModel.mjs'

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
  // 已注册智能体的轻量清单 [{ key, name, iconClass, iconStyle }]（shell 从 agent
  // adapter 取得）——项目页签右键「用其他智能体打开此目录」的快捷按钮
  registeredAgents: { type: Array, default: () => [] },
})
const emit = defineEmits([
  'activate',
  'close',
  'reorder',
  'move-tab',
  'tab-drag-start',
  'tab-drag-end',
  'select-layout-mode',
  'close-idle-projects',
  'open-project-in-agent',
])

// 主辅分区（边界8b）：agent cluster tab（含占位/"+"）与模块 item tab 分列
// 两个独立滚动区（布局层保证 agent item 恒为 group 首位，过滤保持相对序）
const agentTabs = computed(() => props.tabs.filter(tab => tab.type === 'agent'))
const moduleTabs = computed(() => props.tabs.filter(tab => tab.type !== 'agent'))
const hasDualZones = computed(() => agentTabs.value.length > 0 && moduleTabs.value.length > 0)

// ── agent 区弹性压缩：可见页签 + "▾ +N" 收纳入口 + 尾部 "+" ──
const OVERFLOW_TAB_KEY = 'agent:codehub:overflow'
const agentZoneWidth = ref(0)
const agentPartition = computed(() => partitionOverflowAgentTabs(agentTabs.value, agentZoneWidth.value))
const zones = computed(() => {
  const list = []
  if (agentTabs.value.length) {
    const partition = agentPartition.value
    const overflowTab = partition.overflowProjectTabs.length
      ? {
          key: OVERFLOW_TAB_KEY,
          kind: 'agent-overflow',
          itemId: AGENT_ITEM_ID,
          type: 'agent',
          count: partition.overflowProjectTabs.length,
          hasPending: partition.overflowHasPending,
          hasRunning: partition.overflowHasRunning,
        }
      : null
    list.push({
      id: 'agent',
      cramped: partition.cramped,
      loneActive: partition.loneActive,
      iconless: partition.iconless,
      tabs: [
        ...partition.visibleProjectTabs,
        ...(overflowTab ? [overflowTab] : []),
        ...(partition.addTab ? [partition.addTab] : []),
      ],
    })
  }
  if (moduleTabs.value.length) list.push({ id: 'module', tabs: moduleTabs.value })
  return list
})

// 拖拽状态：dragTab 记录本 strip 内被拖 tab（同组 agent-project 排序用）；
// 跨组移动经 tab-drag-start/end 上抛 shell，由目标组 strip 的 drop 接管
const dragTab = ref(null)
const dragOverKey = ref('')
const stripDragOver = ref(false)

// 竖向滚轮映射横向滚动（同 legacy onTabsWheel 口径；模块分区仍可滚动时接管，
// agent 区已无横向溢出——仅可滚动时 preventDefault，否则让事件继续冒泡）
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

// ResizeObserver 驱动分区：agent 区宽度只由外层 flex 决定（min-width:0 + overflow
// hidden，与自身内容无关），增减可见页签不会反过来改变区宽——不存在观测振荡
let agentZoneResizeObserver = null
let observedAgentZone = null
function measureAgentZone() {
  const el = agentZoneRef.value
  // clientWidth 缺失 / NaN（隐藏态或非 DOM 宿主）一律按 0 处理：分区退化为全部可见
  const width = el ? Math.floor(Number(el.clientWidth) || 0) : 0
  if (width !== agentZoneWidth.value) agentZoneWidth.value = width
}
// 幂等：同一元素重复 observe（watch 与 onMounted 各触发一次）不重复建观测器
function observeAgentZone(el) {
  if (observedAgentZone === el && agentZoneResizeObserver) return
  if (agentZoneResizeObserver) {
    agentZoneResizeObserver.disconnect()
    agentZoneResizeObserver = null
  }
  observedAgentZone = el || null
  if (!el || typeof ResizeObserver === 'undefined') return
  agentZoneResizeObserver = new ResizeObserver(() => measureAgentZone())
  agentZoneResizeObserver.observe(el)
}
watch(agentZoneRef, el => {
  observeAgentZone(el)
  measureAgentZone()
})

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

// ── 溢出收纳浮层 ──
const overflowMenuOpen = ref(false)
const overflowMenuPos = ref({ x: 0, y: 0 })
const overflowQuery = ref('')
const overflowMenuRef = ref(null)

const overflowButtonTitle = computed(() => tWithFallback(
  'workbench.overflowTabsTitle',
  '更多已打开项目 ({n})',
  'More Open Projects ({n})',
  { n: agentPartition.value.overflowProjectTabs.length },
))
const overflowSearchPlaceholder = computed(() => tWithFallback(
  'workbench.searchOpenTabs',
  '筛选已打开项目...',
  'Filter open projects...',
))

function filterTabsByQuery(tabs, query) {
  const needle = String(query || '').trim().toLowerCase()
  if (!needle) return tabs
  return tabs.filter(tab => String(displayTitle(tab) || '').toLowerCase().includes(needle)
    || String(tab.cwd || '').toLowerCase().includes(needle))
}
const filteredOverflowTabs = computed(() => filterTabsByQuery(
  agentPartition.value.overflowProjectTabs,
  overflowQuery.value,
))

function toggleOverflowMenu(event) {
  if (overflowMenuOpen.value) {
    closeOverflowMenu()
    return
  }
  const rect = event?.currentTarget?.getBoundingClientRect?.()
  overflowQuery.value = ''
  overflowMenuPos.value = { x: rect ? rect.left : 0, y: rect ? rect.bottom + 4 : 0 }
  overflowMenuOpen.value = true
  closeProjectMenu()
  void clampMenuIntoViewport(overflowMenuRef, overflowMenuPos.value)
}

function closeOverflowMenu() {
  overflowMenuOpen.value = false
  overflowQuery.value = ''
}

// 收纳区清空（页签被逐一关闭 / 窗口变宽全部回到可见栏）时浮层随之收起，
// 避免之后再次出现溢出时浮层因残留的 open 态自动弹出
watch(() => agentPartition.value.overflowProjectTabs.length, (count) => {
  if (!count && overflowMenuOpen.value) closeOverflowMenu()
})

// 点击一键激活：激活页签由分区纯函数置换进可见栏，浮层关闭
function activateOverflowTab(tab) {
  closeOverflowMenu()
  emit('activate', tab)
}

function closeOverflowTab(tab) {
  emit('close', tab)
}

// 浮层 / 菜单渲染后按真实尺寸夹进视口（防越界）
async function clampMenuIntoViewport(targetRef, pos) {
  await nextTick()
  const el = targetRef.value
  if (!el || typeof window === 'undefined') return
  const rect = el.getBoundingClientRect()
  const margin = 6
  const maxX = Math.max(margin, window.innerWidth - rect.width - margin)
  const maxY = Math.max(margin, window.innerHeight - rect.height - margin)
  pos.x = Math.min(Math.max(margin, pos.x), maxX)
  pos.y = Math.min(Math.max(margin, pos.y), maxY)
}

// ── 项目页签右键菜单 ──
const ctxMenu = shallowRef(null) // { tab }
const ctxMenuPos = ref({ x: 0, y: 0 })
const ctxMenuRef = ref(null)
const ctxMenuState = computed(() => agentProjectContextMenuState(ctxMenu.value?.tab, {
  tabs: props.tabs,
  agents: props.registeredAgents,
}))
const ctxLabels = computed(() => ({
  closeTab: tWithFallback('codehub.closeKeepHistoryHint', '收起页签（历史项目保留）', 'Close Tab (kept in recent projects)'),
  closeIdleOthers: tWithFallback('codehub.closeIdleOtherTabs', '收起其他闲置项目', 'Close Other Idle Projects'),
  closeIdleAll: tWithFallback('codehub.closeIdleAllTabs', '收起全部闲置项目', 'Close All Idle Projects'),
  openInOtherAgent: tWithFallback('codehub.openInOtherAgent', '用其他智能体打开此目录', 'Open Folder in Another Agent'),
}))

function openWithAgentTitle(agent) {
  return tWithFallback('codehub.openWithAgent', '用 {name} 打开', 'Open with {name}', {
    name: agent?.name || agent?.key || '',
  })
}

function onTabContextMenu(event, tab) {
  // 仅项目页签接管右键；模块页签（文档 / 对话等）保持原有默认行为
  if (tab?.kind !== 'agent-project') return
  event.preventDefault()
  closeOverflowMenu()
  ctxMenu.value = { tab }
  ctxMenuPos.value = { x: event.clientX, y: event.clientY }
  void clampMenuIntoViewport(ctxMenuRef, ctxMenuPos.value)
}

function closeProjectMenu() {
  ctxMenu.value = null
}

// 被右键的页签已不存在（被关闭）时菜单随之收起
watch(() => props.tabs.map(tab => tab.key).join('\n'), () => {
  const current = ctxMenu.value
  if (current && !props.tabs.some(tab => tab.key === current.tab.key)) closeProjectMenu()
})

function closeContextTab() {
  const tab = ctxMenu.value?.tab
  closeProjectMenu()
  if (tab) emit('close', tab)
}

function closeContextIdleOthers() {
  const tab = ctxMenu.value?.tab
  closeProjectMenu()
  emit('close-idle-projects', { exceptProjectId: tab?.projectId || '' })
}

function closeContextIdleAll() {
  closeProjectMenu()
  emit('close-idle-projects', { exceptProjectId: '' })
}

function openContextWithAgent(agent) {
  const tab = ctxMenu.value?.tab
  closeProjectMenu()
  if (tab?.cwd && agent?.key) emit('open-project-in-agent', { agentType: agent.key, cwd: tab.cwd })
}

// ── 浮层 / 菜单的统一关闭：点击外部（capture，先于各按钮 click）、Esc、窗口失焦 / 缩放 ──
function onDocumentPointerDown(event) {
  const target = event.target
  if (ctxMenu.value && ctxMenuRef.value && !ctxMenuRef.value.contains(target)) closeProjectMenu()
  if (overflowMenuOpen.value && overflowMenuRef.value
    && !overflowMenuRef.value.contains(target)
    // "▾" 按钮自身交给其 click 切换开合（pointerdown 先关闭会让 click 重新打开）
    && !target?.closest?.('.wb-tab-overflow')) {
    closeOverflowMenu()
  }
}

function onDocumentKeydown(event) {
  if (event.key !== 'Escape') return
  if (ctxMenu.value) closeProjectMenu()
  if (overflowMenuOpen.value) closeOverflowMenu()
}

function onWindowLayoutChange() {
  closeProjectMenu()
  closeOverflowMenu()
}

function registerMenuDismissals() {
  if (typeof document === 'undefined') return
  document.addEventListener('pointerdown', onDocumentPointerDown, true)
  document.addEventListener('keydown', onDocumentKeydown, true)
  if (typeof window !== 'undefined') {
    window.addEventListener('blur', onWindowLayoutChange)
    window.addEventListener('resize', onWindowLayoutChange)
  }
}

function unregisterMenuDismissals() {
  if (typeof document === 'undefined') return
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
  document.removeEventListener('keydown', onDocumentKeydown, true)
  if (typeof window !== 'undefined') {
    window.removeEventListener('blur', onWindowLayoutChange)
    window.removeEventListener('resize', onWindowLayoutChange)
  }
}

onMounted(() => {
  observeAgentZone(agentZoneRef.value)
  measureAgentZone()
  registerMenuDismissals()
})

onBeforeUnmount(() => {
  if (agentZoneResizeObserver) {
    agentZoneResizeObserver.disconnect()
    agentZoneResizeObserver = null
  }
  observedAgentZone = null
  unregisterMenuDismissals()
})

// ── 文案 ──
// 词条兜底：语言包缺键时回落到内置中英文（零裸键），支持 {n} / {name} 形式的参数
function uiLocaleIsEnglish() {
  const value = i18n.global.locale
  return String(typeof value === 'string' ? value : value?.value || '').toLowerCase().startsWith('en')
}

function tWithFallback(key, zhFallback, enFallback = zhFallback, params = undefined) {
  let translated = ''
  try {
    translated = params === undefined ? i18n.global.t(key) : i18n.global.t(key, params)
  } catch (_) {
    translated = ''
  }
  if (translated && translated !== key) return translated
  const raw = uiLocaleIsEnglish() ? enFallback : zhFallback
  if (params === undefined || params === null) return raw
  return raw.replace(/\{(\w+)\}/g, (match, name) => (params[name] ?? match))
}

// 项目 tab 的 title：项目名 + 换行 + 目录（已锁定目录时），不再暴露内部 itemId；
// 非 agent-project 保持原 fallback
function titleForTab(tab) {
  if (tab.kind !== 'agent-project') return tab.itemId
  const label = displayTitle(tab)
  return tab.cwd ? `${label}\n${tab.cwd}` : label
}

// 收纳浮层里的紧凑目录名（父目录；完整路径见 title）
function parentDirLabel(cwd) {
  const normalized = String(cwd || '').replace(/\\/g, '/')
  const cut = normalized.lastIndexOf('/')
  return cut > 0 ? normalized.slice(0, cut) : normalized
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

/*
 * agent 区弹性压缩（浏览器式）：占满剩余可用空间、不参与内容撑宽
 * （min-width:0 + overflow hidden）——项目页签按宽度压缩 / 收纳，区内不再横向滚动。
 */
.wb-zone-agent {
  flex: 1 1 0;
  min-width: 0;
  max-width: none;
  overflow: hidden;
}

/* 双区共存（边界8b）：模块分页区按内容宽度、至多 42% 可见宽度（内部滚动），
   agent 区占满剩余全部空间 */
.wb-tabs.has-dual-zones .wb-tabs-zone {
  flex: 0 1 auto;
}

.wb-tabs.has-dual-zones .wb-zone-module {
  max-width: 42%;
}

.wb-tabs.has-dual-zones .wb-zone-agent {
  flex: 1 1 0;
  max-width: none;
}

/* 细滚动条（同 legacy doc-tabs-scroll 口径；仅模块分页区仍可滚动） */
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

/*
 * 项目页签弹性宽度（浏览器式）：按可用空间伸缩，压缩到 68px 仍保留图标 + 名称片段；
 * 激活页签弹性权重更高（flex-shrink 0.6）且最小宽度更大——当前项目始终优先保宽可读。
 */
.wb-tab.is-agent-project {
  flex: 1 1 176px;
  min-width: 68px;
  max-width: 192px;
  padding: 0 7px 0 10px;
}

.wb-tab.is-agent-project.active {
  flex: 1.35 0.6 192px;
  min-width: 116px;
}

/*
 * 可见区只剩激活页签时（单项目，或窄栏下容量 1 只保留激活页签）：它成了唯一的弹性项，
 * flex-shrink 之和 0.6 < 1——按规范负空闲只按 0.6 倍分配，页签不会收缩到贴紧 "+" / "▾"，
 * 按钮会被裁掉 15–27px。此时让它可完全收缩（保留 116px 最小宽度；更窄由 is-cramped 接管）。
 */
.wb-tabs-zone.is-lone-active:not(.is-cramped) .wb-tab.is-agent-project.active {
  flex: 1 1 192px;
}

/* 非激活且未悬停的项目页签隐藏 "×"：紧凑态每个后台页签多腾出 20px 显示项目名 */
.wb-tab.is-agent-project:not(.active):not(:hover) .wb-tab-close {
  display: none;
}

/*
 * 极窄窗口（分区纯函数判定 cramped）：页签放弃最小宽度继续压缩，
 * 保证 "+" 与 "▾ +N" 不被裁掉而无法点击；悬停时才显示 "×"。
 */
.wb-tabs-zone.is-cramped .wb-tab.is-agent-project,
.wb-tabs-zone.is-cramped .wb-tab.is-agent-project.active {
  flex: 1 1 0;
  min-width: 0;
  max-width: none;
  gap: 4px;
  padding: 0 4px 0 6px;
}

.wb-tabs-zone.is-cramped .wb-tab.is-agent-project:not(:hover) .wb-tab-close {
  display: none;
}

/*
 * 极窄（紧凑态下页签均宽不足 36px，见 partitionOverflowAgentTabs.iconless）：连"图标 + 内边距"
 * 都放不下，而图标不可收缩、会溢出压到 "▾" / "+" 上 → 页签退化为纯色块（激活下划线仍在，
 * 完整名称见 title）。应用最小窗口 920px、分栏左栏最小 15% 时 agent 区约 69px，仍可达此态。
 */
.wb-tabs-zone.is-iconless .wb-tab.is-agent-project,
.wb-tabs-zone.is-iconless .wb-tab.is-agent-project.active {
  flex: 1 1 0;
  min-width: 0;
  max-width: none;
  gap: 0;
  padding: 0;
}

.wb-tabs-zone.is-iconless .wb-tab-agent-icon,
.wb-tabs-zone.is-iconless .wb-tab-title,
.wb-tabs-zone.is-iconless .wb-tab-close {
  display: none;
}

/* 焦点表达（边界8，VSCode 口径）：非 active 组的 active tab 退为灰底线——
   焦点栏一眼可辨，pane 内容区不描边 */
.wb-tabs.group-inactive .wb-tab.active {
  color: var(--cc-text-dim, #64748b);
  font-weight: 500;
  border-bottom-color: var(--cc-border-strong, #94a3b8);
}

/* 提醒态（边界8c + 边界9/10，用户定稿色板，通用语义直觉）：
 * - 询问用户/审批待处理（pending）= 琥珀（--cc-warning）——等待/警告，
     整栏琥珀字 + 琥珀底线，比 done 更紧急；
 * - 任务完成待查看（task-done）= 绿（--cc-success）——完成/成功；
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

/*
 * 溢出收纳入口 "▾ +N"：固定 46px，与分区参数 overflowBtnPx 严格对齐——它必须是定宽，
 * 否则"状态点 + 两位数计数"（● ▾ +19）会把按钮撑到 56px，挤得 "+" 被裁掉。
 * 状态点为静态圆点（琥珀 = 收纳区有等待确认，翠绿 = 有运行中），不引入新的循环动画。
 */
.wb-tab-overflow {
  width: 46px;
  min-width: 46px;
  height: 100%;
  padding: 0 4px;
  box-sizing: border-box;
  overflow: hidden;
  white-space: nowrap;
  border: none;
  border-right: 1px solid var(--cc-border-medium, #d4deea);
  background: transparent;
  color: var(--cc-text-dim, #64748b);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  flex-shrink: 0;
  -webkit-app-region: no-drag;
}

.wb-tab-overflow:hover {
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.06));
  color: var(--cc-primary, #2563eb);
}

.wb-tab-overflow-count {
  font-size: 11px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.wb-tab-overflow-caret {
  font-size: 9px;
  line-height: 1;
}

.wb-tab-overflow-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  display: inline-block;
}

.wb-tab-overflow-dot.is-pending {
  background: var(--cc-warning, #d97706);
}

.wb-tab-overflow-dot.is-running {
  background: var(--cc-success, #22c55e);
}

/* 紧凑态：隐藏箭头只留"点 + 计数"，按内容宽度（下限 34px），"+" 收到 26px，把余宽让给页签 */
.wb-tabs-zone.is-cramped .wb-tab-overflow {
  width: auto;
  min-width: 34px;
  overflow: visible;
}

.wb-tabs-zone.is-cramped .wb-tab-overflow-caret {
  display: none;
}

.wb-tabs-zone.is-cramped .wb-tab-add {
  width: 26px;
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

/*
 * 溢出收纳浮层 / 项目页签右键菜单：Teleport 到 body（document.body 带主题类，
 * --cc-* 变量完整可用）。实底高对比：背景 / 文字 / 边框全部取主题实色 token。
 */
.wb-overflow-menu,
.wb-project-menu {
  position: fixed;
  z-index: 3000;
  min-width: 220px;
  padding: 4px;
  box-sizing: border-box;
  background: var(--cc-menu-bg, #252525);
  color: var(--cc-menu-text, #ccc);
  border: 1px solid var(--cc-menu-border, #3a3a3a);
  border-radius: 8px;
  box-shadow: 0 8px 24px var(--cc-shadow, rgba(0, 0, 0, 0.6));
}

.wb-overflow-menu {
  max-width: 320px;
}

.wb-overflow-menu-search {
  width: 100%;
  height: 26px;
  margin-bottom: 4px;
  padding: 0 8px;
  box-sizing: border-box;
  border: 1px solid var(--cc-border, #2a2a2a);
  border-radius: 6px;
  background: var(--cc-bg, #1a1a1a);
  color: var(--cc-text, #e0e0e0);
  font-size: 12px;
  outline: none;
}

.wb-overflow-menu-search:focus {
  border-color: var(--cc-primary, #2563eb);
}

.wb-overflow-menu-list {
  max-height: 320px;
  overflow-y: auto;
}

.wb-overflow-item {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 4px 0 8px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
  color: var(--cc-text, #e0e0e0);
}

.wb-overflow-item:hover,
.wb-overflow-item.is-active {
  background: var(--cc-menu-hover, #3a3a3a);
}

.wb-overflow-item.is-active {
  color: var(--cc-primary, #2563eb);
  font-weight: 600;
}

.wb-overflow-item.session-pending {
  color: var(--cc-warning, #d97706);
}

.wb-overflow-item.task-done {
  color: var(--cc-success, #16a34a);
}

.wb-overflow-item-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.25;
}

.wb-overflow-item-name {
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wb-overflow-item-dir {
  font-size: 11px;
  color: var(--cc-text-dim, #888);
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 收纳浮层状态点：静态（无循环动画） */
.wb-overflow-status {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  display: inline-block;
}

.wb-overflow-status.is-pending {
  background: var(--cc-warning, #d97706);
}

.wb-overflow-status.is-running {
  background: var(--cc-success, #22c55e);
}

.wb-project-menu {
  min-width: 196px;
}

.wb-project-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 30px;
  padding: 0 10px;
  box-sizing: border-box;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--cc-menu-text, #ccc);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
}

.wb-project-menu-item:hover:not(:disabled) {
  background: var(--cc-menu-hover, #3a3a3a);
  color: var(--cc-text, #e0e0e0);
}

.wb-project-menu-item:disabled {
  opacity: 0.4;
  cursor: default;
}

.wb-project-menu-glyph {
  width: 14px;
  text-align: center;
  color: var(--cc-text-dim, #888);
  flex-shrink: 0;
}

.wb-project-menu-separator {
  height: 1px;
  margin: 4px 6px;
  background: var(--cc-menu-border, #3a3a3a);
}

.wb-project-menu-label {
  padding: 4px 10px 2px;
  font-size: 11px;
  color: var(--cc-text-dim, #888);
}

.wb-project-menu-agents {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 4px 6px 6px;
}

.wb-project-menu-agent {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px 0 8px;
  border: 1px solid var(--cc-menu-border, #3a3a3a);
  border-radius: 6px;
  background: var(--cc-bg, #1a1a1a);
  color: var(--cc-text, #e0e0e0);
  font-size: 12px;
  cursor: pointer;
}

.wb-project-menu-agent:hover {
  border-color: var(--cc-primary, #2563eb);
  color: var(--cc-primary, #2563eb);
}

.wb-project-menu-agent-name {
  white-space: nowrap;
}
</style>
