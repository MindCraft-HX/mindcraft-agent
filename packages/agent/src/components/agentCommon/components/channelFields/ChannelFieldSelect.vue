<template>
  <div class="cf-group" :class="{ 'is-inline': inline }">
    <label v-if="label" class="cf-label" :for="selectId">{{ label }}</label>
    <div class="cf-select-wrap">
      <select
        :id="selectId"
        class="cf-select"
        :value="modelValue"
        :disabled="disabled"
        :data-testid="testId || null"
        @change="$emit('update:modelValue', $event.target.value)"
      >
        <option v-if="placeholder" value="">{{ placeholder }}</option>
        <option v-for="option in normalizedOptions" :key="option.id" :value="option.id">
          {{ option.labelKey ? $t(option.labelKey) : option.label }}
        </option>
      </select>
    </div>
    <div v-if="hint" class="setting-tip">{{ hint }}</div>
  </div>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
  label: { type: String, default: '' },
  modelValue: { type: [String, Number], default: '' },
  options: { type: Array, default: () => [] },
  placeholder: { type: String, default: '' },
  hint: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
  testId: { type: String, default: '' },
  inline: { type: Boolean, default: false },
})
defineEmits(['update:modelValue'])

const selectId = computed(() => props.testId || undefined)
const normalizedOptions = computed(() => (Array.isArray(props.options) ? props.options : [])
  .filter(option => option != null)
  .map(option => {
    if (typeof option === 'string') return { id: option, label: option, labelKey: '' }
    const id = option.id ?? option.value ?? ''
    return {
      id,
      label: String(option.name ?? option.label ?? id),
      labelKey: option.labelKey || '',
    }
  })
  .filter(option => option.id !== '' && option.id != null))
</script>

<style scoped>
.cf-group { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.cf-group.is-inline { flex-direction: row; align-items: center; gap: 8px; }
.cf-group.is-inline .cf-label { white-space: nowrap; }
.cf-group.is-inline .cf-select-wrap { width: 220px; }
.cf-label { font-size: 12px; color: var(--cc-text-secondary); font-weight: 500; }
.cf-group.is-inline .cf-label { color: var(--cc-text-dim); font-weight: 400; }
.cf-select-wrap { position: relative; width: 100%; }
.cf-select {
  width: 100%; height: 28px; box-sizing: border-box; border-radius: 6px;
  border: 1px solid var(--cc-border-strong); background: var(--cc-bg-tertiary);
  color: var(--cc-text); font-size: 12px; font-family: inherit; outline: none;
  padding: 0 28px 0 8px; cursor: pointer; appearance: none; -webkit-appearance: none;
  background-image: linear-gradient(45deg, transparent 50%, var(--cc-text-dim) 50%),
    linear-gradient(135deg, var(--cc-text-dim) 50%, transparent 50%);
  background-position: calc(100% - 14px) calc(50% - 1px), calc(100% - 10px) calc(50% - 1px);
  background-size: 4px 4px, 4px 4px;
  background-repeat: no-repeat;
}
.cf-select:focus { border-color: var(--cc-primary); background-color: var(--cc-bg-elevated); }
.cf-select:disabled { opacity: 0.55; cursor: not-allowed; }
.cf-select option { background: var(--cc-bg-secondary); color: var(--cc-text); }
.setting-tip { font-size: 12px; color: var(--cc-text-dim); line-height: 1.4; }
</style>
