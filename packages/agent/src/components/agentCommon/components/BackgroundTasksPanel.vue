<template>
  <div class="bg-tasks-panel">
    <div v-if="!items.length" class="bg-tasks-panel__empty">
      {{ t('agent.bgTaskEmpty') }}
    </div>
    <div v-for="item in items" :key="item.id" class="bg-task-card">
      <span class="bg-task-card__dot" aria-hidden="true"></span>
      <span class="bg-task-card__kind">{{ kindLabel(item.kind) }}</span>
      <div class="bg-task-card__main">
        <div class="bg-task-card__title" :title="item.title">{{ item.title }}</div>
        <div v-if="item.subtitle && item.subtitle !== item.title" class="bg-task-card__subtitle" :title="item.subtitle">
          {{ item.subtitle }}
        </div>
      </div>
      <span v-if="item.taskIdTail" class="bg-task-card__id" :title="item.taskIdTail">#{{ item.taskIdTail }}</span>
      <button
        v-if="item.sourceMessageId !== undefined && item.sourceMessageId !== null && item.sourceMessageId !== ''"
        type="button"
        class="bg-task-card__locate"
        @click="emit('jump-to-message', item.sourceMessageId)"
      >{{ t('agent.bgTaskLocateCard') }}</button>
    </div>
  </div>
</template>

<script setup>
import { useI18n } from 'vue-i18n'

defineProps({
  items: { type: Array, default: () => [] },
})
const emit = defineEmits(['jump-to-message'])
const { t } = useI18n()

function kindLabel(kind) {
  if (kind === 'subagent') return t('agent.bgTaskKindSubagent')
  if (kind === 'schedule') return t('agent.bgTaskKindSchedule')
  return t('agent.bgTaskKindCommand')
}
</script>

<style scoped>
.bg-tasks-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bg-tasks-panel__empty {
  color: var(--cc-text-muted);
  font-size: 12px;
  padding: 8px 4px;
  text-align: center;
}
.bg-task-card {
  border: 1px solid var(--cc-border);
  border-radius: 8px;
  background: var(--cc-bg);
  padding: 8px 10px;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.bg-task-card__dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--cc-success, #2f9e8f);
}
.bg-task-card__kind {
  flex: none;
  font-size: 10px;
  font-weight: 700;
  border-radius: 5px;
  padding: 1px 6px;
  border: 1px solid color-mix(in srgb, var(--cc-success, #2f9e8f) 45%, var(--cc-border));
  color: var(--cc-success, #2f9e8f);
  white-space: nowrap;
}
.bg-task-card__main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.bg-task-card__title,
.bg-task-card__subtitle {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bg-task-card__title {
  color: var(--cc-text);
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
  font-size: 12px;
  font-weight: 600;
}
.bg-task-card__subtitle {
  color: var(--cc-text-muted);
  font-size: 11px;
}
.bg-task-card__id {
  flex: none;
  max-width: 90px;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--cc-text-dim);
  font-family: var(--mc-code-font-family, 'Cascadia Code', Consolas, monospace);
  font-size: 10px;
  white-space: nowrap;
}
.bg-task-card__locate {
  flex: none;
  font-size: 11px;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg-secondary);
  color: var(--cc-text-secondary);
  border-radius: 6px;
  padding: 2px 8px;
  cursor: pointer;
  white-space: nowrap;
}
.bg-task-card__locate:hover {
  color: var(--cc-text);
  border-color: var(--cc-text-muted);
}
.bg-task-card__locate:focus-visible {
  outline: 2px solid var(--cc-primary);
  outline-offset: 1px;
}
</style>
