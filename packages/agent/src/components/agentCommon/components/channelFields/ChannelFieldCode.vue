<template>
  <div class="cf-group">
    <div class="cf-label-row">
      <label class="cf-label">{{ label }}</label>
      <button
        v-if="formatLabelKey"
        type="button"
        class="cf-link cf-format"
        :disabled="disabled"
        @click="$emit('format')"
      >{{ $t(formatLabelKey) }}</button>
    </div>
    <slot />
    <textarea
      class="cf-textarea"
      :rows="rows || 8"
      :value="modelValue"
      :disabled="disabled"
      spellcheck="false"
      @input="$emit('update:modelValue', $event.target.value)"
    ></textarea>
    <div v-if="hintKey" class="setting-tip">{{ $t(hintKey) }}</div>
  </div>
</template>

<script setup>
defineProps({
  label: { type: String, default: '' },
  modelValue: { type: String, default: '' },
  hintKey: { type: String, default: '' },
  rows: { type: Number, default: 8 },
  formatLabelKey: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
})
defineEmits(['update:modelValue', 'format'])
</script>

<style scoped>
.cf-group { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.cf-label-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.cf-label { font-size: 12px; color: var(--cc-text-secondary); font-weight: 500; }
.cf-link {
  padding: 0; border: none; background: none; cursor: pointer;
  font-size: 12px; color: var(--cc-primary); white-space: nowrap;
}
.cf-link:hover:not(:disabled) { text-decoration: underline; }
.cf-link:disabled { color: var(--cc-text-dim); cursor: default; }
.cf-textarea {
  width: 100%; box-sizing: border-box; resize: vertical;
  background: var(--cc-bg-tertiary); border: 1px solid var(--cc-border); border-radius: 6px;
  padding: 8px 10px; color: var(--cc-text); font-size: 12px; line-height: 1.5; outline: none;
  font-family: 'Cascadia Code', Consolas, monospace;
  transition: border-color 0.15s;
}
.cf-textarea:focus { border-color: var(--cc-primary); background: var(--cc-bg-elevated); }
.cf-textarea:disabled { opacity: 0.55; cursor: not-allowed; }
.setting-tip { font-size: 12px; color: var(--cc-text-dim); line-height: 1.4; }
</style>
