<template>
  <section v-if="enabled && $slots.default" class="settings-section settings-options-section">
    <div class="settings-section-title">{{ $t(titleKey) }}</div>
    <slot></slot>
  </section>
</template>

<script setup>
defineProps({
  enabled: { type: Boolean, default: true },
  titleKey: { type: String, default: 'settings.sectionOptions' },
})
</script>

<style lang="scss" scoped>
@use '../styles/settings-page';
</style>
