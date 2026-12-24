<template>
  <!--
    唯一 ChatView 实例（chat:simple resident singleton）：hide 只摘布局
    引用，实例与进行中的 stream 保留（设计 3.1 生命周期表）。
    surfaceState 显式下发（设计 3.3）；内部会话列表保留不拆。
  -->
  <ChatView
    ref="chatViewRef"
    :surface-state="chatSurfaceState"
    :split-target="splitTarget"
    class="wb-chat-surface"
    @split-right="onSplitRight"
  />
</template>

<script setup>
/**
 * ChatSurface — chat:simple 的真实宿主（P3-5c）。
 *
 * 与 AgentSurface 同一接线模式：挂载时经 defineExpose 的
 * createWorkbenchAdapter() 绑定 registry（singleton 按 itemId），卸载
 * 对称解绑，经 ADAPTER_RUNTIME_INJECT_KEY 通知 shell 刷新订阅。
 *
 * 全屏/分页按钮（对齐 DocumentHomeSurface / BrowserPreviewChrome）：
 * 对话属于右侧内容模块（恒在 secondary），点击走 splitItemCommand 在
 * split（分栏）↔ content（右侧全屏）之间切换。
 */
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { ChatView } from '@mindcraft/agent'
import { getWorkbench } from '@/workbench/workbenchInstance.mjs'
import { CHAT_ITEM_ID } from '@/workbench/workbenchRegistry.mjs'
import { ADAPTER_RUNTIME_INJECT_KEY, WORKBENCH_UI_INJECT_KEY } from '@/workbench/workbenchItemHostModel.mjs'
import { LAYOUT_MODES, SECONDARY_GROUP_ID } from '@/workbench/layoutModel.mjs'
import { splitItemCommand } from '@/workbench/workbenchShellModel.mjs'

defineOptions({ name: 'WorkbenchChatSurface' })

const props = defineProps({
  itemId: { type: String, required: true },
  surfaceState: { type: Object, required: true },
})

const { store, registry } = getWorkbench()
const adapterRuntime = inject(ADAPTER_RUNTIME_INJECT_KEY, null)
const workbenchUi = inject(WORKBENCH_UI_INJECT_KEY, null)

const chatViewRef = ref(null)
let unbindAdapter = null

const chatSurfaceState = computed(() => ({
  visible: props.surfaceState.visible,
  active: props.surfaceState.active,
  groupId: props.surfaceState.groupId || 'workbench',
  focusSplit: Boolean(workbenchUi?.value?.focusSplit),
}))

// 布局订阅：拆分按钮的方向（全屏/分页）跟随模块所在 group 与最大化态
const storeSnapshot = shallowRef(store.getSnapshot())
let unsubscribeLayout = null

const splitTarget = computed(() => {
  const layout = storeSnapshot.value.layout
  const group = layout.groups.find(candidate => candidate.itemIds.includes(CHAT_ITEM_ID))
  if (!group || group.id !== SECONDARY_GROUP_ID) return ''
  // 内容全屏 → 按钮 = 分页（回到分栏）；分栏 → 按钮 = 全屏模式（进入内容全屏）
  return layout.ui?.layoutMode === LAYOUT_MODES.CONTENT ? 'right' : 'left'
})

function onSplitRight() {
  // 模块级拆分/全屏（与文档/浏览器模块内页按钮同一命令）
  splitItemCommand({ itemId: CHAT_ITEM_ID, store, layout: store.getSnapshot().layout })
}

onMounted(() => {
  unsubscribeLayout = store.subscribe(next => { storeSnapshot.value = next })
  const adapter = chatViewRef.value?.createWorkbenchAdapter?.()
  if (!adapter) return
  unbindAdapter = registry.bindAdapter(CHAT_ITEM_ID, adapter)
  adapterRuntime?.notifyAdapterChanged(CHAT_ITEM_ID)
})

onBeforeUnmount(() => {
  if (unbindAdapter) unbindAdapter()
  unbindAdapter = null
  if (unsubscribeLayout) unsubscribeLayout()
  unsubscribeLayout = null
  adapterRuntime?.notifyAdapterChanged(CHAT_ITEM_ID)
})
</script>

<style scoped>
.wb-chat-surface {
  flex: 1;
  min-width: 0;
  min-height: 0;
}
</style>
