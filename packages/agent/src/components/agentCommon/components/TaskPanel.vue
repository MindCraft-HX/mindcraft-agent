<template>
  <section v-if="resolvedVisible" class="mc-task-panel" :class="{ 'is-bare': bare }">
    <header v-if="!bare" class="mc-task-panel__header">
      <div
        class="mc-task-panel__summary"
        role="button"
        tabindex="0"
        @click="$emit('toggle-collapsed')"
        @keydown.enter.prevent="$emit('toggle-collapsed')"
        @keydown.space.prevent="$emit('toggle-collapsed')"
      >
        <span class="mc-task-panel__badge" :class="`is-${phaseClass}`">{{ phaseLabel }}</span>
        <div class="mc-task-panel__meta">
          <strong>{{ $t('agent.taskProgress') }}</strong>
          <span v-if="resolvedPlanItems.length">{{ $t('agent.nComplete', { n: completedPlanCount, total: resolvedPlanItems.length }) }}</span>
        </div>
      </div>
      <div class="mc-task-panel__actions">
        <button
          v-if="hasSourceMessage"
          type="button"
          class="mc-task-panel__action is-jump"
          @click.stop="$emit('jump-to-message', resolvedSourceMessageId)"
        >
          {{ $t('agent.locateOriginalMsg') }}
        </button>
        <button type="button" class="mc-task-panel__action" @click.stop="$emit('toggle-collapsed')">
          {{ resolvedCollapsed ? $t('agent.expand') : $t('agent.collapse') }}
        </button>
        <button type="button" class="mc-task-panel__action is-close" @click.stop="$emit('close')">
          {{ $t('common.close') }}
        </button>
      </div>
    </header>

    <div v-if="bare || !resolvedCollapsed" class="mc-task-panel__body">
      <div v-if="resolvedExplanation" class="mc-task-panel__explanation">
        <span class="mc-task-panel__explanation-text">{{ resolvedExplanation }}</span>
        <button
          v-if="bare && hasSourceMessage && !resolvedPlanItems.length"
          type="button"
          class="mc-task-panel__jump-link"
          @click.stop="$emit('jump-to-message', resolvedSourceMessageId)"
        >
          {{ $t('agent.locateOriginalMsg') }}
        </button>
      </div>

      <section v-if="resolvedPlanItems.length" class="mc-task-panel__section">
        <div class="mc-task-panel__section-head">
          <span class="mc-task-panel__section-title">{{ $t('agent.currentTask') }}</span>
          <div class="mc-task-panel__section-extra">
            <button
              v-if="bare && hasSourceMessage"
              type="button"
              class="mc-task-panel__jump-link"
              @click.stop="$emit('jump-to-message', resolvedSourceMessageId)"
            >
              {{ $t('agent.locateOriginalMsg') }}
            </button>
            <span class="mc-task-panel__section-count">{{ resolvedPlanItems.length }}</span>
          </div>
        </div>
        <div class="mc-task-panel__list">
          <div
            v-for="item in resolvedPlanItems"
            :key="`plan-${item.id}`"
            class="mc-task-panel__item"
            :class="`is-${normalizeVisualStatus(item.status)}`"
          >
            <span class="mc-task-panel__dot" :class="`is-${normalizeVisualStatus(item.status)}`"></span>
            <span class="mc-task-panel__text">{{ item.description }}</span>
            <span class="mc-task-panel__status" :class="`is-${normalizeVisualStatus(item.status)}`">{{ statusLabel(item.status) }}</span>
          </div>
        </div>
      </section>

      <section v-if="fallbackExecutionItems.length" class="mc-task-panel__section is-subtle">
        <div class="mc-task-panel__section-head">
          <span class="mc-task-panel__section-title">{{ $t('agent.executingSection') }}</span>
          <span class="mc-task-panel__section-count">{{ resolvedExecutionItems.length }}</span>
        </div>
        <div class="mc-task-panel__list">
          <div
            v-for="item in fallbackExecutionItems"
            :key="`execution-${item.id}`"
            class="mc-task-panel__item is-execution"
          >
            <span class="mc-task-panel__dot" :class="`is-${normalizeVisualStatus(item.status)}`"></span>
            <span class="mc-task-panel__text">{{ item.description }}</span>
            <span class="mc-task-panel__status" :class="`is-${normalizeVisualStatus(item.status)}`">{{ statusLabel(item.status) }}</span>
          </div>
        </div>
      </section>
    </div>
  </section>
</template>

<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const MAX_FALLBACK_EXECUTION_ITEMS = 3

const props = defineProps({
  view: { type: Object, default: null },
  visible: { type: Boolean, default: false },
  phase: { type: String, default: 'idle' },
  planItems: { type: Array, default: () => [] },
  executionItems: { type: Array, default: () => [] },
  explanation: { type: String, default: '' },
  sourceMessageId: { type: [String, Number], default: null },
  collapsed: { type: Boolean, default: false },
  // 嵌入 TopDock 时去自身 header/外框（折叠与关闭由 dock 统一管理）
  bare: { type: Boolean, default: false },
})

defineEmits(['toggle-collapsed', 'close', 'jump-to-message'])

const resolvedVisible = computed(() => (
  props.view ? Boolean(props.view.visible ?? props.visible) : Boolean(props.visible)
))
const resolvedPhase = computed(() => props.view?.phase || props.phase || 'idle')
const resolvedCollapsed = computed(() => (
  props.view && typeof props.view.collapsed === 'boolean' ? props.view.collapsed : Boolean(props.collapsed)
))
const resolvedPlanItems = computed(() => (
  Array.isArray(props.view?.planItems) ? props.view.planItems : props.planItems
))
const resolvedExecutionItems = computed(() => (
  Array.isArray(props.view?.executionItems) ? props.view.executionItems : props.executionItems
))
const resolvedExplanation = computed(() => (
  String(props.view?.explanation ?? props.explanation ?? '').trim()
))
const resolvedSourceMessageId = computed(() => (
  props.view?.sourceMessageId ?? props.sourceMessageId ?? null
))
const hasSourceMessage = computed(() => (
  resolvedSourceMessageId.value !== null
  && resolvedSourceMessageId.value !== undefined
  && resolvedSourceMessageId.value !== ''
))

function normalizeVisualStatus(status) {
  const value = String(status || '').toLowerCase()
  if (value === 'completed' || value === 'done') return 'completed'
  if (value === 'skipped') return 'skipped'
  if (value === 'failed' || value === 'error') return 'failed'
  if (value === 'cancelled' || value === 'canceled' || value === 'deleted') return 'muted'
  if (value === 'in_progress' || value === 'running' || value === 'active') return 'running'
  return 'pending'
}

function statusLabel(status) {
  const raw = String(status || '').toLowerCase()
  if (raw === 'cancelled' || raw === 'canceled') return t('agent.cancelled')
  const value = normalizeVisualStatus(status)
  if (value === 'skipped') return t('agent.skipped')
  if (value === 'failed') return t('agent.failed')
  if (value === 'completed') return t('agent.completed')
  if (value === 'running') return t('agent.inProgress')
  if (value === 'muted') return t('agent.ended')
  return t('agent.waitingStatus')
}

const completedPlanCount = computed(() =>
  resolvedPlanItems.value.filter(item => normalizeVisualStatus(item.status) === 'completed').length,
)

const fallbackExecutionItems = computed(() =>
  resolvedExecutionItems.value.slice(-MAX_FALLBACK_EXECUTION_ITEMS),
)

const phaseClass = computed(() => {
  if (resolvedPhase.value === 'done') return 'done'
  if (resolvedPhase.value === 'running') return 'running'
  return 'idle'
})

const phaseLabel = computed(() => {
  if (resolvedPhase.value === 'done') return t('agent.completed')
  if (resolvedPhase.value === 'running') return t('agent.executingSection')
  return t('agent.idle')
})
</script>

<style scoped>
.mc-task-panel {
  margin: 10px 12px 0;
  border: 1px solid var(--cc-border);
  border-radius: 12px;
  background: linear-gradient(180deg, var(--cc-bg-secondary) 0%, var(--cc-bg) 100%);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.08);
  overflow: hidden;
}

.mc-task-panel.is-bare {
  margin: 0;
  border: none;
  border-radius: 0;
  box-shadow: none;
  background: none;
  overflow: visible;
}

.mc-task-panel.is-bare .mc-task-panel__body {
  border-top: none;
  padding: 0;
}

.mc-task-panel__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
}

.mc-task-panel__summary {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
  cursor: pointer;
}

.mc-task-panel__summary:focus-visible {
  outline: 2px solid rgba(59, 130, 246, 0.55);
  outline-offset: -2px;
}

.mc-task-panel__badge {
  flex-shrink: 0;
  padding: 4px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.mc-task-panel__badge.is-running {
  background: var(--cc-success-bg);
  color: var(--cc-success);
}

.mc-task-panel__badge.is-done {
  background: var(--cc-info-bg);
  color: var(--cc-info);
}

.mc-task-panel__badge.is-idle {
  background: rgba(148, 163, 184, 0.16);
  color: var(--cc-text-muted);
}

.mc-task-panel__meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.mc-task-panel__meta strong {
  font-size: 13px;
  color: var(--cc-text);
}

.mc-task-panel__meta span {
  font-size: 12px;
  color: var(--cc-text-muted);
}

.mc-task-panel__actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.mc-task-panel__action {
  border: none;
  background: transparent;
  color: var(--cc-text-muted);
  font-size: 12px;
  cursor: pointer;
  padding: 4px 6px;
  border-radius: 6px;
}

.mc-task-panel__action:hover {
  background: var(--cc-bg-tertiary);
  color: var(--cc-text);
}

.mc-task-panel__action.is-close:hover {
  color: var(--cc-error);
}

.mc-task-panel__body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  border-top: 1px solid var(--cc-border-light);
  padding: 10px 14px 12px;
}

.mc-task-panel__explanation {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 10px;
  border-radius: 8px;
  background: var(--cc-bg-tertiary);
  font-size: 12px;
  line-height: 1.45;
  color: var(--cc-text-secondary);
}

.mc-task-panel__explanation-text {
  min-width: 0;
  flex: 1;
}

.mc-task-panel__jump-link {
  flex-shrink: 0;
  border: none;
  background: transparent;
  color: var(--cc-primary);
  font-size: 11px;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
}

.mc-task-panel__jump-link:hover {
  background: var(--cc-bg-tertiary);
  text-decoration: underline;
}

.mc-task-panel__section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.mc-task-panel__section.is-subtle {
  opacity: 0.86;
  padding-top: 10px;
  border-top: 1px solid var(--cc-border-light);
}

.mc-task-panel__section:first-child {
  padding-top: 0;
  border-top: none;
}

.mc-task-panel__section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.mc-task-panel__section-extra {
  display: flex;
  align-items: center;
  gap: 8px;
}

.mc-task-panel__section-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--cc-text);
}

.mc-task-panel__section-count {
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--cc-bg-tertiary);
  color: var(--cc-text-muted);
  font-size: 11px;
  line-height: 20px;
  text-align: center;
}

.mc-task-panel__list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.mc-task-panel__item {
  display: grid;
  grid-template-columns: 10px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
}

.mc-task-panel__item.is-execution .mc-task-panel__text {
  color: var(--cc-text-muted);
  font-size: 12px;
}

.mc-task-panel__item.is-muted .mc-task-panel__text {
  color: var(--cc-text-dim);
  text-decoration: line-through;
}

.mc-task-panel__item.is-skipped .mc-task-panel__text {
  color: var(--cc-text-muted);
}

.mc-task-panel__dot {
  width: 8px;
  height: 8px;
  box-sizing: border-box;
  border-radius: 50%;
  background: var(--cc-text-dim);
}

.mc-task-panel__dot.is-running {
  background: var(--cc-success);
  box-shadow: 0 0 0 4px var(--cc-success-bg);
}

.mc-task-panel__dot.is-completed {
  background: var(--cc-info);
}

.mc-task-panel__dot.is-pending {
  background: var(--cc-warning);
}

.mc-task-panel__dot.is-skipped {
  background: transparent;
  border: 1.5px dashed var(--cc-text-muted);
}

.mc-task-panel__dot.is-failed {
  background: var(--cc-error);
  box-shadow: 0 0 0 4px var(--cc-error-bg);
}

.mc-task-panel__dot.is-muted {
  background: var(--cc-text-dim);
}

.mc-task-panel__text {
  font-size: 13px;
  color: var(--cc-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mc-task-panel__status {
  font-size: 12px;
  color: var(--cc-text-muted);
}

.mc-task-panel__status.is-failed {
  color: var(--cc-error);
  font-weight: 600;
}

.mc-task-panel__status.is-running {
  color: var(--cc-success);
}

@media (max-width: 900px) {
  .mc-task-panel__header {
    align-items: flex-start;
    flex-direction: column;
  }

  .mc-task-panel__actions {
    width: 100%;
    justify-content: flex-end;
  }

  .mc-task-panel__item {
    grid-template-columns: 10px minmax(0, 1fr);
  }

  .mc-task-panel__status {
    grid-column: 2;
  }
}
</style>
