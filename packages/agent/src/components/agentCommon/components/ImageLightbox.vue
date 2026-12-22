<template>
  <Teleport to="body">
    <div
      v-if="activeSrc"
      class="cc-img-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="图片预览"
      @click="emit('close')"
    >
      <button
        v-if="hasMultiple"
        type="button"
        class="cc-img-lightbox-nav is-prev"
        aria-label="上一张"
        title="上一张 (←)"
        @click.stop="emit('prev')"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M15 18l-6-6 6-6" />
        </svg>
      </button>

      <div class="cc-img-lightbox-wrapper">
        <button type="button" class="cc-img-lightbox-close" :aria-label="$t('common.close')" @click.stop="emit('close')">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
        </button>
        <img :src="activeSrc" class="cc-img-lightbox-img" alt="预览" @click.stop />
        <div v-if="hasMultiple" class="cc-img-lightbox-counter" @click.stop>
          {{ activeIndex + 1 }} / {{ normalizedImages.length }}
        </div>
      </div>

      <button
        v-if="hasMultiple"
        type="button"
        class="cc-img-lightbox-nav is-next"
        aria-label="下一张"
        title="下一张 (→)"
        @click.stop="emit('next')"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M9 18l6-6-6-6" />
        </svg>
      </button>
    </div>
  </Teleport>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
  src: { type: String, default: null },
  images: { type: Array, default: () => [] },
  index: { type: Number, default: 0 },
})

const emit = defineEmits(['close', 'prev', 'next'])

const normalizedImages = computed(() => {
  const list = Array.isArray(props.images) ? props.images.filter(s => typeof s === 'string' && s) : []
  if (list.length) return list
  return props.src ? [props.src] : []
})

const hasMultiple = computed(() => normalizedImages.value.length > 1)

const activeIndex = computed(() => {
  const len = normalizedImages.value.length
  if (!len) return 0
  if (!Number.isInteger(props.index)) return 0
  return Math.min(Math.max(0, props.index), len - 1)
})

const activeSrc = computed(() => props.src || normalizedImages.value[activeIndex.value] || null)
</script>

<style>
.cc-img-lightbox {
  position: fixed;
  inset: 0;
  z-index: 99999;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 64px;
  box-sizing: border-box;
  background: var(--cc-overlay-bg);
  cursor: zoom-out;
}
.cc-img-lightbox-wrapper {
  position: relative;
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  line-height: 0;
  max-width: 100%;
}
.cc-img-lightbox-img {
  max-width: min(92vw, 1400px);
  max-height: 88vh;
  width: auto;
  height: auto;
  object-fit: contain;
  border-radius: 8px;
  box-shadow: 0 8px 40px var(--cc-shadow);
  cursor: default;
}
.cc-img-lightbox-close {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 32px;
  height: 32px;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.52);
  color: #fff;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 10;
  backdrop-filter: blur(4px);
  transition: background 0.15s, transform 0.15s;
}
.cc-img-lightbox-close:hover {
  background: rgba(0, 0, 0, 0.78);
  transform: scale(1.08);
}
.cc-img-lightbox-nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 40px;
  height: 40px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 50%;
  background: rgba(15, 23, 42, 0.62);
  color: #fff;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 10;
  backdrop-filter: blur(6px);
  transition: background 0.15s ease, transform 0.15s ease, border-color 0.15s ease;
}
.cc-img-lightbox-nav.is-prev {
  left: 16px;
}
.cc-img-lightbox-nav.is-next {
  right: 16px;
}
.cc-img-lightbox-nav:hover {
  background: rgba(15, 23, 42, 0.88);
  border-color: rgba(255, 255, 255, 0.45);
  transform: translateY(-50%) scale(1.06);
}
.cc-img-lightbox-nav:focus-visible,
.cc-img-lightbox-close:focus-visible {
  outline: 2px solid #fff;
  outline-offset: 2px;
}
.cc-img-lightbox-counter {
  margin-top: 10px;
  padding: 4px 12px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.68);
  border: 1px solid rgba(255, 255, 255, 0.18);
  color: #f8fafc;
  font-size: 12px;
  line-height: 1.4;
  user-select: none;
  backdrop-filter: blur(4px);
  cursor: default;
}
</style>
