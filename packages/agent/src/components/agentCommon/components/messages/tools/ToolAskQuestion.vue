<template>
  <div class="ask-panel">
    <div v-if="msg.askAnswered && msg.askAnswerText" class="ask-answered">
      <span class="ask-answered-label">{{ $t('agent.selected') }}</span>
      <span class="ask-answered-text">{{ msg.askAnswerText }}</span>
    </div>
    <div v-else-if="msg.askCancelled" class="ask-answered">
      <span class="ask-answered-label">{{ $t('agent.askSkipped') }}</span>
    </div>

    <div v-for="(question, qi) in questions" :key="question.id || qi" class="ask-question">
      <div v-if="question.header" class="ask-q-header">{{ question.header }}</div>
      <div class="ask-q-prompt">{{ question.prompt }}</div>
      <div v-if="question.multiSelect" class="ask-q-multi">{{ $t('agent.multiSelect') }}</div>
      <div class="ask-q-options">
        <div v-for="(option, oi) in question.options" :key="`${qi}-${oi}`" class="ask-q-option">
          <span class="ask-q-option-label">{{ option.label }}</span>
          <span v-if="option.description" class="ask-q-option-desc">{{ option.description }}</span>
          <pre v-if="option.preview" class="ask-q-option-preview">{{ option.preview }}</pre>
        </div>
      </div>
    </div>

    <div v-if="!msg.askAnswered && !msg.askCancelled" class="ask-waiting" :class="{ 'ask-error': msg.askResponseError }">
      <span>{{ msg.askResponseError || (msg.askSubmitting ? $t('agent.askSubmitting') : $t('agent.waitingAnswer')) }}</span>
      <button
        v-if="msg.status === 'pending'"
        class="ask-reopen-btn"
        :disabled="msg.askSubmitting"
        @click.stop="reopenAskDialog?.(msg)"
      >{{ $t('agent.answer') }}</button>
    </div>
  </div>
</template>

<script setup>
import { computed, inject } from 'vue'
import { parseAgentAskQuestions } from '../../../utils/askQuestion.js'

const props = defineProps({
  msg: { type: Object, required: true },
})

const reopenAskDialog = inject('reopenAskDialog', null)
const questions = computed(() => parseAgentAskQuestions(props.msg))
</script>

<style scoped>
.ask-panel { padding: 10px 12px; display: flex; flex-direction: column; gap: 10px; }
.ask-question { display: flex; flex-direction: column; gap: 6px; }
.ask-q-header { font-size: 11px; font-weight: 600; color: var(--cc-text-muted); text-transform: uppercase; }
.ask-q-prompt { font-size: 13px; line-height: 1.55; color: var(--cc-text-secondary); white-space: pre-wrap; }
.ask-q-multi { align-self: flex-start; font-size: 10px; color: var(--cc-primary); border: 1px solid var(--cc-primary); border-radius: 4px; padding: 1px 5px; }
.ask-q-options { display: flex; flex-direction: column; gap: 6px; }
.ask-q-option { padding: 7px 9px; border: 1px solid var(--cc-border); border-radius: 6px; background: var(--cc-bg-tertiary); }
.ask-q-option-label { display: block; font-size: 12px; font-weight: 500; color: var(--cc-text-secondary); }
.ask-q-option-desc { display: block; margin-top: 3px; font-size: 11px; line-height: 1.45; color: var(--cc-text-muted); white-space: pre-wrap; }
.ask-q-option-preview { margin: 6px 0 0; max-height: 160px; overflow: auto; font-size: 11px; white-space: pre-wrap; color: var(--cc-text-muted); }
.ask-answered { font-size: 12px; line-height: 1.45; }
.ask-answered-label { color: var(--cc-text-muted); }
.ask-answered-text { color: var(--cc-text-secondary); font-weight: 500; white-space: pre-wrap; }
.ask-waiting { font-size: 12px; color: var(--cc-text-muted); display: flex; align-items: center; gap: 8px; }
.ask-reopen-btn { padding: 3px 11px; border-radius: 4px; border: 1px solid var(--cc-primary); background: transparent; color: var(--cc-primary); font-size: 11px; cursor: pointer; white-space: nowrap; }
.ask-reopen-btn:hover { background: var(--cc-primary); color: #fff; }
.ask-reopen-btn:disabled { opacity: 0.6; cursor: wait; }
.ask-error { color: var(--cc-error-text); }
</style>
