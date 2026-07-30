<template>
  <!--
    document:* 资源型 item 的真实宿主：每个打开的文档一个稳定实例。
    正文/草稿唯一 owner 是 document controller（经 documentWorkbenchRuntime
    投影）；本组件只把投影接到纯视图，事件回落运行时。

    文档工具栏跟随文档（边界5）：chrome（打开/模式段/保存/向右拆分/全屏）
    常驻每个文档 surface 顶部，作用于本文档自身——不再依赖"文档主页"宿主
    转发（看文档时保存/拆分按钮不可见的缺陷）。
  -->
  <div class="wb-document-surface">
    <DocumentHome
      v-if="projection?.tab"
      tab-presentation="external"
      :tabs="emptyTabs"
      :active-tab-id="''"
      :current-tab="projection.tab"
      :edit-state="projection.editState"
      :edit-mode="projection.editMode || ''"
      :split-target="splitTarget"
      :fullscreen-target="fullscreenTarget"
      @open-file="runtime.openFilesViaPicker"
      @save="void runtime.saveItem(itemId)"
      @set-mode="runtime.setEditMode(itemId, $event)"
      @split-right="onSplitRight"
      @fullscreen="onFullscreen"
    />
    <DocumentItemView
      v-if="projection?.tab"
      ref="itemViewRef"
      :tab="projection.tab"
      :edit-state="projection.editState"
      :edit-mode="projection.editMode"
      :edit-mode-raw="projection.editModeRaw"
      :reload-revision="projection.reloadRevision"
      class="wb-document-body"
      @open-external="runtime.confirmOpenExternal"
      @editor-change="runtime.updateDraft(itemId, $event)"
      @update:dirty="runtime.onViewerDirty(itemId, $event)"
      @retry="void runtime.ensureItemOpen(itemId)"
    />
  </div>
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
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import DocumentHome from '@/documents/DocumentHome.vue'
import DocumentItemView from '@/documents/DocumentItemView.vue'
import { getDocumentWorkbenchRuntime } from '@/documents/documentWorkbenchRuntime.mjs'
import { getWorkbench } from '@/workbench/workbenchInstance.mjs'
import { PRIMARY_GROUP_ID } from '@/workbench/layoutModel.mjs'
import { splitItemCommand } from '@/workbench/workbenchShellModel.mjs'

defineOptions({ name: 'WorkbenchDocumentItemSurface' })

const props = defineProps({
  itemId: { type: String, required: true },
  surfaceState: { type: Object, required: true },
})

const { store, registry } = getWorkbench()
const runtime = getDocumentWorkbenchRuntime({ store, registry })

const emptyTabs = Object.freeze([])
const itemViewRef = ref(null)
const projection = computed(() => runtime.projectionFor(props.itemId))

// 布局订阅：拆分按钮方向（右拆/移回）跟随本文档所在 group
const layoutSnapshot = shallowRef(store.getSnapshot().layout)
let unsubscribeLayout = null
onMounted(() => {
  unsubscribeLayout = store.subscribe(next => { layoutSnapshot.value = next.layout })
})

const splitTarget = computed(() => {
  const group = layoutSnapshot.value.groups.find(candidate => candidate.itemIds.includes(props.itemId))
  if (!group) return ''
  return group.id === PRIMARY_GROUP_ID ? 'right' : 'left'
})

function onSplitRight() {
  splitItemCommand({ itemId: props.itemId, store, layout: store.getSnapshot().layout })
}

// 全屏 ⇄ 返回分页（双视图路由切换，与侧栏导航同级——纯视图切换无 intent，
// 直推路由；agent/文档会话全部保活）：docs 视图下按钮变为"返回分页"
const route = useRoute()
const router = useRouter()
const inDocsView = computed(() => route.path === '/main/mdViewer')
const fullscreenTarget = computed(() => (inDocsView.value ? 'project' : 'docs'))

function onFullscreen() {
  router.push(inDocsView.value ? '/main/codeHub' : '/main/mdViewer')
}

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
  if (unsubscribeLayout) unsubscribeLayout()
  unsubscribeLayout = null
})
</script>

<style scoped>
.wb-document-surface {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.wb-document-body {
  flex: 1;
  min-width: 0;
  min-height: 0;
}
</style>
