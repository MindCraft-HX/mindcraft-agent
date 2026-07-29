<template>
  <section
    class="wb-group"
    :class="{ 'is-active-group': isActiveGroup }"
    :style="groupStyle"
  >
    <WorkbenchTabs
      :tabs="tabs"
      @activate="itemId => emit('activate', group.id, itemId)"
      @close="itemId => emit('close-item', itemId)"
    />
    <!-- 骨架占位：真实 item host（CodeHub / DocumentItemView / ChatView）在后续边界接线 -->
    <div class="wb-group-content">
      <div class="wb-placeholder">
        <div class="wb-placeholder-id">{{ group.activeItemId || '—' }}</div>
        <div class="wb-placeholder-hint">{{ $t('workbench.skeletonHint') }}</div>
      </div>
    </div>
  </section>
</template>

<script setup>
/**
 * WorkbenchGroup — 单个 editor group 的骨架：tab strip + 内容锚点。
 * 不持有布局状态；group descriptor 与 tab 视图模型由 WorkbenchShell 传入。
 */
import { computed } from 'vue'
import WorkbenchTabs from './WorkbenchTabs.vue'

defineOptions({ name: 'WorkbenchGroup' })

const props = defineProps({
  group: { type: Object, required: true },
  tabs: { type: Array, required: true },
  isActiveGroup: { type: Boolean, default: false },
  // 双 group 时 primary 的比例（拖动中为本地预览值）；单 group 为 null
  sizeFraction: { type: Number, default: null },
})
const emit = defineEmits(['activate', 'close-item'])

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
  background: var(--doc-bg, #ffffff);
}

.wb-group.is-active-group .wb-group-content {
  box-shadow: inset 0 0 0 1px var(--doc-accent, #2563eb);
}

.wb-group-content {
  flex: 1 1 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
}

.wb-placeholder {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--doc-muted, #64748b);
}

.wb-placeholder-id {
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 12px;
}

.wb-placeholder-hint {
  font-size: 12px;
  opacity: 0.7;
}
</style>
