<template>
  <!--
    唯一 ChatView 实例（chat:simple resident singleton）：hide 只摘布局
    引用，实例与进行中的 stream 保留（设计 3.1 生命周期表）。
    surfaceState 显式下发（设计 3.3）；内部会话列表保留不拆。
  -->
  <ChatView
    ref="chatViewRef"
    :surface-state="chatSurfaceState"
    class="wb-chat-surface"
  />
</template>

<script setup>
/**
 * ChatSurface — chat:simple 的真实宿主（P3-5c）。
 *
 * 与 AgentSurface 同一接线模式：挂载时经 defineExpose 的
 * createWorkbenchAdapter() 绑定 registry（singleton 按 itemId），卸载
 * 对称解绑，经 ADAPTER_RUNTIME_INJECT_KEY 通知 shell 刷新订阅。
 */
import { computed, inject, onBeforeUnmount, onMounted, ref } from 'vue'
import { ChatView } from '@mindcraft/agent'
import { getWorkbench } from '@/workbench/workbenchInstance.mjs'
import { CHAT_ITEM_ID } from '@/workbench/workbenchRegistry.mjs'
import { ADAPTER_RUNTIME_INJECT_KEY } from '@/workbench/workbenchItemHostModel.mjs'

defineOptions({ name: 'WorkbenchChatSurface' })

const props = defineProps({
  itemId: { type: String, required: true },
  surfaceState: { type: Object, required: true },
})

const { registry } = getWorkbench()
const adapterRuntime = inject(ADAPTER_RUNTIME_INJECT_KEY, null)

const chatViewRef = ref(null)
let unbindAdapter = null

const chatSurfaceState = computed(() => ({
  visible: props.surfaceState.visible,
  active: props.surfaceState.active,
  groupId: props.surfaceState.groupId || 'workbench',
}))

onMounted(() => {
  const adapter = chatViewRef.value?.createWorkbenchAdapter?.()
  if (!adapter) return
  unbindAdapter = registry.bindAdapter(CHAT_ITEM_ID, adapter)
  adapterRuntime?.notifyAdapterChanged(CHAT_ITEM_ID)
})

onBeforeUnmount(() => {
  if (unbindAdapter) unbindAdapter()
  unbindAdapter = null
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
