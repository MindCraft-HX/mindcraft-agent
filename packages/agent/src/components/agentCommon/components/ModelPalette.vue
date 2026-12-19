<template>
  <div v-if="visible" class="model-palette-overlay" @click.self="$emit('cancel')">
    <div
      ref="panelRef"
      class="model-palette"
      tabindex="0"
      role="dialog"
      :aria-label="$t(titleKey)"
      data-testid="model-palette"
      @keydown="onKeydown"
    >
      <div class="model-palette-header">
        <span class="model-palette-title">{{ $t(titleKey) }}</span>
        <span v-if="models.length" class="model-palette-hint">{{ $t(navHintKey) }}</span>
      </div>

      <div v-if="models.length" class="model-palette-list" role="listbox">
        <button
          v-for="(item, idx) in models"
          :key="`${item.id}-${idx}`"
          type="button"
          class="model-palette-row"
          :class="{ active: idx === hoveredIndex }"
          role="option"
          :aria-selected="idx === hoveredIndex"
          :data-model-id="item.id"
          @click="confirmModel(item)"
          @mouseenter="hoveredIndex = idx"
        >
          <span class="model-palette-row-main">
            <span class="model-palette-name">{{ item.labelKey ? $t(item.labelKey) : (item.name || item.id) }}</span>
            <span v-if="item.id || item.desc" class="model-palette-model">{{ item.desc || item.id }}</span>
          </span>
          <svg
            v-if="isCurrentModel(item)"
            class="model-palette-check"
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="currentColor"
          >
            <path d="M13.854 3.646a.5.5 0 010 .708l-7 7a.5.5 0 01-.708 0l-3.5-3.5a.5.5 0 11.708-.708L6.5 10.293l6.646-6.647a.5.5 0 01.708 0z"/>
          </svg>
        </button>
      </div>
      <div v-else class="model-palette-empty" data-testid="model-palette-empty">
        {{ $t(emptyTextKey) }}
      </div>

      <div v-if="effortNoteKey" class="model-palette-effort model-palette-effort--note">
        <span class="model-palette-effort-label">{{ $t('agent.thinkingEffort') }}</span>
        <span class="model-palette-effort-note">{{ $t(effortNoteKey) }}</span>
      </div>
      <div v-else-if="efforts.length" class="model-palette-effort">
        <span class="model-palette-effort-label">{{ $t('agent.thinkingEffort') }}</span>
        <div class="model-palette-dots">
          <button
            v-for="(effort, idx) in efforts"
            :key="effort.id"
            type="button"
            class="model-palette-dot"
            :class="{ active: selectedEffortIndex >= 0 && idx <= selectedEffortIndex }"
            :disabled="effortDisabled"
            :title="$t(effortLabel(effort))"
            :aria-label="$t(effortLabel(effort))"
            :aria-pressed="selectedEffortIndex === idx ? 'true' : 'false'"
            @click="selectEffort(idx)"
          ></button>
          <span class="model-palette-effort-value">{{ $t(currentEffortLabel) }}</span>
        </div>
      </div>
      <div v-if="versionHintKey" class="model-palette-version-hint">{{ $t(versionHintKey) }}</div>

      <div v-if="showThinking" class="model-palette-thinking">
        <span class="model-palette-thinking-label">{{ $t(thinkingLabelKey) }}</span>
        <button
          type="button"
          class="mini-toggle model-palette-thinking-toggle"
          :class="{ active: thinking }"
          role="switch"
          :aria-checked="thinking ? 'true' : 'false'"
          :data-testid="'model-palette-thinking'"
          @click="$emit('toggle-thinking', !thinking)"
        >
          <span class="mini-toggle-knob"></span>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { effortLabelKey } from '../utils/modelDisplay.mjs'

const props = defineProps({
  visible: { type: Boolean, default: false },
  titleKey: { type: String, default: 'agent.modelPaletteTitle' },
  models: { type: Array, default: () => [] },
  currentModel: { type: String, default: '' },
  efforts: { type: Array, default: () => [] },
  currentEffort: { type: String, default: '' },
  effortDisabled: { type: Boolean, default: false },
  effortNoteKey: { type: String, default: '' },
  versionHintKey: { type: String, default: '' },
  showThinking: { type: Boolean, default: false },
  thinking: { type: Boolean, default: false },
  thinkingLabelKey: { type: String, default: 'slashCmd.thinking' },
  emptyKey: { type: String, default: 'agent.composerNotConfigured' },
  disabledReasonKey: { type: String, default: '' },
  navHintKey: { type: String, default: 'agent.modelNav' },
})

const emit = defineEmits(['confirm', 'cancel', 'toggle-thinking', 'hover'])

const panelRef = ref(null)
const hoveredIndex = ref(-1)
const selectedEffortIndex = ref(-1)

const emptyTextKey = computed(() => props.disabledReasonKey || props.emptyKey)

function isCurrentModel(item) {
  return String(item?.id ?? '') === String(props.currentModel ?? '')
}

function effortLabel(effort) {
  const key = effort.labelKey || effortLabelKey(effort.id, '')
  return key || effort.name || effort.id
}

const currentEffortLabel = computed(() => {
  if (selectedEffortIndex.value < 0) return ''
  const effort = props.efforts[selectedEffortIndex.value]
  return effort ? effortLabel(effort) : ''
})

function syncState() {
  if (props.models.length) {
    const currentIndex = props.models.findIndex(isCurrentModel)
    hoveredIndex.value = currentIndex >= 0 ? currentIndex : 0
  } else {
    hoveredIndex.value = -1
  }
  const effortIndex = props.efforts.findIndex(effort => String(effort.id) === String(props.currentEffort ?? ''))
  selectedEffortIndex.value = effortIndex
}

watch(
  () => props.visible,
  visible => {
    if (!visible) return
    syncState()
    nextTick(() => panelRef.value?.focus?.())
  },
  { immediate: true },
)

function selectEffort(index) {
  if (props.effortDisabled) return
  if (index < 0 || index >= props.efforts.length) return
  selectedEffortIndex.value = index
}

function currentEffortId() {
  if (selectedEffortIndex.value >= 0 && props.efforts[selectedEffortIndex.value]) {
    return props.efforts[selectedEffortIndex.value].id
  }
  return props.currentEffort || ''
}

function confirmModel(item) {
  if (!props.models.length || !item) return
  emit('confirm', { model: item.id, effort: currentEffortId() })
}

function confirmHovered() {
  if (!props.models.length) return
  const item = props.models[hoveredIndex.value] || props.models[0]
  if (item) confirmModel(item)
}

function onKeydown(event) {
  const key = event?.key
  if (key === 'Escape') {
    event.preventDefault()
    emit('cancel')
    return
  }
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    if (!props.models.length) return
    event.preventDefault()
    const delta = key === 'ArrowDown' ? 1 : -1
    const next = hoveredIndex.value < 0 ? 0 : (hoveredIndex.value + delta + props.models.length) % props.models.length
    hoveredIndex.value = next
    emit('hover', props.models[next]?.id ?? '')
    return
  }
  if (key === 'Enter') {
    event.preventDefault()
    confirmHovered()
  }
}
</script>

<style scoped>
.model-palette-overlay {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.28);
}
.model-palette {
  width: 420px;
  max-width: calc(100vw - 24px);
  max-height: min(70vh, 480px);
  overflow-y: auto;
  background: var(--cc-bg-elevated);
  color: var(--cc-text);
  border: 1px solid var(--cc-border-strong);
  border-radius: 10px;
  box-shadow: 0 12px 32px var(--cc-shadow);
  padding: 10px 0;
  outline: none;
}
.model-palette-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 14px 8px;
  border-bottom: 1px solid var(--cc-border-light);
}
.model-palette-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--cc-text);
}
.model-palette-hint {
  font-size: 11px;
  color: var(--cc-text-dim);
}
.model-palette-list {
  display: flex;
  flex-direction: column;
  padding: 4px 6px;
}
.model-palette-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 7px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}
.model-palette-row:hover,
.model-palette-row.active {
  background: var(--cc-border);
}
.model-palette-row-main {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.model-palette-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--cc-text);
}
.model-palette-model {
  font-size: 11px;
  color: var(--cc-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.model-palette-check {
  flex-shrink: 0;
  color: var(--cc-primary);
}
.model-palette-empty {
  padding: 14px;
  text-align: center;
  font-size: 12px;
  color: var(--cc-text-muted);
}
.model-palette-effort {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px 4px;
}
.model-palette-effort--note {
  flex-wrap: wrap;
}
.model-palette-effort-label {
  font-size: 11px;
  color: var(--cc-text-muted);
  flex-shrink: 0;
}
.model-palette-effort-note {
  font-size: 11px;
  color: var(--cc-text-dim);
  line-height: 1.4;
}
.model-palette-dots {
  display: flex;
  align-items: center;
  gap: 5px;
}
.model-palette-dot {
  width: 9px;
  height: 9px;
  padding: 0;
  border-radius: 50%;
  border: 1px solid var(--cc-border-strong);
  background: transparent;
  cursor: pointer;
}
.model-palette-dot.active {
  background: var(--cc-primary);
  border-color: var(--cc-primary);
}
.model-palette-dot:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.model-palette-effort-value {
  margin-left: 6px;
  font-size: 11px;
  color: var(--cc-text-secondary);
}
.model-palette-version-hint {
  padding: 2px 14px 6px;
  font-size: 11px;
  color: var(--cc-text-dim);
}
.model-palette-thinking {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px 4px;
  border-top: 1px solid var(--cc-border-light);
  margin-top: 6px;
}
.model-palette-thinking-label {
  font-size: 12px;
  color: var(--cc-text-secondary);
}
.mini-toggle {
  width: 30px;
  height: 18px;
  border-radius: 999px;
  border: 1px solid var(--cc-border-strong);
  background: var(--cc-border-strong);
  position: relative;
  padding: 0;
  cursor: pointer;
  flex-shrink: 0;
}
.mini-toggle-knob {
  position: absolute;
  width: 14px;
  height: 14px;
  top: 1px;
  left: 1px;
  border-radius: 50%;
  background: var(--cc-bg-tertiary);
  transition: transform 0.15s;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
}
.mini-toggle.active {
  background: var(--cc-primary);
  border-color: var(--cc-primary);
}
.mini-toggle.active .mini-toggle-knob {
  transform: translateX(12px);
  background: var(--cc-btn-primary-text);
}
</style>
