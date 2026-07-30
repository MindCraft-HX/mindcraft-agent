<template>
  <div v-show="visible" ref="shellRef" class="wb-shell" :class="`status-${snapshot.status}`" @keydown="onShellKeydown">
    <!--
      双 group 常驻（设计 3.1）：merge 后 secondary 仅 v-show 隐藏，
      anchor 不销毁；merge 瞬间 item 的 Teleport target 原子切到 primary。
    -->
    <WorkbenchGroup
      v-show="groupVisibleInView(PRIMARY_GROUP_ID)"
      :group="primaryGroup"
      :tabs="tabsFor(PRIMARY_GROUP_ID)"
      :is-active-group="snapshot.layout.activeGroupId === PRIMARY_GROUP_ID"
      :size-fraction="sizeFractionFor(PRIMARY_GROUP_ID)"
      :dragged-tab="draggedTabFor(PRIMARY_GROUP_ID)"
      @pointerdown.capture="onGroupPointerDown(PRIMARY_GROUP_ID)"
      @activate="onActivate"
      @close-item="onCloseItem"
      @reorder="onReorder"
      @move-tab="onMoveTab"
      @tab-drag-start="onTabDragStart"
      @tab-drag-end="onTabDragEnd"
    />
    <div
      v-if="splitterVisible"
      class="wb-splitter"
      role="separator"
      aria-orientation="vertical"
      @pointerdown="onSplitterDown"
    ></div>
    <WorkbenchGroup
      v-show="secondaryVisible"
      :group="secondaryGroup"
      :tabs="tabsFor(SECONDARY_GROUP_ID)"
      :is-active-group="snapshot.layout.activeGroupId === SECONDARY_GROUP_ID"
      :size-fraction="sizeFractionFor(SECONDARY_GROUP_ID)"
      :dragged-tab="draggedTabFor(SECONDARY_GROUP_ID)"
      @pointerdown.capture="onGroupPointerDown(SECONDARY_GROUP_ID)"
      @activate="onActivate"
      @close-item="onCloseItem"
      @reorder="onReorder"
      @move-tab="onMoveTab"
      @tab-drag-start="onTabDragStart"
      @tab-drag-end="onTabDragEnd"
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
 * - 关闭命令经 requestItemClose 按 closeKind 分发（hide/dirty/none）。
 * - splitter 拖动：pointer capture + 本地 dragSize 预览，pointerup 提交 store.resize。
 *
 * 真实 item 内容宿主（CodeHub / ChatView / DocumentHome / DocumentItemView）
 * 已在 P3-5b~d 全部落地（WorkbenchItemHost 的 CONTENT_COMPONENTS）；逻辑
 * 全部下沉纯函数模块与各域运行时。
 */
import { computed, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import { i18n } from '@/i18n'
import WorkbenchGroup from './WorkbenchGroup.vue'
import WorkbenchItemHost from './WorkbenchItemHost.vue'
import { getWorkbench } from '@/workbench/workbenchInstance.mjs'
import { PRIMARY_GROUP_ID, SECONDARY_GROUP_ID } from '@/workbench/layoutModel.mjs'
import { AGENT_ITEM_ID, CHAT_ITEM_ID, DOCUMENT_HOME_ITEM_ID, ITEM_TYPE } from '@/workbench/workbenchRegistry.mjs'
import { setWorkbenchNotifier } from '@/workbench/workbenchNotices.mjs'
import { getDocumentWorkbenchRuntime } from '@/documents/documentWorkbenchRuntime.mjs'
// 文档域 chrome 变量级联（边界5：唯一事实源 docTheme.css，与 legacy 同一套；
// 脚本侧导入确保打包提升——只命中 .wb-document-surface/.wb-document-home，
// legacy .doc-viewer 有 scoped 版本且值相同，不受影响）
import '@/documents/docTheme.css'
import {
  ADAPTER_RUNTIME_INJECT_KEY,
  PARKING_ANCHOR_ID,
  resolveItemHostPlan,
} from '@/workbench/workbenchItemHostModel.mjs'
import {
  VIEW_MODE,
  activateGroupCommand,
  activateTabCommand,
  closeActiveTabCommand,
  closeTabCommand,
  effectiveActiveItemId,
  filterTabsForView,
  groupHasViewItems,
  isParkedSplitWidth,
  itemInView,
  moveTabCommand,
  projectGroupTabs,
  reorderTabCommand,
  resolveParkedPromotion,
  splitterSizesAfterDrag,
  viewModeForRoutePath,
} from '@/workbench/workbenchShellModel.mjs'

defineOptions({ name: 'WorkbenchShell' })

const props = defineProps({
  // 父级（Main.vue）只在 workbench 路由三元组上显示；切走时下层 router-view 接管
  visible: { type: Boolean, default: true },
})

const { store, registry } = getWorkbench()

const shellRef = ref(null)
const snapshot = shallowRef(store.getSnapshot())
const dragSize = ref(null) // 拖动中的 primary 比例预览；null = 未拖动
// 窄屏 parked（设计 717）：shell 宽度 < 2×320 且双 group 时 secondary 折叠
const narrowParked = ref(false)

// 视图模式（双视图：同一布局的两种投影，分页只有一批）：路由派生——
// 导航 intent 已按域映射路由（open-document→/main/mdViewer=docs 全屏文档
// 模式，focus-agent/chat→project agent 为主混排）。不进布局持久化。
const route = useRoute()
const viewMode = computed(() => viewModeForRoutePath(route.path))
const viewFilter = itemId => itemInView(itemId, viewMode.value)

// item host 计划：mounted 集合是 UI 运行时状态（不进 store——布局只存轻量引用）
const hostPlan = shallowRef(resolveItemHostPlan(snapshot.value.layout, [], { shellVisible: props.visible, viewFilter }))
const mountedIds = shallowRef(hostPlan.value.mounted)

function advanceHostPlan() {
  hostPlan.value = resolveItemHostPlan(snapshot.value.layout, mountedIds.value, {
    shellVisible: props.visible,
    parkedGroupId: narrowParked.value ? SECONDARY_GROUP_ID : null,
    viewFilter,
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
  // 上限提示（设计 290/905：达到 20/16 上限明确提示用户关闭已有 item）
  setWorkbenchNotifier(reason => {
    const key = reason === 'documents-limit' ? 'workbench.documentsLimit' : 'workbench.itemsLimit'
    ElMessage.warning(i18n.global.t(key))
  })
  // 文档域运行时（P3-5d）：绑定 typed adapter + 注册 IPC/退出 participant，
  // 布局恢复出的 document tab 在 surface 懒挂载前就可被关闭（dirty guard 可用）
  try {
    getDocumentWorkbenchRuntime({ store, registry })
  } catch (error) {
    console.warn('[workbench] document runtime unavailable:', error?.message || error)
  }
  refreshAdapterSubscriptions()
})

watch(() => props.visible, () => advanceHostPlan())

// docs 视图保底：视图内没有任何文档域分页时补开文档主页（全屏文档模式
// 不呈现空壳）；切视图同时推进 host 计划（可见集随视图变化）
watch(viewMode, mode => {
  if (mode === VIEW_MODE.DOCS) {
    const items = snapshot.value.layout.items
    const hasDocs = Object.keys(items).some(itemId => itemInView(itemId, VIEW_MODE.DOCS))
    if (!hasDocs) {
      store.open(DOCUMENT_HOME_ITEM_ID, { type: ITEM_TYPE.DOCUMENT_HOME, singleton: true })
    }
  }
  advanceHostPlan()
})

onBeforeUnmount(() => {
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

// singleton item 按 itemId 解析；document 域按类型绑定（一个 adapter 服务全部 document:*）
const ADAPTER_SUBSCRIPTION_SOURCES = Object.freeze([
  { key: AGENT_ITEM_ID, resolve: registry => registry.resolveAdapter(AGENT_ITEM_ID) },
  { key: CHAT_ITEM_ID, resolve: registry => registry.resolveAdapter(CHAT_ITEM_ID) },
  { key: ITEM_TYPE.DOCUMENT, resolve: registry => registry.resolveTypedAdapter(ITEM_TYPE.DOCUMENT) },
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

// group 数变化（分屏/合并）不触发 resize，也要重判 parked；parked 切换要推进 host 计划
watch(twoGroups, () => updateNarrowParked())
watch(narrowParked, parked => {
  if (parked) cancelSplitterDrag() // 声明提升：splitter 销毁时在途拖拽必须取消（R6）
  advanceHostPlan()
})

const primaryGroup = computed(() => snapshot.value.layout.groups[0])
const secondaryGroup = computed(() =>
  snapshot.value.layout.groups.find(group => group.id === SECONDARY_GROUP_ID)
  || { id: SECONDARY_GROUP_ID, size: 0.38, activeItemId: null, itemIds: [] },
)

function tabsFor(groupId) {
  const tabs = projectGroupTabs(snapshot.value.layout, groupId, { adapterSnapshots: adapterSnapshots.value })
  // 两种视图都经投影过滤（project 滤掉文档主页；docs 只留文档域）：
  // 布局 active 可能被过滤（如 docs 下是 agent / project 下是主页），
  // strip 高亮视图内有效 active
  const group = groupId === PRIMARY_GROUP_ID ? primaryGroup.value : secondaryGroup.value
  const effectiveActive = effectiveActiveItemId(group, viewMode.value)
  return filterTabsForView(tabs, viewMode.value).map(tab =>
    tab.kind === 'item' ? { ...tab, active: tab.itemId === effectiveActive } : tab,
  )
}

// 视图内无可见分页的 group 整组隐藏（docs 视图下只装 agent/chat 的组、
// project 视图下只装文档主页的组都不占位）
function groupVisibleInView(groupId) {
  const group = groupId === PRIMARY_GROUP_ID ? primaryGroup.value : secondaryGroup.value
  return groupHasViewItems(group, viewMode.value)
}

const secondaryVisible = computed(() =>
  ((twoGroups.value && !narrowParked.value) || showSecondaryDropTarget.value)
  && (showSecondaryDropTarget.value || groupVisibleInView(SECONDARY_GROUP_ID)),
)
const splitterVisible = computed(() =>
  twoGroups.value && !narrowParked.value
  && groupVisibleInView(PRIMARY_GROUP_ID) && groupVisibleInView(SECONDARY_GROUP_ID),
)

function sizeFractionFor(groupId) {
  if (!splitterVisible.value) return null // 单组可见（或 parked）时可见组占满
  const primarySize = dragSize.value ?? snapshot.value.layout.groups[0].size
  return groupId === PRIMARY_GROUP_ID ? primarySize : 1 - primarySize
}

// group 内容区 pointerdown → 激活该 group（设计 3.3：点击即焦点归属；
// 已 active 时纯函数 no-op 不 bump revision）
function onGroupPointerDown(groupId) {
  activateGroupCommand({ store, layout: snapshot.value.layout, groupId, viewMode: viewMode.value })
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
    registry,
    store,
    adapter: registry.resolveAdapter(tab.itemId),
    reason: 'tab-close',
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
// 项目、document 走 dirty guard、chat/document-home hide；parked/不存在
// group 在纯命令内 normalize 到 primary
function onShellKeydown(event) {
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return
  if (event.key !== 'w' && event.key !== 'W') return
  // 长按自动重复不得连关多个 tab——Ctrl+W 每次击键只关一个（评审 R7）
  if (event.repeat) return
  event.preventDefault()
  void closeActiveTabCommand({
    layout: snapshot.value.layout,
    registry,
    store,
    adapter: registry.resolveAdapter(AGENT_ITEM_ID),
    parkedGroupId: narrowParked.value ? SECONDARY_GROUP_ID : null,
    viewMode: viewMode.value,
  })
}

// ---- splitter 拖动 ----
let dragState = null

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
  )
}

function onSplitterUp(event) {
  if (!dragState || event.pointerId !== dragState.pointerId) return
  removeSplitterDragListeners()
  const finalSize = splitterSizesAfterDrag(
    dragState.startSize,
    event.clientX - dragState.startX,
    dragState.containerWidth,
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
  background: var(--doc-bg, #ffffff);
}

.wb-splitter {
  flex: 0 0 5px;
  cursor: col-resize;
  background: var(--doc-line, #d4deea);
  transition: background 120ms ease;
  z-index: 2;
}

.wb-splitter:hover,
.wb-splitter:active {
  background: var(--doc-accent, #2563eb);
}

.wb-parking-anchor {
  width: 0;
  height: 0;
  overflow: hidden;
}
</style>
