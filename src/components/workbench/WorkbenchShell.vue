<template>
  <div v-show="visible" ref="shellRef" class="wb-shell" :class="`status-${snapshot.status}`" @keydown="onShellKeydown">
    <!--
      双 group 常驻（设计 3.1）：merge 后 secondary 仅 v-show 隐藏，
      anchor 不销毁；merge 瞬间 item 的 Teleport target 原子切到 primary。
    -->
    <WorkbenchGroup
      v-show="primaryVisible"
      :group="primaryGroup"
      :tabs="tabsFor(PRIMARY_GROUP_ID)"
      :is-active-group="snapshot.layout.activeGroupId === PRIMARY_GROUP_ID"
      :reserve-window-controls="!secondaryVisible"
      :layout-mode="modeControlFor(PRIMARY_GROUP_ID)"
      :layout-mode-options="layoutModeOptions"
      :layout-mode-switch-label="layoutModeSwitchLabel"
      :size-fraction="sizeFractionFor(PRIMARY_GROUP_ID)"
      :dragged-tab="draggedTabFor(PRIMARY_GROUP_ID)"
      :registered-agents="registeredAgents"
      @pointerdown.capture="onGroupPointerDown(PRIMARY_GROUP_ID)"
      @activate="onActivate"
      @close-item="onCloseItem"
      @reorder="onReorder"
      @move-tab="onMoveTab"
      @tab-drag-start="onTabDragStart"
      @tab-drag-end="onTabDragEnd"
      @select-layout-mode="onSelectLayoutMode"
      @close-idle-projects="onCloseIdleProjects"
      @open-project-in-agent="onOpenProjectInAgent"
    />
    <div
      v-if="splitterVisible"
      class="wb-splitter is-focus-split"
      role="separator"
      aria-orientation="vertical"
      data-testid="workbench-splitter"
      @pointerdown="onSplitterDown"
    ></div>
    <WorkbenchGroup
      v-show="secondaryVisible"
      :group="secondaryGroup"
      :tabs="tabsFor(SECONDARY_GROUP_ID)"
      :is-active-group="snapshot.layout.activeGroupId === SECONDARY_GROUP_ID"
      :reserve-window-controls="secondaryVisible"
      :layout-mode="modeControlFor(SECONDARY_GROUP_ID)"
      :layout-mode-options="layoutModeOptions"
      :layout-mode-switch-label="layoutModeSwitchLabel"
      :size-fraction="sizeFractionFor(SECONDARY_GROUP_ID)"
      :dragged-tab="draggedTabFor(SECONDARY_GROUP_ID)"
      :registered-agents="registeredAgents"
      @pointerdown.capture="onGroupPointerDown(SECONDARY_GROUP_ID)"
      @activate="onActivate"
      @close-item="onCloseItem"
      @reorder="onReorder"
      @move-tab="onMoveTab"
      @tab-drag-start="onTabDragStart"
      @tab-drag-end="onTabDragEnd"
      @select-layout-mode="onSelectLayoutMode"
      @close-idle-projects="onCloseIdleProjects"
      @open-project-in-agent="onOpenProjectInAgent"
    />
    <!-- parking anchor：hidden resident singleton 的栖身处（永不销毁） -->
    <div :id="PARKING_ANCHOR_ID" class="wb-parking-anchor" v-show="false"></div>
    <!--
      稳定 item hosts：key=itemId 永不变化，跨栏移动只切 Teleport target。
      渲染在 anchor 之后，保证初始挂载时 target 已存在。
    -->
    <WorkbenchItemHost
      v-for="itemId in hostPlan.mounted"
      :key="itemId"
      :item-id="itemId"
      :state="hostPlan.states[itemId]"
    />
  </div>
</template>

<script setup>
/**
 * WorkbenchShell — Workbench 的正式 UI 外壳（设计 3.1 / 3.2 / 7.1）。
 * flag 门控挂载（见 Main.vue）；本组件自身不做 flag 判断。
 *
 * 职责：
 * - 挂载时 boot store、订阅快照，双 group anchor + parking anchor 常驻。
 * - 每个已挂载 item 一个 WorkbenchItemHost（Teleport 投放到 group anchor；
 *   懒挂载/卸载/驻车由 resolveItemHostPlan 纯函数推进）。
 * - 关闭命令经 requestItemClose 按 closeKind 分发（hide/none）。
 * - splitter 拖动：pointer capture + 本地 dragSize 预览，pointerup 提交 store.resize。
 *
 * 真实 item 内容宿主（CodeHub / ChatView / 完整 mdViewer 文档模块）
 * 已在 P3-5b~d 与边界6a 全部落地（WorkbenchItemHost 的 CONTENT_COMPONENTS）；
 * 逻辑全部下沉纯函数模块与各域运行时。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { i18n } from '@/i18n'
import WorkbenchGroup from './WorkbenchGroup.vue'
import WorkbenchItemHost from './WorkbenchItemHost.vue'
import { getWorkbench } from '@/workbench/workbenchInstance.mjs'
import {
  FOCUS_SPLIT_MAX_PRIMARY,
  FOCUS_SPLIT_MIN_PRIMARY,
  LAYOUT_MODES,
  PRIMARY_GROUP_ID,
  SECONDARY_GROUP_ID,
  effectiveLayoutMode,
  isFocusSplitActive,
} from '@/workbench/layoutModel.mjs'
import { AGENT_ITEM_ID, CHAT_ITEM_ID, DOCUMENT_HOME_ITEM_ID, WEB_PREVIEW_ITEM_ID } from '@/workbench/workbenchRegistry.mjs'
import { setWorkbenchNotifier } from '@/workbench/workbenchNotices.mjs'
import {
  ADAPTER_RUNTIME_INJECT_KEY,
  PARKING_ANCHOR_ID,
  WORKBENCH_UI_INJECT_KEY,
  resolveItemHostPlan,
} from '@/workbench/workbenchItemHostModel.mjs'
import {
  activateGroupCommand,
  activateTabCommand,
  closeActiveTabCommand,
  closeTabCommand,
  cycleWorkbenchItemCommand,
  isParkedSplitWidth,
  moveTabCommand,
  projectGroupTabs,
  reorderTabCommand,
  setLayoutModeCommand,
  splitterSizesAfterDrag,
} from '@/workbench/workbenchShellModel.mjs'

defineOptions({ name: 'WorkbenchShell' })

const props = defineProps({
  // 父级（Main.vue）只在工作区路由（/main/codeHub，边界6b 单一工作区）显示；
  // 切走时下层 router-view 接管
  visible: { type: Boolean, default: true },
})

const { store, registry } = getWorkbench()

const shellRef = ref(null)
const snapshot = shallowRef(store.getSnapshot())
const dragSize = ref(null) // 拖动中的 primary 比例预览；null = 未拖动
// 窄屏 parked（设计 717）：shell 宽度 < 2×320 且双 group 时 secondary 折叠
const narrowParked = ref(false)

// item host 计划：mounted 集合是 UI 运行时状态（不进 store——布局只存轻量引用）
const hostPlan = shallowRef(resolveItemHostPlan(snapshot.value.layout, [], { shellVisible: props.visible }))
const mountedIds = shallowRef(hostPlan.value.mounted)

// 已注册智能体的轻量清单（[{ key, name, iconClass, iconStyle }]）：来自 agent adapter 的
// 可选端口 getRegisteredAgents——host 不 import agent 包，项目页签右键菜单据此渲染
// 「用其他智能体打开此目录」的快捷按钮
const registeredAgents = shallowRef([])

function advanceHostPlan() {
  // 展示模式决定被 park 的 group：agent 隐藏 secondary；content 隐藏 primary；
  // 窄屏 parked（split 退化 agent）由 effectiveLayoutMode 一并处理。
  const parkedGroupId = presentationMode.value === LAYOUT_MODES.AGENT
    ? SECONDARY_GROUP_ID
    : presentationMode.value === LAYOUT_MODES.CONTENT
      ? PRIMARY_GROUP_ID
      : null
  hostPlan.value = resolveItemHostPlan(snapshot.value.layout, mountedIds.value, {
    shellVisible: props.visible,
    parkedGroupId,
  })
  mountedIds.value = hostPlan.value.mounted
}

let unsubscribe = null
let resizeObserver = null

function updateNarrowParked() {
  const width = shellRef.value?.getBoundingClientRect().width ?? 0
  narrowParked.value = isParkedSplitWidth(width, twoGroups.value)
}

onMounted(async () => {
  unsubscribe = store.subscribe(next => {
    snapshot.value = next
    advanceHostPlan()
  })
  snapshot.value = await store.boot()
  advanceHostPlan()
  resizeObserver = new ResizeObserver(() => updateNarrowParked())
  if (shellRef.value) resizeObserver.observe(shellRef.value)
  updateNarrowParked()
  // 上限提示（设计 290/905：达到 20 item 上限明确提示用户关闭已有 item）
  setWorkbenchNotifier(() => {
    ElMessage.warning(i18n.global.t('workbench.itemsLimit'))
  })
  refreshAdapterSubscriptions()
  document.addEventListener('keydown', onShellGlobalKeydown, true)
})

watch(() => props.visible, (visible) => {
  advanceHostPlan()
  if (visible) nextTick(() => updateNarrowParked())
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onShellGlobalKeydown, true)
  if (unsubscribe) unsubscribe()
  unsubscribe = null
  if (resizeObserver) resizeObserver.disconnect()
  resizeObserver = null
  setWorkbenchNotifier(null)
  for (const entry of adapterSubscriptions.values()) entry.unsubscribe()
  adapterSubscriptions.clear()
  store.flush() // 不 await：卸载路径只负责触发落盘
})

// ---- adapter 运行时：真实宿主绑定 adapter 后刷新订阅（组合 strip 投影数据源） ----
const adapterSnapshots = shallowRef({})
const adapterSubscriptions = new Map() // 订阅键 -> unsubscribe

// singleton item 按 itemId 解析（模块级分页，边界6a：文档模块 adapter 由
// DocumentHomeSurface 内嵌的 mdViewer 经 createWorkbenchAdapter 绑定）
const ADAPTER_SUBSCRIPTION_SOURCES = Object.freeze([
  { key: AGENT_ITEM_ID, resolve: registry => registry.resolveAdapter(AGENT_ITEM_ID) },
  { key: CHAT_ITEM_ID, resolve: registry => registry.resolveAdapter(CHAT_ITEM_ID) },
  { key: DOCUMENT_HOME_ITEM_ID, resolve: registry => registry.resolveAdapter(DOCUMENT_HOME_ITEM_ID) },
  { key: WEB_PREVIEW_ITEM_ID, resolve: registry => registry.resolveAdapter(WEB_PREVIEW_ITEM_ID) },
])

function refreshAdapterSubscriptions() {
  for (const source of ADAPTER_SUBSCRIPTION_SOURCES) {
    const adapter = source.resolve(registry)
    const existing = adapterSubscriptions.get(source.key)
    if (!adapter) {
      if (existing) { existing.unsubscribe() ; adapterSubscriptions.delete(source.key) }
      if (adapterSnapshots.value[source.key] !== undefined) {
        adapterSnapshots.value = { ...adapterSnapshots.value, [source.key]: undefined }
      }
      continue
    }
    if (existing?.adapter === adapter) continue
    if (existing) existing.unsubscribe()
    const unsubscribe = adapter.subscribe(snapshot => {
      adapterSnapshots.value = { ...adapterSnapshots.value, [source.key]: snapshot }
    })
    adapterSubscriptions.set(source.key, { adapter, unsubscribe })
    adapterSnapshots.value = { ...adapterSnapshots.value, [source.key]: adapter.getSnapshot() }
  }
  refreshRegisteredAgents()
}

function refreshRegisteredAgents() {
  const adapter = registry.resolveAdapter(AGENT_ITEM_ID)
  const next = typeof adapter?.getRegisteredAgents === 'function' ? adapter.getRegisteredAgents() : []
  // 智能体注册表是静态数据：内容未变则不替换引用，避免 strip 无谓重渲
  if (JSON.stringify(next) !== JSON.stringify(registeredAgents.value)) registeredAgents.value = next
}

// 项目页签右键菜单命令（strip → group → shell）：host 不自建项目操作，一律委托 agent adapter
function onCloseIdleProjects(payload = {}) {
  const adapter = registry.resolveAdapter(AGENT_ITEM_ID)
  if (typeof adapter?.closeIdleProjects !== 'function') return
  adapter.closeIdleProjects({ exceptProjectId: payload?.exceptProjectId || '' })
}

function onOpenProjectInAgent(payload = {}) {
  const { agentType, cwd } = payload || {}
  if (!agentType || !cwd) return
  const adapter = registry.resolveAdapter(AGENT_ITEM_ID)
  if (typeof adapter?.openProjectInAgent !== 'function') return
  adapter.openProjectInAgent(agentType, cwd)
}

// 真实宿主（AgentSurface 等）绑定/解绑 adapter 后经此键通知 shell
provide(ADAPTER_RUNTIME_INJECT_KEY, {
  notifyAdapterChanged() { refreshAdapterSubscriptions() },
})

const twoGroups = computed(() => snapshot.value.layout.groups.length > 1)

// 持久化三态模式（agent / split / content）与展示模式（窄屏 parked 时 split
// 退化为 agent 展示，但不改写持久化值）。
const currentLayoutMode = computed(() => snapshot.value.layout.ui?.layoutMode || LAYOUT_MODES.AGENT)
const presentationMode = computed(() => effectiveLayoutMode(snapshot.value.layout, {
  narrowParked: narrowParked.value,
}))
const hasSecondary = computed(() => {
  const layout = snapshot.value.layout
  const secondary = layout.groups.find(group => group.id === SECONDARY_GROUP_ID)
  return Boolean(secondary && secondary.itemIds.length > 0)
})

// 右上角唯一三键：固定在“最右可见 group”的 strip（agent/窄屏 parked → primary；
// split/content → secondary），不随 activeGroup 左右跳动。
const modeControlGroupId = computed(() => {
  if (!twoGroups.value || presentationMode.value === LAYOUT_MODES.AGENT) return PRIMARY_GROUP_ID
  return SECONDARY_GROUP_ID
})

const LAYOUT_MODE_ORDER = Object.freeze(['agent', 'split', 'content'])
const LAYOUT_MODE_FALLBACK = Object.freeze({
  agent: {
    key: 'workbench.layoutModeAgent',
    hintKey: 'workbench.layoutModeAgentHint',
    zh: '左侧全屏', en: 'Left fullscreen',
    zhHint: '仅显示 Agent，占满窗口',
    enHint: 'Show only the Agent pane',
  },
  split: {
    key: 'workbench.layoutModeSplit',
    hintKey: 'workbench.layoutModeSplitHint',
    zh: '分栏', en: 'Split',
    zhHint: '左侧 Agent，右侧内容，可拖动分隔条',
    enHint: 'Agent on the left, content on the right',
  },
  content: {
    key: 'workbench.layoutModeContent',
    hintKey: 'workbench.layoutModeContentHint',
    zh: '右侧全屏', en: 'Right fullscreen',
    zhHint: '仅显示右侧内容，占满窗口',
    enHint: 'Show only the content pane',
  },
})
const LAYOUT_MODE_SWITCH_FALLBACK = Object.freeze({
  key: 'workbench.layoutModeSwitch', zh: '切换工作区布局', en: 'Switch layout',
})
const LAYOUT_MODE_OPENS_DOCS_HOME_FALLBACK = Object.freeze({
  key: 'workbench.layoutModeOpensDocsHome',
  zh: '无右侧内容，点击打开文档主页',
  en: 'No content open — opens Documents Home',
})
const LAYOUT_MODE_TOO_NARROW_FALLBACK = Object.freeze({
  key: 'workbench.layoutModeTooNarrow',
  zh: '窗口过窄，加宽后可使用分栏',
  en: 'Widen the window to use split view',
})
function uiLocaleIsEnglish() {
  const locale = i18n.global.locale
  const value = typeof locale === 'string' ? locale : locale?.value
  return String(value || '').toLowerCase().startsWith('en')
}
function translateOrFallback(entry, key = entry.key, zh = entry.zh, en = entry.en) {
  try {
    if (typeof i18n.global.te === 'function' && i18n.global.te(key)) return i18n.global.t(key)
  } catch (_) { /* fall through to built-in fallback until locale key lands */ }
  return uiLocaleIsEnglish() ? en : zh
}
function layoutModeText(mode) {
  const entry = LAYOUT_MODE_FALLBACK[mode]
  return entry ? translateOrFallback(entry) : ''
}
function layoutModeHint(mode) {
  const entry = LAYOUT_MODE_FALLBACK[mode]
  return entry ? translateOrFallback(entry, entry.hintKey, entry.zhHint, entry.enHint) : ''
}
const layoutModeOptions = computed(() => LAYOUT_MODE_ORDER.map(id => {
  const label = layoutModeText(id)
  const hint = layoutModeHint(id)
  let disabled = false
  let title = `${label} · ${hint}`
  if (id === LAYOUT_MODES.SPLIT && narrowParked.value) {
    // 窄屏 parked 下 split 仍禁用并提示；优先于“无右侧内容”提示
    disabled = true
    title = `${label} · ${translateOrFallback(LAYOUT_MODE_TOO_NARROW_FALLBACK)}`
  } else if (id !== LAYOUT_MODES.AGENT && !hasSecondary.value) {
    // 无右侧内容时不再禁用：点击会打开文档主页到右侧并进入对应模式
    title = `${label} · ${translateOrFallback(LAYOUT_MODE_OPENS_DOCS_HOME_FALLBACK)}`
  }
  return { id, label, title, disabled }
}))
const layoutModeSwitchLabel = computed(() => translateOrFallback(LAYOUT_MODE_SWITCH_FALLBACK))
function modeControlFor(groupId) {
  return groupId === modeControlGroupId.value ? currentLayoutMode.value : ''
}
function onSelectLayoutMode(mode) {
  cancelSplitterDrag()
  setLayoutModeCommand({
    store,
    layout: snapshot.value.layout,
    mode,
    narrowParked: narrowParked.value,
  })
}

// 向 AgentSurface 下发工作区 UI 状态（packages/agent 不 import host store）：
// 分栏激活（且非窄屏 parked）时自动折叠会话侧栏；agentSidebar 偏好持久化。
provide(WORKBENCH_UI_INJECT_KEY, computed(() => {
  const layout = snapshot.value.layout
  return {
    focusSplit: isFocusSplitActive(layout, { narrowParked: narrowParked.value }),
    agentSidebar: layout.ui?.agentSidebar || 'auto',
    // Agent 整窗（含窄屏 parked）时主内容与输入区使用完整可用宽度
    singlePane: presentationMode.value === LAYOUT_MODES.AGENT,
  }
}))

// group 数变化（分屏/合并）不触发 resize，也要重判 parked；parked 切换要推进 host 计划
watch(twoGroups, () => updateNarrowParked())
watch(narrowParked, parked => {
  if (parked) cancelSplitterDrag() // splitter 销毁时在途拖拽必须取消（R6）
  advanceHostPlan()
})
// 展示模式切换会隐藏/重建 splitter：在途拖拽必须取消；host 计划随 park 重推
watch(presentationMode, () => {
  cancelSplitterDrag()
  advanceHostPlan()
})

const primaryGroup = computed(() => snapshot.value.layout.groups[0])
const secondaryGroup = computed(() =>
  snapshot.value.layout.groups.find(group => group.id === SECONDARY_GROUP_ID)
  || { id: SECONDARY_GROUP_ID, size: 0.5, activeItemId: null, itemIds: [] },
)

function tabsFor(groupId) {
  const tabs = projectGroupTabs(snapshot.value.layout, groupId, { adapterSnapshots: adapterSnapshots.value })
  const group = groupId === PRIMARY_GROUP_ID ? primaryGroup.value : secondaryGroup.value
  return tabs.map(tab =>
    tab.kind === 'item' ? { ...tab, active: tab.itemId === group.activeItemId } : tab,
  )
}

const primaryVisible = computed(() =>
  presentationMode.value === LAYOUT_MODES.AGENT || presentationMode.value === LAYOUT_MODES.SPLIT,
)
const secondaryVisible = computed(() =>
  presentationMode.value === LAYOUT_MODES.CONTENT
  || presentationMode.value === LAYOUT_MODES.SPLIT
  || showSecondaryDropTarget.value,
)
const splitterVisible = computed(() =>
  twoGroups.value && !narrowParked.value && presentationMode.value === LAYOUT_MODES.SPLIT,
)

// 窗口控制按钮只压在窗口最右缘的 strip 上：仅最右可见 group 渲染 spacer
// 预留位（边界9）——分栏时 primary strip 渲染 spacer 只会白吃 138px。

function sizeFractionFor(groupId) {
  if (!splitterVisible.value) return null // 单组可见（或 parked）时可见组占满
  const primarySize = dragSize.value ?? snapshot.value.layout.groups[0].size
  return groupId === PRIMARY_GROUP_ID ? primarySize : 1 - primarySize
}

// group 内容区 pointerdown → 激活该 group（设计 3.3：点击即焦点归属；
// 已 active 时纯函数 no-op 不 bump revision）
function onGroupPointerDown(groupId) {
  activateGroupCommand({ store, layout: snapshot.value.layout, groupId })
}

// tab 命令按 kind 分发（设计 3.2）：agent 项目 tab 委托 CodeHub adapter，
// 普通 item 走 store / requestItemClose
function onActivate(groupId, tab) {
  activateTabCommand({
    tab,
    store,
    layout: snapshot.value.layout,
    adapter: registry.resolveAdapter(tab.itemId),
  })
}

async function onCloseItem(tab) {
  await closeTabCommand({
    tab,
    store,
    adapter: registry.resolveAdapter(tab.itemId),
  })
}

// cluster 拖拽排序（设计 3.2：项目 tab 顺序的事实源是 CodeHub，只委托）
function onReorder(tab, targetTab) {
  reorderTabCommand({ tab, targetTab, adapter: registry.resolveAdapter(AGENT_ITEM_ID) })
}

// ---- 跨栏移动 / 显式分屏（设计 3.1/3.2：移动 tab 只切 Teleport target； ----
// ---- 拖入无引用的 group 即分屏，腾空自动 merge）----
const tabDragState = ref(null) // { tab, sourceGroupId }；dragend 清空

function onTabDragStart(tab, sourceGroupId) {
  tabDragState.value = { tab, sourceGroupId }
}

function onTabDragEnd() {
  tabDragState.value = null
}

// 只把"另一 group 的拖源"下发：本组 strip 不成为自身的移动目标
function draggedTabFor(groupId) {
  return tabDragState.value && tabDragState.value.sourceGroupId !== groupId
    ? tabDragState.value.tab
    : null
}

// 强不变式下左侧只有 Agent、内容固定 secondary：不存在合法的跨栏移动，
// 因此永不亮出空 secondary drop target（评审 R8 的 v5 收敛；拖拽协议本身
// 保留，拒绝原因经 onMoveTab 明确提示）。
const showSecondaryDropTarget = computed(() => {
  // 强不变式下左侧只有 Agent 且不可移出；跨组拖拽一律拒绝，不再亮空 drop target。
  return false
})

function onMoveTab(tab, targetGroupId) {
  tabDragState.value = null
  const result = moveTabCommand({ tab, targetGroupId, store, layout: snapshot.value.layout })
  // 拒绝不静默：强不变式（左侧仅 Agent、内容固定 secondary）下跨栏移动
  // 恒被拒绝，给出明确原因，而不是让拖拽看起来“没反应”。
  if (result?.status === 'rejected') {
    if (result.reason === 'agent-fixed-primary') {
      ElMessage.warning(i18n.global.t('workbench.agentPinnedPrimary'))
    } else if (result.reason === 'content-fixed-secondary' || result.reason === 'pane-role-fixed') {
      ElMessage.warning(i18n.global.t('workbench.contentPinnedSecondary'))
    }
  }
}

// Ctrl+W 按当前组合 tab kind 路由（设计 729）：agent slot 关 CodeHub 当前
// 项目、chat/document-home hide；parked/不存在 group 在纯命令内 normalize
// 到 primary
function onShellKeydown(event) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return
  if (event.shiftKey) return
  if (event.key !== 'w' && event.key !== 'W') return
  // 长按自动重复不得连关多个 tab——Ctrl+W 每次击键只关一个（评审 R7）
  if (event.repeat) return
  event.preventDefault()
  void closeActiveTabCommand({
    layout: snapshot.value.layout,
    store,
    adapter: registry.resolveAdapter(AGENT_ITEM_ID),
    parkedGroupId: narrowParked.value ? SECONDARY_GROUP_ID : null,
  })
}

// 边界18/18b/18c：Ctrl+←/→ 显式切换模块（strip 顺序循环，跨栏迁移焦点 group）。
// 必须挂在 document 捕获阶段，不能挂 shell div——①焦点在 body（点了不可
// 聚焦区域）时 keydown 不经过 shell；②capture 才能抢在输入框/编辑器处理前。
// 用户定稿（18c）：切模块优先于文本编辑——输入框/编辑器里放弃 Ctrl+←/→
// 按词跳光标（裸方向键逐字、Home/End 仍在），换任意焦点下可预测的模块切换
// （18b 的可编辑守卫实机被判死刑：项目页是聊天式 UI，点击聚焦必落输入框，
// 守卫等于让切换永远失效）。Ctrl+Shift+←/→ 留给按词选择，壳不处理。
// 壳隐藏（切去设置等路由）时不响应。
function onShellGlobalKeydown(event) {
  if (!props.visible) return
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  event.stopPropagation()
  cycleWorkbenchItemCommand({
    store,
    layout: snapshot.value.layout,
    direction: event.key === 'ArrowLeft' ? -1 : 1,
  })
}

// ---- splitter 拖动 ----
let dragState = null

function splitterBandOptions() {
  // 分栏是唯一双栏模式：显式 15%–75% 区间；Agent/内容全屏无 splitter。
  return { minPx: 0, minRatio: FOCUS_SPLIT_MIN_PRIMARY, maxRatio: FOCUS_SPLIT_MAX_PRIMARY }
}

function onSplitterDown(event) {
  if (!twoGroups.value) return
  const container = shellRef.value
  if (!container) return
  dragState = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startSize: snapshot.value.layout.groups[0].size,
    containerWidth: container.getBoundingClientRect().width,
    target: event.target,
    band: splitterBandOptions(),
  }
  dragSize.value = dragState.startSize
  event.target.setPointerCapture?.(event.pointerId)
  event.target.addEventListener('pointermove', onSplitterMove)
  event.target.addEventListener('pointerup', onSplitterUp, { once: true })
  event.target.addEventListener('pointercancel', onSplitterUp, { once: true })
  event.preventDefault()
}

function removeSplitterDragListeners() {
  if (!dragState?.target) return
  dragState.target.removeEventListener('pointermove', onSplitterMove)
  dragState.target.removeEventListener('pointerup', onSplitterUp)
  dragState.target.removeEventListener('pointercancel', onSplitterUp)
}

function onSplitterMove(event) {
  if (!dragState || event.pointerId !== dragState.pointerId) return
  dragSize.value = splitterSizesAfterDrag(
    dragState.startSize,
    event.clientX - dragState.startX,
    dragState.containerWidth,
    dragState.band,
  )
}

function onSplitterUp(event) {
  if (!dragState || event.pointerId !== dragState.pointerId) return
  removeSplitterDragListeners()
  const finalSize = splitterSizesAfterDrag(
    dragState.startSize,
    event.clientX - dragState.startX,
    dragState.containerWidth,
    dragState.band,
  )
  dragState = null
  dragSize.value = null
  store.resize(finalSize)
}

// narrowParked 翻转会销毁 splitter（v-if="twoGroups && !narrowParked"）：
// 在途拖拽必须同步取消——pointermove/up 随元素销毁丢失后 dragState 残留，
// 布局会冻结在 dragSize 且再也无法结束（评审 R6）
function cancelSplitterDrag() {
  if (!dragState) return
  removeSplitterDragListeners()
  dragState = null
  dragSize.value = null
}
</script>

<style scoped>
.wb-shell {
  display: flex;
  flex-direction: row;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--cc-bg, #ffffff);
}

.wb-splitter {
  flex: 0 0 5px;
  cursor: col-resize;
  background: var(--cc-border-medium, #d4deea);
  transition: background 120ms ease;
  z-index: 2;
}

.wb-splitter:hover,
.wb-splitter:active {
  background: var(--cc-primary, #2563eb);
}

.wb-parking-anchor {
  width: 0;
  height: 0;
  overflow: hidden;
}
</style>
