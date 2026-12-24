<template>
  <Transition name="ask-dialog-fade">
    <div v-if="visible && currentQuestion" class="ask-dialog-overlay" :class="themeClass" role="dialog" aria-modal="true" @click.self="handleClose">
      <div class="ask-dialog">
        <div class="ask-dialog-header">
          <span class="ask-dialog-title">{{ $t('agent.askTitle') }}</span>
          <span class="ask-dialog-step">{{ currentIndex + 1 }} / {{ questions.length }}</span>
          <span class="ask-dialog-close" @click="handleClose">✕</span>
        </div>
        <div class="ask-dialog-body">
          <div class="ask-q-header" v-if="currentQuestion.header">{{ currentQuestion.header }}</div>
          <div class="ask-q-prompt">{{ currentQuestion.prompt }}</div>
          <div class="ask-q-options">
            <button
              v-for="(opt, oi) in currentQuestion.options"
              :key="oi"
              class="ask-q-option"
              :class="{ selected: currentQuestion.multiSelect && selectedLabels.includes(opt.label) }"
              :aria-pressed="currentQuestion.multiSelect ? selectedLabels.includes(opt.label) : undefined"
              :disabled="submitting"
              @click="selectOption(opt)"
            >
              <span class="opt-label">{{ opt.label }}</span>
              <span v-if="opt.description" class="opt-desc">{{ opt.description }}</span>
            </button>
          </div>
          <div v-if="currentQuestion.multiSelect" class="ask-q-multi-actions">
            <span>{{ $t('agent.multiSelect') }}</span>
            <button class="ask-q-confirm" :disabled="submitting || !selectedLabels.length" @click="confirmMultiSelection">
              {{ $t('agent.confirmSelection') }}
            </button>
          </div>
          <div class="ask-q-custom">
            <input
              class="ask-q-input"
              :placeholder="$t('agent.askPlaceholder')"
              v-model="customText"
              :disabled="submitting"
              @keydown.enter.stop="submitCustom"
            />
            <button class="ask-q-send" :disabled="submitting" @click="submitCustom">{{ $t('agent.send') }}</button>
          </div>
          <div class="ask-q-actions">
            <button class="ask-q-skip" :disabled="submitting" @click="handleCancel">{{ $t('agent.askSkip') }}</button>
          </div>
          <div v-if="responseError" class="ask-q-error">{{ responseError }}</div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<script setup>
import { ref, computed, watch, onUnmounted } from 'vue'

const props = defineProps({
  visible: { type: Boolean, default: false },
  questions: { type: Array, default: () => [] },
  themeClass: { type: String, default: '' },
  submitting: { type: Boolean, default: false },
  responseError: { type: String, default: '' },
})

const emit = defineEmits(['answer', 'cancel', 'close'])

const currentIndex = ref(0)
const customText = ref('')
const selectedLabels = ref([])

const currentQuestion = computed(() => props.questions[currentIndex.value] || null)

function selectOption(opt) {
  if (!currentQuestion.value?.multiSelect) {
    emitAndAdvance(opt)
    return
  }
  selectedLabels.value = selectedLabels.value.includes(opt.label)
    ? selectedLabels.value.filter(label => label !== opt.label)
    : [...selectedLabels.value, opt.label]
}

function confirmMultiSelection() {
  if (!selectedLabels.value.length) return
  emitAndAdvance({ label: selectedLabels.value.join(', '), description: '' })
}

function submitCustom() {
  const text = customText.value.trim()
  if (!text) return
  emitAndAdvance({ label: text, description: '' })
}

function emitAndAdvance(opt) {
  emit('answer', currentQuestion.value, opt)
  customText.value = ''
  selectedLabels.value = []
  if (currentIndex.value + 1 < props.questions.length) currentIndex.value++
}

function handleClose() {
  emit('close')
}

function handleCancel() {
  emit('cancel')
}

function onDialogKeydown(event) {
  if (event.key === 'Escape') {
    event.stopPropagation()
    handleClose()
  }
}
watch(() => props.visible, visible => {
  if (typeof window === 'undefined') return
  window.removeEventListener('keydown', onDialogKeydown)
  if (visible) window.addEventListener('keydown', onDialogKeydown)
}, { immediate: true })
onUnmounted(() => {
  if (typeof window !== 'undefined') window.removeEventListener('keydown', onDialogKeydown)
})

function reset(index = 0) {
  currentIndex.value = Math.min(Math.max(0, index), Math.max(0, props.questions.length - 1))
  customText.value = ''
  selectedLabels.value = []
}

defineExpose({ reset })
</script>

<style scoped>
.ask-dialog-overlay {
  position: absolute;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0,0,0,0.45);
}
.ask-dialog {
  width: 60%;
  max-width: 90vw;
  max-height: 85vh;
  overflow-y: auto;
  border-radius: 12px;
  background: var(--cc-bg);
  border: 1px solid var(--cc-border);
  box-shadow: 0 8px 32px rgba(0,0,0,0.18);
  color: var(--cc-text-secondary);
}
.ask-dialog-header {
  padding: 18px 24px 14px;
  border-bottom: 1px solid var(--cc-border);
  display: flex;
  align-items: center;
  gap: 8px;
}
.ask-dialog-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--cc-text-secondary);
  flex: 1;
}
.ask-dialog-step {
  font-size: 12px;
  color: var(--cc-text-muted);
}
.ask-dialog-close {
  width: 22px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  cursor: pointer;
  font-size: 13px;
  color: var(--cc-text-muted);
  transition: background 0.12s;
}
.ask-dialog-close:hover {
  background: var(--cc-bg-tertiary);
  color: var(--cc-text-secondary);
}
.ask-dialog-body {
  padding: 20px 24px 24px;
}
.ask-q-header {
  font-size: 11px;
  font-weight: 600;
  color: var(--cc-text-muted);
  margin-bottom: 4px;
  text-transform: uppercase;
}
.ask-q-prompt {
  font-size: 14px;
  color: var(--cc-text-secondary);
  margin-bottom: 16px;
  line-height: 1.5;
}
.ask-q-options {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ask-q-option {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg-tertiary);
  cursor: pointer;
  transition: all 0.15s;
  text-align: left;
}
.ask-q-option:hover {
  border-color: var(--cc-primary);
  background: var(--cc-bg-elevated);
}
.ask-q-option.selected {
  border-color: var(--cc-primary);
  background: var(--cc-bg-elevated);
}
.ask-q-multi-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 10px;
  font-size: 11px;
  color: var(--cc-text-muted);
}
.ask-q-confirm {
  padding: 6px 12px;
  border: none;
  border-radius: 6px;
  background: var(--cc-primary);
  color: #fff;
  cursor: pointer;
}
.ask-q-confirm:disabled { opacity: 0.5; cursor: not-allowed; }
.ask-q-option:disabled,
.ask-q-input:disabled,
.ask-q-send:disabled { opacity: 0.6; cursor: wait; }
.opt-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--cc-text-secondary);
}
.opt-desc {
  font-size: 11px;
  color: var(--cc-text-muted);
  margin-top: 2px;
}
.ask-q-custom {
  display: flex;
  gap: 8px;
  margin-top: 16px;
}
.ask-q-input {
  flex: 1;
  padding: 9px 12px;
  border-radius: 6px;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg);
  font-size: 13px;
  color: var(--cc-text-secondary);
  outline: none;
}
.ask-q-input:focus {
  border-color: var(--cc-primary);
}
.ask-q-send {
  padding: 9px 18px;
  border-radius: 6px;
  border: none;
  background: var(--cc-primary);
  color: #fff;
  font-size: 13px;
  cursor: pointer;
}
.ask-q-send:hover { opacity: 0.85; }
.ask-q-actions { display: flex; justify-content: flex-end; margin-top: 10px; }
.ask-q-skip {
  padding: 6px 10px; border: none; background: transparent;
  color: var(--cc-text-muted); font-size: 12px; cursor: pointer;
}
.ask-q-skip:hover { color: var(--cc-text-secondary); text-decoration: underline; }
.ask-q-skip:disabled { opacity: 0.6; cursor: wait; }
.ask-q-error {
  margin-top: 10px;
  color: var(--cc-error-text);
  font-size: 12px;
  line-height: 1.5;
}

.ask-dialog-fade-enter-active,
.ask-dialog-fade-leave-active {
  transition: opacity 0.2s;
}
.ask-dialog-fade-enter-from,
.ask-dialog-fade-leave-to {
  opacity: 0;
}
</style>
