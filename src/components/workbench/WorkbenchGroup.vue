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
      :layout-mode="layoutMode"
      :layout-mode-options="layoutModeOptions"
      :layout-mode-switch-label="layoutModeSwitchLabel"
      :dragged-tab="draggedTab"
      :registered-agents="registeredAgents"
      @activate="tab => emit('activate', group.id, tab)"
      @close="tab => emit('close-item', tab)"
      @reorder="(tab, targetTab) => emit('reorder', tab, targetTab)"
      @move-tab="tab => emit('move-tab', tab, group.id)"
      @tab-drag-start="tab => emit('tab-drag-start', tab, group.id)"
      @tab-drag-end="() => emit('tab-drag-end')"
      @select-layout-mode="mode => emit('select-layout-mode', mode)"
      @close-idle-projects="payload => emit('close-idle-projects', payload)"
      @open-project-in-agent="payload => emit('open-project-in-agent', payload)"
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
  // 三态布局模式分段控件（左侧全屏 / 分栏 / 右侧全屏）：仅最右可见
  // group 的 strip 渲染（空串隐藏）。layoutModeOptions 由 shell 翻译后下发。
  layoutMode: { type: String, default: '' },
  layoutModeOptions: { type: Array, default: () => [] },
  layoutModeSwitchLabel: { type: String, default: '' },
  // 双 group 时 primary 的比例（拖动中为本地预览值）；单 group 为 null
  sizeFraction: { type: Number, default: null },
  // 跨组拖拽：仅当拖源在另一 group 时 shell 传入该 tab，本 strip 成为移动目标
  draggedTab: { type: Object, default: null },
  // 已注册智能体轻量清单（shell 从 agent adapter 取得）→ 项目页签右键
  // 「用其他智能体打开此目录」的快捷按钮
  registeredAgents: { type: Array, default: () => [] },
})
const emit = defineEmits([
  'activate',
  'close-item',
  'reorder',
  'move-tab',
  'tab-drag-start',
  'tab-drag-end',
  'select-layout-mode',
  // 项目页签右键菜单命令：group 不执行，原样上抛 shell 委托 agent adapter
  'close-idle-projects',
  'open-project-in-agent',
])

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
