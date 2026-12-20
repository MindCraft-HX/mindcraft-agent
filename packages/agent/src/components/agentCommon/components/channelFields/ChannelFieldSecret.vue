<template>
  <div class="cf-group">
    <div class="cf-label-row">
      <label class="cf-label">{{ label }}</label>
      <span
        v-if="hadKey"
        class="cf-key-badge"
        :class="{ 'is-replacing': hasNewValue }"
        data-testid="channel-api-key-saved"
        :title="$t('agent.apiKeyConfiguredKeep')"
      >
        <span class="cf-key-dot"></span>
        {{ hasNewValue ? $t('agent.apiKeyWillReplace') : $t('agent.apiKeyConfiguredKeep') }}
      </span>
    </div>
    <div class="cf-row">
      <input
        class="cf-input"
        :type="showKey ? 'text' : 'password'"
        :value="modelValue"
        autocomplete="new-password"
        :placeholder="placeholder || (hadKey ? $t('agent.apiKeyConfiguredKeep') : $t('agent.enterApiKey'))"
        :disabled="disabled"
        data-testid="channel-api-key"
        @input="$emit('update:modelValue', $event.target.value)"
      />
      <button
        class="cf-eye"
        type="button"
        :disabled="disabled"
        :title="$t(showKey ? 'common.hide' : 'common.show')"
        @click="showKey = !showKey"
      >{{ $t(showKey ? 'common.hide' : 'common.show') }}</button>
    </div>
    <div v-if="hint || hintKey || applyUrl" class="setting-tip cf-hint-row">
      <span v-if="hint || hintKey">{{ hint || $t(hintKey) }}</span>
      <a
        v-if="applyUrl"
        class="cf-link"
        :href="applyUrl"
        target="_blank"
        rel="noopener"
        @click="$emit('apply', $event)"
      >{{ $t(applyLabelKey || 'settings.applyApiKey') }}</a>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'

const props = defineProps({
  label: { type: String, default: 'API Key' },
  modelValue: { type: String, default: '' },
  hintKey: { type: String, default: '' },
  hint: { type: String, default: '' },
  applyUrl: { type: String, default: '' },
  applyLabelKey: { type: String, default: '' },
  placeholder: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
  hadKey: { type: Boolean, default: false },
})
defineEmits(['update:modelValue', 'apply'])

const showKey = ref(false)
const hasNewValue = computed(() => String(props.modelValue || '').trim().length > 0)
</script>

<style scoped>
.cf-group { display: flex; flex-direction: column; gap: 4px; }
.cf-label-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-width: 0; }
.cf-label { font-size: 12px; color: var(--cc-text-secondary); font-weight: 500; }
.cf-key-badge {
  display: inline-flex; align-items: center; gap: 5px;
  height: 18px; padding: 0 7px; border-radius: 999px;
  background: var(--cc-success-bg); color: var(--cc-success);
  font-size: 11px; font-weight: 600; white-space: nowrap;
}
.cf-key-badge.is-replacing { background: var(--cc-warning-bg); color: var(--cc-warning); }
.cf-key-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; flex-shrink: 0; }
.cf-row { display: flex; gap: 6px; }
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
.cf-eye {
  min-width: 42px; border-radius: 6px; background: var(--cc-bg-input); border: 1px solid var(--cc-border-strong);
  color: var(--cc-text-dim); cursor: pointer; font-size: 12px; flex-shrink: 0; padding: 0 8px;
  font-family: inherit;
}
.cf-eye:hover:not(:disabled) { background: var(--cc-bg-hover); }
.cf-eye:disabled { opacity: 0.55; cursor: not-allowed; }
.setting-tip { font-size: 12px; color: var(--cc-text-dim); line-height: 1.4; }
.cf-hint-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
.cf-link {
  color: var(--cc-primary); text-decoration: none; white-space: nowrap;
}
.cf-link:hover { text-decoration: underline; }
</style>
