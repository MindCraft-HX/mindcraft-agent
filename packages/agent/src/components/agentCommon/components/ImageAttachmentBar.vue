<template>
  <div v-if="images?.length" class="cc-imgbar" role="list">
    <template v-for="(img, i) in images" :key="i">
      <!-- 图片：56×56 圆角缩略图 + 悬停毛玻璃关闭钮 -->
      <div v-if="img.isImage" class="img-wrap" role="listitem">
        <button
          type="button"
          class="img-preview-btn"
          :title="img.name || $t('agent.clickViewLarge')"
          :aria-label="img.name || $t('agent.clickViewLarge')"
          @click="onPreviewImage(i)"
        >
          <img :src="img.dataUrl" class="img-thumb" alt="" />
        </button>
        <button
          class="img-rm"
          type="button"
          :aria-label="$t('common.delete')"
          :title="$t('common.delete')"
          @click.stop="emit('remove', i)"
        >
          <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
            <path d="M3 3l6 6M9 3L3 9" />
          </svg>
        </button>
      </div>
      <!-- 非图片文件：精致文件胶囊 -->
      <div v-else class="file-badge" role="listitem">
        <span class="file-icon" aria-hidden="true">📄</span>
        <span class="file-meta">
          <span class="file-name" :title="img.name">{{ img.name }}</span>
          <span v-if="img.size" class="file-size">{{ formatSize(img.size) }}</span>
        </span>
        <button
          class="file-rm"
          type="button"
          :aria-label="$t('common.delete')"
          :title="$t('common.delete')"
          @click.stop="emit('remove', i)"
        >
          <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
            <path d="M3 3l6 6M9 3L3 9" />
          </svg>
        </button>
      </div>
    </template>
  </div>
</template>

<script setup>
const props = defineProps({
  images: { type: Array, default: () => [] },
})

const emit = defineEmits(['preview', 'remove'])

function onPreviewImage(itemIndex) {
  const target = props.images?.[itemIndex]
  if (!target?.dataUrl) return
  const gallery = []
  let activeGalleryIndex = 0
  for (let i = 0; i < props.images.length; i++) {
    const entry = props.images[i]
    if (entry?.isImage && entry.dataUrl) {
      if (i === itemIndex) activeGalleryIndex = gallery.length
      gallery.push(entry.dataUrl)
    }
  }
  emit('preview', {
    src: target.dataUrl,
    images: gallery,
    index: activeGalleryIndex,
  })
}

function formatSize(bytes) {
  if (!bytes) return ''
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1048576).toFixed(1) + ' MB'
}
</script>

<style scoped>
.cc-imgbar {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  box-sizing: border-box;
  padding: 2px 2px 8px;
  margin-bottom: 2px;
  border-bottom: 1px solid color-mix(in srgb, var(--cc-border) 65%, transparent);
  overflow-x: auto;
  flex-shrink: 0;
  scrollbar-width: thin;
}

.img-wrap {
  position: relative;
  width: 56px;
  height: 56px;
  flex-shrink: 0;
  border-radius: 8px;
}

.img-preview-btn {
  display: block;
  width: 56px;
  height: 56px;
  padding: 0;
  margin: 0;
  border: 1px solid var(--cc-border-strong, var(--cc-border));
  border-radius: 8px;
  overflow: hidden;
  background: var(--cc-bg-tertiary);
  cursor: zoom-in;
  box-sizing: border-box;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, transform 0.15s ease;
}

.img-wrap:hover .img-preview-btn,
.img-preview-btn:focus-visible {
  border-color: var(--cc-primary);
  box-shadow: 0 2px 8px var(--cc-shadow-light, rgba(0, 0, 0, 0.18));
}

.img-preview-btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--cc-primary) 55%, transparent);
  outline-offset: 1px;
}

.img-thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

/* 悬停/聚焦才浮现的毛玻璃关闭圆钮（内嵌右上角，彻底消除常驻红点与滚动容器边缘裁切） */
.img-rm {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 18px;
  height: 18px;
  padding: 0;
  border-radius: 50%;
  background: rgba(15, 23, 42, 0.72);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  color: #fff;
  border: 1px solid rgba(255, 255, 255, 0.24);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  pointer-events: none;
  transform: scale(0.88);
  transition: opacity 0.14s ease, transform 0.14s ease, background 0.14s ease, border-color 0.14s ease;
}

.img-wrap:hover .img-rm,
.img-wrap:focus-within .img-rm,
.img-rm:focus-visible {
  opacity: 1;
  pointer-events: auto;
  transform: scale(1);
}

.img-rm:hover {
  background: var(--cc-error, #e05252);
  border-color: transparent;
}

.img-rm:focus-visible {
  outline: 2px solid var(--cc-primary);
  outline-offset: 1px;
}

/* 精致文件胶囊 */
.file-badge {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 42px;
  padding: 0 8px 0 10px;
  background: var(--cc-bg-tertiary);
  border: 1px solid var(--cc-border);
  border-radius: 8px;
  flex-shrink: 0;
  max-width: 210px;
  box-sizing: border-box;
  transition: border-color 0.15s ease;
}

.file-badge:hover,
.file-badge:focus-within {
  border-color: var(--cc-border-strong, var(--cc-primary));
}

.file-icon {
  font-size: 15px;
  line-height: 1;
  flex-shrink: 0;
}

.file-meta {
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-width: 0;
  gap: 1px;
}

.file-name {
  font-size: 11.5px;
  line-height: 1.25;
  color: var(--cc-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-size {
  font-size: 10px;
  line-height: 1.2;
  color: var(--cc-text-dim);
  flex-shrink: 0;
}

.file-rm {
  width: 18px;
  height: 18px;
  padding: 0;
  margin-left: 2px;
  border-radius: 50%;
  border: none;
  background: transparent;
  color: var(--cc-text-muted);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.14s ease, background 0.14s ease, color 0.14s ease;
}

.file-badge:hover .file-rm,
.file-badge:focus-within .file-rm,
.file-rm:focus-visible {
  opacity: 1;
  pointer-events: auto;
}

.file-rm:hover {
  background: color-mix(in srgb, var(--cc-error) 18%, transparent);
  color: var(--cc-error);
}

.file-rm:focus-visible {
  outline: 2px solid var(--cc-primary);
  outline-offset: 1px;
}
</style>
