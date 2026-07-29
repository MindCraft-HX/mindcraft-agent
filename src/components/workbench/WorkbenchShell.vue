<template>
  <div v-show="visible" ref="shellRef" class="wb-shell" :class="`status-${snapshot.status}`">
    <template v-for="(group, index) in snapshot.layout.groups" :key="group.id">
      <div
        v-if="index > 0"
        class="wb-splitter"
        role="separator"
        aria-orientation="vertical"
        @pointerdown="onSplitterDown"
      ></div>
      <WorkbenchGroup
        :group="group"
        :tabs="tabsFor(group.id)"
        :is-active-group="snapshot.layout.activeGroupId === group.id"
        :size-fraction="sizeFractionFor(group.id, index)"
        @activate="onActivate"
        @close-item="onCloseItem"
      />
    </template>
  </div>
</template>

<script setup>
/**
 * WorkbenchShell — Workbench 的正式 UI 外壳骨架（设计 docs/workbench-split-and-terminal.md
 * 3.2 / 7.1）。flag 门控挂载（见 Main.vue）；本组件自身不做 flag 判断。
 *
 * 骨架阶段职责：
 * - 挂载时 boot store、订阅 snapshot，渲染 group + tab strip（占位内容区）。
 * - 关闭命令经 requestItemClose 按 closeKind 分发（hide/dirty/none）。
 * - splitter 拖动：pointer capture + 本地 dragSize 预览，pointerup 提交 store.resize。
 *
 * 真实 item host（CodeHub / DocumentItemView / ChatView）与 adapter 快照在 P3-5 接线；
 * 逻辑全部下沉 workbenchShellModel 纯函数，组件保持薄模板。
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import WorkbenchGroup from './WorkbenchGroup.vue'
import { getWorkbench } from '@/workbench/workbenchInstance.mjs'
import { PRIMARY_GROUP_ID } from '@/workbench/layoutModel.mjs'
import {
  projectGroupTabs,
  requestItemClose,
  splitterSizesAfterDrag,
} from '@/workbench/workbenchShellModel.mjs'

defineOptions({ name: 'WorkbenchShell' })

defineProps({
  // 父级（Main.vue）只在 workbench 路由三元组上显示；切走时下层 router-view 接管
  visible: { type: Boolean, default: true },
})

const { store, registry } = getWorkbench()

const shellRef = ref(null)
const snapshot = shallowRef(store.getSnapshot())
const dragSize = ref(null) // 拖动中的 primary 比例预览；null = 未拖动
let unsubscribe = null

onMounted(async () => {
  unsubscribe = store.subscribe(next => { snapshot.value = next })
  snapshot.value = await store.boot()
})

onBeforeUnmount(() => {
  if (unsubscribe) unsubscribe()
  unsubscribe = null
  store.flush() // 不 await：卸载路径只负责触发落盘
})

const adapterSnapshots = computed(() => ({})) // P3-5 接线 adapter 快照
const twoGroups = computed(() => snapshot.value.layout.groups.length > 1)

function tabsFor(groupId) {
  return projectGroupTabs(snapshot.value.layout, groupId, { adapterSnapshots: adapterSnapshots.value })
}

function sizeFractionFor(groupId, index) {
  if (!twoGroups.value) return null
  const primarySize = dragSize.value ?? snapshot.value.layout.groups[0].size
  return groupId === PRIMARY_GROUP_ID ? primarySize : 1 - primarySize
}

function onActivate(groupId, itemId) {
  // 激活 = 重新 open 同 itemId（幂等）：layoutModel 会把 active 指到它
  store.open(itemId, snapshot.value.layout.items[itemId], { target: 'active' })
}

async function onCloseItem(itemId) {
  await requestItemClose({ itemId, registry, store, reason: 'tab-close' })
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
</style>
