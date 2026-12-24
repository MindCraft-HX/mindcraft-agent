<template>
  <div class="exit-plan-panel">
    <div class="exit-plan-topline">
      <div class="exit-plan-status" :class="[`plan-action-${msg.planAction || 'pending'}`, { 'plan-enter': isEnter }]">
        {{ statusLabel }}
      </div>
      <button
        v-if="!isEnter && planActions?.openZoomPlan"
        type="button"
        class="plan-zoom-btn"
        data-testid="plan-zoom"
        @click.stop="planActions.openZoomPlan(msg)"
      >⤢ {{ tWithFallback('agent.planZoom', '放大阅读', 'Expand plan') }}</button>
    </div>

    <button
      v-if="reviewed"
      type="button"
      class="plan-body-toggle"
      :aria-expanded="bodyExpanded ? 'true' : 'false'"
      @click.stop="bodyExpanded = !bodyExpanded"
    >{{ bodyExpanded ? tWithFallback('agent.planHideBody', '收起计划正文', 'Hide plan') : tWithFallback('agent.planShowBody', '查看计划正文', 'View plan') }}</button>

    <div v-show="!reviewed || bodyExpanded" class="exit-plan-body" :class="{ compact: reviewed }">
      <div v-if="planHtml" ref="planContentRef" class="exit-plan-markdown" v-html="planHtml"></div>
      <div v-else class="exit-plan-empty">{{ $t('agent.planEmpty') }}</div>
    </div>

    <div v-if="data.planFilePath" class="exit-plan-path-wrap">
      <span class="exit-plan-path-label">{{ $t('agent.planFile') }}</span>
      <button type="button" class="exit-plan-path" :title="data.planFilePath" @click.stop="openPlanFile">{{ data.planFilePath }}</button>
    </div>

    <div v-if="reviewed && msg.planAction === 'feedback' && msg.planFeedback" class="plan-feedback-summary">
      {{ tWithFallback('agent.planFeedbackResult', '已提交修改意见', 'Feedback submitted') }}：{{ msg.planFeedback }}
    </div>

    <template v-if="isPendingInteractive">
      <div v-if="showFeedback" class="plan-inline-feedback">
        <textarea
          v-model="feedbackText"
          class="plan-inline-feedback-input"
          rows="3"
          :disabled="msg.planSubmitting"
          :placeholder="$t('agent.planFeedback')"
          data-testid="plan-feedback-input"
          @keydown.ctrl.enter.exact.stop.prevent="submitInlineFeedback"
        ></textarea>
        <div class="plan-inline-feedback-actions">
          <span>Ctrl + Enter</span>
          <button
            type="button"
            :disabled="msg.planSubmitting || !feedbackText.trim()"
            data-testid="plan-feedback-send"
            @click.stop="submitInlineFeedback"
          >{{ tWithFallback('agent.planSendFeedback', '发送修改意见', 'Send feedback') }}</button>
        </div>
      </div>
      <div class="plan-inline-footer">
        <div class="plan-inline-state" :class="{ 'plan-review-error': msg.planResponseError }">
          {{ msg.planResponseError || (msg.planSubmitting ? tWithFallback('agent.planSubmitting', '正在提交操作…', 'Submitting…') : tWithFallback('agent.planInlineHint', '审查后可批准、修改或拒绝', 'Approve, request changes, or reject')) }}
        </div>
        <div class="plan-inline-actions">
          <button
            type="button"
            class="plan-btn feedback-btn"
            :disabled="msg.planSubmitting"
            data-testid="plan-feedback-toggle"
            @click.stop="showFeedback = !showFeedback"
          >✎ {{ showFeedback ? $t('agent.collapse') : tWithFallback('agent.planRequestChanges', '提出修改意见', 'Request changes') }}</button>
          <button
            type="button"
            class="plan-btn reject-btn"
            :disabled="msg.planSubmitting"
            data-testid="plan-reject"
            @click.stop="planActions.rejectPlan(msg)"
          >✕ {{ $t('agent.reject') }}</button>
          <button
            type="button"
            class="plan-btn accept-btn"
            :disabled="msg.planSubmitting"
            data-testid="plan-accept"
            @click.stop="planActions.acceptPlan(msg)"
          >✓ {{ tWithFallback('agent.planAcceptExecute', '批准并执行', 'Approve & execute') }}</button>
        </div>
      </div>
    </template>

    <div v-else-if="!isEnter && !reviewed" class="plan-review-state" :class="{ 'plan-review-error': msg.planResponseError }">
      <span>{{ msg.planResponseError || (msg.planSubmitting ? tWithFallback('agent.planSubmitting', '正在提交操作…', 'Submitting…') : tWithFallback('agent.planWaiting', '等待审查中…', 'Waiting for review…')) }}</span>
    </div>
  </div>
</template>

<script setup>
import { computed, getCurrentInstance, inject, ref } from 'vue'
import { renderContent } from '../../../../agentCommon/render.js'
import { useRichMarkdownEnhancer } from '../../../../agentCommon/composables/useRichMarkdownEnhancer.js'

const props = defineProps({
  msg: { type: Object, required: true },
  isEnter: { type: Boolean, default: false },
})

const planActions = inject('claudePlanActions', null)
const showFeedback = ref(false)
const feedbackText = ref('')
const bodyExpanded = ref(false)
const planContentRef = ref(null)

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

const reviewed = computed(() => Boolean(!props.isEnter && (props.msg.planReviewAnswered || props.msg.planAction)))
const isPendingInteractive = computed(() => Boolean(
  !props.isEnter
  && props.msg.status === 'pending'
  && !props.msg.planReviewAnswered
  && planActions?.acceptPlan
  && planActions?.rejectPlan
  && planActions?.submitFeedback,
))
const statusLabel = computed(() => {
  if (props.isEnter) return tWithFallback('agent.planEntered', '已进入计划模式', 'Entered plan mode')
  if (props.msg?.planAction === 'accept') return `✓ ${tWithFallback('agent.planAccepted', '已批准执行', 'Approved for execution')}`
  if (props.msg?.planAction === 'feedback') return `✎ ${tWithFallback('agent.planFeedbackResult', '已提交修改意见', 'Feedback submitted')}`
  if (props.msg?.planAction === 'reject') return `✕ ${tWithFallback('agent.planRejected', '已拒绝计划', 'Plan rejected')}`
  if (props.msg?.status === 'pending') return tWithFallback('agent.planPendingReview', '待审查', 'Review required')
  return tWithFallback('agent.planStillActive', '仍在计划模式', 'Still in plan mode')
})

const data = computed(() => {
  if (planActions?.getPlanData) return planActions.getPlanData(props.msg) || { plan: '', planFilePath: '' }
  const raw = props.msg?.text
  if (!raw || typeof raw !== 'string') return { plan: '', planFilePath: '' }
  try {
    const obj = JSON.parse(raw)
    return {
      plan: typeof obj.plan === 'string' ? obj.plan : '',
      planFilePath: typeof obj.planFilePath === 'string' ? obj.planFilePath : '',
    }
  } catch (_) { return { plan: '', planFilePath: '' } }
})
const planHtml = computed(() => {
  const source = data.value.plan
  if (!source) return ''
  try { return renderContent(source, 'ClaudeCode:ToolPlan') } catch (_) { return source.replace(/</g, '&lt;') }
})
useRichMarkdownEnhancer(planContentRef, [planHtml, bodyExpanded])

function submitInlineFeedback() {
  const text = feedbackText.value.trim()
  if (!text || props.msg.planSubmitting) return
  feedbackText.value = ''
  showFeedback.value = false
  void planActions.submitFeedback(props.msg, text)
}
function openPlanFile() {
  if (!data.value.planFilePath || typeof window === 'undefined') return
  window.electronAPI?.openMdWin?.({
    filePath: data.value.planFilePath,
    content: data.value.plan || '',
    source: 'agent-file-link',
  })
}
</script>

<style scoped>
.exit-plan-panel { padding: 10px 12px; border-bottom: 1px solid var(--cc-bg-tertiary); display: flex; flex-direction: column; gap: 9px; }
.exit-plan-topline { display: flex; align-items: center; gap: 8px; }
.exit-plan-status { align-self: flex-start; font-size: 10px; border-radius: 10px; padding: 2px 8px; background: var(--cc-info-bg); color: var(--cc-info-text); }
.exit-plan-status.plan-action-accept { background: var(--cc-success-bg); color: var(--cc-success); }
.exit-plan-status.plan-action-feedback { background: var(--cc-info-bg); color: var(--cc-info-text); }
.exit-plan-status.plan-action-reject { background: var(--cc-error-bg); color: var(--cc-error-text); }
.exit-plan-status.plan-enter { background: var(--cc-info-bg); color: var(--cc-info-text); }
.plan-zoom-btn { margin-left: auto; padding: 2px 0; border: 0; background: transparent; color: var(--cc-primary); font-size: 10px; cursor: pointer; white-space: nowrap; }
.plan-zoom-btn:hover { text-decoration: underline; }
.plan-body-toggle { align-self: flex-start; padding: 0; border: 0; background: transparent; color: var(--cc-primary); font-size: 10px; cursor: pointer; }
.exit-plan-body { max-height: 420px; overflow-y: auto; border-radius: 5px; }
.exit-plan-body.compact { max-height: 300px; }
.exit-plan-markdown { font-size: 12px; line-height: 1.6; color: var(--cc-hljs-text); }
.exit-plan-empty { color: var(--cc-text-muted); font-size: 12px; font-style: italic; }
.exit-plan-path-wrap { display: flex; gap: 6px; font-size: 11px; color: var(--cc-text-dim); align-items: baseline; }
.exit-plan-path-label { flex-shrink: 0; }
.exit-plan-path {
  min-width: 0; padding: 0; border: 0; background: transparent; color: var(--cc-link, var(--cc-primary));
  font-family: 'Cascadia Code', Consolas, monospace; font-size: 10px; text-align: left;
  overflow-wrap: anywhere; text-decoration: underline; text-underline-offset: 2px; cursor: pointer;
}
.plan-feedback-summary { padding: 6px 8px; border-radius: 5px; background: var(--cc-info-bg); color: var(--cc-info-text); font-size: 11px; line-height: 1.5; white-space: pre-wrap; }
.plan-inline-feedback { display: flex; flex-direction: column; gap: 6px; }
.plan-inline-feedback-input {
  width: 100%; box-sizing: border-box; resize: vertical; padding: 8px 10px; border: 1px solid var(--cc-border); border-radius: 6px;
  outline: none; background: var(--cc-bg); color: var(--cc-text-secondary); font-size: 12px; line-height: 1.5;
}
.plan-inline-feedback-input:focus { border-color: var(--cc-primary); }
.plan-inline-feedback-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; color: var(--cc-text-dim); font-size: 9px; }
.plan-inline-feedback-actions button { padding: 5px 10px; border: 0; border-radius: 5px; background: var(--cc-primary); color: #fff; font-size: 11px; cursor: pointer; }
.plan-inline-feedback-actions button:disabled { opacity: .45; cursor: not-allowed; }
.plan-inline-footer { display: flex; flex-direction: column; gap: 8px; padding-top: 8px; border-top: 1px solid var(--cc-border); }
.plan-inline-state { color: var(--cc-text-muted); font-size: 10px; line-height: 1.45; }
.plan-inline-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 7px; }
.plan-btn { padding: 6px 11px; border: 1px solid var(--cc-border); border-radius: 6px; background: var(--cc-bg-tertiary); color: var(--cc-text-secondary); font-size: 11px; cursor: pointer; }
.plan-btn:disabled { opacity: .5; cursor: wait; }
.feedback-btn:hover { border-color: var(--cc-primary); color: var(--cc-primary); }
.accept-btn { border-color: var(--cc-success-border, var(--cc-primary)); background: var(--cc-success, var(--cc-primary)); color: #fff; font-weight: 500; }
.accept-btn:hover { opacity: .88; }
.reject-btn { border-color: var(--cc-warning); background: transparent; color: var(--cc-warning); }
.reject-btn:hover { background: var(--cc-warning-bg, rgba(255,152,0,.08)); }
.plan-review-state { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--cc-text-muted); }
.plan-review-error { color: var(--cc-error-text); }
</style>
