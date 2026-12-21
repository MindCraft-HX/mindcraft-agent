<template>
  <div class="todo-panel">
    <template v-if="parsed.items.length">
      <div class="todo-compact-head">
        <span class="todo-compact-progress">{{ progressText }}</span>
        <div class="todo-compact-chips">
          <span v-if="parsed.summary.inProgress" class="todo-chip is-active">{{ $t('agent.inProgressN', { n: parsed.summary.inProgress }) }}</span>
          <span v-if="parsed.summary.completed" class="todo-chip is-done">{{ $t('agent.completedN', { n: parsed.summary.completed }) }}</span>
          <span v-if="parsed.summary.skipped" class="todo-chip is-skipped">{{ $t('agent.skippedN', { n: parsed.summary.skipped }) }}</span>
          <span v-if="parsed.summary.failed" class="todo-chip is-failed">{{ $t('agent.failedN', { n: parsed.summary.failed }) }}</span>
          <span v-if="parsed.summary.cancelled" class="todo-chip is-cancelled">{{ $t('agent.cancelledN', { n: parsed.summary.cancelled }) }}</span>
        </div>
      </div>

      <div class="todo-list">
        <div v-for="(item, index) in parsed.items" :key="item.id || index" class="todo-row">
          <span class="todo-index" :class="`s-${item.status}`">{{ index + 1 }}</span>
          <span class="todo-text" :class="`s-${item.status}`">{{ item.content || item.id || $t('agent.unnamedTask') }}</span>
          <span class="todo-status" :class="`s-${item.status}`">{{ statusLabel(item.status) }}</span>
        </div>
      </div>
    </template>

    <div v-else-if="parsed.singleAction" class="todo-single">
      <span class="todo-status" :class="`s-${parsed.singleAction.status}`">{{ statusLabel(parsed.singleAction.rawStatus || parsed.singleAction.status) }}</span>
      <span class="todo-text">{{ singleActionLabel }}</span>
    </div>

    <div v-else-if="parsed.taskCreate" class="todo-single">
      <span class="todo-status" :class="`s-${parsed.taskCreate.status || 'pending'}`">{{ statusLabel(parsed.taskCreate.status || 'pending') }}</span>
      <span class="todo-text">{{ parsed.taskCreate.label }}</span>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { parseTodoListPayload } from './todoList.mjs'

const { t } = useI18n()

const props = defineProps({
  msg: { type: Object, required: true },
})

const parsed = computed(() => parseTodoListPayload(props.msg?.text || ''))

const progressText = computed(() => {
  const total = parsed.value.summary.total
  if (!total) return t('agent.noTodo')
  return t('agent.completedFraction', { completed: parsed.value.summary.completed, total })
})

const singleActionLabel = computed(() => {
  const action = parsed.value.singleAction
  if (!action) return ''
  const base = t('agent.taskStatus', {
    id: action.id,
    status: statusLabel(action.rawStatus || action.status),
  })
  return action.description ? `${base} · ${action.description}` : base
})

function statusLabel(status) {
  const s = String(status || 'pending').toLowerCase()
  if (s === 'completed' || s === 'done') return t('agent.completed')
  if (s === 'in_progress' || s === 'running') return t('agent.inProgress')
  if (s === 'skipped') return t('agent.skipped')
  if (s === 'failed' || s === 'error') return t('agent.failed')
  if (s === 'deleted') return t('agent.deleted')
  if (s === 'cancelled' || s === 'canceled') return t('agent.cancelled')
  return t('agent.pending')
}
</script>

<style scoped>
.todo-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 10px;
}

.todo-compact-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--cc-tool-border);
}

.todo-compact-progress {
  font-size: 11px;
  font-weight: 600;
  color: var(--cc-text-secondary);
}

.todo-compact-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.todo-chip {
  font-size: 10px;
  line-height: 1;
  padding: 3px 7px;
  border-radius: 999px;
  color: var(--cc-text-dim);
  background: var(--cc-bg-tertiary);
}

.todo-chip.is-active {
  color: var(--cc-primary);
  background: var(--cc-warning-bg);
}

.todo-chip.is-done {
  color: var(--cc-success);
  background: var(--cc-success-bg);
}

.todo-chip.is-skipped {
  color: var(--cc-text-muted);
  background: var(--cc-bg-tertiary);
}

.todo-chip.is-failed,
.todo-chip.is-cancelled {
  color: var(--cc-error);
  background: var(--cc-error-bg);
}

.todo-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.todo-row,
.todo-single {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.todo-index {
  width: 18px;
  height: 18px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 600;
  color: var(--cc-text-dim);
  background: var(--cc-bg-tertiary);
}

.todo-index.s-in_progress {
  color: var(--cc-primary);
  background: var(--cc-warning-bg);
}

.todo-index.s-completed {
  color: var(--cc-success);
  background: var(--cc-success-bg);
}

.todo-index.s-failed {
  color: var(--cc-error);
  background: var(--cc-error-bg);
}

.todo-text {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--cc-text-secondary);
  overflow-wrap: anywhere;
}

.todo-text.s-cancelled {
  color: var(--cc-text-dim);
  text-decoration: line-through;
}

.todo-text.s-skipped {
  color: var(--cc-text-muted);
}

.todo-status {
  font-size: 10px;
  line-height: 1.2;
  border-radius: 10px;
  padding: 2px 7px;
  flex-shrink: 0;
  background: var(--cc-bg-tertiary);
  color: var(--cc-text-secondary);
}

.todo-status.s-in_progress {
  background: var(--cc-warning-bg);
  color: var(--cc-primary);
}

.todo-status.s-completed {
  background: var(--cc-success-bg);
  color: var(--cc-success);
}

.todo-status.s-skipped {
  background: var(--cc-bg-tertiary);
  color: var(--cc-text-muted);
}

.todo-status.s-failed,
.todo-status.s-cancelled,
.todo-status.s-deleted {
  background: var(--cc-error-bg);
  color: var(--cc-error);
}
</style>
