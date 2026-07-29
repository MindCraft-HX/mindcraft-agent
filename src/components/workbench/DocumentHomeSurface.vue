<template>
  <!--
    document:home 的真实宿主：文档域 chrome（工具栏）以 external 呈现挂进
    Workbench——内部 tab 条隐藏（单层 tab 红线：文档 tab 在组合 strip 中），
    工具栏作用于"当前上下文文档"（最近 active 的 document:* surface）。
  -->
  <div
    class="wb-document-home"
    @dragover.prevent
    @drop.prevent="onDrop"
  >
    <DocumentHome
      tab-presentation="external"
      :tabs="emptyTabs"
      :active-tab-id="''"
      :current-tab="current?.tab || null"
      :edit-state="current?.editState"
      :edit-mode="current?.editMode || ''"
      @open-file="runtime.openFilesViaPicker"
      @save="onSave"
      @set-mode="onSetMode"
    />
    <el-empty
      v-if="!current"
      :description="$t('workbench.docsHome')"
      class="wb-document-home-empty"
    />
  </div>
</template>

<script setup>
/**
 * DocumentHomeSurface — document:home 的真实宿主（P3-5d）。
 *
 * resident singleton：hide 只摘布局引用，实例驻留 parking anchor（设计 3.1）。
 * 不持有文档状态：全部经 documentWorkbenchRuntime 投影/回落。
 */
import { computed } from 'vue'
import DocumentHome from '@/documents/DocumentHome.vue'
import { getDocumentWorkbenchRuntime } from '@/documents/documentWorkbenchRuntime.mjs'
import { getWorkbench } from '@/workbench/workbenchInstance.mjs'

defineOptions({ name: 'WorkbenchDocumentHomeSurface' })

const props = defineProps({
  itemId: { type: String, required: true },
  surfaceState: { type: Object, required: true },
})

const { store, registry } = getWorkbench()
const runtime = getDocumentWorkbenchRuntime({ store, registry })

const emptyTabs = Object.freeze([])
const current = computed(() => runtime.homeProjection())

function onSave() {
  const itemId = runtime.lastActiveDocumentItemId.value
  if (itemId) void runtime.saveItem(itemId)
}

function onSetMode(mode) {
  const itemId = runtime.lastActiveDocumentItemId.value
  if (itemId) runtime.setEditMode(itemId, mode)
}

async function onDrop(event) {
  const files = [...(event.dataTransfer?.files || [])]
  for (const file of files) {
    const filePath = window.electronAPI?.getPathForFile?.(file)
    if (filePath) await runtime.openFilePayload({ name: file.name, filePath })
  }
}
</script>

<style scoped>
.wb-document-home {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.wb-document-home-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}
</style>
