<template>
  <div class="cf-group" :class="{ 'is-disabled': disabled }" :aria-disabled="disabled ? 'true' : null">
    <div class="cf-label-row">
      <label class="cf-label">
        {{ label }}<span v-if="optional" class="cf-hint">{{ $t('settings.optional') }}</span>
      </label>
      <slot name="action" />
    </div>
    <ApiBaseInput
      class="setting-base"
      :model-value="modelValue"
      :agent-type="apiBaseType"
      :api-format="apiFormat || ''"
      input-class="setting-input"
      :placeholder="placeholder || ''"
      @update:model-value="$emit('update:modelValue', String($event || ''))"
      @preset-selected="$emit('preset-selected', $event)"
    />
    <div v-if="hint || hintKey" class="setting-tip">{{ hint || $t(hintKey) }}</div>
  </div>
</template>

<script setup>
import ApiBaseInput from '../ApiBaseInput.vue'

defineProps({
  label: { type: String, default: '' },
  modelValue: { type: String, default: '' },
  apiBaseType: { type: String, default: '' },
  apiFormat: { type: String, default: '' },
  placeholder: { type: String, default: '' },
  hintKey: { type: String, default: '' },
  hint: { type: String, default: '' },
  optional: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
})
defineEmits(['update:modelValue', 'preset-selected'])
</script>

<style scoped>
.cf-group { display: flex; flex-direction: column; gap: 4px; }
.cf-group.is-disabled { opacity: 0.6; pointer-events: none; }
.cf-label-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.cf-label { font-size: 12px; color: var(--cc-text-secondary); font-weight: 500; }
.cf-hint { margin-left: 4px; color: var(--cc-text-dim); font-weight: 400; }
.setting-tip { font-size: 12px; color: var(--cc-text-dim); line-height: 1.4; }
.setting-base :deep(.api-base-input__field) {
  padding: 6px 36px 6px 10px;
  border-color: var(--cc-border);
  background-color: var(--cc-bg-tertiary);
  font-family: 'Cascadia Code', Consolas, monospace;
}
.setting-base :deep(.api-base-input__field:focus) {
  border-color: var(--cc-primary);
  background-color: var(--cc-bg-elevated);
}
.setting-base :deep(.api-base-input__toggle) { border-left-color: var(--cc-border); background: var(--cc-bg-tertiary); }
.setting-base :deep(.api-base-input__toggle:hover) { background: var(--cc-bg-hover); }
</style>
