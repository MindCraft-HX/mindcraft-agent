<template>
  <section
    class="wb-group"
    :class="{ 'is-active-group': isActiveGroup }"
    :style="groupStyle"
  >
    <WorkbenchTabs
      :tabs="tabs"
      :is-active-group="isActiveGroup"
      :reserve-window-controls="reserveWindowControls"
      :paged-toggle="pagedToggle"
      :split-mode="splitMode"
      :split-mode-options="splitModeOptions"
      :split-mode-switch-label="splitModeSwitchLabel"
      :can-split="canSplit"
      :dragged-tab="draggedTab"
      @activate="tab => emit('activate', group.id, tab)"
      @close="tab => emit('close-item', tab)"
      @reorder="(tab, targetTab) => emit('reorder', tab, targetTab)"
      @move-tab="tab => emit('move-tab', tab, group.id)"
      @tab-drag-start="tab => emit('tab-drag-start', tab, group.id)"
      @tab-drag-end="() => emit('tab-drag-end')"
      @toggle-paged="() => emit('toggle-paged')"
      @select-split-mode="mode => emit('select-split-mode', mode)"
    />
    <!--
      group content anchor 常驻（设计 3.1）：即使 group 暂时不在布局中
      （merge 后）anchor 也只 v-show 隐藏不销毁，Teleport target 永不失效。
      内容由 WorkbenchItemHost 经 Teleport 投放。
    -->
    <div class="wb-group-content">
      <div class="wb-group-anchor" :id="anchorId"></div>
    </div>
  </section>
</template>

<script setup>
/**
 * WorkbenchGroup — 单个 editor group：tab strip + 稳定 content anchor。
 * 不持有布局状态；group descriptor 与 tab 视图模型由 WorkbenchShell 传入。
 */
import { computed } from 'vue'
import WorkbenchTabs from './WorkbenchTabs.vue'
import { anchorIdForGroup } from '@/workbench/workbenchItemHostModel.mjs'

defineOptions({ name: 'WorkbenchGroup' })

const props = defineProps({
  group: { type: Object, required: true },
  tabs: { type: Array, required: true },
  isActiveGroup: { type: Boolean, default: false },
  // 窗口控制按钮预留位：仅最右可见 group 的 strip 渲染（shell 判定，边界9）
  reserveWindowControls: { type: Boolean, default: true },
  // 分页按钮 i18n key（边界11）：仅主栏 strip 非空（shell 判定下发）
  pagedToggle: { type: String, default: '' },
  // 分屏模式分段控件（单屏 / 标准分屏 / 专注分栏）：仅激活/整窗 group 的
  // strip 渲染（空串隐藏）。splitModeOptions 由 shell 翻译后下发。
  splitMode: { type: String, default: '' },
  splitModeOptions: { type: Array, default: () => [] },
  splitModeSwitchLabel: { type: String, default: '' },
  canSplit: { type: Boolean, default: false },
  // 双 group 时 primary 的比例（拖动中为本地预览值）；单 group 为 null
  sizeFraction: { type: Number, default: null },
  // 跨组拖拽：仅当拖源在另一 group 时 shell 传入该 tab，本 strip 成为移动目标
  draggedTab: { type: Object, default: null },
})
const emit = defineEmits(['activate', 'close-item', 'reorder', 'move-tab', 'tab-drag-start', 'tab-drag-end', 'toggle-paged', 'select-split-mode'])

const anchorId = computed(() => anchorIdForGroup(props.group.id))

const groupStyle = computed(() => {
  if (props.sizeFraction == null) return { flex: '1 1 0' }
  return { flex: `0 0 ${(props.sizeFraction * 100).toFixed(2)}%` }
})
</script>

<style scoped>
.wb-group {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  background: var(--cc-bg, #ffffff);
}

/* 焦点表达（边界8，VSCode 口径）：pane 不描边——active group 只经 strip
   上 active tab 的高亮底线表达（非 active 组的 active tab 底线灰化，
   见 WorkbenchTabs），内容区保持干净 */
.wb-group-content {
  flex: 1 1 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
}

.wb-group-anchor {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
</style>
