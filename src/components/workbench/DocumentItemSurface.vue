<template>
  <!--
    document:* 资源型 item 的真实宿主：每个打开的文档一个稳定实例。
    正文/草稿唯一 owner 是 document controller（经 documentWorkbenchRuntime
    投影）；本组件只把投影接到纯视图 DocumentItemView，事件回落运行时。
  -->
  <DocumentItemView
    v-if="projection?.tab"
    ref="itemViewRef"
    :tab="projection.tab"
    :edit-state="projection.editState"
    :edit-mode="projection.editMode"
    :edit-mode-raw="projection.editModeRaw"
    :reload-revision="projection.reloadRevision"
    class="wb-document-surface"
    @open-external="runtime.confirmOpenExternal"
    @editor-change="runtime.updateDraft(itemId, $event)"
    @update:dirty="runtime.onViewerDirty(itemId, $event)"
    @retry="void runtime.ensureItemOpen(itemId)"
  />
</template>

<script setup>
/**
 * DocumentItemSurface — document:* 的真实宿主（P3-5d）。
 *
 * 生命周期由 WorkbenchItemHost 保证（懒挂载/close 销毁）；挂载时经
 * runtime.ensureItemOpen 幂等打开（布局恢复场景 controller 尚未打开）。
 * Ctrl+S 仅在本 surface active 时生效（设计 3.3：hidden surface 不得抢
 * 快捷键）；surface active 时登记为 document:home 工具栏的上下文文档。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import DocumentItemView from '@/documents/DocumentItemView.vue'
import { getDocumentWorkbenchRuntime } from '@/documents/documentWorkbenchRuntime.mjs'
import { getWorkbench } from '@/workbench/workbenchInstance.mjs'

defineOptions({ name: 'WorkbenchDocumentItemSurface' })

const props = defineProps({
  itemId: { type: String, required: true },
  surfaceState: { type: Object, required: true },
})

const { store, registry } = getWorkbench()
const runtime = getDocumentWorkbenchRuntime({ store, registry })

const itemViewRef = ref(null)
const projection = computed(() => runtime.projectionFor(props.itemId))

function onDocumentKeydown(event) {
  if (!props.surfaceState.active) return
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key === 's') {
    event.preventDefault()
    event.stopPropagation()
    void runtime.saveItem(props.itemId)
  }
}

onMounted(() => {
  void runtime.ensureItemOpen(props.itemId)
  document.addEventListener('keydown', onDocumentKeydown)
})

watch(
  () => props.surfaceState.active,
  active => { if (active) runtime.noteSurfaceActive(props.itemId) },
  { immediate: true },
)

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onDocumentKeydown)
})
</script>

<style scoped>
.wb-document-surface {
  flex: 1;
  min-width: 0;
  min-height: 0;
}
</style>
