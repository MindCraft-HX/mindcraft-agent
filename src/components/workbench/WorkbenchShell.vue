<template>
  <div v-show="visible" ref="shellRef" class="wb-shell" :class="`status-${snapshot.status}`">
    <!--
      双 group 常驻（设计 3.1）：merge 后 secondary 仅 v-show 隐藏，
      anchor 不销毁；merge 瞬间 item 的 Teleport target 原子切到 primary。
    -->
    <WorkbenchGroup
      :group="primaryGroup"
      :tabs="tabsFor(PRIMARY_GROUP_ID)"
      :is-active-group="snapshot.layout.activeGroupId === PRIMARY_GROUP_ID"
      :size-fraction="sizeFractionFor(PRIMARY_GROUP_ID)"
      @activate="onActivate"
      @close-item="onCloseItem"
    />
    <div
      v-if="twoGroups"
      class="wb-splitter"
      role="separator"
      aria-orientation="vertical"
      @pointerdown="onSplitterDown"
    ></div>
    <WorkbenchGroup
      v-show="twoGroups"
      :group="secondaryGroup"
      :tabs="tabsFor(SECONDARY_GROUP_ID)"
      :is-active-group="snapshot.layout.activeGroupId === SECONDARY_GROUP_ID"
      :size-fraction="sizeFractionFor(SECONDARY_GROUP_ID)"
      @activate="onActivate"
      @close-item="onCloseItem"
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
 * 在 P3-5b~d 替换 WorkbenchItemHost 的占位映射；逻辑全部下沉纯函数模块。
 */
import { computed, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue'
import WorkbenchGroup from './WorkbenchGroup.vue'
import WorkbenchItemHost from './WorkbenchItemHost.vue'
import { getWorkbench } from '@/workbench/workbenchInstance.mjs'
import { PRIMARY_GROUP_ID, SECONDARY_GROUP_ID } from '@/workbench/layoutModel.mjs'
import { AGENT_ITEM_ID, CHAT_ITEM_ID } from '@/workbench/workbenchRegistry.mjs'
import {
  ADAPTER_RUNTIME_INJECT_KEY,
  PARKING_ANCHOR_ID,
  resolveItemHostPlan,
} from '@/workbench/workbenchItemHostModel.mjs'
import {
  activateTabCommand,
  closeTabCommand,
  projectGroupTabs,
  splitterSizesAfterDrag,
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

// item host 计划：mounted 集合是 UI 运行时状态（不进 store——布局只存轻量引用）
const hostPlan = shallowRef(resolveItemHostPlan(snapshot.value.layout, [], { shellVisible: props.visible }))
const mountedIds = shallowRef(hostPlan.value.mounted)

function advanceHostPlan() {
  hostPlan.value = resolveItemHostPlan(snapshot.value.layout, mountedIds.value, { shellVisible: props.visible })
  mountedIds.value = hostPlan.value.mounted
}

let unsubscribe = null

onMounted(async () => {
  unsubscribe = store.subscribe(next => {
    snapshot.value = next
    advanceHostPlan()
  })
  snapshot.value = await store.boot()
  advanceHostPlan()
})

watch(() => props.visible, () => advanceHostPlan())

onBeforeUnmount(() => {
  if (unsubscribe) unsubscribe()
  unsubscribe = null
  for (const entry of adapterSubscriptions.values()) entry.unsubscribe()
  adapterSubscriptions.clear()
  store.flush() // 不 await：卸载路径只负责触发落盘
})

// ---- adapter 运行时：真实宿主绑定 adapter 后刷新订阅（组合 strip 投影数据源） ----
const adapterSnapshots = shallowRef({})
const adapterSubscriptions = new Map() // itemId -> unsubscribe

function refreshAdapterSubscriptions() {
  for (const itemId of [AGENT_ITEM_ID, CHAT_ITEM_ID]) { // document 的 adapter 订阅在 P3-5d 加入
    const adapter = registry.resolveAdapter(itemId)
    const existing = adapterSubscriptions.get(itemId)
    if (!adapter) {
      if (existing) { existing.unsubscribe() ; adapterSubscriptions.delete(itemId) }
      if (adapterSnapshots.value[itemId] !== undefined) {
        adapterSnapshots.value = { ...adapterSnapshots.value, [itemId]: undefined }
      }
      continue
    }
    if (existing?.adapter === adapter) continue
    if (existing) existing.unsubscribe()
    const unsubscribe = adapter.subscribe(snapshot => {
      adapterSnapshots.value = { ...adapterSnapshots.value, [itemId]: snapshot }
    })
    adapterSubscriptions.set(itemId, { adapter, unsubscribe })
    adapterSnapshots.value = { ...adapterSnapshots.value, [itemId]: adapter.getSnapshot() }
  }
}

// 真实宿主（AgentSurface 等）绑定/解绑 adapter 后经此键通知 shell
provide(ADAPTER_RUNTIME_INJECT_KEY, {
  notifyAdapterChanged() { refreshAdapterSubscriptions() },
})

const twoGroups = computed(() => snapshot.value.layout.groups.length > 1)

const primaryGroup = computed(() => snapshot.value.layout.groups[0])
const secondaryGroup = computed(() =>
  snapshot.value.layout.groups.find(group => group.id === SECONDARY_GROUP_ID)
  || { id: SECONDARY_GROUP_ID, size: 0.38, activeItemId: null, itemIds: [] },
)

function tabsFor(groupId) {
  return projectGroupTabs(snapshot.value.layout, groupId, { adapterSnapshots: adapterSnapshots.value })
}

function sizeFractionFor(groupId) {
  if (!twoGroups.value) return null
  const primarySize = dragSize.value ?? snapshot.value.layout.groups[0].size
  return groupId === PRIMARY_GROUP_ID ? primarySize : 1 - primarySize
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
  }
  dragSize.value = dragState.startSize
  event.target.setPointerCapture?.(event.pointerId)
  event.target.addEventListener('pointermove', onSplitterMove)
  event.target.addEventListener('pointerup', onSplitterUp, { once: true })
  event.target.addEventListener('pointercancel', onSplitterUp, { once: true })
  event.preventDefault()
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
  event.target.removeEventListener('pointermove', onSplitterMove)
  const finalSize = splitterSizesAfterDrag(
    dragState.startSize,
    event.clientX - dragState.startX,
    dragState.containerWidth,
  )
  dragState = null
  dragSize.value = null
  store.resize(finalSize)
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
