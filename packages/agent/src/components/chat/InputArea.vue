<template>
  <div
    class="chat-input-area"
    :class="{ 'is-dragging': dragging || textDragging }"
    @dragover.prevent="onDragOver"
    @dragleave.prevent="onDragLeave"
    @drop.prevent="onDrop"
  >
    <div class="input-card">
      <!-- Image attachment bar (shared component) -->
      <ImageAttachmentBar
        v-if="pendingImages.length"
        :images="pendingImages"
        @remove="removeAt"
        @preview="(p) => $emit('preview-image', p)"
      />

      <!-- Lightweight text file attachment pills -->
      <div v-if="pendingFiles.length" class="file-attachment-bar">
        <div v-for="(file, idx) in pendingFiles" :key="file.name + '-' + idx" class="file-chip" :title="file.name">
          <span class="file-chip-icon" aria-hidden="true">📄</span>
          <span class="file-chip-name">{{ file.name }}</span>
          <span class="file-chip-size">{{ formatFileSize(file.size) }}</span>
          <button
            type="button"
            class="file-chip-remove"
            :aria-label="$t('common.delete')"
            @click="removeFileAt(idx)"
          >×</button>
        </div>
      </div>

      <!-- Textarea with IME protection & rAF-coalesced autosize -->
      <textarea
        ref="textareaRef"
        v-model="inputText"
        class="chat-textarea"
        rows="1"
        :placeholder="placeholderText"
        @input="onTextareaInput"
        @compositionstart="isComposing = true"
        @compositionend="onCompositionEnd"
        @keydown="onKeydown"
        @paste="onPaste"
      ></textarea>

      <!-- Hidden file picker (images + lightweight text files) -->
      <input
        ref="fileInputRef"
        type="file"
        multiple
        class="hidden-file-input"
        :accept="fileAcceptAttr"
        @change="onFileInputChange"
      />

      <!-- Compact bottom controls -->
      <div class="input-toolbar">
        <div class="toolbar-left">
          <!-- Paperclip: pick images or lightweight text files -->
          <button
            type="button"
            class="tool-icon-btn"
            :title="$t('chat.attachFiles')"
            @click="triggerFilePicker"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M13.5 7.5 7.7 13.3a3.2 3.2 0 0 1-4.5-4.5L9.5 2.5a2.1 2.1 0 0 1 3 3L6.2 11.8a1 1 0 0 1-1.4-1.4l5.4-5.4" />
            </svg>
          </button>

          <!-- Unified Channel + Model Picker (all 4 providers, session-scoped) -->
          <div ref="modelPickerRef" class="model-picker">
            <button
              type="button"
              class="model-picker-btn"
              :class="{ open: modelDropdownOpen, empty: !channels.length }"
              :title="currentChannelTooltip"
              @click="toggleModelDropdown"
            >
              <span v-if="activeChannel" class="provider-dot" :class="`is-${activeChannel.agentType}`"></span>
              <span class="model-picker-text">{{ activeButtonLabel }}</span>
              <svg class="picker-chevron" width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8">
                <path d="M4 6l4 4 4-4" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>

            <Teleport to="body">
              <div
                v-if="modelDropdownOpen"
                ref="popoverRef"
                class="chat-model-popover"
                :style="popoverStyle"
                @pointerdown.stop
              >
                <div v-if="totalModelCount > 6" class="popover-search-wrap">
                  <input
                    ref="modelSearchRef"
                    v-model="modelSearch"
                    type="text"
                    class="popover-search-input"
                    :placeholder="$t('chat.searchModels')"
                    @keydown.escape="modelDropdownOpen = false"
                  />
                </div>

                <div class="popover-list">
                  <div v-if="!filteredChannels.length" class="popover-empty">
                    <p>{{ channels.length ? $t('chat.noMatchingModel') : $t('chat.noChannelsConfigured') }}</p>
                  </div>
                  <div v-for="ch in filteredChannels" :key="ch.id" class="channel-group">
                    <div class="channel-group-header">
                      <span class="provider-dot" :class="`is-${ch.agentType}`"></span>
                      <span class="channel-group-name">{{ ch.name }}</span>
                      <span class="channel-group-tag">{{ agentFamilyLabel(ch.agentType) }}</span>
                    </div>
                    <button
                      v-for="m in ch.filteredModels"
                      :key="ch.id + '::' + m"
                      type="button"
                      class="model-option-btn"
                      :class="{ selected: isSelectedModel(ch, m) }"
                      @click="selectChannelModel(ch, m)"
                    >
                      <span class="model-option-name">{{ m }}</span>
                      <span v-if="isSelectedModel(ch, m)" class="model-option-check">✓</span>
                    </button>
                  </div>
                </div>

                <div class="popover-footer">
                  <button type="button" class="popover-settings-btn" @click="onOpenChannelSettings">
                    ⚙ {{ $t('chat.configureChannels') }}
                  </button>
                </div>
              </div>
            </Teleport>
          </div>

          <!-- Thinking depth cycle button -->
          <button
            type="button"
            class="pill-toggle-btn"
            :class="{ active: thinkingLevel && thinkingLevel !== 'off' }"
            :title="$t('chat.thinking')"
            @click="cycleThinkingLevel"
          >
            <span>{{ $t('chat.thinkShort') }}</span>
            <span v-if="thinkingLevel && thinkingLevel !== 'off'" class="pill-badge">{{ thinkingLabel }}</span>
          </button>

          <!-- Web search toggle -->
          <button
            type="button"
            class="pill-toggle-btn"
            :class="{ active: webSearchEnabled }"
            :title="$t('chat.webSearch')"
            @click="$emit('update:webSearchEnabled', !webSearchEnabled)"
          >
            <span>{{ $t('chat.search') }}</span>
          </button>
        </div>

        <div class="toolbar-right">
          <button
            v-if="!isStreaming"
            type="button"
            class="ctrl-send-btn"
            :disabled="!canSend"
            :title="sendBtnTitle"
            @click="doSend"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor">
              <path d="M1.5 2l13 6-13 6 3-6-3-6z" />
            </svg>
          </button>
          <button
            v-else
            type="button"
            class="ctrl-stop-btn"
            :title="$t('chat.stop')"
            @click="$emit('stop')"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor">
              <rect x="3" y="3" width="10" height="10" rx="1.5" />
            </svg>
          </button>
        </div>
      </div>
    </div>

    <!-- Drag-drop overlay -->
    <div v-if="dragging || textDragging" class="drop-overlay">
      {{ $t('chat.dropFilesOrImages') }}
    </div>
  </div>
</template>

<script setup>
import { computed, inject, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ImageAttachmentBar from '../agentCommon/components/ImageAttachmentBar.vue'
import { useImageAttachments } from '../agentCommon/composables/useImageAttachments.js'
import { useInputHistory } from '../agentCommon/composables/useInputHistory.js'
import { useTextareaAutosize } from '../agentCommon/composables/useTextareaAutosize.js'
import { useAppPreferencesStore } from '../../stores/useAppPreferencesStore.js'
import { shouldTriggerSendOnKeydown } from '../../settings/appPreferences.mjs'
import { ALLOWED_TEXT_EXTENSIONS, validateTextAttachmentFile } from './chatPresets.mjs'

const MAX_PENDING_FILES = 6
const THINKING_CYCLE = ['off', 'low', 'medium', 'high']

const { t } = useI18n()
const appPrefs = useAppPreferencesStore()
const hostOpenSharedSettings = inject('hostOpenSharedSettings', null)

const props = defineProps({
  providerId: { type: String, default: '' },
  provider: { type: String, default: 'claude' },
  model: { type: String, default: '' },
  thinkingLevel: { type: String, default: 'off' },
  webSearchEnabled: { type: Boolean, default: false },
  isStreaming: { type: Boolean, default: false },
})

const emit = defineEmits([
  'update:providerId',
  'update:provider',
  'update:model',
  'update:thinkingLevel',
  'update:webSearchEnabled',
  'send',
  'stop',
  'preview-image',
])

const textareaRef = ref(null)
const fileInputRef = ref(null)
const modelPickerRef = ref(null)
const popoverRef = ref(null)
const modelSearchRef = ref(null)

const inputText = ref('')
const isComposing = ref(false)
const pendingFiles = ref([])
const textDragging = ref(false)
const inputHistory = ref([])

const { handleHistoryKeydown, pushToHistory } = useInputHistory()
const autosize = useTextareaAutosize({ maxHeight: 160, minHeight: 22 })
const {
  pendingImages, dragging, addImages, removeAt, onPaste, dispose,
} = useImageAttachments({ getActiveTab: () => null })

const fileAcceptAttr = computed(() => ['image/*', ...ALLOWED_TEXT_EXTENSIONS].join(','))

// ── Channels & models (loaded across all 4 providers via masked IPC) ──
const channels = ref([])
const modelDropdownOpen = ref(false)
const modelSearch = ref('')

async function loadChannels({ ensureDefault = false } = {}) {
  try {
    const res = await window.electronAPI?.chatListChannels?.()
    const list = Array.isArray(res?.channels) ? res.channels : []
    channels.value = list

    if (ensureDefault && list.length > 0) {
      const currentMatched = findMatchingChannel(list, props.providerId, props.provider)
      if (!currentMatched) {
        const preferred = list.find(c => c.isActive) || list[0]
        emit('update:providerId', preferred.id)
        emit('update:provider', preferred.agentType)
        if (!props.model && preferred.defaultModel) {
          emit('update:model', preferred.defaultModel)
        }
      } else {
        if (!props.providerId) emit('update:providerId', currentMatched.id)
        if (!props.model && currentMatched.defaultModel) {
          emit('update:model', currentMatched.defaultModel)
        }
      }
    }
  } catch (e) {
    console.warn('[InputArea] loadChannels failed:', e)
  }
}

function findMatchingChannel(list, providerId, provider) {
  if (providerId) {
    const byId = list.find(c => c.id === providerId)
    if (byId) return byId
  }
  if (provider) {
    return list.find(c => c.agentType === provider && c.isActive)
      || list.find(c => c.agentType === provider)
      || null
  }
  return null
}

const activeChannel = computed(() => {
  const list = channels.value
  if (!list.length) return null
  return findMatchingChannel(list, props.providerId, props.provider)
    || list.find(c => c.isActive)
    || list[0]
})

const activeButtonLabel = computed(() => {
  if (!channels.value.length) return t('chat.configureChannels')
  const ch = activeChannel.value
  const modelName = props.model || ch?.defaultModel || ''
  if (ch && modelName) return `${ch.name} · ${modelName}`
  return modelName || ch?.name || t('chat.selectModel')
})

const currentChannelTooltip = computed(() => {
  if (!activeChannel.value) return t('chat.noChannelsConfigured')
  return `${activeChannel.value.name} (${agentFamilyLabel(activeChannel.value.agentType)}) — ${props.model || activeChannel.value.defaultModel}`
})

const totalModelCount = computed(() =>
  channels.value.reduce((acc, ch) => acc + (Array.isArray(ch.models) ? ch.models.length : 0), 0),
)

const filteredChannels = computed(() => {
  const q = modelSearch.value.trim().toLowerCase()
  const out = []
  for (const ch of channels.value) {
    const models = Array.isArray(ch.models) ? ch.models : []
    const chMatches = q && (ch.name.toLowerCase().includes(q) || ch.agentType.toLowerCase().includes(q))
    const filteredModels = (!q || chMatches)
      ? models
      : models.filter(m => m.toLowerCase().includes(q))
    if (filteredModels.length > 0) {
      out.push({ ...ch, filteredModels })
    }
  }
  return out
})

function agentFamilyLabel(agentType) {
  if (agentType === 'claude') return 'Claude'
  if (agentType === 'codex') return 'Codex'
  if (agentType === 'codebuddy') return 'WorkBuddy'
  if (agentType === 'antigravity') return 'Antigravity'
  return agentType
}

function isSelectedModel(ch, modelId) {
  const sameChannel = activeChannel.value && activeChannel.value.id === ch.id
  const currentModel = props.model || activeChannel.value?.defaultModel || ''
  return Boolean(sameChannel && currentModel === modelId)
}

function selectChannelModel(ch, modelId) {
  emit('update:providerId', ch.id)
  emit('update:provider', ch.agentType)
  emit('update:model', modelId)
  modelDropdownOpen.value = false
  modelSearch.value = ''
}

function toggleModelDropdown() {
  if (!modelDropdownOpen.value) {
    void loadChannels({ ensureDefault: false })
  }
  modelDropdownOpen.value = !modelDropdownOpen.value
  if (modelDropdownOpen.value) {
    nextTick(() => modelSearchRef.value?.focus())
  }
}

const popoverStyle = computed(() => {
  const el = modelPickerRef.value
  if (!el) return { top: '0px', left: '0px' }
  const rect = el.getBoundingClientRect()
  const maxWidth = 340
  const left = Math.min(rect.left, Math.max(12, window.innerWidth - maxWidth - 12))
  return {
    left: `${left}px`,
    bottom: `${window.innerHeight - rect.top + 6}px`,
    width: `${maxWidth}px`,
  }
})

function closeModelDropdown(e) {
  if (!modelDropdownOpen.value) return
  if (modelPickerRef.value?.contains(e.target)) return
  if (popoverRef.value?.contains(e.target)) return
  modelDropdownOpen.value = false
}

watch(modelDropdownOpen, (open) => {
  if (open) document.addEventListener('pointerdown', closeModelDropdown, true)
  else document.removeEventListener('pointerdown', closeModelDropdown, true)
})

function onOpenChannelSettings() {
  modelDropdownOpen.value = false
  const tabKey = activeChannel.value?.agentType || props.provider || 'claude'
  if (typeof hostOpenSharedSettings === 'function') {
    hostOpenSharedSettings(tabKey)
  } else {
    window.dispatchEvent(new CustomEvent('mindcraft-open-settings', { detail: { tab: tabKey } }))
  }
}

// ── Thinking & Send Preferences ──
const thinkingLabel = computed(() => {
  if (props.thinkingLevel === 'low') return t('chat.low')
  if (props.thinkingLevel === 'medium') return t('chat.medium')
  if (props.thinkingLevel === 'high') return t('chat.high')
  return ''
})

function cycleThinkingLevel() {
  const idx = THINKING_CYCLE.indexOf(props.thinkingLevel || 'off')
  const next = THINKING_CYCLE[(idx + 1) % THINKING_CYCLE.length]
  emit('update:thinkingLevel', next)
}

const placeholderText = computed(() => {
  return appPrefs.sendKey === 'ctrl+enter'
    ? t('chat.placeholderCtrlEnter')
    : t('chat.placeholder')
})

const sendBtnTitle = computed(() => {
  return appPrefs.sendKey === 'ctrl+enter' ? t('chat.sendCtrlEnter') : t('chat.send')
})

const canSend = computed(() => Boolean(
  inputText.value.trim() || pendingImages.value.length > 0 || pendingFiles.value.length > 0,
))

// ── Textarea autosize & IME handling ──
function onTextareaInput() {
  autosize.scheduleResize()
}

function onCompositionEnd() {
  isComposing.value = false
  autosize.scheduleResize()
}

function onKeydown(e) {
  if (isComposing.value || e.isComposing || e.keyCode === 229) return

  if (shouldTriggerSendOnKeydown(e, appPrefs.sendKey)) {
    e.preventDefault()
    if (!props.isStreaming && canSend.value) doSend()
    return
  }

  handleHistoryKeydown(e, {
    history: inputHistory.value,
    currentText: inputText.value,
    textarea: textareaRef.value,
    setText: (val) => {
      inputText.value = val
      nextTick(() => autosize.resizeNow())
    },
  })
}

// ── File / image picking & drag-drop ──
function triggerFilePicker() {
  fileInputRef.value?.click()
}

function formatFileSize(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n}B`
  return `${(n / 1024).toFixed(1)}KB`
}

async function handleMixedFiles(fileList) {
  const files = Array.from(fileList || [])
  if (!files.length) return
  const images = []
  const others = []
  for (const f of files) {
    if (f.type && f.type.startsWith('image/')) images.push(f)
    else others.push(f)
  }

  if (images.length > 0) {
    await addImages(images)
  }

  for (const f of others) {
    if (pendingFiles.value.length >= MAX_PENDING_FILES) {
      ElMessage.warning(t('chat.fileCountLimit', { max: MAX_PENDING_FILES }))
      break
    }
    const check = validateTextAttachmentFile(f)
    if (!check.ok) {
      if (check.errorCode === 'file_too_large') {
        ElMessage.warning(t('chat.fileTooLarge', { name: check.name }))
      } else {
        ElMessage.warning(t('chat.fileTypeUnsupported', { name: check.name }))
      }
      continue
    }
    try {
      const content = await f.text()
      pendingFiles.value.push({ name: f.name, size: f.size, content })
    } catch {
      ElMessage.warning(t('error.fileRead'))
    }
  }
}

async function onFileInputChange(e) {
  const files = e.target?.files
  if (files?.length) {
    await handleMixedFiles(files)
  }
  if (e.target) e.target.value = ''
}

function removeFileAt(idx) {
  pendingFiles.value.splice(idx, 1)
}

function onDragOver(e) {
  if (e.dataTransfer?.types?.includes('Files')) {
    textDragging.value = true
  }
}

function onDragLeave(e) {
  if (!e.currentTarget.contains(e.relatedTarget)) {
    textDragging.value = false
  }
}

async function onDrop(e) {
  textDragging.value = false
  const files = e.dataTransfer?.files
  if (files?.length) {
    await handleMixedFiles(files)
  }
}

function doSend() {
  if (props.isStreaming || !canSend.value) return
  const text = inputText.value.trim()
  const images = [...pendingImages.value]
  const files = [...pendingFiles.value]

  if (text) pushToHistory(inputHistory.value, text)

  inputText.value = ''
  pendingImages.value = []
  pendingFiles.value = []
  nextTick(() => autosize.resizeNow())

  emit('send', text, images, files)
}

function onProviderActivated() {
  void loadChannels({ ensureDefault: false })
}

onMounted(() => {
  if (textareaRef.value) autosize.bindTextarea(textareaRef.value)
  void loadChannels({ ensureDefault: true })
  window.addEventListener('mindcraft-provider-activated', onProviderActivated)
})

onUnmounted(() => {
  document.removeEventListener('pointerdown', closeModelDropdown, true)
  window.removeEventListener('mindcraft-provider-activated', onProviderActivated)
  dispose()
})

defineExpose({
  focus: () => textareaRef.value?.focus(),
  reloadChannels: () => loadChannels({ ensureDefault: false }),
})
</script>

<style scoped>
.chat-input-area {
  position: relative;
  padding: 10px 24px 16px;
  flex-shrink: 0;
}

.input-card {
  max-width: 820px;
  margin: 0 auto;
  background: var(--cc-bg-surface);
  border: 1px solid var(--cc-border);
  border-radius: 14px;
  padding: 10px 12px 8px;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.input-card:focus-within {
  border-color: var(--cc-accent);
  box-shadow: 0 0 0 2px var(--cc-accent-bg);
}

.file-attachment-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}
.file-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 220px;
  padding: 3px 8px;
  border-radius: 7px;
  background: var(--cc-bg-hover);
  border: 1px solid var(--cc-border-light);
  font-size: 12px;
  color: var(--cc-text-primary);
}
.file-chip-icon { font-size: 12px; flex-shrink: 0; }
.file-chip-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.file-chip-size {
  font-size: 11px;
  color: var(--cc-text-dim);
  flex-shrink: 0;
}
.file-chip-remove {
  border: none;
  background: transparent;
  color: var(--cc-text-dim);
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 0 2px;
}
.file-chip-remove:hover { color: #f56c6c; }

.chat-textarea {
  width: 100%;
  min-height: 22px;
  max-height: 160px;
  border: none;
  outline: none;
  resize: none;
  background: transparent;
  color: var(--cc-text-primary);
  font-size: var(--mc-chat-font-size, 14px);
  line-height: 1.55;
  font-family: inherit;
  padding: 2px 2px 6px;
  box-sizing: border-box;
  overflow-y: auto;
}
.chat-textarea::placeholder {
  color: var(--cc-text-dim);
}

.hidden-file-input {
  display: none;
}

.input-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 4px;
}
.toolbar-left {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
}
.toolbar-right {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.tool-icon-btn {
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--cc-text-secondary);
  cursor: pointer;
  transition: background 0.14s, color 0.14s;
}
.tool-icon-btn:hover {
  background: var(--cc-bg-hover);
  color: var(--cc-text-primary);
}

.model-picker {
  position: relative;
}
.model-picker-btn {
  height: 28px;
  max-width: 280px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 9px;
  border: 1px solid var(--cc-border-light);
  border-radius: 7px;
  background: transparent;
  color: var(--cc-text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.14s;
}
.model-picker-btn:hover,
.model-picker-btn.open {
  background: var(--cc-bg-hover);
  border-color: var(--cc-border);
  color: var(--cc-text-primary);
}
.model-picker-btn.empty {
  color: var(--cc-accent);
  border-color: var(--cc-accent);
}
.model-picker-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.picker-chevron { flex-shrink: 0; opacity: 0.65; }

.provider-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--cc-accent);
}
.provider-dot.is-claude { background: #d97757; }
.provider-dot.is-codex { background: #10a37f; }
.provider-dot.is-codebuddy { background: #3b82f6; }
.provider-dot.is-antigravity { background: #8b5cf6; }

.pill-toggle-btn {
  height: 28px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 9px;
  border: 1px solid var(--cc-border-light);
  border-radius: 7px;
  background: transparent;
  color: var(--cc-text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.14s;
}
.pill-toggle-btn:hover {
  background: var(--cc-bg-hover);
  color: var(--cc-text-primary);
}
.pill-toggle-btn.active {
  border-color: var(--cc-accent);
  background: var(--cc-accent-bg);
  color: var(--cc-accent);
}
.pill-badge {
  font-size: 10px;
  padding: 0 4px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.12);
}

.ctrl-send-btn,
.ctrl-stop-btn {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: opacity 0.15s, background 0.15s;
}
.ctrl-send-btn {
  background: var(--cc-accent);
  color: #fff;
}
.ctrl-send-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.ctrl-stop-btn {
  background: #e05252;
  color: #fff;
}

.drop-overlay {
  position: absolute;
  inset: 6px 20px 12px;
  border: 2px dashed var(--cc-accent);
  border-radius: 14px;
  background: rgba(20, 22, 28, 0.78);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  font-weight: 500;
  pointer-events: none;
  z-index: 20;
}
</style>

<style>
.chat-model-popover {
  position: fixed;
  z-index: 9999;
  background: var(--cc-dialog-bg, #1e1f24);
  border: 1px solid var(--cc-dialog-border, #333640);
  border-radius: 10px;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.38);
  display: flex;
  flex-direction: column;
  max-height: 380px;
  overflow: hidden;
}
.chat-model-popover .popover-search-wrap {
  padding: 8px 8px 6px;
  border-bottom: 1px solid var(--cc-border-light, rgba(255, 255, 255, 0.08));
}
.chat-model-popover .popover-search-input {
  width: 100%;
  height: 28px;
  padding: 0 9px;
  border: 1px solid var(--cc-border, #333);
  border-radius: 6px;
  background: var(--cc-bg-surface, #16171b);
  color: var(--cc-text-primary, #eee);
  font-size: 12px;
  outline: none;
  box-sizing: border-box;
}
.chat-model-popover .popover-search-input:focus {
  border-color: var(--cc-accent, #c6613f);
}
.chat-model-popover .popover-list {
  flex: 1;
  overflow-y: auto;
  padding: 6px;
}
.chat-model-popover .popover-empty {
  padding: 20px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--cc-text-dim, #888);
}
.chat-model-popover .channel-group {
  margin-bottom: 6px;
}
.chat-model-popover .channel-group-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px 3px;
  font-size: 11px;
  color: var(--cc-text-dim, #888);
}
.chat-model-popover .channel-group-name {
  font-weight: 600;
  color: var(--cc-text-secondary, #bbb);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chat-model-popover .channel-group-tag {
  margin-left: auto;
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--cc-bg-hover, rgba(255, 255, 255, 0.06));
}
.chat-model-popover .model-option-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--cc-text-primary, #e5e5e5);
  font-size: 12.5px;
  cursor: pointer;
  text-align: left;
}
.chat-model-popover .model-option-btn:hover {
  background: var(--cc-bg-hover, rgba(255, 255, 255, 0.08));
}
.chat-model-popover .model-option-btn.selected {
  background: var(--cc-accent-bg, rgba(198, 97, 63, 0.16));
  color: var(--cc-accent, #c6613f);
  font-weight: 500;
}
.chat-model-popover .model-option-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chat-model-popover .model-option-check {
  flex-shrink: 0;
  font-size: 12px;
}
.chat-model-popover .popover-footer {
  padding: 6px 8px;
  border-top: 1px solid var(--cc-border-light, rgba(255, 255, 255, 0.08));
}
.chat-model-popover .popover-settings-btn {
  width: 100%;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--cc-text-secondary, #aaa);
  font-size: 12px;
  cursor: pointer;
  text-align: left;
  padding: 0 8px;
}
.chat-model-popover .popover-settings-btn:hover {
  background: var(--cc-bg-hover, rgba(255, 255, 255, 0.08));
  color: var(--cc-text-primary, #eee);
}
</style>
