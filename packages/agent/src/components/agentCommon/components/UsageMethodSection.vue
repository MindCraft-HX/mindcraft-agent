<template>
  <section v-if="enabled" class="settings-section usage-method-section">
    <div class="settings-section-title">{{ $t(titleKey) }}</div>
    <div class="theme-options theme-options--lead">
      <button
        type="button"
        class="theme-option usage-method-option"
        :class="{ active: modelValue === 'account' }"
        :disabled="disabled"
        data-mode="account"
        @click="select('account')"
      >{{ $t(accountKey) }}</button>
      <button
        type="button"
        class="theme-option usage-method-option"
        :class="{ active: modelValue === 'apiKey' }"
        :disabled="disabled"
        data-mode="apiKey"
        @click="select('apiKey')"
      >{{ $t(apiKeyKey) }}</button>
    </div>
    <slot v-if="modelValue === 'account'" name="account"></slot>
    <slot v-else-if="modelValue === 'apiKey'" name="api-key"></slot>
  </section>
</template>

<script setup>
const props = defineProps({
  enabled: { type: Boolean, default: true },
  modelValue: { type: String, default: 'apiKey' },
  titleKey: { type: String, default: 'agent.usageMethod' },
  accountKey: { type: String, default: 'agent.accountLogin' },
  apiKeyKey: { type: String, default: 'agent.apiKeyChannels' },
  disabled: { type: Boolean, default: false },
})

const emit = defineEmits(['update:modelValue', 'change'])

function select(mode) {
  if (props.disabled || mode === props.modelValue) return
  emit('update:modelValue', mode)
  emit('change', mode)
}
</script>

<style lang="scss" scoped>
@use '../styles/settings-page';

.usage-method-option:disabled { opacity: 0.45; cursor: not-allowed; }
</style>
