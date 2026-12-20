<template>
  <div class="cf-group">
    <label class="cf-label">{{ label }}</label>
    <div class="cf-row">
      <input
        class="cf-input"
        :type="showKey ? 'text' : 'password'"
        :value="modelValue"
        autocomplete="new-password"
        :placeholder="placeholder || $t('agent.enterApiKey')"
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
import { ref } from 'vue'

defineProps({
  label: { type: String, default: 'API Key' },
  modelValue: { type: String, default: '' },
  hintKey: { type: String, default: '' },
  hint: { type: String, default: '' },
  applyUrl: { type: String, default: '' },
  applyLabelKey: { type: String, default: '' },
  placeholder: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
})
defineEmits(['update:modelValue', 'apply'])

// 输入框里始终是真实值（已存渠道来自完整行的 key），默认 password 显示为掩码圆点，点“显示”切明文。
const showKey = ref(false)
</script>

<style scoped>
.cf-group { display: flex; flex-direction: column; gap: 5px; }
.cf-label { font-size: 12px; color: var(--cc-text-secondary); font-weight: 500; }
.cf-row { display: flex; gap: 6px; }
.cf-input {
  width: 100%; box-sizing: border-box;
  background: var(--cc-bg-tertiary); border: 1px solid var(--cc-border); border-radius: 6px;
  padding: 7px 10px; color: var(--cc-text); font-size: 13px; outline: none;
  font-family: 'Cascadia Code', Consolas, monospace;
  transition: border-color 0.15s;
}
.cf-input:focus { border-color: var(--cc-primary); background: var(--cc-bg-elevated); }
.cf-input::placeholder { color: var(--cc-text-faint); }
.cf-input:disabled { opacity: 0.55; cursor: not-allowed; }
.cf-eye {
  min-width: 44px; border-radius: 6px; background: var(--cc-bg-input); border: 1px solid var(--cc-border-strong);
  color: var(--cc-text-dim); cursor: pointer; font-size: 13px; flex-shrink: 0; padding: 0 8px;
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
