<template>
  <div class="wb-tabs" role="tablist">
    <template v-for="tab in tabs" :key="tab.key">
      <!-- cluster 尾部的 "+"：打开现有 Agent picker（命令委托 adapter） -->
      <button
        v-if="tab.kind === 'agent-add'"
        class="wb-tab-add"
        type="button"
        :title="$t('codehub.newTab')"
        :aria-label="$t('codehub.newTab')"
        tabindex="-1"
        @click.stop="emit('activate', tab)"
      >
        <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 2a.5.5 0 01.5.5v5h5a.5.5 0 010 1h-5v5a.5.5 0 01-1 0v-5h-5a.5.5 0 010-1h5v-5A.5.5 0 018 2z"/></svg>
      </button>
      <div
        v-else
        class="wb-tab"
        :class="{
          active: tab.active,
          'is-agent-project': tab.kind === 'agent-project',
          'task-done': tab.notification && !tab.active,
        }"
        role="tab"
        :aria-selected="tab.active ? 'true' : 'false'"
        :title="tab.itemId"
        tabindex="0"
        @click="emit('activate', tab)"
        @keydown.enter="emit('activate', tab)"
      >
        <span
          v-if="tab.iconClass"
          class="wb-tab-agent-icon"
          :class="tab.iconClass"
          :style="tab.iconStyle || undefined"
          aria-hidden="true"
        ></span>
        <span class="wb-tab-title">
          <span v-if="tab.running" class="wb-status-dot running" :title="$t('codehub.running')"></span>
          <span v-else-if="tab.pending" class="wb-status-dot pending" :title="$t('codehub.waitingUser')"></span>
          <span v-if="tab.dirty" class="wb-status-dot dirty" :title="$t('doc.unsavedChanges')"></span>
          {{ displayTitle(tab) }}
        </span>
        <button
          v-if="tab.closable"
          class="wb-tab-close"
          type="button"
          :aria-label="$t('workbench.closeTab')"
          tabindex="-1"
          @click.stop="emit('close', tab)"
        >×</button>
      </div>
    </template>
  </div>
</template>

<script setup>
/**
 * WorkbenchTabs — 组合 tab strip（设计 3.2 单层 tab）。
 * 渲染 projectGroupTabs 的轻量视图模型：普通 item tab + agent 项目 tab
 * cluster（图标/运行/待办状态投影）+ cluster 尾部 "+" 入口。
 * 命令（激活/关闭）原样上抛 tab 对象，由 shell 按 kind 分发。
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
  if (tab.kind === 'agent-placeholder' || tab.itemId === AGENT_ITEM_ID) return i18n.global.t('workbench.agentPlaceholder')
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

.wb-tab.task-done:not(.active) {
  color: var(--doc-accent, #2563eb);
}

.wb-tab-agent-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  display: inline-block;
  background-size: contain;
  background-repeat: no-repeat;
  background-position: center;
}

.wb-tab-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}

.wb-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  display: inline-block;
}

.wb-status-dot.running {
  background: var(--cc-success, #22c55e);
  animation: wb-pulse 1.2s ease-in-out infinite;
}

.wb-status-dot.pending {
  background: var(--cc-warning, #f59e0b);
}

.wb-status-dot.dirty {
  background: var(--cc-warning, #f59e0b);
  border-radius: 2px;
}

@keyframes wb-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}

.wb-tab-add {
  width: 28px;
  height: 100%;
  border: none;
  border-right: 1px solid var(--doc-line, #d4deea);
  background: transparent;
  color: var(--doc-muted, #64748b);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.wb-tab-add:hover {
  background: var(--cc-bg-hover, rgba(0, 0, 0, 0.06));
  color: var(--doc-accent, #2563eb);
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
