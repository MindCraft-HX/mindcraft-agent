<template>
  <div class="todo-panel">
    <!-- 有任务列表时（旧格式 TodoWrite / TaskCreate） -->
    <div v-if="todoList.length" class="todo-list">
      <div v-for="(t, i) in todoList" :key="`${t.id || i}-${t.content || ''}`" class="todo-row">
        <span class="todo-status" :class="`s-${t.status || 'pending'}`">{{ statusLabel(t.status) }}</span>
        <span class="todo-text">{{ t.content || t.id || $t('agent.unnamedTask') }}</span>
      </div>
    </div>
    <!-- 单条操作结果（TaskUpdate / TaskDelete） -->
    <div v-else-if="singleAction" class="todo-single">
      <span class="todo-status" :class="`s-${singleAction.status}`">{{ statusLabel(singleAction.status) }}</span>
      <span class="todo-text">{{ singleAction.label }}</span>
    </div>
    <!-- TaskCreate：有 activeForm / description / subject -->
    <div v-else-if="taskCreate" class="todo-single">
      <span class="todo-status" :class="`s-${taskCreate.status || 'pending'}`">{{ statusLabel(taskCreate.status || 'pending') }}</span>
      <span class="todo-text">{{ taskCreate.label }}</span>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const props = defineProps({
  msg: { type: Object, required: true },
})

const parsed = computed(() => {
  const raw = props.msg?.text
  if (!raw || typeof raw !== 'string') return {}
  try { return JSON.parse(raw) } catch (_) { return {} }
})

const todoList = computed(() => {
  const raw = parsed.value
  if (!Array.isArray(raw?.todos)) return []
  return raw.todos.map(t => ({
    id: t?.id || t?.task_id || '',
    content: t?.content || t?.task || '',
    status: t?.status || 'pending',
  }))
})

const singleAction = computed(() => {
  const raw = parsed.value
  if (raw?.todos) return null
  if (raw?.status && (raw?.taskId !== undefined || raw?.task_id !== undefined)) {
    const st = raw.status
    const statusText = st === 'completed' ? t('agent.completed') : st === 'cancelled' ? t('agent.cancelled') : st === 'deleted' ? t('agent.deleted') : st === 'in_progress' ? t('agent.inProgress') : st
    return {
      status: raw.status,
      label: t('agent.taskStatus', { id: raw.taskId ?? raw.task_id, status: statusText }),
    }
  }
  return null
})

const taskCreate = computed(() => {
  const raw = parsed.value
  if (raw?.todos || raw?.status || singleAction.value) return null
  if (raw?.description || raw?.subject || raw?.activeForm || raw?.task) {
    return {
      status: raw?.status || 'pending',
      label: raw?.activeForm || raw?.subject || raw?.description || raw?.task || t('agent.newTask'),
    }
  }
  return null
})

function statusLabel(status) {
  const s = String(status || 'pending').toLowerCase()
  if (s === 'completed' || s === 'done') return t('agent.completed')
  if (s === 'in_progress' || s === 'running') return t('agent.inProgress')
  if (s === 'skipped') return t('agent.skipped')
  if (s === 'failed' || s === 'error') return t('agent.failed')
  if (s === 'cancelled' || s === 'deleted') return t('agent.cancelled')
  return t('agent.pending')
}
</script>

<style scoped>
.todo-panel { padding: 8px 10px; border-bottom: 1px solid var(--cc-bg-tertiary); }
.todo-list { display: flex; flex-direction: column; gap: 6px; }
.todo-row { display: flex; align-items: center; gap: 8px; }
.todo-single { display: flex; align-items: center; gap: 8px; }
.todo-status { font-size: 10px; border-radius: 10px; padding: 1px 7px; flex-shrink: 0; }
.todo-status.s-pending { background: var(--cc-border); color: var(--cc-text-secondary); }
.todo-status.s-in_progress { background: var(--cc-warning-bg); color: var(--cc-primary); }
.todo-status.s-completed { background: var(--cc-success-bg); color: var(--cc-success); }
.todo-status.s-skipped { background: var(--cc-bg-tertiary); color: var(--cc-text-muted); }
.todo-status.s-failed { background: var(--cc-error-bg); color: var(--cc-error); }
.todo-status.s-cancelled { background: var(--cc-error-bg); color: var(--cc-error); }
.todo-status.s-deleted { background: var(--cc-error-bg); color: var(--cc-error-text); }
.todo-text { font-size: 12px; color: var(--cc-text-secondary); line-height: 1.35; }
</style>
