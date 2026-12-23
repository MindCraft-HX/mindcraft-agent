<template>
  <div v-if="!isSilentToolUseTurn" class="chat-msg" :class="[`role-${msg.role}`, { 'is-streaming': msg.isStreaming }]">
    <!-- Tool call status pill (web_search) -->
    <div v-if="msg.role === 'tool'" class="tool-pill-row">
      <div class="tool-pill" :class="{ 'has-error': Boolean(msg.error), 'has-warning': Boolean(msg.warning) && !msg.error }">
        <span class="tool-icon" aria-hidden="true">🔍</span>
        <span class="tool-text">
          <template v-if="msg.error">
            {{ $t('chat.searchFailed', { q: msg.query || '', reason: msg.error }) }}
          </template>
          <template v-else>
            {{ $t('chat.searchedResults', { q: msg.query || '', n: msg.resultCount || 0 }) }}
          </template>
        </span>
        <span v-if="engineLabel" class="tool-engine-tag">{{ engineLabel }}</span>
        <span v-if="msg.warning && !msg.error" class="tool-warning-tag" :title="msg.warning">!</span>
      </div>
    </div>

    <!-- User message: delegates to shared UserMessageBubble + subtle hover actions & inline edit -->
    <template v-else-if="msg.role === 'user'">
      <div class="user-msg-wrap">
        <div v-if="editing" class="user-edit-box">
          <textarea
            ref="editTextareaRef"
            v-model="editDraft"
            class="user-edit-textarea"
            rows="3"
            @keydown.escape.prevent="cancelEdit"
            @keydown.ctrl.enter.prevent="submitEdit"
          />
          <div class="user-edit-actions">
            <button type="button" class="edit-action-btn cancel" @click="cancelEdit">{{ $t('common.cancel') }}</button>
            <button type="button" class="edit-action-btn save" :disabled="!canSubmitEdit" @click="submitEdit">{{ $t('chat.saveAndResend') }}</button>
          </div>
        </div>
        <template v-else>
          <UserMessageBubble :msg="normalizedUserMsg" @openImage="onOpenImage" />
          <div v-if="!isStreaming" class="msg-hover-actions is-user">
            <button
              type="button"
              class="hover-action-btn"
              :title="copied ? $t('agent.copied') : $t('common.copy')"
              @click="copyRawText"
            >
              {{ copied ? $t('agent.copied') : $t('common.copy') }}
            </button>
            <button
              type="button"
              class="hover-action-btn"
              :title="$t('chat.editAndResend')"
              @click="startEdit"
            >
              {{ $t('chat.editShort') }}
            </button>
          </div>
        </template>
      </div>
    </template>

    <!-- Assistant message -->
    <template v-else>
      <div ref="assistantContainerRef" class="assistant-bubble">
        <!-- Collapsible thinking process -->
        <div v-if="msg.thinkingChars > 0" class="thinking-block">
          <div class="thinking-header" @click="thinkingExpanded = !thinkingExpanded">
            <span class="thinking-arrow">{{ thinkingExpanded ? '▼' : '▶' }}</span>
            <span v-if="msg.isStreaming && !rawText" class="thinking-label">
              {{ $t('chat.deepThinking', { n: msg.thinkingChars }) }}
            </span>
            <span v-else class="thinking-label">
              {{ $t('chat.thinkingProcess', { n: msg.thinkingChars }) }}
            </span>
          </div>
          <div v-if="thinkingExpanded && msg.thinkingText" class="thinking-body">
            {{ msg.thinkingText }}
          </div>
        </div>

        <!-- Waiting dots when streaming hasn't yielded text or thinking yet -->
        <div v-if="msg.isStreaming && !rawText && !msg.thinkingChars" class="streaming-placeholder">
          <span class="typing-dots"><span></span><span></span><span></span></span>
          <span class="streaming-hint">{{ $t('chat.waiting') }}</span>
        </div>

        <!-- Markdown rendered body (uses shared markdown.css + streaming throttle + Mermaid/KaTeX enhancer) -->
        <div
          v-if="displayText"
          class="msg-text md-content"
          v-html="renderedHtml"
          @click="handleMarkdownClick"
        ></div>
        <span v-if="msg.isStreaming && displayText" class="streaming-cursor">▊</span>

        <!-- Footer: TokenMetaRow + subtle hover actions -->
        <div v-if="!msg.isStreaming" class="assistant-footer">
          <TokenMetaRow
            v-if="msg._turnTokens"
            :input-tokens="msg._turnTokens.inputTokens || 0"
            :output-tokens="msg._turnTokens.outputTokens || 0"
            :cache-read-tokens="msg._turnTokens.cacheReadTokens || 0"
            :cache-creation-tokens="msg._turnTokens.cacheCreationTokens || 0"
            :duration-ms="msg._turnTokens.durationMs || 0"
            :cost-usd="msg._turnTokens.costUsd || 0"
            :completed-at="msg._turnTokens.completedAt || 0"
          />
          <div class="msg-hover-actions is-assistant">
            <button
              v-if="hasProjectSource && rawText"
              type="button"
              class="hover-action-btn is-insert"
              :title="$t('chat.insertToProjectTitle')"
              @click="$emit('insert-to-project', rawText)"
            >
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M6.5 4.5L3 8l3.5 3.5" />
                <path d="M3 8h7.5a2.5 2.5 0 0 1 2.5 2.5V12" />
              </svg>
              <span>{{ $t('chat.insertToProject') }}</span>
            </button>
            <button
              v-if="rawText"
              type="button"
              class="hover-action-btn"
              :title="copied ? $t('agent.copied') : $t('chat.copyMarkdown')"
              @click="copyRawText"
            >
              {{ copied ? $t('agent.copied') : $t('common.copy') }}
            </button>
            <button
              v-if="!isStreaming"
              type="button"
              class="hover-action-btn"
              :title="$t('chat.regenerate')"
              @click="$emit('regenerate', index)"
            >
              {{ $t('chat.regenerate') }}
            </button>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { renderContent, handleCodeBlockActionClick } from '../agentCommon/render.js'
import '../agentCommon/markdown.css'
import UserMessageBubble from '../agentCommon/components/messages/UserMessageBubble.vue'
import TokenMetaRow from '../agentCommon/components/TokenMetaRow.vue'
import { useStreamingText } from '../agentCommon/composables/useStreamingText.js'
import { useRichMarkdownEnhancer } from '../agentCommon/composables/useRichMarkdownEnhancer.js'

const props = defineProps({
  msg: { type: Object, required: true },
  index: { type: Number, default: -1 },
  isStreaming: { type: Boolean, default: false },
  hasProjectSource: { type: Boolean, default: false },
})

const emit = defineEmits(['preview-image', 'regenerate', 'edit-resend', 'insert-to-project'])

const thinkingExpanded = ref(false)
const copied = ref(false)
const editing = ref(false)
const editDraft = ref('')
const editTextareaRef = ref(null)
const assistantContainerRef = ref(null)
let copyResetTimer = null

const rawText = computed(() => {
  const c = props.msg?.content
  if (typeof c === 'string') return c
  if (Array.isArray(c)) {
    return c.filter(b => b && b.type === 'text').map(b => b.text || '').join('\n')
  }
  return ''
})

const isSilentToolUseTurn = computed(() =>
  props.msg?.role === 'assistant'
  && !props.msg?.isStreaming
  && !rawText.value.trim()
  && !(props.msg?.thinkingChars > 0)
  && Array.isArray(props.msg?.content)
  && props.msg.content.some(b => b && b.type === 'tool_use'),
)

/** Adapt Simple Chat message content blocks into UserMessageBubble's canonical shape */
const normalizedUserMsg = computed(() => {
  const m = props.msg || {}
  const blocks = Array.isArray(m.content)
    ? m.content
    : (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : [])

  const adapted = []
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue
    if (b.type === 'image') {
      if (b.source) {
        adapted.push(b)
      } else if (b.data || b.base64) {
        adapted.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: b.mediaType || b.media_type || 'image/png',
            data: b.data || b.base64,
          },
        })
      }
    } else if (b.type === 'file') {
      adapted.push({
        type: 'file',
        source: { filename: b.name || b.filename || b.source?.filename || 'file.txt' },
      })
    } else if (b.type === 'text') {
      adapted.push(b)
    }
  }
  return { ...m, content: adapted }
})

const hasAttachments = computed(() => {
  const blocks = Array.isArray(props.msg?.content) ? props.msg.content : []
  return blocks.some(b => b && (b.type === 'image' || b.type === 'file'))
})

const canSubmitEdit = computed(() => Boolean(editDraft.value.trim() || hasAttachments.value))

const engineLabel = computed(() => {
  const eng = props.msg?.engine
  if (eng === 'bing-cn') return 'Bing CN'
  if (eng === 'duckduckgo') return 'DuckDuckGo'
  return ''
})

const { displayText, flush } = useStreamingText(() => rawText.value)

watch(() => props.msg?.isStreaming, (streaming) => {
  if (!streaming) flush()
})

const renderedHtml = computed(() => {
  if (!displayText.value) return ''
  return renderContent(displayText.value, 'Chat:AssistantBubble')
})

useRichMarkdownEnhancer(assistantContainerRef, [renderedHtml])

function onOpenImage(payload) {
  emit('preview-image', payload)
}

function handleMarkdownClick(e) {
  void handleCodeBlockActionClick(e)
}

async function copyRawText() {
  const text = rawText.value
  if (!text) return
  let ok = false
  try {
    await navigator.clipboard.writeText(text)
    ok = true
  } catch {
    try {
      const clip = window.electronAPI?.clipboard?.()
      if (clip && typeof clip.writeText === 'function') {
        clip.writeText(text)
        ok = true
      }
    } catch {}
  }
  if (ok) {
    copied.value = true
    if (copyResetTimer) clearTimeout(copyResetTimer)
    copyResetTimer = setTimeout(() => { copied.value = false }, 1600)
  }
}

function startEdit() {
  editDraft.value = rawText.value
  editing.value = true
  nextTick(() => {
    editTextareaRef.value?.focus()
  })
}

function cancelEdit() {
  editing.value = false
  editDraft.value = ''
}

function submitEdit() {
  if (!canSubmitEdit.value) return
  const nextText = editDraft.value
  editing.value = false
  emit('edit-resend', { index: props.index, text: nextText })
}
</script>

<style scoped>
.chat-msg {
  margin-bottom: 16px;
}

/* Tool call pill */
.tool-pill-row {
  display: flex;
  justify-content: flex-start;
  margin-bottom: 8px;
}
.tool-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 12px;
  background: var(--cc-bg-surface);
  border: 1px solid var(--cc-border);
  border-radius: 16px;
  font-size: 12px;
  color: var(--cc-text-secondary);
}
.tool-pill.has-warning {
  border-color: rgba(230, 162, 60, 0.45);
}
.tool-pill.has-error {
  border-color: rgba(245, 108, 108, 0.45);
  color: var(--cc-error-text, #f56c6c);
}
.tool-icon { font-size: 13px; }
.tool-engine-tag {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 8px;
  background: var(--cc-bg-hover);
  color: var(--cc-text-dim);
}
.tool-warning-tag {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: rgba(230, 162, 60, 0.2);
  color: #d9822b;
  font-size: 11px;
  font-weight: 700;
}

/* User message wrapper + inline edit */
.user-msg-wrap {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
}
.user-msg-wrap :deep(.user-msg) {
  width: 100%;
  margin-bottom: 0;
}
.user-edit-box {
  width: min(100%, 640px);
  background: var(--cc-bg-surface);
  border: 1px solid var(--cc-accent);
  border-radius: 12px;
  padding: 10px 12px;
}
.user-edit-textarea {
  width: 100%;
  border: none;
  outline: none;
  resize: vertical;
  background: transparent;
  color: var(--cc-text-primary);
  font-size: var(--mc-chat-font-size, 14px);
  line-height: 1.55;
  font-family: inherit;
}
.user-edit-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 8px;
}
.edit-action-btn {
  padding: 4px 12px;
  border-radius: 6px;
  font-size: 12px;
  cursor: pointer;
  border: 1px solid var(--cc-border);
  background: transparent;
  color: var(--cc-text-secondary);
}
.edit-action-btn:hover {
  background: var(--cc-bg-hover);
  color: var(--cc-text-primary);
}
.edit-action-btn.save {
  background: var(--cc-accent);
  border-color: var(--cc-accent);
  color: #fff;
}
.edit-action-btn.save:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* Assistant bubble */
.assistant-bubble {
  color: var(--cc-text-primary);
  font-size: var(--mc-chat-font-size, 14px);
  line-height: 1.7;
  max-width: 100%;
  overflow-wrap: break-word;
}

/* Thinking block */
.thinking-block {
  margin-bottom: 10px;
  border: 1px solid var(--cc-border-light);
  border-radius: 8px;
  background: var(--cc-bg-surface);
  overflow: hidden;
}
.thinking-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  font-size: 12px;
  color: var(--cc-text-dim);
  cursor: pointer;
  user-select: none;
}
.thinking-header:hover { color: var(--cc-text-secondary); }
.thinking-arrow { font-size: 10px; }
.thinking-body {
  padding: 8px 12px;
  border-top: 1px solid var(--cc-border-light);
  font-size: 12px;
  line-height: 1.6;
  color: var(--cc-text-dim);
  white-space: pre-wrap;
  max-height: 300px;
  overflow-y: auto;
}

/* Waiting dots */
.streaming-placeholder {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  color: var(--cc-text-dim);
  font-size: 13px;
}
.typing-dots {
  display: inline-flex;
  gap: 4px;
  align-items: center;
}
.typing-dots span {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--cc-accent);
  opacity: 0.4;
  animation: dot-bounce 1.2s infinite ease-in-out;
}
.typing-dots span:nth-child(2) { animation-delay: 0.2s; }
.typing-dots span:nth-child(3) { animation-delay: 0.4s; }
@keyframes dot-bounce {
  0%, 80%, 100% { opacity: 0.3; transform: scale(0.8); }
  40% { opacity: 1; transform: scale(1.1); }
}

.streaming-cursor {
  display: inline-block;
  color: var(--cc-accent);
  animation: blink 0.8s infinite;
  margin-left: 2px;
}
@keyframes blink {
  0%, 100% { opacity: 1; }
  50% { opacity: 0; }
}

/* Assistant footer & hover actions */
.assistant-footer {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  min-height: 22px;
}
.msg-hover-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 6px;
  opacity: 0;
  transition: opacity 0.16s ease;
}
.chat-msg:hover .msg-hover-actions,
.chat-msg:focus-within .msg-hover-actions {
  opacity: 1;
}
.hover-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--cc-text-dim);
  font-size: 11px;
  cursor: pointer;
  transition: background 0.14s, color 0.14s, border-color 0.14s;
}
.hover-action-btn:hover {
  background: var(--cc-bg-hover);
  border-color: var(--cc-border-light);
  color: var(--cc-text-primary);
}
.hover-action-btn.is-insert:hover {
  border-color: var(--cc-primary, #c6613f);
  color: var(--cc-primary, #c6613f);
}
</style>
