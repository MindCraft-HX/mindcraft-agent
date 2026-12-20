<template>
  <!--
    document:home 的真实宿主（模块级分页，边界6a）：完整 legacy mdViewer
    整页嵌入——内部文件 tab 条/工具栏/dirty guard/外部变更监听/退出保护
    全部由 mdViewer 自持有（模块是原完整模块的嵌入，strip 只有模块 tab）。
    拆分按钮作用于模块自身（document:home 在 primary/secondary 间移动）。
  -->
  <MdViewer
    ref="mdViewerRef"
    class="wb-document-module"
    :surface-state="moduleSurfaceState"
    :split-target="splitTarget"
    @split-right="onSplitRight"
  />
</template>

<script setup>
/**
 * DocumentHomeSurface — document:home 模块宿主（边界6a）。
 *
 * 与 AgentSurface/ChatSurface 同一接线模式：挂载时经 defineExpose 的
 * createWorkbenchAdapter() 绑定 registry（singleton 按 itemId），卸载
 * 对称解绑，经 ADAPTER_RUNTIME_INJECT_KEY 通知 shell 刷新订阅。
 *
 * resident singleton：hide 只摘布局引用，实例驻留 parking anchor（设计 3.1）
 * ——模块内打开的文件与草稿随实例保留。
 */
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import MdViewer from '@/components/mdViewer/index.vue'
import { getWorkbench } from '@/workbench/workbenchInstance.mjs'
import { DOCUMENT_HOME_ITEM_ID } from '@/workbench/workbenchRegistry.mjs'
import { ADAPTER_RUNTIME_INJECT_KEY } from '@/workbench/workbenchItemHostModel.mjs'
import { LAYOUT_MODES, SECONDARY_GROUP_ID } from '@/workbench/layoutModel.mjs'
import { splitItemCommand } from '@/workbench/workbenchShellModel.mjs'
defineOptions({ name: 'WorkbenchDocumentHomeSurface' })

const props = defineProps({
  itemId: { type: String, required: true },
  surfaceState: { type: Object, required: true },
})

const { store, registry } = getWorkbench()
const adapterRuntime = inject(ADAPTER_RUNTIME_INJECT_KEY, null)

const mdViewerRef = ref(null)
let unbindAdapter = null

// 显式激活协议（设计 3.3）：模块内快捷键（Ctrl+Tab 等）仅 active 时生效
const moduleSurfaceState = computed(() => ({
  visible: props.surfaceState.visible,
  active: props.surfaceState.active,
  groupId: props.surfaceState.groupId || 'workbench',
}))

// 布局订阅：拆分按钮的方向（全屏/分页）跟随模块所在 group 与最大化态
const storeSnapshot = shallowRef(store.getSnapshot())
let unsubscribeLayout = null

const splitTarget = computed(() => {
  const layout = storeSnapshot.value.layout
  const group = layout.groups.find(candidate => candidate.itemIds.includes(DOCUMENT_HOME_ITEM_ID))
  if (!group || group.id !== SECONDARY_GROUP_ID) return ''
  // 内容全屏 → 按钮 = 分页（回到分栏）；分栏 → 按钮 = 全屏模式（进入内容全屏）
  return layout.ui?.layoutMode === LAYOUT_MODES.CONTENT ? 'right' : 'left'
})

function onSplitRight() {
  // 模块级拆分/全屏（边界6 决策③：只有模块粒度，无文件级并排）
  splitItemCommand({ itemId: DOCUMENT_HOME_ITEM_ID, store, layout: store.getSnapshot().layout })
}

onMounted(() => {
  unsubscribeLayout = store.subscribe(next => { storeSnapshot.value = next })
  const adapter = mdViewerRef.value?.createWorkbenchAdapter?.()
  if (adapter) {
    unbindAdapter = registry.bindAdapter(DOCUMENT_HOME_ITEM_ID, adapter)
    adapterRuntime?.notifyAdapterChanged(DOCUMENT_HOME_ITEM_ID)
  }
})

onBeforeUnmount(() => {
  if (unbindAdapter) unbindAdapter()
  unbindAdapter = null
  if (unsubscribeLayout) unsubscribeLayout()
  unsubscribeLayout = null
  adapterRuntime?.notifyAdapterChanged(DOCUMENT_HOME_ITEM_ID)
})
</script>

<style scoped>
.wb-document-module {
  flex: 1;
  min-width: 0;
  min-height: 0;
}
</style>
