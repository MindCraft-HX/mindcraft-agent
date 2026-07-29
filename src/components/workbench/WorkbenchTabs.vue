<template>
  <div class="wb-tabs" role="tablist">
    <div
      v-for="tab in tabs"
      :key="tab.itemId"
      class="wb-tab"
      :class="{ active: tab.active }"
      role="tab"
      :aria-selected="tab.active ? 'true' : 'false'"
      :title="tab.itemId"
      tabindex="0"
      @click="emit('activate', tab.itemId)"
      @keydown.enter="emit('activate', tab.itemId)"
    >
      <span class="wb-tab-title">{{ displayTitle(tab) }}</span>
      <button
        v-if="tab.closable"
        class="wb-tab-close"
        type="button"
        :aria-label="$t('workbench.closeTab')"
        tabindex="-1"
        @click.stop="emit('close', tab.itemId)"
      >×</button>
    </div>
  </div>
</template>

<script setup>
/**
 * WorkbenchTabs — 组合 tab strip 的骨架（设计 3.2）。
 * 只渲染 projectGroupTabs 的轻量视图模型；singleton 标题走 i18n，
 * document 标题由纯逻辑层给 basename。命令（激活/关闭）全部 emit 上抛。
 */
import { i18n } from '@/i18n'
import {
  AGENT_ITEM_ID,
  CHAT_ITEM_ID,
  DOCUMENT_HOME_ITEM_ID,
} from '@/workbench/workbenchRegistry.mjs'

defineOptions({ name: 'WorkbenchTabs' })

defineProps({
  tabs: { type: Array, required: true },
})
const emit = defineEmits(['activate', 'close'])

function displayTitle(tab) {
  if (tab.title) return tab.title
  if (tab.itemId === AGENT_ITEM_ID) return i18n.global.t('workbench.agentPlaceholder')
  if (tab.itemId === CHAT_ITEM_ID) return i18n.global.t('workbench.chatPlaceholder')
  if (tab.itemId === DOCUMENT_HOME_ITEM_ID) return i18n.global.t('workbench.docsHome')
  return tab.itemId
}
</script>

<style scoped>
.wb-tabs {
  display: flex;
  align-items: center;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  flex-shrink: 0;
  height: 36px;
  background: var(--cc-bg-secondary, rgba(255, 255, 255, 0.88));
  border-bottom: 1px solid var(--doc-line, #d4deea);
  user-select: none;
}

.wb-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 100%;
  padding: 0 8px 0 12px;
  border-right: 1px solid var(--doc-line, #d4deea);
  color: var(--doc-muted, #64748b);
  cursor: pointer;
  white-space: nowrap;
  min-width: 96px;
  max-width: 200px;
  flex: 0 0 auto;
  box-sizing: border-box;
}

.wb-tab:hover {
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.04));
  color: var(--doc-text, #334155);
}

.wb-tab.active {
  background: var(--doc-bg, #ffffff);
  color: var(--doc-accent, #2563eb);
  font-weight: 600;
  border-bottom: 2px solid var(--doc-accent, #2563eb);
}

.wb-tab-title {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}

.wb-tab-close {
  width: 18px;
  height: 18px;
  border-radius: 3px;
  border: none;
  background: transparent;
  color: var(--doc-muted, #64748b);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  font-size: 14px;
  line-height: 1;
}

.wb-tab-close:hover {
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.08));
  color: var(--doc-accent, #2563eb);
}
</style>
