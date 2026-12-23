<template>
  <div
    class="side-ask-composer"
    :class="{ 'is-dragging': dragging }"
    @dragover.prevent="onDragOver"
    @dragleave="onDragLeave"
    @drop.prevent="onDrop"
  >
    <div class="side-ask-inner">
      <!-- Subtle continuation / non-blocking status bar -->
      <div class="side-ask-meta-bar">
        <div class="side-ask-meta-left">
          <span v-if="linkedThreadId" class="side-ask-badge is-linked" :title="linkedThreadTitle || $t('sideAsk.continuingTopic')">
            <span class="side-ask-dot"></span>
            {{ $t('sideAsk.continuingTopic') }}
          </span>
          <span v-else class="side-ask-badge">
            {{ $t('sideAsk.contextReadyHint') }}
          </span>
          <span v-if="mainThinking" class="side-ask-running-tag">
            {{ $t('sideAsk.nonBlockingHint') }}
          </span>
        </div>
        <button
          v-if="linkedThreadId"
          type="button"
          class="side-ask-new-topic-btn"
          :title="$t('sideAsk.newTopicTitle')"
          @click="$emit('new-topic')"
        >
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
            <path d="M8 3v10M3 8h10" />
          </svg>
          <span>{{ $t('sideAsk.newTopic') }}</span>
        </button>
      </div>

      <!-- Optional selection quote card -->
      <div v-if="quoteText" class="side-ask-quote">
        <div class="side-ask-quote-body">
          <span class="side-ask-quote-label">{{ $t('sideAsk.quoteLabel') }}</span>
          <p class="side-ask-quote-text">{{ quoteText }}</p>
        </div>
        <button
          type="button"
          class="side-ask-quote-clear"
          :title="$t('common.close')"
          @click="$emit('clear-quote')"
        >×</button>
      </div>

      <!-- Main input box -->
      <div class="side-ask-box">
        <ImageAttachmentBar
          :images="pendingImages"
          @preview="payload => $emit('preview-image', payload)"
          @remove="idx => removeAt(idx)"
        />
        <div class="side-ask-editor-row">
          <textarea
            ref="textareaRef"
            v-model="inputText"
            class="side-ask-textarea"
            :placeholder="$t('sideAsk.placeholder')"
            :disabled="!hasActiveTab"
            rows="1"
            @input="onInput"
            @keydown="onKeydown"
            @compositionstart="isComposing = true"
            @compositionend="onCompositionEnd"
            @paste="onPaste($event)"
          ></textarea>
          <div class="side-ask-actions">
            <button
              type="button"
              class="side-ask-attach-btn"
              :disabled="!hasActiveTab"
              :title="$t('sideAsk.attachImage')"
              @click="openFilePicker"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"/>
              </svg>
            </button>
            <VoiceMicButton
              :dictation="voiceDictation"
              :disabled="!hasActiveTab"
            />
            <button
              type="button"
              class="side-ask-send-btn"
              :disabled="!canSend"
              :title="$t('sideAsk.sendTitle')"
              @click="doSend"
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
                <path d="M15.964.686a.5.5 0 00-.65-.65L.767 5.855H.766l-.452.18a.5.5 0 00-.082.887l.41.26.001.002 4.995 3.178 3.178 4.995.002.002.26.41a.5.5 0 00.886-.083l6-15Zm-1.833 1.89L6.637 10.07l-.215-.338a.5.5 0 00-.154-.154l-.338-.215 7.494-7.494 1.178-.471-.47 1.178z"/>
              </svg>
            </button>
          </div>
        </div>
      </div>

      <input
        ref="fileInputRef"
        type="file"
        accept="image/*"
        multiple
        style="display: none"
        @change="onFileSelected"
      />
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import ImageAttachmentBar from './ImageAttachmentBar.vue'
import VoiceMicButton from './VoiceMicButton.vue'
import { createScopedDraftStore, useImageAttachments } from '../composables/useImageAttachments.js'
import { useTextareaAutosize } from '../composables/useTextareaAutosize.js'
import { useVoiceDictation } from '../composables/useVoiceDictation.js'
import { useAppPreferencesStore } from '../../../stores/useAppPreferencesStore.js'
import { shouldTriggerSendOnKeydown } from '../../../settings/appPreferences.mjs'

defineOptions({ name: 'SideAskComposer' })

const props = defineProps({
  scopeKey: { type: String, default: '' },
  hasActiveTab: { type: Boolean, default: false },
  active: { type: Boolean, default: true },
  mainThinking: { type: Boolean, default: false },
  quoteText: { type: String, default: '' },
  linkedThreadId: { type: String, default: '' },
  linkedThreadTitle: { type: String, default: '' },
})

const emit = defineEmits(['send', 'clear-quote', 'new-topic', 'preview-image'])

const appPrefs = useAppPreferencesStore()
const textareaRef = ref(null)
const fileInputRef = ref(null)
const textDraftStore = createScopedDraftStore({
  getScopeKey: () => props.scopeKey,
  createDefault: () => '',
  isEmpty: val => !val,
})
const inputText = textDraftStore.current
const isComposing = ref(false)

const autosize = useTextareaAutosize({ maxHeight: 140, minHeight: 22 })
const {
  pendingImages,
  dragging,
  addImages,
  removeAt,
  onPaste,
  getImagesForScope,
  clearScope: clearImageScope,
  releaseScope: releaseImageScope,
  clearAllScopes: clearAllImageScopes,
  dispose,
} = useImageAttachments({ getScopeKey: () => props.scopeKey })

const voiceDictation = useVoiceDictation({
  getTextarea: () => textareaRef.value,
  getText: () => String(inputText.value || ''),
  setText: (nextVal, caretPos) => {
    const str = typeof nextVal === 'string' ? nextVal : ''
    inputText.value = str
    const el = textareaRef.value
    if (el) {
      if (el.value !== str) el.value = str
      if (Number.isInteger(caretPos) && typeof el.setSelectionRange === 'function') {
        try { el.setSelectionRange(caretPos, caretPos) } catch (_) {}
      }
    }
    autosize.scheduleResize()
  },
  getScopeKey: () => props.scopeKey,
  onCommitScopeDraft: (originScopeKey, committedText) => {
    if (originScopeKey !== undefined && originScopeKey !== null) {
      textDraftStore.setForScope(originScopeKey, committedText)
    }
  },
  onAutoSend: () => {
    if (canSend.value) void doSend()
  },
  isDisabled: () => !props.hasActiveTab,
  isActive: () => Boolean(props.active),
  priority: 25,
})

watch(() => props.active, (isActive) => {
  if (!isActive && voiceDictation.isListening.value) {
    voiceDictation.flushAndStopOnScopeChange(props.scopeKey)
  }
})

const canSend = computed(() => {
  if (!props.hasActiveTab) return false
  return Boolean(
    inputText.value.trim()
    || props.quoteText.trim()
    || pendingImages.value.length > 0
    || voiceDictation.isListening.value,
  )
})

function onInput() {
  if (isComposing.value) return
  autosize.scheduleResize()
}

function onCompositionEnd() {
  isComposing.value = false
  autosize.scheduleResize()
}

function onKeydown(e) {
  if (isComposing.value || e.isComposing || e.keyCode === 229) return
  if (shouldTriggerSendOnKeydown(e, appPrefs.sendShortcut)) {
    e.preventDefault()
    void doSend()
  }
}

function openFilePicker() {
  fileInputRef.value?.click()
}

async function onFileSelected(e) {
  const targetScope = props.scopeKey
  const files = Array.from(e.target?.files || []).filter(f => f.type?.startsWith('image/'))
  if (e.target) e.target.value = ''
  if (files.length > 0) await addImages(files, targetScope)
}

function onDragOver(e) {
  if (e.dataTransfer?.types?.includes('Files')) {
    dragging.value = true
  }
}

function onDragLeave(e) {
  if (!e.currentTarget.contains(e.relatedTarget)) {
    dragging.value = false
  }
}

async function onDrop(e) {
  dragging.value = false
  const targetScope = props.scopeKey
  const files = Array.from(e.dataTransfer?.files || []).filter(f => f.type?.startsWith('image/'))
  if (files.length > 0) await addImages(files, targetScope)
}

async function doSend() {
  if (!canSend.value) return
  if (voiceDictation.isListening.value) {
    await voiceDictation.flushBeforeSend()
  }
  const sendingScope = props.scopeKey
  const question = String(textDraftStore.getForScope(sendingScope) || '').trim()
  const quote = props.quoteText.trim()
  const images = getImagesForScope(sendingScope)
    .filter(img => img && img.isImage)
    .map(img => ({
      mediaType: img.mediaType || 'image/png',
      data: img.base64 || (img.dataUrl ? img.dataUrl.split(',')[1] || '' : ''),
      dataUrl: img.dataUrl || '',
      name: img.name || '',
    }))
    .filter(img => img.data)
  if (!question && !quote && images.length === 0) return

  textDraftStore.clearScope(sendingScope)
  clearImageScope(sendingScope)
  nextTick(() => autosize.resizeNow())

  emit('send', { question, quote, images })
}

function releaseScope(key) {
  if (!key) return
  releaseImageScope(key)
  textDraftStore.releaseScope(key)
}

function clearAllScopes() {
  clearAllImageScopes()
  textDraftStore.clearAllScopes()
}

function focus() {
  nextTick(() => {
    const el = textareaRef.value
    if (!el) return
    el.focus()
    const len = el.value.length
    el.setSelectionRange(len, len)
    autosize.resizeNow()
  })
}

watch(() => props.scopeKey, () => {
  nextTick(() => autosize.resizeNow())
})

watch(textareaRef, (el) => {
  if (el) autosize.bindTextarea(el)
}, { immediate: true })

onMounted(() => {
  if (textareaRef.value) autosize.bindTextarea(textareaRef.value)
})

onUnmounted(() => {
  autosize.dispose?.()
  textDraftStore.clearAllScopes()
  dispose()
})

defineExpose({ focus, releaseScope, clearAllScopes })
</script>

<style scoped>
.side-ask-composer {
  position: relative;
  padding: 6px 14px 12px;
  background: var(--cc-bg, #1a1a1a);
  flex-shrink: 0;
}

.side-ask-composer.is-dragging .side-ask-box {
  border-color: var(--cc-primary, #c6613f);
  box-shadow: 0 0 0 1px var(--cc-primary, #c6613f);
}

.side-ask-inner {
  max-width: var(--cc-composer-max-width, 100%);
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.side-ask-meta-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 20px;
  padding: 0 2px;
}

.side-ask-meta-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}

.side-ask-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--cc-text-dim, #888);
  white-space: nowrap;
}

.side-ask-badge.is-linked {
  color: var(--cc-primary, #c6613f);
  font-weight: 500;
}

.side-ask-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.9;
}

.side-ask-running-tag {
  font-size: 11px;
  color: var(--cc-text-muted, #9a9a9a);
  background: var(--cc-bg-hover, rgba(128, 128, 128, 0.12));
  padding: 1px 7px;
  border-radius: 10px;
  white-space: nowrap;
}

.side-ask-new-topic-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--cc-border, rgba(128, 128, 128, 0.35));
  background: transparent;
  color: var(--cc-text-secondary, #aaa);
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.14s, border-color 0.14s, background 0.14s;
}

.side-ask-new-topic-btn:hover {
  color: var(--cc-text, #e0e0e0);
  border-color: var(--cc-primary, #c6613f);
  background: var(--cc-bg-hover, rgba(128, 128, 128, 0.12));
}

.side-ask-quote {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 7px;
  border: 1px solid var(--cc-border, rgba(128, 128, 128, 0.3));
  border-left: 3px solid var(--cc-primary, #c6613f);
  background: var(--cc-bg-secondary, rgba(128, 128, 128, 0.08));
}

.side-ask-quote-body {
  min-width: 0;
  flex: 1;
}

.side-ask-quote-label {
  display: block;
  font-size: 10px;
  font-weight: 600;
  color: var(--cc-primary, #c6613f);
  margin-bottom: 2px;
}

.side-ask-quote-text {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--cc-text-secondary, #b5b5b5);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  white-space: pre-wrap;
  word-break: break-word;
}

.side-ask-quote-clear {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--cc-text-dim, #888);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.side-ask-quote-clear:hover {
  color: var(--cc-text, #e0e0e0);
  background: var(--cc-bg-hover, rgba(128, 128, 128, 0.16));
}

.side-ask-box {
  border: 1px solid var(--cc-border, #333);
  border-radius: 10px;
  background: var(--cc-bg-input, #1e1e1e);
  padding: 8px 10px;
  transition: border-color 0.15s;
}

.side-ask-box:focus-within {
  border-color: var(--cc-primary, #c6613f);
}

.side-ask-editor-row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
}

.side-ask-textarea {
  flex: 1;
  min-width: 0;
  min-height: 22px;
  max-height: 140px;
  border: none;
  outline: none;
  resize: none;
  background: transparent;
  color: var(--cc-text, #e0e0e0);
  font-family: inherit;
  font-size: var(--mc-ui-font-size, 13.5px);
  line-height: 1.5;
  padding: 2px 0;
  scrollbar-width: none;
}

.side-ask-textarea::-webkit-scrollbar {
  display: none;
}

.side-ask-textarea::placeholder {
  color: var(--cc-text-dim, #777);
}

.side-ask-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.side-ask-attach-btn {
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--cc-text-secondary, #999);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: color 0.14s, background 0.14s;
}

.side-ask-attach-btn:hover:not(:disabled) {
  color: var(--cc-text, #e0e0e0);
  background: var(--cc-bg-hover, rgba(128, 128, 128, 0.14));
}

.side-ask-attach-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.side-ask-send-btn {
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 7px;
  background: var(--cc-primary, #c6613f);
  color: #fff;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: opacity 0.14s, transform 0.12s;
}

.side-ask-send-btn:hover:not(:disabled) {
  opacity: 0.92;
  transform: translateY(-0.5px);
}

.side-ask-send-btn:disabled {
  opacity: 0.38;
  cursor: default;
}
</style>
