<template>
  <div class="wb-item-placeholder">
    <div class="wb-placeholder-id">{{ itemId }}</div>
    <div class="wb-placeholder-meta">
      type={{ itemType }} · visible={{ surfaceState.visible }} · active={{ surfaceState.active }}
    </div>
    <div class="wb-placeholder-hint">{{ $t('workbench.skeletonHint') }}</div>
  </div>
</template>

<script setup>
/**
 * WorkbenchItemPlaceholder — P3-5a 骨架阶段的 item 内容占位。
 * 真实宿主（P3-5b~d）逐个替换 WorkbenchItemHost 的 CONTENT_COMPONENTS 后删除。
 */
import { computed } from 'vue'
import { typeForItem } from '@/workbench/workbenchRegistry.mjs'

defineOptions({ name: 'WorkbenchItemPlaceholder' })

const props = defineProps({
  itemId: { type: String, required: true },
  surfaceState: { type: Object, required: true },
})

const itemType = computed(() => typeForItem(props.itemId) || 'unknown')
</script>

<style scoped>
.wb-item-placeholder {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--cc-text-dim, #64748b);
}

.wb-placeholder-id {
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 12px;
}

.wb-placeholder-meta {
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 11px;
  opacity: 0.8;
}

.wb-placeholder-hint {
  font-size: 12px;
  opacity: 0.7;
}
</style>
