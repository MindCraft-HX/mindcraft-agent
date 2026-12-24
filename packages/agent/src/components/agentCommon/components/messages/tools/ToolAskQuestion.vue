<template>
  <div class="ask-panel">
    <template v-if="isInteractive">
      <div class="ask-inline-toolbar">
        <div v-if="questions.length > 1" class="ask-question-tabs" role="tablist">
          <button
            v-for="(question, qi) in questions"
            :key="question.id || qi"
            type="button"
            class="ask-question-tab"
            :class="{ active: currentIndex === qi, answered: hasAnswer(question, qi) }"
            :aria-selected="currentIndex === qi ? 'true' : 'false'"
            role="tab"
            @click.stop="selectQuestion(qi)"
          >{{ qi + 1 }}. {{ question.header || question.prompt }}<span v-if="hasAnswer(question, qi)" aria-hidden="true"> ✓</span></button>
        </div>
        <span v-else class="ask-inline-spacer"></span>
        <div class="ask-inline-progress">
          <span v-if="questions.length > 1">{{ answeredCount }} / {{ questions.length }}</span>
          <button
            v-if="askActions?.openZoomDialog"
            type="button"
            class="ask-zoom-btn"
            :title="tWithFallback('agent.askZoom', '放大回答', 'Expand question')"
            @click.stop="askActions.openZoomDialog(msg)"
          >⤢ {{ tWithFallback('agent.askZoom', '放大回答', 'Expand') }}</button>
        </div>
      </div>

      <div v-if="currentQuestion" class="ask-question ask-question--active">
        <div v-if="currentQuestion.header" class="ask-q-header">{{ currentQuestion.header }}</div>
        <div class="ask-q-prompt">{{ currentQuestion.prompt }}</div>
        <div v-if="currentQuestion.multiSelect" class="ask-q-multi">{{ $t('agent.multiSelect') }}</div>
        <div class="ask-q-options">
          <div v-for="(option, oi) in currentQuestion.options" :key="`${currentIndex}-${oi}`" class="ask-option-wrap">
            <button
              type="button"
              class="ask-q-option ask-q-option--button"
              :class="{ selected: isOptionSelected(currentQuestion, currentIndex, option) }"
              :aria-pressed="isOptionSelected(currentQuestion, currentIndex, option) ? 'true' : 'false'"
              :disabled="msg.askSubmitting"
              :data-testid="`ask-option-${currentIndex}-${oi}`"
              @click.stop="selectOption(option)"
            >
              <span class="ask-option-indicator" :class="{ checkbox: currentQuestion.multiSelect }" aria-hidden="true">
                {{ isOptionSelected(currentQuestion, currentIndex, option) ? (currentQuestion.multiSelect ? '✓' : '●') : '' }}
              </span>
              <span class="ask-option-copy">
                <span class="ask-q-option-label">{{ option.label }}</span>
                <span v-if="option.description" class="ask-q-option-desc">{{ option.description }}</span>
              </span>
            </button>
            <details v-if="option.preview" class="ask-q-option-preview-details" @click.stop>
              <summary>{{ tWithFallback('agent.askOptionPreview', '查看预览', 'Preview') }}</summary>
              <pre class="ask-q-option-preview">{{ option.preview }}</pre>
            </details>
          </div>
        </div>

        <div class="ask-q-custom">
          <input
            v-model="customText"
            class="ask-q-input"
            :placeholder="tWithFallback('agent.askCustomInline', '其他 / 自定义回答…', 'Other / custom answer…')"
            :disabled="msg.askSubmitting"
            data-testid="ask-custom-input"
            @keydown.enter.stop.prevent="applyCustom"
          />
          <button
            type="button"
            class="ask-q-custom-send"
            :disabled="msg.askSubmitting || !customText.trim()"
            data-testid="ask-custom-apply"
            @click.stop="applyCustom"
          >{{ tWithFallback('agent.askUseCustom', '填写', 'Use answer') }}</button>
        </div>
        <button
          v-if="questions.length > 1 && currentIndex + 1 < questions.length"
          type="button"
          class="ask-next-question"
          :disabled="!hasAnswer(currentQuestion, currentIndex)"
          @click.stop="selectQuestion(currentIndex + 1)"
        >{{ tWithFallback('agent.askNextQuestion', '下一题 →', 'Next question →') }}</button>
      </div>

      <div class="ask-inline-footer">
        <div class="ask-inline-hint" :class="{ 'ask-error': msg.askResponseError }">
          {{ msg.askResponseError || tWithFallback('agent.askInlineHint', '可随时滚动查看上文，再提交回答', 'Scroll for context before submitting') }}
        </div>
        <div class="ask-inline-actions">
          <button
            type="button"
            class="ask-skip-btn"
            :disabled="msg.askSubmitting"
            data-testid="ask-skip"
            @click.stop="askActions.skipQuestion(msg)"
          >{{ $t('agent.askSkip') }}</button>
          <button
            type="button"
            class="ask-submit-btn"
            :disabled="msg.askSubmitting || !canSubmit"
            data-testid="ask-submit"
            @click.stop="submitInline"
          >{{ msg.askSubmitting ? $t('agent.askSubmitting') : tWithFallback('agent.askSubmit', '提交回答', 'Submit answers') }}</button>
        </div>
      </div>
    </template>

    <template v-else>
      <div v-if="decisionComplete" class="ask-decision-summary" data-testid="ask-decision-summary">
        <div v-for="(question, qi) in questions" :key="question.id || qi" class="ask-decision-row">
          <span class="ask-decision-question">{{ qi + 1 }}. {{ question.prompt }}</span>
          <span class="ask-decision-answer" :class="{ skipped: msg.askCancelled }">
            {{ msg.askCancelled ? tWithFallback('agent.askSkippedInline', '已跳过', 'Skipped') : (answerFor(question, qi) ? `${$t('agent.selected')}${answerFor(question, qi)}` : '') }}
          </span>
        </div>
        <div v-if="msg.askAnswered && msg.askAnswerText && !msg.askFinalAnswers" class="ask-legacy-answer">
          <span class="ask-answered-label">{{ $t('agent.selected') }}:</span>
          <span class="ask-answered-text">{{ msg.askAnswerText }}</span>
        </div>
        <button type="button" class="ask-original-toggle" @click.stop="showOriginalOptions = !showOriginalOptions">
          {{ showOriginalOptions ? tWithFallback('agent.askHideOptions', '收起原选项', 'Hide original options') : tWithFallback('agent.askShowOptions', '展开原选项', 'Show original options') }}
        </button>
      </div>

      <template v-if="!decisionComplete || showOriginalOptions">
        <div v-for="(question, qi) in questions" :key="question.id || qi" class="ask-question">
          <div v-if="question.header" class="ask-q-header">{{ question.header }}</div>
          <div class="ask-q-prompt">{{ question.prompt }}</div>
          <div v-if="question.multiSelect" class="ask-q-multi">{{ $t('agent.multiSelect') }}</div>
          <div class="ask-q-options">
            <div v-for="(option, oi) in question.options" :key="`${qi}-${oi}`" class="ask-q-option">
              <span class="ask-q-option-label">{{ option.label }}</span>
              <span v-if="option.description" class="ask-q-option-desc">{{ option.description }}</span>
              <details v-if="option.preview" class="ask-q-option-preview-details">
                <summary>{{ tWithFallback('agent.askOptionPreview', '查看预览', 'Preview') }}</summary>
                <pre class="ask-q-option-preview">{{ option.preview }}</pre>
              </details>
            </div>
          </div>
        </div>
      </template>

      <div v-if="!decisionComplete" class="ask-waiting" :class="{ 'ask-error': msg.askResponseError }">
        <span>{{ msg.askResponseError || (msg.askSubmitting ? $t('agent.askSubmitting') : $t('agent.waitingAnswer')) }}</span>
      </div>
    </template>
  </div>
</template>

<script setup>
import { computed, getCurrentInstance, inject, ref, watch } from 'vue'
import { parseAgentAskQuestions } from '../../../utils/askQuestion.js'

const props = defineProps({
  msg: { type: Object, required: true },
})

const askActions = inject('claudeAskActions', null)
const currentIndex = ref(0)
const customText = ref('')
const showOriginalOptions = ref(false)
const questions = computed(() => parseAgentAskQuestions(props.msg))
const currentQuestion = computed(() => questions.value[currentIndex.value] || null)
const isInteractive = computed(() => Boolean(
  askActions?.updateDraft
  && askActions?.submitAnswer
  && askActions?.skipQuestion
  && props.msg.status === 'pending'
  && !props.msg.askAnswered
  && !props.msg.askCancelled,
))
const decisionComplete = computed(() => Boolean(props.msg.askAnswered || props.msg.askCancelled))
const answers = computed(() => props.msg.askDraftAnswers || props.msg.askFinalAnswers || {})

const globalProperties = getCurrentInstance()?.appContext?.config?.globalProperties || {}
const translate = key => (typeof globalProperties.$t === 'function' ? globalProperties.$t(key) : key)
const te = key => (typeof globalProperties.$te === 'function' ? globalProperties.$te(key) : false)
const isZhLocale = computed(() => {
  const localeValue = globalProperties.$i18n?.locale?.value ?? globalProperties.$i18n?.locale
  const rawLocale = typeof localeValue === 'string' ? localeValue.toLowerCase() : ''
  if (rawLocale) return rawLocale.startsWith('zh')
  return /[一-鿿]/.test(String(translate('agent.thinkingEffort') || ''))
})
function tWithFallback(key, zhFallback, enFallback = zhFallback) {
  if (te(key)) return translate(key)
  const resolved = translate(key)
  if (resolved && resolved !== key) return resolved
  return isZhLocale.value ? zhFallback : enFallback
}

function questionKey(question, index) {
  return question?.prompt || question?.header || `q${index + 1}`
}
function answerFor(question, index) {
  return answers.value[questionKey(question, index)] || ''
}
function hasAnswer(question, index) {
  return Boolean(String(answerFor(question, index)).trim())
}
const answeredCount = computed(() => questions.value.filter((question, index) => hasAnswer(question, index)).length)
const canSubmit = computed(() => questions.value.length > 0 && answeredCount.value === questions.value.length)

function isOptionSelected(question, index, option) {
  const answer = answerFor(question, index)
  return question.multiSelect ? answer.split(', ').includes(option.label) : answer === option.label
}
function updateDraft(question, index, label) {
  return askActions.updateDraft(props.msg, question, { label, description: '' }, index)
}
function moveToNextUnanswered(fromIndex) {
  if (questions.value.length <= 1) return
  for (let offset = 1; offset <= questions.value.length; offset += 1) {
    const index = (fromIndex + offset) % questions.value.length
    if (!hasAnswer(questions.value[index], index)) {
      currentIndex.value = index
      customText.value = ''
      return
    }
  }
}
function selectOption(option) {
  const question = currentQuestion.value
  if (!question || props.msg.askSubmitting) return
  let label = option.label
  if (question.multiSelect) {
    const selected = answerFor(question, currentIndex.value).split(', ').filter(Boolean)
    const next = selected.includes(option.label)
      ? selected.filter(value => value !== option.label)
      : [...selected, option.label]
    label = next.join(', ')
  }
  updateDraft(question, currentIndex.value, label)
  if (!question.multiSelect) moveToNextUnanswered(currentIndex.value)
}
function applyCustom() {
  const text = customText.value.trim()
  if (!text || !currentQuestion.value || props.msg.askSubmitting) return
  updateDraft(currentQuestion.value, currentIndex.value, text)
  customText.value = ''
  moveToNextUnanswered(currentIndex.value)
}
function selectQuestion(index) {
  currentIndex.value = Math.max(0, Math.min(index, questions.value.length - 1))
  customText.value = ''
}
async function submitInline() {
  if (customText.value.trim()) applyCustom()
  if (!canSubmit.value || props.msg.askSubmitting) return
  await askActions.submitAnswer(props.msg, { ...(props.msg.askDraftAnswers || {}) })
}

watch(() => props.msg?.id, () => {
  currentIndex.value = 0
  customText.value = ''
  showOriginalOptions.value = false
})
watch(() => props.msg?.status, status => {
  if (status === 'pending') currentIndex.value = Math.min(currentIndex.value, Math.max(0, questions.value.length - 1))
})
</script>

<style scoped>
.ask-panel { padding: 10px 12px; display: flex; flex-direction: column; gap: 10px; }
.ask-inline-toolbar { display: flex; align-items: flex-start; gap: 8px; }
.ask-inline-spacer { flex: 1; }
.ask-question-tabs { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; gap: 5px; }
.ask-question-tab {
  max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  padding: 3px 8px; border: 1px solid var(--cc-border); border-radius: 10px;
  background: transparent; color: var(--cc-text-muted); font-size: 10px; cursor: pointer;
}
.ask-question-tab.active { color: var(--cc-primary); border-color: var(--cc-primary); background: var(--cc-bg-elevated); }
.ask-question-tab.answered:not(.active) { color: var(--cc-success); border-color: var(--cc-success-border); }
.ask-inline-progress { margin-left: auto; display: flex; align-items: center; gap: 8px; flex-shrink: 0; color: var(--cc-text-muted); font-size: 10px; }
.ask-zoom-btn, .ask-original-toggle, .ask-next-question {
  padding: 2px 0; border: 0; background: transparent; color: var(--cc-primary); font-size: 10px; cursor: pointer;
}
.ask-zoom-btn:hover, .ask-original-toggle:hover, .ask-next-question:hover { text-decoration: underline; }
.ask-question { display: flex; flex-direction: column; gap: 6px; }
.ask-question--active { padding-top: 2px; }
.ask-q-header { font-size: 11px; font-weight: 600; color: var(--cc-text-muted); text-transform: uppercase; }
.ask-q-prompt { font-size: 13px; line-height: 1.55; color: var(--cc-text-secondary); white-space: pre-wrap; }
.ask-q-multi { align-self: flex-start; font-size: 10px; color: var(--cc-primary); border: 1px solid var(--cc-primary); border-radius: 4px; padding: 1px 5px; }
.ask-q-options { display: flex; flex-direction: column; gap: 6px; }
.ask-option-wrap { border-radius: 7px; }
.ask-q-option { padding: 7px 9px; border: 1px solid var(--cc-border); border-radius: 6px; background: var(--cc-bg-tertiary); }
.ask-q-option--button { width: 100%; display: flex; align-items: flex-start; gap: 8px; text-align: left; cursor: pointer; transition: border-color .14s, background .14s; }
.ask-q-option--button:hover { border-color: var(--cc-primary); background: var(--cc-bg-elevated); }
.ask-q-option--button.selected { border-color: var(--cc-primary); background: color-mix(in srgb, var(--cc-primary) 8%, var(--cc-bg-elevated)); }
.ask-q-option--button:disabled { opacity: .6; cursor: wait; }
.ask-option-indicator {
  width: 14px; height: 14px; margin-top: 1px; flex: 0 0 14px; display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--cc-text-dim); border-radius: 50%; color: var(--cc-primary); font-size: 9px; line-height: 1;
}
.ask-option-indicator.checkbox { border-radius: 3px; }
.selected .ask-option-indicator { border-color: var(--cc-primary); }
.ask-option-copy { min-width: 0; flex: 1; }
.ask-q-option-label { display: block; font-size: 12px; font-weight: 500; color: var(--cc-text-secondary); }
.ask-q-option-desc { display: block; margin-top: 3px; font-size: 11px; line-height: 1.45; color: var(--cc-text-muted); white-space: pre-wrap; }
.ask-q-option-preview-details { margin: 3px 8px 6px; color: var(--cc-text-muted); font-size: 10px; }
.ask-q-option-preview-details summary { cursor: pointer; user-select: none; }
.ask-q-option-preview { margin: 6px 0 0; max-height: 160px; overflow: auto; font-size: 11px; white-space: pre-wrap; color: var(--cc-text-muted); }
.ask-q-custom { display: flex; gap: 7px; margin-top: 3px; }
.ask-q-input {
  flex: 1; min-width: 0; padding: 7px 9px; border: 1px solid var(--cc-border); border-radius: 6px;
  outline: none; background: var(--cc-bg); color: var(--cc-text-secondary); font-size: 12px;
}
.ask-q-input:focus { border-color: var(--cc-primary); }
.ask-q-custom-send, .ask-submit-btn {
  padding: 6px 13px; border: 1px solid var(--cc-primary); border-radius: 6px;
  background: var(--cc-primary); color: #fff; font-size: 11px; cursor: pointer; white-space: nowrap;
}
.ask-q-custom-send:disabled, .ask-submit-btn:disabled { opacity: .45; cursor: not-allowed; }
.ask-next-question { align-self: flex-end; }
.ask-next-question:disabled { color: var(--cc-text-dim); cursor: not-allowed; text-decoration: none; }
.ask-inline-footer { display: flex; align-items: center; gap: 12px; padding-top: 8px; border-top: 1px solid var(--cc-border); }
.ask-inline-hint { flex: 1; min-width: 0; color: var(--cc-text-muted); font-size: 10px; line-height: 1.45; }
.ask-inline-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.ask-skip-btn { padding: 5px 8px; border: 0; background: transparent; color: var(--cc-text-muted); font-size: 11px; cursor: pointer; }
.ask-skip-btn:hover { color: var(--cc-text-secondary); text-decoration: underline; }
.ask-skip-btn:disabled { opacity: .5; cursor: wait; }
.ask-error { color: var(--cc-error-text); }
.ask-decision-summary { display: flex; flex-direction: column; gap: 7px; }
.ask-decision-row { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; }
.ask-decision-question { color: var(--cc-text-secondary); font-size: 12px; line-height: 1.5; white-space: pre-wrap; }
.ask-decision-answer {
  max-width: 100%; padding: 2px 8px; border-radius: 10px; background: var(--cc-success-bg);
  color: var(--cc-success); font-size: 11px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere;
}
.ask-decision-answer.skipped { background: var(--cc-bg-elevated); color: var(--cc-text-muted); }
.ask-original-toggle { align-self: flex-start; margin-top: 2px; }
.ask-legacy-answer { font-size: 12px; line-height: 1.45; }
.ask-answered-label { color: var(--cc-text-muted); }
.ask-answered-text { color: var(--cc-text-secondary); font-weight: 500; white-space: pre-wrap; }
.ask-waiting { font-size: 12px; color: var(--cc-text-muted); display: flex; align-items: center; gap: 8px; }
@media (max-width: 640px) {
  .ask-inline-footer { align-items: flex-end; flex-direction: column; gap: 7px; }
  .ask-inline-actions { align-self: flex-end; }
}
</style>
