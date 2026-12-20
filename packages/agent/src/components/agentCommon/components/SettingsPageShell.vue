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

/* 总设置框的滚动容器（shared-settings-body / 标签条）在本组件之外；在设置页挂载期间统一换成
   细、低调、跟随主题的滚动条，避免 Chromium 默认的亮白色滚动条。 */
:global(.shared-settings-body),
:global(.shared-settings-tabs-scroll) {
  scrollbar-width: thin;
  scrollbar-color: var(--cc-scrollbar-thumb) transparent;
}
:global(.shared-settings-body::-webkit-scrollbar),
:global(.shared-settings-tabs-scroll::-webkit-scrollbar) { width: 6px; height: 6px; }
:global(.shared-settings-body::-webkit-scrollbar-track),
:global(.shared-settings-tabs-scroll::-webkit-scrollbar-track) { background: transparent; }
:global(.shared-settings-body::-webkit-scrollbar-thumb),
:global(.shared-settings-tabs-scroll::-webkit-scrollbar-thumb) {
  background: var(--cc-scrollbar-thumb);
  border-radius: 3px;
}
:global(.shared-settings-body::-webkit-scrollbar-thumb:hover),
:global(.shared-settings-tabs-scroll::-webkit-scrollbar-thumb:hover) {
  background: var(--cc-scrollbar-thumb-hover);
}
</style>
