<template>
  <!--
    唯一 CodeHub 实例（红线：永不挂第二个）。external 模式隐藏其内部
    tab strip——项目 tab 由 WorkbenchTabs 经 adapter 快照投影到组合
    strip（单层 tab，设计 3.2）。surfaceState 显式下发（设计 3.3）。
    T4：输入 dock chrome 经 defer Teleport 落入 provider 输入区的 dock
    anchor（anchorId === DOM id，adapter 快照投影）；anchor 切换
    （Claude/CodeX 面板切换）时 chrome 随 target 移动不重建。
  -->
  <CodeHub
    ref="codeHubRef"
    tab-presentation="external"
    :surface-state="codeHubSurfaceState"
    class="wb-agent-surface"
    @update-agent-sidebar-mode="onAgentSidebarModeChange"
  />
  <Teleport v-if="dockAnchorTarget && boundAdapter" defer :to="dockAnchorTarget">
    <TerminalDockChrome :adapter="boundAdapter" :surface-state="codeHubSurfaceState" />
  </Teleport>
</template>

<script setup>
/**
 * AgentSurface — agent:codehub 的真实宿主（P3-5b）。
 *
 * 挂载后经 defineExpose 的 createWorkbenchAdapter() 创建 adapter 并绑定到
 * workbench registry（singleton 按 itemId）；卸载时对称解绑 + dispose。
 * 绑定/解绑经注入的 ADAPTER_RUNTIME_INJECT_KEY 通知 shell 刷新 adapter
 * 订阅（组合 strip 投影的数据源）。
 */
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { CodeHub } from '@mindcraft/agent'
import { getWorkbench } from '@/workbench/workbenchInstance.mjs'
import { AGENT_ITEM_ID } from '@/workbench/workbenchRegistry.mjs'
import { ADAPTER_RUNTIME_INJECT_KEY, WORKBENCH_UI_INJECT_KEY } from '@/workbench/workbenchItemHostModel.mjs'
import TerminalDockChrome from '@/workbench/terminal/TerminalDockChrome.vue'

defineOptions({ name: 'WorkbenchAgentSurface' })

const props = defineProps({
  itemId: { type: String, required: true },
  surfaceState: { type: Object, required: true },
})

const { store, registry } = getWorkbench()
const adapterRuntime = inject(ADAPTER_RUNTIME_INJECT_KEY, null)
const workbenchUi = inject(WORKBENCH_UI_INJECT_KEY, null)

const codeHubRef = ref(null)
const boundAdapter = shallowRef(null)
const adapterSnapshot = shallowRef(null)
let unbindAdapter = null
let unsubscribeAdapter = null

// CodeHub 的 surfaceState prop 语义：{visible, active, groupId}（缺省 route 组）
// 附加专注分栏/会话侧栏 UI 提示（host 工作区状态，provider 不持有/不持久化）。
const codeHubSurfaceState = computed(() => ({
  visible: props.surfaceState.visible,
  active: props.surfaceState.active,
  groupId: props.surfaceState.groupId || 'workbench',
  focusSplit: Boolean(workbenchUi?.value?.focusSplit),
  sidebarMode: workbenchUi?.value?.agentSidebar || 'auto',
  singlePane: Boolean(workbenchUi?.value?.singlePane),
}))

// 会话侧栏手动展开/收起 → 持久化到工作区 layout.ui（host store 唯一 owner）
function onAgentSidebarModeChange(mode) {
  if (typeof store.setAgentSidebarMode === 'function') store.setAgentSidebarMode(mode)
}

// dock anchor 是 provider 输入区的 DOM 元素 id（packages/agent 契约：
// anchorId === DOM id），host 只消费不构造
const dockAnchorTarget = computed(() => {
  const anchorId = adapterSnapshot.value?.inputDock?.activeAnchorId
  return anchorId ? `#${anchorId}` : null
})

onMounted(() => {
  const adapter = codeHubRef.value?.createWorkbenchAdapter?.()
  if (!adapter) return
  boundAdapter.value = adapter
  adapterSnapshot.value = adapter.getSnapshot?.() || null
  unsubscribeAdapter = adapter.subscribe?.(snapshot => {
    adapterSnapshot.value = snapshot
  }) || null
  unbindAdapter = registry.bindAdapter(AGENT_ITEM_ID, adapter)
  adapterRuntime?.notifyAdapterChanged(AGENT_ITEM_ID)
})

onBeforeUnmount(() => {
  if (unbindAdapter) unbindAdapter()
  unbindAdapter = null
  unsubscribeAdapter?.()
  unsubscribeAdapter = null
  boundAdapter.value = null
  adapterRuntime?.notifyAdapterChanged(AGENT_ITEM_ID)
})
</script>

<style scoped>
.wb-agent-surface {
  flex: 1;
  min-width: 0;
  min-height: 0;
}
</style>
