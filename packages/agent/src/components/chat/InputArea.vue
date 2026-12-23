<template>
  <div
    class="chat-input-area"
    :class="{ 'is-dragging': dragging || textDragging }"
    @dragover.prevent="onDragOver"
    @dragleave.prevent="onDragLeave"
    @drop.prevent="onDrop"
  >
    <div class="chat-composer-inner">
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

        <!-- Editor row: textarea + right-side action container (aligned 1:1 with project composer) -->
        <div class="input-editor-row">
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

          <div class="chat-input-actions" data-testid="chat-input-actions">
            <VoiceMicButton
              ref="voiceMicRef"
              :textarea="getVoiceTextarea"
              :get-text="getVoiceText"
              :set-text="setVoiceText"
              :scope-key="sessionId"
              :on-commit-scope-draft="onCommitVoiceScopeDraft"
              :priority="20"
              @auto-send="onVoiceAutoSend"
            />
            <button
              v-if="!isStreaming"
              type="button"
              class="ctrl-send-btn"
              data-testid="chat-send-btn"
              :disabled="!canSend"
              :title="sendBtnTitle"
              :aria-label="sendBtnTitle"
              @click="doSend"
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <path d="M15.964.686a.5.5 0 00-.65-.65L.767 5.855H.766l-.452.18a.5.5 0 00-.082.887l.41.26.001.002 4.995 3.178 3.178 4.995.002.002.26.41a.5.5 0 00.886-.083l6-15Zm-1.833 1.89L6.637 10.07l-.215-.338a.5.5 0 00-.154-.154l-.338-.215 7.494-7.494 1.178-.471-.47 1.178z" />
              </svg>
            </button>
            <button
              v-else
              type="button"
              class="ctrl-stop-btn"
              data-testid="chat-stop-btn"
              :title="$t('chat.stop')"
              :aria-label="$t('chat.stop')"
              @click="$emit('stop')"
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <path d="M5 3.5h6A1.5 1.5 0 0112.5 5v6a1.5 1.5 0 01-1.5 1.5H5A1.5 1.5 0 013.5 11V5A1.5 1.5 0 015 3.5z" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      <!-- Hidden file picker (images + lightweight text files) -->
      <input
        ref="fileInputRef"
        type="file"
        multiple
        class="hidden-file-input"
        :accept="fileAcceptAttr"
        @change="onFileInputChange"
      />

      <!-- Compact 26px bottom controls (aligned with CliAgentPanelShell .cli-toolbar) -->
      <div class="input-toolbar">
        <div class="toolbar-left">
          <!-- Paperclip: 26x26 rounded icon button -->
          <button
            type="button"
            class="toolbar-btn tool-icon-btn"
            data-testid="chat-attach-btn"
            :title="$t('chat.attachFiles')"
            :aria-label="$t('chat.attachFiles')"
            @click="triggerFilePicker"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48" />
            </svg>
          </button>

          <!-- Web search capsule switch with 13x13 linear globe SVG -->
          <button
            type="button"
            class="web-search-pill"
            data-testid="chat-web-search-btn"
            :class="{ active: webSearchEnabled }"
            :aria-pressed="webSearchEnabled ? 'true' : 'false'"
            :title="$t('chat.webSearch')"
            @click="$emit('update:webSearchEnabled', !webSearchEnabled)"
          >
            <svg class="web-search-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M3.6 9h16.8M3.6 15h16.8" />
              <path d="M12 3a14.5 14.5 0 0 0 0 18 14.5 14.5 0 0 0 0-18z" />
            </svg>
            <span class="web-search-label">{{ $t('chat.webSearch') }}</span>
            <span v-if="webSearchEnabled" class="web-search-dot" aria-hidden="true"></span>
          </button>
        </div>

        <div class="toolbar-right">
          <span class="sr-only model-picker-text">{{ activeSelectionSummary }}</span>

          <!-- 1) Quota capsule + shared ComposerQuotaPopover -->
          <div v-if="activeChannel" class="toolbar-quota-wrap">
            <button
              type="button"
              class="mode-select quota-btn"
              data-testid="chat-quota-btn"
              :class="{ open: quotaPopoverVisible }"
              :title="$t('agent.quotaTitle')"
              :aria-label="$t('agent.quotaTitle')"
              :aria-expanded="quotaPopoverVisible ? 'true' : 'false'"
              @click.stop="toggleQuotaPopover"
            >
              <svg class="toolbar-pill-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="5" width="18" height="14" rx="2.5" />
                <path d="M3 9.5h18" />
                <path d="M15.5 14h2.5" />
              </svg>
              <span class="toolbar-pill-label">{{ $t('agent.quotaShort') }}</span>
            </button>
            <ComposerQuotaPopover
              v-if="quotaPopoverVisible"
              :visible="quotaPopoverVisible"
              :loading="quotaLoading"
              :snapshot="quotaSnapshot"
              :fallback-channel-name="activeChannel.name"
              @update:visible="quotaPopoverVisible = $event"
              @refresh="refreshQuota({ forceRefresh: true })"
              @open-settings="onQuotaOpenSettings"
            />
          </div>

          <!-- 2) Independent compact Channel selector capsule -->
          <div ref="channelPickerRef" class="channel-picker">
            <button
              type="button"
              class="mode-select channel-picker-btn model-picker-btn"
              data-testid="chat-channel-btn"
              :class="{ open: channelDropdownOpen, empty: !channels.length }"
              :title="currentChannelTooltip"
              :aria-expanded="channelDropdownOpen ? 'true' : 'false'"
              @click="onChannelPillClick"
            >
              <template v-if="activeChannel">
                <span class="provider-dot" :class="`is-${activeChannel.agentType}`" aria-hidden="true"></span>
                <span class="channel-picker-name">{{ activeChannel.name }}</span>
                <span class="channel-family-badge" :class="`is-${activeChannel.agentType}`">{{ agentFamilyShortLabel(activeChannel.agentType) }}</span>
              </template>
              <span v-else class="channel-empty-label">{{ $t('chat.configureChannels') }}</span>
              <svg class="toolbar-pill-caret" width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M1.5 2.5L4 5l2.5-2.5" />
              </svg>
            </button>

            <Teleport to="body">
              <div
                v-if="channelDropdownOpen"
                ref="channelPopoverRef"
                class="chat-channel-popover"
                data-testid="chat-channel-popover"
                :style="channelPopoverStyle"
                @pointerdown.stop
              >
                <div v-if="channels.length > 6" class="popover-search-wrap">
                  <input
                    ref="channelSearchRef"
                    v-model="channelSearch"
                    type="text"
                    class="popover-search-input"
                    :placeholder="$t('chat.searchModels')"
                    @keydown.escape="channelDropdownOpen = false"
                  />
                </div>

                <div class="popover-list">
                  <div v-if="!groupedChannelSections.length" class="popover-empty">
                    <p>{{ channels.length ? $t('chat.noMatchingModel') : $t('chat.noChannelsConfigured') }}</p>
                  </div>
                  <div v-for="section in groupedChannelSections" :key="section.agentType" class="channel-family-group">
                    <div class="channel-family-header">
                      <span class="provider-dot" :class="`is-${section.agentType}`" aria-hidden="true"></span>
                      <span class="channel-family-title">{{ section.familyLabel }}</span>
                    </div>
                    <button
                      v-for="ch in section.items"
                      :key="ch.id"
                      type="button"
                      class="channel-option-btn"
                      :class="{ selected: isSelectedChannel(ch) }"
                      :data-channel-id="ch.id"
                      @click="selectChannel(ch)"
                    >
                      <span class="channel-option-main">
                        <span class="provider-dot" :class="`is-${ch.agentType}`" aria-hidden="true"></span>
                        <span class="channel-option-name">{{ ch.name }}</span>
                        <span class="channel-option-family">{{ section.familyLabel }}</span>
                      </span>
                      <span v-if="isSelectedChannel(ch)" class="channel-option-check" aria-hidden="true">✓</span>
                    </button>
                  </div>
                </div>

                <div class="popover-footer">
                  <button
                    type="button"
                    class="popover-settings-btn"
                    data-testid="chat-manage-channels-btn"
                    @click="onOpenChannelSettings()"
                  >
                    <span aria-hidden="true">⚙</span>
                    <span>{{ manageChannelsLabel }}</span>
                  </button>
                </div>
              </div>
            </Teleport>
          </div>

          <!-- 3) Model + Thinking Effort capsule + shared ModelPalette -->
          <button
            v-if="activeChannel"
            type="button"
            class="mode-select cli-model-btn"
            data-testid="chat-model-btn"
            :disabled="!activeChannelModels.length"
            :class="{ placeholder: !activeChannelModels.length, open: modelPaletteVisible }"
            :title="modelPillTooltip"
            :aria-label="$t('agent.modelPaletteTitle')"
            aria-haspopup="dialog"
            :aria-expanded="modelPaletteVisible ? 'true' : 'false'"
            @click="openModelPalette"
          >
            <svg class="toolbar-pill-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="7" y="7" width="10" height="10" rx="2" />
              <path d="M9.5 3.5V7M14.5 3.5V7M9.5 17v3.5M14.5 17v3.5M3.5 9.5H7M3.5 14.5H7M17 9.5h3.5M17 14.5h3.5" />
            </svg>
            <span class="toolbar-pill-label">
              <span class="toolbar-pill-model">{{ modelButtonModelText }}</span>
              <span v-if="thinkingBadgeText" class="toolbar-pill-effort"> · {{ thinkingBadgeText }}</span>
            </span>
            <svg class="toolbar-pill-caret" width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M1.5 2.5L4 5l2.5-2.5" />
            </svg>
          </button>
        </div>
      </div>
    </div>

    <!-- Shared Model & Thinking Effort Palette -->
    <ModelPalette
      v-if="modelPaletteVisible"
      :visible="modelPaletteVisible"
      title-key="agent.modelPaletteTitle"
      :models="paletteModelItems"
      :current-model="currentResolvedModel"
      :efforts="chatPaletteEfforts"
      :current-effort="normalizedThinkingLevel"
      empty-key="agent.composerNotConfigured"
      @confirm="onModelPaletteConfirm"
      @cancel="onModelPaletteCancel"
      @effort-change="onModelPaletteEffortChange"
    />

    <!-- Drag-drop overlay -->
    <div v-if="dragging || textDragging" class="drop-overlay">
      {{ $t('chat.dropFilesOrImages') }}
    </div>
  </div>
</template>

<script setup>
import {
  computed,
  defineAsyncComponent,
  getCurrentInstance,
  inject,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  unref,
  watch,
} from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import ImageAttachmentBar from '../agentCommon/components/ImageAttachmentBar.vue'
import { createScopedDraftStore, useImageAttachments } from '../agentCommon/composables/useImageAttachments.js'
import { useInputHistory } from '../agentCommon/composables/useInputHistory.js'
import { useTextareaAutosize } from '../agentCommon/composables/useTextareaAutosize.js'
import { resolveSideAskChannel } from '../agentCommon/utils/sideAskBus.mjs'
import { useAppPreferencesStore } from '../../stores/useAppPreferencesStore.js'
import { shouldTriggerSendOnKeydown } from '../../settings/appPreferences.mjs'
import { ALLOWED_TEXT_EXTENSIONS, validateTextAttachmentFile } from './chatPresets.mjs'

const MAX_PENDING_FILES = 6
const AGENT_FAMILY_ORDER = ['claude', 'codex', 'antigravity', 'codebuddy']
const VALID_THINKING_LEVELS = new Set(['off', 'low', 'medium', 'high'])
const DATE_SUFFIX_RE = /-20\d{6}/
const MAX_SHORT_MODEL_LEN = 20

function fallbackShortModelName(model) {
  const raw = String(model ?? '').trim()
  if (!raw) return ''
  const name = raw.replace(/^claude[-_]/i, '')
  const dateMatch = DATE_SUFFIX_RE.exec(name)
  if (dateMatch && dateMatch.index > 0) return name.slice(0, dateMatch.index)
  const base = name.endsWith('-preview') ? name.slice(0, -'-preview'.length) : name
  return base.length > MAX_SHORT_MODEL_LEN ? name.slice(0, MAX_SHORT_MODEL_LEN) : name
}

const shortModelNameImpl = ref(fallbackShortModelName)
import('../agentCommon/utils/modelDisplay.mjs')
  .then((mod) => {
    if (typeof mod?.shortModelName === 'function') {
      shortModelNameImpl.value = mod.shortModelName
    }
  })
  .catch(() => {})

function shortModelName(model) {
  return shortModelNameImpl.value(model)
}

const instance = getCurrentInstance()
const appComponents = instance?.appContext?.components
const ModelPalette = appComponents?.ModelPalette
  || defineAsyncComponent(() => import('../agentCommon/components/ModelPalette.vue'))
const ComposerQuotaPopover = appComponents?.ComposerQuotaPopover
  || defineAsyncComponent(() => import('../agentCommon/components/ComposerQuotaPopover.vue'))
const NoopVoiceMicStub = { render: () => null }
const VoiceMicButton = appComponents?.VoiceMicButton
  || defineAsyncComponent(() =>
    import('../agentCommon/components/VoiceMicButton.vue').catch(() => NoopVoiceMicStub),
  )

const i18n = useI18n()
const { t } = i18n
const te = typeof i18n?.te === 'function' ? i18n.te.bind(i18n) : null
const appPrefs = useAppPreferencesStore()
const hostOpenSharedSettings = inject('hostOpenSharedSettings', null)

const isZhLocale = computed(() => {
  const rawLocale = String(i18n?.locale?.value || i18n?.locale || '').toLowerCase()
  if (rawLocale) return rawLocale.startsWith('zh')
  return /[\u4e00-\u9fff]/.test(String(t('agent.thinkingEffort') || ''))
})

function tWithFallback(key, zhFallback, enFallback = zhFallback) {
  if (te && te(key)) return t(key)
  const resolved = t(key)
  if (resolved && resolved !== key) return resolved
  return isZhLocale.value ? zhFallback : enFallback
}

const props = defineProps({
  sessionId: { type: String, default: '' },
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
const voiceMicRef = ref(null)
const fileInputRef = ref(null)
const channelPickerRef = ref(null)
const channelPopoverRef = ref(null)
const channelSearchRef = ref(null)

const textDraftStore = createScopedDraftStore({
  getScopeKey: () => props.sessionId,
  createDefault: () => '',
  isEmpty: val => !val,
})
const filesDraftStore = createScopedDraftStore({
  getScopeKey: () => props.sessionId,
  createDefault: () => [],
  isEmpty: list => !Array.isArray(list) || list.length === 0,
})
const inputText = textDraftStore.current
const isComposing = ref(false)
const pendingFiles = filesDraftStore.current
const textDragging = ref(false)
const inputHistory = ref([])

const { handleHistoryKeydown, pushToHistory } = useInputHistory()
const autosize = useTextareaAutosize({ maxHeight: 160, minHeight: 22 })
const {
  pendingImages,
  dragging,
  addImages,
  removeAt,
  onPaste,
  getImagesForScope,
  clearScope: clearImagesScope,
  releaseScope: releaseImagesScope,
  clearAllScopes: clearAllImageScopes,
  dispose,
} = useImageAttachments({ getScopeKey: () => props.sessionId })

const fileAcceptAttr = computed(() => ['image/*', ...ALLOWED_TEXT_EXTENSIONS].join(','))

// ── Channels & models (loaded across all 4 providers via masked IPC) ──
const channels = ref([])
const channelDropdownOpen = ref(false)
const channelSearch = ref('')
const modelPaletteVisible = ref(false)
let inflightChannelsPromise = null
let hasLoadedChannelsOnce = false
let channelsLoadSeq = 0

function resolveValidModelForChannel(ch, candidateModel) {
  if (!ch) return ''
  const list = Array.isArray(ch.models) ? ch.models.filter(Boolean) : []
  const trimmed = String(candidateModel || '').trim()
  if (trimmed && list.includes(trimmed)) return trimmed
  if (trimmed && !list.length && !ch.defaultModel) return trimmed
  return String(ch.defaultModel || list[0] || '').trim()
}

function syncSessionChannelIfNeeded() {
  const list = channels.value
  if (!props.sessionId || !list.length) return

  const exactById = props.providerId ? list.find(c => c.id === props.providerId) : null
  if (exactById) {
    if (props.provider !== exactById.agentType) {
      emit('update:provider', exactById.agentType)
    }
    const validModel = resolveValidModelForChannel(exactById, props.model)
    if (validModel && validModel !== props.model) {
      emit('update:model', validModel)
    }
    return
  }

  const chosen = resolveSideAskChannel(list, {
    preferredProvider: props.provider,
    preferredModel: props.model,
  })
  if (chosen.providerId && chosen.providerId !== props.providerId) {
    emit('update:providerId', chosen.providerId)
  }
  if (chosen.provider && chosen.provider !== props.provider) {
    emit('update:provider', chosen.provider)
  }
  if (chosen.model && chosen.model !== props.model) {
    emit('update:model', chosen.model)
  }
}

async function loadChannels({ force = false, ensureDefault = false } = {}) {
  if (!force && inflightChannelsPromise) {
    await inflightChannelsPromise
    if (ensureDefault) syncSessionChannelIfNeeded()
    return channels.value
  }
  if (!force && hasLoadedChannelsOnce && channels.value.length > 0) {
    if (ensureDefault) syncSessionChannelIfNeeded()
    return channels.value
  }
  const seq = ++channelsLoadSeq
  const task = (async () => {
    try {
      const res = await window.electronAPI?.chatListChannels?.()
      const list = Array.isArray(res?.channels) ? res.channels : []
      if (seq === channelsLoadSeq) {
        channels.value = list
        hasLoadedChannelsOnce = true
      }
    } catch (e) {
      console.warn('[InputArea] loadChannels failed:', e)
    } finally {
      if (inflightChannelsPromise === task) {
        inflightChannelsPromise = null
      }
    }
    return channels.value
  })()
  inflightChannelsPromise = task
  const list = await task
  if (ensureDefault) syncSessionChannelIfNeeded()
  return list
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

const activeChannelModels = computed(() => {
  const ch = activeChannel.value
  if (!ch) return []
  const list = Array.isArray(ch.models) ? ch.models.filter(Boolean) : []
  if (list.length > 0) return list
  return ch.defaultModel ? [ch.defaultModel] : []
})

const currentResolvedModel = computed(() => {
  return resolveValidModelForChannel(activeChannel.value, props.model)
})

const activeSelectionSummary = computed(() => {
  if (!channels.value.length) return t('chat.configureChannels')
  const ch = activeChannel.value
  const modelName = currentResolvedModel.value
  if (ch && modelName) return `${ch.name} · ${modelName}`
  return modelName || ch?.name || t('chat.selectModel')
})

function agentFamilyLabel(agentType) {
  if (agentType === 'claude') return 'Claude Code'
  if (agentType === 'codex') return 'Codex'
  if (agentType === 'codebuddy') return 'WorkBuddy'
  if (agentType === 'antigravity') return 'Antigravity'
  return agentType || ''
}

function agentFamilyShortLabel(agentType) {
  if (agentType === 'claude') return 'Claude'
  if (agentType === 'codex') return 'Codex'
  if (agentType === 'codebuddy') return 'WorkBuddy'
  if (agentType === 'antigravity') return 'Antigravity'
  return agentType || ''
}

const currentChannelTooltip = computed(() => {
  if (!activeChannel.value) return t('chat.noChannelsConfigured')
  return `${activeChannel.value.name} (${agentFamilyLabel(activeChannel.value.agentType)})`
})

const manageChannelsLabel = computed(() =>
  tWithFallback('chat.manageChannels', '管理渠道', 'Manage Channels'),
)

const groupedChannelSections = computed(() => {
  const q = channelSearch.value.trim().toLowerCase()
  const matched = channels.value.filter((ch) => {
    if (!q) return true
    const family = agentFamilyLabel(ch.agentType).toLowerCase()
    return ch.name.toLowerCase().includes(q)
      || ch.agentType.toLowerCase().includes(q)
      || family.includes(q)
  })
  const sections = []
  for (const agentType of AGENT_FAMILY_ORDER) {
    const items = matched.filter(ch => ch.agentType === agentType)
    if (items.length > 0) {
      sections.push({
        agentType,
        familyLabel: agentFamilyLabel(agentType),
        items,
      })
    }
  }
  const extras = matched.filter(ch => !AGENT_FAMILY_ORDER.includes(ch.agentType))
  if (extras.length > 0) {
    sections.push({
      agentType: extras[0].agentType,
      familyLabel: agentFamilyLabel(extras[0].agentType),
      items: extras,
    })
  }
  return sections
})

function isSelectedChannel(ch) {
  return Boolean(activeChannel.value && activeChannel.value.id === ch.id)
}

function selectChannel(ch) {
  if (!ch) return
  const nextModel = resolveValidModelForChannel(ch, props.model)
  if (ch.id !== props.providerId) emit('update:providerId', ch.id)
  if (ch.agentType !== props.provider) emit('update:provider', ch.agentType)
  if (nextModel && nextModel !== props.model) emit('update:model', nextModel)
  channelDropdownOpen.value = false
  channelSearch.value = ''
}

function onChannelPillClick() {
  if (!channels.value.length) {
    void loadChannels({ force: true, ensureDefault: true })
    onOpenChannelSettings()
    return
  }
  quotaPopoverVisible.value = false
  modelPaletteVisible.value = false
  if (!channelDropdownOpen.value) {
    void loadChannels({ force: true, ensureDefault: false })
  }
  channelDropdownOpen.value = !channelDropdownOpen.value
  if (channelDropdownOpen.value) {
    nextTick(() => channelSearchRef.value?.focus())
  }
}

const channelPopoverStyle = computed(() => {
  const el = channelPickerRef.value
  if (!el) return { top: '0px', left: '0px' }
  const rect = el.getBoundingClientRect()
  const maxWidth = 300
  const left = Math.min(
    Math.max(12, rect.right - maxWidth),
    Math.max(12, window.innerWidth - maxWidth - 12),
  )
  return {
    left: `${left}px`,
    bottom: `${window.innerHeight - rect.top + 6}px`,
    width: `${maxWidth}px`,
  }
})

function closeChannelDropdown(e) {
  if (!channelDropdownOpen.value) return
  if (channelPickerRef.value?.contains(e.target)) return
  if (channelPopoverRef.value?.contains(e.target)) return
  channelDropdownOpen.value = false
}

watch(channelDropdownOpen, (open) => {
  if (open) document.addEventListener('pointerdown', closeChannelDropdown, true)
  else document.removeEventListener('pointerdown', closeChannelDropdown, true)
})

function onOpenChannelSettings(explicitTab) {
  channelDropdownOpen.value = false
  quotaPopoverVisible.value = false
  modelPaletteVisible.value = false
  const tabKey = explicitTab || activeChannel.value?.agentType || props.provider || 'claude'
  if (typeof hostOpenSharedSettings === 'function') {
    hostOpenSharedSettings(tabKey)
  } else {
    window.dispatchEvent(new CustomEvent('mindcraft-open-settings', { detail: { tab: tabKey } }))
  }
}

// ── Quota capsule & ComposerQuotaPopover ──
const quotaPopoverVisible = ref(false)
const quotaLoading = ref(false)
const quotaSnapshot = ref(null)
let quotaRequestSeq = 0

function resetQuotaSnapshot({ refreshIfOpen = true } = {}) {
  quotaRequestSeq += 1
  quotaSnapshot.value = null
  quotaLoading.value = false
  if (!activeChannel.value) {
    quotaPopoverVisible.value = false
    return
  }
  if (refreshIfOpen && quotaPopoverVisible.value) {
    void refreshQuota({ forceRefresh: false })
  }
}

async function refreshQuota({ forceRefresh = false } = {}) {
  const ch = activeChannel.value
  if (!ch) return null
  const seq = ++quotaRequestSeq
  quotaLoading.value = true
  try {
    const res = await window.electronAPI?.chatQueryQuota?.({
      providerId: ch.id,
      provider: ch.agentType,
      model: currentResolvedModel.value,
      forceRefresh: Boolean(forceRefresh),
    })
    if (seq === quotaRequestSeq && res && typeof res === 'object') {
      quotaSnapshot.value = res
    }
    return res
  } catch (err) {
    if (seq === quotaRequestSeq) {
      quotaSnapshot.value = {
        ok: false,
        kind: 'error',
        reason: 'network_error',
        error: String(err?.message || err || '').slice(0, 160),
        queriedAt: Date.now(),
      }
    }
    return null
  } finally {
    if (seq === quotaRequestSeq) {
      quotaLoading.value = false
    }
  }
}

function toggleQuotaPopover() {
  if (!activeChannel.value) return
  if (quotaPopoverVisible.value) {
    quotaPopoverVisible.value = false
    return
  }
  channelDropdownOpen.value = false
  modelPaletteVisible.value = false
  quotaPopoverVisible.value = true
  void refreshQuota({ forceRefresh: false })
}

function onQuotaOpenSettings() {
  onOpenChannelSettings(activeChannel.value?.agentType)
}

watch(
  () => [activeChannel.value?.id || '', currentResolvedModel.value],
  ([nextChId, nextModel], [prevChId, prevModel] = []) => {
    if (nextChId !== prevChId || nextModel !== prevModel) {
      resetQuotaSnapshot({ refreshIfOpen: true })
    }
  },
)

// ── Model & Thinking Effort via shared ModelPalette ──
const normalizedThinkingLevel = computed(() => {
  const raw = String(props.thinkingLevel || '').trim().toLowerCase()
  return VALID_THINKING_LEVELS.has(raw) ? raw : 'off'
})

const thinkingBadgeText = computed(() => {
  const lvl = normalizedThinkingLevel.value
  if (lvl === 'low') return t('chat.low')
  if (lvl === 'medium') return t('chat.medium')
  if (lvl === 'high') return t('chat.high')
  return ''
})

const modelButtonModelText = computed(() => {
  const current = currentResolvedModel.value
  if (!current) return t('chat.selectModel')
  return shortModelName(current) || current
})

const modelPillTooltip = computed(() => {
  const current = currentResolvedModel.value
  if (!current) return t('chat.selectModel')
  return thinkingBadgeText.value
    ? `${current} · ${thinkingBadgeText.value}`
    : current
})

const paletteModelItems = computed(() =>
  activeChannelModels.value.map(id => ({
    id,
    name: shortModelName(id) || id,
    desc: id,
  })),
)

const chatPaletteEfforts = computed(() => {
  const offOption = (te && te('chat.off'))
    ? { id: 'off', labelKey: 'chat.off' }
    : { id: 'off', name: isZhLocale.value ? '关' : 'Off' }
  return [
    offOption,
    { id: 'low', labelKey: 'slashCmd.effortLow' },
    { id: 'medium', labelKey: 'slashCmd.effortMedium' },
    { id: 'high', labelKey: 'slashCmd.effortHigh' },
  ]
})

function openModelPalette() {
  if (!activeChannel.value || !activeChannelModels.value.length) return
  channelDropdownOpen.value = false
  quotaPopoverVisible.value = false
  void loadChannels({ force: true, ensureDefault: false })
  modelPaletteVisible.value = true
}

function onModelPaletteEffortChange(effortId) {
  const next = VALID_THINKING_LEVELS.has(effortId) ? effortId : 'off'
  if (next !== normalizedThinkingLevel.value) {
    emit('update:thinkingLevel', next)
  }
}

function onModelPaletteConfirm(selection) {
  modelPaletteVisible.value = false
  if (!selection) return
  const pickedModel = String(selection.model || '').trim()
  if (pickedModel && pickedModel !== props.model) {
    emit('update:model', pickedModel)
  }
  const pickedEffort = String(selection.effort || '').trim().toLowerCase()
  if (VALID_THINKING_LEVELS.has(pickedEffort) && pickedEffort !== normalizedThinkingLevel.value) {
    emit('update:thinkingLevel', pickedEffort)
  }
}

function onModelPaletteCancel() {
  modelPaletteVisible.value = false
}

// ── Send Preferences ──
const placeholderText = computed(() => {
  return appPrefs.sendKey === 'ctrl+enter'
    ? t('chat.placeholderCtrlEnter')
    : t('chat.placeholder')
})

const sendBtnTitle = computed(() => {
  return appPrefs.sendKey === 'ctrl+enter' ? t('chat.sendCtrlEnter') : t('chat.send')
})

const isVoiceListening = computed(() => Boolean(unref(voiceMicRef.value?.isListening)))
const getVoiceTextarea = () => textareaRef.value
const getVoiceText = () => String(inputText.value || '')
const setVoiceText = (nextVal, caretPos) => {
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
}
const onCommitVoiceScopeDraft = (originScopeKey, committedText) => {
  if (originScopeKey !== undefined && originScopeKey !== null && originScopeKey === props.sessionId) {
    textDraftStore.setForScope(originScopeKey, committedText)
  }
}
function onVoiceAutoSend() {
  if (!props.isStreaming && canSend.value) void doSend()
}

const canSend = computed(() => Boolean(
  inputText.value.trim()
  || pendingImages.value.length > 0
  || pendingFiles.value.length > 0
  || isVoiceListening.value,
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
    if (!props.isStreaming && canSend.value) void doSend()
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
  const targetSessionId = props.sessionId
  const startFileGen = filesDraftStore.getScopeGeneration(targetSessionId)
  const images = []
  const others = []
  for (const f of files) {
    if (f.type && f.type.startsWith('image/')) images.push(f)
    else others.push(f)
  }

  if (images.length > 0) {
    await addImages(images, targetSessionId)
  }

  for (const f of others) {
    if (filesDraftStore.getScopeGeneration(targetSessionId) !== startFileGen) break
    const bucket = filesDraftStore.ensureForScope(targetSessionId)
    if (bucket.length >= MAX_PENDING_FILES) {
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
      if (filesDraftStore.getScopeGeneration(targetSessionId) !== startFileGen) break
      const latestBucket = filesDraftStore.ensureForScope(targetSessionId)
      if (latestBucket.length >= MAX_PENDING_FILES) break
      latestBucket.push({ name: f.name, size: f.size, content })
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

let sendingFlushInFlight = false

async function doSend() {
  if (props.isStreaming || !canSend.value || sendingFlushInFlight) return
  const sendingSessionId = props.sessionId
  if (isVoiceListening.value && typeof voiceMicRef.value?.flushBeforeSend === 'function') {
    sendingFlushInFlight = true
    try {
      await voiceMicRef.value.flushBeforeSend()
    } finally {
      sendingFlushInFlight = false
    }
  }
  if (props.isStreaming || props.sessionId !== sendingSessionId) return
  const text = String(textDraftStore.getForScope(sendingSessionId) || '').trim()
  const images = [...getImagesForScope(sendingSessionId)]
  const files = [...filesDraftStore.getForScope(sendingSessionId)]
  if (!text && images.length === 0 && files.length === 0) return

  if (text) pushToHistory(inputHistory.value, text)

  textDraftStore.clearScope(sendingSessionId)
  clearImagesScope(sendingSessionId)
  filesDraftStore.clearScope(sendingSessionId)
  nextTick(() => autosize.resizeNow())

  emit('send', text, images, files, sendingSessionId)
}

function releaseSessionAttachments(sessionId) {
  if (!sessionId) return
  if (sessionId === props.sessionId && isVoiceListening.value) {
    voiceMicRef.value?.flushAndStopOnScopeChange?.(sessionId)
  }
  releaseImagesScope(sessionId)
  filesDraftStore.releaseScope(sessionId)
  textDraftStore.releaseScope(sessionId)
}

function onChannelsInvalidated() {
  resetQuotaSnapshot({ refreshIfOpen: false })
  void loadChannels({ force: true, ensureDefault: true }).then(() => {
    if (quotaPopoverVisible.value && activeChannel.value) {
      void refreshQuota({ forceRefresh: true })
    }
  })
}

watch(() => props.sessionId, (nextId, prevId) => {
  if (nextId !== prevId) {
    channelDropdownOpen.value = false
    modelPaletteVisible.value = false
    quotaPopoverVisible.value = false
    if (isVoiceListening.value) {
      voiceMicRef.value?.flushAndStopOnScopeChange?.(prevId)
    }
  }
  syncSessionChannelIfNeeded()
  nextTick(() => autosize.resizeNow())
})

watch(() => [props.providerId, props.provider, channels.value.length], () => {
  syncSessionChannelIfNeeded()
})

onMounted(() => {
  if (textareaRef.value) autosize.bindTextarea(textareaRef.value)
  void loadChannels({ force: true, ensureDefault: true })
  window.addEventListener('mindcraft-provider-activated', onChannelsInvalidated)
  window.addEventListener('mindcraft-channels-changed', onChannelsInvalidated)
  window.addEventListener('mindcraft-settings-closed', onChannelsInvalidated)
})

onUnmounted(() => {
  voiceMicRef.value?.flushAndStopOnScopeChange?.(props.sessionId)
  document.removeEventListener('pointerdown', closeChannelDropdown, true)
  window.removeEventListener('mindcraft-provider-activated', onChannelsInvalidated)
  window.removeEventListener('mindcraft-channels-changed', onChannelsInvalidated)
  window.removeEventListener('mindcraft-settings-closed', onChannelsInvalidated)
  clearAllImageScopes()
  filesDraftStore.clearAllScopes()
  textDraftStore.clearAllScopes()
  dispose()
})

defineExpose({
  focus: () => textareaRef.value?.focus(),
  ensureChannelsLoaded: (opts = {}) => loadChannels({ force: false, ensureDefault: false, ...opts }),
  reloadChannels: (opts = {}) => loadChannels({ force: true, ensureDefault: true, ...opts }),
  releaseSessionAttachments,
})
</script>

<style scoped>
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.chat-input-area {
  position: relative;
  padding: 8px 16px 10px;
  flex-shrink: 0;
  background: var(--cc-bg);
  border-top: 1px solid var(--cc-border-light);
  width: 100%;
  box-sizing: border-box;
  container-type: inline-size;
}

.chat-composer-inner {
  width: 100%;
  max-width: 840px;
  margin: 0 auto;
  position: relative;
}

.input-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  background: var(--cc-bg-secondary, var(--cc-bg-surface));
  border: 1px solid var(--cc-border);
  border-radius: 10px;
  padding: 6px 6px 6px 11px;
  min-height: 26px;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.input-card:focus-within {
  border-color: var(--cc-primary, var(--cc-accent));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--cc-primary, var(--cc-accent)) 22%, transparent);
}

.file-attachment-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 2px;
}
.file-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 220px;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--cc-bg-hover);
  border: 1px solid var(--cc-border-light);
  font-size: 12px;
  color: var(--cc-text, var(--cc-text-primary));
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

.input-editor-row {
  display: flex;
  align-items: flex-end;
  gap: 6px;
  width: 100%;
  min-width: 0;
}

.chat-textarea {
  flex: 1;
  min-width: 0;
  min-height: 22px;
  max-height: 160px;
  border: none;
  outline: none;
  resize: none;
  background: transparent;
  color: var(--cc-text, var(--cc-text-primary));
  font-size: var(--mc-chat-font-size, 13.5px);
  line-height: 1.5;
  font-family: inherit;
  padding: 3px 0;
  box-sizing: border-box;
  overflow-y: auto;
}
.chat-textarea:focus {
  box-shadow: none !important;
}
.chat-textarea::placeholder {
  color: var(--cc-text-placeholder, var(--cc-text-dim));
}

.chat-input-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.ctrl-send-btn,
.ctrl-stop-btn {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.14s, box-shadow 0.14s, transform 0.08s, opacity 0.14s;
}
.ctrl-send-btn {
  background: var(--cc-primary, var(--cc-accent));
  color: var(--cc-btn-primary-text, #fff);
}
.ctrl-send-btn:not(:disabled):hover {
  background: var(--cc-primary-hover, var(--cc-primary, var(--cc-accent)));
}
.ctrl-send-btn:disabled {
  background: var(--cc-btn-disabled-bg, rgba(128, 128, 128, 0.22));
  color: var(--cc-btn-disabled-text, rgba(255, 255, 255, 0.4));
  cursor: default;
}
.ctrl-stop-btn {
  background: #dc4c4c;
  color: #fff;
  box-shadow: 0 0 0 2px rgba(220, 76, 76, 0.2), 0 2px 8px rgba(220, 76, 76, 0.28);
}
.ctrl-stop-btn:hover {
  background: #c93e3e;
  box-shadow: 0 0 0 3px rgba(220, 76, 76, 0.26), 0 2px 10px rgba(220, 76, 76, 0.36);
}
.ctrl-stop-btn:active {
  transform: scale(0.96);
}

.hidden-file-input {
  display: none;
}

/* ── Bottom toolbar: 26px compact capsules matching CliAgentPanelShell .cli-toolbar ── */
.input-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 6px;
}

.toolbar-left {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  min-width: 0;
}

.toolbar-right {
  display: flex;
  align-items: center;
  flex-shrink: 1;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
  min-width: 0;
}

.toolbar-btn {
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--cc-border-strong, var(--cc-border));
  border-radius: 6px;
  background: var(--cc-bg-tertiary, transparent);
  color: var(--cc-text-muted, var(--cc-text-secondary));
  cursor: pointer;
  padding: 0;
  flex-shrink: 0;
  transition: color 0.15s, background 0.15s, border-color 0.15s, transform 0.08s;
}
.toolbar-btn:hover:not(:disabled) {
  color: var(--cc-primary, var(--cc-accent));
  background: var(--cc-border, var(--cc-bg-hover));
  border-color: var(--cc-primary, var(--cc-accent));
}
.toolbar-btn:active:not(:disabled) {
  transform: translateY(1px);
}
.toolbar-btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--cc-primary, var(--cc-accent)) 55%, transparent);
  outline-offset: 1px;
}

.web-search-pill {
  height: 26px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid var(--cc-border);
  background: transparent;
  color: var(--cc-text-muted, var(--cc-text-secondary));
  font-size: 11.5px;
  font-family: inherit;
  line-height: 1.4;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.15s, background 0.15s, border-color 0.15s, box-shadow 0.15s;
}
.web-search-pill:hover {
  border-color: var(--cc-border-strong, var(--cc-border));
  background: var(--cc-bg-tertiary, var(--cc-bg-hover));
  color: var(--cc-text-secondary, var(--cc-text));
}
.web-search-pill.active {
  border-color: color-mix(in srgb, var(--cc-primary, var(--cc-accent)) 62%, var(--cc-border));
  background: color-mix(in srgb, var(--cc-primary, var(--cc-accent)) 13%, var(--cc-bg-secondary, transparent));
  color: var(--cc-primary, var(--cc-accent));
  font-weight: 500;
}
.web-search-pill:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--cc-primary, var(--cc-accent)) 55%, transparent);
  outline-offset: 1px;
}
.web-search-icon {
  flex-shrink: 0;
  opacity: 0.88;
}
.web-search-pill.active .web-search-icon {
  opacity: 1;
}
.web-search-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--cc-primary, var(--cc-accent));
  box-shadow: 0 0 6px color-mix(in srgb, var(--cc-primary, var(--cc-accent)) 75%, transparent);
  flex-shrink: 0;
}

/* Shared 26px right-side capsule tokens aligned with .cli-toolbar .mode-select */
.mode-select {
  height: 26px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--cc-border-strong, var(--cc-border));
  background: var(--cc-bg-secondary, var(--cc-bg-surface));
  color: var(--cc-text-secondary);
  font-size: 11.5px;
  font-family: inherit;
  line-height: 1.45;
  outline: none;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  transition: color 0.14s, background-color 0.14s, border-color 0.14s, transform 0.08s;
}
.mode-select:hover:not(:disabled) {
  border-color: var(--cc-border-strong, var(--cc-border));
  color: var(--cc-text, var(--cc-text-primary));
  background-color: var(--cc-bg-tertiary, var(--cc-bg-hover));
}
.mode-select:active:not(:disabled) {
  transform: translateY(1px);
}
.mode-select:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--cc-primary, var(--cc-accent)) 55%, transparent);
  outline-offset: 1px;
}
.mode-select.open,
.mode-select[aria-expanded="true"] {
  border-color: var(--cc-primary, var(--cc-accent));
  color: var(--cc-text, var(--cc-text-primary));
  background-color: color-mix(in srgb, var(--cc-primary, var(--cc-accent)) 12%, var(--cc-bg-secondary, transparent));
}
.mode-select:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.mode-select.placeholder {
  color: var(--cc-text-dim);
}

.toolbar-quota-wrap,
.channel-picker {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.quota-btn {
  min-width: 0;
  max-width: 116px;
  border-color: var(--cc-border);
  background-color: transparent;
  color: var(--cc-text-muted, var(--cc-text-secondary));
}
.quota-btn:hover:not(:disabled) {
  border-color: var(--cc-border-strong, var(--cc-border));
  background-color: var(--cc-bg-tertiary, var(--cc-bg-hover));
  color: var(--cc-text-secondary);
}

.channel-picker-btn {
  min-width: 0;
  max-width: 220px;
}
.channel-picker-btn.empty {
  border-color: color-mix(in srgb, var(--cc-primary, var(--cc-accent)) 60%, var(--cc-border));
  color: var(--cc-primary, var(--cc-accent));
  background-color: color-mix(in srgb, var(--cc-primary, var(--cc-accent)) 9%, transparent);
}
.channel-picker-name,
.channel-empty-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.channel-family-badge {
  font-size: 10px;
  line-height: 1.35;
  padding: 0 5px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--cc-border) 55%, transparent);
  color: var(--cc-text-muted, var(--cc-text-dim));
  flex-shrink: 0;
}

.cli-model-btn {
  min-width: 118px;
  max-width: 240px;
}

.toolbar-pill-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  opacity: 0.82;
}
.toolbar-pill-caret {
  flex-shrink: 0;
  margin-left: auto;
  opacity: 0.65;
  transition: transform 0.12s;
}
.mode-select.open .toolbar-pill-caret {
  transform: rotate(180deg);
}
.toolbar-pill-label {
  display: inline-flex;
  align-items: center;
  flex: 1 1 auto;
  min-width: 0;
  line-height: 1.5;
  overflow: hidden;
  white-space: nowrap;
}
.toolbar-pill-model {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.toolbar-pill-effort {
  flex: 0 0 auto;
  white-space: nowrap;
  color: var(--cc-primary, var(--cc-accent));
  font-weight: 500;
}

.provider-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--cc-primary, var(--cc-accent));
}
.provider-dot.is-claude { background: #d97757; }
.provider-dot.is-codex { background: #10a37f; }
.provider-dot.is-codebuddy { background: #3b82f6; }
.provider-dot.is-antigravity { background: #8b5cf6; }

@container (max-width: 480px) {
  .channel-family-badge {
    display: none;
  }
  .web-search-pill {
    padding: 0 7px;
  }
  .cli-model-btn {
    min-width: 96px;
    max-width: 180px;
  }
}

.drop-overlay {
  position: absolute;
  inset: 6px 14px 8px;
  border: 2px dashed var(--cc-primary, var(--cc-accent));
  border-radius: 12px;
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
.chat-channel-popover {
  position: fixed;
  z-index: 9999;
  background: var(--cc-bg-elevated, var(--cc-dialog-bg, #1e1f24));
  border: 1px solid var(--cc-border-strong, var(--cc-dialog-border, #333640));
  border-radius: 10px;
  box-shadow: 0 10px 28px var(--cc-shadow, rgba(0, 0, 0, 0.36));
  display: flex;
  flex-direction: column;
  max-height: 360px;
  overflow: hidden;
}
.chat-channel-popover .popover-search-wrap {
  padding: 8px 8px 6px;
  border-bottom: 1px solid var(--cc-border-light, rgba(255, 255, 255, 0.08));
}
.chat-channel-popover .popover-search-input {
  width: 100%;
  height: 28px;
  padding: 0 9px;
  border: 1px solid var(--cc-border, #333);
  border-radius: 6px;
  background: var(--cc-bg-secondary, var(--cc-bg-surface, #16171b));
  color: var(--cc-text, var(--cc-text-primary, #eee));
  font-size: 12px;
  outline: none;
  box-sizing: border-box;
}
.chat-channel-popover .popover-search-input:focus {
  border-color: var(--cc-primary, var(--cc-accent, #c6613f));
}
.chat-channel-popover .popover-list {
  flex: 1;
  overflow-y: auto;
  padding: 6px;
}
.chat-channel-popover .popover-empty {
  padding: 18px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--cc-text-dim, #888);
}
.chat-channel-popover .channel-family-group + .channel-family-group {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--cc-border-light, rgba(255, 255, 255, 0.06));
}
.chat-channel-popover .channel-family-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--cc-text-dim, #888);
  letter-spacing: 0.01em;
}
.chat-channel-popover .provider-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--cc-primary, #c6613f);
}
.chat-channel-popover .provider-dot.is-claude { background: #d97757; }
.chat-channel-popover .provider-dot.is-codex { background: #10a37f; }
.chat-channel-popover .provider-dot.is-codebuddy { background: #3b82f6; }
.chat-channel-popover .provider-dot.is-antigravity { background: #8b5cf6; }
.chat-channel-popover .channel-option-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--cc-text, var(--cc-text-primary, #e5e5e5));
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  text-align: left;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.chat-channel-popover .channel-option-btn:hover:not(.selected) {
  background: var(--cc-bg-hover, rgba(255, 255, 255, 0.08));
}
.chat-channel-popover .channel-option-btn.selected {
  background: color-mix(in srgb, var(--cc-primary, var(--cc-accent, #c6613f)) 15%, transparent);
  box-shadow: inset 2.5px 0 0 var(--cc-primary, var(--cc-accent, #c6613f));
  color: var(--cc-primary, var(--cc-accent, #c6613f));
  font-weight: 600;
}
.chat-channel-popover .channel-option-main {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1 1 auto;
}
.chat-channel-popover .channel-option-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chat-channel-popover .channel-option-family {
  margin-left: auto;
  font-size: 10px;
  font-weight: 400;
  padding: 1px 5px;
  border-radius: 4px;
  color: var(--cc-text-dim, #888);
  background: color-mix(in srgb, var(--cc-border, #333) 50%, transparent);
  flex-shrink: 0;
}
.chat-channel-popover .channel-option-check {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--cc-primary, var(--cc-accent, #c6613f));
}
.chat-channel-popover .popover-footer {
  padding: 6px 8px;
  border-top: 1px solid var(--cc-border-light, rgba(255, 255, 255, 0.08));
}
.chat-channel-popover .popover-settings-btn {
  width: 100%;
  height: 28px;
  display: flex;
  align-items: center;
  gap: 6px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--cc-text-secondary, #aaa);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  text-align: left;
  padding: 0 8px;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.chat-channel-popover .popover-settings-btn:hover {
  background: var(--cc-bg-hover, rgba(255, 255, 255, 0.08));
  color: var(--cc-text, var(--cc-text-primary, #eee));
}
</style>
