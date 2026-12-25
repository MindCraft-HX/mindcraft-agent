<template>
  <div class="chat-msg-list-shell">
    <div ref="listRef" class="chat-msg-list" @scroll="handleScroll">
      <div ref="innerRef" class="chat-msg-list-inner">
        <!-- Empty welcome state (clean & uncluttered) -->
        <div v-if="!messages.length && !isStreaming" class="chat-welcome">
          <div class="welcome-icon">💬</div>
          <h2>{{ $t('chat.welcomeTitle') }}</h2>
          <p>{{ $t('chat.welcomeText') }}</p>
          <p v-if="webSearchEnabled" class="welcome-tip">{{ $t('chat.welcomeSearch') }}</p>

          <!-- Optional lightweight role preset pills -->
          <div class="welcome-presets" role="group" :aria-label="$t('chat.rolePresets')">
            <button
              v-for="preset in presets"
              :key="preset.id"
              type="button"
              class="welcome-preset-pill"
              :class="{ active: activePresetId === preset.id }"
              :title="$t(preset.descKey)"
              @click="$emit('select-preset', preset.id)"
            >
              {{ $t(preset.labelKey) }}
            </button>
          </div>
        </div>

        <!-- Messages -->
        <MessageBubble
          v-for="(msg, idx) in messages"
          :key="`${sessionId}:${idx}`"
          :msg="msg"
          :index="idx"
          :is-streaming="isStreaming"
          :has-project-source="hasProjectSource"
          @preview-image="(p) => $emit('preview-image', p)"
          @regenerate="(i) => $emit('regenerate', i)"
          @edit-resend="(p) => $emit('edit-resend', p)"
          @insert-to-project="(t) => $emit('insert-to-project', t)"
        />

        <!-- Active tool call indicator -->
        <div v-if="activeToolCall" class="active-tool-bar">
          <span class="tool-spinner"></span>
          <span>{{ $t('chat.searchingQuery', { q: activeToolCall.input || '...' }) }}</span>
        </div>

        <!-- Structured API error card -->
        <div v-if="error" class="chat-error-wrap">
          <ApiErrorCard :msg="error" :explicit-error="true" />
        </div>
      </div>
    </div>

    <!-- Shared floating reading helpers -->
    <ScrollToPrevMsg :show="showScrollPrev" @scroll-prev="scrollToPrevMessage" />
    <ScrollToBottom :show="showScrollBottom" @scroll="scrollToBottom(true)" />
    <SelectionCopyBtn
      :show="selectionCopy.showBtn.value"
      :style="selectionCopy.btnStyle.value"
      :copied="selectionCopy.copied.value"
      @copy="selectionCopy.copySelection"
    />
  </div>
</template>

<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import MessageBubble from './MessageBubble.vue'
import { CHAT_ROLE_PRESETS } from './chatPresets.mjs'
import ApiErrorCard from '../agentCommon/components/messages/ApiErrorCard.vue'
import ScrollToBottom from '../agentCommon/components/ScrollToBottom.vue'
import ScrollToPrevMsg from '../agentCommon/components/ScrollToPrevMsg.vue'
import SelectionCopyBtn from '../agentCommon/components/SelectionCopyBtn.vue'
import { useSelectionCopy } from '../agentCommon/composables/useSelectionCopy.js'

const NEAR_BOTTOM_PX = 96

const props = defineProps({
  sessionId: { type: String, default: '' },
  messages: { type: Array, default: () => [] },
  isStreaming: { type: Boolean, default: false },
  activeToolCall: { type: Object, default: null },
  error: { type: String, default: null },
  webSearchEnabled: { type: Boolean, default: false },
  activePresetId: { type: String, default: 'default' },
  hasProjectSource: { type: Boolean, default: false },
  visible: { type: Boolean, default: true },
})

defineEmits(['preview-image', 'regenerate', 'edit-resend', 'select-preset', 'insert-to-project'])

const presets = CHAT_ROLE_PRESETS
const listRef = ref(null)
const innerRef = ref(null)
const isPinnedToBottom = ref(true)
const showScrollBottom = ref(false)
const showScrollPrev = ref(false)

/** @type {Map<string, { scrollTop: number, atBottom: boolean }>} */
const sessionScrollStates = new Map()
let resizeObserver = null
let lastObservedWidth = 0
let wasHidden = false
let widthChangePinUntil = 0
let lastLengthSessionId = props.sessionId

const selectionCopy = useSelectionCopy(listRef)

function isHiddenEl(el) {
  return !el || el.clientHeight <= 0 || el.scrollHeight <= 0
}

function scheduleFrame(cb) {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(cb)
  else cb()
}

function isNearBottom(el) {
  if (!el) return true
  return (el.scrollHeight - el.scrollTop - el.clientHeight) <= NEAR_BOTTOM_PX
}

function saveSessionScroll(sid) {
  if (!sid) return
  const el = listRef.value
  if (isHiddenEl(el)) return
  sessionScrollStates.set(sid, {
    scrollTop: el.scrollTop,
    atBottom: isNearBottom(el),
  })
}

function updateScrollButtons() {
  const el = listRef.value
  if (isHiddenEl(el)) return
  const nearBottom = isNearBottom(el)
  isPinnedToBottom.value = nearBottom
  showScrollBottom.value = !nearBottom && el.scrollHeight > el.clientHeight + 80
  showScrollPrev.value = el.scrollTop > 120 && props.messages.length > 1
}

function restoreSessionScroll(sid) {
  const el = listRef.value
  if (isHiddenEl(el)) return
  const saved = sid ? sessionScrollStates.get(sid) : null
  const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
  if (!saved || saved.atBottom) {
    el.scrollTop = maxScroll
    isPinnedToBottom.value = true
  } else {
    el.scrollTop = Math.min(saved.scrollTop, maxScroll)
    isPinnedToBottom.value = false
  }
  if (el.clientWidth > 0) lastObservedWidth = el.clientWidth
  updateScrollButtons()
}

function handleScroll() {
  const el = listRef.value
  if (isHiddenEl(el)) return
  widthChangePinUntil = 0
  updateScrollButtons()
  if (props.sessionId) saveSessionScroll(props.sessionId)
}

function scrollToBottom(force = false) {
  nextTick(() => {
    const el = listRef.value
    if (isHiddenEl(el)) return
    if (force || isPinnedToBottom.value) {
      el.scrollTop = el.scrollHeight
      updateScrollButtons()
      if (props.sessionId) saveSessionScroll(props.sessionId)
    }
  })
}

function scrollToPrevMessage() {
  const el = listRef.value
  if (isHiddenEl(el)) return
  const nodes = Array.from(el.querySelectorAll('.chat-msg.role-user'))
  const currentTop = el.scrollTop
  for (let i = nodes.length - 1; i >= 0; i--) {
    const top = nodes[i].offsetTop - 16
    if (top < currentTop - 24) {
      el.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
      return
    }
  }
  el.scrollTo({ top: 0, behavior: 'smooth' })
}

onMounted(() => {
  if (typeof ResizeObserver === 'undefined') return
  const el = listRef.value
  if (!el) return
  lastObservedWidth = el.clientWidth > 0 ? el.clientWidth : 0
  wasHidden = isHiddenEl(el)
  resizeObserver = new ResizeObserver(() => {
    const currentEl = listRef.value
    if (isHiddenEl(currentEl)) {
      wasHidden = true
      return
    }
    if (wasHidden) {
      wasHidden = false
      if (currentEl.clientWidth > 0) lastObservedWidth = currentEl.clientWidth
      scheduleFrame(() => restoreSessionScroll(props.sessionId))
      return
    }
    const nextWidth = currentEl.clientWidth || 0
    const widthChanged = lastObservedWidth > 0 && nextWidth > 0 && Math.abs(nextWidth - lastObservedWidth) >= 2
    if (lastObservedWidth === 0 || widthChanged) {
      if (nextWidth > 0) lastObservedWidth = nextWidth
    }
    if (widthChanged) {
      widthChangePinUntil = Date.now() + 250
    }
    if (isPinnedToBottom.value && (widthChanged || Date.now() <= widthChangePinUntil)) {
      currentEl.scrollTop = currentEl.scrollHeight
      updateScrollButtons()
      if (props.sessionId) saveSessionScroll(props.sessionId)
    } else {
      updateScrollButtons()
    }
  })
  resizeObserver.observe(el)
  if (innerRef.value) resizeObserver.observe(innerRef.value)
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
})

// Switching session → preserve previous reading position and restore target session position
watch(
  () => props.sessionId,
  (nextId, prevId) => {
    if (prevId && prevId !== nextId) saveSessionScroll(prevId)
    lastLengthSessionId = nextId
    const saved = nextId ? sessionScrollStates.get(nextId) : null
    isPinnedToBottom.value = !saved || saved.atBottom
    nextTick(() => {
      scheduleFrame(() => restoreSessionScroll(nextId))
    })
  },
)

// Visibility restored (v-show="false" → true) → restore saved position instead of jumping to bottom
watch(
  () => props.visible,
  (visible, prevVisible) => {
    if (!visible && prevVisible) {
      if (props.sessionId) saveSessionScroll(props.sessionId)
      wasHidden = true
      return
    }
    if (visible && prevVisible === false) {
      nextTick(() => {
        scheduleFrame(() => restoreSessionScroll(props.sessionId))
      })
    }
  },
)

// New message added → scroll if user sent it or was already near bottom
watch(
  () => props.messages.length,
  (nextLen, prevLen) => {
    if (props.sessionId !== lastLengthSessionId) {
      lastLengthSessionId = props.sessionId
      return
    }
    const last = props.messages[nextLen - 1]
    const shouldForce = nextLen > prevLen && last?.role === 'user'
    scrollToBottom(shouldForce)
  },
)

// Streaming text growth → only follow if user is near bottom
watch(
  () => {
    const last = props.messages[props.messages.length - 1]
    if (!last) return 0
    const textLen = Array.isArray(last.content)
      ? last.content.reduce((acc, b) => acc + (b?.text?.length || 0), 0)
      : String(last.content || '').length
    return textLen + (last.thinkingChars || 0)
  },
  () => {
    if (props.isStreaming) scrollToBottom(false)
  },
)

watch(() => props.error, (val) => {
  if (val) scrollToBottom(false)
})

defineExpose({ scrollToBottom })
</script>

<style scoped>
.chat-msg-list-shell {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.chat-msg-list {
  flex: 1;
  overflow-y: auto;
  padding: 20px 24px 28px;
}
.chat-msg-list-inner {
  max-width: 820px;
  margin: 0 auto;
}

.chat-welcome {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 60vh;
  text-align: center;
  color: var(--cc-text-secondary);
}
.welcome-icon { font-size: 40px; margin-bottom: 12px; }
.chat-welcome h2 {
  font-size: 20px;
  font-weight: 600;
  color: var(--cc-text-primary);
  margin: 0 0 8px;
}
.chat-welcome p { font-size: 14px; margin: 4px 0; color: var(--cc-text-dim); }
.welcome-tip { color: var(--cc-accent) !important; font-size: 13px !important; }

.welcome-presets {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-top: 20px;
  max-width: 560px;
}
.welcome-preset-pill {
  padding: 5px 12px;
  border-radius: 16px;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg-surface);
  color: var(--cc-text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.welcome-preset-pill:hover {
  border-color: var(--cc-accent);
  color: var(--cc-text-primary);
}
.welcome-preset-pill.active {
  border-color: var(--cc-accent);
  background: var(--cc-accent-bg);
  color: var(--cc-accent);
  font-weight: 500;
}

.active-tool-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  margin-bottom: 12px;
  background: var(--cc-bg-surface);
  border: 1px solid var(--cc-border);
  border-radius: 8px;
  font-size: 13px;
  color: var(--cc-text-secondary);
}
.tool-spinner {
  width: 14px;
  height: 14px;
  border: 2px solid var(--cc-border);
  border-top-color: var(--cc-accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }

.chat-error-wrap {
  margin: 12px 0;
}
</style>
