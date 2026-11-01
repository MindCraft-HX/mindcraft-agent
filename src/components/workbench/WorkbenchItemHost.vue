<template>
  <!--
    稳定实例 + Teleport anchor（设计 3.1）：每个已挂载 item 一个 host，
    key=itemId 永不变化；跨栏移动只切 :to target，组件不重建。
    visible=false 时 v-show 隐藏（不销毁，后台 stream/草稿不受影响）。
    defer 必须保留：anchor 由 WorkbenchGroup 渲染在同一子树内，初次挂载时
    wb-shell 根元素尚未插入 document，同步解析 target 必失败（Vue 3.5+
    deferred teleport 在整个子树挂载完成后再解析）。
  -->
  <Teleport defer :to="`#${state.anchorId}`">
    <div
      class="wb-item-host"
      :data-item-id="itemId"
      :data-item-type="itemType"
      v-show="state.visible"
    >
      <component :is="contentComponent" :item-id="itemId" :surface-state="state" />
    </div>
  </Teleport>
</template>

<script setup>
/**
 * WorkbenchItemHost — 单个 item 的稳定宿主。
 *
 * 内容组件按类型映射 CONTENT_COMPONENTS：agent/chat/document-home 全部
 * 为真实宿主（模块级分页，边界6a）；未知类型回落 WorkbenchItemPlaceholder。
 *
 * surfaceState 经 props 传给内容组件，同时 provide 给深层后代
 * （SURFACE_STATE_INJECT_KEY），供快捷键/焦点治理使用（设计 3.3）。
 */
import { computed, provide, toRef } from 'vue'
import AgentSurface from './AgentSurface.vue'
import ChatSurface from './ChatSurface.vue'
import DocumentHomeSurface from './DocumentHomeSurface.vue'
import BrowserPreviewChrome from '@/workbench/preview/BrowserPreviewChrome.vue'
import WebappWorkspaceSurface from '@/workbench/webapp/WebappWorkspaceSurface.vue'
import WorkbenchItemPlaceholder from './WorkbenchItemPlaceholder.vue'
import { typeForItem } from '@/workbench/workbenchRegistry.mjs'
import { SURFACE_STATE_INJECT_KEY } from '@/workbench/workbenchItemHostModel.mjs'

defineOptions({ name: 'WorkbenchItemHost' })

const props = defineProps({
  itemId: { type: String, required: true },
  // resolveItemHostPlan 产出的 {itemId, groupId, anchorId, visible, active}
  state: { type: Object, required: true },
})

const itemType = computed(() => typeForItem(props.itemId) || 'unknown')

// 按类型的内容组件映射（模块级分页，边界6a）：document:home = 完整 mdViewer
// 模块嵌入；webapp = 受管应用单主舞台（多实例，交接 §4）；文件级
// document:* item 体系已删除，残留的未知类型回落占位
const CONTENT_COMPONENTS = {
  agent: AgentSurface,
  chat: ChatSurface,
  'document-home': DocumentHomeSurface,
  'web-preview': BrowserPreviewChrome,
  webapp: WebappWorkspaceSurface,
}
const contentComponent = computed(() => CONTENT_COMPONENTS[itemType.value] || WorkbenchItemPlaceholder)

provide(SURFACE_STATE_INJECT_KEY, toRef(props, 'state'))
</script>

<style scoped>
.wb-item-host {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
</style>
