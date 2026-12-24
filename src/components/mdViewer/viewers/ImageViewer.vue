<template>
  <div class="viewer-image">
    <div v-if="imageUrl" class="image-toolbar">
      <div class="image-meta" :title="filePath">
        <span v-if="naturalWidth && naturalHeight">{{ naturalWidth }} × {{ naturalHeight }} px</span>
        <span v-if="formattedSize">{{ formattedSize }}</span>
      </div>
      <div class="image-zoom-controls" role="group" :aria-label="tWithFallback('doc.zoomActual', '图片缩放', 'Image zoom')">
        <button
          type="button"
          :disabled="!fitMode && zoom <= MIN_ZOOM"
          :title="tWithFallback('doc.zoomOut', '缩小', 'Zoom out')"
          :aria-label="tWithFallback('doc.zoomOut', '缩小', 'Zoom out')"
          @click="stepZoom(-ZOOM_STEP)"
        >−</button>
        <span class="image-zoom-value">{{ fitMode ? tWithFallback('doc.zoomFit', '适应窗口', 'Fit') : `${Math.round(zoom * 100)}%` }}</span>
        <button
          type="button"
          :disabled="!fitMode && zoom >= MAX_ZOOM"
          :title="tWithFallback('doc.zoomIn', '放大', 'Zoom in')"
          :aria-label="tWithFallback('doc.zoomIn', '放大', 'Zoom in')"
          @click="stepZoom(ZOOM_STEP)"
        >+</button>
        <button
          type="button"
          class="image-zoom-text"
          :class="{ 'is-active': fitMode }"
          @click="fitToWindow"
        >{{ tWithFallback('doc.zoomFit', '适应窗口', 'Fit') }}</button>
        <button
          type="button"
          class="image-zoom-text"
          :class="{ 'is-active': !fitMode && zoom === 1 }"
          :title="tWithFallback('doc.zoomActual', '原始像素', 'Actual size')"
          @click="showActualSize"
        >1:1</button>
      </div>
    </div>

    <div
      v-if="imageUrl"
      class="image-stage"
      :class="{ 'is-fit': fitMode }"
      @wheel.ctrl.prevent="onStageWheel"
    >
      <img
        v-show="!renderFailed"
        class="image-display"
        :class="{ 'is-fit': fitMode }"
        :src="imageUrl"
        :alt="name"
        :style="imageStyle"
        draggable="false"
        @load="onImageLoad"
        @error="onImageError"
        @dblclick.stop="toggleFitActual"
      />
      <div v-if="renderFailed" class="image-message">
        {{ tWithFallback('doc.imageBroken', '图片加载失败，文件可能已损坏或格式不受支持。', 'The image could not be loaded. It may be damaged or use an unsupported format.') }}
      </div>
    </div>
    <div v-else class="image-stage image-stage--empty">
      <div class="image-message">
        {{ tWithFallback('doc.imageEmpty', '图片内容不可用。', 'Image content is unavailable.') }}
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { resolveMarkdownImageSrc } from '@/utils/MarkdownIt.js'

const MIN_ZOOM = 0.25
const MAX_ZOOM = 4
const ZOOM_STEP = 0.25
const IMAGE_MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
}

const props = defineProps({
  binary: { type: [Uint8Array, Object, Array], default: null },
  filePath: { type: String, default: '' },
  name: { type: String, default: '' },
  ext: { type: String, default: '' },
  size: { type: Number, default: 0 },
  mimeType: { type: String, default: '' },
})

const { t, te, locale } = useI18n()
const imageUrl = ref('')
const naturalWidth = ref(0)
const naturalHeight = ref(0)
const renderFailed = ref(false)
const fitMode = ref(true)
const zoom = ref(1)
let objectUrl = ''

function tWithFallback(key, zhFallback, enFallback) {
  if (typeof te === 'function' && te(key)) return t(key)
  const resolved = t(key)
  if (resolved && resolved !== key) return resolved
  return String(locale?.value || locale || '').toLowerCase().startsWith('zh') ? zhFallback : enFallback
}

function revokeObjectUrl() {
  if (!objectUrl) return
  URL.revokeObjectURL(objectUrl)
  objectUrl = ''
}

function toBytes(raw) {
  if (!raw) return null
  try {
    const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw.data || raw)
    return bytes.byteLength ? bytes : null
  } catch (_) {
    return null
  }
}

function resolveMimeType() {
  const ext = String(props.ext || props.name.split('.').pop() || '').toLowerCase().replace(/^\./, '')
  const declared = String(props.mimeType || '').toLowerCase()
  if (declared.startsWith('image/') && declared !== 'image/jpg') return declared
  return IMAGE_MIME_BY_EXT[ext] || 'image/png'
}

function updateImageSource() {
  revokeObjectUrl()
  imageUrl.value = ''
  naturalWidth.value = 0
  naturalHeight.value = 0
  renderFailed.value = false
  fitMode.value = true
  zoom.value = 1

  const bytes = toBytes(props.binary)
  if (bytes) {
    objectUrl = URL.createObjectURL(new Blob([bytes], { type: resolveMimeType() }))
    imageUrl.value = objectUrl
    return
  }
  if (props.filePath) imageUrl.value = resolveMarkdownImageSrc(props.filePath)
}

watch(
  () => [props.binary, props.filePath, props.mimeType, props.ext, props.name],
  updateImageSource,
  { immediate: true },
)
onBeforeUnmount(revokeObjectUrl)

const formattedSize = computed(() => {
  const bytes = Number(props.size || toBytes(props.binary)?.byteLength || 0)
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = units[0]
  for (let index = 1; index < units.length && value >= 1024; index += 1) {
    value /= 1024
    unit = units[index]
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${unit}`
})

const imageStyle = computed(() => {
  if (fitMode.value) return {}
  if (!naturalWidth.value) return { maxWidth: 'none', maxHeight: 'none' }
  return {
    width: `${Math.max(1, Math.round(naturalWidth.value * zoom.value))}px`,
    maxWidth: 'none',
    maxHeight: 'none',
  }
})

function onImageLoad(event) {
  naturalWidth.value = event.target.naturalWidth || 0
  naturalHeight.value = event.target.naturalHeight || 0
  renderFailed.value = false
}

function onImageError() {
  naturalWidth.value = 0
  naturalHeight.value = 0
  renderFailed.value = true
}

function clampZoom(value) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value))
}

function stepZoom(delta) {
  const current = fitMode.value ? 1 : zoom.value
  fitMode.value = false
  zoom.value = clampZoom(Math.round((current + delta) * 100) / 100)
}

function fitToWindow() {
  fitMode.value = true
  zoom.value = 1
}

function showActualSize() {
  fitMode.value = false
  zoom.value = 1
}

function toggleFitActual() {
  if (fitMode.value) showActualSize()
  else fitToWindow()
}

function onStageWheel(event) {
  stepZoom(event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP)
}
</script>

<style scoped>
.viewer-image {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
  height: 100%;
  min-height: 420px;
  color: var(--doc-text, #0f172a);
}

.image-toolbar {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 36px;
  padding: 6px 8px 6px 12px;
  box-sizing: border-box;
  border: 1px solid var(--doc-line, #dbe4f0);
  border-radius: 12px;
  background: var(--doc-bg, #f8fafc);
}

.image-meta {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  overflow: hidden;
  color: var(--doc-muted, #64748b);
  font-size: 12px;
  white-space: nowrap;
}

.image-zoom-controls {
  display: flex;
  flex: none;
  align-items: center;
  gap: 4px;
}

.image-zoom-controls button {
  min-width: 28px;
  height: 28px;
  padding: 0 7px;
  border: 1px solid var(--doc-line, #dbe4f0);
  border-radius: 7px;
  color: var(--doc-text, #0f172a);
  background: var(--doc-paper, #fff);
  font: inherit;
  font-size: 14px;
  cursor: pointer;
}

.image-zoom-controls button:hover:not(:disabled),
.image-zoom-controls button.is-active {
  color: var(--doc-accent, #2563eb);
  border-color: var(--doc-accent, #2563eb);
  background: var(--doc-hover, #eff6ff);
}

.image-zoom-controls button:disabled {
  opacity: 0.42;
  cursor: default;
}

.image-zoom-controls .image-zoom-text {
  font-size: 12px;
}

.image-zoom-value {
  min-width: 52px;
  color: var(--doc-muted, #64748b);
  font-size: 12px;
  text-align: center;
  user-select: none;
}

.image-stage {
  display: flex;
  flex: 1;
  min-height: 360px;
  padding: 24px;
  box-sizing: border-box;
  overflow: auto;
  border: 1px solid var(--doc-line, #dbe4f0);
  border-radius: 14px;
  background-color: var(--doc-paper, #fff);
  background-image:
    linear-gradient(45deg, var(--doc-line, #e2e8f0) 25%, transparent 25%),
    linear-gradient(-45deg, var(--doc-line, #e2e8f0) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, var(--doc-line, #e2e8f0) 75%),
    linear-gradient(-45deg, transparent 75%, var(--doc-line, #e2e8f0) 75%);
  background-size: 16px 16px;
  background-position: 0 0, 0 8px, 8px -8px, -8px 0;
}

.image-display {
  flex: none;
  width: auto;
  height: auto;
  margin: auto;
  object-fit: contain;
  filter: drop-shadow(0 0 1px rgba(0, 0, 0, 0.12));
  cursor: zoom-in;
  user-select: none;
}

.image-display.is-fit {
  max-width: 100%;
  max-height: calc(100vh - 210px);
  cursor: zoom-in;
}

.image-display:not(.is-fit) {
  cursor: zoom-out;
}

.image-stage--empty {
  align-items: center;
  justify-content: center;
}

.image-message {
  max-width: 520px;
  margin: auto;
  padding: 24px;
  box-sizing: border-box;
  border-radius: 10px;
  color: var(--doc-muted, #64748b);
  background: var(--doc-paper, #fff);
  font-size: 13px;
  line-height: 1.7;
  text-align: center;
}

@media (max-width: 720px) {
  .image-toolbar {
    align-items: flex-start;
    flex-direction: column;
    gap: 8px;
  }

  .image-zoom-controls {
    width: 100%;
    justify-content: flex-end;
  }
}
</style>
