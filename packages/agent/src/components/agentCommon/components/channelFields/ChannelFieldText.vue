<template>
  <div class="cf-group">
    <div class="cf-label-row">
      <label class="cf-label">
        {{ label }}<span v-if="required" class="cf-required">*</span>
      </label>
      <slot name="action" />
    </div>
    <input
      class="cf-input"
      type="text"
      :value="modelValue"
      :placeholder="placeholder || ''"
      :disabled="disabled"
      :data-testid="testId || null"
      @input="$emit('update:modelValue', $event.target.value)"
    />
    <div v-if="hint || hintKey" class="setting-tip">{{ hint || $t(hintKey) }}</div>
  </div>
</template>

<script setup>
defineProps({
  label: { type: String, default: '' },
  modelValue: { type: String, default: '' },
  placeholder: { type: String, default: '' },
  hint: { type: String, default: '' },
  hintKey: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
  testId: { type: String, default: '' },
  required: { type: Boolean, default: false },
})
defineEmits(['update:modelValue'])
</script>

<style scoped>
.cf-group { display: flex; flex-direction: column; gap: 4px; }
.cf-label-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.cf-label { font-size: 12px; color: var(--cc-text-secondary); font-weight: 500; }
.cf-required { margin-left: 2px; color: var(--cc-error); }
.cf-input {
  width: 100%; box-sizing: border-box;
  background: var(--cc-bg-tertiary); border: 1px solid var(--cc-border); border-radius: 6px;
  padding: 6px 10px; color: var(--cc-text); font-size: 13px; outline: none;
  font-family: 'Cascadia Code', Consolas, monospace;
  transition: border-color 0.15s;
}
.cf-input:focus { border-color: var(--cc-primary); background: var(--cc-bg-elevated); }
.cf-input::placeholder { color: var(--cc-text-faint); }
.cf-input:disabled { opacity: 0.55; cursor: not-allowed; }
.setting-tip { font-size: 12px; color: var(--cc-text-dim); line-height: 1.4; }
</style>
