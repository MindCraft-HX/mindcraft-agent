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
      :paged-toggle="pagedToggleTitleKey"
      :split-mode="modeControlFor(PRIMARY_GROUP_ID)"
      :split-mode-options="splitModeOptions"
      :split-mode-switch-label="splitModeSwitchLabel"
      :can-split="twoGroups"
      :size-fraction="sizeFractionFor(PRIMARY_GROUP_ID)"
      :dragged-tab="draggedTabFor(PRIMARY_GROUP_ID)"
      @pointerdown.capture="onGroupPointerDown(PRIMARY_GROUP_ID)"
      @activate="onActivate"
      @close-item="onCloseItem"
      @reorder="onReorder"
      @move-tab="onMoveTab"
      @tab-drag-start="onTabDragStart"
      @tab-drag-end="onTabDragEnd"
      @toggle-paged="onTogglePaged"
      @select-split-mode="onSelectSplitMode"
    />
    <div
      v-if="splitterVisible"
      class="wb-splitter"
      :class="{ 'is-focus-split': splitMode === 'focus' }"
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
      :split-mode="modeControlFor(SECONDARY_GROUP_ID)"
      :split-mode-options="splitModeOptions"
      :split-mode-switch-label="splitModeSwitchLabel"
      :can-split="twoGroups"
      :size-fraction="sizeFractionFor(SECONDARY_GROUP_ID)"
      :dragged-tab="draggedTabFor(SECONDARY_GROUP_ID)"
      @pointerdown.capture="onGroupPointerDown(SECONDARY_GROUP_ID)"
      @activate="onActivate"
      @close-item="onCloseItem"
      @reorder="onReorder"
      @move-tab="onMoveTab"
      @tab-drag-start="onTabDragStart"
      @tab-drag-end="onTabDragEnd"
      @select-split-mode="onSelectSplitMode"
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
import { computed, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { i18n } from '@/i18n'
import WorkbenchGroup from './WorkbenchGroup.vue'
import WorkbenchItemHost from './WorkbenchItemHost.vue'
import { getWorkbench } from '@/workbench/workbenchInstance.mjs'
import {
  FOCUS_SPLIT_MAX_PRIMARY,
  FOCUS_SPLIT_MIN_PRIMARY,
  PRIMARY_GROUP_ID,
  SECONDARY_GROUP_ID,
  SPLIT_MODES,
  effectiveSplitMode,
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
  resolveParkedPromotion,
  setSplitModeCommand,
  splitterSizesAfterDrag,
  toggleDocumentHomePagedCommand,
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

function advanceHostPlan() {
  hostPlan.value = resolveItemHostPlan(snapshot.value.layout, mountedIds.value, {
    shellVisible: props.visible,
    // 最大化态 = 另一 group 临时"park"（item 保持挂载与 Teleport target，
    // 仅 visible/active 翻 false）；窄屏 parked 为既有机制
    parkedGroupId: maximizedGroupId.value
      ? (maximizedGroupId.value === PRIMARY_GROUP_ID ? SECONDARY_GROUP_ID : PRIMARY_GROUP_ID)
      : (narrowParked.value ? SECONDARY_GROUP_ID : null),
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
    // parked 提升（设计 717）：parked 期间导航/命令激活 secondary item →
    // 移入 primary。微任务避免在 store 通知回调内重入 dispatch；移动后
    // activeGroupId=primary，下一快照 resolveParkedPromotion 返回 null 收敛
    if (narrowParked.value) {
      const promotion = resolveParkedPromotion(next.layout)
      if (promotion) {
        queueMicrotask(() => {
          if (narrowParked.value) store.move(promotion.itemId, promotion.targetGroupId)
        })
      }
    }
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

watch(() => props.visible, () => advanceHostPlan())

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
}

// 真实宿主（AgentSurface 等）绑定/解绑 adapter 后经此键通知 shell
provide(ADAPTER_RUNTIME_INJECT_KEY, {
  notifyAdapterChanged() { refreshAdapterSubscriptions() },
})

const twoGroups = computed(() => snapshot.value.layout.groups.length > 1)

// 模块全屏（临时最大化）：整窗接管的 group；null = 正常分屏/合并。
// 持久化单屏模式（ui.splitMode=single）在双 group 布局下推导为整窗展示
// active group——即使窄屏 parked 清除了运行时临时最大化，恢复宽度后仍是单屏。
const maximizedGroupId = computed(() => {
  if (narrowParked.value) return null
  const runtime = snapshot.value.maximizedGroupId || null
  if (runtime) return runtime
  const layout = snapshot.value.layout
  if (layout.groups.length > 1 && layout.ui?.splitMode === SPLIT_MODES.SINGLE) {
    return layout.activeGroupId === SECONDARY_GROUP_ID ? SECONDARY_GROUP_ID : PRIMARY_GROUP_ID
  }
  return null
})

// 分屏模式：单屏 / 标准分屏（50/50，20%–80%）/ 专注分栏（文档/浏览器在
// 右侧 → 30/70，primary 15%–75%）。三种模式显式持久化在 layout.ui.splitMode，
// 由激活 group 的 strip 右端分段控件直选；单屏双 group 布局整窗展示 active group。
const splitMode = computed(() => effectiveSplitMode(snapshot.value.layout, {
  maximizedGroupId: maximizedGroupId.value,
}))
const SPLIT_MODE_ORDER = Object.freeze(['single', 'standard', 'focus'])
const SPLIT_MODE_FALLBACK = Object.freeze({
  single: {
    key: 'workbench.splitModeSingle',
    hintKey: 'workbench.splitModeSingleHint',
    zh: '单屏', en: 'Single pane',
    zhHint: '当前面板占满窗口，主内容与输入区铺满宽度',
    enHint: 'Show the active pane across the full window',
  },
  standard: {
    key: 'workbench.splitModeStandard',
    hintKey: 'workbench.splitModeStandardHint',
    zh: '标准分屏', en: 'Standard split',
    zhHint: '左右等宽 50% / 50%',
    enHint: 'Equal 50% / 50% split',
  },
  focus: {
    key: 'workbench.splitModeFocus',
    hintKey: 'workbench.splitModeFocusHint',
    zh: '专注分栏', en: 'Focus split',
    zhHint: '左侧 30% / 右侧 70%，文档与浏览器优先',
    enHint: '30% / 70% with docs and browser on the right',
  },
})
const SPLIT_MODE_SWITCH_FALLBACK = Object.freeze({
  key: 'workbench.splitModeSwitch', zh: '切换分屏模式', en: 'Switch split mode',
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
function splitModeText(mode) {
  const entry = SPLIT_MODE_FALLBACK[mode]
  return entry ? translateOrFallback(entry) : ''
}
function splitModeHint(mode) {
  const entry = SPLIT_MODE_FALLBACK[mode]
  return entry ? translateOrFallback(entry, entry.hintKey, entry.zhHint, entry.enHint) : ''
}
const splitModeOptions = computed(() => SPLIT_MODE_ORDER.map(id => ({
  id,
  label: splitModeText(id),
  title: `${splitModeText(id)} · ${splitModeHint(id)}`,
})))
const splitModeSwitchLabel = computed(() => translateOrFallback(SPLIT_MODE_SWITCH_FALLBACK))
// 分段模式控件只出现在当前激活/整窗展示的 group strip；避免两栏重复渲染与
// 同一 data-testid 多实例。单组布局也展示（单屏激活，分屏段禁用）。
function modeControlFor(groupId) {
  if (!twoGroups.value) return groupId === PRIMARY_GROUP_ID ? splitMode.value : ''
  if (narrowParked.value) return groupId === PRIMARY_GROUP_ID ? splitMode.value : ''
  if (maximizedGroupId.value) return maximizedGroupId.value === groupId ? splitMode.value : ''
  return snapshot.value.layout.activeGroupId === groupId ? splitMode.value : ''
}
function onSelectSplitMode(mode) {
  cancelSplitterDrag()
  setSplitModeCommand({ store, layout: snapshot.value.layout, mode })
}

// 向 AgentSurface 下发工作区 UI 状态（packages/agent 不 import host store）：
// 专注分栏激活（且非窄屏 parked）时自动折叠会话侧栏；agentSidebar 偏好持久化。
provide(WORKBENCH_UI_INJECT_KEY, computed(() => {
  const layout = snapshot.value.layout
  return {
    focusSplit: isFocusSplitActive(layout, { maximizedGroupId: maximizedGroupId.value }) && !narrowParked.value,
    agentSidebar: layout.ui?.agentSidebar || 'auto',
    // 单屏/窄屏 parked 时主内容与输入区使用完整可用宽度（不再居中限宽 900px）
    singlePane: splitMode.value === SPLIT_MODES.SINGLE || narrowParked.value,
  }
}))

// group 数变化（分屏/合并）不触发 resize，也要重判 parked；parked 切换要推进 host 计划
watch(twoGroups, () => updateNarrowParked())
watch(narrowParked, parked => {
  if (parked) {
    cancelSplitterDrag() // 声明提升：splitter 销毁时在途拖拽必须取消（R6）
    // 窄屏 parked 接管 secondary 的显隐——最大化态让位（避免两 group 同时不可见）
    if (maximizedGroupId.value) store.setMaximizedGroup(null)
  }
  advanceHostPlan()
})
// 最大化切换同样销毁 splitter（splitterVisible 翻 false）：在途拖拽必须取消（同 R6）；
// host 计划的 parked group 也要随最大化态重推
watch(maximizedGroupId, () => {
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

const secondaryVisible = computed(() =>
  ((twoGroups.value && !narrowParked.value) || showSecondaryDropTarget.value)
  && maximizedGroupId.value !== PRIMARY_GROUP_ID,
)
// 模块全屏：最大化 secondary 时 primary（项目区）整窗让位，布局不动
const primaryVisible = computed(() => maximizedGroupId.value !== SECONDARY_GROUP_ID)
const splitterVisible = computed(() => twoGroups.value && !narrowParked.value && !maximizedGroupId.value)

// 窗口控制按钮只压在窗口最右缘的 strip 上：仅最右可见 group 渲染 spacer
// 预留位（边界9）——分屏时 primary strip 渲染 spacer 只会白吃 138px。
// 边界13 简化：双 group 下"最右可见"就是 secondaryVisible 本身，两个
// group 直接绑布尔（primary = !secondaryVisible），不再绕道 id 比较

// 主栏 strip 分页按钮（边界11，VSCode"拆分编辑器"惯例——tab 条右端）：
// 不点侧栏"文档"也能进分页；与侧栏"文档"共用 toggle 状态机
// （toggleDocumentHomePagedCommand；边界12 起 reveal/open 与 20 上限提示也
// 收口其中——同一手势同一结果，本组件不再自行 store.open）。
// 按钮 title 与点击的实际效果同谓词（边界12-⑤）：文档模块是 secondary 的
// active tab 时点击必回全屏（toggleFull）；其余情形点击 = 进入/聚焦分页
// （togglePaged）——tooltip 不许诺第一次点击做不到的事
const pagedToggleTitleKey = computed(() => {
  const homeGroup = snapshot.value.layout.groups.find(group => group.itemIds.includes(DOCUMENT_HOME_ITEM_ID))
  // 文档所在 group 已最大化 → 按钮 = 退出全屏（分页）
  if (homeGroup && maximizedGroupId.value === homeGroup.id) return 'doc.togglePaged'
  return homeGroup && homeGroup.id === SECONDARY_GROUP_ID && homeGroup.activeItemId === DOCUMENT_HOME_ITEM_ID
    ? 'doc.toggleFull'
    : 'doc.togglePaged'
})

function onTogglePaged() {
  toggleDocumentHomePagedCommand({ store, layout: snapshot.value.layout })
}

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

// 单 group 拖 tab 时亮出空 secondary 作为分屏 drop target（拖入即分屏；
// anchor 常驻 DOM，仅 v-show 切换不重建）。拖源是 primary 唯一 item 时
// 搬空必被 moveTabCommand 拒绝（primary 不得为空的不变式）——不亮出注定
// 无法落子的 drop target（评审 R8）
const showSecondaryDropTarget = computed(() => {
  if (twoGroups.value || !tabDragState.value) return false
  const tab = tabDragState.value.tab
  const itemId = tab?.kind === 'item' ? tab.itemId : tab?.kind === 'agent-project' ? AGENT_ITEM_ID : null
  if (!itemId) return false
  const primary = snapshot.value.layout.groups[0]
  return !(primary.itemIds.length === 1 && primary.itemIds[0] === itemId)
})

function onMoveTab(tab, targetGroupId) {
  tabDragState.value = null
  const result = moveTabCommand({ tab, targetGroupId, store, layout: snapshot.value.layout })
  // 拒绝不静默：primary 仅剩一个 item 时明确告知不能搬空（评审 R8）
  if (result?.status === 'rejected' && result.reason === 'primary-not-empty') {
    ElMessage.warning(i18n.global.t('workbench.primaryNotEmpty'))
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
  // 专注分栏：显式 15%–75% 区间（不再被 320px 最小宽度挤掉低比例段）；
  // 标准分屏沿用既有 20%–80% + 每侧 320px 最小宽度。
  return splitMode.value === 'focus'
    ? { minPx: 0, minRatio: FOCUS_SPLIT_MIN_PRIMARY, maxRatio: FOCUS_SPLIT_MAX_PRIMARY }
    : {}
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
