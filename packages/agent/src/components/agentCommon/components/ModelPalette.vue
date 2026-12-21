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

      <div v-if="models.length" class="model-palette-list" role="listbox" data-testid="model-palette-list">
        <button
          v-for="(item, idx) in models"
          :key="`${item.id}-${idx}`"
          type="button"
          class="model-palette-row"
          :class="{
            active: idx === hoveredIndex && !isModelDisabled(item),
            current: isCurrentModel(item),
            disabled: isModelDisabled(item),
          }"
          role="option"
          :aria-selected="isCurrentModel(item)"
          :aria-disabled="isModelDisabled(item) ? 'true' : 'false'"
          :disabled="isModelDisabled(item)"
          :title="modelRowTitle(item)"
          :data-model-id="item.id"
          @click="confirmModel(item)"
          @mouseenter="onModelHover(idx, item)"
        >
          <span class="model-palette-row-main">
            <span class="model-palette-name">{{ item.labelKey ? $t(item.labelKey) : (item.name || item.id) }}</span>
            <span v-if="disabledBadge(item)" class="model-palette-disabled-badge" :title="disabledTooltip(item)">{{ disabledBadge(item) }}</span>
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

      <div v-if="hasFooter" class="model-palette-footer" data-testid="model-palette-footer">
        <div v-if="effortNoteKey" class="model-palette-effort model-palette-effort--note">
          <span class="model-palette-effort-label">
              <svg class="model-palette-effort-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M12 5.2a2.8 2.8 0 00-5 1.2 3 3 0 00-1.5 4.9A3 3 0 007 16.4a3 3 0 005 2.1V5.2z"/>
                <path d="M12 5.2a2.8 2.8 0 015 1.2 3 3 0 011.5 4.9A3 3 0 0117 16.4a3 3 0 01-5 2.1V5.2z"/>
                <path d="M9.2 9.2c.9.1 1.6.5 2 .9M14.8 9.2c-.9.1-1.6.5-2 .9M9.4 13.8c.8-.1 1.4-.4 1.9-.8M14.6 13.8c-.8-.1-1.4-.4-1.9-.8"/>
              </svg>
              <span>{{ $t('agent.thinkingEffort') }}</span>
            </span>
          <span class="model-palette-effort-note">{{ $t(effortNoteKey) }}</span>
        </div>
        <div v-else-if="activeEfforts.length" class="model-palette-effort" data-testid="model-palette-effort">
          <span class="model-palette-effort-label">
              <svg class="model-palette-effort-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M12 5.2a2.8 2.8 0 00-5 1.2 3 3 0 00-1.5 4.9A3 3 0 007 16.4a3 3 0 005 2.1V5.2z"/>
                <path d="M12 5.2a2.8 2.8 0 015 1.2 3 3 0 011.5 4.9A3 3 0 0117 16.4a3 3 0 01-5 2.1V5.2z"/>
                <path d="M9.2 9.2c.9.1 1.6.5 2 .9M14.8 9.2c-.9.1-1.6.5-2 .9M9.4 13.8c.8-.1 1.4-.4 1.9-.8M14.6 13.8c-.8-.1-1.4-.4-1.9-.8"/>
              </svg>
              <span>{{ $t('agent.thinkingEffort') }}</span>
            </span>
          <div class="model-palette-effort-control" :class="{ disabled: activeEffortDisabled }">
            <div class="model-palette-slider-wrap">
              <div class="model-palette-slider-track">
                <div class="model-palette-slider-rail"></div>
                <div class="model-palette-slider-fill" :style="{ width: sliderFillPercent }"></div>
                <input
                  type="range"
                  class="model-palette-slider"
                  data-testid="model-palette-slider"
                  :min="0"
                  :max="activeEfforts.length - 1"
                  step="1"
                  :value="sliderValue"
                  :disabled="activeEffortDisabled"
                  :aria-label="$t('agent.thinkingEffort')"
                  :aria-valuemin="0"
                  :aria-valuemax="activeEfforts.length - 1"
                  :aria-valuenow="sliderValue"
                  :aria-valuetext="currentEffortLabel ? $t(currentEffortLabel) : ''"
                  @input="onSliderInput"
                  @change="onSliderChange"
                />
              </div>
              <div class="model-palette-ticks" role="group" :aria-label="$t('agent.thinkingEffort')">
                <button
                  v-for="(effort, idx) in activeEfforts"
                  :key="effort.id"
                  type="button"
                  class="model-palette-tick"
                  :class="{
                    active: selectedEffortIndex >= 0 && idx <= selectedEffortIndex,
                    current: idx === selectedEffortIndex,
                  }"
                  :disabled="activeEffortDisabled"
                  :title="$t(effortLabel(effort))"
                  :aria-label="$t(effortLabel(effort))"
                  :aria-pressed="selectedEffortIndex === idx ? 'true' : 'false'"
                  :data-effort-id="effort.id"
                  @click="selectEffort(idx)"
                >
                  <span class="model-palette-tick-mark"></span>
                  <span class="model-palette-tick-label">{{ $t(effortLabel(effort)) }}</span>
                </button>
              </div>
            </div>
            <span class="model-palette-effort-value" data-testid="model-palette-effort-value">{{ currentEffortLabel ? $t(currentEffortLabel) : '' }}</span>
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
  </div>
</template>

<script setup>
import { computed, getCurrentInstance, nextTick, ref, watch } from 'vue'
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

const emit = defineEmits(['confirm', 'cancel', 'toggle-thinking', 'hover', 'effort-change'])
const instance = getCurrentInstance()
function translate(key) {
  return instance?.appContext.config.globalProperties.$t?.(key) ?? key
}

const EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']

const panelRef = ref(null)
const hoveredIndex = ref(-1)
const selectedEffortIndex = ref(-1)
const desiredEffortId = ref('')

const previewModel = computed(() => (
  hoveredIndex.value >= 0 ? (props.models[hoveredIndex.value] || null) : null
))
const activeEfforts = computed(() => (
  Array.isArray(previewModel.value?.efforts) ? previewModel.value.efforts : props.efforts
))
const activeEffortDisabled = computed(() => props.effortDisabled || !activeEfforts.value.length)

const emptyTextKey = computed(() => props.disabledReasonKey || props.emptyKey)
const hasFooter = computed(() => Boolean(
  props.effortNoteKey || activeEfforts.value.length || props.efforts.length || props.versionHintKey || props.showThinking,
))

function isCurrentModel(item) {
  return String(item?.id ?? '') === String(props.currentModel ?? '')
}

function isModelDisabled(item) {
  return item?.disabled === true
}

function disabledBadge(item) {
  if (!isModelDisabled(item)) return ''
  if (item.disabledLabelKey) return translate(item.disabledLabelKey)
  return item.disabledLabel || ''
}

function disabledTooltip(item) {
  if (!isModelDisabled(item)) return ''
  if (item.disabledTitleKey) return translate(item.disabledTitleKey)
  return item.disabledTitle || ''
}

function modelRowTitle(item) {
  return isModelDisabled(item) ? disabledTooltip(item) : (item?.title || '')
}

function onModelHover(index, item) {
  if (isModelDisabled(item)) return
  hoveredIndex.value = index
  hoveredModelId.value = String(item?.id ?? '')
  emit('hover', hoveredModelId.value)
}

function effortLabel(effort) {
  const key = effort.labelKey || effortLabelKey(effort.id, '')
  return key || effort.name || effort.id
}

const currentEffortLabel = computed(() => {
  if (selectedEffortIndex.value < 0) return ''
  const effort = activeEfforts.value[selectedEffortIndex.value]
  return effort ? effortLabel(effort) : ''
})

const sliderValue = computed(() => (
  selectedEffortIndex.value >= 0 ? selectedEffortIndex.value : 0
))

const sliderFillPercent = computed(() => {
  const count = activeEfforts.value.length
  if (count <= 0) return '0%'
  if (count === 1) return selectedEffortIndex.value >= 0 ? '100%' : '0%'
  return `${(sliderValue.value / (count - 1)) * 100}%`
})

const hoveredModelId = ref('')

function syncHoveredModel({ preserveHovered = false } = {}) {
  if (!props.models.length) {
    hoveredIndex.value = -1
    hoveredModelId.value = ''
    return
  }
  if (preserveHovered && hoveredModelId.value) {
    const preservedIndex = props.models.findIndex(
      item => String(item?.id ?? '') === hoveredModelId.value && !isModelDisabled(item),
    )
    if (preservedIndex >= 0) {
      hoveredIndex.value = preservedIndex
      return
    }
  }
  const currentIndex = props.models.findIndex(isCurrentModel)
  hoveredIndex.value = currentIndex >= 0 && !isModelDisabled(props.models[currentIndex])
    ? currentIndex
    : props.models.findIndex(item => !isModelDisabled(item))
  hoveredModelId.value = hoveredIndex.value >= 0 ? String(props.models[hoveredIndex.value]?.id ?? '') : ''
}

function resolveNearestEffortIndex(effortsList, targetId) {
  if (!Array.isArray(effortsList) || !effortsList.length) return -1
  const wanted = String(targetId ?? '').trim()
  if (!wanted) return -1
  const exact = effortsList.findIndex(effort => String(effort?.id) === wanted)
  if (exact >= 0) return exact
  const rank = id => EFFORT_ORDER.indexOf(String(id || '').trim().toLowerCase())
  const targetRank = rank(wanted)
  if (targetRank < 0) return -1
  let bestIndex = -1
  let bestDistance = Infinity
  for (let i = 0; i < effortsList.length; i += 1) {
    const valueRank = rank(effortsList[i]?.id)
    if (valueRank < 0) continue
    const distance = Math.abs(valueRank - targetRank)
    const bestRank = bestIndex >= 0 ? rank(effortsList[bestIndex]?.id) : -1
    if (distance < bestDistance || (distance === bestDistance && valueRank > bestRank)) {
      bestIndex = i
      bestDistance = distance
    }
  }
  return bestIndex
}

function syncEffortSelection() {
  const target = desiredEffortId.value || String(props.currentEffort ?? '')
  selectedEffortIndex.value = resolveNearestEffortIndex(activeEfforts.value, target)
}

function syncState() {
  desiredEffortId.value = String(props.currentEffort ?? '')
  syncHoveredModel()
  syncEffortSelection()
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

watch(
  () => String(props.currentEffort ?? ''),
  value => {
    if (!props.visible) return
    desiredEffortId.value = value
    syncEffortSelection()
  },
)

watch(
  () => activeEfforts.value.map(effort => String(effort?.id ?? '')).join('\u0000'),
  () => {
    if (!props.visible) return
    syncEffortSelection()
  },
)

watch(
  [
    () => props.models.map(item => `${item?.id ?? ''}:${isModelDisabled(item) ? 1 : 0}`).join('\u0000'),
    () => String(props.currentModel ?? ''),
  ],
  () => {
    if (!props.visible) return
    syncHoveredModel({ preserveHovered: true })
  },
)

function emitEffortChange(index) {
  const effort = activeEfforts.value[index]
  if (!effort) return
  emit('effort-change', effort.id)
}

function commitEffort(index) {
  if (activeEffortDisabled.value) return
  if (index < 0 || index >= activeEfforts.value.length) return
  selectedEffortIndex.value = index
  desiredEffortId.value = String(activeEfforts.value[index]?.id ?? '')
  emitEffortChange(index)
}

function selectEffort(index) {
  commitEffort(index)
}

function onSliderInput(event) {
  if (activeEffortDisabled.value) return
  const index = Number(event?.target?.value)
  if (!Number.isInteger(index) || index < 0 || index >= activeEfforts.value.length) return
  selectedEffortIndex.value = index
}

function onSliderChange(event) {
  if (activeEffortDisabled.value) return
  const index = Number(event?.target?.value)
  if (!Number.isInteger(index) || index < 0 || index >= activeEfforts.value.length) return
  selectedEffortIndex.value = index
  desiredEffortId.value = String(activeEfforts.value[index]?.id ?? '')
  emitEffortChange(index)
}

function currentEffortId() {
  if (selectedEffortIndex.value >= 0 && activeEfforts.value[selectedEffortIndex.value]) {
    return activeEfforts.value[selectedEffortIndex.value].id
  }
  return props.currentEffort || ''
}

function confirmModel(item) {
  if (!props.models.length || !item || isModelDisabled(item)) return
  emit('confirm', { model: item.id, effort: currentEffortId() })
}

function confirmHovered() {
  if (!props.models.length) return
  const hovered = props.models[hoveredIndex.value]
  const item = hovered && !isModelDisabled(hovered)
    ? hovered
    : props.models.find(candidate => !isModelDisabled(candidate))
  if (item) confirmModel(item)
}

function onKeydown(event) {
  const key = event?.key
  if (key === 'Escape') {
    event.preventDefault()
    emit('cancel')
    return
  }
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    if (!activeEfforts.value.length || activeEffortDisabled.value) return
    event.preventDefault()
    const delta = key === 'ArrowRight' ? 1 : -1
    const base = selectedEffortIndex.value >= 0
      ? selectedEffortIndex.value
      : (delta > 0 ? -1 : activeEfforts.value.length)
    const next = Math.min(Math.max(base + delta, 0), activeEfforts.value.length - 1)
    commitEffort(next)
    return
  }
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    if (!props.models.some(item => !isModelDisabled(item))) return
    event.preventDefault()
    const delta = key === 'ArrowDown' ? 1 : -1
    let next = hoveredIndex.value
    for (let count = 0; count < props.models.length; count += 1) {
      next = next < 0
        ? (delta > 0 ? 0 : props.models.length - 1)
        : (next + delta + props.models.length) % props.models.length
      if (isModelDisabled(props.models[next])) continue
      hoveredIndex.value = next
      hoveredModelId.value = String(props.models[next]?.id ?? '')
      emit('hover', props.models[next]?.id ?? '')
      break
    }
    return
  }
  if (key === 'Enter') {
    const target = event?.target
    if (target && typeof target.closest === 'function' && target.closest('.model-palette-tick')) return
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
  max-height: min(calc(100vh - 32px), 480px);
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--cc-bg-elevated);
  color: var(--cc-text);
  border: 1px solid var(--cc-border-strong);
  border-radius: 10px;
  box-shadow: 0 12px 32px var(--cc-shadow);
  padding: 10px 0;
  outline: none;
}
.model-palette-header {
  flex: 0 0 auto;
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
  flex: 0 1 auto;
  min-height: 0;
  max-height: min(44vh, 320px);
  display: flex;
  flex-direction: column;
  padding: 4px 6px;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  /* 覆盖壳层的全局 scrollbar-width/color：Chromium 一旦设置标准属性会忽略 ::-webkit-scrollbar。
     Firefox 由下方 @supports 分支改用标准属性。 */
  scrollbar-width: auto;
  scrollbar-color: auto;
}
/* 与设置页一致的细滚动条：深色主题下不使用系统亮白滚动条。
   Chromium/Electron 使用 ::-webkit-scrollbar（6px、主题色、hover 变量）；Firefox 用标准属性兜底。 */
.model-palette-list::-webkit-scrollbar { width: 6px; height: 6px; }
.model-palette-list::-webkit-scrollbar-track { background: transparent; }
.model-palette-list::-webkit-scrollbar-thumb {
  background: var(--cc-scrollbar-thumb);
  border-radius: 3px;
}
.model-palette-list::-webkit-scrollbar-thumb:hover { background: var(--cc-scrollbar-thumb-hover); }
@supports (-moz-appearance: none) {
  .model-palette-list {
    scrollbar-width: thin;
    scrollbar-color: var(--cc-scrollbar-thumb) transparent;
  }
}
.model-palette-footer {
  flex: 0 0 auto;
  position: sticky;
  bottom: 0;
  z-index: 1;
  background: var(--cc-bg-elevated);
  border-top: 1px solid var(--cc-border-light);
}
.model-palette-row {
  position: relative;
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
  transition: background-color 0.12s ease, box-shadow 0.12s ease, color 0.12s ease;
}
.model-palette-row:hover:not(:disabled),
.model-palette-row.active:not(:disabled) {
  background: color-mix(in srgb, var(--cc-bg-hover) 72%, transparent);
}
.model-palette-row.current {
  background: color-mix(in srgb, var(--cc-primary) 14%, transparent);
  box-shadow: inset 3px 0 0 var(--cc-primary);
}
.model-palette-row.current:hover:not(:disabled),
.model-palette-row.current.active:not(:disabled) {
  background: color-mix(in srgb, var(--cc-primary) 20%, transparent);
}
.model-palette-row:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--cc-primary) 65%, transparent);
  outline-offset: -2px;
}
.model-palette-row:disabled {
  cursor: not-allowed;
  opacity: 0.52;
  background: transparent;
  box-shadow: none;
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
.model-palette-disabled-badge {
  flex-shrink: 0;
  padding: 1px 5px;
  border: 1px solid var(--cc-border);
  border-radius: 4px;
  color: var(--cc-text-dim);
  background: color-mix(in srgb, var(--cc-bg-tertiary) 70%, transparent);
  font-size: 10px;
  font-weight: 400;
  line-height: 1.4;
  white-space: nowrap;
}
.model-palette-check {
  flex-shrink: 0;
  color: var(--cc-primary);
}
.model-palette-empty {
  flex: 0 0 auto;
  padding: 14px;
  text-align: center;
  font-size: 12px;
  color: var(--cc-text-muted);
}
.model-palette-effort {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 14px 4px;
}
.model-palette-effort--note {
  flex-wrap: wrap;
}
.model-palette-effort-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--cc-text-muted);
  flex-shrink: 0;
  line-height: 18px;
}
.model-palette-effort-icon {
  flex-shrink: 0;
  opacity: 0.75;
}
.model-palette-effort-note {
  font-size: 11px;
  color: var(--cc-text-dim);
  line-height: 1.4;
}
.model-palette-effort-control {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.model-palette-effort-control.disabled {
  opacity: 0.5;
}
.model-palette-slider-wrap {
  flex: 1 1 auto;
  min-width: 0;
}
.model-palette-slider-track {
  position: relative;
  height: 22px;
}
.model-palette-slider-rail,
.model-palette-slider-fill {
  position: absolute;
  left: 0;
  top: 50%;
  height: 6px;
  margin-top: -3px;
  border-radius: 999px;
  pointer-events: none;
}
.model-palette-slider-rail {
  right: 0;
  background: color-mix(in srgb, var(--cc-border) 72%, var(--cc-bg-tertiary));
  box-shadow:
    inset 0 1px 2px color-mix(in srgb, var(--cc-shadow) 70%, transparent),
    inset 0 -1px 0 color-mix(in srgb, var(--cc-bg-elevated) 55%, transparent);
}
.model-palette-slider-fill {
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--cc-primary) 72%, var(--cc-primary-hover)),
    var(--cc-primary)
  );
  box-shadow:
    inset 0 1px 0 color-mix(in srgb, var(--cc-btn-primary-text) 22%, transparent),
    0 0 0 1px color-mix(in srgb, var(--cc-primary) 14%, transparent);
  transition: width 0.08s linear;
}
.model-palette-slider {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 22px;
  margin: 0;
  padding: 0;
  border: none;
  background: transparent;
  appearance: none;
  -webkit-appearance: none;
  cursor: pointer;
  outline: none;
}
.model-palette-slider:disabled {
  cursor: not-allowed;
}
.model-palette-slider::-webkit-slider-runnable-track {
  height: 22px;
  background: transparent;
}
.model-palette-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 16px;
  height: 16px;
  margin-top: 3px;
  border-radius: 50%;
  border: 2px solid var(--cc-bg-elevated);
  background: var(--cc-primary);
  box-shadow: 0 0 0 1px var(--cc-border-strong), 0 1px 3px var(--cc-shadow);
  cursor: grab;
  transition: box-shadow 0.12s ease;
}
.model-palette-slider:hover:not(:disabled)::-webkit-slider-thumb {
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--cc-primary) 32%, transparent), 0 2px 6px var(--cc-shadow);
}
.model-palette-slider:active:not(:disabled)::-webkit-slider-thumb {
  cursor: grabbing;
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--cc-primary) 22%, transparent), 0 2px 8px var(--cc-shadow);
}
.model-palette-slider:disabled::-webkit-slider-thumb {
  background: var(--cc-text-dim);
  box-shadow: 0 0 0 1px var(--cc-border);
  cursor: not-allowed;
}
.model-palette-slider::-moz-range-track {
  height: 6px;
  background: transparent;
}
.model-palette-slider::-moz-range-thumb {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 2px solid var(--cc-bg-elevated);
  background: var(--cc-primary);
  box-shadow: 0 0 0 1px var(--cc-border-strong), 0 1px 3px var(--cc-shadow);
  cursor: grab;
  transition: box-shadow 0.12s ease;
}
.model-palette-slider:hover:not(:disabled)::-moz-range-thumb {
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--cc-primary) 32%, transparent), 0 2px 6px var(--cc-shadow);
}
.model-palette-slider:active:not(:disabled)::-moz-range-thumb {
  cursor: grabbing;
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--cc-primary) 22%, transparent), 0 2px 8px var(--cc-shadow);
}
.model-palette-slider:focus-visible::-webkit-slider-thumb {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--cc-primary) 42%, transparent), 0 2px 6px var(--cc-shadow);
}
.model-palette-slider:focus-visible::-moz-range-thumb {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--cc-primary) 42%, transparent), 0 2px 6px var(--cc-shadow);
}
.model-palette-ticks {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 2px;
  margin-top: 1px;
}
.model-palette-tick {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding: 3px 0 0;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--cc-text-dim);
  font-family: inherit;
  font-size: 10px;
  line-height: 1.2;
  cursor: pointer;
  transition: color 0.12s ease;
}
.model-palette-tick:hover:not(:disabled) {
  color: var(--cc-text-secondary);
}
.model-palette-tick-mark {
  width: 2px;
  height: 5px;
  border-radius: 1px;
  background: var(--cc-border-strong);
  transition: background-color 0.12s ease, box-shadow 0.12s ease;
}
.model-palette-tick.active {
  color: var(--cc-text-secondary);
}
.model-palette-tick.active .model-palette-tick-mark {
  background: color-mix(in srgb, var(--cc-primary) 72%, var(--cc-border-strong));
}
.model-palette-tick.current {
  color: var(--cc-primary);
  font-weight: 600;
}
.model-palette-tick.current .model-palette-tick-mark {
  width: 3px;
  height: 7px;
  background: var(--cc-primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--cc-primary) 14%, transparent);
}
.model-palette-tick:disabled {
  cursor: not-allowed;
  opacity: 0.42;
}
.model-palette-tick:focus-visible {
  outline: 1px solid var(--cc-primary);
  outline-offset: 1px;
  border-radius: 3px;
}
.model-palette-tick-label {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.model-palette-effort-value {
  flex-shrink: 0;
  min-width: 28px;
  line-height: 18px;
  text-align: right;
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
.model-palette-thinking:first-child {
  border-top: none;
  margin-top: 0;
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

@media (prefers-reduced-motion: reduce) {
  .model-palette-row,
  .model-palette-slider-fill,
  .model-palette-slider::-webkit-slider-thumb,
  .model-palette-slider::-moz-range-thumb,
  .model-palette-tick,
  .model-palette-tick-mark,
  .mini-toggle-knob {
    transition: none;
  }
}
</style>
