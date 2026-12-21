<template>
  <div class="update-plan-panel">
    <div v-if="parsed.summary.total" class="plan-compact-head">
      <span class="plan-compact-progress">{{ progressText }}</span>
      <div class="plan-compact-chips">
        <span v-if="parsed.summary.inProgress" class="plan-chip is-active">{{ $t('agent.inProgressN', { n: parsed.summary.inProgress }) }}</span>
        <span v-if="parsed.summary.completed" class="plan-chip is-done">{{ $t('agent.completedN', { n: parsed.summary.completed }) }}</span>
        <span v-if="parsed.summary.skipped" class="plan-chip is-skipped">{{ $t('agent.skippedN', { n: parsed.summary.skipped }) }}</span>
        <span v-if="parsed.summary.failed" class="plan-chip is-failed">{{ $t('agent.failedN', { n: parsed.summary.failed }) }}</span>
      </div>
    </div>

    <div v-if="parsed.explanation" class="plan-explanation">
      {{ parsed.explanation }}
    </div>

    <div v-if="parsed.steps.length" class="plan-list">
      <div v-for="(item, index) in parsed.steps" :key="item.id || index" class="plan-row">
        <span class="plan-index" :class="`s-${item.status}`">{{ index + 1 }}</span>
        <span class="plan-step" :class="`s-${item.status}`">{{ item.step }}</span>
        <span class="plan-status" :class="`s-${item.status}`">{{ statusLabel(item.status) }}</span>
      </div>
    </div>

    <details v-if="msg.text" class="tool-raw-details">
      <summary>{{ $t('agent.rawParams') }}</summary>
      <pre class="tool-raw">{{ msg.text }}</pre>
    </details>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { parseUpdatePlanPayload } from './updatePlan.mjs'

const { t } = useI18n()

const props = defineProps({
  msg: { type: Object, required: true },
})

const parsed = computed(() => parseUpdatePlanPayload(props.msg?.text || ''))
const progressText = computed(() => {
  const total = parsed.value.summary.total
  if (!total) return t('agent.notStarted')
  return t('agent.completedFraction', { completed: parsed.value.summary.completed, total })
})

function statusLabel(status) {
  if (status === 'completed') return t('agent.completed')
  if (status === 'in_progress') return t('agent.inProgress')
  if (status === 'skipped') return t('agent.skipped')
  if (status === 'failed') return t('agent.failed')
  if (status === 'cancelled') return t('agent.cancelled')
  return t('agent.pending')
}
</script>

<style scoped>
.update-plan-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 10px;
}

.plan-compact-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--cc-tool-border);
}

.plan-compact-progress {
  font-size: 11px;
  font-weight: 600;
  color: var(--cc-text-secondary);
}

.plan-compact-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.plan-chip {
  font-size: 10px;
  line-height: 1;
  padding: 3px 7px;
  border-radius: 999px;
  color: var(--cc-text-dim);
  background: var(--cc-bg-tertiary);
}

.plan-chip.is-active {
  color: var(--cc-primary);
  background: var(--cc-warning-bg);
}

.plan-chip.is-done {
  color: var(--cc-success);
  background: var(--cc-success-bg);
}

.plan-chip.is-skipped {
  color: var(--cc-text-muted);
  background: var(--cc-bg-tertiary);
}

.plan-chip.is-failed {
  color: var(--cc-error);
  background: var(--cc-error-bg);
}

.plan-explanation {
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--cc-bg-tertiary);
  font-size: 12px;
  line-height: 1.5;
  color: var(--cc-text-secondary);
  white-space: pre-wrap;
}

.plan-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.plan-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.plan-index {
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

.plan-index.s-in_progress {
  color: var(--cc-primary);
  background: var(--cc-warning-bg);
}

.plan-index.s-completed {
  color: var(--cc-success);
  background: var(--cc-success-bg);
}

.plan-index.s-failed {
  color: var(--cc-error);
  background: var(--cc-error-bg);
}

.plan-step {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--cc-text-secondary);
  overflow-wrap: anywhere;
}

.plan-status {
  font-size: 10px;
  line-height: 1.2;
  border-radius: 10px;
  padding: 2px 7px;
  flex-shrink: 0;
  background: var(--cc-bg-tertiary);
  color: var(--cc-text-secondary);
}

.plan-status.s-in_progress {
  background: var(--cc-warning-bg);
  color: var(--cc-primary);
}

.plan-status.s-completed {
  background: var(--cc-success-bg);
  color: var(--cc-success);
}

.plan-status.s-skipped {
  background: var(--cc-bg-tertiary);
  color: var(--cc-text-muted);
}

.plan-status.s-failed,
.plan-status.s-cancelled {
  background: var(--cc-error-bg);
  color: var(--cc-error);
}

.tool-raw-details {
  padding-top: 2px;
}

.tool-raw-details summary {
  font-size: 11px;
  color: var(--cc-text-dim);
  cursor: pointer;
}

.tool-raw {
  margin: 6px 0 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--cc-text-muted);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
