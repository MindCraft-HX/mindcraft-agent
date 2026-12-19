<template>
  <div class="settings-overlay" :class="{ 'settings-overlay--embedded': embedded }">
    <div class="settings-panel">
      <div v-if="headerVisible" class="settings-header">
        <span>{{ $t(titleKey) }}</span>
        <slot name="header-actions"></slot>
        <button type="button" class="settings-close" @click="$emit('close')">×</button>
      </div>
      <slot></slot>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
  embedded: { type: Boolean, default: false },
  titleKey: { type: String, default: 'nav.settings' },
  showHeader: { type: Boolean, default: null },
})

defineEmits(['close'])

const headerVisible = computed(() => (props.showHeader === null ? !props.embedded : props.showHeader))
</script>

<style lang="scss" scoped>
@use '../styles/settings-page';
</style>
