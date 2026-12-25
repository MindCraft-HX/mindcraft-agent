<template>
  <div
    ref="rootRef"
    class="chat-view"
    :class="[themeClass, { 'is-focus-split': isFocusSplit, 'is-split-drawer-open': isFocusSplit && splitSidebarDrawerOpen }]"
    tabindex="-1"
  >
    <!-- Session sidebar -->
    <SessionList
      :sessions="sessionList"
      :current-id="currentSessionId"
      :streaming-ids="streamingSessionIds"
      :collapsed="sidebarCollapsed"
      @create="onNewSession"
      @select="onSwitchSession"
      @delete="onRequestDeleteSession"
      @rename="onRenameSession"
      @pin="onPinSession"
      @export-session="onExportSessionById"
      @toggle-collapse="toggleSidebarCollapse"
    />

    <!-- Main chat column -->
    <div class="chat-main" @pointerdown="closeSplitSidebarDrawer">
      <!-- Clean, minimal topbar -->
      <div class="chat-topbar">
        <span class="chat-title">{{ currentSession.title || $t('chat.newChat') }}</span>
        <!-- Project origin pill for Side-Ask threads -->
        <div v-if="currentSession.sourceMeta" ref="sourcePillRef" class="source-pill-anchor">
          <button
            type="button"
            class="chat-source-pill"
            :class="{ 'is-open': sourcePopoverOpen }"
            :title="$t('chat.sourcePillTitle')"
            @click="toggleSourcePopover"
          >
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="4" cy="4" r="1.5" />
              <circle cx="4" cy="12" r="1.5" />
              <circle cx="12" cy="5.5" r="1.5" />
              <path d="M4 5.5v5" />
              <path d="M4 10c0-2.5 2-4.5 6.5-4.5" />
            </svg>
            <span class="chat-source-pill-text">{{ $t('chat.sourceFrom', { origin: sourceOriginLabel }) }}</span>
          </button>
        </div>
        <div class="chat-topbar-actions">
          <span v-if="currentSession.contextSummary" class="chat-summary-indicator" :title="$t('chat.compressed')">
            <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
              <path d="M3 2h8l3 4v8a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z" />
            </svg>
          </span>

          <!-- Optional minimal Role / System Prompt trigger -->
          <div ref="promptBtnRef" class="prompt-popover-anchor">
            <button
              type="button"
              class="topbar-btn"
              :class="{ 'is-active': hasCustomRoleOrPrompt }"
              :title="$t('chat.systemPromptTitle')"
              @click="togglePromptPopover"
            >
              {{ activePresetBadge }}
            </button>
          </div>

          <button
            type="button"
            class="topbar-btn"
            :disabled="!currentSession.messages.length"
            :title="$t('chat.exportMarkdown')"
            @click="onExportCurrentSession"
          >{{ $t('chat.exportShort') }}</button>

          <button
            type="button"
            class="topbar-btn"
            :disabled="isStreaming || (!currentSession.messages.length && !currentSession.contextSummary)"
            :title="$t('chat.clearContext')"
            @click="clearContext"
          >{{ $t('chat.clearShort') }}</button>

          <button
            type="button"
            class="topbar-btn"
            :disabled="isStreaming || (!currentSession.messages.length && !currentSession.contextSummary)"
            :title="$t('chat.compress')"
            @click="onCompress"
          >{{ $t('chat.compressShort') }}</button>

          <!-- Workbench split/fullscreen button -->
          <button
            v-if="splitTarget"
            type="button"
            class="topbar-btn"
            :title="$t(splitTarget === 'left' ? 'chat.toggleFull' : 'chat.togglePaged')"
            @click="emit('split-right')"
          >{{ $t(splitTarget === 'left' ? 'chat.toggleFull' : 'chat.togglePaged') }}</button>
        </div>
        <div class="drag-spacer"></div>
      </div>

      <!-- Optional Role / System Prompt lightweight popover -->
      <Teleport to="body">
        <div
          v-if="promptPopoverOpen"
          ref="promptPopoverRef"
          class="chat-prompt-popover"
          :style="promptPopoverStyle"
          @pointerdown.stop
        >
          <div class="prompt-popover-head">
            <span class="prompt-popover-title">{{ $t('chat.systemPromptTitle') }}</span>
            <button
              v-if="hasCustomRoleOrPrompt"
              type="button"
              class="prompt-reset-btn"
              @click="resetRoleAndPrompt"
            >{{ $t('chat.resetDefault') }}</button>
          </div>

          <div class="prompt-preset-grid">
            <button
              v-for="p in rolePresets"
              :key="p.id"
              type="button"
              class="prompt-preset-btn"
              :class="{ active: (currentSession.presetId || 'default') === p.id }"
              :title="$t(p.descKey)"
              @click="onSelectPreset(p.id)"
            >
              {{ $t(p.labelKey) }}
            </button>
          </div>

          <label class="prompt-custom-label">{{ $t('chat.customSystemPrompt') }}</label>
          <textarea
            v-model="promptDraft"
            class="prompt-custom-textarea"
            rows="4"
            :placeholder="$t('chat.customSystemPromptPlaceholder')"
            @blur="commitCustomPrompt"
          ></textarea>
          <div class="prompt-popover-footer">
            <span class="prompt-scope-hint">{{ $t('chat.systemPromptScopeHint') }}</span>
            <button type="button" class="prompt-done-btn" @click="closePromptPopover">{{ $t('common.confirm') }}</button>
          </div>
        </div>
      </Teleport>

      <!-- Project source context popover -->
      <Teleport to="body">
        <div
          v-if="sourcePopoverOpen && currentSession.sourceMeta"
          ref="sourcePopoverRef"
          class="chat-source-popover"
          :style="sourcePopoverStyle"
          @pointerdown.stop
        >
          <div class="source-popover-head">
            <span class="source-popover-title">{{ $t('chat.sourceContextTitle') }}</span>
            <button
              type="button"
              class="source-jump-btn"
              @click="jumpBackToProjectSession"
            >{{ $t('chat.jumpBackToProject') }}</button>
          </div>
          <div class="source-popover-meta">
            <span v-if="currentSession.sourceMeta.projectName">{{ currentSession.sourceMeta.projectName }}</span>
            <span v-if="currentSession.sourceMeta.projectName && currentSession.sourceMeta.sessionTitle" class="source-meta-sep">·</span>
            <span v-if="currentSession.sourceMeta.sessionTitle">{{ currentSession.sourceMeta.sessionTitle }}</span>
          </div>
          <pre v-if="currentSession.contextSnapshot" class="source-popover-snapshot">{{ currentSession.contextSnapshot }}</pre>
          <p v-else class="source-popover-empty">{{ $t('chat.sourceSnapshotEmpty') }}</p>
        </div>
      </Teleport>

      <!-- Message list -->
      <MessageList
        :session-id="currentSessionId || ''"
        :messages="currentSession.messages"
        :is-streaming="isStreaming"
        :active-tool-call="activeToolCall"
        :error="streamError"
        :web-search-enabled="currentSession.webSearchEnabled"
        :active-preset-id="currentSession.presetId || 'default'"
        :has-project-source="Boolean(currentSession.sourceMeta)"
        :visible="normalizedSurfaceState.visible"
        @preview-image="openLightbox"
        @regenerate="onRegenerate"
        @edit-resend="onEditAndResend"
        @select-preset="onSelectPreset"
        @insert-to-project="onInsertToProject"
      />

      <!-- Input area -->
      <InputArea
        ref="inputRef"
        :session-id="currentSessionId || ''"
        :provider-id="currentSession.providerId"
        :provider="currentSession.provider"
        :model="currentSession.model"
        :thinking-level="currentSession.thinkingLevel"
        :web-search-enabled="currentSession.webSearchEnabled"
        :is-streaming="isStreaming"
        @update:provider-id="onProviderIdUpdate"
        @update:provider="onProviderUpdate"
        @update:model="onModelUpdate"
        @update:thinking-level="onThinkingLevelUpdate"
        @update:web-search-enabled="onWebSearchUpdate"
        @preview-image="openLightbox"
        @send="onSend"
        @stop="onStop"
      />

      <!-- Shared multi-image Lightbox -->
      <ImageLightbox
        :src="lightboxSrc"
        :images="lightboxImages"
        :index="lightboxIndex"
        @close="closeLightbox"
        @prev="stepLightbox(-1)"
        @next="stepLightbox(1)"
      />

      <!-- Shared ConfirmDialog for session delete -->
      <ConfirmDialog ref="confirmDialogRef" />
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import { useClaudeThemeStore } from '../stores/claudeTheme.js'
import { useChatSession } from '../composables/useChatSession.js'
import { useChatStream } from '../composables/useChatStream.js'
import { createChatWorkbenchAdapter } from '../workbench/chatAdapter.mjs'
import { normalizeSurfaceState } from '../workbench/surfaceState.mjs'
import { CHAT_ROLE_PRESETS, exportSessionToMarkdown, getRolePresetById } from '../components/chat/chatPresets.mjs'
import {
  JUMP_TO_SESSION_EVENT,
  SIDE_ASK_EVENT,
  consumeNextPendingSideAsk,
  consumePendingSideAsk,
  dispatchInsertToProject,
  resolveSideAskChannel,
} from '../components/agentCommon/utils/sideAskBus.mjs'
import ImageLightbox from '../components/agentCommon/components/ImageLightbox.vue'
import ConfirmDialog from '../components/agentCommon/components/ConfirmDialog.vue'
import SessionList from '../components/chat/SessionList.vue'
import MessageList from '../components/chat/MessageList.vue'
import InputArea from '../components/chat/InputArea.vue'

const props = defineProps({
  surfaceState: {
    type: Object,
    default: () => ({ visible: true, active: true, groupId: 'route' }),
  },
  splitTarget: { type: String, default: '' },
})

const emit = defineEmits(['split-right'])

const { t } = useI18n()
const claudeTheme = useClaudeThemeStore()
const themeClass = computed(() => `cc-theme-${claudeTheme.theme}`)
const normalizedSurfaceState = computed(() => normalizeSurfaceState(props.surfaceState))
const isFocusSplit = computed(() => normalizedSurfaceState.value.focusSplit === true)

const chatSession = useChatSession()
const {
  sessionList,
  currentSessionId,
  currentSession,
  hasCurrentSession,
  getSessionRecord,
  loadList,
  createSession,
  switchSession,
  saveSessionById,
  deleteSession,
  renameSession,
  togglePinSession,
  updateSessionMetaById,
  clearSessionMessages,
  setSessionSummary,
} = chatSession

const {
  isStreaming,
  streamError,
  activeToolCall,
  streamingSessionIds,
  isSessionStreaming,
  setSessionError,
  sendMessage,
  regenerateAt,
  editAndResend,
  stopStreaming,
  compressContext,
} = useChatStream(chatSession)

// UI state：分屏默认收起，手动展开只开启临时浮层；单屏保留独立手动折叠状态（并持久化）。
const CHAT_FULLSCREEN_SIDEBAR_KEY = 'mc_chat_fullscreen_sidebar_collapsed'
const singlePaneSidebarCollapsed = ref(false)
try {
  if (typeof localStorage !== 'undefined' && localStorage.getItem(CHAT_FULLSCREEN_SIDEBAR_KEY) === '1') {
    singlePaneSidebarCollapsed.value = true
  }
} catch (_) { /* ignore storage errors in SSR/Node tests */ }
watch(singlePaneSidebarCollapsed, (collapsed) => {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CHAT_FULLSCREEN_SIDEBAR_KEY, collapsed ? '1' : '0')
    }
  } catch (_) { /* ignore */ }
})
const splitSidebarDrawerOpen = ref(false)
watch(isFocusSplit, () => { splitSidebarDrawerOpen.value = false })
watch(() => normalizedSurfaceState.value.visible, (visible) => {
  if (!visible) splitSidebarDrawerOpen.value = false
})
const sidebarCollapsed = computed(() => isFocusSplit.value ? !splitSidebarDrawerOpen.value : singlePaneSidebarCollapsed.value)

function toggleSidebarCollapse() {
  if (isFocusSplit.value) splitSidebarDrawerOpen.value = !splitSidebarDrawerOpen.value
  else singlePaneSidebarCollapsed.value = !singlePaneSidebarCollapsed.value
}

function closeSplitSidebarDrawer() {
  if (isFocusSplit.value && splitSidebarDrawerOpen.value) splitSidebarDrawerOpen.value = false
}

const inputRef = ref(null)
const rootRef = ref(null)
const confirmDialogRef = ref(null)
let workbenchAdapter = null

// ── Shared ImageLightbox state (handles string | { src, images, index } | { dataUrl | mediaType, data }) ──
const lightboxSrc = ref(null)
const lightboxImages = ref([])
const lightboxIndex = ref(0)

function toImageUrl(item) {
  if (!item) return ''
  if (typeof item === 'string') return item
  if (item.src) return item.src
  if (item.dataUrl) return item.dataUrl
  if (item.url) return item.url
  const data = item.base64 || item.data
  const type = item.mediaType || item.media_type || 'image/png'
  return data ? `data:${type};base64,${data}` : ''
}

function openLightbox(payload) {
  if (!payload) return
  if (typeof payload === 'object' && Array.isArray(payload.images) && payload.images.length) {
    const urls = payload.images.map(toImageUrl).filter(Boolean)
    const idx = Number.isInteger(payload.index) ? Math.min(Math.max(0, payload.index), urls.length - 1) : 0
    lightboxImages.value = urls
    lightboxIndex.value = idx
    lightboxSrc.value = toImageUrl(payload.src) || urls[idx] || null
    return
  }
  const url = toImageUrl(payload)
  if (!url) return
  lightboxImages.value = [url]
  lightboxIndex.value = 0
  lightboxSrc.value = url
}

function closeLightbox() {
  lightboxSrc.value = null
  lightboxImages.value = []
  lightboxIndex.value = 0
}

function stepLightbox(delta) {
  const list = lightboxImages.value
  if (list.length <= 1) return
  const next = (lightboxIndex.value + delta + list.length) % list.length
  lightboxIndex.value = next
  lightboxSrc.value = list[next]
}

function onLightboxKeydown(e) {
  if (!lightboxSrc.value) return
  if (e.key === 'Escape') { e.preventDefault(); closeLightbox() }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); stepLightbox(-1) }
  else if (e.key === 'ArrowRight') { e.preventDefault(); stepLightbox(1) }
}

// ── Optional minimal Role / System Prompt popover ──
const rolePresets = CHAT_ROLE_PRESETS
const promptPopoverOpen = ref(false)
const promptBtnRef = ref(null)
const promptPopoverRef = ref(null)
const promptDraft = ref('')
let promptEditingSessionId = ''

const hasCustomRoleOrPrompt = computed(() =>
  Boolean((currentSession.presetId && currentSession.presetId !== 'default') || (currentSession.systemPrompt || '').trim()),
)

const activePresetBadge = computed(() => {
  if ((currentSession.systemPrompt || '').trim() && (!currentSession.presetId || currentSession.presetId === 'default')) {
    return t('chat.promptActiveShort')
  }
  if (currentSession.presetId && currentSession.presetId !== 'default') {
    const preset = getRolePresetById(currentSession.presetId)
    return t(preset.labelKey)
  }
  return t('chat.roleShort')
})

const promptPopoverStyle = computed(() => {
  const el = promptBtnRef.value
  if (!el) return { top: '44px', right: '16px' }
  const rect = el.getBoundingClientRect()
  const width = 320
  const left = Math.min(Math.max(12, rect.right - width), window.innerWidth - width - 12)
  return {
    top: `${rect.bottom + 6}px`,
    left: `${left}px`,
    width: `${width}px`,
  }
})

function togglePromptPopover() {
  if (!promptPopoverOpen.value) {
    promptEditingSessionId = currentSessionId.value || ''
    promptDraft.value = currentSession.systemPrompt || ''
    promptPopoverOpen.value = true
  } else {
    closePromptPopover()
  }
}

function closePromptPopover() {
  commitCustomPrompt()
  promptPopoverOpen.value = false
  promptEditingSessionId = ''
}

function onPromptOutsideClick(e) {
  if (!promptPopoverOpen.value) return
  if (promptBtnRef.value?.contains(e.target)) return
  if (promptPopoverRef.value?.contains(e.target)) return
  closePromptPopover()
}

watch(promptPopoverOpen, (open) => {
  if (open) document.addEventListener('pointerdown', onPromptOutsideClick, true)
  else document.removeEventListener('pointerdown', onPromptOutsideClick, true)
})

async function onSelectPreset(presetId) {
  const sid = currentSessionId.value
  if (!sid) return
  await updateSessionMetaById(sid, { presetId })
}

async function commitCustomPrompt() {
  const sid = promptEditingSessionId || currentSessionId.value
  if (!sid) return
  const rec = getSessionRecord(sid)
  if (!rec) return
  const next = promptDraft.value.trim()
  if (next !== (rec.systemPrompt || '')) {
    await updateSessionMetaById(sid, { systemPrompt: next })
  }
}

async function resetRoleAndPrompt() {
  const sid = promptEditingSessionId || currentSessionId.value
  promptDraft.value = ''
  if (!sid) return
  await updateSessionMetaById(sid, { presetId: 'default', systemPrompt: '' })
}

// ── Project Source Pill & Side-Ask Linkage ──
const sourcePopoverOpen = ref(false)
const sourcePillRef = ref(null)
const sourcePopoverRef = ref(null)
const handledSideAskIds = new Set()
let initialBootPromise = null
let activeSideAskPromise = null
let activeSideAskThreadId = ''
let bootTargetClaimed = false

async function fetchLatestChannels({ force = false } = {}) {
  if (force && typeof inputRef.value?.reloadChannels === 'function') {
    const list = await inputRef.value.reloadChannels({ ensureDefault: false })
    if (Array.isArray(list)) return list
  }
  if (!force && typeof inputRef.value?.ensureChannelsLoaded === 'function') {
    const list = await inputRef.value.ensureChannelsLoaded({ ensureDefault: false })
    if (Array.isArray(list)) return list
  }
  try {
    const res = await window.electronAPI?.chatListChannels?.()
    return Array.isArray(res?.channels) ? res.channels : []
  } catch (_) {
    return []
  }
}

const sourceOriginLabel = computed(() => {
  const meta = currentSession.sourceMeta
  if (!meta) return ''
  const parts = [meta.projectName, meta.sessionTitle].filter(Boolean)
  return parts.join(' · ') || meta.agentKey || ''
})

const sourcePopoverStyle = computed(() => {
  const el = sourcePillRef.value
  if (!el) return { top: '44px', left: '16px', width: '360px' }
  const rect = el.getBoundingClientRect()
  const width = Math.min(380, window.innerWidth - 24)
  const left = Math.min(Math.max(12, rect.left), window.innerWidth - width - 12)
  return {
    top: `${rect.bottom + 6}px`,
    left: `${left}px`,
    width: `${width}px`,
  }
})

function toggleSourcePopover() {
  sourcePopoverOpen.value = !sourcePopoverOpen.value
}

function onSourceOutsideClick(e) {
  if (!sourcePopoverOpen.value) return
  if (sourcePillRef.value?.contains(e.target)) return
  if (sourcePopoverRef.value?.contains(e.target)) return
  sourcePopoverOpen.value = false
}

watch(sourcePopoverOpen, (open) => {
  if (open) document.addEventListener('pointerdown', onSourceOutsideClick, true)
  else document.removeEventListener('pointerdown', onSourceOutsideClick, true)
})

function jumpBackToProjectSession() {
  const meta = currentSession.sourceMeta
  sourcePopoverOpen.value = false
  if (!meta || typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(JUMP_TO_SESSION_EVENT, {
    detail: {
      agent: meta.agentKey || '',
      projectId: meta.projectId || '',
      cwd: meta.cwd || '',
      chatId: meta.chatId || '',
      chatKey: meta.chatKey || '',
    },
  }))
}

function onInsertToProject(text) {
  if (!text || !currentSession.sourceMeta) return
  dispatchInsertToProject({ text, sourceMeta: currentSession.sourceMeta })
  ElMessage.success(t('chat.insertedToProject'))
}

async function handleIncomingSideAsk(req) {
  if (!req || !req.requestId) return
  closeSplitSidebarDrawer()
  if (handledSideAskIds.has(req.requestId)) return
  handledSideAskIds.add(req.requestId)
  if (handledSideAskIds.size > 64) {
    const first = handledSideAskIds.values().next().value
    if (first) handledSideAskIds.delete(first)
  }

  bootTargetClaimed = true

  const targetId = String(req.threadId || '').trim()
  const prevTask = activeSideAskPromise
  const runTask = (async () => {
    if (prevTask) {
      try { await prevTask } catch (_) {}
    }
    if (initialBootPromise) {
      try { await initialBootPromise } catch (_) {}
    }

    const channels = await fetchLatestChannels({ force: true })

    let reused = false
    let resolvedThreadId = ''
    if (!req.isNewThread && targetId) {
      if (currentSessionId.value === targetId && getSessionRecord(targetId)) {
        reused = true
        resolvedThreadId = targetId
      } else {
        await switchSession(targetId)
        reused = currentSessionId.value === targetId && Boolean(getSessionRecord(targetId))
        if (reused) resolvedThreadId = targetId
      }
    }

    // Only stop streaming on this specific linked thread when appending a follow-up to the same streaming thread
    if (reused && resolvedThreadId && isSessionStreaming(resolvedThreadId)) {
      await stopStreaming(resolvedThreadId)
    }

    const reusedSess = reused ? getSessionRecord(resolvedThreadId) : null
    const chosen = resolveSideAskChannel(channels, {
      preferredProviderId: req.preferredProviderId,
      preferredProvider: req.preferredProvider,
      preferredModel: req.preferredModel,
      currentProviderId: reusedSess ? reusedSess.providerId : '',
      currentProvider: reusedSess ? reusedSess.provider : '',
      currentModel: reusedSess ? reusedSess.model : '',
    })

    if (reused && reusedSess) {
      // Refresh latest project context snapshot & source metadata on continuation
      const patch = {
        sourceMeta: req.sourceMeta || reusedSess.sourceMeta,
        contextSnapshot: req.contextSnapshot || reusedSess.contextSnapshot,
      }
      const currentChannelValid = Boolean(
        reusedSess.providerId && channels.some(c => c.id === reusedSess.providerId),
      )
      if (!currentChannelValid && chosen.providerId) {
        patch.providerId = chosen.providerId
        patch.provider = chosen.provider
        patch.model = chosen.model || reusedSess.model
      } else if (!reusedSess.model && chosen.model) {
        patch.model = chosen.model
      }
      await updateSessionMetaById(resolvedThreadId, patch)
    } else {
      const titleSeed = (req.question || req.quote || req.sourceMeta?.sessionTitle || '').slice(0, 28)
      resolvedThreadId = await createSession({
        id: targetId || undefined,
        title: titleSeed,
        provider: chosen.provider,
        providerId: chosen.providerId,
        model: chosen.model,
        sourceMeta: req.sourceMeta || null,
        contextSnapshot: req.contextSnapshot || '',
      })
    }

    const quote = String(req.quote || '').trim()
    const question = String(req.question || '').trim()
    let finalText = question
    if (quote) {
      const quotedBlock = quote.split(/\r?\n/).map(line => `> ${line}`).join('\n')
      finalText = question ? `${quotedBlock}\n\n${question}` : quotedBlock
    }
    const images = Array.isArray(req.images) ? req.images : []
    if ((finalText || images.length > 0) && resolvedThreadId) {
      await new Promise((resolve) => {
        void sendMessage(finalText, images, [], {
          sessionId: resolvedThreadId,
          onUserMessageReady: resolve,
        })
      })
    }
  })()

  activeSideAskThreadId = targetId
  activeSideAskPromise = runTask
  try {
    await runTask
  } finally {
    if (activeSideAskPromise === runTask) {
      activeSideAskPromise = null
      activeSideAskThreadId = ''
    }
  }
}

function onSideAskWindowEvent(event) {
  const detail = event?.detail
  if (!detail?.requestId) return
  bootTargetClaimed = true
  const consumed = consumePendingSideAsk(detail.threadId) || detail
  void handleIncomingSideAsk(consumed)
}

// ── Route & lifecycle ──
const route = useRoute()

function routeTargetSessionId() {
  if (route?.path !== '/main/chat') return ''
  const id = route.query?.sessionId
  return typeof id === 'string' && id ? id : ''
}

onMounted(async () => {
  window.addEventListener('keydown', onLightboxKeydown)
  window.addEventListener(SIDE_ASK_EVENT, onSideAskWindowEvent)
  initialBootPromise = loadList()
  await initialBootPromise
  const pendingSideAsk = consumeNextPendingSideAsk()
  if (pendingSideAsk) {
    await handleIncomingSideAsk(pendingSideAsk)
    return
  }
  // If workbenchAdapter.activateSession, SIDE_ASK_EVENT, or manual action already claimed target during loadList(), do not clobber it
  if (activeSideAskPromise) {
    await activeSideAskPromise
    return
  }
  if (bootTargetClaimed || hasCurrentSession.value) {
    return
  }
  const queryId = routeTargetSessionId()
  if (queryId) {
    bootTargetClaimed = true
    await switchSession(queryId)
    return
  }
  const targetId = localStorage.getItem('mindcraft_agent_chat_target_session')
  if (targetId) {
    localStorage.removeItem('mindcraft_agent_chat_target_session')
    bootTargetClaimed = true
    await switchSession(targetId)
    return
  }
  if (bootTargetClaimed || activeSideAskPromise || hasCurrentSession.value) {
    return
  }
  if (sessionList.value.length > 0) {
    await switchSession(sessionList.value[0].id)
  } else {
    const channels = await fetchLatestChannels({ force: false })
    if (bootTargetClaimed || activeSideAskPromise || hasCurrentSession.value) {
      return
    }
    const initial = resolveSideAskChannel(channels, {})
    await createSession({
      provider: initial.provider || 'claude',
      providerId: initial.providerId || '',
      model: initial.model || '',
    })
  }
})

watch(
  () => [normalizedSurfaceState.value.visible, normalizedSurfaceState.value.active],
  ([visible, active], [prevVisible, prevActive] = []) => {
    if ((visible && !prevVisible) || (active && !prevActive)) {
      void inputRef.value?.reloadChannels?.({ ensureDefault: true })
    }
  },
)

watch(routeTargetSessionId, async (id) => {
  if (id && id !== currentSessionId.value) {
    await switchSession(id)
  }
})

watch(() => currentSessionId.value, (id, prevId) => {
  if (id !== prevId) {
    if (promptPopoverOpen.value) closePromptPopover()
    if (sourcePopoverOpen.value) sourcePopoverOpen.value = false
  }
  if (id) localStorage.setItem('mindcraft_agent_last_chat_session', id)
})

// ── Session actions ──
async function onNewSession() {
  closeSplitSidebarDrawer()
  bootTargetClaimed = true
  await createSession({
    provider: currentSession.provider || 'claude',
    providerId: currentSession.providerId || '',
    model: currentSession.model || '',
  })
}

async function onSwitchSession(id) {
  closeSplitSidebarDrawer()
  bootTargetClaimed = true
  await switchSession(id)
}

async function onRequestDeleteSession(id) {
  const target = sessionList.value.find(s => s.id === id)
  const title = target?.title || t('chat.newChat')
  const confirmed = await confirmDialogRef.value?.open({
    message: t('chat.confirmDeleteSession', { title }),
    okText: t('common.delete'),
    cancelText: t('common.cancel'),
  })
  if (!confirmed) return

  if (isSessionStreaming(id)) {
    await stopStreaming(id)
  }
  inputRef.value?.releaseSessionAttachments?.(id)

  const deletedRec = getSessionRecord(id) || target
  const fallbackProvider = deletedRec?.provider || currentSession.provider || 'claude'
  const fallbackProviderId = deletedRec?.providerId || currentSession.providerId || ''
  const fallbackModel = deletedRec?.model || currentSession.model || ''

  if (sessionList.value.length <= 1) {
    await deleteSession(id)
    await createSession({
      provider: fallbackProvider,
      providerId: fallbackProviderId,
      model: fallbackModel,
    })
  } else {
    await deleteSession(id)
    if (!currentSessionId.value && sessionList.value[0]?.id) {
      await switchSession(sessionList.value[0].id)
    }
  }
}

async function onRenameSession(id, title) {
  await renameSession(id, title)
}

async function onPinSession(id) {
  await togglePinSession(id)
}

function downloadMarkdownFile(filename, content) {
  const safeName = String(filename || 'chat').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || 'chat'
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${safeName}.md`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function onExportCurrentSession() {
  if (!currentSession.messages.length) return
  const md = exportSessionToMarkdown(currentSession)
  downloadMarkdownFile(currentSession.title || t('chat.newChat'), md)
  ElMessage.success(t('chat.exportSuccess'))
}

async function onExportSessionById(id) {
  const data = getSessionRecord(id) || await window.electronAPI?.chatGetSession?.(id)
  if (!data || !Array.isArray(data.messages) || data.messages.length === 0) {
    ElMessage.info(t('chat.exportEmpty'))
    return
  }
  const md = exportSessionToMarkdown(data)
  downloadMarkdownFile(data.title || t('chat.newChat'), md)
  ElMessage.success(t('chat.exportSuccess'))
}

// ── Per-session settings updates (bound to target sessionId; never cross-write on switch!) ──
const pendingMetaSaveIds = new Set()
function scheduleMetaSave(sid) {
  if (!sid || pendingMetaSaveIds.has(sid)) return
  pendingMetaSaveIds.add(sid)
  queueMicrotask(() => {
    pendingMetaSaveIds.delete(sid)
    void saveSessionById(sid)
  })
}

function applySessionFieldUpdate(field, value) {
  const sid = currentSessionId.value
  if (!sid) return
  const rec = getSessionRecord(sid)
  if (!rec || rec[field] === value) return
  rec[field] = value
  scheduleMetaSave(sid)
}

function onProviderIdUpdate(v) {
  applySessionFieldUpdate('providerId', v)
}
function onProviderUpdate(v) {
  applySessionFieldUpdate('provider', v)
}
function onModelUpdate(v) {
  applySessionFieldUpdate('model', v)
}
function onThinkingLevelUpdate(v) {
  applySessionFieldUpdate('thinkingLevel', v)
}
function onWebSearchUpdate(v) {
  applySessionFieldUpdate('webSearchEnabled', v)
}

// ── Context operations ──
async function clearContext() {
  const sid = currentSessionId.value
  const rec = sid ? getSessionRecord(sid) : null
  if (!sid || !rec || isSessionStreaming(sid)) return
  const previousMessages = [...rec.messages]
  const previousSummary = rec.contextSummary
  const previousUpdatedAt = rec.updatedAt
  clearSessionMessages(sid)
  setSessionSummary(sid, '')
  const saved = await saveSessionById(sid)
  if (!saved) {
    rec.messages = previousMessages
    rec.contextSummary = previousSummary
    rec.updatedAt = previousUpdatedAt
    setSessionError(sid, t('chat.clearFailed'))
    return
  }
  await loadList()
}

async function onCompress() {
  const sid = currentSessionId.value
  const rec = sid ? getSessionRecord(sid) : null
  if (!sid || !rec || isSessionStreaming(sid)) return
  const previousUpdatedAt = rec.updatedAt
  await compressContext({ sessionId: sid })
  if (rec.updatedAt !== previousUpdatedAt) {
    await loadList()
  }
}

// ── Send / Stop / Regenerate / Edit & Resend ──
async function onSend(text, images, files, explicitSessionId = '') {
  let sid = String(explicitSessionId || currentSessionId.value || '').trim()
  if (!sid || !hasCurrentSession.value) {
    bootTargetClaimed = true
    sid = await createSession({
      provider: currentSession.provider || 'claude',
      providerId: currentSession.providerId || '',
      model: currentSession.model || '',
    })
  }
  await sendMessage(text, images, files, { sessionId: sid })
}

function onStop() {
  const sid = currentSessionId.value
  if (sid) void stopStreaming(sid)
}

async function onRegenerate(index) {
  const sid = currentSessionId.value
  if (sid) await regenerateAt(index, { sessionId: sid })
}

async function onEditAndResend({ index, text }) {
  const sid = currentSessionId.value
  if (sid) await editAndResend(index, text, { sessionId: sid })
}

// ── Workbench adapter ──
function createWorkbenchAdapter() {
  if (workbenchAdapter) return workbenchAdapter
  workbenchAdapter = createChatWorkbenchAdapter({
    getSession: () => ({
      id: currentSessionId.value,
      title: currentSession.title,
      streaming: isStreaming.value || streamingSessionIds.value.length > 0,
    }),
    getSurfaceState: () => normalizedSurfaceState.value,
    activateSession: async (id) => {
      const targetId = typeof id === 'string' ? id.trim() : ''
      if (targetId) {
        bootTargetClaimed = true
      }
      const pending = consumePendingSideAsk(targetId)
      if (pending) {
        await handleIncomingSideAsk(pending)
        return
      }
      if (activeSideAskPromise && (!targetId || activeSideAskThreadId === targetId)) {
        await activeSideAskPromise
        return
      }
      if (!targetId) return
      if (initialBootPromise) {
        try { await initialBootPromise } catch (_) {}
      }
      await switchSession(targetId)
    },
    focus: () => rootRef.value?.focus?.(),
  })
  return workbenchAdapter
}

defineExpose({ createWorkbenchAdapter })

watch([currentSessionId, isStreaming, streamingSessionIds, normalizedSurfaceState], () => workbenchAdapter?.publish())

onUnmounted(() => {
  window.removeEventListener('keydown', onLightboxKeydown)
  window.removeEventListener(SIDE_ASK_EVENT, onSideAskWindowEvent)
  document.removeEventListener('pointerdown', onPromptOutsideClick, true)
  document.removeEventListener('pointerdown', onSourceOutsideClick, true)
  workbenchAdapter?.dispose?.()
  workbenchAdapter = null
})
</script>

<style lang="scss" scoped>
.chat-view {
  display: flex;
  height: 100%;
  background: var(--cc-bg, #1a1a1a);
  color: var(--cc-text, #e0e0e0);
  overflow: hidden;
}

.chat-view.is-focus-split {
  position: relative;
}

.chat-view.is-focus-split.is-split-drawer-open {
  padding-left: 40px;
}

.chat-view.is-focus-split :deep(.chat-sidebar:not(.collapsed)) {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  z-index: 25;
  width: min(244px, 84%);
  min-width: 0;
  box-shadow: 0 10px 28px var(--cc-shadow, rgba(0, 0, 0, 0.24));
}

.chat-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.chat-topbar {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  padding: 10px 154px 10px 16px;
  border-bottom: 1px solid var(--cc-border, #2a2a2a);
  background: var(--cc-bg-deepest, #0d1117);
  flex-shrink: 0;
  -webkit-app-region: drag;
}

.chat-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--cc-text, #e0e0e0);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.source-pill-anchor {
  display: inline-flex;
  margin-left: 8px;
  min-width: 0;
  max-width: 240px;
  -webkit-app-region: no-drag;
}

.chat-source-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  height: 22px;
  padding: 0 8px;
  border-radius: 11px;
  border: 1px solid color-mix(in srgb, var(--cc-primary, #c6613f) 40%, var(--cc-border, #333));
  background: color-mix(in srgb, var(--cc-primary, #c6613f) 11%, transparent);
  color: var(--cc-primary, #c6613f);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.14s, border-color 0.14s;
}

.chat-source-pill:hover,
.chat-source-pill.is-open {
  background: color-mix(in srgb, var(--cc-primary, #c6613f) 20%, transparent);
  border-color: var(--cc-primary, #c6613f);
}

.chat-source-pill-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-topbar-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  margin-left: auto;
}

.chat-summary-indicator {
  color: var(--cc-primary, #c6613f);
  opacity: 0.65;
  display: flex;
  align-items: center;
  margin-right: 2px;
}

.prompt-popover-anchor {
  display: inline-flex;
  -webkit-app-region: no-drag;
}

.topbar-btn {
  height: 24px;
  padding: 0 8px;
  border-radius: 4px;
  border: 1px solid var(--cc-border, #2a2a2a);
  background: transparent;
  color: var(--cc-text-dim, #888);
  font-size: 11px;
  cursor: pointer;
  transition: all 0.12s;
  white-space: nowrap;
  -webkit-app-region: no-drag;

  &:hover:not(:disabled) {
    border-color: var(--cc-primary, #c6613f);
    color: var(--cc-primary, #c6613f);
  }

  &.is-active {
    border-color: var(--cc-accent, #c6613f);
    background: var(--cc-accent-bg, rgba(198, 97, 63, 0.14));
    color: var(--cc-accent, #c6613f);
  }

  &:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }
}
</style>

<style>
.chat-prompt-popover {
  position: fixed;
  z-index: 9999;
  padding: 12px;
  border-radius: 10px;
  background: var(--cc-dialog-bg, #1e1f24);
  border: 1px solid var(--cc-dialog-border, #333640);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.36);
}
.chat-prompt-popover .prompt-popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.chat-prompt-popover .prompt-popover-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--cc-text-primary, #eee);
}
.chat-prompt-popover .prompt-reset-btn {
  border: none;
  background: transparent;
  color: var(--cc-text-dim, #888);
  font-size: 11px;
  cursor: pointer;
}
.chat-prompt-popover .prompt-reset-btn:hover {
  color: var(--cc-accent, #c6613f);
}
.chat-prompt-popover .prompt-preset-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 12px;
}
.chat-prompt-popover .prompt-preset-btn {
  padding: 4px 10px;
  border-radius: 14px;
  border: 1px solid var(--cc-border, #333);
  background: var(--cc-bg-surface, #16171b);
  color: var(--cc-text-secondary, #bbb);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.12s;
}
.chat-prompt-popover .prompt-preset-btn:hover {
  border-color: var(--cc-accent, #c6613f);
  color: var(--cc-text-primary, #eee);
}
.chat-prompt-popover .prompt-preset-btn.active {
  border-color: var(--cc-accent, #c6613f);
  background: var(--cc-accent-bg, rgba(198, 97, 63, 0.16));
  color: var(--cc-accent, #c6613f);
  font-weight: 500;
}
.chat-prompt-popover .prompt-custom-label {
  display: block;
  font-size: 11.5px;
  color: var(--cc-text-dim, #888);
  margin-bottom: 5px;
}
.chat-prompt-popover .prompt-custom-textarea {
  width: 100%;
  padding: 8px 9px;
  border-radius: 7px;
  border: 1px solid var(--cc-border, #333);
  background: var(--cc-bg-surface, #16171b);
  color: var(--cc-text-primary, #eee);
  font-size: 12px;
  line-height: 1.5;
  font-family: inherit;
  resize: vertical;
  outline: none;
  box-sizing: border-box;
}
.chat-prompt-popover .prompt-custom-textarea:focus {
  border-color: var(--cc-accent, #c6613f);
}
.chat-prompt-popover .prompt-popover-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 8px;
}
.chat-prompt-popover .prompt-scope-hint {
  font-size: 11px;
  color: var(--cc-text-dim, #888);
}
.chat-prompt-popover .prompt-done-btn {
  padding: 4px 12px;
  border-radius: 6px;
  border: none;
  background: var(--cc-accent, #c6613f);
  color: #fff;
  font-size: 12px;
  cursor: pointer;
}

.chat-source-popover {
  position: fixed;
  z-index: 9999;
  padding: 12px;
  border-radius: 10px;
  background: var(--cc-dialog-bg, #1e1f24);
  border: 1px solid var(--cc-dialog-border, #333640);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.38);
}
.chat-source-popover .source-popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.chat-source-popover .source-popover-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--cc-text-primary, #eee);
}
.chat-source-popover .source-jump-btn {
  padding: 3px 9px;
  border-radius: 5px;
  border: 1px solid var(--cc-primary, #c6613f);
  background: color-mix(in srgb, var(--cc-primary, #c6613f) 14%, transparent);
  color: var(--cc-primary, #c6613f);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.chat-source-popover .source-jump-btn:hover {
  background: var(--cc-primary, #c6613f);
  color: #fff;
}
.chat-source-popover .source-popover-meta {
  font-size: 11.5px;
  color: var(--cc-text-secondary, #aaa);
  margin-bottom: 8px;
}
.chat-source-popover .source-meta-sep {
  margin: 0 5px;
  opacity: 0.6;
}
.chat-source-popover .source-popover-snapshot {
  margin: 0;
  max-height: 240px;
  overflow: auto;
  padding: 8px 9px;
  border-radius: 7px;
  border: 1px solid var(--cc-border, #333);
  background: var(--cc-bg-surface, #16171b);
  color: var(--cc-text-secondary, #bbb);
  font-size: 11px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: inherit;
}
.chat-source-popover .source-popover-empty {
  margin: 4px 0 0;
  font-size: 11.5px;
  color: var(--cc-text-dim, #888);
}
</style>
